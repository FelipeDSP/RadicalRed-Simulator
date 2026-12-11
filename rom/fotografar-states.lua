-- fotografar-states.lua — carrega cada save state da sandbox e tira screenshot.
--
-- Serve para escolher, sem ninguém no teclado, qual state está numa batalha ou
-- na frente de um treinador: o mapeador de menu precisa partir de um deles.
-- Também registra gBattleTypeFlags em cada um — se for diferente de 0, o state
-- já está dentro de uma batalha.

local SB = "C:/Users/estud/Desktop/teste/mgba-sandbox/"
local BTYPE = 0x02022B4C
local fila = { "rr.ss1", "rr.ss2", "rr.ss3" }
local atual, fase = nil, 0
local log = io.open(SB .. "fotos/states.txt", "w")

local function reg(s)
  console:log("[states] " .. s)
  if log then log:write(s, "\n"); log:flush() end
end

local function aoFrame()
  if atual == nil then
    if #fila == 0 then
      if log then log:close(); log = nil end
      pcall(function() callbacks:remove(_G.RR_CB_STATES) end)
      reg("fim")
      return
    end
    atual = table.remove(fila, 1)
    fase = 0
    local ok, err = pcall(function() emu:loadStateFile(SB .. atual) end)
    reg(atual .. " carregado: " .. tostring(ok) .. (ok and "" or (" " .. tostring(err))))
    return
  end
  fase = fase + 1
  if fase == 90 then
    local nome = SB .. "fotos/state-" .. atual .. ".png"
    local ok, err = pcall(function() emu:screenshot(nome) end)
    reg(string.format("%s: btype=0x%X screenshot=%s %s", atual, emu:read32(BTYPE),
      tostring(ok), ok and "" or tostring(err)))
    atual = nil
  end
end

if _G.RR_CB_STATES then pcall(function() callbacks:remove(_G.RR_CB_STATES) end) end
_G.RR_CB_STATES = callbacks:add("frame", aoFrame)
reg("carregado")
