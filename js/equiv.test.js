/* equiv.test.js — prova que o ambiente de RL joga a MESMA luta que o motor.
 *
 * O `env.js` espelha o laço de turno do `Batalha.rodar()`. Espelho desencontra
 * em silêncio: o `batalha.js` muda, o arena continua rodando, e os números saem
 * errados sem nenhum erro aparecer. Este teste fecha essa porta.
 *
 * Para N sementes, roda a mesma luta pelos dois caminhos com a MESMA política
 * (a do otimizador) e exige: mesmo resultado, mesmo turno final e log idêntico
 * linha por linha. Log idêntico é um teste forte — cobre cada sorteio de crit,
 * errada, secundário e desempate de velocidade, na mesma ordem.
 *
 *   node js/equiv.test.js [semente_inicial] [quantas]
 */
const path = require("path");
const { carregar, acharChefe, MOTOR, SAVE_PADRAO } = require("./dados.js");
const { Batalha, Mon } = require(path.join(MOTOR, "batalha.js"));
const { Campo, campoDoChefe } = require(path.join(MOTOR, "campo.js"));
const { Otimizador } = require(path.join(MOTOR, "otimizador.js"));
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { criarRng } = require("./rng.js");
const { Ambiente } = require("./env.js");

const SAVE = process.argv[4] ? path.resolve(process.argv[4]) : SAVE_PADRAO;
const CHEFE = process.argv[5] || "Surge";

/* a mesma política de entrada que o otimizador instala no `avaliar` */
function politicaCompleta() {
  const pol = Otimizador.politica;
  pol.entrada = (vivos, foe, ctx) => {
    const seg = vivos.filter((b) => ctx.maiorDano(foe, b) < b.hp);
    return (seg.length ? seg : vivos).sort((a, b) => ctx.maiorDanoEsp(b, foe) - ctx.maiorDanoEsp(a, foe))[0];
  };
  return pol;
}

/** caminho A: o motor, fechado, como o app usa hoje */
function viaMotor(dados, cfgTime, chefe, semente, pocoes) {
  const B = new Batalha(dados.core, {
    campo: campoDoChefe(chefe) || new Campo({}),
    rng: criarRng(semente),
    duplas: false,
    pocao: pocoes === null ? null : { n: pocoes, cura: 20, nome: "Poção" },
    verbose: true,
  });
  const meu = cfgTime.map((c) => new Mon(B.C, c));
  const ia = dados.otim.timeChefe(chefe.id, B, "hc", chefe.capJog);
  const r = B.rodar(meu, ia, politicaCompleta(), 0x7, 200);
  return { res: r.res, turno: r.turno, log: r.log.slice() };
}

/** caminho B: o ambiente de RL, dirigido pela mesma política */
function viaAmbiente(dados, cfgTime, chefe, semente, pocoes) {
  const env = new Ambiente(dados, {
    chefeId: chefe.id, cfgTime, dificuldade: 1, pocoes, maxT: 200,
    /* desligado de propósito: o teste prova fidelidade ao `batalha.js`, e a
     * troca forçada é uma divergência que eu introduzi de propósito por cima
     * dele. Com ela ligada o teste falharia por acerto, não por erro. */
    trocaForcada: false,
    /* idem: o recuo que falta no motor é correção minha, não espelhamento */
    recuoFaltante: false,
    iaCalibrada: false,
    /* Mega é correção minha por cima do motor, não espelhamento */
    mega: false,
    terreno: false,
    freezeDry: false,
    /* idem: Sharpness é correção medida por cima do motor, não espelhamento */
    sharpness: false,
    /* idem: Sturdy e a pinça são correções medidas, não espelhamento */
    sturdy: false,
    pinca: false,
    mascara: false,
    punkRock: false,
    berries: false,
    golpesDef: false,
    sementes: false,
    troca: false,
    frostbite: false,
    hiddenPower: false,
    /* 0x7 explícito: o lado do motor chama rodar(..., 0x7), então o espelho tem
       de usar a mesma flag para o teste medir espelhamento e não configuração. */
    flagsIA: 0x7,
  });
  env.reset(semente);
  const pol = politicaCompleta();
  let guarda = 0;
  while (!env.fim) {
    if (++guarda > 5000) throw new Error("laço preso no ambiente");
    const p = env.pendente;
    let acao;
    if (p.tipo === "entrada") acao = { alvo: pol.entrada(p.vivos, p.aIa, p.ctx, env.B) };
    else acao = pol(p.aEu, p.aIa, p.bancoEu, p.ctx, env.B);
    env.step(acao);
  }
  return { res: env.resultado.res, turno: env.resultado.turno, log: env.B.log.slice() };
}

/* ---------------- execução ---------------- */

const de = Number(process.argv[2] || 1);
const quantas = Number(process.argv[3] || 60);

const dados = carregar();
const chefe = acharChefe(dados.chefes, CHEFE);
if (!chefe) { console.error("chefe não encontrado: " + CHEFE); process.exit(1); }
const save = lerSave(SAVE, dados.core);
const cfgTime = comoEsta(save, dados);

console.log(`chefe: ${chefe.nome} (id ${chefe.id}, cap ${chefe.capJog}, `
  + `duplas=${chefe.duplas}, clima=${chefe.clima || "—"})`);
console.log(`time:  ${cfgTime.map((c) => dados.core.species[c.sp].k + " nv" + c.lv).join(", ")}`);
console.log(`rodando ${quantas} sementes (${de}..${de + quantas - 1})\n`);

let ok = 0, falhas = 0;
const placar = { vitoria: 0, derrota: 0, empate: 0 };

for (let s = de; s < de + quantas; s++) {
  const A = viaMotor(dados, cfgTime, chefe, s, 10);
  const B = viaAmbiente(dados, cfgTime, chefe, s, 10);
  placar[A.res] = (placar[A.res] || 0) + 1;

  const problemas = [];
  if (A.res !== B.res) problemas.push(`resultado: motor=${A.res} ambiente=${B.res}`);
  if (A.turno !== B.turno) problemas.push(`turno: motor=${A.turno} ambiente=${B.turno}`);
  if (A.log.length !== B.log.length) problemas.push(`tamanho do log: ${A.log.length} vs ${B.log.length}`);
  const n = Math.min(A.log.length, B.log.length);
  for (let i = 0; i < n; i++) {
    if (A.log[i] !== B.log[i]) {
      problemas.push(`log divergiu na linha ${i}:\n      motor:    ${A.log[i]}\n      ambiente: ${B.log[i]}`);
      break;
    }
  }

  if (problemas.length) {
    falhas++;
    console.log(`FALHOU semente ${s}`);
    for (const p of problemas) console.log("   " + p);
    if (falhas >= 3) { console.log("\n(parando depois de 3 falhas)"); break; }
  } else ok++;
}

console.log(`\n${ok} idênticas, ${falhas} divergentes`);
console.log(`resultados do motor: ${JSON.stringify(placar)}`);
if (falhas) {
  console.log("\nO espelho do laço em env.js:_laco desencontrou do Batalha.rodar.");
  process.exit(1);
}
console.log("OK — o ambiente reproduz o motor turno a turno.");
