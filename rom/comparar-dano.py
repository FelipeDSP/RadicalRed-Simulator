"""comparar-dano.py — quanto o dano do `batalha.js` difere do da ROM.

O erro que sobrava na fidelidade da IA (57,5%) é dominado pelo estimador de dano:
"esse golpe mata" pelo motor não é "mata" pelo `AI_CalcDmg` da ROM, então as
regras disparam em situações diferentes. Aqui a divergência é medida em casos
reais — os times do Surge e da Whitney contra o time do jogador.

O que importa não é o erro médio em pontos de dano, e sim o **desacordo sobre
NOCAUTE**: é isso que muda a decisão da IA. Dois cálculos podem diferir 15% e
concordarem sempre sobre quem morre; ou diferir 5% e discordarem perto do limiar.

    python rom/comparar-dano.py [n_casos]
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dano_rom import CORE, DanoROM, id_esp, stats, tipos  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
N = int(sys.argv[1]) if len(sys.argv) > 1 else 120

# ---- pares (atacante do chefe, defensor do jogador) e golpes, vindos do dado ----
JS = r"""
const {carregar,acharChefe,SAVE_PADRAO}=require("./js/dados.js");
const {lerSave}=require("./js/save.js");
const {comoEsta}=require("./js/time.js");
const path=require("path");
const {Batalha,Mon}=require(path.join(require("./js/dados.js").MOTOR,"batalha.js"));
const dados=carregar(), core=dados.core;
const out=[];
for (const nome of ["Surge","Whitney"]) {
  const chefe=acharChefe(dados.chefes,nome);
  const t=core.trainers[String(chefe.id)];
  if(!t) continue;
  const meu=comoEsta(lerSave(SAVE_PADRAO,core),dados);
  const B=new Batalha(core,{rng:()=>0.5});
  const ia=dados.otim.timeChefe(chefe.id,B,"hc",chefe.capJog);
  for(const a of ia){
    for(const cfg of meu){
      const d=new Mon(B.C,cfg);
      for(const g of a.golpes){
        if(!g||g.c===2) continue;
        /* Emite os STATS JÁ CALCULADOS pelo motor (com nature e IV), em vez de
           deixar o lado Python recalcular por uma fórmula própria. Foi o que
           invalidou a primeira medição: stats diferentes nos dois lados fazem
           qualquer divergência parecer bug do motor. */
        out.push({
          atk:a.sp, atkLv:a.nivel, def:d.sp, defLv:d.nivel,
          mv:g.id, nome:g.n,
          motor: Math.round(B.danoMedio(a,g,d)),
          hpDef: d.maxhp, hpAtk: a.maxhp,
          statsAtk:[a.st.atk,a.st.def,a.st.spe,a.st.spa,a.st.spd],
          statsDef:[d.st.atk,d.st.def,d.st.spe,d.st.spa,d.st.spd],
          tiposAtk:a.tipos, tiposDef:d.tipos,
          habAtk:a.hab, habDef:d.hab, itemAtk:a.item, itemDef:d.item,
        });
      }
    }
  }
}
process.stdout.write(JSON.stringify(out));
"""

print("montando casos a partir dos times reais...")
r = subprocess.run(["node", "-e", JS], cwd=str(RAIZ), capture_output=True, text=True,
                   encoding="utf-8")
if r.returncode != 0:
    print("falhou:", r.stderr[:400])
    sys.exit(1)
casos = json.loads(r.stdout)
print(f"{len(casos)} combinações (atacante do chefe × seu Pokémon × golpe)")

# amostra espaçada, para cobrir a variedade em vez dos primeiros N
passo = max(1, len(casos) // N)
amostra = casos[::passo][:N]
print(f"medindo {len(amostra)} delas pela ROM (cada chamada ~1,5-9,5 mil instruções)\n")

d = DanoROM()
linhas = []
for i, c in enumerate(amostra):
    try:
        d.montar_exato(c)
        rom = d.dano(c["mv"])
    except Exception as e:
        continue
    linhas.append((c, rom))
    if (i + 1) % 20 == 0:
        print(f"  {i + 1}/{len(amostra)}...")

if not linhas:
    print("nenhum caso medido")
    sys.exit(1)

nome = lambda sp: (CORE["species"][str(sp)].get("k") or CORE["species"][str(sp)].get("n"))

razoes = []
desacordo_ko = 0
for c, rom in linhas:
    m = c["motor"]
    if m > 0 and rom > 0:
        razoes.append(rom / m)
    ko_motor = m >= c["hpDef"]
    ko_rom = rom >= c["hpDef"]
    if ko_motor != ko_rom:
        desacordo_ko += 1

razoes.sort()
med = razoes[len(razoes) // 2] if razoes else 0
print(f"\n=== {len(linhas)} casos medidos ===")
print(f"razão ROM/motor — mediana {med:.3f}  "
      f"(p10 {razoes[len(razoes)//10]:.2f} · p90 {razoes[9*len(razoes)//10]:.2f})")
print(f"\nDESACORDO SOBRE NOCAUTE: {desacordo_ko}/{len(linhas)} "
      f"= {100 * desacordo_ko / len(linhas):.1f}%")
print("  (é este número que move a decisão da IA, não o erro médio de dano)")

print("\nos 8 maiores desvios:")
piores = sorted(linhas, key=lambda x: -abs(x[1] - x[0]["motor"]))[:8]
for c, rom in piores:
    print(f"  {nome(c['atk']):16s} {c['nome']:14s} -> {nome(c['def']):14s}  "
          f"motor {c['motor']:4d}  ROM {rom:4d}  (hp {c['hpDef']})")
