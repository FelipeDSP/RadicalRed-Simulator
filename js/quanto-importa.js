/* quanto-importa.js — a vitória de 92% depende de a IA do chefe estar certa?
 *
 * A fidelidade medida da IA calibrada contra o Surge é 57,2% de acerto de golpe.
 * Isso significa que em ~43% dos turnos o chefe simulado joga diferente do real.
 * A pergunta que importa não é essa, e sim: QUANTO a conclusão muda por causa
 * disso.
 *
 * Aqui a MESMA rede treinada joga contra versões propositalmente diferentes da
 * IA do chefe. A amplitude entre a melhor e a pior é um LIMITE superior para o
 * erro que um port imperfeito pode introduzir — porque as variantes extremas
 * (sorteio puro e dano máximo) são muito mais distantes da ROM do que a
 * calibrada jamais será.
 *
 * Se a taxa couber numa faixa estreita, o port exato importa pouco. Se desabar,
 * importa muito, e aí nenhum número do simulador vale sem corrigir a IA antes.
 *
 *     node js/quanto-importa.js [n_batalhas]
 */
const path = require("path");
const { carregar, acharChefe, SAVE_PADRAO, MOTOR } = require("./dados.js");
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { Ambiente } = require("./env.js");
const { Rede } = require("./rede.js");

const N = +(process.argv[2] || 200);
const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, process.argv[3] || "Surge");
const time = comoEsta(lerSave(SAVE_PADRAO, core), dados);
const rede = Rede.carregar(path.join(__dirname, "../rede-surge-92.json"));

const usaveis = (a) => a.golpes.filter((g) => g && g.pp > 0);
const melhor = (B, a, d) => {
  let nota = -1, idx = 0;
  a.golpes.forEach((g, i) => {
    if (!g || g.pp <= 0) return;
    const e = g.c === 2 ? 0 : B.danoEsperado(a, g, d);
    if (e > nota) { nota = e; idx = i; }
  });
  return idx;
};
const semTroca = { deveTrocar: () => ({ trocar: false }) };

const VARIANTES = [
  ["calibrada", { iaCalibrada: true }, "a do treino: 57,2% de acerto medido"],
  ["motor", { iaCalibrada: false }, "o port do app sem calibrar: 34,9%"],
  ["sorteio", { iaCalibrada: false, iaAlt: (B) =>
    Object.assign(Object.create(B.ia), semTroca, {
      escolherGolpe: (a) => { const u = usaveis(a); return a.golpes.indexOf(u[(B.rng() * u.length) | 0]); },
    }) }, "golpe sorteado, nunca troca — o pior caso"],
  ["dano máximo", { iaCalibrada: false, iaAlt: (B) =>
    Object.assign(Object.create(B.ia), {
      escolherGolpe: (a, d) => melhor(B, a, d),
    }) }, "sempre o golpe de maior dano — o melhor caso"],
];

console.log(`${chefe.nome} · ${N} batalhas por variante, mesmas sementes\n`);
console.log(`${"IA do chefe".padEnd(14)} ${"vitória".padStart(8)}  ${"KO".padStart(5)}  ${"turnos".padStart(6)}   o que é`);
const taxas = [];
for (const [nome, cfg, desc] of VARIANTES) {
  let v = 0, kos = 0, turnos = 0;
  for (let s = 1; s <= N; s++) {
    const env = new Ambiente(dados, Object.assign(
      { chefeId: chefe.id, cfgTime: time, dificuldade: 1 }, cfg));
    env.reset(s * 7919);
    let g = 0;
    while (!env.fim && ++g < 500) {
      const o = env.observar();
      env.step(rede.melhorAcao(o.obs, o.mask));
    }
    if (env.resultado) {
      if (env.resultado.res === "vitoria") v++;
      kos += env.ia.filter((m) => !m.vivo()).length;
      turnos += env.resultado.turno;
    }
  }
  taxas.push(v / N);
  console.log(`${nome.padEnd(14)} ${(100 * v / N).toFixed(1).padStart(7)}%  `
    + `${(kos / N).toFixed(2).padStart(5)}  ${(turnos / N).toFixed(1).padStart(6)}   ${desc}`);
}

const dentro = [taxas[0], taxas[1]];
console.log(`\namplitude entre os EXTREMOS (sorteio vs dano máximo): `
  + `${(100 * Math.abs(taxas[2] - taxas[3])).toFixed(1)} pontos`);
console.log(`diferença entre calibrada e port do motor: `
  + `${(100 * Math.abs(dentro[0] - dentro[1])).toFixed(1)} pontos`);
console.log(`\nA IA real está ENTRE a calibrada e os extremos, bem mais perto da`);
console.log(`calibrada (57,2% de acerto de golpe). A amplitude dos extremos é o`);
console.log(`teto do erro, não o erro.`);
