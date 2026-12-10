/* gabarito-mon.js — monta um Mon do motor a partir do estado cru de uma foto.
 *
 * Mora separado porque DOIS comparadores precisam do mesmo Mon: o de notas
 * (calibrar-gabarito.js) e o de dano (calibrar-dano.js). Com duas cópias, um
 * campo corrigido em uma delas faria o outro medir outra coisa — e o sintoma
 * seria um número plausível, não um erro.
 *
 * O estado cru vem do `ia_foto.ler_mon`, que lê o `gBattleMons` da foto.
 */
const path = require("path");
const { MOTOR } = require("./dados.js");
const { Mon } = require(path.join(MOTOR, "batalha.js"));

/* ROM: status1 é máscara; sono nos 3 bits baixos */
function statusDe(s1) {
  if (!s1) return null;
  if (s1 & 0x07) return "slp";
  if (s1 & 0x08) return "psn";
  if (s1 & 0x10) return "brn";
  if (s1 & 0x20) return "frz";
  if (s1 & 0x40) return "par";
  if (s1 & 0x80) return "tox";
  return null;
}

function montar(B, core, cru, lado) {
  const m = new Mon(B.C, {
    sp: cru.sp, lv: cru.lv, mv: cru.mv.filter((x) => x > 0),
    hab: core.abilities[cru.hab] || null,
    item: core.items[cru.item] || null,
  });
  /* os stats vêm da foto, não recalculados: o jogo é randomizado e o nível da
     box não é o da espécie-base, então recalcular daria outro Pokémon. */
  m.st = { hp: cru.maxhp, ...cru.st };
  m.maxhp = cru.maxhp; m.hp = cru.hp;
  m.tipos = cru.tipos;
  m.status = statusDe(cru.status);
  /* ordem dos 8 bytes de estágio na gen 3: [hp, atk, def, VEL, spa, spd, acerto, evasão] */
  m.estagios = { atk: cru.stages[1] - 6, def: cru.stages[2] - 6, spe: cru.stages[3] - 6,
                 spa: cru.stages[4] - 6, spd: cru.stages[5] - 6 };
  m.golpes = cru.mv.filter((x) => x > 0).map((id, k) => {
    const g = core.moves[id];
    return g ? { ...g, pp: cru.pp[k] != null ? cru.pp[k] : g.pp, id } : null;
  }).filter(Boolean);
  m._lado = lado;
  m.entrou = true;
  return m;
}

module.exports = { montar, statusDe };
