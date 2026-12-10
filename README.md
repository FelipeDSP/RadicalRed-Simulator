# rl-arena — rede neural que aprende a passar de chefe no Radical Red

Pega o seu `.sav`, recria **só a luta** de um chefe (sem overworld), e treina uma
rede com aprendizado por reforço até ela passar. No fim você assiste à luta que
passou, turno a turno.

Reaproveita o motor de batalha, os dados e a IA de chefe que já existem em
`../monotype-app/`. Nada aqui duplica aquilo — este projeto é a camada de RL em
volta.

> **Retomando o trabalho?** Leia **[ESTADO.md](ESTADO.md)** — passo atual,
> próximo passo, todos os endereços da engenharia reversa, os números medidos e
> as armadilhas já pagas. É o ponto de retomada do projeto.

## Dependência externa

Este repositório **não** contém o `monotype-app` (projeto separado), a ROM
(material com direito autoral) nem o `.sav` (dado pessoal da run). Sem eles o
código não roda. Os três caminhos têm sobrescrita por variável de ambiente, e o
padrão é o layout em que foi desenvolvido (`teste/rl-arena` ao lado de
`monotype-app/`):

| variável | padrão | o que é |
|---|---|---|
| `RR_MOTOR` | `../../monotype-app/motor` | `batalha.js`, `golpes.js`, `otimizador.js` |
| `RR_DADOS` | `../../monotype-app/dados` | os 6 JSONs, incluindo `rr-core.json` |
| `RR_SAVE` | `../PKM Radical Red....sav` | o save da run |

**Regra de ouro do projeto:** nada em `monotype-app/motor/` ou em
`rr-core.json` é modificado — um APK em produção depende daqueles arquivos. Toda
correção vive nesta camada, atrás de uma flag, e cada flag é declarada no
`equiv.test.js` como divergência proposital.

## Rodar

```bash
# 1. ver o que o leitor extrai do seu save (party + caixas)
node js/ler-save.js

# 2. linhas de base: contra o que a rede será julgada
node js/baseline.js 250 Brock

# 3. treinar UMA rede
.venv/Scripts/python.exe py/treinar.py --chefe Brock --passos 4000000

# 3b. ou MUITAS redes, cada uma com o seu próprio time e os seus próprios
#     golpes, competindo e herdando das melhores (é o modo principal)
.venv/Scripts/python.exe py/populacao.py --chefe Surge --redes 8 --envs-por-rede 8     --avaliar-cada 20 --avaliar-n 60 --passos 0

# 4. abrir replay/viewer.html e soltar lá:
#      corridas/<nome>/melhor.json      → a melhor luta, turno a turno
#      corridas/<nome>/log.csv          → a curva de aprendizado
#      corridas/<nome>/suspeita-*.json  → episódios marcados como suspeitos
```

Argumentos úteis de `treinar.py`:

| flag | o que faz |
|---|---|
| `--chefe Misty` | qualquer trecho do nome serve (171 chefes em `rr-chefes.json`) |
| `--save ...` | outro `.sav` |
| `--time candidatos` | monta o time com os melhores 6 de **tudo que você possui**, no nível do cap e com golpes ótimos, em vez da party como está |
| `--sem-curriculo` | vai direto na dificuldade cheia |
| `--pesos '{"dano":0.5}'` | mexe nos pesos da recompensa |
| `--pocoes 0` | sem poção na mochila |

## Resultado medido (Brock, run Estrela mono Water, party nv16)

Mesmas sementes, 250 batalhas por célula, dificuldade cheia:

| jogador | vitória | KOs no chefe | dano no chefe |
|---|---|---|---|
| aleatório | 0,0% | 0,00 | 0,3% |
| heurística (a política do app) | 3,2% | 0,62 | 19,0% |
| ganancioso (só maior dano, nunca troca) | 25,6% | 1,76 | 31,4% |
| **PPO treinado** | **ver `corridas/`** | | |

Dois achados que valem para o app de monotype, não só para cá:

