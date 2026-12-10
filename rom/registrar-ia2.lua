-- registrar-ia2.lua — versão 2: não depende de escrever arquivo.
--
-- A v1 tentava gravar um CSV e o arquivo não apareceu: o ambiente de scripting do
-- mGBA não expõe `io`. Então agora o log fica em MEMÓRIA, numa tabela, e você
-- despeja tudo de uma vez no fim com `rrai_dump()` — um copiar-e-colar só, em vez
-- de acompanhar o console durante a luta.
--
-- Também ficou MUITO mais enxuto: uma linha por decisão da IA, não uma por frame
-- em que a struct mexeu. Uma batalha deve render algo entre 5 e 40 linhas.
--
-- Comandos (digite no prompt da janela de Scripting):
--   rrai_dump()     despeja o log para copiar
--   rrai_status()   quantas decisões já pegou
--   rrai_zerar()    limpa, para começar outra luta do zero
--   rrai_sonda()    diagnóstico: mostra os ponteiros crus agora

local BTYPE   = 0x02022B4C
local ACTIVE  = 0x02023BCC
local CURMOVE = 0x02023D4A
local MONS    = 0x02023BE4
local STRIDE  = 0x58
local AI_PTR  = 0x02023FF4

local log = {}
local ultimo = ""
local flagsVistas = {}

local function naRam(p) return p >= 0x02000000 and p <= 0x03FFFFFF end

local function structIA()
  local rec = emu:read32(AI_PTR)
  if not naRam(rec) then return nil end
  local ia = emu:read32(rec + 0x14)
  if not naRam(ia) then return nil end
  return ia
end

local function hexa(end_, len)
  local t = {}
  for i = 0, len - 1 do t[#t + 1] = string.format("%02x", emu:read8(end_ + i)) end
  return table.concat(t)
end

-- especie|nivel|hp|maxhp|golpes|pp|habilidade|t1|t2|estagios|status1|item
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
  if #log >= 400 then return end
  if emu:read32(BTYPE) == 0 then return end
  local ia = structIA()
  if ia == nil then return end

  local flags = emu:read32(ia + 0x0C)
  if flags == 0 then return end

  -- registra qual valor de aiFlags já apareceu: é o dado central da prova
  if not flagsVistas[flags] then
    flagsVistas[flags] = true
    console:log(string.format("[rrai] aiFlags=0x%X (struct 0x%08X)", flags, ia))
  end

  -- Uma linha por DECISÃO: as notas (+0x04..+0x07) só valem quando pelo menos
  -- uma é diferente de zero. Frame em que tudo é zero é a IA entre turnos.
  local s0, s1 = emu:read8(ia + 0x04), emu:read8(ia + 0x05)
  local s2, s3 = emu:read8(ia + 0x06), emu:read8(ia + 0x07)
  if s0 == 0 and s1 == 0 and s2 == 0 and s3 == 0 then return end

  local chave = string.format("%d.%d.%d.%d.%d.%d", s0, s1, s2, s3,
    emu:read16(MONS + 0x00), emu:read16(MONS + STRIDE + 0x00))
  if chave == ultimo then return end
  ultimo = chave

  log[#log + 1] = string.format("%d;%08X;%d;%d;%s;%s;%s",
    #log, emu:read32(BTYPE), emu:read8(ACTIVE), emu:read16(CURMOVE),
    hexa(ia, 0x20), mon(0), mon(1))

  if #log % 10 == 0 then
    console:log(string.format("[rrai] %d decisões", #log))
  end
end

function rrai_dump()
  console:log("=== INICIO DO LOG (" .. #log .. " linhas) ===")
  console:log("n;tipoBatalha;ativo;golpeAtual;structIA;mon0;mon1")
  for _, l in ipairs(log) do console:log(l) end
  console:log("=== FIM DO LOG ===")
end

function rrai_status()
  local fs = {}
  for f in pairs(flagsVistas) do fs[#fs + 1] = string.format("0x%X", f) end
  console:log(string.format("[rrai] %d decisões | aiFlags vistas: %s",
    #log, (#fs > 0 and table.concat(fs, ", ") or "nenhuma ainda")))
end

function rrai_zerar()
  log = {}
  ultimo = ""
  flagsVistas = {}
  console:log("[rrai] log zerado")
end

-- Diagnóstico para quando nada aparece: mostra os ponteiros crus.
function rrai_sonda()
  console:log(string.format("gBattleTypeFlags = 0x%08X", emu:read32(BTYPE)))
  local rec = emu:read32(AI_PTR)
  console:log(string.format("*(0x02023FF4)    = 0x%08X %s", rec,
    naRam(rec) and "(na RAM)" or "(FORA da RAM)"))
  if naRam(rec) then
    console:log("  primeiros 0x20 bytes: " .. hexa(rec, 0x20))
    local ia = emu:read32(rec + 0x14)
    console:log(string.format("  +0x14 -> 0x%08X %s", ia,
      naRam(ia) and "(na RAM)" or "(FORA da RAM)"))
    if naRam(ia) then
      console:log("  struct IA 0x20 bytes: " .. hexa(ia, 0x20))
      console:log(string.format("  aiFlags(+0x0C) = 0x%X", emu:read32(ia + 0x0C)))
    end
  end
  console:log(string.format("gActiveBattler   = %d", emu:read8(ACTIVE)))
  console:log(string.format("mon0 especie=%d  mon1 especie=%d",
    emu:read16(MONS), emu:read16(MONS + STRIDE)))
end

callbacks:add("frame", aoFrame)
console:log("[rrai] v2 pronto — log em memória, sem arquivo.")
console:log("[rrai] jogue a luta; no fim digite  rrai_dump()")
console:log("[rrai] se nada aparecer durante a luta, digite  rrai_sonda()")
