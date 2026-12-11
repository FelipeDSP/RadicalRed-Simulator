/* env.js — ambiente de aprendizado por reforço em volta do motor do monotype-app.
 *
 * O `Batalha.rodar()` do motor é um laço FECHADO: ele roda a luta inteira por
 * conta própria e chama `politica(...)` de volta a cada turno. Para RL eu preciso
 * do contrário — dar UMA ação e receber o estado seguinte. A inversão de controle
 * é feita com um gerador: `_laco()` espelha o `rodar()` e, no ponto exato em que
 * o original chamaria a política, faz `yield` e espera a ação.
 *
 * ATENÇÃO À MANUTENÇÃO: `_laco()` é um espelho do `Batalha.rodar()`. Se o
 * `batalha.js` mudar o laço de turno, isto desencontra. Quem protege disso é o
 * `equiv.test.js`, que roda a MESMA luta com a MESMA semente pelos dois caminhos
 * e exige log idêntico. Rodar esse teste depois de mexer no motor.
 *
 * Ordem das chamadas ao rng é preservada de propósito (ctx → IA decide → ação do
 * jogador → ordenação dos lances): mudar essa ordem muda a sequência sorteada e
 * quebra tanto a equivalência quanto a reprodutibilidade do replay.
 */
const path = require("path");
const MOTOR = path.resolve(__dirname, "../../monotype-app/motor");
const { Batalha, Mon } = require(path.join(MOTOR, "batalha.js"));
const { Campo, campoDoChefe } = require(path.join(MOTOR, "campo.js"));
const { Otimizador } = require(path.join(MOTOR, "otimizador.js"));
const { criarRng } = require("./rng.js");
const correcoes = require("./correcoes.js");
const { flagsDoChefe } = require("./dados.js");
const { calibrada } = require("./ia-calibrada.js");
const { mapearMegas, formaMega } = require("./mega.js");
const terreno = require("./terreno.js");

/* ---------------- espaço de ações ---------------- */
/* Índice fixo e estável. Trocar é indexado pelo SLOT DO TIME (0..5), não pela
 * posição no banco: se fosse pelo banco, o significado da ação 4 mudaria toda
 * vez que alguém desmaiasse, e a rede teria de reaprender o que ela quer dizer. */
const A_GOLPE = 0;     // 0..3
const A_TROCA = 4;     // 4..9  → slot de time 0..5
const A_ITEM = 10;     // poção
const N_ACOES = 11;

/* Golpes que tiram o usuário de campo depois de causar dano. São só estes três
 * entre os de dano: os de status com o mesmo efeito (Baton Pass, Parting Shot,
 * Teleport, Chilly Reception, Shed Tail) já caem fora pelo `golpes.suportado()`,
 * que exige entrada na tabela EFEITO. */
const PIVO = new Set(["U-turn", "Volt Switch", "Flip Turn"]);

const STATUS = ["brn", "par", "psn", "tox", "slp", "frz"];
const CLIMAS = ["chuva", "sol", "areia", "neve", "solExtremo", "ventoDelta"];
const TERRENOS = ["eletrico", "grama", "psiquico", "nevoa"];

