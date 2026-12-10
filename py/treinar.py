"""treinar.py — PPO com máscara de ações, currículo e caça a exploit.

   python py/treinar.py --chefe Brock --passos 2000000

O que importa aqui, em ordem de impacto:

1. MÁSCARA DE AÇÕES. Golpe sem PP, trocar para quem desmaiou, poção com o HP
   cheio: tudo vai para -inf antes do softmax. Sem isto metade do orçamento de
   amostras é gasto aprendendo que o impossível é impossível.

2. CURRÍCULO. Contra o Brock de verdade o time dele ganha ~1,7% com a heurística
   do otimizador e 0% com política aleatória. Começar a 100% de dificuldade é
   começar sem sinal. O currículo sobe o nível do chefe, devolve os itens e
   completa o time conforme ela estabiliza.

3. VIGIA DE EXPLOIT. A coisa que RL faz melhor é achar bug de simulador. Quando o
   retorno médio dá um salto em degrau, o treino PAUSA e grava o replay do
   episódio responsável, para ser lido por humano. "Descobriu uma estratégia" e
   "achou um furo no motor" produzem a mesma curva; só a linha de jogo distingue.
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

RAIZ = Path(__file__).resolve().parent.parent


# ---------------------------------------------------------------- rede

class Politica(nn.Module):
    """Tronco compartilhado com duas cabeças: ação e valor.

    Pequena de propósito. A observação já entrega features derivadas (dano
    esperado, efetividade, quem aguenta quem) calculadas pelo motor, então a rede
    não precisa reaprender a tabela de tipos nem os 1003 golpes — precisa só
    aprender a DECIDIR com isso. Rede grande aqui só atrasaria.
    """

    def __init__(self, tam_obs: int, n_acoes: int, oculta: int = 256):
        super().__init__()
        self.tronco = nn.Sequential(
            camada(tam_obs, oculta), nn.Tanh(),
            camada(oculta, oculta // 2), nn.Tanh(),
        )
        self.cabeca_pi = camada(oculta // 2, n_acoes, ganho=0.01)
        self.cabeca_v = camada(oculta // 2, 1, ganho=1.0)

    def forward(self, obs, mask):
        h = self.tronco(obs)
        logits = self.cabeca_pi(h)
        # -1e9 em vez de -inf: -inf gera NaN no backward se a linha toda for mascarada
        logits = logits.masked_fill(mask == 0, -1e9)
        return logits, self.cabeca_v(h).squeeze(-1)


def camada(entra, sai, ganho=np.sqrt(2)):
    lin = nn.Linear(entra, sai)
    nn.init.orthogonal_(lin.weight, ganho)
    nn.init.constant_(lin.bias, 0.0)
    return lin


# ---------------------------------------------------------------- currículo

class Curriculo:
    """Degraus de dificuldade, com histerese para não oscilar.

    Sobe quando a taxa de vitória se firma acima do alvo por tempo suficiente.
    `dificuldade` entra no vetor de observação de propósito: a rede precisa saber
    em que degrau está, senão o mesmo estado pede ações diferentes sem explicação.
    """

    def __init__(self, degraus=(0.3, 0.5, 0.7, 0.85, 1.0), alvo=0.55, minimo_eps=400):
        self.degraus = list(degraus)
        self.i = 0
        self.alvo = alvo
        self.minimo_eps = minimo_eps
        self.eps_no_degrau = 0

    @property
    def valor(self):
        return self.degraus[self.i]

    @property
    def no_fim(self):
        return self.i >= len(self.degraus) - 1

    def avaliar(self, taxa_vitoria, n_eps):
        self.eps_no_degrau += n_eps
        if self.no_fim or self.eps_no_degrau < self.minimo_eps:
            return False
        if taxa_vitoria >= self.alvo:
            self.i += 1
            self.eps_no_degrau = 0
            return True
        return False


# ---------------------------------------------------------------- treino

def avaliar(rede, arena, n_episodios):
    """Joga `n_episodios` batalhas com a rede atual, sem aprender, na dificuldade
    cheia. Devolve a taxa de vitória e as médias — um número limpo, não uma janela
    de treino reaproveitada."""
    lote = arena.resetar()
    obs = torch.from_numpy(lote["obs"].copy())
    mask = torch.from_numpy(lote["mask"].copy()).bool()
    vit = kos = dano = turnos = 0
    feitos = 0
    guarda = 0
    while feitos < n_episodios and guarda < 200000:
        guarda += 1
        with torch.no_grad():
            logits, _ = rede(obs, mask)
            act = torch.distributions.Categorical(logits=logits).sample()
        lote = arena.passo(act.numpy().astype(np.uint8))
        for j in np.flatnonzero(lote["done"]):
            if feitos >= n_episodios:
                break
            feitos += 1
            if CODIGO_RES[int(lote["cod"][j])] == "vitoria":
                vit += 1
            _, t, fr, k = lote["ep"][j]
            turnos += float(t); dano += float(fr); kos += float(k)
        obs = torch.from_numpy(lote["obs"].copy())
        mask = torch.from_numpy(lote["mask"].copy()).bool()
    n = max(1, feitos)
    return {"n": feitos, "vitoria": vit / n, "kos": kos / n,
            "dano": dano / n, "turnos": turnos / n}


def treinar(args):
    dev = torch.device("cpu")
    torch.manual_seed(args.semente)
    np.random.seed(args.semente)

    pesos = None
    if args.pesos:
        pesos = json.loads(args.pesos)

    curr = Curriculo() if args.curriculo else None
    dif0 = curr.valor if curr else args.dificuldade

    equipe = None
    if args.equipe_json:
        equipe = json.loads(Path(args.equipe_json).read_text(encoding="utf-8"))
        print(f"time vindo de {args.equipe_json}: {len(equipe)} Pokémon")

    arena = Arena(save=args.save, chefe=args.chefe, n_envs=args.envs, equipe=equipe,
                  dificuldade=dif0, pocoes=args.pocoes, pesos=pesos,
                  semente=args.semente, time=args.time, quieto=args.quieto,
                  variante=args.variante, nivel=args.nivel, painel=args.painel)

    # Arena SEPARADA só para avaliar, sempre na DIFICULDADE CHEIA.
    #
    # Por que separada: a taxa que o treino reporta é média móvel da política
    # ATUAL, no degrau de currículo em que ela está — e o "pico" que eu reportava
    # era o MÁXIMO entre milhares de janelas ruidosas, o que enviesa para cima.
    # Pegar o máximo de estimativas ruidosas não mede a melhor rede, mede a janela
    # mais sortuda.
    #
    # Aqui a mesma rede é jogada em batalhas novas, sem aprender nada, sempre
    # contra o chefe COMPLETO. É esse número que responde "ganha do ginásio?".
    arena_aval = Arena(save=args.save, chefe=args.chefe, n_envs=args.envs_aval,
                       dificuldade=1.0, pocoes=args.pocoes, pesos=pesos,
                       semente=args.semente + 9871, time=args.time, equipe=equipe,
                       quieto=True, variante=args.variante, nivel=args.nivel)

    nome = f"{args.chefe.lower().replace(' ', '-')}-{int(time.time())}"
    dir_saida = RAIZ / "corridas" / nome
    dir_saida.mkdir(parents=True, exist_ok=True)
    (dir_saida / "config.json").write_text(json.dumps({
        "args": vars(args), "chefe": arena.info["chefe"],
        "jogador": arena.info["jogador"], "time": arena.info["time"],
        "timeChefe": arena.info["timeChefe"],
    }, indent=2, ensure_ascii=False), encoding="utf-8")

    ch = arena.info["chefe"]
    print(f"chefe: {ch['nome']} (id {ch['id']}, cap {ch['cap']}, estágio {ch['estagio']})")
    print(f"variante {ch['variante']} de {ch['nVariantes']}: {ch.get('cond') or '(sem condição)'}")
    print(f"jogador: {arena.info['jogador']['nome']} · {arena.info['jogador']['modos']}")
    print("time:  " + ", ".join(f"{t['nome']} nv{t['nivel']}" for t in arena.info["time"]))
    print("chefe: " + ", ".join(
        f"{t['nome']} nv{t['nivel']}" + (f" @{t['item']}" if t["item"] else "")
        for t in arena.info["timeChefe"]))
    print(f"obs {arena.tam_obs} · ações {arena.n_acoes} · {args.envs} ambientes")
    print(f"saída: {dir_saida}\n")

    rede = Politica(arena.tam_obs, arena.n_acoes, args.oculta).to(dev)
    otim = torch.optim.Adam(rede.parameters(), lr=args.lr, eps=1e-5)

    T, N = args.rollout, args.envs
    b_obs = torch.zeros(T, N, arena.tam_obs)
    b_mask = torch.zeros(T, N, arena.n_acoes, dtype=torch.bool)
    b_act = torch.zeros(T, N, dtype=torch.long)
    b_logp = torch.zeros(T, N)
    b_rew = torch.zeros(T, N)
    b_done = torch.zeros(T, N)
    b_val = torch.zeros(T, N)

    lote = arena.resetar()
    obs = torch.from_numpy(lote["obs"].copy())
    mask = torch.from_numpy(lote["mask"].copy()).bool()

    # histórico por ambiente, para poder pedir o replay de um episódio bom
    acoes_ep = [[] for _ in range(N)]
    sem_ep = [int(s) for s in lote["sem"]]

    jan_vit = deque(maxlen=600)      # 1 = vitória
    jan_ret = deque(maxlen=600)
    jan_kos = deque(maxlen=600)
    jan_dano = deque(maxlen=600)
    jan_turnos = deque(maxlen=600)

    melhor = {"retorno": -1e9, "res": None}
    ret_medio_ant = None
    passos_tot = 0
    t_ini = time.time()

    csv_f = open(dir_saida / "log.csv", "w", newline="", encoding="utf-8")
    csv_w = csv.writer(csv_f)
    csv_w.writerow(["atualizacao", "passos", "dificuldade", "taxa_vitoria", "retorno_medio",
                    "kos_medio", "dano_medio", "turnos_medio", "entropia", "perda_v", "eps_s",
                    "aval_vitoria", "aval_kos", "aval_dano", "aval_n"])

    melhor_aval = {"vitoria": -1.0}
    ult_aval = None
    n_atual = 0
    # `--passos 0` roda indefinidamente: é o "joga quase infinitamente" — pare com
    # Ctrl+C ou matando o processo, que os checkpoints e o CSV já estão no disco.
    while args.passos == 0 or passos_tot < args.passos:
        n_atual += 1
        eps_fechados = 0

        for t in range(T):
            b_obs[t] = obs
            b_mask[t] = mask
            with torch.no_grad():
                logits, val = rede(obs, mask)
                dist = torch.distributions.Categorical(logits=logits)
                act = dist.sample()
                b_logp[t] = dist.log_prob(act)
            b_val[t] = val
            b_act[t] = act

            acoes_np = act.numpy().astype(np.uint8)
            for j in range(N):
                acoes_ep[j].append(int(acoes_np[j]))

            lote = arena.passo(acoes_np)
            passos_tot += N

            b_rew[t] = torch.from_numpy(lote["rew"].copy())
            b_done[t] = torch.from_numpy(lote["done"].astype(np.float32))

            for j in np.flatnonzero(lote["done"]):
                eps_fechados += 1
                res = CODIGO_RES[int(lote["cod"][j])]
                retorno, turnos, frac, kos = lote["ep"][j]
                jan_vit.append(1.0 if res == "vitoria" else 0.0)
                jan_ret.append(float(retorno))
                jan_kos.append(float(kos))
                jan_dano.append(float(frac))
                jan_turnos.append(float(turnos))

                # Guarda o melhor episódio visto. A DIFICULDADE domina a nota, e
                # isso não é detalhe: com "vitória vale +1000" sozinho, as
                # primeiras vitórias (que vêm no degrau fácil do currículo) ficavam
                # grudadas como "melhor" para sempre, e o melhor.json entregue era
                # uma luta contra um chefe de 3 Pokémon enfraquecido — justamente a
                # que não interessa ver.
                nota = (1e6 * arena.dificuldade
                        + (1000.0 if res == "vitoria" else 0.0)
                        + float(retorno))
                if nota > melhor["retorno"]:
                    # semFim é a semente do episódio que ACABOU; `sem` já é a do
                    # próximo, por causa do auto-reset do servidor
                    melhor = {"retorno": nota, "res": res, "semente": int(lote["semFim"][j]),
                              "acoes": list(acoes_ep[j]), "dificuldade": arena.dificuldade,
                              "turnos": float(turnos), "kos": float(kos), "dano": float(frac)}
                acoes_ep[j] = []
                sem_ep[j] = int(lote["sem"][j])

            obs = torch.from_numpy(lote["obs"].copy())
            mask = torch.from_numpy(lote["mask"].copy()).bool()

        # ---------------- GAE ----------------
        with torch.no_grad():
            _, prox_val = rede(obs, mask)
        vant = torch.zeros_like(b_rew)
        acum = torch.zeros(N)
        for t in reversed(range(T)):
            prox = prox_val if t == T - 1 else b_val[t + 1]
            naofim = 1.0 - b_done[t]
            delta = b_rew[t] + args.gama * prox * naofim - b_val[t]
            acum = delta + args.gama * args.lam * naofim * acum
            vant[t] = acum
        retornos = vant + b_val

        # ---------------- atualização ----------------
        f_obs = b_obs.reshape(-1, arena.tam_obs)
        f_mask = b_mask.reshape(-1, arena.n_acoes)
        f_act = b_act.reshape(-1)
        f_logp = b_logp.reshape(-1)
        f_vant = vant.reshape(-1)
        f_ret = retornos.reshape(-1)
        f_vant = (f_vant - f_vant.mean()) / (f_vant.std() + 1e-8)

        total = T * N
        idx = np.arange(total)
        ent_med = pv_med = 0.0
        n_mb = 0
        for _ in range(args.epocas):
            np.random.shuffle(idx)
            for ini in range(0, total, args.minilote):
                mb = idx[ini:ini + args.minilote]
                logits, val = rede(f_obs[mb], f_mask[mb])
                dist = torch.distributions.Categorical(logits=logits)
                logp = dist.log_prob(f_act[mb])
                ent = dist.entropy().mean()

                razao = torch.exp(logp - f_logp[mb])
                p1 = razao * f_vant[mb]
                p2 = torch.clamp(razao, 1 - args.clip, 1 + args.clip) * f_vant[mb]
                perda_pi = -torch.min(p1, p2).mean()
                perda_v = 0.5 * ((val - f_ret[mb]) ** 2).mean()
                perda = perda_pi + args.coef_v * perda_v - args.coef_ent * ent

                otim.zero_grad()
                perda.backward()
                nn.utils.clip_grad_norm_(rede.parameters(), args.clip_grad)
                otim.step()
                ent_med += float(ent); pv_med += float(perda_v); n_mb += 1
        ent_med /= max(1, n_mb); pv_med /= max(1, n_mb)

        # ---------------- relatório ----------------
        taxa = float(np.mean(jan_vit)) if jan_vit else 0.0
        ret_m = float(np.mean(jan_ret)) if jan_ret else 0.0
        kos_m = float(np.mean(jan_kos)) if jan_kos else 0.0
        dano_m = float(np.mean(jan_dano)) if jan_dano else 0.0
        turnos_m = float(np.mean(jan_turnos)) if jan_turnos else 0.0
        dt = time.time() - t_ini
        print(f"#{n_atual:4d} passos {passos_tot:>9,} | dif {arena.dificuldade:.2f} | "
              f"vit {100 * taxa:5.1f}% | ret {ret_m:7.3f} | KO {kos_m:4.2f}/6 | "
              f"dano {100 * dano_m:5.1f}% | turnos {turnos_m:4.1f} | "
              f"H {ent_med:.3f} | {passos_tot / dt:6.0f} p/s")
        # ---------------- avaliação limpa, sempre na dificuldade cheia ----------------
        if n_atual % args.avaliar_cada == 0:
            av = avaliar(rede, arena_aval, args.avaliar_n)
            ult_aval = av
            # `eh_melhor`, não `melhor`: existe um dicionário `melhor` nesta função
            # rastreando o melhor EPISÓDIO, e reusar o nome o transformava em bool
            # — o treino morria algumas linhas depois em `melhor["retorno"]`.
            eh_melhor = av["vitoria"] > melhor_aval["vitoria"]
            marca = "  <<< MELHOR ATÉ AGORA" if eh_melhor else                 f"  (melhor: {100 * melhor_aval['vitoria']:.1f}%)"
            print(f"      >> avaliação na dificuldade CHEIA: "
                  f"{100 * av['vitoria']:5.1f}% em {av['n']} batalhas · "
                  f"KO {av['kos']:4.2f}/6 · dano {100 * av['dano']:5.1f}%{marca}")
            if args.painel:
                arena.painel({"dificuldade": arena.dificuldade, "envsPorRede": args.envs,
                              "placar": [{"idx": 0, "vitoria": av["vitoria"],
                                          "kos": av["kos"], "dano": av["dano"],
                                          "geracao": 0}]})
            if eh_melhor:
                melhor_aval = dict(av, atualizacao=n_atual, passos=passos_tot)
                torch.save({"rede": rede.state_dict(), "tam_obs": arena.tam_obs,
                            "n_acoes": arena.n_acoes, "oculta": args.oculta,
                            "passos": passos_tot, "aval": melhor_aval},
                           dir_saida / "melhor-rede.pt")
                (dir_saida / "melhor-aval.json").write_text(
                    json.dumps(melhor_aval, indent=2, ensure_ascii=False), encoding="utf-8")

        a = ult_aval or {}
        csv_w.writerow([n_atual, passos_tot, arena.dificuldade, taxa, ret_m, kos_m,
                        dano_m, turnos_m, ent_med, pv_med, passos_tot / dt,
                        a.get("vitoria", ""), a.get("kos", ""), a.get("dano", ""), a.get("n", "")])
        csv_f.flush()

        # ---------------- vigia de exploit ----------------
        # Um salto em degrau no retorno é o sintoma clássico de furo no motor
        # encontrado (Psywave, Air Balloon, berry que cura infinito...). Grava o
        # replay do melhor episódio e avisa; não interrompe sozinho, mas marca.
        if ret_medio_ant is not None and jan_ret:
            salto = ret_m - ret_medio_ant
            if salto > args.salto and melhor.get("acoes"):
                r = arena.replay(melhor["semente"], melhor["acoes"], melhor["dificuldade"])
                p = dir_saida / f"suspeita-{n_atual:04d}.json"
                p.write_text(json.dumps({"salto": salto, "antes": ret_medio_ant,
                                         "depois": ret_m, "replay": r},
                                        indent=2, ensure_ascii=False), encoding="utf-8")
                print(f"      !! retorno saltou {salto:+.2f} de uma vez. Replay em {p.name} — "
                      f"ler antes de confiar na curva.")
        ret_medio_ant = ret_m

        # ---------------- currículo ----------------
        if curr and curr.avaliar(taxa, eps_fechados):
            print(f"      ++ degrau do currículo: dificuldade {curr.degraus[curr.i - 1]:.2f} "
                  f"→ {curr.valor:.2f} (vit {100 * taxa:.1f}%)")
            lote = arena.mudar_dificuldade(curr.valor)
            obs = torch.from_numpy(lote["obs"].copy())
            mask = torch.from_numpy(lote["mask"].copy()).bool()
            acoes_ep = [[] for _ in range(N)]
            sem_ep = [int(s) for s in lote["sem"]]
            jan_vit.clear(); jan_ret.clear(); jan_kos.clear(); jan_dano.clear(); jan_turnos.clear()
            ret_medio_ant = None

        if n_atual % args.salvar_cada == 0:
            torch.save({"rede": rede.state_dict(), "tam_obs": arena.tam_obs,
                        "n_acoes": arena.n_acoes, "oculta": args.oculta,
                        "dificuldade": arena.dificuldade, "passos": passos_tot},
                       dir_saida / "rede.pt")
            if melhor.get("acoes"):
                r = arena.replay(melhor["semente"], melhor["acoes"], melhor["dificuldade"])
                (dir_saida / "melhor.json").write_text(
                    json.dumps({"nota": melhor, "replay": r}, indent=2, ensure_ascii=False),
                    encoding="utf-8")

    # ---------------- fim ----------------
    torch.save({"rede": rede.state_dict(), "tam_obs": arena.tam_obs,
                "n_acoes": arena.n_acoes, "oculta": args.oculta,
                "dificuldade": arena.dificuldade, "passos": passos_tot},
               dir_saida / "rede.pt")
    if melhor.get("acoes"):
        r = arena.replay(melhor["semente"], melhor["acoes"], melhor["dificuldade"])
        (dir_saida / "melhor.json").write_text(
            json.dumps({"nota": melhor, "replay": r}, indent=2, ensure_ascii=False),
            encoding="utf-8")
        print(f"\nmelhor episódio: {melhor['res']} em {melhor['turnos']:.0f} turnos, "
              f"{melhor['kos']:.0f} KOs, {100 * melhor['dano']:.0f}% do HP do chefe")
    csv_f.close()
    arena.fechar()
    print(f"\nsaída em {dir_saida}")


def principal():
    p = argparse.ArgumentParser()
    p.add_argument("--save", default=None,
                   help="caminho do .sav; sem isto, o servidor usa o SAVE_PADRAO "
                        "do js/dados.js, que aponta para a run de verdade")
    p.add_argument("--chefe", default="Surge")
    p.add_argument("--variante", type=int, default=0,
                   help="qual entrada do índice usar quando o chefe tem várias condições de campo")
    p.add_argument("--time", default="comoEsta", choices=["comoEsta", "candidatos"])
    p.add_argument("--nivel", type=int, default=None,
                   help="nivel de TODOS os seus Pokemon (party e caixa). O save tem o "
                        "nivel de agora; para um chefe futuro use o cap dele (Erika = 44), "
                        "senao a medida e de uma luta que voce nao vai ter")
    p.add_argument("--equipe-json", default=None,
                   help="arquivo JSON com 6 configs de Mon, para testar um time específico "
                        "(ex.: a party com um Pokémon reensinado). Ignora --time.")
    p.add_argument("--passos", type=int, default=2_000_000,
                   help="0 = roda indefinidamente até você parar")
    p.add_argument("--avaliar-cada", type=int, default=25,
                   help="a cada quantas atualizações rodar a avaliação limpa")
    p.add_argument("--avaliar-n", type=int, default=200,
                   help="quantas batalhas por avaliação (as 'últimas N' que você quer ver)")
    p.add_argument("--envs-aval", type=int, default=32)
    p.add_argument("--envs", type=int, default=64)
    p.add_argument("--rollout", type=int, default=128)
    p.add_argument("--minilote", type=int, default=1024)
    p.add_argument("--epocas", type=int, default=4)
    p.add_argument("--lr", type=float, default=3e-4)
    p.add_argument("--gama", type=float, default=0.99)
    p.add_argument("--lam", type=float, default=0.95)
    p.add_argument("--clip", type=float, default=0.2)
    p.add_argument("--coef-ent", type=float, default=0.01)
    p.add_argument("--coef-v", type=float, default=0.5)
    p.add_argument("--clip-grad", type=float, default=0.5)
    p.add_argument("--oculta", type=int, default=256)
    p.add_argument("--pocoes", type=int, default=10)
    p.add_argument("--dificuldade", type=float, default=1.0)
    p.add_argument("--curriculo", action="store_true", default=True)
    p.add_argument("--sem-curriculo", dest="curriculo", action="store_false")
    p.add_argument("--pesos", default=None, help='JSON, ex: \'{"dano":0.5,"koChefe":2}\'')
    p.add_argument("--salto", type=float, default=1.5,
                   help="salto no retorno médio que dispara a vigia de exploit")
    p.add_argument("--salvar-cada", type=int, default=20)
    p.add_argument("--semente", type=int, default=1)
    p.add_argument("--painel", type=int, default=None,
                   help="porta do painel ao vivo (ex.: 8731); sem isto, não sobe")
    p.add_argument("--quieto", action="store_true")
    treinar(p.parse_args())


if __name__ == "__main__":
    principal()
