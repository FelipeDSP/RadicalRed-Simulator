-- mapear-menu.lua — acha na RAM "em que menu o jogo está" e "onde está o cursor".
--
-- POR QUE: a automação de botões do rede-joga.lua falhou duas vezes porque
-- navega às cegas — infere "o jogo espera" por 40 quadros de quietude, leva o
-- cursor ao canto na esperança de normalizar, e espera um número fixo de quadros
-- para a tela seguinte montar. Sem ler o estado do menu, erro de cursor e erro
-- de decisão são indistinguíveis.
--
-- COMO FUNCIONA: você marca o estado da tela ("menu de ação, cursor em LUTAR")
-- e o script fotografa a RAM. Depois de marcar cada tela algumas vezes, ele
-- compara: um byte que vale sempre X na tela de ação, sempre Y na de golpes e
-- sempre Z na do time é o "qual menu"; um byte que vale 0,1,2,3 conforme a
-- casa do cursor é o cursor. Nada é adivinhado — é o mesmo método do
-- diff-save.js, aplicado à RAM.
--
-- REGIÕES: IWRAM inteira (32 KB, onde ficam gBattleMainFunc e amigos) e os dois
-- trechos de EWRAM onde vivem gBattle* (0x02020000-0x02024FFF) e o
-- gBattleStruct alocado (0x02017000-0x02018FFF).
--
-- USO, dentro de uma batalha de TREINADOR (para existir troca de Pokémon):
--   dofile("C:/Users/estud/Desktop/teste/rl-arena/rom/mapear-menu.lua")
--   mapa("acao0")      -- menu LUTAR/MOCHILA/POKEMON/FUGIR aberto, cursor em LUTAR
--   mapa("acao1")      -- apertou DIREITA (MOCHILA)      mapa("acao3") BAIXO (FUGIR)
--   mapa("acao2")      -- ESQUERDA (POKEMON)             volte a LUTAR, aperte A
--   mapa("golpe0")     -- grade de golpes, cursor no 1º  mapa("golpe1") DIREITA
--   mapa("golpe3")     -- BAIXO                          mapa("golpe2") ESQUERDA
--   (B para voltar, vá em POKEMON, A)
--   mapa("party0")     -- tela do time, 1º slot          mapa("party1") BAIXO
--   (B, B, escolha um golpe e confirme)
--   mapa_em(30, "animacao")  -- fotografa 30 quadros depois, no meio da animação
--   mapa("texto")      -- quando uma caixa de texto estiver esperando A
--   ... repita acao0 / golpe0 / party0 em OUTRO turno (mais amostras = menos ruído)
--   mapa_resultado()   -- imprime os candidatos e grava ram/mapa-menu.txt
--
-- Cada mapa() leva ~1 s. Marcar o mesmo nome duas vezes é bom, não erro.

local REGIOES = {
  -- IWRAM inteira e EWRAM INTEIRA. As faixas estreitas custaram tres rodadas:
  -- o cursor do menu do time nao estava em nenhuma delas (o CFRU aloca essa
  -- struct no heap). 288 KB por foto, ~1,5 s cada; a rodada toda leva ~80 s.
  { 0x03000000, 0x8000 },
  { 0x02000000, 0x40000 },
}
local DIR = "C:/Users/estud/Desktop/teste/rl-arena/ram/"
local amostras = {}      -- nome -> lista de fotos; foto = lista de palavras u32
local ordem = {}         -- nomes na ordem em que apareceram
local pendente = nil     -- { quadros = n, nome = s }

local function fotografar()
  local foto = {}
  local n = 0
  for _, r in ipairs(REGIOES) do
    local base, tam = r[1], r[2]
    for off = 0, tam - 4, 4 do
      n = n + 1
      foto[n] = emu:read32(base + off)
    end
  end
  return foto
end

local function enderecoDe(indice)      -- índice de palavra -> endereço
  local i = indice
  for _, r in ipairs(REGIOES) do
    local palavras = r[2] // 4
    if i <= palavras then return r[1] + (i - 1) * 4 end
    i = i - palavras
  end
  return nil
end

