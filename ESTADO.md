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

(Noutra máquina: `INSTALAR.md`.)

```bash
# dependências externas (não sobem no repo)
RR_MOTOR=/caminho/monotype-app/motor
RR_DADOS=/caminho/monotype-app/dados
RR_SAVE=/caminho/para/o.sav        # o padrão aponta para ../../mgba/

node js/ler-save.js                      # o que o leitor extrai do save
node js/equiv.test.js                    # GUARDA: o ambiente == o motor, turno a turno
node js/correcoes.test.js                # GUARDA: as correções medidas disparam onde devem
NIVEL=44 node js/baseline.js 150 Erika   # o chão contra um chefe: sem NIVEL mede a luta errada
.venv/Scripts/python.exe py/treinar.py --chefe Surge --time comoEsta --passos 0
.venv/Scripts/python.exe py/populacao.py --chefe Surge --redes 12 --painel 8731

# fidelidade da IA — precisam da ROM em ../../rom.gba e de fotos em ram/
.venv/Scripts/python.exe rom/exportar-gabarito.py    # notas exatas -> gabarito.json
.venv/Scripts/python.exe rom/dano_foto.py --lote     # dano exato -> dano-gabarito.json
node js/calibrar-gabarito.js             # erro de nota por EFEITO de golpe
node js/calibrar-dano.js                 # erro de dano, e quem elege o maior dano
CALIBRADA=1 RESUMIR=1 node js/comparar-ia.js   # acerto de golpe e o TETO da métrica
.venv/Scripts/python.exe rom/sondar-habilidade.py ram/foto-007.txt   # o que uma habilidade faz
```

Os quatro guardas, todos passando hoje: `equiv.test.js` 60/60, `rede.test.js`
300/300, `conselho.test.js` 587/587, `ponte.test.js` 482/482.

Painel ao vivo em `http://localhost:8731` (sprites, replay das vitórias, build).

---

## Passo atual

### 11/12, 17h50 — ONDE PARAMOS (leia isto primeiro)

**Em outra máquina:** `INSTALAR.md` tem o layout de pastas e os passos (ROM, saves,
`monotype-app`, venv, mGBA, testes, retomar treino, teste real). ROM, saves,
`monotype-app`, checkpoint, fotos e diário viajam fora do git, na pasta
`levar-para-casa/` (181 MB) que esta sessão montou ao lado do repositório.

**Objetivo do projeto, nas palavras do dono:** uma rede que passe da Erika **no
jogo real** (Radical Red Hardcore, monotype Water, cap 44). Taxa do simulador
não é resposta; o número que conta é o das lutas no mGBA.

**O que está provado hoje:**
- O simulador tinha três mentiras grandes, todas medidas na própria ROM e
  corrigidas (ver seções abaixo): a Erika **não trocava** (agora: troca 32/32
  prevista, quem entra 19/21, nota de troca 144/144 igual à ROM), o
  **congelamento era frostbite** (dano especial pela metade, age normal), e o
  **Hidden Power da Toxtricity é Grass**. Mais Regenerator, Knock Off +3 nas
  notas, editor de save com o bit de habilidade certo.
- Escolha de golpe dela: 63,6% das notas exatas; o resto é pós-processamento do
  RR fora do CFRU (Boomburst/Hidden Power da Toxtricity −9/−10; Teleport).
- **Planejador por busca Monte Carlo não bate a rede** (7/20 contra 6/20; v2
  ficou pior). Fica como verificador (`RR_PLANEJAR=K`), não como jogador.
- **População** reiniciada no simulador corrigido (`corridas/pop-erika-1797019309`,
  retomada de 73M passos): avaliação limpa saiu de 22% para **41,7%** em ~2 h.
  Ainda rodando quando o dono saiu (`py/populacao.py ... --retomar`, painel 8732).

**Teste real desta tarde (o número que importa): 0/35.** Rede 4 (36,7% no sim,
`rede-erika-atual.json` + `time-erika-atual.json`, save `mgba/...erika2.sav`),
laço `rede_laco(2)` a 10×, 35 lutas, TODAS derrota em 21–22 turnos com 3 dela
caídas (ontem o teto era 2). As 35 são a MESMA luta: o save state fixa o RNG e
a rede está ~100% confiante em cada jogada, então o sorteio não varia — 35
lutas = 1 observação. Para variar de verdade, a ponte teria de injetar ruído
(RR_AMOSTRAR só sorteia pela distribuição, que é quase determinística).

**Autópsia dessa luta (`node js/replay-real.js 2248017 2248037 time-erika-atual.json`)**:
13 transições reais, o simulador reproduz 10. As 3 divergências:
1. **T4, Ogerpon 69% vs Empoleon@Sitrus:** real Knock Off tirou **78** (motor 36)
   — o motor não tem o ×1,5 do Knock Off contra alvo com item nem a remoção do
   item. Depois o Flash Cannon matou o Ogerpon (no sim ele pivota com U-turn em
   ~50% das sementes, empate 103/103 com Knock Off — regra do CFRU, não é erro).
2. **T12, Kartana 93% vs Gyarados 151:** real Kartana tirou **142** com Grassy
   Glide antes do Temper Flare matá-la (motor ~111 sem o +1). É **Beast Boost**:
   +1 Atk ao nocautear (matou o Empoleon no turno anterior). O motor tem Moxie
   (`batalha.js:466`) e NÃO tem Beast Boost → correção óbvia: tratar Beast Boost
   como Moxie no stat mais alto (Kartana: Atk).
3. **T17, Hawlucha 100% vs Primarina:** ela trocou para Toxtricity; o sim também
   (8/8) — só o Boomburst real (80) é anterior. Sem divergência de regra.
   ARMADILHA: o `conferir-dano-log.js` atribuiu os 142 ao "Acrobatics da
   Hawlucha" (3,84×) porque pareou com a PRIMEIRA linha de golpe dela depois da
   decisão, que era a Hawlucha entrando. O golpe foi o Grassy Glide da Kartana.
   Acrobatics sem item (×2) ESTÁ confirmado na ROM (73 contra 37) e também falta
   no motor — mas não foi ele quem matou o Gyarados.

**Próxima sessão, em ordem:**
1. `js/correcoes.js`: **Beast Boost** (como Moxie, no stat mais alto), **Knock Off**
   ×1,5 com item + remove o item, **Acrobatics** ×2 sem item. Testes em
   `correcoes.test.js`, flags em `env.js`/`equiv.test.js`. Rodar `node
   js/replay-real.js 2248017 2248037 time-erika-atual.json` de novo: a meta é
   13/13 transições reproduzidas.
2. A população (41,7%) foi treinada sem essas três; depois de corrigir, retomar
   dela (`--retomar corridas/<a mais nova>`) e esperar a avaliação limpa.
3. Exportar o melhor indivíduo (`py/exportar-individuo.py <corrida> melhor
   rede-erika-atual.json time-erika-atual.json`), gerar o save (`node
   js/escrever-save.js time-erika-atual.json "../mgba/...erika2.sav"
   "../mgba/...sav" --time`), servidor `RR_AMOSTRAR=1 node js/servidor-mgba.js
   Erika rede-erika-atual.json time-erika-atual.json`, e no mGBA
   `dofile(...rede-joga.lua)` + `rede_laco(2)`. Lembrar: o save state fixa o
   RNG — 10 lutas iguais valem 1; para medir taxa de verdade, variar o estado
   (save state em turnos diferentes) ou injetar ruído na ponte.
4. Se mesmo com o simulador batendo 13/13 a rede não passar: o gargalo é o
   TIME (o que está na caixa + TMs), não a rede. Aí a pergunta vira qual
   Pokémon pegar antes da Erika — decisão do dono.

**Lua (`rom/rede-joga.lua`) consertado hoje:** o CFRU reordena a própria
`gPlayerParty` a cada troca (o ativo vai para o slot 0), e a tela do time segue
essa ordem FÍSICA — a convenção dos nibbles mandava o cursor ao Pokémon caído.
Agora posição = slot físico, com os nibbles como segunda tentativa.

