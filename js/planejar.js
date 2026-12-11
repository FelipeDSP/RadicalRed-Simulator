/* planejar.js — a jogada por BUSCA, não por rede.
 *
 * Com a IA da Erika fiel (troca 144/144 na ROM, golpes 63,6% das notas), o
 * adversário é uma função conhecida. Então a pergunta "o que eu faço agora?"
 * vira busca: para cada ação legal, abro K continuações a partir do estado
 * atual com sementes diferentes (rolagem de dano, crítico, empates da IA),
 * sigo com uma política de continuação até o fim e meço quantas vencem. A ação
 * com mais vitórias é a jogada. Nada é aprendido — e por isso nada é aprendido
 * ERRADO: o planejador só é tão bom quanto o simulador, e o simulador agora é
 * medido contra o jogo.
 *
 * A continuação é a rede treinada quando existe (ela joga razoável e é rápida),
 * senão a heurística. O `env.retomar(estado, semente)` é a peça que abre a
 * ramificação: reconstrói a luta do estado cru e segue dali — o mesmo formato
 * que a ponte com o mGBA manda, então o planejador serve ao jogo real sem mudar
 * nada.
 *
 *   node js/planejar.js [lutas=10] [amostras=24] [chefe=Erika] [time=time-erika.json] [rede=rede-erika.json]
 *   PLANO=1  imprime a linha de jogadas de cada luta
 *
 * Saída: taxa de vitória do planejador nas N lutas (sementes 1..N), ao lado da
 * taxa da rede sozinha nas MESMAS sementes.
 */
const fs = require("fs");
const path = require("path");
const { carregar, acharChefe } = require("./dados.js");
const { Ambiente, N_ACOES } = require("./env.js");
const { Rede } = require("./rede.js");

/* valor de uma continuação: 1 vitória, 0 derrota, e um desempate pelo HP */
function valorFinal(env) {
  const r = env.resultado;
  const hpIa = env.ia.reduce((t, m) => t + (m ? m.hp / m.maxhp : 0), 0);
  const hpEu = env.meu.reduce((t, m) => t + (m ? m.hp / m.maxhp : 0), 0);
  const desempate = (hpEu - hpIa) / 12;                 // ±0,5 no máximo
  if (r && r.res === "vitoria") return 1 + desempate;
  if (r && r.res === "derrota") return 0 + desempate;
  return 0.5 + desempate;
}

class Planejador {
  /**
   * @param dados    carregar()
   * @param chefe    entrada do índice de chefes
   * @param cfgTime  as 6 configs de Mon (o par da rede)
   * @param rede     instância de js/rede.js, ou null (continuação heurística)
   * @param k        amostras por ação
   */
  constructor(dados, chefe, cfgTime, rede, k = 24) {
    this.k = k; this.rede = rede;
    this.ramo = new Ambiente(dados, { chefeId: chefe.id, cfgTime, dificuldade: 1, pocoes: 10 });
    this.passos = 0;
  }
  /* política de continuação: a rede (argmax) ou, sem rede, a primeira ação legal (golpe 1) */
  continuar(env) {
    const { obs, mask } = env.observar();
    if (this.rede) return this.rede.melhorAcao(obs, mask);
    for (let a = 0; a < N_ACOES; a++) if (mask[a]) return a;
    return 0;
  }
  /** escolhe a ação pelo Monte Carlo a partir do estado cru (formato da ponte) */
  decidir(estado, mask, k = this.k) {
    const ramo = this.ramo;
    const legais = []; for (let a = 0; a < N_ACOES; a++) if (mask[a]) legais.push(a);
    if (legais.length === 1) return { acao: legais[0], valores: { [legais[0]]: null } };
    const valores = {};
    for (const a of legais) {
      let soma = 0;
      for (let s = 1; s <= k; s++) {
        ramo.retomar(estado, 7919 * s + 13 * a);
        if (ramo.fim) { soma += valorFinal(ramo); continue; }
        ramo.step(a); this.passos++;
        let guarda = 0;
        while (!ramo.fim && ++guarda < 300) { ramo.step(this.continuar(ramo)); this.passos++; }
        soma += valorFinal(ramo);
      }
      valores[a] = soma / k;
    }
    let melhor = legais[0];
    for (const a of legais) if (valores[a] > valores[melhor]) melhor = a;
    return { acao: melhor, valores };
  }
}

