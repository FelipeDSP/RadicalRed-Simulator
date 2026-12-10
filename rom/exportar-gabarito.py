"""exportar-gabarito.py — transforma as fotos num GABARITO para corrigir o port.

Cada foto da RAM traz uma situacao real e as notas que a IA da ROM atribuiu. O
`ia_lote.py` ja mostrou que a execucao reproduz 87,5% delas. Aqui o que
interessa e outra coisa: usar essas notas como GABARITO para achar onde o
`js/ia-calibrada.js` — o port que o TREINO usa — responde diferente.

Porque isso importa: o port acerta 57,2% das escolhas do Surge. Enquanto for
assim, toda taxa de vitoria que o simulador reporta vale contra um adversario
que nao e o do jogo. Cada regra errada que este gabarito revelar e um conserto
permanente, valido para os 171 chefes.

O que sai: `gabarito.json` com, por situacao, o estado completo dos dois lados
(especie, nivel, stats, golpes, PP, habilidade, tipos, estagios, HP, item,
status) e as quatro notas da ROM.

    python rom/exportar-gabarito.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ia_foto  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
GBM, STRIDE = 0x02023BE4, 0x58
SAIDA = RAIZ / "gabarito.json"


# ler_mon mora no ia_foto.py: o gabarito de DANO usa o mesmo leitor.
ler_mon = ia_foto.ler_mon


def principal():
    # Varre subpastas, mas cada caso leva o LOTE de onde veio, e os dois nao
    # valem o mesmo.
    #
    # A ideia era que as fotos de `ram/estado0/` servissem igual: o estado dos
    # COMBATENTES nao mudaria enquanto a IA pontua, e as notas anexadas sao as
    # corretas. ISSO CAIU POR MEDICAO: o `js/calibrar-dano.js` roda o calculo de
    # dano da ROM sobre as duas levas, e no lote estado0 o dano sai 2x fora em
    # Quagsire, Passimian e Iron Crown, enquanto no lote bom o erro medio e
    # 11,4%. O estado dos combatentes MUDA — em estado0 o byte 0x18 sai 6 e no
    # outro lote 20. Entao o lote vai no caso, e quem mede escolhe.
    fotos = sorted((RAIZ / "ram").rglob("foto-*.txt"))
    if not fotos:
        print("nenhuma foto em ram/")
        return 1

    casos = []
    vistos = set()
    for f in fotos:
        try:
            mem, ia, btype, anexas = ia_foto.carregar_foto(f)
        except Exception as e:
            print(f"{f.name}: não carregou ({str(e)[:60]})")
            continue
        notas = anexas if anexas else ia_foto.notas_gravadas(mem, ia)
        # foto de aiState == 0 sem notas anexadas e inutil: a struct ainda tem lixo
        if anexas is None and f.parent.name == "estado0":
            continue
        # banco 1 = a IA; em batalha simples ela é sempre o ímpar
        atk, dfs = ler_mon(mem, 1), ler_mon(mem, 0)
        if not atk["sp"] or not dfs["sp"]:
            continue
        chave = (atk["sp"], dfs["sp"], atk["hp"], dfs["hp"], tuple(notas))
        if chave in vistos:
            continue
        vistos.add(chave)
        casos.append({"foto": str(f.relative_to(RAIZ)).replace("\\", "/"),
                      "lote": f.parent.name, "btype": btype,
                      "atk": atk, "dfs": dfs, "notas": notas})

    SAIDA.write_text(json.dumps(casos, separators=(",", ":")), encoding="utf-8")
    print(f"{len(casos)} situações -> {SAIDA.name}")
    por = {}
    for c in casos:
        n = ia_foto.nome_sp(c["atk"]["sp"])
        por[n] = por.get(n, 0) + 1
    for n, q in sorted(por.items(), key=lambda x: -x[1]):
        print(f"   {n:24s} {q}")
    print(f"\n{4 * len(casos)} notas exatas no gabarito")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
