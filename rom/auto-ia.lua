-- auto-ia.lua — joga sozinho contra o mesmo chefe, em laço, e registra as
-- decisões da IA. Objetivo: trocar "você joga 20 lutas na mão" por "deixa
-- rodando meia hora e volta com milhares de decisões".
--
-- Capacidades confirmadas nesta build (testar-controle.lua):
--   emu:setKeys / addKeys / clearKeys · emu:loadStateSlot · C.GBA_KEY.* · io
--
-- COMO USAR
--   1. Entre na batalha do chefe e vá até a tela de ESCOLHER GOLPE.
--   2. Salve um save state no slot 1  (Shift+F1).
--      Salvar JÁ DENTRO da luta é de propósito: o laço não gasta frames
--      pulando diálogo, e cada rodada começa direto na decisão.
--   3. dofile("C:/Users/estud/Desktop/teste/rl-arena/rom/auto-ia.lua")
--   4. rrai_auto(300)      -- joga 300 lutas e para
--   5. Ligue o fast-forward (Tab) e vá fazer outra coisa.
--   6. No fim: rrai_dump()  (ou leia o arquivo, se gravou)
--
-- DE ONDE VEM A VARIEDADE
-- Recarregar o mesmo state devolve o RNG ao mesmo valor, então a luta se
-- repetiria idêntica e eu teria N cópias da mesma decisão. A variação vem de
-- duas fontes: um número aleatório de frames parado antes de agir, e os GOLPES
-- que o piloto escolhe (cursor sorteado). Caminhos diferentes ⇒ HPs diferentes
-- ⇒ a IA em situações diferentes, que é o que calibra os efeitos.

local BTYPE   = 0x02022B4C
local ACTIVE  = 0x02023BCC
local CURMOVE = 0x02023D4A
local MONS    = 0x02023BE4
local STRIDE  = 0x58
local AI_PTR  = 0x02023FF4

local SAIDA = "C:/Users/estud/Desktop/teste/rl-arena/rrai-auto.csv"
local SLOT  = 1

local K = C.GBA_KEY
local function tecla(i) return 1 << i end

local log = {}
local chaves = {}          -- dedup: situação idêntica não entra duas vezes
local flagsVistas = {}
local arquivo = nil

local alvo = 0             -- quantas lutas rodar
local lutas = 0
local frame = 0
local esperando = 0        -- frames de ociosidade sorteados
local frameLuta = 0
local emLuta = false
local ligado = false
local proximaTecla = 0

local function naRam(p) return p >= 0x02000000 and p <= 0x03FFFFFF end

local function structIA()
  local rec = emu:read32(AI_PTR)
  if not naRam(rec) then return nil end
  local ia = emu:read32(rec + 0x14)
  if not naRam(ia) then return nil end
  return ia
end

