/* pool.js — o que cada rede pode escolher: Pokémon e golpes.
 *
 * O pedido: cada rede monta o próprio time, tirando de quem o jogador POSSUI
 * (party + caixas), podendo trocar livremente, e escolhendo golpes entre os que
 * aquele Pokémon aprende POR NÍVEL — ele desbloqueou o Move Reminder, então
 * qualquer golpe de nível já aprendível está disponível.
 *
 * Por que só golpe de nível e não TM: foi o que ele descreveu. TM depende de ter
 * a TM na bolsa, o que é outra restrição e eu não sei o estado dela. `comTMs`
 * liga as TMs/tutores quando/se isso for confirmado — mas o padrão é o que ele
 * disse ter.
 *
 * Nada aqui inventa disponibilidade: a espécie vem do .sav, a evolução vem do
 * `linhaAlcancavel` do motor (respeitando pedras liberadas no estágio) e os
 * golpes vêm do campo `lm` da própria espécie, filtrado pelo nível.
 */
const path = require("path");
const { formaFinal } = require("./time.js");
const { habReal } = require("./save.js");
const { MOTOR } = require("./dados.js");
const G = require(path.join(MOTOR, "golpes.js"));
const H = require(path.join(MOTOR, "hardcore.js"));

/**
 * O nível com que TODO Pokémon entra: o do seu Pokémon de MAIOR nível.
 *
 * Pedido dele, e é a leitura certa do que ele tem em mãos. Os da caixa entram
 * no mesmo nível porque é o que aconteceria de verdade — ele treinaria o que
 * escolhesse até o nível em que já joga. (O nível de quem está na caixa não é
 * calculável do save: o boxmon guarda só exp, e o `rr-core.json` não traz a
 * taxa de crescimento da espécie. Ver `save.js`, GAP CONHECIDO.)
 *
 * NÃO é o `capJog` do chefe, que era o padrão antes. Os dois coincidem quando
 * ele está em dia com o cap — contra o Surge, 36 e 36 — mas divergem nos
 * outros: contra o Brock o cap é 16, e medir a party dele em 16 responderia
 * uma pergunta que ninguém fez; contra a Erika o cap é 44, nível que ele ainda
 * não tem, e o número sairia otimista.
 *
 * Atenção ao ler o resultado: isto NÃO aplica o limite de nível do Hardcore.
 * Contra um chefe já passado, a simulação roda acima do cap daquele ginásio.
 */
function nivelDoJogador(save) {
  let n = 0;
  for (const k of save.todos || []) {
    if (k.onde === "party" && k.lv > n) n = k.lv;
  }
  return n || 0;
}

/**
 * Pool de escolhas para o chefe/estágio dados.
 * @returns {{ mons: Array, nivel: number }}
 *   mons: [{ sp, nome, bst, tipos, golpes: [ids], origem }]
 */
