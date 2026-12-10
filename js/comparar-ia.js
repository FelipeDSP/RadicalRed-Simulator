/* comparar-ia.js — a métrica de fidelidade: ROM contra ia.js, decisão por decisão.
 *
 * Entrada: `rrai-log.csv`, gravado pelo script Lua durante batalha REAL no mGBA
 * (ver rom/registrar-ia2.lua). Cada linha tem os 32 bytes crus da struct de
 * pensamento da IA mais o estado dos dois Pokémon em campo.
 *
 * Layout da struct, confirmado pelo log de campo (as notas nascem em 0x64 = 100 e
 * o aiFlags saiu 0x7, exatamente como a tabela da ROM dizia):
 *   +0x00 u8  aiState        (2 = terminou de processar)
 *   +0x01 u8  movesetIndex
 *   +0x02 u16 moveConsidered
 *   +0x04 s8  score[4]       <- o que interessa
 *   +0x0C u32 aiFlags
 *
 * O que é medido: para cada decisão final da ROM, reconstrói a mesma situação e
 * roda o laço do `ia.js` (replicado aqui para poder ler as notas uma por uma, em
 * vez de só o índice escolhido). Compara três coisas, da mais frouxa para a mais
 * rígida: o golpe escolhido cai no conjunto de melhores da ROM? a ordenação das
 * notas é a mesma? as notas são iguais número a número?
 *
 *   node js/comparar-ia.js
 */
const fs = require("fs");
const path = require("path");
const { carregar, MOTOR } = require("./dados.js");
const { Batalha, Mon } = require(path.join(MOTOR, "batalha.js"));
const { IA, FLAG } = require(path.join(MOTOR, "ia.js"));
const { IACalibrada } = require("./ia-calibrada.js");

const LOG = path.resolve(__dirname, "..", process.argv[2] || "rrai-log.csv");

const dados = carregar();
const core = dados.core;
const nomeEsp = (sp) => (core.species[sp] || {}).k || `?${sp}`;
const nomeGolpe = (m) => (core.moves[m] || {}).n || (m === 0 ? "—" : `?${m}`);

/* ---------------- leitura do log ---------------- */

function decodificar(hex) {
  const b = Buffer.from(hex, "hex");
  return {
    aiState: b[0], movesetIdx: b[1], moveConsid: b.readUInt16LE(2),
    notas: [b[4], b[5], b[6], b[7]],
    flags: b.readUInt32LE(12),
  };
}

function lerMon(s) {
  const p = s.split("|");
  return {
    sp: +p[0], lv: +p[1], hp: +p[2], maxhp: +p[3],
    mv: p[4].split(".").map(Number), pp: p[5].split(".").map(Number),
    hab: +p[6], t1: +p[7], t2: +p[8],
    estagios: p[9].split(".").map(Number), status1: +p[10], item: +p[11],
  };
}

const linhas = fs.readFileSync(LOG, "utf8").trim().split(/\r?\n/).slice(1)
  .map((l) => {
    const c = l.split(";");
    return { n: +c[0], ativo: +c[2], ia: decodificar(c[4]), mon0: lerMon(c[5]), mon1: lerMon(c[6]) };
  });

/* ---------------- reconstrução no motor ---------------- */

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

/* statStages do BattlePokemon: [0]=HP (não usado), [1]=atk [2]=def [3]=spe
 * [4]=spa [5]=spd, com 6 = neutro. O Mon do motor usa 0 = neutro. */
function montar(m) {
  const mon = new Mon(B.C, {
    sp: m.sp, lv: m.lv, mv: m.mv.filter((x) => x > 0),
    hab: core.abilities[m.hab] || null,
    item: core.items[m.item] || null,
  });
  mon.hp = m.hp;
  mon.maxhp = m.maxhp;
  mon.estagios = {
    atk: m.estagios[1] - 6, def: m.estagios[2] - 6, spe: m.estagios[3] - 6,
    spa: m.estagios[4] - 6, spd: m.estagios[5] - 6,
  };
  /* PP real, para o laço não descartar golpe que na ROM estava usável */
  mon.golpes.forEach((g, i) => { if (m.pp[i] !== undefined) g.pp = m.pp[i]; });
  return mon;
}

/* Replica o laço do `ia.js:escolherGolpe` mas devolvendo as NOTAS, não o índice.
 * Precisa ser replicado porque o original só expõe a escolha final. */
