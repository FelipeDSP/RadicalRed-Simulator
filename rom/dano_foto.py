"""dano_foto.py — o CALCULO DE DANO DA ROM rodando sobre uma foto da RAM.

Por que isto existe: depois de consertar as regras de efeito, o erro que sobra
no gabarito e dominado por DUAS familias de bonus, 0 e 127, e nelas o desvio e
sempre +-8 ou +-9. Esse e o bonus de 'maior dano' / 'esse golpe mata'. O par
invertido aparece limpo no Vikavolt: a ROM da o +8 ao Hidden Power e o port da
ao Volt Switch. Nao e regra errada — e o RANKING DE DANO discordando.

O `dano_rom.py` ja chama a funcao certa (CalcFinalAIMoveDamage em 0x090DE740),
mas sobre estado MONTADO pelo `Cenario`. Aqui o estado vem da foto, igual ao
`ia_foto.py` — exato por construcao. Entao o numero que sai e o dano que a ROM
calculou naquela decisao de verdade, e nao uma reconstrucao dela.

O que sai: para cada foto, o dano da ROM de cada golpe do atacante, em % do HP
do alvo. O `js/calibrar-dano.js` compara com o motor.

    python rom/dano_foto.py              # uma foto, legivel
    python rom/dano_foto.py --lote       # todas -> dano-gabarito.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ia_foto  # noqa: E402
from thumb import Cpu  # noqa: E402

for _f in (sys.stdout, sys.stderr):
    try:
        _f.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
CALC_DANO = 0x090DE740
GBM, STRIDE = 0x02023BE4, 0x58
SAIDA = RAIZ / "dano-gabarito.json"


def danos_da_foto(caminho: Path):
    """(atacante, alvo, [dano por golpe]) com o dano calculado pela ROM."""
    mem, ia, btype, _ = ia_foto.carregar_foto(caminho)
    # banco 1 e sempre a IA em batalha simples — lido de 0x02023D6B so vale em
    # aiState == 2 e devolve 0 no estado 0, o que fazia pontuar o lado errado.
    atk, dfs = 1, 0
    oa, od = GBM + atk * STRIDE, GBM + dfs * STRIDE
    golpes = [mem.ler(oa + 0x0C + 2 * k, 2) for k in range(4)]
    atacante, alvo = ia_foto.ler_mon(mem, atk), ia_foto.ler_mon(mem, dfs)

    out = []
    for mv in golpes:
        if mv == 0:
            out.append(None)
            continue
        cpu = Cpu(mem)
        cpu.set_r(13, 0x03007F00)
        try:
            # (golpe, banco atk, banco alvo, numHits=1) + DamageCalc* NULL
            d = cpu.chamar(CALC_DANO, (mv, atk, dfs, 1), limite=200_000, pilha=(0,))
            out.append(d & 0xFFFF)
        except Exception as e:
            out.append({"erro": str(e)[:70]})
    return atacante, alvo, golpes, out


def principal():
    lote = "--lote" in sys.argv
    restos = [a for a in sys.argv[1:] if not a.startswith("--")]
    fotos = sorted((RAIZ / "ram").rglob("foto-*.txt"))
    if restos:
        fotos = [Path(restos[0])]
    elif not lote:
        fotos = fotos[:1]
    if not fotos:
        print("nenhuma foto em ram/")
        return 1

    casos = []
    for f in fotos:
        try:
            atacante, alvo, golpes, danos = danos_da_foto(f)
        except Exception as e:
            print(f"{f.name}: não carregou ({str(e)[:60]})")
            continue
        casos.append({"foto": str(f.relative_to(RAIZ)).replace("\\", "/"),
                      "lote": f.parent.name,
                      "atk": atacante, "dfs": alvo,
                      "mv": golpes, "dano": danos})
        if not lote:
            print(f"foto: {f.name}")
            print(f"{ia_foto.nome_sp(atacante['sp'])} nv{atacante['lv']} "
                  f"vs {ia_foto.nome_sp(alvo['sp'])} "
                  f"({alvo['hp']}/{alvo['maxhp']} hp)\n")
            print(f"{'golpe':18s} {'dano ROM':>9s} {'% do HP':>9s}")
            for mv, d in zip(golpes, danos):
                if mv == 0:
                    continue
                if isinstance(d, dict):
                    print(f"{ia_foto.nome_mv(mv):18s} {d['erro']}")
                    continue
                pc = 100.0 * d / max(1, alvo["maxhp"])
                print(f"{ia_foto.nome_mv(mv):18s} {d:9d} {pc:8.1f}%")
        else:
            ok = sum(1 for d in danos if isinstance(d, int))
            print(f"{f.name}: {ok} danos  {ia_foto.nome_sp(atacante['sp'])}"
                  f" vs {ia_foto.nome_sp(alvo['sp'])}")

    if lote:
        SAIDA.write_text(json.dumps(casos, separators=(",", ":")), encoding="utf-8")
        n = sum(1 for c in casos for d in c["dano"] if isinstance(d, int))
        print(f"\n{len(casos)} situações · {n} danos exatos -> {SAIDA.name}")
    return 0


if __name__ == "__main__":
    sys.exit(principal())
