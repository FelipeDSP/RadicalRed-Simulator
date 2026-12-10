# Instruções para o Claude neste repositório

**Leia `ESTADO.md` antes de qualquer coisa.** Ele tem o passo atual, o próximo
passo, todos os achados de engenharia reversa com endereços, os números já
medidos e as armadilhas já pagas. Sem ele você vai refazer caminho que já se
provou errado.

**Ao terminar qualquer trabalho aqui, atualize `ESTADO.md`:**

- **Passo atual** — o que está em curso, o que funciona e o que não funciona
- **Próximo passo** — concreto o bastante para a próxima sessão começar sem você
- **Engenharia reversa** — todo endereço novo, com *como* foi achado
- **Números medidos** — com o que a medida compara, nunca o número solto
- **Armadilhas já pagas** — toda vez que algo custou tempo por um motivo que não
  era óbvio, escreva lá. É o que impede a repetição.

Atualizar isso não é burocracia: é a única memória que atravessa sessões.

## Regras do projeto

1. **Nada em `monotype-app/motor/` ou `dados/rr-core.json` é modificado.** Um
   APK em produção depende deles. Correções vivem aqui, atrás de uma flag,
   declaradas no `equiv.test.js` como divergência proposital.
2. **Repositório público.** ROM (`*.gba`) e save (`*.sav`) não sobem.
3. **Não usar Artifact.** O dono quer tudo local; já perdeu publicações.
4. **Nunca sobrescrever o save da run.** O editor grava em arquivo novo.
5. **Rodar `node js/equiv.test.js` depois de mexer no motor ou no ambiente.** É
   o guarda que impede o espelho de desencontrar em silêncio.

## Como o dono trabalha

Fala português. Quer o número e o que ele significa, não o processo. Aponta erro
quando vê — e as observações dele já acharam bugs reais (a habilidade do time, a
mutação que não trocava o Pokémon inútil, o save errado). Quando ele disser que
algo parece errado, **meça antes de discordar**.

Ele pergunta "funciona?" com frequência. A resposta honesta quase sempre tem um
número e um teto: `57,2% de acerto, teto 82,5%` diz muito mais que "mais ou
menos".

## Hábitos que pagaram neste projeto

- **Auto-testar toda ferramenta nova** com dado gerado pelo próprio simulador,
  antes de usá-la em dado real. Achou quatro bugs que teriam passado por
  resultado.
- **Medir em vez de supor**, inclusive para descartar suspeitas. Cada linha de
  "descartado por medição" no `ESTADO.md` economiza uma sessão.
- **Dizer o que não está coberto.** A fidelidade da IA mede escolha de golpe, não
  troca de Pokémon — e isso aparece em toda vez que o número é reportado.
