/* servidor-mgba.js — responde ao mGBA o que a rede treinada faria.
 *
 * O `rom/rede-joga.lua` escreve o estado da batalha em `ponte/pedido.txt`; isto
 * lê, reconstrói a observação do treino com o motor de verdade (ver
 * `js/conselho.js`), roda a rede e grava a ação em `ponte/resposta.txt`.
 *
 * POR QUE ARQUIVO E NÃO SOCKET: o Lua do mGBA tem `io`, e não tem sockets. Um
 * arquivo por decisão (uma por turno) é folgado de sobra, e tem a vantagem de
 * deixar rastro — depois de uma luta, `ponte/` é o log completo do que a rede
 * viu e decidiu, que é o que se audita quando ela joga mal.
 *
 * O número de sequência existe porque leitura e escrita podem se cruzar: o Lua
 * só aceita uma resposta cujo `seq` seja o do pedido que ele acabou de fazer.
 * Sem isso, uma resposta velha seria obedecida como se fosse nova.
 *
 *     node js/servidor-mgba.js [chefe] [rede.json]
 */
const fs = require("fs");
const path = require("path");
const { carregar, acharChefe, SAVE_PADRAO } = require("./dados.js");
const { lerSave } = require("./save.js");
const { comoEsta } = require("./time.js");
const { Rede } = require("./rede.js");
const { Conselheiro } = require("./conselho.js");

/* Só olha argv quando é o programa principal. Importado como biblioteca (pelo
   ponte.test.js), argv são os argumentos de QUEM importou — e isso montou o
   conselheiro para "Kid Saffron City" em vez do Surge, derrubando a
   concordância para 52% com um sintoma que parecia erro de protocolo. */
const DIRETO = require.main === module;
const CHEFE = (DIRETO && process.argv[2]) || process.env.RR_CHEFE || "Surge";
const REDE = path.resolve((DIRETO && process.argv[3]) || path.join(__dirname, "../rede-surge-92.json"));
const DIR = path.join(__dirname, "../ponte");
const PEDIDO = path.join(DIR, "pedido.txt");
const RESPOSTA = path.join(DIR, "resposta.txt");
const DIARIO = path.join(DIR, "diario.jsonl");

if (DIRETO) {
fs.mkdirSync(DIR, { recursive: true });
for (const f of [PEDIDO, RESPOSTA]) { try { fs.unlinkSync(f); } catch (e) { /* já não existe */ } }
}

const dados = carregar();
const core = dados.core;
const chefe = acharChefe(dados.chefes, CHEFE);
const rede = Rede.carregar(REDE);
/* O TIME tem de ser o da rede, não a party por padrão.
 *
 * Cada rede é treinada com UM build e não generaliza: medido, a rede de 98%
 * faz 93,3% com o build dela e 0,0% com a party; a de 92% faz 88,0% com a
 * party e 0,0% com o outro build. A diagonal é limpa dos dois lados.
 *
 * Então rodar rede e time trocados não degrada um pouco — zera. E o sintoma
 * seria "a rede joga mal no jogo real", que é exatamente a conclusão errada.
 * Por isso `--equipe` existe e o cabeçalho sempre diz qual time está em uso. */
const EQUIPE = (DIRETO && process.argv[4]) || process.env.RR_EQUIPE || null;
const meuTime = EQUIPE
  ? JSON.parse(fs.readFileSync(path.resolve(EQUIPE), "utf-8"))
  : comoEsta(lerSave(SAVE_PADRAO, core), dados);
/* RR_PLANEJAR=K: cada decisão sai de K continuações Monte Carlo por ação a partir
   do estado lido da RAM (js/planejar.js); a rede vira a política de continuação. */
let planejador = null;
if (process.env.RR_PLANEJAR) {
  const { Planejador } = require("./planejar.js");
  planejador = new Planejador(dados, acharChefe(dados.chefes, CHEFE), meuTime, rede, +process.env.RR_PLANEJAR || 24);
  console.log(`planejador ligado: ${planejador.k} amostras por ação`);
}
const conselheiro = new Conselheiro(dados, CHEFE, rede, { cfgTime: meuTime, planejador });

