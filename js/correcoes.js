/* correcoes.js — correções do motor que vivem AQUI, não no motor.
 *
 * Regra 1 do projeto: nada em `monotype-app/motor/` é modificado — um APK em
 * produção depende dele. Então toda divergência medida contra a ROM entra por
 * envolvimento de `B._dano`, que é o ponto único por onde passam o dano real, o
 * `danoMedio` e o `danoEsperado` — inclusive os que a IA usa para decidir.
 *
 * O mesmo padrão do `_corrigirFreezeDry` no env.js. A diferença é que isto fica
 * em módulo: os comparadores de gabarito montam uma `Batalha` crua, sem env, e
 * precisam das mesmas correções — senão medem a fidelidade de um motor que o
 * treino não usa.
 */
const CORTE = require("../rom/golpes-corte.json");

/* Sharpness: 1,5x em golpe de corte.
 *
 * ACHADO POR MEDIÇÃO, não por memória da geração 9. O `js/calibrar-dano.js`
 * mostrou o motor em 0,65-0,70x contra a ROM nos três golpes do Kleavor e no
 * Tachyon Cutter do Iron Crown — os dois com Sharpness, e 1/1,5 = 0,667.
 *
 * A lista de golpes de corte não está nas flags de `gBattleMoves + 8`
 * (X-Scissor e Waterfall têm flags idênticas). Ela foi PERGUNTADA à ROM:
 * `rom/sondar-habilidade.py` roda o cálculo de dano dela com e sem a
 * habilidade e lê o efeito na razão. 29 golpes, todos em 1,5x.
 *
 * Por que importa no treino: Kleavor, Scyther e Iron Crown carregam golpe de
 * corte, e sem isto a rede treina contra um atacante 1,5x mais fraco do que o
 * do jogo — aprende a sobreviver a um golpe que no jogo mata.
 */
function sharpness(B) {
  const corte = new Set(CORTE.nomes);
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, crit, espalhado) => {
    const r = orig(a, g, d, roll, crit, espalhado);
    if (a && a.hab === "Sharpness" && g && r.dano > 0 && corte.has(g.n)) {
      return Object.assign({}, r, { dano: Math.floor(r.dano * CORTE.fator) });
    }
    return r;
  };
  B._efSharpness = true;
  return B;
}

/** todas as correções medidas, de uma vez */
function instalar(B) {
  sharpness(B);
  return B;
}

module.exports = { sharpness, instalar, CORTE };