-- Cada foto tambem vai para o disco, em hexadecimal, para a analise ser feita
-- fora do emulador (rom/analisar-mapa.py) com qualquer criterio — a primeira
-- analise, feita aqui dentro, foi rigida demais e perdeu o "qual menu".
local function despejar(nome, k, foto)
  local f = io.open(string.format("%smapa-%s-%d.hex", DIR, nome, k), "w")
  if not f then return end
  local i = 1
  for _, r in ipairs(REGIOES) do
    f:write(string.format("regiao %08x %d\n", r[1], r[2]))
    local pedaco = {}
    for _ = 1, r[2] // 4 do
      pedaco[#pedaco + 1] = string.format("%08x", foto[i]); i = i + 1
      if #pedaco >= 2048 then f:write(table.concat(pedaco)); pedaco = {} end
    end
    f:write(table.concat(pedaco), "\n")
  end
  f:close()
end

function mapa(nome)
  if not amostras[nome] then amostras[nome] = {}; ordem[#ordem + 1] = nome end
  local lista = amostras[nome]
  lista[#lista + 1] = fotografar()
  despejar(nome, #lista, lista[#lista])
  console:log(string.format("[mapa] %-10s amostra %d gravada", nome, #lista))
end

function mapa_em(quadros, nome)
  pendente = { quadros = quadros, nome = nome }
  console:log(string.format("[mapa] vou fotografar '%s' em %d quadros", nome, quadros))
end

local function aoFrame()
  if pendente then
    pendente.quadros = pendente.quadros - 1
    if pendente.quadros <= 0 then
      local nome = pendente.nome
      pendente = nil
      mapa(nome)
    end
  end
end

-- byte k (0..3) de uma palavra little-endian
local function byte(palavra, k) return (palavra >> (8 * k)) & 0xFF end

-- Para um byte (índice de palavra, k): o valor estável em cada estado, ou nil
-- se variou dentro de um mesmo estado (ruído: contadores, RNG, animação).
local function valoresEstaveis(i, k)
  local out = {}
  for _, nome in ipairs(ordem) do
    local v = nil
    for _, foto in ipairs(amostras[nome]) do
      local b = byte(foto[i], k)
      if v == nil then v = b elseif v ~= b then return nil end
    end
    out[nome] = v
  end
  return out
end

local function grupo(nome)                 -- "acao2" -> "acao"
  return (nome:gsub("%d+$", ""))
end

function mapa_resultado()
  if #ordem < 2 then console:log("[mapa] marque pelo menos dois estados antes"); return end
  local f = io.open(DIR .. "mapa-menu.txt", "w")
  local function out(s) console:log(s); if f then f:write(s, "\n") end end

  local nPalavras = #amostras[ordem[1]][1]
  local grupos, listaGrupos = {}, {}
  for _, nome in ipairs(ordem) do
    local g = grupo(nome)
    if not grupos[g] then grupos[g] = {}; listaGrupos[#listaGrupos + 1] = g end
    table.insert(grupos[g], nome)
  end

  local menu, cursor = {}, {}
  for i = 1, nPalavras do
    for k = 0, 3 do
      local v = valoresEstaveis(i, k)
      if v then
        -- QUAL MENU: mesmo valor dentro de cada grupo, valores distintos entre grupos
        local porGrupo, ok, distintos = {}, true, {}
        for _, g in ipairs(listaGrupos) do
          local vg = nil
          for _, nome in ipairs(grupos[g]) do
            if vg == nil then vg = v[nome] elseif vg ~= v[nome] then ok = false end
          end
          porGrupo[g] = vg
          distintos[vg] = true
        end
        local nd = 0
        for _ in pairs(distintos) do nd = nd + 1 end
        if ok and nd >= 3 and nd == #listaGrupos then
          menu[#menu + 1] = { end_ = enderecoDe(i) + k, v = porGrupo }
        end
        -- CURSOR: dentro de um grupo numerado, o byte vale exatamente o número
        for _, g in ipairs(listaGrupos) do
          local casas = 0
          for _, nome in ipairs(grupos[g]) do
            local idx = tonumber(nome:match("(%d+)$"))
            if idx and v[nome] == idx then casas = casas + 1 end
          end
          if casas >= 3 then
            cursor[#cursor + 1] = { end_ = enderecoDe(i) + k, g = g, casas = casas }
          end
        end
      end
    end
  end

  out("=== QUAL MENU: bytes com um valor por tela (" .. #menu .. " candidatos) ===")
  for n, c in ipairs(menu) do
    if n > 40 then out("  ... (" .. (#menu - 40) .. " a mais no arquivo)"); break end
    local partes = {}
    for _, g in ipairs(listaGrupos) do partes[#partes + 1] = string.format("%s=%d", g, c.v[g]) end
    out(string.format("  0x%08X  %s", c.end_, table.concat(partes, "  ")))
  end
  out("")
  out("=== CURSOR: bytes que valem a casa marcada (" .. #cursor .. " candidatos) ===")
  for n, c in ipairs(cursor) do
    if n > 40 then break end
    out(string.format("  0x%08X  grupo %-7s bate em %d casas", c.end_, c.g, c.casas))
  end
  out("")
  local t = {}
  for _, nome in ipairs(ordem) do t[#t + 1] = nome .. "x" .. #amostras[nome] end
  out("amostras: " .. table.concat(t, " "))
  if f then f:close(); console:log("[mapa] gravado em ram/mapa-menu.txt") end
end

if _G.RR_CB_MAPA then pcall(function() callbacks:remove(_G.RR_CB_MAPA) end) end
_G.RR_CB_MAPA = callbacks:add("frame", aoFrame)
console:log("[mapa] carregado. Entre numa batalha de treinador e marque as telas:")
console:log("[mapa]   mapa(\"acao0\")  mapa(\"golpe0\")  mapa(\"party0\")  mapa_em(30,\"animacao\")  mapa(\"texto\")")
console:log("[mapa]   no fim: mapa_resultado()")
