# A IA de chefe do Radical Red, lida da ROM

Verificação estática do `ia.js` contra `rom.gba`
(md5 `b9bb2b2b121609a0e81d12efc3fceaca`, 32 MB, FireRed BPRE), 09/12/2026.

Motivo: a análise de sensibilidade (`js/sensibilidade.js`) mostrou que **a resposta
inteira do simulador depende de uma única propriedade da IA** — se ela prefere o
golpe de maior dano ou se sorteia entre os viáveis. Contra o Brock, com o time mono
Water nv16: IA que sorteia → 25,6% de vitória; IA que sempre escolhe o maior dano →
**0,0%** (o Lileep sozinho varre o time com Mega Drain, que é Grama contra seis
Water e drena HP). Não era aceitável deixar isso no ar.

A validação ao vivo por GDB no mGBA está quebrada no Windows (`Couldn't open
socket`, 0.10.5). Este documento é a alternativa: diff estático contra o binário.

## Ferramentas

```bash
python rom/desmontar.py tabela              # a tabela de scripts da IA
python rom/desmontar.py func 0x090D6998 30  # desmonta a partir de um endereço
python rom/desmontar.py refs 0x0823EAC8     # acha referências a um literal
python rom/ia_rom.py                        # quais efeitos a IA trata
```

Desmontar **a partir de um endereço conhecido**, nunca varrendo: há dado entre
código nesta ROM e varredura linear dessincroniza produzindo lixo convincente.

## Âncoras encontradas

| símbolo | endereço | como foi achado |
|---|---|---|
| `sBattleAIScriptTable` | `0x091491E0` | assinatura `[0,1,2]` e `[29,30,31]` ponteiros Thumb, `[3..28]` zerados — **match único na ROM** |
| `AIScript_Negatives` | `0x090C904C` | entrada `[0]` da tabela |
| `AIScript_SemiSmart` | `0x090D6998` | entrada `[1]` |
| `AIScript_Positives` | `0x090D10D4` | entrada `[2]` |
| `gBattleMoves` | `0x091521D0` | literal em `0x090D6A2C`, stride **12**, `effect` em `+0` |
| `gTrainers` | `0x0823EAC8` | já conhecido; stride `0x28`, `aiFlags` em `+0x1C` |
| tabela Hardcore | `~0x0912C9C0` | pelo ponteiro do time do Brock (`0x09133E64`), stride **60** |

## A cadeia verificada

### 1. Chefes usam `aiFlags = 0x7`

`gTrainers[414].aiFlags = 0x7` (Brock), e o mesmo para 415 Misty, 416 Surge,
417 Erika, 418 Koga, 419 Blaine, 420 Sabrina, 74 Clair.

A struct Hardcore de 60 bytes **não carrega aiFlags própria** — perfilando os 15
campos u32 das 122 entradas, nenhum campo em nenhuma entrada contém 1 ou 7:

```
+00 ponteiro constante 0x090F82A8 (as 122)   +20 tamanho do time (6×59, 5×27, 3×19…)
+04 ponteiro do time (120 distintos)         +30 14, ou 0x0100000E em 19 entradas
+08..+1C sempre 0                            +38 id do treinador (122 distintos)
+24..+2C sempre 0                            +34 sempre 0
```

`+0x38` é o índice em `gTrainers`, de onde as flags vêm. Dos 137 chefes do índice:
**78 com `0x7`, 58 com `0x1`**, nenhum com bits estendidos. Extraído para
`rom/ai-flags.json` e ligado no `env.js`.

### 2. `AIScript_SemiSmart` é inerte para chefe — provado

```
090D6998  push {r4,r5,r6,r7,lr}
090D699A  movs r6, r3            ; r6 = originalViability
090D699C  ldr  r3, =0x02023FF4   ; struct da IA
090D699E  ldr  r3, [r3]
090D69A0  ldr  r3, [r3,#0x14]
090D69A2  ldr  r3, [r3,#0xc]     ; r3 = aiFlags
090D69AC  lsls r3, r3, #0x1d     ; bit 2 (CHECK_GOOD_MOVE) vai para o sinal
090D69AE  bmi  0x090D6A20        ; se ligado, salta
...
090D6A20  movs r0, r6            ; devolve a nota INTACTA
090D6A22  add  sp, #0x1c
090D6A24  pop  {r4,r5,r6,r7,pc}
```

`if (aiFlags & 0x4) return originalViability;`. Como todo líder tem `0x7`, um dos
três scripts está eliminado. Isso estava anotado antes como leitura do fonte do
CFRU **público**; agora está provado no binário do Radical Red.

