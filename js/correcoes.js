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

/* ===== Troca de Pokémon da IA: o `ShouldSwitch` do CFRU inteiro =====
 *
 * MEDIDO em 17 lutas reais contra a Erika (`js/conferir-troca-real.js`, dado
 * de `ponte/diario.jsonl`): ela fez 32 trocas voluntárias e o `ia.js` do motor
 * previu ZERO; quem entra depois de uma queda, o motor acertou 57%. A
 * fidelidade de 69,8% que o projeto reportava era de GOLPE — a troca nunca
 * tinha sido medida, e é ela que decide a luta: a Erika tira o Sceptile inteiro
 * quando o Urshifu entra, guarda a Kartana para a Primarina e sai com o
 * Slowbro a 13%.
 *
 * O motor porta 2 das 14 checagens do `ShouldSwitch` (`cfru/ai_switching.c`).
 * Aqui vão as que valem para batalha simples com IA esperta, NA ORDEM do
 * original: absorver o golpe previsto, só golpes ruins, dano secundário,
 * evitar morte, ataque rebaixado e GUARDAR O SWEEPER — esta última é a que
 * explica as três trocas da Erika e não existia no port. Também o
 * `CalcMostSuitableMonToSwitchInto` completo (velocidade com `>=`, Revenge
 * Kill só por Moxie/prioridade, desempate sorteado) e o `ShouldPivot`, que é
 * como a IA decide usar U-turn/Volt Switch em vez de trocar na mão.
 *
 * Previsão de golpe: a IA pontua os golpes do adversário com os próprios
 * scripts (`PredictMovesForBanks`), e prevê TROCA se a melhor nota ficar
 * abaixo de 100. É o que `prever()` faz, pela `_script` da IA calibrada.
 *
 * APROX (não portado, documentado): Wish, Perish Song, Wonder Guard, Natural
 * Cure/Regenerator, Yawn, sono, golpe travado, Destiny Bond, hazards na
 * entrada, dano de contato (opção C), Choice lock, Disguise. Nenhum deles
 * aparece no time da Erika nem no do dono.
 */
const path = require("path");
const { MOTOR } = require("./dados.js");
const { SW, SWF, ABSORVE } = require(path.join(MOTOR, "ia.js"));

const PIVO_RAPIDO = new Set(["U-turn", "Volt Switch", "Flip Turn"]);
const MOXIE = new Set(["Moxie", "Beast Boost", "Chilling Neigh", "Grim Neigh", "Soul-Heart"]);
const ABSORVE_TIPO = {
  Fire: ["Flash Fire"],
  Electric: ["Volt Absorb", "Lightningrod", "Lightning Rod", "Motor Drive"],
  Water: ["Water Absorb", "Dry Skin", "Storm Drain"],
  Grass: ["Sap Sipper"],
};
const ABSORVE_HP = new Set(["Volt Absorb", "Water Absorb", "Dry Skin"]);
const CURA_T = new Set(["Recover", "Roost", "Soft-Boiled", "Milk Drink", "Slack Off", "Morning Sun",
  "Synthesis", "Moonlight", "Shore Up", "Heal Order", "Rest", "Purify", "Jungle Healing",
  "Lunar Blessing", "Life Dew", "Wish", "Swallow", "Strength Sap"]);
const SETUP_OFENSIVO = new Set(["Swords Dance", "Howl", "Meditate", "Sharpen", "Hone Claws", "Bulk Up",
  "Dragon Dance", "Victory Dance", "Nasty Plot", "Calm Mind", "Tail Glow", "Quiver Dance", "Growth",
  "Work Up", "Shell Smash", "Shift Gear", "Coil", "Belly Drum", "Clangorous Soul", "No Retreat",
  "Tidy Up", "Minimize", "Double Team", "Curse", "Geomancy", "Fillet Away"]);
const SOBE_QUALQUER = new Set([...SETUP_OFENSIVO, "Agility", "Rock Polish", "Autotomize", "Iron Defense",
  "Amnesia", "Cosmic Power", "Acid Armor", "Barrier", "Stockpile", "Defend Order", "Cotton Guard",
  "Harden", "Withdraw", "Defense Curl", "Charge", "Focus Energy"]);
const DRENA = new Set(["Absorb", "Mega Drain", "Giga Drain", "Drain Punch", "Horn Leech", "Draining Kiss",
  "Oblivion Wing", "Parabolic Charge", "Leech Life", "Dream Eater", "Bitter Blade", "Matcha Gotcha"]);
const HAZARD = new Set(["Stealth Rock", "Spikes", "Toxic Spikes", "Sticky Web", "Stone Axe", "Ceaseless Edge"]);
const TELA = new Set(["Reflect", "Light Screen", "Aurora Veil"]);
const FAZE = new Set(["Roar", "Whirlwind", "Dragon Tail", "Circle Throw"]);
const HAZE = new Set(["Haze", "Clear Smog"]);
const CLERIGO = new Set(["Wish", "Heal Bell", "Aromatherapy", "Lunar Blessing"]);
const PROTECAO = new Set(["Protect", "Detect", "King's Shield", "Spiky Shield", "Baneful Bunker", "Obstruct",
  "Silk Trap", "Burning Bulwark", "Endure"]);
