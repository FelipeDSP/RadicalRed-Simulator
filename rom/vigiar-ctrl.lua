-- vigiar-ctrl.lua — registra toda transição de gBattlerControllerFuncs[0].
--
-- Quatro valores já estão mapeados (menu de ação, grade de golpes, tela do
-- time, animação). Falta o da CAIXA DE TEXTO que espera A — "Quaquaval
-- desmaiou! ▼" — e qualquer outro em que o jogo pare esperando o jogador. Em
-- vez de adivinhar, este vigia anota cada valor novo, quantos quadros durou,
-- e o HP do seu ativo naquele momento. Um valor desconhecido que dura centenas
-- de quadros com a batalha parada é uma espera por tecla.
--
--   dofile("C:/Users/estud/Desktop/teste/rl-arena/rom/vigiar-ctrl.lua")
--   ... jogue (ou deixe o rede-joga.lua jogar) ...
--   saída: ram/ctrl.txt, uma linha por transição

local CTRL = 0x03004FE0
local BTYPE = 0x02022B4C
local HP0 = 0x02023BE4 + 0x28
local NOMES = {
  [0x0802E439] = "menu-acao", [0x0802EA11] = "grade-golpes",
  [0x08030685] = "tela-time", [0x0802E3B5] = "animacao",
}
local f = io.open("C:/Users/estud/Desktop/teste/rl-arena/ram/ctrl.txt", "a")
local atual, desde, quadro = nil, 0, 0

local function aoFrame()
  quadro = quadro + 1
  if emu:read32(BTYPE) == 0 then return end
  local v = emu:read32(CTRL)
  if v ~= atual then
    if atual ~= nil and f then
      f:write(string.format("%08X %-13s durou %5d quadros  hp0=%d\n", atual,
        NOMES[atual] or "?", quadro - desde, emu:read16(HP0)))
      f:flush()
    end
    atual, desde = v, quadro
  end
end

if _G.RR_CB_CTRL then pcall(function() callbacks:remove(_G.RR_CB_CTRL) end) end
_G.RR_CB_CTRL = callbacks:add("frame", aoFrame)
console:log("[ctrl] vigiando 0x03004FE0 -> ram/ctrl.txt")
