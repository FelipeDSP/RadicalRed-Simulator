/* time.js — transforma o que está no .sav em times jogáveis pelo motor.
 *
 * Duas leituras do mesmo save, porque respondem a perguntas diferentes:
 *
 *   comoEsta(save)      — os 6 da party exatamente como estão: nível, golpes e
 *                         item de verdade. É a linha de base honesta: "o time que
 *                         eu TENHO agora, do jeito que ele está, passa?"
 *
 *   candidatos(save)    — todo Pokémon que você possui (party + caixas), evoluído
 *                         para a melhor forma alcançável no nível do cap e com os
 *                         4 melhores golpes legais contra o chefe escolhido. É o
 *                         que o jogador faria de verdade antes de encarar o chefe:
 *                         treina até o cap e reensina. É a partir desta lista que
 *                         o genético escolhe os 6.
 *
 * Por que o nível vem do cap e não do save: no Hardcore o cap é teto E piso
 * prático — treinar até ele é de graça, e o Minimal Grinding Mode dá IV perfeito
 * com EV desligado. Então o nível atual do bicho na caixa não diz nada sobre o
 * que ele será na luta. (Também resolve o fato de o boxmon guardar exp e não
 * nível; ver o GAP CONHECIDO no save.js.)
 */

/** melhor forma alcançável da linha evolutiva naquele nível, ignorando Megas */
function formaFinal(disp, SP, sp, nivel, itensOk) {
  let linha;
  try { linha = disp.linhaAlcancavel(sp, nivel, itensOk, false); }
  catch (e) { return sp; }
  const ids = (linha && linha.ids) || [sp];
  let melhor = null;
  for (const x of ids) {
    const s = SP[x];
    if (!s) continue;
    if (/-(Mega|Primal)/.test(s.k || "")) continue;
    const bst = s.s.reduce((a, b) => a + b, 0);
    if (!melhor || bst > melhor.bst) melhor = { id: x, bst };
  }
  return melhor ? melhor.id : sp;
}

/** os 6 da party como estão de verdade no save */
/* `opts.nivel` sobrescreve o nivel de TODOS os seis.
 *
 * Existe porque treinar contra um chefe futuro com o nivel do save mede uma
 * luta que o dono nao vai ter: a party esta em 36 (cap do Surge) e a Erika em
 * 44, e nesse desnivel a linha de base da 0,0% em todos os degraus, com 1,2%
 * de dano. Ele vai subir ao cap antes de entrar. O nivel e EXPLICITO e sai no
 * banner — nivel implicito e o tipo de coisa que erra o numero sem avisar. */
function comoEsta(save, dados, opts = {}) {
  const { core, otim } = dados;
  return save.party.map((k) => ({
    sp: k.sp,
    lv: opts.nivel || k.lv,
    nat: k.nat,
    iv: k.iv,
    ev: k.ev,
    mv: k.mv,
    item: core.items[k.item] || null,
    /* A habilidade vem do SAVE, não do `habPadrao` do motor.
     *
     * O `a` do rr-core.json está na ordem [oculta, ability1, ability2] e o
     * `habPadrao` devolve o índice 0 — a OCULTA — para todo Pokémon. O jogo dá
     * ability1 ou ability2 conforme o bit 31 da palavra de IVs. Medido: 5 dos 6 do
     * time dele estavam errados no simulador. `habReal` lê o bit do save. */
    hab: k.hab || otim.habPadrao(k.sp),
    _origem: "party",
  }));
}

/**
 * Um candidato por Pokémon possuído, pronto para a luta contra `chefe`.
 * @param {object} save    saída de lerSave
 * @param {object} dados   saída de dados.carregar()
 * @param {object} chefe   entrada de rr-chefes.json
 * @param {object} B       uma Batalha qualquer (só para medir dano)
 * @param {object} opts    {nivel, estagio, item}
 */
function candidatos(save, dados, chefe, B, opts = {}) {
  const { core, otim } = dados;
  const SP = core.species;
  const nivel = opts.nivel || chefe.capJog;
  const estagio = opts.estagio != null ? opts.estagio : chefe.estagio;
  const itensOk = otim.disp.acesso.pedrasOk(estagio);
  const timeChefe = otim.timeChefe(chefe.id, B, "hc", nivel);

  /* um mesmo Pokémon pode estar duplicado entre party e caixa; o que importa é a
   * espécie final, então deduplica por ela e guarda de onde veio */
  const porForma = new Map();
  for (const k of save.todos) {
    const fid = formaFinal(otim.disp, SP, k.sp, nivel, itensOk);
    if (!SP[fid]) continue;
    const ant = porForma.get(fid);
    /* prefere quem já está na party (é o que está treinado) */
    if (ant && ant.onde === "party") continue;
    porForma.set(fid, { fid, base: k.sp, onde: k.onde, iv: k.iv, nat: k.nat, nvCaptura: k.nvCaptura });
  }

  const out = [];
  for (const c of porForma.values()) {
    const mv = otim.escolherGolpes(c.fid, nivel, estagio, timeChefe, B);
    if (!mv.length) continue;
    const s = SP[c.fid];
    out.push({
      sp: c.fid,
      lv: nivel,
      nat: c.nat,
      /* Minimal Grinding Mode: IV perfeito e EV desligado. Usa o IV do save se
       * ele já for perfeito, senão assume perfeito — é o que o modo garante. */
      iv: c.iv.every((x) => x === 31) ? c.iv : [31, 31, 31, 31, 31, 31],
      ev: [0, 0, 0, 0, 0, 0],
      mv,
      item: opts.item !== undefined ? opts.item : null,
      hab: habReal(c.fid, c.altHab || 0, core) || otim.habPadrao(c.fid),
      _origem: c.onde,
      _base: c.base,
      _nome: s.k || s.n,
      _bst: s.s.reduce((a, b) => a + b, 0),
      _tipos: s.t,
    });
  }
  out.sort((a, b) => b._bst - a._bst);
  return out;
}

module.exports = { comoEsta, candidatos, formaFinal };
