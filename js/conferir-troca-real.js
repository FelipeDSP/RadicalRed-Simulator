/* conferir-troca-real.js — a Erika REAL troca quando o simulador diz que troca?
 *
 * A fidelidade da IA sempre foi medida na escolha de GOLPE (69,8%). A troca de
 * Pokémon nunca foi medida, e é ela que decide a luta contra a Erika: no jogo
 * real ela tirou o Sceptile inteiro quando o Urshifu entrou, tirou o Slowbro a
 * 13% e guardou a Kartana para a Primarina. O `ia.js` do motor só tem 2 das 14
 * checagens do `ShouldSwitch` do CFRU.
 *
 * Dado: `ponte/diario.jsonl`, o estado completo de cada decisão das lutas reais
 * (os dois times com stats, golpes, HP, estágios, itens), escrito pelo servidor
 * da ponte. Entre duas decisões consecutivas da mesma luta dá para ver o que a
 * Erika fez: ficou, trocou voluntariamente (o ativo mudou e o anterior está
 * vivo) ou trocou porque o ativo caiu. Para cada ponto, reconstruo o estado no
 * motor (mesma função da ponte, `aplicarEm`) e pergunto ao `deveTrocar` e ao
 * `melhorTroca` o que ELES fariam.
 *
 *   node js/conferir-troca-real.js [ponte/diario.jsonl]
 *
 * Saída: tabela ficou/trocou × real/motor, acerto do alvo da troca forçada, e
 * a lista de cada divergência com o estado resumido — é dela que sai a regra.
 */
const fs = require("fs");
const path = require("path");
const { carregar, acharChefe, MOTOR } = require("./dados.js");
const { Ambiente } = require("./env.js");
const { aplicarEm } = require("./conselho.js");
const { Mon } = require(path.join(MOTOR, "batalha.js"));

const ARQ = process.argv[2] || path.resolve(__dirname, "../ponte/diario.jsonl");
const CHEFE = process.env.CHEFE || "Erika";

const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, CHEFE);
const cfgTime = JSON.parse(fs.readFileSync(process.env.TIME || path.resolve(__dirname, "../time-erika.json"), "utf8"));
/* SEM_TROCA=1 mede o motor como era (2 checagens); o padrão mede a correção */
const env = new Ambiente(dados, { chefeId: chefe.id, cfgTime, dificuldade: 1, pocoes: 10,
  troca: !process.env.SEM_TROCA });
const PIVO = new Set(["U-turn", "Volt Switch", "Flip Turn"]);
const DEBUG = !!process.env.DEBUG;
env.reset(1);
const spChefe = env.ia[0].sp;

const nomeSp = (sp) => (core.species[sp] || {}).n || `#${sp}`;
const nomeMv = (id) => (core.moves[id] || {}).n || `#${id}`;

/* ---- lê o diário e separa em lutas ---- */
const linhas = fs.readFileSync(ARQ, "utf8").trim().split("\n");
const entradas = [];
for (const l of linhas) {
  try { const e = JSON.parse(l); if (e.estado && e.estado.ia[0] && e.estado.ia[0].sp === spChefe) entradas.push(e); }
  catch (_) { /* linha quebrada */ }
}
const lutas = [];
let atual = null, seqAnt = -1, turnoAnt = 999;
for (const e of entradas) {
  const grupo = Math.floor(e.seq / 1000);
  const novo = !atual || grupo !== Math.floor(seqAnt / 1000) || e.estado.turno < turnoAnt
    || e.seq - seqAnt > 50;
  if (novo) { atual = []; lutas.push(atual); }
  atual.push(e);
  seqAnt = e.seq; turnoAnt = e.estado.turno;
}
console.log(`${entradas.length} decisões contra ${nomeSp(spChefe)}-lead em ${lutas.length} lutas (${ARQ})`);

/* ---- reconstrução (igual ao Conselheiro) ---- */
function sincronizar(alvo, lista) {
  for (let i = 0; i < lista.length; i++) {
    const cru = lista[i];
    if (!cru) { alvo[i] = null; continue; }
    if (!alvo[i] || alvo[i].sp !== cru.sp) {
      alvo[i] = new Mon(env.B.C, { sp: cru.sp, lv: cru.lv, mv: cru.mv || [], hab: cru.hab || null, item: cru.item || null });
    }
    aplicarEm(alvo[i], cru, core);
  }
  alvo.length = lista.length;
}
function montar(estado, cooldown) {
  sincronizar(env.meu, estado.meu);
  sincronizar(env.ia, estado.ia);
  for (const m of env.meu) if (m) m._lado = "eu";
  for (const m of env.ia) if (m) m._lado = "ia";
  const aEu = env.meu[estado.ativoMeu], aIa = env.ia[estado.ativoIa];
  aIa.cooldownTroca = cooldown ? 1 : 0;
  return { aEu, aIa, ctx: env.B._ctx() };
}

/* ---- o que a Erika fez entre a decisão k e a k+1 ---- */
function acaoReal(e, prox) {
  const spA = e.estado.ia[e.estado.ativoIa].sp;
  const spB = prox.estado.ia[prox.estado.ativoIa].sp;
  if (spA === spB) return { tipo: "ficou" };
  const anterior = prox.estado.ia.find((m) => m.sp === spA);
  if (anterior && anterior.hp > 0) return { tipo: "voluntaria", para: spB };
  return { tipo: "forcada", para: spB };
}

const cont = { ficou: { n: 0, motorFicou: 0 }, voluntaria: { n: 0, motorTrocou: 0, alvoCerto: 0 },
  forcada: { n: 0, alvoCerto: 0 } };
