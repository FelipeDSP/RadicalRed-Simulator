"""populacao.py — MUITAS redes jogando ao mesmo tempo, pra ver qual passa do chefe.

Era isto que o pedido original era, e o `treinar.py` não fazia: ele tem UMA política
com 64 ambientes (a mesma rede jogando 64 lutas), não várias redes competindo.

Aqui são N redes independentes, cada uma com seus próprios pesos, seu otimizador e
sua fatia de ambientes. Todas jogam de verdade, todas aprendem dos próprios erros,
e um placar mostra quem está mais perto de passar.

## Por que num processo só

O jeito ingênuo é lançar N treinos separados, mas cada um custa ~2 núcleos (um Node
e um Python), então 16 redes não caberiam. Aqui há **um** servidor de ambientes com
`N × E` batalhas, e o Python guarda as N redes. Cada passo faz N forwards pequenos,
monta um vetor de ações e atravessa a fronteira **uma vez** — mesmo custo de
comunicação de antes, com N redes em vez de uma.

## O custo honesto

Experiência total é fixa: dar 8 ambientes a cada uma de 16 redes faz cada rede
aprender ~8x mais devagar que uma rede com 64. Em troca você ganha diversidade
(16 pontos de partida e 16 caminhos) e a dinâmica de "alguma consegue?".

A seleção recupera boa parte disso: periodicamente as piores são substituídas por
cópias mutadas das melhores (population based training). Então o esforço migra para
as linhagens que estão funcionando em vez de ficar preso nas que travaram.

## O placar

A cada `--avaliar-cada` atualizações, TODAS as redes jogam `--avaliar-n` batalhas
novas na **dificuldade cheia**, sem aprender. É esse número que diz quem passa — a
média do treino vem do degrau de currículo e não serve para comparar.

    python py/populacao.py --chefe Surge --redes 16 --envs-por-rede 8
    python py/populacao.py --chefe Surge --equipe-json time-party-reensinada.json
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
import time
from collections import deque
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

sys.path.insert(0, str(Path(__file__).resolve().parent))
from arena import Arena, CODIGO_RES  # noqa: E402
from treinar import Politica, Curriculo  # noqa: E402

RAIZ = Path(__file__).resolve().parent.parent


class Individuo:
    """Uma rede da população, com seu otimizador, seus hiperparâmetros e seu histórico."""

    def __init__(self, idx: int, tam_obs: int, n_acoes: int, oculta: int, rng: np.random.Generator):
        self.idx = idx
        self.rede = Politica(tam_obs, n_acoes, oculta)
        # Hiperparâmetros SORTEADOS por indivíduo: é metade da razão de ter
        # população. Se todas tiverem o mesmo lr e a mesma entropia, as 16 redes
        # são 16 cópias ruidosas da mesma tentativa.
        self.lr = float(10 ** rng.uniform(-4.0, -3.1))        # 1e-4 .. ~8e-4
        self.ent = float(10 ** rng.uniform(-2.5, -1.5))       # 0.003 .. 0.03
        self.otim = torch.optim.Adam(self.rede.parameters(), lr=self.lr, eps=1e-5)
        self.geracao = 0
        self.pai = None
        # build = o TIME desta rede (quais 6 Pokémon e quais golpes). É genoma:
        # a rede aprende a jogar o build que tem, a seleção propaga os pares
        # (build, pesos) que funcionam e a mutação explora builds novos.
        self.build = None
        self.cfg = None
        self.descr = []
        self.aval = {"vitoria": -1.0, "kos": 0.0, "dano": 0.0, "n": 0}
        self.melhor = {"vitoria": -1.0}
        self.jan_vit = deque(maxlen=200)

    def ajustar_lr(self):
        for g in self.otim.param_groups:
            g["lr"] = self.lr

    def clonar_de(self, outro: "Individuo", rng: np.random.Generator):
        """Herda pesos, hiperparâmetros E BUILD do melhor. O build é mutado fora
        daqui (precisa do pool, que vive no servidor)."""
        self.rede.load_state_dict(outro.rede.state_dict())
        self.build = outro.build
        self.cfg = outro.cfg
        self.descr = list(outro.descr)
        self.lr = float(np.clip(outro.lr * rng.choice([0.6, 0.8, 1.25, 1.6]), 2e-5, 3e-3))
        self.ent = float(np.clip(outro.ent * rng.choice([0.5, 0.8, 1.25, 2.0]), 1e-3, 0.08))
        self.otim = torch.optim.Adam(self.rede.parameters(), lr=self.lr, eps=1e-5)
        self.geracao = outro.geracao + 1
        self.pai = outro.idx
        self.jan_vit.clear()


def montar_acoes(inds, obs, mask, E):
    """Cada rede decide pela SUA fatia de ambientes. Um vetor de ações para todos."""
    acoes = np.zeros(len(inds) * E, dtype=np.uint8)
    logps = torch.zeros(len(inds), E)
    vals = torch.zeros(len(inds), E)
    for i, ind in enumerate(inds):
        a, b = i * E, (i + 1) * E
        with torch.no_grad():
            logits, v = ind.rede(obs[a:b], mask[a:b])
            dist = torch.distributions.Categorical(logits=logits)
            act = dist.sample()
            logps[i] = dist.log_prob(act)
            vals[i] = v
        acoes[a:b] = act.numpy().astype(np.uint8)
    return acoes, logps, vals


def avaliar_populacao(inds, arena, n_por_rede, E):
    """Todas as redes jogam batalhas novas na dificuldade cheia, sem aprender."""
    lote = arena.resetar()
    obs = torch.from_numpy(lote["obs"].copy())
    mask = torch.from_numpy(lote["mask"].copy()).bool()
    res = [{"vit": 0, "n": 0, "kos": 0.0, "dano": 0.0, "turnos": 0.0} for _ in inds]
    guarda = 0
    while guarda < 400000 and any(r["n"] < n_por_rede for r in res):
        guarda += 1
        acoes = np.zeros(len(inds) * E, dtype=np.uint8)
        for i, ind in enumerate(inds):
            a, b = i * E, (i + 1) * E
            with torch.no_grad():
                logits, _ = ind.rede(obs[a:b], mask[a:b])
                acoes[a:b] = torch.distributions.Categorical(logits=logits).sample().numpy()
        lote = arena.passo(acoes)
        for j in np.flatnonzero(lote["done"]):
            i = int(j) // E
            r = res[i]
            if r["n"] >= n_por_rede:
                continue
            r["n"] += 1
            if CODIGO_RES[int(lote["cod"][j])] == "vitoria":
                r["vit"] += 1
            _, t, fr, k = lote["ep"][j]
            r["turnos"] += float(t); r["dano"] += float(fr); r["kos"] += float(k)
        obs = torch.from_numpy(lote["obs"].copy())
        mask = torch.from_numpy(lote["mask"].copy()).bool()
    saida = []
    for r in res:
        n = max(1, r["n"])
        saida.append({"vitoria": r["vit"] / n, "kos": r["kos"] / n,
                      "dano": r["dano"] / n, "turnos": r["turnos"] / n, "n": r["n"]})
    return saida


def treinar(args):
    torch.manual_seed(args.semente)
    rng = np.random.default_rng(args.semente)
    N, E = args.redes, args.envs_por_rede

    pesos = json.loads(args.pesos) if args.pesos else None
    equipe = None
    if args.equipe_json:
        equipe = json.loads(Path(args.equipe_json).read_text(encoding="utf-8"))

    arena = Arena(save=args.save, chefe=args.chefe, n_envs=N * E,
                  dificuldade=args.dificuldade, pocoes=args.pocoes, pesos=pesos,
                  semente=args.semente, time=args.time, equipe=equipe,
                  quieto=args.quieto, variante=args.variante, nivel=args.nivel, com_tms=args.com_tms,
                  recompensa=args.recompensa, painel=args.painel, envs_por_rede=E)
    arena_aval = Arena(save=args.save, chefe=args.chefe, n_envs=N * args.envs_aval,
                       dificuldade=1.0, pocoes=args.pocoes, pesos=pesos,
                       semente=args.semente + 7717, time=args.time, equipe=equipe,
                       quieto=True, variante=args.variante, nivel=args.nivel, com_tms=args.com_tms,
                       recompensa=args.recompensa)

    nome = f"pop-{args.chefe.lower().replace(' ', '-')}-{int(time.time())}"
    saida = RAIZ / "corridas" / nome
    saida.mkdir(parents=True, exist_ok=True)
    (saida / "config.json").write_text(json.dumps({
        "args": vars(args), "chefe": arena.info["chefe"],
        "time": arena.info["time"], "timeChefe": arena.info["timeChefe"],
    }, indent=2, ensure_ascii=False), encoding="utf-8")

    ch = arena.info["chefe"]
    print(f"POPULAÇÃO: {N} redes × {E} ambientes = {N * E} batalhas simultâneas")
    print(f"chefe: {ch['nome']} (cap {ch['cap']}) · variante {ch['variante']}: {ch.get('cond') or '—'}")
    print("time:  " + ", ".join(f"{t['nome']} nv{t['nivel']}" for t in arena.info["time"]))
    print(f"saída: {saida}\n")

    inds = [Individuo(i, arena.tam_obs, arena.n_acoes, args.oculta, rng) for i in range(N)]

    # ---- retomar ou semear ----
    passos_ini, n_ini, dif_ini = 0, 0, None
    if args.retomar:
        alvo = Path(args.retomar)
        if alvo.is_dir():
            alvo = alvo / "populacao.pt"
        elif not alvo.exists():
            alvo = RAIZ / "corridas" / args.retomar / "populacao.pt"
        ck = torch.load(alvo, map_location="cpu", weights_only=False)
        for ind, g in zip(inds, ck["redes"]):
            ind.rede.load_state_dict(g["rede"])
            ind.lr, ind.ent = g["lr"], g["ent"]
            ind.otim = torch.optim.Adam(ind.rede.parameters(), lr=ind.lr, eps=1e-5)
            ind.otim.load_state_dict(g["otim"])
            ind.geracao = g["geracao"]
            ind.build, ind.cfg, ind.descr = g["build"], g["cfg"], g["descr"]
            ind.aval, ind.melhor = g["aval"], g["melhor"]
        passos_ini, n_ini = ck.get("passos", 0), ck.get("atualizacao", 0)
        dif_ini = ck.get("dificuldade")
        print(f"RETOMANDO de {alvo.parent.name}: {len(ck['redes'])} redes, "
              f"{passos_ini:,} passos, atualização {n_ini}")
        if dif_ini is not None:
            arena.mudar_dificuldade(dif_ini)
            print(f"  dificuldade restaurada: {dif_ini:.2f}")
    elif args.semear:
        # Só a melhor rede sobreviveu? Então TODAS começam dela. Os pesos são os
        # mesmos, mas os hiperparâmetros continuam sorteados e os builds mutam —
        # então a população volta a divergir já na primeira geração, em vez de
        # recomeçar do zero.
        alvo = Path(args.semear)
        if alvo.is_dir():
            alvo = alvo / "melhor-rede.pt"
        elif not alvo.exists():
            alvo = RAIZ / "corridas" / args.semear / "melhor-rede.pt"
        ck = torch.load(alvo, map_location="cpu", weights_only=False)
        for ind in inds:
            ind.rede.load_state_dict(ck["rede"])
            ind.otim = torch.optim.Adam(ind.rede.parameters(), lr=ind.lr, eps=1e-5)
        av = ck.get("aval") or {}
        print(f"SEMEANDO as {N} redes de {alvo.parent.name}"
              + (f" ({100 * av.get('vitoria', 0):.1f}% na avaliação salva)" if av else ""))

    # ---- cada rede recebe o SEU build ----
    pl = arena.info.get("pool")
    if pl:
        print(f"pool de escolhas: {len(pl['mons'])} Pokémon possuídos (party + caixa), "
              f"nível {pl['nivel']}, golpes de nível")
    if args.builds and args.retomar:
        # ao retomar, os builds vêm do checkpoint, já evoluídos por N gerações.
        # Sortear por cima jogaria fora metade do que a população aprendeu.
        def _exp(lista, e):
            return [lista[i // e].cfg for i in range(len(lista) * e)]
        arena.trocar_equipes(_exp(inds, E))
        arena_aval.trocar_equipes(_exp(inds, args.envs_aval))
        print("builds restaurados do checkpoint")
    elif args.builds:
        # metade semeada com build guloso (bom mas não ótimo), metade sorteada:
        # material decente desde a geração 0 + diversidade para a evolução
        bs = arena.builds(N, semente=args.semente * 31 + 7,
                          gulosos=max(1, int(N * args.fracao_gulosa)))
        for ind, b in zip(inds, bs):
            ind.build, ind.cfg, ind.descr = b["build"], b["cfg"], b["descr"]
        # Expandido POR AMBIENTE: o servidor cicla `equipes[i % len]`, e as fatias
        # são contíguas (rede i controla os ambientes i*E..i*E+E-1), então mandar
        # N builds daria o build errado a cada ambiente.
        def expandir(lista, e):
            return [lista[i // e].cfg for i in range(len(lista) * e)]
        arena.trocar_equipes(expandir(inds, E))
        arena_aval.trocar_equipes(expandir(inds, args.envs_aval))
        print("cada rede começou com um build sorteado do pool")
        print()

    # Currículo COMPARTILHADO, guiado pela MELHOR da população.
    #
    # Sem currículo, 16 redes largando na dificuldade cheia tendem a travar todas
    # em 0% — foi a maior alavanca medida no treino de uma rede só. Guiar pela
    # melhor (e não pela média) é de propósito: basta UMA linhagem dominar o
    # degrau para o grupo avançar, e a seleção depois espalha os pesos dela.
    curr = Curriculo() if args.curriculo else None
    if curr and dif_ini is not None:
        # avança o currículo até o degrau salvo, senão a corrida retomada
        # voltaria para a dificuldade 0.3 com redes que já passavam de 1.0
        while not curr.no_fim and curr.valor < dif_ini - 1e-9:
            curr.i += 1
        print(f"currículo retomado no degrau {curr.valor:.2f}")
    if curr:
        lote = arena.mudar_dificuldade(curr.valor)
        obs = torch.from_numpy(lote["obs"].copy())
        mask = torch.from_numpy(lote["mask"].copy()).bool()
        print(f"currículo ligado: começando na dificuldade {curr.valor}")

    T = args.rollout
    lote = arena.resetar()
    obs = torch.from_numpy(lote["obs"].copy())
    mask = torch.from_numpy(lote["mask"].copy()).bool()

    b_obs = torch.zeros(T, N * E, arena.tam_obs)
    b_mask = torch.zeros(T, N * E, arena.n_acoes, dtype=torch.bool)
    b_act = torch.zeros(T, N * E, dtype=torch.long)
    b_logp = torch.zeros(T, N, E)
    b_val = torch.zeros(T, N, E)
    b_rew = torch.zeros(T, N * E)
    b_done = torch.zeros(T, N * E)

    passos = passos_ini
    n_atual = n_ini
    t0 = time.time()
    csv_f = open(saida / "placar.csv", "w", newline="", encoding="utf-8")
    csv_w = csv.writer(csv_f)
    csv_w.writerow(["atualizacao", "passos", "rede", "geracao", "lr", "entropia",
                    "aval_vitoria", "aval_kos", "aval_dano", "aval_n", "melhor_vitoria"])

    while args.passos == 0 or passos < args.passos:
        n_atual += 1
        for t in range(T):
            b_obs[t] = obs
            b_mask[t] = mask
            acoes, logps, vals = montar_acoes(inds, obs, mask, E)
            b_act[t] = torch.from_numpy(acoes.astype(np.int64))
            b_logp[t] = logps
            b_val[t] = vals
            lote = arena.passo(acoes)
            passos += N * E
            b_rew[t] = torch.from_numpy(lote["rew"].copy())
            b_done[t] = torch.from_numpy(lote["done"].astype(np.float32))
            for j in np.flatnonzero(lote["done"]):
                i = int(j) // E
                inds[i].jan_vit.append(1.0 if CODIGO_RES[int(lote["cod"][j])] == "vitoria" else 0.0)
            obs = torch.from_numpy(lote["obs"].copy())
            mask = torch.from_numpy(lote["mask"].copy()).bool()

        # ---- cada rede aprende SÓ da própria fatia ----
        for i, ind in enumerate(inds):
            a, b = i * E, (i + 1) * E
            with torch.no_grad():
                _, prox = ind.rede(obs[a:b], mask[a:b])
            rew, done = b_rew[:, a:b], b_done[:, a:b]
            val = b_val[:, i, :]
            vant = torch.zeros_like(rew)
            acum = torch.zeros(E)
            for t in reversed(range(T)):
                pv = prox if t == T - 1 else val[t + 1]
                naofim = 1.0 - done[t]
                delta = rew[t] + args.gama * pv * naofim - val[t]
                acum = delta + args.gama * args.lam * naofim * acum
                vant[t] = acum
            ret = vant + val

            f_obs = b_obs[:, a:b].reshape(-1, arena.tam_obs)
            f_mask = b_mask[:, a:b].reshape(-1, arena.n_acoes)
            f_act = b_act[:, a:b].reshape(-1)
            f_logp = b_logp[:, i, :].reshape(-1)
            f_vant = vant.reshape(-1)
            f_ret = ret.reshape(-1)
            f_vant = (f_vant - f_vant.mean()) / (f_vant.std() + 1e-8)

            total = T * E
            idx = np.arange(total)
            mb = max(64, total // 4)
            for _ in range(args.epocas):
                rng.shuffle(idx)
                for ini in range(0, total, mb):
                    k = idx[ini:ini + mb]
                    logits, v = ind.rede(f_obs[k], f_mask[k])
                    dist = torch.distributions.Categorical(logits=logits)
                    razao = torch.exp(dist.log_prob(f_act[k]) - f_logp[k])
                    p1 = razao * f_vant[k]
                    p2 = torch.clamp(razao, 1 - args.clip, 1 + args.clip) * f_vant[k]
                    perda = (-torch.min(p1, p2).mean()
                             + args.coef_v * 0.5 * ((v - f_ret[k]) ** 2).mean()
                             - ind.ent * dist.entropy().mean())
                    ind.otim.zero_grad()
                    perda.backward()
                    nn.utils.clip_grad_norm_(ind.rede.parameters(), args.clip_grad)
                    ind.otim.step()

        dt = time.time() - t0
        taxas = [(np.mean(x.jan_vit) if x.jan_vit else 0.0) for x in inds]
        treino = " ".join(f"{100 * t:.0f}" for t in taxas)
        dif = arena.dificuldade
        print(f"#{n_atual:4d} {passos:>10,} passos | dif {dif:.2f} | {passos / dt:6.0f} p/s "
              f"| treino%: {treino}")

        if curr and curr.avaliar(max(taxas), sum(len(x.jan_vit) for x in inds) // max(1, N)):
            print(f"  ++ degrau do currículo -> dificuldade {curr.valor:.2f} "
                  f"(melhor da população: {100 * max(taxas):.1f}%)")
            lote = arena.mudar_dificuldade(curr.valor)
            obs = torch.from_numpy(lote["obs"].copy())
            mask = torch.from_numpy(lote["mask"].copy()).bool()
            for x in inds:
                x.jan_vit.clear()

        # ---- placar: todas na dificuldade cheia ----
        if n_atual % args.avaliar_cada == 0:
            avs = avaliar_populacao(inds, arena_aval, args.avaliar_n, args.envs_aval)
            for ind, av in zip(inds, avs):
                ind.aval = av
                if av["vitoria"] > ind.melhor["vitoria"]:
                    ind.melhor = dict(av, atualizacao=n_atual, passos=passos)
            # Ordena por (vitória, KOs, dano), não só por vitória.
            #
            # Antes de alguma rede ganhar a primeira batalha na dificuldade
            # cheia, TODAS marcam 0,0% — e aí o `sorted` estável desempatava por
            # ÍNDICE. A seleção então clonava a rede 0 por cima das últimas da
            # lista, que por acaso eram as de maior dano: o PBT andava por ruído
            # exatamente na fase em que mais precisa de sinal. KOs e dano dão o
            # gradiente contínuo que falta enquanto a vitória é tudo zero.
            ordem = sorted(inds, key=lambda x: (-x.aval["vitoria"], -x.aval["kos"],
                                                -x.aval["dano"]))
            print(f"\n  PLACAR na dificuldade CHEIA ({args.avaliar_n} batalhas por rede):")
            for pos, ind in enumerate(ordem, 1):
                av = ind.aval
                print(f"   {pos:2d}º  rede {ind.idx:2d} (ger {ind.geracao})  "
                      f"{100 * av['vitoria']:5.1f}%  KO {av['kos']:4.2f}/6  "
                      f"dano {100 * av['dano']:5.1f}%  lr {ind.lr:.1e} ent {ind.ent:.3f}"
                      + ("   <-- melhor" if pos == 1 else ""))
            for ind in inds:
                csv_w.writerow([n_atual, passos, ind.idx, ind.geracao, ind.lr, ind.ent,
                                ind.aval["vitoria"], ind.aval["kos"], ind.aval["dano"],
                                ind.aval["n"], ind.melhor["vitoria"]])
            csv_f.flush()
            melhor = ordem[0]
            if args.painel:
                # `melhorRede` faz o painel re-apontar para a fatia de ambientes
                # dela, então assistir é sempre assistir a melhor do momento.
                arena.painel({
                    "dificuldade": arena.dificuldade, "envsPorRede": E,
                    "melhorRede": melhor.idx,
                    "placar": [{"idx": i.idx, "vitoria": i.aval["vitoria"],
                                "kos": i.aval["kos"], "dano": i.aval["dano"],
                                "geracao": i.geracao} for i in ordem],
                })
            if melhor.descr:
                print()
                print(f"   build da rede {melhor.idx}:")
                for l in melhor.descr:
                    print(f"      {l}")
            torch.save({"rede": melhor.rede.state_dict(), "tam_obs": arena.tam_obs,
                        "n_acoes": arena.n_acoes, "oculta": args.oculta,
                        "aval": melhor.aval, "idx": melhor.idx, "geracao": melhor.geracao},
                       saida / "melhor-rede.pt")
            # A POPULAÇÃO INTEIRA, não só a melhor.
            #
            # Salvar só a melhor custou caro uma vez: parei um treino de 20
            # milhões de passos com 16 redes para uma mudança no painel, e
            # voltaram só os pesos de uma — as outras 15, o estado do Adam e os
            # builds evoluídos foram para o lixo. Um arquivo de ~5 MB a cada
            # avaliação evita isso, e `--retomar` o lê de volta.
            torch.save({
                "atualizacao": n_atual, "passos": passos,
                "tam_obs": arena.tam_obs, "n_acoes": arena.n_acoes,
                "oculta": args.oculta, "dificuldade": arena.dificuldade,
                "redes": [{
                    "idx": i.idx, "geracao": i.geracao, "lr": i.lr, "ent": i.ent,
                    "rede": i.rede.state_dict(), "otim": i.otim.state_dict(),
                    "build": i.build, "cfg": i.cfg, "descr": i.descr,
                    "aval": i.aval, "melhor": i.melhor,
                } for i in inds],
            }, saida / "populacao.pt")
            (saida / "placar.json").write_text(json.dumps(
                {"atualizacao": n_atual, "passos": passos,
                 "redes": [{"idx": i.idx, "geracao": i.geracao, "lr": i.lr, "ent": i.ent,
                            "aval": i.aval, "melhor": i.melhor, "build": i.descr}
                           for i in ordem]},
                indent=2, ensure_ascii=False), encoding="utf-8")

            # ---- seleção: as piores herdam das melhores ----
            # Só depois de um mínimo de avaliações, para não matar linhagem por
            # ruído da primeira medição.
            if args.selecao and n_atual // args.avaliar_cada >= 2:
                k = max(1, int(N * args.fracao_troca))
                mudou_build = False
                for ruim, bom in zip(ordem[-k:], ordem[:k]):
                    print(f"   seleção: rede {ruim.idx} ({100 * ruim.aval['vitoria']:.1f}%) "
                          f"<- cópia mutada da rede {bom.idx} ({100 * bom.aval['vitoria']:.1f}%)")
                    ruim.clonar_de(bom, rng)
                    if args.builds and ruim.build is not None:
                        # os ambientes de BOM, não de ruim: o build que está
                        # sendo mutado é o dele, e é nele que a contribuição
                        # de cada slot foi medida
                        mt = arena.mutar(ruim.build, forca=args.forca_mutacao,
                                         semente=int(rng.integers(1, 2 ** 31)),
                                         envs=range(bom.idx * E, (bom.idx + 1) * E))
                        ruim.build, ruim.cfg, ruim.descr = mt["build"], mt["cfg"], mt["descr"]
                        mudou_build = True
                if mudou_build:
                    exp = [inds[i // E].cfg for i in range(N * E)]
                    lote = arena.trocar_equipes(exp)
                    obs = torch.from_numpy(lote["obs"].copy())
                    mask = torch.from_numpy(lote["mask"].copy()).bool()
                    arena_aval.trocar_equipes(
                        [inds[i // args.envs_aval].cfg for i in range(N * args.envs_aval)])
                    for x in inds:
                        x.jan_vit.clear()
            print()

    csv_f.close()
    arena.fechar()
    arena_aval.fechar()


def principal():
    p = argparse.ArgumentParser()
    p.add_argument("--save", default=None,
                   help="caminho do .sav; sem isto, o servidor usa o SAVE_PADRAO "
                        "do js/dados.js, que aponta para a run de verdade")
    p.add_argument("--chefe", default="Surge")
    p.add_argument("--variante", type=int, default=0)
    p.add_argument("--time", default="comoEsta", choices=["comoEsta", "candidatos"])
    p.add_argument("--nivel", type=int, default=None,
                   help="nivel de TODOS os seus Pokemon (party e caixa). O save tem o "
                        "nivel de agora; para um chefe futuro use o cap dele (Erika = 44), "
                        "senao a medida e de uma luta que voce nao vai ter")
    p.add_argument("--equipe-json", default=None)
    p.add_argument("--redes", type=int, default=16)
    p.add_argument("--envs-por-rede", type=int, default=8)
    p.add_argument("--envs-aval", type=int, default=4)
    p.add_argument("--avaliar-cada", type=int, default=20)
    p.add_argument("--avaliar-n", type=int, default=60)
    p.add_argument("--selecao", action="store_true", default=True)
    p.add_argument("--sem-selecao", dest="selecao", action="store_false")
    p.add_argument("--fracao-troca", type=float, default=0.25)
    p.add_argument("--builds", action="store_true", default=True,
                   help="cada rede monta o próprio time do pool (party + caixa)")
    p.add_argument("--sem-builds", dest="builds", action="store_false",
                   help="todas as redes usam o mesmo time (--time / --equipe-json)")
    p.add_argument("--fracao-gulosa", type=float, default=0.5,
                   help="fração da população semeada com build guloso (resto sorteado)")
    p.add_argument("--forca-mutacao", type=int, default=2,
                   help="quantas alterações de build por seleção")
    p.add_argument("--com-tms", action="store_true", default=False,
                   help="inclui TM/tutor no pool de golpes (padrão: só golpes de nível)")
    p.add_argument("--passos", type=int, default=0, help="0 = indefinidamente")
    p.add_argument("--rollout", type=int, default=128)
    p.add_argument("--epocas", type=int, default=4)
    p.add_argument("--gama", type=float, default=0.99)
    p.add_argument("--lam", type=float, default=0.95)
    p.add_argument("--clip", type=float, default=0.2)
    p.add_argument("--coef-v", type=float, default=0.5)
    p.add_argument("--clip-grad", type=float, default=0.5)
    p.add_argument("--oculta", type=int, default=256)
    p.add_argument("--pocoes", type=int, default=10)
    p.add_argument("--dificuldade", type=float, default=1.0)
    p.add_argument("--curriculo", action="store_true", default=True)
    p.add_argument("--sem-curriculo", dest="curriculo", action="store_false")
    p.add_argument("--pesos", default=None)
    p.add_argument("--recompensa", default="continua", choices=["continua", "degraus"],
                   help="continua = proporcional ao HP (padrão); degraus = faixas +1/+2/+3")
    p.add_argument("--semente", type=int, default=1)
    p.add_argument("--retomar", default=None,
                   help="pasta de corrida (ou caminho de populacao.pt) de onde "
                        "continuar: pesos, otimizador, builds e geração de TODAS")
    p.add_argument("--semear", default=None,
                   help="checkpoint de UMA rede para iniciar TODAS a partir dela; "
                        "serve quando só a melhor sobreviveu")
    p.add_argument("--painel", type=int, default=None,
                   help="porta do painel ao vivo (ex.: 8731); sem isto, não sobe")
    p.add_argument("--quieto", action="store_true", default=True)
    treinar(p.parse_args())


if __name__ == "__main__":
    principal()
