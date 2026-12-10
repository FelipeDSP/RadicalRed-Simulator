"""gerar-casos.py — observacoes reais + logits do torch, para validar o JS.

Grava de QUAL checkpoint vieram. Sem isso, comparar uma rede contra casos de
outra acusa divergencia enorme e parece bug do forward em JS — aconteceu.

    python py/gerar-casos.py <corrida|caminho.pt> [saida.json] [n]
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import torch

RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ / "py"))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
from treinar import Politica            # noqa: E402
from arena import Arena                 # noqa: E402

alvo = Path(sys.argv[1]) if len(sys.argv) > 1 else RAIZ / "corridas"
if alvo.is_dir():
    alvo = alvo / "melhor-rede.pt"
saida = Path(sys.argv[2]) if len(sys.argv) > 2 else RAIZ / "casos-rede.json"
N = int(sys.argv[3]) if len(sys.argv) > 3 else 400

ck = torch.load(alvo, map_location="cpu", weights_only=False)
rede = Politica(ck["tam_obs"], ck["n_acoes"], ck.get("oculta", 256))
rede.load_state_dict(ck["rede"])
rede.eval()

arena = Arena(save="PKM Radical Red [PT-BR] Golpes em Português.sav", chefe="Surge",
              n_envs=16, dificuldade=1.0, semente=31337, time="comoEsta", quieto=True)
lote = arena.resetar()
casos = []
while len(casos) < N:
    obs = torch.from_numpy(lote["obs"].copy())
    mask = torch.from_numpy(lote["mask"].copy()).bool()
    with torch.no_grad():
        logits, v = rede(obs, mask)
    acts = logits.argmax(-1)
    for k in range(obs.shape[0]):
        if len(casos) >= N:
            break
        casos.append({
            "obs": [float(x) for x in obs[k]],
            "mask": [int(x) for x in mask[k]],
            "logits": [float(x) for x in logits[k]],
            "valor": float(v[k]),
            "acao": int(acts[k]),
        })
    lote = arena.passo(acts.numpy().astype(np.uint8))

import hashlib  # noqa: E402

saida.write_text(json.dumps({
    "origem": str(alvo),
    "sha1": hashlib.sha1(alvo.read_bytes()).hexdigest(),
    "mtime": alvo.stat().st_mtime,
    "casos": casos,
}, separators=(",", ":")), encoding="utf-8")
print(f"{len(casos)} casos de {alvo.parent.name}/{alvo.name} -> {saida.name}")

par = saida.with_suffix(".rede.json")
sub = subprocess.run([sys.executable, str(Path(__file__).with_name("exportar-rede.py")),
                      str(alvo), str(par)], capture_output=True, text=True)
if sub.returncode == 0:
    print(f"rede do mesmo .pt -> {par.name}")
    print(f"confira com:  node js/rede.test.js {par.name} {saida.name}")
else:
    print(f"não exportei a rede do par: {sub.stderr.strip()[:120]}")
