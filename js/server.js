/* server.js — N ambientes em paralelo, falando com o treinador em Python.
 *
 * O motor é JS e o PPO é torch, então alguém tem de atravessar a fronteira. A
 * forma errada é uma mensagem por passo: a 27 mil passos/s o custo de ida e
 * volta domina tudo. A forma certa é a padrão de ambiente vetorizado — uma
 * mensagem carrega os 64 estados e volta com as 64 ações, e a fronteira passa a
 * ser atravessada 64 vezes menos.
 *
 * Enquadramento: [u8 tipo][u32 tamanho][payload], tipo 1 = JSON, 2 = lote binário.
 * stdout é só para frames (qualquer log vai para stderr, senão corrompe o canal).
 *
 * Auto-reset: quando um ambiente termina, ele reinicia na hora e devolve já a
 * observação do episódio novo, com as estatísticas do que acabou no mesmo lote.
 * O Python precisa de `done` para NÃO propagar valor entre episódios.
 */
const path = require("path");
const { carregar, acharChefe, variantesDe, MOTOR, SAVE_PADRAO } = require("./dados.js");
const fsx = require("fs");
const { lerSave } = require("./save.js");
const { comoEsta, candidatos } = require("./time.js");
const { Ambiente, N_ACOES } = require("./env.js");
const pool = require("./pool.js");
const painel = require("./painel.js");
const { Batalha } = require(path.join(MOTOR, "batalha.js"));

const log = (...a) => console.error("[server]", ...a);

/* ---------------- enquadramento ---------------- */

function enviar(tipo, payload) {
  const corpo = tipo === 1 ? Buffer.from(JSON.stringify(payload), "utf8") : payload;
  const cab = Buffer.alloc(5);
  cab.writeUInt8(tipo, 0);
  cab.writeUInt32LE(corpo.length, 1);
  process.stdout.write(Buffer.concat([cab, corpo]));
}

let pendente = Buffer.alloc(0);
function aoReceber(chunk, tratar) {
  pendente = Buffer.concat([pendente, chunk]);
  for (;;) {
    if (pendente.length < 5) return;
    const tipo = pendente.readUInt8(0);
    const tam = pendente.readUInt32LE(1);
    if (pendente.length < 5 + tam) return;
    const corpo = pendente.subarray(5, 5 + tam);
    pendente = pendente.subarray(5 + tam);
    tratar(tipo, corpo);
  }
}

/* ---------------- estado ---------------- */

const S = {
  dados: null, chefe: null, save: null,
  cfgTime: null, envs: [], tamObs: 0,
  /* Time POR AMBIENTE. A população dá a cada rede o seu próprio build, e cada
   * rede controla uma fatia dos ambientes — então o time não pode ser global.
   * `null` numa posição cai no `cfgTime` comum. */
  cfgPorEnv: [],
  /* dano acumulado por slot, por ambiente. Zera quando o build daquele ambiente
     muda, senão a contribuição de um time contaminaria a decisão sobre outro. */
  contrib: [],
  /* pool de escolhas (Pokémon possuídos + golpes de nível). Fica no servidor
   * porque a geração e a mutação de build vivem no JS: ter uma segunda
   * implementação em Python daria duas verdades que divergem com o tempo. */
  pool: null,
  dificuldade: 1, pocoes: 10, pesos: null, variante: 0, recompensa: "continua",
  semBase: 1, contador: 0,
  /* a semente de cada episódio em curso. O Python já sabe as ações que mandou,
   * então semente + ações do lado dele bastam para reconstruir a luta exata —
   * não preciso guardar log de 64 ambientes o tempo todo. */
  sementeEp: [],
};

function proximaSemente() {
  S.contador += 1;
  return (S.semBase * 1000003 + S.contador) >>> 0;
}

function montarEnv(i) {
  return new Ambiente(S.dados, {
    chefeId: S.chefe.id,
    variante: S.variante,
    cfgTime: (i !== undefined && S.cfgPorEnv[i]) || S.cfgTime,
    dificuldade: S.dificuldade,
    pocoes: S.pocoes,
    pesos: S.pesos,
    recompensa: S.recompensa,
    maxT: 200,
  });
}

