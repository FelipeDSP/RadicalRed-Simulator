"""ia_rom.py — extrai da ROM quais efeitos de golpe a IA do chefe realmente trata.

A pergunta que isto responde: **a IA do Radical Red diferencia golpes de dano?**

Se não diferencia, a escolha entre golpes de dano viáveis é praticamente sorteio,
e o `ia.js` está certo. Se diferencia, o simulador é otimista e o número que ele
dá não vale — a análise de sensibilidade mostrou que a diferença entre as duas
hipóteses é a resposta inteira (25,6% contra 0,0% no caso do Brock).

Como funciona: `AIScript_Negatives` e `AIScript_Positives` fazem `switch` no
`gBattleMoves[move].effect`. O compilador gerou uma tabela de offsets u32, e os
casos que não têm código apontam todos para o MESMO offset — o `default`, que
devolve a nota intacta. Identificar o default é direto: a instrução que trata
"efeito fora de faixa" salta para ele.

Âncoras achadas em 09/12/2026 nesta ROM (md5 b9bb2b2b121609a0e81d12efc3fceaca):

  sBattleAIScriptTable  0x091491E0   (match único: [0,1,2] e [29,30,31] ponteiros,
                                      [3..28] zerados)
  AIScript_Negatives    0x090C904C
  AIScript_SemiSmart    0x090D6998
  AIScript_Positives    0x090D10D4
  gBattleMoves          0x091521D0   (stride 12, `effect` em +0)

    python rom/ia_rom.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
from capstone import CS_ARCH_ARM, CS_MODE_THUMB, Cs

# console do Windows em cp1252 não imprime "→"
for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

ROM = Path(__file__).resolve().parent.parent.parent / "rom.gba"
BASE = 0x08000000

FUNCOES = {
    "AIScript_Negatives": 0x090C904C,
    "AIScript_Positives": 0x090D10D4,
}

# EFFECT_HIT é o efeito 0 no enum de FireRed/CFRU: é o "golpe de dano puro",
# o caso de Tackle, Water Pulse, Earthquake e da maioria absoluta dos golpes.
EFFECT_HIT = 0


def carregar():
    return np.fromfile(ROM, dtype=np.uint8)


def u32(rom, endereco: int) -> int:
    o = endereco - BASE
    return int(rom[o]) | (int(rom[o + 1]) << 8) | (int(rom[o + 2]) << 16) | (int(rom[o + 3]) << 24)


def achar_despacho(rom, inicio: int, limite: int = 6000):
    """Procura o `cmp rX,#N / bls / bl default` que precede a tabela de salto.

    Devolve (n_casos, endereco_default, endereco_tabela).
    """
    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB)
    o = (inicio & ~1) - BASE
    dados = bytes(rom[o:o + limite])
    insns = list(md.disasm(dados, inicio & ~1))
    for i, ins in enumerate(insns[:-2]):
        if ins.mnemonic != "cmp" or "#" not in ins.op_str:
            continue
        try:
            n = int(ins.op_str.split("#")[1], 0)
        except ValueError:
            continue
        if n < 50:                      # tabela de switch de efeito é grande
            continue
        a, b = insns[i + 1], insns[i + 2]
        if a.mnemonic not in ("bls", "bhi") or b.mnemonic != "bl":
            continue
        padrao = int(b.op_str.lstrip("#"), 0)
        # a tabela vem depois da última instrução antes dos dados
        tabela = None
        for j in range(i + 3, min(i + 8, len(insns))):
            fim = insns[j].address + insns[j].size
            if u32(rom, fim) - (fim) + 0 >= 0:   # só avança
                pass
            # a tabela começa onde o offset do default aparece como u32
            if u32(rom, fim) == padrao - fim:
                tabela = fim
                break
        if tabela is None:
            # fallback: varre as 40 halfwords seguintes
            for fim in range(insns[i + 3].address, insns[i + 3].address + 80, 2):
                if u32(rom, fim) == padrao - fim:
                    tabela = fim
                    break
        if tabela is not None:
            return n + 1, padrao, tabela
    return None


def analisar(rom, nome: str, endereco: int):
    achado = achar_despacho(rom, endereco)
    print(f"\n### {nome}  (0x{endereco:08X})")
    if not achado:
        print("   despacho de switch não localizado")
        return None
    n_casos, padrao, tabela = achado
    print(f"   switch com {n_casos} casos · tabela em 0x{tabela:08X} · "
          f"default em 0x{padrao:08X}")

    destinos = []
    for i in range(n_casos):
        off = u32(rom, tabela + 4 * i)
        destinos.append(tabela + off)

    n_default = sum(1 for d in destinos if d == padrao)
    tratados = n_casos - n_default
    print(f"   {tratados} efeitos COM código próprio · {n_default} caindo no default "
          f"({100 * n_default / n_casos:.0f}%)")

    d0 = destinos[EFFECT_HIT]
    veredito = "DEFAULT (nenhum código)" if d0 == padrao else f"código próprio em 0x{d0:08X}"
    print(f"   EFFECT_HIT (efeito 0, o golpe de dano puro) → {veredito}")
    return {"n_casos": n_casos, "default": padrao, "tabela": tabela,
            "destinos": destinos, "hit_tratado": d0 != padrao}


def principal():
    rom = carregar()
    print(f"ROM: {ROM.name} ({len(rom)} bytes)")
    res = {}
    for nome, end in FUNCOES.items():
        res[nome] = analisar(rom, nome, end)

    print("\n" + "=" * 68)
    neg = res.get("AIScript_Negatives")
    pos = res.get("AIScript_Positives")
    if neg and pos:
        print("VEREDITO sobre diferenciação de golpe de dano:")
        print(f"  Negatives trata EFFECT_HIT? {'SIM' if neg['hit_tratado'] else 'NÃO'}")
        print(f"  Positives trata EFFECT_HIT? {'SIM' if pos['hit_tratado'] else 'NÃO'}")
        if not pos["hit_tratado"]:
            print("\n  Positives NÃO dá bônus a golpe de dano puro — confirma na ROM o que")
            print("  estava anotado como 'to do' no fonte do CFRU. Entre golpes de dano")
            print("  viáveis, a nota só pode ser REBAIXADA pelo Negatives, e empate é")
            print("  sorteio. É o modelo que o ia.js implementa.")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
