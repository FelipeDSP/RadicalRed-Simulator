/* checar-lua.js — o mínimo que pega os erros de Lua que já custaram sessão:
 *   - bloco sem `end` (ou `end` a mais): o mGBA acusa na carga, mas tarde
 *   - `local` declarado DEPOIS da função que o usa: Lua vê um global nil e só
 *     quebra em tempo de execução, dentro da batalha (foi o caso do cooldown)
 *
 *     node rom/checar-lua.js rom/arquivo.lua
 */
const fs = require("fs");
let s = fs.readFileSync(process.argv[2], "utf-8");
s = s.replace(/--.*$/gm, "");                       // comentários fora
s = s.replace(/"(?:[^"\\]|\\.)*"/g, '""');          // literais fora
const n = (re) => (s.match(re) || []).length;
const blocos = n(/\bfunction\b/g) + n(/\bif\b/g) + n(/\bfor\b/g) + n(/\bwhile\b/g);
const ends = n(/\bend\b/g);
let erros = 0;
console.log(`function+if+for+while = ${blocos}   end = ${ends}   ${blocos === ends ? "bate" : "NÃO BATE"}`);
if (blocos !== ends) erros++;
for (const m of s.matchAll(/local function (\w+)/g)) {
  const uso = s.search(new RegExp("\\b" + m[1] + "\\("));
  if (uso >= 0 && uso < m.index) { console.log("ERRO: função " + m[1] + " usada antes de declarada"); erros++; }
}
for (const m of s.matchAll(/^local (\w+)\s*=/gm)) {
  const uso = s.search(new RegExp("\\b" + m[1] + "\\b"));
  if (uso >= 0 && uso < m.index) { console.log("ERRO: variável " + m[1] + " usada antes de declarada"); erros++; }
}
for (const [a, f, nome] of [["{", "}", "chaves"], ["(", ")", "parênteses"], ["[", "]", "colchetes"]]) {
  const na = n(new RegExp("\\" + a, "g")), nf = n(new RegExp("\\" + f, "g"));
  if (na !== nf) { console.log(`ERRO: ${nome} desbalanceados (${na} abre, ${nf} fecha)`); erros++; }
}
console.log(erros ? `${erros} problema(s)` : "ok");
process.exit(erros ? 1 : 0);
