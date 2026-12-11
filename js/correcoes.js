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

/* Sturdy: sobrevive com 1 HP ao golpe que mataria, estando com HP cheio.
 *
 * O motor não conhece a habilidade — `Sturdy` tem ZERO ocorrências em
 * `monotype-app/motor/`. Importa agora porque a **Erika** abre com
 * Ogerpon-Cornerstone de Sturdy: sem isto a rede aprende que dá para matá-lo de
 * um golpe, e no jogo ele fica com 1 HP e revida.
 *
 * Mold Breaker (e Teravolt/Turboblaze) ignoram Sturdy, e a Hawlucha da própria
 * Erika tem Mold Breaker — então a checagem fica, mesmo que no time do dono
 * nenhum a tenha.
 *
 * Entra pelo `_dano` de propósito: assim a IA do chefe também passa a saber que
 * não consegue o abate, que é o que a ROM sabe pelo cálculo dela.
 */
const QUEBRA_MOLDE = new Set(["Mold Breaker", "Teravolt", "Turboblaze"]);

function sturdy(B) {
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, crit, espalhado) => {
    const r = orig(a, g, d, roll, crit, espalhado);
    if (d && d.hab === "Sturdy" && d.hp === d.maxhp && r.dano >= d.hp
        && !(a && QUEBRA_MOLDE.has(a.hab))) {
      return Object.assign({}, r, { dano: Math.max(0, d.hp - 1) });
    }
    return r;
  };
  B._efSturdy = true;
  return B;
}

/* Pinça: Overgrow, Blaze, Torrent e Swarm dão 1,5x ao tipo da habilidade
 * quando o usuário está com 1/3 de HP ou menos.
 *
 * Também ZERO ocorrências no motor, as quatro. Importa na Erika pelo Sceptile
 * de Overgrow: Grass bate 2x em quase todo o time do dono, e um Sceptile
 * machucado passa a bater 3x o que o simulador mostrava. Sem isto a rede
 * aprende a deixar o Sceptile vivo com pouco HP.
 */
const PINCA = { Overgrow: 12, Blaze: 10, Torrent: 11, Swarm: 6 };

function pinca(B) {
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, crit, espalhado) => {
    const r = orig(a, g, d, roll, crit, espalhado);
    const t = a && PINCA[a.hab];
    if (t != null && g && g.t === t && r.dano > 0 && a.hp * 3 <= a.maxhp) {
      return Object.assign({}, r, { dano: Math.floor(r.dano * 1.5) });
    }
    return r;
  };
  B._efPinca = true;
  return B;
}

/* Máscaras do Ogerpon: ×1,2 em todo golpe do Ogerpon que segura a sua máscara,
 * e o Ivy Cudgel muda de TIPO conforme a forma.
 *
 * Medido na ROM sobre uma foto (rom/comparar-build.py e sondas): Knock Off,
 * Power Whip, U-turn e Ivy Cudgel saem 1,17-1,21x com a Cornerstone Mask (1,2
 * com arredondamento de inteiro). O Ivy Cudgel do Ogerpon-Cornerstone bate 2x
 * em Fire/Flying e 0,5x em Fighting/Steel — é ROCK — e isso vale MESMO SEM a
 * máscara: o tipo é da forma, não do item. O motor tinha Ivy Cudgel como Grass
 * e sem o 1,2: contra o Urshifu (Fighting/Water) isso dava 3,3x a mais.
 *
 * Importa porque a Erika ABRE com esse Ogerpon.
 */
const MASCARAS = {
  "Ogerpon-Cornerstone": { item: "Cornerstone Mask", tipo: 5 },   // Rock
  "Ogerpon-Wellspring":  { item: "Wellspring Mask",  tipo: 11 },  // Water
  "Ogerpon-Hearthflame": { item: "Hearthflame Mask", tipo: 10 },  // Fire
  "Ogerpon":             { item: "Teal Mask",        tipo: 12 },  // Grass
};

function mascaraOgerpon(B) {
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, crit, espalhado) => {
    const forma = a && MASCARAS[a.nome];
    if (!forma || !g) return orig(a, g, d, roll, crit, espalhado);
    /* o tipo do Ivy Cudgel segue a forma; o resto do golpe fica igual */
    const golpe = g.n === "Ivy Cudgel" && g.t !== forma.tipo ? Object.assign({}, g, { t: forma.tipo }) : g;
    const r = orig(a, golpe, d, roll, crit, espalhado);
    if (r.dano > 0 && a.item === forma.item) {
      return Object.assign({}, r, { dano: Math.floor(r.dano * 1.2) });
    }
    return r;
  };
  B._efMascara = true;
  return B;
}

/* Punk Rock: ×1,3 em golpe de som.
 *
 * Lista PERGUNTADA à ROM (rom/golpes-som.json): 18 golpes, todos em 1,3x, com
 * o alvo em 9999 HP para o teto de HP não esconder nenhum — a primeira sonda
 * perdeu o Overdrive justamente por isso. A Toxtricity da Erika tem Punk Rock e
 * Boomburst/Overdrive. (A metade do dano de som RECEBIDO não entra: não medida.)
 */
const SOM = require("../rom/golpes-som.json");

