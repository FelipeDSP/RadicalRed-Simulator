/* save.js — leitor do .sav do Radical Red: party E caixas.
 *
 * O app de monotype (`app/app.js`) já lia a party. As caixas ficaram de fora, e
 * são justamente o que interessa aqui: o arena precisa de TODOS os Pokémon que
 * o jogador possui, não só dos seis que estão com ele.
 *
 * Offsets revertidos antes (RRDex, 04/12/2026) e reconferidos aqui:
 *
 *   Setor: 0x1000 bytes, id em +0xFF4, assinatura 0x08012025 em +0xFF8,
 *          contador de gravação em +0xFFC. Há dois slots; vale o de contador maior.
 *   Setor 0 (SaveBlock2): nome em +0, TID u32 em +0x0A, flags de modo em 0xF2B/0xF2C.
 *   Setores 1..4 (SaveBlock1, 0xFF4 úteis cada, remontados em ordem):
 *          party: contagem em +0x034, início +0x038, passo 100 (struct de gen 3).
 *   Setores 5..13 (buffer do PC, remontados em ordem):
 *          +0x000 u32 caixa atual, +0x004 início dos Pokémon, passo 58.
 *
 * O CFRU do RR comprimiu o boxmon de 80 para 58 bytes e NÃO criptografa nem
 * embaralha as substruturas. O mapa de 58 bytes, derivado do boxmon de gen 3
 * (onde +28 era o checksum, agora reaproveitado para a espécie):
 *
 *   +0  u32 PID          +27 u8  marcas          +44..50 zerado nos saves lidos
 *   +4  u32 OTID         +28 u16 espécie        +51 u8  local de captura (MAPSEC)
 *   +8  u8[10] apelido   +30 u16 item           +52 u16 origens (nível = & 0x7F)
 *   +18 u8  idioma       +32 u32 exp            +54 u32 IVs (5 bits cada)
 *   +19 u8  flags        +36 u8  bônus de PP
 *       (hasSpecies 0x02) +37 u8  amizade
 *   +20 u8[7] nome OT    +38..43 6 bytes NÃO IDENTIFICADOS
 *
 * Validado em 08/12/2026 contra os três saves: apelido ("Wooper", "Finizen"),
 * nome do OT ("Estrela"), espécie, exp, amizade, local de captura e IVs todos
 * saem corretos e coerentes entre registros consecutivos.
 *
 * GAP CONHECIDO: os golpes do Pokémon na caixa não foram localizados. Os 6 bytes
 * de +38 a +43 não decodificam como 4×u16 nem como 4×12 bits, e +44..+50 está
 * zerado. Procurar no save inteiro os golpes que um selvagem daquele nível teria
 * (Water Gun/Tail Whip para o Wooper nv4) não achou nada alinhado a registro.
 *
 * Isso NÃO bloqueia o arena, e é por um motivo de projeto, não de preguiça: o
 * candidato que sai da caixa entra na luta com o moveset ÓTIMO legal para a
 * espécie no nível do cap (é o que o jogador faz de verdade — treina até o cap e
 * reensina por TM/tutor), e isso o `otimizador.escolherGolpes` já calcula. O
 * moveset atual de quem está guardado é informação morta. Para quem está na
 * PARTY os golpes atuais são lidos corretamente (struct de gen 3, +44).
 *
 * Nível da caixa: RESOLVIDO em 10/12/2026. O boxmon guarda EXP, e a taxa de
 * crescimento não está no `rr-core.json` — mas está na ROM, e
 * `rom/extrair-crescimento.py` a tirou de lá (gBaseStats 0x097B9908 +19, achada
 * pela assinatura dos stats base; gExperienceTables 0x08253AE4). Validado contra
 * a PARTY, que tem nível E exp: 6/6 caem na faixa certa. E contra as caixas:
 * 11/11 dão nível >= nível de captura, com quatro batendo exato (capturados e
 * nunca treinados). O texto abaixo fica porque o raciocínio de projeto continua
 * valendo para o arena.
 *
 * (histórico) O `rr-core.json` não traz a taxa de crescimento da espécie —
 * então não havia como converter. Isso NÃO é problema para
 * o arena: no Hardcore o jogador treina até o cap de qualquer jeito (Minimal
 * Grinding Mode ⇒ IV perfeito, EV desligado), então o candidato entra no nível
 * do cap do chefe escolhido. O que vem da caixa é a ESPÉCIE, que é o recurso
 * escasso numa run randomizada. `nvCaptura` fica exposto só como informação.
 */
