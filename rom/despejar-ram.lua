-- despejar-ram.lua — fotografa a RAM no momento em que a IA do chefe decide.
--
-- POR QUE: os scripts da IA leem dezenas de campos de `gBattleStruct` (o bloco
-- apontado por 0x0203E038) e de outras structs que o `Cenario` monta vazias. Com
-- elas zeradas o codigo roda, nao acusa nada, e devolve a nota intacta — foi
-- exatamente o que aconteceu, e reconstruir campo a campo levaria meses.
--
-- Fotografar a RAM resolve de uma vez: carregada no interpretador, a IA executa
-- sobre o estado VERDADEIRO do jogo. Exato por construcao, sem nada a inferir.
--
-- O MOMENTO: a foto sai quando `aiState == 0` (a IA vai COMECAR a pontuar) e as
-- notas sao ANEXADAS quando ela termina (`aiState == 2`).
--
-- A primeira versao fotografava em aiState == 2, ja com tudo pontuado. Deu
-- 87,5%, e as 10 divergencias eram todas nos bonus de +2 e +9 — a familia
-- 'esse golpe mata' e 'esse e o maior dano'. Esses bonus comparam os quatro
-- golpes entre si, e a comparacao depende de estado que a passagem original
-- produziu ENQUANTO pontuava. Fotografar depois nao reproduz essa ordem.
--
-- COMO USAR
--   1. dofile("C:/Users/estud/Desktop/teste/rl-arena/rom/despejar-ram.lua")
--   2. entre numa batalha de chefe e jogue um turno
--   3. rrdump_status() mostra quantas fotos sairam
--
-- Cada foto tem ~770 KB de texto. O limite de 6 existe para nao encher o disco
-- sem querer; `rrdump_limite(n)` muda.

local BTYPE  = 0x02022B4C
local AI_PTR = 0x02023FF4
local EWRAM  = 0x02000000
local EWRAM_N = 0x40000          -- 256 KB
local IWRAM  = 0x03000000
local IWRAM_N = 0x8000           -- 32 KB

local DIR = "C:/Users/estud/Desktop/teste/rl-arena/ram/"
local limite = 60
local n = 0
local frame = 0
local ultimaChave = nil
local pendente = nil     -- foto esperando as notas

local function naRam(p) return p >= 0x02000000 and p <= 0x03FFFFFF end

local function structIA()
  local rec = emu:read32(AI_PTR)
  if not naRam(rec) then return nil end
  local ia = emu:read32(rec + 0x14)
  if not naRam(ia) then return nil end
  return ia
end

-- Escreve um bloco como hexadecimal, em pedacos. Concatenar byte a byte numa
-- string so trava o emulador: Lua copia a string inteira a cada concatenacao, o
-- que vira O(n^2) para 256 KB. A tabela + concat resolve.
local function despejar(f, base, tamanho)
  local pedaco = {}
  for i = 0, tamanho - 1 do
    pedaco[#pedaco + 1] = string.format("%02x", emu:read8(base + i))
    if #pedaco >= 4096 then
      f:write(table.concat(pedaco))
      pedaco = {}
    end
  end
  if #pedaco > 0 then f:write(table.concat(pedaco)) end
  f:write("\n")
end

local function fotografar(ia)
  local nome = string.format("%sfoto-%03d.txt", DIR, n)
  local f, err = io.open(nome, "w")
  if not f then
    console:log("[dump] nao consegui escrever " .. nome .. " (" .. tostring(err) .. ")")
    console:log("[dump] crie a pasta ram/ dentro do rl-arena")
    return false
  end
  -- cabecalho legivel: o que a foto contem e onde comeca cada regiao
  f:write(string.format("ewram %08x %d\n", EWRAM, EWRAM_N))
  despejar(f, EWRAM, EWRAM_N)
  -- IWRAM nao vai: TESTADO zerando-o na foto e a execucao continuou dando as
  -- notas certas. Despejar 32 KB a mais so faria o emulador travar por mais
  -- tempo a cada foto, e o que se quer e que ele tire muitas.
  f:write(string.format("ia %08x\n", ia))
  f:write(string.format("btype %08x\n", emu:read32(BTYPE)))
  f:close()
  n = n + 1
  pendente = nome
  console:log(string.format("[dump] foto %d gravada (%s)", n, nome))
  return true
end

local function aoFrame()
  frame = frame + 1
  if n >= limite then return end
  if emu:read32(BTYPE) == 0 then return end
  local ia = structIA()
  if ia == nil then return end
  local estado = emu:read8(ia)
  -- notas prontas: anexa na foto tirada no inicio desta decisao
  if false then   -- anexo desativado: em aiState == 2 as notas ja estao na struct
    local f = io.open(pendente, "a")
    if f then
      f:write(string.format("notas %d %d %d %d\n",
        emu:read8(ia + 0x04), emu:read8(ia + 0x05),
        emu:read8(ia + 0x06), emu:read8(ia + 0x07)))
      f:close()
      console:log("[dump] notas anexadas")
    end
    pendente = nil
    return
  end
  -- aiState == 2: a IA ACABOU de pontuar.
  --
  -- Testei fotografar em aiState == 0, antes de pontuar, achando que os bonus
  -- de +2 e +9 dependiam da ordem da passagem original. REFUTADO: caiu de
  -- 87,5% para 54,5%. No estado 0 o jogo ainda nao montou o que a IA usa, e a
  -- foto sai pobre. Fotografar DEPOIS e melhor.
  if estado ~= 2 then return end
  -- uma foto por situacao, nao uma por frame
  -- dedup pela SITUACAO (especies e HP dos dois lados). As notas nao servem
  -- aqui porque ainda nao foram calculadas.
  local chave = string.format("%d.%d.%d.%d",
    emu:read16(0x02023BE4), emu:read16(0x02023BE4 + 0x28),
    emu:read16(0x02023BE4 + 0x58), emu:read16(0x02023BE4 + 0x58 + 0x28))
  if chave == ultimaChave then return end
  ultimaChave = chave
  fotografar(ia)
end

function rrdump_status()
  console:log(string.format("[dump] %d fotos de %d · frame %d", n, limite, frame))
end

function rrdump_limite(x)
  limite = x
  console:log("[dump] limite agora " .. x)
end

if _G.RR_CB_DUMP then
  pcall(function() callbacks:remove(_G.RR_CB_DUMP) end)
end
_G.RR_CB_DUMP = callbacks:add("frame", aoFrame)
console:log("[dump] carregado. Entre numa batalha de chefe e jogue um turno.")
console:log("[dump] cada foto trava o emulador por alguns segundos. Limite: 60.")
console:log("[dump] rrdump_limite(n) muda. Perder a luta rende MAIS fotos.")
