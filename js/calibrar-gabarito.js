/* calibrar-gabarito.js — onde o port da IA responde diferente da ROM.
 *
 * O `gabarito.json` traz situações REAIS do jogo com as notas que a IA da ROM
 * atribuiu, extraídas de fotos da RAM. Aqui o `js/ia-calibrada.js` — o port que
 * o TREINO usa — responde as mesmas situações, e a diferença é agrupada por
 * EFEITO de golpe.
 *
 * Por que por efeito e não por golpe: a IA da ROM faz `switch` no campo
 * `effect` do `gBattleMoves`, então os erros vêm em família. "Erra em Nasty
 * Plot" é uma anedota; "erra em todo golpe de efeito 53" é uma regra para
 * consertar, e consertá-la vale para os 171 chefes de uma vez.
 *
 * A medida é o ERRO POR NOTA, não a escolha final. Comparar só a escolha
 * esconde o tamanho do engano: um golpe que deveria valer 109 e vale 100 ainda
 * pode ser escolhido por sorte, e aí o erro fica invisível até a situação em
 * que ele decide.
 *
 *     node js/calibrar-gabarito.js
 */
const fs = require("fs");
const path = require("path");
const { carregar, MOTOR } = require("./dados.js");
const { Batalha } = require(path.join(MOTOR, "batalha.js"));
const { IACalibrada } = require("./ia-calibrada.js");

/* O EFEITO do golpe vem da ROM, não do rr-core.json — lá não existe esse campo
   (um golpe tem n, t, p, a, pp, c, pr, sec, tg). A IA da ROM faz `switch` no
   `effect` do gBattleMoves, então é por ele que o erro se agrupa em família. */
const EFEITOS = JSON.parse(fs.readFileSync(path.join(__dirname, "../rom/efeitos.json"), "utf-8"));

const ARQ = path.resolve(process.argv[2] || path.join(__dirname, "../gabarito.json"));
if (!fs.existsSync(ARQ)) {
  console.error(`não achei ${ARQ} — rode python rom/exportar-gabarito.py`);
  process.exit(1);
}

const dados = carregar();
const core = dados.core;
const casos = JSON.parse(fs.readFileSync(ARQ, "utf-8"));
/* Os dois lotes de foto nao valem o mesmo. As de `ram/estado0/` saem em
   aiState == 0, antes de a IA pontuar, e o comparador de DANO mostrou que o
   estado dos combatentes ali esta pela metade — dano 2x fora. Media junta
   mistura erro de regra com pobreza de foto. LOTE=todos junta de proposito. */
const LOTE = process.env.LOTE || "todos";
const usados = casos.filter((c) => LOTE === "todos" || c.lote === LOTE);

const nomeEsp = (sp) => { const s = core.species[sp]; return (s && (s.k || s.n)) || `?${sp}`; };
const nomeMv = (mv) => (core.moves[mv] && core.moves[mv].n) || `?${mv}`;

/* o Mon sai do gabarito-mon.js: o comparador de DANO monta pelo mesmo
   caminho, e duas cópias divergiriam sem dar sintoma. */
const { montar: montarMon } = require("./gabarito-mon.js");
const montar = (B, cru, lado) => montarMon(B, core, cru, lado);

/* as notas do port, uma a uma — o mesmo laço que a IA roda */
function notasDoPort(ia, atk, def, flags) {
  const notas = atk.golpes.map((g) => (g && g.pp > 0 ? 100 : 0));
  let f = flags, logicId = 0;
  while (f !== 0) {
    if (f & 1) {
      for (let i = 0; i < notas.length; i++) {
        if (!atk.golpes[i]) continue;
        notas[i] = ia._script(logicId, atk, def, atk.golpes[i], notas[i], flags,
                              { iaEsperta: true });
      }
    }
    f >>= 1; logicId++;
  }
  return notas;
}

const B = new Batalha(core, { rng: () => 0.5 });
/* as correções medidas entram aqui também: medir contra um motor sem elas
   seria medir a fidelidade de algo que o treino não usa. A IA calibrada entra
   ANTES do instalar: a correção de troca envolve `B.ia._positives` (pivô,
   Knock Off), e medir uma IA avulsa mediria o que o treino não usa. */
B.ia = new IACalibrada(B.C, () => 0.5, B);
require("./correcoes.js").instalar(B);
const ia = B.ia;