class Ambiente {
  /**
   * @param {object} dados  resultado de dados.carregar()
   * @param {object} cfg
   *   cfg.chefeId    id do treinador (campo `id` do índice de chefes)
   *   cfg.cfgTime    6 configs de Mon do jogador (como o otimizador monta)
   *   cfg.dificuldade 0..1 — currículo: 0 = chefe enfraquecido, 1 = chefe real
   *   cfg.pocoes     nº de poções (null desliga)
   *   cfg.maxT       teto de turnos
   */
  constructor(dados, cfg) {
    const core = dados.core;
    this.D = core;
    this.dados = dados;
    this.chefes = dados.chefes;
    this.cfg = Object.assign({ dificuldade: 1, pocoes: 10, maxT: 200, trocaForcada: true,
      /* flagsIA: null = usa a flag REAL da ROM para este treinador (ver
       * dados.js). Fixar 0x7 estava errado para 58 dos 137 chefes do índice.
       * iaAlt substitui a IA inteira — serve para medir quanto a resposta
       * depende do port da IA estar certo (ver sensibilidade.js). */
      flagsIA: null, iaAlt: null,
      /* A IA calibrada passa a ser o PADRÃO: ela é medidamente mais fiel
       * (48,8% contra 32,6% de acerto de golpe, empates 1,51 contra 3,73 onde a
       * ROM dá 1,25). Treinar contra a antiga é treinar contra um adversário que
       * sorteia. `iaCalibrada: false` volta para a do motor — é o que o
       * equiv.test usa, porque lá o objetivo é espelhar o motor, não superá-lo. */
      iaCalibrada: true,
      /* Mega Evolução do chefe. O motor do app não a implementa, e o log de
       * batalha real mostra chefes mega-evoluindo (Ampharos do Surge, Altaria da
       * Whitney). São 94 Pokémon de chefe afetados. `mega: false` desliga, e é
       * o que o equiv.test usa. */
      mega: true,
      /* Golpes com regra própria de terreno (Rising Voltage dobra no elétrico,
       * etc.). `terreno: false` desliga, e é o que o equiv.test usa. */
      terreno: true,
      /* Freeze-Dry conta 2x contra Water (regra do golpe, medida na ROM). O motor
       * aplica os 0,5x da tabela de Ice. `freezeDry: false` desliga, e é o que o
       * equiv.test usa. */
      freezeDry: true,
      /* Sharpness: 1,5x em golpe de corte. O motor não tem a habilidade, e o
       * comparador de dano mostrou o motor em 1/1,5 contra a ROM nos três
       * golpes do Kleavor e no Tachyon Cutter do Iron Crown. A lista dos 29
       * golpes de corte foi medida na própria ROM (rom/sondar-habilidade.py).
       * `sharpness: false` desliga, e é o que o equiv.test usa. */
      sharpness: true,
      /* Sturdy (sobrevive com 1 HP de HP cheio) e a família de pinça
       * (Overgrow/Blaze/Torrent/Swarm, 1,5x no tipo abaixo de 1/3 de HP). As
       * cinco têm ZERO ocorrências no motor. Pesam na Erika: ela abre com
       * Ogerpon de Sturdy e tem Sceptile de Overgrow. `sturdy: false` e
       * `pinca: false` desligam, e é o que o equiv.test usa. */
      sturdy: true,
      pinca: true,
      /* Máscara do Ogerpon (x1,2 e Ivy Cudgel pelo tipo da forma) e Punk Rock
       * (x1,3 em som). Medidos na ROM pelo rom/comparar-build.py. A Erika abre
       * com o Ogerpon e tem Toxtricity. `mascara: false` / `punkRock: false`. */
      mascara: true,
      punkRock: true,
      /* Berries de resistência que o motor não tem (Rindo). O dono tem dez e a
       * Erika é Grass. `berries: false` desliga. */
      berries: true,
      /* Secret Sword/Psyshock pela Defesa do alvo; Grassy Seed (+1 Def no
       * terreno) e Unburden (velocidade ×2 após consumir o item). Os três
       * medidos na luta REAL contra a Erika (11/12): a Hawlucha fechou a luta
       * com eles, e o Keldeo rendia metade do previsto. */
      golpesDef: true,
      sementes: true,
      /* Troca de Pokémon da IA: o ShouldSwitch do CFRU inteiro (14 checagens;
       * o motor tem 2) + ShouldPivot. Medido em 17 lutas reais contra a Erika:
       * 32 trocas voluntárias dela, zero previstas pelo motor. `troca: false`
       * desliga, e é o que o equiv.test usa. */
      troca: true,
      /* Frostbite (o RR não tem congelamento: quem leva age normal, perde 1/16
       * por turno e tem o dano especial pela metade) e o tipo medido do Hidden
       * Power dos chefes. Os dois vieram do log das lutas reais de 11/12. */
      frostbite: true,
      hiddenPower: true,
      /* "continua" (padrão) ou "degraus" (a versão por faixas) */
      recompensa: "continua" }, cfg);
    this._megas = mapearMegas(core);
    this.otim = dados.otim;
    /* Um mesmo treinador aparece em VÁRIAS entradas do índice, que diferem só na
     * condição de campo — são os "Team One/Two/Three" do radicalredtracker, que
     * não têm id próprio na ROM. Pegar sempre a primeira esconde a diferença, e
     * ela é grande: a variante 1 do Brock tem "golpes super efetivos causam 33%
     * menos dano nele", e a do Surge adiciona Magnet Rise (imunidade a Ground).
     * `cfg.variante` escolhe; o padrão é 0, e quem chama deve saber que há mais. */
    this.variantes = this.chefes.filter((c) => String(c.id) === String(this.cfg.chefeId));
    if (!this.variantes.length) throw new Error("chefe não encontrado: " + this.cfg.chefeId);
    const vi = this.cfg.variante || 0;
    if (vi >= this.variantes.length) {
      throw new Error(`variante ${vi} não existe (o chefe ${this.cfg.chefeId} tem ${this.variantes.length})`);
    }
    this.chefe = this.variantes[vi];
    this.flagsIA = this.cfg.flagsIA != null ? this.cfg.flagsIA : flagsDoChefe(this.chefe.id);
    /* índice de tipo → posição no vetor. Os ids de tipo do data.js não são
     * contíguos (vão até 23 com buracos), então one-hot direto desperdiçaria
     * espaço e quebraria se aparecer um id novo. */
    this.tipoIdx = {};
    Object.keys(core.types).forEach((t, i) => { this.tipoIdx[+t] = i; });
    this.nTipos = Object.keys(core.types).length;
    this.tamObs = 0;                 // descoberto no primeiro _montarObs()
  }

  /* ---------------- ciclo ---------------- */

  /** começa uma batalha nova. Mesma semente ⇒ mesma luta, sempre. */
  reset(semente = 0) {
    this.semente = semente;
    const rng = criarRng(semente);
    const campoBase = campoDoChefe(this.chefe) || new Campo({});
    this.B = new Batalha(this.D, {
      campo: campoBase,
      rng,
      duplas: false,                 /* duplas ficam para depois: o laço de duplas
                                        é outro e o espaço de ações muda */
      pocao: this.cfg.pocoes === null ? null : { n: this.cfg.pocoes, cura: 20, nome: "Poção" },
      verbose: true,                 // o log É o replay; sem ele não há o que assistir
    });
    if (this.cfg.iaAlt) this.B.ia = this.cfg.iaAlt(this.B);
    else if (this.cfg.iaCalibrada) this.B.ia = calibrada(this.B);
    if (this.cfg.recuoFaltante !== false) this._corrigirRecuo();
    if (this.cfg.freezeDry !== false) this._corrigirFreezeDry();
    if (this.cfg.sharpness !== false) correcoes.sharpness(this.B);
    if (this.cfg.sturdy !== false) correcoes.sturdy(this.B);
    if (this.cfg.pinca !== false) correcoes.pinca(this.B);
    if (this.cfg.mascara !== false) correcoes.mascaraOgerpon(this.B);
    if (this.cfg.punkRock !== false) correcoes.punkRock(this.B);
    if (this.cfg.berries !== false) correcoes.berriesResistencia(this.B);
    if (this.cfg.golpesDef !== false) correcoes.golpesPelaDefesa(this.B);
    if (this.cfg.sementes !== false) correcoes.sementesEUnburden(this.B);
    if (this.cfg.frostbite !== false) correcoes.frostbite(this.B);
    if (this.cfg.hiddenPower !== false) correcoes.hiddenPower(this.B);
    if (this.cfg.troca !== false) correcoes.trocaCfru(this.B);
    if (this.cfg.terreno) terreno.instalar(this.B);
    this.meu = this.cfg.cfgTime.map((c) => new Mon(this.B.C, c));
    this.ia = this._timeChefe();
    this.hpIaIni = this.ia.reduce((s, m) => s + m.maxhp, 0);
    this.hpMeuIni = this.meu.reduce((s, m) => s + m.maxhp, 0);
    this.turnoAtual = 0;
    this.contrib = new Array(this.meu.length).fill(0);
    this.turnosEmCampo = new Array(this.meu.length).fill(0);
    this.fim = false;
    this.resultado = null;
    this.gen = this._laco(this.meu, this.ia, this.flagsIA, this.cfg.maxT);
    const p = this.gen.next();
    this.pendente = p.done ? null : p.value;
    if (p.done) { this.fim = true; this.resultado = p.value; }
    return this.observar();
  }

