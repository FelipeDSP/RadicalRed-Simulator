/* diff-save.js — o que mudou entre dois saves, campo a campo.
 *
 * Serve para achar ONDE o jogo guarda alguma coisa, quando procurar no código
 * sai caro. Troque UMA coisa dentro do jogo, salve, e compare: o byte que mudou
 * é o byte que guarda aquilo. Não há palpite envolvido.
 *
 * O caso que motivou: a habilidade OCULTA. Na gen 3 só existe um bit
 * (`altAbility`, o bit 31 da palavra de IVs), que escolhe entre ability1 e
 * ability2. O Radical Red tem uma terceira — está em `gBaseStats +26`, achada
 * pela assinatura do dado — mas a bandeira que diz "este usa a oculta" não está
 * no PID (forcei o bit 0 e nada mudou no jogo) nem em `+42..43` (constante
 * 0x000e nos seis). Procurar no código deu 38 candidatos e o primeiro era
 * coincidência de deslocamento.
 *
 * Com um Pokémon que TENHA a oculta, isto acha em um comando.
 *
 *     node js/diff-save.js antes.sav depois.sav
 */
const fs = require("fs");
const path = require("path");
const { carregar } = require("./dados.js");

const A = fs.readFileSync(path.resolve(process.argv[2]));
const B = fs.readFileSync(path.resolve(process.argv[3]));
const core = carregar().core;

const SIG = 0x08012025, SETOR = 0x1000;

function slotAtivo(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const slots = {};
  for (let i = 0; i < Math.floor(buf.length / SETOR); i++) {
    const o = i * SETOR;
    if (dv.getUint32(o + 0xFF8, true) !== SIG) continue;
    const id = dv.getUint16(o + 0xFF4, true);
    const cnt = dv.getUint32(o + 0xFFC, true);
    (slots[cnt] = slots[cnt] || {})[id] = o;
  }
  const c = Math.max(...Object.keys(slots).map(Number));
  return { dv, base: slots[c][1], cnt: c };
}

const a = slotAtivo(A), b = slotAtivo(B);
console.log(`antes:  slot com contador ${a.cnt}, party em 0x${a.base.toString(16)}`);
console.log(`depois: slot com contador ${b.cnt}, party em 0x${b.base.toString(16)}`);
if (a.base !== b.base) {
  console.log("\nAVISO: o jogo alternou de slot entre os dois saves. A comparação");
  console.log("byte a byte do arquivo inteiro vira ruído; aqui só a PARTY é comparada,");
  console.log("que é alinhada pelos dois lados.\n");
}

/* ---- comparação por CAMPO dentro da party, que é onde a resposta está ---- */
const CAMPOS = [
  ["PID", 0, 4], ["OT ID", 4, 4], ["apelido", 8, 10], ["idioma", 18, 1],
  ["flags", 19, 1], ["nome OT", 20, 7], ["marcas", 27, 1],
  ["espécie", 32, 2], ["item", 34, 2], ["exp", 36, 4],
  ["bônus PP", 40, 1], ["amizade", 41, 1], ["não usado (Growth)", 42, 2],
  ["golpes", 44, 8], ["PP", 52, 4], ["EVs", 56, 6], ["concurso", 62, 6],
  ["pokerus", 68, 1], ["local", 69, 1], ["origens", 70, 2],
  ["IVs+flags", 72, 4], ["fitas", 76, 4],
  ["status", 80, 4], ["nível", 84, 1], ["correio", 85, 1],
  ["HP atual", 86, 2], ["HP máx", 88, 2], ["stats", 90, 10],
];

const ler = (dv, o, n) => {
  let s = "";
  for (let i = 0; i < n; i++) s += dv.getUint8(o + i).toString(16).padStart(2, "0");
  return s;
};

let achou = 0;
for (let i = 0; i < 6; i++) {
  const oa = a.base + 0x038 + i * 100, ob = b.base + 0x038 + i * 100;
  const sp = a.dv.getUint16(oa + 32, true);
  const e = core.species[sp];
  const nome = (e && (e.k || e.n)) || `?${sp}`;
  const difs = [];
  for (const [rot, off, n] of CAMPOS) {
    const x = ler(a.dv, oa + off, n), y = ler(b.dv, ob + off, n);
    if (x !== y) difs.push({ rot, off, x, y, n });
  }
  if (!difs.length) continue;
  achou++;
  console.log(`slot ${i}: ${nome}`);
  for (const d of difs) {
    console.log(`   +${String(d.off).padStart(2)} ${d.rot.padEnd(20)} ${d.x}  ->  ${d.y}`);
    /* para campos de 1-4 bytes, mostra também quais BITS viraram */
    if (d.n <= 4) {
      const vx = parseInt(d.x.match(/../g).reverse().join(""), 16);
      const vy = parseInt(d.y.match(/../g).reverse().join(""), 16);
      const bits = [];
      for (let k = 0; k < d.n * 8; k++) {
        if (((vx >>> k) & 1) !== ((vy >>> k) & 1)) bits.push(`bit ${k}: ${(vx >>> k) & 1}->${(vy >>> k) & 1}`);
      }
      if (bits.length && bits.length <= 6) console.log(`      ${bits.join(" · ")}`);
    }
  }
  console.log("");
}
if (!achou) console.log("nenhuma diferença na party. O que mudou está fora dela.");
