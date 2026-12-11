/* replay-real.js — a luta REAL, turno a turno, contra o que o simulador faria.
 *
 * Para cada decisão do diário (estado completo lido da RAM), o simulador é
 * REABERTO naquele estado (`env.retomar`), recebe a MESMA ação que a rede deu
 * no jogo, e o estado que ele produz é comparado com o estado real seguinte: o
 * Pokémon dela em campo (trocou? quem entrou?), o HP dos dois ativos e quem
 * caiu. Onde os dois divergem pela primeira vez está a mecânica que o
 * simulador não tem — é a autópsia que achou o frostbite e a troca.
 *
 *   node js/replay-real.js <seq inicial> <seq final> [time.json] [sementes=8]
 *
 * O jogo real tem UMA rolagem (o save state fixa o RNG); o simulador roda
 * várias sementes e mostra a faixa. Divergência de dano dentro da faixa é
 * rolagem; fora dela é regra.
 */
const fs = require("fs");
const path = require("path");
const { carregar, acharChefe } = require("./dados.js");
const { Ambiente } = require("./env.js");

const DE = +process.argv[2], ATE = +process.argv[3];
const TIME = path.resolve(process.argv[4] || path.join(__dirname, "../time-erika-atual.json"));
const SEMENTES = +(process.argv[5] || 8);
const CHEFE = process.env.CHEFE || "Erika";
const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, CHEFE);
const cfgTime = JSON.parse(fs.readFileSync(TIME, "utf8"));
const env = new Ambiente(dados, { chefeId: chefe.id, cfgTime, dificuldade: 1, pocoes: 10 });
const nomeSp = (sp) => (core.species[sp] || {}).n || `#${sp}`;
const nomeMv = (id) => (core.moves[id] || {}).n || `#${id}`;

const diario = fs.readFileSync(path.join(__dirname, "../ponte/diario.jsonl"), "utf8").trim().split("\n")
  .map((l) => { try { return JSON.parse(l); } catch (_) { return null; } })
  .filter((e) => e && e.seq >= DE && e.seq <= ATE).sort((a, b) => a.seq - b.seq);
if (diario.length < 2) { console.error("menos de duas decisões nesse intervalo"); process.exit(1); }
/* re-perguntas no mesmo turno (a assinatura mudou e o Lua perguntou de novo):
   mesmo turno, mesmos ativos e HPs — fica a ÚLTIMA, e os golpes dela logados
   entre as duas vão para a que fica */
const dedup = [];
for (const e of diario) {
  const u = dedup[dedup.length - 1];
  const mesmo = u && u.estado.entrada === e.estado.entrada   /* o T do Lua avança a cada pergunta, não a cada turno */
    && u.estado.ia[u.estado.ativoIa].sp === e.estado.ia[e.estado.ativoIa].sp
    && u.estado.meu[u.estado.ativoMeu].sp === e.estado.meu[e.estado.ativoMeu].sp
    && u.estado.meu[u.estado.ativoMeu].hp === e.estado.meu[e.estado.ativoMeu].hp
    && u.estado.ia[u.estado.ativoIa].hp === e.estado.ia[e.estado.ativoIa].hp;
  if (mesmo) { e._antes = (u._antes || []).concat([u.seq]); dedup[dedup.length - 1] = e; } else dedup.push(e);
}
diario.length = 0; diario.push(...dedup);

/* golpes dela entre duas decisões, pelo log do Lua */
const log = fs.readFileSync(path.join(__dirname, "../ponte/rede-log.txt"), "utf8").split("\n");
const golpesDela = new Map();   // seq da decisão -> [ids dos golpes logados até a próxima decisão]
let seqAtual = null;
for (const l of log) {
  const ms = l.match(/seq (\d+) acao/);
  if (ms) { seqAtual = +ms[1]; golpesDela.set(seqAtual, []); continue; }
  const mg = l.match(/golpe (\d+) por chefe/);
  if (mg && seqAtual != null) golpesDela.get(seqAtual).push(+mg[1]);
}