### 11/12, noite (3): a TROCA da Erika medida na ROM — e três mentiras do simulador

O dono apontou: "ela não aprendeu a jogar o jogo, aprendeu a vencer a simulação".
Medi antes de discordar, e ele tinha razão. A rede ganhava 75% no simulador e
**0/5 no jogo**. Três causas, todas medidas e corrigidas (atrás de flag, em
`js/correcoes.js`):

**1. A troca de Pokémon nunca tinha sido medida — e estava errada inteira.**
`js/conferir-troca-real.js` cruza o `ponte/diario.jsonl` (estado completo de 372
decisões em 17 lutas reais) com o que a IA do motor faria no mesmo estado:

| | real | motor ANTES | motor AGORA |
|---|---|---|---|
| ficou em campo | 246 | 246 (100%) | 212 (86%)* |
| trocou voluntariamente | 32 | **0** (0%) | 32 (100%), mesmo alvo 31 |
| quem entra após queda | 21 | 12 (57%) | 19 (90%) |

\* dos 34 "trocaria e ela ficou", 5 são re-perguntas no mesmo turno (artefato do
log) e 3 são o Ogerpon a 17% que o motor manda pivotar com U-turn e a ROM mandou
Knock Off (bônus de Knock Off não portado).

O motor tinha 2 das 14 checagens do `ShouldSwitch` do CFRU. Portei as que valem
em simples (`trocaCfru`): absorver golpe previsto, só golpes ruins, **Natural
Cure/Regenerator**, dano secundário, evitar morte, ataque rebaixado, **guardar o
sweeper** (+ `SwitchToBestResistMon`), e o `ShouldPivot` que decide U-turn/Volt
Switch. Mais a previsão do golpe do jogador pelos próprios scripts
(`PredictMovesForBanks`).

**O achado que NÃO está no CFRU:** a ROM do RR **não credita a ofensiva da
reserva**. Achei `CalcMostSuitableMonToSwitchInto` em **0x090D7168** (assinatura:
memset 12+6+6+6 = scores/flags/toxicSpikes/hazards; lê gBattleStruct+0x5C =
monToSwitchIntoId e compara com 6), rodei a função da ROM sobre as 40 fotos de
decisões reais da Erika (`rom/troca_foto.py`) e li scores e flags onde ela os
copia (**0x02018220** s16[6], **0x02018232** u8[6], achados pelo rastro de
escritas do interpretador). Em 144 candidatos, as flags são só OUTSPEEDS (64),
RESIST_ALL (2), WALLS (8) e FAINTS (128) — **nunca KO_FOE, REVENGE ou 2HKO**. É
isso que explica Sceptile (e não Kartana) contra o Empoleon, Hawlucha (e não
Toxtricity) contra o Gyarados, Slowbro quando o Sceptile sai do Urshifu. Com o
crédito do CFRU, a Kartana venceria todas, e no jogo nunca foi a escolhida.
Com isso, mais a recuperação passiva nos limiares (Black Sludge + Grassy
Terrain fazem o Slowbro "resistir tudo") e o dano a 93%, a nota do port bate a
da ROM em **144/144 candidatos (100%)**; a escolha final bate em 31/40, o resto
é o sorteio de empate da ROM (`AIRandom() % 100 < 50`).

**2. Frostbite.** O RR não tem congelamento. O Slowbro-Galar levou Ice Punch,
ficou com o bit 0x20 ("frz" para o motor) e **atacou todo turno** com Sludge Bomb
a 0,38x do motor (19 amostras). Rodei o `CalcFinalAIMoveDamage` da ROM no estado
exato (`rom/dano_estado.py`): 81 sem o status, **39 com** — metade. Frostbite:
age normal, dano ESPECIAL pela metade, 1/16 por turno, não descongela. Pesa dos
dois lados: a rede amava o Ice Punch (94–100% das escolhas do Urshifu) porque no
motor congelar era turno grátis. Com a correção e a cura do terreno descontada,
o Sludge Bomb real/motor = **1,00 (n=25)**; High Horsepower 0,96 (n=6).

**3. Hidden Power da Toxtricity é Grass** (149 no Swampert = 4x com o terreno; o
motor, Normal, dava 32). Os IVs da tabela dão Fire ou Ground, então o tipo é
MEDIDO por espécie em `rom/hidden-power.json`.

Também: **Regenerator** (Slowbro saiu a 19 e a party na RAM mostrava 69 =
+1/3) e **Natural Cure** entram na saída; o `magnetRise` do Surge sobrevive à
re-entrada (o `entrarEmCampo` zerava e a reconstrução divergia); o campo 19 do
protocolo leva `itemConsumido` (Unburden) — `conselho.test` 680/680 e
`ponte.test` 547/547 de novo.

**A "divergência" do Grassy Glide (82 vs 183) era leitura errada do log**: o
`meu hp 56` da linha é o HP ANTES do golpe, e a Primarina já estava a 56 — os 82
foram do Volt Switch do turno anterior. A ROM dá 236 para o Grassy Glide (mata).
Mesma classe de erro do "Secret Sword pela metade": conferir o par antes/depois,
não um número solto.

**Guardas:** `correcoes.test` 44/44 (14 novos), `equiv.test` 60/60, `rede.test`
300/300, `conselho.test` 680/680, `ponte.test` 547/547.

**Depois (mesma noite):** Knock Off ganhou o +3 do Positives (CFRU) e os turnos
em que ela FICOU subiram para 224/246 (91%); o resto são 5 re-perguntas no mesmo
turno e 3 pivôs. O editor de save escrevia o bit 31 da palavra de IVs sempre 0 —
era isso a Primarina com Torrent; agora força o bit pela `habReal` e imprime "no
jogo: X" para cada um (6/6 batem no save de teste).

**Primeira avaliação limpa contra a Erika corrigida: 22–27%** (rede 11/7/6,
60 lutas), contra 75% da mesma população antes da correção. Esse é o número
honesto do simulador hoje; o do jogo ainda é 0/5.

**Escolha de golpe da Erika (gabarito das 40 fotos, 184 notas exatas):** o port
acertava 52,7% das notas; o Thunder Wave levava -10 duas vezes (Negatives E
calibrada) e o bônus é +5/+6 pela velocidade pós-paralisia (AI_PARALYZE_CHECKS)
— corrigido, **63,6%**. O que sobra NÃO está no CFRU: a ROM dá 90 ao Boomburst e
91 ao Hidden Power da Toxtricity (Volt Switch 102, Overdrive 100) e 109/100/91
ao Teleport conforme o HP, e o interpretador rodando os três scripts dela sobre a
mesma foto devolve 100 — é um pós-processamento do Radical Red depois dos scripts
(`ia_foto.py foto-031`: 1/4 idênticas). Isso é trabalho de desmontar o chamador
(`ChooseMoveOrAction_Singles`), não de ler o CFRU. Nas DECISÕES observadas o
efeito é pequeno: Sceptile → High Horsepower, Slowbro → Thunder Wave/Sludge
Bomb, Toxtricity → Volt Switch saem iguais; o Teleport o motor descarta e no
jogo o Slowbro nunca o usou em 17 lutas. Também: `calibrar-gabarito.js` agora
mede `B.ia` com as correções instaladas (antes media uma IA avulsa, sem o pivô
e o Knock Off). Grassy Terrain conferido na ROM: 1,3× nas duas bases de foto.

