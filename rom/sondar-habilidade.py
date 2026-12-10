"""sondar-habilidade.py — pergunta a ROM quais golpes uma habilidade afeta.

O PROBLEMA: o comparador de dano aponta o motor em ~1/1,5 contra a ROM nos tres
golpes do Kleavor (Night Slash, X-Scissor, Stone Axe) e no Tachyon Cutter do
Iron Crown. Os dois tem Sharpness, que multiplica golpes de corte por 1,5. Para
implementar falta a LISTA de golpes de corte — e ela nao esta nas flags de
`gBattleMoves + 8` (X-Scissor e Waterfall tem flags identicas: 0x0000A013).

A SAIDA: nao adivinhar a lista, e MEDIR. Sobre uma foto da RAM, para cada golpe:
roda o calculo de dano da ROM duas vezes, uma com a habilidade do atacante e
outra com uma habilidade inerte, e compara. A razao entre as duas e o efeito da
habilidade naquele golpe, dito pela propria ROM.

Serve para qualquer habilidade, nao so Sharpness: Technician, Water Bubble e
Sheer Force aparecem no mesmo gabarito e tem o mesmo tipo de divergencia.

    python rom/sondar-habilidade.py ram/foto-007.txt          # a do atacante
    python rom/sondar-habilidade.py ram/foto-007.txt --hab 199
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ia_foto  # noqa: E402
from thumb import Cpu  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
CORE = json.loads((RAIZ.parent / "monotype-app" / "dados" / "rr-core.json")
                  .read_text(encoding="utf-8"))
CALC_DANO = 0x090DE740
GBM, STRIDE = 0x02023BE4, 0x58
# 89 = Illuminate, conferido no rr-core.json (11 e Water Absorb, nao Illuminate).
# Nao mexe em dano em nenhuma geracao, e serve de linha de base.
INERTE = 89


def dano(mem, mv, atk=1, dfs=0):
    cpu = Cpu(mem)
    cpu.set_r(13, 0x03007F00)
    try:
        return cpu.chamar(CALC_DANO, (mv, atk, dfs, 1), limite=200_000, pilha=(0,)) & 0xFFFF
    except Exception:
        return None


def principal():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    foto = Path(args[0]) if args else sorted((RAIZ / "ram").glob("foto-*.txt"))[0]
    mem, _ia, _bt, _n = ia_foto.carregar_foto(foto)
    oa = GBM + 1 * STRIDE
    hab = mem.ler(oa + 0x20, 1)
    if "--hab" in sys.argv:
        hab = int(sys.argv[sys.argv.index("--hab") + 1])

    print(f"foto {foto.name}: {ia_foto.nome_sp(mem.ler(oa, 2))} "
          f"com {CORE['abilities'].get(str(hab), hab)} vs "
          f"{ia_foto.nome_sp(mem.ler(GBM, 2))}")
    print(f"linha de base: {CORE['abilities'].get(str(INERTE))}\n")

    # Golpe do slot 0 e o que se reescreve; o resto do estado fica intacto.
    slot = oa + 0x0C
    original = mem.ler(slot, 2)

    afetados = []
    testados = 0
    for i, m in sorted(CORE["moves"].items(), key=lambda x: int(x[0])):
        mv = int(i)
        if not m.get("p"):          # sem poder base nao ha dano para comparar
            continue
        mem.escrever(slot, 2, mv)
        mem.escrever(oa + 0x20, 1, INERTE)
        base = dano(mem, mv)
        mem.escrever(oa + 0x20, 1, hab)
        com = dano(mem, mv)
        testados += 1
        if base is None or com is None or base == 0:
            continue
        if com != base:
            afetados.append((mv, m.get("n") or f"?{mv}", base, com, com / base))

    mem.escrever(slot, 2, original)
    mem.escrever(oa + 0x20, 1, hab)

    print(f"{testados} golpes com poder testados · {len(afetados)} mudaram\n")
    print(f"{'golpe':20s} {'inerte':>7s} {'com hab':>8s} {'razão':>7s}")
    for mv, nome, base, com, raz in sorted(afetados, key=lambda x: -x[4]):
        print(f"{nome:20s} {base:7d} {com:8d} {raz:6.2f}x")

    saida = RAIZ / "rom" / f"hab-{hab}-afeta.json"
    saida.write_text(json.dumps(
        {"habilidade": CORE["abilities"].get(str(hab), hab), "id": hab,
         "foto": foto.name, "inerte": INERTE,
         "golpes": [{"id": mv, "n": nome, "base": base, "com": com,
                     "razao": round(raz, 3)} for mv, nome, base, com, raz in afetados]},
        ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n-> {saida.name}")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
