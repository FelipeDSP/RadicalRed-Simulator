-- registrar-dano.lua — grava o DANO REAL de cada golpe, no jogo rodando.
--
-- O `auto-ia.lua` validou a ESCOLHA da IA do chefe (qual golpe ela usa). Este
-- valida o RESULTADO: quanto dano sai de fato. São perguntas diferentes, e a
-- segunda nunca tinha sido medida contra o jogo em execução — só contra a
-- função de estimativa da ROM, chamada no interpretador.
--
-- O QUE ISTO FECHA
--   1. Crítico. A tabela de gen 3 ({16,8,4,3,2}) não existe no binário do
--      Radical Red, então a taxa de 1/24 e o x1,5 são SUPOSIÇÃO minha. Aqui não
--      preciso achar flag nenhuma: com amostra suficiente do mesmo confronto, o
--      dano se espalha pelos 16 valores da rolagem, e os críticos aparecem como
--      um grupo acima do máximo sem crítico. A taxa sai contada, não suposta.
--   2. O desvio de ~2,1x nos golpes Grass do Electrode-Hisui, que ficou sem
--      causa (stats, habilidade e efetividade já foram descartados).
--   3. Precisão: errada é dano zero, e a fração de zeros mede o acerto real.
--   4. A fórmula inteira de ponta a ponta, com clima, terreno, item e stages.
--
-- COMO USAR — você joga NORMAL, isto só observa.
--   1. dofile("C:/Users/estud/Desktop/teste/rl-arena/rom/registrar-dano.lua")
--   2. Jogue. Batalhas de treinador rendem mais que as de mato, porque repetem
--      os mesmos confrontos (é a repetição que mede a rolagem e o crítico).
--   3. rrdano_status() a qualquer momento; o arquivo é gravado continuamente.
--
-- POR QUE NÃO DEDUPLICA (o auto-ia.lua deduplica)
-- Lá, a mesma situação repetida não calibrava nada. Aqui a repetição É a
-- medição: 40 usos do mesmo golpe no mesmo alvo são 40 amostras da rolagem.
--
-- HONESTIDADE SOBRE O QUE ELE NÃO SABE
-- Queda de HP também vem de recuo, veneno, queimadura, areia, Life Orb e
-- Rocky Helmet. Este script NÃO tenta adivinhar qual é qual: grava tudo com
-- contexto (quem estava ativo, qual golpe executava, quem perdeu HP) e deixa a
-- separação para a análise, que tem o dado do jogo para decidir. Coletor que
-- adivinha é coletor que mente baixinho.

local BTYPE   = 0x02022B4C   -- gBattleTypeFlags
local ACTIVE  = 0x02023BCC   -- gActiveBattler
local CURMOVE = 0x02023D4A   -- gCurrentMove
local REL     = 0x02023D6B   -- battler relacionado (ver rom/ACHADOS.md)
local MONS    = 0x02023BE4   -- gBattleMons
local STRIDE  = 0x58
local SLOTS   = 4            -- cobre duplas; em simples os slots 2 e 3 ficam zerados

local SAIDA = "C:/Users/estud/Desktop/teste/rl-arena/rrai-dano.csv"
local QUIETO = 20            -- frames sem nova queda para fechar um evento
local TETO = 20000           -- linhas; depois disso para de gravar

local CAB = "tipo;n;frame;tipoBatalha;golpe;ativo;rel;alvo;hpAntes;hpDepois;dano;quedas;atacante;defensor"

local log = {}
local arquivo = nil
local frame = 0
local emLuta = false

-- por slot: hp do frame anterior, e o evento de queda em aberto
local hpAnt = {}
local aberto = {}

local function naRam(p) return p >= 0x02000000 and p <= 0x03FFFFFF end