  /**
   * O estado visível desta luta, no formato da ponte (`conselho.js`). É o que o
   * planejador guarda para abrir ramificações a partir de qualquer turno.
   */
  estadoCru() {
    const cru = (m) => !m ? null : ({
      sp: m.sp, lv: m.nivel,
      st: { atk: m.st.atk, def: m.st.def, spe: m.st.spe, spa: m.st.spa, spd: m.st.spd },
      mv: m.golpes.filter(Boolean).map((g) => g.id), pp: m.golpes.filter(Boolean).map((g) => g.pp),
      hab: m.hab, item: m.item, tipos: m.tipos.slice(), hp: m.hp, maxhp: m.maxhp, status: m.status,
      stages: { atk: m.estagios.atk, def: m.estagios.def, spa: m.estagios.spa, spd: m.estagios.spd, spe: m.estagios.spe },
      substituto: m.substituto, semente: m.semente, protegido: m.protegido, carregando: m.carregando,
      cooldownTroca: m.cooldownTroca, itemConsumido: !!m.itemConsumido,
      sonoTurnos: m.sonoTurnos, toxN: m.toxN, berryUsada: m.berryUsada, magnetRise: m.magnetRise,
    });
    const p = this.pendente;
    return {
      meu: this.meu.map(cru), ia: this.ia.map(cru),
      ativoMeu: this.meu.indexOf(this.aEu), ativoIa: this.ia.indexOf(this.aIa),
      turno: this.turnoAtual, pocoes: this.B.pocao ? this.B.pocao.n : 0,
      entrada: !!(p && p.tipo === "entrada"),
    };
  }

  /**
   * Começa uma luta NO MEIO: reconstrói os dois times a partir de um estado cru
   * (do `estadoCru()` ou da ponte com o mGBA) e segue dali com a semente dada.
   * Mesma semente e mesmas ações ⇒ mesma continuação. É a peça que o planejador
   * usa para perguntar "e se eu fizer X agora?" muitas vezes.
   */
  retomar(estado, semente = 0) {
    const { aplicarEm } = require("./conselho.js");
    this.reset(semente);                      // Batalha, campo e times novos, com a semente
    const sinc = (alvo, lista) => {
      for (let i = 0; i < lista.length; i++) {
        const c = lista[i];
        if (!c) { alvo[i] = null; continue; }
        if (!alvo[i] || alvo[i].sp !== c.sp) {
          alvo[i] = new Mon(this.B.C, { sp: c.sp, lv: c.lv, mv: c.mv || [], hab: c.hab || null, item: c.item || null });
        }
        aplicarEm(alvo[i], c, this.D);
        alvo[i].sonoTurnos = c.sonoTurnos || 0; alvo[i].toxN = c.toxN || 0;
        alvo[i].berryUsada = !!c.berryUsada; alvo[i].magnetRise = !!c.magnetRise;
        alvo[i].entrou = true;
      }
      alvo.length = lista.length;
    };
    sinc(this.meu, estado.meu); sinc(this.ia, estado.ia);
    if (this.B.pocao) this.B.pocao.n = estado.pocoes != null ? estado.pocoes : this.B.pocao.n;
    const aEu = this.meu[estado.ativoMeu] || this.meu.find((m) => m && m.vivo());
    const aIa = this.ia[estado.ativoIa] || this.ia.find((m) => m && m.vivo());
    this.turnoAtual = estado.turno || 1;
    this.fim = false; this.resultado = null;
    this.gen = this._laco(this.meu, this.ia, this.flagsIA, this.cfg.maxT,
      { aEu, aIa, turno: estado.turno || 1, entrada: !!estado.entrada });
    const p = this.gen.next();
    this.pendente = p.done ? null : p.value;
    if (p.done) { this.fim = true; this.resultado = p.value; }
    return this.observar();
  }

  /**
   * Aplica uma ação e avança até o próximo ponto de decisão.
   * @param {number|object} acao índice 0..10, ou uma ação crua {tipo,...}
   *        (o caminho cru existe só para o teste de equivalência)
   */
  step(acao) {
    if (this.fim) throw new Error("step() depois do fim; chame reset()");
    this.trocaGanho = 0;
    const antes = this._placar();
    /* Contribuição por slot, para a mutação da população saber QUEM trocar.
     *
     * Sem isto a mutação sorteia o slot uniformemente, e um Pokémon que não faz
     * nada fica de carona num build vencedor indefinidamente — medido: num build
     * de 67% havia um Quagsire com 0% do dano, 0 nocautes e morte em 100% das
     * batalhas, só porque nunca calhou de a mutação tirá-lo.
     *
     * O crédito vai para quem está EM CAMPO quando o HP do chefe cai. Veneno e
     * areia também contam a favor dele, e tudo bem: a medida não precisa ser
     * justa, precisa separar quem trabalha de quem ocupa espaço. */
    const iAtivo = this.meu.indexOf(this.aEu);
    const hpIaAntes = this.ia.reduce((t, m) => t + m.hp, 0);
    const bruta = typeof acao === "number" ? this._traduzir(acao) : acao;
    const p = this.gen.next(bruta);
    if (p.done) { this.fim = true; this.resultado = p.value; this.pendente = null; }
    else this.pendente = p.value;
    if (iAtivo >= 0) {
      const dado = hpIaAntes - this.ia.reduce((t, m) => t + m.hp, 0);
      if (dado > 0) this.contrib[iAtivo] += dado;
      this.turnosEmCampo[iAtivo] += 1;
    }
    const depois = this._placar();
    return Object.assign(this.observar(), {
      recompensa: this._recompensa(antes, depois),
      fim: this.fim,
      info: this.fim ? { res: this.resultado.res, turno: this.resultado.turno } : null,
    });
  }