const fs = require("fs");
const path = require("path");

/* Taxa de crescimento e tabela de exp, extraídas da ROM (ver
   rom/extrair-crescimento.py). Opcional: sem o arquivo, o nível da caixa volta
   a ser null e nada mais muda. */
let CRESC = null;
try {
  CRESC = JSON.parse(fs.readFileSync(path.join(__dirname, "../rom/crescimento.json"), "utf-8"));
} catch (e) { /* segue sem */ }

/** nível a partir da experiência, pela taxa de crescimento da espécie */
function nivelDeExp(sp, exp) {
  if (!CRESC) return null;
  const t = CRESC.taxas[String(sp)];
  if (t == null) return null;
  const tab = CRESC.tabela[t];
  for (let n = 100; n >= 1; n--) if (exp >= tab[n]) return n;
  return 1;
}

/**
 * A habilidade que o JOGO dá a este Pokémon.
 *
 * Não é a do `habPadrao` do motor. O campo `a` do `rr-core.json` está na ordem
 * [OCULTA, ability1, ability2] e o `habPadrao` devolve o índice 0 — a oculta —
 * para todo mundo. O jogo escolhe entre ability1 e ability2 pelo bit 31 da
 * palavra de IVs (o `altAbility` da gen 3), e cai em ability1 quando a espécie
 * não tem a segunda.
 *
 * Medido no save dele: o simulador dava Water Absorb ao Lanturn (o jogo dá Volt
 * Absorb, que CURA com golpe elétrico) e Damp ao Swampert (o jogo dá Torrent, e
 * Damp bloquearia o Explosion do Electrode). Num ginásio elétrico, os dois erros
 * são grandes e em sentidos opostos.
 *
 * O PID não entra nisso: forçar o bit 0 dele não mudou nada no jogo.
 */
function habReal(sp, alt, core) {
  if (!CRESC || !CRESC.habs) return null;
  const par = CRESC.habs[String(sp)];
  if (!par) return null;
  /* bit = 1 significa "a OUTRA habilidade": ability2 quando a espécie tem, e a
     OCULTA quando não tem. Descoberto comparando dois saves dele, antes e
     depois de usar o item que troca habilidade: nas três espécies que ele
     trocou (Quaquaval, Swampert, Primarina) a ability2 não existe e o bit 31
     foi a 1 — e a única alternativa dessas três é a oculta (Moxie, Damp,
     Liquid Voice). A regra anterior devolvia ability1 e dizia Torrent nas três.

     Fica uma ambiguidade conhecida: para espécie que tem ability2 E oculta, um
     bit não distingue as duas. Nenhuma das que ele trocou é assim, e quando
     aparecer uma, o mesmo método de comparar saves resolve. */
  const id = alt ? (par[1] || par[2] || par[0]) : par[0];
  return (core && core.abilities && core.abilities[id]) || null;
}

/** experiência mínima para um nível — o inverso, usado ao escrever no save */
function expDeNivel(sp, nivel) {
  if (!CRESC) return null;
  const t = CRESC.taxas[String(sp)];
  if (t == null) return null;
  return CRESC.tabela[t][Math.max(1, Math.min(100, nivel))];
}

const SIG = 0x08012025;
const SETOR = 0x1000;
const UTEIS = 0xFF4;
const PASSO_PARTY = 100;
const PASSO_BOX = 58;
const SLOTS_PC = 14 * 30;   /* 14 caixas de 30; depois disso vem nome e papel de parede */

/* tabela de caracteres do gen 3 (só o que aparece em nome de jogador) */
const DEC = { 0x00: " " };
for (let i = 0; i < 26; i++) { DEC[0xBB + i] = String.fromCharCode(65 + i); DEC[0xD5 + i] = String.fromCharCode(97 + i); }
for (let i = 0; i < 10; i++) DEC[0xA1 + i] = String(i);

/** localiza o slot de gravação mais recente e devolve {id: offset} */
function acharSlot(dv, tamanho) {
  const slots = {};
  /* `floor`, não divisão solta: o mGBA grava um rodapé de 16 bytes no fim do
     .sav (131.088 em vez de 131.072), e iterar até a fração fazia o leitor
     tentar ler um 33º setor que não existe — o save que ELE está jogando era
     justamente o que não abria. */
  const nSetores = Math.floor(tamanho / SETOR);
  for (let i = 0; i < nSetores; i++) {
    const o = i * SETOR;
    if (dv.getUint32(o + 0xFF8, true) !== SIG) continue;
    const id = dv.getUint16(o + 0xFF4, true);
    const cnt = dv.getUint32(o + 0xFFC, true);
    (slots[cnt] = slots[cnt] || {})[id] = o;
  }
  const contadores = Object.keys(slots).map(Number);
  if (!contadores.length) throw new Error("save inválido: nenhum setor com assinatura 0x08012025");
  return slots[Math.max(...contadores)];
}

