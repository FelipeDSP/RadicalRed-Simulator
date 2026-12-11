# Instalar em outra máquina (ex.: o PC de casa)

Este repositório é público e **não contém** a ROM, os saves nem o `monotype-app`
(projeto separado do dono, do qual o motor de batalha e os dados vêm). Eles
viajam fora do git, no pacote `levar-para-casa/` que a sessão de 11/12 montou
(pen drive / nuvem pessoal). Sem eles nada roda.

## Layout esperado (os caminhos relativos do código dependem disto)

```
<pasta>/
  rom.gba                                   <- ROM do Radical Red (a MESMA do mGBA; rom/*.py leem ../rom.gba)
  monotype-app/                             <- motor/ e dados/ (rr-core.json, rr-chefes.json...)
  mgba/
    PKM Radical Red [PT-BR] Golpes em Português.sav        <- o save da RUN (nunca sobrescrever)
    PKM Radical Red [PT-BR] Golpes em Português.erika2.sav <- save de TESTE com o time da rede 4
    rr.gba  rr.ss1  rr.ss2  rr.ss3          <- cópia da ROM e os save states (ss2 = porta da Erika)
  rl-arena/                                 <- este repositório (git clone)
```

Se a pasta for outra, `RR_MOTOR`, `RR_DADOS` e `RR_SAVE` sobrescrevem os
caminhos (ver `js/dados.js`).

## Passos

1. **Node** (v20+; usado v24) — nenhum pacote npm, só a biblioteca padrão.
2. **Python** (usado 3.14.3) com venv em `rl-arena/.venv`:
   `python -m venv .venv && .venv/Scripts/pip install torch numpy capstone`
   (versões em uso: torch 2.15.0+cpu, numpy 2.5.5; `capstone` só para `rom/desmontar.py`).
   O `.venv` não viaja (caminhos absolutos) — recriar.
3. **mGBA 0.10.5** (https://mgba.io, zip Windows portátil; o pacote tem uma cópia).
   Abrir `mgba/rr.gba`. Ferramentas › Scripting... é o console Lua. Os menus
   estão em português. Para colar no console: `rom/carregar-script-mgba.ps1`
   automatiza, mas também dá para digitar `dofile("C:/.../rl-arena/rom/rede-joga.lua")`.
   **Os scripts Lua têm caminhos absolutos** (`C:/Users/estud/Desktop/teste/...`):
   se a pasta for outra, `grep -n "C:/Users" rom/*.lua` e trocar.
4. Conferir que tudo fecha, nesta ordem:
   ```bash
   cd rl-arena
   node js/ler-save.js                 # lê o save da run (party, mochila)
   node js/equiv.test.js               # 60/60
   node js/correcoes.test.js           # 44/44
   node js/conselho.test.js            # 680/680
   node js/ponte.test.js               # 547/547
   node js/rede.test.js                # 300/300 (precisa de casos-rede*.json; se faltar: .venv/Scripts/python py/gerar-casos.py)
   .venv/Scripts/python rom/troca_foto.py ram/foto-038.txt   # a ROM via interpretador (precisa de ram/ do pacote)
   ```
5. **Retomar o treino** (o checkpoint vem no pacote, em `corridas/`):
   ```bash
   .venv/Scripts/python -u py/populacao.py --chefe Erika --nivel 44 --com-tms --redes 12 \
     --envs-por-rede 8 --envs-aval 4 --avaliar-cada 20 --avaliar-n 60 --recompensa continua \
     --semente 4247 --passos 0 --painel 8732 --retomar corridas/pop-erika-1797019309
   ```
   Painel em `http://localhost:8732`. `node ver-melhor.js` resume as corridas.
6. **Teste real** (o número que conta):
   ```bash
   .venv/Scripts/python py/exportar-individuo.py corridas/<corrida> melhor rede-erika-atual.json time-erika-atual.json
   node js/escrever-save.js time-erika-atual.json "../mgba/PKM Radical Red [PT-BR] Golpes em Português.erika2.sav" \
        "../mgba/PKM Radical Red [PT-BR] Golpes em Português.sav" --time     # grava em arquivo NOVO
   RR_AMOSTRAR=1 node js/servidor-mgba.js Erika rede-erika-atual.json time-erika-atual.json
   ```
   No mGBA: carregar o `.erika2.sav` (Arquivo › Carregar save / trocar o .sav
   ao lado da ROM), entrar na batalha da Erika, salvar um save state no slot 2
   no início dela, e no console Lua:
   `dofile("C:/.../rl-arena/rom/rede-joga.lua")` e `rede_laco(2)`.
   Resultados em `ponte/laco-erika.txt`; estado de cada decisão em
   `ponte/diario.jsonl`; autópsia: `node js/replay-real.js <seq ini> <seq fim> time-erika-atual.json`.

## Regras que não mudam (repetidas de propósito)

- Nada em `monotype-app/motor/` ou `dados/rr-core.json` é modificado — um APK depende deles.
- ROM e save nunca entram no git. O editor de save grava em arquivo novo.
- Depois de mexer no motor/ambiente: `node js/equiv.test.js`.
- O `ESTADO.md` é a memória entre sessões: começar por ele ("ONDE PARAMOS") e atualizá-lo ao terminar.