**PLANEJADOR (`js/planejar.js`)** — a jogada por busca, não por rede. `env.retomar(estado,
semente)` abre a luta no meio a partir do estado cru (o mesmo formato da ponte;
`env.estadoCru()` o produz; 112/112 observações idênticas ao original) e
`Planejador.decidir(estado, mask)` avalia cada ação legal com K continuações
(sementes diferentes = rolagens, críticos e empates da IA), seguidas pela rede
como política de continuação; vence a de maior taxa. `RR_PLANEJAR=K` liga no
`servidor-mgba.js` — no jogo real a decisão sai do planejador, com a rede só nos
rollouts. `py/exportar-individuo.py <corrida> melhor rede.json time.json` tira o
indivíduo ATUAL da população com o SEU time (o `melhor-rede.pt` é o melhor
histórico, de antes da correção). Custo: 6–20 s por luta no simulador com K=24.
**Números medidos (20–30 lutas, mesmas sementes):** rede antiga 0/30 → planejador
5/30; rede atual (36,7%) 5/20 → v1 4/20; v2 (sementes pareadas + segunda rodada)
**2/20 contra 6/20**; v3 (desvia da rede só com margem ≥ 0,15) 7/20 contra 6/20.
Conclusão: um passo de busca Monte Carlo com K=24..72 e a rede como continuação
**não melhora uma rede razoável** — o ruído da taxa (~0,06) elege alternativas
que não são melhores, e o v3 só empata porque quase nunca desvia. Fica como
VERIFICADOR de linhas (`RR_PLANEJAR=K` na ponte) e como ferramenta para builds;
o caminho para vencer continua sendo a população. Para o planejador valer,
precisaria de busca em profundidade com avaliação de estado, não rollouts.

**Em curso:** a população da Erika foi reiniciada do checkpoint
`corridas/pop-erika-1797013002` (72,5M passos) com o simulador corrigido — a
rede anterior (75% no sim) foi treinada contra uma Erika que não troca e um Ice
Punch que congela; o número dela não vale. O que vale é a próxima **avaliação
limpa** e, depois, **10 lutas reais** (`rede_laco(2)` com o save state 2).

### 11/12, noite (2): o LAÇO de lutas reais está rodando na janela do dono

`rede_laco(2)` no `rede-joga.lua`: fim de batalha → registra em
`ponte/laco-erika.txt` (resultado pelo ROSTER, não por gPlayerParty, que ainda
não está sincronizada quando gBattleTypeFlags zera) → recarrega o save state 2
→ joga de novo. Servidor da ponte com `RR_AMOSTRAR=1` (sorteio pela
distribuição, como no treino): **o save state restaura o RNG do jogo**, então
com argmax as lutas saíam idênticas golpe a golpe — o dono notou.

**Não é treino.** Uma luta por minuto não ensina um PPO; é a taxa REAL da rede
com centenas de amostras, e matéria-prima de autópsia (o log traz cada golpe,
atribuído pelo moveset dos dois bancos).

**Divergência ABERTA achada nas duas primeiras lutas do laço:** Grassy Glide da
Kartana na Primarina tirou **82** (59%); o motor prevê 183 sem terreno e 239
com, e o `comparar-build` sobre foto dizia que o motor e a ROM concordam nesse
golpe. Stats, tipos, itens e estágios dos dois lidos da RAM batem com o sim.
Não é Rindo (a Primarina estava sem item). Próximo passo: FOTO da RAM nessa
situação (`rom/despejar-ram.lua` na janela do dono) e `dano_foto.py` — o número
da ROM no estado real decide.

Também: a Primarina do save gerado saiu com **Torrent**, não Liquid Voice — o
`slotHab` do editor não bateu para essa espécie. Conferir `esp.a` vs
`CRESC.habs` no `escrever-save.js`.

### 11/12, noite: A PRIMEIRA LUTA REAL — o script jogou a Erika sozinho e perdeu por pouco

Save gerado com o build de 75% (ver abaixo), `rede_auto(true)` na frente da
Erika, dono sem tocar no controle. **31 decisões executadas pelo dedo**, 5 dos 6
dela caíram; a derrota veio da Hawlucha, que terminou a 34%.

| turno | o que aconteceu | o sim previa |
|---|---|---|
| Keldeo Secret Sword → Ogerpon | 100% → 11% em UM golpe | 86% ✓ |
| Ogerpon Power Whip → Keldeo | 84%, depois matou (ele é mais rápido) | 88% ✓ |
| Empoleon Flash Cannon → Ogerpon | matou dos 17% | 78% ✓ |
| Sceptile-Mega → Empoleon | matou de 67% | High Horsepower 70% ✓ |
| Urshifu Ice Punch → Sceptile-Mega | matou de 100% | 146% ✓ |
| Urshifu vs Slowbro-Galar | 6 turnos, ~15% por golpe vs ~20% recebidos | 22% / Flamethrower 17% ✓ |
| Toxtricity → Urshifu | matou de 48% | Boomburst 90% ✓ |
| Primarina Moonblast → Toxtricity | matou dos 43% | 31% ✓ |
| Kartana → Primarina | 100% → 41% em um golpe | Grassy Glide 173% ✗ (Cut? sem log do golpe) |
| Gyarados Temper Flare → Kartana | matou dos 45% | 99% ✓ |
| **Swampert Ice Punch → Hawlucha** | **32% e 34%** | **49% ✗** — 2/3 exatos: **Grassy Seed, +1 Def** |
| **Hawlucha** vs Gyarados (37%) e Swampert (100%) | agiu primeiro, matou os dois | sim não tinha **Unburden** (velocidade ×2 após consumir a semente) |

**Três correções nasceram daqui**, todas com teste (`correcoes.test.js` 30/30):
Grassy Seed (+1 Def ao entrar no terreno, consome), Unburden (velocidade ×2
com item consumido), e Secret Sword/Psyshock/Psystrike pela Defesa do alvo
(mecânica correta; na Kartana, Def 133 / SpD 45, cai para ~1/3). Flags
`sementes` e `golpesDef`.

**O que a correção faz com o número:** a mesma rede e o mesmo time no sim,
política estocástica, 300 lutas: **67% → 58%** de vitória; nocautes da Hawlucha
184 → 233. A luta real foi uma derrota dentro do esperado de uma política de
~60%, contra uma Hawlucha mais forte do que a do treino. A população foi
**retomada do checkpoint** contra a Erika corrigida (`--retomar`).

**Bugs do script que a luta real revelou (todos corrigidos):**
- resposta pronta e ninguém lendo: ao mudar a assinatura (cura do terreno) a
  espera era descartada mas a pergunta não era refeita → agora refaz;
- trava das "6 repetições" disparando por respostas iguais legítimas em turnos
  diferentes → só conta se nada aconteceu entre elas (nem tecla, nem estado);
- caixa "X desmaiou!" com o impressor de texto num slot diferente da sandbox →
  detecção por QUIETUDE da RAM da batalha (90 quadros) em vez de byte fixo;
- tela pós-nocaute inimigo (`0x08030611`, modo Set, só texto) → B.
- a partir de agora o log registra **o golpe que a chefe usou** a cada turno.

**Stats, tipos, habilidades e itens dos 6 da Erika lidos da RAM da luta real
batem 100% com o simulador** — a base de dados do chefe está certa.

---

### 11/12, fim de tarde: o pool passa a usar a MOCHILA do save (TMs e itens)

A corrida legal da Erika ficou 23M de passos em 0,85 com as 12 redes em 0% —
o muro dos itens. O dono pediu para tentar com **o que ele tem**: TMs e itens
de segurar de verdade, não "o que é obtível no estágio".

**Onde a mochila mora (CFRU):** fora dos dois slots normais, no **setor 30**
do arquivo (`0x1E000`), pockets de pares `u16 item, u16 quantidade` SEM a
cifra do FireRed (a chave em SaveBlock2+0xF20 vale 0): itens-chave `+0x1F0`,
bolas `+0x324`, **TMs `+0x3E4`**, berries `+0x5E8`. A pocket de itens comuns
estava vazia; os itens de segurar estão no **PC de itens**, dentro do slot
ativo, achado por corrida de ≥ 6 pares válidos (a posição depende da rotação
dos setores). `save.js: lerMochila`, e `lerSave(...).mochila = {tms, itens}`.

**O que ele tem:** 23 TMs (Flip Turn, Psychic, Iron Head, Ice Punch, Play
Rough, Thunder Punch, Temper Flare, Dig, Bulldoze, Facade, Roost…) e, de item
de segurar que o motor modela: Mystic Water ×10, Black Belt, Twisted Spoon,
Sharp Beak, Metal Coat, Poison Barb, Black Sludge, Sitrus ×10, **Rindo Berry
×10**. Sem Life Orb, Choice, Leftovers, Focus Sash.