-- Estado COMPLETO do Pokémon, incluindo os stats de batalha — sem eles o motor
-- não consegue refazer a conta, e a comparação viraria chute. Foi exatamente o
-- que invalidou a primeira comparação motor-vs-ROM: cada lado com stats seus.
local function mon(slot)
  local o = MONS + slot * STRIDE
  local mv, st = {}, {}
  for i = 0, 3 do mv[#mv + 1] = emu:read16(o + 0x0C + i * 2) end
  for i = 0, 7 do st[#st + 1] = emu:read8(o + 0x18 + i) end
  return string.format("%d|%d|%d|%d|%d|%d|%d|%s|%d|%d|%d|%s|%d|%d|%d",
    emu:read16(o + 0x00),            -- espécie
    emu:read8(o + 0x2A),             -- nível
    emu:read16(o + 0x02),            -- atk
    emu:read16(o + 0x04),            -- def
    emu:read16(o + 0x06),            -- spe
    emu:read16(o + 0x08),            -- spa
    emu:read16(o + 0x0A),            -- spd
    table.concat(mv, "."),           -- golpes
    emu:read8(o + 0x20),             -- habilidade
    emu:read8(o + 0x21),             -- tipo1
    emu:read8(o + 0x22),             -- tipo2
    table.concat(st, "."),           -- stages (6 = neutro)
    emu:read16(o + 0x28),            -- hp
    emu:read16(o + 0x2C),            -- maxhp
    emu:read16(o + 0x2E))            -- item
end

local function especie(slot)
  return emu:read16(MONS + slot * STRIDE + 0x00)
end

local function hp(slot)
  return emu:read16(MONS + slot * STRIDE + 0x28)
end

local function gravar(linha)
  log[#log + 1] = linha
  if arquivo then arquivo:write(linha .. "\n"); arquivo:flush() end
end

-- Fecha um evento de queda e escreve a linha. O atacante é gravado como o slot
-- ATIVO no momento, mas o campo `alvo` diz quem perdeu HP: quando os dois são o
-- mesmo slot, é dano em si próprio (recuo, Life Orb), e a análise separa.
local function fechar(slot)
  local ev = aberto[slot]
  if ev == nil then return end
  aberto[slot] = nil
  local dano = ev.hpAntes - ev.hpDepois
  if dano <= 0 then return end
  if #log >= TETO then return end
  gravar(string.format("D;%d;%d;%08X;%d;%d;%d;%d;%d;%d;%d;%d;%s;%s",
    #log, ev.frame, emu:read32(BTYPE), ev.golpe, ev.ativo, ev.rel,
    slot, ev.hpAntes, ev.hpDepois, dano, ev.quedas,
    ev.atacante, mon(slot)))
end

-- Quem ENTRA EM CAMPO, com estado completo.
--
-- É o teste mais fundo que existe aqui. Dano é detalhe fino; se a ESPÉCIE, o
-- NÍVEL, o ITEM ou os GOLPES do time do chefe não baterem com o que o simulador
-- monta, nada do que vem depois importa. Uma linha por Pokémon que pisa no
-- campo, dos dois lados, e a comparação vira campo a campo.
local espAnt = {}

local function verEntradas()
  for s = 0, SLOTS - 1 do
    local sp = especie(s)
    if sp ~= 0 and espAnt[s] ~= sp then
      espAnt[s] = sp
      gravar(string.format("E;%d;%d;%08X;0;%d;0;%d;0;0;0;0;%s;%s",
        #log, frame, emu:read32(BTYPE), s, s, mon(s), ""))
    elseif sp == 0 then
      espAnt[s] = nil
    end
  end
end


-- TODO golpe executado, com dano ou sem.
--
-- O registro por queda de HP só vê golpe que machuca, e isso enviesa a medida
-- de fidelidade: Nasty Plot, Bulk Up e Thunder Wave sumiriam da amostra, e são
-- justamente as escolhas em que a IA mais se diferencia de "bater mais forte".
-- Aqui a linha sai quando `gCurrentMove` MUDA, independentemente de dano.
local golpeAnt = 0

local function temGolpe(slot, g)
  local o = MONS + slot * STRIDE
  for i = 0, 3 do
    if emu:read16(o + 0x0C + i * 2) == g then return true end
  end
  return false
end

local function verGolpes()
  local g = emu:read16(CURMOVE)
  if g == golpeAnt then return end
  golpeAnt = g
  if g == 0 then return end

  -- QUEM atacou, descoberto pelo GOLPE e não por gActiveBattler.
  --
  -- Eu usava gActiveBattler como atacante. Ele vale 2 durante a execucao do
  -- golpe, e numa batalha simples os bancos sao 0 e 1 — entao `mon(2)` lia um
  -- Pokemon vazio e TODAS as 48 linhas de uma luta inteira sairam com o
  -- atacante zerado. Nenhum erro, nenhum aviso, so dado inutil.
  --
  -- Achar pelo moveset nao precisa de endereco nenhum e se valida sozinho: se
  -- os dois tem o golpe, ou nenhum tem, a linha e descartada em vez de chutada.
  local dono = nil
  for s = 0, 1 do
    if especie(s) ~= 0 and temGolpe(s, g) then
      if dono ~= nil then return end      -- ambiguo: os dois tem
      dono = s
    end
  end
  if dono == nil then return end
  local alvo = 1 - dono

  gravar(string.format("M;%d;%d;%08X;%d;%d;%d;%d;0;0;0;0;%s;%s",
    #log, frame, emu:read32(BTYPE), g, dono, emu:read8(REL), alvo,
    mon(dono), mon(alvo)))
end


local function zerar()
  for s = 0, SLOTS - 1 do hpAnt[s] = nil; aberto[s] = nil; espAnt[s] = nil end
  golpeAnt = 0
end

local function aoFrame()
  frame = frame + 1
  local bt = emu:read32(BTYPE)

  if bt == 0 then
    if emLuta then
      for s = 0, SLOTS - 1 do fechar(s) end
      zerar()
      emLuta = false
      console:log(string.format("[dano] fim de batalha · %d eventos no total", #log))
    end
    return
  end
  if not emLuta then emLuta = true; zerar() end
  verEntradas()
  verGolpes()

  for s = 0, SLOTS - 1 do
    local sp = especie(s)
    local h = hp(s)
    if sp == 0 then
      hpAnt[s] = nil
    else
      local ant = hpAnt[s]
      if ant ~= nil and h < ant then
        -- queda: abre ou estende o evento
        local ev = aberto[s]
        if ev == nil then
          aberto[s] = {
            frame = frame, hpAntes = ant, hpDepois = h, quedas = 1,
            golpe = emu:read16(CURMOVE),
            ativo = emu:read8(ACTIVE), rel = emu:read8(REL),
            -- o atacante é fotografado AGORA: se ele trocar ou desmaiar depois,
            -- a linha ainda descreve o estado em que o golpe saiu
            atacante = mon(math.min(emu:read8(ACTIVE), SLOTS - 1)),
            ultimo = frame,
          }
        else
          ev.hpDepois = h; ev.quedas = ev.quedas + 1; ev.ultimo = frame
        end
      elseif ant ~= nil and h > ant then
        -- curou: qualquer evento aberto já acabou
        fechar(s)
      end
      -- fecha por silêncio: a barra de HP anima por vários frames, e sem isto
      -- um golpe viraria dezenas de linhas de 1 de dano cada
      local ev = aberto[s]
      if ev ~= nil and frame - ev.ultimo >= QUIETO then fechar(s) end
      hpAnt[s] = h
    end
  end
end

-- Chame DEPOIS de carregar um save state.
--
-- Carregar um state no meio da luta devolve a RAM a um ponto anterior, mas o
-- script ainda guarda o HP do frame que acabou de passar. Sem zerar, a primeira
-- comparação depois do carregamento vê HP "caindo" de um instante que nunca
-- existiu e grava um evento inventado. Uma linha falsa estraga a medição
-- inteira, porque é indistinguível de uma real na hora da análise.
function rrdano_reset()
  zerar()
  console:log("[dano] estado zerado — pode recarregar o save state à vontade")
end


function rrdano_status()
  console:log(string.format("[dano] %s · %d eventos · frame %d",
    emLuta and "em batalha" or "fora de batalha", #log, frame))
  if #log > 0 then console:log("[dano] última: " .. log[#log]) end
end

function rrdano_dump()
  console:log("=== INICIO (" .. #log .. " linhas) ===")
  console:log(CAB)
  for _, l in ipairs(log) do console:log(l) end
  console:log("=== FIM ===")
end

local f, err = io.open(SAIDA, "w")
if f then
  arquivo = f
  arquivo:write(CAB .. "\n")
  arquivo:flush()
  console:log("[dano] gravando em " .. SAIDA)
else
  console:log("[dano] sem arquivo (" .. tostring(err) .. ") — use rrdano_dump()")
end

-- Recarregável: remove o callback da execução anterior antes de registrar.
--
-- Sem isto, rodar `dofile` de novo ADICIONA um segundo callback e o antigo
-- continua disparando a cada frame — inclusive com o bug que você acabou de
-- corrigir. O sintoma é cruel: o erro aponta uma linha que já não existe no
-- arquivo, e nenhuma edição parece surtir efeito.
if _G.RR_CB_DANO then
  pcall(function() callbacks:remove(_G.RR_CB_DANO) end)
end
_G.RR_CB_DANO = callbacks:add("frame", aoFrame)
console:log("[dano] carregado. Jogue normal; lutas de TREINADOR valem mais,")
console:log("[dano] porque repetem os mesmos confrontos. rrdano_status() mostra o total.")
