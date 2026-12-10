/* conferir-escolha-ia.js — a IA do Surge que eu fiz escolhe o mesmo que a do jogo?
 *
 * Esta é a pergunta que ficou aberta a tarde inteira, e aqui ela é respondida
 * pelo COMPORTAMENTO, não pelas notas internas.
 *
 * A métrica antiga (`comparar-ia.js`, 57,2%) compara as NOTAS que a ROM atribui
 * a cada golpe contra as que o meu port atribui. É mais fina, mas exige ler a
 * struct de pensamento da IA, e mede uma coisa que o jogador nunca vê.
 *
 * Aqui a pergunta é direta: naquela situação, o Surge usou X. A minha IA, na
 * MESMA situação, usaria X? É o que importa na prática — se as duas escolhem
 * igual, não interessa se chegam lá por contas diferentes.
 *
 * Entrada: `rrai-dano.csv` com linhas de tipo `M` (golpe executado), gravadas
 * pelo `rom/registrar-dano.lua` durante batalha real. Só linhas em que o
 * atacante é o adversário (banco ímpar) entram.
 *
 * O QUE ESTA MEDIDA NÃO COBRE: quando o chefe TROCA de Pokémon em vez de
 * atacar. A ordem das checagens do `ShouldSwitch` nunca foi localizada na ROM,
 * então a troca continua inferida. Uma troca não gera golpe, logo não aparece
 * aqui — e eu prefiro dizer isso a deixar o número parecer mais completo do que é.
 *
 *     node js/conferir-escolha-ia.js [arquivo.csv]
 */
const fs = require("fs");
const path = require("path");
const { carregar, MOTOR } = require("./dados.js");
const { Batalha, Mon } = require(path.join(MOTOR, "batalha.js"));
const { IA } = require(path.join(MOTOR, "ia.js"));
const { IACalibrada } = require("./ia-calibrada.js");

const ARQ = path.resolve(process.argv[2] || path.join(__dirname, "../rrai-dano.csv"));
if (!fs.existsSync(ARQ)) {
  console.error(`não achei ${ARQ}`);
  console.error("rode rom/registrar-dano.lua no mGBA e lute contra o chefe.");
  process.exit(1);
}

const dados = carregar();
const core = dados.core;
const nomeEsp = (sp) => { const s = core.species[sp]; return (s && (s.k || s.n)) || `?${sp}`; };
const nomeMv = (mv) => (core.moves[mv] && core.moves[mv].n) || `?${mv}`;

/* "sp|lv|atk|def|spe|spa|spd|golpes|pp|hab|t1|t2|stages|hp|maxhp|item|status|sub[|cd]" */
function lerMon(txt) {
  const c = String(txt).split("|");
  if (c.length < 16) return null;
  const stg = c[12].split(".").map(Number);
  return {
    sp: +c[0], lv: +c[1],
    st: { atk: +c[2], def: +c[3], spe: +c[4], spa: +c[5], spd: +c[6] },
    mv: c[7].split(".").map(Number),
    pp: c[8].split(".").map(Number),
    hab: core.abilities[+c[9]] || null,
    tipos: [+c[10], +c[11]],
    /* a ROM guarda 6 como neutro; o motor usa 0 */
    stages: { atk: stg[1] - 6, def: stg[2] - 6, spe: stg[3] - 6,
              spa: stg[4] - 6, spd: stg[5] - 6 },
    hp: +c[13], maxhp: +c[14],
    item: core.items[+c[15]] || null,
    status: c[16] || null,
  };
}

function montar(B, cru) {
  if (!core.species[cru.sp]) return null;
  const m = new Mon(B.C, { sp: cru.sp, lv: cru.lv, mv: cru.mv.filter((x) => x > 0),
                           hab: cru.hab, item: cru.item });
  m.st = { hp: cru.maxhp, ...cru.st };
  m.maxhp = cru.maxhp; m.hp = cru.hp;
  m.tipos = cru.tipos;
  m.status = cru.status || null;
  m.estagios = cru.stages;
  m.golpes = cru.mv.filter((x) => x > 0).map((id, k) => {
    const g = core.moves[id];
    return g ? { ...g, pp: cru.pp[k] != null ? cru.pp[k] : g.pp, id } : null;
  }).filter(Boolean);
  return m;
}

const linhas = fs.readFileSync(ARQ, "utf-8").trim().split(/\r?\n/);
linhas.shift();