Consequência prática que estava sendo modelada errado: para os **58 chefes com
`0x1`** o SemiSmart **roda**. O arena fixava `0x7` para todos. Corrigido.

### 3. `AIScript_Positives` não dá bônus a golpe de dano — provado

Despacho do `switch`:

```
090D11DA  cmp r4, #0xf2      ; efeito > 242?
090D11DC  bls 0x090D11E2
090D11DE  bl  0x090D5478     ; fora de faixa → default
```

Tabela de offsets u32 em **`0x090D11E8`**, 243 casos. O `default` é identificado
sem ambiguidade: `0x090D11E8 + 0x4290 = 0x090D5478`, o mesmo destino do "fora de
faixa".

- **89 dos 243 efeitos (37%) caem no default**, ou seja, não têm código.
- **`EFFECT_HIT` (efeito 0 — o golpe de dano puro, a maioria absoluta) cai no
  default.** Nenhum bônus.

Confirma na ROM o que no fonte do CFRU aparece como `// to do` vazio.

### 4. `AIScript_Negatives` trata dano, mas só para punir inútil

Tabela em `0x090C9A90`, 254 casos, default em `0x090CB2D2`, 99 no default (39%).
`EFFECT_HIT` **tem** código próprio, em `0x090CA2C8`:

```
090CA2C8  movs r2, r6
090CA2CE  bl   0x090838A4    ; cálculo de efetividade
090CA2D2  movs r3, #0x29
090CA2D4  tst  r0, r3
090CA2D6  bne  0x090CA2DC    ; se algum desses bits, segue
090CA2D8  bl   0x090CDBB0    ; senão, caminho de punição
```

`0x090CDBB0` não é função (não tem prólogo) — é bloco de continuação do próprio
Negatives, que faz mais duas checagens (`0x09076408`, `0x09075B98`, prováveis
imunidade por habilidade) e converge de volta em `0x090CA2DC`.

## Veredito

Para um chefe com `0x7`: **nada eleva a nota de um golpe de dano** (Positives não
trata `EFFECT_HIT`), **SemiSmart não faz nada**, e Negatives só rebaixa golpe que
não produz efeito. Notas nascem todas em 100, logo empatam, e empate é sorteio.

**É exatamente o modelo que o `ia.js` implementa.** A variante catastrófica da
análise de sensibilidade — IA que sempre escolhe o maior dano, que levava o time a
0% — está **descartada pelo binário**.

Evidência independente que concorda: ele venceu o Brock nessa run. Com uma IA que
priorizasse super efetivo, o Lileep com Mega Drain varreria o time mono Water toda
vez, e aquela vitória seria impossível.

## 5. A troca de Pokémon: pesos verificados, decisão não

A troca tem duas metades independentes, e elas tiveram sortes diferentes.

### `CalcMostSuitableMonToSwitchInto` — PARA QUEM trocar: verificado