const divergencias = [];
const resumo = (e) => {
  const s = e.estado, me = s.meu[s.ativoMeu], ia = s.ia[s.ativoIa];
  return `T${s.turno} ${nomeSp(me.sp)} ${Math.round(100 * me.hp / me.maxhp)}% vs ${nomeSp(ia.sp)} ${Math.round(100 * ia.hp / ia.maxhp)}%`;
};

for (const luta of lutas) {
  let spAnt = null;
  for (let k = 0; k + 1 < luta.length; k++) {
    const e = luta[k], prox = luta[k + 1];
    /* re-pergunta no mesmo turno (a assinatura da batalha mudou e o Lua perguntou
       de novo): mesmo turno, mesmos ativos, mesmo HP — a decisão é uma só */
    const mesmo = (x, y) => x.estado.turno === y.estado.turno
      && x.estado.ia[x.estado.ativoIa].sp === y.estado.ia[y.estado.ativoIa].sp
      && x.estado.meu[x.estado.ativoMeu].sp === y.estado.meu[y.estado.ativoMeu].sp
      && x.estado.entrada === y.estado.entrada;
    if (mesmo(e, prox)) continue;
    const spAtivo = e.estado.ia[e.estado.ativoIa].sp;
    const acabouDeEntrar = spAnt !== null && spAnt !== spAtivo;
    spAnt = spAtivo;
    if (e.estado.entrada) continue;                 // o jogo perguntava quem ENTRA; ela não decidiu aqui
    const real = acaoReal(e, prox);
    const { aEu, aIa, ctx } = montar(e.estado, acabouDeEntrar);
    const banco = env.ia.filter((m) => m && m !== aIa && m.vivo());
    const tr = env.B.ia.deveTrocar(aIa, aEu, banco, ctx);
    let motorTroca = tr && tr.trocar ? banco[tr.alvo] : null;
    let motivo = tr && tr.trocar ? tr.motivo : "";
    /* pivô: a IA pode "trocar" usando U-turn/Volt Switch — conta como troca,
       e quem entra é o alvo marcado pelo ShouldSwitch ou o melhor pela nota */
    if (!motorTroca) {
      const gi = env.B.ia.escolherGolpe(aIa, aEu, 7, env.B.estadoIA || {});
      const g = aIa.golpes[gi];
      if (g && PIVO.has(g.n)) {
        const t = env.B.ia.melhorTroca(banco, aEu, ctx);
        motorTroca = aIa._pivotarPara || banco[t.melhor >= 0 ? t.melhor : 0];
        motivo = "pivô " + g.n;
      }
    }
    if (DEBUG && (real.tipo !== "ficou" || motorTroca)) {
      const t = env.B.ia.melhorTroca(banco, aEu, ctx);
      console.log(`  [${resumo(e)}] notas: ` + banco.map((m, i) => `${m.nome}=${t.notas[i]}/f${t.flags[i]}`).join("  ")
        + `  | real ${real.tipo}${real.para ? " → " + nomeSp(real.para) : ""}`);
    }

    if (real.tipo === "ficou") {
      cont.ficou.n++;
      if (!motorTroca) cont.ficou.motorFicou++;
      else divergencias.push(`${resumo(e)}: real FICOU · motor trocaria para ${motorTroca.nome} (${motivo})`);
    } else if (real.tipo === "voluntaria") {
      cont.voluntaria.n++;
      if (motorTroca) { cont.voluntaria.motorTrocou++; if (motorTroca.sp === real.para) cont.voluntaria.alvoCerto++; }
      divergencias.push(`${resumo(e)}: real TROCOU para ${nomeSp(real.para)} · motor ${motorTroca ? "trocaria para " + motorTroca.nome + " (" + motivo + ")" : "FICARIA"}`
        + ` · golpes dele: ${aEu.golpes.map((g) => g.n).join("/")}`);
    } else {
      /* forçada: compara o melhorTroca com quem entrou de fato */
      cont.forcada.n++;
      const vivos = env.ia.filter((m) => m && m.vivo() && m !== aIa);
      const t = env.B.ia.melhorTroca(vivos, aEu, ctx);
      const esc = vivos[t.melhor >= 0 ? t.melhor : 0];
      if (esc && esc.sp === real.para) cont.forcada.alvoCerto++;
      else divergencias.push(`${resumo(e)}: caiu → real mandou ${nomeSp(real.para)} · motor mandaria ${esc ? esc.nome : "?"}`);
    }
  }
}

console.log(`\nFICOU   real ${cont.ficou.n} · motor também ficaria em ${cont.ficou.motorFicou} (${pct(cont.ficou.motorFicou, cont.ficou.n)})`);
console.log(`TROCA VOLUNTÁRIA real ${cont.voluntaria.n} · motor trocaria em ${cont.voluntaria.motorTrocou} (${pct(cont.voluntaria.motorTrocou, cont.voluntaria.n)}) · mesmo alvo ${cont.voluntaria.alvoCerto}`);
console.log(`TROCA FORÇADA    real ${cont.forcada.n} · motor acerta quem entra em ${cont.forcada.alvoCerto} (${pct(cont.forcada.alvoCerto, cont.forcada.n)})`);
console.log(`\n${divergencias.length} divergências:`);
const vistas = new Set();
for (const d of divergencias) { if (vistas.has(d)) continue; vistas.add(d); console.log("  " + d); }

function pct(a, b) { return b ? (100 * a / b).toFixed(0) + "%" : "—"; }
