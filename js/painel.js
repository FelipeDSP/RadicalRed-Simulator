/* painel.js — painel ao vivo das redes jogando, com pausa e controle de velocidade.
 *
 * POR QUE O FREIO MORA AQUI, e não no laço de PPO em Python: o Python manda um
 * lote de ações e fica BLOQUEADO lendo a resposta deste servidor. Então atrasar
 * a resposta desacelera o treino inteiro, e não responder o pausa — sem uma
 * linha de mudança no treinador, e sem risco de o freio e o aprendizado ficarem
 * fora de sincronia. É a mesma propriedade que torna o protocolo síncrono chato
 * para outras coisas.
 *
 * O freio é GLOBAL de propósito. Um passo move os N ambientes juntos (é o que dá
 * a vazão), então não existe "desacelerar só o que estou assistindo". Quem
 * assiste em 1 passo/s está treinando a 1 passo/s — é o preço de entender o que
 * a rede está fazendo, e ele pediu exatamente esse botão.
 *
 * Custo quando ninguém está olhando: um `if` por passo. O retrato só é montado
 * se houver cliente conectado E o ambiente for o observado.
 */
const http = require("http");
const fs = require("fs");
const path = require("path");

const HTML = path.resolve(__dirname, "../replay/painel.html");
const log = (...a) => console.error("[painel]", ...a);

const C = {
  pausado: false,
  msPorPasso: 0,            /* 0 = sem freio, velocidade de treino */
  envObs: 0,                /* qual ambiente está na tela */
  seguirMelhor: true,       /* re-aponta para o ambiente da melhor rede */
  envsPorRede: 1,
  clientes: new Set(),
  ultimo: null,
  meta: null,
  ligado: false,
};

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- freio ---------------- */

/** Chamado uma vez por lote de passos, ANTES de responder ao Python. */
async function freio() {
  if (!C.ligado) return;
  while (C.pausado) await dormir(80);
  if (C.msPorPasso > 0) await dormir(C.msPorPasso);
}

/** true se vale a pena montar o retrato deste ambiente */
function observando(i) {
  return C.ligado && C.clientes.size > 0 && i === C.envObs;
}

/* ---------------- difusão ---------------- */

function difundir(evento, dado) {
  if (!C.clientes.size) return;
  const quadro = `event: ${evento}\ndata: ${JSON.stringify(dado)}\n\n`;
  for (const res of C.clientes) {
    try { res.write(quadro); } catch (e) { C.clientes.delete(res); }
  }
}

function publicar(snap) {
  C.ultimo = snap;
  difundir("estado", snap);
}

/** metadados do treino: chefe, placar das redes, dificuldade atual */
function metadados(m) {
  C.meta = Object.assign({}, C.meta, m, {
    controle: { pausado: C.pausado, msPorPasso: C.msPorPasso,
                envObs: C.envObs, seguirMelhor: C.seguirMelhor },
  });
  /* seguir a melhor rede: o Python manda o índice dela, e cada rede controla
     uma fatia contígua de ambientes (rede k → k*envsPorRede ...) */
  if (C.seguirMelhor && m && m.melhorRede != null) {
    const alvo = m.melhorRede * C.envsPorRede;
    if (alvo !== C.envObs && alvo >= 0) C.envObs = alvo;
  }
  if (m && m.envsPorRede) C.envsPorRede = m.envsPorRede;
  difundir("meta", C.meta);
}

/* ---------------- servidor ---------------- */

function iniciar(porta) {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://localhost");
    if (u.pathname === "/" || u.pathname === "/painel.html") {
      let corpo;
      try { corpo = fs.readFileSync(HTML); }
      catch (e) { res.writeHead(500); res.end("painel.html não encontrado"); return; }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(corpo);
      return;
    }
    if (u.pathname === "/eventos") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write("retry: 2000\n\n");
      C.clientes.add(res);
      if (C.meta) res.write(`event: meta\ndata: ${JSON.stringify(C.meta)}\n\n`);
      if (C.ultimo) res.write(`event: estado\ndata: ${JSON.stringify(C.ultimo)}\n\n`);
      /* o `controle` dentro do meta é um retrato do momento em que o Python o
         mandou, e pode estar velho. Quem acaba de conectar precisa do estado de
         AGORA, senão a barra de velocidade mente sobre o freio em vigor. */
      res.write(`event: controle
data: ${JSON.stringify({
        pausado: C.pausado, msPorPasso: C.msPorPasso,
        envObs: C.envObs, seguirMelhor: C.seguirMelhor })}

`);
      req.on("close", () => C.clientes.delete(res));
      return;
    }
    if (u.pathname === "/controle" && req.method === "POST") {
      let corpo = "";
      req.on("data", (c) => { corpo += c; });
      req.on("end", () => {
        let m = {};
        try { m = JSON.parse(corpo || "{}"); } catch (e) { /* ignora */ }
        if (typeof m.pausado === "boolean") C.pausado = m.pausado;
        if (typeof m.msPorPasso === "number") {
          C.msPorPasso = Math.max(0, Math.min(5000, m.msPorPasso));
        }
        if (typeof m.seguirMelhor === "boolean") C.seguirMelhor = m.seguirMelhor;
        if (typeof m.envObs === "number") {
          C.envObs = Math.max(0, m.envObs | 0);
          C.seguirMelhor = false;        /* escolheu na mão: para de seguir */
        }
        const est = { pausado: C.pausado, msPorPasso: C.msPorPasso,
                      envObs: C.envObs, seguirMelhor: C.seguirMelhor };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(est));
        difundir("controle", est);
      });
      return;
    }
    res.writeHead(404); res.end("não encontrado");
  });
  srv.on("error", (e) => log("servidor falhou: " + e.message));
  srv.listen(porta, "127.0.0.1", () => {
    C.ligado = true;
    log(`painel em http://localhost:${porta}`);
  });
  return srv;
}

module.exports = { iniciar, freio, observando, publicar, metadados, C };
