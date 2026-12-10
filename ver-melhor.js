/* ver-melhor.js — mostra a taxa de vitória da MELHOR rede de cada corrida.
 *
 * Lê `melhor-aval.json`, que é escrito pela avaliação limpa: batalhas novas, sem
 * aprender, sempre na dificuldade CHEIA. É esse o número que responde "ganha do
 * ginásio?" — diferente da média móvel do treino, que vem do degrau de currículo
 * em que a rede estiver no momento.
 *
 *   node ver-melhor.js
 */
const fs = require("fs");
const path = require("path");
const dir = path.resolve(__dirname, "corridas");

const corridas = fs.readdirSync(dir)
  .map((d) => path.join(dir, d))
  .filter((d) => fs.existsSync(path.join(d, "melhor-aval.json")))
  .map((d) => {
    const m = JSON.parse(fs.readFileSync(path.join(d, "melhor-aval.json"), "utf8"));
    const cfg = JSON.parse(fs.readFileSync(path.join(d, "config.json"), "utf8"));
    const eq = cfg.args.equipe_json;
    const rotulo = eq ? "party reensinada" : (cfg.args.time === "candidatos" ? "time da caixa" : "party atual");
    return { d, m, cfg, rotulo, mtime: fs.statSync(path.join(d, "melhor-aval.json")).mtime };
  })
  .sort((a, b) => b.m.vitoria - a.m.vitoria);

if (!corridas.length) {
  console.log("nenhuma corrida com avaliação limpa ainda — espere a primeira avaliação");
  process.exit(0);
}

console.log("MELHOR REDE DE CADA CORRIDA (avaliação limpa, dificuldade cheia)\n");
for (const c of corridas) {
  const m = c.m;
  console.log(`${c.rotulo.padEnd(18)} ${(100 * m.vitoria).toFixed(1).padStart(5)}%  `
    + `em ${m.n} batalhas · KO ${m.kos.toFixed(2)}/6 · dano ${(100 * m.dano).toFixed(0)}% · `
    + `${m.turnos.toFixed(1)} turnos`);
  console.log(`${"".padEnd(18)} chefe ${c.cfg.chefe.nome} · alcançada em `
    + `${m.passos.toLocaleString("pt-BR")} passos · ${path.basename(c.d)}`);
}