/** concatena os bytes úteis de uma faixa de setores, na ordem dos ids */
function remontar(buf, slot, de, ate) {
  const n = ate - de + 1;
  const out = new Uint8Array(n * UTEIS);
  let achou = 0;
  for (let k = 0; k < n; k++) {
    const o = slot[de + k];
    if (o === undefined) continue;
    out.set(new Uint8Array(buf, o, UTEIS), k * UTEIS);
    achou++;
  }
  return { bytes: out, dv: new DataView(out.buffer), setores: achou };
}

function lerIvs(dv, o) {
  const raw = dv.getUint32(o, true);
  return [0, 1, 2, 3, 4, 5].map((k) => (raw >>> (5 * k)) & 31);
}

/**
 * Lê um .sav do Radical Red.
 * @param {string} caminho
 * @param {object} core  rr-core.json, usado só para validar espécie e golpe
 * @returns {{nome,tid,modos,party,caixas,todos}}
 */
function lerSave(caminho, core) {
  const u8 = new Uint8Array(fs.readFileSync(caminho));
  const buf = u8.buffer;
  const dv = new DataView(buf);
  const slot = acharSlot(dv, u8.length);
  if (slot[0] === undefined) throw new Error("save inválido: setor 0 ausente");

  const especieOk = (sp) => !!(core.species[sp] || core.species[String(sp)]);
  const golpeOk = (mv) => !!(core.moves[mv] || core.moves[String(mv)]);

  /* ---- setor 0: identidade e modos ---- */
  const s0 = slot[0];
  let nome = "";
  for (let i = 0; i < 8; i++) {
    const b = dv.getUint8(s0 + i);
    if (b === 0xFF) break;
    nome += DEC[b] || "";
  }
  const tid = dv.getUint32(s0 + 0x0A, true);
  const modos = {
    scaled: !!(dv.getUint8(s0 + 0xF2B) & 0x04),
    especie: !!(dv.getUint8(s0 + 0xF2C) & 0x01),
    learnset: !!(dv.getUint8(s0 + 0xF2C) & 0x02),
    habilidade: !!(dv.getUint8(s0 + 0xF2C) & 0x04),
    hardcore: slot[4] !== undefined ? !!(dv.getUint8(slot[4] + 0xDB2) & 0x10) : null,
    restrito: slot[4] !== undefined ? !!(dv.getUint8(slot[4] + 0xDC3) & 0x40) : null,
  };

  /* ---- setores 1..4: party ---- */
  const sb1 = remontar(buf, slot, 1, 4);
  const qtd = Math.min(6, sb1.bytes[0x034]);
  const party = [];
  for (let i = 0; i < qtd; i++) {
    const o = 0x038 + i * PASSO_PARTY;
    const sp = sb1.dv.getUint16(o + 32, true);
    if (!especieOk(sp)) continue;
    party.push({
      onde: "party", slot: i,
      sp,
      lv: sb1.bytes[o + 84],
      nat: sb1.dv.getUint32(o, true) % 25,
      iv: lerIvs(sb1.dv, o + 72),
      /* bit 31 da palavra de IVs = altAbility (gen 3) */
      altHab: (sb1.dv.getUint32(o + 72, true) >>> 31) & 1,
      hab: habReal(sp, (sb1.dv.getUint32(o + 72, true) >>> 31) & 1, core),
      ev: [...sb1.bytes.slice(o + 56, o + 62)],
      mv: [0, 1, 2, 3].map((k) => sb1.dv.getUint16(o + 44 + 2 * k, true)).filter(golpeOk),
      item: sb1.dv.getUint16(o + 34, true),
      nvCaptura: null,
      local: null,
    });
  }

  /* ---- setores 5..13: caixas ---- */
  const pc = remontar(buf, slot, 5, 13);
  const caixas = [];
  for (let i = 0; i < SLOTS_PC; i++) {
    const o = 4 + i * PASSO_BOX;
    /* `hasSpecies` (bit 0x02 do byte de flags) é o que o jogo usa para saber se
     * a vaga está ocupada. Checar só PID/espécie deixava passar lixo: depois dos
     * 420 slots vem a área de nomes e papéis de parede das caixas, que decodifica
     * como um Caterpie e um Girafarig IDÊNTICOS nos três saves — foi esse detalhe
     * (lixo repetido entre saves diferentes) que mostrou que não era caixa. */
    if (!(pc.bytes[o + 19] & 0x02)) continue;
    const sp = pc.dv.getUint16(o + 28, true);
    if (!sp || !especieOk(sp)) continue;
    const origens = pc.dv.getUint16(o + 52, true);
    caixas.push({
      onde: "caixa", slot: i, caixa: Math.floor(i / 30) + 1,
      sp,
      /* o boxmon guarda exp; o nível vem da taxa de crescimento da ROM */
      lv: nivelDeExp(sp, pc.dv.getUint32(o + 32, true)),
      exp: pc.dv.getUint32(o + 32, true),
      nat: pc.dv.getUint32(o, true) % 25,
      iv: lerIvs(pc.dv, o + 54),
      altHab: (pc.dv.getUint32(o + 54, true) >>> 31) & 1,
      hab: habReal(sp, (pc.dv.getUint32(o + 54, true) >>> 31) & 1, core),
      ev: [0, 0, 0, 0, 0, 0],         // Minimal Grinding Mode: EV desativado
      mv: [],                         // ver GAP CONHECIDO no topo do arquivo
      item: pc.dv.getUint16(o + 30, true),
      nvCaptura: origens & 0x7F,
      local: pc.bytes[o + 51],
    });
  }

  return { nome, tid, modos, party, caixas, todos: [...party, ...caixas],
           mochila: lerMochila(u8, dv, slot, core) };
}