const B = new Batalha(core, { rng: () => 0.5 });
const IAS = [
  ["calibrada", new IACalibrada(B.C, () => 0.5, B)],
  ["port do motor", new IA(B.C, () => 0.5)],
];

const res = IAS.map(([nome]) => ({ nome, n: 0, acertos: 0, esperado: 0 }));
const porEsp = new Map();
const erros = [];
let brutas = 0, foraDoChefe = 0, semDado = 0;

for (const l of linhas) {
  const c = l.split(";");
  if (c[0] !== "M") continue;
  brutas++;
  const banco = +c[5];
  if (banco % 2 === 0) { foraDoChefe++; continue; }   /* banco par = jogador */
  const golpe = +c[4];
  const atk = lerMon(c[12]), def = lerMon(c[13]);
  if (!atk || !def || !core.species[atk.sp] || !core.species[def.sp]) { semDado++; continue; }

  const A = montar(B, atk), D = montar(B, def);
  if (!A || !D || !A.golpes.length) { semDado++; continue; }
  const usado = A.golpes.findIndex((g) => g.id === golpe);
  if (usado < 0) { semDado++; continue; }    /* golpe fora do moveset lido */

  for (let k = 0; k < IAS.length; k++) {
    const ia = IAS[k][1];
    let escolhido;
    try { escolhido = ia.escolherGolpe(A, D, 0x7); } catch (e) { continue; }
    /* a IA pode devolver índice ou objeto, conforme o caminho */
    const idx = typeof escolhido === "number"
      ? escolhido
      : A.golpes.findIndex((g) => g === escolhido || (escolhido && g.id === escolhido.id));
    res[k].n++;
    if (idx === usado) res[k].acertos++;
  }

  const chave = nomeEsp(atk.sp);
  if (!porEsp.has(chave)) porEsp.set(chave, { n: 0, ok: 0 });
  const e = porEsp.get(chave);
  e.n++;
  let idx0;
  try {
    const x = IAS[0][1].escolherGolpe(A, D, 0x7);
    idx0 = typeof x === "number" ? x : A.golpes.findIndex((g) => g === x || (x && g.id === x.id));
  } catch (err) { idx0 = -1; }
  if (idx0 === usado) e.ok++;
  else if (erros.length < 12) {
    erros.push({ atk: nomeEsp(atk.sp), def: nomeEsp(def.sp),
                 hpA: Math.round(100 * atk.hp / atk.maxhp),
                 hpD: Math.round(100 * def.hp / def.maxhp),
                 jogo: nomeMv(golpe),
                 meu: idx0 >= 0 && A.golpes[idx0] ? A.golpes[idx0].n : "?" });
  }
}

console.log(`${brutas} golpes registrados · ${foraDoChefe} seus (ignorados) · `
  + `${semDado} sem dado utilizável\n`);
if (!res[0].n) {
  console.log("nenhuma escolha do chefe utilizável ainda.");
  console.log("Carregue rom/registrar-dano.lua no mGBA e lute contra ele.");
  process.exit(0);
}

console.log("=== a IA do simulador escolheu o MESMO golpe que o jogo? ===");
for (const r of res) {
  console.log(`  ${r.nome.padEnd(16)} ${r.acertos}/${r.n}  ${(100 * r.acertos / r.n).toFixed(1)}%`);
}

const ordem = [...porEsp.entries()].sort((a, b) => b[1].n - a[1].n);
if (ordem.length > 1) {
  console.log("\n  por Pokémon do chefe (IA calibrada):");
  for (const [k, v] of ordem) {
    console.log(`  ${k.padEnd(20)} ${String(v.ok).padStart(3)}/${String(v.n).padEnd(3)} `
      + `${(100 * v.ok / v.n).toFixed(1).padStart(5)}%`);
  }
}

if (erros.length) {
  console.log("\n  onde discordou:");
  for (const e of erros) {
    console.log(`  ${e.atk} ${e.hpA}% vs ${e.def} ${e.hpD}%  `
      + `jogo: ${e.jogo.padEnd(16)} simulador: ${e.meu}`);
  }
}

console.log("\n  NÃO coberto: quando o chefe TROCA de Pokémon em vez de atacar.");
console.log("  A ordem das checagens do ShouldSwitch nunca foi localizada na ROM,");
console.log("  então a troca segue inferida — e uma troca não gera golpe, logo não");
console.log("  aparece nesta conta.");