/* ---------------- lote binário ---------------- */

/* Arrays contíguos e separados em vez de registros intercalados: do lado do
 * Python cada campo vira um np.frombuffer de uma fatia, sem laço nenhum. */
function montarLote(res) {
  const n = S.envs.length, T = S.tamObs;
  const obs = new Float32Array(n * T);
  const mask = new Uint8Array(n * N_ACOES);
  const rew = new Float32Array(n);
  const done = new Uint8Array(n);
  const cod = new Uint8Array(n);
  const ep = new Float32Array(n * 4);
  /* DUAS sementes de propósito. `sem` é a do episódio a que a observação
   * devolvida pertence — e num passo que fechou episódio isso já é o episódio
   * NOVO, por causa do auto-reset. `semFim` é a do que acabou de terminar, que é
   * a que serve para pedir o replay. Mandar só uma fazia o Python registrar a
   * semente do episódio velho como sendo a do novo: a partir do 2º episódio de
   * cada ambiente, todo replay saía de uma luta diferente da que aconteceu e
   * terminava como "incompleto". */
  const sem = new Uint32Array(n);
  const semFim = new Uint32Array(n);
  const CODIGO = { vitoria: 1, derrota: 2, empate: 3 };

  for (let i = 0; i < n; i++) {
    const r = res[i];
    obs.set(r.obs, i * T);
    mask.set(r.mask, i * N_ACOES);
    rew[i] = r.recompensa || 0;
    done[i] = r.fim ? 1 : 0;
    cod[i] = r.fim ? (CODIGO[r.res] || 0) : 0;
    if (r.fim) {
      ep[i * 4 + 0] = r.retorno;
      ep[i * 4 + 1] = r.turnos;
      ep[i * 4 + 2] = r.fracDano;
      ep[i * 4 + 3] = r.kos;
    }
    sem[i] = r.semente;
    semFim[i] = r.sementeFim || 0;
  }
  return Buffer.concat([
    Buffer.from(obs.buffer), Buffer.from(mask.buffer), Buffer.from(rew.buffer),
    Buffer.from(done.buffer), Buffer.from(cod.buffer), Buffer.from(ep.buffer),
    Buffer.from(sem.buffer), Buffer.from(semFim.buffer),
  ]);
}

function resetar(i) {
  const env = S.envs[i];
  const s = proximaSemente();
  const o = env.reset(s);
  S.sementeEp[i] = s;
  env._retorno = 0;
  return { obs: o.obs, mask: o.mask, recompensa: 0, fim: false, semente: s };
}

/* `gancho` é chamado com o episódio AINDA no estado pós-jogada, antes do
 * auto-reset. Sem isso o painel perderia justamente a última jogada de cada
 * batalha — a que decide — porque `resetar` já trocou os Pokémon de lugar. */
function passo(i, acao, gancho) {
  const env = S.envs[i];
  const contribAntes = env.contrib ? env.contrib.slice() : null;
  const antesLog = gancho ? env.B.log.length : 0;
  const r = env.step(acao);
  env._retorno += r.recompensa;
  if (gancho) gancho(env, r, antesLog);

  if (!r.fim) return { obs: r.obs, mask: r.mask, recompensa: r.recompensa, fim: false, semente: S.sementeEp[i] };

  /* fechou um episódio: estatísticas antes do auto-reset */
  const hpIa = env.ia.reduce((s, m) => s + m.hp, 0);
  /* a contribuição do episódio vai para o acumulador do ambiente, que é a fonte
     da mutação guiada. Fica aqui e não no Python para não mexer no protocolo
     binário do passo, que é o caminho quente. */
  if (env.contrib) {
    if (!S.contrib[i]) S.contrib[i] = [];
    for (let k = 0; k < env.contrib.length; k++) {
      S.contrib[i][k] = (S.contrib[i][k] || 0) + env.contrib[k];
    }
  }
  const fim = {
    recompensa: r.recompensa, fim: true, res: r.info.res,
    retorno: env._retorno, turnos: r.info.turno,
    fracDano: 1 - hpIa / env.hpIaIni,
    kos: env.ia.filter((m) => !m.vivo()).length,
    semente: S.sementeEp[i],
  };
  const novo = resetar(i);
  /* `semente` passa a ser a do episódio novo (o dono da observação devolvida);
   * a do que terminou vai em `sementeFim`. */
  return Object.assign(fim, { obs: novo.obs, mask: novo.mask,
                              sementeFim: fim.semente, semente: novo.semente });
}

