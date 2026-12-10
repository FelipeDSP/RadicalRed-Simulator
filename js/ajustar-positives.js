/* ajustar-positives.js — descobre as REGRAS do AIScript_Positives a partir do campo.
 *
 * O `ia.js:_positives` é um stub que devolve a nota intacta, e é por isso que o
 * port empata tudo em 100 enquanto a ROM diferencia (32,6% de fidelidade).
 *
 * Em vez de chutar os pesos, isto AJUSTA as regras aos dados: para cada par
 * (situação, golpe) do log de batalha real, calcula um conjunto de predicados
 * candidatos (mata? é o maior dano? super efetivo? mais rápido?) e cruza com o
 * desvio que a ROM de fato aplicou. Se um predicado explica um desvio, ele
 * aparece concentrado numa linha da tabela.
 *
 * Os desvios observados no efeito 0 (dano puro) são {0, +2, +6, +8, +9} e nunca
 * somam entre si — sinal de que são exclusivos, provavelmente uma cadeia de
 * `else if` com o mais forte primeiro.
 *
 *   node js/ajustar-positives.js rrai-auto.csv
 */
const fs = require("fs");
const path = require("path");
const { carregar, MOTOR } = require("./dados.js");
const { Batalha, Mon } = require(path.join(MOTOR, "batalha.js"));

const core = carregar().core;
const ROM = fs.readFileSync(path.resolve(__dirname, "../../rom.gba"));
const GBM = 0x091521D0 - 0x08000000;
const efeitoDe = (mv) => (mv > 0 && mv < 1400 ? ROM[GBM + mv * 12] : -1);
const nomeGolpe = (m) => (core.moves[m] || {}).n || `?${m}`;

const B = new Batalha(core, { rng: () => 0.5 });

function lerMon(s) {
  const p = s.split("|");
  return {
    sp: +p[0], lv: +p[1], hp: +p[2], maxhp: +p[3],
    mv: p[4].split(".").map(Number), pp: p[5].split(".").map(Number),
    hab: +p[6], estagios: p[9].split(".").map(Number), item: +p[11],
  };
}

function montar(m) {
  const mon = new Mon(B.C, {
    sp: m.sp, lv: m.lv, mv: m.mv.filter((x) => x > 0),
    hab: core.abilities[m.hab] || null, item: core.items[m.item] || null,
  });
  mon.hp = m.hp; mon.maxhp = m.maxhp;
  mon.estagios = {
    atk: m.estagios[1] - 6, def: m.estagios[2] - 6, spe: m.estagios[3] - 6,
    spa: m.estagios[4] - 6, spd: m.estagios[5] - 6,
  };
  mon.golpes.forEach((g, i) => { if (m.pp[i] !== undefined) g.pp = m.pp[i]; });
  return mon;
}

/* predicado -> desvio -> contagem */
const tab = new Map();
const anota = (pred, d) => {
  if (!tab.has(pred)) tab.set(pred, new Map());
  const m = tab.get(pred);
  m.set(d, (m.get(d) || 0) + 1);
};

const arq = path.resolve(__dirname, "..", process.argv[2] || "rrai-auto.csv");
const linhas = fs.readFileSync(arq, "utf8").trim().split(/\r?\n/).slice(1);
let n = 0;

for (const l of linhas) {
  const c = l.split(";");
  const b = Buffer.from(c[4], "hex");
  if (b[0] !== 2) continue;
  const notas = [b[4], b[5], b[6], b[7]];
  const mi = lerMon(c[6]), md = lerMon(c[5]);
  let atk, def;
  try { atk = montar(mi); def = montar(md); } catch (e) { continue; }
  if (!atk.golpes.length) continue;

  /* dano esperado de cada golpe, para "é o maior dano" e "mata" */
  const danos = atk.golpes.map((g) => (g && g.c !== 2 ? B.danoEsperado(atk, g, def) : 0));
  const maxDano = Math.max(...danos, 0);
  const vA = B.velocidade(atk), vD = B.velocidade(def);

  atk.golpes.forEach((g, i) => {
    if (!g || i >= 4 || g.pp <= 0) return;
    const nota = notas[i];
    if (nota === 0) return;
    const d = nota - 100;
    if (efeitoDe(g.id) !== 0) return;          // isola o efeito 0: dano puro
    n++;

    const ef = B.efetividade(g.t, def.tipos);
    const mata = danos[i] >= def.hp;
    const melhor = danos[i] >= maxDano && maxDano > 0;
    anota(`mata=${mata}`, d);
    anota(`maiorDano=${melhor}`, d);
    anota(`superEfetivo=${ef > 1}`, d);
    anota(`resistido=${ef < 1 && ef > 0}`, d);
    anota(`maisRapido=${vA > vD}`, d);
    anota(`mata+maiorDano=${mata}/${melhor}`, d);
    anota(`mata+rapido=${mata}/${vA > vD}`, d);
    anota(`maiorDano+superEf=${melhor}/${ef > 1}`, d);
  });
}

const fmt = (m) => [...m.entries()].sort((a, b) => a[0] - b[0])
  .map(([d, c]) => `${d > 0 ? "+" : ""}${d}:${c}`).join("  ");

console.log(`${n} observações de golpe com efeito 0 (dano puro)\n`);
console.log("Cada linha: como os desvios se distribuem quando o predicado tem aquele valor.");
console.log("Um predicado que EXPLICA um desvio concentra esse desvio numa linha só.\n");
const ordem = ["mata", "maiorDano", "superEfetivo", "resistido", "maisRapido",
  "mata+maiorDano", "mata+rapido", "maiorDano+superEf"];
for (const chave of ordem) {
  const linhasPred = [...tab.entries()].filter(([k]) => k.startsWith(chave + "="));
  if (!linhasPred.length) continue;
  console.log(chave + ":");
  for (const [k, m] of linhasPred.sort()) {
    const total = [...m.values()].reduce((a, x) => a + x, 0);
    console.log(`   ${k.padEnd(28)} n=${String(total).padStart(4)}  ${fmt(m)}`);
  }
  console.log("");
}
