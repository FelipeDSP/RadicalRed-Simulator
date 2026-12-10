/* bench.js — vazão do ambiente. Decide se vale paralelizar em worker_threads.
 *   node js/bench.js [segundos] [dificuldade]
 */
const path = require("path");
const { carregar, acharChefe, SAVE_PADRAO } = require("./dados.js");
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { Ambiente, N_ACOES } = require("./env.js");

const segs = Number(process.argv[2] || 5);
const dif = Number(process.argv[3] || 1);

const dados = carregar();
const chefe = acharChefe(dados.chefes, "Brock");
const save = lerSave(SAVE_PADRAO, dados.core);
const cfgTime = comoEsta(save, dados);

const env = new Ambiente(dados, { chefeId: chefe.id, cfgTime, dificuldade: dif, pocoes: 10 });
let o = env.reset(1);
console.log("tamanho da observação:", o.obs.length, "| ações:", N_ACOES);
console.log("time do chefe:", env.ia.map((m) => `${m.nome} nv${m.nivel}${m.item ? " @" + m.item : ""}`).join(", "));

/* política aleatória respeitando a máscara: só mede o motor, não a qualidade */
let passos = 0, episodios = 0, vitorias = 0, semente = 1;
const t0 = Date.now();
while (Date.now() - t0 < segs * 1000) {
  const legais = [];
  for (let i = 0; i < N_ACOES; i++) if (o.mask[i]) legais.push(i);
  const a = legais.length ? legais[(Math.random() * legais.length) | 0] : 0;
  const r = env.step(a);
  passos++;
  if (r.fim) {
    episodios++;
    if (r.info.res === "vitoria") vitorias++;
    o = env.reset(++semente);
  } else o = r;
}
const dt = (Date.now() - t0) / 1000;
console.log(`\n${passos} passos em ${dt.toFixed(1)}s = ${Math.round(passos / dt)} passos/s`);
console.log(`${episodios} episódios = ${Math.round(episodios / dt)} batalhas/s`
  + ` (${(passos / Math.max(1, episodios)).toFixed(1)} passos por batalha)`);
console.log(`vitórias da política ALEATÓRIA: ${vitorias}/${episodios}`
  + ` (${(100 * vitorias / Math.max(1, episodios)).toFixed(2)}%)`);
console.log(`\nprojeção: 1 milhão de passos em ${(1e6 / (passos / dt) / 60).toFixed(1)} min num núcleo só`);
