/* conselho.js — dado o estado de uma batalha, o que a rede treinada faria.
 *
 * É a peça central da prova real: o mGBA lê o estado da RAM, isto reconstrói a
 * observação e a rede decide. A ação volta e o script aperta os botões.
 *
 * A DECISÃO DE PROJETO que importa aqui: a observação NÃO é reimplementada. São
 * 186 floats de features derivadas (dano esperado contra este alvo, efetividade,
 * quem aguenta quem), e cada uma depende do motor inteiro — tabela de tipos,
 * habilidades, itens, clima, terreno. Reimplementar isso em Lua ou aqui seria
 * escrever um segundo motor, que divergiria do primeiro em silêncio e envenenaria
 * a rede com entradas que ela nunca viu no treino.
 *
 * Em vez disso: monto um `Ambiente` de verdade e SOBRESCREVO o estado dele com o
 * que veio da RAM. A observação sai da mesma função que gerou as 16 milhões de
 * observações do treino — por construção, não por coincidência.
 *
 * O `conselho.test.js` fecha a porta: gera estados a partir do próprio simulador,
 * passa por esta reconstrução e exige a MESMA ação. Se a reconstrução perder um
 * campo, o teste acusa.
 */
const path = require("path");
const { carregar, acharChefe, MOTOR } = require("./dados.js");
const { Ambiente } = require("./env.js");
const { Mon } = require(path.join(MOTOR, "batalha.js"));

/** nomes de status como o motor usa, por bit da máscara `status1` da ROM */
const STATUS_ROM = [
  [0x07, "slp"], [0x08, "psn"], [0x10, "brn"], [0x20, "frz"],
  [0x40, "par"], [0x80, "tox"],
];

function statusDeRom(s1) {
  if (!s1) return null;
  if (s1 & 0x07) return "slp";
  for (const [bit, nome] of STATUS_ROM) {
    if (bit !== 0x07 && (s1 & bit)) return nome;
  }
  return null;
}

/**
 * Aplica um Pokémon do estado cru sobre um Mon do motor.
 * `cru` = { sp, lv, st:{atk,def,spe,spa,spd}, mv:[ids], pp:[4], hab, item,
 *           tipos:[t1,t2], hp, maxhp, status, stages:{atk,def,spa,spd,spe} }
 */
function aplicarEm(mon, cru, core) {
  mon.sp = cru.sp;
  mon.nivel = cru.lv;
  mon.st = { hp: cru.maxhp, ...cru.st };
  mon.maxhp = cru.maxhp;
  mon.hp = cru.hp;
  if (cru.tipos) mon.tipos = cru.tipos;
  if (cru.hab !== undefined) mon.hab = cru.hab;
  if (cru.item !== undefined) mon.item = cru.item;
  mon.status = cru.status || null;
  mon.estagios = Object.assign({ atk: 0, def: 0, spa: 0, spd: 0, spe: 0 }, cru.stages || {});
  /* Voláteis. Parecem detalhe e não são: sem eles a reconstrução batia em
     99,58% das decisões, e as duas que erravam eram escolha de golpe. A rede lê
     substituto, semente, protegido e carregando no vetor de cada Pokémon, e o
     cooldown de troca no vetor do time. */
  mon.substituto = cru.substituto || 0;
  mon.semente = !!cru.semente;
  mon.protegido = !!cru.protegido;
  mon.carregando = cru.carregando || null;
  mon.cooldownTroca = cru.cooldownTroca || 0;
  /* Unburden: o item já foi consumido (Grassy Seed da Hawlucha). A velocidade
     dobra, e a observação lê a velocidade — sem isto a reconstrução divergia
     (conselho.test 678/680) assim que a IA passou a trocar de verdade. */
  mon.itemConsumido = !!cru.itemConsumido;
  if (cru.mv) {
    mon.golpes = cru.mv.map((id, k) => {
      const m = core.moves[id];
      if (!m) return null;
      return { ...m, pp: cru.pp ? cru.pp[k] : m.pp, id };
    }).filter(Boolean);
  }
  return mon;
}

class Conselheiro {
  /**
   * @param {object} dados  carregar()
   * @param {string} chefe  nome do chefe
   * @param {object} rede   instância de js/rede.js
   */
  constructor(dados, chefe, rede, opts = {}) {
    this.dados = dados;
    this.core = dados.core;
    this.rede = rede;
    this.chefe = acharChefe(dados.chefes, chefe);
    if (!this.chefe) throw new Error(`chefe não encontrado: ${chefe}`);
    /* um Ambiente de verdade, com o campo e as correções do chefe certo. O time
       inicial não importa: ele é sobrescrito a cada decisão. */
    this.env = new Ambiente(dados, Object.assign({
      chefeId: this.chefe.id, cfgTime: opts.cfgTime || null, dificuldade: 1,
      pocoes: opts.pocoes != null ? opts.pocoes : 10,
    }, opts.cfgAmbiente || {}));
    this.env.reset(1);
    this.planejador = opts.planejador || null;
  }

