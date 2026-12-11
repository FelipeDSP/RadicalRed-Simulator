-- rede-joga.lua — a REDE TREINADA decidindo dentro do jogo de verdade.
--
-- A prova real: se a rede que ganha 92% no simulador também ganhar na ROM, as
-- duas coisas ficam provadas de uma vez — que a simulação corresponde ao jogo e
-- que a rede aprendeu a usar o time.
--
-- COMO FUNCIONA
--   Lua lê o estado da batalha da RAM e escreve num arquivo. Um servidor Node
--   (js/servidor-mgba.js) lê, reconstrói a OBSERVAÇÃO DO TREINO com o motor de
--   verdade, roda a rede e devolve a ação. Lua lê a resposta.
--
--   A observação não é reimplementada aqui de propósito. São 186 floats de
--   features derivadas que dependem do motor inteiro; um segundo motor em Lua
--   divergiria em silêncio e daria à rede entradas que ela nunca viu no treino.
--   A ponte foi testada em 1917 decisões, todas idênticas.
--
-- ESTA VERSÃO SÓ ACONSELHA. Ela imprime "use Brick Break" e você aperta. A
-- automação dos botões vem depois, por cima desta mesma base — e é melhor que
-- venha depois, porque se a rede jogar mal eu quero saber se foi a rede ou a
-- leitura do estado, e com você apertando sobra uma variável a menos.
--
-- COMO USAR
--   1. Em outra janela:  node js/servidor-mgba.js
--   2. Carregue o save (state ou normal) na frente do Surge
--   3. dofile("C:/Users/estud/Desktop/teste/rl-arena/rom/rede-joga.lua")
--   4. Entre na luta. A cada vez que o menu aparecer, leia o console.

local BTYPE   = 0x02022B4C
local ACTIVE  = 0x02023BCC
local CURMOVE = 0x02023D4A
local MONS    = 0x02023BE4
local STRIDE  = 0x58
local SLOTS   = 4

local DIR = "C:/Users/estud/Desktop/teste/rl-arena/ponte/"
-- Tudo que vai ao console vai tambem para este arquivo. O console do mGBA so
-- mostra as ultimas linhas e os erros de callback somem na rolagem; foi isso
-- que escondeu por duas rodadas um erro no meio do tratamento da resposta.
local LOG = DIR .. "rede-log.txt"
local function log(s)
  console:log(s)
  local f = io.open(LOG, "a")
  if f then f:write(s, "\n"); f:close() end
end
local PEDIDO = DIR .. "pedido.txt"
local RESPOSTA = DIR .. "resposta.txt"

-- status1 da gen 3: sono nos 3 bits baixos, depois um bit por estado
local function statusNome(s1)
  if s1 == 0 then return "" end
  if (s1 & 0x07) ~= 0 then return "slp" end
  if (s1 & 0x08) ~= 0 then return "psn" end
  if (s1 & 0x10) ~= 0 then return "brn" end
  if (s1 & 0x20) ~= 0 then return "frz" end
  if (s1 & 0x40) ~= 0 then return "par" end
  if (s1 & 0x80) ~= 0 then return "tox" end
  return ""
end

-- Declarados ANTES de `mon()`, que lê `cooldown`.
--
-- Em Lua, uma função enxerga apenas os locais declarados ACIMA dela; declarado
-- depois, o nome vira uma global `nil` e o erro só aparece em execução, dentro
-- da batalha. Foi exatamente o que aconteceu.
local cooldown = {}      -- slot -> turnos restantes de cooldown de troca
local espAtiva = {}      -- slot -> espécie do ativo, para detectar quem entrou


local function naRam(p) return p >= 0x02000000 and p <= 0x03FFFFFF end