**O pool (`--com-tms`):** golpes de TM só dos TMs na mochila e só se a espécie
aprende (`s.tm`): 225 → 333 golpes. Gene novo de **item** por slot: sorteado
em metade dos slots (segurar nada é escolha), mutação própria com 12% das
mutações, e por espécie: booster de tipo só com STAB, Black Sludge só em
Poison. O build atravessa o Python opaco, então checkpoints antigos (sem
`item`) seguem válidos (`item: null`).

**Save gerado para a Erika (11/12, 11:34):** `mgba/PKM Radical Red [PT-BR]
Golpes em Português.erika.sav` — arquivo NOVO ao lado do original, party = o
build da rede 5 (75% na avaliação limpa): Keldeo @Rindo, Urshifu @Wacan,
Gyarados, Swampert, Primarina, Empoleon @Sitrus, todos nv44, relido sem
divergência. O editor passou a gravar o ITEM segurado (`OFF_ITEM = 34`). A
Starmie da party foi sobrescrita pelo Empoleon (o da caixa continua lá). Rede e
time para a ponte: `rede-erika.json` / `time-erika.json`; servidor:
`node js/servidor-mgba.js Erika rede-erika.json time-erika.json`.

**TMs são reutilizáveis no Radical Red** (confirmado pelo dono em 11/12): o
mesmo TM pode aparecer em mais de um Pokémon do build — Ice Punch (TM101) em
Urshifu e Swampert, por exemplo. Não limitar.

**Primeiro resultado com a mochila (4,9M de passos):** a corrida passou do 0,85
em minutos — a anterior ficou 23M em zero ali — e a melhor rede dá **72% na
avaliação limpa em dificuldade cheia** com build inteiro legal, quase a party
do dono (Starmie → Empoleon), Keldeo @Rindo, Gyarados com Temper Flare (TM57,
confirmado no jogo que o Gyarados aprende), Ice Punch em Urshifu e Swampert.
`comparar-build.py`: 2 desacordos de nocaute em 258 pares.

**Rindo Berry** entrou no motor por `js/correcoes.js` (molde da Wacan: metade
de um golpe de Grass super efetivo, consumida só em execução real), flag
`berries`, 4 testes. É o item mais relevante que ele possui para a Erika.

Corrida nova: `corridas/pop-erika-1797001858` — `py/populacao.py --chefe Erika
--nivel 44 --com-tms --redes 12 ...`. O que olhar: se algum build passa do
0,85, e se a seleção pega Rindo/Mystic Water e os golpes de TM.

---

### 11/12, tarde: o mGBA MAPEADO — o script passa a ter olhos

A automação de botões falhou duas vezes porque navegava às cegas. Agora os
endereços existem, achados por diff de RAM entre telas (método do diff-save),
**sem ninguém no teclado**: uma instância-sandbox do mGBA (`mgba-sandbox/`,
cópia da ROM, do save e dos states), script carregado pelo console Lua da
janela Scripting via automação de janela, roteiro autônomo
(`rom/mapear-auto.lua`) partindo do save state `rr.ss3` (menu de ação contra o
Rotom do Surge), screenshot em cada tela para conferir o rótulo.

| o quê | onde | valores |
|---|---|---|
| **qual tela** — `gBattlerControllerFuncs[0]` | `0x03004FE0` (u32) | menu de ação `0x0802E439` · grade de golpes `0x0802EA11` · tela do time `0x08030685` · animação / não é a sua vez `0x0802E3B5` |
| cursor do menu de ação | `0x02023FF8` | 0 LUTA · 1 BOLSA · 2 PKMN · 3 FUGIR |
| cursor da grade de golpes | `0x02023FFC` | 0..3, mesma ordem dos golpes |
| cursor da tela do time (`gPartyMenu.slotId`) | `0x0203B0A9` | 0..5 = slot; **7 = botão Voltar** |

São os endereços do FireRed original — o CFRU não os moveu. A tela do time é
uma grade 2×3 em ordem de linha (esquerda 0,2,4; direita 1,3,5); BAIXO do slot 4
vai para Voltar e dá a volta.

Ferramentas: `rom/mapear-menu.lua` (marca telas e despeja IWRAM + EWRAM inteira
em `ram/mapa-*.hex`), `rom/mapear-auto.lua` (roteiro sem operador),
`rom/analisar-mapa.py` (análise offline), `rom/fotografar-states.lua` (qual
state está em batalha), `rom/checar-lua.js` (bloco sem `end`, `local` depois do
uso, chaves/parênteses), `rom/carregar-script-mgba.ps1` (automação de janela;
os menus do mGBA do dono estão em **português**: Ferramentas > Scripting...).

**FEITO na mesma tarde — o script joga sozinho.** Na sandbox, contra o Rotom
do Surge, o `rede-joga.lua` com `rede_auto(true)` executou 6 decisões seguidas
sem intervenção: golpe, troca forçada, golpe, troca forçada, golpe — passando por
duas caixas ▼ e duas telas de troca. Para chegar lá caíram, nesta ordem:

| sintoma | causa | conserto |
|---|---|---|
| 60 pedidos/s e "mesma ação 6 vezes" antes da 1ª tecla | "é a minha vez" verdadeiro em todo quadro | uma pergunta por aparição do menu (`perguntei`) |
| trava das 6 disparava na 1ª resposta após `dofile` | `repetida`/`nRepetida` eram globais | `local`, zeradas ao ligar |
| troca ia para o slot errado | servidor falava em slots da ordem do JSON | Lua manda `PARTY sp.hp,...` de `gPlayerParty` (**0x02024284**, passo 100, espécie +32, HP +86); servidor reordena |
| troca ia para o slot errado (2) | a tela do time segue a **ordem de batalha**, não a da party | `gBattlePartyCurrentOrder` **0x0203B0DC**, 3 bytes, nibble alto primeiro (`01 23 45` → `10 23 45` quando o slot 1 entra) |
| resposta velha lida após recarregar | seq recomeçava e a `resposta.txt` antiga coincidia | `os.remove` antes do pedido; seq único por carga |
| respostas "Sludge" de outra rede | **segundo servidor** da véspera vivo na mesma pasta | matar; `Get-CimInstance Win32_Process` lista |
| parado em "X desmaiou! ▼" | ponteiro da caixa ▼ = o da animação (`0x0802E3B5`) | 2º sinal: impressor de texto **0x03000C81** em 1/2/3 (WAIT/CLEAR/SCROLL_START) — o 1 só não bastou |
| A no overworld depois da derrota | regra do ▼ fora da batalha | só com `gBattleTypeFlags ≠ 0`; automático desliga no fim |

**Troca voluntária também exercitada** (`rede_forcar(acao)`, comando de teste
que injeta uma decisão sem esperar a rede): do menu de ação, DOWN → A → tela do
time → cursor até a posição (pela ordem de batalha) → A → A. Duas seguidas, a
segunda já com a ordem alterada pela primeira (`10 23 45`): Urshifu entrou,
depois Swampert. Detalhe visto no log: a tela do time aceita o ponteiro antes de
aceitar teclas, então as primeiras setas são ignoradas — inofensivo, porque a
máquina relê o cursor a cada passo e só aperta enquanto não está no alvo.

O que ainda NÃO foi visto em campo: Poção (o script avisa e não mexe na mochila,
por decisão), caixas SIM/NÃO, aviso de "sem PP".

Risco documentado: um A numa caixa SIM/NÃO (aprender golpe ao subir de nível)
escolheria SIM. No cap de nível não há subida, então na luta de chefe não
ocorre; fora do cap, não ligar o automático.

**Próximo passo disto:** rodar o automático na luta de verdade com a rede e o
time CERTOS (hoje a sandbox usou a rede do Surge com um time que não é o dela,
e perdeu — o que estava em teste era o dedo, não a decisão). Quando a corrida
legal da Erika entregar um build, gerar o save, subir o servidor com aquela
rede e aquele time, e deixar o script jogar.

