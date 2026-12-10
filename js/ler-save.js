/* ler-save.js — CLI: mostra o que o leitor extraiu de um .sav.
 *
 *   node js/ler-save.js ../saves/run-water/atual.sav
 *   node js/ler-save.js            (varre ../saves e lista todos)
 *
 * Serve de validação: se a espécie, o nível de captura e os golpes saem com
 * nome plausível, os offsets estão certos. Lixo aqui significa offset errado.
 */
const fs = require("fs");
const path = require("path");
const core = require("../../monotype-app/dados/rr-core.json");
const { lerSave } = require("./save.js");

const nomeEsp = (sp) => { const s = core.species[sp]; return s ? (s.k || s.n) : "?" + sp; };
const nomeGolpe = (m) => { const g = core.moves[m]; return g ? g.n : "?" + m; };
const nomeItem = (i) => core.items[i] || (i ? "?" + i : "—");

function mostrar(p) {
  console.log("\n==== " + p);
  const st = fs.statSync(p);
  console.log("gravado em: " + st.mtime.toLocaleString("pt-BR") + "  (" + st.size + " bytes)");
  let s;
  try { s = lerSave(p, core); } catch (e) { console.log("ERRO: " + e.message); return null; }

  const m = s.modos;
  console.log(`jogador: ${JSON.stringify(s.nome)}  TID 0x${s.tid.toString(16).toUpperCase()} `
    + `(público ${s.tid & 0xFFFF}, secreto ${s.tid >>> 16})`);
  console.log(`modos: hardcore=${m.hardcore} restrito=${m.restrito} scaled=${m.scaled} `
    + `espécie=${m.especie} learnset=${m.learnset} habilidade=${m.habilidade}`);
  console.log(`party ${s.party.length} · caixas ${s.caixas.length} · total ${s.todos.length}`);

  for (const k of s.party) {
    console.log(`  party  ${nomeEsp(k.sp).padEnd(14)} nv${String(k.lv).padStart(3)}  `
      + `IV[${k.iv.join(",")}]  ${nomeItem(k.item).padEnd(14)} ${k.mv.map(nomeGolpe).join(" / ")}`);
  }
  for (const k of s.caixas) {
    console.log(`  cx${String(k.caixa).padStart(2)}   ${nomeEsp(k.sp).padEnd(14)} capt.nv${String(k.nvCaptura).padStart(3)} `
      + `loc 0x${k.local.toString(16).padStart(2, "0")}  IV[${k.iv.join(",")}]  ${k.mv.map(nomeGolpe).join(" / ")}`);
  }
  return s;
}

const arg = process.argv[2];
if (arg) {
  mostrar(path.resolve(arg));
} else {
  const raiz = path.resolve(__dirname, "../../saves");
  const achados = [];
  for (const dir of fs.readdirSync(raiz)) {
    const d = path.join(raiz, dir);
    if (!fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d)) if (f.endsWith(".sav")) achados.push(path.join(d, f));
  }
  for (const p of achados) mostrar(p);
  console.log(`\n${achados.length} save(s). Atenção: o MyBoy só grava o .sav quando você salva`
    + ` DENTRO do jogo — os .st* são save states e podem estar mais recentes.`);
}
