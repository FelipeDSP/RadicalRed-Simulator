"""dano_rom.py — chama o CÁLCULO DE DANO DA PRÓPRIA ROM e compara com o motor.

Estágio 2 do interpretador, concluído para o que importa. O alvo não é mais o
`BattleAI_ChooseMoveOrAction` (que precisava de estado demais e desistia cedo), e
sim a função que de fato faltava:

    CalcFinalAIMoveDamage(u16 move, u8 bankAtk, u8 bankDef, u8 numHits,
                          struct DamageCalc* damageData)   em  0x090DE740

Identificada por três confirmações independentes:
  1. prólogo com CINCO argumentos, o quinto lido de [sp,#0x30] (AAPCS)
  2. os dois retornos antecipados do fonte (`move == MOVE_NONE`, `numHits == 0`)
  3. `cmp #89` e `cmp #144` 60 bytes adiante — os efeitos de Counter e Mirror
     Coat, que o fonte compara nesse ponto

`damageData` aceita NULL, e a função já limita o dano ao HP do alvo.

VALIDAÇÃO QUE CONVENCE: Thunderbolt contra Swampert (Water/GROUND) devolve **0**.
A imunidade de Ground a Electric só sai certa se o estado de batalha estiver
montado corretamente — nenhum estado meio-montado acerta isso por acidente.

PARA QUE SERVE: o erro que sobrava na fidelidade da IA (57,5%) é dominado pelo meu
estimador de dano, não pelas regras — "esse golpe mata" pelo `batalha.js` não é
"mata" pelo cálculo da ROM. Aqui a divergência é MEDIDA.

LIMITE PRÁTICO: cada chamada custa 1.500–9.500 instruções interpretadas em Python.
Serve para calibrar e medir, **não** para rodar dentro do treino (que faz milhões
de cálculos de dano).

    python rom/dano_rom.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from batalha_rom import Cenario  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

CALC_DANO = 0x090DE740
DADOS = Path(__file__).resolve().parent.parent.parent / "monotype-app" / "dados"
CORE = json.loads((DADOS / "rr-core.json").read_text(encoding="utf-8"))


def id_esp(nome):
    for i, s in CORE["species"].items():
        if (s.get("k") or s.get("n")) == nome:
            return int(i)
    raise KeyError(nome)


def id_golpe(nome):
    for i, m in CORE["moves"].items():
        if m["n"] == nome:
            return int(i)
    raise KeyError(nome)


def stats(sp, lv):
    s = CORE["species"][str(sp)]["s"]
    f = lambda b: (2 * b + 31) * lv // 100 + 5
    return (f(s[1]), f(s[2]), f(s[3]), f(s[4]), f(s[5])), (2 * s[0] + 31) * lv // 100 + lv + 10


def tipos(sp):
    t = CORE["species"][str(sp)]["t"]
    return (t[0], t[1] if len(t) > 1 else t[0])


class DanoROM:
    """Mantém um cenário montado e calcula dano chamando a ROM."""

    def __init__(self, tid=0x2A7DC0D0):
        self.c = Cenario(tid)
        self.pronto = False

    def montar(self, atk_sp, atk_lv, def_sp, def_lv, golpes, hp_def=None):
        sa, ha = stats(atk_sp, atk_lv)
        sd, hd = stats(def_sp, def_lv)
        hp_def = hp_def if hp_def is not None else hd
        # bank 1 = atacante, bank 0 = defensor (a IA é o bank ímpar no jogo)
        self.c.por_mon(1, especie=atk_sp, nivel=atk_lv, hp=ha, maxhp=ha,
                       stats=sa, golpes=golpes, tipos=tipos(atk_sp))
        self.c.por_mon(0, especie=def_sp, nivel=def_lv, hp=hp_def, maxhp=hd,
                       stats=sd, golpes=[1], tipos=tipos(def_sp))
        self.hp_def, self.maxhp_def = hp_def, hd

    def montar_exato(self, c):
        """Monta com os stats JÁ calculados pelo motor (nature e IV incluídos).
        A primeira versão da comparação recalculava stats por fórmula própria do
        lado Python, e isso fazia divergência de montagem parecer bug do motor."""
        self.c.por_mon(1, especie=c["atk"], nivel=c["atkLv"], hp=c["hpAtk"],
                       maxhp=c["hpAtk"], stats=tuple(c["statsAtk"]),
                       golpes=[c["mv"]], tipos=tuple(c["tiposAtk"]))
        self.c.por_mon(0, especie=c["def"], nivel=c["defLv"], hp=c["hpDef"],
                       maxhp=c["hpDef"], stats=tuple(c["statsDef"]),
                       golpes=[1], tipos=tuple(c["tiposDef"]))
        self.hp_def = self.maxhp_def = c["hpDef"]

    def dano(self, mv):
        r, _ = self.c.resolver(CALC_DANO, (mv, 1, 0, 1), pilha=(0,))
        return r & 0xFFFF


def principal():
    d = DanoROM()
    SW, RA = id_esp("Swampert"), id_esp("Raichu-Alola")

    print("=== tabela de tipos, pelo cálculo da ROM ===")
    print("atacante Raichu-Alola nv32 (Electric/Psychic) vs Swampert nv36 (Water/Ground)\n")
    gs = ["Thunderbolt", "Psychic", "Surf", "Ice Beam", "Grass Knot", "Shadow Ball"]
    d.montar(RA, 32, SW, 36, [id_golpe(g) for g in gs[:4]])
    esperado = {
        "Thunderbolt": "0 (Ground é IMUNE a Electric)",
        "Psychic": "neutro, com STAB",
        "Surf": "neutro (0,5× Water × 2× Ground)",
        "Ice Beam": "neutro",
        "Grass Knot": "4× (Grass vs Water/Ground)",
        "Shadow Ball": "neutro",
    }
    for g in gs:
        try:
            v = d.dano(id_golpe(g))
            print(f"  {g:14s} {v:4d}   esperado: {esperado[g]}")
        except Exception as e:
            print(f"  {g:14s} erro: {str(e)[:70]}")

    print(f"\n  (HP do Swampert: {d.maxhp_def})")
    print("\n  Se o Thunderbolt deu 0 e o Grass Knot deu muito mais que os outros,")
    print("  a função da ROM está aplicando a tabela de tipos — o estado está certo.")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