const resumo = (s) => {
  const me = s.meu[s.ativoMeu], ia = s.ia[s.ativoIa];
  return { me: nomeSp(me.sp), meHp: me.hp, ia: nomeSp(ia.sp), iaHp: ia.hp, iaSp: ia.sp, meSp: me.sp,
    mortosIa: s.ia.filter((m) => m.hp === 0).length, mortosMeu: s.meu.filter((m) => m.hp === 0).length };
};

console.log(`${diario.length} decisões reais (${DE}..${ATE}) · time ${path.basename(TIME)}\n`);
let divergencias = 0;
for (let k = 0; k + 1 < diario.length; k++) {
  const e = diario[k], prox = diario[k + 1];
  const real0 = resumo(e.estado), real1 = resumo(prox.estado);
  const acao = e.acao;
  const nomeAcao = acao === 10 ? "Poção" : acao >= 4 ? "→ " + nomeSp((e.estado.meu[acao - 4] || {}).sp) : nomeMv((e.estado.meu[e.estado.ativoMeu].mv || [])[acao]);
  const dela = [...(e._antes || []), e.seq].flatMap((q) => golpesDela.get(q) || []).map(nomeMv);
  /* simulador: mesma ação, várias sementes */
  const sims = [];
  for (let s = 1; s <= SEMENTES; s++) {
    env.retomar(e.estado, 1000 + s);
    if (env.fim) { sims.push(null); continue; }
    env.step(acao);
    const cru = env.estadoCru();
    const r = resumo(cru);
    r.log = (env.B.log || []).slice(-12);
    sims.push(r);
  }
  const vivos = sims.filter(Boolean);
  const faixa = (f) => { const v = vivos.map(f); return v.length ? `${Math.min(...v)}–${Math.max(...v)}` : "?"; };
  const iaSim = [...new Set(vivos.map((r) => r.ia))];
  const trocouReal = real1.iaSp !== real0.iaSp && prox.estado.ia.find((m) => m.sp === real0.iaSp && m.hp > 0);
  const trocouSim = vivos.filter((r) => r.iaSp !== real0.iaSp && r.iaHp > 0).length;
  const linha = `T${e.estado.turno} ${real0.me} ${real0.meHp} vs ${real0.ia} ${real0.iaHp} · eu: ${nomeAcao} · ela: ${dela.join("/") || "?"}`;
  const meOk = vivos.some((r) => r.meSp !== real1.meSp) ? null : null;
  const dentro = (v, f) => vivos.some((r) => f(r) === v) || (vivos.length && v >= Math.min(...vivos.map(f)) - 2 && v <= Math.max(...vivos.map(f)) + 2);
  const okMeHp = real1.meSp !== real0.meSp || dentro(real1.meHp, (r) => r.meHp);
  const okIaHp = real1.iaSp !== real0.iaSp || dentro(real1.iaHp, (r) => r.iaHp);
  const okIa = iaSim.includes(real1.ia);
  const ok = okMeHp && okIaHp && okIa;
  if (!ok) divergencias++;
  console.log(`${ok ? "  ok " : "DIFF "}${linha}`);
  console.log(`      real→  ${real1.me} ${real1.meHp} vs ${real1.ia} ${real1.iaHp}${trocouReal ? "  (ela TROCOU)" : ""}`);
  console.log(`      sim →  ${[...new Set(vivos.map((r) => r.me))].join("/")} ${faixa((r) => r.meHp)} vs ${iaSim.join("/")} ${faixa((r) => r.iaHp)}${trocouSim ? `  (ela troca em ${trocouSim}/${vivos.length})` : ""}`);
  if (!ok && process.env.LOG && vivos[0]) console.log("      log sim: " + vivos[0].log.join(" | "));
}
console.log(`\n${divergencias} turnos divergentes de ${diario.length - 1}`);