  /** estado atual como vetor + máscara de ações legais */
  observar() {
    if (this.fim) {
      return { obs: new Float32Array(this.tamObs || 1), mask: new Uint8Array(N_ACOES), fim: true };
    }
    return { obs: this._montarObs(), mask: this._mascara(), fim: false };
  }

  /* Recuo que falta no motor do app.
   *
   * O `batalha.js:473` aplica recuo por REGEX DE NOME, numa lista escrita à mão.
   * A ROM diz quais golpes têm recuo pelo campo `effect` do `gBattleMoves`: são
   * 12 com efeito 48, e a lista cobre 8. Faltam **Struggle, Draco Barrage,
   * Chloroblast e Wave Crash**.
   *
   * Não é detalhe: o Electrode-Hisui do Surge tem Chloroblast, e sem o recuo ele
   * varre um time inteiro de graça. Foi isso que fez a taxa de vitória contra o
   * Surge cair de 52% para 0% quando eu calibrei a IA — a IA mais competente
   * passou a escolher o golpe certo, e o golpe certo era grátis por bug.
   *
   * Mesma fórmula do motor (1/3 do dano causado, 1/2 para os mais pesados), para
   * não introduzir uma segunda regra. Envolve o `executar` em vez de mexer no
   * `batalha.js`, porque o APK depende daquele arquivo. */
  _corrigirRecuo() {
    const FALTANTES = new Set(["Struggle", "Draco Barrage", "Chloroblast", "Wave Crash"]);
    const B = this.B;
    const orig = B.executar.bind(B);
    B.executar = (a, g, d, espalhado) => {
      const hpAntes = d.hp;
      const r = orig(a, g, d, espalhado);
      if (g && FALTANTES.has(g.n) && a.vivo()) {
        const causado = Math.max(0, hpAntes - d.hp);
        if (causado > 0) {
          a.bate(causado / 3);
          B._reg(`${a.nome} sofreu recuo de ${g.n}`);
        }
      }
      return r;
    };
  }

  /* Freeze-Dry contra Water: regra PRÓPRIA do golpe, que o motor não tem.
   *
   * O Freeze-Dry é tipo Ice, e a tabela de tipos diz Ice 0,5x contra Water. Mas o
   * golpe tem uma excecao escrita no codigo do jogo: contra Water ele conta como
   * 2x. Medido na ROM, com stats fixos e os tipos do alvo forcados na mao:
   *
   *     alvo            Freeze-Dry   Ice Beam
   *     Normal                  37         47    <- 1x nos dois
   *     Water                   74         23    <- Ice Beam cai, Freeze-Dry DOBRA
   *     Grass                   74         94    <- mesmo 2x que o Water
   *     Water/Ground           129         46    <- 129 = o HP do alvo (cap da funcao)
   *
   * O 74 contra Water puro e exatamente o dobro do 37 neutro, igual ao alvo Grass:
   * a ROM aplica 2x. O motor aplica 0,5x, logo a correcao e um fator 4 — ela troca
   * a parcela de Water, nao multiplica em cima do resultado certo.
   *
   * Por que importa aqui: 25 slots de chefes carregam Freeze-Dry (o Rotom-Frost do
   * Surge entre eles), e metade do time dele é Water. Sem isto a rede treina contra
   * um golpe que erra o alvo por 4x, e aprende a nao respeitar o que de fato mata.
   *
   * Envolve `_dano` porque e o ponto unico por onde TODO calculo passa — dano real,
   * `danoMedio` e `danoEsperado`, inclusive os que a IA usa para decidir. */
  _corrigirFreezeDry() {
    const B = this.B;
    const AGUA = 11;                 /* conferido por nomeTipo: 11 = Water */
    const orig = B._dano.bind(B);
    B._dano = (a, g, d, roll, crit, espalhado) => {
      const r = orig(a, g, d, roll, crit, espalhado);
      if (g && g.n === "Freeze-Dry" && r.dano > 0 && d.tipos.includes(AGUA)) {
        return Object.assign({}, r, { dano: Math.floor(r.dano * 4), ef: r.ef * 4 });
      }
      return r;
    };
    this._efFreezeDry = true;
  }

  /** efetividade do GOLPE (nao so do tipo), para a observacao bater com o dano */
  _efGolpe(g, tipos) {
    const e = this.B.efetividade(g.t, tipos);
    if (this._efFreezeDry && g.n === "Freeze-Dry" && tipos.includes(11)) return e * 4;
    return e;
  }

  /* ---------------- o laço, espelhando Batalha.rodar ---------------- */

