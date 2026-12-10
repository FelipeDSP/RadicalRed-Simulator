"""ia_oraculo.py — a execucao da IA da ROM bate com as notas CAPTURADAS do jogo?

Sondar a funcao por desmontagem sai caro: `AIScript_Negatives` e um switch sobre
todos os efeitos de golpe e tem milhares de bytes. Mas existe oraculo pronto: o
`rrai-auto.csv` guarda, para 6413 decisoes reais, o estado dos dois Pokemon E as
notas que a ROM atribuiu, lidas da struct de pensamento da IA durante a batalha.

Entao a pergunta vira direta: monto a situacao capturada, rodo os scripts e
comparo com a nota que o jogo registrou. Bateu, a execucao e exata. Nao bateu, o
erro aparece numero a numero em vez de teoria.

O que a captura NAO tem: os stats de batalha (atk/def/...). Sao recalculados pela
formula padrao com IV 31 e EV 0, que e o que o Minimal Grinding Mode da run dele
produz. Se a divergencia for so em regras que dependem de dano, e por aqui que
comeca a investigacao.

ESTADO EM 10/12/2026: a execucao devolve a nota INTACTA em todos os casos, e o
oraculo acusa 0/8. Duas ordens de argumento foram testadas:

    (banco, banco, golpe, nota, struct*)  -> devolve sempre 100
    (banco, banco, nota, golpe, struct*)  -> devolve 85, 59, -1, -1
                                             (85 e 59 sao os IDs dos golpes!)

A segunda devolver o proprio id do golpe diz que `r0` carrega outra coisa no
caminho tomado. Descartado como causa: a tabela de golpes (poder e tipo batem
com o dado, entao o switch tem efeito valido) e a struct da IA (nem o retorno
nem o score[] mudam).

O que falta e desmontar os pontos de SAIDA de AIScript_Negatives para ver o que
`r0` carrega e onde a nota e gravada. A funcao e um switch sobre todos os
efeitos de golpe, com milhares de bytes — e trabalho de verdade, nao um ajuste.

Este arquivo fica pronto para esse dia: no momento em que a convencao estiver
certa, ele diz em um comando se a execucao reproduz o jogo.

    python rom/ia_oraculo.py [n_casos]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ia_exata import IARom, SCRIPTS, stats, tipos  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
CORE = json.loads((RAIZ.parent / "monotype-app" / "dados" / "rr-core.json")
                  .read_text(encoding="utf-8"))
CSV = RAIZ / "rrai-auto.csv"
N = int(sys.argv[1]) if len(sys.argv) > 1 else 12

nome_esp = lambda sp: (CORE["species"].get(str(sp)) or {}).get("k") \
    or (CORE["species"].get(str(sp)) or {}).get("n") or f"?{sp}"
nome_mv = lambda mv: (CORE["moves"].get(str(mv)) or {}).get("n") or f"?{mv}"


def ler_mon(txt):
    """especie|nivel|hp|maxhp|golpes|pp|hab|t1|t2|stages|status|item"""
    c = txt.split("|")
    if len(c) < 12:
        return None
    return {
        "sp": int(c[0]), "lv": int(c[1]), "hp": int(c[2]), "maxhp": int(c[3]),
        "mv": [int(x) for x in c[4].split(".")],
        "pp": [int(x) for x in c[5].split(".")],
        "hab": int(c[6]), "t1": int(c[7]), "t2": int(c[8]),
        "stages": [int(x) for x in c[9].split(".")],
        "status": int(c[10]), "item": int(c[11]),
    }


def ler_struct(hexa):
    b = bytes.fromhex(hexa)
    notas = []
    for k in range(4):
        v = b[0x04 + k]
        notas.append(v - 256 if v > 127 else v)
    return {
        "aiState": b[0], "movesetIndex": b[1],
        "moveConsidered": b[2] | (b[3] << 8),
        "notas": notas,
        "flags": int.from_bytes(b[0x0C:0x10], "little"),
    }


def principal():
    if not CSV.exists():
        print(f"não achei {CSV}")
        return 1
    linhas = CSV.read_text(encoding="utf-8", errors="replace").strip().split("\n")[1:]

    casos = []
    vistos = set()
    for l in linhas:
        c = l.split(";")
        if len(c) < 7:
            continue
        ia = ler_struct(c[4])
        if ia["aiState"] != 2 or ia["flags"] == 0:
            continue
        m0, m1 = ler_mon(c[5]), ler_mon(c[6])
        if not m0 or not m1:
            continue
        chave = (m1["sp"], m0["sp"], tuple(ia["notas"]), m1["hp"], m0["hp"])
        if chave in vistos:
            continue
        vistos.add(chave)
        casos.append((ia, m0, m1))
        if len(casos) >= N:
            break

    print(f"{len(casos)} situações reais do jogo, com as notas que a ROM atribuiu\n")
    r = IARom()
    iguais = total = 0
    for ia, m0, m1 in casos:
        sa, _ = stats(m1["sp"], m1["lv"])
        sd, _ = stats(m0["sp"], m0["lv"])
        r.c.por_mon(1, especie=m1["sp"], nivel=m1["lv"], hp=m1["hp"], maxhp=m1["maxhp"],
                    stats=sa, golpes=m1["mv"], tipos=(m1["t1"], m1["t2"]),
                    habilidade=m1["hab"], item=m1["item"], status1=m1["status"])
        r.c.por_mon(0, especie=m0["sp"], nivel=m0["lv"], hp=m0["hp"], maxhp=m0["maxhp"],
                    stats=sd, golpes=m0["mv"], tipos=(m0["t1"], m0["t2"]),
                    habilidade=m0["hab"], item=m0["item"], status1=m0["status"])
        r.c.mem.escrever(0x02023BCC, 1, 1)
        r.c.mem.escrever(0x02023D6B, 1, 0)
        r.golpes = m1["mv"]
        r._struct_ia()

        obtidas = []
        erro = None
        for i, mv in enumerate(m1["mv"]):
            nota = 100
            f, logic = ia["flags"], 0
            while f and erro is None:
                if f & 1 and logic < len(SCRIPTS):
                    ras = r.c._alocar()
                    try:
                        ret, _ = r.c.resolver(SCRIPTS[logic][1], (1, 0, mv, nota & 0xFF),
                                              limite=400_000, pilha=(ras,))
                        v = ret & 0xFF
                        nota = v - 256 if v > 127 else v
                    except Exception as e:
                        erro = f"{SCRIPTS[logic][0]}: {str(e)[:60]}"
                f >>= 1
                logic += 1
            obtidas.append(nota)
        if erro:
            print(f"{nome_esp(m1['sp'])} vs {nome_esp(m0['sp'])}: {erro}")
            continue

        bate = obtidas == ia["notas"][:len(obtidas)]
        total += 1
        iguais += bate
        print(f"{'OK ' if bate else 'DIF'} {nome_esp(m1['sp']):16s} vs {nome_esp(m0['sp']):16s} "
              f"ROM {ia['notas'][:len(obtidas)]}  execução {obtidas}")
        if not bate:
            for i, mv in enumerate(m1["mv"][:len(obtidas)]):
                if obtidas[i] != ia["notas"][i]:
                    print(f"      {nome_mv(mv):16s} ROM {ia['notas'][i]:4d}  "
                          f"execução {obtidas[i]:4d}")

    if total:
        print(f"\n{iguais}/{total} situações com as notas idênticas "
              f"({100 * iguais / total:.0f}%)")
        if iguais == total:
            print("A IA do simulador deixou de ser imitação: é a da ROM, rodando.")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
