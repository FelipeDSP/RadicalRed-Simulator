/* reensinar.js — quais golpes reensinar NO SEU TIME ATUAL, contra um chefe.
 *
 * Não troca Pokémon: os seis são os da party, porque trocar pela caixa é outra
 * decisão (e, medido, rendeu pouco). O que muda são os 4 golpes de cada um,
 * entre os que ele já aprende POR NÍVEL — o Move Reminder está liberado.
 *
 * Como escolhe: não é "os 4 de maior dano". Dano puro empilha golpes do mesmo
 * tipo e deixa o time cego contra metade do adversário. Aqui a escolha é
 * gulosa por COBERTURA MARGINAL: o primeiro golpe é o de maior dano somado, e
 * cada golpe seguinte é o que mais aumenta o MÁXIMO por alvo. Um golpe que só
 * repete o que outro já cobre tem ganho marginal zero e não entra.
 *
 * Roda com as seis correções ligadas (inclusive o Freeze-Dry), senão a conta sai
 * contra um chefe que não existe.
 *
 *     node js/reensinar.js [chefe] [arquivo-de-saida]
 */
const path = require("path");
const { carregar, acharChefe, SAVE_PADRAO, MOTOR } = require("./dados.js");
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { montarPool } = require("./pool.js");
const { Ambiente } = require("./env.js");
const { Mon } = require(path.join(MOTOR, "batalha.js"));

const CHEFE = process.argv[2] || "Surge";
const SAIDA = process.argv[3] || null;

const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, CHEFE);
const save = lerSave(SAVE_PADRAO, core);
const party = comoEsta(save, dados);

/* o ambiente dá o time do chefe JÁ com mega, itens e nível certos */
const env = new Ambiente(dados, { chefeId: chefe.id, cfgTime: party, dificuldade: 1 });
env.reset(1);
const B = env.B;
const alvos = env.ia;

/* pool restrito à party: só golpes, não troca de Pokémon */
const pool = montarPool(save, dados, chefe, B);
const porEspecie = new Map(pool.mons.map((m) => [m.sp, m]));

console.log(`chefe: ${chefe.nome} (cap ${chefe.capJog})`);
console.log(`       ${alvos.map((a) => `${a.nome} nv${a.nivel}`).join(", ")}\n`);

const saida = [];
for (const cfg of party) {
  const m = porEspecie.get(cfg.sp);
  if (!m) { saida.push(cfg); continue; }
  const base = new Mon(B.C, { ...cfg, mv: [] });

  /* dano esperado de cada golpe candidato contra cada alvo, em fração do HP */
  const cand = m.golpes.map((mv) => {
    const g = { ...core.moves[mv], pp: core.moves[mv].pp, id: mv };
    const porAlvo = alvos.map((a) =>
      B.danoEsperado({ ...base, golpes: [g] }, g, a) / a.maxhp);
    return { mv, n: g.n, t: g.t, porAlvo };
  }).filter((c) => c.porAlvo.some((v) => v > 0));

  /* guloso por cobertura marginal */
  const esc = [];
  const melhorAte = alvos.map(() => 0);
  while (esc.length < 4 && cand.length) {
    let bi = -1, bg = -1e9;
    for (let i = 0; i < cand.length; i++) {
      let ganho = 0;
      for (let k = 0; k < alvos.length; k++) {
        ganho += Math.max(0, Math.min(1, cand[i].porAlvo[k]) - Math.min(1, melhorAte[k]));
      }
      if (ganho > bg) { bg = ganho; bi = i; }
    }
    if (bi < 0 || bg <= 1e-9) break;          /* nada acrescenta: para */
    const c = cand.splice(bi, 1)[0];
    for (let k = 0; k < alvos.length; k++) melhorAte[k] = Math.max(melhorAte[k], c.porAlvo[k]);
    esc.push(c);
  }
  /* se a cobertura saturou com menos de 4, completa com o de maior dano somado */
  while (esc.length < 4 && cand.length) {
    cand.sort((a, b) => b.porAlvo.reduce((x, y) => x + y, 0) - a.porAlvo.reduce((x, y) => x + y, 0));
    esc.push(cand.shift());
  }

  const atuais = (cfg.mv || []).map((mv) => (core.moves[mv] || {}).n || `?${mv}`);
  const novos = esc.map((c) => c.n);
  const mantidos = novos.filter((n) => atuais.includes(n));
  console.log(`${(cfg._nome || base.nome).padEnd(22)} ${cfg.hab || ""}`);
  console.log(`   agora:  ${atuais.join(", ")}`);
  console.log(`   trocar: ${novos.join(", ")}`);
  console.log(`   (mantém ${mantidos.length} de 4)`);
  /* quanto do time do chefe cada escolha cobre */
  console.log(`   cobertura: ${alvos.map((a, k) =>
    `${a.nome.slice(0, 11)} ${Math.round(100 * Math.min(1, melhorAte[k]))}%`).join(" · ")}\n`);
  saida.push({ ...cfg, mv: esc.map((c) => c.mv) });
}

if (SAIDA) {
  require("fs").writeFileSync(SAIDA, JSON.stringify(saida, null, 1), "utf-8");
  console.log(`salvo em ${SAIDA}`);
}