  *_laco(eu, ia, flagsIA, maxT, inicio = null) {
    const B = this.B;
    for (const m of eu) m._lado = "eu";
    for (const m of ia) m._lado = "ia";
    if (B.campo.iaVoando) {
      for (const m of ia) m.magnetRise = true;
      /* `entrarEmCampo` zera magnetRise. Enquanto a IA nunca trocava, isso não
       * aparecia; com a troca do CFRU portada, o Pokémon que entra perdia a
       * imunidade a Ground da regra do Surge — e a reconstrução da ponte, que
       * nunca re-entra ninguém, divergia do ambiente (conselho.test 678/680). */
      const entrar = B.entrarEmCampo.bind(B);
      B.entrarEmCampo = (m) => { entrar(m); if (m && m._lado === "ia") m.magnetRise = true; };
    }
    let aEu = eu[0], aIa = ia[0];
    let turnoIni = 1;
    if (inicio) {
      /* RETOMADA no meio da luta (planejador / ponte): os Mon ja carregam o
         estado real — nao se aplica pre-status nem hazards de entrada. Se o meu
         ativo esta caido, a primeira decisao e "quem entra". */
      aEu = inicio.aEu; aIa = inicio.aIa; turnoIni = Math.max(1, inicio.turno || 1);
      for (const m of [...eu, ...ia]) if (m) m.entrou = true;
      this.aEu = aEu; this.aIa = aIa; this.turnoAtual = turnoIni;
      if (inicio.entrada || !aEu.vivo()) {
        const vivos = eu.filter((m) => m.vivo());
        if (!vivos.length) return { res: "derrota", turno: turnoIni, log: B.log };
        this.aIa = aIa; this.ctx = B._ctx(); this.vivos = vivos;
        const esc = yield { tipo: "entrada", vivos, aIa, ctx: this.ctx, turno: turnoIni };
        aEu = B.trocarPor(esc && esc.alvo ? esc.alvo : vivos[0]);
        turnoIni++;
      }
    } else {
      B.aplicarPreStatus(ia);
      B.entrarEmCampo(aEu); B.entrarEmCampo(aIa);
    }

    for (let turno = turnoIni; turno <= maxT; turno++) {
      this.turnoAtual = turno;
      const ctx = B._ctx();
      /* a correção de troca (ShouldPivot dentro do Positives) precisa saber a
         reserva da IA antes de qualquer previsão de golpe — e a reconstrução da
         ponte (conselho.js) faz o mesmo, senão a observação diverge */
      B._bancoIa = ia.filter((m) => m !== aIa && m.vivo());
      aIa._pivotarPara = null;

      /* a IA decide ANTES do jogador, como no original — ela consome rng, e
       * inverter a ordem mudaria a sequência sorteada */
      let acaoIa;
      const bancoIa = ia.filter((m) => m !== aIa && m.vivo());
      const tr = B.ia.deveTrocar(aIa, aEu, bancoIa, ctx);
      if (tr && tr.trocar) acaoIa = { tipo: "troca", alvo: bancoIa[tr.alvo], motivo: tr.motivo };
      else acaoIa = { tipo: "golpe", idx: B.ia.escolherGolpe(aIa, aEu, flagsIA, B.estadoIA || {}) };

      const bancoEu = eu.filter((m) => m !== aEu && m.vivo());
      this.aEu = aEu; this.aIa = aIa; this.ctx = ctx;

      /* ====== ponto de decisão: ação do turno ====== */
      const acaoEu = (yield { tipo: "turno", aEu, aIa, bancoEu, ctx, turno })
        || { tipo: "golpe", idx: 0 };

      if (acaoEu.tipo === "item" && B.pocao && B.pocao.n > 0) {
        B.pocao.n--;
        aEu.cura(B.pocao.cura);
        B._reg(`→ você usou ${B.pocao.nome} em ${aEu.nome} (${Math.round(aEu.pct())}%, restam ${B.pocao.n})`);
      }
      if (acaoEu.tipo === "troca" && acaoEu.alvo) {
        /* Qualidade da TROCA, medida antes de trocar: quanto o golpe mais forte
         * do adversário faria em quem sai contra quem entra. É o sinal que
         * ensina a pivotar — sem ele, trocar só custa turno e a rede aprende a
         * nunca trocar. */
        const saiu = ctx.maiorDano(aIa, aEu) / Math.max(1, aEu.maxhp);
        const entrou = ctx.maiorDano(aIa, acaoEu.alvo) / Math.max(1, acaoEu.alvo.maxhp);
        this.trocaGanho = Math.max(-1, Math.min(1, saiu - entrou));
        aEu = B.trocarPor(acaoEu.alvo);
        B._reg(`→ você mandou ${aEu.nome}`);
      }
      if (acaoIa.tipo === "troca" && acaoIa.alvo) { aIa = B.trocarPor(acaoIa.alvo); B._reg(`→ IA mandou ${aIa.nome} (${acaoIa.motivo})`); }

      const lances = [];
      if (acaoEu.tipo === "golpe" && aEu.golpes[acaoEu.idx]) lances.push([aEu, aEu.golpes[acaoEu.idx], aIa]);
      if (acaoIa.tipo === "golpe" && aIa.golpes[acaoIa.idx]) lances.push([aIa, aIa.golpes[acaoIa.idx], aEu]);
      const inv = B.campo.trickRoom ? -1 : 1;
      /* `pr` passa pelo terreno: o Grassy Glide ganha +1 em terreno de grama.
       * Com `cfg.terreno: false` isto devolve o `pr` cru e o espelhamento do
       * motor é preservado (é o que o equiv.test exige). */
      const pr = (mon, g) => (this.cfg.terreno ? terreno.prioridadeCom(B, mon, g) : (g.pr || 0));
      lances.sort((x, y) => (pr(y[0], y[1]) - pr(x[0], x[1]))
        || inv * (B.velocidade(y[0]) - B.velocidade(x[0]))
        || (B.rng() - 0.5));

      for (const [a, g, d] of lances) {
        if (!a.vivo() || !d.vivo()) continue;
        B.executar(a, g, d);
      }

      /* ---- troca forçada (U-turn e companhia) ----
       *
       * Esta é a ÚNICA divergência proposital em relação ao `batalha.js`, e ela
       * existe porque o agente a encontrou: o vigia de exploit pegou o PPO
       * usando U-turn com o Drizzile todo turno, sem nunca sair de campo, e
       * tratando um golpe de 70 de poder como se não tivesse custo. No jogo real
       * U-turn tira o usuário de campo; o motor do app não trata troca forçada
       * em nenhum golpe, e o `golpes.suportado()` deixa passar qualquer golpe de
       * dano, então os três viram dano puro de graça. Sem isto o número sai
       * inflado por uma jogada que não é executável na ROM.
       *
       * Simplificação assumida: a troca acontece depois dos dois lances do turno,
       * não imediatamente após o golpe. Quando o usuário é mais rápido, no jogo
       * real ele sai antes de o adversário agir — aqui ele ainda toma o golpe.
       * Ou seja, o modelo é PESSIMISTA quanto ao pivô, não otimista, que é o lado
       * certo para errar.
       *
       * `trocaForcada: false` desliga, e é assim que o equiv.test.js roda — é o
       * que mantém o teste provando fidelidade ao motor em vez de falhar por uma
       * diferença que eu mesmo introduzi de propósito. */
      if (this.cfg.trocaForcada) {
        if (acaoEu.tipo === "golpe") {
          const g = aEu.golpes[acaoEu.idx];
          if (g && PIVO.has(g.n) && aEu.vivo()) {
            const vivos = eu.filter((m) => m.vivo() && m !== aEu);
            if (vivos.length) {
              this.aEu = aEu; this.aIa = aIa; this.ctx = ctx; this.vivos = vivos;
              const esc = yield { tipo: "entrada", vivos, aIa, ctx, turno, motivo: g.n };
              aEu = B.trocarPor(esc && esc.alvo ? esc.alvo : vivos[0]);
              B._reg(`→ ${g.n} tirou você de campo; entrou ${aEu.nome}`);
            }
          }
        }
        if (acaoIa.tipo === "golpe") {
          const g = aIa.golpes[acaoIa.idx];
          if (g && PIVO.has(g.n) && aIa.vivo()) {
            const vivos = ia.filter((m) => m.vivo() && m !== aIa);
            if (vivos.length) {
              /* o ShouldSwitch pode ter escolhido o alvo do pivô (ConfirmAISwitch
                 com willPivot); senão, o melhor pela nota de troca */
              const alvoPivo = aIa._pivotarPara && vivos.includes(aIa._pivotarPara) ? aIa._pivotarPara : null;
              const t = alvoPivo ? null : B.ia.melhorTroca(vivos, aEu, ctx);
              aIa = B.trocarPor(alvoPivo || vivos[t.melhor >= 0 ? t.melhor : 0]);
              B._reg(`== ${g.n} tirou a IA de campo; entrou ${aIa.nome}`);
            }
          }
        }
      }

      B.fimTurno(aEu); B.fimTurno(aIa);
      B.campo.passarTurno();

      if (!aEu.vivo()) {
        const vivos = eu.filter((m) => m.vivo());
        if (!vivos.length) return { res: "derrota", turno, log: B.log };
        this.aIa = aIa; this.ctx = ctx; this.vivos = vivos;
        /* ====== ponto de decisão: quem entra ====== */
        const esc = yield { tipo: "entrada", vivos, aIa, ctx, turno };
        aEu = B.trocarPor(esc && esc.alvo ? esc.alvo : vivos[0]);
      }
      if (!aIa.vivo()) {
        const vivos = ia.filter((m) => m.vivo());
        if (!vivos.length) return { res: "vitoria", turno, log: B.log };
        const t = B.ia.melhorTroca(vivos, aEu, ctx);
        aIa = B.trocarPor(vivos[t.melhor >= 0 ? t.melhor : 0]);
        B._reg(`== IA mandou ${aIa.nome}`);
      }
      if (!aEu.vivo() && !eu.some((m) => m.vivo())) return { res: "derrota", turno, log: B.log };
      if (!aIa.vivo() && !ia.some((m) => m.vivo())) return { res: "vitoria", turno, log: B.log };
    }
    return { res: "empate", turno: maxT, log: B.log };
  }

