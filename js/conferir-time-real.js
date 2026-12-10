/* conferir-time-real.js — o time do chefe no JOGO contra o time que eu simulo.
 *
 * Este é o teste que decide se vale a pena olhar qualquer outro número. Dano,
 * crítico e fidelidade da IA são refinamentos; se a ESPÉCIE, o NÍVEL, o ITEM ou
 * os GOLPES do time do chefe estiverem errados, tudo o que o simulador mediu é
 * sobre uma luta que não existe.
 *
 * Entrada: `rrai-dano.csv`, gravado por `rom/registrar-dano.lua` enquanto você
 * joga a luta de verdade. As linhas de tipo `E` são "entrou em campo", com o
 * estado completo do Pokémon lido da RAM do jogo.
 *
 * Em simples, o banco 0 é o do jogador e o 1 é o do adversário. Comparo o que
 * apareceu no banco 1 com o que o `Ambiente` monta para o mesmo chefe, campo a
 * campo, na dificuldade cheia (sem desconto do currículo).
 *
 *     node js/conferir-time-real.js [chefe] [arquivo.csv]
 */
const fs = require("fs");
const path = require("path");
const { carregar, acharChefe, SAVE_PADRAO } = require("./dados.js");
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { Ambiente } = require("./env.js");

const CHEFE = process.argv[2] || "Surge";
const ARQ = path.resolve(process.argv[3] || path.join(__dirname, "../rrai-dano.csv"));

if (!fs.existsSync(ARQ)) {
  console.error(`não achei ${ARQ}`);
  console.error("rode rom/registrar-dano.lua no mGBA e lute contra o chefe.");
  process.exit(1);
}

const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, CHEFE);
if (!chefe) { console.error(`chefe não encontrado: ${CHEFE}`); process.exit(1); }

/* "espécie|nível|atk|def|spe|spa|spd|golpes|hab|t1|t2|stages|hp|maxhp|item" */
function lerMon(txt) {
  const c = String(txt).split("|");
  if (c.length < 15) return null;
  return {
    sp: +c[0], lv: +c[1],
    st: { atk: +c[2], def: +c[3], spe: +c[4], spa: +c[5], spd: +c[6] },
    mv: c[7].split(".").map(Number).filter((x) => x > 0),
    hab: +c[8], t1: +c[9], t2: +c[10],
    maxhp: +c[13], item: +c[14],
  };
}

const nomeEsp = (sp) => { const s = core.species[sp]; return (s && (s.k || s.n)) || `?${sp}`; };
const nomeMv = (mv) => (core.moves[mv] && core.moves[mv].n) || (mv ? `?${mv}` : "—");
const nomeIt = (it) => (it ? (core.items[it] || `?${it}`) : null);

/* ---- o que o JOGO mostrou ---- */
const linhas = fs.readFileSync(ARQ, "utf-8").trim().split(/\r?\n/);
linhas.shift();
const vistos = new Map();          /* banco ímpar = adversário, por espécie */
const meusVistos = new Map();
for (const l of linhas) {
  const c = l.split(";");
  if (c[0] !== "E") continue;
  const banco = +c[7];
  const m = lerMon(c[12]);
  if (!m || !m.sp) continue;
  const alvo = banco % 2 === 1 ? vistos : meusVistos;
  if (!alvo.has(m.sp)) alvo.set(m.sp, m);
}

if (!vistos.size) {
  console.log("nenhum Pokémon adversário registrado ainda.");
  console.log("Carregue o script no mGBA e entre na luta; cada Pokémon que pisa");
  console.log("no campo vira uma linha. rrdano_status() mostra o total.");
  process.exit(0);
}

/* ---- o que eu SIMULO ---- */
const save = lerSave(SAVE_PADRAO, core);
const env = new Ambiente(dados, {
  chefeId: chefe.id, cfgTime: comoEsta(save, dados), dificuldade: 1,
});
env.reset(1);

console.log(`chefe: ${chefe.nome}`);
console.log(`jogo:      ${[...vistos.values()].map((m) => `${nomeEsp(m.sp)} nv${m.lv}`).join(", ")}`);
console.log(`simulador: ${env.ia.map((m) => `${m.nome} nv${m.nivel}`).join(", ")}\n`);

let campos = 0, iguais = 0;
const faltam = [];
for (const [sp, real] of vistos) {
  const sim = env.ia.find((m) => m.sp === sp);
  if (!sim) {
    faltam.push(real);
    console.log(`✗ ${nomeEsp(sp)} apareceu no JOGO e não está no meu time simulado`);
    continue;
  }
  const checar = [
    ["nível", real.lv, sim.nivel],
    ["HP máx", real.maxhp, sim.maxhp],
    ["ataque", real.st.atk, sim.st.atk],
    ["defesa", real.st.def, sim.st.def],
    ["sp.atk", real.st.spa, sim.st.spa],
    ["sp.def", real.st.spd, sim.st.spd],
    ["velocidade", real.st.spe, sim.st.spe],
    ["item", nomeIt(real.item), sim.item || null],
    ["tipo 1", real.t1, sim.tipos[0]],
    ["tipo 2", real.t2, sim.tipos[1] != null ? sim.tipos[1] : sim.tipos[0]],
    ["habilidade", core.abilities[real.hab] || null, sim.hab || null],
    ["golpes", real.mv.map(nomeMv).sort().join(", "),
     sim.golpes.filter(Boolean).map((g) => g.n).sort().join(", ")],
  ];
  const ruins = checar.filter(([, a, b]) => String(a) !== String(b));
  campos += checar.length;
  iguais += checar.length - ruins.length;
  if (!ruins.length) {
    console.log(`✓ ${nomeEsp(sp).padEnd(22)} 12/12 campos idênticos`);
  } else {
    console.log(`✗ ${nomeEsp(sp).padEnd(22)} ${checar.length - ruins.length}/${checar.length} campos`);
    for (const [k, a, b] of ruins) {
      console.log(`     ${k.padEnd(12)} jogo: ${String(a).padEnd(34)} simulador: ${b}`);
    }
  }
}

const naoVistos = env.ia.filter((m) => !vistos.has(m.sp));
if (naoVistos.length) {
  console.log(`\n(${naoVistos.length} do time simulado ainda não pisaram no campo: `
    + `${naoVistos.map((m) => m.nome).join(", ")})`);
}

console.log(`\n=== ${iguais}/${campos} campos conferem `
  + `(${(100 * iguais / Math.max(1, campos)).toFixed(1)}%) em ${vistos.size} Pokémon ===`);
if (iguais === campos && !faltam.length) {
  console.log("O time do chefe no simulador é o time do chefe no jogo. A base está certa.");
} else {
  console.log("Há divergência. É isto que tem de ser corrigido ANTES de olhar");
  console.log("qualquer taxa de vitória — ela foi medida contra outra luta.");
}