/* RETRATO INTOCADO dos dois times, tirado antes de qualquer sincronização.
 *
 * `conselheiro.env.meu` e `.ia` são o BUFFER de trabalho: a cada decisão eles
 * são sobrescritos com o estado que veio da RAM. Usá-los também como "o time
 * original, em HP cheio" fazia o HP da decisão anterior vazar para os Pokémon
 * que ainda não tinham pisado no campo. O sintoma era bonito de enganador: a
 * primeira batalha batia 100% e as seguintes caíam para 74%. */
const BASE_MEU = conselheiro.env.meu.map((m) => cruDeMon(m));
const BASE_IA = conselheiro.env.ia.map((m) => cruDeMon(m));

const espec = JSON.parse(fs.readFileSync(REDE, "utf-8"));
if (DIRETO) {
console.log(`chefe:  ${chefe.nome}`);
console.log(`rede:   ${path.basename(REDE)} · ${espec.passos ? espec.passos.toLocaleString("pt-BR") : "?"} passos`
  + (espec.aval && espec.aval.vitoria != null
     ? ` · ${(100 * espec.aval.vitoria).toFixed(1)}% no simulador` : ""));
console.log(`time:   ${EQUIPE ? path.basename(EQUIPE) : "a party do save"}`);
  for (const c of meuTime) {
    const e = core.species[c.sp];
    console.log(`          ${((e && (e.k || e.n)) || c.sp).padEnd(22)} nv${c.lv}  `
      + c.mv.map((m) => (core.moves[m] || {}).n || m).join(", "));
  }
console.log(`ponte:  ${DIR}`);
console.log("esperando o mGBA...\n");
}

const nomeEsp = (sp) => { const s = core.species[sp]; return (s && (s.k || s.n)) || `?${sp}`; };

/* "sp|lv|atk|def|spe|spa|spd|golpes|pp|hab|t1|t2|stages|hp|maxhp|item|status|sub" */
function lerMon(txt) {
  const c = txt.split("|");
  if (c.length < 19) return null;
  const stg = c[12].split(".").map(Number);
  return {
    sp: +c[0], lv: +c[1],
    st: { atk: +c[2], def: +c[3], spe: +c[4], spa: +c[5], spd: +c[6] },
    mv: c[7].split(".").map(Number).filter((x) => x > 0),
    pp: c[8].split(".").map(Number),
    hab: core.abilities[+c[9]] || null,
    tipos: [+c[10], +c[11]],
    /* a ROM guarda 6 como neutro; o motor usa 0. Ordem gen 3:
       [hp, atk, def, VEL, spa, spd, acerto, evasão] */
    stages: { atk: stg[1] - 6, def: stg[2] - 6, spe: stg[3] - 6,
              spa: stg[4] - 6, spd: stg[5] - 6 },
    hp: +c[13], maxhp: +c[14],
    item: core.items[+c[15]] || null,
    status: c[16] || null,
    substituto: +c[17] ? 1 : 0,
    /* Posto quando o Pokémon ENTRA em campo e decrementado a cada turno. Não é
       estado da ROM, é do motor — mas entra na MÁSCARA de ações legais, então
       sem ele a rede acha que pode trocar quando não pode. Explicava 3 das 4
       divergências que sobravam, todas em Flip Turn (golpe de pivô). O Lua
       rastreia sozinho: basta notar quando o ativo muda. */
    cooldownTroca: +c[18] || 0,
    /* campo 19: o item ja foi consumido (Unburden). O Lua infere: o Pokemon
       apareceu com item e agora esta sem. Sem isto a velocidade da Hawlucha da
       Erika sai pela metade na observacao. */
    itemConsumido: c[19] === "1",
  };
}

/* Preenche o banco com o time CONHECIDO, em HP cheio, para quem ainda não pisou
 * no campo. É o que um jogador humano também assume — e é exatamente o que a
 * rede viu no treino, onde o time é conhecido desde o turno 1. */
function completar(vistos, conhecidos, fabricar) {
  const out = [];
  const usados = new Set();
  for (const c of conhecidos) {
    const v = vistos.find((x) => x.sp === c.sp && !usados.has(x));
    if (v) { usados.add(v); out.push(v); } else out.push(fabricar(c));
  }
  /* quem apareceu e não estava no time conhecido entra como está: é informação
     de verdade, e esconder seria mentir para a rede */
  for (const v of vistos) if (!usados.has(v)) out.push(v);
  return out.slice(0, 6);
}

