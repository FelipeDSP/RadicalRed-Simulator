"""randomizer.py — prova de que o interpretador executa o código da ROM de verdade.

Alvo escolhido de propósito: `RandomizeSpecies` (núcleo em 0x090780E4). É a função
ideal para validar o interpretador porque:

  1. é determinística e lê só tabelas da ROM (nenhum estado de batalha a montar);
  2. a fórmula já foi revertida à mão — `(espécie × max(1,TID)) mod contagem`,
     com fallback 132 (Ditto) fora da faixa 1..1375;
  3. o resultado já foi validado contra as capturas reais do jogador.

Então há DUAS referências independentes para comparar: a fórmula em Python e o
jogo. Se o interpretador bater nas duas, o núcleo está provado, e o que sobra para
chamar a IA é só montar o estado de batalha.

Estado de RAM que a função exige (descoberto desmontando, não chutando):
  *(0x0300500C)        → ponteiro para o SaveBlock2
  SaveBlock2 + 0x0A    → TID público  (u16)
  SaveBlock2 + 0x0C    → TID secreto  (u16)
  e duas chamadas a FlagGet (veneer `bx r6` → 0x0806E6D0, a função vanilla),
  para as flags 0x1042 e 0x104B, que desligam a troca de espécie.

    python rom/randomizer.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from thumb import Cpu, carregar_rom  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

NUCLEO = 0x090780E4
SB2 = 0x02024000          # onde eu coloco o SaveBlock2 falso
PTR_SB2 = 0x0300500C      # onde o jogo guarda o ponteiro para ele

# pools revertidas antes: (endereço, contagem). As entradas começam em +2,
# porque há um header u16 com a contagem.
POOLS = [
    (0x09163B98, 1032, "insígnia 8"),
    (0x091643AA, 979, "insígnia 6"),
    (0x09164B52, 927, "evento"),
    (0x09165292, 904, "insígnia 4"),
    (0x091659A4, 569, "insígnia 2"),
    (0x09165E18, 330, "nenhuma insígnia"),
]


def montar(tid: int):
    """Monta ROM + RAM mínima e devolve a CPU pronta."""
    mem = carregar_rom()
    mem.mapear(0x02000000, 0x40000)     # EWRAM
    mem.mapear(0x03000000, 0x8000)      # IWRAM
    mem.escrever(PTR_SB2, 4, SB2)
    mem.escrever(SB2 + 0x0A, 2, tid & 0xFFFF)          # TID público
    mem.escrever(SB2 + 0x0C, 2, (tid >> 16) & 0xFFFF)  # TID secreto
    cpu = Cpu(mem)
    cpu.set_r(13, 0x03007F00)           # pilha
    return cpu


def pela_rom(cpu: Cpu, pool: int, especie: int, contagem: int) -> int:
    return cpu.chamar(NUCLEO, (pool + 2, especie, contagem)) & 0xFFFF


def pela_formula(mem, pool: int, especie: int, contagem: int, tid: int) -> int:
    """A fórmula revertida à mão, reimplementada de forma independente.

    O `& 0xFFFFFFFF` NÃO é detalhe: a instrução é `muls r0, r4, r0`, uma
    multiplicação de 32 bits TRUNCADA. Para a maioria das espécies,
    `espécie × TID` passa de 2³² (já com Squirtle: 7 × 0x2A7DC0D0 ≈ 4,99e9), e
    Python multiplica com precisão arbitrária. Sem o truncamento, 8190 das 8250
    comparações divergiam — e foi o interpretador que denunciou o erro da fórmula,
    não o contrário.
    """
    semente = max(1, tid)
    idx = ((especie * semente) & 0xFFFFFFFF) % contagem
    nova = mem.ler(pool + 2 + idx * 2, 2)
    return nova if 1 <= nova <= 1375 else 132


def principal() -> int:
    TID = 0x2A7DC0D0        # run atual: Estrela
    cpu = montar(TID)
    mem = cpu.mem

    print(f"TID 0x{TID:08X} (público {TID & 0xFFFF}, secreto {TID >> 16})")
    print(f"núcleo em 0x{NUCLEO:08X}\n")

    # ---- prova 1: ROM contra fórmula, em todas as pools ----
    total = divergencias = 0
    piores = []
    for pool, contagem, rotulo in POOLS:
        ruins = 0
        for especie in range(1, 1376):
            a = pela_rom(cpu, pool, especie, contagem)
            b = pela_formula(mem, pool, especie, contagem, TID)
            total += 1
            if a != b:
                ruins += 1
                if len(piores) < 5:
                    piores.append((rotulo, especie, a, b))
        divergencias += ruins
        print(f"  pool {contagem:4d} ({rotulo:17s}): 1375 espécies · "
              f"{'IGUAL' if ruins == 0 else f'{ruins} DIVERGÊNCIAS'}")

    print(f"\n{total} comparações, {divergencias} divergências")
    for rotulo, esp, a, b in piores:
        print(f"   pool {rotulo}, espécie {esp}: ROM={a} fórmula={b}")

    # ---- o que a função quis ler e não existia ----
    vazios = sorted(mem.lidos_vazios.items(), key=lambda kv: -kv[1])
    if vazios:
        print(f"\nendereços lidos sem mapeamento ({len(vazios)}):")
        for end, n in vazios[:10]:
            print(f"   0x{end:08X}  {n}x")
        print("   (devolveram 0; se algum deles importasse, a prova 1 teria divergido)")
    else:
        print("\nnenhuma leitura fora do mapeado.")

    # ---- prova 2: contra as capturas REAIS do jogador ----
    # Independente da prova 1: as espécies que ele de fato pegou em cada local
    # têm de aparecer entre os slots daquele local depois de passar pelo
    # randomizer. Confere o modelo inteiro (pool certa, slots certos), não só a
    # aritmética.
    import json

    raiz = Path(__file__).resolve().parent.parent.parent / "monotype-app" / "dados"
    areas = json.loads((raiz / "rr-areas.json").read_text(encoding="utf-8"))
    areas = areas["areas"] if isinstance(areas, dict) else areas

    # capturas confirmadas no .sav da run Estrela, por local (MAPSEC)
    CAPTURAS = {
        # IDs INTERNOS do RR, não os da dex nacional: Piplup é 446 (não 393) e
        # Sobble é 1108 (não 816). Usar o número nacional fez a prova falhar
        # 2/4 enquanto os nomes apareciam certos na lista.
        "Route 1": [("Finizen", 863), ("Piplup -> Empoleon", 446)],
        "Route 22": [("Wooper -> Quagsire", 194), ("Sobble -> Inteleon", 1108)],
    }
    POOL_INICIAL = (0x09165E18, 330)   # nenhuma insígnia: o estado de quando pegou

    print("\nprova 2 - capturas reais contra os slots randomizados:")
    acertos = tentativas = 0
    for area_nome, esperados in CAPTURAS.items():
        a = next((x for x in areas if x.get("n") == area_nome), None)
        if not a:
            print(f"   {area_nome}: area nao encontrada no dado")
            continue
        saida = set()
        for slots in (a.get("w") or {}).values():
            for sl in slots:
                saida.add(pela_rom(cpu, POOL_INICIAL[0], sl[0], POOL_INICIAL[1]))
        for rotulo, sp in esperados:
            tentativas += 1
            ok = sp in saida
            acertos += ok
            print(f"   {area_nome:9s} - {rotulo:20s} {'ACHADO' if ok else 'nao apareceu'}")
    print(f"   {acertos}/{tentativas} capturas explicadas pelos slots calculados")

    print(f"\ninstruções executadas na última chamada: {cpu.ciclos}")
    return 0 if divergencias == 0 and acertos == tentativas else 1


if __name__ == "__main__":
    sys.exit(principal())