module.exports = { Planejador, valorFinal };
if (require.main !== module) return;

const LUTAS = +(process.argv[2] || 10);
const K = +(process.argv[3] || 24);
const CHEFE = process.argv[4] || "Erika";
const TIME = path.resolve(process.argv[5] || path.join(__dirname, "../time-erika.json"));
const REDE = process.argv[6] ? path.resolve(process.argv[6]) : path.join(__dirname, "../rede-erika.json");
const NIVEL = +(process.env.NIVEL || 44);

const dados = carregar();
const chefe = acharChefe(dados.chefes, CHEFE);
if (!chefe) { console.error("chefe não encontrado: " + CHEFE); process.exit(1); }
const cfgTime = JSON.parse(fs.readFileSync(TIME, "utf8")).map((c) => Object.assign({}, c, { lv: c.lv || NIVEL }));
const rede = fs.existsSync(REDE) ? Rede.carregar(REDE) : null;
const novoEnv = () => new Ambiente(dados, { chefeId: chefe.id, cfgTime, dificuldade: 1, pocoes: 10 });
const planejador = new Planejador(dados, chefe, cfgTime, rede, K);
const continuar = (env) => planejador.continuar(env);
const planejar = (estado, mask) => planejador.decidir(estado, mask);

function nomeAcao(env, a) {
  if (a === 10) return "Poção";
  if (a >= 4) { const m = env.meu[a - 4]; return "→ " + (m ? m.nome : "slot " + (a - 3)); }
  const g = env.aEu && env.aEu.golpes[a];
  return g ? g.n : "golpe " + (a + 1);
}

function jogar(semente, comPlano) {
  const env = novoEnv();
  env.reset(semente);
  const linha = [];
  let guarda = 0;
  while (!env.fim && ++guarda < 300) {
    const { mask } = env.observar();
    let a;
    if (comPlano) {
      const r = planejar(env.estadoCru(), mask);
      a = r.acao;
      if (process.env.PLANO) {
        const vs = Object.entries(r.valores).map(([x, v]) => `${nomeAcao(env, +x)}=${v == null ? "só" : v.toFixed(2)}`).join(" ");
        linha.push(`T${env.turnoAtual} ${env.aEu.nome} ${Math.round(env.aEu.pct())}% vs ${env.aIa.nome} ${Math.round(env.aIa.pct())}%: ${nomeAcao(env, a)}   [${vs}]`);
      }
    } else a = continuar(env);
    env.step(a);
  }
  return { res: env.resultado ? env.resultado.res : "empate", turno: env.turnoAtual, linha };
}

console.log(`${CHEFE} · time ${path.basename(TIME)} · continuação: ${rede ? path.basename(REDE) : "heurística"} · K=${K} amostras por ação\n`);
let vPlano = 0, vRede = 0;
const t0 = Date.now();
for (let s = 1; s <= LUTAS; s++) {
  const r1 = jogar(s, false);
  const t1 = Date.now();
  const r2 = jogar(s, true);
  const dt = ((Date.now() - t1) / 1000).toFixed(0);
  vRede += r1.res === "vitoria"; vPlano += r2.res === "vitoria";
  console.log(`luta ${String(s).padStart(2)}: rede ${r1.res.padEnd(8)} T${String(r1.turno).padStart(2)} · planejador ${r2.res.padEnd(8)} T${String(r2.turno).padStart(2)}  (${dt}s)`);
  if (process.env.PLANO) for (const l of r2.linha) console.log("    " + l);
}
console.log(`\nrede sozinha ${vRede}/${LUTAS} · planejador ${vPlano}/${LUTAS} · ${((Date.now() - t0) / 1000).toFixed(0)}s · ${planejador.passos} passos de rollout`);