1. **A heurística do app joga muito pior que "sempre bater mais forte".** 3,2%
   contra 25,6% é uma diferença de 8×. A porcentagem que o app mostra é uma
   propriedade da *política dele*, não do matchup — então ela subestima o time.
   Contra o Brock, que põe areia permanente, a regra de "troca quando vou morrer"
   custa turnos e HP de areia, e a recusa do ganancioso a trocar sai acidentalmente
   certa.
2. **O aleatório tira 0,3% de HP porque o Lileep tem Storm Drain** e absorve água.
   Um mono Water que escolhe golpe a esmo literalmente não fere o Lileep, e a IA
   do chefe planta justamente ele na frente. É um bom lembrete de que, nesse
   matchup, o problema é cobertura e não poder.

## As sete decisões que fazem isto funcionar

1. **Máscara de ações.** Golpe sem PP, troca para quem desmaiou, poção com HP
   cheio: tudo vai para `-1e9` antes do softmax (`env.js:_mascara`).
2. **Recompensa moldada.** Vitória sozinha não ensina nada numa luta de 3%.
   A recompensa é dano causado, dano sofrido, KOs dos dois lados, custo por turno
   e bônus grande pela vitória (`env.js:_recompensa`).
3. **Currículo.** O chefe começa com 2 Pokémon, 6 níveis abaixo e sem itens, e vai
   apertando. Mede-se a taxa de vitória e sobe o degrau quando firma.
4. **Features derivadas, não ids.** A observação (186 floats) entrega dano
   esperado, efetividade, quem aguenta quem — tudo já calculado pelo motor. Dar
   id de golpe cru forçaria a rede a reaprender a tabela de tipos e os 1003
   golpes do zero.
5. **Uma rede, não uma por time.** O vetor de estado descreve o seu time, então a
   mesma rede joga qualquer composição sua. É o que torna viável, depois, um
   genético escolhendo os 6 por cima.
6. **Semente em tudo.** O motor aceita `opts.rng`; `rng.js` entrega um sfc32 com
   semente. Mesma semente ⇒ mesma luta ⇒ dá para assistir depois.
7. **Vigia de exploit.** Salto em degrau no retorno médio grava o replay e avisa.
   Foi assim que o U-turn apareceu (ver abaixo).

## O que já pegou um problema de verdade

O vigia disparou na atualização 14 e o replay mostrou o PPO usando **U-turn com o
Drizzile todo turno, sem nunca sair de campo**. Investigando o motor:
`golpes.suportado()` aprova qualquer golpe de dano, e **troca forçada não é
tratada em nenhum golpe**. São três golpes afetados — U-turn (70), Volt Switch
(70) e Flip Turn (60) — e o Drizzile do save tem U-turn de verdade.

Corrigido **dentro do arena** (`env.js`, conjunto `PIVO`), sem tocar no motor do
app para não arriscar o APK. É a única divergência proposital em relação ao
`batalha.js`; `trocaForcada: false` desliga, e é assim que o teste de
equivalência roda.

**Isso afeta o app de monotype também:** todo time que o otimizador equipar com
um desses três golpes recebe nota inflada.

## Painel ao vivo

```bash
.venv/Scripts/python.exe py/populacao.py --chefe Surge --redes 16 --painel 8731
# abre http://localhost:8731
```

Mostra a **melhor rede do momento** jogando, com sprites, barras de HP, o log do
motor jogada a jogada e a recompensa que ela recebeu por cada uma. Clicar numa
linha do placar troca para aquela rede. As últimas 12 batalhas ficam guardadas
no navegador e podem ser revistas quadro a quadro, com filtro de só vitórias.

**Pausar e desacelerar funcionam de verdade**, e o truque é não estar no PPO: o
Python fica BLOQUEADO lendo a resposta de cada passo, então o servidor atrasa a
resposta e o treino inteiro obedece. Zero linha de mudança no treinador, e
nenhum risco de o freio e o aprendizado saírem de sincronia. Verificado de ponta
a ponta: com o botão apertado, o contador de passos para.

O freio é global de propósito — um passo move os N ambientes juntos, que é o que
dá a vazão, então não existe "desacelerar só o que estou assistindo". Quem
assiste a 1 jogada/s está treinando a 1 jogada/s.

