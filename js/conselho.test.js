/* conselho.test.js — a observação reconstruída é a observação do treino?
 *
 * Joga batalhas no Ambiente com a rede treinada. A cada decisão, extrai um
 * ESTADO CRU (o que o mGBA conseguiria ler da RAM: espécie, nível, stats,
 * golpes, PP, HP, status, estágios, quem está ativo), joga esse estado no
 * Conselheiro e exige a MESMA ação que o ambiente original produziria.
 *
 * Por que isso é o teste certo: se a reconstrução esquecer um campo — um
 * estágio de ataque, um PP zerado, um status — a observação muda e a rede
 * decide outra coisa. Na batalha real isso apareceria como "a rede jogou mal",
 * e eu culparia a rede em vez da ponte.
 *
 *     node js/conselho.test.js [n_batalhas]
 */
const path = require("path");
const { carregar, acharChefe, SAVE_PADRAO } = require("./dados.js");
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { Ambiente } = require("./env.js");
const { Rede } = require("./rede.js");
const { Conselheiro } = require("./conselho.js");

const N = +(process.argv[2] || 30);
const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, "Surge");
const time = comoEsta(lerSave(SAVE_PADRAO, core), dados);
const rede = Rede.carregar(path.join(__dirname, "../rede-surge-92.json"));
const conselheiro = new Conselheiro(dados, "Surge", rede, { cfgTime: time });

/** o que o Lua conseguirá ler da RAM, e só isso */
const cru = (m) => !m ? null : ({
  sp: m.sp, lv: m.nivel,
  st: { atk: m.st.atk, def: m.st.def, spe: m.st.spe, spa: m.st.spa, spd: m.st.spd },
  mv: m.golpes.filter(Boolean).map((g) => g.id),
  pp: m.golpes.filter(Boolean).map((g) => g.pp),
  hab: m.hab, item: m.item, tipos: m.tipos,
  hp: m.hp, maxhp: m.maxhp, status: m.status,
  stages: { atk: m.estagios.atk, def: m.estagios.def, spa: m.estagios.spa,
            spd: m.estagios.spd, spe: m.estagios.spe },
  /* volateis: a primeira versão do teste não os atravessava e deu 99,58% —
     duas decisões em 475 mudavam. São poucos, mas a rede os lê. */
  substituto: m.substituto, semente: m.semente, protegido: m.protegido,
  carregando: m.carregando, cooldownTroca: m.cooldownTroca, itemConsumido: m.itemConsumido,
});

let decisoes = 0, iguais = 0;
const difs = [];
for (let b = 1; b <= N; b++) {
  const env = new Ambiente(dados, { chefeId: chefe.id, cfgTime: time, dificuldade: 1 });
  env.reset(b * 1013);
  let guarda = 0;
  while (!env.fim && ++guarda < 400) {
    const obs = env.observar();
    const esperada = rede.melhorAcao(obs.obs, obs.mask);

    const p = env.pendente;
    const r = conselheiro.decidir({
      meu: env.meu.map(cru), ia: env.ia.map(cru),
      ativoMeu: env.meu.indexOf(env.aEu), ativoIa: env.ia.indexOf(env.aIa),
      turno: env.turnoAtual,
      pocoes: env.B.pocao ? env.B.pocao.n : 0,
      entrada: p && p.tipo === "entrada",
    });

    decisoes++;
    if (r.acao === esperada) iguais++;
    else if (difs.length < 8) {
      difs.push({ b, turno: env.turnoAtual, esperada, obtida: r.acao,
                  nome: r.nome, entrada: p && p.tipo === "entrada" });
    }
    env.step(esperada);
  }
}

console.log(`${N} batalhas · ${decisoes} decisões comparadas`);
console.log(`mesma ação pela reconstrução: ${iguais}/${decisoes} `
  + `(${(100 * iguais / Math.max(1, decisoes)).toFixed(2)}%)`);
if (difs.length) {
  console.log("\nprimeiras divergências:");
  for (const d of difs) {
    console.log(`  batalha ${d.b} turno ${d.turno}${d.entrada ? " [entrada]" : ""}: `
      + `ambiente ${d.esperada}, reconstrução ${d.obtida} (${d.nome})`);
  }
}
const ok = iguais === decisoes;
console.log(ok ? "\nOK — a ponte não perde nada do estado."
                : "\nDIVERGÊNCIA — algum campo não está atravessando.");
process.exit(ok ? 0 : 1);