/* ---------------- replay ---------------- */

/* Roda de novo UMA batalha com a mesma semente e a mesma lista de ações, agora
 * com verbose, e devolve o log. É o que torna todo "passou" auditável: o número
 * sozinho não permite desconfiar dele, a linha de jogo permite. */
function replay(semente, acoes, dificuldade, iEnv) {
  const env = new Ambiente(S.dados, {
    chefeId: S.chefe.id, variante: S.variante,
    cfgTime: (iEnv !== undefined && S.cfgPorEnv[iEnv]) || S.cfgTime,
    dificuldade: dificuldade != null ? dificuldade : S.dificuldade,
    pocoes: S.pocoes, pesos: S.pesos, recompensa: S.recompensa, maxT: 200,
  });
  env.reset(semente);
  const linhas = [];
  let i = 0, r = null;
  while (!env.fim && i < acoes.length) {
    const p = env.pendente;
    const antes = env.B.log.length;
    const desc = p.tipo === "entrada"
      ? `[entrada] escolheu slot ${acoes[i] - 4}`
      : `[t${p.turno}] ${env.aEu.nome} (${Math.round(env.aEu.pct())}%) vs `
        + `${env.aIa.nome} (${Math.round(env.aIa.pct())}%) → ${nomeAcao(env, acoes[i])}`;
    r = env.step(acoes[i]);
    linhas.push({ acao: desc, recompensa: Number(r.recompensa.toFixed(4)),
                  motor: env.B.log.slice(antes) });
    i++;
  }
  return {
    semente, res: env.fim ? env.resultado.res : "incompleto",
    turnos: env.fim ? env.resultado.turno : env.turnoAtual,
    timeChefe: env.ia.map((m) => ({ nome: m.nome, nivel: m.nivel, item: m.item, hp: m.hp, maxhp: m.maxhp })),
    meuTime: env.meu.map((m) => ({ nome: m.nome, nivel: m.nivel, item: m.item, hp: m.hp, maxhp: m.maxhp,
                                   golpes: m.golpes.map((g) => g.n) })),
    passos: linhas,
  };
}

function nomeAcao(env, a) {
  if (a === 10) return "Poção";
  if (a >= 4) { const m = env.meu[a - 4]; return "trocar para " + (m ? m.nome : "?"); }
  const g = env.aEu && env.aEu.golpes[a];
  return g ? g.n : "golpe " + a;
}

/* ---------------- retrato para o painel ---------------- */

/** a jogada em texto, no mesmo formato do replay (mesma leitura nos dois) */
function descrever(env, a) {
  const p = env.pendente;
  if (!p) return "—";
  if (p.tipo === "entrada") {
    const m = env.meu[a - 4];
    return `entra ${m ? m.nome : "slot " + (a - 4)}`;
  }
  return `turno ${p.turno}: ${nomeAcao(env, a)}`;
}

/* nome do tipo pelo id, usando o C do motor (é quem tem a tabela) */
function nomeTipo(t) {
  const B = S.envs[0] && S.envs[0].B;
  return (B && B.C.nomeTipo(t)) || String(t);
}

