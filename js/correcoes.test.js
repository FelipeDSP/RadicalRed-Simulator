/* correcoes.test.js — GUARDA das correções medidas sobre o motor.
 *
 * Cada correção aqui muda o dano, e dano errado não acusa nada: a batalha roda,
 * a rede treina e o número sai plausível. Então cada uma é testada nos DOIS
 * lados — a condição que deve disparar e a que não deve.
 *
 *     node js/correcoes.test.js
 */
const path = require("path");
const { carregar, MOTOR } = require("./dados.js");
const { Batalha, Mon } = require(path.join(MOTOR, "batalha.js"));
const correcoes = require("./correcoes.js");

const core = carregar().core;
const idEsp = (nome) => {
  for (const [i, s] of Object.entries(core.species)) if ((s.k || s.n) === nome) return +i;
  throw new Error("espécie não achada: " + nome);
};
const idMv = (nome) => {
  for (const [i, m] of Object.entries(core.moves)) if (m.n === nome) return +i;
  throw new Error("golpe não achado: " + nome);
};

let ok = 0, falhou = 0;
function conferir(nome, obtido, esperado) {
  const bate = obtido === esperado;
  if (bate) ok++; else falhou++;
  console.log(`  ${bate ? "ok  " : "ERRO"} ${nome.padEnd(52)} ${obtido}${bate ? "" : ` (esperava ${esperado})`}`);
}

/* uma Batalha com as correções e outra sem, para comparar a MESMA situação */
function par() {
  const sem = new Batalha(core, { rng: () => 0.5 });
  const com = new Batalha(core, { rng: () => 0.5 });
  correcoes.instalar(com);
  return { sem, com };
}

function mon(B, nome, golpes, hab, lv = 44) {
  const m = new Mon(B.C, { sp: idEsp(nome), lv, mv: golpes.map(idMv), hab });
  m.hp = m.maxhp;
  m.entrou = true;
  return m;
}

console.log("Sturdy — Ogerpon-Cornerstone da Erika");
{
  const { sem, com } = par();
  /* um atacante que mata o Ogerpon de um golpe: o próprio time do dono, com
     golpe de Water que Ogerpon-Cornerstone (Grass/Rock) toma neutro... não
     mata. Usa-se um golpe forte de Fighting, que bate 2x no Rock. */
  const atkS = mon(sem, "Urshifu-Rapid-Strike", ["Close Combat"], "Unseen Fist", 100);
  const atkC = mon(com, "Urshifu-Rapid-Strike", ["Close Combat"], "Unseen Fist", 100);
  const defS = mon(sem, "Ogerpon-Cornerstone", ["Ivy Cudgel"], "Sturdy");
  const defC = mon(com, "Ogerpon-Cornerstone", ["Ivy Cudgel"], "Sturdy");

  const dS = sem.danoMedio(atkS, atkS.golpes[0], defS);
  const dC = com.danoMedio(atkC, atkC.golpes[0], defC);
  conferir("sem correção, o golpe mata (dano >= HP)", dS >= defS.hp, true);
  conferir("com correção, sobra exatamente 1 HP", dC, defC.hp - 1);

  /* machucado, Sturdy não vale */
  defC.hp = defC.maxhp - 1;
  conferir("fora do HP cheio, Sturdy não protege", com.danoMedio(atkC, atkC.golpes[0], defC) >= defC.hp, true);

  /* Mold Breaker ignora */
  defC.hp = defC.maxhp;
  const quebra = mon(com, "Hawlucha", ["Close Combat"], "Mold Breaker", 100);
  conferir("Mold Breaker ignora Sturdy", com.danoMedio(quebra, quebra.golpes[0], defC) >= defC.hp, true);

  /* golpe que NÃO mataria não é afetado */
  const fraco = mon(com, "Hawlucha", ["Close Combat"], "Unseen Fist", 5);
  conferir("golpe que não mata passa igual",
    com.danoMedio(fraco, fraco.golpes[0], defC) === sem.danoMedio(fraco, fraco.golpes[0], defS), true);
}

console.log("\nOvergrow — Sceptile da Erika");
{
  const { sem, com } = par();
  const atkS = mon(sem, "Sceptile", ["Bullet Seed", "High Horsepower"], "Overgrow");
  const atkC = mon(com, "Sceptile", ["Bullet Seed", "High Horsepower"], "Overgrow");
  const defS = mon(sem, "Feraligatr", ["Waterfall"], "Torrent");
  const defC = mon(com, "Feraligatr", ["Waterfall"], "Torrent");

  const cheioS = sem.danoMedio(atkS, atkS.golpes[0], defS);
  const cheioC = com.danoMedio(atkC, atkC.golpes[0], defC);
  conferir("com HP cheio, Overgrow não vale", cheioC, cheioS);

  atkS.hp = Math.floor(atkS.maxhp / 3);
  atkC.hp = Math.floor(atkC.maxhp / 3);
  const pinS = sem.danoMedio(atkS, atkS.golpes[0], defS);
  const pinC = com.danoMedio(atkC, atkC.golpes[0], defC);
  conferir("em 1/3 do HP, o golpe de Grass sobe 1,5x", pinC, Math.floor(pinS * 1.5));
  conferir("o golpe de OUTRO tipo não sobe",
    com.danoMedio(atkC, atkC.golpes[1], defC), sem.danoMedio(atkS, atkS.golpes[1], defS));

  /* a pinça do JOGADOR também vale: Torrent no Feraligatr */
  defC.hp = Math.floor(defC.maxhp / 3);
  defS.hp = Math.floor(defS.maxhp / 3);
  conferir("Torrent do jogador também sobe 1,5x",
    com.danoMedio(defC, defC.golpes[0], atkC), Math.floor(sem.danoMedio(defS, defS.golpes[0], atkS) * 1.5));
}