function notasDoPort(ia, atk, def, flags) {
  const notas = atk.golpes.map((g) => (g && g.pp > 0 ? 100 : 0));
  let f = flags, logicId = 0;
  while (f !== 0) {
    if (f & 1) {
      for (let i = 0; i < notas.length; i++) {
        if (notas[i] <= 0 || !atk.golpes[i]) continue;
        notas[i] = ia._script(logicId, atk, def, atk.golpes[i], notas[i], flags, { iaEsperta: true });
      }
    }
    f >>= 1; logicId++;
  }
  while (notas.length < 4) notas.push(0);
  return notas;
}

const argmax = (v) => {
  const mx = Math.max(...v);
  return { mx, idx: v.map((x, i) => (x === mx ? i : -1)).filter((i) => i >= 0) };
};

/* ---------------- comparação ---------------- */

/* CALIBRADA=1 usa a IA com o _positives implementado; sem a variável, usa o port
 * do app como está. É assim que se vê o número subir: rodar os dois e comparar. */
const ia = process.env.CALIBRADA
  ? new IACalibrada(B.C, () => 0.5, B)
  : new IA(B.C, () => 0.5);
console.log(`IA usada: ${process.env.CALIBRADA ? "CALIBRADA" : "port do app (stub)"}`);
const finais = linhas.filter((l) => l.ia.aiState === 2);
const vistos = new Set();
let total = 0, naArgmax = 0, mesmaOrdem = 0, identicas = 0;
let esperado = 0, empatesPort = 0, empatesRom = 0;
let teto = 0;
const falhas = [];
const porAtk = new Map();   // fidelidade por Pokémon atacante

console.log(`log: ${linhas.length} linhas · ${finais.length} com aiState=2 (decisão fechada)`);
const flagsVistas = [...new Set(linhas.map((l) => l.ia.flags))];
console.log(`aiFlags observadas em batalha real: ${flagsVistas.map((f) => "0x" + f.toString(16)).join(", ")}\n`);

for (const l of finais) {
  const chave = `${l.mon1.sp}|${l.ia.notas.join(",")}|${l.mon0.sp}|${l.mon1.hp}`;
  if (vistos.has(chave)) continue;
  vistos.add(chave);

  let atk, def;
  try { atk = montar(l.mon1); def = montar(l.mon0); }
  catch (e) { falhas.push(`${nomeEsp(l.mon1.sp)}: ${e.message}`); continue; }
  if (!atk.golpes.length) continue;

  const rom = l.ia.notas.slice(0, atk.golpes.length);
  const port = notasDoPort(ia, atk, def, l.ia.flags).slice(0, atk.golpes.length);

  const aR = argmax(rom), aP = argmax(port);
  /* MÉTRICA HONESTA. A primeira versão perguntava "o conjunto de melhores do port
   * intersecta o da ROM?" — e isso dava 96,6% por artefato: o port empata quase
   * tudo em 100, então o conjunto dele contém TODOS os golpes e sempre intersecta.
   * Não era concordância, era o port se abstendo.
   *
   * O certo é a probabilidade de a escolha REAL do port cair no argmax da ROM: ele
   * sorteia uniformemente entre os empatados dele, logo
   *   P = |interseção| / |empatados do port|
   * Um port que empata 4 e acerta por sorte vale 0,25, não 1. */
  const inter = aP.idx.filter((i) => aR.idx.includes(i)).length;
  const pAcerto = inter / aP.idx.length;
  const ok1 = pAcerto > 0.999;
  const ordR = rom.map((_, i) => i).sort((a, b) => rom[b] - rom[a]).join(",");
  const ordP = port.map((_, i) => i).sort((a, b) => port[b] - port[a]).join(",");
  const ok2 = ordR === ordP;
  const ok3 = rom.every((x, i) => x === port[i]);

  total++; if (ok1) naArgmax++; if (ok2) mesmaOrdem++; if (ok3) identicas++;
  {
    const k = nomeEsp(l.mon1.sp);
    if (!porAtk.has(k)) porAtk.set(k, { n: 0, esp: 0, certo: 0 });
    const e = porAtk.get(k);
    e.n++; e.esp += pAcerto; if (ok1) e.certo++;
  }
  esperado += pAcerto;
  /* TETO: a ROM tambem sorteia entre os golpes que ela empata. Mesmo um port
     PERFEITO, com o conjunto de empates identico, so acertaria 1/|empates| das
     vezes. Sem isso, 57% parece erro de 43 pontos quando o maximo possivel ja
     e bem menor que 100. */
  teto += 1 / aR.idx.length;
  empatesPort += aP.idx.length;
  empatesRom += aR.idx.length;

  const marca = ok3 ? "IDÊNTICO" : (ok2 ? "mesma ordem"
    : (pAcerto > 0.999 ? "escolha certa" : `acerta ${(100 * pAcerto).toFixed(0)}%`));
  if (!process.env.RESUMIR) console.log(`${nomeEsp(l.mon1.sp).padEnd(13)} vs ${nomeEsp(l.mon0.sp).padEnd(13)} | `
    + `ROM ${JSON.stringify(rom).padEnd(22)} port ${JSON.stringify(port).padEnd(22)} ${marca}`);
  if (!ok1 && !process.env.RESUMIR) {
    console.log(`     ROM escolhe: ${aR.idx.map((i) => nomeGolpe(atk.golpes[i].id)).join(" ou ")}`);
    console.log(`     port escolhe: ${aP.idx.map((i) => nomeGolpe(atk.golpes[i].id)).join(" ou ")}`);
  }
}