function punkRock(B) {
  const som = new Set(SOM.nomes);
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, crit, espalhado) => {
    const r = orig(a, g, d, roll, crit, espalhado);
    if (a && a.hab === "Punk Rock" && g && r.dano > 0 && som.has(g.n)) {
      return Object.assign({}, r, { dano: Math.floor(r.dano * SOM.fator) });
    }
    return r;
  };
  B._efPunkRock = true;
  return B;
}

/* Rindo Berry: corta pela metade UM golpe de Grass super efetivo, e some.
 *
 * O motor só modela a Wacan (Electric). O dono tem dez Rindo no PC e o próximo
 * chefe é a Erika, onde cada Pokémon dele toma 2× ou 4× de Grass — é o item
 * mais relevante que ele possui para essa luta e não existia no simulador.
 * Mesma regra da Wacan em batalha.js: só com efetividade > 1, consumida só em
 * execução real (`crit` verdadeiro), nunca na estimativa da IA.
 */
const BERRIES_TIPO = { "Rindo Berry": 12 };   // 12 = Grass (conferido em core.types)

function berriesResistencia(B) {
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, crit, espalhado) => {
    const r = orig(a, g, d, roll, crit, espalhado);
    const t = d && d.item && BERRIES_TIPO[d.item];
    if (t != null && g && g.t === t && r.dano > 0 && r.ef > 1 && !d.berryUsada) {
      const out = Object.assign({}, r, { dano: Math.floor(r.dano * 0.5) });
      if (crit) { d.berryUsada = true; d.item = null; }
      return out;
    }
    return r;
  };
  B._efBerries = true;
  return B;
}

/* Golpes especiais que usam a DEFESA do alvo: Secret Sword, Psyshock, Psystrike.
 *
 * O motor usa Sp.Def para todo golpe especial. Na luta real contra a Erika o
 * Secret Sword do Keldeo tirou ~45% do Ogerpon-Cornerstone por golpe; o
 * simulador previa 86% — o Ogerpon tem 184 de Defesa base e 96 de Sp.Def. O
 * mesmo já aparecia no comparar-build (Secret Sword do Iron Crown 2,9×).
 * Dano é inversamente proporcional ao stat defensivo, então basta reescalar.
 */
const USA_DEF = new Set(["Secret Sword", "Psyshock", "Psystrike"]);

function golpesPelaDefesa(B) {
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, crit, espalhado) => {
    const r = orig(a, g, d, roll, crit, espalhado);
    if (g && USA_DEF.has(g.n) && g.c === 1 && r.dano > 0 && d) {
      const spd = B.statEfetivo(d, "spd"), def = B.statEfetivo(d, "def");
      if (spd > 0 && def > 0) return Object.assign({}, r, { dano: Math.floor(r.dano * spd / def) });
    }
    return r;
  };
  B._efGolpesDef = true;
  return B;
}

/* Grassy Seed + Unburden — a dupla da Hawlucha da Erika.
 *
 * Grassy Seed: ao entrar em terreno de grama, +1 Def e o item some. Na luta
 * real o Ice Punch do Swampert tirou 32-34% dela; o simulador dizia 49% —
 * exatamente 2/3, a assinatura do +1 Def. Unburden: com o item consumido, a
 * velocidade DOBRA — foi assim que ela passou na frente do Gyarados e do
 * Swampert e fechou a luta. O motor não tinha nenhum dos dois.
 */
const SEMENTES = { "Grassy Seed": "grama", "Electric Seed": "eletrico", "Psychic Seed": "psiquico", "Misty Seed": "nevoa" };
const SEMENTE_STAT = { "Grassy Seed": "def", "Electric Seed": "def", "Psychic Seed": "spd", "Misty Seed": "spd" };

function sementesEUnburden(B) {
  const entrar = B.entrarEmCampo.bind(B);
  B.entrarEmCampo = (m) => {
    const antes = m.entrou;
    entrar(m);
    if (antes || !m || !m.item || !SEMENTES[m.item]) return;
    if (B.campo.terrenoAtivo() === SEMENTES[m.item]) {
      const k = SEMENTE_STAT[m.item];
      m.estagios[k] = Math.min(6, (m.estagios[k] || 0) + 1);
      B._reg(`${m.nome} usou ${m.item}: ${k} +1`);
      m.item = null;
      m.itemConsumido = true;
    }
  };
  const vel = B.velocidade.bind(B);
  B.velocidade = (m) => {
    let v = vel(m);
    if (m && m.hab === "Unburden" && m.itemConsumido) v *= 2;
    return v;
  };
  B._efSementes = true;
  return B;
}

/** todas as correções medidas, de uma vez */
function instalar(B) {
  sharpness(B);
  sturdy(B);
  pinca(B);
  mascaraOgerpon(B);
  punkRock(B);
  berriesResistencia(B);
  golpesPelaDefesa(B);
  sementesEUnburden(B);
  return B;
}

module.exports = { sharpness, sturdy, pinca, mascaraOgerpon, punkRock, berriesResistencia, golpesPelaDefesa, sementesEUnburden, instalar, CORTE, PINCA, MASCARAS, SOM, BERRIES_TIPO };