const PRENDE = new Set(["Mean Look", "Block", "Spider Web", "Fairy Lock", "Bind", "Wrap", "Fire Spin",
  "Whirlpool", "Sand Tomb", "Clamp", "Magma Storm", "Infestation", "Snap Trap", "Thunder Cage"]);
const DANADOR = new Set(["sweeper_kill", "sweeper_setup", "sweeper_status", "sweeper_telas"]);
/* o que o ShouldPivot devolve */
const PIVO = { NAO: 0, TENTAR: 1, SIM: 2, JA: 3 };
const PIVO_BONUS = { sweeper_kill: 3, sweeper_setup: 9, sweeper_status: 9, stall: 9, baton: 9,
  clerigo: 7, sweeper_telas: 7, suporte_telas: 7, faze: 4, hazards: 3 };

/** PredictFightingStyle, batalha simples: a "classe" de um Pokémon pelos golpes */
function classeDeLuta(m) {
  let ataques = 0, hazards = 0, telas = 0, status = 0, sobe = false, faze = false, semente = false, protecao = false;
  for (const g of m.golpes) {
    if (!g) continue;
    const n = g.n;
    if (n === "Baton Pass") return "baton";
    if (FAZE.has(n)) faze = true;
    else if (HAZE.has(n)) return "faze";
    else if (CLERIGO.has(n)) return "clerigo";
    else if (TELA.has(n)) telas++;
    else if (n === "Leech Seed") semente = true;
    else if (PROTECAO.has(n)) protecao = true;
    else if (PRENDE.has(n)) return "stall";
    if (g.c !== 2) ataques++;
    if (SOBE_QUALQUER.has(n)) sobe = true;
    else if (HAZARD.has(n)) hazards++;
    else if (g.c === 2) status++;
  }
  if (telas >= 2) return ataques >= 2 ? "sweeper_telas" : "suporte_telas";
  if (hazards >= 1) return faze ? "faze" : "hazards";
  if (ataques >= 3) return sobe ? "sweeper_setup" : (status > 0 || faze) ? "sweeper_status" : "sweeper_kill";
  if (semente && protecao) return "stall";
  if (ataques >= 2 && (sobe || status > 0 || faze)) return sobe ? "sweeper_setup" : "sweeper_status";
  return "stall";
}

