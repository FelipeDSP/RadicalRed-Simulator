/* conferir-dano-real.js — o dano que o JOGO causou contra o que o motor prevê.
 *
 * Entrada: `rrai-dano.csv`, gravado por `rom/registrar-dano.lua` enquanto você
 * joga. Cada linha é uma queda de HP com o estado completo dos dois lados.
 *
 * O TESTE não é "o motor acerta o número". Dano tem rolagem: o jogo sorteia
 * entre 85% e 100% do valor cheio, então um único acerto não prova nada. O
 * teste é se o dano real cai DENTRO da faixa que o motor considera possível:
 *
 *     abaixo do mínimo  -> o motor superestima. É erro de verdade.
 *     dentro da faixa   -> a fórmula bate.
 *     acima do máximo   -> crítico (ou erro por baixo).
 *
 * E é daí que sai a MEDIÇÃO DO CRÍTICO, que eu não consegui confirmar no
 * binário: a tabela de gen 3 não existe na ROM, então 1/24 e x1,5 eram
 * suposição. Aqui a fração de acertos acima do máximo mede a taxa, e a razão
 * deles sobre o máximo mede o multiplicador. Nada suposto.
 *
 * CENSURA: um golpe que nocauteia tem o dano cortado no HP que restava. Essas
 * linhas não dizem quanto o golpe daria, só que daria "pelo menos isso" — e
 * tratá-las como medição normal enviesaria tudo para baixo. Elas entram só
 * quando o MÍNIMO do motor já passa do HP restante, caso em que a previsão
 * está certa de qualquer jeito.
 *
 *     node js/conferir-dano-real.js [arquivo.csv]
 */
const fs = require("fs");
const path = require("path");
const { carregar, MOTOR } = require("./dados.js");
const { Batalha, Mon } = require(path.join(MOTOR, "batalha.js"));

const ARQ = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, "../rrai-dano.csv");

if (!fs.existsSync(ARQ)) {
  console.error(`não achei ${ARQ}`);
  console.error("rode rom/registrar-dano.lua no mGBA e jogue algumas batalhas.");
  process.exit(1);
}

const dados = carregar();
const core = dados.core;
const B = new Batalha(core, { rng: () => 0.5 });

/* "espécie|nível|atk|def|spe|spa|spd|golpes|hab|t1|t2|stages|hp|maxhp|item" */
function lerMon(txt) {
  const c = txt.split("|");
  return {
    sp: +c[0], lv: +c[1],
    st: { atk: +c[2], def: +c[3], spe: +c[4], spa: +c[5], spd: +c[6] },
    mv: c[7].split(".").map(Number),
    hab: +c[8], t1: +c[9], t2: +c[10],
    /* a ROM guarda 6 como neutro; o motor usa 0 */
    stg: c[11].split(".").map((x) => +x - 6),
    hp: +c[12], maxhp: +c[13], item: +c[14],
  };
}

/** Mon do motor com os valores REAIS da ROM injetados por cima */
function montar(m) {
  if (!core.species[m.sp]) return null;
  const o = new Mon(B.C, { sp: m.sp, lv: m.lv, mv: [], hab: null });
  o.st = { hp: m.maxhp, ...m.st };
  o.maxhp = m.maxhp;
  o.hp = m.hp;
  o.tipos = [m.t1, m.t2];
  o.hab = (core.abilities && core.abilities[m.hab]) || null;
  o.item = (core.items && core.items[m.item]) || null;
  /* ordem dos 8 bytes de stage na gen 3: [hp, atk, def, spe, spa, spd, acc, eva] */
  o.estagios = { atk: m.stg[1], def: m.stg[2], spe: m.stg[3],
                 spa: m.stg[4], spd: m.stg[5] };
  return o;
}

const linhas = fs.readFileSync(ARQ, "utf-8").trim().split(/\r?\n/);
const cab = linhas.shift();
console.log(`${linhas.length} eventos de queda de HP em ${path.basename(ARQ)}\n`);

const nome = (sp) => { const s = core.species[sp]; return (s && (s.k || s.n)) || `?${sp}`; };