const pc = (x) => `${((100 * x) / Math.max(1, total)).toFixed(1)}%`;
console.log(`\n=== FIDELIDADE sobre ${total} decisões reais ===`);
console.log(`  acerto ESPERADO do golpe:  ${pc(esperado)}   <- a métrica que vale`);
console.log(`  acerta com certeza:        ${naArgmax}/${total}  ${pc(naArgmax)}`);
console.log(`  mesma ordem de notas:      ${mesmaOrdem}/${total}  ${pc(mesmaOrdem)}`);
console.log(`  notas idênticas:           ${identicas}/${total}  ${pc(identicas)}`);
console.log(`\n  golpes empatados no topo, média por decisão:`);
console.log(`     ROM  ${(empatesRom / total).toFixed(2)}        port ${(empatesPort / total).toFixed(2)}`);
/* A média esconde que a fidelidade varia MUITO de Pokémon para Pokémon, e a
   pergunta prática é sempre sobre um chefe específico: "a IA DESTE chefe está
   igual?". SO_ESTES=nome,nome filtra e soma só esses. */
const SO = process.env.SO_ESTES
  ? new Set(process.env.SO_ESTES.split(",").map((x) => x.trim()))
  : null;
const linhasAtk = [...porAtk.entries()]
  .filter(([k]) => !SO || SO.has(k))
  .sort((a, b) => b[1].n - a[1].n);
if (linhasAtk.length) {
  console.log(`
  por ATACANTE${SO ? " (filtrado)" : ""}:`);
  console.log(`  ${"Pokémon".padEnd(20)} ${"decisões".padStart(8)} ${"esperado".padStart(9)} ${"certo".padStart(7)}`);
  let n = 0, e = 0, c = 0;
  for (const [k, v] of linhasAtk) {
    n += v.n; e += v.esp; c += v.certo;
    console.log(`  ${k.padEnd(20)} ${String(v.n).padStart(8)} `
      + `${(100 * v.esp / v.n).toFixed(1).padStart(8)}% ${(100 * v.certo / v.n).toFixed(1).padStart(6)}%`);
  }
  console.log(`  ${"TOTAL".padEnd(20)} ${String(n).padStart(8)} `
    + `${(100 * e / n).toFixed(1).padStart(8)}% ${(100 * c / n).toFixed(1).padStart(6)}%`);
}

console.log("");
console.log(`  TETO desta metrica: ${(100 * teto / total).toFixed(1)}%`);
console.log("  A ROM sorteia entre os golpes que ela mesma empata, entao nem um port");
console.log("  PERFEITO acertaria 100%. Compare o esperado com ESTE numero.");
console.log(`  aproveitamento: ${(100 * esperado / teto).toFixed(1)}% do maximo possivel`);
console.log("");
console.log("");
console.log("  NÃO conclua daí que as taxas do arena estão otimistas. Eu escrevi isso");
console.log("  aqui por muito tempo, e js/quanto-importa.js mostrou que está errado: a");
console.log("  rede treinada ganha 97% contra uma IA que sempre bate mais forte e só");
console.log("  46% contra uma que sorteia. A relação entre força da IA e taxa de");
console.log("  vitória não é monotônica, porque a rede aprende o PADRÃO de quem a");
console.log("  treinou — uma IA mais fraca pode DERRUBAR a taxa em vez de inflá-la.");
console.log("");
console.log("  O que se pode afirmar: trocar a IA move a resposta entre 46% e 97%,");
console.log("  então a fidelidade importa muito, e o número do arena vale contra ESTE");
console.log("  chefe simulado, não contra o da ROM.");
if (falhas.length) {
  console.log(`\n${falhas.length} situações não reconstruídas:`);
  for (const f of falhas.slice(0, 5)) console.log("   " + f);
}
