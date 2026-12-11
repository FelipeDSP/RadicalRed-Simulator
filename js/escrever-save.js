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
const { lerSave, habReal } = require("./save.js");

const SIG = 0x08012025;
const SETOR = 0x1000;
const UTEIS = 0xFF4;
const PASSO_PARTY = 100;
const OFF_PARTY = 0x038;
const OFF_GOLPES = 44;        /* substrutura Attacks: 4×u16 golpes, depois 4×u8 PP */
const OFF_PP = 52;
const OFF_PPBONUS = 40;       /* substrutura Growth */
const OFF_PID = 0, OFF_APELIDO = 8, OFF_SP = 32, OFF_ITEM = 34, OFF_EXP = 36;
const OFF_EV = 56, OFF_IV = 72, OFF_NIVEL = 84, OFF_HP = 86, OFF_MAXHP = 88;
/* stats de batalha na ordem da gen 3: maxhp, atk, def, VEL, spa, spd */
const ORDEM_ST = ["atk", "def", "spe", "spa", "spd"];

/* tabela de caracteres da gen 3, só o que cabe num nome */
const ENC = { " ": 0x00 };
for (let i = 0; i < 26; i++) { ENC[String.fromCharCode(65 + i)] = 0xBB + i; ENC[String.fromCharCode(97 + i)] = 0xD5 + i; }
for (let i = 0; i < 10; i++) ENC[String(i)] = 0xA1 + i;

/**
 * PID novo com a natureza pedida, PRESERVANDO o slot de habilidade.
 *
 * Natureza é PID % 25 e o slot de habilidade é PID & 1. Trocar só o resto por 25
 * pode virar o bit 0 e mudar a habilidade do Pokémon sem que ninguém peça. Como
 * 25 é ímpar, existe um único resto módulo 50 que satisfaz as duas condições.
 */
function pidComNatureza(pid, nat, slotHab) {
  /* Ao trocar a ESPÉCIE do slot, preservar o bit de habilidade do Pokémon
     antigo vira sorteio: o novo pode nascer com a habilidade errada, e o
     simulador assumiu outra. `slotHab` força o bit certo. (Só funciona para os
     dois primeiros slots — a habilidade oculta, que é o terceiro, não sai do
     PID. Nenhum deste time precisa dela.) */
  const parBit = slotHab != null ? (slotHab & 1) : (pid & 1);
  for (let r = 0; r < 50; r++) {
    if (r % 25 === nat && (r & 1) === parBit) {
      return (pid - (pid % 50) + r) >>> 0;
    }
  }
  return pid;
}

