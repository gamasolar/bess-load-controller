# Publicar o front E no servidor

Roteiro para quem executa no `gamaserver` (pull request 1, ramo `front-e`).

**Autorização.** Fernando autorizou em 23/12/2026 a publicação em janela fora do horário de operação, com merge, build e reinício feitos no servidor. O horário do reinício é combinado com ele antes (CLAUDE.md §12).

## O que muda no servidor

- Só o front (`client/`) e três linhas de `server/tools/beta-healthcheck.ts`, que passa a conferir `/planta/<planta>` no lugar de `/scada/<planta>`.
- Sem migração de banco, sem mudança no `.env`, sem dependência nova. Laço de controle (§14) intocado.
- O build e o reinício deixam o painel instável por cerca de um minuto. As bombas não dependem dele: quem liga e desliga é o controlador da usina.
- Os fronts antigos saem. `/`, `/tablet`, `/scada…` e `/planta/<planta>/sinotico…` passam a levar ao front E.

## 1. Antes de mexer

```bash
cd /opt/bess-dashboard
git status --short
git fetch origin
git log --oneline origin/main..HEAD   # commits locais ainda não enviados
git log --oneline HEAD..origin/main   # o que há no GitHub e não aqui
```

**Pare e avise o Fernando** se o `git fetch` pedir usuário e senha (o repositório passa a ser privado; o servidor precisa de credencial para ler) ou se houver alteração não commitada ou commit local em arquivo que o pull request remove (`client/src/pages/Home.tsx`, `Plant.tsx`, `PlantScene*.tsx`, `Scada.tsx`, `Tablet.tsx`, `pages/cena/`, `components/v2/`, os CSS `cockpit`, `plant`, `scada*`). O merge daria conflito e o trabalho local se perderia.

Confira que a conferência automática do pull request está verde (aba Checks do PR 1, ou `gh pr checks 1`).

Guarde o ponto de volta, fora da pasta do repositório:

```bash
git rev-parse HEAD | tee "$HOME/bess-antes-front-e.commit"
rm -rf "$HOME/bess-dist-antes-front-e" && cp -a dist "$HOME/bess-dist-antes-front-e"
```

## 2. Merge (não muda nada no ar)

```bash
gh pr merge 1 --merge          # ou pelo botão "Merge pull request" no GitHub
git pull --ff-only origin main
```

Sem o `gh` no servidor, com o `main` local igual ao `origin/main`: `git merge --no-ff origin/front-e` e `git push origin main`.

Isso só troca o código-fonte em `/opt/bess-dashboard`. O serviço roda o que está em `dist/`, que continua igual.

**Atenção:** depois do merge, o `main` já tem o front novo. Qualquer build feito por outro motivo publica junto.

## 3. Build e reinício, no horário combinado

**O build já troca o front, antes do reinício.** O serviço entrega os arquivos de `dist/public` direto do disco, e o build esvazia essa pasta e escreve a nova. Enquanto o build roda (cerca de um minuto) o painel pode abrir quebrado; quando termina, quem abrir o painel já recebe o front novo. Por isso os dois passos vão juntos, dentro da janela.

```bash
pnpm install --no-frozen-lockfile
pnpm build
ls dist/index.js dist/public/e/barragem.webp dist/public/e/piscinao.webp
sudo systemctl restart bess-dashboard
sleep 5
systemctl is-active bess-dashboard
sudo journalctl -u bess-dashboard -n 40 --no-pager     # sem stack trace
```

Se o build falhar, `dist/` pode ter ficado pela metade: volte pelo passo 6 antes de investigar.

## 4. Conferir no servidor

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:3010/planta/barragem                      # 200
curl -s -o /dev/null -w "%{http_code} %{size_download}\n" http://127.0.0.1:3010/e/barragem.webp     # 200 310884
curl -s http://127.0.0.1:3010/api/auth/status                                                       # JSON
curl -s 'http://127.0.0.1:3010/api/trpc/bess.liveSmartlogger?batch=1&input=%7B%220%22%3A%7B%22json%22%3A%7B%22slug%22%3A%22barragem%22%7D%7D%7D' | head -c 400
```

A última linha deve trazer `"ok":true` e `ageMs` de poucos segundos.

Esses testes só dizem que o serviço subiu e entrega os arquivos. Qualquer endereço devolve 200 com a casca do aplicativo, então **eles não provam que as telas desenham**. Isso é o passo 5.

Dois minutos depois do reinício, a checagem de sempre (silenciosa quando está tudo bem; manda WhatsApp ao grupo se achar problema que persiste):

```bash
set -a; . ./.env; set +a; pnpm tsx server/tools/beta-healthcheck.ts
```

## 5. Conferir no navegador (Fernando)

Feche e abra de novo a aba ou o aplicativo instalado: a versão antiga fica guardada até isso.

- `/` abre a Barragem, com a frase de estado no título e o selo "Ao vivo · leitura das HH:MM" na hora certa.
- Bateria, inversores e consumo batem com o aplicativo do fabricante.
- "Irrigação hoje" bate com o que as bombas rodaram.
- Botão Esquema; troca para o Piscinão; tema claro e escuro.
- Histórico: os gráficos aparecem **com cor** nas linhas e barras. É o único ponto nunca visto com a biblioteca de gráficos real.
- Medições, Equipamentos, Regras.
- No celular, em pé: o desenho de celular.
- Câmeras e Configurações abrem como antes.

## 6. Voltar atrás

Em segundos, sem mexer no git:

```bash
cd /opt/bess-dashboard
rsync -a --delete "$HOME/bess-dist-antes-front-e/" dist/
sudo systemctl restart bess-dashboard
```

O `rsync` repõe o conteúdo sem apagar a pasta `dist` em si. Não troque por `rm -rf dist`: o serviço enxerga essa pasta por um ponto de montagem próprio e só acharia a nova depois do reinício.

Isso devolve a versão anterior, mas o `main` continua com o front novo. Para a volta valer nos próximos builds:

```bash
git revert -m 1 <commit do merge>
git push origin main
pnpm build && sudo systemctl restart bess-dashboard
```

## 7. Depois

- Comente no chamado o que foi feito, o horário e o resultado dos passos 3 a 5.
- Com uma semana sem problema, apague `~/bess-dist-antes-front-e` e `~/bess-antes-front-e.commit`.
- O que ficou pendente está no CLAUDE.md §15 (tema das outras telas, dependências sem uso, fuso do "hoje", Fase 2 do comando).
