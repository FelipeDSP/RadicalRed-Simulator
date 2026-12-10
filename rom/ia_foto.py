"""ia_foto.py — roda os scripts da IA sobre uma FOTO da RAM do jogo.

O caminho de montar o estado a mao bateu num muro: os scripts leem dezenas de
campos de `gBattleStruct` (bloco apontado por 0x0203E038) e de outras structs
que o `Cenario` cria vazias. Com elas zeradas o codigo roda, nao acusa nada e
devolve a nota intacta — 0/8 no oraculo. Reconstruir campo a campo levaria
meses e cada campo errado produziria erro silencioso.

Aqui o estado nao e montado: e CARREGADO, byte a byte, de uma foto tirada pelo
`rom/despejar-ram.lua` no instante em que a IA do jogo decidiu. Entao nao ha o
que inferir, e a unica pergunta que sobra e se o interpretador executa certo.

VALIDACAO: a foto tambem guarda as notas que a ROM atribuiu naquele instante.
Rodar os scripts sobre ela e comparar e um teste fechado — mesmo estado, mesmo
codigo, resposta conhecida.

    python rom/ia_foto.py [ram/foto-000.txt]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from thumb import Cpu, ErroNull, carregar_rom  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
CORE = json.loads((RAIZ.parent / "monotype-app" / "dados" / "rr-core.json")
                  .read_text(encoding="utf-8"))

SCRIPTS = [("Negatives", 0x090C904C), ("SemiSmart", 0x090D6998),
           ("Positives", 0x090D10D4)]
GBATTLEMONS = 0x02023BE4
STRIDE = 0x58
ATACANTE = 0x02023D6B

nome_mv = lambda mv: (CORE["moves"].get(str(mv)) or {}).get("n") or f"?{mv}"
nome_sp = lambda sp: ((CORE["species"].get(str(sp)) or {}).get("k")
                      or (CORE["species"].get(str(sp)) or {}).get("n") or f"?{sp}")


def carregar_foto(caminho: Path):
    """Devolve (memoria, endereco_da_struct_ia, tipo_de_batalha)."""
    mem = carregar_rom()
    # IWRAM SEMPRE mapeado, mesmo que a foto não o traga.
    #
    # O despejo deixou de incluí-lo porque ZERÁ-LO não mudava o resultado. Mas
    # zerado não é ausente: a pilha do interpretador fica em 0x03007F00, e sem
    # a região mapeada o `push` escreve no vazio, o `pop` devolve lixo e o PC
    # salta para um endereço impossível. Sintoma: 'limite de instruções em
    # 0x001E83' em todas as fotos novas, enquanto as duas antigas (que ainda
    # traziam IWRAM) seguiam passando.
    mem.mapear(0x03000000, 0x8000)
    ia = btype = None
    notas_anexas = None
    linhas = caminho.read_text(encoding="utf-8").split("\n")
    i = 0
    while i < len(linhas):
        cab = linhas[i].split()
        if not cab:
            i += 1
            continue
        if cab[0] in ("ewram", "iwram"):
            base, tam = int(cab[1], 16), int(cab[2])
            dados = bytes.fromhex(linhas[i + 1].strip())
            if len(dados) != tam:
                raise ValueError(f"{cab[0]}: esperava {tam} bytes, veio {len(dados)}")
            mem.mapear(base, tam)
            for k in range(0, tam, 4):
                mem.escrever(base + k, 4, int.from_bytes(dados[k:k + 4], "little"))
            i += 2
            continue
        if cab[0] == "ia":
            ia = int(cab[1], 16)
        elif cab[0] == "notas":
            # foto tirada ANTES de pontuar: as notas vêm anexadas no fim,
            # escritas quando a IA terminou. Têm prioridade sobre o que
            # estiver na struct, que nesse momento ainda é lixo.
            notas_anexas = [int(x) for x in cab[1:5]]
        elif cab[0] == "btype":
            btype = int(cab[1], 16)
        i += 1
    if ia is None:
        raise ValueError("foto sem o endereço da struct da IA")
    return mem, ia, btype, notas_anexas


def ler_mon(mem, banco):
    """O estado completo de um combatente, do `gBattleMons` da foto.

    Mora aqui, e nao em quem exporta, porque tanto o gabarito de NOTAS
    (exportar-gabarito.py) quanto o de DANO (dano_foto.py) precisam do mesmo
    estado, e as duas copias divergiriam em silencio.
    """
    o = GBATTLEMONS + banco * STRIDE
    return {
        "sp": mem.ler(o + 0x00, 2),
        "lv": mem.ler(o + 0x2A, 1),
        "st": {
            "atk": mem.ler(o + 0x02, 2), "def": mem.ler(o + 0x04, 2),
            "spe": mem.ler(o + 0x06, 2), "spa": mem.ler(o + 0x08, 2),
            "spd": mem.ler(o + 0x0A, 2),
        },
        "mv": [mem.ler(o + 0x0C + 2 * k, 2) for k in range(4)],
        "pp": [mem.ler(o + 0x24 + k, 1) for k in range(4)],
        "hab": mem.ler(o + 0x20, 1),
        "tipos": [mem.ler(o + 0x21, 1), mem.ler(o + 0x22, 1)],
        # a ROM guarda 6 como neutro; o lado JS converte
        "stages": [mem.ler(o + 0x18 + k, 1) for k in range(8)],
        "hp": mem.ler(o + 0x28, 2), "maxhp": mem.ler(o + 0x2C, 2),
        "item": mem.ler(o + 0x2E, 2),
        "status": mem.ler(o + 0x4C, 4),
    }


def notas_gravadas(mem, ia):
    out = []
    for k in range(4):
        v = mem.ler(ia + 0x04 + k, 1)
        out.append(v - 256 if v > 127 else v)
    return out


def principal():
    alvo = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    if alvo is None:
        pasta = RAIZ / "ram"
        fotos = sorted(pasta.glob("foto-*.txt")) if pasta.exists() else []
        if not fotos:
            print("nenhuma foto em ram/.")
            print("No mGBA, numa batalha de chefe:")
            print('  dofile("C:/Users/estud/Desktop/teste/rl-arena/rom/despejar-ram.lua")')
            print("e jogue um turno. Cada foto leva alguns segundos.")
            return 1
        alvo = fotos[0]

    print(f"foto: {alvo.name}")
    mem, ia, btype, anexas = carregar_foto(alvo)
    print(f"struct da IA em 0x{ia:08X} · tipo de batalha 0x{btype:08X}")

    atk = mem.ler(ATACANTE, 1)
    dfs = 1 - atk if atk < 2 else 0
    oa = GBATTLEMONS + atk * STRIDE
    od = GBATTLEMONS + dfs * STRIDE
    golpes = [mem.ler(oa + 0x0C + 2 * k, 2) for k in range(4)]
    print(f"atacante banco {atk}: {nome_sp(mem.ler(oa, 2))} nv{mem.ler(oa + 0x2A, 1)}"
          f"  ({mem.ler(oa + 0x28, 2)}/{mem.ler(oa + 0x2C, 2)} hp)")
    print(f"alvo     banco {dfs}: {nome_sp(mem.ler(od, 2))} nv{mem.ler(od + 0x2A, 1)}"
          f"  ({mem.ler(od + 0x28, 2)}/{mem.ler(od + 0x2C, 2)} hp)")

    gravadas = anexas if anexas else notas_gravadas(mem, ia)
    print(f"\nnotas que a ROM gravou: {gravadas}\n")

    obtidas = []
    for i, mv in enumerate(golpes):
        if mv == 0:
            obtidas.append(None)
            continue
        nota = 100
        erro = None
        # Os scripts ESCREVEM na struct da IA enquanto pontuam — descoberto
        # lendo as notas gravadas DEPOIS de rodar e achando [26, -57, ...]
        # onde estava [102, 100, ...]. Sem restaurar, o golpe seguinte decide
        # sobre um estado que o anterior sujou.
        salvo = [mem.ler(ia + k, 1) for k in range(0x20)]
        for nome, addr in SCRIPTS:
            # a struct precisa dizer QUAL golpe esta sendo avaliado
            for k in range(0x20):
                mem.escrever(ia + k, 1, salvo[k])
            mem.escrever(ia + 0x01, 1, i)
            mem.escrever(ia + 0x02, 2, mv)
            cpu = Cpu(mem)
            cpu.set_r(13, 0x03007F00)
            try:
                # (banco atacante, banco alvo, golpe, nota) + struct na pilha
                ret = cpu.chamar(addr, (atk, dfs, mv, nota & 0xFF),
                                 limite=1_000_000, pilha=(ia,))
                v = ret & 0xFF
                nota = v - 256 if v > 127 else v
            except ErroNull as e:
                erro = f"ponteiro nulo em 0x{e.endereco:08X} (pc 0x{e.pc:08X})"
                break
            except Exception as e:
                erro = str(e)[:70]
                break
        obtidas.append(erro or nota)

    print(f"{'golpe':18s} {'ROM':>5s} {'execução':>18s}")
    iguais = total = 0
    for i, mv in enumerate(golpes):
        if mv == 0:
            continue
        total += 1
        bate = obtidas[i] == gravadas[i]
        iguais += bate
        print(f"{nome_mv(mv):18s} {gravadas[i]:5d} {str(obtidas[i]):>18s}"
              + ("" if bate else "   <-- difere"))

    print(f"\n{iguais}/{total} notas idênticas")
    if total and iguais == total:
        print("A IA do simulador deixou de ser imitação: é a da ROM, rodando.")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