  /**
   * @param {object} estado { meu:[cru...], ia:[cru...], ativoMeu, ativoIa,
   *                          turno, pocoes, entrada }
   * @returns {{acao:number, nome:string, prob:number, valor:number, mask:Uint8Array}}
   */
  decidir(estado) {
    const env = this.env, core = this.core;

    /* reconstrói os dois times por cima dos Mon que já existem, criando novos só
       quando a espécie mudou — assim nada do estado interno do motor é perdido */
    const sincronizar = (alvo, lista) => {
      for (let i = 0; i < lista.length; i++) {
        const cru = lista[i];
        if (!cru) { alvo[i] = null; continue; }
        if (!alvo[i] || alvo[i].sp !== cru.sp) {
          alvo[i] = new Mon(env.B.C, {
            sp: cru.sp, lv: cru.lv, mv: cru.mv || [],
            hab: cru.hab || null, item: cru.item || null,
          });
        }
        aplicarEm(alvo[i], cru, core);
      }
      alvo.length = lista.length;
    };
    sincronizar(env.meu, estado.meu);
    sincronizar(env.ia, estado.ia);

    env.aEu = env.meu[estado.ativoMeu] || env.meu.find((m) => m && m.vivo());
    env.aIa = env.ia[estado.ativoIa] || env.ia.find((m) => m && m.vivo());
    for (const m of env.meu) if (m) m._lado = "eu";
    for (const m of env.ia) if (m) m._lado = "ia";
    /* o mesmo que o laço do ambiente faz no começo do turno (ver env.js) */
    env.B._bancoIa = env.ia.filter((m) => m && m !== env.aIa && m.vivo());
    if (env.aIa) env.aIa._pivotarPara = null;
    env.ctx = env.B._ctx();
    env.turnoAtual = estado.turno || 0;
    if (env.B.pocao) env.B.pocao.n = estado.pocoes != null ? estado.pocoes : env.B.pocao.n;
    /* `entrada` = está escolhendo quem ENTRA (depois de um desmaio), não um
       golpe. Muda a máscara inteira: só trocas são legais. */
    env.pendente = estado.entrada
      ? { tipo: "entrada", vivos: env.meu.filter((m) => m && m.vivo()), aIa: env.aIa, ctx: env.ctx }
      : { tipo: "turno", turno: env.turnoAtual, aEu: env.aEu, aIa: env.aIa, ctx: env.ctx };

    const obs = env._montarObs();
    const mask = env._mascara();
    const p = this.rede.probabilidades(obs, mask);
    /* RR_AMOSTRAR=1: sorteia pela distribuição, como no treino, em vez do
       argmax. No laço de lutas reais o argmax repete a mesma linha toda vez (o
       dono notou), e a taxa medida fica sendo a de UMA linha, não a da política.
       Sorteando, cada luta explora o que a rede de fato faria. */
    let acao = this.rede.melhorAcao(obs, mask);
    /* planejador (busca Monte Carlo sobre o simulador) no lugar da rede: a rede
       vira só a política de continuação dos rollouts. É o caminho para o jogo
       real quando a rede sozinha não passa. */
    let plano = null;
    if (this.planejador) { plano = this.planejador.decidir(estado, mask); acao = plano.acao; }
    else if (process.env.RR_AMOSTRAR) {
      let r = Math.random(), soma = 0;
      for (let i = 0; i < p.length; i++) { if (!mask[i]) continue; soma += p[i]; if (r <= soma) { acao = i; break; } }
    }
    const { valor } = this.rede.avaliar(obs, mask);

    return {
      acao, nome: this.nomeAcao(acao), prob: p[acao], valor,
      plano: plano ? plano.valores : null,
      mask, obs,
      alternativas: Array.from(p)
        .map((v, i) => ({ i, v, nome: this.nomeAcao(i) }))
        .filter((x) => mask[x.i])
        .sort((a, b) => b.v - a.v).slice(0, 4),
    };
  }

  nomeAcao(a) {
    const env = this.env;
    if (a === 10) return "Poção";
    if (a >= 4) { const m = env.meu[a - 4]; return `trocar para ${m ? m.nome : `slot ${a - 3}`}`; }
    const g = env.aEu && env.aEu.golpes[a];
    return g ? g.n : `golpe ${a + 1}`;
  }
}

module.exports = { Conselheiro, aplicarEm, statusDeRom };
