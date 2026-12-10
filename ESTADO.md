# Estado do projeto — leia antes de mexer

> **Para a próxima sessão do Claude:** este arquivo é o ponto de retomada. Leia-o
> inteiro antes de começar. Ao terminar qualquer trabalho aqui, **atualize
> "Passo atual" e "Próximo passo"** — é a única forma de a sessão seguinte não
> repetir o que já foi feito nem refazer um caminho que já se provou errado.
>
> Última atualização: **10/12/2026**

---

## O que é

Simulador das batalhas de chefe do **Pokémon Radical Red** com redes neurais
que aprendem a passar delas. Lê o `.sav` da run, recria **só a luta** (sem
overworld), e treina por reforço. No fim dá para assistir ao replay e aplicar o
resultado no save.

O dono do projeto joga runs **monotype hardcore com randomizer scaled**. O
objetivo prático é: dado um chefe, descobrir qual time e quais golpes passam.

## Regras que não mudam

1. **Nada em `monotype-app/motor/` ou em `dados/rr-core.json` é modificado.** Um
   APK em produção depende daqueles arquivos. Toda correção vive na camada
   `rl-arena`, atrás de uma flag, e é declarada no `equiv.test.js` como
   divergência proposital.
2. **O repositório é público.** ROM (`*.gba`) e save (`*.sav`) estão no
   `.gitignore` e não sobem.
3. **Não usar Artifact** para entregar nada deste projeto. Ele perdeu
   publicações antes; quer tudo local.
4. **Nunca sobrescrever o save da run.** O editor grava em arquivo novo, sempre.

## Rodar

```bash
# dependências externas (não sobem no repo)
RR_MOTOR=/caminho/monotype-app/motor
RR_DADOS=/caminho/monotype-app/dados
RR_SAVE=/caminho/para/o.sav        # o padrão aponta para ../../mgba/

node js/ler-save.js                      # o que o leitor extrai do save
node js/equiv.test.js                    # GUARDA: o ambiente == o motor, turno a turno
.venv/Scripts/python.exe py/treinar.py --chefe Surge --time comoEsta --passos 0
.venv/Scripts/python.exe py/populacao.py --chefe Surge --redes 12 --painel 8731
```

Painel ao vivo em `http://localhost:8731` (sprites, replay das vitórias, build).

---

## Passo atual

**A IA da ROM executa no simulador e reproduz 87,5% das notas reais.**

`rom/despejar-ram.lua` fotografa EWRAM no instante em que `aiState` vira 2.
`rom/ia_foto.py` roda uma foto, `rom/ia_lote.py` roda todas e soma.

Resultado em 20 fotos (Erika, Bugsy e um NPC — nove Pokémon diferentes):

```
=== 70/80 notas idênticas (87,5%) ===
  Delcatty / Kleavor / Araquanid / Cryogonal   100%
  Scizor 91,7% · Vikavolt 83,3% · Scyther 83,3%
  Linoone 75% · Ogerpon-Cornerstone 66,7%
```

Para comparar: o port em JS acerta **57,2%** com teto de 82,5%. Isto **passa do
teto** porque não é comparação estatística — é o código da ROM rodando.

## Próximo passo

**Explicar as 10 divergências.** Elas têm padrão: a execução sai sempre MAIS
BAIXA, e sempre nos bônus de `+2` e `+9` — "esse golpe mata" e "esse é o maior
dano".

```
Ogerpon  Power Whip    ROM 109  execução 100
Ogerpon  Ivy Cudgel    ROM 109  execução 100
Vikavolt Volt Switch   ROM  76  execução  91
Scizor   Rock Smash    ROM 102  execução 100
Scyther  Aerial Ace    ROM 102/109  execução 100
Linoone  Odor Sleuth   ROM  91  execução  90
```

### Hipótese já TESTADA e REFUTADA

"Os bônus dependem da ordem da passagem original, então fotografar antes de
pontuar (`aiState == 0`) reproduziria melhor."

**Falso.** Medido com 11 fotos novas: caiu de **87,5% para 54,5%**. No estado 0
o jogo ainda não montou o que a IA usa, e a foto sai pobre. O coletor voltou a
fotografar em `aiState == 2`. As fotos do experimento ficaram em `ram/estado0/`.

