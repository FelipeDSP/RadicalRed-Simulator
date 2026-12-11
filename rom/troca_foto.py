"""troca_foto.py — QUEM A ROM MANDA ENTRAR, medido na propria ROM.

`CalcMostSuitableMonToSwitchInto` esta em 0x090D7168 (achado pela assinatura dos
pesos: memset de 12+6+6+6 bytes = scores[6], flags[6], canNegateToxicSpikes[6],
canRemoveHazards[6]; le gBattleStruct 0x02023FE8 + gActiveBattler 0x02023BC4 + 0x5C
= monToSwitchIntoId e compara com 6 = PARTY_SIZE). Aqui ela roda sobre cada foto
da RAM (estado real de uma decisao da IA) e devolve o indice do Pokemon da party
que a ROM escolheria. Em paralelo, o `melhorTroca` do motor (com e sem a correcao
`trocaCfru`) recebe o MESMO estado — party inimiga decodificada de gEnemyParty,
ativo do jogador de gBattleMons — e a comparacao diz se o port acerta quem entra.

Isto mede o `GetMostSuitableMonToSwitchInto`; o `ShouldSwitch` (trocar ou nao)
e outra funcao, ainda nao localizada.

    python rom/troca_foto.py                 # todas as fotos de ram/
    python rom/troca_foto.py ram/foto-007.txt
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
CALC = 0x090D7168
GBM, STRIDE = 0x02023BE4, 0x58
ENEMY_PARTY = 0x0202402C          # FireRed: gPlayerParty 0x02024284 - 6*100
GACTIVE = 0x02023BC4
GBATTLER_PARTY_IDX = 0x02023BCE   # FireRed: gBattlerPartyIndexes, u16[4]
TERRENO = "grama"                 # as fotos sao do ginasio da Erika (Grassy Terrain permanente); TERRENO= vazio desliga
import os
TERRENO = os.environ.get("TERRENO", TERRENO) or None
STATUS = {0x07: "slp", 0x08: "psn", 0x10: "brn", 0x20: "frz", 0x40: "par", 0x80: "tox"}

nome_sp = lambda sp: (CORE["species"].get(str(sp)) or {}).get("k") or (CORE["species"].get(str(sp)) or {}).get("n") or f"#{sp}"
nome_de = lambda tab, i: CORE[tab].get(str(i)) if i else None

def status_de(s1):
    if s1 & 0x07: return "slp"
    for bit, n in STATUS.items():
        if bit != 0x07 and (s1 & bit): return n
    return None

def mon_batalha(mem, banco):
    m = ia_foto.ler_mon(mem, banco)
    st = m["stages"]
    return {
        "sp": m["sp"], "lv": m["lv"], "st": m["st"], "mv": [x for x in m["mv"] if x], "pp": m["pp"],
        "hab": nome_de("abilities", m["hab"]), "item": nome_de("items", m["item"]),
        "tipos": [m["tipos"][0], m["tipos"][1]],
        "stages": {"atk": st[1] - 6, "def": st[2] - 6, "spe": st[3] - 6, "spa": st[4] - 6, "spd": st[5] - 6},
        "hp": m["hp"], "maxhp": m["maxhp"], "status": status_de(m["status"]),
    }

def mon_party(mem, i):
    """struct Pokemon de 100 bytes do CFRU, sem criptografia (ordem fixa dos substructs)."""
    o = ENEMY_PARTY + i * 100
    sp = mem.ler(o + 32, 2)
    if sp == 0: return None
    esp = CORE["species"].get(str(sp)) or {}
    iv = mem.ler(o + 72, 4)
    ab_num = (iv >> 31) & 1
    habs = esp.get("a") or [[], [], []]
    hab_id = (habs[ab_num] or habs[0] or [0])[0] if habs else 0
    return {
        "sp": sp, "lv": mem.ler(o + 84, 1),
        "st": {"atk": mem.ler(o + 90, 2), "def": mem.ler(o + 92, 2), "spe": mem.ler(o + 94, 2),
               "spa": mem.ler(o + 96, 2), "spd": mem.ler(o + 98, 2)},
        "mv": [x for x in (mem.ler(o + 44 + 2 * k, 2) for k in range(4)) if x],
        "pp": [mem.ler(o + 52 + k, 1) for k in range(4)],
        "hab": nome_de("abilities", hab_id), "item": nome_de("items", mem.ler(o + 34, 2)),
        "tipos": esp.get("t") or [0, 0],
        "stages": {"atk": 0, "def": 0, "spe": 0, "spa": 0, "spd": 0},
        "hp": mem.ler(o + 86, 2), "maxhp": mem.ler(o + 88, 2), "status": status_de(mem.ler(o + 80, 4)),
    }

JS = r"""
const path=require("path");
const {carregar,MOTOR}=require("./js/dados.js");
const {Batalha,Mon}=require(path.join(MOTOR,"batalha.js"));
const {Campo}=require(path.join(MOTOR,"campo.js"));
const {aplicarEm}=require("./js/conselho.js");
const correcoes=require("./js/correcoes.js");
const core=carregar().core;
const ent=JSON.parse(require("fs").readFileSync(0,"utf8"));
function montar(comTroca){
  // o campo da Erika: Grassy Terrain permanente (a recuperacao passiva entra nos limiares da troca)
  const B=new Batalha(core,{rng:()=>0.5, campo: new Campo(ent.terreno ? {terreno: ent.terreno, terrenoPerm: true} : {})});
  // as correções de dano sempre; a de troca só num dos dois
  for (const f of ["sharpness","sturdy","pinca","mascaraOgerpon","punkRock","berriesResistencia","golpesPelaDefesa","sementesEUnburden","frostbite","hiddenPower"]) correcoes[f](B);
  if (comTroca) correcoes.trocaCfru(B);
  const faz=(c)=>{ if(!c) return null; const m=new Mon(B.C,{sp:c.sp,lv:c.lv,mv:c.mv,hab:c.hab,item:c.item}); aplicarEm(m,c,core); return m; };
  const foe=faz(ent.foe); foe._lado="eu";
  const party=ent.party.map(faz); for(const m of party) if(m) m._lado="ia";
  const banco=[]; const idx=[];
  party.forEach((m,i)=>{ if(m && i!==ent.ativo && m.vivo()){ banco.push(m); idx.push(i);} });
  if(!banco.length) return -1;
  const t=B.ia.melhorTroca(banco, foe, B._ctx());
  return {melhor: idx[t.melhor>=0?t.melhor:0], notas: t.notas||null, nomes: banco.map(m=>m.nome)};
}
process.stdout.write(JSON.stringify({com: montar(true), sem: montar(false)}));
"""

IWRAM_DE = sorted((RAIZ / "ram").glob("mapa-*.hex"))

def injetar_iwram(mem):
    """As fotos nao trazem IWRAM, e a funcao le gSaveBlock2Ptr (0x0300500C) para
    comparar o TID do dono. Os ponteiros sao fixos por ROM: vem de um despejo
    completo da sandbox (ram/mapa-*.hex, regiao 03000000 de 32 KB)."""
    if not IWRAM_DE: return False
    linhas = IWRAM_DE[0].read_text(encoding="utf-8").split(chr(10))
    for i in range(len(linhas) - 1):
        if linhas[i].startswith("regiao 03000000"):
            hexa = linhas[i + 1].strip()
            for k in range(0, len(hexa), 8):
                mem.escrever(0x03000000 + k // 2, 4, int(hexa[k:k + 8], 16))
            return True
    return False

def medir(foto: Path):
    mem, ia, btype, _ = ia_foto.carregar_foto(foto)
    injetar_iwram(mem)
    mem.escrever(GACTIVE, 1, 1)                        # a IA decide pelo banco 1
    gbs = mem.ler(0x02023FE8, 4)
    mem.escrever(gbs + 0x5C + 1, 1, 6)                 # monToSwitchIntoId[1] = PARTY_SIZE: calcula de novo, nao devolve o cache
    idx_ativo = mem.ler(GBATTLER_PARTY_IDX + 2 * 1, 2)
    party = [mon_party(mem, i) for i in range(6)]
    foe = mon_batalha(mem, 0)
    cpu = Cpu(mem); cpu.set_r(13, 0x03007F00)
    notas_rom = flags_rom = None
    try:
        rom = cpu.chamar(CALC, (), limite=2_000_000, pilha=(0,)) & 0xFF
        # A funcao copia scores[6] (s16) e flags[6] para gNewBS->ai.monIdToSwitchInto*
        # [lado]: 0x02018220 e 0x02018232, achados pelo RASTRO DE ESCRITAS do
        # interpretador (sondar-troca.py). Best/second ficam em 0x020181F6/F7.
        notas_rom = [(lambda v: v - 65536 if v > 32767 else v)(mem.ler(0x02018220 + 2 * k, 2)) for k in range(6)]
        flags_rom = [mem.ler(0x02018232 + k, 1) for k in range(6)]
    except Exception as e:
        rom = f"erro {str(e)[:140]}"
    ent = json.dumps({"foe": foe, "party": party, "ativo": idx_ativo, "terreno": TERRENO})
    r = subprocess.run(["node", "-e", JS], input=ent, cwd=str(RAIZ), capture_output=True, text=True, encoding="utf-8")
    js = json.loads(r.stdout) if r.returncode == 0 and r.stdout else {"erro": r.stderr[:300]}
    return rom, js, party, foe, idx_ativo, notas_rom, flags_rom

def principal():
    fotos = [Path(a) for a in sys.argv[1:]] or sorted((RAIZ / "ram").glob("foto-*.txt"))
    acerto_com = acerto_sem = n = 0
    notas_iguais = notas_total = 0          # fidelidade POR CANDIDATO: nota do port == score da ROM
    desvios = {}
    for f in fotos:
        try:
            rom, js, party, foe, idx_ativo, notas_rom, flags_rom = medir(f)
        except Exception as e:
            print(f"{f.name}: falhou ({str(e)[:80]})"); continue
        vivos = [i for i, m in enumerate(party) if m and m["hp"] > 0 and i != idx_ativo]
        if len(vivos) < 2:
            continue                                   # sem escolha, nao mede nada
        com = js.get("com", {}) if isinstance(js, dict) else {}
        sem = js.get("sem", {}) if isinstance(js, dict) else {}
        n += 1
        ok_com = isinstance(rom, int) and com and com.get("melhor") == rom
        ok_sem = isinstance(rom, int) and sem and sem.get("melhor") == rom
        acerto_com += ok_com; acerto_sem += ok_sem
        cand = " ".join(f"{nome_sp(party[i]['sp'])}[{i}]" for i in vivos)
        rom_nome = nome_sp(party[rom]["sp"]) if isinstance(rom, int) and rom < 6 and party[rom] else str(rom)
        print(f"{f.name}: {nome_sp(foe['sp'])} {foe['hp']}/{foe['maxhp']} em campo · ativo IA {nome_sp(party[idx_ativo]['sp']) if party[idx_ativo] else '?'} · candidatos {cand}")
        print(f"    ROM manda {rom_nome} · port {'✓' if ok_com else nome_sp(party[com.get('melhor', 0)]['sp']) if com else js.get('erro')} · motor original {'✓' if ok_sem else nome_sp(party[sem.get('melhor', 0)]['sp']) if sem else '?'}"
              + (f" · notas port {com.get('notas')}" if com and com.get("notas") else ""))
        if notas_rom:
            print("    notas ROM  " + "  ".join(f"{nome_sp(party[i]['sp'])}={notas_rom[i]}/f{flags_rom[i]}" for i in vivos))
            if com and com.get("notas") and foe["hp"] > 0:
                for k, i in enumerate(vivos):          # com.notas segue a ordem de `vivos`
                    if k >= len(com["notas"]): break
                    notas_total += 1
                    if com["notas"][k] == notas_rom[i]: notas_iguais += 1
                    else:
                        ch = f"{nome_sp(party[i]['sp'])} vs {nome_sp(foe['sp'])} {foe['hp']}hp: port {com['notas'][k]} · ROM {notas_rom[i]}/f{flags_rom[i]}"
                        desvios[ch] = desvios.get(ch, 0) + 1
    print(f"\n{n} fotos com escolha real · port acerta {acerto_com} ({100*acerto_com/max(1,n):.0f}%) · motor original acerta {acerto_sem} ({100*acerto_sem/max(1,n):.0f}%)")
    print(f"NOTA POR CANDIDATO igual a da ROM: {notas_iguais}/{notas_total} ({100*notas_iguais/max(1,notas_total):.0f}%) — a medida que nao depende do sorteio de empate")
    for ch, c in sorted(desvios.items(), key=lambda x: -x[1]):
        print(f"  {c:3d}x {ch}")

if __name__ == "__main__":
    principal()
