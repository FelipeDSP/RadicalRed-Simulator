/* ponte.test.js — o protocolo de ARQUIVO do mGBA preserva a decisão?
 *
 * O `conselho.test.js` prova a reconstrução passando objetos JS. Este prova o
 * caminho inteiro: serializa no formato exato que o Lua escreve, com IDs
 * numéricos de habilidade e item, estágios na convenção da ROM (6 = neutro) e
 * só os Pokémon que já PISARAM no campo — o resto o servidor completa.
 *
 * Foi assim que apareceu o buraco: sem turno, poções e a bandeira de entrada, a
 * ponte devolvia Rock Slide onde o simulador trocava de Pokémon.
 *
 *     node js/ponte.test.js [n_batalhas]
 */
const path = require("path");
const { carregar, acharChefe, SAVE_PADRAO } = require("./dados.js");
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { Ambiente } = require("./env.js");
const { Rede } = require("./rede.js");
const { montarResposta } = require("./servidor-mgba.js");

const N = +(process.argv[2] || 25);
const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, "Surge");
const time = comoEsta(lerSave(SAVE_PADRAO, core), dados);
const rede = Rede.carregar(path.join(__dirname, "../rede-surge-92.json"));

const idHab = (n) => { if (!n) return 0; const e = Object.entries(core.abilities).find(([, v]) => v === n); return e ? +e[0] : 0; };
const idItem = (n) => { if (!n) return 0; const e = Object.entries(core.items).find(([, v]) => v === n); return e ? +e[0] : 0; };
const st6 = (m) => ["0", m.estagios.atk + 6, m.estagios.def + 6, m.estagios.spe + 6,
                    m.estagios.spa + 6, m.estagios.spd + 6, "6", "6"].join(".");
const cod = (m) => [m.sp, m.nivel, m.st.atk, m.st.def, m.st.spe, m.st.spa, m.st.spd,
  m.golpes.filter(Boolean).map((g) => g.id).join("."),
  m.golpes.filter(Boolean).map((g) => g.pp).join("."),
  idHab(m.hab), m.tipos[0], m.tipos[1] != null ? m.tipos[1] : m.tipos[0], st6(m),
  m.hp, m.maxhp, idItem(m.item), m.status || "", m.substituto > 0 ? 1 : 0, m.cooldownTroca || 0, m.itemConsumido ? 1 : 0].join("|");

let n = 0, iguais = 0;
const difs = [];
for (let b = 1; b <= N; b++) {
  const env = new Ambiente(dados, { chefeId: chefe.id, cfgTime: time, dificuldade: 1 });
  env.reset(b * 7717);
  let guarda = 0;
  while (!env.fim && ++guarda < 400) {
    const o = env.observar();
    const esperada = rede.melhorAcao(o.obs, o.mask);
    const p = env.pendente;
    const entrada = p && p.tipo === "entrada";

    /* só quem o Lua teria visto: já esteve em campo (ativo, ferido ou caído) */
    const viu = (lista, ativo) => lista.filter((m) => m === ativo || m.hp < m.maxhp || !m.vivo());
    const texto = [
      String(b * 1000 + guarda),
      "MEU " + viu(env.meu, env.aEu).map(cod).join("@"),
      "IA " + viu(env.ia, env.aIa).map(cod).join("@"),
      `ATIVO ${env.aEu ? env.aEu.sp : 0} ${env.aIa ? env.aIa.sp : 0}`,
      `TURNO ${env.turnoAtual}`,
      `POCOES ${env.B.pocao ? env.B.pocao.n : 0}`,
      `ENTRADA ${entrada ? 1 : 0}`,
      "FIM",
    ].join("\n");

    const r = montarResposta(texto);
    n++;
    if (r.r.acao === esperada) iguais++;
    else if (difs.length < 8) {
      difs.push({ b, t: env.turnoAtual, esperada, obtida: r.r.acao, nome: r.r.nome, entrada });
    }
    env.step(esperada);
  }
}

console.log(`${N} batalhas · ${n} decisões pelo protocolo de arquivo`);
console.log(`mesma ação: ${iguais}/${n} (${(100 * iguais / Math.max(1, n)).toFixed(2)}%)`);
for (const d of difs) {
  console.log(`  batalha ${d.b} turno ${d.t}${d.entrada ? " [entrada]" : ""}: `
    + `ambiente ${d.esperada}, ponte ${d.obtida} (${d.nome})`);
}
const ok = iguais === n;
console.log(ok ? "\nOK — o protocolo preserva a decisão." : "\nDIVERGÊNCIA no protocolo.");
process.exit(ok ? 0 : 1);