function montarResposta(txt) {
  const linhas = txt.trim().split(/\r?\n/);
  const seq = +linhas[0];
  const bloco = (p) => {
    const l = linhas.find((x) => x.startsWith(p));
    if (!l) return [];
    const resto = l.slice(p.length).trim();
    return resto ? resto.split("@").map(lerMon).filter(Boolean) : [];
  };
  const vistosMeu = bloco("MEU ");
  const vistosIa = bloco("IA ");
  const num = (p, pad) => {
    const l = linhas.find((x) => x.startsWith(p));
    return l ? +l.slice(p.length).trim() : pad;
  };
  const ativos = (linhas.find((x) => x.startsWith("ATIVO ")) || "").split(/\s+/);
  const spAtivoMeu = +ativos[1], spAtivoIa = +ativos[2];

  /* times conhecidos: dos retratos intocados, nunca do buffer de trabalho */
  let meu = completar(vistosMeu, BASE_MEU, (c) => clonar(c)).filter(Boolean);
  /* A ORDEM REAL DA PARTY, quando o Lua a manda ("PARTY sp.hp,sp.hp,...").
   *
   * Sem ela o time ficava na ordem do JSON da rede, e `acao - 4` era um slot
   * DESSA ordem — que o Lua aplicava na tela do time do jogo, onde a ordem é
   * outra. Com a party do jogo em mãos, o slot k passa a ser o slot k do jogo,
   * e o HP da reserva deixa de ser suposição ("quem não entrou está cheio"):
   * é o número que a RAM tem. */
  const partyTxt = linhas.find((x) => x.startsWith("PARTY "));
  if (partyTxt) {
    const party = partyTxt.slice(6).trim().split(",").filter(Boolean)
      .map((p) => { const [sp, hp] = p.split("."); return { sp: +sp, hp: +hp }; });
    const sobra = meu.slice();
    const alinhado = [];
    for (const slot of party) {
      const i = sobra.findIndex((m) => m.sp === slot.sp);
      let m = i >= 0 ? sobra.splice(i, 1)[0] : null;
      if (!m) {
        /* espécie que o JSON não previa: entra pelo retrato base de quem for,
           senão a rede não a enxerga */
        const base = BASE_MEU.find((b) => b.sp === slot.sp);
        if (base) m = clonar(base);
      }
      if (!m) continue;
      /* o ativo e quem já apareceu têm HP do gBattleMons; a reserva, só daqui */
      if (!vistosMeu.some((v) => v.sp === m.sp)) m.hp = Math.min(m.maxhp, slot.hp);
      alinhado.push(m);
    }
    if (alinhado.length) meu = alinhado.slice(0, 6);
  }
  const ia = completar(vistosIa, BASE_IA, (c) => clonar(c)).filter(Boolean);

  const estado = {
    meu, ia,
    ativoMeu: Math.max(0, meu.findIndex((m) => m.sp === spAtivoMeu)),
    ativoIa: Math.max(0, ia.findIndex((m) => m.sp === spAtivoIa)),
    turno: num("TURNO ", 0),
    pocoes: num("POCOES ", 10),
    /* `entrada` vem do Lua (seu ativo com 0 de HP), não é inferido aqui: a
       inferência que eu tinha era sempre falsa, porque o ativo está sempre na
       lista. */
    entrada: num("ENTRADA ", 0) === 1,
  };

  const r = conselheiro.decidir(estado);
  return { seq, r, estado };
}

/* cópia profunda do bastante: o retrato não pode ser alterado por quem o usa */
function clonar(c) {
  return Object.assign({}, c, {
    st: Object.assign({}, c.st), mv: c.mv.slice(), pp: c.pp.slice(),
    tipos: c.tipos.slice(), stages: Object.assign({}, c.stages),
  });
}

function cruDeMon(m) {
  return {
    sp: m.sp, lv: m.nivel,
    st: { atk: m.st.atk, def: m.st.def, spe: m.st.spe, spa: m.st.spa, spd: m.st.spd },
    mv: m.golpes.filter(Boolean).map((g) => g.id),
    pp: m.golpes.filter(Boolean).map((g) => g.pp),
    hab: m.hab, item: m.item, tipos: m.tipos,
    hp: m.hp, maxhp: m.maxhp, status: m.status,
    stages: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0 },
  };
}

