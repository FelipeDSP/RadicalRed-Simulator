/* calibrar-dano.js — onde o DANO do motor discorda do dano da própria ROM.
 *
 * POR QUE: depois de consertar as regras de efeito, o erro que sobra no
 * gabarito de notas é dominado pelos efeitos 0 e 127, e neles o desvio é
 * sempre ±8 ou ±9 — o bônus de 'esse é o maior dano' / 'esse golpe mata'. O par
 * invertido aparece limpo: no Vikavolt a ROM dá o +8 ao Hidden Power e o port
 * dá ao Volt Switch. Não é regra errada. É o RANKING DE DANO discordando.
 *
 * O que importa medir, então, não é o erro médio de dano — é se o motor elege o
 * MESMO golpe como o de maior dano. Um erro de 30% em todos os quatro golpes
 * não muda nenhuma decisão; um erro de 3% que inverta os dois primeiros muda.
 *
 * O dano da ROM vem de `CalcFinalAIMoveDamage` rodando sobre a foto da RAM
 * (rom/dano_foto.py) — estado verdadeiro, não reconstruído.
 *
 *     node js/calibrar-dano.js
 */
const fs = require("fs");
const path = require("path");
const { carregar, MOTOR } = require("./dados.js");
const { Batalha } = require(path.join(MOTOR, "batalha.js"));
const { montar: montarMon } = require("./gabarito-mon.js");

const ARQ = path.resolve(process.argv[2] || path.join(__dirname, "../dano-gabarito.json"));
if (!fs.existsSync(ARQ)) {
  console.error(`não achei ${ARQ} — rode python rom/dano_foto.py --lote`);
  process.exit(1);
}

const core = carregar().core;
const casos = JSON.parse(fs.readFileSync(ARQ, "utf-8"));
const LOTE = process.env.LOTE || "ram";
const usados = casos.filter((c) => LOTE === "todos" || c.lote === LOTE);
console.log(`lote "${LOTE}": ${usados.length} de ${casos.length} situações`);
console.log("  `ram` = fotos de aiState == 2, o lote bom. `estado0` = aiState == 0,");
console.log("  o caminho já refutado para as notas (54,5% contra 87,5%). LOTE=todos junta.");
console.log("");
const nomeEsp = (sp) => { const s = core.species[sp]; return (s && (s.k || s.n)) || `?${sp}`; };

const B = new Batalha(core, { rng: () => 0.5 });
/* as correções medidas entram aqui também: medir contra um motor sem elas
   seria medir a fidelidade de algo que o treino não usa. */
require("./correcoes.js").instalar(B);

/* O argmax da ROM: ela compara os danos JÁ LIMITADOS ao HP do alvo, e o bônus
   fica com o PRIMEIRO golpe que atinge o máximo. O port comparava o dano sem
   limite, então entre dois golpes que matam ele premiava o de maior excesso —
   excesso que na ROM não existe. */
function eleito(danos) {
  let melhor = -1, idx = -1;
  for (let i = 0; i < danos.length; i++) {
    const d = danos[i];
    if (typeof d !== "number" || d <= 0) continue;
    if (d > melhor) { melhor = d; idx = i; }
  }
  return idx;
}

let nDano = 0, somaRel = 0, noTeto = 0, piores = [];
/* por ALVO, porque a razao motor/ROM nao esta espalhada: ela se concentra
   em certos defensores, e e isso que aponta para habilidade ou item. */
const porAlvo = new Map();
let nSit = 0, mesmoEleito = 0, mesmoComLimite = 0;
const linhas = [];

