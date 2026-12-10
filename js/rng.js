/* rng.js — gerador pseudoaleatório com semente.
 *
 * Por que isto existe: o motor aceita `opts.rng` e cai em `Math.random` quando
 * não recebe nada. Math.random não tem semente em JS, então uma batalha nunca
 * podia ser repetida — e sem repetir não há como assistir depois à luta que
 * passou, nem como comparar duas políticas sob a MESMA sorte.
 *
 * sfc32 com semente derivada de uma string/número por splitmix32. Passa nos
 * testes práticos de qualidade e é rápido o bastante para milhões de chamadas.
 */

/** mistura um inteiro em outro bem espalhado (splitmix32) */
function splitmix32(a) {
  return function () {
    a |= 0; a = (a + 0x9e3779b9) | 0;
    let t = a ^ (a >>> 16); t = Math.imul(t, 0x21f0aaad);
    t = t ^ (t >>> 15); t = Math.imul(t, 0x735a2d97);
    return ((t = t ^ (t >>> 15)) >>> 0) / 4294967296;
  };
}

/** semente em 4 inteiros a partir de número ou string */
function semear(semente) {
  let h = 2166136261 >>> 0;
  const s = String(semente);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const mix = splitmix32(h >>> 0);
  return [mix() * 4294967296 >>> 0, mix() * 4294967296 >>> 0,
          mix() * 4294967296 >>> 0, mix() * 4294967296 >>> 0];
}

/**
 * Devolve uma função compatível com Math.random: () => [0,1).
 * Mesma semente ⇒ mesma sequência, sempre.
 */
function criarRng(semente = 0) {
  let [a, b, c, d] = semear(semente);
  return function () {
    a |= 0; b |= 0; c |= 0; d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

module.exports = { criarRng };
