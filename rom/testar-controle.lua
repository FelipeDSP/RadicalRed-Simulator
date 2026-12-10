-- testar-controle.lua — descobre o que esta build do mGBA deixa o script fazer.
--
-- Precisa de duas capacidades para automatizar batalhas:
--   1. APERTAR BOTÃO  (para jogar sozinho)
--   2. RECARREGAR SAVE STATE  (para repetir a mesma luta)
-- Sem as duas, automação não dá e o plano muda.
--
-- Não aperta nada de verdade: só lista o que existe. Rode e me mande a saída.

local function tem(obj, nome)
  local ok, v = pcall(function() return obj[nome] end)
  return ok and v ~= nil, type(ok and v or nil)
end

console:log("=== o que o objeto `emu` oferece ===")
local candidatos = {
  "addKey", "addKeys", "clearKey", "clearKeys", "setKeys", "getKeys",
  "loadStateFile", "saveStateFile", "loadStateSlot", "saveStateSlot",
  "reset", "read8", "write8", "frameCount", "romSize", "checksum",
  "autoloadSave", "screenshot",
}
for _, nome in ipairs(candidatos) do
  local existe, tipo = tem(emu, nome)
  console:log(string.format("  emu.%-16s %s", nome, existe and ("SIM (" .. tipo .. ")") or "nao"))
end

console:log("")
console:log("=== tabelas globais disponíveis ===")
for _, g in ipairs({ "emu", "console", "callbacks", "util", "input", "canvas", "image", "socket", "io", "os" }) do
  local ok, v = pcall(function() return _G[g] end)
  console:log(string.format("  %-10s %s", g, (ok and v ~= nil) and "SIM" or "nao"))
end

console:log("")
console:log("=== constantes de tecla (se existirem) ===")
local ok = pcall(function()
  for k, v in pairs(C.GB_KEY or {}) do
    console:log(string.format("  C.GB_KEY.%s = %s", tostring(k), tostring(v)))
  end
end)
if not ok then console:log("  C.GB_KEY nao existe") end
local ok2 = pcall(function()
  for k, v in pairs(C.GBA_KEY or {}) do
    console:log(string.format("  C.GBA_KEY.%s = %s", tostring(k), tostring(v)))
  end
end)
if not ok2 then console:log("  C.GBA_KEY nao existe") end

console:log("")
console:log(string.format("=== frame atual: %s ===",
  tostring((pcall(function() return emu:frameCount() end)) and emu:frameCount() or "n/d")))
console:log("=== fim. me manda isso tudo ===")