/* ---------------- mochila ----------------
 * O CFRU guarda a BOLSA EXPANDIDA fora dos dois slots normais: no setor 30 do
 * arquivo (0x1E000), em pockets de pares (u16 item, u16 quantidade), SEM a
 * cifra do FireRed (a chave em SaveBlock2+0xF20 vale 0 neste save). Achado
 * varrendo o arquivo atrás de corridas de ids de TM (289..445):
 *   +0x1E1F0 itens-chave · +0x1E324 bolas · +0x1E3E4 TMs/HMs · +0x1E5E8 berries
 * A pocket de ITENS comuns (0x1E000) estava vazia neste save; o que ele tem de
 * item de segurar está no PC DE ITENS, dentro do slot ativo. Como a posição do
 * PC depende da rotação dos setores, ele é achado por varredura (corrida de
 * >= 6 pares válidos), não por deslocamento fixo. */
const BOLSA = 0x1E000;
function lerPocket(dv, ini, fim, core) {
  const out = [];
  for (let o = ini; o + 3 < fim; o += 4) {
    const id = dv.getUint16(o, true), q = dv.getUint16(o + 2, true);
    if (id === 0) continue;
    if (!core.items[id] || q < 1 || q > 999) break;
    out.push([id, q]);
  }
  return out;
}
function lerMochila(u8, dv, slot, core) {
  const tms = new Set(), itens = new Map();
  const soma = (lista) => { for (const [id, q] of lista) itens.set(id, (itens.get(id) || 0) + q); };
  if (u8.length >= BOLSA + 0x800) {
    soma(lerPocket(dv, BOLSA, BOLSA + 0x1F0, core));
    soma(lerPocket(dv, BOLSA + 0x5E8, BOLSA + 0x800, core));        // berries
    for (const [id] of lerPocket(dv, BOLSA + 0x3E4, BOLSA + 0x5E8, core)) {
      const m = /^TM(\d+)$/.exec(core.items[id] || "");
      if (m) tms.add(+m[1]);
    }
  }
  const offs = Object.values(slot);
  const inicio = Math.min(...offs), fim = Math.max(...offs) + SETOR;
  let ini = null, n = 0;
  for (let o = inicio; o + 3 < fim; o += 4) {
    const id = dv.getUint16(o, true), q = dv.getUint16(o + 2, true);
    const ok = id > 0 && !!core.items[id] && q >= 1 && q <= 999;
    if (ok) { if (ini === null) ini = o; n++; }
    else { if (n >= 6) soma(lerPocket(dv, ini, o, core)); ini = null; n = 0; }
  }
  return { tms, itens };
}

module.exports = { lerSave, lerMochila, habReal, nivelDeExp, expDeNivel, PASSO_BOX, PASSO_PARTY, SLOTS_PC };
