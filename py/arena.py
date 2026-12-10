"""arena.py — cliente do servidor de ambientes em Node.

Fala o enquadramento [u8 tipo][u32 tamanho][payload] com o js/server.js:
tipo 1 = JSON, tipo 2 = lote binário. Um `passo()` atravessa a fronteira uma
vez e move os 64 ambientes juntos.

O lote vem em arrays contíguos e separados (obs, mask, rew, done, cod, ep, sem),
então cada campo é um np.frombuffer de uma fatia — sem laço de desempacotamento.
"""
from __future__ import annotations

import json
import os
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np

# O console do Windows abre em cp1252 e os logs do motor têm "→", "·" e acentos.
# Sem isto um print de replay derruba o treino inteiro com UnicodeEncodeError.
for _fluxo in (sys.stdout, sys.stderr):
    try:
        _fluxo.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

RAIZ = Path(__file__).resolve().parent.parent
SERVIDOR = RAIZ / "js" / "server.js"

CODIGO_RES = {0: "andando", 1: "vitoria", 2: "derrota", 3: "empate"}


class Arena:
    """N batalhas de Pokémon em paralelo, com interface de ambiente vetorizado."""

    def __init__(self, save: str, chefe: str, n_envs: int = 64, dificuldade: float = 1.0,
                 pocoes=10, pesos: dict | None = None, semente: int = 1,
                 time: str = "comoEsta", equipe: list | None = None, quieto: bool = False,
                 variante: int = 0, equipes: list | None = None, com_tms: bool = False,
                 recompensa: str = "continua", painel: int | None = None,
                 envs_por_rede: int = 1, nivel: int | None = None):
        self.n_envs = n_envs
        self.proc = subprocess.Popen(
            ["node", str(SERVIDOR)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=(subprocess.DEVNULL if quieto else None),
            cwd=str(RAIZ),
        )
        resp = self._pedir({
            "cmd": "init", "save": save, "chefe": chefe, "nEnvs": n_envs,
            "dificuldade": dificuldade, "pocoes": pocoes, "pesos": pesos,
            "semente": semente, "time": time, "equipe": equipe,
            "variante": variante, "equipes": equipes, "comTMs": com_tms,
            "recompensa": recompensa,
            # `painel` sobe um servidor HTTP no processo do Node. O freio (pausa e
            # velocidade) mora lá porque este lado fica BLOQUEADO lendo a resposta
            # de cada passo: atrasar a resposta desacelera o treino sem uma linha
            # de mudança aqui.
            "painel": painel, "envsPorRede": envs_por_rede,
            "nivel": nivel,
        })
        if resp.get("erro"):
            raise RuntimeError(resp["erro"])
        self.tam_obs = resp["tamObs"]
        self.n_acoes = resp["nAcoes"]
        self.info = resp
        self.dificuldade = dificuldade

    # ---------------- enquadramento ----------------

    def _enviar(self, tipo: int, corpo: bytes) -> None:
        self.proc.stdin.write(struct.pack("<BI", tipo, len(corpo)) + corpo)
        self.proc.stdin.flush()

    def _ler(self):
        cab = self._ler_exato(5)
        tipo, tam = struct.unpack("<BI", cab)
        return tipo, self._ler_exato(tam)

    def _ler_exato(self, n: int) -> bytes:
        buf = bytearray()
        while len(buf) < n:
            pedaco = self.proc.stdout.read(n - len(buf))
            if not pedaco:
                raise RuntimeError("servidor de ambientes fechou o canal")
            buf += pedaco
        return bytes(buf)

    def _pedir(self, msg: dict) -> dict:
        self._enviar(1, json.dumps(msg).encode("utf-8"))
        tipo, corpo = self._ler()
        if tipo != 1:
            raise RuntimeError(f"esperava JSON, veio tipo {tipo}")
        return json.loads(corpo.decode("utf-8"))

    # ---------------- lote ----------------

    def _desempacotar(self, corpo: bytes) -> dict:
        n, T, A = self.n_envs, self.tam_obs, self.n_acoes
        o = 0
        def fatia(nbytes):
            nonlocal o
            r = corpo[o:o + nbytes]
            o += nbytes
            return r
        obs = np.frombuffer(fatia(n * T * 4), dtype=np.float32).reshape(n, T)
        mask = np.frombuffer(fatia(n * A), dtype=np.uint8).reshape(n, A)
        rew = np.frombuffer(fatia(n * 4), dtype=np.float32)
        done = np.frombuffer(fatia(n), dtype=np.uint8)
        cod = np.frombuffer(fatia(n), dtype=np.uint8)
        ep = np.frombuffer(fatia(n * 4 * 4), dtype=np.float32).reshape(n, 4)
        sem = np.frombuffer(fatia(n * 4), dtype=np.uint32)
        sem_fim = np.frombuffer(fatia(n * 4), dtype=np.uint32)
        return {"obs": obs, "mask": mask, "rew": rew, "done": done,
                "cod": cod, "ep": ep, "sem": sem, "semFim": sem_fim}

    def resetar(self) -> dict:
        self._enviar(1, json.dumps({"cmd": "reset"}).encode("utf-8"))
        tipo, corpo = self._ler()
        assert tipo == 2
        return self._desempacotar(corpo)

    def passo(self, acoes: np.ndarray) -> dict:
        """acoes: inteiros, um por ambiente. Auto-reset quando um episódio fecha."""
        self._enviar(2, np.asarray(acoes, dtype=np.uint8).tobytes())
        tipo, corpo = self._ler()
        assert tipo == 2
        return self._desempacotar(corpo)

    def painel(self, meta: dict) -> None:
        """Manda o placar e quem é a melhor rede para o painel ao vivo.

        Chamado uma vez por avaliação, não por passo: o servidor não tem como
        saber qual rede controla qual fatia de ambientes nem quanto cada uma
        venceu — isso só existe aqui.
        """
        try:
            self._pedir({"cmd": "painel", "meta": meta})
        except Exception:
            pass          # painel é acessório; nunca derruba o treino

    def mudar_dificuldade(self, valor: float) -> dict:
        self.dificuldade = valor
        self._enviar(1, json.dumps({"cmd": "dificuldade", "valor": valor}).encode("utf-8"))
        tipo, corpo = self._ler()
        assert tipo == 2
        return self._desempacotar(corpo)

    def builds(self, n: int, semente: int = 1, gulosos: int = 0) -> list:
        """n builds sorteados do pool (Pokémon possuídos + golpes de nível).

        O build é opaco aqui de propósito: gerar e mutar vive no JS, que é onde
        está o pool. Python guarda, compara e devolve."""
        r = self._pedir({"cmd": "builds", "n": n, "semente": semente, "gulosos": gulosos})
        if r.get("erro"):
            raise RuntimeError(r["erro"])
        return r["builds"]

    def mutar(self, build, forca: int = 1, semente: int = 1, envs=None) -> dict:
        """`envs` = os ambientes do indivíduo DONO deste build.

        O servidor soma o dano que cada slot causou neles e troca com mais
        chance quem menos contribuiu. Sem isso a escolha é uniforme e um
        Pokémon que não faz nada fica de carona num build vencedor por
        gerações — medido num build de 67%: Quagsire com 0% do dano, 0
        nocautes e morte em 100% das batalhas.
        """
        r = self._pedir({"cmd": "mutar", "build": build, "forca": forca,
                         "semente": semente, "envs": list(envs or [])})
        if r.get("erro"):
            raise RuntimeError(r["erro"])
        return r

    def trocar_equipes(self, equipes: list) -> dict:
        """Troca os builds em voo (seleção/mutação da população)."""
        self._enviar(1, json.dumps({"cmd": "equipes", "equipes": equipes}).encode("utf-8"))
        tipo, corpo = self._ler()
        assert tipo == 2
        return self._desempacotar(corpo)

    def replay(self, semente: int, acoes, dificuldade=None, env=None) -> dict:
        """Reconstrói UMA batalha com a mesma semente e as mesmas ações, agora com
        log. É o que torna cada "passou" auditável — o número sozinho não dá para
        desconfiar, a linha de jogo dá."""
        return self._pedir({
            "cmd": "replay",
            "semente": int(semente),
            "acoes": [int(a) for a in acoes],
            "dificuldade": dificuldade, "env": env,
        })

    def fechar(self) -> None:
        try:
            self._enviar(1, json.dumps({"cmd": "fim"}).encode("utf-8"))
        except Exception:
            pass
        try:
            self.proc.wait(timeout=5)
        except Exception:
            self.proc.kill()
