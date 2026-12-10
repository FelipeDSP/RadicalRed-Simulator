"""extrair-flags.py — BECO SEM SAIDA, guardado para nao se repetir.

RESULTADO: nao existe bit em `gBattleMoves + 8` que separe golpe de corte de
golpe comum. X-Scissor (corte) e Waterfall (nao) tem flags IDENTICAS,
0x0000A013. A lista de corte do Radical Red nao esta nesse campo.

O que funcionou no lugar: `rom/sondar-habilidade.py`, que nao procura a lista e
sim PERGUNTA a ROM — roda o calculo de dano dela duas vezes, com e sem a
habilidade, e le o efeito na razao. Deu os 29 golpes, todos em 1,5x.

Abaixo, a tentativa original.

extrair-flags.py — acha na ROM o bit de 'golpe de corte' (o que Sharpness dobra).

POR QUE: o comparador de dano (js/calibrar-dano.js) mostrou o motor em 0,65-0,70x
contra a ROM em SEIS golpes, todos de Kleavor e Iron Crown, e os dois tem
Sharpness. 1/1,5 = 0,667. O motor nao implementa a habilidade.

Para implementar falta a LISTA de golpes de corte, e escrever essa lista de
cabeca seria chute: a ROM e um hack, a lista dela nao e a da geracao 9. Entao o
bit sai medido. O metodo:

  1. ler as flags (u32 em gBattleMoves + 8) de todos os golpes
  2. de um punhado de golpes que SAO de corte e outro que NAO SAO — a evidencia
     vem do proprio gabarito, onde Night Slash, X-Scissor, Stone Axe e Tachyon
     Cutter aparecem em 0,667x e Close Combat, Earthquake e Waterfall nao —
     procurar o unico bit aceso em todos os primeiros e apagado em todos os
     segundos
  3. se nenhum bit separar os dois grupos, NAO inventar: a saida diz que nao
     achou, e o conserto espera dado melhor

Saida: rom/golpes-corte.json com os ids dos golpes que tem o bit.

    python rom/extrair-flags.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
ROM = RAIZ.parent / "rom.gba"
BASE = 0x08000000
GBATTLEMOVES, STRIDE = 0x091521D0, 12
CORE = json.loads((RAIZ.parent / "monotype-app" / "dados" / "rr-core.json")
                  .read_text(encoding="utf-8"))

# A evidencia vem do comparador de dano, nao de memoria: estes sao os golpes
# que apareceram em 0,667x (ou 0,33x, corte + multi-hit) com atacante de
# Sharpness, e os que apareceram sem desvio desse tipo.
CORTE = ["Night Slash", "X-Scissor", "Stone Axe", "Tachyon Cutter"]
NAO_CORTE = ["Close Combat", "Earthquake", "Waterfall", "Wild Charge",
             "Body Press", "Power Whip", "Volt Switch", "U-turn"]


def id_golpe(nome):
    for i, m in CORE["moves"].items():
        if m.get("n") == nome:
            return int(i)
    return None


def principal():
    if not ROM.exists():
        print(f"não achei a ROM em {ROM}")
        return 1
    rom = np.fromfile(ROM, dtype=np.uint8)
    n = len(CORE["moves"]) + 1

    def flags(mv):
        o = GBATTLEMOVES - BASE + mv * STRIDE + 8
        return int.from_bytes(rom[o:o + 4].tobytes(), "little")

    sim = {g: id_golpe(g) for g in CORTE}
    nao = {g: id_golpe(g) for g in NAO_CORTE}
    faltam = [g for g, i in {**sim, **nao}.items() if i is None]
    if faltam:
        print(f"golpes não encontrados no core: {faltam}")
        return 1

    for g, i in {**sim, **nao}.items():
        print(f"  {g:18s} id {i:4d}  flags 0x{flags(i):08X}")

    comuns = 0xFFFFFFFF
    for i in sim.values():
        comuns &= flags(i)
    for i in nao.values():
        comuns &= ~flags(i) & 0xFFFFFFFF

    bits = [b for b in range(32) if comuns & (1 << b)]
    print(f"\nbits acesos em todo CORTE e apagados em todo NÃO-CORTE: "
          f"{[hex(1 << b) for b in bits]}")
    if len(bits) != 1:
        print("não separou em um único bit — não vou adivinhar.")
        print("Mais golpes nas duas listas estreitam o candidato.")
        return 2

    bit = 1 << bits[0]
    ids = [mv for mv in range(1, n) if flags(mv) & bit]
    nomes = sorted((CORE["moves"].get(str(mv)) or {}).get("n") or f"?{mv}" for mv in ids)
    print(f"\nbit 0x{bit:X}: {len(ids)} golpes")
    print("  " + ", ".join(nomes))

    saida = RAIZ / "rom" / "golpes-corte.json"
    saida.write_text(json.dumps({"bit": bit, "ids": ids, "nomes": nomes},
                                ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"\n-> {saida.name}")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
