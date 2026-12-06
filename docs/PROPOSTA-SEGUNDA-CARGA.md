# Proposta: segunda carga por planta (rede aérea, K2)

Status: **proposta, nada implementado**. Este documento acompanha o novo front
(`/planta/:slug/sinotico`), onde a rede aérea aparece desenhada e marcada como
"em breve". Nenhum arquivo do back foi alterado.

## O que o operador descreveu

| Planta | Carga 1 | Carga 2 |
|---|---|---|
| Barragem | 2 bombas de 30 CV. Painel com contator (K1) e chave manual. Chave em automático: o sistema decide pela faixa. Chave em manual: operador em campo. | Rede aérea com 2 poços artesianos. Outro contator (K2), comandado por um segundo canal do relé. |
| Piscinão | 1 bomba de 100 CV (irrigação do café). Só manual, pelos operadores em campo. | Rede aérea com 4 bombas (submersas de 7,5, 12,5 e 15 CV e centrífuga de 15 CV; ~50 CV, ~30 kW medidos com todas ligadas). Um contator, ligado ou desligado pelo sistema, no automático ou pelo operador no sistema. |

Os painéis dos poços ficam sempre em "ligar": energizou a rede, eles partem.

Concepção elétrica, como o operador descreveu em 05/12/2026 (é o que a cena do
sinótico desenha):

- Placas → inversores → QGBT.
- Do QGBT saem o BESS, a bomba e a rede dos poços.
- No QGBT ficam a automação, os contatores e toda a interligação. A automação
  recebe o comando do sistema e atua nos contatores.
- O BESS gera a referência e controla potência e rede. Ele comanda os inversores
  pela comunicação direta do logger com inversores e BESS.

## Como está hoje (levantamento rápido, a confirmar)

- O modelo é **uma carga por planta**: `bess_state` (`loadStatus`, `sonoffPower`,
  `loadHealth`, `cooldownUntil`, `pumpOnSecondsToday`), `bess_config`
  (`socMinDesliga`, `socMinReliga`, janela, `controlMode`, `cooldownAcao`) e
  `bess_sites` (`pumpCount`, `pumpPowerCv`, `mqttTopic`).
- `decideAction` devolve uma decisão por planta. É caminho crítico protegido
  (CLAUDE.md §14).
- O relé da Barragem é lido em `waveshare.ts` (só leitura). O mapa nomeia apenas
  o canal 1 (`pumpRelayChannel`) e a entrada 1 (`contactorAuxInput`), mas a
  leitura já traz os 8 canais em `relays`.
- `WAVESHARE_HOSTS` só tem a Barragem. No Piscinão não há relé supervisionado.
- A escrita no relé (Fase 2) ainda não existe e depende de autorização explícita
  (DECISION-CAMINHO-2 §4).

Não li `control-engine.ts` e `poll-scheduler.ts` por inteiro. Antes de qualquer
edição, esse levantamento precisa ser refeito com o código aberto.

## Caminho sugerido, em etapas pequenas

Cada etapa é independente, aditiva e pode parar ali.

1. **Só leitura do segundo canal (Barragem).** Nomear no mapa o canal e a
   entrada da rede aérea e devolver em `liveWaveshare` `load2RelayClosed` e
   `load2ContactorConfirmed`. Não toca controle nem banco. O front troca o
   "em breve" por estado real de K2.
2. **Cadastro das cargas.** Tabela nova `bess_loads` (planta, chave, nome,
   canal do relé, entrada de retorno, quantidade, potência, se o sistema
   comanda) e `bess_load_state` (estado, conferência, cooldown, tempo ligado
   hoje). As colunas atuais continuam valendo como a carga 1, sem migração de
   comportamento.
3. **Faixa própria da carga 2, em sombra.** Uma função pura separada, com a
   mesma regra linear da carga 1 (desliga no limite inferior, religa no
   superior, dentro da janela), sem projeção nem margem. Primeiro só registra o
   que faria, por pelo menos duas semanas. `decideAction` não muda.
4. **Comando da carga 2.** Escrita no relé para o canal da rede, rota admin
   `bess.commandLoad({ slug, load, action })`, com cooldown e registro em
   `bess_actions`. Só depois do teste em campo e com autorização explícita.
5. **Conferência por carga.** Estender a "Saúde da Bomba" (`load-monitor.ts`)
   para a rede: comando ligado sem o degrau de consumo esperado vira aviso
   (um poço que não partiu).

## O que preciso saber antes de escrever qualquer diff

1. Em qual canal do relé está o K2 da Barragem, e se há contato auxiliar do K2
   numa entrada digital.
2. Se a posição da chave manual/automático do painel das bombas chega a alguma
   entrada digital. Sem isso o sistema não sabe quando o operador assumiu.
3. No Piscinão: qual equipamento vai comandar o contator da rede aérea e como
   ele será lido.
4. A faixa da rede aérea em cada planta (desliga, religa, janela) e a potência
   aproximada de cada poço.
5. Qual carga sai primeiro quando a bateria baixa: a rede ou as bombas.

## Riscos

- Qualquer mudança em `decideAction`, `pollSite` ou `pickPollInterval` pode
  ligar ou desligar bomba real. Por isso a carga 2 fica fora deles nas etapas
  1 a 3.
- Duas cargas com faixas próximas podem alternar entre si. A etapa em sombra
  existe para medir isso antes de atuar.
