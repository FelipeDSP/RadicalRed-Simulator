/* calibrar-efeitos.js — transforma o log de campo na lista de efeitos a implementar.
 *
 * A comparação (`comparar-ia.js`) diz QUANTO o port erra: 32,6% de acerto, porque
 * a ROM diferencia e o port empata. Este script diz ONDE: para cada golpe que
 * apareceu em batalha real, qual foi o desvio da nota em relação aos 100 iniciais,
 * agrupado pelo EFEITO do golpe — que é exatamente o que o `switch` do
 * `AIScript_Positives`/`Negatives` usa para decidir.
 *
 * O efeito vem da ROM (`gBattleMoves` em 0x091521D0, stride 12, `effect` em +0),
 * e não do rr-core.json, porque o JSON não traz esse campo.
 *
 * Saída: a lista de efeitos ordenada por FREQUÊNCIA × |desvio| — ou seja, por
 * quanto cada um custaria em fidelidade se continuasse não implementado. É a
 * ordem em que vale a pena mexer no `ia.js`.
 *
 *   node js/calibrar-efeitos.js rrai-auto.csv
 */
const fs = require("fs");
const path = require("path");
const { carregar } = require("./dados.js");

const core = carregar().core;
const ROM = fs.readFileSync(path.resolve(__dirname, "../../rom.gba"));
const GBM = 0x091521D0 - 0x08000000;
const efeitoDe = (mv) => (mv > 0 && mv < 1400 ? ROM[GBM + mv * 12] : -1);
const nomeGolpe = (m) => (core.moves[m] || {}).n || (m === 0 ? "—" : `?${m}`);
const nomeEsp = (sp) => (core.species[sp] || {}).k || `?${sp}`;

const arq = path.resolve(__dirname, "..", process.argv[2] || "rrai-auto.csv");
const linhas = fs.readFileSync(arq, "utf8").trim().split(/\r?\n/).slice(1);

/* efeito -> { golpes, desvios: Map(desvio -> contagem) } */
const porEfeito = new Map();
const porGolpe = new Map();
let obs = 0;

for (const l of linhas) {
  const c = l.split(";");
  const b = Buffer.from(c[4], "hex");
  if (b[0] !== 2) continue;                       // só decisão fechada
  const notas = [b[4], b[5], b[6], b[7]];
  const p = c[6].split("|");
  const mv = p[4].split(".").map(Number);
  const pp = p[5].split(".").map(Number);

  for (let i = 0; i < 4; i++) {
    if (!mv[i] || pp[i] <= 0) continue;           // golpe inexistente ou sem PP
    const nota = notas[i];
    if (nota === 0) continue;                     // 0 = descartado, não é desvio
    const d = nota - 100;
    const ef = efeitoDe(mv[i]);
    obs++;

    if (!porEfeito.has(ef)) porEfeito.set(ef, { golpes: new Set(), desvios: new Map() });
    const e = porEfeito.get(ef);
    e.golpes.add(mv[i]);
    e.desvios.set(d, (e.desvios.get(d) || 0) + 1);

    if (!porGolpe.has(mv[i])) porGolpe.set(mv[i], new Map());
    const g = porGolpe.get(mv[i]);
    g.set(d, (g.get(d) || 0) + 1);
  }
}

const soma = (m) => [...m.values()].reduce((a, b) => a + b, 0);
const fmt = (m) => [...m.entries()].sort((a, b) => b[1] - a[1])
  .map(([d, n]) => `${d > 0 ? "+" : ""}${d}×${n}`).join(" ");

console.log(`${obs} observações de (golpe, nota) em ${linhas.length} linhas\n`);

console.log("=== POR EFEITO, ordenado por custo de fidelidade ===");
console.log("(custo = nº de observações em que a nota NÃO foi 100; é o que o port perde)\n");
const lista = [...porEfeito.entries()].map(([ef, e]) => {
  const total = soma(e.desvios);
  const neutros = e.desvios.get(0) || 0;
  return { ef, e, total, mexeu: total - neutros };
}).sort((a, b) => b.mexeu - a.mexeu);

for (const { ef, e, total, mexeu } of lista) {
  if (mexeu === 0) continue;
  const gs = [...e.golpes].map(nomeGolpe).join(", ");
  console.log(`efeito ${String(ef).padStart(3)} | ${String(mexeu).padStart(4)} de ${String(total).padStart(4)} obs com desvio`);
  console.log(`   desvios: ${fmt(e.desvios)}`);
  console.log(`   golpes:  ${gs.slice(0, 110)}`);
}

const semDesvio = lista.filter((x) => x.mexeu === 0);
console.log(`\n${semDesvio.length} efeitos nunca saíram de 100 nesta amostra `
  + `(efeitos ${semDesvio.map((x) => x.ef).join(", ").slice(0, 80)})`);

console.log("\n=== POR GOLPE, os 18 com mais desvio ===");
const gl = [...porGolpe.entries()].map(([mv, d]) => {
  const total = soma(d), neutros = d.get(0) || 0;
  return { mv, d, total, mexeu: total - neutros };
}).sort((a, b) => b.mexeu - a.mexeu).slice(0, 18);
for (const { mv, d, total, mexeu } of gl) {
  if (mexeu === 0) continue;
  console.log(`  ${nomeGolpe(mv).padEnd(16)} ef ${String(efeitoDe(mv)).padStart(3)} | `
    + `${String(mexeu).padStart(4)}/${String(total).padStart(4)} | ${fmt(d)}`);
}
