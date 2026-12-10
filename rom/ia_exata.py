"""ia_exata.py — RODA a IA da ROM, em vez de imitá-la.

O port em JS acerta 57,2% das escolhas do Surge, num teto de 82,5% — ou seja,
69% do possível. Calibrar na mão, chefe por chefe, não escala: o Radical Red
tem 171 chefes. A saída é parar de copiar a lógica e executar a original.

Os tres scripts da IA (flags 0x7, que e o que todo chefe usa) ja estao
localizados:

    AIScript_Negatives   0x090C904C
    AIScript_SemiSmart   0x090D6998
    AIScript_Positives   0x090D10D4

Cada um recebe a nota corrente de UM golpe e devolve a nota ajustada. O
interpretador Thumb ja executa codigo da ROM — foi assim que o
CalcFinalAIMoveDamage foi chamado e devolveu 0 para Thunderbolt contra Swampert,
que so sai certo com o estado de batalha montado direito.

COMO A IA LE O ESTADO: por uma struct apontada em gBattleResources (+0x14), com
o layout confirmado pelo log de campo:

    +0x00 u8  aiState        (2 = terminou)
    +0x01 u8  movesetIndex   (qual golpe esta sendo avaliado)
    +0x02 u16 moveConsidered
    +0x04 s8  score[4]
    +0x0C u32 aiFlags

VALIDACAO: as 6413 decisoes reais capturadas no mGBA guardam essas notas. Se a
execucao aqui reproduzir as notas de la, a IA do simulador deixa de ser
aproximacao e passa a ser a propria.

    python rom/ia_exata.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from batalha_rom import Cenario, GBATTLEMONS, STRIDE_MON  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
CORE = json.loads((RAIZ.parent / "monotype-app" / "dados" / "rr-core.json")
                  .read_text(encoding="utf-8"))

SCRIPTS = [
    ("Negatives", 0x090C904C),
    ("SemiSmart", 0x090D6998),
    ("Positives", 0x090D10D4),
]
AI_PTR = 0x02023FF4          # gBattleResources
OFF_AI = 0x14                # ponteiro aninhado para a struct da IA
ATIVO = 0x02023BCC           # gActiveBattler
ALVO = 0x02023D6B            # battler relacionado (ver rom/ACHADOS.md)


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


class IARom:
    """Executa os scripts da IA da ROM sobre um estado montado na RAM."""

    def __init__(self, tid=0x2A7DC0D0):
        self.c = Cenario(tid)
        self.ia = None

    def _struct_ia(self):
        """Garante que gBattleResources->ai aponta para um bloco utilizavel."""
        if self.ia is not None:
            return self.ia
        rec = self.c.mem.ler(AI_PTR, 4)
        if not (0x02000000 <= rec <= 0x03FFFFFF):
            rec = self.c._alocar()
            self.c.mem.escrever(AI_PTR, 4, rec)
        # Pre-monta TODOS os sub-ponteiros do gBattleResources.
        #
        # A IA le varios deles (+0x14 e a struct de pensamento, +0x18 e um array
        # de u16 com o historico de golpes). O rastreio de procedencia resolve
        # ponteiro nulo sozinho, mas perde o rastro quando o valor passa pela
        # PILHA — e o Positives faz exatamente isso: guarda gBattleResources em
        # [sp,#4], recarrega e so entao deref. O erro vira "sem procedencia
        # conhecida" e nao da para alocar.
        #
        # Blocos zerados sao estado LEGITIMO, nao remendo: significam "o
        # adversario ainda nao usou golpe nenhum", que e a verdade no comeco da
        # luta e e exatamente o que se quer ao medir a decisao isolada.
        for off in range(0, 0x40, 4):
            v = self.c.mem.ler(rec + off, 4)
            if not (0x02000000 <= v <= 0x03FFFFFF):
                self.c.mem.escrever(rec + off, 4, self.c._alocar())
        ia = self.c.mem.ler(rec + OFF_AI, 4)
        self.ia = ia
        return ia

    def montar(self, atk, atk_lv, atk_golpes, dfs, dfs_lv, dfs_golpes,
               atk_hab=0, dfs_hab=0, atk_item=0, dfs_item=0):
        """bank 1 = atacante (a IA e o banco impar), bank 0 = defensor."""
        sa, ha = stats(atk, atk_lv)
        sd, hd = stats(dfs, dfs_lv)
        self.c.por_mon(1, especie=atk, nivel=atk_lv, hp=ha, maxhp=ha, stats=sa,
                       golpes=atk_golpes, tipos=tipos(atk), habilidade=atk_hab,
                       item=atk_item)
        self.c.por_mon(0, especie=dfs, nivel=dfs_lv, hp=hd, maxhp=hd, stats=sd,
                       golpes=dfs_golpes, tipos=tipos(dfs), habilidade=dfs_hab,
                       item=dfs_item)
        self.c.mem.escrever(ATIVO, 1, 1)
        self.c.mem.escrever(ALVO, 1, 0)
        self.golpes = list(atk_golpes)

    def notas(self, flags=0x7, inicial=100):
        """Nota de cada golpe depois de rodar os scripts ligados em `flags`."""
        ia = self._struct_ia()
        out = []
        for i, mv in enumerate(self.golpes):
            nota = inicial
            self.c.mem.escrever(ia + 0x00, 1, 0)        # aiState
            self.c.mem.escrever(ia + 0x01, 1, i)        # movesetIndex
            self.c.mem.escrever(ia + 0x02, 2, mv)       # moveConsidered
            self.c.mem.escrever(ia + 0x0C, 4, flags)
            for k in range(4):
                self.c.mem.escrever(ia + 0x04 + k, 1, inicial & 0xFF)
            f, logic = flags, 0
            while f:
                if f & 1 and logic < len(SCRIPTS):
                    self.c.mem.escrever(ia + 0x04 + i, 1, nota & 0xFF)
                    # ASSINATURA, lida do prologo:
                    #   (u8 bancoAtk, u8 bancoDef, u16 golpe, u8 nota, struct* ia)
                    # Os quatro primeiros em r0..r3 e o QUINTO na pilha — e o
                    # `ldr r4, [sp,#0x60]` logo no comeco, seguido de
                    # `strb r0, [r4,#4]`. Sem ele r4 fica nulo e o script grava
                    # no endereco 4.
                    try:
                        ret, _ = self.c.resolver(SCRIPTS[logic][1],
                                                 (1, 0, mv, nota & 0xFF),
                                                 limite=400_000, pilha=(ia,))
                    except Exception as e:
                        return None, f"{SCRIPTS[logic][0]}: {str(e)[:90]}"
                    nota = ret & 0xFF
                    if nota > 127:
                        nota -= 256
                f >>= 1
                logic += 1
            out.append(nota)
        return out, None


# ---------------------------------------------------------------- convencao
#
# LIDA DO CHAMADOR, nao adivinhada. O call site esta em 0x090C6F8C..0x090C6FC8
# e e a unica referencia a sBattleAIScriptTable (0x091491E0) na ROM inteira:
#
#   ldrb  r0, [r1, #1]        ; aiStruct->movesetIndex
#   ldrh  r2, [r1, #2]        ; aiStruct->moveConsidered   -> ARG 3 = golpe
#   adds  r0, r1, r0
#   ldrsb r3, [r0, #4]        ; aiStruct->score[indice]    -> ARG 4 = nota (COM SINAL)
#   ldrb  r0, [0x02023D6B]    ;                            -> ARG 1
#   str   r6, [sp]            ;                            -> ARG 5 (pilha)
#   bl    __call_via_r5       ; o script, vindo da tabela
#   ldr   r3, [r4]            ; gBattleResources
#   ldr   r3, [r3, #0x14]     ; -> struct da IA
#   ldrb  r2, [r3, #1]        ; movesetIndex
#   strb  r0, [r3, #4]        ; score[indice] = r0  <- O RETORNO E A NOTA
#
# Tres coisas ficaram provadas por aqui:
#   - a ordem (banco, banco, golpe, nota) estava certa
#   - o retorno em r0 E a nota nova
#   - 0x02023D6B e o ATACANTE, nao o alvo (e o primeiro argumento)
#   - 0x090C9046 e um veneer `bx r5`, nao outra entrada da funcao
#
# ---------------------------------------------------------------- estado
#
# ONDE ISTO ESTA (10/12/2026)
#
# FUNCIONA: os tres scripts da IA executam de ponta a ponta no interpretador.
# Gastam de 2.000 a 12.000 instrucoes cada e TOMAM CAMINHOS DIFERENTES conforme
# o golpe — ou seja, estao de fato avaliando, nao saindo na porta. Isso era a
# parte dificil e esta feita.
#
# NAO FUNCIONA AINDA: todos devolvem a nota intacta (100), e o oraculo
# (rom/ia_oraculo.py) acusa 0/8 contra as notas capturadas do jogo.
#
# DESCARTADO POR MEDICAO, nao por suposicao:
#   - endereco dos scripts: lidos da propria tabela, conferem
#   - ordem dos argumentos: lida do chamador, confere
#   - r0 como retorno: o chamador grava r0 em score[indice], confere
#   - tabela de golpes: poder e tipo batem com o dado, entao o switch recebe
#     efeito valido (6 para Thunderbolt, 53 para Nasty Plot)
#   - 0x090757D0 nao e calculo de tipo, e leitura de HABILIDADE (+0x20)
#   - atacante em 0x02023D6B: testado 0 e 1, nao muda
#   - rastreio de TODA escrita de memoria durante a chamada: nenhuma escrita de
#     1 byte com o valor 102 que a ROM registrou
#
# O que sobra: estado GLOBAL que os scripts leem e o Cenario ainda nao monta —
# clima, gBattleTypeFlags, gCurrentMove, historico de golpes. O rastreio de
# procedencia resolve ponteiro nulo, mas um global que existe e esta ZERADO nao
# gera erro nenhum: a funcao le 0 e segue por um caminho que nao pontua.
#
# E a licao que vale para o resto: alocar bloco zerado as cegas CALA o erro e
# entrega dado errado, que e pior do que falhar.
#
# COMO VALIDAR quando passar: as 6413 decisoes capturadas no mGBA guardam as
# notas reais da ROM. Reproduzi-las aqui prova a execucao; o port em JS acerta
# 57,2% delas num teto de 82,5%.


def principal():
    r = IARom()
    print("Teste: Rotom-Frost contra Swampert, as notas dos quatro golpes.\n")
    golpes = [id_golpe(n) for n in ("Thunderbolt", "Blizzard", "Freeze-Dry", "Nasty Plot")]
    r.montar(id_esp("Rotom-Frost"), 35, golpes,
             id_esp("Swampert"), 36, [id_golpe("Bulldoze")])
    notas, erro = r.notas()
    if erro:
        print(f"não executou: {erro}")
        print("\nÉ informativo: diz qual script parou e onde. Os ponteiros que a IA")
        print("pede são resolvidos sozinhos pelo rastreio de procedência, então uma")
        print("falha aqui aponta para algo que o Cenario ainda não monta.")
        print(f"\nponteiros resolvidos até agora: {len(r.c.ponteiros)}")
        for a, b in list(r.c.ponteiros.items())[:10]:
            print(f"   0x{a:08X} -> 0x{b:08X}")
        return 1
    nome = lambda mv: CORE["moves"][str(mv)]["n"]
    for mv, n in zip(golpes, notas):
        print(f"   {nome(mv):16s} {n}")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