let usadas = 0, dentro = 0, acima = 0, abaixo = 0, censuradas = 0;
let autodano = 0, semGolpe = 0, semEspecie = 0, naoSuportado = 0;
const casos = [];
const problemas = [];
const porGolpe = new Map();

for (const l of linhas) {
  const c = l.split(";");
  if (c.length < 13) continue;
  const golpe = +c[3], ativo = +c[4], alvo = +c[6];
  const hpAntes = +c[7], hpDepois = +c[8], dano = +c[9];
  const atk = lerMon(c[11]), def = lerMon(c[12]);

  if (golpe === 0) { semGolpe++; continue; }
  /* dano em si mesmo = recuo, Life Orb, Rocky Helmet: não é o golpe no alvo */
  if (ativo === alvo) { autodano++; continue; }
  if (!core.species[atk.sp] || !core.species[def.sp]) { semEspecie++; continue; }

  const g0 = core.moves[golpe];
  if (!g0) { naoSuportado++; continue; }
  const g = { ...g0, pp: g0.pp, id: golpe };

  const A = montar(atk), D = montar(def);
  if (!A || !D) { semEspecie++; continue; }
  A.golpes = [g];

  /* faixa SEM crítico: rolagem mínima (85%) e máxima (100%) */
  const min = Math.floor(B._dano(A, g, D, 0.85, false).dano);
  const max = Math.floor(B._dano(A, g, D, 1.0, false).dano);
  if (max <= 0) { naoSuportado++; continue; }

  const chave = `${g.n}`;
  if (!porGolpe.has(chave)) porGolpe.set(chave, { n: 0, dentro: 0, acima: 0, abaixo: 0 });
  const pg = porGolpe.get(chave);

  /* nocaute corta o dano no HP restante: a linha só informa "pelo menos isso" */
  if (hpDepois === 0) {
    censuradas++;
    if (min >= hpAntes) { usadas++; dentro++; pg.n++; pg.dentro++; }
    continue;
  }

  usadas++; pg.n++;
  const caso = { g: g.n, atk: nome(atk.sp), def: nome(def.sp), dano, min, max,
                 item: A.item, hab: A.hab };
  if (dano < min) { abaixo++; pg.abaixo++; problemas.push(caso); }
  else if (dano > max) { acima++; pg.acima++; caso.razao = dano / max; }
  else { dentro++; pg.dentro++; }
  casos.push(caso);
}

console.log("descartadas:");
console.log(`  ${String(autodano).padStart(5)} dano em si mesmo (recuo, Life Orb, Rocky Helmet)`);
console.log(`  ${String(semGolpe).padStart(5)} sem golpe em execução (veneno, areia, queimadura)`);
console.log(`  ${String(semEspecie).padStart(5)} espécie fora do dado`);
console.log(`  ${String(naoSuportado).padStart(5)} golpe que o motor não calcula (status, dano fixo)`);
console.log(`  ${String(censuradas).padStart(5)} nocautes (dano cortado no HP restante)`);

if (!usadas) {
  console.log("\nnenhum evento utilizável. Jogue mais algumas batalhas de treinador.");
  process.exit(0);
}

console.log(`\n=== ${usadas} acertos comparáveis ===`);
const pc = (x) => `${(100 * x / usadas).toFixed(1)}%`;
console.log(`  dentro da faixa do motor (85-100%): ${String(dentro).padStart(5)}  ${pc(dentro)}`);
console.log(`  ACIMA do máximo (crítico?):         ${String(acima).padStart(5)}  ${pc(acima)}`);
console.log(`  ABAIXO do mínimo (motor erra alto): ${String(abaixo).padStart(5)}  ${pc(abaixo)}`);

/* SEPARAR CRÍTICO DE ERRO SISTEMÁTICO.
 *
 * Um golpe que passa do máximo em 4% das vezes é crítico. Um que passa em 100%
 * das vezes não é crítico nenhum — é algo que o motor deixou de aplicar, e somar
 * os dois dá uma "taxa de crítico" inventada.
 *
 * Isto não é zelo teórico: aconteceu no auto-teste deste script. Life Orb (x1,3)
 * e Punching Glove (x1,1) no atacante levaram a estimativa de 4,2% para 27,9%,
 * e só a separação POR GOLPE mostrou que Explosion e Volt Switch estavam 100%
 * acima — o que nenhuma taxa de crítico explica.
 *
 * O corte é 25%: muito acima de qualquer crítico plausível (o teto seria ~12,5%
 * com Super Luck mais garra) e muito abaixo de 100%. */
