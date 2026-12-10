/* escrever-save.js — aplica no .sav os golpes que o simulador escolheu.
 *
 * O que ele faz, e SÓ isso: troca os 4 golpes (e os PP) dos Pokémon da PARTY.
 * Não mexe em espécie, nível, exp, IV, EV, item nem caixa. É de propósito —
 * essa é a parte que o jogo já deixa você fazer no Move Reminder, então o save
 * resultante é um estado que você poderia ter alcançado jogando. Trocar
 * espécie ou nível exigiria recalcular exp (e a taxa de crescimento não está no
 * `rr-core.json`) e produziria um save que o jogo aceita mas que não é a sua run.
 *
 * NUNCA sobrescreve o original. Escreve num arquivo novo, e no fim RELÊ o que
 * escreveu com o mesmo leitor que valida a run, mostrando o antes e o depois.
 *
 * ---- o checksum, que é onde isto dá errado se dar ----
 *
 * Cada setor de 0x1000 guarda um checksum em +0xFF6: soma de u32 sobre os
 * primeiros N bytes, com o meio-alto dobrado sobre o meio-baixo. O problema é
 * que N varia por setor, e a documentação de FireRed não vale aqui — medindo
 * neste save, 22 dos 28 setores fecham com N = 0xFF4 e 6 não (ids 0, 4 e 13),
 * porque têm lixo não-zero depois do fim útil.
 *
 * A saída não é adivinhar N: é DERIVAR. Antes de editar, procuro o N que
 * reproduz o checksum que já está gravado naquele setor. Depois de editar,
 * recalculo com o MESMO N. Se nenhum N reproduz, eu paro e não escrevo nada —
 * porque aí eu não entendi o setor, e escrever seria apostar na sua run.
 *
 * Isso é seguro para a party porque ela cabe inteira no setor de id 1 (bytes
 * 0x038 a 0x290), e lá os únicos N possíveis são 0xFEC..0xFF4 — todos cobrem a
 * região editada, então qualquer um deles dá o mesmo resultado.
 *
 *     node js/escrever-save.js <plano.json> [saida.sav] [entrada.sav]
 *
 * O plano é o que o `reensinar.js` grava: uma lista de 6 configs com `mv`.
 */
const fs = require("fs");
const path = require("path");
const { carregar, SAVE_PADRAO } = require("./dados.js");
const { lerSave } = require("./save.js");

const SIG = 0x08012025;
const SETOR = 0x1000;
const UTEIS = 0xFF4;
const PASSO_PARTY = 100;
const OFF_PARTY = 0x038;
const OFF_GOLPES = 44;        /* substrutura Attacks: 4×u16 golpes, depois 4×u8 PP */
const OFF_PP = 52;
const OFF_PPBONUS = 40;       /* substrutura Growth */

/* ---------------- checksum ---------------- */

function somaAte(dv, o, n) {
  let s = 0;
  for (let i = 0; i < n; i += 4) s = (s + dv.getUint32(o + i, true)) >>> 0;
  return ((s & 0xFFFF) + (s >>> 16)) & 0xFFFF;
}

/**
 * Acha o N que reproduz o checksum gravado neste setor.
 * Devolve o MENOR N que serve, ou null se nenhum serve.
 */
function derivarN(dv, o) {
  const guardado = dv.getUint16(o + 0xFF6, true);
  for (let n = 4; n <= UTEIS; n += 4) {
    if (somaAte(dv, o, n) === guardado) return n;
  }
  return null;
}

/* ---------------- slots ---------------- */

function acharSlot(dv, tamanho) {
  const slots = {};
  for (let i = 0; i < tamanho / SETOR; i++) {
    const o = i * SETOR;
    if (dv.getUint32(o + 0xFF8, true) !== SIG) continue;
    const id = dv.getUint16(o + 0xFF4, true);
    const cnt = dv.getUint32(o + 0xFFC, true);
    (slots[cnt] = slots[cnt] || {})[id] = o;
  }
  const cs = Object.keys(slots).map(Number);
  if (!cs.length) throw new Error("save inválido: nenhum setor com assinatura");
  return slots[Math.max(...cs)];
}

/* ---------------- escrita ---------------- */

/**
 * @param {Buffer} buf  bytes do save (modificado no lugar)
 * @param {Array<{slot:number, mv:number[]}>} plano
 * @param {object} core
 * @returns {Array} relatório por Pokémon
 */