  /* ---------------- time do chefe e currículo ---------------- */

  /* Currículo. Contra o Brock de verdade a heurística do app ganha 2,3% e a
   * política aleatória ~0%: com vitória/derrota como único sinal, quase todo
   * episódio vale zero e não há gradiente para subir. O currículo enfraquece o
   * chefe e vai apertando conforme ela firma.
   *
   * A primeira versão multiplicava o cap por (0.6 + 0.4*d) e fatiava o time. Não
   * funcionou: `nivelReal` traduz os códigos 101–104 em cap±2, então escalar o
   * cap mexia pouco no nível, e o arredondamento colapsava 6 degraus em 3 —
   * medido no baseline, 0.15 e 0.30 davam exatamente o mesmo chefe. Agora cada
   * parafuso é explícito e os degraus são distintos de fato.
   *
   * Impacto medido de cada parafuso contra o Brock (política gananciosa):
   *   6 mons sem itens → 43,7% · 6 mons com itens → 24,3%
   * ou seja, item de chefe vale ~20 pontos, mais que qualquer outra coisa. */
  _parafusos() {
    const d = Math.max(0, Math.min(1, this.cfg.dificuldade));
    return {
      /* níveis abaixo do normal. Tem de ser um delta aplicado ao Pokémon, e não
       * um cap passado ao `timeChefe`: o time do Brock (e dos outros líderes)
       * usa níveis LITERAIS no dado, não os códigos de escala 101–104, então o
       * cap não mexe neles. Foi o que fez 0.85 e 1.00 saírem idênticos no
       * baseline, com os dois dando exatamente 24,3%. */
      deltaNivel: Math.round(6 * (1 - d)),
      /* 2 Pokémon no começo, time inteiro a partir de d=0.6 */
      nMons: Math.max(2, Math.min(6, Math.round(2 + 4 * Math.min(1, d / 0.6)))),
      /* itens só no fim, porque são o parafuso mais caro */
      itens: d >= 0.8,
    };
  }

  /* Monta o time do chefe aplicando os parafusos. Replica as 6 linhas do
   * `otimizador.timeChefe` em vez de chamá-lo porque preciso do nível final sob
   * meu controle, e ele só aceita um cap. */
  _timeChefe() {
    const p = this._parafusos();
    const t = this.D.trainers[String(this.chefe.id)] || this.D.trainers[this.chefe.id];
    const lista = (t && (t.hc || t.nm)) || [];
    const out = [];
    for (let i = 0; i < Math.min(lista.length, p.nMons); i++) {
      const m = lista[i];
      const s = this.D.species[m.sp];
      if (!s) continue;
      const nvBase = Otimizador.nivelReal(m.lv, this.chefe.capJog);
      const item = p.itens ? (this.D.items[m.it] || null) : null;

      /* Mega Evolução: a pedra está no item, no próprio dado do jogo. Entra em
       * campo já na forma Mega — aproximação documentada em mega.js (no jogo há
       * uma janela curta de forma base, ~3,7% do tempo no log de campo).
       * Depende de `p.itens`: nos degraus baixos do currículo o chefe não tem
       * item, então também não mega — o que é coerente, é o mesmo parafuso. */
      let sp = m.sp, hab = this.D.abilities[(s.a[m.ab] || [])[0]] || null;
      const mg = this.cfg.mega ? formaMega(this.D, this._megas, m.sp, item) : null;
      if (mg) {
        const sm = this.D.species[mg.id];
        sp = mg.id;
        hab = this.D.abilities[(sm.a[0] || [])[0]] || hab;
      }

      out.push(new Mon(this.B.C, {
        sp,
        lv: Math.max(2, nvBase - p.deltaNivel),
        nat: m.nat, iv: m.iv, ev: m.ev, mv: m.mv,
        item,
        hab,
      }));
    }
    return out;
  }