const CORTE = 0.25, MIN_N = 8;
const sistematicos = new Set();
for (const [k, v] of porGolpe) {
  if (v.n >= MIN_N && v.acima / v.n > CORTE) sistematicos.add(k);
}
const limpos = casos.filter((c) => !sistematicos.has(c.g));
const limposAcima = limpos.filter((c) => c.razao != null);

if (sistematicos.size) {
  console.log(`\n=== ${sistematicos.size} golpe(s) SEMPRE acima do máximo — não é crítico ===`);
  console.log("  O motor deixou de aplicar alguma coisa. Suspeito nº1: item ou");
  console.log("  habilidade do atacante, que a coluna mostra.");
  for (const k of sistematicos) {
    const ex = casos.find((c) => c.g === k && c.razao != null) || {};
    const v = porGolpe.get(k);
    console.log(`  ${k.padEnd(18)} ${v.acima}/${v.n} acima · razão ~${(ex.razao || 0).toFixed(2)}`
      + ` · item ${ex.item || "—"} · hab ${ex.hab || "—"}`);
  }
}

if (limposAcima.length) {
  const rz = limposAcima.map((c) => c.razao).sort((a, b) => a - b);
  const med = rz[rz.length >> 1];
  const taxa = limposAcima.length / Math.max(1, limpos.length);
  console.log(`\n=== crítico, MEDIDO (era suposição: 1/24 = 4,2% e x1,5) ===`);
  console.log(`  sobre ${limpos.length} acertos livres de erro sistemático:`);
  console.log(`  taxa observada:        ${(100 * taxa).toFixed(1)}%  (1 em ${(1 / taxa).toFixed(1)})`);
  console.log(`  razão sobre o máximo:  mediana ${med.toFixed(2)}`);
  console.log(`  (a razão sobre o MÁXIMO subestima o multiplicador, porque o`);
  console.log(`   crítico também rola de 85% a 100%; x1,5 apareceria por volta de 1,3)`);
} else {
  console.log("\nnenhum acerto acima do máximo: ou não houve crítico na amostra,");
  console.log("ou o motor já está largo demais. Mais dado resolve.");
}

if (abaixo) {
  console.log(`\n=== os ${Math.min(12, problemas.length)} piores erros (dano real < mínimo do motor) ===`);
  problemas.sort((a, b) => a.min / Math.max(1, a.dano) - b.min / Math.max(1, b.dano)).reverse();
  for (const p of problemas.slice(0, 12)) {
    console.log(`  ${p.atk.padEnd(16)} ${p.g.padEnd(15)} -> ${p.def.padEnd(16)} `
      + `real ${String(p.dano).padStart(4)}  motor ${p.min}-${p.max}  `
      + `(${(p.min / Math.max(1, p.dano)).toFixed(1)}x alto)`
      + `  [item ${p.item || "—"} · hab ${p.hab || "—"}]`);
  }
}

const ordem = [...porGolpe.entries()].filter(([, v]) => v.n >= 3)
  .sort((a, b) => (b[1].abaixo / b[1].n) - (a[1].abaixo / a[1].n));
if (ordem.length) {
  console.log(`\n=== por golpe (3+ amostras) ===`);
  console.log(`  ${"golpe".padEnd(18)} ${"n".padStart(4)} ${"dentro".padStart(7)} ${"acima".padStart(6)} ${"abaixo".padStart(7)}`);
  for (const [k, v] of ordem.slice(0, 20)) {
    console.log(`  ${k.padEnd(18)} ${String(v.n).padStart(4)} `
      + `${String(v.dentro).padStart(7)} ${String(v.acima).padStart(6)} ${String(v.abaixo).padStart(7)}`);
  }
}
