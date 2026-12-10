"""desmontar.py — ferramenta de leitura da ROM do Radical Red.

Serve para responder a pergunta que o simulador não consegue responder sozinho:
**a IA do chefe no `ia.js` é a mesma que roda na ROM?**

Por que desmontar com início conhecido e não varrer: nesta ROM há dado entre
código, então uma varredura linear dessincroniza e produz lixo convincente. Com o
endereço exato de uma função (vindo de uma tabela de ponteiros) o fluxo é correto
desde a primeira instrução.

Endereço GBA → offset de arquivo: subtrair 0x08000000. Ponteiro de função Thumb
tem o bit 0 ligado; a instrução começa no endereço com o bit 0 limpo.

    python rom/desmontar.py tabela
    python rom/desmontar.py func 0x090D6998 [n_instrucoes]
    python rom/desmontar.py refs 0x0823EAC8
    python rom/desmontar.py bytes 0x091491E0 64
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

ROM = Path(__file__).resolve().parent.parent.parent / "rom.gba"
BASE = 0x08000000

# achado em 09/12/2026 pela assinatura [0,1,2]=ponteiro, [3..28]=0, [29,30,31]=ponteiro.
# Match ÚNICO na ROM inteira.
TABELA_SCRIPTS = 0x091491E0
NOMES_SCRIPT = {
    0: "AIScript_Negatives",
    1: "AIScript_SemiSmart",
    2: "AIScript_Positives",
    29: "AIScript_Roaming",
    30: "AIScript_Safari",
    31: "AIScript_FirstBattle",
}


def carregar():
    return np.fromfile(ROM, dtype=np.uint8)


def arq(endereco: int) -> int:
    """endereço GBA → offset de arquivo"""
    return (endereco & ~1) - BASE if endereco >= BASE else (endereco & ~1)


def ler_u32(rom, endereco: int) -> int:
    o = arq(endereco)
    return int(rom[o]) | (int(rom[o + 1]) << 8) | (int(rom[o + 2]) << 16) | (int(rom[o + 3]) << 24)


def eh_ponteiro(v: int) -> bool:
    return 0x08000000 <= v <= 0x09FFFFFF and (v & 1) == 1


def cmd_tabela(rom):
    print(f"sBattleAIScriptTable em GBA 0x{TABELA_SCRIPTS:08X} "
          f"(arquivo 0x{arq(TABELA_SCRIPTS):08X})\n")
    for i in range(32):
        v = ler_u32(rom, TABELA_SCRIPTS + 4 * i)
        if v == 0:
            continue
        print(f"  [{i:2d}] 0x{v:08X} → função em 0x{v & ~1:08X}   {NOMES_SCRIPT.get(i, '?')}")


def cmd_func(rom, endereco: int, n: int = 40):
    from capstone import Cs, CS_ARCH_ARM, CS_MODE_THUMB

    md = Cs(CS_ARCH_ARM, CS_MODE_THUMB)
    md.detail = True
    inicio = endereco & ~1
    o = arq(inicio)
    dados = bytes(rom[o:o + n * 4 + 16])
    print(f"--- 0x{inicio:08X} (arquivo 0x{o:06X}) ---")
    contados = 0
    for ins in md.disasm(dados, inicio):
        texto = f"{ins.address:08X}  {ins.mnemonic:<8} {ins.op_str}"
        # resolve o literal de um ldr pc-relativo, que é onde moram os endereços
        if ins.mnemonic == "ldr" and "pc" in ins.op_str:
            try:
                imm = int(ins.op_str.split("#")[1].rstrip("]"), 0)
                lit = ((ins.address + 4) & ~3) + imm
                texto += f"        ; = 0x{ler_u32(rom, lit):08X}  (literal em 0x{lit:08X})"
            except Exception:
                pass
        print("  " + texto)
        contados += 1
        if contados >= n:
            break


def cmd_refs(rom, valor: int):
    u32 = rom.view(np.uint32)
    hits = np.flatnonzero(u32 == valor)
    print(f"0x{valor:08X}: {len(hits)} ocorrências u32 alinhadas")
    for h in hits:
        off = int(h) * 4
        print(f"  arquivo 0x{off:08X} = GBA 0x{BASE + off:08X}")


def cmd_bytes(rom, endereco: int, n: int = 64):
    o = arq(endereco)
    for linha in range(0, n, 16):
        bs = rom[o + linha:o + linha + 16]
        hexa = " ".join(f"{b:02x}" for b in bs)
        print(f"  0x{endereco + linha:08X}  {hexa}")


def principal():
    if len(sys.argv) < 2:
        print(__doc__)
        return
    rom = carregar()
    cmd = sys.argv[1]
    if cmd == "tabela":
        cmd_tabela(rom)
    elif cmd == "func":
        cmd_func(rom, int(sys.argv[2], 0), int(sys.argv[3]) if len(sys.argv) > 3 else 40)
    elif cmd == "refs":
        cmd_refs(rom, int(sys.argv[2], 0))
    elif cmd == "bytes":
        cmd_bytes(rom, int(sys.argv[2], 0), int(sys.argv[3]) if len(sys.argv) > 3 else 64)
    else:
        print(__doc__)


if __name__ == "__main__":
    principal()