console.log("\nSharpness — já medida na ROM (29 golpes em 1,5x)");
{
  const { sem, com } = par();
  const atkS = mon(sem, "Kleavor", ["Night Slash", "Stone Edge"], "Sharpness");
  const atkC = mon(com, "Kleavor", ["Night Slash", "Stone Edge"], "Sharpness");
  const defS = mon(sem, "Feraligatr", ["Waterfall"], "Torrent");
  const defC = mon(com, "Feraligatr", ["Waterfall"], "Torrent");
  conferir("Night Slash (de corte) sobe 1,5x",
    com.danoMedio(atkC, atkC.golpes[0], defC), Math.floor(sem.danoMedio(atkS, atkS.golpes[0], defS) * 1.5));
  conferir("Stone Edge (não é de corte) passa igual",
    com.danoMedio(atkC, atkC.golpes[1], defC), sem.danoMedio(atkS, atkS.golpes[1], defS));
}
console.log("");
console.log("Máscara do Ogerpon — medido na ROM: x1,2 e Ivy Cudgel é Rock no Cornerstone");
{
  const { sem, com } = par();
  const mk = (B) => { const m = mon(B, "Ogerpon-Cornerstone", ["Ivy Cudgel", "Power Whip"], "Sturdy"); m.item = "Cornerstone Mask"; return m; };
  const aS = mk(sem), aC = mk(com);
  const dS = mon(sem, "Feraligatr", ["Waterfall"], "Torrent"), dC = mon(com, "Feraligatr", ["Waterfall"], "Torrent");
  conferir("Power Whip com máscara sobe 1,2x",
    com.danoMedio(aC, aC.golpes[1], dC), Math.floor(sem.danoMedio(aS, aS.golpes[1], dS) * 1.2));
  /* Ivy Cudgel: Grass é 2x em Water; Rock é 1x. Com o tipo certo cai para a
     metade do Grass, e depois x1,2 da máscara */
  const grassComMasc = Math.floor(sem.danoMedio(aS, aS.golpes[0], dS) * 1.2);
  const rock = com.danoMedio(aC, aC.golpes[0], dC);
  conferir("Ivy Cudgel vs Water deixa de ser 2x (virou Rock)", rock < grassComMasc, true);
  conferir("Ivy Cudgel vs Water ~ metade do que seria como Grass", Math.abs(rock - grassComMasc / 2) <= 2, true);
  aC.item = null;
  conferir("sem a máscara, sem o 1,2",
    com.danoMedio(aC, aC.golpes[1], dC), sem.danoMedio(aS, aS.golpes[1], dS));
  const uS = mon(sem, "Urshifu-Rapid-Strike", ["Aerial Ace"], "Unseen Fist"), uC = mon(com, "Urshifu-Rapid-Strike", ["Aerial Ace"], "Unseen Fist");
  conferir("outro Pokémon não ganha nada", com.danoMedio(uC, uC.golpes[0], dC), sem.danoMedio(uS, uS.golpes[0], dS));
}

console.log("");
console.log("Punk Rock — lista perguntada à ROM (18 golpes em 1,3x)");
{
  const { sem, com } = par();
  const aS = mon(sem, "Toxtricity", ["Boomburst", "Volt Switch"], "Punk Rock"), aC = mon(com, "Toxtricity", ["Boomburst", "Volt Switch"], "Punk Rock");
  const dS = mon(sem, "Feraligatr", ["Waterfall"], "Torrent"), dC = mon(com, "Feraligatr", ["Waterfall"], "Torrent");
  conferir("Boomburst (som) sobe 1,3x",
    com.danoMedio(aC, aC.golpes[0], dC), Math.floor(sem.danoMedio(aS, aS.golpes[0], dS) * 1.3));
  conferir("Volt Switch (não é som) passa igual",
    com.danoMedio(aC, aC.golpes[1], dC), sem.danoMedio(aS, aS.golpes[1], dS));
}

