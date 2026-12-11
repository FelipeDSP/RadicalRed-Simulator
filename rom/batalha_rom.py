"""batalha_rom.py — monta um estado de batalha e chama a IA DA ROM.

Estágio 2. O estágio 1 (`randomizer.py`) provou que o interpretador executa código
da ROM corretamente. Aqui o alvo é `BattleAI_ChooseMoveOrAction` (0x090C82C0), a
entrada pública sem argumentos que constrói a `struct AIScript` por conta própria
— escolhida justamente porque o layout dessa struct não está no fonte disponível.

O problema do estágio 2 é o **grafo de ponteiros**: a IA lê `gBattleStruct`,
`gBattleResources`, e dentro deste um ponteiro aninhado para a struct de
pensamento da IA. Caçar um por execução na mão é lento e frágil.

A solução é o rastreio de procedência do interpretador: quando um ponteiro nulo é
desreferenciado, `ErroNull.origem` diz **de qual endereço aquele ponteiro foi
carregado** — isto é, exatamente o global (ou campo de struct) que falta. O laço
`resolver()` então aloca um bloco zerado ali e tenta de novo, convergindo sozinho,
inclusive em ponteiros aninhados.

Por que isso é seguro: nada é adivinhado. Cada bloco alocado corresponde a um
ponteiro que o próprio código pediu, e a lista final fica registrada em
`Cenario.ponteiros` para inspeção.
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from thumb import Cpu, ErroNull, carregar_rom  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

# ---- endereços confirmados por engenharia reversa (ver rom/ACHADOS.md) ----
AI_ESCOLHE = 0x090C82C0        # BattleAI_ChooseMoveOrAction(void) -> u8
GBATTLEMONS = 0x02023BE4       # stride 0x58; hp em +0x28
STRIDE_MON = 0x58
GBATTLETYPE = 0x02022B4C       # gBattleTypeFlags
PTR_SB2 = 0x0300500C

BATTLE_TYPE_TRAINER = 0x08

# struct BattlePokemon (layout de gen 3, 88 bytes) — só o que a IA usa
OFF = {
    "species": (0x00, 2), "atk": (0x02, 2), "def": (0x04, 2), "spe": (0x06, 2),
    "spa": (0x08, 2), "spd": (0x0A, 2),
    "mv0": (0x0C, 2), "mv1": (0x0E, 2), "mv2": (0x10, 2), "mv3": (0x12, 2),
    "ivs": (0x14, 4),
    "tipo3":  (0x18, 1),          # terceiro tipo do CFRU; 20 = em branco
    "stages": (0x19, 0),          # s8[7], escrito à mão (atk..evasão)
    "ability": (0x20, 1), "tipo1": (0x21, 1), "tipo2": (0x22, 1),
    "pp": (0x24, 0),              # u8[4]
    "hp": (0x28, 2), "nivel": (0x2A, 1), "amizade": (0x2B, 1),
    "maxhp": (0x2C, 2), "item": (0x2E, 2),
    "status1": (0x4C, 4), "status2": (0x50, 4), "otid": (0x54, 4),
}


class Cenario:
    """Uma batalha montada na RAM emulada."""

    ARENA = 0x02100000            # onde os blocos auto-alocados vivem
    TAM_BLOCO = 0x800

    def __init__(self, tid: int = 0x2A7DC0D0):
        self.mem = carregar_rom()
        self.mem.mapear(0x02000000, 0x40000)      # EWRAM
        self.mem.mapear(0x03000000, 0x8000)       # IWRAM
        self.mem.mapear(self.ARENA, 0x20000)      # blocos do grafo de ponteiros
        self.proximo = self.ARENA
        self.ponteiros: dict[int, int] = {}
        # SaveBlock2 com o TID, igual ao estágio 1
        self.mem.escrever(PTR_SB2, 4, 0x02024000)
        self.mem.escrever(0x02024000 + 0x0A, 2, tid & 0xFFFF)
        self.mem.escrever(0x02024000 + 0x0C, 2, (tid >> 16) & 0xFFFF)
        self.mem.escrever(GBATTLETYPE, 4, BATTLE_TYPE_TRAINER)

    # ---------------- montagem dos Pokémon ----------------

    def por_mon(self, bank: int, *, especie: int, nivel: int, hp: int, maxhp: int,
                stats: tuple, golpes: list, tipos: tuple, habilidade: int = 0,
                item: int = 0, pp: int = 25, status1: int = 0):
        """stats = (atk, def, spe, spa, spd) já calculados."""
        o = GBATTLEMONS + bank * STRIDE_MON
        e = self.mem.escrever
        e(o + 0x00, 2, especie)
        for k, v in enumerate(stats):
            e(o + 0x02 + 2 * k, 2, v)
        for k in range(4):
            e(o + 0x0C + 2 * k, 2, golpes[k] if k < len(golpes) else 0)
        e(o + 0x14, 4, 0x3FFFFFFF)                 # IVs 31
        # +0x18 NÃO é estágio de HP: no CFRU é o TERCEIRO TIPO, e 20 = em branco.
        # Escrever 6 ali dava Bug a todo combatente (resiste Grass/Fighting/Ground,
        # toma 2× de Fire/Flying/Rock) — era o "desvio de 2,1× sem causa" do
        # Electrode-Hisui. Os estágios de verdade ocupam +0x19..+0x1F.
        e(o + 0x18, 1, 20)
        for k in range(1, 8):
            e(o + 0x18 + k, 1, 6)                  # estágios neutros = 6
        e(o + 0x20, 1, habilidade)
        e(o + 0x21, 1, tipos[0])
        e(o + 0x22, 1, tipos[1] if len(tipos) > 1 else tipos[0])
        for k in range(4):
            e(o + 0x24 + k, 1, pp)
        e(o + 0x28, 2, hp)
        e(o + 0x2A, 1, nivel)
        e(o + 0x2B, 1, 70)
        e(o + 0x2C, 2, maxhp)
        e(o + 0x2E, 2, item)
        e(o + 0x4C, 4, status1)
        e(o + 0x50, 4, 0)
        e(o + 0x54, 4, 0x2A7DC0D0)

    def ler_mon(self, bank: int, campo: str) -> int:
        off, n = OFF[campo]
        return self.mem.ler(GBATTLEMONS + bank * STRIDE_MON + off, n or 1)

    # ---------------- resolução automática do grafo ----------------

    def _alocar(self) -> int:
        b = self.proximo
        self.proximo += self.TAM_BLOCO
        return b

    def resolver(self, endereco: int, args=(), max_tentativas: int = 60,
                 limite: int = 2_000_000, verboso: bool = False, pilha=()):
        """Chama a função, alocando blocos para cada ponteiro nulo que aparecer.

        Devolve (retorno, cpu). Levanta se não convergir — e nesse caso a falha é
        informativa, porque diz qual endereço pediu um ponteiro e de onde veio.
        """
        for tentativa in range(max_tentativas):
            cpu = Cpu(self.mem)
            cpu.set_r(13, 0x03007F00)
            try:
                r = cpu.chamar(endereco, args, limite=limite, pilha=pilha)
                return r, cpu
            except ErroNull as e:
                if e.origem is None:
                    raise RuntimeError(
                        f"deref nulo em 0x{e.endereco:08X} (pc 0x{e.pc:08X}) sem "
                        f"procedência conhecida — não dá para alocar às cegas") from e
                if e.origem in self.ponteiros:
                    raise RuntimeError(
                        f"0x{e.origem:08X} já aponta para 0x{self.ponteiros[e.origem]:08X} "
                        f"e ainda deu deref nulo em 0x{e.endereco:08X} "
                        f"(pc 0x{e.pc:08X}) — laço não converge") from e
                bloco = self._alocar()
                self.mem.escrever(e.origem, 4, bloco)
                self.ponteiros[e.origem] = bloco
                if verboso:
                    print(f"   tentativa {tentativa + 1}: 0x{e.origem:08X} -> "
                          f"bloco 0x{bloco:08X}  (deref em 0x{e.endereco:08X}, "
                          f"pc 0x{e.pc:08X})")
        raise RuntimeError(f"não convergiu em {max_tentativas} tentativas")
