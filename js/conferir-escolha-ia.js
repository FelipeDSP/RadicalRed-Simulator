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
const { carregar, acharChefe, MOTOR } = require("./dados.js");
/* path já é importado acima; campo.js é do motor */
const { Campo, campoDoChefe } = require(path.join(MOTOR, "campo.js"));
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

function montar(B, cru, lado) {
  if (!core.species[cru.sp]) return null;
  const m = new Mon(B.C, { sp: cru.sp, lv: cru.lv, mv: cru.mv.filter((x) => x > 0),
                           hab: cru.hab, item: cru.item });
  m.st = { hp: cru.maxhp, ...cru.st };
  m.maxhp = cru.maxhp; m.hp = cru.hp;
  m.tipos = cru.tipos;
  m.status = cru.status || null;
  m.estagios = cru.stages;
  /* `_lado` diz de que lado do campo ele está, e é por ele que telas, hazards e
     Tailwind entram na conta de dano e de velocidade. Sem isso o motor calcula
     outra coisa — foi a diferença inteira entre 66% e o esperado, achada
     comparando um Pokémon VIVO do ambiente com a sua reconstrução, campo a
     campo. `entrou` marca que ele já pisou em campo. */
  m._lado = lado;
  m.entrou = true;
  m.golpes = cru.mv.filter((x) => x > 0).map((id, k) => {
    const g = core.moves[id];
    return g ? { ...g, pp: cru.pp[k] != null ? cru.pp[k] : g.pp, id } : null;
  }).filter(Boolean);
  return m;
}

const linhas = fs.readFileSync(ARQ, "utf-8").trim().split(/\r?\n/);
linhas.shift();

/* O MESMO Ambiente do treino, não uma batalha remontada à mão.
 *
 * O ambiente aplica correções por cima do motor — Freeze-Dry contando 2x contra
 * Water, o recuo que falta no Chloroblast, as regras de terreno — e todas mudam
 * o DANO, que muda as notas da IA. Uma batalha crua produz outro adversário.
 *
 * Pego no auto-teste, e custou três tentativas: a IA calibrada concordava com
 * ELA MESMA em 62,8%. Não era desempate (corrigi isso), não era o campo
 * (corrigi isso também) — era o motor sem as correções. Reaproveitar o
 * Ambiente elimina a classe inteira do problema, porque não há o que esquecer.
 */
const { Ambiente } = require("./env.js");
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { SAVE_PADRAO } = require("./dados.js");

const chefeCmp = acharChefe(dados.chefes, process.env.RR_CHEFE || "Surge");
const envCmp = new Ambiente(dados, {
  chefeId: chefeCmp.id, cfgTime: comoEsta(lerSave(SAVE_PADRAO, core), dados),
  dificuldade: 1,
});
envCmp.reset(1);
const B = envCmp.B;
console.log(`chefe: ${chefeCmp.nome}`);

const IAS = [
  /* a IA que o Ambiente instalou: mesma instância, mesmo motor corrigido */
  ["calibrada", B.ia],
  ["port do motor", new IA(B.C, () => 0.5)],
];

/* FREQUÊNCIA, não réplica da lógica.
 *
 * A primeira versão replicava o laço de pontuação da IA para ler as notas uma a
 * uma. Deu 62,8% comparando a IA calibrada com ELA MESMA, e caçar a diferença
 * custou três tentativas: não era desempate, não era o campo do chefe, não era
 * o motor sem correções. Replicar lógica é sempre assim — a cópia diverge do
 * original em algum detalhe que ninguém lembra.
 *
 * Aqui a IA é chamada DE VERDADE, várias vezes, com sorteios diferentes. A
 * fração de vezes em que ela escolhe o golpe que o jogo usou É a probabilidade
 * de concordância. Não há o que replicar, logo não há o que divergir.
 */
const TENTATIVAS = 40;

function pEscolher(ia, B, atk, def, alvoIdx) {
  const rngOriginal = B.rng;
  let acertos = 0, validas = 0;
  for (let t = 0; t < TENTATIVAS; t++) {
    let x = (t * 2654435761 + 12345) >>> 0;
    B.rng = () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; };
    let esc;
    try { esc = ia.escolherGolpe(atk, def, 0x7); } catch (e) { continue; }
    const idx = typeof esc === "number"
      ? esc
      : atk.golpes.findIndex((g) => g === esc || (esc && g.id === esc.id));
    if (idx < 0) continue;
    validas++;
    if (idx === alvoIdx) acertos++;
  }
  B.rng = rngOriginal;
  return validas ? acertos / validas : null;
}