Só o ambiente observado monta retrato (um `if` por passo quando ninguém olha).

### Por que o replay não é enfeite

A rede converge para o caminho de maior **recompensa** — inclusive quando esse
caminho é um furo do motor, e inclusive quando ele não é vitória. Os quatro
exploits que já apareceram saíram de assistir; **nenhum** de ler código. Taxa de
vitória sem replay lido é hipótese, não resultado.

## A IA do chefe veio da ROM, não de palpite

A pergunta que manda no projeto é "a IA do chefe está igual à do jogo?", porque
treinar contra um adversário errado produz um plano que não funciona na partida
real. O caminho foi, em ordem:

1. **Dado de campo.** Um script Lua no mGBA (`rom/auto-ia.lua`) registra, a cada
   decisão da IA numa batalha de verdade, o estado e o golpe escolhido. São
   milhares de decisões em `rrai-auto.csv` — a fonte de verdade.
2. **Engenharia reversa da ROM.** `rom/desmontar.py` localizou a tabela de
   scripts da IA, as flags por chefe (`rom/ai-flags.json`), a struct de golpe
   (8 campos × 1003 golpes, **100% de concordância** com o `rr-core.json`) e os
   pesos de troca. Tudo anotado em `rom/ACHADOS.md`.
3. **Um interpretador ARMv4T Thumb** (`rom/thumb.py`) que executa código da ROM
   direto, com rastreio de procedência: quando a rotina desreferencia um ponteiro
   nulo, o erro diz **de qual endereço** o ponteiro veio, e `batalha_rom.py` aloca
   aquele bloco e tenta de novo. O grafo de ponteiros se resolve sozinho, sem
   adivinhação. Validado duas vezes (8250/8250 contra a fórmula do randomizer,
   4/4 contra capturas reais).
4. **O cálculo de dano da própria ROM** (`rom/dano_rom.py`), chamando
   `CalcFinalAIMoveDamage` em `0x090DE740`. A validação que convence: Thunderbolt
   contra Swampert devolve **0** — a imunidade de Ground só sai certa se o estado
   de batalha estiver montado corretamente.

Resultado: `js/ia-calibrada.js` reproduz a decisão da ROM em **66,4%** dos casos
(era 32,6% com a IA do motor), e isso **generaliza** — medido num chefe que não
entrou na calibração. Contra o dano da ROM em 100 matchups reais: razão mediana
**1,000**, e desacordo sobre nocaute em **5%** dos casos (é esse número que move
a decisão da IA, não o erro médio de dano).

### As seis divergências propositais em relação ao `batalha.js`

Cada uma é uma correção medida, ligada por padrão e desligável por flag. O
`equiv.test.js` desliga todas as seis e exige log idêntico ao motor:

| flag | o que corrige | como foi medido |
|---|---|---|
| `trocaForcada` | U-turn / Volt Switch / Flip Turn não trocavam | campo `effect` do `gBattleMoves` |
| `recuoFaltante` | 4 golpes com recuo sem recuo (Chloroblast entre eles) | 12 golpes com efeito 48 na ROM; a lista do motor cobria 8 |
| `iaCalibrada` | a IA do motor decide por outra regra | 6413 decisões reais do mGBA |
| `mega` | o motor não tem Mega Evolução; 94 Pokémon de chefe usam | log de batalha real |
| `terreno` | golpes com regra própria de terreno (Rising Voltage…) | struct de golpe |
| `freezeDry` | Freeze-Dry conta **2×** contra Water, não 0,5× | ROM: 74 contra Water puro vs 37 neutro |

O Freeze-Dry é o exemplo de por que isso importa. O lead do Surge é um
Rotom-Frost com Freeze-Dry, e a run de referência é **mono Water** — os seis
são alvos 4×. Sem a correção o motor errava o dano por 4× e discordava da ROM
sobre qual é o melhor golpe do Rotom em 2 dos 6 matchups; com ela, **6/6**. E o
Freeze-Dry passa a tirar exatamente os 129 de HP do Swampert, ou seja, mata de
um golpe o que antes parecia o melhor Pokémon do time.

## Arquitetura

