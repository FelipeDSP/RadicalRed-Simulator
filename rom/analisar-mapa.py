"""analisar-mapa.py — le as fotos da RAM que o mapear-menu.lua despejou e acha os
bytes que dizem "qual menu" e "onde esta o cursor".

Fora do emulador de proposito: a primeira analise, feita dentro do Lua, exigiu
um valor distinto para TODO grupo — inclusive 'fimturno' e 'acao0', que sao a
mesma tela — e por isso achou zero candidatos de menu. Aqui o criterio e o que
interessa para a automacao:

  QUAL MENU  constante dentro de cada um dos grupos acao / golpe / party, e
             distinto entre os tres. O valor em 'animacao' (tela sem menu) sai
             ao lado: um candidato bom tambem difere ali.
  CURSOR     dentro de um grupo numerado, o byte vale exatamente o numero.

Tambem em palavras de 32 bits, porque "qual menu" costuma ser um PONTEIRO de
funcao (gBattlerControllerFuncs no FireRed), e um ponteiro nao cabe num byte.

    python rom/analisar-mapa.py
"""
from __future__ import annotations
import re
import sys
from collections import defaultdict
from pathlib import Path

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAM = Path(__file__).resolve().parent.parent / "ram"
GRUPOS_MENU = ("acao", "golpe", "party")


def ler(caminho: Path):
    """-> lista de (base, bytes)"""
    regioes = []
    linhas = caminho.read_text(encoding="utf-8").split("\n")
    i = 0
    while i + 1 < len(linhas):
        m = re.match(r"regiao ([0-9a-f]{8}) (\d+)", linhas[i])
        if not m:
            i += 1
            continue
        base, tam = int(m.group(1), 16), int(m.group(2))
        hexa = linhas[i + 1].strip()
        # palavras u32 em hex big-endian textual, valor little-endian na memoria
        dados = bytearray()
        for k in range(0, len(hexa), 8):
            dados += int(hexa[k:k + 8], 16).to_bytes(4, "little")
        if len(dados) != tam:
            raise ValueError(f"{caminho.name}: regiao {base:08x} com {len(dados)} bytes, esperava {tam}")
        regioes.append((base, bytes(dados)))
        i += 2
    return regioes


def grupo(nome):
    return re.sub(r"\d+$", "", nome)


def principal():
    arquivos = sorted(RAM.glob("mapa-*.hex"))
    if not arquivos:
        print("nenhum ram/mapa-*.hex — rode o mapear-auto.lua no mGBA")
        return 1
    amostras = defaultdict(list)          # estado -> [regioes]
    for a in arquivos:
        m = re.match(r"mapa-(.+)-(\d+)\.hex", a.name)
        amostras[m.group(1)].append(ler(a))
    estados = sorted(amostras)
    print("amostras:", " ".join(f"{e}x{len(amostras[e])}" for e in estados))

    # layout comum
    layout = [(b, len(d)) for b, d in amostras[estados[0]][0]]

    def valores(estado, off_global, n):
        """valores de n bytes no deslocamento global, uma por amostra"""
        out = []
        for regioes in amostras[estado]:
            resto = off_global
            for base, dados in regioes:
                if resto < len(dados):
                    out.append(int.from_bytes(dados[resto:resto + n], "little"))
                    break
                resto -= len(dados)
        return out

    def endereco(off_global):
        resto = off_global
        for base, tam in layout:
            if resto < tam:
                return base + resto
            resto -= tam
        return None

    total = sum(t for _, t in layout)
    por_grupo = defaultdict(list)
    for e in estados:
        por_grupo[grupo(e)].append(e)

    def estavel(g, off, n):
        """valor constante em todas as amostras de todos os estados do grupo, ou None"""
        v = None
        for e in por_grupo[g]:
            for x in valores(e, off, n):
                if v is None:
                    v = x
                elif x != v:
                    return None
        return v

    for n in (1, 4):
        print(f"\n=== QUAL MENU, em {n} byte(s): constante em acao/golpe/party e distinto entre eles ===")
        achados = 0
        for off in range(0, total - n + 1, n):
            vs = {g: estavel(g, off, n) for g in GRUPOS_MENU if g in por_grupo}
            if len(vs) < 3 or any(v is None for v in vs.values()):
                continue
            if len(set(vs.values())) != len(vs):
                continue
            anim = estavel("animacao", off, n) if "animacao" in por_grupo else None
            fim = estavel("fimturno", off, n) if "fimturno" in por_grupo else None
            achados += 1
            if achados <= 40:
                fmt = f"0{2 * n}X"
                print(f"  0x{endereco(off):08X}  " + "  ".join(f"{g}={v:{fmt}}" for g, v in vs.items())
                      + (f"  animacao={anim:{fmt}}" if anim is not None else "  animacao=varia")
                      + (f"  fimturno={fim:{fmt}}" if fim is not None else ""))
        print(f"  ({achados} candidatos)")

    print("\n=== CURSOR: byte que vale exatamente a casa marcada ===")
    for g, nomes in por_grupo.items():
        numerados = [(e, int(re.search(r"(\d+)$", e).group(1))) for e in nomes if re.search(r"\d+$", e)]
        if len(numerados) < 2:
            continue
        for off in range(total):
            ok = 0
            for e, idx in numerados:
                vs = valores(e, off, 1)
                if vs and all(x == idx for x in vs):
                    ok += 1
            if ok == len(numerados) and ok >= 2:
                print(f"  0x{endereco(off):08X}  grupo {g}: bate nas {ok} casas marcadas")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