for (const c of usados) {
  let A, D;
  try { A = montarMon(B, core, c.atk, "ia"); D = montarMon(B, core, c.dfs, "eu"); }
  catch (e) { continue; }
  if (!A.golpes.length) continue;

  const ids = c.mv.filter((x) => x > 0);
  const motor = [], rom = [], limitado = [];
  for (let i = 0; i < ids.length; i++) {
    const g = A.golpes[i];
    const r = c.dano[c.mv.indexOf(ids[i])];
    const d = g && g.c !== 2 ? B.danoMedio(A, g, D) : 0;
    motor.push(d);
    limitado.push(Math.min(d, D.hp));
    rom.push(typeof r === "number" ? r : null);
    if (typeof r === "number" && r > 0) {
      const teto = r >= D.hp;
      if (!teto) {
        nDano++;
        somaRel += Math.abs(Math.min(d, D.hp) - r) / r;
        piores.push({ atk: nomeEsp(c.atk.sp), def: nomeEsp(c.dfs.sp),
                      mv: g ? g.n : "?", rom: r, meu: Math.round(d),
                      hab: core.abilities[c.atk.hab] || `?${c.atk.hab}`,
                      razao: Math.min(d, D.hp) / r,
                      rel: (Math.min(d, D.hp) - r) / r });
      } else {
        noTeto++;
      }
      const alvoCh = nomeEsp(c.dfs.sp);
      if (!porAlvo.has(alvoCh)) porAlvo.set(alvoCh, { n: 0, soma: 0, hab: c.dfs.hab, item: c.dfs.item });
      if (!teto) { const v = porAlvo.get(alvoCh); v.n++; v.soma += Math.min(d, D.hp) / r; }
    }
  }

  const eRom = eleito(rom);
  if (eRom < 0) continue;
  nSit++;
  if (eleito(motor) === eRom) mesmoEleito++;
  if (eleito(limitado) === eRom) mesmoComLimite++;
  linhas.push({ atk: nomeEsp(c.atk.sp), def: nomeEsp(c.dfs.sp),
                rom: ids[eRom] && core.moves[ids[eRom]] ? core.moves[ids[eRom]].n : "?",
                meuI: eleito(motor), limI: eleito(limitado), eRom, ids,
                hp: D.hp });
}

console.log(`${usados.length} situações · ${nDano} danos comparados contra a ROM\n`);
console.log(`=== erro relativo médio por golpe: ${(100 * somaRel / nDano).toFixed(1)}% ===`);
console.log(`    (${nDano} golpes; ${noTeto} fora da média porque a ROM limitou o dano ao HP)`);
console.log("");
console.log("  razão motor/ROM por ALVO — se o desvio se concentra num defensor,");
  console.log("  a causa é dele (habilidade, item), e não da fórmula:");
for (const [nome, v] of [...porAlvo.entries()].sort((a, b) => b[1].soma / b[1].n - a[1].soma / a[1].n)) {
  if (!v.n) continue;
  const hab = core.abilities[v.hab] || `?${v.hab}`;
  const item = v.item ? (core.items[v.item] || `?${v.item}`) : "—";
  console.log(`    ${nome.padEnd(22)} ${(v.soma / v.n).toFixed(2)}x  (${v.n})   ${hab} · ${item}`);
}
console.log("");
console.log("O que decide não é esse erro, e sim QUEM é eleito o maior dano:");
console.log(`  dano cru do motor .......... ${mesmoEleito}/${nSit} `
  + `(${(100 * mesmoEleito / nSit).toFixed(1)}%) elegem o mesmo golpe que a ROM`);
console.log(`  dano limitado ao HP do alvo  ${mesmoComLimite}/${nSit} `
  + `(${(100 * mesmoComLimite / nSit).toFixed(1)}%)`);
console.log("\n  A ROM compara danos já limitados ao HP do alvo (CalcFinalAIMoveDamage");
console.log("  faz isso antes de devolver). Se a segunda linha for melhor que a");
console.log("  primeira, o port premiava o excesso de dano — que na ROM não existe.");

const divergem = linhas.filter((l) => l.meuI !== l.eRom);
if (divergem.length) {
  console.log("\n  situações em que o motor elege outro golpe:");
  for (const l of divergem.slice(0, 14)) {
    const nm = (i) => (i >= 0 && core.moves[l.ids[i]] ? core.moves[l.ids[i]].n : "—");
    console.log(`  ${l.atk.padEnd(20)} vs ${l.def.padEnd(20)} hp ${String(l.hp).padStart(4)}  `
      + `ROM ${l.rom.padEnd(14)} motor ${nm(l.meuI).padEnd(14)} `
      + `limitado ${nm(l.limI)}`);
  }
}

piores.sort((a, b) => Math.abs(b.rel) - Math.abs(a.rel));
console.log("\n  os golpes em que o dano mais discorda:");
for (const p of piores.slice(0, 20)) {
  console.log(`  ${p.atk.padEnd(20)} vs ${p.def.padEnd(18)} ${p.mv.padEnd(15)} `
    + `ROM ${String(p.rom).padStart(4)}  motor ${String(p.meu).padStart(4)}  `
    + `${p.razao.toFixed(2).padStart(5)}x   ${p.hab}`);
}
