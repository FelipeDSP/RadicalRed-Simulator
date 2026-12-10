/* rede.test.js — o forward em JS é o mesmo que o do PyTorch?
 *
 * Compara LOGITS, não só a ação escolhida. Duas implementações podem concordar
 * no argmax por sorte e divergir em tudo o mais; nesse caso o erro só apareceria
 * numa situação rara, no meio de uma batalha real, sem explicação.
 *
 *     node js/rede.test.js [rede.json] [casos.json]
 */
const fs = require("fs");
const path = require("path");
const { Rede } = require("./rede.js");

const REDE = process.argv[2] || path.join(__dirname, "../rede-surge-92.json");
const CASOS = process.argv[3] || path.join(__dirname, "../casos-rede.json");
const bruto = JSON.parse(fs.readFileSync(CASOS, "utf-8"));
/* Os casos guardam de qual checkpoint vieram. Comparar uma rede contra casos de
   OUTRA acusa divergência enorme e parece bug do forward em JS — aconteceu, com
   125/400, e levou um tempo até eu lembrar que o arquivo era de outra rede. */
const casos = Array.isArray(bruto) ? bruto : bruto.casos;
if (!Array.isArray(bruto)) console.log(`casos gerados de: ${bruto.origem}`);
const rede = Rede.carregar(REDE);

let maxDif = 0, maxDifV = 0, acoesIguais = 0;
for (const c of casos) {
  const { logits, valor } = rede.avaliar(Float64Array.from(c.obs), c.mask);
  for (let i = 0; i < logits.length; i++) {
    /* ignora as posições mascaradas: os dois lados escrevem -1e9 ali e comparar
       isso não mede nada */
    if (!c.mask[i]) continue;
    maxDif = Math.max(maxDif, Math.abs(logits[i] - c.logits[i]));
  }
  maxDifV = Math.max(maxDifV, Math.abs(valor - c.valor));
  let a = 0;
  for (let i = 1; i < logits.length; i++) if (logits[i] > logits[a]) a = i;
  if (a === c.acao) acoesIguais++;
}

console.log(`${casos.length} observações comparadas contra o PyTorch`);
console.log(`  maior diferença de logit: ${maxDif.toExponential(2)}`);
console.log(`  maior diferença de valor: ${maxDifV.toExponential(2)}`);
console.log(`  mesma ação escolhida:     ${acoesIguais}/${casos.length}`);

const TOL = 1e-4;   /* folga de float32 (torch) contra float64 (JS) */
const ok = maxDif < TOL && maxDifV < TOL && acoesIguais === casos.length;
console.log(ok ? "\nOK — a rede em JS é a mesma rede." : "\nDIVERGÊNCIA — não usar.");
process.exit(ok ? 0 : 1);