Identificado por impressão digital numérica. O `ai_switching.h` traz pesos com
valores improváveis de coincidir (o comentário no fonte diz *"painstakingly
calculated using Python — DON'T MODIFY"*), e eles aparecem todos numa janela só da
ROM, em `0x090D74xx`–`0x090D7Axx`:

| constante do CFRU | valor | na ROM |
|---|---|---|
| `SWITCHING_INCREASE_KO_FOE` | 31 | `adds r3,#0x1f` em `0x090D74FE` |
| `SWITCHING_INCREASE_RESIST_ALL_MOVES` | 17 | `adds r3,#0x11` em `0x090D7AB6` |
| `SWITCHING_INCREASE_REVENGE_KILL` | 8 | `adds #8` em `0x090D7526` |
| `SWITCHING_INCREASE_OUTSPEEDS` | 14 | `adds r3,#0xe` em `0x090D74D4` |
| `SWITCHING_DECREASE_FAINTS_FROM_FOE` | 39 | `subs r3,#0x27` em `0x090D7A4C` |
| `..._FAINTS_FROM_FOE_BUT_OUTSPEEDS` | 15 | `subs #15` em `0x090D7A9E` |

E não são imediatos soltos: os quatro sítios conferidos usam o mesmo idioma, sobre
o **mesmo u16** apontado por `[sp,#0xc]` — a variável de pontuação:

```
ldr  r3, [sp, #0xc]     ; ponteiro da pontuação
ldrh r3, [r3]
adds r3, #0x1f          ; +31 (KO_FOE)
strh r3, [r2]
```

O decremento vem com guarda contra underflow, porque a pontuação é sem sinal:

```
090D7A48  cmp  r3, #0x26     ; <= 38?
090D7A4A  ble  0x090D7A88    ;   então não subtrai
090D7A4C  subs r3, #0x27     ; senão, -39
```

**Os pesos são idênticos ao CFRU upstream — o soupercell não mexeu neles.** E o
`ia.js:melhorTroca` porta os seis valores E a guarda de underflow
(`nota >= SW.DEC_FAINTS_FROM_FOE ? nota - SW.DEC_FAINTS_FROM_FOE : 0`). Essa
metade está fiel.

### `ShouldSwitch` — SE trocar: não localizado

O fonte mostra uma cadeia de **14 checagens em ordem fixa**, a primeira que
dispara vence (`FindMonThatAbsorbsOpponentsMove`, `PassOnWish`,
`CanStopLockedMove`, `ShouldSwitchIfPerishSong`, `ShouldSwitchIfWonderGuard`,
`ShouldSwitchIfOnlyBadMovesLeft`, `ShouldSwitchIfNaturalCureOrRegenerator`,
`SemiInvulnerableTroll`, `ShouldSwitchWhenYawned`, `ShouldSwitchWhileAsleep`,
`IsTakingAnnoyingSecondaryDamage`, `ShouldSwitchToAvoidDeath`,
`ShouldSwitchWhenOffensiveStatsAreLow`, `ShouldSaveSweeperForLater`).

Procurei pela assinatura `bl f; cmp r0,#0; b?? <alvo comum>` agrupada por destino
de salto, nas duas variantes de idioma de `bool8`. O melhor aglomerado da região
tem 7 checagens mas só **3 funções distintas** — não serve.

Explicação mais provável: as 14 sub-checagens são todas `static` com **um único
ponto de chamada cada**, exatamente o caso em que o GCC inlina. O `ShouldSwitch`
virou uma função grande e sem a estrutura de cadeia, e recuperar a ordem exigiria
decompilá-la inteira — fora do alcance de um diff direcionado.

**Falso positivo descartado pelo caminho:** um aglomerado em `0x090C6370` tinha 9
checagens com destino comum `0x090C63C0`, o que parecia perfeito — mas 11 dos
`bl` apontavam para o MESMO endereço (`0x090C3B7A`), ou seja, é a mesma função
chamada repetidamente com argumentos diferentes, não uma cadeia de checagens.
Vale registrar porque a estrutura engana.

## O que continua não verificado

- **A ordem das checagens do `ShouldSwitch`** (ver acima). O `ia.js` diz portar
  "ShouldSwitch na ordem original", e a ordem do fonte upstream está conferida —
  o que não se sabe é se o Radical Red mudou a ordem ou as condições.
- **A magnitude exata das punições** (o "−15" anotado antes). Exigiria seguir a
  variável de viabilidade até onde ela é decrementada.
- **Se golpe RESISTIDO é punido.** A máscara `#0x29` em `090CA2D2` tem 3 bits e a
  semântica deles não foi decodificada. Se um deles for "pouco efetivo", golpe
  resistido seria rebaixado — efeito pequeno comparado a "prefere maior dano", mas
  não é zero.
- **Os 154 efeitos que o Positives trata** e os 155 do Negatives: só o caso 0 foi
  conferido. Golpe de status é onde o grosso desse código está, e é onde o
  `ia.js` tem mais chance de divergir.

---

# Executar a IA em vez de entendê-la (estágio 1: feito)

Decompilar para texto legível empacou porque o GCC inlinou as 14 sub-checagens do
`ShouldSwitch`. Mas não é preciso entender a IA para usá-la: basta **executar** o
código dela. `rom/thumb.py` é um interpretador ARMv4T (Thumb-1) que carrega a ROM,
monta RAM e chama as funções do próprio jogo.

Por que é viável: medido na região de IA, são **54 formas distintas de instrução**
e **42 endereços de RAM** referenciados. Alvo pequeno e fechado.

Princípio que importa mais que velocidade: **nada falha em silêncio.** Leitura de
endereço não mapeado devolve 0 **e fica registrada** em `Memoria.lidos_vazios`,
porque o modo de falha perigoso não é estourar — é rodar com estado incompleto e
devolver uma decisão plausível e errada. Modo ARM levanta erro em vez de chutar.

## A validação (`rom/randomizer.py`)

Alvo escolhido de propósito: `RandomizeSpecies` (núcleo em `0x090780E4`). É pura,
determinística, lê só tabelas da ROM, e tem **duas** referências independentes
para comparar — a fórmula revertida à mão e as capturas reais do jogador.

Estado de RAM que ela exige, descoberto desmontando e não chutando:

```
*(0x0300500C)       → ponteiro para o SaveBlock2
SaveBlock2 + 0x0A   → TID público  (u16)
SaveBlock2 + 0x0C   → TID secreto  (u16)
```
mais dois `FlagGet` (veneer `bx r6` → `0x0806E6D0`, a função vanilla) para as
flags `0x1042` e `0x104B`, que desligam a troca de espécie.

**Prova 1 — ROM contra fórmula:** 1375 espécies × 6 pools = **8250 comparações,
0 divergências**. 369–394 instruções por chamada.

**Prova 2 — contra as capturas reais:** os slots calculados de Route 1 contêm
Finizen e Piplup (→ Empoleon), e os de Route 22 contêm Wooper (→ Quagsire) e
Sobble (→ Inteleon). **4/4 das capturas do save explicadas.**

## Dois erros que a validação pegou (e são o motivo de ela existir)

1. **A fórmula documentada estava incompleta.** A instrução é `muls r0, r4, r0`,
   multiplicação de 32 bits **truncada**. Já com Squirtle, `7 × 0x2A7DC0D0 ≈ 4,99e9`
   passa de 2³². Sem `& 0xFFFFFFFF`, 8190 das 8250 comparações divergiam. Foi o
   interpretador que denunciou o erro da fórmula, não o contrário.
   O app **não** tem esse bug: `disponibilidade.js:88` já faz `(orig * semente) >>> 0`.
   O que estava errado era só a anotação.
2. **IDs internos ≠ dex nacional.** Piplup é **446** (não 393) e Sobble é **1108**
   (não 816). Usar o número nacional fazia a prova falhar 2/4 enquanto os nomes
   apareciam certos na lista.

Um bug do próprio interpretador também apareceu aqui: `MOV PC, Rs` e `ADD PC, Rs`
precisam limpar o bit 0 (ponteiro Thumb carrega ele ligado) e ler PC como `pc+4`.
Sem isso o PC virava **ímpar** e estourava com "BL malformado em 0x0900048F" — um
endereço impossível, dentro da rotina de divisão da ROM.

## Estágio 2 (a fazer): estado de batalha

Para chamar `ShouldSwitch` e `BattleAI_ChooseMoveOrAction` falta montar
`gBattleMons`, status, struct de disable e campo, com o layout exato do CFRU. **É
aqui que mora o risco real:** errar um offset não dá erro — a função roda e
devolve uma decisão plausível e errada, o mesmo modo de falha do falso positivo do
`ShouldSwitch`. Critério de aceitação planejado: o cálculo de dano da ROM tem de
bater com o do `batalha.js` e com danos observados no jogo, antes de qualquer
decisão de IA ser levada a sério.

---

# Estágio 2: parcial. O que ficou pronto e onde parou

## Tabela de golpes decodificada e cruzada com o dado do app

`gBattleMoves` em **`0x091521D0`**, stride **12**:

```
+0 effect   +4 pp          +7 priority (s8)
+1 power    +5 secundário  +10 categoria
+2 type     +6 alvo
+3 accuracy
```

Comparados **1003 golpes × 8 campos contra o `rr-core.json`: 1003/1003 em todos.**
Isso valida de uma vez a base de golpes inteira do app contra o binário.

### Bug encontrado nisso: prioridade negativa

A prioridade é `s8` na ROM, mas o `rr-core.json` a guarda como **u8**: Counter
vira 251 em vez de −5, Trick Room 249 (−7), Whirlwind/Roar/Dragon Tail/Circle
Throw 250 (−6). São **15 golpes**.

O `batalha.js` ordena os lances com `y[1].pr - x[1].pr`, então esses golpes
passam a ter a prioridade **mais alta** em vez da mais baixa. **16 chefes** do
índice usam um deles; a maioria é Teleport (que o motor descarta de todo jeito),
e os que importam de verdade são **Trick Room da Tyra** e **Mirror Coat do
Ramiro**.

Corrigido no `js/dados.js:corrigirPrioridades`, na carga — não no `rr-core.json`,
porque o arquivo é do app de monotype e o APK depende dele. **O motor do app
segue com o problema**; é uma linha.

## Endereços para chamar a IA de verdade

| símbolo | endereço | como foi achado |
|---|---|---|
| `gBattleMons` | `0x02023BE4` (stride **0x58**, `hp` em +0x28) | do `SemiSmart`: `movs r0,#0x58; muls; ldr =0x02023BE4; ldrh [r3,#0x28]` |
| `ChooseMoveOrAction_Singles` | `0x090C6F3C` | única referência a `sBattleAIScriptTable`, literal em `0x090C7000` |
| `BattleAI_ChooseMoveOrAction` | `0x090C82C0` | os 2 chamadores da anterior, ambos nela; **sem argumentos** |
| `gBattleStruct` (ponteiro) | `0x0203E038` | o endereço de RAM mais referenciado da IA (28×) |
| `gBattleResources` (ponteiro) | `0x02023FF4` | com ponteiro ANINHADO em +0x14 (→ +0xC = aiFlags) |

`BattleAI_ChooseMoveOrAction` é a entrada certa: não recebe `struct AIScript*`
(cujo layout eu não tenho), ela mesma constrói a struct.

## A guarda que tornou isso diagnosticável

A primeira chamada da IA **rodou 1853 instruções e "escolheu" o golpe 0** — e era
lixo: as leituras caíam em `0x00000004`, `0x0000003D`, `0x00000013`. Dereferência
de ponteiro nulo. É literalmente o modo de falha que eu disse para temer: roda,
não dá erro, devolve resposta plausível e errada.

Pior, a instrumentação não pegava: RAM mapeada-mas-zerada não era registrada.
Agora `Memoria.erro_em_null` faz qualquer acesso abaixo de `0x1000` levantar erro,
e cada execução **nomeia exatamente um ponteiro faltante** com o offset lido. O
estágio 1 continua passando com a guarda ligada (8250/0 e 4/4), o que confirma que
o caminho do randomizer nunca toca ponteiro nulo.

## Onde parou

O grafo de structs aninhadas: `gBattleResources` → `+0x14` (AI_THINKING_STRUCT) →
`+0xC` (aiFlags), mais o array de notas, `simulatedRNG`, `gDisableStructs`,
`gStatuses3`, `gBattleTypeFlags`, `gActiveBattler`, `gBattlerTarget`. O laço
converge (cada rodada aponta o próximo ponteiro), mas é iteração a fazer.

**Critério de aceitação, inalterado:** nenhuma decisão de IA vinda da ROM vale
antes de o dano calculado por ela bater com o do `batalha.js` e com dano
observado no jogo.

## Estágio 2, segunda tentativa: grafo de ponteiros resolvido, IA ainda inerte

### O que funcionou: resolução automática do grafo

O interpretador passou a rastrear **procedência**: `origem[reg]` guarda de qual
endereço de memória aquele registrador foi carregado, e a procedência sobrevive à
aritmética de ponteiro (`ptr + banco + offset`). Quando um ponteiro nulo é
desreferenciado, `ErroNull.origem` nomeia o global ou campo que falta.

Isso era necessário porque sem propagação pela soma o primeiro deref da IA
aparecia como "procedência desconhecida" — o `adds r2, r2, r0` apagava o rastro.

`Cenario.resolver()` então aloca um bloco zerado em cada origem apontada e tenta
de novo. **Convergiu em 5 tentativas, sozinho:**

```
0x0203E038 -> bloco   (gBattleStruct)
0x02023FE8 -> bloco
0x02023FF4 -> bloco   (recursos da IA)
  +0x14    -> bloco   (aninhado — é o mesmo caminho que o SemiSmart usa)
  +0x18    -> bloco
```

### Globais identificados por desmontagem da entrada

| global | endereço | como |
|---|---|---|
| `gCurrentMove` | `0x02023D4A` | primeiro `ldr` de `BattleAI_ChooseMoveOrAction` |
| **`gActiveBattler`** | **`0x02023BCC`** | lido como u8 e multiplicado por `0x58` |
| battler relacionado | `0x02023D6B` | carregado em r5 logo depois |
| `gBattleTypeFlags` | `0x02022B4C` | referenciado 9× pela IA |

### O que NÃO funcionou: a IA roda e não decide nada

`BattleAI_ChooseMoveOrAction` executa 1853–1986 instruções (968 PCs distintos),
retorna 0, e a struct de pensamento fica **inteira zerada**: `aiFlags = 0x0`,
array de notas `[0,0,0,0]`. Com `aiFlags` zerado nenhum script roda, e as notas
nem chegam a ser inicializadas em 100 — ou seja, `BattleAI_SetupAIData` não
escreveu ali, ou há um retorno antecipado antes dela.

Testado com `gActiveBattler` em 0 e em 1: muda a contagem de instruções, não muda
o resultado.

**Conclusão honesta: o retorno 0 continua sendo lixo, não uma decisão.** O que
falta é descobrir onde a função desiste — provavelmente uma checagem de flag de
batalha ou de `gTrainerBattleOpponent_A` — e isso exige rastrear passo a passo,
mais algumas rodadas de engenharia reversa, sem prazo garantido.

**Por isso não há métrica de comparação ROM-contra-`ia.js` nesta etapa.** Produzir
um número a partir de uma IA que devolve 0 sem pensar seria pior que não produzir.