```
js/rng.js          sfc32 com semente (o motor aceita opts.rng)
js/save.js         .sav → party + caixas
js/ler-save.js     CLI de validação do leitor
js/dados.js        carrega os 6 JSONs e monta o Otimizador
js/time.js         save → times jogáveis (comoEsta / candidatos)
js/env.js          O AMBIENTE: laço de turno como gerador, obs, máscara, recompensa
js/equiv.test.js   prova que env.js joga a mesma luta que batalha.js
js/ia-calibrada.js IA do chefe calibrada contra a ROM (subclasse da IA do motor)
js/pool.js         o que cada rede pode escolher: Pokémon possuídos + golpes de nível
js/mega.js         Mega Evolução (a pedra está no item, no dado do jogo)
js/terreno.js      golpes com regra própria de terreno
js/baseline.js     aleatório / ganancioso / heurística, por dificuldade
js/bench.js        vazão (27 mil passos/s num núcleo)
js/comparar-ia.js  fidelidade da IA contra as decisões reais do mGBA
js/server.js       N ambientes em paralelo, falando binário com o Python
py/arena.py        cliente do protocolo
py/treinar.py      PPO com máscara, currículo, avaliação limpa e vigia de exploit
py/populacao.py    N redes num processo, cada uma com time e golpes próprios + PBT
rom/thumb.py       interpretador ARMv4T Thumb com rastreio de procedência
rom/batalha_rom.py monta um estado de batalha na RAM emulada
rom/dano_rom.py    chama o cálculo de dano DA ROM
rom/ACHADOS.md     tudo que a engenharia reversa achou, com endereços
rom/*.lua          scripts de mGBA que coletam as decisões reais da IA
replay/viewer.html visualizador de replay e de curva (abre local, sem servidor)
corridas/<nome>/   config.json · log.csv · rede.pt · melhor.json · placar.json
```

### Como a população funciona

Cada indivíduo é **rede + hiperparâmetros + build**, e o build é o time: 6
Pokémon escolhidos entre os que você possui (party **e** caixas, deduplicados pela
forma final) e 4 golpes cada, entre os que aquele Pokémon aprende por nível — o
Move Reminder está liberado na run de referência. Metade da população nasce com
build guloso (maior BST, maior dano esperado contra o chefe) e metade sorteada,
porque largar tudo aleatório gasta gerações descobrindo o óbvio.

A cada N atualizações todas jogam na **dificuldade cheia**, sem aprender, e as
piores herdam pesos, hiperparâmetros e build das melhores, com mutação no build
(troca de Pokémon pela caixa, troca de um golpe, reordenação de quem entra
primeiro). É esse número da dificuldade cheia que responde "ganha do ginásio?" —
a taxa que o treino reporta é média móvel no degrau do currículo em que a rede
está, e tomar o máximo dela entre milhares de janelas ruidosas enviesa para cima.

### Por que um gerador

`Batalha.rodar()` é um laço fechado: roda a luta inteira e chama `politica(...)`
de volta. RL precisa do contrário — dar uma ação e receber o estado seguinte.
`env.js:_laco` é um gerador que espelha o `rodar()` e faz `yield` no ponto exato
em que o original chamaria a política.

**Isso é um espelho, e espelho desencontra em silêncio.** Se o `batalha.js` mudar
o laço de turno, o arena continua rodando e dá números errados sem erro nenhum.
Quem fecha essa porta é o `equiv.test.js`: roda a mesma luta com a mesma semente
pelos dois caminhos e exige **log idêntico linha por linha** — o que cobre cada
sorteio de crítico, errada, secundário e desempate de velocidade, na mesma ordem.
Rodar sempre depois de mexer no motor:

```bash
node js/equiv.test.js 1 60
```

### Protocolo Node ↔ Python

`[u8 tipo][u32 tamanho][payload]`, tipo 1 = JSON, tipo 2 = lote binário. Uma
mensagem move os 64 ambientes juntos (padrão de ambiente vetorizado): a 27 mil
passos/s, uma mensagem por passo faria o custo de ida e volta dominar tudo.

O lote vem em arrays contíguos **separados** (obs, mask, rew, done, cod, ep, sem,
semFim), então do lado do Python cada campo é um `np.frombuffer` de uma fatia.

