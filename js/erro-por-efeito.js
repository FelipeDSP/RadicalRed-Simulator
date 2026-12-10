/* erro-por-efeito.js — onde ainda erro, depois da calibração.
 *
 * A fidelidade subiu de 32,6% para 49,9%. Para decidir o próximo ajuste sem
 * chutar, isto mede o erro RESTANTE por efeito de golpe: soma do |ROM − port| e
 * quantas observações. Ordenado por erro total, dá a fila de trabalho.
 *
 *   node js/erro-por-efeito.js rrai-auto.csv          (port do app)
 *   CALIBRADA=1 node js/erro-por-efeito.js rrai-auto.csv
 */
const fs = require("fs");
const path = require("path");
const { carregar, MOTOR } = require("./dados.js");
const { Batalha, Mon } = require(path.join(MOTOR, "batalha.js"));
const { IA } = require(path.join(MOTOR, "ia.js"));
const { IACalibrada, EFEITOS } = require("./ia-calibrada.js");

const core = carregar().core;
const nomeGolpe = (m) => (core.moves[m] || {}).n || `?${m}`;
/* TERRENO=eletrico monta o campo do Surge (terreno elétrico permanente) e liga as
 * regras de golpe que dependem dele. Sem isso o Rising Voltage é medido com 70 de
 * poder em vez de 140, e aparece como erro meu quando é erro de montagem. */
const { Campo } = require(require("path").join(MOTOR, "campo.js"));
const terreno = require("./terreno.js");
const B = new Batalha(core, {
  rng: () => 0.5,
  campo: process.env.TERRENO
    ? new Campo({ terreno: process.env.TERRENO, terrenoPerm: true })
    : undefined,
});
if (process.env.TERRENO) terreno.instalar(B);
const ia = process.env.CALIBRADA ? new IACalibrada(B.C, () => 0.5, B) : new IA(B.C, () => 0.5);

function lerMon(s) {
  const p = s.split("|");
  return { sp: +p[0], lv: +p[1], hp: +p[2], maxhp: +p[3],
    mv: p[4].split(".").map(Number), pp: p[5].split(".").map(Number),
    hab: +p[6], estagios: p[9].split(".").map(Number), item: +p[11] };
}
function montar(m) {
  const mon = new Mon(B.C, { sp: m.sp, lv: m.lv, mv: m.mv.filter((x) => x > 0),
    hab: core.abilities[m.hab] || null, item: core.items[m.item] || null });
  mon.hp = m.hp; mon.maxhp = m.maxhp;
  mon.estagios = { atk: m.estagios[1] - 6, def: m.estagios[2] - 6, spe: m.estagios[3] - 6,
    spa: m.estagios[4] - 6, spd: m.estagios[5] - 6 };
  mon.golpes.forEach((g, i) => { if (m.pp[i] !== undefined) g.pp = m.pp[i]; });
  return mon;
}

const arq = path.resolve(__dirname, "..", process.argv[2] || "rrai-auto.csv");
const porEf = new Map();
let obs = 0, erroTotal = 0;

for (const l of fs.readFileSync(arq, "utf8").trim().split(/\r?\n/).slice(1)) {
  const c = l.split(";");
  const b = Buffer.from(c[4], "hex");
  if (b[0] !== 2) continue;
  const notasRom = [b[4], b[5], b[6], b[7]];
  const flags = b.readUInt32LE(12);
  let atk, def;
  try { atk = montar(lerMon(c[6])); def = montar(lerMon(c[5])); } catch (e) { continue; }

  atk.golpes.forEach((g, i) => {
    if (!g || i >= 4 || g.pp <= 0 || notasRom[i] === 0) return;
    let n = 100;
    let f = flags, id = 0;
    while (f !== 0) {
      if (f & 1) n = ia._script(id, atk, def, g, n, flags, { iaEsperta: true });
      f >>= 1; id++;
    }
    const e = Math.abs(notasRom[i] - n);
    const ef = EFEITOS[g.id];
    obs++; erroTotal += e;
    if (!porEf.has(ef)) porEf.set(ef, { n: 0, erro: 0, exatos: 0, golpes: new Set(), ex: [] });
    const r = porEf.get(ef);
    r.n++; r.erro += e; if (e === 0) r.exatos++;
    r.golpes.add(g.id);
    if (e > 0 && r.ex.length < 2) r.ex.push(`${nomeGolpe(g.id)}: ROM ${notasRom[i]} port ${n}`);
  });
}

console.log(`IA: ${process.env.CALIBRADA ? "CALIBRADA" : "port do app"}`);
console.log(`${obs} observações · erro médio por nota: ${(erroTotal / obs).toFixed(2)} pontos`);
const exatos = [...porEf.values()].reduce((a, r) => a + r.exatos, 0);
console.log(`notas exatas: ${exatos}/${obs} = ${((100 * exatos) / obs).toFixed(1)}%\n`);
console.log("=== fila de trabalho: erro total por efeito ===");
for (const [ef, r] of [...porEf.entries()].sort((a, b) => b[1].erro - a[1].erro)) {
  if (r.erro === 0) continue;
  console.log(`efeito ${String(ef).padStart(3)} | erro ${String(r.erro).padStart(5)} | `
    + `${r.exatos}/${r.n} exatas | ${[...r.golpes].map(nomeGolpe).join(", ").slice(0, 60)}`);
  for (const x of r.ex) console.log(`      ${x}`);
}
const zerados = [...porEf.entries()].filter(([, r]) => r.erro === 0);
if (zerados.length) {
  console.log(`\nefeitos com erro ZERO: ${zerados.map(([ef]) => ef).join(", ")}`);
}
