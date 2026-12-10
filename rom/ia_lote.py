"""ia_lote.py — roda a IA da ROM sobre TODAS as fotos e soma o resultado.

Uma foto responde "funcionou aqui?". O lote responde "funciona?", que e a
pergunta que importa — e mostra ONDE nao funciona, que e por onde se conserta.

    python rom/ia_lote.py
"""
from __future__ import annotations

import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ia_foto                                   # noqa: E402
from thumb import Cpu                            # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
GBM, STRIDE = 0x02023BE4, 0x58


def rodar(caminho):
    mem, ia, btype, anexas = ia_foto.carregar_foto(caminho)
    # foto nova traz as notas anexadas no fim (tirada ANTES de pontuar);
    # foto antiga tem as notas na própria struct
    gravadas = anexas if anexas else ia_foto.notas_gravadas(mem, ia)
    # O ATACANTE é o banco 1, sempre.
    #
    # Eu lia de 0x02023D6B, que funciona em foto tirada com aiState == 2. Na
    # foto tirada ANTES de pontuar aquele endereço ainda não foi preenchido com
    # o banco da IA, e vinha 0 — então eu pontuava os golpes do JOGADOR contra
    # as notas do chefe. Dava 52% e não media nada.
    #
    # Em batalha simples a IA é o banco ímpar, e todo chefe é batalha simples
    # neste projeto (duplas usam outro laço e estão fora).
    atk, dfs = 1, 0
    oa, od = GBM + atk * STRIDE, GBM + dfs * STRIDE
    golpes = [mem.ler(oa + 0x0C + 2 * k, 2) for k in range(4)]
    salvo = [mem.ler(ia + k, 1) for k in range(0x20)]
    obtidas = []
    for i, mv in enumerate(golpes):
        if mv == 0:
            obtidas.append(None)
            continue
        nota = 100
        for _, addr in ia_foto.SCRIPTS:
            for k in range(0x20):
                mem.escrever(ia + k, 1, salvo[k])
            mem.escrever(ia + 0x01, 1, i)
            mem.escrever(ia + 0x02, 2, mv)
            cpu = Cpu(mem)
            cpu.set_r(13, 0x03007F00)
            try:
                r = cpu.chamar(addr, (atk, dfs, mv, nota & 0xFF),
                               limite=1_000_000, pilha=(ia,))
                v = r & 0xFF
                nota = v - 256 if v > 127 else v
            except Exception as e:
                nota = f"erro: {str(e)[:40]}"
                break
        obtidas.append(nota)
    return {
        "atk": mem.ler(oa, 2), "dfs": mem.ler(od, 2),
        "hpA": (mem.ler(oa + 0x28, 2), mem.ler(oa + 0x2C, 2)),
        "hpD": (mem.ler(od + 0x28, 2), mem.ler(od + 0x2C, 2)),
        "golpes": golpes, "rom": gravadas, "exec": obtidas, "btype": btype,
    }


def principal():
    fotos = sorted((RAIZ / "ram").glob("foto-*.txt"))
    if not fotos:
        print("nenhuma foto em ram/")
        return 1
    print(f"{len(fotos)} fotos\n")
    ok = tot = 0
    difs = []
    por_atk = Counter()
    por_atk_ok = Counter()
    for f in fotos:
        try:
            r = rodar(f)
        except Exception as e:
            print(f"{f.name}: não carregou ({str(e)[:60]})")
            continue
        if r is None:
            continue
        nome = ia_foto.nome_sp(r["atk"])
        for i, mv in enumerate(r["golpes"]):
            if mv == 0 or r["exec"][i] is None:
                continue
            tot += 1
            por_atk[nome] += 1
            if r["exec"][i] == r["rom"][i]:
                ok += 1
                por_atk_ok[nome] += 1
            else:
                difs.append((f.name, nome, ia_foto.nome_sp(r["dfs"]),
                             ia_foto.nome_mv(mv), r["rom"][i], r["exec"][i],
                             r["hpA"], r["hpD"]))

    print(f"=== {ok}/{tot} notas idênticas ({100 * ok / max(1, tot):.1f}%) ===\n")
    print(f"  {'Pokémon do chefe':22s} {'notas':>6s} {'acerto':>8s}")
    for nome, n in por_atk.most_common():
        print(f"  {nome:22s} {n:6d} {100 * por_atk_ok[nome] / n:7.1f}%")
    if difs:
        print(f"\n  {len(difs)} divergências:")
        for f, a, d, mv, rom, exe, hpA, hpD in difs[:20]:
            print(f"  {a:16s} {hpA[0]:3d}/{hpA[1]:<3d} vs {d:16s} {hpD[0]:3d}/{hpD[1]:<3d}  "
                  f"{mv:16s} ROM {rom:4d}  execução {exe}")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