~~**Próximo passo disto:** o `rede-joga.lua` trocar "40 quadros de quietude" por
`0x03004FE0 == 0x0802E439`, navegar lendo o cursor em vez de empurrá-lo contra
o canto, e escolher o Pokémon na troca pelo `slotId`. Testar na sandbox contra o
Surge (state `rr.ss3`) antes de qualquer luta real.

---

### 11/12: por que o dono não reproduz o replay no jogo — e o que isso achou

O treino da Erika passou a noite e chegou a **92% de avaliação limpa** (dif 1,
60 batalhas, rede idx 4, 287M passos). O dono assistiu às vitórias, tentou
repetir as jogadas no mGBA e **não bateu**. A investigação achou três coisas, em
ordem de peso:

**1. Todas as 12 redes usam golpe PROIBIDO no Hardcore.** Substitute em 12 de
12 (Greninja), e ainda Bulk Up, Swords Dance, Agility. O pool nunca consultava
`hardcore.js` (a planilha oficial: os 39 golpes de setup, Toxic, Taunt...). A
rede ganhava com um plano que o dono **não pode executar**. Corrigido em
`js/pool.js` (`golpeLegal` + `habEfetiva`); o pool da Erika caiu para 216 golpes
legais, 0 banidos. **A corrida atual continua ilegal** — precisa reiniciar para
valer.

**2. O dano do motor contra a ROM, para o build campeão: 6 desacordos de
nocaute em 240 pares (2,5%).** Medido por `rom/comparar-build.py`, nos DOIS
sentidos, com item e habilidade. Antes de duas correções de FERRAMENTA (não do
motor) o número era 30/240 e parecia que o motor dobrava Grass/Fighting/Ground —
ver armadilhas 15 e 16. O que sobrou e virou correção no motor (medido, com
teste): máscara do Ogerpon ×1,2 e Ivy Cudgel do tipo da forma (Rock no
Cornerstone), Punk Rock ×1,3 em 18 golpes de som (lista perguntada à ROM). O que
sobrou e NÃO entrou: multi-hit (a ROM conta 2 golpes no cálculo da IA; o
`danoMedio` é por golpe — afeta a nota da IA, não o dano real), Hidden Power
(tipo pelos IVs), Draco Barrage 0,72× (golpe custom do RR, causa aberta).

**3. A linha da rede contra a Kartana é legítima:** Mantine segura; a Kartana
prefere Swords Dance a um Grassy Glide que não mata (105 vs 102 — regra medida);
Air Slash tira 86% dela (SpD base 31); ela mata o Mantine e cai a ~15% pelo Life
Orb; Greninja (138 de velocidade, Water Shuriken com prioridade) termina. Em 193
mortes da Kartana com a rede campeã, 161 foram sem ela agir — porque já estava a
15% e o Greninja é mais rápido. Nenhum bug aí.

Para reproduzir no jogo o dono precisa do MESMO build: Mantyke→Mantine (Remoraid
no time), Staryu→Starmie (Water Stone), Frogadier→Greninja, Arrokuda→Barraskewda,
todos a 44, com os golpes do build — e a rede nova, legal, vai dar outro build.

---

### Rodando agora: treino contra a ERIKA (o próximo chefe do dono)

```
corridas/pop-erika-1796938855 · painel em http://localhost:8732
py/populacao.py --chefe Erika --nivel 44 --redes 12 --envs-por-rede 8 --painel 8732
```

A Erika é o pior cruzamento possível para o time dele, que é monotype Water:
Grass bate **2× em quase tudo** que ele tem, Swampert e Quagsire tomam **4×**, e
**nada entre os 21 Pokémon do save resiste a Grass** — o melhor é 1×, em
Tentacruel, Mantyke e Empoleon.

Três coisas estavam erradas e foram consertadas antes de soltar o treino:

1. **O nível.** A party do save está em 36 (cap do Surge) e a Erika em 44. Nesse
   desnível a linha de base dava **0,0% em todos os degraus, com 1,2% de dano** —
   uma luta que ele não vai ter, porque sobe ao cap antes de entrar. Com
   `--nivel 44`: **22,7%** no degrau fácil e 0,0% na dificuldade cheia. Agora há
   sinal para o PPO aprender, e o número mede a luta de verdade.
2. **Sturdy**, zero ocorrências no motor, e a Erika **abre** com
   Ogerpon-Cornerstone de Sturdy.
3. **Pinça** (Overgrow/Blaze/Torrent/Swarm), as quatro com zero ocorrências. O
   Sceptile dela tem Overgrow.

Linha de base contra a Erika, nível 44, 150 batalhas por célula:

| dif | aleatório | ganancioso | heurística |
|---|---|---|---|
| 0,15 | 3,3% | **22,7%** | 20,7% |
| 0,50 | 0,0% | 3,3% | 4,7% |
| 1,00 | **0,0%** | **0,0%** | **0,0%** |

As três linhas de base dão **zero** na dificuldade cheia — bem mais duro que o
Surge. Se a rede passar disso, o ganho é dela, não do currículo.

**O que o motor já fazia certo, conferido:** Grassy Terrain permanente (sai do
`cond` do índice pelo `lerCondicao`), Grassy Glide com prioridade (`terreno.js`),
Mega Sceptile (`mega.js`, 63 bases).

**O que ele não faz e aqui não importa:** "Erika's Grass moves deal 75% more if
resisted". Só dispara contra quem **resiste** a Grass, e nada que o dono possui
resiste — e nem pode: Water + um tipo chega no máximo a 1×. O `lerCondicao` já
declarava a lacuna, e por isso as duas variantes da Erika são equivalentes para
este time.

---

### O currículo muda a IA de NATUREZA, não só de força

Achado respondendo a uma pergunta do dono sobre o replay: "como meu Urshifu
matou a Kartana sem tomar dano, se ele é mais lento?". **Não era bug.**

Medido: a Kartana é mais rápida em todos os degraus em que aparece (vel 119 no
0,70, 123 no 0,85, 125 no 1,00, contra 104 do Urshifu nv44). Ela agiu primeiro —
e escolheu **Swords Dance**. As notas dizem por quê:

| degrau | Grassy Glide | Swords Dance | escolhe |
|---|---|---|---|
| 0,70 (sem itens) | 102 (+2 maior dano) · 77% do alvo | **105** (+5 preparação) | setup |
| 0,85 / 1,00 (com Life Orb) | **109** (+9 esse mata) · 108% | 105 | ataca |

O currículo tira os itens nos degraus abaixo de 0,85. Sem Life Orb o Grassy
Glide deixa de matar, cai de +9 para +2, e o **+5 de preparação** — a regra que
este mesmo trabalho mediu na ROM hoje — passa na frente.

**Consequência para o treino, e é séria:** nos degraus fáceis a chefe dá um
turno de graça que **não existe na luta cheia**. Uma rede pode aprender a
colher esses turnos e perder a taxa quando o currículo fecha. A avaliação limpa
já roda sempre em dificuldade 1, o que protege o NÚMERO; o que não estava
protegido era a leitura humana do replay, e por isso o painel agora estampa a
dificuldade em cada vitória e avisa "chefe REDUZIDA, não é a luta real".

Outro número do mesmo levantamento: em 200 batalhas, de 72 mortes no time da
Erika, **30 (42%) aconteceram com o Pokémon dela não causando dano no turno** —
21 por golpe de preparação e 9 por errar o golpe.

E o Ogerpon, a outra pergunta: morre com ~60% de HP para o **Flash Cannon do
Empoleon** (Steel é 2× no Rock dele), que tira 86% do máximo. O **Sturdy só vale
com HP cheio**, e medido: em 196 golpes recebidos com HP cheio ele nunca
precisou, porque nada no build mata de um golpe. A correção do Sturdy está
certa e hoje é inerte neste cruzamento. Detalhe que apareceu no log: o Ogerpon
recupera ~8 HP por turno — é o Grassy Terrain dela, que o motor implementa.

---

### Fidelidade da IA: o gabarito da ROM

**As notas exatas da ROM viraram GABARITO, e o port subiu de 57,2% para 69,8%
de acerto de golpe, com teto de 88,5%** — 79% do alcançável, contra 69% antes.