function trocaCfru(B) {
  const ia = B.ia;
  const C = B.C;
  const rng = () => B.rng();
  const vel = (m) => B.velocidade(m);
  const dano = (a, g, d) => B.danoMedio(a, g, d);
  const maiorDano = (a, d) => B.maiorDano(a, d);
  const vivo = (m) => !!m && m.vivo();
  const danosos = (m) => m.golpes.filter((g) => g && g.c !== 2 && g.pp > 0);
  const temFisico = (m) => m.golpes.some((g) => g && g.c === 0 && g.p > 0 && g.pp > 0);
  const temEspecial = (m) => m.golpes.some((g) => g && g.c === 1 && g.p > 0 && g.pp > 0);
  const pr = (g) => (g ? (g.pr || 0) : 0);
  const mata = (a, d) => vivo(a) && vivo(d) && maiorDano(a, d) >= d.hp;
  const mata2 = (a, d) => vivo(a) && vivo(d) && maiorDano(a, d) * 2 >= d.hp;
  /* CanKnockOutWithoutMove */
  const mataSem = (a, d, g) => danosos(a).some((x) => x !== g && dano(a, x, d) >= d.hp);
  /* MoveWouldHitBeforeOtherMove: prioridade, depois velocidade */
  const bateAntes = (gA, a, gD, d) => {
    if (!gD) { if (pr(gA) > 0) return true; }
    else { if (pr(gA) > pr(gD)) return true; if (pr(gD) > pr(gA)) return false; }
    return vel(a) > vel(d);
  };
  const resisteTudo = (foe, m) => danosos(foe).every((g) => dano(foe, g, m) < m.hp / 3);
  const estatOfensivoUtil = (m) => (m.estagios.atk > 0 && temFisico(m)) || (m.estagios.spa > 0 && temEspecial(m))
    || m.estagios.spe > 0 || (m.hab === "Unburden" && !!m.itemConsumido);
  const algumEstagioAcima = (m, k) => Object.values(m.estagios).some((v) => v > k);
  const temSetup = (m) => m.golpes.some((g) => g && g.pp > 0 && SETUP_OFENSIVO.has(g.n));
  const temCura = (m) => m.golpes.some((g) => g && g.pp > 0 && CURA_T.has(g.n));
  const temProtecao = (m) => m.golpes.some((g) => g && g.pp > 0 && PROTECAO.has(g.n));
  const maisForteDrena = (a, d) => {
    let melhor = null, md = -1;
    for (const g of danosos(a)) { const x = dano(a, g, d); if (x > md) { md = x; melhor = g; } }
    return !!melhor && DRENA.has(melhor.n);
  };
  const sashOuSturdy = (d, a) => d.hp === d.maxhp && (d.item === "Focus Sash" || d.hab === "Sturdy"
    || ((d.hab === "Multiscale" || d.hab === "Shadow Shield") && a.hab !== "Mold Breaker"));
  const imune = (g, m) => C.efetividade(g.t, m.tipos) === 0 || ABSORVE[m.hab] === C.nomeTipo(g.t);
  /* FastPivotingMoveInMovesetThatAffects */
  const pivoRapido = (a, d, gD) => a.golpes.some((g) => g && g.pp > 0 && PIVO_RAPIDO.has(g.n)
    && !(g.c !== 2 && imune(g, d)) && bateAntes(g, a, gD, d));

  /* PredictMovesForBanks: a IA pontua os golpes de `a` contra `d` com os
     próprios scripts (Negatives + Positives, flags 7). Melhor nota < 100 =
     prevê troca (null). Empate sorteado, como lá. */
  const prever = (a, d) => {
    if (!vivo(a) || !vivo(d)) return null;
    const est = B.estadoIA || {};
    const notas = a.golpes.map((g) => (g && g.pp > 0 ? 100 : 0));
    for (let i = 0; i < notas.length; i++) {
      if (notas[i] <= 0) continue;
      let v = ia._script(0, a, d, a.golpes[i], notas[i], 7, est);
      v = ia._script(2, a, d, a.golpes[i], v, 7, est);
      notas[i] = v;
    }
    let max = -1, emp = [];
    for (let i = 0; i < notas.length; i++) {
      if (!a.golpes[i]) continue;
      if (notas[i] > max) { max = notas[i]; emp = [i]; } else if (notas[i] === max) emp.push(i);
    }
    if (max < 100 || !emp.length) return null;
    return a.golpes[emp[Math.floor(rng() * emp.length)]];
  };

  const recuperacaoPassiva = (m) => {
    let r = 0;
    const seize = Math.max(1, Math.floor(m.maxhp / 16));
    const poison = m.tipos.some((t) => C.nomeTipo(t) === "Poison");
    if (m.item === "Leftovers") r += seize;
    else if (m.item === "Black Sludge") r += poison ? seize : -Math.max(1, Math.floor(m.maxhp / 8));
    if (m.hab === "Poison Heal" && (m.status === "psn" || m.status === "tox")) r += Math.max(1, Math.floor(m.maxhp / 8));
    if (B.campo.terrenoAtivo() === "grama" && B.aterrado(m)) r += seize;
    return r;
  };
  /* Regenerator cura 1/3 ao sair; Natural Cure limpa o status. O motor nao tem
     nenhum dos dois - e o Slowbro-Galar da Erika tem Regenerator: saiu a 19 de HP
     e a party na RAM mostrava 69 (foto-031). */
  const aoSair = (m) => {
    if (!m) return;
    if (m.hab === "Regenerator") { m.cura(m.maxhp / 3); B._reg(m.nome + " regenerou ao sair"); }
    if (m.hab === "Natural Cure" && m.status) { m.status = null; m.sonoTurnos = 0; m.toxN = 0; }
  };

  /* ---- CalcMostSuitableMonToSwitchInto, batalha simples ---- */
  ia.melhorTroca = (banco, foe, ctx) => {
    const n = banco.length;
    const notas = new Array(n).fill(-1), flags = new Array(n).fill(0);
    let melhor = -1, segundo = -1, ultimoValido = -1;
    const morreF = (k) => !!(flags[k] & SWF.FAINTS_FROM_FOE);
    for (let i = 0; i < n; i++) {
      const m = banco[i];
      if (!vivo(m)) continue;
      if (m.status === "slp" && m.sonoTurnos > 1) continue;      // dormindo e não acorda já
      ultimoValido = i;
      if (!m.golpes.some((g) => g && g.pp > 0)) { notas[i] = -1; continue; }
      let nota = 0, fl = 0;
      if (vel(m) >= vel(foe)) { nota += SW.OUTSPEEDS; fl |= SWF.OUTSPEEDS; }

      /* OFENSIVA DA RESERVA: a ROM do Radical Red NÃO a credita. Medido com a
       * própria função da ROM (0x090D7168) rodando sobre 40 fotos de decisões
       * reais da Erika (`rom/troca_foto.py`): KO_FOE, REVENGE_KILL e CAN_2HKO
       * nunca aparecem nas flags — só OUTSPEEDS (64), RESIST_ALL (2), WALLS (8)
       * e FAINTS (128). E é isso que explica as escolhas reais: Sceptile e não
       * Kartana contra o Empoleon, Hawlucha e não Toxtricity contra o Gyarados,
       * Slowbro (resiste tudo) quando o Sceptile sai do Urshifu. Com o crédito
       * do CFRU, a Kartana (mata e é mais rápida) venceria todas — e no jogo
       * ela nunca foi a escolhida. `SEM_OFENSIVA_RESERVA=0` religa o CFRU. */
      const ds = danosos(m);
      if (process.env.SEM_OFENSIVA_RESERVA === "0") {
        const meuMax = ds.length ? Math.max(...ds.map((g) => dano(m, g, foe))) : 0;
        if (ds.length && meuMax >= foe.hp) {
          nota += SW.KO_FOE; fl |= SWF.KO_FOE;
          if (MOXIE.has(m.hab)) { nota += SW.REVENGE_KILL; fl |= SWF.REVENGE_KILL; }
          else if (ds.some((g) => pr(g) > 0 && dano(m, g, foe) >= foe.hp)) {
            nota += SW.REVENGE_KILL; fl |= SWF.REVENGE_KILL;
            if (!(fl & SWF.OUTSPEEDS)) { nota += SW.OUTSPEEDS; fl |= SWF.OUTSPEEDS; }
          }
        } else if (ds.some((g) => dano(m, g, foe) >= foe.hp / 2)) {
          nota += SW.CAN_2HKO; fl |= SWF.CAN_2HKO;
        }
      }

      /* defensiva: golpes de prioridade primeiro. Os limiares de 2HKO/3HKO
       * somam a RECUPERACAO PASSIVA da reserva (GetMonPassiveRecovery: Leftovers,
       * Black Sludge em Poison, Grassy Terrain no chao) - e o que faz o Slowbro
       * da Erika "resistir tudo" do Urshifu na ROM (foto-031: 17/f2) quando o
       * dano cru diria 3HKO. */
      let morre = false, fraco = false, normais = 0, fis = false, esp = false;
      const recup = recuperacaoPassiva(m);
      const golpesFoe = danosos(foe).slice().sort((a, b) => (pr(b) > 0 ? 1 : 0) - (pr(a) > 0 ? 1 : 0));
      for (const g of golpesFoe) {
        if (g.c === 0) fis = true; else esp = true;
        /* a ROM estima com ~93% do dano; o danoMedio (92,5%) erra por 1 nos
           limiares — Ice Punch na Toxtricity dava 49 (resiste) onde a ROM dá 50
           (3HKO), e no Slowbro 33 onde 36 viraria 3HKO. 0,93 fecha os dois. */
        const d = B._dano(foe, g, m, 0.93, false).dano;
        if (d >= m.hp) {
          morre = true;
          if ((fl & SWF.OUTSPEEDS) && pr(g) > 0) fl &= ~SWF.OUTSPEEDS;
          break;
        }
        if (m.hp + recup <= d * 2) fraco = true;
        else if (m.hp + recup * 2 <= d * 3) normais++;
      }
      const baixa = (x) => { nota = nota >= x ? nota - x : 0; };
      if (morre) {
        if (!(fl & SWF.OUTSPEEDS)) { fl |= SWF.FAINTS_FROM_FOE; baixa(SW.DEC_FAINTS_FROM_FOE); }
        else if (!(fl & SWF.KO_FOE)) baixa(SW.DEC_FAINTS_BUT_OUTSPEEDS);
        else baixa(SW.DEC_WEAK_TO_MOVE);
      } else if (fraco) baixa(SW.DEC_WEAK_TO_MOVE);
      else if (!normais) { nota += SW.RESIST_ALL_MOVES; fl |= SWF.RESIST_ALL; }
      else {
        let naoMuralha = false;
        if (fis && m.st.def <= ctx.statEfetivo(foe, "atk")) naoMuralha = true;
        else if (esp && m.st.spd <= ctx.statEfetivo(foe, "spa")) naoMuralha = true;
        if (!naoMuralha) { nota += SW.WALLS_FOE; fl |= SWF.WALLS_FOE; }
      }
      notas[i] = nota; flags[i] = fl;

      const morreEu = !!(fl & SWF.FAINTS_FROM_FOE);
      if (melhor < 0 || nota > notas[melhor]
        || (nota === notas[melhor] && morreF(melhor) && !morreEu)
        || (nota === notas[melhor] && !morreF(melhor) && !morreEu && rng() < 0.5)) {
        segundo = melhor; melhor = i;
      } else if (segundo < 0 || nota > notas[segundo]
        || (nota === notas[segundo] && morreF(segundo) && !morreEu)
        || (nota === notas[segundo] && !morreF(segundo) && !morreEu && rng() < 0.5)) {
        segundo = i;
      }
    }
    if (melhor < 0) melhor = ultimoValido;
    return {
      melhor, segundo,
      nota: melhor >= 0 ? Math.max(0, notas[melhor]) : 0,
      flagsMelhor: melhor >= 0 ? flags[melhor] : 0,
      flagsSegundo: segundo >= 0 ? flags[segundo] : 0,
      notas, flags,
    };
  };

  /* PredictedMoveWontDoTooMuchToMon / PredictedMoveWontKOMon */
  const naoSofreMuito = (m, foe, fl, gFoe) => {
    if (fl & SWF.FAINTS_FROM_FOE) return false;
    if (!gFoe || gFoe.c === 2 || gFoe.n === "Pursuit") return true;
    if (fl & SWF.RESIST_ALL) return true;
    if (gFoe.n === "Sucker Punch") return true;
    const d = dano(foe, gFoe, m);
    if (d >= m.hp) return false;
    if (d * 2 < m.hp) return true;
    return d * 2 >= m.maxhp && temCura(m) && vel(m) > vel(foe);
  };

  /* ---- ShouldPivot: usar U-turn/Volt Switch em vez de trocar na mão ---- */
  const shouldPivot = (atk, def, g) => {
    if (atk._pivotarPara) return PIVO.JA;
    const banco = (B._bancoIa || []).filter((m) => vivo(m) && m !== atk);
    if (!banco.length) return PIVO.TENTAR;
    const ctx = B._ctx();
    const cls = classeDeLuta(atk), danador = DANADOR.has(cls);
    const boostUtil = estatOfensivoUtil(atk) && danador;
    const fl = ia.melhorTroca(banco, def, ctx).flagsMelhor;
    const gDef = prever(def, atk);
    const F = SWF;
    const statsRuins = () => {
      const fis = temFisico(atk), esp = temEspecial(atk);
      if (fis && !esp) return atk.estagios.atk <= -3;
      if (!fis && esp) return atk.estagios.spa <= -3;
      if (fis && esp) return atk.estagios.atk <= -3 && atk.estagios.spa <= -3;
      return false;
    };
    if (gDef === null && !boostUtil) return PIVO.SIM;        // o jogador vai trocar
    if (bateAntes(g, atk, gDef, def)) {
      if (!mataSem(atk, def, g)) {
        if (mata(atk, def)) return PIVO.TENTAR;
        if (danador && mata2(atk, def)) {
          if (mata(def, atk)) return PIVO.SIM;
          if (g.c !== 2 && (((fl & F.RESIST_ALL) && (fl & F.KO_FOE)) || sashOuSturdy(def, atk))) return PIVO.SIM;
        } else if (!boostUtil) {
          if (danador && g.c !== 2 && sashOuSturdy(def, atk)) return PIVO.SIM;
          if (fl & (F.WALLS_FOE | F.RESIST_ALL)) {
            if (danador) { if (statsRuins()) return PIVO.SIM; return PIVO.TENTAR; }
          }
        }
      }
    } else {
      if (mata(def, atk)) return PIVO.TENTAR;
      if (mata2(def, atk)) {
        if (mata(atk, def)) { if (!mataSem(atk, def, g)) return PIVO.TENTAR; }
        else if (danador && (fl & F.KO_FOE) && (fl & (F.OUTSPEEDS | F.WALLS_FOE | F.RESIST_ALL))) return PIVO.SIM;
      } else if (mata(atk, def)) {
        if (!mataSem(atk, def, g) && !boostUtil) return PIVO.TENTAR;
      } else if (mata2(atk, def)) {
        if (danador && g.c !== 2 && (((fl & F.KO_FOE) && (fl & (F.OUTSPEEDS | F.WALLS_FOE | F.RESIST_ALL)))
          || sashOuSturdy(def, atk))) return PIVO.SIM;
      } else {
        if (danador && (fl & F.KO_FOE) && (fl & F.OUTSPEEDS)) return PIVO.SIM;
        if (!boostUtil && (fl & (F.OUTSPEEDS | F.WALLS_FOE | F.RESIST_ALL))) {
          if (danador && statsRuins()) return PIVO.SIM;
          return PIVO.TENTAR;
        }
      }
    }
    return PIVO.NAO;
  };

  /* O Positives do pivô: substitui o -9 fixo da IA calibrada (medido no U-turn
     da Whitney, que é o caso DONT_PIVOT) pela decisão do ShouldPivot. Só para
     o lado da IA; a previsão do golpe do jogador continua com a regra medida. */
  const posOrig = ia._positives.bind(ia);
  ia._positives = (atk, def, golpe, nota, estado) => {
    if (!golpe || !PIVO_RAPIDO.has(golpe.n) || atk._lado !== "ia") return posOrig(atk, def, golpe, nota, estado);
    const v = posOrig(atk, def, { ...golpe, id: -1 }, nota, estado);     // sem a regra fixa do efeito 127
    const sp = shouldPivot(atk, def, golpe);
    if (sp === PIVO.JA) return v + 9;
    if (sp === PIVO.SIM) return v + (PIVO_BONUS[classeDeLuta(atk)] || 3);
    if (sp === PIVO.NAO) return (v - nota === 2 ? nota : v) - 9;        // deixa de ser "o mais forte" e leva -9
    return v;
  };

  /* Knock Off no Positives do CFRU: +3 se o alvo segura item e o golpe nao e o
     unico que mata (EFFECT_KNOCK_OFF, ai_positives.c). Faltava, e o Ogerpon a
     17% contra o Empoleon @Sitrus usava Knock Off no jogo onde o port pivotava
     com U-turn (3 turnos reais). */
  const posOrig2 = ia._positives.bind(ia);
  ia._positives = (atk, def, golpe, nota, estado) => {
    const v = posOrig2(atk, def, golpe, nota, estado);
    if (golpe && golpe.n === "Knock Off" && atk._lado === "ia" && def && def.item && !mataSem(atk, def, golpe)) return v + 3;
    return v;
  };

  /* quem acabou de entrar não troca (switchingCooldown) */
  const trocarOrig = B.trocarPor.bind(B);
  B._nDecisao = 0;
  B.trocarPor = (novo) => { const r = trocarOrig(novo); novo._entrouEm = B._nDecisao; return r; };

  /* ---- ShouldSwitch ---- */
  ia.deveTrocar = (ativo, foe, banco, ctx) => {
    ativo._pivotarPara = null;
    B._nDecisao++;
    B._bancoIa = banco;
    if (!banco.some(vivo)) return false;
    const recemEntrou = ativo.cooldownTroca > 0 || ativo._entrouEm === B._nDecisao - 1;
    const t = ia.melhorTroca(banco, foe, ctx);
    if (t.melhor < 0) return false;
    const est = B.estadoIA || {};
    const gFoe = prever(foe, ativo);        // o que a IA acha que o jogador vai usar (null = troca)
    const gEu = prever(ativo, foe);
    const F = SWF;
    const troca = (i, motivo) => ({ trocar: true, alvo: i, motivo });
    const willPivot = pivoRapido(ativo, foe, gFoe);
    /* ConfirmAISwitch: com pivô rápido, não troca na mão — marca o alvo e o
       Positives dá +9 ao U-turn/Volt Switch (PIVOT_IMMEDIATELY) */
    const confirmar = (i, motivo) => {
      if (willPivot) { ativo._pivotarPara = banco[i]; return { trocar: false, pivo: true, motivo }; }
      return troca(i, motivo);
    };
    const cls = classeDeLuta(ativo), danador = DANADOR.has(cls);
    const outros = (excluir) => banco.map((_, i) => i).filter((i) => !excluir.includes(i) && vivo(banco[i]));

    /* 1. FindMonThatAbsorbsOpponentsMove */
    const absorver = () => {
      if (!gFoe || gFoe.c === 2) return false;
      if (!DANADOR.has(classeDeLuta(foe))) { if (recemEntrou) return false; if (rng() < 0.5) return false; }
      const euPrimeiro = !bateAntes(gFoe, foe, gEu, ativo);
      if (euPrimeiro) { if (mata(ativo, foe)) return false; }
      else if (!mata(foe, ativo) && mata(ativo, foe) && algumEstagioAcima(ativo, 0)) return false;
      if (!mata(foe, ativo) && algumEstagioAcima(ativo, 1)) return false;
      if (ativo.substituto > 0) return false;
      const habs = ABSORVE_TIPO[C.nomeTipo(gFoe.t)];
      if (!habs || foe.hab === "Mold Breaker" || foe.hab === "Teravolt" || foe.hab === "Turboblaze") return false;
      if (habs.includes(ativo.hab)) return false;
      const ordem = [t.melhor, t.segundo, ...outros([])].filter((i, k, arr) => i >= 0 && arr.indexOf(i) === k);
      for (const i of ordem) {
        const m = banco[i];
        if (!vivo(m) || !habs.includes(m.hab)) continue;
        if (ABSORVE_HP.has(m.hab) && m.hp === m.maxhp) {
          if (recemEntrou) continue;
          if (dano(foe, gFoe, ativo) * 2 < ativo.hp) continue;   // não vale absorver um golpe que mal arranha
        }
        return troca(i, "absorve " + C.nomeTipo(gFoe.t));
      }
      return false;
    };

    /* 6. ShouldSwitchIfOnlyBadMovesLeft (CalcOnlyBadMovesLeftInMoveset) */
    const soGolpesRuins = () => {
      if (recemEntrou) return false;
      let nDano = 0;
      for (const g of ativo.golpes) {
        if (!g || g.pp <= 0) continue;
        const v = ia._script(0, ativo, foe, g, 100, 7, est);
        if (v >= 100) {
          if (g.c === 2) return false;                           // tem golpe de status viável
          if (g.n === "Knock Off" && foe.item) return false;
          nDano++;
        }
      }
      if (temProtecao(ativo)) return false;                      // em simples, quem tem Protect fica para enrolar
      if (nDano === 0) return true;
      if (ativo.substituto > 0) return false;
      if (pivoRapido(ativo, foe, gFoe)) return false;            // U-turn e companhia trocam sozinhos
      const dmg = maiorDano(ativo, foe);
      if (dmg >= foe.hp) return false;
      const recupera = temCura(foe) || foe.item === "Leftovers" || foe.item === "Black Sludge";
      if (recupera) { if (dmg * 3 >= foe.hp + 2 * Math.floor(foe.maxhp / 16)) return false; }
      else if (dmg * 3 >= foe.hp) return false;
      const fl = t.flagsMelhor;
      if (fl === 0) return false;                                // o novo não tem vantagem nenhuma
      return !!(fl & (F.KO_FOE | F.CAN_2HKO | F.RESIST_ALL | F.WALLS_FOE | F.OUTSPEEDS));
    };
    const trocaPorGolpesRuins = () => {
      if (!soGolpesRuins()) return false;
      const bom = F.OUTSPEEDS | F.WALLS_FOE | F.RESIST_ALL;
      if ((t.flagsMelhor & bom) && naoSofreMuito(banco[t.melhor], foe, t.flagsMelhor, gFoe)) return troca(t.melhor, "só golpes ruins");
      if (t.segundo >= 0 && (t.flagsSegundo & bom) && naoSofreMuito(banco[t.segundo], foe, t.flagsSegundo, gFoe)) return troca(t.segundo, "só golpes ruins (2º)");
      return false;
    };

    /* 7. ShouldSwitchIfNaturalCureOrRegenerator - o Slowbro-Galar da Erika sai a
       13% por ISTO (Regenerator): abaixo de metade, o golpe previsto do jogador
       mata e ele nao mata antes. Depois: melhor muralha; senao o melhor da nota,
       desde que o golpe previsto nao o machuque muito (ou 50% se machucar sem matar). */
    const curaOuRegenera = () => {
      let quer = false;
      if (ativo.hab === "Natural Cure") {
        if (ativo.status === "slp") quer = true;
        else if (ativo.status && ativo.hp >= ativo.maxhp / 2) quer = true;
      } else if (ativo.hab === "Regenerator") {
        if (ativo.hp > ativo.maxhp / 2) return false;
        if (!(gFoe && gFoe.c !== 2 && dano(foe, gFoe, ativo) >= ativo.hp)) return false;   // o jogador nao mata
        if (gEu && gEu.c !== 2 && bateAntes(gEu, ativo, gFoe, foe) && dano(ativo, gEu, foe) >= foe.hp) return false; // eu mato antes
        quer = true;
      }
      if (!quer) return false;
      const resiste = (i, fl) => (i >= 0 && (fl & F.RESIST_ALL)) ? troca(i, "regenerar: resiste tudo") : false;
      let r = resiste(t.melhor, t.flagsMelhor) || resiste(t.segundo, t.flagsSegundo);
      if (r) return r;
      for (const i of outros([t.melhor, t.segundo])) { r = resiste(i, t.flags[i]); if (r) return r; }
      const m = banco[t.melhor];
      if (!naoSofreMuito(m, foe, t.flagsMelhor, gFoe)) {
        if (gFoe && gFoe.c !== 2 && dano(foe, gFoe, m) >= m.hp) return false;   // nao sacrifica o melhor
        if (rng() < 0.5) return false;
      }
      return troca(t.melhor, ativo.hab === "Regenerator" ? "regenerar" : "curar status");
    };

    /* 11. IsTakingAnnoyingSecondaryDamage */
    const danoSecundario = () => {
      if (ativo.hab === "Magic Guard" || mata(ativo, foe)) return false;
      let tenta = false, urgente = false;
      if (ativo.semente && rng() < 0.25 && !estatOfensivoUtil(ativo)) tenta = true;
      else if (ativo.status === "tox" && ativo.toxN >= 6 && ativo.hab !== "Poison Heal") { tenta = true; urgente = true; }
      if (!tenta) return false;
      const check = (i, fl) => {
        if (i < 0) return false;
        const m = banco[i];
        let bom = false;
        if (urgente) bom = true;
        else if ((fl & F.OUTSPEEDS) && ((fl & F.KO_FOE) || ((fl & F.CAN_2HKO) && !(fl & F.FAINTS_FROM_FOE))) && naoSofreMuito(m, foe, fl, gFoe)) bom = true;
        else if (fl & (F.RESIST_ALL | F.WALLS_FOE)) bom = true;
        else if (mata2(ativo, foe)) bom = true;
        return bom ? troca(i, "dano secundário") : false;
      };
      return check(t.melhor, t.flagsMelhor) || check(t.segundo, t.flagsSegundo);
    };

    /* 12. ShouldSwitchToAvoidDeath */
    const evitarMorte = () => {
      if (recemEntrou) return false;
      if (ativo.status === "par" && ativo.hp < ativo.maxhp / 3 && ativo.hab !== "Quick Feet" && ativo.hab !== "Natural Cure") return false;
      if (!gFoe || gFoe.c === 2) return false;
      if (gEu && bateAntes(gEu, ativo, gFoe, foe)) return false;      // a IA bateria antes
      if (ativo.substituto > 0 && !gFoe.som) return false;
      if (dano(foe, gFoe, ativo) < ativo.hp) return false;              // o golpe previsto não mata
      const pct = (100 * ativo.hp) / ativo.maxhp;
      if (!(pct > 20 || t.nota >= SW.SCORE_MAX)) return false;
      const helper = (i, fl) => {
        if (i < 0) return false;
        const m = banco[i];
        if ((fl & (F.OUTSPEEDS | F.WALLS_FOE | F.RESIST_ALL)) && imune(gFoe, m)) return troca(i, "evitar morte (imune)");
        if (((fl & (F.WALLS_FOE | F.RESIST_ALL)) || ((fl & F.KO_FOE) && (fl & F.OUTSPEEDS))) && naoSofreMuito(m, foe, fl, gFoe)) return troca(i, "evitar morte");
        return false;
      };
      let r = helper(t.melhor, t.flagsMelhor) || helper(t.segundo, t.flagsSegundo);
      if (r) return r;
      for (const i of outros([t.melhor, t.segundo])) { r = helper(i, t.flags[i]); if (r) return r; }
      return false;
    };

    /* 13. ShouldSwitchWhenOffensiveStatsAreLow */
    const ataqueRebaixado = () => {
      if (recemEntrou || !danador) return false;
      const MIN = -3, e = ativo.estagios;
      if (!(e.atk <= MIN || e.spa <= MIN)) return false;
      const fis = temFisico(ativo), esp = temEspecial(ativo);
      const ok = (e.atk <= MIN && fis && !esp) || (e.spa <= MIN && esp && !fis) || (e.atk <= MIN && e.spa <= MIN && fis && esp);
      if (!ok || mata(foe, ativo)) return false;
      const fl = t.flagsMelhor;
      if ((fl & (F.WALLS_FOE | F.RESIST_ALL)) || ((fl & F.OUTSPEEDS) && naoSofreMuito(banco[t.melhor], foe, fl, gFoe))) return confirmar(t.melhor, "ataque rebaixado");
      return false;
    };

    /* 14. ShouldSaveSweeperForLater — a que explica a Erika */
    const guardarSweeper = () => {
      if (recemEntrou || !danador) return false;
      if (ativo.status === "frz") return false;
      if (ativo.status === "par" && ativo.hab !== "Quick Feet" && ativo.hab !== "Guts") return false;
      if (mata(ativo, foe)) return false;                               // opção A: este sweeper não mata agora
      if (ativo.substituto > 0) return false;
      const foeMata = mata(foe, ativo);
      const podeCurarAntes = temCura(ativo) && vel(ativo) > vel(foe) && gFoe && dano(foe, gFoe, ativo) < ativo.hp + ativo.maxhp / 2;
      let condicao = foeMata && !podeCurarAntes;
      if (!condicao && !estatOfensivoUtil(ativo) && !temSetup(ativo)) {
        if (t.flagsMelhor & F.KO_FOE) condicao = true;                  // B1: o novo mata
        else if (rng() < 0.5 && (!mata2(ativo, foe) || rng() < 0.5) && !resisteTudo(foe, ativo) && !maisForteDrena(ativo, foe)) condicao = true; // B2
      }
      if (!condicao) return false;
      if (gEu && (gEu.n === "Fake Out" || PROTECAO.has(gEu.n))) return false;
      if (foeMata) {
        const helper = (i, fl) => {
          if (i < 0) return false;
          if ((fl & F.OUTSPEEDS) && (fl & F.KO_FOE) && naoSofreMuito(banco[i], foe, fl, gFoe)) return confirmar(i, "guardar sweeper");
          return false;
        };
        const r = helper(t.melhor, t.flagsMelhor) || helper(t.segundo, t.flagsSegundo);
        if (r) return r;
      }
      /* SwitchToBestResistMon */
      const resiste = (i, fl) => (i >= 0 && (fl & F.RESIST_ALL)) ? confirmar(i, "resiste tudo") : false;
      let r = resiste(t.melhor, t.flagsMelhor) || resiste(t.segundo, t.flagsSegundo);
      if (r) return r;
      for (const i of outros([t.melhor, t.segundo])) { r = resiste(i, t.flags[i]); if (r) return r; }
      return false;
    };

    for (const check of [absorver, trocaPorGolpesRuins, curaOuRegenera, danoSecundario, evitarMorte, ataqueRebaixado, guardarSweeper]) {
      const r = check();
      if (r) {
        if (r.trocar) aoSair(ativo);           // Regenerator / Natural Cure agem na saida
        return r.trocar ? r : false;           // pivo: nao troca na mao, o golpe faz isso
      }
    }
    return false;
  };

  ia._trocaCfru = true;
  B._efTroca = true;
  return B;
}

