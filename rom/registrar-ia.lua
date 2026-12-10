-- registrar-ia.lua — registra as decisões da IA do Radical Red durante batalha real.
--
-- Para rodar em mGBA 0.10+ (a janela Tools > Scripting). Não usa GDB: a API de
-- scripting lê memória por callback de frame, e foi por isso que este caminho
-- existe — o `mgba-sdl --gdb` está quebrado no Windows.
--
-- O que ele grava: a cada mudança na struct de pensamento da IA, uma linha com os
-- 32 bytes CRUS daquela struct mais o estado dos dois Pokémon em campo. Grava
-- bruto de propósito: assim a decodificação acontece depois, no PC, e não depende
-- de eu ter acertado o layout da struct aqui dentro.
--
-- Endereços vêm da engenharia reversa em rl-arena/rom/ACHADOS.md:
--   gBattleTypeFlags 0x02022B4C · gActiveBattler 0x02023BCC (u8)
--   gCurrentMove     0x02023D4A (u16) · gBattleMons 0x02023BE4 (stride 0x58)
--   recursos da IA   0x02023FF4 -> +0x14 = struct de pensamento (aiFlags em +0x0C)

local BTYPE   = 0x02022B4C
local ACTIVE  = 0x02023BCC
local CURMOVE = 0x02023D4A
local MONS    = 0x02023BE4
local STRIDE  = 0x58
local AI_PTR  = 0x02023FF4

local SAIDA = "C:/Users/estud/Desktop/teste/rl-arena/rrai-log.csv"
local TETO  = 20000            -- teto de linhas, para não gerar arquivo gigante

local arquivo = nil
local n = 0
local ultimo = ""
local avisou = false

-- abre o arquivo; se o ambiente não tiver io, cai para só console
local ok, f = pcall(function() return io.open(SAIDA, "w") end)
if ok and f then
  arquivo = f
  arquivo:write("n;tipoBatalha;ativo;golpeAtual;structIA;mon0;mon1\n")
  arquivo:flush()
  console:log("[rrai] gravando em " .. SAIDA)
else
  console:log("[rrai] sem acesso a arquivo — vai sair só no console, copie daqui")
end

local function hexa(end_, len)
  local t = {}
  for i = 0, len - 1 do
    t[#t + 1] = string.format("%02x", emu:read8(end_ + i))
  end
  return table.concat(t)
end

-- estado de um Pokémon em campo, no formato:
-- especie|nivel|hp|maxhp|golpes|pp|habilidade|tipo1|tipo2|estagios|status1|item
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

local function aoFrame()
  if n >= TETO then return end

  local bt = emu:read32(BTYPE)
  if bt == 0 then return end                      -- fora de batalha

  local recursos = emu:read32(AI_PTR)
  if recursos < 0x02000000 or recursos > 0x03FFFFFF then return end
  local ia = emu:read32(recursos + 0x14)
  if ia < 0x02000000 or ia > 0x03FFFFFF then return end

  -- aiFlags em +0x0C: zero significa que nenhum script da IA está ativo,
  -- então não é uma decisão de treinador e não interessa registrar
  local flags = emu:read32(ia + 0x0C)
  if flags == 0 then return end

  if not avisou then
    console:log(string.format("[rrai] IA ativa! aiFlags=0x%X  struct em 0x%08X", flags, ia))
    avisou = true
  end

  local bruto = hexa(ia, 0x20)
  if bruto == ultimo then return end              -- nada mudou neste frame
  ultimo = bruto

  local linha = string.format("%d;%08X;%d;%d;%s;%s;%s",
    n, bt, emu:read8(ACTIVE), emu:read16(CURMOVE), bruto, mon(0), mon(1))
  n = n + 1

  if arquivo then
    arquivo:write(linha .. "\n")
    arquivo:flush()
  else
    console:log("[rrai] " .. linha)
  end

  if n % 25 == 0 then
    console:log(string.format("[rrai] %d decisões registradas", n))
  end
end

callbacks:add("frame", aoFrame)
console:log("[rrai] pronto. Entre numa batalha de treinador e jogue normalmente.")
console:log("[rrai] se nada aparecer durante a luta, me avise: significa que a")
console:log("[rrai] struct da IA não está onde eu calculei.")
