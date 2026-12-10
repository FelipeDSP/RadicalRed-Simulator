/* terreno.js — golpes cujo poder (ou prioridade) muda com o terreno.
 *
 * O motor do app modela terreno para o bônus genérico de tipo (+30% ao tipo do
 * terreno, só para quem está no chão), mas NÃO para os golpes que têm regra
 * própria. Isso apareceu na análise de erro da IA: contra o Surge, a ROM dá +6/+9
 * ao Rising Voltage e eu dava 0, porque para o meu cálculo ele não era o melhor
 * golpe — e não era porque eu usava 70 de poder onde o jogo usa 140.
 *
 * O Surge mantém Terreno Elétrico PERMANENTE, então o Rising Voltage do
 * Raichu-Alola é o dobro do que eu simulava. Foi ele que matou o Urshifu de um
 * golpe no replay, e ainda assim eu estava subestimando.
 *
 * Chefes usam esses golpes 32 vezes no índice.
 *
 * Regras implementadas (poder):
 *   Rising Voltage    x2    se o ALVO está no chão e terreno elétrico
 *   Psyblade          x1.5  se o USUÁRIO está no chão e terreno elétrico
 *   Expanding Force   x1.5  se o USUÁRIO está no chão e terreno psíquico
 *   Misty Explosion   x1.5  se o USUÁRIO está no chão e terreno de névoa
 *   Terrain Pulse     x2    se o USUÁRIO está no chão e há qualquer terreno
 *   Steel Roller      falha se NÃO há terreno
 * e prioridade:
 *   Grassy Glide      +1    se o USUÁRIO está no chão e terreno de grama
 *
 * NÃO implementado, e registrado para não virar surpresa: a mudança de TIPO do
 * Terrain Pulse (fica do tipo do terreno) e a remoção de terreno pelo Steel
 * Roller. O primeiro afeta efetividade, o segundo afeta os turnos seguintes.
 */

const PODER = {
  "Rising Voltage": { ter: "eletrico", mult: 2, quem: "alvo" },
  "Psyblade": { ter: "eletrico", mult: 1.5, quem: "usuario" },
  "Expanding Force": { ter: "psiquico", mult: 1.5, quem: "usuario" },
  "Misty Explosion": { ter: "nevoa", mult: 1.5, quem: "usuario" },
  "Terrain Pulse": { ter: "*", mult: 2, quem: "usuario" },
};

const PRIORIDADE = { "Grassy Glide": "grama" };

/** +1 de prioridade quando o terreno permite (usado no laço de turno) */
function prioridadeCom(B, mon, golpe) {
  const base = golpe.pr || 0;
  const ter = PRIORIDADE[golpe.n];
  if (!ter) return base;
  if (B.campo.terrenoAtivo() !== ter) return base;
  if (!B.aterrado(mon)) return base;
  return base + 1;
}

/**
 * Envolve `B._dano` para aplicar os multiplicadores de poder.
 *
 * Mexe no `g.p` temporariamente e restaura: o objeto de golpe é uma cópia por Mon
 * (`{...m}` no construtor do Mon), e a chamada é sincrona, então não há risco de
 * vazar o valor para outro cálculo.
 */
function instalar(B) {
  const orig = B._dano.bind(B);
  B._dano = (a, g, d, roll, permitirCrit, espalhado) => {
    if (!g) return orig(a, g, d, roll, permitirCrit, espalhado);
    const ter = B.campo.terrenoAtivo();

    /* Steel Roller falha sem terreno */
    if (g.n === "Steel Roller" && !ter) return { dano: 0, ef: 1 };

    const r = PODER[g.n];
    if (!r) return orig(a, g, d, roll, permitirCrit, espalhado);
    const casa = r.ter === "*" ? !!ter : ter === r.ter;
    const noChao = B.aterrado(r.quem === "alvo" ? d : a);
    if (!casa || !noChao) return orig(a, g, d, roll, permitirCrit, espalhado);

    const antes = g.p;
    g.p = Math.round(antes * r.mult);
    try {
      return orig(a, g, d, roll, permitirCrit, espalhado);
    } finally {
      g.p = antes;
    }
  };
}

module.exports = { instalar, prioridadeCom, PODER, PRIORIDADE };
