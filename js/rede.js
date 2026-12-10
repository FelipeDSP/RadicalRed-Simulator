/* rede.js — a política treinada, rodando sem PyTorch.
 *
 * Existe para a rede poder jogar FORA do treino: no servidor que conversa com o
 * mGBA, onde não há torch e não quero um processo Python no meio do caminho só
 * para multiplicar matrizes. A rede é pequena de propósito (186 → 256 → 128 →
 * 11, Tanh), então isto é aritmética e acabou.
 *
 * Os pesos vêm de `py/exportar-rede.py`. A equivalência com o PyTorch é testada
 * em `js/rede.test.js`, que compara os logits nos dois lados — não só a ação
 * escolhida. Comparar só a ação esconde erro: duas implementações podem
 * concordar no argmax por sorte e divergir em tudo o mais.
 */
const fs = require("fs");

class Rede {
  constructor(spec) {
    this.spec = spec;
    this.tamObs = spec.tam_obs;
    this.nAcoes = spec.n_acoes;
    /* achata as matrizes: W[i][j] vira W[i * entra + j]. Em JS, percorrer um
       Float64Array contíguo é bem mais rápido que array de arrays, e o forward
       roda uma vez por decisão — mas também em lote, nos testes. */
    this.camadas = spec.camadas.map((c) => ({
      nome: c.nome, entra: c.entra, sai: c.sai,
      W: Float64Array.from(c.W.flat()),
      b: Float64Array.from(c.b),
    }));
  }

  static carregar(caminho) {
    return new Rede(JSON.parse(fs.readFileSync(caminho, "utf-8")));
  }

  _linear(c, x) {
    const out = new Float64Array(c.sai);
    for (let i = 0; i < c.sai; i++) {
      let s = c.b[i];
      const base = i * c.entra;
      for (let j = 0; j < c.entra; j++) s += c.W[base + j] * x[j];
      out[i] = s;
    }
    return out;
  }

  /** logits (já mascarados) e valor, para uma observação */
  avaliar(obs, mask) {
    const [l0, l1, pi, v] = this.camadas;
    let h = this._linear(l0, obs);
    for (let i = 0; i < h.length; i++) h[i] = Math.tanh(h[i]);
    h = this._linear(l1, h);
    for (let i = 0; i < h.length; i++) h[i] = Math.tanh(h[i]);
    const logits = this._linear(pi, h);
    if (mask) {
      /* -1e9, igual ao treino. Usar -Infinity mudaria o softmax em casos de
         borda e faria o JS discordar do torch justamente onde é difícil ver. */
      for (let i = 0; i < logits.length; i++) if (!mask[i]) logits[i] = -1e9;
    }
    return { logits, valor: this._linear(v, h)[0] };
  }

  /** ação de maior probabilidade (determinística — é o que se quer ao jogar) */
  melhorAcao(obs, mask) {
    const { logits } = this.avaliar(obs, mask);
    let melhor = 0;
    for (let i = 1; i < logits.length; i++) if (logits[i] > logits[melhor]) melhor = i;
    return melhor;
  }

  /** distribuição softmax sobre as ações legais, para explicar a decisão */
  probabilidades(obs, mask) {
    const { logits } = this.avaliar(obs, mask);
    let max = -Infinity;
    for (const x of logits) if (x > max) max = x;
    let soma = 0;
    const p = new Float64Array(logits.length);
    for (let i = 0; i < logits.length; i++) { p[i] = Math.exp(logits[i] - max); soma += p[i]; }
    for (let i = 0; i < p.length; i++) p[i] /= soma;
    return p;
  }
}

module.exports = { Rede };