O caminho: cada foto da RAM traz quatro notas que a IA da ROM atribuiu de
verdade. `rom/exportar-gabarito.py` junta 31 situações / 124 notas em
`gabarito.json`, e `js/calibrar-gabarito.js` compara nota a nota com o port,
**agrupando o erro por efeito de golpe** — porque a IA da ROM faz `switch` no
campo `effect`, então o erro vem em família e cada conserto vale para os 171
chefes de uma vez.

O que isso achou, com número:

| medida | antes | agora |
|---|---|---|
| notas idênticas ao gabarito | 78/124 (62,9%) | **89/124 (71,8%)** |
| erro médio por nota | 2,18 pontos | **1,66 pontos** |
| acerto de golpe (decisões reais) | 57,2% | **69,8%** (teto 88,5%) |
| erro de dano contra a ROM | não havia medida | **11,4%** |

### A família de PREPARO: +5 que o port não dava

Medido sem exceção na amostra: Bulk Up 105 em 4 de 4, Swords Dance 105 em 2 de
2, Growl, Tearful Look, Attract e Swagger 105. O port já tinha esse `+5`, mas
**só no Calm Mind** — a regra era da família inteira e estava aplicada a um
membro só. Entraram os efeitos 50, 208, 18, 120 e 118 (`PREPARO` no
`ia-calibrada.js`), e mais dois de amostra unica: Captivate (61) a `-10` e Odor
Sleuth (113) a `-9`.

O `+5` vai **incondicional**: a condição que o Calm Mind tem seria extrapolação
alem do que 11 notas mostram.

### Sharpness: achada medindo, não lembrando

Depois disso, o erro que sobrava concentrou nos efeitos 0 e 127, e nele o desvio
era sempre ±8 ou ±9 — o bônus de "maior dano". Não era regra errada: era o
**ranking de dano** discordando. O par invertido aparece limpo no Vikavolt, onde
a ROM dá o +8 ao Hidden Power e o port dá ao Volt Switch.

Para medir isso nasceu o **gabarito de DANO**: `rom/dano_foto.py` chama
`CalcFinalAIMoveDamage` (0x090DE740) sobre a foto da RAM — estado verdadeiro,
não reconstruído — e `js/calibrar-dano.js` compara. Ali o motor aparecia em
0,65-0,70x contra a ROM nos três golpes do Kleavor e no Tachyon Cutter do Iron
Crown. Os dois têm **Sharpness**, e 1/1,5 = 0,667.

Faltava a lista de golpes de corte, e ela **não está nas flags** de
`gBattleMoves + 8`: X-Scissor (corte) e Waterfall (não) têm flags idênticas,
`0x0000A013` (ver `rom/extrair-flags.py`, guardado como beco). O que funcionou
foi não procurar a lista e **perguntar a ROM**: `rom/sondar-habilidade.py` roda
o cálculo de dano dela duas vezes, uma com a habilidade e outra com Illuminate
no lugar, e lê o efeito na razão.

```
721 golpes com poder testados · 29 mudaram · todos em 1,5x
Leaf Blade 70->106 · Psycho Cut 55->83 · Aerial Ace 48->70 · ...
```

A dispersão da tabela (1,36-1,62) é arredondamento de inteiro em dano pequeno,
não variação da regra. A lista ficou em `rom/golpes-corte.json`, a correção em
`js/correcoes.js`, e entra no treino pela flag `sharpness`.

**Quanto isso muda:** 3 slots de chefe têm Sharpness + golpe de corte na tabela
original, mas **66 slots em 49 dos 171 chefes carregam golpe de corte** — e no
randomizer do dono a espécie muda, logo a habilidade também. O 3 é o piso, o 66
é a exposição real.

### O lote de foto `estado0` envenena a medida de DANO

As fotos de `ram/estado0/` saem em `aiState == 0`. Para as NOTAS os dois lotes
empatam dentro do ruído (68,8% no lote bom contra 75,0% no estado0, amostras de
80 e 44 notas). Para o DANO não: misturando, o erro médio é 15,9% e aparece uma
família de 2,0x em Quagsire, Passimian e Iron Crown; **só com o lote bom o erro
cai para 11,4% e essa família desaparece**. O estado dos combatentes MUDA entre
os dois instantes (o byte em `+0x18` sai 6 num lote e 20 no outro).

Então o caso agora carrega o lote, e quem mede escolhe: `LOTE=ram` (padrão no
dano), `LOTE=estado0`, `LOTE=todos`.

## Próximo passo

**0. Reiniciar a Erika com o pool legal** (`py/populacao.py --chefe Erika
--nivel 44 ...`, mesma linha). A corrida `pop-erika-1796938918` tem 92% com
Substitute em todos os builds — o número não vale para o jogo. Decisão do dono;
está avisado. Depois, repetir `rom/comparar-build.py` no build campeão novo.

**1. Acompanhar a Erika.** O treino está em `corridas/pop-erika-1796938855`. O
que olhar: se alguma rede passa de 0% na **avaliação limpa** (dificuldade cheia),
e **qual build** ela achou. A aposta é que a seleção troque os que tomam 4×
(Swampert, Quagsire) por Tentacruel, Mantyke e Empoleon, os únicos em 1× — e se
ela NÃO fizer isso, é sinal de que a mutação guiada está presa.

**2. Decidir o que fazer com o turno de graça dos degraus fáceis.** Ver "O
currículo muda a IA de NATUREZA" acima. Duas saídas possíveis, nenhuma medida
ainda: dar itens à chefe em todos os degraus (o currículo passaria a mexer só em
nível e número de Pokémon), ou subir o piso do currículo. Antes de mexer, medir:
quanto da taxa no degrau atual vem de turnos em que a chefe não causou dano.

**3. Fechar o ranking de dano.** O motor elege o mesmo golpe de maior dano que a
ROM em **15/19 (78,9%)** das situações do lote bom, e cada divergência dessas
custa o bônus de +9 na nota — e às vezes a decisão.

As famílias que sobraram, com a razão motor/ROM medida:

| família | razão | o que parece ser |
|---|---|---|
| Hidden Power (Vikavolt vs Swampert) | 0,24x | o motor usa o tipo guardado; a ROM calcula pelos IVs. 4x contra Swampert se for Grass |
| Water Bubble (Araquanid) | 0,34x | a habilidade dobra golpe de Water e o motor não a tem |
| Secret Sword (Iron Crown) | 2,91x | golpe especial que usa a Defesa do alvo |
| Fling (Passimian) | 0,13x | poder depende do item na mão |

**A ferramenta para resolver as três primeiras já existe e é a mesma:**
`rom/sondar-habilidade.py --hab <id>` responde o que qualquer habilidade faz com
qualquer golpe, dito pela ROM. Rodar para Water Bubble (id de Araquanid),
Technician (Scizor, Scyther) e Strong Jaw (Feraligatr) fecha a família de
habilidade sem adivinhar nada. Hidden Power exige achar onde a ROM guarda o tipo
derivado dos IVs.

**Também vale testar:** a ROM compara os danos **já limitados ao HP do alvo**
(`CalcFinalAIMoveDamage` limita antes de devolver), e o port compara o dano cru,
premiando o excesso de um golpe que mata. No lote bom as duas formas deram o
mesmo (15/19), então não há evidência ainda — mas com mais fotos isso se decide,
e `js/calibrar-dano.js` já imprime as duas linhas.

### Hipótese já TESTADA e REFUTADA

"Os bônus dependem da ordem da passagem original, então fotografar antes de
pontuar (`aiState == 0`) reproduziria melhor."

**Falso.** Medido com 11 fotos novas: caiu de **87,5% para 54,5%**. No estado 0
o jogo ainda não montou o que a IA usa, e a foto sai pobre. O coletor voltou a
fotografar em `aiState == 2`. As fotos do experimento ficaram em `ram/estado0/`
e hoje servem de contraste — ver o lote `estado0` acima.

"A lista de golpes de corte está nas flags de `gBattleMoves + 8`." **Falso**,
X-Scissor e Waterfall têm flags idênticas.

### O que ainda não foi testado