const res = IAS.map(([nome]) => ({ nome, n: 0, acertos: 0, esperado: 0 }));
const porEsp = new Map();
const erros = [];
let brutas = 0, foraDoChefe = 0, semDado = 0;
let teto = 0, nTeto = 0;

for (const l of linhas) {
  const c = l.split(";");
  if (c[0] !== "M") continue;
  brutas++;
  const banco = +c[5];
  if (banco % 2 === 0) { foraDoChefe++; continue; }   /* banco par = jogador */
  const golpe = +c[4];
  const atk = lerMon(c[12]), def = lerMon(c[13]);
  if (!atk || !def || !core.species[atk.sp] || !core.species[def.sp]) { semDado++; continue; }

  const A = montar(B, atk, "ia"), D = montar(B, def, "eu");
  if (!A || !D || !A.golpes.length) { semDado++; continue; }
  const usado = A.golpes.findIndex((g) => g.id === golpe);
  if (usado < 0) { semDado++; continue; }    /* golpe fora do moveset lido */

  /* TETO da métrica.
   *
   * A IA é estocástica: quando golpes empatam, ela sorteia. Então comparar uma
   * política aleatória com ela MESMA nunca dá 100% — dá a chance de dois
   * sorteios coincidirem, que é a soma dos p² da distribuição dela. Com dois
   * golpes empatados isso é 50%.
   *
   * Sem este teto na tela, 66% parece erro de 34 pontos quando pode ser o
   * máximo possível. É a diferença entre "a IA está errada" e "a IA é
   * indecisa", e são diagnósticos opostos. */
  {
    let soma = 0;
    for (let i = 0; i < A.golpes.length; i++) {
      const pi = pEscolher(IAS[0][1], B, A, D, i) || 0;
      soma += pi * pi;
    }
    teto += soma; nTeto++;
  }
  const pAcerto = [];
  for (let k = 0; k < IAS.length; k++) {
    const p = pEscolher(IAS[k][1], B, A, D, usado);
    if (p === null) { pAcerto.push(0); continue; }
    pAcerto.push(p);
    res[k].n++;
    res[k].esperado += p;
    if (p > 0.999) res[k].acertos++;
  }

  const chave = nomeEsp(atk.sp);
  if (!porEsp.has(chave)) porEsp.set(chave, { n: 0, ok: 0 });
  const e = porEsp.get(chave);
  e.n++;
  e.esp = (e.esp || 0) + (pAcerto[0] || 0);
  if (pAcerto[0] > 0.999) e.ok++;
  else if (erros.length < 12) {
    /* o que ela escolheria, pela frequência */
    const freq = A.golpes.map((g, i) => ({ n: g.n, p: pEscolher(IAS[0][1], B, A, D, i) || 0 }))
      .filter((x) => x.p > 0.05).sort((a, b) => b.p - a.p);
    const meus = freq.map((x) => `${x.n} ${(100 * x.p).toFixed(0)}%`);
    erros.push({ atk: nomeEsp(atk.sp), def: nomeEsp(def.sp),
                 hpA: Math.round(100 * atk.hp / atk.maxhp),
                 hpD: Math.round(100 * def.hp / def.maxhp),
                 jogo: nomeMv(golpe), meu: meus.join(" ou ") || "?" });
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
console.log(`  ${"".padEnd(16)} ${"esperado".padStart(9)} ${"com certeza".padStart(12)}`);
for (const r of res) {
  console.log(`  ${r.nome.padEnd(16)} ${(100 * r.esperado / r.n).toFixed(1).padStart(8)}% `
    + `${(100 * r.acertos / r.n).toFixed(1).padStart(11)}%   (${r.n} decisões)`);
}
console.log("  'esperado' pesa empates: um golpe entre 2 empatados vale 0,5.");
if (nTeto) {
  console.log(`
  TETO desta métrica: ${(100 * teto / nTeto).toFixed(1)}%`);
  console.log("  É o máximo possível, porque a IA sorteia entre golpes empatados.");
  console.log("  Compare o 'esperado' com ESTE número, não com 100%.");
}

const ordem = [...porEsp.entries()].sort((a, b) => b[1].n - a[1].n);
if (ordem.length > 1) {
  console.log("\n  por Pokémon do chefe (IA calibrada):");
  for (const [k, v] of ordem) {
    console.log(`  ${k.padEnd(20)} ${String(v.n).padStart(4)} decisões  `
      + `esperado ${(100 * (v.esp || 0) / v.n).toFixed(1).padStart(5)}%`);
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