local function hexa(e, n)
  local t = {}
  for i = 0, n - 1 do t[#t + 1] = string.format("%02x", emu:read8(e + i)) end
  return table.concat(t)
end

local function mon(bank)
  local o = MONS + bank * STRIDE
  local mv, pp, st = {}, {}, {}
  for i = 0, 3 do mv[#mv + 1] = emu:read16(o + 0x0C + i * 2) end
  for i = 0, 3 do pp[#pp + 1] = emu:read8(o + 0x24 + i) end
  for i = 0, 7 do st[#st + 1] = emu:read8(o + 0x18 + i) end
  return string.format("%d|%d|%d|%d|%s|%s|%d|%d|%d|%s|%d|%d",
    emu:read16(o + 0x00), emu:read8(o + 0x2A),
    emu:read16(o + 0x28), emu:read16(o + 0x2C),
    table.concat(mv, "."), table.concat(pp, "."),
    emu:read8(o + 0x20), emu:read8(o + 0x21), emu:read8(o + 0x22),
    table.concat(st, "."), emu:read32(o + 0x4C), emu:read16(o + 0x2E))
end

local function registrar()
  local ia = structIA()
  if ia == nil then return end
  local flags = emu:read32(ia + 0x0C)
  if flags == 0 then return end
  if not flagsVistas[flags] then
    flagsVistas[flags] = true
    console:log(string.format("[auto] aiFlags=0x%X", flags))
  end
  local s0, s1 = emu:read8(ia + 0x04), emu:read8(ia + 0x05)
  local s2, s3 = emu:read8(ia + 0x06), emu:read8(ia + 0x07)
  if s0 == 0 and s1 == 0 and s2 == 0 and s3 == 0 then return end

  local m0, m1 = mon(0), mon(1)
  -- dedup pela situação inteira: repetir a mesma linha mil vezes não calibra nada
  local ch = string.format("%d.%d.%d.%d|%s|%s", s0, s1, s2, s3, m0, m1)
  if chaves[ch] then return end
  chaves[ch] = true

  local linha = string.format("%d;%08X;%d;%d;%s;%s;%s",
    #log, emu:read32(BTYPE), emu:read8(ACTIVE), emu:read16(CURMOVE),
    hexa(ia, 0x20), m0, m1)
  log[#log + 1] = linha
  if arquivo then arquivo:write(linha .. "\n"); arquivo:flush() end
end

-- O piloto: quase sempre A (avança texto, confirma FIGHT, confirma golpe) e de
-- vez em quando uma direção, para mudar o golpe escolhido e abrir caminhos
-- diferentes. B raro, para escapar de menu onde A não resolve.
local SORTEIO = { K.A, K.A, K.A, K.A, K.A, K.RIGHT, K.DOWN, K.LEFT, K.UP, K.B }

local function jogar()
  -- ciclo de 8 frames: 3 pressionado, 5 solto (o jogo precisa da borda)
  local fase = frame % 8
  if fase == 0 then
    proximaTecla = SORTEIO[math.random(#SORTEIO)]
    emu:setKeys(tecla(proximaTecla))
  elseif fase == 3 then
    emu:setKeys(0)
  end
end

local function aoFrame()
  frame = frame + 1
  if not ligado then return end

  local bt = emu:read32(BTYPE)

  if bt ~= 0 then
    if not emLuta then emLuta = true; frameLuta = 0 end
    frameLuta = frameLuta + 1
    registrar()
    if esperando > 0 then
      esperando = esperando - 1          -- ociosidade sorteada: desloca o RNG
      emu:setKeys(0)
    else
      jogar()
    end
    if frameLuta > 30000 then            -- travou em algum menu: reinicia
      console:log("[auto] luta passou de 30000 frames, recarregando")
      emLuta = false
      emu:setKeys(0)
      emu:loadStateSlot(SLOT)
      esperando = math.random(0, 90)
    end
    return
  end

  -- fora de batalha: a luta terminou (ou ainda não começou)
  if emLuta then
    emLuta = false
    lutas = lutas + 1
    console:log(string.format("[auto] luta %d/%d · %d decisões únicas",
      lutas, alvo, #log))
    if lutas >= alvo then
      ligado = false
      emu:setKeys(0)
      console:log(string.format("[auto] FIM. %d lutas, %d decisões únicas.", lutas, #log))
      console:log("[auto] rrai_dump() para despejar" ..
        (arquivo and (" (ou leia " .. SAIDA .. ")") or ""))
      return
    end
  end
  emu:setKeys(0)
  emu:loadStateSlot(SLOT)
  esperando = math.random(0, 90)
end

function rrai_auto(n)
  alvo = n or 100
  lutas = 0
  ligado = true
  esperando = math.random(0, 90)
  emLuta = false
  math.randomseed(os.time and os.time() or 12345)
  console:log(string.format("[auto] ligado: %d lutas, recarregando o slot %d", alvo, SLOT))
  console:log("[auto] LIGUE O FAST-FORWARD (Tab) e deixe rodando")
  emu:loadStateSlot(SLOT)
end

function rrai_parar()
  ligado = false
  emu:setKeys(0)
  console:log(string.format("[auto] parado. %d lutas, %d decisões únicas.", lutas, #log))
end

function rrai_status()
  local fs = {}
  for f in pairs(flagsVistas) do fs[#fs + 1] = string.format("0x%X", f) end
  console:log(string.format("[auto] %s · luta %d/%d · %d decisões únicas · aiFlags %s",
    ligado and "rodando" or "parado", lutas, alvo, #log,
    (#fs > 0 and table.concat(fs, ",") or "nenhuma")))
end

function rrai_dump()
  console:log("=== INICIO DO LOG (" .. #log .. " linhas) ===")
  console:log("n;tipoBatalha;ativo;golpeAtual;structIA;mon0;mon1")
  for _, l in ipairs(log) do console:log(l) end
  console:log("=== FIM DO LOG ===")
end

-- abre o arquivo e, se falhar, DIZ O PORQUÊ (a v1 falhava calada)
local f, err = io.open(SAIDA, "w")
if f then
  arquivo = f
  arquivo:write("n;tipoBatalha;ativo;golpeAtual;structIA;mon0;mon1\n")
  arquivo:flush()
  console:log("[auto] gravando em " .. SAIDA)
else
  console:log("[auto] sem arquivo (" .. tostring(err) .. ") — usar rrai_dump()")
end

callbacks:add("frame", aoFrame)
console:log("[auto] carregado. Prepare o save state no slot 1 DENTRO da luta,")
console:log("[auto] na tela de escolher golpe. Depois: rrai_auto(300)")
