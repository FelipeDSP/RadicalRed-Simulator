/* ia-calibrada.js — IA do chefe com o `_positives` implementado a partir do campo.
 *
 * O `ia.js:_positives` do app é um stub (`return nota`), e é a causa única de o
 * port empatar 3,73 golpes onde a ROM empata 1,25 — e dos 32,6% de fidelidade.
 * Aqui ele é implementado, com pesos AJUSTADOS a 2.804 observações de batalha
 * real contra a Whitney (ver `rrai-auto.csv`, `js/ajustar-positives.js`).
 *
 * Implementado FORA do motor do app, como subclasse plugada via `cfg.iaAlt`,
 * porque o `rr-core.json`/`ia.js` são do monotype-app e o APK depende deles.
 *
 * ── as regras genéricas (valem para qualquer golpe) ───────────────────────────
 * Cruzando predicados contra os desvios reais (`ajustar-positives.js`):
 *
 *   mata && mais rápido  -> +9    (68 de 115 observações)
 *   mata && mais lento   -> +8    (62 de 202)
 *   é o maior dano       -> +2    (204 de 352)
 *
 * ── e os bônus por efeito, lidos direto da tabela de desvios ──────────────────
 *   efeito  31 Air Slash      +16   (30 obs; é o maior bônus visto)
 *   efeito  32 Roost          +7    (100 obs)
 *   efeito  67 Thunder Wave   +6 / -10 se o alvo já tem status
 *   efeito  72 Psychic        +8
 *   efeito  97 Sleep Talk     -10   (44 de 49 — a IA considera ruim)
 *   efeito 110 Charge Beam    -15
 *   efeito 127 U-turn         -9    (84 de 91)
 *   efeito 211 Calm Mind      +5
 *
 * ── LIMITE CONHECIDO, e é o que impede chegar a 100% ──────────────────────────
 * Nenhum predicado separou limpo os desvios: toda linha da tabela cruzada tem
 * mistura. A causa não são as regras, é o ESTIMADOR DE DANO — "mata" pelo cálculo
 * do `batalha.js` não é "mata" pelo cálculo da ROM, então a condição dispara em
 * situações diferentes. Fechar esse resto exige chamar o dano da própria ROM
 * (estágio 2 do interpretador, inacabado).
 */
const fs = require("fs");
const path = require("path");
const { MOTOR } = require("./dados.js");
const { IA } = require(path.join(MOTOR, "ia.js"));

/* efeito de cada golpe, da ROM: gBattleMoves 0x091521D0, stride 12, effect em +0 */
const EFEITOS = (() => {
  const rom = fs.readFileSync(path.resolve(__dirname, "../../rom.gba"));
  const base = 0x091521D0 - 0x08000000;
  const out = new Uint8Array(1400);
  for (let i = 0; i < 1400; i++) out[i] = rom[base + i * 12];
  return out;
})();

const EF = {
  AIR_SLASH: 31, ROOST: 32, PARALISA: 67, PSIQUICO: 72,
  SLEEP_TALK: 97, CHARGE_BEAM: 110, PIVO: 127, CALM_MIND: 211,
  SONO: 1,
  /* achados pelo GABARITO (notas exatas da ROM, extraídas de fotos da RAM —
     ver rom/exportar-gabarito.js e js/calibrar-gabarito.js). Antes destes, o
     port dava 100 em todos eles e a ROM dava outra coisa, sempre a mesma. */
  SWORDS_DANCE: 50, BULK_UP: 208, ATAQUE_MENOS: 18, ATTRACT: 120,
  CAPTIVATE: 61, ODOR_SLEUTH: 113, SWAGGER: 118,
};

/* Família de PREPARAÇÃO: a ROM dá +5 e o port dava 0.
 *
 * Medido no gabarito, sem exceção na amostra: Bulk Up 105 em 4 de 4,
 * Swords Dance 105 em 2 de 2, Growl e Tearful Look 105, Attract 105. O
 * `CALM_MIND` já tinha esse +5 no port, mas só ele — a regra era da família
 * inteira e estava aplicada a um membro só.
 *
 * Amostra pequena (11 notas), então o +5 vai INCONDICIONAL: inventar a
 * condição do Calm Mind aqui seria extrapolar além do que o dado mostra. */
const PREPARO = new Set([EF.SWORDS_DANCE, EF.BULK_UP, EF.ATAQUE_MENOS, EF.ATTRACT,
                         EF.SWAGGER]);

class IACalibrada extends IA {
  /** @param B a Batalha, de onde vêm dano e velocidade (o IA base só tem Calc) */
  constructor(calc, rng, B) {
    super(calc, rng);
    this.B = B;
  }