### O que ainda não foi testado

1. **O bônus pode depender de `gBattlerAttacker`/`gBattlerTarget`** — endereços
   que o projeto ainda não localizou com certeza. `0x02023D6B` funciona em
   `aiState == 2` mas vem 0 em `aiState == 0`, então pode não ser esse.
2. **A ordem dos golpes.** O código roda os quatro na ordem 0..3; a ROM pode
   pontuar noutra ordem, e um bônus comparativo depende de quem veio antes.
3. **O erro isolado** `deref nulo em 0x0000000C (pc 0x09079754)` no U-turn do
   Ogerpon: é um ponteiro que o resolvedor não alcança dentro da foto.

### Depois disso

Gerar notas exatas em lote e **recalibrar o `ia-calibrada.js`** contra elas.
Rodar o interpretador dentro do treino é inviável (milhões de decisões a ~10
mil instruções cada), mas gerar alguns milhares de exemplos exatos e ajustar as
regras do port é — e vale para os 171 chefes.

---

## Engenharia reversa — o que já está provado

ROM: `rom.gba`, md5 `b9bb2b2b121609a0e81d12efc3fceaca`.

### Endereços confirmados

| o quê | onde | como foi achado |
|---|---|---|
| `gBattleMons` | `0x02023BE4`, stride `0x58` | do `SemiSmart`: `movs r0,#0x58; muls` |
| `gBattleTypeFlags` | `0x02022B4C` | referenciado 9× pela IA |
| `gActiveBattler` | `0x02023BCC` | lido como u8 e multiplicado por `0x58` |
| **atacante** | `0x02023D6B` | é o 1º argumento dos scripts, lido do chamador |
| `gCurrentMove` | `0x02023D4A` | 1º `ldr` de `BattleAI_ChooseMoveOrAction` |
| `gBattleResources` | `0x02023FF4` | ponteiro; `+0x14` = struct da IA |
| `sBattleAIScriptTable` | `0x091491E0` | `[0,1,2]` preenchidos, `[3..7]` zerados |
| `AIScript_Negatives` | `0x090C904C` | da tabela |
| `AIScript_SemiSmart` | `0x090D6998` | da tabela |
| `AIScript_Positives` | `0x090D10D4` | da tabela |
| chamador dos scripts | `0x090C6F8C` | **única** referência à tabela na ROM |
| `gBattleMoves` | `0x091521D0`, stride 12 | `effect` em +0, poder +1, tipo +2, acc +3 |
| `gBaseStats` | `0x097B9908`, stride 28 | assinatura dos 6 stats base; **3 cópias idênticas** |
| taxa de crescimento | `gBaseStats +19` | validada contra nível+exp da party: 6/6 |
| ability1 / ability2 | `gBaseStats +22` / `+23` | ver "habilidade" abaixo |
| **habilidade oculta** | `gBaseStats +26` | 181/181 espécies conferem |
| `gExperienceTables` | `0x08253AE4` | exp de nível 100 de cada taxa, espaçamento 404 |
| `CalcFinalAIMoveDamage` | `0x090DE740` | 5 args, o 5º em `[sp,#0x30]`; `cmp #89`/`#144` |
| leitura de habilidade | `0x090757D0` | lê `gBattleMons[banco] +0x20` |

### Struct de pensamento da IA (`gBattleResources +0x14`)

```
+0x00 u8  aiState        (2 = terminou)
+0x01 u8  movesetIndex
+0x02 u16 moveConsidered
+0x04 s8  score[4]
+0x0C u32 aiFlags        (0x7 em todo chefe)
```

### Convenção dos scripts da IA — lida do chamador

```
ldrh  r2, [r1, #2]        ; moveConsidered    -> arg 3 = golpe
ldrsb r3, [r0, #4]        ; score[índice]     -> arg 4 = nota, COM SINAL
ldrb  r0, [0x02023D6B]    ;                   -> arg 1 = ATACANTE
str   r6, [sp]            ;                   -> arg 5 (pilha, AAPCS)
bl    __call_via_r5       ; o script, vindo da tabela
strb  r0, [aiStruct+4+i]  ; O RETORNO EM r0 É A NOTA NOVA
```

