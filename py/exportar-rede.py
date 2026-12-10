"""exportar-rede.py — tira a rede do PyTorch e grava em JSON.

Serve para rodar a politica FORA do treino, onde nao ha torch: no servidor Node
que conversa com o mGBA. A rede e pequena de proposito (186 -> 256 -> 128 ->
11), entao o forward em JS e aritmetica simples, e nao depende de um processo
Python vivo no meio do caminho.

    python py/exportar-rede.py <corrida> [saida.json]
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import torch

RAIZ = Path(__file__).resolve().parent.parent
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

if len(sys.argv) < 2:
    print("uso: python py/exportar-rede.py <pasta-da-corrida|caminho.pt> [saida.json]")
    sys.exit(1)

alvo = Path(sys.argv[1])
if alvo.is_dir():
    alvo = alvo / "melhor-rede.pt"
if not alvo.exists():
    alvo = RAIZ / "corridas" / sys.argv[1] / "melhor-rede.pt"
if not alvo.exists():
    print(f"não achei {alvo}")
    sys.exit(1)

ck = torch.load(alvo, map_location="cpu", weights_only=False)
sd = ck["rede"]

# ordem fixa: as duas camadas do tronco e as duas cabeças
nomes = ["tronco.0", "tronco.2", "cabeca_pi", "cabeca_v"]
camadas = []
for n in nomes:
    W = sd[f"{n}.weight"]
    b = sd[f"{n}.bias"]
    camadas.append({
        "nome": n,
        "entra": int(W.shape[1]), "sai": int(W.shape[0]),
        # linha a linha: W[i] são os pesos do neurônio i
        "W": [[float(x) for x in linha] for linha in W],
        "b": [float(x) for x in b],
    })

aval = ck.get("aval") or {}
saida = Path(sys.argv[2]) if len(sys.argv) > 2 else RAIZ / "rede-exportada.json"
saida.write_text(json.dumps({
    "origem": str(alvo.relative_to(RAIZ) if alvo.is_relative_to(RAIZ) else alvo),
    "tam_obs": int(ck.get("tam_obs") or camadas[0]["entra"]),
    "n_acoes": int(ck.get("n_acoes") or camadas[2]["sai"]),
    "passos": ck.get("passos"),
    "aval": {k: aval.get(k) for k in ("vitoria", "kos", "dano", "n")},
    "ativacao": "tanh",
    "camadas": camadas,
}, separators=(",", ":")), encoding="utf-8")

print(f"origem: {alvo.name}  ({ck.get('passos', '?')} passos)")
if aval:
    print(f"avaliação salva: {100 * (aval.get('vitoria') or 0):.1f}% em {aval.get('n')} batalhas")
for c in camadas:
    print(f"  {c['nome']:12s} {c['entra']:4d} -> {c['sai']:4d}")
print(f"gravado em {saida.name}  ({saida.stat().st_size // 1024} KB)")