1. **O bônus pode depender de `gBattlerAttacker`/`gBattlerTarget`** — endereços
   que o projeto ainda não localizou com certeza. `0x02023D6B` funciona em
   `aiState == 2` mas vem 0 em `aiState == 0`, então pode não ser esse.
2. **A ordem dos golpes.** O código roda os quatro na ordem 0..3; a ROM pode
   pontuar noutra ordem, e um bônus comparativo depende de quem veio antes.
3. **O erro isolado** `deref nulo em 0x0000000C (pc 0x09079754)` no U-turn do
   Ogerpon: é um ponteiro que o resolvedor não alcança dentro da foto.

### Depois disso

Mais fotos. O gabarito tem 31 situações e **9 Pokémon atacantes**; o que ele
não cobre não dá para consertar. Perder a luta rende mais fotos que ganhar, e
chefe diferente rende família de efeito diferente.


## Engenharia reversa — o que já está provado

ROM: `rom.gba`, md5 `b9bb2b2b121609a0e81d12efc3fceaca`.

### Endereços confirmados

- `0x090D7168` **CalcMostSuitableMonToSwitchInto** (quem entra). Scores em
  `0x02018220` (s16[6]) e flags em `0x02018232` (u8[6]) = gNewBS->ai.monIdToSwitchInto*;
  best/second em `0x020181F6/F7`. Achados por assinatura (memset 12+6+6+6) e rastro
  de escritas. Antes de chamar: gActiveBattler (`0x02023BC4`) = 1 e
  gBattleStruct(`0x02023FE8`)+0x5C+1 = 6, senão devolve o cache da decisão passada.
- `0x0202402C` **gEnemyParty** (= gPlayerParty − 600), struct de 100 bytes sem
  criptografia: espécie +32, item +34, golpes +44, PP +52, IVs/ab +72, status +80,
  nível +84, HP +86, maxHP +88, stats +90..+98. `0x02023BCE` gBattlerPartyIndexes (u16[4]).
- `0x0300500C` **gSaveBlock2Ptr**: as fotos não trazem IWRAM e a função de troca
  compara o TID do dono — `rom/troca_foto.py` injeta a IWRAM de um `ram/mapa-*.hex`.
- `CalcFinalAIMoveDamage` **limita o dano ao HP do alvo** — 56 na Primarina a 56
  não é "a Kartana faz 56", é o teto. Para medir, pôr o alvo a 999.
- status1 bit `0x20` = **frostbite** no RR (o `#ifdef FROSTBITE` do CFRU), não congelamento.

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

### Doze divergências propositais em relação ao `batalha.js`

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
| `sharpness` | Sharpness dá **1,5×** em golpe de corte; o motor não tem a habilidade |
| `sturdy` | Sturdy sobrevive com 1 HP de HP cheio; Mold Breaker ignora |
| `pinca` | Overgrow/Blaze/Torrent/Swarm dão **1,5×** abaixo de 1/3 de HP |
| `mascara` | máscara do Ogerpon ×1,2; Ivy Cudgel com o tipo da forma (Rock no Cornerstone) |
| `punkRock` | Punk Rock ×1,3 em 18 golpes de som (lista da ROM, `rom/golpes-som.json`) |
| `berries` | Rindo Berry: metade de um golpe de Grass super efetivo, uma vez |

---

## Números medidos

- **Troca da Erika em 17 lutas reais** (`js/conferir-troca-real.js`): voluntária
  32/32 (alvo 31), quem entra 19/21, ficou 212/246. Nota por candidato igual à da
  ROM em 40 fotos (`rom/troca_foto.py`): **144/144**; escolha final 31/40 (resto é empate sorteado).
- **Dano real/motor pelo log** (`js/conferir-dano-log.js`, só o formato novo do
  log): Sludge Bomb com frostbite **1,00 (n=25)**, High Horsepower 0,96 (n=6).
- Frostbite na própria ROM: Sludge Bomb 81 → **39** com o bit 0x20.

| o quê | valor | contra o quê |
|---|---|---|
| ambiente == motor | **60/60** logs idênticos | `equiv.test.js` |
| rede em JS == PyTorch | **300/300** ações, erro de logit 7×10⁻⁶ | `rede.test.js` |
| ponte de estado | **1917/1917** decisões | `conselho.test.js` |
| protocolo de arquivo | **1440/1440** decisões | `ponte.test.js` |
| time do chefe == jogo | **30/30** campos (3 Pokémon) | diário da ponte |
| struct de golpe == dado | **8 campos × 1003 golpes** | `ia_rom.py` |
| **IA: acerto de golpe** | **69,8%**, teto **88,5%** | 29 decisões fechadas |
| IA: notas == gabarito | **89/124 (71,8%)**, erro 1,66 ponto | `calibrar-gabarito.js` |
| dano do motor == da ROM | erro **11,4%**; mesmo maior-dano em **15/19** | `calibrar-dano.js` |
| golpes de corte (Sharpness) | **29**, todos em 1,5× | `sondar-habilidade.py` |
| correções disparam só onde devem | **11/11** | `correcoes.test.js` |
| Erika, dif. cheia, nível 44 | **0,0%** nas três linhas de base | `baseline.js` |
| dano motor == ROM, build campeão vs Erika, 2 sentidos | **6/240** desacordos de nocaute | `comparar-build.py` |
| golpes de som (Punk Rock) | **18**, todos em 1,3× | sonda sobre foto |
| builds da pop. Erika com golpe banido | **12/12** | `hardcore.js` |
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
10. **Par rede/casos envelhece com o treino rodando.** O `rede.test.js` deu
    198/300 com a rede e os casos aparentemente certos, e o aviso dele apontava
    para a outra armadilha (casos de outro checkpoint) — que não era o caso. O
    treino em curso **reescreveu** `melhor-rede.pt` entre uma geração e outra: o
    caminho estava certo, a rede não era mais a mesma. Hoje `gerar-casos.py`
    grava o `sha1` do `.pt` e exporta a rede do MESMO `.pt` ao lado dos casos, e
    o teste acusa "PAR VELHO" em vez de "DIVERGÊNCIA".
11. **O lote de foto não é detalhe.** As fotos de `ram/estado0/` dão dano 2,0×
    fora em três atacantes, e a média junta ficava 15,9% em vez de 11,4%. Sem
    separar o lote, isso se lê como erro da fórmula do motor. Toda medida sobre
    fotos declara de qual lote veio.
12. **Patch sem `assert` não avisa que não aplicou.** Já era a armadilha 6, e
    repetiu aqui: um `str.replace` que não casou deixou o arquivo intacto, o
    script imprimiu "ok" e o relatório saiu sem a seção nova. Todo patch confere
    o que gravou — por asserção antes, ou lendo depois.
13. **`abilities` e `items` do `rr-core.json` são STRINGS, não objetos.**
    `core.abilities[id].n` devolve `undefined` e imprime `?199`. Isso parecia
    indicar que os Pokémon do gabarito estavam sendo montados sem habilidade — e
    não estavam; era só o print. Custou uma rodada de investigação em cima de
    nada.
14. **Contra um chefe FUTURO, o nível do save mede a luta errada.** A party
    fica no cap do chefe anterior (36 para quem acabou de passar do Surge) e a
    Erika está em 44. Nesse desnível toda linha de base dá 0,0% com 1,2% de
    dano, o que se lê como "impossível" quando é só nível. O dono sobe ao cap
    antes de entrar. Use `--nivel <cap do chefe>` — e o banner sempre imprime o
    nível, porque nível implícito erra sem avisar.
15. **`gBattleMons+0x18` NÃO é estágio de HP: é o TERCEIRO TIPO (CFRU), e 20 =
    em branco.** Escrever 6 ("estágio neutro") ali dá tipo Bug ao combatente:
    resiste Grass/Fighting/Ground, toma 2× de Fire/Flying/Rock. Era a causa do
    "desvio de 2,1× sem causa" do Electrode-Hisui, do lote `estado0` sair 2× fora
    (lá o byte estava em 6 de verdade) e de 24 dos 30 desacordos do primeiro
    `comparar-build`. Achado por bissecção campo a campo sobre a foto. Os
    estágios reais ficam em +0x19..+0x1F. Corrigido no `Cenario` e no comparador.