function montarPool(save, dados, chefe, B, opts = {}) {
  const { core, otim } = dados;
  const SP = core.species;
  const nivel = opts.nivel || nivelDoJogador(save) || chefe.capJog;
  const estagio = opts.estagio != null ? opts.estagio : chefe.estagio;
  const itensOk = otim.disp.acesso.pedrasOk(estagio);
  const nome = (sp) => { const s = SP[sp]; return (s && (s.k || s.n)) || `?${sp}`; };

  /* dedup pela forma FINAL: o Totodile da caixa e um Feraligatr do time são a
   * mesma peça de time, e oferecer os dois à rede só gastaria espaço de busca */
  const vistos = new Map();
  for (const k of save.todos) {
    const fid = formaFinal(otim.disp, SP, k.sp, nivel, itensOk);
    if (!SP[fid]) continue;
    const ant = vistos.get(fid);
    if (ant && ant.origem === "party") continue;
    vistos.set(fid, { sp: fid, origem: k.onde, iv: k.iv, nat: k.nat,
                      altHab: k.altHab || 0 });
  }

  const mons = [];
  for (const v of vistos.values()) {
    const s = SP[v.sp];
    /* golpes que a espécie aprende por nível até o nível de uso */
    const porNivel = [...new Set((s.lm || [])
      .filter(([, lv]) => lv <= nivel)
      .map(([mv]) => mv))];
    let golpes = porNivel;
    if (opts.comTMs) {
      /* TMs que ele TEM, lidos da mochila do save (save.mochila.tms), e não os
       * "obtíveis até o estágio": a primeira versão usava o estágio e teria
       * oferecido TMs que não estão na bolsa. A tabela otim.I.tms dá, por
       * número de TM, [estágio, golpe]; `s.tm` é o bitset do que a espécie
       * aprende por TM. */
      const temTM = (save.mochila && save.mochila.tms) || new Set();
      const aprende = new Set(s.tm || []);
      const extra = [];
      for (const num of temTM) {
        const info = otim.I && otim.I.tms && otim.I.tms[String(num)];
        if (!info || !aprende.has(num - 1)) continue;
        extra.push(info[1]);
      }
      golpes = [...new Set([...porNivel, ...extra])];
    }
    /* o motor remove do pool do time o que não sabe executar; manter um golpe
     * que viraria no-op só daria à rede uma ação inútil para aprender a evitar */
    golpes = golpes.filter((mv) => {
      const m = core.moves[mv];
      if (!m) return false;
      /* Hardcore PROÍBE golpes do jogador — todos os 39 de setup, Toxic, Taunt...
       * O pool nunca consultava isso, e o build campeão contra a Erika saiu com
       * Bulk Up no Urshifu e Substitute no Greninja: a rede ganhava com um plano
       * que o dono não pode executar no jogo. Foi uma das razões de ele não
       * conseguir reproduzir o replay. A lista é a planilha oficial, em
       * hardcore.js, e vale só para o jogador — o chefe usa o que quiser. */
      if (!H.golpeLegal(m.n, nome(v.sp))) return false;
      return G.suportado({ ...m, pp: m.pp, id: mv });
    });
    if (!golpes.length) continue;
    /* ITENS DE SEGURAR que ele tem (mochila + PC do save) e que o MOTOR modela.
     * Item que o motor não conhece vira no-op e só gastaria o gene. A lista do
     * motor: boosters de tipo (ITEM_TIPO), Sitrus/Lum/Oran, Leftovers, Life Orb,
     * Focus Sash, Black Sludge, Eviolite, e as berries de resistência que
     * existem (Wacan no motor; Rindo em js/correcoes.js). */
    const itens = itensDoPool(save, core, s);
    mons.push({
      itens,
      sp: v.sp, nome: nome(v.sp), origem: v.origem,
      bst: s.s.reduce((a, b) => a + b, 0), tipos: s.t,
      golpes,
      iv: v.iv.every((x) => x === 31) ? v.iv : [31, 31, 31, 31, 31, 31],
      nat: v.nat,
      /* a habilidade que o JOGO dá, não a oculta que o `habPadrao` devolveria.
         O bit vem do save e a evolução o mantém. */
      /* idem para habilidade: a planilha troca as banidas (Moxie, Beast Boost,
         Drizzle...) por outra, e é a trocada que vale em campo */
      hab: H.habEfetiva(habReal(v.sp, v.altHab, core)),
      altHab: v.altHab,
    });
  }
  mons.sort((a, b) => b.bst - a.bst);
  return { mons, nivel, estagio };
}

const { ITEM_TIPO } = require(path.join(MOTOR, "calc.js"));
const ITENS_MODELADOS = new Set([
  ...Object.keys(ITEM_TIPO),
  "Sitrus Berry", "Lum Berry", "Oran Berry", "Leftovers", "Life Orb", "Focus Sash",
  "Black Sludge", "Eviolite", "Wacan Berry", "Rindo Berry",
]);
/* Por ESPÉCIE, porque item errado não é neutro: um booster de tipo só vale para
 * golpe daquele tipo (e o gene de golpe muda à parte, então o critério é o
 * tipo do Pokémon — STAB), e Black Sludge CURA Poison mas FERE qualquer outro.
 * Oferecer Magnet a um Mantine só daria à seleção mais lixo para descartar. */
