"""dano_estado.py — o CALCULO DE DANO DA ROM sobre um estado REAL do diario da ponte.

Por que: o log das lutas reais contra a Erika mostra golpes dela a 0,38x e 0,45x
do que o motor calcula (Sludge Bomb do Slowbro, Grassy Glide da Kartana), com
stats, tipos, itens e habilidades iguais nos dois lados. A pergunta e QUAL
entrada muda o numero. Aqui o estado da decisao (ponte/diario.jsonl, por `seq`)
e escrito no gBattleMons de uma foto e o CalcFinalAIMoveDamage da ROM roda
sobre ele — e depois roda de novo com cada entrada desligada (item, habilidade,
status, estagios), para a diferenca apontar o culpado.

    python rom/dano_estado.py <seq> <golpe> [--atk meu] [--foto ram/foto-007.txt]

Sem terreno: a foto-base nao e da Erika, entao o Grassy Terrain NAO esta no
estado. Compare com o numero do motor SEM terreno.
"""
from __future__ import annotations
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ia_foto  # noqa: E402
from thumb import Cpu  # noqa: E402
for _f in (sys.stdout, sys.stderr):
    try: _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception: pass

RAIZ = Path(__file__).resolve().parent.parent
CORE = ia_foto.CORE
CALC_DANO = 0x090DE740
GBM, STRIDE = 0x02023BE4, 0x58
STATUS = {"slp": 0x02, "psn": 0x08, "brn": 0x10, "frz": 0x20, "par": 0x40, "tox": 0x80}

args = sys.argv[1:]
seq = int(args[0]); mv = int(args[1])
atk_lado = "ia"
foto = RAIZ / "ram" / "foto-007.txt"
if "--atk" in args: atk_lado = args[args.index("--atk") + 1]
if "--foto" in args: foto = Path(args[args.index("--foto") + 1])
# --set atk.st.spa=177  --set dfs.item=0  --set atk.hab=0 : sobrescreve um campo do estado
SETS = [args[i + 1] for i, a in enumerate(args) if a == "--set"]
SCAN_ITENS = "--scan-itens" in args

estado = None
for l in (RAIZ / "ponte" / "diario.jsonl").read_text(encoding="utf-8").split("\n"):
    try:
        e = json.loads(l)
    except Exception:
        continue
    if e.get("seq") == seq: estado = e["estado"]
if not estado: sys.exit(f"seq {seq} nao esta no diario")
if atk_lado == "ia":
    atk, dfs = estado["ia"][estado["ativoIa"]], estado["meu"][estado["ativoMeu"]]
else:
    atk, dfs = estado["meu"][estado["ativoMeu"]], estado["ia"][estado["ativoIa"]]

for sdef in SETS:
    alvo, valor = sdef.split("=")
    partes = alvo.split(".")
    obj = atk if partes[0] == "atk" else dfs
    for k in partes[1:-1]: obj = obj[k]
    v = int(valor) if valor.lstrip("-").isdigit() else (None if valor == "none" else valor)
    obj[partes[-1]] = v

def id_de(tab, nome):
    if not nome: return 0
    for k, v in tab.items():
        if v == nome: return int(k)
    return 0
nome_sp = lambda sp: CORE["species"][str(sp)].get("k") or CORE["species"][str(sp)].get("n")
nome_mv = CORE["moves"][str(mv)]["n"]

mem, _ia, _bt, _ = ia_foto.carregar_foto(foto)
mem.escrever(0x02023F1C, 2, 0)   # clima da foto fora
orig = {b: [mem.ler(GBM + b*STRIDE + k, 1) for k in range(STRIDE)] for b in (0, 1)}
ORD = ("atk", "def", "spe", "spa", "spd")

