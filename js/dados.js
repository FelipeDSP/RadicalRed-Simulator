/* dados.js — carrega os dados do monotype-app e monta o Otimizador.
 *
 * Espelha o que o `app/app.js` faz na linha 580:
 *   new Otimizador(core, areas, pools, itens, chefes, raids)
 * Centralizado aqui porque o arena, o teste de equivalência e o servidor todos
 * precisam da mesma montagem, e errar a ordem dos seis argumentos dá um erro
 * silencioso (o otimizador aceita e só falha fundo, na escolha de golpes).
 */
const path = require("path");

/* Os três caminhos externos, sobrescrevíveis por variável de ambiente.
 *
 * O padrão é o layout desta máquina (`teste/rl-arena` ao lado de
 * `monotype-app/`). Num clone só deste repositório o `monotype-app` não existe
 * — ele é um projeto separado e não sobe aqui —, então sem a sobrescrita o
 * require falharia com um "Cannot find module" sem explicação. Com ela:
 *
 *     RR_MOTOR=/caminho/motor RR_DADOS=/caminho/dados node js/ler-save.js
 */
const fora = (env, rel) => (process.env[env]
  ? path.resolve(process.env[env])
  : path.resolve(__dirname, rel));

const DADOS = fora("RR_DADOS", "../../monotype-app/dados");
const MOTOR = fora("RR_MOTOR", "../../monotype-app/motor");
/* Save da run em curso. Um lugar só para não haver duas respostas sobre qual é a
   run atual; os scripts aceitam outro caminho por argumento. */
/* A run DE VERDADE é a do mGBA. A cópia que vivia aqui dentro era de 09/12 e
   ficou para trás: a party já não tem Lanturn (tem Feraligatr), a ordem mudou e
   quatro Pokémon tiveram a habilidade trocada pelo item do jogo. Medir no
   arquivo errado não dá erro nenhum — dá número errado, que é pior. */
const SAVE_PADRAO = fora("RR_SAVE",
  "../../mgba/PKM Radical Red [PT-BR] Golpes em Português.sav");

/* aiFlags reais, extraídas da ROM em 09/12/2026 (gTrainers 0x0823EAC8, stride
 * 0x28, campo +0x1C). Dos 137 chefes do índice: 78 usam 0x7 e 58 usam 0x1.
 * Isso importa: `AIScript_SemiSmart` devolve a nota intacta quando o bit 0x4
 * (CHECK_GOOD_MOVE) está ligado — provado desmontando 0x090D6998 — então para os
 * 78 com 0x7 ele é inerte, mas para os 58 com 0x1 ele RODA. Fixar 0x7 para todo
 * mundo, como eu fazia, modelava esses 58 errado. Os líderes de ginásio (414
 * Brock, 415 Misty, 416 Surge, 417 Erika, 418 Koga, 419 Blaine, 420 Sabrina,
 * 74 Clair) são todos 0x7. Regerar com `python rom/ia_rom.py --flags`. */
const AI_FLAGS = require("../rom/ai-flags.json").flags;

/** aiFlags da ROM para este treinador; 0x7 se o id não estiver mapeado */
function flagsDoChefe(id) {
  const f = AI_FLAGS[String(id)];
  return f === undefined ? 0x7 : f;
}

/* Prioridade negativa vem como u8 no rr-core.json: Counter é 251 (e não -5),
 * Trick Room 249 (-7), Whirlwind/Roar/Dragon Tail 250 (-6). São 15 golpes.
 * O `batalha.js` ordena os lances por `y.pr - x.pr`, então sem corrigir esses
 * golpes viram a prioridade MAIS ALTA em vez da mais baixa — Counter e Mirror
 * Coat agindo antes do adversário, Trick Room antes de tudo.
 *
 * Descoberto em 09/12/2026 comparando o `gBattleMoves` da ROM (0x091521D0,
 * stride 12, prioridade em +7 como s8) contra o JSON: com a correção, os 8
 * campos batem em 1003/1003 golpes. 16 chefes do índice usam um desses golpes
 * (a maioria Teleport, que o motor descarta; os reais são Trick Room da Tyra e
 * Mirror Coat do Ramiro).
 *
 * Corrigido aqui, na carga, e não no arquivo dele: o `rr-core.json` é do app de
 * monotype e o APK depende dele. */
function corrigirPrioridades(core) {
  let n = 0;
  for (const m of Object.values(core.moves)) {
    if (typeof m.pr === "number" && m.pr > 127) { m.pr -= 256; n++; }
  }
  return n;
}

function carregar() {
  const core = require(path.join(DADOS, "rr-core.json"));
  corrigirPrioridades(core);
  const areas = require(path.join(DADOS, "rr-areas.json"));
  const pools = require(path.join(DADOS, "rr-pools.json"));
  const itens = require(path.join(DADOS, "rr-itens.json"));
  const chefes = require(path.join(DADOS, "rr-chefes.json"));
  const raids = require(path.join(DADOS, "rr-raids.json"));
  const { Otimizador } = require(path.join(MOTOR, "otimizador.js"));
  const otim = new Otimizador(core, areas, pools, itens, chefes, raids);
  return { core, areas, pools, itens, chefes, raids, otim };
}

/**
 * Todos os chefes que casam com a chave, do melhor para o pior palpite.
 *
 * Casar por substring e pegar o primeiro é uma armadilha séria: `"Surge"` casava
 * com **"Bugsy Route 25 · Post Lt. Surge"** (id 47, cap 28, chuva permanente)
 * antes de casar com "Lt. Surge Gym Leader" (id 416, cap 36, terreno elétrico),
 * porque o Bugsy vem antes no índice. Treinaria contra o chefe errado, com o cap
 * errado e no clima errado, sem erro nenhum aparecer. Daí a ordenação por
 * qualidade do casamento, e daí `acharChefes` existir no plural: quem chama
 * precisa poder ver que havia ambiguidade.
 */
function acharChefes(chefes, chave) {
  if (chave == null) return [];
  const n = Number(chave);
  if (!Number.isNaN(n)) return chefes.filter((c) => c.id === n);

  const alvo = String(chave).trim().toLowerCase();
  const nota = (c) => {
    const nome = (c.nome || "").toLowerCase();
    if (!nome.includes(alvo)) return -1;
    let p = 0;
    if (nome === alvo) p += 100;
    if (nome === `${alvo} gym leader`) p += 90;
    if (/gym leader/.test(nome)) p += 40;
    if (nome.startsWith(alvo)) p += 30;
    if (new RegExp(`\\b${alvo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(nome)) p += 10;
    /* nome mais curto é o mais canônico: "Lt. Surge Gym Leader" ganha de
       "Bugsy Route 25 · Post Lt. Surge" */
    p -= nome.length / 100;
    return p;
  };
  return chefes.filter((c) => nota(c) >= 0).sort((a, b) => nota(b) - nota(a));
}

/** o melhor palpite para a chave, ou null */
function acharChefe(chefes, chave) {
  return acharChefes(chefes, chave)[0] || null;
}

/** variantes do MESMO treinador (mesmo id), que diferem só na condição de campo */
function variantesDe(chefes, chefe) {
  return chefes.filter((c) => c.id === chefe.id);
}

module.exports = { carregar, acharChefe, acharChefes, variantesDe, flagsDoChefe,
                   corrigirPrioridades,
                   AI_FLAGS, DADOS, MOTOR, SAVE_PADRAO };
