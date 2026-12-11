"""comparar-build.py — dano do motor contra o da ROM, para UM build contra UM chefe.

Os DOIS sentidos entram (o que a rede bate e o que ela toma), porque a rede
ganha ou perde pelos dois. O build vem do checkpoint (JSON de cfgTime).

BASE DO ESTADO: uma FOTO real da RAM, nao o `Cenario`.

ARMADILHA PAGA AQUI, e cara: a primeira medicao saiu com a ROM dando 0,5x em
Grass/Fighting/Ground e 2x em Fire/Flying/Rock contra TODO alvo — o perfil
defensivo de BUG. Nao era o Cenario (a foto dava igual) nem o motor. Era o byte
+0x18 do gBattleMons: em FireRed e statStages[HP], inutil; o CFRU o reaproveita
como TERCEIRO TIPO, com 20 = em branco. Eu escrevia 6 ("estagio neutro") ali e
dava Bug a todo mundo. Achado por bissecao campo a campo (ver ESTADO.md).

A base e a foto porque assim da para por ITEM e HABILIDADE, que o Cenario nunca
soube; o Cenario tinha o mesmo erro no +0x18 e tambem foi corrigido.

    python rom/comparar-build.py <cfgTime.json> <chefe> [ram/foto-007.txt]
"""
from __future__ import annotations
import json, subprocess, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ia_foto  # noqa: E402
from thumb import Cpu  # noqa: E402
for _f in (sys.stdout, sys.stderr):
    try: _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception: pass
RAIZ = Path(__file__).resolve().parent.parent
CORE = ia_foto.CORE
CFG = sys.argv[1]
CHEFE = sys.argv[2] if len(sys.argv) > 2 else "Erika"
FOTO = Path(sys.argv[3]) if len(sys.argv) > 3 else RAIZ / "ram" / "foto-007.txt"
CALC_DANO = 0x090DE740
GBM, STRIDE = 0x02023BE4, 0x58

JS = r"""
const fs=require("fs"),path=require("path");
const {carregar,acharChefe,MOTOR}=require("./js/dados.js");
const {Batalha,Mon}=require(path.join(MOTOR,"batalha.js"));
const dados=carregar(),core=dados.core;
const chefe=acharChefe(dados.chefes,process.argv[2]);
const time=JSON.parse(fs.readFileSync(process.argv[1],"utf-8"));
const B=new Batalha(core,{rng:()=>0.5});
require("./js/correcoes.js").instalar(B);
const ia=dados.otim.timeChefe(chefe.id,B,"hc",chefe.capJog);
const meu=time.map(c=>new Mon(B.C,c));
const idDe=(tab,nome)=>{ if(!nome) return 0; for(const [k,v] of Object.entries(tab)) if(v===nome) return +k; return 0; };
const out=[];
function mon(m){ return {sp:m.sp,lv:m.nivel,hp:m.hp,maxhp:m.maxhp,
  st:[m.st.atk,m.st.def,m.st.spe,m.st.spa,m.st.spd],tipos:m.tipos,
  hab:idDe(core.abilities,m.hab),habN:m.hab||null,item:idDe(core.items,m.item),itemN:m.item||null,
  mv:m.golpes.map(g=>g.id)}; }
function caso(a,g,d,lado){ if(!g||g.c===2) return;
  out.push({lado,mv:g.id,nome:g.n,motor:Math.round(B.danoMedio(a,g,d)),atk:mon(a),dfs:mon(d)}); }
for(const a of ia) for(const d of meu) for(const g of a.golpes) caso(a,g,d,"chefe->eu");
for(const a of meu) for(const d of ia) for(const g of a.golpes) caso(a,g,d,"eu->chefe");
process.stdout.write(JSON.stringify(out));
"""
r = subprocess.run(["node", "-e", JS, CFG, CHEFE], cwd=str(RAIZ), capture_output=True, text=True, encoding="utf-8")
if r.returncode != 0:
    print("falhou:", r.stderr[:600]); sys.exit(1)
casos = json.loads(r.stdout)
nome = lambda sp: CORE["species"][str(sp)].get("k") or CORE["species"][str(sp)].get("n")

mem, _ia, _bt, _ = ia_foto.carregar_foto(FOTO)
# A foto traz o CLIMA da luta em que foi tirada. gBattleWeather fica em
# 0x02023F1C (u16) — achado pelo rastro de leituras: valia 0x5 (chuva) na foto e
# 0 no Cenario, e so o caminho da foto dava Water 0,67x e Fire 2x. O motor do
# comparador nao tem clima, entao o da foto e zerado. (0x02023BCC, que tentei
# antes, nao e o clima: zera-lo nao mudou nada.)
mem.escrever(0x02023F1C, 2, 0)
# guarda os dois bancos originais da foto para repor entre casos
orig = {b: [mem.ler(GBM + b*STRIDE + k, 1) for k in range(STRIDE)] for b in (0, 1)}