-- Estado completo de um combatente, como o Conselheiro espera.
-- Campos: sp|lv|atk|def|spe|spa|spd|golpes|pp|hab|t1|t2|stages|hp|maxhp|item|status|sub
-- item com que cada especie APARECEU nesta luta: se agora esta sem, foi consumido
-- (Grassy Seed da Hawlucha -> Unburden). Vai como o campo 19 da linha; o motor
-- dobra a velocidade e a observacao le a velocidade.
local itemInicial = {}
local function mon(slot)
  local o = MONS + slot * STRIDE
  local mv, pp, st = {}, {}, {}
  local spAqui, itemAqui = emu:read16(o + 0x00), emu:read16(o + 0x2E)
  if itemAqui ~= 0 and itemInicial[spAqui] == nil then itemInicial[spAqui] = itemAqui end
  local consumido = (itemInicial[spAqui] ~= nil and itemAqui == 0) and 1 or 0
  for i = 0, 3 do mv[#mv + 1] = emu:read16(o + 0x0C + i * 2) end
  for i = 0, 3 do pp[#pp + 1] = emu:read8(o + 0x24 + i) end
  -- estágios: a ROM guarda 6 como neutro; o lado JS converte
  for i = 0, 7 do st[#st + 1] = emu:read8(o + 0x18 + i) end
  local status2 = emu:read32(o + 0x50)
  return string.format("%d|%d|%d|%d|%d|%d|%d|%s|%s|%d|%d|%d|%s|%d|%d|%d|%s|%d|%d|%d",
    emu:read16(o + 0x00), emu:read8(o + 0x2A),
    emu:read16(o + 0x02), emu:read16(o + 0x04), emu:read16(o + 0x06),
    emu:read16(o + 0x08), emu:read16(o + 0x0A),
    table.concat(mv, "."), table.concat(pp, "."),
    emu:read8(o + 0x20), emu:read8(o + 0x21), emu:read8(o + 0x22),
    table.concat(st, "."),
    emu:read16(o + 0x28), emu:read16(o + 0x2C), emu:read16(o + 0x2E),
    statusNome(emu:read32(o + 0x4C)),
    -- SUBSTITUTE é o bit 0x1000000 de status2. É o único volátil que o
    -- `gBattleMons` entrega sozinho; Leech Seed e Protect moram em outras
    -- structs, e enquanto eu não as localizar vão como zero. Em luta onde eles
    -- aparecem o conselho fica levemente fora, e isso tem de ser dito.
    ((status2 & 0x1000000) ~= 0) and 1 or 0,
    -- cooldown de troca: 1 no turno em que o Pokémon entrou. Não vem da ROM,
    -- é regra do motor, e entra na máscara de ações legais — sem ele a rede
    -- acha que pode trocar quando não pode.
    cooldown[slot] or 0,
    consumido)
end

local function especie(slot) return emu:read16(MONS + slot * STRIDE + 0x00) end
local function hp(slot) return emu:read16(MONS + slot * STRIDE + 0x28) end

-- ---------------- roster ----------------
-- O banco não é legível pelo `gBattleMons`, que só tem os ativos. Mas Pokémon
-- no banco não toma dano: basta lembrar o último estado de cada um conforme
-- entra e sai. Isso evita ter de localizar gPlayerParty/gEnemyParty, que era o
-- maior risco desta etapa.
local roster = { [0] = {}, [1] = {} }; itemInicial = {}   -- lado -> lista na ordem em que apareceram
local ultimo = {}                        -- slot -> espécie vista no frame anterior

local function lado(slot) return slot % 2 end

local function verRoster()
  for s = 0, SLOTS - 1 do
    local sp = especie(s)
    if sp ~= 0 then
      local L = roster[lado(s)]
      local achou = nil
      for i, r in ipairs(L) do if r.sp == sp then achou = i end end
      local linha = mon(s)
      if achou then L[achou].linha = linha; L[achou].hp = hp(s)
      else L[#L + 1] = { sp = sp, linha = linha, hp = hp(s) } end
      ultimo[s] = sp
    end
  end
end

-- ---------------- ponte ----------------
-- Quantas poções o lado JS deve assumir. O simulador treinou com 10; se a sua
-- mochila tiver outro número, mude aqui, senão a rede decide com uma mochila
-- que não existe.
local POCOES = 10

local turno = 0
local assinaturaTurno = ""   -- última situação que contou como turno novo
local seq = (os.time() % 3600) * 1000   -- único por carga; ver escreverPedido
local aguardando = false
local ultimaAcao = nil
local frame = 0
local emLuta = false
local parado = 0
local assinaturaAnt = ""
local perguntei = false     -- já perguntei para ESTA aparição do menu
local esperaResp = 0        -- quadros esperando a resposta atual
-- Declaradas aqui de propósito. Sem `local` eram GLOBAIS e sobreviviam ao
-- `dofile`: uma rodada que repetiu a mesma ação centenas de vezes deixou o
-- contador alto, e na recarga seguinte a PRIMEIRA resposta já disparou a trava
-- das "6 vezes" — antes de qualquer tecla sair.
local repetida, nRepetida = nil, 0

local function assinatura()
  local t = {}
  for s = 0, 1 do
    t[#t + 1] = string.format("%d:%d:%d", especie(s), hp(s), emu:read8(MONS + s * STRIDE + 0x18 + 1))
  end
  return table.concat(t, ";") .. ";" .. emu:read16(CURMOVE)
end

local function escreverPedido()
  seq = seq + 1
  -- A resposta ANTERIOR sai do caminho antes do pedido novo. Sem isto, depois
  -- de um `dofile` (seq volta ao comeco) o Lua lia a resposta.txt da sessao
  -- passada, cujo seq coincidia, e agia com uma decisao velha — "acao 0" num
  -- turno em que o servidor tinha mandado "trocar para Feraligatr".
  os.remove(RESPOSTA)
  local f = io.open(PEDIDO, "w")
  if not f then console:log("[rede] não consegui escrever " .. PEDIDO); return false end
  local linhas = { tostring(seq) }
  for l = 0, 1 do
    local L = roster[l]
    local partes = {}
    for _, r in ipairs(L) do partes[#partes + 1] = r.linha end
    linhas[#linhas + 1] = (l == 0 and "MEU " or "IA ") .. table.concat(partes, "@")
  end
  linhas[#linhas + 1] = string.format("ATIVO %d %d", especie(0), especie(1))
  -- Turno, poções e "entrada" entram na observação e precisam atravessar.
  -- Descobri do jeito caro: sem eles a ponte devolvia Rock Slide onde o
  -- simulador trocava de Pokémon, porque `turnoAtual/50` e o contador de poções
  -- são features de verdade, não enfeite.
  --
  -- ENTRADA = o seu ativo está com 0 de HP, então o jogo está perguntando quem
  -- entra, não qual golpe usar. Muda a máscara inteira de ações legais.
  linhas[#linhas + 1] = string.format("TURNO %d", turno)
  linhas[#linhas + 1] = string.format("POCOES %d", POCOES)
  linhas[#linhas + 1] = string.format("ENTRADA %d", (hp(0) == 0) and 1 or 0)
  -- A ORDEM REAL DA PARTY, lida de gPlayerParty (0x02024284, passo 100, especie
  -- em +32, HP em +86 — struct do CFRU, sem criptografia; endereco confirmado
  -- na foto de RAM da sandbox). Sem isto o servidor falava em slots da ordem
  -- do JSON dele, e "troque para o slot 0" apontava para o Quaquaval desmaiado
  -- em vez do Urshifu: o script ficou preso na tela de troca forcada.
  local partes = {}
  for k = 0, 5 do
    local o = 0x02024284 + k * 100
    local sp = emu:read16(o + 32)
    if sp ~= 0 then partes[#partes + 1] = string.format("%d.%d", sp, emu:read16(o + 86)) end
  end
  linhas[#linhas + 1] = "PARTY " .. table.concat(partes, ",")
  f:write(table.concat(linhas, "\n") .. "\nFIM\n")
  f:close()
  return true
end

local function lerResposta()
  local f = io.open(RESPOSTA, "r")
  if not f then return nil end
  local txt = f:read("a")
  f:close()
  if not txt or not txt:find("FIM") then return nil end
  -- primeira linha: seq e acao. Segunda: o texto do turno, que tem espacos e
  -- numeros e nao caberia na mesma linha sem ambiguidade.
  local s, acao = txt:match("^(%d+)%s+(%d+)")
  if not s or tonumber(s) ~= seq then return nil end
  -- tudo que estiver ENTRE o cabecalho e o FIM. Recortar "a segunda linha"
  -- devolvia "FIM" quando o texto vinha vazio por qualquer motivo, e o
  -- console imprimia FIM no meio do roteiro.
  local texto = txt:match("\n(.-)\nFIM")
  if not texto or texto == "" then texto = "acao " .. tostring(acao) end
  return tonumber(acao), texto
end

-- ---------------- laço ----------------
-- ---------------- apertar os botões ----------------
--
-- COM OLHOS. A versão anterior navegava às cegas (empurrava o cursor contra o
-- canto, esperava um número fixo de quadros para a tela montar) e falhou duas
-- vezes em batalha real. Os endereços abaixo foram achados por diff de RAM
-- entre telas, numa instância-sandbox do mGBA, com screenshot conferindo cada
-- marca (rom/mapear-auto.lua + rom/analisar-mapa.py; ver ESTADO.md):
--
--   0x03004FE0  gBattlerControllerFuncs[0]: a função que está tratando o SEU lado
--               0x0802E439 menu de ação · 0x0802EA11 grade de golpes
--               0x08030685 tela do time  · 0x0802E3B5 animação / não é sua vez
--   0x02023FF8  cursor do menu de ação   (0 LUTA, 1 BOLSA, 2 PKMN, 3 FUGIR)
--   0x02023FFC  cursor da grade de golpes (0..3, ordem dos golpes)
--   0x0203B0A9  gPartyMenu.slotId (0..5; 7 = botão Voltar). Grade 2×3 em ordem
--               de linha: esquerda 0,2,4 · direita 1,3,5
--
-- A cada quadro a máquina lê ONDE ESTÁ e dá UM passo na direção do objetivo.
-- Não há espera fixa: a tela seguinte é reconhecida quando o ponteiro muda. Se
-- em 600 quadros o objetivo não for alcançado, desliga o automático e diz em
-- que tela parou — erro de navegação nunca mais se disfarça de erro de decisão.

local CTRL     = 0x03004FE0
local F_ACAO   = 0x0802E439
local F_GOLPE  = 0x0802EA11
local F_TIME   = 0x08030685
local CUR_ACAO  = 0x02023FF8
local CUR_GOLPE = 0x02023FFC
local CUR_TIME  = 0x0203B0A9
-- A CAIXA DE TEXTO COM ▼ ("Urshifu desmaiou!") tem o MESMO ponteiro da animação
-- (0x0802E3B5), então o ponteiro sozinho não diz que o jogo está esperando A.
-- O segundo sinal é o estado do impressor de texto: 0x03000C81 vale 1 só com a
-- caixa parada esperando botão (menus: 3; animação: 0) — medido em fotos de
-- RAM da sandbox, três amostras na caixa e sete fora dela. No FireRed esse é o
-- RENDER_STATE_WAIT do TextPrinter.
--
-- POR QUE NÃO APERTAR A ÀS CEGAS: um A fora de hora numa caixa SIM/NÃO
-- (aprender golpe ao subir de nível) escolhe SIM e pode apagar um golpe da run.
-- No cap de nível não há subida de nível, então na luta de chefe o risco some;
-- mesmo assim o A só sai com os dois sinais juntos, nunca por tempo.
local F_ANIM    = 0x0802E3B5
local F_POS_NOCAUTE = 0x08030611   -- ver a regra (2b) em tocarFila
local TXT_STATE = 0x03000C81
-- Estados do impressor que ESPERAM BOTÃO (RenderText do FireRed): 1 WAIT,
-- 2 CLEAR (espera e limpa), 3 SCROLL_START (espera e rola). Medido: "Urshifu
-- desmaiou!" deu 1; "Feraligatr desmaiou!" deu 2 — e a regra que só aceitava 1
-- deixou o jogo parado na segunda. 0 é imprimindo, 6 é pausa por tempo.
local TXT_ESPERA = { [1] = true, [2] = true, [3] = true }
local quietaN, quietaAss = 0, ""
local rosterFim, rosterMeuFim = nil, nil
local ultimoGolpeVisto = 0
-- LAÇO: a ROM como juiz. Fim de batalha -> registra -> recarrega o save state
-- -> joga de novo. Não é treino (uma luta por minuto não ensina um PPO); é
-- avaliação real com centenas de amostras e, com o log dos golpes, a matéria-
-- prima da próxima autópsia. `rede_laco(2)` liga no slot 2; `rede_laco(false)` desliga.
local lacoSlot = nil
local lacoN, lacoVit = 0, 0
local lacoReload = 0
local LACO_MAX = 2000
local LACO_ARQ = DIR .. "laco-erika.txt"
local function partyViva()
  local vivos = 0
  for k = 0, 5 do
    local o = 0x02024284 + k * 100
    if emu:read16(o + 32) ~= 0 and emu:read16(o + 86) > 0 then vivos = vivos + 1 end
  end
  return vivos
end
-- RAM que toda animação mexe e nenhuma espera por tecla mexe
local function assinaturaBatalha()
  local t = {}
  for s2 = 0, 1 do
    local o = MONS + s2 * STRIDE
    t[#t + 1] = string.format("%d:%d:%d:%d:%d", emu:read16(o + 0x28), emu:read32(o + 0x18),
      emu:read32(o + 0x1C), emu:read32(o + 0x4C), emu:read32(o + 0x50))
  end
  t[#t + 1] = emu:read16(CURMOVE)
  t[#t + 1] = emu:read16(0x02023F1C)        -- gBattleWeather
  return table.concat(t, ";")
end

local K = C.GBA_KEY
local NOMES = {}
for nome, v in pairs(K) do NOMES[v] = nome end

-- DESLIGADO por padrão: `rede_auto(true)` liga. Primeiro prove na sandbox.
local autoLigado = false
local verboso = true

-- objetivo corrente da máquina
local alvo = nil          -- { tipo = "golpe", i = 0..3 } ou { tipo = "troca", slot = 0..5 }
local tecla = nil         -- tecla sendo apertada agora
local faseTecla = 0
local quadrosAlvo = 0
local LIMITE = 600
local subFase = 0         -- para a troca: 0 = escolhendo o slot, 1 = confirmou o slot, falta TROCAR
local ultimoCtrl = 0

local function telaNome(f)
  if f == F_ACAO then return "menu de ação" elseif f == F_GOLPE then return "grade de golpes"
  elseif f == F_TIME then return "tela do time" elseif f == 0x0802E3B5 then return "animação"
  else return string.format("0x%08X", f) end
end

local function apertar(t)
  tecla = t; faseTecla = 0
  nRepetida = 0            -- tecla saiu: a contagem de "botão sem efeito" recomeça
  if verboso then log("[rede] tecla " .. (NOMES[t] or tostring(t))) end
end

-- um passo numa grade 2 colunas × N linhas: devolve a tecla que aproxima `cur` de `dest`
local function passoGrade(cur, dest)
  local lc, cc = cur // 2, cur % 2
  local ld, cd = dest // 2, dest % 2
  if lc < ld then return K.DOWN elseif lc > ld then return K.UP end
  if cc < cd then return K.RIGHT elseif cc > cd then return K.LEFT end
  return nil
end

-- A tela do time NÃO segue a ordem de gPlayerParty: segue a ORDEM DE BATALHA,
-- em que quem entra em campo passa a ser mostrado primeiro. O mapa fica em
-- gBattlePartyCurrentOrder (0x0203B0DC): 3 bytes, dois slots por byte, nibble
-- ALTO primeiro — `01 23 45` com a party intacta, `10 23 45` depois de o
-- Urshifu (slot 1) entrar. Medido em duas fotos de RAM da sandbox. O servidor
-- fala em slot da party (vem da linha PARTY); aqui vira posição do menu.
local ORDEM_BATALHA = 0x0203B0DC
-- Convencao pelos nibbles de gBattlePartyCurrentOrder (a antiga). Na luta real
-- de 11/12 ela ERROU: o jogo (CFRU) reordena a propria gPlayerParty a cada
-- troca (a linha PARTY mostrou Urshifu no slot 0 e Empoleon no 1 depois de
-- Empoleon -> Urshifu), e a tela do time segue essa ordem fisica. Aplicar os
-- nibbles por cima e aplicar a troca duas vezes: mandou o cursor ao slot 0 (o
-- Urshifu caido) em vez do 1. Fica como SEGUNDA tentativa, se a fisica falhar.
local function posicaoNoMenuNibbles(slotParty)
  for pos = 0, 5 do
    local b = emu:read8(ORDEM_BATALHA + (pos // 2))
    local idx = (pos % 2 == 0) and (b >> 4) or (b & 0xF)
    if idx == slotParty then return pos end
  end
  return slotParty
end
-- posicao no menu do time = slot FISICO em gPlayerParty (o servidor ja fala em
-- slots dessa ordem, pela linha PARTY)
local function posicaoNoMenu(slotParty)
  return slotParty
end

local function planejar(acao)
  if acao <= 3 then alvo = { tipo = "golpe", i = acao }
  elseif acao <= 9 then
    local pos = posicaoNoMenu(acao - 4)
    if verboso then console:log(string.format("[rede] troca: slot %d da party = posição %d no menu (nibbles diriam %d)", acao - 4, pos, posicaoNoMenuNibbles(acao - 4))) end
    alvo = { tipo = "troca", slot = pos, slotParty = acao - 4, tentativa = 1 }
  else
    console:log("[rede] a rede quer usar POÇÃO — use você, eu não mexo na mochila")
    return false
  end
  quadrosAlvo = 0; subFase = 0; tecla = nil
  return true
end

-- Roda a cada quadro. Devolve true enquanto há objetivo em curso.
local function tocarFila()
  if alvo == nil then
    -- Sem objetivo. Três casos em que o jogo espera por MIM sem ser menu:
    --
    -- (1) caixa de texto com ▼, ponteiro de "animação" (0x0802E3B5). O estado
    --     do impressor em 0x03000C81 valeu 1 e 2 na sandbox e 0 na luta real do
    --     dono — o slot do impressor não é fixo, então esse sinal caiu. O
    --     critério agora é QUIETUDE: a RAM da batalha (os dois gBattleMons,
    --     golpe atual, clima) sem mudar por 90 quadros em "animação" é espera
    --     por tecla. Animação de verdade mexe nessa RAM (HP, estágios, golpe).
    --     Um A a mais numa animação longa só acelera texto.
    -- (2) tela do time com o MEU ativo vivo: é a pergunta "trocar Pokémon?"
    --     depois de um nocaute inimigo (modo Shift). B = não trocar; a decisão
    --     de trocar é da rede, no menu, não aqui.
    -- (3) ponteiro desconhecido parado: registra no log a cada 300 quadros,
    --     para a regra seguinte nascer de dado.
    if autoLigado and tecla == nil and emu:read32(BTYPE) ~= 0 then
      local f = emu:read32(CTRL)
      if f == F_ANIM then
        local a = assinaturaBatalha()
        if a == quietaAss then quietaN = quietaN + 1 else quietaN = 0; quietaAss = a end
        if quietaN >= 90 then
          quietaN = 0
          log("[rede] ▼ (quietude em animação): A")
          apertar(K.A)
          return true
        end
      elseif f == F_POS_NOCAUTE then
        -- Ponteiro visto na luta real logo após o NOCAUTE INIMIGO (Ogerpon
        -- caiu, Empoleon a 86 HP), parado por milhares de quadros. O dono
        -- confirmou: o Radical Red joga sempre em modo SET, não há pergunta de
        -- troca — é só a caixa de texto do nocaute, com um handler próprio.
        -- B avança texto como A e, por não confirmar nada, é a tecla segura.
        quietaN = quietaN + 1
        if quietaN >= 60 then quietaN = 0; log("[rede] pós-nocaute inimigo (0x08030611): B"); apertar(K.B); return true end
      elseif f == F_TIME and hp(0) > 0 then
        quietaN = quietaN + 1
        if quietaN >= 30 then quietaN = 0; log("[rede] tela do time sem pedido (troca após nocaute?): B"); apertar(K.B); return true end
      elseif f ~= F_ACAO and f ~= F_GOLPE and f ~= F_TIME and f ~= F_POS_NOCAUTE then
        quietaN = quietaN + 1
        if quietaN % 300 == 0 then log(string.format("[rede] parado em ponteiro desconhecido 0x%08X há %d quadros (hp0=%d)", f, quietaN, hp(0))) end
      else
        quietaN = 0
      end
    end
    if tecla == nil then return false end
  end
  -- tecla em curso: 4 quadros apertada, 6 solta (o jogo precisa da borda)
  if tecla ~= nil then
    if faseTecla == 0 then emu:setKeys(1 << tecla)
    elseif faseTecla == 4 then emu:setKeys(0)
    elseif faseTecla >= 10 then tecla = nil end
    faseTecla = faseTecla + 1
    return true
  end
  quadrosAlvo = quadrosAlvo + 1
  local f = emu:read32(CTRL)
  if quadrosAlvo > LIMITE then
    if alvo.tipo == "troca" and alvo.tentativa == 1 and f == F_TIME then
      -- a posicao fisica nao deu (provavelmente escolhi um caido e o jogo mostrou
      -- "sem energia"): fecho a mensagem com B e tento a convencao dos nibbles
      local alt = posicaoNoMenuNibbles(alvo.slotParty)
      console:log(string.format("[rede] posição %d não deu para o slot %d; tento a convenção dos nibbles: posição %d",
        alvo.slot, alvo.slotParty, alt))
      alvo.slot = alt; alvo.tentativa = 2; quadrosAlvo = 0; subFase = 0
      apertar(K.B)
      return true
    end
    console:log(string.format("[rede] não cheguei ao objetivo em %d quadros; parei em %s. Automático DESLIGADO.",
      LIMITE, telaNome(f)))
    autoLigado = false; alvo = nil
    return false
  end

  if alvo.tipo == "golpe" then
    if f == F_ACAO then
      local c = emu:read8(CUR_ACAO)
      if c ~= 0 then apertar(passoGrade(c, 0)) else apertar(K.A) end
    elseif f == F_GOLPE then
      local c = emu:read8(CUR_GOLPE)
      if c ~= alvo.i then apertar(passoGrade(c, alvo.i))
      else apertar(K.A); subFase = 1 end
    elseif f == F_TIME then
      if hp(0) == 0 then
        -- troca FORÇADA e a resposta foi um golpe: não há o que apertar. Antes
        -- isto virava B infinito até o limite; agora desliga e avisa.
        console:log("[rede] o jogo pede quem ENTRA e a resposta foi um golpe — automático DESLIGADO")
        autoLigado = false; alvo = nil; return false
      end
      apertar(K.B)                     -- não era para estar aqui: volta
    else
      -- animação: se já confirmei o golpe, o objetivo acabou
      if subFase == 1 then alvo = nil; return false end
    end
    return true
  end

  if alvo.tipo == "troca" then
    if f == F_ACAO then
      local c = emu:read8(CUR_ACAO)
      if c ~= 2 then apertar(passoGrade(c, 2)) else apertar(K.A) end
    elseif f == F_GOLPE then
      apertar(K.B)
    elseif f == F_TIME then
      local c = emu:read8(CUR_TIME)
      if subFase == 0 then
        if c == 7 then apertar(K.UP)                       -- saiu do Voltar
        elseif c ~= alvo.slot then apertar(passoGrade(c, alvo.slot))
        else apertar(K.A); subFase = 1 end                 -- abre o submenu do Pokémon
      elseif subFase == 1 then
        -- submenu aberto: TROCAR é a primeira opção. Se o slotId mudou, o A
        -- anterior não foi no slot certo — volta à fase 0.
        if c ~= alvo.slot then subFase = 0
        else apertar(K.A); subFase = 2 end
      else
        -- TROCAR já confirmado: a tela do time ainda fica aberta alguns quadros
        -- enquanto o jogo monta a entrada. Apertar A aqui de novo (como a
        -- primeira versão fazia) só atropela texto; espera a tela mudar.
      end
    else
      if subFase >= 1 then alvo = nil; return false end
    end
    return true
  end
  alvo = nil
  return false
end

-- "o jogo está esperando por mim" — lido, não inferido
local function minhaVez()
  local f = emu:read32(CTRL)
  return f == F_ACAO or (f == F_TIME and hp(0) == 0)
end

-- Injeta uma decisão sem esperar a rede — para EXERCITAR um caminho de botões
-- na sandbox (troca voluntária, por exemplo) sem depender de a rede o escolher.
-- Executa mesmo com o automático desligado: é o único jeito de testar o dedo
-- isolado da decisão. Nunca usar na luta de verdade.
--   rede_forcar(0..3)  golpe   rede_forcar(4..9)  trocar para o slot da party
function rede_forcar(acao)
  if planejar(acao) then
    log(string.format("[rede] FORÇADO acao %d (teste)", acao))
  end
end

function rede_laco(slot)
  if slot == false or slot == nil then
    lacoSlot = nil
    log("[rede] laço desligado")
    return
  end
  lacoSlot = slot
  autoLigado = true; perguntei = false; repetida, nRepetida = nil, 0
  log(string.format("[rede] LAÇO LIGADO: ao fim de cada batalha recarrego o save state %d e jogo de novo (máx. %d). Resultados em %s", slot, LACO_MAX, LACO_ARQ))
end

function rede_verboso(v)
  verboso = (v ~= false)
  console:log("[rede] registro de teclas " .. (verboso and "LIGADO" or "desligado"))
end

function rede_auto(lig)
  autoLigado = (lig ~= false)
  -- ligar reabre a pergunta do menu atual: se a decisão já tinha saído em modo
  -- conselho, ninguém a executou, e sem isto o jogo ficaria parado no menu
  perguntei = false
  repetida, nRepetida = nil, 0
  console:log("[rede] automático " .. (autoLigado and "LIGADO — não toque no controle" or "desligado"))
end

local function aoFrame()
  frame = frame + 1
  -- enquanto há tecla na fila, o script está no meio de uma jogada: não lê
  -- estado nem pede conselho, senão pediria com a tela a meio caminho
  if tocarFila() then return end
  local bt = emu:read32(BTYPE)

  if bt == 0 and lacoReload > 0 then
    lacoReload = lacoReload - 1
    if lacoReload == 0 and lacoSlot then
      local ok, err = pcall(function() emu:loadStateSlot(lacoSlot) end)
      log("[rede] laço: save state " .. tostring(lacoSlot) .. " recarregado: " .. tostring(ok) .. (ok and "" or (" " .. tostring(err))))
      ultimoGolpeVisto = 0; perguntei = false; quietaN = 0
      repetida, nRepetida = nil, 0
    end
  end
  if bt == 0 then
    if emLuta then
      emLuta = false
      rosterFim = roster[1]; rosterMeuFim = roster[0]
      roster = { [0] = {}, [1] = {} }; itemInicial = {}
      -- a automação morre com a batalha: fora dela o A iria para o overworld
      -- (aconteceu: o script atravessou o texto do pós-derrota apertando A)
      if lacoSlot then
        lacoN = lacoN + 1
        -- Resultado pelo ROSTER (gBattleMons visto durante a luta), não por
        -- gPlayerParty: no instante em que gBattleTypeFlags zera a party ainda
        -- não foi sincronizada, e quem nunca saiu de campo aparece com o HP de
        -- antes da luta — duas derrotas saíram como "VITORIA | 1 meus vivos".
        local caidos, meusCaidos = 0, 0
        for _, r in ipairs(rosterFim or {}) do if r.hp == 0 then caidos = caidos + 1 end end
        for _, r in ipairs(rosterMeuFim or {}) do if r.hp == 0 then meusCaidos = meusCaidos + 1 end end
        local meusVivos = 6 - meusCaidos
        local res = (caidos >= 6) and "VITORIA" or ((meusCaidos >= 6) and "derrota" or "indefinido")
        if res == "VITORIA" then lacoVit = lacoVit + 1 end
        local linha = string.format("%s | luta %d | %s | %d turnos | %d dela caíram | %d meus vivos | seq até %d",
          os.date("%H:%M:%S"), lacoN, res, turno, caidos, meusVivos, seq)
        log("[rede] LAÇO " .. linha .. string.format(" | acumulado %d/%d", lacoVit, lacoN))
        local f = io.open(LACO_ARQ, "a"); if f then f:write(linha, "\n"); f:close() end
        alvo = nil
        if lacoN >= LACO_MAX then lacoSlot = nil; autoLigado = false; log("[rede] laço: limite atingido") end
        lacoReload = 120                      -- deixa o pós-batalha assentar antes de recarregar
      else
        if autoLigado then log("[rede] fim de batalha — automático DESLIGADO") end
        autoLigado = false; alvo = nil
        log("[rede] fim de batalha")
      end
    end
    return
  end
  if not emLuta then
    emLuta = true
    turno = 0
    assinaturaTurno = ""
    roster = { [0] = {}, [1] = {} }; itemInicial = {}
    cooldown = {}; espAtiva = {}
    console:log("[rede] batalha detectada")
  end

  verRoster()

  -- O GOLPE QUE A CHEFE USOU, lido quando gCurrentMove muda com o atacante no
  -- banco 1 (0x02023D6B). A autópsia da luta real contra a Erika precisou
  -- disto e não tinha: "Kartana tirou 59% da Primarina" não diz se foi Grassy
  -- Glide (o sim previa 173%) ou Cut — e a diferença é a pergunta inteira.
  -- Quem usou: pelo MOVESET, não pelo byte do atacante (0x02023D6B), que só
  -- vale no instante em que a IA decide — fora dele atribuía o Flash Cannon do
  -- Empoleon ao Sceptile. Golpe que só o banco 1 tem = da chefe; só o banco 0
  -- = meu; nos dois = ambíguo, e fica dito.
  local cm = emu:read16(CURMOVE)
  if cm ~= 0 and cm ~= ultimoGolpeVisto then
    ultimoGolpeVisto = cm
    local tem = { [0] = false, [1] = false }
    for b = 0, 1 do
      for i = 0, 3 do if emu:read16(MONS + b * STRIDE + 0x0C + i * 2) == cm then tem[b] = true end end
    end
    local quem = (tem[1] and not tem[0]) and "chefe" or ((tem[0] and not tem[1]) and "eu" or "ambíguo")
    log(string.format("[rede] golpe %d por %s (meu %d hp%d · chefe %d hp%d)", cm, quem, especie(0), hp(0), especie(1), hp(1)))
  end

  -- quem ENTROU em campo agora leva cooldown 1; o decremento acontece a cada
  -- decisão (abaixo), que é onde o motor também decrementa
  for s = 0, 1 do
    local sp = especie(s)
    if sp ~= 0 and espAtiva[s] ~= sp then espAtiva[s] = sp; cooldown[s] = 1 end
  end

  -- "o jogo está esperando" é inferido por QUIETUDE: nada muda há 40 frames.
  -- Não é elegante, mas é o que dá para fazer sem localizar a struct do menu —
  -- e é o mesmo critério que o auto-ia.lua usou para coletar milhares de
  -- decisões reais, então já se sabe que funciona na prática.
  local a = assinatura()
  -- Mudou a situação (HP, golpe, quem está em campo): a resposta em curso vale
  -- para um estado que já não existe, então ela é descartada — E a pergunta
  -- fica liberada de novo. Sem o segundo passo o menu ficava aberto com a
  -- resposta pronta no arquivo e ninguém a lendo: aconteceu na luta real
  -- (Ogerpon curou 11%→17% pelo Grassy Terrain logo após o pedido) e na
  -- sandbox (Seismic Toss), onde eu culpei só o servidor-fantasma.
  if a == assinaturaAnt then parado = parado + 1
  else
    parado = 0; assinaturaAnt = a; aguardando = false; perguntei = false
    -- estado mudou: a mesma resposta de novo NÃO é botão sem efeito. A trava
    -- das 6 repetições disparou na luta real com Ice Punch recomendado 6
    -- vezes seguidas em turnos diferentes — correto da rede, errado da trava.
    nRepetida = 0
  end

  -- Antes: "nada muda há 40 quadros". Agora: o ponteiro do controlador diz que
  -- o menu de ação está aberto (ou a tela do time, se o seu caiu).
  --
  -- UMA pergunta por aparição do menu. Na primeira versão com olhos a condição
  -- era só "é a minha vez", verdadeira em TODO quadro com o menu aberto: 60
  -- pedidos por segundo, e a trava de "mesma ação 6 vezes" desligava o
  -- automático antes de a primeira tecla sair. A quietude antiga limitava isso
  -- sem querer; aqui o limite é explícito.
  local vez = minhaVez()
  if not vez then perguntei = false end
  if vez and parado >= 40 and not aguardando and not perguntei then
    perguntei = true
    -- O turno só avança quando a situação MUDOU.
    --
    -- Antes ele subia a cada pergunta, e em modo conselho a mesma situação é
    -- perguntada várias vezes enquanto você pensa — 28 perguntas para 12 turnos
    -- reais. Como a observação carrega `turno/50`, a rede decidia achando que
    -- a luta estava muito mais adiantada do que está.
    if a ~= assinaturaTurno then
      turno = turno + 1
      assinaturaTurno = a
    end
    if escreverPedido() then aguardando = true; esperaResp = 0 end
    for s = 0, 1 do if (cooldown[s] or 0) > 0 then cooldown[s] = cooldown[s] - 1 end end
  end

  if aguardando then
    -- TEMPO LIMITE da espera: se o servidor for reiniciado no meio de um pedido
    -- (aconteceu ao ligar o sorteio), a resposta nunca vem e um menu estático
    -- não muda a assinatura — ficaria esperando para sempre. 300 quadros sem
    -- resposta: pergunta de novo, com seq novo.
    esperaResp = esperaResp + 1
    if esperaResp > 300 then
      esperaResp = 0; aguardando = false; perguntei = false
      log("[rede] sem resposta do servidor em 300 quadros - vou perguntar de novo")
    end
    local acao, nome = lerResposta()
    if acao then
      esperaResp = 0
     local ok, err = pcall(function()
      aguardando = false
      ultimaAcao = acao
      -- `nome` vem do servidor já como a linha inteira do turno. O número da
      -- ação sai junto: foi a falta dele que escondeu por uma rodada que o Lua
      -- tratava uma resposta de troca como golpe.
      log(string.format("[rede] seq %d acao %d: %s", seq, acao, nome or "?"))
      if acao == repetida then nRepetida = nRepetida + 1
      else repetida = acao; nRepetida = 1 end
      -- A trava e do modo AUTOMATICO: la, a mesma acao repetida significa que
      -- os botoes nao surtiram efeito. No modo conselho ela repete porque voce
      -- esta pensando, e o aviso so assusta.
      if autoLigado and nRepetida >= 6 then
        autoLigado = false
        console:log("[rede] MESMA ação 6 vezes sem o estado mudar — os botões não")
        console:log("[rede] estão surtindo efeito. Automático DESLIGADO; assuma o")
        console:log("[rede] controle e me diga em que tela o jogo parou.")
      end
      if autoLigado then
        if planejar(acao) then
          parado = 0
          assinaturaAnt = ""
        end
      end
     end)
     if not ok then log("[rede] ERRO ao tratar a resposta: " .. tostring(err)) end
    end
  end
end

function rede_status()
  console:log(string.format("[rede] %s · frame %d · seq %d · última ação: %s",
    emLuta and "em batalha" or "fora", frame, seq, tostring(ultimaAcao)))
  for l = 0, 1 do
    local nomes = {}
    for _, r in ipairs(roster[l]) do nomes[#nomes + 1] = string.format("%d(%d)", r.sp, r.hp) end
    console:log(string.format("   %s: %s", l == 0 and "seu time" or "chefe",
      table.concat(nomes, ", ")))
  end
end

-- Recarregável: remove o callback da execução anterior antes de registrar.
--
-- Sem isto, rodar `dofile` de novo ADICIONA um segundo callback e o antigo
-- continua disparando a cada frame — inclusive com o bug que você acabou de
-- corrigir. O sintoma é cruel: o erro aponta uma linha que já não existe no
-- arquivo, e nenhuma edição parece surtir efeito.
if _G.RR_CB_REDE then
  pcall(function() callbacks:remove(_G.RR_CB_REDE) end)
end
_G.RR_CB_REDE = callbacks:add("frame", aoFrame)
console:log("[rede] carregado. Modo CONSELHO: voce joga, ele diz o que fazer.")
console:log("[rede] a cada turno sai quem esta em campo dos dois lados, com HP,")
console:log("[rede] e a jogada recomendada com a confianca da rede.")