function umMon(m, ativo) {
  return {
    nome: m.nome, nivel: m.nivel, hp: m.hp, maxhp: m.maxhp,
    pct: m.maxhp ? Math.max(0, m.hp / m.maxhp) : 0,
    status: m.status || null, item: m.item || null, ativo: !!ativo,
    hab: m.hab || null,
    tiposN: (m.tipos || []).map(nomeTipo),
    golpes: (m.golpes || []).filter(Boolean).map((g) => ({
      n: g.n, pp: g.pp, ppMax: (S.dados.core.moves[g.id] || {}).pp || g.pp,
      /* tipo e classe: o build fica ilegível sem saber o que é físico, especial
         ou status, e sem a cor do tipo não se enxerga a cobertura do time */
      t: nomeTipo(g.t), c: g.c, p: g.p || 0,
    })),
  };
}

function retrato(i, env, desc, r, antesLog) {
  return {
    env: i,
    rede: Math.floor(i / Math.max(1, painel.C.envsPorRede)),
    dificuldade: S.dificuldade,
    turno: env.turnoAtual,
    acao: desc,
    recompensa: Number((r.recompensa || 0).toFixed(4)),
    retorno: Number((env._retorno || 0).toFixed(3)),
    /* as linhas que o MOTOR escreveu nesta jogada: é o que explica o que
       aconteceu, e é o mesmo texto do replay salvo */
    motor: env.B.log.slice(antesLog),
    meu: env.meu.map((m) => umMon(m, m === env.aEu)),
    chefe: env.ia.map((m) => umMon(m, m === env.aIa)),
    fim: r.fim ? { res: r.info.res, turno: r.info.turno } : null,
  };
}

/* ---------------- comandos ---------------- */