def escrever_mon(b, m):
    o = GBM + b*STRIDE
    for k, v in enumerate(orig[b]): mem.escrever(o + k, 1, v)
    mem.escrever(o + 0x00, 2, m["sp"])
    for i, k in enumerate((0x02, 0x04, 0x06, 0x08, 0x0A)): mem.escrever(o + k, 2, m["st"][i])
    for i in range(4): mem.escrever(o + 0x0C + 2*i, 2, m["mv"][i] if i < len(m["mv"]) else 0)
    # +0x18 NAO e estagio: no CFRU e o TERCEIRO TIPO, e 20 = em branco (TYPE_BLANK).
    # Escrever 6 ali virava Bug — resiste Grass/Fighting/Ground, toma 2x de
    # Fire/Flying/Rock — e foi exatamente a assinatura que esta ferramenta mediu
    # antes de achar isto. Os estagios de verdade ocupam +0x19..+0x1F.
    mem.escrever(o + 0x18, 1, 20)
    for k in range(1, 8): mem.escrever(o + 0x18 + k, 1, 6)
    mem.escrever(o + 0x20, 1, m["hab"])
    mem.escrever(o + 0x21, 1, m["tipos"][0])
    mem.escrever(o + 0x22, 1, m["tipos"][1] if len(m["tipos"]) > 1 else m["tipos"][0])
    for i in range(4): mem.escrever(o + 0x24 + i, 1, 10)
    mem.escrever(o + 0x28, 2, m["hp"]); mem.escrever(o + 0x2A, 1, m["lv"]); mem.escrever(o + 0x2C, 2, m["maxhp"])
    mem.escrever(o + 0x2E, 2, m["item"])
    mem.escrever(o + 0x4C, 4, 0)

def dano(mv):
    cpu = Cpu(mem); cpu.set_r(13, 0x03007F00)
    return cpu.chamar(CALC_DANO, (mv, 1, 0, 1), limite=200_000, pilha=(0,)) & 0xFFFF

linhas = []
for c in casos:
    try:
        escrever_mon(1, c["atk"]); escrever_mon(0, c["dfs"])
        rom = dano(c["mv"])
    except Exception as e:
        continue
    linhas.append(dict(c, rom=rom))
print(f"{len(linhas)} pares medidos pela ROM sobre a foto {FOTO.name} (COM item e habilidade) · build {Path(CFG).name} vs {CHEFE}\n")
desac = 0
for lado in ("chefe->eu", "eu->chefe"):
    sub = [c for c in linhas if c["lado"] == lado]
    ko = sum(1 for c in sub if (c["motor"] >= c["dfs"]["hp"]) != (c["rom"] >= c["dfs"]["hp"]))
    desac += ko
    print(f"=== {lado}: {len(sub)} pares · desacordo sobre NOCAUTE {ko} ({100*ko/max(1,len(sub)):.0f}%)")
    piores = sorted(sub, key=lambda x: -abs(x["rom"] - x["motor"]) / max(1, x["rom"]))[:10]
    print(f"  {'atacante':20s} {'golpe':15s} {'alvo':20s} {'ROM':>5s} {'motor':>6s} {'razão':>6s}  item/hab do atacante")
    for c in piores:
        print(f"  {nome(c['atk']['sp']):20s} {c['nome']:15s} {nome(c['dfs']['sp']):20s} {c['rom']:5d} {c['motor']:6d} "
              f"{(c['motor']/max(1,c['rom'])):5.2f}x  {c['atk']['itemN'] or '—'} / {c['atk']['habN'] or '—'}")
    print()
print(f"DESACORDO TOTAL SOBRE NOCAUTE: {desac}/{len(linhas)}")
import statistics as st
from collections import defaultdict
g = defaultdict(list)
for c in linhas:
    if c["rom"] > 0 and c["rom"] < c["dfs"]["hp"]:          # fora do teto de HP
        g[(c["lado"], nome(c["atk"]["sp"]), c["nome"])].append(c["motor"] / c["rom"])
print()
print("razao motor/ROM mediana por golpe (so pares em que a ROM nao bateu no teto de HP):")
for (lado, a, mv), rs in sorted(g.items(), key=lambda x: -abs(st.median(x[1]) - 1)):
    if abs(st.median(rs) - 1) < 0.06: continue
    print(f"  {lado:10s} {a:20s} {mv:15s} {st.median(rs):5.2f}x (n={len(rs)})")
print("  (todos os outros golpes ficaram dentro de +-6%)")
dump = Path(CFG).with_name("comparar-build.json")
dump.write_text(json.dumps(linhas, ensure_ascii=False), encoding="utf-8")
print(f"todas as linhas em {dump}")
