/* sensibilidade.js — quanto a resposta depende do port da IA do chefe estar certo?
 *
 * A pergunta "a IA do chefe está igual à da ROM hack?" não tem resposta possível
 * sem validar contra a ROM, e a validação ao vivo por GDB no mGBA está quebrada
 * no Windows. Mas há uma pergunta vizinha que TEM resposta, e é quase tão útil:
 *
 *     se o port estiver errado, quanto a minha conclusão muda?
 *
 * Aqui eu troco a IA do chefe por variantes propositalmente diferentes e meço a
 * taxa de vitória de cada jogador contra cada uma. A amplitude entre a melhor e a
 * pior variante é um LIMITE para o erro que um port errado pode introduzir.
 *
 * As variantes cobrem o espaço de propósito, de "mais burra possível" a
 * "perfeita":
 *   portada    — o `ia.js` como está, flags 0x7 (o que todo chefe usa na ROM)
 *   basica     — flags 0x1, só CHECK_BAD_MOVE (a IA dos 321 treinadores comuns)
 *   sorteio    — golpe uniforme entre os utilizáveis, sem trocar nunca
 *   sorteioTr  — golpe uniforme, mas trocando como a portada
 *   otima      — sempre o maior dano esperado, e troca como a portada
 *   otimaFria  — sempre o maior dano esperado e nunca troca
 *
 * `sorteio` e `otima` são os extremos plausíveis. Se a resposta couber numa faixa
 * estreita entre eles, o port exato importa pouco; se ela desabar, importa muito.
 *
 *   node js/sensibilidade.js [n] [chefe]
 */
const path = require("path");
const { carregar, acharChefe, MOTOR, SAVE_PADRAO } = require("./dados.js");
const { Otimizador } = require(path.join(MOTOR, "otimizador.js"));
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { Ambiente, N_ACOES, A_TROCA } = require("./env.js");

const N = Number(process.argv[2] || 250);
const CHEFE = process.argv[3] || "Brock";
const SAVE = process.argv[4] ? path.resolve(process.argv[4]) : SAVE_PADRAO;

const dados = carregar();
const chefe = acharChefe(dados.chefes, CHEFE);
const save = lerSave(SAVE, dados.core);
const cfgTime = comoEsta(save, dados);

/* ---------------- variantes da IA do chefe ---------------- */

/* Cada fábrica recebe a Batalha e devolve um objeto com o mesmo contrato do
 * `ia.js`: escolherGolpe / deveTrocar / melhorTroca. Reusa a IA real nas partes
 * que a variante não quer mexer, para isolar UMA diferença por vez. */

function golpesUsaveis(a) {
  const out = [];
  a.golpes.forEach((g, i) => { if (i < 4 && g && g.pp > 0) out.push(i); });
  return out.length ? out : [0];
}

function melhorGolpe(B, a, d) {
  let idx = 0, nota = -1;
  a.golpes.forEach((g, i) => {
    if (i >= 4 || !g || g.pp <= 0) return;
    const e = B.danoEsperado(a, g, d);
    if (e > nota) { nota = e; idx = i; }
  });
  return idx;
}

const semTroca = { deveTrocar: () => ({ trocar: false }) };

const VARIANTES = {
  portada: { flags: 0x7, fab: null },
  basica: { flags: 0x1, fab: null },
  sorteio: {
    flags: 0x7,
    fab: (B) => Object.assign(Object.create(B.ia), semTroca, {
      escolherGolpe: (a, d) => { const u = golpesUsaveis(a); return u[(B.rng() * u.length) | 0]; },
    }),
  },
  sorteioTr: {
    flags: 0x7,
    fab: (B) => Object.assign(Object.create(B.ia), {
      escolherGolpe: (a, d) => { const u = golpesUsaveis(a); return u[(B.rng() * u.length) | 0]; },
    }),
  },
  otima: {
    flags: 0x7,
    fab: (B) => Object.assign(Object.create(B.ia), {
      escolherGolpe: (a, d) => melhorGolpe(B, a, d),
    }),
  },
  otimaFria: {
    flags: 0x7,
    fab: (B) => Object.assign(Object.create(B.ia), semTroca, {
      escolherGolpe: (a, d) => melhorGolpe(B, a, d),
    }),
  },
};