  /* ESTRUTURA EXCLUSIVA, com retorno antecipado — e isso não foi escolha de
   * estilo, foi medição. A primeira versão SOMAVA o bônus do efeito ao genérico
   * e estourava: Air Slash saía 125 onde a ROM dá 109 ou 116. Os desvios reais
   * são sempre UM valor (+9 ou +16, nunca +25), então as regras se excluem. Casa
   * com o `return` antecipado que aparece no prólogo do Positives, em 0x090D11B4.
   *
   * Ordem: genérico de dano primeiro; só quem não disparou ali cai no switch. */
  _positives(atk, def, golpe, nota, estado) {
    const B = this.B;
    if (!B || !golpe) return nota;
    const ef = EFEITOS[golpe.id] !== undefined ? EFEITOS[golpe.id] : -1;

    /* Pivô ANTES do genérico. O U-turn levava +9 do genérico quando nocauteava,
     * mas a ROM dá -9 em 84 de 91 observações — a penalidade vence. Deixar o
     * genérico primeiro produzia 109 onde a ROM dá 91. */
    /* O -9 veio do U-turn na Whitney (84 de 91), mas o Volt Switch do Surge tem
     * o mesmo efeito 127 e nota 100 na ROM. Regra larga demais; PIVO9=0 desliga. */
    if (ef === EF.PIVO) {
      /* Hipótese sob teste: o -9 vale para pivô FÍSICO (U-turn, 84 de 91 na
       * Whitney) e não para o especial (Volt Switch, nota 100 no Surge).
       * PIVO9=0 desliga tudo, PIVO9=todos aplica a todos. */
      const m = process.env.PIVO9;
      if (m === "0") { /* sem penalidade */ }
      else if (m === "todos") return nota - 9;
      else if (golpe.c === 0) return nota - 9;      // só físico
    }

    /* ---- genérico: dano ---- */
    if (golpe.c !== 2) {
      const dano = B.danoMedio(atk, golpe, def);
      let maior = 0;
      for (const g of atk.golpes) {
        if (!g || g.c === 2 || g.pp <= 0) continue;
        const d = B.danoMedio(atk, g, def);
        if (d > maior) maior = d;
      }
      if (dano >= def.hp) {
        return nota + (B.velocidade(atk) > B.velocidade(def) ? 9 : 8);
      }
      if (dano > 0 && dano >= maior) return nota + 2;
    }

    /* ---- fallback por efeito: só para quem não disparou acima ----
     * Conservador de propósito. Nos dados, o desvio MAIS COMUM da maioria dos
     * efeitos é zero (Charge Beam: 191 de 271 em zero), e a primeira versão
     * aplicava penalidade fixa, o que gerou o maior erro da tabela (3676). Onde
     * eu não sei a condição, não mexo. */
    switch (ef) {
      case EF.AIR_SLASH:
        /* O +16 veio do Air Slash na Whitney, mas o efeito 31 é "chance de
         * flinch" e o Rock Slide do Surge tem o MESMO efeito e nota 100 — só 141
         * acertos em 5.762 com o +16 fixo. A diferença é que quem usava Air Slash
         * era o Togekiss, com Serene Grace (dobra o secundário). O bônus é da
         * habilidade, não do efeito. SG31=0 desliga para comparar. */
        if (process.env.SG31 === "0") return nota;
        return (atk.hab === "Serene Grace") ? nota + 16 : nota;
      case EF.PSIQUICO:
        /* 0×81 contra +8×74: praticamente empate nos dados. PSIQ_MAIS=1 testa a
         * outra escolha. */
        return process.env.PSIQ_MAIS ? nota + 8 : nota;
      case EF.ROOST: {
        /* O `+7` aparece em TODAS as faixas de HP, meio a meio com o zero, então
         * HP não é o discriminador — só o `-10` tem sinal, concentrado em HP
         * cheio (27 de 48). Fora disso devolvo 0 porque é o que custa menos:
         * aplicar `+7` sempre erra 819 pontos, não aplicar erra 644. */
        const pct = (100 * atk.hp) / atk.maxhp;
        if (pct >= 100) return nota - 10;
        return nota;
      }
      case EF.PARALISA: {
        /* O -10 do alvo ja com status e do NEGATIVES (ia.js ja aplica); somar
           de novo dava 80 onde a ROM da 90 (gabarito da Erika: 23 de 23 notas).
           O bonus e o AI_PARALYZE_CHECKS do CFRU: +6 se, paralisado, o alvo
           passa a ser mais lento que eu (defSpeed >= atkSpeed && defSpeed/2 <
           atkSpeed); senao +5. Slowbro (45) vs Urshifu (104): 105 na ROM. */
        if (def.status) return nota;
        const vA = B.velocidade(atk), vD = B.velocidade(def);
        return nota + ((vD >= vA && vD / 2 < vA) ? 6 : 5);
      }
      case EF.SLEEP_TALK:
        return nota - 10;                                   // 44 de 49
      case EF.CALM_MIND: {
        const temEsp = atk.golpes.some((g) => g && g.c === 1 && g.p > 0);
        return (temEsp && atk.estagios.spa < 6) ? nota + 5 : nota;
      }
      case EF.SONO:
        return def.status ? nota - 10 : nota + 8;
      /* Captivate 90 e Odor Sleuth 91, uma amostra cada. Entram porque o desvio
         é grande (-10 e -9) e o port dava 100 nos dois; se mais dado mostrar
         outra coisa, o gabarito acusa. */
      case EF.CAPTIVATE:
        return nota - 10;
      case EF.ODOR_SLEUTH:
        return nota - 9;
      default:
        if (PREPARO.has(ef)) return nota + 5;
        return nota;
    }
  }
}

/** fábrica para `cfg.iaAlt` do Ambiente */
const calibrada = (B) => new IACalibrada(B.C, B.rng, B);

module.exports = { IACalibrada, calibrada, EFEITOS };
