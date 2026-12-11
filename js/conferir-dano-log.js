/* conferir-dano-log.js — dano REAL da Erika (log das lutas no mGBA) contra o
 * dano que o motor calcula no MESMO estado.
 *
 * Não precisa de foto da RAM: o `rede-joga.lua` grava "golpe G por chefe (meu S
 * hpA · chefe E hpB)" quando a Erika ataca, e a linha seguinte que cita o meu
 * Pokémon traz o HP depois do golpe. A diferença é o dano real. O estado do
 * turno está no `ponte/diario.jsonl` pelo `seq` da decisão anterior, e é
 * reconstruído no motor do mesmo jeito que a ponte faz.
 *
 *   node js/conferir-dano-log.js [ponte/rede-log.txt] [ponte/diario.jsonl]
 *
 * Saída: uma linha por golpe (real, motor, razão) e a razão média por golpe.
 * Razão 1,0 = o motor acerta; 0,5 = o motor dá o dobro do jogo.
 */
const fs = require("fs");
const path = require("path");
const { carregar, acharChefe, MOTOR } = require("./dados.js");
const { Ambiente } = require("./env.js");
const { aplicarEm } = require("./conselho.js");
const { Mon } = require(path.join(MOTOR, "batalha.js"));

const LOG = process.argv[2] || path.resolve(__dirname, "../ponte/rede-log.txt");
const DIARIO = process.argv[3] || path.resolve(__dirname, "../ponte/diario.jsonl");
const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, process.env.CHEFE || "Erika");
const cfgTime = JSON.parse(fs.readFileSync(process.env.TIME || path.resolve(__dirname, "../time-erika.json"), "utf8"));
const env = new Ambiente(dados, { chefeId: chefe.id, cfgTime, dificuldade: 1, pocoes: 10 });
env.reset(1);
const nomeSp = (sp) => (core.species[sp] || {}).n || `#${sp}`;

/* diário por seq */
const porSeq = new Map();
for (const l of fs.readFileSync(DIARIO, "utf8").split("\n")) {
  try { const e = JSON.parse(l); if (e.estado) porSeq.set(e.seq, e.estado); } catch (_) { /* */ }
}

/* log: pares (golpe da Erika, hp antes, hp depois) */
const linhas = fs.readFileSync(LOG, "utf8").split("\n");
const eventos = [];
let seqAtual = null, pendente = null;
for (const l of linhas) {
  const ms = l.match(/seq (\d+) acao/);
  if (ms) { seqAtual = +ms[1]; }
  const mg = l.match(/golpe (\d+) por chefe \(meu (\d+) hp(\d+) · chefe (\d+) hp(\d+)\)/);
  if (mg) { pendente = { seq: seqAtual, golpe: +mg[1], meuSp: +mg[2], hpAntes: +mg[3], chefeSp: +mg[4] }; continue; }
  if (pendente) {
    const mh = l.match(new RegExp(`meu ${pendente.meuSp} hp(\\d+)`));
    if (mh) { eventos.push({ ...pendente, hpDepois: +mh[1] }); pendente = null; }
    else if (/seq \d+ acao/.test(l)) {
      /* a decisão seguinte traz o % do meu ativo: "T12 Urshifu 80%(4/6)" */
      const mp = l.match(/T\d+ \S+ (\d+)%\(/);
      if (mp) eventos.push({ ...pendente, pctDepois: +mp[1] });
      pendente = null;
    }
  }
}

function sincronizar(alvo, lista) {
  for (let i = 0; i < lista.length; i++) {
    const cru = lista[i];
    if (!alvo[i] || alvo[i].sp !== cru.sp) alvo[i] = new Mon(env.B.C, { sp: cru.sp, lv: cru.lv, mv: cru.mv || [], hab: cru.hab || null, item: cru.item || null });
    aplicarEm(alvo[i], cru, core);
  }
  alvo.length = lista.length;
}

const porGolpe = {};
let n = 0;
console.log(`${eventos.length} golpes da Erika com HP antes/depois no log\n`);
console.log("golpe                 atacante → alvo                 real   motor  razão");
for (const ev of eventos) {
  const estado = porSeq.get(ev.seq);
  if (!estado) continue;
  sincronizar(env.meu, estado.meu); sincronizar(env.ia, estado.ia);
  for (const m of env.meu) m._lado = "eu";
  for (const m of env.ia) m._lado = "ia";
  const alvo = env.meu.find((m) => m.sp === ev.meuSp);
  const atk = env.ia.find((m) => m.sp === ev.chefeSp);
  const g = core.moves[ev.golpe];
  if (!alvo || !atk || !g || g.c === 2) continue;
  /* o HP antes vem do log (o diário é do começo do turno; pode já ter levado hit) */
  alvo.hp = ev.hpAntes;
  const hpDepois = ev.hpDepois != null ? ev.hpDepois : Math.round((ev.pctDepois / 100) * alvo.maxhp);
  let real = ev.hpAntes - hpDepois;
  /* o "depois" lido na decisão seguinte já inclui a cura do fim do turno: no
     Grassy Terrain da Erika, quem está no chão recupera 1/16 — some de volta */
  const leuNoTurnoSeguinte = ev.hpDepois == null || ev.antigo;
  if (leuNoTurnoSeguinte && hpDepois > 0 && env.B.campo.terrenoAtivo() === "grama" && env.B.aterrado(alvo)) real += Math.floor(alvo.maxhp / 16);
  if (real <= 0) continue;                   // curou, errou, ou o alvo morreu e a linha é de outro
  const motor = env.B.danoMedio(atk, { ...g, id: ev.golpe, pp: 10 }, alvo);
  const razao = motor ? real / motor : 0;
  const k = `${g.n} (${nomeSp(atk.sp)})`;
  (porGolpe[k] = porGolpe[k] || []).push(razao);
  n++;
  const ko = hpDepois === 0 ? " KO" : "";
  console.log(`${g.n.padEnd(20)} ${(nomeSp(atk.sp) + " → " + nomeSp(alvo.sp)).padEnd(30)} ${String(real).padStart(4)}${ko.padEnd(3)} ${String(motor).padStart(5)}  ${razao.toFixed(2)}`);
}
console.log(`\n${n} golpes comparados. Razão real/motor por golpe (mediana · n):`);
for (const [k, v] of Object.entries(porGolpe).sort((a, b) => a[0].localeCompare(b[0]))) {
  const s = v.slice().sort((a, b) => a - b);
  console.log(`  ${k.padEnd(34)} ${s[Math.floor(s.length / 2)].toFixed(2)} · ${v.length}`);
}