  /* ---------------- ações ---------------- */

  _traduzir(i) {
    if (!this.pendente) return { tipo: "golpe", idx: 0 };
    if (this.pendente.tipo === "entrada") {
      const slot = i - A_TROCA;
      const alvo = this.meu[slot];
      return { alvo: (alvo && alvo.vivo()) ? alvo : this.pendente.vivos[0] };
    }
    if (i === A_ITEM) return { tipo: "item" };
    if (i >= A_TROCA) {
      const alvo = this.meu[i - A_TROCA];
      if (alvo && alvo.vivo() && alvo !== this.aEu) return { tipo: "troca", alvo };
      return { tipo: "golpe", idx: 0 };
    }
    return { tipo: "golpe", idx: i };
  }

  /** 1 = ação legal. Ilegal vai para -inf antes do softmax no lado do agente. */
  _mascara() {
    const m = new Uint8Array(N_ACOES);
    const p = this.pendente;
    if (!p) return m;

    if (p.tipo === "entrada") {
      /* só escolher quem entra; nada de golpe nem item */
      this.meu.forEach((k, i) => { if (k.vivo() && k !== this.aEu) m[A_TROCA + i] = 1; });
      if (!m.some((x) => x)) this.meu.forEach((k, i) => { if (k.vivo()) m[A_TROCA + i] = 1; });
      return m;
    }

    const a = this.aEu;

    /* GOLPE DE DOIS TURNOS: no segundo turno a única ação legal é COMPLETAR o
     * golpe. O motor só zera `carregando`/`invulneravel` dentro do `executar`
     * (batalha.js:389-403), e ele exige que o jogador repita o mesmo golpe.
     *
     * Eu bloqueava a troca durante o carregamento e esqueci o ITEM — e o PPO
     * achou: Swampert usa Dig, fica subterrâneo, e aí usa Poção em vez de
     * completar, ficando invulnerável PARA SEMPRE enquanto se cura. Foi isso que
     * produziu os 99% de vitória contra o Surge com o time da caixa. No jogo real
     * você não age no segundo turno do Dig.
     *
     * Quarto exploit da sessão, e o único que era bug MEU e não do motor. */
    if (a.carregando) {
      const i = a.golpes.findIndex((g) => g && g.n === a.carregando);
      m[A_GOLPE + (i >= 0 ? i : 0)] = 1;
      return m;
    }

    a.golpes.forEach((g, i) => { if (i < 4 && g && g.pp > 0) m[A_GOLPE + i] = 1; });
    /* Struggle implícito: se nenhum golpe tem PP, o motor ainda aceita idx 0 */
    if (!a.golpes.some((g, i) => i < 4 && g && g.pp > 0)) m[A_GOLPE] = 1;
    if (a.cooldownTroca <= 0 && !a.carregando) {
      this.meu.forEach((k, i) => { if (k.vivo() && k !== a) m[A_TROCA + i] = 1; });
    }
    if (this.B.pocao && this.B.pocao.n > 0 && a.hp < a.maxhp) m[A_ITEM] = 1;
    return m;
  }

  /* ---------------- recompensa ---------------- */

  _placar() {
    return {
      hpIa: this.ia.reduce((s, m) => s + m.hp, 0),
      hpMeu: this.meu.reduce((s, m) => s + m.hp, 0),
      vivosIa: this.ia.filter((m) => m.vivo()).length,
      vivosMeu: this.meu.filter((m) => m.vivo()).length,
    };
  }

  /**
   * Recompensa moldada. A vitória sozinha não ensina nada numa luta de ~1% —
   * é o mesmo motivo pelo qual o dino é premiado por frame sobrevivido e não só
   * por bater o recorde.
   *
   * CUIDADO DOCUMENTADO: peso alto em dano causado ensina a NUNCA trocar, porque
   * trocar não causa dano no turno. Por isso `dano` não domina e existe um custo
   * por turno pequeno em vez de bônus por sobreviver (bônus por sobreviver ensina
   * a enrolar). Se aparecer um agente que recusa trocas, é aqui que se mexe.
   */
  _recompensa(antes, depois) {
    const P = Object.assign({
      dano: 1.0,        // fração do HP total do chefe tirada neste turno
      tomado: 0.5,      // fração do meu HP total perdida
      koChefe: 1.5,
      koMeu: 1.5,
      troca: 0.5,       // prêmio por trocar para quem sofre menos
      vitoria: 10,
      derrota: 0,
      turno: 0.01,
    }, this.cfg.pesos || {});

    /* `dano` e `tomado` saem da QUEDA REAL de HP, então dano desperdiçado não é
     * premiado: bater 200 em quem tem 50 de HP conta 50. */
    const dado = (antes.hpIa - depois.hpIa) / this.hpIaIni;
    const levado = (antes.hpMeu - depois.hpMeu) / this.hpMeuIni;
    const kosChefe = antes.vivosIa - depois.vivosIa;
    const kosMeus = antes.vivosMeu - depois.vivosMeu;

    let r;
    if (this.cfg.recompensa === "degraus") {
      /* Versão em DEGRAUS, por faixa de dano, como pedida. Fica disponível para
       * medir contra a contínua em vez de eu decidir por decreto.
       *
       * O custo esperado dela: dentro de uma faixa não há gradiente — tirar 29%
       * ou 31% dá a mesma nota —, então a rede perde a capacidade de perceber
       * "um pouco melhor". Platôs atrasam aprendizado; é por isso que a contínua
       * é o padrão. Medir é mais barato que discutir. */
      const faixa = (x) => (x <= 0 ? 0 : x < 0.10 ? 1 : x < 0.33 ? 2 : 3);
      r = faixa(dado) - faixa(levado) * 1.0;
      if (levado > 0 && levado >= 0.33) r -= 1;         // -3 total em dano alto
      r += 5 * kosChefe;
      r -= 5 * kosMeus;
      r -= P.turno;
      if (this.trocaGanho > 0.15) r += 1;               // trocou e passou a sofrer menos
      if (this.fim) {
        if (this.resultado.res === "vitoria") r += 20;
        else if (this.resultado.res === "derrota") r -= 10;
      }
      return r;
    }

    /* CONTÍNUA (padrão): sinal em toda variação, sem platô. */
    r = P.dano * dado - P.tomado * levado;
    r += P.koChefe * (kosChefe / this.ia.length);
    r -= P.koMeu * (kosMeus / this.meu.length);
    r += P.troca * (this.trocaGanho || 0);
    r -= P.turno;
    if (this.fim) {
      if (this.resultado.res === "vitoria") r += P.vitoria;
      else if (this.resultado.res === "derrota") r -= P.derrota;
    }
    return r;
  }

