-- mapear-auto.lua — o mapear-menu.lua sem ninguém no controle.
--
-- O dono não pode operar o mGBA agora, então este script faz o percurso
-- sozinho: parte de um save state na frente de um treinador, aperta A até a
-- batalha começar (gBattleTypeFlags deixa de ser 0), espera a abertura, e então
-- navega os menus com esperas LONGAS, marcando cada tela com mapa() — e tirando
-- um SCREENSHOT em cada marca. O screenshot é a verificação: a navegação é às
-- cegas, então o rótulo de cada foto da RAM só vale depois de alguém olhar a
-- imagem e confirmar que a tela era aquela.
--
-- Roda numa CÓPIA da ROM e do save (mgba-sandbox/), nunca no jogo do dono.
--
-- Como usar: abrir o mGBA com `mGBA.exe mgba-sandbox/rr.gba -t mgba-sandbox/rr.ss1`
-- e, no console da janela Scripting, dofile("...rom/mapear-auto.lua"). O resto
-- é automático; o resultado sai em mgba-sandbox/fotos/ e ram/mapa-menu.txt.

local RAIZ = "C:/Users/estud/Desktop/teste/"
local FOTOS = RAIZ .. "mgba-sandbox/fotos/"
dofile(RAIZ .. "rl-arena/rom/mapear-menu.lua")

local BTYPE = 0x02022B4C
local GBM = 0x02023BE4
local K = C.GBA_KEY

local function marcador(nome, texto)
  local f = io.open(FOTOS .. nome, "w")
  if f then f:write(texto or "", "\n"); f:close() end
end
marcador("carregado.txt", "script carregado; frame 0")

local nFoto = 0
local function foto(rotulo)
  nFoto = nFoto + 1
  local nome = string.format("%s%02d-%s.png", FOTOS, nFoto, rotulo)
  local ok, err = pcall(function() emu:screenshot(nome) end)
  if not ok then console:log("[auto] screenshot falhou: " .. tostring(err)) end
end

-- ---- roteiro: lista de passos executados um por frame-tick ----
-- {k=tecla}         aperta 4 quadros e solta
-- {w=n}             espera n quadros
-- {m="nome"}        mapa("nome") + screenshot
-- {ate="batalha"}   espera até gBattleTypeFlags ~= 0 (com teto)
-- {f=função}        chama
local roteiro = {}
local function tecla(k) roteiro[#roteiro + 1] = { k = k } end
local function esperar(n) roteiro[#roteiro + 1] = { w = n } end
local function marca(n) roteiro[#roteiro + 1] = { m = n } end
local function ateBatalha() roteiro[#roteiro + 1] = { ate = "batalha" } end
local function func(f) roteiro[#roteiro + 1] = { f = f } end

local T, M = 20, 75          -- espera depois de tecla; espera depois de mudar de tela

-- Fase 1: carrega o save state que JÁ ESTÁ no menu de ação (rr.ss3: Quaquaval
-- contra o Rotom do Surge, cursor em LUTA — conferido por screenshot). Nenhum
-- diálogo, nenhuma abertura: a batalha já começou.
func(function()
  local ok, err = pcall(function() emu:loadStateFile(RAIZ .. "mgba-sandbox/rr.ss3") end)
  marcador("progresso.txt", "state ss3 carregado: " .. tostring(ok) .. " " .. tostring(err or ""))
end)
esperar(90)
func(function() foto("state") end)

-- Fase 2: menu de ação. O jogo volta o cursor para LUTAR a cada turno, mas
-- normaliza assim mesmo (ESQ, CIMA não dão a volta neste menu).
tecla(K.LEFT); esperar(T); tecla(K.UP); esperar(T)
marca("acao0")
tecla(K.RIGHT); esperar(T); marca("acao1")
tecla(K.DOWN);  esperar(T); marca("acao3")
tecla(K.LEFT);  esperar(T); marca("acao2")
tecla(K.UP);    esperar(T); marca("acao0")

-- Fase 3: grade de golpes
tecla(K.A); esperar(M)
tecla(K.LEFT); esperar(T); tecla(K.UP); esperar(T)
marca("golpe0")
tecla(K.RIGHT); esperar(T); marca("golpe1")
tecla(K.DOWN);  esperar(T); marca("golpe3")
tecla(K.LEFT);  esperar(T); marca("golpe2")
tecla(K.UP);    esperar(T); marca("golpe0")
tecla(K.B); esperar(M)
marca("acao0")

-- Fase 4: tela do time
tecla(K.DOWN); esperar(T); tecla(K.A); esperar(120)
marca("party0")
-- os seis slots: BAIXO cinco vezes. Se a lista der a volta ou parar num botão,
-- a análise mostra (o byte do cursor deixa de acompanhar o número).
for i = 1, 5 do tecla(K.DOWN); esperar(T); marca("party" .. i) end
tecla(K.RIGHT); esperar(T); marca("partyR")
for _ = 1, 6 do tecla(K.UP); esperar(T) end
marca("party0")
tecla(K.B); esperar(M); tecla(K.B); esperar(M)
tecla(K.LEFT); esperar(T); tecla(K.UP); esperar(T)
marca("acao0")

-- Fase 5: executa o 1º golpe; fotografa no meio da animação e depois do turno
tecla(K.A); esperar(M); tecla(K.A)
esperar(40);  marca("animacao")
esperar(60);  marca("animacao")
esperar(700)                                -- o turno inteiro
marca("fimturno")
tecla(K.LEFT); esperar(T); tecla(K.UP); esperar(T)
marca("acao0")
tecla(K.A); esperar(M)
tecla(K.LEFT); esperar(T); tecla(K.UP); esperar(T)
marca("golpe0")
tecla(K.B); esperar(M)

func(function()
  mapa_resultado()
  marcador("terminou.txt", "roteiro completo")
  console:log("[auto] TERMINOU — veja mgba-sandbox/fotos/ e ram/mapa-menu.txt")
end)

-- ---- executor ----
local passo, fase, quadro = nil, 0, 0
local function aoFrame()
  quadro = quadro + 1
  if passo == nil then
    if #roteiro == 0 then return end
    passo = table.remove(roteiro, 1)
    fase = 0
  end
  if passo.f then passo.f(); passo = nil; return end
  if passo.m then
    mapa(passo.m); foto(passo.m)
    marcador("progresso.txt", string.format("quadro %d: %s", quadro, passo.m))
    passo = nil; return
  end
  if passo.w then
    fase = fase + 1
    if fase >= passo.w then passo = nil end
    return
  end
  if passo.ate == "batalha" then
    fase = fase + 1
    if emu:read32(BTYPE) ~= 0 or fase > 1800 then
      marcador("progresso.txt", string.format("quadro %d: batalha=%d (btype 0x%X)", quadro,
        emu:read32(BTYPE) ~= 0 and 1 or 0, emu:read32(BTYPE)))
      passo = nil
    end
    return
  end
  if passo.k ~= nil then
    if fase == 0 then emu:setKeys(1 << passo.k)
    elseif fase == 4 then emu:setKeys(0)
    elseif fase >= 8 then passo = nil; return end
    fase = fase + 1
    return
  end
  passo = nil
end

if _G.RR_CB_AUTO then pcall(function() callbacks:remove(_G.RR_CB_AUTO) end) end
_G.RR_CB_AUTO = callbacks:add("frame", aoFrame)
console:log("[auto] carregado: vou entrar na batalha e mapear os menus sozinho.")