let ultimoSeq = -1;
function tentar() {
  let txt;
  try { txt = fs.readFileSync(PEDIDO, "utf-8"); } catch (e) { return; }
  if (!txt.includes("FIM")) return;             /* escrita pela metade */
  const seq = +txt.trim().split(/\r?\n/)[0];
  if (!seq || seq === ultimoSeq) return;

  let out;
  try {
    out = montarResposta(txt);
  } catch (e) {
    console.error(`  erro ao processar seq ${seq}: ${e.message}`);
    ultimoSeq = seq;
    return;
  }
  ultimoSeq = out.seq;
  /* O mGBA só mostra o que vier daqui, então vai o quadro inteiro do turno:
     quem está em campo dos dois lados com HP, quantos restam, e a recomendação
     com a confiança. Antes voltava só o nome do golpe e ele tinha de adivinhar
     o resto olhando a tela. */
  const e0 = out.estado;
  const meuA0 = e0.meu[e0.ativoMeu], iaA0 = e0.ia[e0.ativoIa];
  const pc = (m) => Math.round(100 * m.hp / m.maxhp);
  const linha = `T${e0.turno} ${nomeEsp(meuA0.sp)} ${pc(meuA0)}%`
    + `(${e0.meu.filter((m) => m.hp > 0).length}/6)`
    + ` vs ${nomeEsp(iaA0.sp)} ${pc(iaA0)}%`
    + `(${e0.ia.filter((m) => m.hp > 0).length}/6)`
    + `${e0.entrada ? " [QUEM ENTRA]" : ""}`
    + ` >>> ${out.r.nome} (${(100 * out.r.prob).toFixed(0)}%)`
    + (out.r.alternativas[1]
       ? ` | 2a ${out.r.alternativas[1].nome} (${(100 * out.r.alternativas[1].v).toFixed(0)}%)`
       : "");
  /* Confiança baixa é informação, não detalhe.
     Numa decisão em que a rede ficou 52% contra 46%, o "conselho" é cara ou
     coroa — e quem lê a linha não tem como saber disso sem o aviso. Aconteceu:
     ela sugeriu Flip Turn com 52% num turno em que o Swampert morria antes de
     usar o golpe, e a segunda opção (trocar) era a certa. */
  const aviso = out.r.prob < 0.6 ? "   <<< INCERTA, pense junto" : "";
  /* Formato em LINHAS, nao tudo numa so.
     Antes era `seq acao texto`, e o texto do turno tem espacos e numeros —
     "T5 Urshifu 100%(6/6) vs ...". O casamento no Lua as vezes agarrava um
     pedaco do fim em vez da linha inteira, e o console imprimia so "Detect".
     Com o texto numa linha propria nao ha o que confundir. */
  fs.writeFileSync(RESPOSTA, out.seq + ' ' + out.r.acao + '\n' + (linha + aviso) + '\nFIM\n', 'utf-8');

  const e = out.estado;
  const meuA = e.meu[e.ativoMeu], iaA = e.ia[e.ativoIa];
  console.log(`#${out.seq}  ${nomeEsp(meuA.sp)} ${Math.round(100 * meuA.hp / meuA.maxhp)}%`
    + `  vs  ${nomeEsp(iaA.sp)} ${Math.round(100 * iaA.hp / iaA.maxhp)}%`
    + `${e.entrada ? "  [escolhendo quem entra]" : ""}`);
  console.log(`      -> ${out.r.nome}   (${(100 * out.r.prob).toFixed(0)}% de confiança, `
    + `valor ${out.r.valor.toFixed(2)})`);
  for (const alt of out.r.alternativas.slice(1)) {
    console.log(`         ${(100 * alt.v).toFixed(0).padStart(3)}%  ${alt.nome}`);
  }
  fs.appendFileSync(DIARIO, JSON.stringify({
    seq: out.seq, quando: new Date().toISOString(),
    acao: out.r.acao, nome: out.r.nome, prob: out.r.prob, valor: out.r.valor,
    estado: e,
  }) + "\n", "utf-8");
}

module.exports = { montarResposta };

/* só vira servidor quando chamado direto; importado, serve de biblioteca para
   o ponte.test.js exercitar o mesmo caminho sem subir processo nenhum */
if (require.main === module) setInterval(tentar, 50);
