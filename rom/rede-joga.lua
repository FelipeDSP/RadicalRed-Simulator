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
local function mon(slot)
  local o = MONS + slot * STRIDE
  local mv, pp, st = {}, {}, {}
  for i = 0, 3 do mv[#mv + 1] = emu:read16(o + 0x0C + i * 2) end
  for i = 0, 3 do pp[#pp + 1] = emu:read8(o + 0x24 + i) end
  -- estágios: a ROM guarda 6 como neutro; o lado JS converte
  for i = 0, 7 do st[#st + 1] = emu:read8(o + 0x18 + i) end
  local status2 = emu:read32(o + 0x50)
  return string.format("%d|%d|%d|%d|%d|%d|%d|%s|%s|%d|%d|%d|%s|%d|%d|%d|%s|%d|%d",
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
    cooldown[slot] or 0)
end

local function especie(slot) return emu:read16(MONS + slot * STRIDE + 0x00) end
local function hp(slot) return emu:read16(MONS + slot * STRIDE + 0x28) end

-- ---------------- roster ----------------
-- O banco não é legível pelo `gBattleMons`, que só tem os ativos. Mas Pokémon
-- no banco não toma dano: basta lembrar o último estado de cada um conforme
-- entra e sai. Isso evita ter de localizar gPlayerParty/gEnemyParty, que era o
-- maior risco desta etapa.
local roster = { [0] = {}, [1] = {} }   -- lado -> lista na ordem em que apareceram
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
local seq = 0
local aguardando = false
local ultimaAcao = nil
local frame = 0
local emLuta = false
local parado = 0
local assinaturaAnt = ""
local perguntei = false     -- já perguntei para ESTA aparição do menu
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
  if verboso then console:log("[rede] tecla " .. (NOMES[t] or tostring(t))) end
end

-- um passo numa grade 2 colunas × N linhas: devolve a tecla que aproxima `cur` de `dest`
local function passoGrade(cur, dest)
  local lc, cc = cur // 2, cur % 2
  local ld, cd = dest // 2, dest % 2
  if lc < ld then return K.DOWN elseif lc > ld then return K.UP end
  if cc < cd then return K.RIGHT elseif cc > cd then return K.LEFT end
  return nil
end

local function planejar(acao)
  if acao <= 3 then alvo = { tipo = "golpe", i = acao }
  elseif acao <= 9 then alvo = { tipo = "troca", slot = acao - 4 }
  else
    console:log("[rede] a rede quer usar POÇÃO — use você, eu não mexo na mochila")
    return false
  end
  quadrosAlvo = 0; subFase = 0; tecla = nil
  return true
end

-- Roda a cada quadro. Devolve true enquanto há objetivo em curso.
local function tocarFila()
  if alvo == nil then return false end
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
      else
        -- submenu aberto: TROCAR é a primeira opção. Se o slotId mudou, o A
        -- anterior não foi no slot certo — volta à fase 0.
        if c ~= alvo.slot then subFase = 0
        else apertar(K.A); subFase = 2 end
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

  if bt == 0 then
    if emLuta then
      emLuta = false
      roster = { [0] = {}, [1] = {} }
      console:log("[rede] fim de batalha")
    end
    return
  end
  if not emLuta then
    emLuta = true
    turno = 0
    assinaturaTurno = ""
    roster = { [0] = {}, [1] = {} }
    cooldown = {}; espAtiva = {}
    console:log("[rede] batalha detectada")
  end

  verRoster()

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
  if a == assinaturaAnt then parado = parado + 1 else parado = 0; assinaturaAnt = a; aguardando = false end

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
    if escreverPedido() then aguardando = true end
    for s = 0, 1 do if (cooldown[s] or 0) > 0 then cooldown[s] = cooldown[s] - 1 end end
  end

  if aguardando then
    local acao, nome = lerResposta()
    if acao then
      aguardando = false
      ultimaAcao = acao
      -- `nome` vem do servidor já como a linha inteira do turno
      console:log("[rede] " .. (nome or "?"))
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
