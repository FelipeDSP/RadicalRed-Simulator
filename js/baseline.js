/* baseline.js — linhas de base contra as quais a rede é julgada.
 *
 * Três jogadores, nas mesmas sementes e no mesmo degrau de currículo:
 *   aleatorio  — sorteia entre as ações legais. É o chão: qualquer coisa abaixo
 *                disso significa que a rede aprendeu algo ERRADO.
 *   ganancioso — maior dano esperado, sempre, sem trocar nunca.
 *   heuristica — a `Otimizador.politica` do app: mata se mata, cura, troca quando
 *                vai morrer, usa utilidade com folga. É o alvo a ser batido.
 *
 * Serve também para calibrar o currículo: se a heurística não ganha no degrau
 * mais fácil, o degrau está alto demais e a rede nunca vai ver uma vitória ali.
 *
 *   node js/baseline.js [n_por_dificuldade]
 */
const path = require("path");
const { carregar, acharChefe, variantesDe, MOTOR, SAVE_PADRAO } = require("./dados.js");
const { Otimizador } = require(path.join(MOTOR, "otimizador.js"));
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { Ambiente, N_ACOES, A_TROCA } = require("./env.js");
/* CALIBRADA=1 troca a IA do chefe pela calibrada em campo (ia-calibrada.js).
 * Serve para medir quanto as taxas de vitória estavam otimistas por causa do
 * `_positives` ser um stub no port. */
const { calibrada } = require("./ia-calibrada.js");
const IA_ALT = process.env.CALIBRADA ? calibrada : null;
/* SEM_MEGA=1 / SEM_TERRENO=1 desligam as correções novas, para medir o impacto. */
const MEGA = !process.env.SEM_MEGA;
const TERR = !process.env.SEM_TERRENO;

const N = Number(process.argv[2] || 300);
const CHEFE = process.argv[3] || "Brock";
const SAVE = process.argv[4] ? path.resolve(process.argv[4]) : SAVE_PADRAO;

const VARIANTE = Number(process.argv[5] || 0);

const dados = carregar();
const chefe = acharChefe(dados.chefes, CHEFE);
if (!chefe) { console.error("chefe não encontrado: " + CHEFE); process.exit(1); }
const variantes = variantesDe(dados.chefes, chefe);
const save = lerSave(SAVE, dados.core);
/* NIVEL=44 mede a luta que o dono VAI ter: contra um chefe futuro o save ainda
   tem o nível do cap anterior, e nesse desnível tudo dá 0,0%. */
const cfgTime = comoEsta(save, dados, { nivel: Number(process.env.NIVEL) || 0 });

/* ---- os três jogadores, todos no mesmo contrato: (env) => índice de ação ---- */

function aleatorio(env) {
  const m = env._mascara();
  const ok = [];
  for (let i = 0; i < N_ACOES; i++) if (m[i]) ok.push(i);
  return ok.length ? ok[(env.B.rng() * ok.length) | 0] : 0;
}

function ganancioso(env) {
  const p = env.pendente;
  if (p.tipo === "entrada") {
    /* entra quem bate mais forte no ativo do chefe */
    let melhor = -1, nota = -1;
    env.meu.forEach((k, i) => {
      if (!k.vivo() || k === env.aEu) return;
      const d = env.ctx.maiorDanoEsp(k, env.aIa);
      if (d > nota) { nota = d; melhor = i; }
    });
    return A_TROCA + (melhor >= 0 ? melhor : 0);
  }
  let idx = 0, nota = -1;
  env.aEu.golpes.forEach((g, i) => {
    if (i >= 4 || !g || g.pp <= 0) return;
    const d = env.ctx.danoEsp(env.aEu, g, env.aIa);
    if (d > nota) { nota = d; idx = i; }
  });
  return idx;
}