`0x090C9046` é um *veneer* `bx r5`, não uma segunda entrada da função.

### Formato do save (Radical Red / CFRU)

- Setor `0x1000`, id em `+0xFF4`, assinatura `0x08012025` em `+0xFF8`, contador
  em `+0xFFC`. Dois slots; vale o de contador maior.
- Setor 0 = SaveBlock2 (nome, TID em `+0x0A`, modos em `0xF2B`/`0xF2C`).
- Setores 1..4 = SaveBlock1: party em `+0x038`, passo 100.
- Setores 5..13 = PC: início `+0x004`, passo **58** (o CFRU comprimiu de 80) e
  **sem criptografia**. Por isso o PKHeX de prateleira lê as caixas errado.
- **Checksum**: soma de u32 sobre os primeiros N bytes, `(s & 0xFFFF) + (s >> 16)`,
  em `+0xFF6`. **N varia por setor** e a documentação de FireRed não vale aqui —
  22 dos 28 fecham com `0xFF4` e 6 não. O editor DERIVA N do próprio save antes
  de escrever, e para se não conseguir.
- O mGBA grava um **rodapé de 16 bytes** (131.088 em vez de 131.072).

### Habilidade — como o jogo escolhe

O bit 31 da palavra de IVs (`altAbility` da gen 3) significa **"a outra
habilidade"**: ability2 quando a espécie tem, e a **oculta** quando não tem.
Descoberto comparando dois saves antes e depois do item do jogo.

**Não é o PID.** Forçar o bit 0 do PID não mudou nada no jogo.

Ambiguidade conhecida: espécie com ability2 **e** oculta não se distingue com um
bit só. Quando aparecer uma, `js/diff-save.js` resolve.

### Seis divergências propositais em relação ao `batalha.js`

Cada uma é correção medida, ligada por padrão, desligável por flag. O
`equiv.test.js` desliga todas e exige log idêntico.

| flag | o que corrige |
|---|---|
| `trocaForcada` | U-turn / Volt Switch / Flip Turn não trocavam |
| `recuoFaltante` | 4 golpes com recuo sem recuo (Chloroblast entre eles) |
| `iaCalibrada` | a IA do motor decide por outra regra |
| `mega` | o motor não tem Mega Evolução; 94 Pokémon de chefe usam |
| `terreno` | golpes com regra própria de terreno |
| `freezeDry` | Freeze-Dry conta **2×** contra Water, não 0,5× |

---

## Números medidos

| o quê | valor | contra o quê |
|---|---|---|
| ambiente == motor | **60/60** logs idênticos | `equiv.test.js` |
| rede em JS == PyTorch | **400/400** ações | `rede.test.js` |
| ponte de estado | **1917/1917** decisões | `conselho.test.js` |
| protocolo de arquivo | **1440/1440** decisões | `ponte.test.js` |
| time do chefe == jogo | **30/30** campos (3 Pokémon) | diário da ponte |
| struct de golpe == dado | **8 campos × 1003 golpes** | `ia_rom.py` |
| **IA: acerto de golpe** | **57,2%**, teto **82,5%** | 6413 decisões reais |
| IA sem calibrar | 34,9% | idem |
| editor de save | 28/28 checksums | `escrever-save.js` |

### O que a fidelidade da IA custa

A **mesma** rede treinada, contra variantes da IA do chefe:

| IA | vitória |
|---|---|
| dano máximo | 97,0% |
| calibrada (a do treino) | 88,5% |
| port do motor | 71,0% |
| sorteio | 46,0% |

**Não conclua que "IA mais fraca ⇒ número otimista".** A relação não é
monotônica: a rede aprende o padrão de quem a treinou, e uma IA que sorteia
derruba a taxa. Trocar a IA move a resposta em 51 pontos — por isso a fidelidade
importa, e por isso o passo atual é executá-la da ROM.

---

## Armadilhas já pagas — não repetir

1. **Alocar bloco zerado às cegas cala o erro.** O `Cenario.resolver` conserta
   ponteiro nulo sozinho, mas um global que existe e está zerado não gera erro:
   a função lê 0 e devolve resultado errado sem reclamar.
