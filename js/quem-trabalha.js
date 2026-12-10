/* quem-trabalha.js — quanto cada Pokémon do build REALMENTE faz.
 *
 * A seleção da população olha só o resultado do time inteiro: build que ganha é
 * copiado, e a mutação depois sorteia UMA alteração. Nada pergunta qual dos seis
 * fez por merecer. A consequência é que um Pokémon inútil pode pegar carona
 * indefinidamente num time vencedor, e um bom pode sumir porque calhou de estar
 * num build que falhou por outro motivo.
 *
 * Aqui a pergunta é respondida direto: joga N batalhas com a rede e o build
 * dela, e conta por Pokémon — quantas vezes entrou em campo, quanto dano causou,
 * quantos nocautes fez, quantas vezes caiu, quantos turnos ficou em campo.
 *
 * É descrição, não causa: um Pokémon pode ser essencial justamente por absorver
 * golpe sem dar dano nenhum. Por isso "turnos em campo" e "caiu" aparecem ao
 * lado do dano — um que entra muito, não machuca e não morre está trabalhando
 * de muro.
 *
 *     node js/quem-trabalha.js <rede.json> [time.json] [n]
 */
const fs = require("fs");
const path = require("path");
const { carregar, acharChefe, SAVE_PADRAO } = require("./dados.js");
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { Ambiente } = require("./env.js");
const { Rede } = require("./rede.js");

const REDE = path.resolve(process.argv[2] || "rede-surge-92.json");
const TIME = process.argv[3] && process.argv[3] !== "-" ? path.resolve(process.argv[3]) : null;
const N = +(process.argv[4] || 150);

const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, process.env.RR_CHEFE || "Surge");
const time = TIME ? JSON.parse(fs.readFileSync(TIME, "utf-8"))
                  : comoEsta(lerSave(SAVE_PADRAO, core), dados);
const rede = Rede.carregar(REDE);

const est = time.map((c) => ({
  nome: (core.species[c.sp] && (core.species[c.sp].k || core.species[c.sp].n)) || `?${c.sp}`,
  entrou: 0, turnos: 0, dano: 0, kos: 0, caiu: 0, sobrou: 0,
}));

let vit = 0;
for (let s = 1; s <= N; s++) {
  const env = new Ambiente(dados, { chefeId: chefe.id, cfgTime: time, dificuldade: 1 });
  env.reset(s * 7919);
  let anterior = null;
  const hpIa = env.ia.map((m) => m.hp);
  let g = 0;
  while (!env.fim && ++g < 500) {
    const ativo = env.meu.indexOf(env.aEu);
    if (ativo >= 0) {
      if (ativo !== anterior) { est[ativo].entrou++; anterior = ativo; }
      est[ativo].turnos++;
    }
    const antes = env.ia.map((m) => m.hp);
    const o = env.observar();
    env.step(rede.melhorAcao(o.obs, o.mask));
    /* o dano que SAIU enquanto este estava em campo é creditado a ele. Não é
       perfeito (veneno e areia também tiram), mas é o que separa quem machuca
       de quem só ocupa espaço. */
    if (ativo >= 0) {
      for (let k = 0; k < env.ia.length; k++) {
        const d = antes[k] - env.ia[k].hp;
        if (d > 0) est[ativo].dano += d;
        if (antes[k] > 0 && env.ia[k].hp <= 0) est[ativo].kos++;
      }
    }
  }
  if (env.resultado && env.resultado.res === "vitoria") vit++;
  env.meu.forEach((m, i) => { if (!m.vivo()) est[i].caiu++; else est[i].sobrou++; });
}

console.log(`${path.basename(REDE)} · ${TIME ? path.basename(TIME) : "sua party"} · `
  + `${N} batalhas na dificuldade cheia · vitória ${(100 * vit / N).toFixed(1)}%\n`);
const danoTot = est.reduce((a, b) => a + b.dano, 0) || 1;
console.log(`${"Pokémon".padEnd(22)} ${"entrou".padStart(7)} ${"turnos".padStart(7)} `
  + `${"dano".padStart(8)} ${"% dano".padStart(7)} ${"KOs".padStart(6)} ${"caiu".padStart(6)}`);
for (const e of [...est].sort((a, b) => b.dano - a.dano)) {
  console.log(`${e.nome.padEnd(22)} ${(e.entrou / N).toFixed(2).padStart(7)} `
    + `${(e.turnos / N).toFixed(1).padStart(7)} ${(e.dano / N).toFixed(0).padStart(8)} `
    + `${(100 * e.dano / danoTot).toFixed(1).padStart(6)}% ${(e.kos / N).toFixed(2).padStart(6)} `
    + `${(100 * e.caiu / N).toFixed(0).padStart(5)}%`);
}
console.log("\npor batalha: entrou = vezes que pisou em campo · caiu = % das batalhas em que morreu");