def escrever_mon(b, m, item=True, hab=True, status=True, estagios=True):
    o = GBM + b*STRIDE
    for k, v in enumerate(orig[b]): mem.escrever(o + k, 1, v)
    mem.escrever(o + 0x00, 2, m["sp"])
    for i, k in enumerate((0x02, 0x04, 0x06, 0x08, 0x0A)): mem.escrever(o + k, 2, m["st"][ORD[i]])
    for i in range(4): mem.escrever(o + 0x0C + 2*i, 2, m["mv"][i] if i < len(m["mv"]) else 0)
    mem.escrever(o + 0x18, 1, 20)                       # terceiro tipo em branco
    st = m.get("stages") or {}
    for k, campo in enumerate(("atk", "def", "spe", "spa", "spd")):
        mem.escrever(o + 0x19 + k, 1, 6 + (st.get(campo, 0) if estagios else 0))
    mem.escrever(o + 0x1E, 1, 6); mem.escrever(o + 0x1F, 1, 6)
    hb = m.get("hab")
    mem.escrever(o + 0x20, 1, (hb if isinstance(hb, int) else id_de(CORE["abilities"], hb)) if hab else 0)
    mem.escrever(o + 0x21, 1, m["tipos"][0])
    mem.escrever(o + 0x22, 1, m["tipos"][1] if len(m["tipos"]) > 1 else m["tipos"][0])
    for i in range(4): mem.escrever(o + 0x24 + i, 1, 10)
    mem.escrever(o + 0x28, 2, m["hp"]); mem.escrever(o + 0x2A, 1, m["lv"]); mem.escrever(o + 0x2C, 2, m["maxhp"])
    it = m.get("item")
    mem.escrever(o + 0x2E, 2, (it if isinstance(it, int) else id_de(CORE["items"], it)) if item else 0)
    mem.escrever(o + 0x4C, 4, STATUS.get(m.get("status") or "", 0) if status else 0)

def dano():
    cpu = Cpu(mem); cpu.set_r(13, 0x03007F00)
    return cpu.chamar(CALC_DANO, (mv, 1, 0, 1), limite=200_000, pilha=(0,)) & 0xFFFF

def caso(rotulo, **kw):
    ka = {k[4:]: v for k, v in kw.items() if k.startswith("atk_")}
    kd = {k[4:]: v for k, v in kw.items() if k.startswith("dfs_")}
    escrever_mon(1, atk, **ka); escrever_mon(0, dfs, **kd)
    try:
        d = dano()
    except Exception as e:
        d = f"erro {e}"
    print(f"  {rotulo:34s} {d}")

print(f"seq {seq}: {nome_sp(atk['sp'])} ({atk.get('hab')}, {atk.get('item')}, status {atk.get('status')}, est {atk.get('stages')}) "
      f"usa {nome_mv} em {nome_sp(dfs['sp'])} ({dfs.get('hab')}, {dfs.get('item')}, status {dfs.get('status')}, hp {dfs['hp']}/{dfs['maxhp']})")
print(f"  foto-base {foto.name} (sem o terreno da Erika)\n")
caso("ROM, estado como no diario")
caso("  atacante sem item", atk_item=False)
caso("  atacante sem habilidade", atk_hab=False)
caso("  atacante sem status", atk_status=False)
caso("  atacante sem estagios", atk_estagios=False)
caso("  alvo sem item", dfs_item=False)
caso("  alvo sem habilidade", dfs_hab=False)
caso("  alvo sem status", dfs_status=False)
caso("  alvo sem estagios", dfs_estagios=False)

if SCAN_ITENS:
    # qual id de item muda o dano deste golpe, no atacante e no alvo? Responde se o
    # id do core e o id da ROM sao o mesmo item (Life Orb 678 nao multiplicou nada).
    print("\n--- varredura de itens (dano com o item / sem item) ---")
    base_a = dict(atk, item=None); base_d = dict(dfs, item=None)
    escrever_mon(1, base_a); escrever_mon(0, base_d); ref = dano()
    print(f"  sem item nos dois: {ref}")
    achados = []
    for lado, quem in (("atacante", 1), ("alvo", 0)):
        for iid in range(1, 1200):
            m = dict(base_a if quem == 1 else base_d, item=iid)
            escrever_mon(1, m if quem == 1 else base_a); escrever_mon(0, base_d if quem == 1 else m)
            try: d = dano()
            except Exception: continue
            if d != ref:
                achados.append((lado, iid, d, CORE["items"].get(str(iid), "?")))
    for lado, iid, d, nome in achados:
        print(f"  {lado:9s} item {iid:4d} {nome:22s} -> {d:4d}  ({d/ref:.2f}x)")