async function tratar(tipo, corpo) {
  if (tipo === 2) {
    /* lote de ações: u8 por ambiente */
    const acoes = new Uint8Array(corpo.buffer, corpo.byteOffset, corpo.length);
    const res = [];
    for (let i = 0; i < S.envs.length; i++) {
      if (!painel.observando(i)) { res.push(passo(i, acoes[i])); continue; }
      /* a descrição tem de sair ANTES do step: depois dele `aEu`/`aIa` já são
         os do turno seguinte (ou de outra batalha, se fechou episódio) */
      const env = S.envs[i];
      const desc = descrever(env, acoes[i]);
      res.push(passo(i, acoes[i], (e, r, antes) =>
        painel.publicar(retrato(i, e, desc, r, antes))));
    }
    await painel.freio();
    enviar(2, montarLote(res));
    return;
  }

  const m = JSON.parse(corpo.toString("utf8"));
  switch (m.cmd) {
    case "init": {
      S.dados = carregar();
      S.chefe = acharChefe(S.dados.chefes, m.chefe);
      if (!S.chefe) { enviar(1, { erro: "chefe não encontrado: " + m.chefe }); return; }
      /* Caminho relativo que não existe cai no SAVE_PADRAO.
       *
       * O padrão do lado Python era só o NOME do arquivo, resolvido contra o
       * diretório do servidor — e apontava para uma cópia velha do save. Não dá
       * erro: dá a party de ontem, com um Pokémon a menos e sem as habilidades
       * trocadas, e todo número medido em cima disso é sobre um time que não
       * existe mais. */
      const pedido = path.resolve(m.save || "");
      const caminho = (m.save && fsx.existsSync(pedido)) ? pedido : SAVE_PADRAO;
      if (caminho !== pedido) log(`save "${m.save}" não existe; usando ${caminho}`);
      S.save = lerSave(caminho, S.dados.core);
      S.variante = m.variante || 0;
      S.dificuldade = m.dificuldade != null ? m.dificuldade : 1;
      S.pocoes = m.pocoes === null ? null : (m.pocoes != null ? m.pocoes : 10);
      S.pesos = m.pesos || null;
      S.recompensa = m.recompensa || "continua";
      S.semBase = m.semente || 1;

      if (m.equipe && m.equipe.length) S.cfgTime = m.equipe;
      else if (m.time === "candidatos") {
        const B = new Batalha(S.dados.core, {});
        const cands = candidatos(S.save, S.dados, S.chefe, B);
        S.cfgTime = cands.slice(0, 6);
      } else S.cfgTime = comoEsta(S.save, S.dados, { nivel: m.nivel });

      try {
        const Bp = new Batalha(S.dados.core, {});
        S.pool = pool.montarPool(S.save, S.dados, S.chefe, Bp,
          { comTMs: !!m.comTMs, nivel: m.nivel });
      } catch (e) { log("pool falhou: " + e.message); S.pool = null; }

      const n = m.nEnvs || 64;
      /* `equipes`: um time por ambiente. Se vier menor que nEnvs, repete em
       * ciclo — é o que permite "cada rede com seu build" sem o Python ter de
       * expandir a lista. */
      S.cfgPorEnv = [];
      if (m.equipes && m.equipes.length) {
        for (let i = 0; i < n; i++) S.cfgPorEnv[i] = m.equipes[i % m.equipes.length];
      }
      S.envs = []; S.sementeEp = [];
      for (let i = 0; i < n; i++) S.envs.push(montarEnv(i));
      const o = S.envs[0].reset(1);
      S.tamObs = o.obs.length;
      log(`${n} ambientes · obs ${S.tamObs} · chefe ${S.chefe.nome} · dif ${S.dificuldade}`);
      if (m.painel) {
        painel.iniciar(m.painel);
        painel.metadados({
          chefe: S.chefe.nome, cap: S.chefe.capJog, nEnvs: n,
          envsPorRede: m.envsPorRede || 1,
          dificuldade: S.dificuldade,
        });
      }

      enviar(1, {
        ok: true, tamObs: S.tamObs, nAcoes: N_ACOES, nEnvs: n,
        chefe: { id: S.chefe.id, nome: S.chefe.nome, cap: S.chefe.capJog,
                 clima: S.chefe.clima, duplas: S.chefe.duplas, estagio: S.chefe.estagio,
                 variante: S.variante,
                 cond: variantesDe(S.dados.chefes, S.chefe)[S.variante].cond || null,
                 nVariantes: variantesDe(S.dados.chefes, S.chefe).length },
        jogador: { nome: S.save.nome, tid: S.save.tid, modos: S.save.modos },
        time: S.cfgTime.map((c) => ({
          nome: S.dados.core.species[c.sp].k || S.dados.core.species[c.sp].n,
          nivel: c.lv, item: c.item,
          golpes: c.mv.map((id) => S.dados.core.moves[id] && S.dados.core.moves[id].n),
        })),
        timeChefe: S.envs[0].ia.map((x) => ({ nome: x.nome, nivel: x.nivel, item: x.item })),
        pool: S.pool ? {
          nivel: S.pool.nivel,
          mons: S.pool.mons.map((x) => ({ nome: x.nome, bst: x.bst, origem: x.origem,
                                          nGolpes: x.golpes.length })),
        } : null,
      });
      return;
    }
    case "reset": {
      const res = [];
      for (let i = 0; i < S.envs.length; i++) res.push(resetar(i));
      enviar(2, montarLote(res));
      return;
    }
    case "dificuldade": {
      S.dificuldade = m.valor;
      /* ambientes novos para a dificuldade nova; os episódios em curso são
       * descartados de propósito — misturar dois degraus do currículo no mesmo
       * lote sujaria a estatística de taxa de vitória */
      S.envs = S.envs.map((_, i) => montarEnv(i));
      const res = [];
      for (let i = 0; i < S.envs.length; i++) res.push(resetar(i));
      log("dificuldade →", S.dificuldade);
      enviar(2, montarLote(res));
      return;
    }
    case "builds": {
      /* n builds sorteados do pool. Devolve o build (opaco para o Python), o cfg
       * que o Ambiente consome e uma descrição legível para o placar. */
      if (!S.pool) { enviar(1, { erro: "pool não montado" }); return; }
      let sem = (m.semente || 1) >>> 0;
      const rnd = () => { sem = (sem * 1664525 + 1013904223) >>> 0; return sem / 4294967296; };
      const out = [];
      /* `gulosos` primeiros indivíduos saem do build guloso (com ruído crescente
       * para não serem cópias), o resto é sorteado. Dá à seleção material bom e
       * diversidade ao mesmo tempo. */
      const nGulosos = m.gulosos || 0;
      const Bp = new Batalha(S.dados.core, {});
      for (let i = 0; i < (m.n || 1); i++) {
        const b = i < nGulosos
          ? pool.buildGuloso(S.pool, S.dados, S.chefe, Bp, rnd, i === 0 ? 0 : i)
          : pool.buildAleatorio(S.pool, rnd);
        out.push({ build: b, cfg: pool.paraCfg(b, S.pool, S.dados),
                   descr: pool.descrever(b, S.pool, S.dados.core) });
      }
      enviar(1, { builds: out });
      return;
    }
    case "mutar": {
      if (!S.pool) { enviar(1, { erro: "pool não montado" }); return; }
      let sem = (m.semente || 1) >>> 0;
      const rnd = () => { sem = (sem * 1664525 + 1013904223) >>> 0; return sem / 4294967296; };
      /* `envs` = os ambientes daquele indivíduo. A soma do que cada slot causou
         neles diz quem trabalha, e a mutação troca com mais chance quem menos
         contribui. Sem isso a escolha é uniforme e um passageiro fica para
         sempre. */
      let contrib = null;
      if (Array.isArray(m.envs) && m.envs.length) {
        contrib = [];
        for (const i of m.envs) {
          const c = S.contrib[i];
          if (!c) continue;
          for (let k = 0; k < c.length; k++) contrib[k] = (contrib[k] || 0) + c[k];
        }
        if (!contrib.length) contrib = null;
      }
      const b = pool.mutar(m.build, S.pool, rnd, m.forca || 1, contrib);
      enviar(1, { build: b, cfg: pool.paraCfg(b, S.pool, S.dados),
                  descr: pool.descrever(b, S.pool, S.dados.core) });
      return;
    }
    case "equipes": {
      /* troca os builds em voo: é como a seleção/mutação da população entra em
       * vigor sem reiniciar o processo. Episódios em curso são descartados de
       * propósito — misturar build velho e novo sujaria a estatística. */
      const n = S.envs.length;
      S.cfgPorEnv = [];
      for (let i = 0; i < n; i++) S.cfgPorEnv[i] = m.equipes[i % m.equipes.length];
      S.envs = S.envs.map((_, i) => montarEnv(i));
      S.contrib = [];          /* build novo, contribuição nova */
      const res = [];
      for (let i = 0; i < n; i++) res.push(resetar(i));
      log(`equipes trocadas (${m.equipes.length} builds)`);
      enviar(2, montarLote(res));
      return;
    }
    case "painel": {
      /* o Python é quem sabe o placar e qual rede é a melhor; o servidor só
         repassa. Chamado raro (uma vez por avaliação), não por passo. */
      painel.metadados(m.meta || {});
      enviar(1, { ok: true });
      return;
    }
    case "replay":
      enviar(1, replay(m.semente, m.acoes, m.dificuldade, m.env));
      return;
    case "fim":
      process.exit(0);
      return;
    default:
      enviar(1, { erro: "comando desconhecido: " + m.cmd });
  }
}

/* Fila serial: `tratar` agora é assíncrona (o freio do painel espera), e dois
 * comandos em voo ao mesmo tempo intercalariam frames no stdout. O enquadramento
 * em `aoReceber` continua síncrono, e as views de `corpo` seguem válidas porque
 * `Buffer.concat` cria um buffer novo em vez de mutar o antigo. */
let fila = Promise.resolve();
process.stdin.on("data", (c) => aoReceber(c, (t, b) => {
  fila = fila.then(() => tratar(t, b)).catch((e) => log("erro: " + (e && e.stack)));
}));
process.stdin.on("end", () => process.exit(0));
log("pronto, aguardando init");