/* ---------------- jogadores (os mesmos do baseline) ---------------- */

function ganancioso(env) {
  const p = env.pendente;
  if (p.tipo === "entrada") {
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
  if (p.tipo === "entrada") {
    const seg = p.vivos.filter((b) => p.ctx.maiorDano(p.aIa, b) < b.hp);
    const esc = (seg.length ? seg : p.vivos)
      .sort((a, b) => p.ctx.maiorDanoEsp(b, p.aIa) - p.ctx.maiorDanoEsp(a, p.aIa))[0];
    return A_TROCA + env.meu.indexOf(esc);
  }
  const a = Otimizador.politica(p.aEu, p.aIa, p.bancoEu, p.ctx, env.B);
  if (!a) return 0;
  if (a.tipo === "item") return 10;
  if (a.tipo === "troca") return A_TROCA + env.meu.indexOf(a.alvo);
  return a.idx || 0;
}

const JOGADORES = { ganancioso, heuristica };

/* ---------------- medição ---------------- */

function medir(fn, variante, n) {
  const v = VARIANTES[variante];
  const env = new Ambiente(dados, {
    chefeId: chefe.id, cfgTime, dificuldade: 1, pocoes: 10,
    flagsIA: v.flags, iaAlt: v.fab,
  });
  let vit = 0, dano = 0;
  for (let s = 1; s <= n; s++) {
    env.reset(s * 7919);           // mesmas sementes em todas as células
    let guarda = 0;
    while (!env.fim && guarda++ < 3000) env.step(fn(env));
    if (env.resultado && env.resultado.res === "vitoria") vit++;
    dano += 1 - env.ia.reduce((x, m) => x + m.hp, 0) / env.hpIaIni;
  }
  return { vit: vit / n, dano: dano / n };
}

const nomes = Object.keys(VARIANTES);
console.log(`chefe: ${chefe.nome} · dificuldade cheia · ${N} batalhas por célula, mesmas sementes`);
console.log(`time:  ${cfgTime.map((c) => dados.core.species[c.sp].k).join(", ")}\n`);
console.log("IA do chefe   " + Object.keys(JOGADORES).map((k) => k.padStart(16)).join("") + "    descrição");

const res = {};
for (const v of nomes) {
  res[v] = {};
  const cols = [];
  for (const j of Object.keys(JOGADORES)) {
    const r = medir(JOGADORES[j], v, N);
    res[v][j] = r.vit;
    cols.push(`${(100 * r.vit).toFixed(1)}% (${(100 * r.dano).toFixed(0)}% dano)`.padStart(16));
  }
  const desc = {
    portada: "o ia.js como está (flags 0x7)",
    basica: "flags 0x1, só CHECK_BAD_MOVE",
    sorteio: "golpe sorteado, nunca troca",
    sorteioTr: "golpe sorteado, troca normal",
    otima: "sempre o maior dano, troca normal",
    otimaFria: "sempre o maior dano, nunca troca",
  }[v];
  console.log(v.padEnd(14) + cols.join("") + "    " + desc);
}

console.log("\n--- amplitude: quanto um port errado pode custar ---");
for (const j of Object.keys(JOGADORES)) {
  const vals = nomes.map((v) => res[v][j]);
  const lo = Math.min(...vals), hi = Math.max(...vals), p = res.portada[j];
  console.log(`${j.padEnd(12)} portada ${(100 * p).toFixed(1)}%  ·  faixa inteira `
    + `${(100 * lo).toFixed(1)}%–${(100 * hi).toFixed(1)}% `
    + `(amplitude ${(100 * (hi - lo)).toFixed(1)} pontos)`);
  console.log(`${"".padEnd(12)} pior caso em relação à portada: `
    + `${(100 * (lo - p)).toFixed(1)} a +${(100 * (hi - p)).toFixed(1)} pontos`);
}
