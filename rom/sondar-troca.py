"""sondar-troca.py — o que a ROM ACHA que cada reserva faz e sofre, medido por bissecao.

`CalcMostSuitableMonToSwitchInto` (0x090D7168) pontua cada Pokemon da reserva com
"mata o adversario?" (KO_FOE), "toma 2HKO?" (WEAK) e "morre de um golpe?"
(FAINTS). Esses tres sao limiares sobre o dano que a ROM calcula para um
Pokemon DA PARTY (nao do campo) — e a foto-000 mostrou que esse calculo nao e o
que o motor faz: o Sceptile cujo High Horsepower matou o Empoleon de verdade
saiu sem KO_FOE, e a Kartana (Grass/Steel) saiu "fraca" aos golpes do Empoleon.

Em vez de adivinhar a regra, mede-se o numero: varia-se o HP do adversario ate
o bit KO_FOE virar (= dano maximo estimado da reserva), e o HP da reserva ate o
FAINTS virar (= dano maximo estimado do adversario contra ela). Os scores e
flags saem de onde a funcao os copia: 0x02018220 (s16[6]) e 0x02018232 (u8[6]),
achados pelo rastro de escritas.

    python rom/sondar-troca.py ram/foto-000.txt [indice_do_ativo_da_IA]
"""
from __future__ import annotations
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ia_foto, troca_foto as T  # noqa: E402
from thumb import Cpu  # noqa: E402
for _f in (sys.stdout, sys.stderr):
    try: _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception: pass

SCORES, FLAGS = 0x02018220, 0x02018232
GBM = 0x02023BE4
foto = Path(sys.argv[1]) if len(sys.argv) > 1 else T.RAIZ / "ram" / "foto-000.txt"
ativo_forcado = int(sys.argv[2]) if len(sys.argv) > 2 else None

mem, ia, bt, _ = ia_foto.carregar_foto(foto); T.injetar_iwram(mem)
mem.escrever(T.GACTIVE, 1, 1)
gbs = mem.ler(0x02023FE8, 4)
if ativo_forcado is not None: mem.escrever(T.GBATTLER_PARTY_IDX + 2, 2, ativo_forcado)
ativo = mem.ler(T.GBATTLER_PARTY_IDX + 2, 2)
party = [T.mon_party(mem, i) for i in range(6)]
foe = T.mon_batalha(mem, 0)
hp_orig = [mem.ler(T.ENEMY_PARTY + i * 100 + 86, 2) for i in range(6)]
foe_hp_orig = mem.ler(GBM + 0x28, 2)

def rodar():
    mem.escrever(gbs + 0x5C + 1, 1, 6)
    cpu = Cpu(mem); cpu.set_r(13, 0x03007F00)
    r = cpu.chamar(T.CALC, (), limite=3_000_000, pilha=(0,)) & 0xFF
    sc = [(lambda v: v - 65536 if v > 32767 else v)(mem.ler(SCORES + 2 * k, 2)) for k in range(6)]
    fl = [mem.ler(FLAGS + k, 1) for k in range(6)]
    return r, sc, fl

def so(i, hp=None):
    """deixa so a reserva i viva (alem do ativo), com HP dado (ou o original)"""
    for k in range(6):
        if k == ativo: continue
        mem.escrever(T.ENEMY_PARTY + k * 100 + 86, 2, (hp if hp is not None else hp_orig[i]) if k == i else 0)

print(f"{foto.name}: {T.nome_sp(foe['sp'])} {foe['hp']}/{foe['maxhp']} em campo (golpes {[ (T.CORE['moves'].get(str(m)) or {}).get('n') for m in foe['mv']]})"
      f" · ativo da IA = party[{ativo}] {T.nome_sp(party[ativo]['sp']) if party[ativo] else '?'}")
r, sc, fl = rodar()
print(f"estado como esta: ROM manda party[{r}]; scores {sc}; flags {fl}\n")

for i in range(6):
    m = party[i]
    if not m or i == ativo or hp_orig[i] == 0: continue
    # --- ofensiva: menor HP do adversario em que KO_FOE (bit 0) desliga ---
    so(i, 999); mem.escrever(T.ENEMY_PARTY + i * 100 + 88, 2, 999)
    lo, hi = 1, 1000
    while lo < hi:
        meio = (lo + hi) // 2
        mem.escrever(GBM + 0x28, 2, meio)
        _, _, f = rodar()
        if f[i] & 1: lo = meio + 1
        else: hi = meio
    dano_ofensivo = lo - 1
    # 2HKO (bit 16) no HP original do adversario
    mem.escrever(GBM + 0x28, 2, foe_hp_orig); _, _, f = rodar(); duplo = bool(f[i] & 16)
    # --- defensiva: maior HP da reserva em que FAINTS (bit 128) ainda liga ---
    mem.escrever(GBM + 0x28, 2, foe_hp_orig)
    lo, hi = 1, 1000
    while lo < hi:
        meio = (lo + hi + 1) // 2
        so(i, meio); mem.escrever(T.ENEMY_PARTY + i * 100 + 88, 2, max(meio, hp_orig[i]))
        _, _, f = rodar()
        # FAINTS so e marcado se a reserva NAO e mais rapida; para medir o dano uso o score:
        # quem morre perde 39 (ou 15 se mais rapida) — detecto pela queda do score
        if (f[i] & 128) or (sc_ref := None) is not None: pass
        so(i, meio)
        rr, s, f = rodar()
        morre = bool(f[i] & 128) or (s[i] == 0 and meio < 999) or (f[i] & 64 and s[i] <= 14 - 15 + 31)
        if morre: lo = meio
        else: hi = meio - 1
        if hi - lo < 1: break
    dano_defensivo = lo
    so(i); mem.escrever(T.ENEMY_PARTY + i * 100 + 88, 2, party[i]["maxhp"])
    _, s, f = rodar()
    print(f"party[{i}] {T.nome_sp(m['sp']):18s} hp {hp_orig[i]}/{m['maxhp']} spe {m['st']['spe']} vs {foe['st']['spe']} · "
          f"ROM: dano maximo dela no adversario = {dano_ofensivo:4d}  (2HKO no HP atual: {duplo}) · "
          f"dano maximo do adversario nela ~ {dano_defensivo:4d} · score sozinha {s[i]}/f{f[i]}")
# repoe
for k in range(6): mem.escrever(T.ENEMY_PARTY + k * 100 + 86, 2, hp_orig[k])
mem.escrever(GBM + 0x28, 2, foe_hp_orig)