function itensDoPool(save, core, especie) {
  const out = [];
  const tem = (save.mochila && save.mochila.itens) || new Map();
  const tipos = new Set((especie.t || []).map((t) => core.types[t] && core.types[t].n));
  for (const [id] of tem) {
    const n = core.items[id];
    if (!n || !ITENS_MODELADOS.has(n)) continue;
    if (ITEM_TIPO[n] && !tipos.has(ITEM_TIPO[n])) continue;
    if (n === "Black Sludge" && !tipos.has("Poison")) continue;
    out.push(n);
  }
  return out;
}

/* item do gene: metade das vezes nenhum — segurar nada também é escolha, e um
   pool onde todo slot nasce com item esconde o custo de ocupar a mão */
function sortearItem(mon, rnd) {
  if (!mon.itens || !mon.itens.length || rnd() < 0.5) return null;
  return mon.itens[Math.floor(rnd() * mon.itens.length)];
}

/** sorteia um build completo: 6 Pokémon do pool, 4 golpes cada */
function buildAleatorio(pool, rnd) {
  const idx = pool.mons.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  const escolhidos = idx.slice(0, Math.min(6, idx.length));
  return escolhidos.map((i) => ({ mon: i, golpes: sortearGolpes(pool.mons[i], rnd), item: sortearItem(pool.mons[i], rnd) }));
}

function sortearGolpes(mon, rnd) {
  const g = [...mon.golpes];
  for (let i = g.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [g[i], g[j]] = [g[j], g[i]];
  }
  return g.slice(0, Math.min(4, g.length));
}

/**
 * Muta um build. `forca` = quantas alterações aplicar.
 * As três mutações cobrem o que ele pediu: trocar Pokémon pela caixa, trocar
 * golpe, e reordenar (quem começa a luta).
 */
/**
 * Escolhe QUAL slot trocar, com chance inversa à contribuição.
 *
 * Sem isto o sorteio é uniforme, e um Pokémon que não faz nada fica de carona
 * num build vencedor indefinidamente: a seleção só olha o resultado do time, e
 * a mutação nunca calhava de tirá-lo. Medido num build de 67% — um Quagsire com
 * 0% do dano, 0 nocautes e morte em 100% das batalhas, intocado por gerações.
 *
 * O peso é `(máximo - contribuição) + piso`. O piso existe para que nem o melhor
 * do time fique imune: às vezes a peça boa está no lugar errado, e um build só
 * sai do ótimo local se puder perder alguém que parece bom.
 */
function escolherSlot(n, rnd, contrib) {
  if (!contrib || contrib.length < n) return Math.floor(rnd() * n);
  let max = 0;
  for (let i = 0; i < n; i++) max = Math.max(max, contrib[i] || 0);
  const piso = Math.max(1, max * 0.15);
  const pesos = [];
  let soma = 0;
  for (let i = 0; i < n; i++) { const w = (max - (contrib[i] || 0)) + piso; pesos.push(w); soma += w; }
  let r = rnd() * soma;
  for (let i = 0; i < n; i++) { r -= pesos[i]; if (r <= 0) return i; }
  return n - 1;
}

function mutar(build, pool, rnd, forca = 1, contrib = null) {
  const novo = build.map((b) => ({ mon: b.mon, golpes: [...b.golpes], item: b.item || null }));
  for (let k = 0; k < forca; k++) {
    const tipo = rnd();
    if (tipo < 0.12) {
      /* troca o ITEM de um slot (ou tira). Fatia pequena de propósito: item
         importa menos que Pokémon e golpe, e a mutação de item não pode roubar
         o espaço das outras duas. */
      const pos = escolherSlot(novo.length, rnd, contrib);
      novo[pos].item = sortearItem(pool.mons[novo[pos].mon], rnd);
    } else if (tipo < 0.45) {
      /* troca um Pokémon por outro que ainda não está no time */
      const usados = new Set(novo.map((b) => b.mon));
      const livres = pool.mons.map((_, i) => i).filter((i) => !usados.has(i));
      if (livres.length) {
        const pos = escolherSlot(novo.length, rnd, contrib);
        const novoMon = livres[Math.floor(rnd() * livres.length)];
        novo[pos] = { mon: novoMon, golpes: sortearGolpes(pool.mons[novoMon], rnd), item: sortearItem(pool.mons[novoMon], rnd) };
      }
    } else if (tipo < 0.87) {
      /* troca UM golpe de um Pokémon — também enviesado: quem não machuca é
         quem mais precisa de golpe novo */
      const pos = escolherSlot(novo.length, rnd, contrib);
      const mon = pool.mons[novo[pos].mon];
      const atuais = new Set(novo[pos].golpes);
      const livres = mon.golpes.filter((g) => !atuais.has(g));
      if (livres.length && novo[pos].golpes.length) {
        const i = Math.floor(rnd() * novo[pos].golpes.length);
        novo[pos].golpes[i] = livres[Math.floor(rnd() * livres.length)];
      }
    } else {
      /* reordena: muda quem entra primeiro, que é decisão de verdade */
      const i = Math.floor(rnd() * novo.length);
      const j = Math.floor(rnd() * novo.length);
      [novo[i], novo[j]] = [novo[j], novo[i]];
    }
  }
  return novo;
}

