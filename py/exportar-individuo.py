"""exportar-individuo.py — tira UMA rede da populacao (populacao.pt) com o SEU time.

O `melhor-rede.pt` guarda a melhor avaliacao da corrida inteira; depois que o
simulador foi corrigido (troca da IA, frostbite), esse "melhor" e de um mundo
que nao existe mais (93% contra uma Erika que nao trocava). O que vale agora e
o individuo ATUAL com a melhor avaliacao limpa — e o time dele, porque rede e
build sao um par: rodar rede e time trocados zera.

    python py/exportar-individuo.py <corrida> [idx|melhor] [rede.json] [time.json]
"""
from __future__ import annotations
import json, sys
from pathlib import Path
import torch

RAIZ = Path(__file__).resolve().parent.parent
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if len(sys.argv) < 2:
    print(__doc__); sys.exit(1)
corrida = Path(sys.argv[1])
if not corrida.is_dir(): corrida = RAIZ / "corridas" / sys.argv[1]
ck = torch.load(corrida / "populacao.pt", map_location="cpu", weights_only=False)
redes = ck["redes"]
sel = sys.argv[2] if len(sys.argv) > 2 else "melhor"
if sel == "melhor":
    ind = max(redes, key=lambda r: ((r.get("aval") or {}).get("vitoria") or 0))
else:
    ind = next(r for r in redes if r["idx"] == int(sel))
sd = ind["rede"]
nomes = ["tronco.0", "tronco.2", "cabeca_pi", "cabeca_v"]
camadas = []
for n in nomes:
    W = sd[f"{n}.weight"]; b = sd[f"{n}.bias"]
    camadas.append({"nome": n, "entra": int(W.shape[1]), "sai": int(W.shape[0]),
                    "W": [[float(x) for x in linha] for linha in W], "b": [float(x) for x in b]})
aval = ind.get("aval") or {}
saida_rede = Path(sys.argv[3]) if len(sys.argv) > 3 else RAIZ / f"rede-{corrida.name}-{ind['idx']}.json"
saida_time = Path(sys.argv[4]) if len(sys.argv) > 4 else RAIZ / f"time-{corrida.name}-{ind['idx']}.json"
saida_rede.write_text(json.dumps({
    "origem": f"{corrida.name}/populacao.pt rede {ind['idx']} (geração {ind.get('geracao')}, atualização {ck.get('atualizacao')})",
    "tam_obs": int(ck.get("tam_obs") or camadas[0]["entra"]),
    "n_acoes": int(ck.get("n_acoes") or camadas[2]["sai"]),
    "passos": ck.get("passos"),
    "aval": {k: aval.get(k) for k in ("vitoria", "kos", "dano", "n")},
    "ativacao": "tanh", "camadas": camadas,
}, separators=(",", ":")), encoding="utf-8")
saida_time.write_text(json.dumps(ind["cfg"], ensure_ascii=False, indent=1), encoding="utf-8")
print(f"rede {ind['idx']} (geração {ind.get('geracao')}) · avaliação limpa {100 * (aval.get('vitoria') or 0):.1f}% em {aval.get('n')} lutas · {ck.get('passos')} passos")
for d in ind.get("descr") or []: print("   " + d)
print(f"gravado: {saida_rede.name} ({saida_rede.stat().st_size // 1024} KB) e {saida_time.name}")