/* ===== Frostbite: no Radical Red o congelamento NÃO existe =====
 *
 * MEDIDO na luta real de 11/12 (`js/conferir-dano-log.js`): o Slowbro-Galar da
 * Erika levou Ice Punch na entrada e ficou com o bit 0x20 de status1 ("frz" para
 * o motor) — e continuou atacando TODO turno, com o Sludge Bomb a 0,38x do que o
 * motor calcula (19 amostras, 26 a 33 de dano onde o motor dá 81). É o
 * Frostbite do RR 4.0 (o `#ifdef FROSTBITE` do CFRU): quem o tem age
 * normalmente, perde 1/16 por turno e tem o dano ESPECIAL cortado pela metade
 * — espelho da queimadura para o físico. Não descongela sozinho.
 *
 * Por que pesa no treino: o motor tratava o congelamento como turnos grátis
 * (20% de descongelar), e a rede aprendeu a amar o Ice Punch — 94 a 100% das
 * escolhas do Urshifu. No jogo o Ice Punch congela ninguém.
 */
function frostbite(B) {
  const podeAgir = B.podeAgir.bind(B);
  B.podeAgir = (m) => {
    if (m.status !== "frz") return podeAgir(m);
    m.status = null;                       // o original pularia o turno e sortearia descongelar
    const r = podeAgir(m);
    if (m.status === null) m.status = "frz";
    return r;
  };
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, crit, espalhado) => {
    const r = orig(a, g, d, roll, crit, espalhado);
    if (a && a.status === "frz" && g && g.c === 1 && a.hab !== "Guts") r.dano = Math.max(1, Math.floor(r.dano * 0.5));
    return r;
  };
  const fim = B.fimTurno.bind(B);
  B.fimTurno = (m) => {
    fim(m);
    if (m && m.vivo() && m.status === "frz" && m.hab !== "Magic Guard") { m.bate(m.maxhp / 16); B._reg(`${m.nome} sofre com o frostbite`); }
  };
  B._efFrostbite = true;
  return B;
}

