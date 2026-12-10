/* mega.js — Mega Evolução para o time do chefe.
 *
 * O motor do app NÃO implementa Mega Evolução (grep por "mega" em batalha.js e
 * otimizador.js volta vazio), e isso não é detalhe: o log de batalha REAL mostra
 * o Surge mega-evoluindo o Ampharos e a Whitney a Altaria. A diferença:
 *
 *   Ampharos  BST 510, Electric        ->  Ampharos-Mega  BST 610, Electric/Dragon
 *     90/75/85/55/115/90                     90/95/105/45/165/110
 *
 * Cem pontos de BST e +50 de ataque especial. Enquanto isso o simulador lutava
 * contra a forma base, ou seja, contra um chefe mais fraco que o real — mesma
 * direção de todos os outros gaps encontrados.
 *
 * COMO SE SABE QUEM MEGA: a pedra está no ITEM do Pokémon, no próprio dado do
 * jogo. Verificado: o Ampharos do Surge carrega Ampharosite (item 548), a Altaria
 * da Whitney carrega Altarianite (565), e no log de campo o Ampharos-Mega aparece
 * com Ampharosite em 9.053 de 9.094 observações.
 *
 * APROXIMAÇÃO ASSUMIDA: aqui o Pokémon já entra em campo na forma Mega. No jogo
 * ele é enviado na forma base e mega-evolui em seguida, então existe uma janela
 * curta de forma base — medida no log: 349 observações de "Ampharos" contra 9.094
 * de "Ampharos-Mega", ou seja ~3,7% do tempo. O erro é pequeno e vai no sentido
 * de deixar o chefe um pouco mais forte, não mais fraco.
 */

/** base -> [{id, nome}] das formas Mega existentes no dado */
function mapearMegas(core) {
  const porNome = new Map();
  for (const [id, s] of Object.entries(core.species)) {
    const n = s.k || s.n || "";
    if (n) porNome.set(n, +id);
  }
  const megas = new Map();                       // id base -> [ids mega]
  for (const [id, s] of Object.entries(core.species)) {
    const n = s.k || s.n || "";
    const m = n.match(/^(.+?)-Mega(?:[- ]([XY]))?$/);
    if (!m) continue;
    const baseId = porNome.get(m[1]);
    if (baseId === undefined) continue;
    if (!megas.has(baseId)) megas.set(baseId, []);
    megas.get(baseId).push({ id: +id, nome: n, letra: m[2] || null });
  }
  return megas;
}

/**
 * Qual forma Mega este Pokémon assume com este item, se alguma.
 *
 * O pareamento pedra↔espécie é por PREFIXO do nome em vez de uma tabela escrita
 * à mão — "Ampharos"→"Ampharosite", "Altaria"→"Altarianite",
 * "Blastoise"→"Blastoisnite". Lista à mão foi a causa raiz de três bugs já
 * encontrados neste projeto (prioridade, troca forçada, recuo); prefixo deriva do
 * próprio dado e não envelhece.
 */
function formaMega(core, megas, spBase, nomeItem) {
  if (!nomeItem) return null;
  const cand = megas.get(spBase);
  if (!cand || !cand.length) return null;
  const s = core.species[spBase];
  const base = (s && (s.k || s.n)) || "";
  const pref = base.slice(0, Math.min(5, base.length)).toLowerCase();
  if (!pref || !nomeItem.toLowerCase().startsWith(pref)) return null;
  if (cand.length === 1) return cand[0];
  /* Charizard/Mewtwo têm Mega X e Y: a pedra termina com a letra */
  const letra = (nomeItem.match(/\b([XY])$/i) || [])[1];
  if (letra) {
    const esc = cand.find((c) => c.letra && c.letra.toUpperCase() === letra.toUpperCase());
    if (esc) return esc;
  }
  return cand[0];
}

module.exports = { mapearMegas, formaMega };
