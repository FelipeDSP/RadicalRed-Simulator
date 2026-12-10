"""extrair-crescimento.py — taxa de crescimento e tabela de experiencia, da ROM.

Fecha o GAP CONHECIDO do `save.js`: o boxmon guarda EXP, nao nivel, e o
`rr-core.json` nao traz a taxa de crescimento — entao nao havia como converter.
Com isto, converte.

COMO OS ENDERECOS FORAM ACHADOS (nenhum veio de documentacao de FireRed, que
nao vale aqui):

  gBaseStats 0x097B9908, stride 28 — procurando a ASSINATURA DO DADO: os 6
  stats base da especie 1 no rr-core.json, exigindo passo constante nas
  seguintes. Ha 3 copias identicas na ROM; confere em 1170/1170 especies.

  gExperienceTables 0x08253AE4 — procurando a exp de nivel 100 de cada taxa
  (1.000.000, 600.000, 1.640.000, 1.059.860, 800.000, 1.250.000) e exigindo
  espacamento de 404 bytes (101 niveis x 4). As 6 saem na ordem do enum.

VALIDACAO: a party do save tem nivel E exp dos 6. Para todos,
expTab[taxa][nivel] <= exp < expTab[taxa][nivel+1]. 6/6 conferem, com a exp
logo acima do limiar — assinatura de quem subiu com Rare Candy.

    python rom/extrair-crescimento.py
"""
import json, struct, sys
from pathlib import Path

R = Path(__file__).resolve().parent.parent
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
ROM = (R.parent / "rom.gba").read_bytes()
CORE = json.loads((R.parent / "monotype-app" / "dados" / "rr-core.json").read_text(encoding="utf-8"))

BASE_STATS, STRIDE, OFF_TAXA = 0x17B9908, 28, 19
OFF_HAB1, OFF_HAB2, OFF_OCULTA = 22, 23, 26   # +26 = oculta (181/181 conferem)
EXP_TAB, N_NIVEIS = 0x253AE4, 101
NOMES = ["Medium Fast", "Erratic", "Fluctuating", "Medium Slow", "Fast", "Slow"]
SAIDA = R / "rom" / "crescimento.json"

# confere a ancora antes de extrair: se a ROM for outra, isto grita
s1 = CORE["species"]["1"]["s"][:6]
if list(ROM[BASE_STATS:BASE_STATS + 6]) != s1:
    sys.exit(f"âncora falhou: esperava {s1}, achei {list(ROM[BASE_STATS:BASE_STATS+6])}")

tabela = [[struct.unpack_from("<I", ROM, EXP_TAB + t * 404 + n * 4)[0]
           for n in range(N_NIVEIS)] for t in range(6)]
# Verificacao forte: a exp de nivel 100 de cada taxa e um numero conhecido, e a
# de nivel 2 segue a formula classica. (O nivel 1 custa 1 nesta ROM, nao 0 — por
# isso a primeira versao desta checagem reprovou a tabela certa.)
L100 = [1000000, 600000, 1640000, 1059860, 800000, 1250000]
L2 = [8, 15, 4, 9, 6, 10]
for t, nome in enumerate(NOMES):
    if tabela[t][100] != L100[t] or tabela[t][2] != L2[t]:
        sys.exit(f"tabela da taxa {nome} não confere: nv2={tabela[t][2]} "
                 f"nv100={tabela[t][100]}")

taxas = {}
habs = {}
fora = 0
for k in CORE["species"]:
    sp = int(k)
    o = BASE_STATS + (sp - 1) * STRIDE
    if sp < 1 or o + STRIDE > len(ROM):
        fora += 1
        continue
    # so aceita a especie se os stats base baterem: garante que o indice e o certo
    if list(ROM[o:o + 6]) != CORE["species"][k]["s"][:6]:
        fora += 1
        continue
    taxas[k] = ROM[o + OFF_TAXA]
    # HABILIDADES REAIS, nas posicoes da ROM.
    #
    # O campo `a` do rr-core.json esta na ordem [OCULTA, ability1, ability2], e o
    # `habPadrao` do motor pega o indice 0 — ou seja, da a habilidade OCULTA a
    # todo Pokemon do jogador. Medido contra o save: Lanturn virava Water Absorb
    # quando o jogo da Volt Absorb, e Swampert virava Damp quando o jogo da
    # Torrent. Num ginasio eletrico, os dois erros sao enormes e em sentidos
    # opostos (Volt Absorb CURA; Damp bloquearia o Explosion do Electrode).
    habs[k] = [ROM[o + OFF_HAB1], ROM[o + OFF_HAB2], ROM[o + OFF_OCULTA]]

SAIDA.write_text(json.dumps({
    "fonte": {"gBaseStats": 0x097B9908, "stride": STRIDE, "offTaxa": OFF_TAXA, "offHab1": OFF_HAB1, "offHab2": OFF_HAB2, "offOculta": OFF_OCULTA,
              "gExperienceTables": 0x08253AE4},
    "nomes": NOMES,
    "tabela": tabela,
    "taxas": taxas,
    "habs": habs,
}, separators=(",", ":")), encoding="utf-8")

cont = {}
for v in taxas.values():
    cont[v] = cont.get(v, 0) + 1
print(f"{len(taxas)} espécies com taxa extraída ({fora} fora da tabela)")
for t in sorted(cont):
    print(f"   {NOMES[t]:14s} {cont[t]:5d} espécies")
print(f"\ngravado em {SAIDA.relative_to(R)}  ({SAIDA.stat().st_size // 1024} KB)")
