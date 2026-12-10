-- testar-api.lua — confirma que a API de scripting do mGBA funciona antes de
-- você gastar uma batalha inteira. Carregue este primeiro.
--
-- Esperado no console:
--   [teste] API OK
--   [teste] ROM: POKEMON FIRE  codigo: BPRE
--   [teste] jogador TID publico: 49360  (secreto 10877)
--   [teste] tempo de jogo no save: 3h43min
--
-- Se o TID for 49360 e o tempo bater, a API funciona E o save certo carregou.

local function texto(end_, n)
  local t = {}
  for i = 0, n - 1 do
    local b = emu:read8(end_ + i)
    if b == 0 then break end
    t[#t + 1] = string.char(b)
  end
  return table.concat(t)
end

local ok, erro = pcall(function()
  console:log("[teste] API OK")
  console:log("[teste] ROM: " .. texto(0x080000A0, 12) .. "  codigo: " .. texto(0x080000AC, 4))

  -- SaveBlock2 vive atrás de um ponteiro em 0x0300500C
  local sb2 = emu:read32(0x0300500C)
  if sb2 >= 0x02000000 and sb2 <= 0x03FFFFFF then
    console:log(string.format("[teste] jogador TID publico: %d  (secreto %d)",
      emu:read16(sb2 + 0x0A), emu:read16(sb2 + 0x0C)))
    console:log(string.format("[teste] tempo de jogo no save: %dh%dmin",
      emu:read16(sb2 + 0x0E), emu:read8(sb2 + 0x10)))
  else
    console:log("[teste] SaveBlock2 ainda nao carregado — entre no jogo (sair do")
    console:log("[teste] menu inicial) e recarregue este script")
  end
end)

if not ok then
  console:log("[teste] FALHOU: " .. tostring(erro))
  console:log("[teste] me manda essa mensagem de erro exata")
end