console.log("");
console.log("Rindo Berry — metade de UM golpe de Grass super efetivo");
{
  const { sem, com } = par();
  const aS = mon(sem, "Kartana", ["Leaf Blade", "Smart Strike"], "Beast Boost"), aC = mon(com, "Kartana", ["Leaf Blade", "Smart Strike"], "Beast Boost");
  const dS = mon(sem, "Swampert", ["Surf"], "Torrent"), dC = mon(com, "Swampert", ["Surf"], "Torrent");
  dS.item = "Rindo Berry"; dC.item = "Rindo Berry";
  conferir("Leaf Blade (Grass, 4x no Swampert) cai pela metade",
    com.danoMedio(aC, aC.golpes[0], dC), Math.floor(sem.danoMedio(aS, aS.golpes[0], dS) * 0.5));
  conferir("a estimativa não consome a berry", dC.item, "Rindo Berry");
  conferir("Smart Strike (Steel, não é Grass) passa igual",
    com.danoMedio(aC, aC.golpes[1], dC), sem.danoMedio(aS, aS.golpes[1], dS));
  const eS = mon(sem, "Tentacruel", ["Surf"], "Clear Body"), eC = mon(com, "Tentacruel", ["Surf"], "Clear Body");
  eS.item = "Rindo Berry"; eC.item = "Rindo Berry";
  conferir("Grass neutro no Tentacruel (Water/Poison): berry não age",
    com.danoMedio(aC, aC.golpes[0], eC), sem.danoMedio(aS, aS.golpes[0], eS));
}

console.log("");
console.log("Secret Sword usa a DEFESA do alvo (luta real: 45% no Ogerpon, sim dizia 86%)");
{
  const { sem, com } = par();
  const aS = mon(sem, "Keldeo-Resolute", ["Secret Sword", "Surf"], "Justified"), aC = mon(com, "Keldeo-Resolute", ["Secret Sword", "Surf"], "Justified");
  const dS = mon(sem, "Ogerpon-Cornerstone", ["Ivy Cudgel"], "Sturdy"), dC = mon(com, "Ogerpon-Cornerstone", ["Ivy Cudgel"], "Sturdy");
  const esperado = Math.floor(sem.danoMedio(aS, aS.golpes[0], dS) * sem.statEfetivo(dS, "spd") / sem.statEfetivo(dS, "def"));
  conferir("Secret Sword reescalado por SpD/Def do alvo", com.danoMedio(aC, aC.golpes[0], dC), esperado);
  /* Ogerpon-Cornerstone tem Def 92 e SpD 103 (conferido na RAM da luta real):
     pela Defesa o golpe fica um pouco MAIOR. Contra a Kartana (Def 133, SpD 45)
     é o contrário, e por muito. */
  const kS = mon(sem, "Kartana", ["Leaf Blade"], "Beast Boost"), kC = mon(com, "Kartana", ["Leaf Blade"], "Beast Boost");
  conferir("contra a Kartana (Def 133 / SpD 45) cai para ~1/3", com.danoMedio(aC, aC.golpes[0], kC) < sem.danoMedio(aS, aS.golpes[0], kS) * 0.4, true);
  conferir("Surf (especial comum) passa igual", com.danoMedio(aC, aC.golpes[1], dC), sem.danoMedio(aS, aS.golpes[1], dS));
}

console.log("");
console.log("Grassy Seed + Unburden — a Hawlucha da Erika");
{
  const path2 = require("path");
  const { Campo } = require(path2.join(MOTOR, "campo.js"));
  const com = new Batalha(core, { rng: () => 0.5, campo: new Campo({ terreno: "grama", terrenoPerm: true }) });
  correcoes.instalar(com);
  const h = mon(com, "Hawlucha", ["Acrobatics"], "Unburden"); h.item = "Grassy Seed"; h.entrou = false;
  const velAntes = com.velocidade(h);
  com.entrarEmCampo(h);
  conferir("ao entrar no terreno de grama: Def +1", h.estagios.def, 1);
  conferir("a semente é consumida", h.item, null);
  conferir("Unburden dobra a velocidade depois", com.velocidade(h), velAntes * 2);
  const semTerreno = new Batalha(core, { rng: () => 0.5 }); correcoes.instalar(semTerreno);
  const h2 = mon(semTerreno, "Hawlucha", ["Acrobatics"], "Unburden"); h2.item = "Grassy Seed"; h2.entrou = false;
  semTerreno.entrarEmCampo(h2);
  conferir("sem terreno de grama nada acontece", h2.estagios.def + (h2.item === "Grassy Seed" ? 0 : 100), 0);
  const sw = mon(com, "Swampert", ["Ice Punch"], "Damp");
  const semNada = new Batalha(core, { rng: () => 0.5 }); correcoes.instalar(semNada);
  const h3 = mon(semNada, "Hawlucha", ["Acrobatics"], "Unburden"); const sw3 = mon(semNada, "Swampert", ["Ice Punch"], "Damp");
  conferir("Ice Punch do Swampert cai para ~2/3 com o +1 Def",
    Math.abs(com.danoMedio(sw, sw.golpes[0], h) - Math.floor(semNada.danoMedio(sw3, sw3.golpes[0], h3) * 2 / 3)) <= 2, true);
}


console.log(`\n${ok} ok · ${falhou} erro(s)`);
if (falhou) { console.log("\nDIVERGÊNCIA — não usar."); process.exit(1); }
console.log("OK — as correções disparam onde devem e só onde devem.");