let n = 0, exatas = 0, erroTotal = 0;
const porEfeito = new Map();
const exemplos = [];

for (const c of usados) {
  let A, D;
  try { A = montar(B, c.atk, "ia"); D = montar(B, c.dfs, "eu"); }
  catch (e) { continue; }
  if (!A.golpes.length) continue;
  let notas;
  try { notas = notasDoPort(ia, A, D, 0x7); } catch (e) { continue; }

  for (let i = 0; i < A.golpes.length; i++) {
    const g = A.golpes[i];
    const rom = c.notas[i];
    if (rom == null) continue;
    const meu = notas[i];
    n++;
    const dif = meu - rom;
    if (dif === 0) exatas++;
    erroTotal += Math.abs(dif);

    const ef = EFEITOS[String(g.id)];
    const chave = ef != null ? ef : "?";
    if (!porEfeito.has(chave)) porEfeito.set(chave, { n: 0, exatas: 0, soma: 0, nomes: new Set() });
    const e = porEfeito.get(chave);
    e.n++; e.soma += dif; e.nomes.add(g.n);
    if (dif === 0) e.exatas++;
    else if (exemplos.length < 400) {
      exemplos.push({ ef: chave, atk: nomeEsp(c.atk.sp), def: nomeEsp(c.dfs.sp),
                      mv: g.n, rom, meu, dif });
    }
  }
}

console.log(`lote "${LOTE}": ${usados.length} situações · ${n} notas comparadas\n`);
console.log(`=== o port acerta ${exatas}/${n} notas (${(100 * exatas / n).toFixed(1)}%) ===`);
console.log(`    erro médio por nota: ${(erroTotal / n).toFixed(2)} pontos\n`);

const linhas = [...porEfeito.entries()]
  .map(([ef, v]) => ({ ef, ...v, erradas: v.n - v.exatas, vies: v.soma / v.n }))
  .filter((x) => x.erradas > 0)
  .sort((a, b) => b.erradas - a.erradas);

console.log(`  ${"efeito".padStart(6)} ${"erradas".padStart(8)} ${"de".padStart(4)} ${"viés".padStart(7)}   golpes`);
for (const l of linhas) {
  const nomes = [...l.nomes].slice(0, 4).join(", ");
  console.log(`  ${String(l.ef).padStart(6)} ${String(l.erradas).padStart(8)} ${String(l.n).padStart(4)} `
    + `${l.vies.toFixed(1).padStart(7)}   ${nomes}`);
}
console.log("\n  viés = quanto o port dá A MAIS que a ROM, em média. Negativo = dá a menos.");
console.log("  Efeito é o campo `effect` do gBattleMoves: a IA da ROM faz switch nele,");
console.log("  então erro agrupado por efeito é uma REGRA para consertar, não uma anedota.");

/* detalhe por efeito: o VIÉS sozinho não diz a regra. "+10 em média" pode ser
   um bônus que o port dá e a ROM não, ou uma penalidade que a ROM dá e o port
   não — e o conserto é diferente nos dois casos. */
if (process.env.DETALHE) {
  const alvo = process.env.DETALHE.split(",").map((x) => x.trim());
  console.log("");
  console.log("  detalhe dos efeitos pedidos:");
  for (const ef of alvo) {
    const casos = exemplos.filter((x) => String(x.ef) === ef);
    const todos = porEfeito.get(Number(ef)) || porEfeito.get(ef);
    console.log("");
    console.log(`  efeito ${ef} — ${[...(todos ? todos.nomes : [])].join(", ")}`);
    for (const c of casos) {
      console.log(`     ${c.atk.padEnd(20)} vs ${c.def.padEnd(20)} ${c.mv.padEnd(14)} `
        + `ROM ${String(c.rom).padStart(4)}  port ${String(c.meu).padStart(4)}`);
    }
  }
}

const piores = exemplos.sort((a, b) => Math.abs(b.dif) - Math.abs(a.dif)).slice(0, 12);
if (piores.length) {
  console.log("\n  os maiores enganos:");
  for (const p of piores) {
    console.log(`  ef ${String(p.ef).padStart(3)}  ${p.atk.padEnd(18)} vs ${p.def.padEnd(18)} `
      + `${p.mv.padEnd(15)} ROM ${String(p.rom).padStart(4)}  port ${String(p.meu).padStart(4)}`);
  }
}