2. **Replicar lógica diverge.** Copiar o laço de pontuação da IA deu 62,8%
   comparando a IA com ELA MESMA. Chamar a função de verdade resolveu.
3. **Métrica estocástica tem teto.** Comparar uma política que sorteia com ela
   mesma nunca dá 100%: dá a soma dos p². Sempre mostrar o teto ao lado.
4. **Cada rede só sabe jogar o time dela.** Medido: 88% com a party, 0% com
   outro build, e vice-versa. Rodar rede e time trocados **zera**, não degrada.
5. **Salvar só a melhor rede perde o resto.** Um treino de 20 milhões de passos
   com 16 redes voltou com os pesos de uma. Hoje `populacao.pt` guarda todas e
   `--retomar` continua de onde parou.
6. **Confirmar que o patch GRAVOU.** Um script de edição abortou numa asserção
   antes de tocar no Lua e eu conferi a linha errada — o automático continuou
   ligado e o jogo jogou sozinho.
7. **Ler o save certo.** Uma cópia velha dentro do projeto custou uma tarde de
   medições sobre um time que não existia mais.
8. **Zerado não é ausente.** Tirei o IWRAM do despejo porque ZERÁ-LO não
   mudava o resultado. Mas a pilha do interpretador fica em `0x03007F00`: sem a
   região MAPEADA, o `push` escreve no vazio e o PC salta para um endereço
   impossível. As 20 fotos novas falharam todas com "limite de instruções em
   0x001E83" enquanto as duas antigas passavam.
9. **A party da run tem Pokémon com habilidade trocada pelo item.** Sempre ler
   do save, nunca do `habPadrao` do motor (que devolve a **oculta**).

---

## Abertos

- **`ShouldSwitch`**: a ordem das 14 checagens não foi localizada (provavelmente
  embutida). Os pesos conferem com o CFRU de origem; só a ordem é inferida. Por
  isso a medida de fidelidade cobre **escolha de golpe**, não troca.
- **Crítico**: a tabela de gen 3 (`{16,8,4,3,2}`) tem **zero** ocorrências na
  ROM. 1/24 e ×1,5 seguem como suposição. `rom/registrar-dano.lua` +
  `js/conferir-dano-real.js` medem isso a partir de batalha real — falta coletar.
- **Desvio de ~2,1×** motor-vs-ROM nos golpes Grass do Electrode-Hisui, sem
  causa encontrada. Stats, habilidade e efetividade descartados.
- **Golpes do Pokémon na caixa**: os 6 bytes em `+38..+43` não decodificam.
- **Automação de botões** no mGBA: desligada. Navega menu às cegas e falhou duas
  vezes. `rede_auto(true)` religa.

## Mapa dos arquivos

```
js/env.js           O AMBIENTE: laço de turno como gerador, obs, máscara, recompensa
js/equiv.test.js    GUARDA: prova que env.js joga a mesma luta que batalha.js
js/ia-calibrada.js  IA do chefe calibrada contra a ROM
js/pool.js          o que cada rede pode escolher (Pokémon possuídos + golpes de nível)
js/rede.js          a política treinada rodando sem PyTorch
js/conselho.js      estado cru -> observação do treino -> decisão
js/servidor-mgba.js ponte com o emulador (arquivo, uma troca por turno)
js/escrever-save.js aplica no .sav o que o simulador escolheu
js/diff-save.js     acha onde o jogo guarda algo, comparando dois saves
js/quem-trabalha.js quanto cada Pokémon do build realmente faz
js/quanto-importa.js quanto a vitória depende da IA estar certa
py/treinar.py       PPO com máscara, currículo e avaliação limpa
py/populacao.py     N redes, cada uma com time próprio, com seleção e mutação guiada
rom/thumb.py        interpretador ARMv4T com rastreio de procedência
rom/ia_exata.py     RODA os scripts da IA da ROM          <- passo atual
rom/ia_oraculo.py   valida contra as notas capturadas     <- o teste que decide
rom/*.lua           scripts de mGBA (coletor e conselho)
replay/painel.html  painel ao vivo
```