  /* ---------------- observação ---------------- */

  _vetorMon(m, foe, v) {
    if (!m) { for (let i = 0; i < 36; i++) v.push(0); return; }
    v.push(m.hp / m.maxhp, m.nivel / 100);
    for (const k of ["atk", "def", "spa", "spd", "spe"]) v.push((m.estagios[k] || 0) / 6);
    for (const s of STATUS) v.push(m.status === s ? 1 : 0);
    const t = new Array(this.nTipos).fill(0);
    for (const x of m.tipos) { const i = this.tipoIdx[x]; if (i !== undefined) t[i] = 1; }
    v.push(...t);
    const vm = this.B.velocidade(m), vf = foe ? this.B.velocidade(foe) : vm;
    v.push(vm / (vm + vf + 1e-6));
    v.push(m.substituto > 0 ? 1 : 0, m.semente ? 1 : 0, m.protegido ? 1 : 0, m.carregando ? 1 : 0);
  }

  _montarObs() {
    const v = [];
    const a = this.aEu, f = this.aIa, ctx = this.ctx;

    this._vetorMon(a, f, v);
    this._vetorMon(f, a, v);

    /* meus golpes: o que importa é o EFEITO contra este alvo, já calculado pelo
     * motor. Dar id de golpe cru forçaria a rede a reaprender a tabela de tipos
     * e os 1003 golpes do zero — gasto que não tem retorno nenhum aqui. */
    for (let i = 0; i < 4; i++) {
      const g = a && a.golpes[i];
      if (!g || !f) { v.push(0, 0, 0, 0, 0, 0, 0, 0); continue; }
      const esp = ctx.danoEsp(a, g, f) / f.maxhp;
      const med = ctx.dano(a, g, f) / f.maxhp;
      const ef = g.c === 2 ? 1 : this._efGolpe(g, f.tipos);
      v.push(1,
        Math.min(1.5, esp), Math.min(1.5, med),
        Math.log2(ef + 0.03125) / 2,
        (g.a || 100) / 100, (g.pr || 0) / 3,
        g.c === 2 ? 1 : 0,
        g.pp / Math.max(1, this.D.moves[g.id] ? this.D.moves[g.id].pp : g.pp));
    }

    /* meu time: para cada slot, o que ele faz e o que sofre contra o ativo atual */
    for (let i = 0; i < 6; i++) {
      const k = this.meu[i];
      if (!k || !f) { v.push(0, 0, 0, 0, 0, 0); continue; }
      v.push(k.vivo() ? 1 : 0, k.hp / k.maxhp, k === a ? 1 : 0,
        Math.min(1.5, ctx.maiorDanoEsp(k, f) / f.maxhp),
        Math.min(1.5, ctx.maiorDano(f, k) / k.maxhp),
        k.cooldownTroca > 0 ? 1 : 0);
    }

    /* time do chefe */
    for (let i = 0; i < 6; i++) {
      const k = this.ia[i];
      if (!k) { v.push(0, 0, 0); continue; }
      v.push(k.vivo() ? 1 : 0, k.hp / k.maxhp, k === f ? 1 : 0);
    }

    /* campo */
    const C = this.B.campo;
    const cl = C.climaAtivo(), te = C.terrenoAtivo();
    for (const x of CLIMAS) v.push(cl === x ? 1 : 0);
    for (const x of TERRENOS) v.push(te === x ? 1 : 0);
    v.push(C.trickRoom ? 1 : 0, C.inverso ? 1 : 0, C.magmaStorm ? 1 : 0,
      C.velEuDividida > 1 ? 1 : 0);
    const le = C.lados.eu, li = C.lados.ia;
    v.push(le.rocks ? 1 : 0, le.spikes / 3, le.tailwind > 0 ? 1 : 0, le.reflexo > 0 ? 1 : 0, le.telaLuz > 0 ? 1 : 0);
    v.push(li.rocks ? 1 : 0, li.spikes / 3, li.tailwind > 0 ? 1 : 0, li.reflexo > 0 ? 1 : 0, li.telaLuz > 0 ? 1 : 0);
    v.push(this.turnoAtual / 50,
      this.B.pocao ? this.B.pocao.n / 10 : 0,
      this.pendente && this.pendente.tipo === "entrada" ? 1 : 0,
      this.cfg.dificuldade);

    if (!this.tamObs) this.tamObs = v.length;
    return Float32Array.from(v);
  }
}

module.exports = { Ambiente, N_ACOES, A_GOLPE, A_TROCA, A_ITEM };