16. **A foto traz o clima da luta.** `gBattleWeather` é `0x02023F1C` (u16),
    achado pelo rastro de leituras — valia 0x5 (chuva) na foto-007 e fazia Water
    sair 0,67× e Fire 2×. Zerar antes de comparar. (`0x02023BCC` não é o clima.)
17. **A ROM limita o dano ao HP do alvo antes de devolver.** Comparar dano cru do
    motor com isso conta como erro todo excesso de um golpe que mata. Ou compara
    `min(motor, hp)`, ou exclui os pares em que a ROM encostou no teto — e a
    sonda de habilidade precisa de alvo com 9999 HP, senão o teto esconde golpe
    (o Overdrive sumiu da lista do Punk Rock por isso).
18. **O pool nunca consultou o Hardcore.** 12 de 12 builds da Erika com golpe
    banido (Substitute em todos). Toda vez que entrar fonte nova de golpe ou
    habilidade para o JOGADOR, passar por `golpeLegal`/`habEfetiva`.
19. **Faixa estreita de RAM custa rodada.** O cursor do time só apareceu quando
    o mapeador passou a despejar a EWRAM inteira: três rodadas com faixas
    "prováveis" deram zero. 288 KB por foto é barato; adivinhar faixa não é.
20. **Amostra rotulada errado envenena o diff.** A segunda amostra de "party0"
    foi tirada depois de seis setas para cima a partir do slot 2 — e a lista dá
    a volta, então ela estava em Voltar (7). Exigir constância entre as duas
    zerava os candidatos. Sempre conferir o screenshot de CADA marca; nunca
    supor onde um cursor que dá a volta parou.
21. **`
` dentro de heredoc vira quebra de linha de verdade** — de novo, agora
    num `string.format` do Lua. E o conferidor de blocos não via chave `}`
    sobrando numa tabela; agora conta chaves, parênteses e colchetes.
22. **Tecla só vai para quem está em primeiro plano.** A janela Scripting mudou
    de lugar quando o dono minimizou, metade do comando caiu fora do console e
    a rodada não rodou. Antes de digitar: trazer pelo handle, fotografar a tela,
    conferir o PID da janela em primeiro plano.
23. **A lista de golpes de corte não está nas flags do `gBattleMoves`.**
    X-Scissor e Waterfall têm flags idênticas (`0x0000A013`). Procurar bit ali é
    tempo perdido; o que funciona é `rom/sondar-habilidade.py`, que pergunta à
    ROM rodando o cálculo de dano com e sem a habilidade.

---

24. **`CalcFinalAIMoveDamage` devolve no máximo o HP do alvo.** Três golpes
    diferentes dando 56 não é mistério, é teto. Alvo a 999 para medir.
25. **`meu hp` na linha "usou o golpe" é ANTES do golpe.** O "Grassy Glide tirou
    82" era o Volt Switch do turno anterior. Sempre o par antes/depois.
26. **O formato antigo do log** ("chefe (espécie) usou...") não serve para
    medir dano: razões 0,04–0,2. `conferir-dano-log.js` só lê o formato novo.
27. **O HP da decisão seguinte já tem a cura do fim do turno** (Grassy Terrain
    1/16 em quem está no chão) — somar de volta, senão o dano sai 20% baixo.
28. **A função de troca da ROM devolve o cache** (`monToSwitchIntoId`) se não
    for 6 — numa foto depois de uma troca ela "escolhe" quem já está em campo.
29. **Dois `Bash` em paralelo compartilham o cwd**: um `cd` numa chamada quebra
    a outra ("No such file js/..."). Caminhos absolutos em tudo.
30. **Heredoc de Python com aspas triplas e JS dentro**: o bash quebrou com "unexpected
    EOF" sem motivo visível. Patch grande vai para arquivo no scratchpad.
31. **Reconstrução diverge quando a IA passa a trocar:** `itemConsumido`
    (Unburden) e `magnetRise` não atravessavam. Nunca apareceu antes porque a IA
    nunca trocava — toda correção que muda o COMPORTAMENTO reabre os testes de ponte.

## Abertos

- **`ShouldSwitch`**: a função em si segue sem endereço na ROM, mas o seu
  RESULTADO está medido em 17 lutas reais (32/32 trocas voluntárias previstas) e o
  `CalcMostSuitableMonToSwitchInto` (0x090D7168) bate 144/144 em nota. Sobram: o
  bônus do Knock Off no Positives (o Ogerpon a 17% usou Knock Off onde o port
  pivota com U-turn) e o `ShouldSwitchToAvoidDeath` sem caso real que o exercite.
- **Ofensiva da reserva**: por que a ROM não a credita (RR desligou? cache
  `monMaxDamage` vazio?) — não importa para o port, mas importa para saber se
  vale para OUTROS chefes. Medir com fotos de outro ginásio (`rom/troca_foto.py`
  aceita qualquer foto; `TERRENO=` vazio para quem não tem terreno).
- **Crítico**: a tabela de gen 3 (`{16,8,4,3,2}`) tem **zero** ocorrências na
  ROM. 1/24 e ×1,5 seguem como suposição. `rom/registrar-dano.lua` +
  `js/conferir-dano-real.js` medem isso a partir de batalha real — falta coletar.
- ~~Desvio de ~2,1× do Electrode-Hisui~~ — **resolvido**: era o terceiro tipo
  (armadilha 15), não o motor.
- **Hidden Power**: o motor usa o tipo guardado no golpe, a ROM calcula pelos
  IVs. Mede 0,24× contra Swampert. Falta achar onde a ROM guarda o tipo.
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
js/correcoes.js     correções medidas sobre o motor (Sharpness, Sturdy, pinça, máscara, Punk Rock)
js/correcoes.test.js GUARDA das correções: cada uma nos dois lados
js/gabarito-mon.js  monta um Mon do motor a partir do estado cru de uma foto
js/calibrar-gabarito.js  nota a nota contra a ROM, erro agrupado por EFEITO
js/calibrar-dano.js      dano contra a ROM, e quem elege o maior dano
py/treinar.py       PPO com máscara, currículo e avaliação limpa
py/populacao.py     N redes, cada uma com time próprio, com seleção e mutação guiada
rom/thumb.py        interpretador ARMv4T com rastreio de procedência
rom/ia_exata.py     RODA os scripts da IA da ROM
rom/ia_oraculo.py   valida contra as notas capturadas
rom/ia_foto.py      roda a IA da ROM sobre uma foto da RAM
rom/dano_foto.py    roda o CÁLCULO DE DANO da ROM sobre a foto
rom/sondar-habilidade.py  pergunta à ROM o que uma habilidade faz  <- a ferramenta
rom/comparar-build.py     dano motor×ROM de UM build contra UM chefe, 2 sentidos, com item/habilidade
rom/extrair-flags.py      beco sem saída, guardado para não repetir
rom/*.lua           scripts de mGBA (coletor e conselho)
replay/painel.html  painel ao vivo
```
js/conferir-troca-real.js   troca da Erika real (diário) × motor: ficou/trocou/quem entra
js/conferir-dano-log.js     dano real (log do mGBA) × motor, por golpe
rom/troca_foto.py           CalcMostSuitableMonToSwitchInto da ROM sobre fotos × port (nota por candidato)
rom/sondar-troca.py         bissecção dos limiares de troca da ROM (ofensiva da reserva = 0)
rom/dano_estado.py          CalcFinalAIMoveDamage da ROM num estado do diário, com cada entrada desligada
rom/hidden-power.json       tipo medido do Hidden Power por espécie de chefe
js/replay-real.js           a luta REAL turno a turno contra o simulador (retomar + mesma ação): onde divergem
js/planejar.js              planejador Monte Carlo (Planejador.decidir; RR_PLANEJAR=K na ponte) — medido: não bate a rede
py/exportar-individuo.py    exporta o indivíduo ATUAL da população (rede + time), não o melhor histórico