/**
 * Build GULOSO: os 6 de maior BST, cada um com os 4 golpes de maior dano
 * esperado contra o time do chefe.
 *
 * Existe porque começar a população toda em builds sorteados desperdiça gerações:
 * um Lanturn com Bubble Beam/Stockpile/Eerie Impulse/Thunder Wave não ensina nada
 * à rede além de perder. Semeando parte da população com isto, a seleção tem
 * material decente desde a primeira geração e passa a refinar em vez de procurar
 * o óbvio.
 *
 * Guloso não é ótimo: escolhe por dano puro, ignora cobertura, resistência e
 * utilidade. É justamente o que a evolução deve melhorar.
 */
function buildGuloso(pool, dados, chefe, B, rnd, ruido = 0) {
  const { Mon } = require(path.join(MOTOR, "batalha.js"));
  const timeChefe = dados.otim.timeChefe(chefe.id, B, "hc", pool.nivel);
  const ordem = pool.mons.map((_, i) => i)
    .sort((a, b) => pool.mons[b].bst - pool.mons[a].bst);
  /* ruído desloca a escolha: serve para semear vários indivíduos parecidos mas
     não idênticos, senão metade da população seria o mesmo build */
  if (ruido > 0 && rnd) {
    for (let k = 0; k < ruido; k++) {
      const i = Math.floor(rnd() * ordem.length);
      const j = Math.floor(rnd() * ordem.length);
      [ordem[i], ordem[j]] = [ordem[j], ordem[i]];
    }
  }
  const escolhidos = ordem.slice(0, Math.min(6, ordem.length));
  return escolhidos.map((i) => {
    const m = pool.mons[i];
    const base = new Mon(B.C, { sp: m.sp, lv: pool.nivel, mv: [], hab: m.hab || dados.otim.habPadrao(m.sp) });
    const notas = m.golpes.map((mv) => {
      const g = { ...dados.core.moves[mv], pp: dados.core.moves[mv].pp, id: mv };
      let soma = 0;
      for (const c of timeChefe) soma += B.danoEsperado({ ...base, golpes: [g] }, g, c) / c.maxhp;
      return { mv, nota: soma };
    }).sort((a, b) => b.nota - a.nota);
    return { mon: i, golpes: notas.slice(0, 4).map((x) => x.mv), item: null };
  });
}

/** build -> configs de Mon que o Ambiente aceita */
function paraCfg(build, pool, dados) {
  const { core, otim } = dados;
  return build.map((b) => {
    const m = pool.mons[b.mon];
    return {
      sp: m.sp, lv: pool.nivel, nat: m.nat, iv: m.iv, ev: [0, 0, 0, 0, 0, 0],
      mv: b.golpes, item: b.item || null, hab: m.hab || otim.habPadrao(m.sp),
      _nome: m.nome, _origem: m.origem,
    };
  });
}

/** descrição legível de um build, para o placar */
function descrever(build, pool, core) {
  return build.map((b) => {
    const m = pool.mons[b.mon];
    const gs = b.golpes.map((g) => (core.moves[g] || {}).n || `?${g}`);
    return `${m.nome}${b.item ? " @" + b.item : ""} [${gs.join("/")}]`;
  });
}

module.exports = { montarPool, buildAleatorio, buildGuloso, mutar, escolherSlot, paraCfg, descrever, sortearGolpes };