Duas sementes de propósito: `sem` é a do episódio a que a observação pertence (num
passo que fechou episódio, já é a do NOVO, por causa do auto-reset) e `semFim` é a
do que terminou. Mandar só uma fazia todo replay a partir do 2º episódio de cada
ambiente sair de uma luta diferente da que aconteceu.

## Limites conhecidos

- **Só batalha simples.** Chefes de duplas (Sabrina, entre outros) usam
  `rodarDuplas`, que é outro laço e outro espaço de ações. `chefe.duplas` avisa.
- **Golpes do Pokémon na caixa não são lidos** (ver `save.js`, GAP CONHECIDO). Não
  bloqueia nada: o candidato que sai da caixa entra no nível do cap com moveset
  ótimo, que é o que você faria de verdade.
- **Nível de quem está na caixa não é calculável** — o boxmon guarda exp e o
  `rr-core.json` não traz a taxa de crescimento. Mesmo motivo acima: usa o cap.
- **Fidelidade do motor é o teto de tudo.** O caso do U-turn mostra o padrão: o
  agente não procura estratégias, procura o caminho de maior recompensa, e um
  furo de mecânica é o caminho mais curto. Todo "passou" tem de ser lido no
  visualizador antes de virar plano de jogo.
- **Empate por `maxT` é tratado como fim terminal** no cálculo da vantagem, não
  como truncamento. Com ~28 turnos de média contra o teto de 200, é raro.
- Itens de chefe só existem no dado para quem já foi extraído da ROM; onde faltar,
  o chefe sai mais fácil do que é.
- **Crítico não foi verificado na ROM.** A tabela de gen 3 (`{16,8,4,3,2}`) tem
  **zero** ocorrências no binário, então a taxa de 1/24 e o ×1,5 seguem como
  suposição. Pesa ~2–3% do dano esperado.
- **Um desvio de ~2,1× sem explicação:** todos os golpes Grass do Electrode-Hisui
  dão metade na ROM do que no motor, de forma uniforme (não é específico de um
  golpe). Stats, habilidade e efetividade já foram descartados como causa. Os
  outros 100 matchups medidos têm razão mediana 1,000.
- **A ordem das 14 checagens do `ShouldSwitch` não foi localizada** na ROM, provavelmente
  por estar embutida (*inlined*). O peso de cada checagem foi extraído e confere
  com o CFRU de origem; só a ordem é inferida.
- **O cálculo de dano da ROM é lento de propósito:** 1.500–9.500 instruções
  interpretadas em Python por chamada. Serve para calibrar e medir, **não** para
  rodar dentro do treino, que faz milhões de cálculos.

## Próximos passos naturais

1. **`torch.func.stack_module_state` + `vmap`** na população: hoje 8 redes rodam a
   ~1.050 passos/s contra ~9.500 de uma só, porque são 8 forwards sequenciais por
   passo. Vetorizar deve valer ~5×.
2. **Duplas**, para liberar os chefes que faltam (Sabrina entre outros usam
   `rodarDuplas`, que é outro laço e outro espaço de ações).
3. **Verificar crítico e fechar o desvio de 2,1×** — os dois buracos restantes de
   fidelidade.
4. **Ler os golpes do Pokémon na caixa.** Os 6 bytes em `+38..+43` não decodificam
   como 4×u16 nem como 4×12 bits (ver `save.js`, GAP CONHECIDO).

## Nota sobre o que este projeto não é

Ele não procura estratégias: procura o caminho de maior recompensa. Três
exploits já apareceram no treino — U-turn como dano grátis, Chloroblast sem
recuo, e Dig + Poção como invulnerabilidade permanente (essa era bug da minha
máscara, não do motor) — e **nenhum foi achado lendo código**, todos saíram de
assistir ao replay. Uma quarta suspeita (99% de vitória que persistiu depois da
correção do Dig) acabou sendo jogo legítimo, o que é o outro lado da mesma
moeda: sem assistir, não se sabe qual dos dois é. Todo "passou" tem de ser lido no visualizador antes de virar
plano de jogo.