function heuristica(env) {
  const p = env.pendente;
  const pol = Otimizador.politica;
  if (p.tipo === "entrada") {
    const vivos = p.vivos;
    const seg = vivos.filter((b) => p.ctx.maiorDano(p.aIa, b) < b.hp);
    const esc = (seg.length ? seg : vivos)
      .sort((a, b) => p.ctx.maiorDanoEsp(b, p.aIa) - p.ctx.maiorDanoEsp(a, p.aIa))[0];
    return A_TROCA + env.meu.indexOf(esc);
  }
  const a = pol(p.aEu, p.aIa, p.bancoEu, p.ctx, env.B);
  if (!a) return 0;
  if (a.tipo === "item") return 10;
  if (a.tipo === "troca") return A_TROCA + env.meu.indexOf(a.alvo);
  return a.idx || 0;
}

const JOGADORES = { aleatorio, ganancioso, heuristica };

/* ---- medição ---- */

function medir(fn, dificuldade, n) {
  const env = new Ambiente(dados, { chefeId: chefe.id, variante: VARIANTE, cfgTime, dificuldade, pocoes: 10, iaAlt: IA_ALT, mega: MEGA, terreno: TERR });
  let vit = 0, kos = 0, dano = 0, turnos = 0;
  for (let s = 1; s <= n; s++) {
    env.reset(s * 7919);          // mesmas sementes para todos os jogadores
    let guarda = 0;
    while (!env.fim) {
      if (++guarda > 3000) break;
      env.step(fn(env));
    }
    const hpIa = env.ia.reduce((x, m) => x + m.hp, 0);
    if (env.resultado && env.resultado.res === "vitoria") vit++;
    kos += env.ia.filter((m) => !m.vivo()).length;
    dano += 1 - hpIa / env.hpIaIni;
    turnos += env.resultado ? env.resultado.turno : 0;
  }
  return { vit: vit / n, kos: kos / n, dano: dano / n, turnos: turnos / n };
}

const DIFS = [0.15, 0.3, 0.5, 0.7, 0.85, 1.0];

console.log(`chefe: ${chefe.nome} (id ${chefe.id}, cap ${chefe.capJog}, estágio ${chefe.estagio})`);
console.log(`variante ${VARIANTE} de ${variantes.length}: ${variantes[VARIANTE].cond || "(sem condição)"}`);
if (variantes.length > 1) {
  variantes.forEach((v, i) => { if (i !== VARIANTE) console.log(`  (variante ${i} não usada: ${v.cond || "sem condição"})`); });
}
console.log(`time:  ${cfgTime.map((c) => dados.core.species[c.sp].k + " nv" + c.lv).join(", ")}`);
console.log(`${N} batalhas por célula, mesmas sementes\n`);
console.log("dif   " + Object.keys(JOGADORES).map((k) => k.padStart(23)).join(""));
console.log("      " + Object.keys(JOGADORES).map(() => "   vit    KO    dano".padStart(23)).join(""));

for (const d of DIFS) {
  const linha = [];
  for (const nome of Object.keys(JOGADORES)) {
    const r = medir(JOGADORES[nome], d, N);
    /* dano com 1 decimal de propósito: com `toFixed(0)` eu li "0%" para o
     * aleatório e achei que era bug, quando era 0,4% real — o Lileep tem Storm
     * Drain e absorve água, então um mono Water sorteando golpes não o fere. */
    linha.push(`${(100 * r.vit).toFixed(1).padStart(6)}% ${r.kos.toFixed(2).padStart(5)} ${(100 * r.dano).toFixed(1).padStart(5)}%`
      .padStart(23));
  }
  const env = new Ambiente(dados, { chefeId: chefe.id, variante: VARIANTE, cfgTime, dificuldade: d, pocoes: 10, iaAlt: IA_ALT, mega: MEGA, terreno: TERR });
  env.reset(1);
  console.log(`${d.toFixed(2)}  ${linha.join("")}   (chefe: ${env.ia.length} mons nv`
    + `${Math.min(...env.ia.map((m) => m.nivel))}-${Math.max(...env.ia.map((m) => m.nivel))}`
    + `${env.ia.some((m) => m.item) ? ", com itens" : ", sem itens"})`);
}