/* ===== Hidden Power: o tipo é do Pokémon, não do golpe =====
 *
 * O motor usa o tipo guardado no golpe (Normal). A ROM calcula pelos IVs, e os
 * IVs da tabela de treinador não reproduzem o que a luta mostrou (dão Fire ou
 * Ground; o golpe fez 149 no Swampert = 4x de Grass com o terreno). Então a
 * tabela é MEDIDA, por espécie do chefe, em `rom/hidden-power.json`.
 */
const HIDDEN_POWER = require("../rom/hidden-power.json");
function hiddenPower(B) {
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, crit, espalhado) => {
    if (g && g.n === "Hidden Power" && a && HIDDEN_POWER[String(a.sp)] !== undefined) {
      g = { ...g, t: HIDDEN_POWER[String(a.sp)].tipo };
    }
    return orig(a, g, d, roll, crit, espalhado);
  };
  B._efHiddenPower = true;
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
  frostbite(B);
  hiddenPower(B);
  trocaCfru(B);
  return B;
}

module.exports = { sharpness, sturdy, pinca, mascaraOgerpon, punkRock, berriesResistencia, golpesPelaDefesa, sementesEUnburden, frostbite, hiddenPower, trocaCfru, classeDeLuta, instalar, CORTE, PINCA, MASCARAS, SOM, BERRIES_TIPO, PIVO_RAPIDO };