function aplicarGolpes(buf, plano, core) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const slot = acharSlot(dv, buf.length);

  /* a party vive nos bytes úteis dos setores 1..4, concatenados. Cada Pokémon
     ocupa 100 bytes a partir de 0x038, então o 6º termina em 0x290 — tudo
     dentro do primeiro pedaço, que é o setor de id 1. */
  const fim = OFF_PARTY + 6 * PASSO_PARTY;
  if (fim > UTEIS) throw new Error("a party atravessa setores; este editor não cobre isso");
  const base = slot[1];
  if (base === undefined) throw new Error("setor de id 1 ausente no slot ativo");

  const n = derivarN(dv, base);
  if (n === null) {
    throw new Error("não consegui reproduzir o checksum do setor 1 com nenhum "
      + "tamanho. Não vou escrever às cegas no seu save.");
  }
  if (n < fim) {
    throw new Error(`o checksum do setor 1 cobre só ${n} bytes, menos que a `
      + `party (${fim}). Editar aqui deixaria o checksum inconsistente.`);
  }

  const qtd = Math.min(6, buf[base + 0x034]);
  const rel = [];
  for (const p of plano) {
    const i = p.slot;
    if (i == null || i < 0 || i >= qtd) continue;
    const o = base + OFF_PARTY + i * PASSO_PARTY;
    const sp = dv.getUint16(o + 32, true);
    const antes = [0, 1, 2, 3].map((k) => dv.getUint16(o + OFF_GOLPES + 2 * k, true));
    const bonus = buf[o + OFF_PPBONUS];

    for (let k = 0; k < 4; k++) {
      const mv = p.mv[k] || 0;
      dv.setUint16(o + OFF_GOLPES + 2 * k, mv, true);
      /* PP cheio do golpe novo, com o bônus de PP Up que aquele slot já tinha —
         ignorar o bônus deixaria o PP abaixo do máximo que o jogo mostra */
      const m = core.moves[mv];
      const basePP = (m && m.pp) || 0;
      const b = (bonus >> (2 * k)) & 3;
      buf[o + OFF_PP + k] = Math.min(255, basePP + Math.floor(basePP * b / 5));
    }
    rel.push({
      slot: i, sp,
      nome: (core.species[sp] && (core.species[sp].k || core.species[sp].n)) || `?${sp}`,
      antes: antes.map((x) => (core.moves[x] && core.moves[x].n) || (x ? `?${x}` : "—")),
      depois: p.mv.map((x) => (core.moves[x] && core.moves[x].n) || (x ? `?${x}` : "—")),
    });
  }

  /* o checksum por último, com o MESMO N que o save já usava */
  dv.setUint16(base + 0xFF6, somaAte(dv, base, n), true);
  return { rel, n, base };
}

/* ---------------- CLI ---------------- */

if (require.main === module) {
  const plano = process.argv[2];
  if (!plano) {
    console.error("uso: node js/escrever-save.js <plano.json> [saida.sav] [entrada.sav]");
    console.error("o plano é o JSON que o reensinar.js grava.");
    process.exit(1);
  }
  const entrada = path.resolve(process.argv[4] || SAVE_PADRAO);
  const saida = path.resolve(process.argv[3]
    || entrada.replace(/\.sav$/i, "") + " (reensinado).sav");
  if (path.resolve(saida) === path.resolve(entrada)) {
    console.error("recuso sobrescrever o save original. Dê outro nome de saída.");
    process.exit(1);
  }

  const dados = carregar();
  const core = dados.core;
  const cfgs = JSON.parse(fs.readFileSync(path.resolve(plano), "utf-8"));

  const antes = lerSave(entrada, core);
  /* o plano vem na ordem da party; casa pela ESPÉCIE para não aplicar o
     moveset de um Pokémon em outro se a ordem tiver mudado no jogo */
  const lista = [];
  const usados = new Set();
  for (const c of cfgs) {
    const i = antes.party.findIndex((p, k) => p.sp === c.sp && !usados.has(k));
    if (i < 0) {
      console.error(`  aviso: ${c.sp} não está na party do save; pulando`);
      continue;
    }
    usados.add(i);
    lista.push({ slot: antes.party[i].slot, mv: c.mv });
  }

  const buf = fs.readFileSync(entrada);
  const { rel, n } = aplicarGolpes(buf, lista, core);
  fs.writeFileSync(saida, buf);

  console.log(`entrada: ${path.basename(entrada)}`);
  console.log(`saída:   ${path.basename(saida)}`);
  console.log(`checksum do setor 1 recalculado sobre ${n} bytes (derivado do próprio save)\n`);
  for (const r of rel) {
    console.log(`${r.nome} (slot ${r.slot})`);
    console.log(`   antes:  ${r.antes.join(", ")}`);
    console.log(`   depois: ${r.depois.join(", ")}`);
  }

  /* RELER o que foi escrito, com o leitor que valida a run. Se o editor
     corrompeu alguma coisa, é aqui que aparece — antes de você carregar no
     emulador, não depois. */
  console.log("\n--- relendo o arquivo gravado ---");
  const depois = lerSave(saida, core);
  let ok = true;
  if (depois.party.length !== antes.party.length) { ok = false; console.log("  ERRO: a party mudou de tamanho"); }
  for (let i = 0; i < depois.party.length; i++) {
    const a = antes.party[i], d = depois.party[i];
    if (a.sp !== d.sp || a.lv !== d.lv) { ok = false; console.log(`  ERRO: slot ${i} mudou de espécie ou nível`); }
  }
  for (const r of rel) {
    const p = depois.party.find((x) => x.slot === r.slot);
    const lidos = p.mv.map((x) => (core.moves[x] && core.moves[x].n) || `?${x}`);
    const esperados = r.depois.filter((x) => x !== "—");
    const bate = lidos.length === esperados.length && lidos.every((x, k) => x === esperados[k]);
    console.log(`  ${bate ? "ok " : "ERRO"} ${r.nome}: ${lidos.join(", ")}`);
    if (!bate) ok = false;
  }
  console.log(ok
    ? "\nrelido sem divergência. Teste num SAVE STATE antes de confiar."
    : "\nDIVERGÊNCIA ao reler — NÃO use este arquivo.");
  process.exit(ok ? 0 : 1);
}

module.exports = { aplicarGolpes, derivarN, somaAte, acharSlot };