function escreverApelido(buf, o, nome) {
  /* o nome interno do dado ("Urshifu-Rapid-Strike") não é o nome que o jogo
     mostra; a parte antes do primeiro hífen é, para praticamente todos */
  const base = String(nome).split("-")[0];
  for (let i = 0; i < 10; i++) {
    const ch = base[i];
    buf[o + i] = ch != null && ENC[ch] != null ? ENC[ch] : 0xFF;
  }
}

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
  /* o mGBA acrescenta um rodapé de 16 bytes ao .sav (131.088). Iterar até a
     fração procuraria um 33º setor inexistente. O rodapé é preservado porque a
     escrita copia o arquivo inteiro e só troca bytes dentro dos setores. */
  const nSetores = Math.floor(tamanho / SETOR);
  for (let i = 0; i < nSetores; i++) {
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

/**
 * Reescreve slots inteiros da party: espécie, natureza, IV, nível, golpes e
 * stats. É o "editar o Pokémon do time para ficar igual ao da caixa" — não
 * move nada, não mexe em contagem de party nem em vaga de PC.
 *
 * O que torna isto possível: a taxa de crescimento saiu da ROM
 * (`rom/extrair-crescimento.py`), então dá para gravar a EXPERIÊNCIA coerente
 * com o nível. Sem isso o Pokémon saltaria ou cairia de nível no primeiro ponto
 * de experiência que ganhasse. Era o bloqueio real, e não existe mais.
 *
 * O que NÃO transfere: a habilidade quando ela é a terceira (oculta). Na gen 3
 * a habilidade sai do bit 0 do PID, e o terceiro slot do Radical Red é guardado
 * em lugar que eu não localizei. Por isso o PID novo PRESERVA o bit 0 do antigo
 * em vez de sortear: assim o slot de habilidade não muda sem ninguém pedir.
 */
function aplicarTime(buf, plano, core, B) {
  const { expDeNivel } = require("./save.js");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const slot = acharSlot(dv, buf.length);
  const base = slot[1];
  if (base === undefined) throw new Error("setor de id 1 ausente no slot ativo");

  const n = derivarN(dv, base);
  const fim = OFF_PARTY + 6 * PASSO_PARTY;
  if (n === null) throw new Error("não reproduzi o checksum do setor 1; não escrevo às cegas");
  if (n < fim) throw new Error(`checksum cobre ${n} bytes, menos que a party (${fim})`);

  const qtd = Math.min(6, buf[base + 0x034]);
  const rel = [];
  for (const cfg of plano) {
    const i = cfg.slot;
    if (i == null || i < 0 || i >= qtd) continue;
    const o = base + OFF_PARTY + i * PASSO_PARTY;
    const esp = core.species[cfg.sp];
    if (!esp) throw new Error(`espécie ${cfg.sp} não existe no dado`);

    const spAntes = dv.getUint16(o + OFF_SP, true);
    const lvAntes = buf[o + OFF_NIVEL];

    const exp = expDeNivel(cfg.sp, cfg.lv);
    if (exp == null) {
      throw new Error(`sem taxa de crescimento para ${cfg.sp}; rode `
        + `python rom/extrair-crescimento.py`);
    }

    const iv = cfg.iv || [31, 31, 31, 31, 31, 31];
    const ev = cfg.ev || [0, 0, 0, 0, 0, 0];
    const nat = (cfg.nat || 0) % 25;
    const st = B.C.stats(esp.s, cfg.lv, iv, ev, nat);

    /* qual slot de habilidade corresponde à que o simulador assumiu */
    let slotHab = null;
    if (cfg.hab && esp.a) {
      const k = esp.a.findIndex((a) => core.abilities[(a || [])[0]] === cfg.hab);
      if (k === 0 || k === 1) slotHab = k;
    }
    dv.setUint32(o + OFF_PID,
      pidComNatureza(dv.getUint32(o + OFF_PID, true), nat, slotHab), true);
    escreverApelido(buf, o + OFF_APELIDO, esp.k || esp.n);
    dv.setUint16(o + OFF_SP, cfg.sp, true);
    /* item segurado: o build do simulador carrega item por slot (Rindo no
       Keldeo, por exemplo) e a avaliação foi feita COM ele. Nome -> id pelo
       rr-core; sem item grava 0, inclusive por cima do que o slot segurava,
       porque o número da rede vale para o build exato. */
    const itemId = cfg.item
      ? +(Object.entries(core.items).find(([, n]) => n === cfg.item) || [0])[0]
      : 0;
    dv.setUint16(o + OFF_ITEM, itemId, true);
    /* Preserva a experiência quando espécie e nível não mudam. Reescrever com o
       limiar exato do nível jogaria fora o progresso dentro do nível — medido:
       o Tentacruel dele tem 58.330 e o limiar do 36 é 58.320, então uma troca
       de golpes custaria 10 pontos de exp sem motivo. */
    const expAtual = dv.getUint32(o + OFF_EXP, true);
    const mesmo = spAntes === cfg.sp && lvAntes === cfg.lv;
    const dentro = mesmo && expAtual >= exp
      && expAtual < (expDeNivel(cfg.sp, Math.min(100, cfg.lv + 1)) || Infinity);
    dv.setUint32(o + OFF_EXP, dentro ? expAtual : exp, true);
    buf[o + OFF_NIVEL] = cfg.lv;

    let ivRaw = 0;
    for (let k = 0; k < 6; k++) ivRaw = (ivRaw | ((iv[k] & 31) << (5 * k))) >>> 0;
    /* HABILIDADE: o jogo escolhe pelo bit 31 da palavra de IVs (altAbility),
       não pelo PID — ver save.js/habReal. Zerar o bit aqui dava ability1 a todo
       mundo: a Primarina do save de teste saiu com Torrent (RAM) onde o
       simulador assumia Liquid Voice (a oculta, bit 31 = 1). */
    let altBit = 0;
    if (cfg.hab) {
      if (habReal(cfg.sp, 1, core) === cfg.hab && habReal(cfg.sp, 0, core) !== cfg.hab) altBit = 1;
    }
    ivRaw = (ivRaw | (altBit << 31)) >>> 0;
    dv.setUint32(o + OFF_IV, ivRaw, true);
    for (let k = 0; k < 6; k++) buf[o + OFF_EV + k] = Math.min(255, ev[k] | 0);

    const bonus = buf[o + OFF_PPBONUS];
    for (let k = 0; k < 4; k++) {
      const mv = (cfg.mv && cfg.mv[k]) || 0;
      dv.setUint16(o + OFF_GOLPES + 2 * k, mv, true);
      const m = core.moves[mv];
      const basePP = (m && m.pp) || 0;
      const b = (bonus >> (2 * k)) & 3;
      buf[o + OFF_PP + k] = Math.min(255, basePP + Math.floor(basePP * b / 5));
    }

    dv.setUint16(o + OFF_MAXHP, st.hp, true);
    dv.setUint16(o + OFF_HP, st.hp, true);          /* entra com HP cheio */
    for (let k = 0; k < ORDEM_ST.length; k++) {
      dv.setUint16(o + OFF_MAXHP + 2 + 2 * k, st[ORDEM_ST[k]], true);
    }

    rel.push({
      slot: i,
      de: (core.species[spAntes] && (core.species[spAntes].k || core.species[spAntes].n)) || `?${spAntes}`,
      deNv: lvAntes,
      para: esp.k || esp.n, paraNv: cfg.lv, exp,
      golpes: (cfg.mv || []).map((x) => (core.moves[x] && core.moves[x].n) || `?${x}`),
      hab: cfg.hab || null, slotHab, altBit,
      habNoJogo: habReal(cfg.sp, altBit, core),
      st,
    });
  }

  dv.setUint16(base + 0xFF6, somaAte(dv, base, n), true);
  return { rel, n };
}

/* ---------------- CLI ---------------- */

if (require.main === module) {
  /* separa flags de posicionais: `--time` em qualquer posição não pode ser
     confundido com caminho de arquivo */
  const argv = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  const plano = argv[0];
  if (!plano) {
    console.error("uso: node js/escrever-save.js <plano.json> [saida.sav] [entrada.sav]");
    console.error("o plano é o JSON que o reensinar.js grava.");
    process.exit(1);
  }
  const entrada = path.resolve(argv[2] || SAVE_PADRAO);
  const saida = path.resolve(argv[1]
    || entrada.replace(/\.sav$/i, "") + " (reensinado).sav");
  if (path.resolve(saida) === path.resolve(entrada)) {
    console.error("recuso sobrescrever o save original. Dê outro nome de saída.");
    process.exit(1);
  }

  const dados = carregar();
  const core = dados.core;
  const cfgs = JSON.parse(fs.readFileSync(path.resolve(plano), "utf-8"));
  /* --time reescreve o SLOT INTEIRO (espécie, nível, natureza, IV, golpes).
     Sem ele, só os golpes mudam — que é o que o Move Reminder faria. */
  const timeTodo = process.argv.includes("--time");

  const antes = lerSave(entrada, core);
  /* o plano vem na ordem da party; casa pela ESPÉCIE para não aplicar o
     moveset de um Pokémon em outro se a ordem tiver mudado no jogo */
  const lista = [];
  const usados = new Set();
  /* no modo --time o casamento é posicional, então procurar a espécie na party
     não só é inútil como avisa sobre algo que é o objetivo do comando */
  for (const c of (timeTodo ? [] : cfgs)) {
    const i = antes.party.findIndex((p, k) => p.sp === c.sp && !usados.has(k));
    if (i < 0) {
      console.error(`  aviso: ${c.sp} não está na party do save; pulando`);
      continue;
    }
    usados.add(i);
    lista.push({ slot: antes.party[i].slot, mv: c.mv });
  }

  const buf = fs.readFileSync(entrada);
  let rel, n;
  if (timeTodo) {
    /* posicional: o plano É o time novo, slot a slot. Casar por espécie não
       funcionaria aqui, porque a graça é justamente pôr espécie que não está
       na party. */
    const { Batalha } = require(path.join(require("./dados.js").MOTOR, "batalha.js"));
    const B = new Batalha(core, {});
    const pos = cfgs.slice(0, antes.party.length)
      .map((c, k) => Object.assign({}, c, { slot: antes.party[k].slot }));
    ({ rel, n } = aplicarTime(buf, pos, core, B));
  } else {
    ({ rel, n } = aplicarGolpes(buf, lista, core));
  }
  fs.writeFileSync(saida, buf);

  console.log(`entrada: ${path.basename(entrada)}`);
  console.log(`saída:   ${path.basename(saida)}`);
  console.log(`checksum do setor 1 recalculado sobre ${n} bytes (derivado do próprio save)\n`);
  for (const r of rel) {
    if (timeTodo) {
      console.log(`slot ${r.slot}: ${r.de} nv${r.deNv}  ->  ${r.para} nv${r.paraNv}`);
      console.log(`   golpes: ${r.golpes.join(", ")}`);
      console.log(`   habilidade: ${r.hab || "—"}`
        + `   bit31=${r.altBit} → no jogo: ${r.habNoJogo || "?"}`
        + (r.habNoJogo && r.hab && r.habNoJogo !== r.hab ? "   <<< NÃO BATE" : ""));
      console.log(`   exp ${r.exp.toLocaleString("pt-BR")} · HP ${r.st.hp} · `
        + `atk ${r.st.atk} def ${r.st.def} spa ${r.st.spa} spd ${r.st.spd} vel ${r.st.spe}`);
    } else {
      console.log(`${r.nome} (slot ${r.slot})`);
      console.log(`   antes:  ${r.antes.join(", ")}`);
      console.log(`   depois: ${r.depois.join(", ")}`);
    }
  }

  /* RELER o que foi escrito, com o leitor que valida a run. Se o editor
     corrompeu alguma coisa, é aqui que aparece — antes de você carregar no
     emulador, não depois. */
  console.log("\n--- relendo o arquivo gravado ---");
  const depois = lerSave(saida, core);
  let ok = true;
  if (depois.party.length !== antes.party.length) { ok = false; console.log("  ERRO: a party mudou de tamanho"); }
  if (!timeTodo) {
    for (let i = 0; i < depois.party.length; i++) {
      const a = antes.party[i], d = depois.party[i];
      if (a.sp !== d.sp || a.lv !== d.lv) { ok = false; console.log(`  ERRO: slot ${i} mudou de espécie ou nível`); }
    }
  } else {
    for (const r of rel) {
      const d = depois.party.find((x) => x.slot === r.slot);
      const nm = (core.species[d.sp] && (core.species[d.sp].k || core.species[d.sp].n));
      const bate = nm === r.para && d.lv === r.paraNv;
      if (!bate) { ok = false; console.log(`  ERRO: slot ${r.slot} releu ${nm} nv${d.lv}, esperava ${r.para} nv${r.paraNv}`); }
    }
  }
  for (const r of rel) {
    const p = depois.party.find((x) => x.slot === r.slot);
    const lidos = p.mv.map((x) => (core.moves[x] && core.moves[x].n) || `?${x}`);
    const esperados = (timeTodo ? r.golpes : r.depois).filter((x) => x !== "—");
    const bate = lidos.length === esperados.length && lidos.every((x, k) => x === esperados[k]);
    console.log(`  ${bate ? "ok " : "ERRO"} ${r.nome || r.para}: ${lidos.join(", ")}`);
    if (!bate) ok = false;
  }
  console.log(ok
    ? "\nrelido sem divergência. Teste num SAVE STATE antes de confiar."
    : "\nDIVERGÊNCIA ao reler — NÃO use este arquivo.");
  process.exit(ok ? 0 : 1);
}

module.exports = { aplicarGolpes, aplicarTime, derivarN, somaAte, acharSlot };
