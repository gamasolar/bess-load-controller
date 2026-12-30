# CLAUDE.md — BESS Load Controller Dashboard

> **Para outro Claude (ou humano técnico) que abre este projeto pela primeira vez.**
> Última atualização: 2026-10-21 · Última sessão: **Sonoff da Barragem APOSENTADO** (morto desde 17/09). O **relé Waveshare** (`192.168.88.20`, Modbus TCP 502) virou o controlador da bomba; quem comanda hoje é o **Pi na planta**. O dashboard entrou em **supervisão só-leitura (Fase 1)**: lê o relé + retorno do contator, mostra no cockpit beta (`/scada`), e **aposentou o alarme `AUTOMACAO_OFFLINE`** do Sonoff (Barragem saiu de CRÍTICO). Alarmes novos: `RELE_OFFLINE`, `DIVERGENCIA_RETORNO`. `controlMode=AUTO` (inerte p/ atuação — o Sonoff está morto). **Fase 2 (dashboard comandar/reserva) pendente** (ver §4 2026-10-21). Nada do laço de controle (§14) foi tocado.

---

## 1. Sumário em 60 segundos

O que é: dashboard web (React + Express + tRPC + MySQL) que monitora 2 plantas BESS (Battery Energy Storage System) Huawei LUNA2000-215KWH e controla cargas elétricas (bomba d'água) via Sonoff/Tasmota MQTT, baseado no SOC (state of charge) das baterias lido da FusionSolar Northbound API.

Onde roda: VPS `gamaserver` (Ubuntu 22.04, AMD Ryzen 9 7900X), instalação direta no host (não-Docker), em `/opt/bess-dashboard`, porta interna **3010**, exposto via Cloudflare Tunnel em `https://bess.gamasolar.com.br`.

Status atual (2026-05-01): MVP v2 ativo (`USE_MVP_V2_CONTROL=true`). FusionSolar Northbound configurado. Controle automático da bomba operando: TURN_OFF quando `SOC ≤ socMinDesliga` literal, TURN_ON quando `SOC ≥ socMinReliga` + janela horária. Sem projeção, sem ETA, sem skip de inverter. Polling fixo (15min normal, 1min crítico). Coulomb counting de fallback se API offline > 30min com histórico ≥6 leituras pós-manobra.

Quem usa hoje: 1 usuário admin (`fernando@gamasolar.com.br`). `ALLOW_SIGNUP=false` — só admin cria contas via banco direto.

---

## 2. Stack & arquitetura

```
┌──────────────────────────┐
│  Browser do usuário      │
└──────┬───────────────────┘
       │ HTTPS
       ▼
┌──────────────────────────┐
│  Cloudflare Edge (TLS)   │
└──────┬───────────────────┘
       │ tunnel (QUIC)
       ▼
┌──────────────────────────┐
│  cloudflared @ gamaserver│
│  → ingress bess.* → :80  │
└──────┬───────────────────┘
       │ HTTP localhost:80
       ▼
┌──────────────────────────┐
│  nginx (sites/bess)      │
│  listen 127.0.0.1:80     │
│  proxy_pass → :3010      │
│  X-Forwarded-Proto: https│ (hardcoded — ver §10)
└──────┬───────────────────┘
       │ HTTP localhost:3010
       ▼
┌──────────────────────────┐
│  Node 22 / Express / tRPC│
│  systemd: bess-dashboard │
│  user: gama              │
│  working dir: /opt/...   │
└─┬──────────┬─────────────┘
  │          │
  │          ▼ MQTT (mqtt://92.112.179.225:1883)
  │     ┌────────────────────────┐
  │     │ Mosquitto remoto       │
  │     │ srv769185 (systemd)    │
  │     │ ↕ Sonoff Barragem      │
  │     │   topic: bess_sonoff   │
  │     │   client-id DVES_65A7F8│
  │     └────────────────────────┘
  │
  ▼ MySQL local (3306)
┌──────────────────────────┐
│ db: bess_dashboard       │
│ 10 tabelas (users,       │
│ bess_sites, bess_state,  │
│ bess_readings, ...)      │
└──────────────────────────┘
```

**Stack:**
- Front: React 19 + Tailwind 4 + shadcn/ui + Recharts + wouter
- Back: Express 4 + tRPC 11 + Superjson
- DB: MySQL 8 via Drizzle ORM
- Build: Vite 7 + esbuild
- Pkg: pnpm 10 (lockfile regenerado pós-migração)
- Auth: bcryptjs + jose (JWT HS256, 1 ano)

**Origem:** projeto desenvolvido originalmente na plataforma Manus, **migrado para self-hosted** (vide §4 e `MIGRATION-CHANGELOG.md`).

---

## 3. Mapa do servidor

| Caminho | O quê |
|---|---|
| `/opt/bess-dashboard/` | código (owner `gama:gama`) |
| `/opt/bess-dashboard/.env` | secrets (chmod 600) |
| `/opt/bess-dashboard/dist/` | build de produção (servido pelo Express) |
| `/opt/bess-dashboard/storage-data/` | PDFs de relatórios (cresce no tempo) |
| `/etc/systemd/system/bess-dashboard.service` | unit (User=gama, Restart=always, hardening) |
| `/etc/nginx/sites-enabled/bess` | reverse proxy (loopback only) |
| `/etc/nginx/sites-available/bess` | mesma coisa, fonte do symlink |
| `/etc/cloudflared/config.yml` | ingress do tunnel (compartilhado com sigas/helios/nexus/etc) |
| `/etc/cloudflared/config.yml.bak-2026-04-24-2329` | backup pré-mudança (não apagar até estabilizar) |
| `/var/log/nginx/bess_access.log` `bess_error.log` | logs nginx do site |
| `journalctl -u bess-dashboard` | logs do dashboard |
| `srv769185:/var/log/mosquitto/mosquitto.log` | **log do broker MQTT** — quem conectou/caiu e por quê. Epoch UTC; `mosquitto.service` é nativo (não Docker) |
| `srv769185:/etc/mosquitto/conf.d/bess.conf` | config do broker (listener 1883 + websockets 9001, `password_file`) |
| MySQL `bess_dashboard` | banco principal |
| MySQL user `bess_user@localhost` | acesso DB (senha no `.env`) |

**Outros serviços rodando na mesma VPS** (não tocar a menos que necessário):
- nginx + cloudflared servindo: `sigas`, `helios`, `nexus`, `cafeespecial`, `ssh`
- ~22 containers Docker (helios-*, gama-*, cafe-*, evolution-*)
- MySQL com bancos: `helios_gama`, `nexusgd`, `bess_dashboard`
- PostgreSQL: `nexusgama` em container `gama-db`

---

## 4. Histórico (timeline curta)

| Data | Sessão | Escopo |
|---|---|---|
| 2026-04-21 (Manus) | Build original | Dashboard React + tRPC + Drizzle/TiDB rodando em Manus |
| 2026-04-22 | Migração self-hosted | Auth OAuth → email/senha local; storage S3 → fs local; Forge notifications → Telegram; remoção de plugins Manus, AWS SDK, llm/imageGeneration/etc. Ver `MIGRATION-CHANGELOG.md`. |
| 2026-04-22 (mais tarde) | Fix FusionSolar device-IDs | Descoberta: API rejeita IDs curtos (`54174514`) que aparecem na URL do portal. Correção: usar IDs longos (`1000000054174514`) do campo `id` do `getDevList`. Edição cirúrgica em `server/fusionsolar.ts`. |
| 2026-04-24 | Deploy em gamaserver | MySQL `bess_dashboard` + user, código em `/opt`, `.env`, build, migrations, systemd, nginx, cloudflared, DNS via `cloudflared tunnel route dns`. |
| 2026-04-24 | Bugfixes pós-deploy | (a) `app.set('trust proxy', 1)` em `server/_core/index.ts`; (b) nginx `X-Forwarded-Proto $scheme` → `https` hardcoded (cloudflared sempre HTTPS); (c) `auth.me` redact de `passwordHash`. |
| 2026-04-26 | Credenciais FusionSolar Northbound | `FUSIONSOLAR_USERNAME=gamasolar_bess` no `.env`. SOC real fluindo. |
| 2026-04-29 | MVP v2 + features adaptativas | Implementado control-engine + poll-scheduler. Adicionados 3 commits adaptativos: `cf18fab` (projeção SOC futuro), `8196dfc` (ETA-based polling), `dc3a52e` (skip getInverterRealKpi). Cada um tentou mitigar incidente do dia anterior. |
| 2026-04-30 | Incidente Barragem | Flapping da bomba (4 ciclos ON/OFF em 45min) + storm de 407 (308 em 24h) + 30min sem visibilidade de PV/load. Causas: histerese assimétrica entre TURN_OFF projetivo e TURN_ON literal; watchdog antecipava polls quebrando rate limit do Huawei. |
| 2026-05-01 | Refactor de reversão | `DECISION-RESPECT-CONFIG.md` (Fernando) decidiu reverter ao MVP. Commits: `8c90eb7` (skip), `3c8611d` (projeção+margem), `55ab367` (ETA+watchdog), `72eb31a` (soc-estimator filtra por estado da bomba e retorna null sem histórico). 61 testes unitários verdes. |
| 2026-05-07 | Sessão extensa (8h+) | (a) Diagnóstico do incidente 05/02 (Black Start manual presencial — Auto Black Start nunca funcionou desde commissioning); descoberta arquitetural: LUNA2000-215-2S10 + SmartLogger3000 sem STS/Backup Box é arquitetura on-grid Huawei sendo operada off-grid puro. (b) INV1 da Barragem trocado fisicamente (novo devId `1000000055696640`, ESN `6T2529034582`); DB atualizado com 2 inversores ativos. (c) Rate limit FusionSolar: `API_CALL_DELAY_MS` 10s→70s (separa janelas `getBatteryRealKpi` e `getInverterRealKpi`). (d) Stage 1/2 polling implementado e revertido conscientemente (latência 1min < ruído BMS de 4pp = 25× maior). (e) NOPASSWD sudoers configurado (`gama` → `systemctl restart bess-dashboard` sem senha). (f) Feature DECISION-OVERSHOOT-COMPENSATION implementada em 6 etapas atômicas (schema → decideAction → log → UI → testes → validação): coluna `overshootFactor` adicionada, lógica de compensação proporcional `socMinDesliga + |batteryPower|*factor` aplicada APENAS na regra TURN_OFF AUTO, log condicional `[ControlEngine]` em poll-scheduler, campo configurável em `ConfigModalV2`, 5 testes novos (34/34 passing em control-engine), CLAUDE.md atualizado. (g) Investigação retroativa do TURN_OFF de 05/07 07:55 (SOC=20 com smd=22) revelou padrão NÃO previsto: overshoot do BMS LFP ocorre DURANTE a operação (não só pós-OFF como hipótese original assumia), invalidando parcialmente a fórmula linear `|bat|*factor`. Decisão final: feature fica dormente (`factor=0` nas duas plantas), disponível pra ativar quando houver dados melhores. (h) Investigação de histerese matinal (30 dias): `socMinReliga=35` atinge em 93% dos dias mas atrasa religa pra >9h em 5/6 casos — viola restrição operacional do operador (bomba precisa ligar até 8-9h). Decisão: manter Barragem em 20/30 conforme configurado pelo operador. (i) Conta secundária `projetos@gamasolar.com.br` (`userId=13`) identificada como segunda conta admin do operador (legítima). |
| 2026-08-30 | Incidente Sonoff offline + alarme de conectividade | (a) Sonoff da Barragem (`DVES_65A7F8`) fora do ar desde **29/08 23:54** — 16h sem alarme nenhum. (b) Diagnóstico pelo log do broker: `closed its connection` (FIN ordenado no TCP), **não** `exceeded timeout` — descarta queda de energia; e **zero tentativas de reconexão** desde então. Telemetria FusionSolar ininterrupta e carga residual (~90 W) inalterada antes/depois ⇒ planta com energia e internet OK. Causa isolada no dispositivo/Wi-Fi local. (c) Contraste com 26/08 02:30-04:21: 6× `exceeded timeout` reconectando de IPs diferentes (CGNAT Starlink) = instabilidade de link real; depois ficou **3 dias seguidos online**. (d) Bomba operada manualmente na planta (carga 47 kW a partir de 30/08 14:08 com Sonoff OFF). (e) Barragem → `controlMode=MANUAL` (parava ~120 tentativas falhas/dia); proteção BLACKOUT segue ativa por vir antes do guard MANUAL em `decideAction`. (f) Implementado `server/connectivity-alarm.ts` — alarmes `SONOFF_OFFLINE` (15min) e `MQTT_BROKER_OFFLINE` (5min), 18 testes. |
| 2026-09-17/18 | Incidente bomba presa em ON + Black Start | (a) Automação caiu **17/09 09:18** com a bomba LIGADA; alarme `AUTOMACAO_OFFLINE` abriu 09:33 (funcionou) mas ninguém viu — Telegram ainda ausente. Bomba rodou 10h; à noite bateria a −47 kW, ~30 pp/h. (b) Operador desligou o BESS pelo app FusionSolar a 26% (19:35). **Não é estado de estacionamento seguro:** na manhã de 18/09 o BESS estava em proteção, telemetria cega desde 03:57, e foi preciso ir ao local apertar Black Start; quando voltou (12:43) o SOC estava em **9%**. (c) Sonoff reiniciado presencialmente **não voltou** — diferente de 30/08; dispositivo dado como morto. Bomba passou a operação manual. (d) Log do broker das madrugadas: 17 quedas `exceeded timeout` em 16/09 com **10 IPs públicos distintos** (Starlink/CGNAT) e reconexão em 1–13 s ⇒ link piscando; a FusionSolar não enxerga quedas <2 min. Ver [[bess_incidente_2026-09-17]]. |
| 2026-10-03 | Mapa Modbus do SmartLogger | Operador obteve o "SmartLogger ModBus Interface Definitions" Issue 47 (PDFs em `gdrive:TI/CLAUDE SERVIDOR/arquivos bess`). Lido na íntegra; virou `docs/huawei/SMARTLOGGER-MODBUS.md`, `server/smartlogger-map.ts`, cliente Modbus TCP só de leitura (`server/modbus-tcp.ts`), leitor (`server/smartlogger.ts`), sonda de campo (`server/tools/smartlogger-probe.ts`) e 57 testes contra um SmartLogger simulado. **Não ligado à produção.** SOC em `40515` (0,1 %), potência do ESS em `40392`/`40507`. Achados: black start remoto existe no mapa (`44360`–`44362`, não validado); `41947` pode desligar a planta se o mestre Modbus cair. |
| 2026-10-03 | Telemetria completa + página da planta | Captura do pacote bruto da FusionSolar por equipamento (`telemetry_devices`/`telemetry_samples`, sem chamada extra; `TELEMETRY_CAPTURE=off` desliga), API `telemetry.site`/`telemetry.history`, página `/planta/:slug` em abas com estilo próprio (`client/src/pages/Plant.tsx`, `plant.css` escopado em `.plant`) e alarmes do fabricante (`server/huawei-alarms.ts`). Vídeo leve da abertura: `storage-data/sites/<id>.hero.mp4` + `.hero.jpg`, gerados à mão com ffmpeg (refazer se trocar o vídeo). Achados: Piscinão com baterias em 93 % e 70 %; a nuvem não entrega temperatura/tensão do ESS. |
| 2026-10-17 | Visita à Barragem + alertas + câmeras | (a) Rede da usina no ar (MikroTik + WireGuard pela VPS, Waveshare, Pi com `sl-logger` e guarda mínima, SmartLogger com Modbus TCP) — detalhes na memória `bess_barragem_rede_2026-10-17`. (b) Alertas de energia (`server/energy-alarm.ts`) com saída WhatsApp pelo helio-relay (`WHATSAPP_*` no `.env`), apontados ao grupo "Bess Faz Boa Vista". (c) **Aba Câmeras**: tabela `bess_cameras` (migração `0021`), cliente ONVIF próprio (`server/onvif.ts`), go2rtc + ffmpeg 7 estáticos em `tools/` (não versionados) como processo filho do app em 127.0.0.1:1984, proxy autenticado `/api/camera/g/*`, páginas `/cameras` e `/cameras/:id` (PTZ, zoom, foco, limpador, holofote, IR, imagem, presets com miniatura). Túnel SSH até a câmera por cron (`tools/cam-tunnel.sh`) enquanto a rota do wg2 não é persistida. Câmera da Barragem: RTSP com senha de fábrica; HTTP/ONVIF sem autenticação efetiva; sessões RTSP demoram 1–2 min para liberar após reinício. |
| 2026-10-18 | Front das câmeras v2 + latência | (a) iPhone ficava em tela preta: Safari anuncia H.265 no MSE e não mostra; player passou a recusar `hvc1`. Codificador da câmera reconfigurado por ONVIF para **H.264** (sub 1080p/20 fps/2 Mbps, main 4K/6 Mbps); go2rtc só converte áudio (AAC 16 kHz). Cliente ONVIF cacheado por câmera (um toque = uma viagem). Latência medida câmera→servidor ≈ 0,7–1,1 s, igual sem o túnel: piso do codificador. WebRTC exigiria porta UDP aberta no roteador (o TURN do Helios não responde de fora). (b) Front refeito a partir de entrega externa (GPT, pacote demo): `client/src/components/camera/{types,motion,useMotion,PtzDial,Sheet,adapter}` — joystick de arrastar, controlador de movimento (parada em soltura/blur/aba oculta/resposta atrasada, keepalive 3 s), HUD sobre o vídeo, paisagem imersiva, gavetas Radix; `adapter.tsx` converte `trpc.camera.*` para o modelo de tela (porcentagens de imagem, IR auto/dia/noite, holofote em localStorage). Páginas e `cameras.css` substituídos (escopo `.cams`, margem negativa compensa o `<main>` do layout). Estado da câmera lido a cada 20 s (4–5 chamadas ONVIF por leitura). (c) **WebRTC ligado** (`CAMERA_WEBRTC_LISTEN=:8556`, `CAMERA_WEBRTC_CANDIDATES=92.112.179.225:8556` no `.env`; origem `ffmpeg:…#audio=opus`): funciona na LAN de imediato; pela internet via VPS: DNAT UDP/TCP 8556 → 10.20.0.2 (wg0) persistido no `PostUp` de `/etc/wireguard/wg0.conf` da VPS, e `ufw allow in on wg2 … 8556` no gamaserver (feito pelo operador em 18/10). Testado: par ICE pelo endereço público conecta (RTT 34 ms). Player pula para o vivo quando a fila passa de alvo+1 s. Sub-fluxo da câmera agora 1280×720/20 fps/1 Mbps/GOP 20. (d) **Precisão do PTZ** (WebRTC confirmado no celular, mas "controle não preciso"): medido que a câmera responde `Connection: close` e **descarta a conexão seguinte se ela chega antes de ~50 ms** (SYN só repetido 1 s depois: sem folga 5 de 8 comandos levavam ~1 s; com 50 ms, 0 de 8) — e as 5 leituras paralelas do estado caíam no mesmo buraco. `OnvifClient` ganhou **fila por câmera** (um comando por vez, folga `gapMs` 80 ms, PTZ/foco com prioridade): move/stop passaram de 0,15–1,4 s para 0,16–0,45 s (0 lentos em 50). Velocidades medidas (pan normalizado, 1 = 360°): v=1 ≈ 67°/s, 0,6 ≈ 41°/s, 0,3 ≈ 19°/s, 0,15 ≈ 4°/s, 0,05 = parado. Joystick agora **proporcional** (`dialSpeed`: piso 0,15 perto do centro até a velocidade escolhida na borda, curva quadrática, passos de 0,05) e o controlador manda a mudança de velocidade logo após o comando em voo (antes esperava o keepalive de 3 s); toque curto durante a parada anterior vira pulso (move+stop) em vez de se perder. Teste `onvif.test.ts` cobre fila/prioridade. (e) **Travamento às 09:00**: não era o app — a VPS (srv769185) satura em ~10 Mbit/s por sentido e o relay das 6 câmeras do Auto Posto Amaral ocupava 9 (ping da VPS a 400 ms até para a internet; vídeo da Barragem chegando a 0,1 Mbit/s). Resolvido tirando o APA da VPS: túnel WireGuard direto MikroTik APA → gamaserver (`wg-direct` 10.10.0.4, peer no wg1, rotas 192.168.11.0/24 e 10.0.0.0/24 por wg1 métrica 1 / wg2 métrica 10, failover por cron, `Table = off` nos dois confs). Roteiro completo em `docs/rede/APA-DIRETO-20261018.md`. Depois: VPS a 1,5 ms, Barragem a 0,87 Mbit/s. (f) **Barragem direto por WireGuard** (igual ao APA): `wg-direct` no MK da Barragem → gamaserver (wg1, MK = 10.10.0.5), câmera `192.168.88.253` acessada direto (banco `viaHost=NULL`), túnel SSH `cam-tunnel.sh` desativado. Ping da câmera 400→89 ms, ONVIF sem as travadas do gSOAP pelo túnel; atraso de base inalterado (piso do codificador XMeye + Starlink). Transporte do player voltou a **MSE por padrão** (WebRTC só opcional): no celular do operador o WebRTC desvia pela VPS em UDP e quase não conecta, enquanto o MSE vai em TCP pela Cloudflare e abre sempre. WebRTC ~1 s confiável dependia de encaminhar UDP 8556 no Deco; **feito em 18/10**: regra no Deco (UDP 8556 ext/int → 192.168.68.119), `ufw allow in on eno1 ... 8556/udp`, e `CAMERA_WEBRTC_CANDIDATES=92.112.179.225:8556,45.161.95.189:8556` (VPS + direto). Testado da VPS: UDP 8556 chega no servidor (6/6 pacotes). Risco avaliado com o operador (opção C): porta nova de mídia, sem login e só alcança o go2rtc — bem menor que a exposição do MQTT. |
| 2026-10-19 | Câmeras: presets, áudio e falar | (a) **"Gravar vista" não salvava:** a XMeye tem 255 slots numerados e ignora o `PresetName` (devolve nome = número), então o filtro `name !== token` escondia tudo. Correção: nome e miniatura das vistas agora ficam em `features.savedPresets` (por token) no nosso banco; `camera-api.ts` monta a lista disso, não da câmera; `presets.save` aloca o menor slot livre 1–255. (b) **Player não reconectava** em congelamento silencioso (MSE com WebSocket aberto não dispara `error`): `VideoStream.tsx` ganhou vigia de `currentTime` (reconecta só MSE/HLS após 6 s parado, 1×/10 s; **nunca** derruba o WebRTC — mexer nele causava pisca-pisca MSE↔WebRTC). `QUALITY_KEY` → v2 zera o "SD" de teste. (c) **Falar na câmera (canal de retorno):** confirmado por DESCRIBE ONVIF que a câmera oferece trilha `sendonly` PCMA/PCMU (trackID=5) e **não trava** o vídeo ao pedir o backchannel. Fluxo `camN_talk` separado (sem `backchannel=0`, gate `features.talk`), gancho `useTalk.ts` reusa o WebRTC do player com `media="microphone"` (apertar-e-segura, para no soltar/blur/aba oculta e desliga o microfone), botão "Falar" na barra. **Só pelo WebRTC** (PC/Wi-Fi); no 4G não conecta (sem IPv6 no servidor) e avisa. Câmera 1 marcada `features.talk=true`. Vídeo mantém `backchannel=0` intocado. (d) **Instabilidade de qualidade:** o fluxo principal estava em **4K** (`mainQuality=uhd`, 6 Mbps) — inviável ao vivo sobre Starlink: travava e o auto-reduce caía pro sub (480p), daí o "fica trocando 4K↔SD e no 4K reinicia". Posto de volta em **1080p** (`MAIN_SPECS.hd`, 3 Mbps) via ONVIF `setVideoEncoder("VideoEncodeMain", hd)` + `features.mainQuality=hd`; confirmado 1920×1080 real. 4K segue como opção manual. **Lembrete de cache:** build novo só aparece após fechar/reabrir a aba (PWA com service worker; vale pro botão "Falar" não aparecer até recarregar). (e) **IR/imagem davam `Unexpected token '<'`:** dois problemas somados. (1) `buildImagingSettingsXml` reenviava o bloco **inteiro** lido da câmera (`{...current,...patch}`), e a XMeye recusava os próprios elementos de volta — `Exposure`/`WhiteBalance` crus trazem prefixo `tt:` não declarado no envelope ("syntax error in element 'tt:Mode'") e o `Defogging` tinha valor que ela não revalida. Correção: declarar `xmlns:tt` no `<ImagingSettings>` **e** passar a enviar só os campos do `patch` (ONVIF aceita parcial com `ForcePersistence`); testado 200 em irCut AUTO/OFF/ON com brilho/contraste preservados. ⚠️ A câmera aceita mas **reporta sempre irCut=AUTO** (parece só honrar o IR automático). (2) O erro virava HTML porque o **Cloudflare troca respostas 5xx pela página de erro dele**; `run()` passou a mapear `OnvifError` para **422 UNPROCESSABLE_CONTENT** (4xx passa direto), então a mensagem real da câmera chega na tela. (f) **"Falar" ficava em "Conectando" pra sempre:** o `video-rtc.js` só marca `pcState=OPEN` quando **recebe** mídia, e o talk só **envia** o microfone; `useTalk` passou a detectar por `pc.connectionState === "connected"`. (g) **Holofote recusava desligar** ("câmera recusou: SOAP-ENV:Sender"): a XMeye é **sensível à caixa e inconsistente** — anuncia `tt:Lamp|Off` mas só aceita `tt:Lamp|OFF` (maiúsculo), enquanto o Wiper é o contrário (`tt:Wiper|Off` ok, `OFF` falha). Corrigido `features.aux` da câmera 1 (`tt:Lamp|OFF`) **e** rede de segurança no handler `aux`: se a câmera recusa o caso anunciado, repete uma vez com a caixa do sufixo trocada (sobrevive a re-probe). |
| 2026-10-21 | Front beta (correções) + Waveshare Fase 1 (supervisão) + Sonoff aposentado | (a) **Service worker (PWA) corrigido:** navegações a `/api/` e `/storage/` fora do `navigateFallback` (abrir manual em nova aba devolvia a casca do app em vez do PDF) via `navigateFallbackDenylist`; arquivos de manual/câmera em **NetworkOnly** sem o timeout de 5s do `/api/` (snapshot da câmera pela Starlink passava de 5s → imagem quebrada); card da câmera usa `frame.jpg` (109 KB) no lugar de `photo.jpg` (420 KB). Em `vite.config.ts` + `Scada.tsx`. (b) **Sonoff da Barragem APOSENTADO no dashboard; relé Waveshare (`192.168.88.20`) é o controlador supervisionado.** Novos: `server/waveshare.ts` (SÓ-LEITURA FC01 relés / FC02 entradas / FC03 modo+versão; `readRelaySnapshot`), `server/waveshare-live.ts` (lê a cada 10 s em memória; sweep 30 s abre/fecha `RELE_OFFLINE` [crítico, 15 min sem resposta] e `DIVERGENCIA_RETORNO` [aviso]); FC01/FC02 adicionados em `modbus-tcp.ts`; endpoint `bess.liveWaveshare`; boot em `_core/index.ts`. `.env`: `WAVESHARE_HOSTS=barragem=192.168.88.20` (`WAVESHARE_LIVE=off` desliga; `WAVESHARE_CONTACTOR_AUX=<slugs>` quando a DI do retorno for cabeada). `sweepConnectivityAlarms` pula e fecha o `AUTOMACAO_OFFLINE` do Sonoff p/ sites com Waveshare → **Barragem saiu de CRÍTICO** (alarme id 1282, aberto desde 17/09, fechou). Cockpit mostra Controlador/relé/retorno; **botões de comando desabilitados** (Fase 1 só lê — `canCommand = !hasWave && sonoffOnline`; quem comanda é o Pi). (c) **Medido em campo:** relé fala **Modbus TCP na 502** (não RTU-sobre-TCP), aceita **≥5 conexões TCP simultâneas** (o leitor persistente do dashboard NÃO trava o Pi), modos Normal, versão `0x0064` (≠ `0x00C8` do manual → confere o quadro Flash ON antes de escrever). Relé fechado mas carga ~10 kW (bomba cheia ~47 kW) ⇒ `loadHealth=FAILED` "não confirmada" (pré-existente: `loadStatus` congelado em "on" desde 17/09, não é erro de leitura). (d) Decisão: dashboard = **supervisão + reserva**, Pi primário (DECISION-CAMINHO-2 §4.2). **Fase 2 (comando STANDBY/failover) pendente:** Pi mandar heartbeat + confirmar Flash ON p/ fw `0x0064` + janela de teste controlada (relé já no contator, 1ª escrita move a bomba) + cabear retorno do contator numa DI. Nada do laço de controle (§14) tocado. Ver [[bess_waveshare_relay_b_manual]]. |
| 2026-11-06/08 | Piscinão: rede + relé + engenharia da partida | (a) Rede do Piscinão no ar (MikroTik+WireGuard direto, LAN `192.168.89.0/24`, Waveshare `.20`, Pi `.253`, SmartLogger `.252`) — memória `bess_piscinao_rede_2026-11-06`. CH1 do Waveshare ligado ao contator e **comutação validada por túnel** (FC05 fecha/abre, FC01 confirma, BESS tranquilo). (b) **Diagnóstico da bomba de 100 CV que não parte** + referência de engenharia fechada em `docs/engenharia/PARTIDA-MOTOR-MICRORREDE.md`: o limite da partida é a **corrente sustentada do PCS** (conversor da bateria), não kWh nem os SUN2000; os 2 PCS somam ~300 A mas o 100 CV pede ~400 A+ → estola (E62)/desarma. **Barragem é o contra-exemplo que prova a regra**: 1 PCS toca 2× 30 CV no soft **porque partem sequenciadas** e cada motor cabe. Solução = **VFD** (era o CFW11, quebrou); gerador em paralelo/transferência e 3º BESS analisados e descartados pra essa finalidade. Memória `bess_piscinao_partida_bomba_vfd_2026-11-06`. |
| 2026-12-22 | Front E: um front só | Sessão feita fora do servidor, em pull request (ramo `front-e`), sem deploy. (a) O front das plantas passou a ser um só, o **front E** (linha E do canvas de design do operador: identidade Gama, tema claro/escuro, foto com marcadores, unifilar, tempo de irrigação, mostradores separados). Fica em `client/src/pages/e/`. (b) **Removidos** os fronts anteriores e o que só eles usavam: `Home`, `Plant`, `PlantScene*`, `Scada` (cockpit beta), `Tablet`, a "Cena única" (`pages/cena/`), `components/v2/*` exceto `ConfigModalV2` e `motor-presets`, os CSS `cockpit/plant/scada*`, `public/sinotico`, `public/scada`, `public/plant-art`, `ErrorBoundary`, `LocationPicker`, `useServerClock`, `lib/report-pdf.ts`, `NotFound`, e os documentos `MVP-PLAN.md`, `MVP-PROMPT.md`, `PROGRESS-2026-04-27.md`, `CLAUDE-PROMPT.md`, `todo.md` (`MVP-SCOPE.md` ficou: é o documento que `DECISION-RESPECT-CONFIG.md` manda abrir). (c) `/` abre `/planta/barragem`; endereços antigos (`/tablet`, `/scada…`, `/planta/:slug/sinotico…`) redirecionam. (d) Alarmes com causa/ação do manual e a biblioteca de manuais, que só existiam no cockpit, foram para as abas Histórico e Equipamentos. (e) **Nada do servidor mudou**, fora o caminho conferido pelo `beta-healthcheck` (`/planta/<planta>`). Laço de controle (§14) intocado. Detalhes na §15. **Atenção:** este guia não foi atualizado entre 21/10 e 22/12 para o que foi feito no servidor nesse período (Cena única, regra do controlador da usina, horas de bomba, Cloudflare Access); para isso, ver `git log`. |
| 2026-12-24 | Revisão tela por tela com dados reais | Feita numa bancada só de leitura (consultas públicas vindas da produção, as protegidas calculadas por uma cópia do servidor, mutações recusadas). Corrigido: `scada-theme.css` (tema azul antigo) ainda era carregado depois de `index.css` e sobrescrevia as cores do E em Configurações/Login (removido); no Piscinão o K1 do Pi é da rede dos poços e a guarda só tem os poços (`regra-http` manda `bombas: null`; `ControllerRule.pumps` aceita null; tela, regra, próxima ação e Regras tratam planta só com poços; `CONTROLLER_RULE_HOSTS` ganha o Piscinão); contator fechado sem consumo vira aviso, sem fluxo; frequência/tensão 0 do inversor em espera = sem leitura; tentativas sem efeito do controle antigo do painel (Sonoff aposentado, centenas por dia) aparecem agrupadas como "Tentou desligar …, sem efeito" (`lib/acoes.ts`); manual do relé sem marca; tópico MQTT fora da tela; poços ligados no quadro usam o piso dos poços. Alertas de energia: planta sem bombas na regra segue sem a visão do controlador (como antes). |
| 2026-12-24 | Front E em todo o sistema | Câmeras entram na planta (`/planta/<planta>/cameras`, `ECameras.tsx`), com a mesma lógica de vídeo e comando de antes (`components/camera`). Configurações, Login e Convite passam para o desenho do E; tema global = cores do E, claro e escuro, seguindo a barra. Removidos `Cameras.tsx`, `CameraView.tsx`, `cameras.css`, `camera/Sheet.tsx`, `DashboardLayout*`, `ThemeContext`, a aba Personalização (`PersonalizacaoTab`, `BackgroundUpload`, `v2/motor-presets`) e os logos antigos (`logo.png`, `logo-full.png`). Só front. |
| 2026-12-24 | Cargas do Piscinão medidas + aviso dos poços | Levantamento com a leitura direta de 06 a 24/12 cruzada com as manobras da guarda: poços ≈ 14 kW, bomba de 100 CV 55–80 kW, só em dia útil. A regra "poços acima de 85 kW junto com a bomba" saiu das horas de bomba e da tela (a bomba sozinha chega a 101 kW). Achado: depois de uma queda rápida do contator (22/12 07:18, 23/12 07:00), os poços não religam sozinhos. Novo aviso `POCOS_SEM_CONSUMO` (só leitura, `POCOS_ALERT=off` desliga). Laço de controle (§14) intocado. |
| 2026-12-24 | Comando antigo (Sonoff/MQTT) removido do painel | O painel parou de mandar comando: o laço tentava desligar o Sonoff morto a cada leitura com SOC ≤ 25% (95 tentativas em 18/12, 128 em 19/12). Saíram `mqtt-tasmota.ts`, `mqtt-dispatch.ts`, `connectivity-alarm.ts` (alarmes `AUTOMACAO_OFFLINE`/`MQTT_BROKER_OFFLINE`), `load-monitor.ts` (`LOAD_FAILURE`), o laço v1 (`evaluateLoadControl`/`startAutoFetch`; `USE_MVP_V2_CONTROL` não escolhe mais nada), a sincronia de estado do Sonoff e a rota `bess.command`. Em `control-engine.ts`, **`decideAction` não mudou**; `applyDecision` agora só anota em `lastDecision` ("… não enviado: o painel não comanda a carga"), sem linha em `bess_actions`, sem `loadStatus`/cooldown. `pollSite` e `pickPollInterval` continuam fazendo as mesmas leituras (o bloco do monitor de carga saiu de dentro do `pollSite`; `loadHealth` passa a ficar nulo). Colunas do banco (`mqttTopic`, `sonoff*`, `loadHealth`) e a dependência `mqtt` no `package.json` ficaram (tirar a dependência exige regenerar o lockfile). Com isso o broker em `srv769185` não tem mais uso pelo painel. |
| 2026-12-24 | Rotas abertas fechadas | Rotas que mudavam o banco, chamavam a FusionSolar ou mandavam notificação aceitavam qualquer um, sem login: `configureSite`, `updateSoc` (o SOC manual entra na decisão do controle), `fusionsolarStatus`/`Discover`/`Fetch`/`Alarms`, `integrationStatus` (faz login na FusionSolar a cada chamada), `generateReport`, `generateAllReports` (manda o relatório pelo WhatsApp), `schedulerSettings`/`updateSchedulerSettings`. Agora são só admin; nenhuma é usada pelo front e nenhuma apareceu no log do nginx de 08 a 24/12. `simulateTick` (gravava leitura inventada no banco de produção) saiu. O servidor passa a escutar só em `127.0.0.1` (`LISTEN_HOST` troca); o nginx e as rotinas locais já usavam esse endereço. Leituras (`sites`, `getSiteStatus`, `live*`, etc.) seguem públicas: o `beta-healthcheck` usa `liveWaveshare`/`liveSmartlogger` sem login, e quem chega de fora passa pelo Cloudflare Access. Teste `server/rotas-abertas.test.ts`. |
| 2026-12-24 | Front E no celular | Sessão fora do servidor, em pull request (ramo `celular`), sem deploy. O operador viu no aparelho que a tela "ainda não estava legal". Levantado com o código em produção, em 320, 360, 390 e 430 px: (a) na tela Agora o menu ficava no fim de uma página de mais de duas telas e só tinha quatro seções (Medições e Equipamentos não eram alcançáveis dali); (b) nas outras telas as seções ficavam numa faixa no topo que cortava "Equipamentos" e escondia Câmeras e Regras; (c) dois cabeçalhos diferentes; (d) o desenho de 390 px era escalado, e em 360 px as letras caíam para 10 a 11 px; (e) no aplicativo instalado a página passava por baixo do relógio e do entalhe, e nada reservava a barra de gestos; (f) rótulo da regra cortado na esquerda, tabela das horas de bomba rolando mais de uma tela para o lado, janela de horário passando da tela em 320 px. Corrigido como descrito na §15 ("No celular"). Monitor (1100 px ou mais) conferido igual, pixel a pixel, fora as linhas animadas. **Não visto:** o vídeo da câmera e as abas de Configurações no celular, e nenhum aparelho real (só o navegador de ensaio; as áreas do relógio e dos gestos foram simuladas). |
| 2026-12-27 | Front E no celular: visual e uso | Sessão fora do servidor, em pull request (ramo `visual`, por cima do `celular`), sem deploy. O operador pediu melhorar o visual e a experiência de uso. No celular: marcadores da foto com o valor lido; anéis de sol, bateria e consumo com o caminho da energia andando; cargas em lista com etiqueta de estado, sem os botões desabilitados; cartões sem contorno e com sombra leve no tema claro; linha do tempo nas manobras; atalhos no Histórico; ponto de alarme no menu; trocar de tela começa no topo; forma da tela em cinza enquanto carrega. Corrigido o achado da revisão automática do pull request 11 (estado em texto cortado nas caixas do esquema). Monitor conferido igual. **Não visto:** aparelho real, vídeo da câmera, Configurações. |
| 2026-12-27 | Front E no celular: foto viva e detalhes ao toque | Mesma sessão e mesmo pull request (ramo `visual`), depois de o operador dizer que estava melhor mas tinha mais potencial. No celular: topo escuro de borda a borda em duas linhas finas (logo e tema; plantas em abas), foto de borda a borda com a energia andando sobre ela (das placas ao ponto da bateria e dali a cada carga, só com potência lida), marcadores ancorados no ponto do equipamento, foto escurecida à noite, frase e anéis num bloco que sobe sobre a foto, irrigação de hoje com sol, bateria e bombas no mesmo eixo de horas, e **folha de detalhes** (`EFolha.tsx`) ao tocar marcador, anel ou carga: cada inversor, cada bateria, consumo, e a carga com Ligar/Desligar desabilitados. Monitor conferido igual. **Não visto:** aparelho real, vídeo da câmera, Configurações. |
| 2026-12-27 | Câmera no celular: console | Mesmo pull request (ramo `visual`). O operador viu no aparelho que o vídeo ficava pequeno e que era preciso rolar a toda hora para comandar: a tela tinha quase 4 telas de altura, com o vídeo num cartão abaixo do título e os comandos empilhados embaixo. No celular a câmera aberta virou um console (§15, "Câmera no celular"): sem o topo, vídeo de borda a borda preso no alto, abas Mover, Posições, Recursos e Ajustes logo abaixo, círculo de movimento do tamanho da altura que sobra, opção de ampliar a imagem e, com o aparelho deitado, vídeo na tela inteira com os comandos e as posições por cima. Também pedida ao operador uma análise geral (o que serve ao cliente e o que serve ao técnico); dela saíram correções de área de toque e contraste. Monitor e tablet conferidos iguais. **Não visto:** aparelho real nem o vídeo de verdade (o ensaio usa uma foto parada no lugar do vídeo). |
| 2026-12-23 | Front E: autorização e roteiro de publicação | O operador autorizou publicar o front E em janela fora do horário de operação, com merge do pull request 1, build e reinício feitos no servidor (horário do reinício combinado com ele antes). Roteiro passo a passo, com conferência e volta atrás, em `docs/front/PUBLICAR-FRONT-E.md`. O operador decidiu também que o repositório no GitHub passa a ser privado. Até o reinício acontecer, o que roda em produção é o front anterior. |
| 2026-12-29 | Câmeras: cadastro conferido | O histórico de 17 a 19/10 fala da câmera XMeye da Barragem (`192.168.88.253`). O cadastro mudou depois disso, sem registro aqui. Hoje (`bess_cameras`): **1 "Reservatório"**, criada em 17/10 (a da visita à Barragem), aponta para o **Piscinão** em `192.168.89.251`, porta 80, desde 24/12. Não foi conferido se é o mesmo aparelho, levado de uma planta para outra. **2 "Casa de bombas"**, criada em 08/12, é a da **Barragem**: TP-Link Tapo C530WS em `192.168.88.246`, ONVIF na porta 2020, vídeo RTSP na 554, sem túnel (`viaHost` nulo), sem falar (`features.talk` falso). Conferido em 29/12 pela sonda só de leitura do pull request 13, com o vídeo ao vivo normal depois. Ela **não entrega as gravações do cartão** pelos caminhos que a sonda conhece: o ONVIF não anuncia gravação, busca nem reprodução (Perfil G), e a porta 34567 do protocolo nativo XM está fechada. O relógio dela batia com o do servidor. O que o histórico de outubro diz das manias da XMeye (presets por número, caixa de `tt:Lamp\|OFF`, conexão descartada antes de ~50 ms, irCut sempre AUTO) vale para a câmera 1, não para a da Barragem. |
| 2026-12-30 | Alarme do relé lido pelo controlador | Em 27/12 o relé do Piscinão sumiu da rede (o roteador não o vê em porta nenhuma; direto no roteador ele liga a 10 Mbit/s e cai), os relés voltaram abertos e a rede dos poços ficou aberta por três dias sem aviso: desde 24/12 o painel lê esse relé pelo Pi (`/rele.json`) e o `RELE_OFFLINE` só existia para a leitura direta. Novo `server/controller-relay-alarm.ts`: para as plantas de `CONTROLLER_RELAY_HOSTS` sem leitura direta, abre `RELE_OFFLINE` (crítico, mesmo tipo e limiar de 30 min da Barragem) quando o Pi responde que não leu o relé ou quando o Pi não responde, com texto diferente para cada caso; fecha quando o Pi volta a ler (inclusive alarme que ficou aberto de antes de um reinício). Não fala com o relé e não comanda nada. `CONTROLLER_RELAY_ALERT=off` desliga. Laço de controle (§14) intocado. Teste `server/controller-relay-alarm.test.ts`. |
| (futuro) | Caminho 2 | Modbus TCP direto no SmartLogger 3000 — depende de visita técnica. |

---

## 5. Decisões importantes (e por quê)

**Por que self-hosted em vez de continuar na Manus.** Manus era plataforma de prototipagem; sem isolamento, sem controle de deploy, não sustenta produção real. Migração tirou: OAuth Manus, S3 Forge, Forge Notifications, plugins Vite Manus, Umami analytics, ~6 arquivos `_core/*` não usados pelo BESS.

**Por que `email` como `openId`.** A coluna `users.openId VARCHAR(64) UNIQUE NOT NULL` veio do schema OAuth Manus original. Em vez de redesenhar a tabela, normalizamos email (lowercase trim) como `openId`. Custa zero migração de dados e mantém compatibilidade.

**Primeiro user = admin.** Lógica em `server/auth.ts:registerAuthRoutes`. Se `count(users) == 0`, força `role=admin` no registro. Subsequentes ficam `role=user`. Após bootstrap, `ALLOW_SIGNUP=false` no `.env` desabilita signup público.

**Por que MQTT broker remoto (`92.112.179.225:1883`) em vez de local.** O Sonoff físico na Barragem está configurado pra falar com aquele broker (no servidor `srv769185`; **processo nativo via systemd, NÃO Docker/Easypanel** — verificado 2026-08-30, `mosquitto.service` + `/etc/mosquitto/conf.d/bess.conf`). Mover o broker pro `gamaserver` exigiria reconfigurar Sonoff fisicamente, e ele tá em planta remota sem acesso fácil. **Trade-off aceito:** credenciais MQTT trafegam em texto puro pela internet pública (1883 sem TLS). Tratar quando virar prioridade — opções: TLS na 8883, mover broker via Cloudflare Tunnel TCP, VPN/Tailscale.

**Por que porta 3010 no Node.** A 3000 estava ocupada por outro projeto (Easypanel proxy / nexus PM2). 3010 é livre.

**Por que nginx local + cloudflared.** Cloudflared poderia falar direto com `127.0.0.1:3010`. Adicionamos nginx no meio porque: (a) consistência com outros sites do servidor (`sigas` usa nginx); (b) filtros de segurança (bloquear `/.env`, `/.git`); (c) headers explícitos. Custo: 1 hop extra de proxy. Aceitável.

**Por que `X-Forwarded-Proto: https` hardcoded em vez de `$scheme`.** O `$scheme` do nginx é `http` (cloudflared chama `http://127.0.0.1:80`). Mas o cliente original veio HTTPS pelo Cloudflare. Se mandarmos `http`, o Express em produção não marca cookie como `Secure`, e navegador rejeita `SameSite=None` sem `Secure`. Hardcode é seguro porque **só cloudflared chega nesse server block** (`listen 127.0.0.1:80`).

**Por que IDs longos FusionSolar.** A API Northbound `getDevRealKpi` retorna `EMPTY` quando chamada com o ID curto que aparece na URL do portal (`54174514`). Os IDs corretos são os do campo `id` retornado por `getDevList` (`1000000054174514`). Documentado em `MIGRATION-CHANGELOG.md` §9.

**SOC `source=unknown` é proteção, não bug.** Sem dados FusionSolar reais, `LoadControl.evaluateAndControl` recusa tomar decisão automática. Log típico: `[LoadControl] [AUTO] barragem: SOC ignorado — fonte="unknown"`. Vai sumir quando credenciais entrarem.

**Capacidade útil das baterias:** 200 kWh por bateria LUNA2000-215KWH (datasheet Huawei). Piscinão = 400 kWh úteis (2 baterias), Barragem = 200 kWh úteis (1 bateria). 1pp de SOC ≈ 4 kWh em Piscinão, 2 kWh em Barragem.

**A faixa configurada é a regra (decisão 2026-05-01).** Operador define `socMinDesliga` e `socMinReliga` na UI. Código respeita literalmente, sem inventar margens, projeções, ETAs ou skips. Bomba desliga em `SOC ≤ socMinDesliga`, religa em `SOC ≥ socMinReliga` (+ janela horária). A "inteligência" está em o operador escolher os valores certos. Histórico em `DECISION-RESPECT-CONFIG.md`.

**Por que removemos as features adaptativas (cf18fab, 8196dfc, dc3a52e).** Em 24-48h foram empilhadas 3 features pra resolver sintomas de incidentes anteriores. Resultado: interagiram causando flapping da bomba e cegueira em PV/load durante operação crítica. Custo da projeção: ~30% de capacidade útil sacrificada pra "proteger" contra overshoot do BMS — que é fenômeno físico não-linear (SOC pode saltar 5pp em 2min em SOC baixo), não pôde ser modelado por extrapolação de descarga linear. Lição: BMS overshoot resolve-se ajustando `socMinDesliga` na UI (ex.: 22-23) com base em medição empírica.

---

## 6. Estado atual (o que funciona / o que não)

✅ **Funciona:**
- Auth local, login navegador, JWT cookies (`Secure; HttpOnly; SameSite=None`)
- Frontend React carrega, /login, /, /site/:slug
- tRPC: auth.me, auth.logout, system.health, bess.*
- MySQL connection pool
- systemd com restart automático, nginx reverse proxy, Cloudflare Tunnel
- **FusionSolar Northbound** ativo, SOC + battery_power + pv_power + load_power fluindo
- **Controle automático MVP v2** Barragem: TURN_OFF/TURN_ON literais conforme `socMinDesliga`/`socMinReliga` da config
- **Polling fixo** 15min (intervaloPadrao) ou 1min (intervaloCritico em zona crítica)
- **Coulomb counting** fallback funcional se API offline > 30min com histórico ≥ 6 leituras pós-manobra
- **`triggerSitePoll`** força reagendamento imediato após mudança de modo/config/comando manual
- **INV1 da Barragem corrigido no DB** (2026-05-07): trocado fisicamente, `fusionsolarInverterIds` atualizado pra `["1000000055696640","1000000054174515"]` — 2 inversores ativos somando PV correto.
- **`API_CALL_DELAY_MS=70s`** (2026-05-07) mitiga rate limit Huawei: `getDevRealKpi` é 1 call/janela rolante 60s POR ENDPOINT, e battery+inverter usam o mesmo endpoint. 70s = 60s da janela + 10s de margem clock-skew.
- ~~**Alarmes de conectividade da automação** (2026-08-30)~~ **removidos em 2026-12-24** junto com o Sonoff: `server/connectivity-alarm.ts` + sweep em `routers.ts` (mesmo ciclo de 30s do sweep de divergência). Abre `SONOFF_OFFLINE` (CRITICAL) após 15min de dispositivo mudo e `MQTT_BROKER_OFFLINE` (CRITICAL) após 5min sem broker; fecha sozinho na volta. Marcador persistido em `bess_state.sonoffOfflineSince` (sobrevive a restart). Chama `notifyCriticalAlarm` → no-op enquanto Telegram não estiver configurado. **⚠️ SUPERADO na Barragem (2026-10-21):** o `sweepConnectivityAlarms` agora PULA e fecha o `AUTOMACAO_OFFLINE` para sites com relé Waveshare (`hasWaveshareController`) — o Sonoff foi aposentado; quem alarma a falta do controlador é o `RELE_OFFLINE` do Waveshare. O broker MQTT segue monitorado.
- **Supervisão do relé Waveshare** (2026-10-21, Fase 1 do Caminho 2): `server/waveshare.ts` (SÓ-LEITURA) + `server/waveshare-live.ts` leem o relé da Barragem (`192.168.88.20`, Modbus TCP 502) a cada 10 s em memória (`getRelayLive`), endpoint `bess.liveWaveshare`. Sweep de 30 s abre/fecha `RELE_OFFLINE` (CRITICAL, 15 min sem resposta) e `DIVERGENCIA_RETORNO` (WARNING; só com a DI do retorno cabeada via `WAVESHARE_CONTACTOR_AUX`). Mostra controlador/relé/retorno no cockpit beta `/scada`. **Não comanda a bomba** (quem comanda é o Pi); comandar pelo dashboard é Fase 2. Relé aceita múltiplos clientes — o leitor não atrapalha o Pi. `WAVESHARE_LIVE=off` desliga.
- **Feature de compensação de overshoot BMS** (2026-05-07) implementada e dormente: campo `bess_config.overshootFactor` com default 0; ativo só com factor>0 via UI. Ver §14.

❌ **Não funciona ainda (pendente):**
- Telegram notifications → falta `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`
- Sonoff no Piscinão (não existe hardware ainda)
- Tela de "trocar minha senha" (não foi implementada — workaround é via SQL com bcrypt)
- **Auto Black Start nunca funcionou desde commissioning.** Arquitetura LUNA2000-215-2S10 + SmartLogger3000 sem STS/Backup Box é on-grid pela Huawei, sendo operada off-grid pura. Hipótese: cabeamento Enable+/Enable- ausente OU hardware incompleto pra essa modalidade. Black Start precisou ser feito manualmente presencial em 2026-05-02.

⚠️ **Conhecidos & não-resolvidos:**
- **Como ler a queda do Sonoff no log do broker** (`/var/log/mosquitto/mosquitto.log` em `srv769185`, timestamps em **epoch UTC**): `closed its connection` = FIN ordenado (dispositivo fechou — Wi-Fi perdido de forma detectada, reboot ou reconfiguração); `has exceeded timeout` = sumiu sem avisar (**queda de energia**, keepalive `k30`); `New connection ... as DVES_65A7F8` repetido de IPs diferentes = CGNAT do Starlink, link instável mas dispositivo vivo. A ausência de qualquer `New connection` significa que ele **nem tenta** — sem energia, sem Wi-Fi ou travado.
- **Broker MQTT exposto e sendo varrido.** Log de `srv769185` registra scanners recorrentes na 1883 (`ONYPHE` de 195.184.76.x, além de 165.232.131.160 e 137.184.191.212). A autenticação segura, mas a senha trafega em texto puro. Reforça a pendência de TLS/tunnel do §5.
- Mosquitto config duplicada em `srv769185` (`/etc/mosquitto/conf.d/bess.conf` duplica `password_file` e `persistence_location`). Broker subiu na raspa; pode não voltar em próximo reboot daquele servidor.
- Senha MySQL `bess_user` apareceu em chat (`<redacted — ver .env>`). Decisão Fernando 2026-04-25: NÃO rotacionar (fica no histórico mas a string não vai pro git). Rotacionar antes de produção crítica/se houver indício de uso indevido.
- Sonoff atual é **Sonoff Basic**, sem medição de energia (esperado-se POWR316D pelo código). Ligar/desligar funciona; telemetria de potência não vem.
- `[MqttSync] DIVERGÊNCIA barragem: sistema=on sonoff=OFF` aparece em log — resíduo de testes manuais antigos. MqttSync auto-corrige no próximo ciclo.
- Pasta `client/public/__manus__/debug-collector.js` (25KB) era resíduo Manus — **já removida** de `dist/` mas pode voltar se rebuildar do `client/`. Removí-la também de `client/public/` no próximo deploy.
- **BMS LFP apresenta dois fenômenos de overshoot:** (1) pós-desligamento clássico ~4pp; (2) durante operação prolongada em SOC baixo, saltos de 2-3pp em <3min — fenômeno (2) NÃO é capturado pela fórmula linear `|bat|*factor` da feature implementada. Documentado em investigação retroativa do TURN_OFF 2026-05-07 07:55.
- **Bug NaN em `server/fusionsolar.ts:397`** quando BMS retorna `ch_discharge_power=undefined` em proteção. Sistema fica cego pra readings durante proteção do BMS.
- **Operador opera com duas contas admin** (`userId=1` `fernando@` e `userId=13` `projetos@`). Ambas legítimas. Considera consolidar ou diferenciar nomes.

---

## 7. Pendências (em ordem de prioridade)

### 🔴 Urgentes (bloqueiam algo concreto)

1. **Rebuild + restart pós-bugfix do `auth.me`.** Edição em `server/routers.ts` foi feita via `sed` na sessão de 2026-04-24, mas `pnpm build` não foi executado depois. Sintoma: `auth.me` ainda retorna `passwordHash` no JSON. Comandos:
   ```bash
   cd /opt/bess-dashboard
   pnpm build
   sudo systemctl restart bess-dashboard
   ```
   Validar: `curl -s 'https://bess.gamasolar.com.br/api/trpc/auth.me?input=%7B%7D' -b /tmp/cookie.txt | grep -o passwordHash || echo OK`.

2. **Trocar senha MySQL `bess_user`** que apareceu em chat. Guia em §8 abaixo.

3. **Fix bug NaN em `fusionsolar.ts:397`.** Quando BMS entra em proteção, `ch_discharge_power=undefined` faz a fórmula `-undefined/1000 = NaN` e o sistema fica cego pra readings. Adicionar guard `?? null` antes da divisão. Sem isso, episódios de proteção BMS deixam o painel sem telemetria.

4. **Implementar `getAlarmList` polling periódico Huawei (5-10min) → `bess_alarms` com prefixo `HUAWEI_`.** Hoje só capturamos rate-limit; alarmes operacionais da Huawei (sobretemperatura, falha de inversor, BMS warning) não chegam. Endpoint já existe em `server/fusionsolar.ts:538`, falta integrar no scheduler. ✅ **Implementado 2026-10-03:** `server/huawei-alarms.ts` — uma chamada a cada 30 min para todas as plantas, tipos `HUAWEI_<código>`; cede a vez em zona crítica no máximo 2 rodadas seguidas (decisão do operador); falha na consulta não abre nem fecha nada; desliga com `HUAWEI_ALARMS=off`. **Formato real da resposta ainda não validado em produção.**

5. **Implementar alertas Telegram/WhatsApp via Evolution API.** ✅ **Parcial (2026-08-30):** a detecção de `Sonoff offline >15min` e `broker offline >5min` já existe e abre alarme em `bess_alarms` (visível na UI), chamando `notifyCriticalAlarm`. **Falta o canal de saída** — sem `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID` o `notifyOwner` é no-op, então o alarme só aparece pra quem abrir o dashboard. Ainda pendentes como detecção: telemetria parada >30min e SOC < threshold.

6. **Abrir chamado Huawei Partners sobre Auto Black Start** em LUNA2000-215-2S10 + SmartLogger3000 sem STS/Backup Box. SN `BT25A1551919`, FW `V200R024C00SPC410`. Modalidade off-grid pura nunca operou Auto Black Start desde commissioning — confirmar se faltou cabeamento Enable+/Enable- ou se hardware é insuficiente.

### 🟡 Importantes (não bloqueiam mas são qualidade)

7. **Mosquitto config duplicada em `srv769185`.** Cuidar antes de qualquer reboot daquela máquina. **Risco parcialmente refutado (2026-08-30):** o serviço reiniciou sozinho em **26/08 06:47** e subiu limpo (`Started mosquitto.service`, 4 dias de uptime desde então), então o medo de "não voltar no próximo reboot" não se confirmou. Conferido: `bess.conf` declara `listener`/`allow_anonymous`/`password_file`/`connection_messages` e o `mosquitto.conf` principal traz `log_dest` — não reconferi duplicação de `persistence_location`.

8. **Subir `intervaloCritico` na UI de 1min pra 2min (Barragem).** Em zona crítica com 1min × 2 calls/poll, estoura rate limit do Huawei (1 call por janela rolante de 60s, por endpoint, e `getBattery` + `getInverter` usam o MESMO endpoint `/getDevRealKpi`). Resultado: pv/load=NULL durante zona crítica + 407 nos logs. Fix da UI: subir `intervaloCritico` pra 2min. Custo: latência detecção sobe de 30s pra 60s mediano (~0.2pp em SOC ≈ irrelevante). **Não readicionar skip de inverter no código.**

9. **Bug raiz `loadStatus` dessincronizado pós-blackout** (`mqtt-sync.ts`). Após queda de energia, Sonoff volta em OFF mas `bess_state.loadStatus` continua ON. Alarmes DIVERGENCE abrem/fecham inconsistentemente. mqtt-sync auto-converge no próximo ciclo, mas timing/correção precisam ser auditados. **Não causado nem resolvido pelo refactor de 2026-05-01** — endereçar separadamente.

10. **Reconstruir histórico do drizzle-kit** pra refletir migrations ad-hoc aplicadas (`0009_add_password_hash`, `0011_users_invitations`, `0012_intervalo_noturno`, `0013_overshoot_factor`). Atualmente `_journal.json` rastreia só até `0010_mvp_v2_schema`, então `drizzle-kit generate` produz diff inflado (re-cria tabelas/colunas que já existem). Não bloqueia operação — time aplica SQL direto via `mysql` — mas dificulta uso futuro de `drizzle-kit` pra mudanças de schema. Estimativa: 1-2h em sprint específico de limpeza técnica, fora de pressão operacional.

11. **Corrigir/excluir 31 testes integração pré-existentes quebrados:** `bess.test.ts`, `energy-trend.test.ts`, `fusionsolar.test.ts`, `manual-soc.test.ts`, `reports.test.ts`. Necessitam setup de mocks de DB/env que não estão configurados. Não bloqueiam operação mas confundem CI/CD futuro. Estado em 2026-05-07: 206/237 passing, 31 falhando.

12. **Validação da feature overshoot compensation** (`DECISION-OVERSHOOT-COMPENSATION.md`): se ativar `overshootFactor>0`, coletar dados durante janela do doc (até 2026-05-21). **Atenção:** investigação retroativa de 2026-05-07 invalidou parcialmente a hipótese central (overshoot ocorre DURANTE operação, não só pós-OFF) — feature pode não ser ativada de fato. Decidir baseado em dados quando aparecer SOC baixo em condições controladas.

### 🟢 Médio prazo

12b. **Waveshare Fase 2 — dashboard comandar/reserva** (continuação da Fase 1 de 2026-10-21). Destrava com 4 coisas: (1) o **Pi mandar heartbeat** ao dashboard (hoje o `sl-logger` roda só a guarda mínima e não avisa a VPS); (2) **confirmar o quadro Flash ON** para o firmware do relé (reg `0x8000` = `0x0064`, não o `0x00C8` do manual — bibliotecas genéricas rejeitam FC05 não-booleano, montar à mão `01 05 02 00 0B B8`); (3) **janela de teste controlada** com o operador — o relé já está no contator, então a 1ª escrita liga/desliga a bomba de verdade (§12/§13: fora de pico, confirmado); (4) **cabear o retorno do contator** numa DI e setar `WAVESHARE_CONTACTOR_AUX=barragem` p/ o `DIVERGENCIA_RETORNO` funcionar. Modo STANDBY no `control-engine` (§14 — diff antes de editar): enquanto chega heartbeat do Pi, só registra; sem heartbeat 5 min, assume e escreve Flash ON; devolve quando o Pi volta. Ver DECISION-CAMINHO-2 §4.2/§4.4.
13. **Visita técnica à Barragem** pra: (a) habilitar Modbus TCP no SmartLogger 3000 (firmware V300R024C10SPC211 confirmado-suporta), (b) instalar Pi/Teltonika com tunnel reverso, (c) migrar SOC para leitura Modbus direta (Caminho 2 = solução definitiva pra rate limit). **Preparado em 2026-10-03:** mapa, leitor e sonda prontos — ver `docs/huawei/SMARTLOGGER-MODBUS.md` e `DECISION-CAMINHO-2.md`.
14. **Adicionar Sonoff (POWR316D) no Piscinão.**
15. **Trocar Sonoff Basic da Barragem por POWR316D** pra ter medição de potência da bomba.
16. **Página de "Alterar senha"** no frontend (atual é via SQL).
17. **Tela mostrando SOC estimado vs real** com badge de "fresh há X min" (depende de Caminho 1).
18. **Export CSV** de leituras para calibração offline.
19. **Investigar `[Notification] Telegram returned 401`** mesmo com TELEGRAM_BOT_TOKEN vazio. O `notification.ts` deveria fazer return early. Provavelmente bug no caminho de checagem — inspecionar log e corrigir.
20. **Considerar separar Starlink + roteador + auxiliares para circuito dedicado** (painel + bateria 100Ah, ~R$3-5k). Elimina ~150W consumo 24/7 da bateria principal e mantém observabilidade quando BESS entra em proteção. **Atualização 2026-09-17:** operador informa que Starlink/roteador já têm **nobreak** — a telemetria de fato seguiu por 8h após o BESS ser desligado. O que continua valendo: BESS desligado pelo app entra em proteção e exige Black Start presencial (§4, 18/09); o circuito dedicado não muda isso.
21. **Considerar consolidar contas admin do operador** (`userId=1` `fernando@gamasolar.com.br` e `userId=13` `projetos@gamasolar.com.br`) ou diferenciar nomes pra clareza nos logs (atualmente `bess_actions.metadata.userName` mostra "Fernando Lobo Praes" vs "Gama Solar" — segunda é genérica demais pra auditoria).

---

## 8. Comandos do dia-a-dia

```bash
# Logs em tempo real
sudo journalctl -u bess-dashboard -f

# Status
sudo systemctl status bess-dashboard

# Restart (após mudar .env ou rebuildar)
sudo systemctl restart bess-dashboard

# Deploy de nova versão
cd /opt/bess-dashboard
git pull   # se houver repo configurado
pnpm install --no-frozen-lockfile
pnpm db:push      # se schema mudou
pnpm build
sudo systemctl restart bess-dashboard

# MySQL — listar sites
sudo mysql bess_dashboard -e "SELECT id, slug, name, fusionsolarPlantCode FROM bess_sites;"

# MySQL — ver últimas leituras (depois de FusionSolar configurado)
sudo mysql bess_dashboard -e "
  SELECT s.slug, r.soc, r.batteryPower, r.source, r.createdAt
  FROM bess_readings r JOIN bess_sites s ON s.id = r.siteId
  ORDER BY r.createdAt DESC LIMIT 10;"

# (Removido em 2026-12-24: o painel não usa mais o broker MQTT nem o Sonoff.
#  Os comandos abaixo ficam só como registro; não há mais dispositivo respondendo.)
# MQTT — pingar broker remoto
mosquitto_sub -h 92.112.179.225 -p 1883 -u bess_user -P "$MQTT_PASS" \
  -t 'tele/bess_sonoff/LWT' -C 1 -W 5
# Esperado: Online

# MQTT — comandos manuais ao Sonoff (CUIDADO: liga/desliga bomba real, sem cooldown)
mosquitto_pub -h 92.112.179.225 -p 1883 -u bess_user -P "$MQTT_PASS" \
  -t 'cmnd/bess_sonoff/POWER' -m 'ON'   # liga
mosquitto_pub ... -m 'OFF'              # desliga
mosquitto_pub ... -m ''                 # status (não muda nada)

# Trocar senha MySQL bess_user
NEW_PWD=$(openssl rand -base64 24 | tr -d '/+=' | head -c 24)
echo "Anote: $NEW_PWD"
sudo mysql -e "ALTER USER 'bess_user'@'localhost' IDENTIFIED BY '$NEW_PWD';"
sudo sed -i "s|^DATABASE_URL=mysql://bess_user:[^@]*@|DATABASE_URL=mysql://bess_user:${NEW_PWD}@|" /opt/bess-dashboard/.env
sudo systemctl restart bess-dashboard
sleep 3
curl -s https://bess.gamasolar.com.br/api/auth/status

# Trocar senha de admin (no banco, via bcrypt local)
NEW_PASS='SuaSenhaForte'
HASH=$(node -e "console.log(require('bcryptjs').hashSync(process.argv[1],10))" "$NEW_PASS")
sudo mysql bess_dashboard -e "
  UPDATE users SET passwordHash='$HASH' WHERE openId='fernando@gamasolar.com.br';"
history -c
```

---

## 9. Como debugar problemas comuns

**"Não loga, sempre volta pra tela de login"**
- Verifica que `set-cookie` tem `Secure`: `curl -v -X POST .../api/auth/login -d '...' 2>&1 | grep -i set-cookie`. Se faltar `Secure`, é problema de `X-Forwarded-Proto` no nginx (deve ser `https` hardcoded, não `$scheme`) OU `app.set('trust proxy', 1)` faltando em `server/_core/index.ts`.
- Verifica que `auth.me` retorna user, não null: `curl -s '.../api/trpc/auth.me?input=%7B%7D' -b cookie.txt`.

**Rate limit FusionSolar (HTTP 407 / `failCode: 407`)**
- Endpoint `/getDevRealKpi` aceita ~1 call por janela rolante de 60s, **por endpoint**. `getBatteryRealKpi` e `getInverterRealKpi` usam o MESMO endpoint. Em modo normal (`intervaloPadrao=15min` × 2 calls/poll) folga é enorme. Em zona crítica (`intervaloCritico=1min` × 2 calls/poll) estoura. Solução do operador: subir `intervaloCritico` na UI pra 2min. **Não readicionar skip de inverter no código** (causa cegueira de PV/load — incidente 30/04).
- 407 ocasional isolado: aceitável. `server/fusionsolar.ts` tem backoff de 60s.

**"AUTO religa: ... requer SOC REAL (atual: ESTIMATED)"**
- `decideAction` em `server/control-engine.ts` recusa religar baseado em SOC estimado. Permite religar só com leitura fresca (`lastTelemetryAt < 30min`). Se persistir, API pode estar offline > 30min — verificar `journalctl -u bess-dashboard | grep -i fusionsolar`.

**"Nenhuma condição satisfeita" / bomba não age esperado**
- `decideAction` é estritamente literal: TURN_OFF se `pumpState=ON ∧ SOC ≤ socMinDesliga`, TURN_ON se `pumpState=OFF ∧ SOC ≥ socMinReliga ∧ janela ∧ socSource=REAL`. Sem essas condições, não age. Verificar `bess_config.controlMode` (`AUTO` vs `MANUAL`), `bess_state.cooldownUntil` (cooldown ativo), `bess_state.lastTelemetryAt` (idade da leitura).

**Sonoff offline (`tele/bess_sonoff/LWT` retorna `Offline`)** — *histórico: o Sonoff foi aposentado e o código que falava com ele saiu em 2026-12-24.*
- Causa em ~99% dos casos: Starlink da planta intermitente, ou Sonoff caiu de Wi-Fi e precisa reboot físico. Não tem fix remoto — depende de alguém na planta.
- Verificar broker está ativo: `mosquitto_sub -h 92.112.179.225 ... '$SYS/broker/uptime' -C 1 -W 3`.
- **Roteiro de diagnóstico (validado em 2026-08-30):**
  1. `ss -tnp | grep 1883` no gamaserver — 1 linha ESTAB = dashboard conectado ao broker, problema não é nosso.
  2. No `srv769185`: `grep -iE "new client|disconn|timeout|DVES" /var/log/mosquitto/mosquitto.log | tail -50`. **Uma linha por vez** — o terminal do console serial quebra colagem multi-linha com `\`.
  3. Ler o padrão pela tabela do §6 (`closed its connection` vs `exceeded timeout` vs silêncio).
  4. **Cruzar com a telemetria FusionSolar no mesmo horário.** Se SOC/carga residual seguiram normais durante a queda, a planta tem energia e internet — a falha é do dispositivo, não do link. Foi isso que descartou "faltou luz" em 29/08.
  5. Se o dispositivo caiu mas a bomba aparece com carga alta (~47 kW na Barragem), alguém está operando **manualmente** na planta — confirmar antes de concluir que o relé travou.
- **Enquanto estiver offline:** considerar `controlMode=MANUAL` no site (para as tentativas a cada ~4min que nunca confirmam). A proteção de **BLACKOUT continua ativa** — `decideAction` avalia `socBlackout` **antes** do guard MANUAL. Lembrar de voltar pra AUTO quando reconectar.

**`pnpm install` falha com lockfile error**
- Sempre usar `--no-frozen-lockfile`. Lockfile original é da versão Manus, foi regenerado na migração mas pode divergir de novo se mudar deps.

**`pnpm db:push` falha com migration duplicate (0009)**
- Apagar `drizzle/0009_add_password_hash.sql` (era patch manual, drizzle-kit gera automaticamente).
- Ou se já aplicou ambas, conferir `__drizzle_migrations` no banco.

**systemd unit falha com `status=226/NAMESPACE`**
- `ProtectSystem=strict` + `ReadWritePaths` exige que as pastas existam antes do start. Garantir `/opt/bess-dashboard/storage-data/` e `/opt/bess-dashboard/dist/` existam e sejam de `gama:gama`.

**Nginx config válida mas restart cloudflared derruba outros sites**
- `cloudflared` faz pequeno gap (~5s) ao recarregar config. Pra evitar: usar `cloudflared tunnel ingress validate` antes de reiniciar, ou agendar para horário fora de pico.

**Build TypeScript falha em `auth.logout.test.ts` com erro sobre `loginMethod` ou `passwordHash`**
- Mock de `User` precisa ter os campos novos do schema. Atualizar `passwordHash: null, loginMethod: "local"`.

---

## 10. Onde estão os segredos

- **Tudo em runtime:** `/opt/bess-dashboard/.env` (chmod 600, owner gama)
- **MySQL `bess_user`:** valor em `DATABASE_URL` no `.env`
- **JWT_SECRET:** valor no `.env`, gerado com `openssl rand -hex 32`. Rotacionar invalida todas as sessões ativas (todos os usuários precisam relogar).
- **MQTT broker:** `MQTT_USERNAME=bess_user` `MQTT_PASSWORD=...` no `.env`. Hash do user também está em `/etc/mosquitto/passwd` no servidor `srv769185`.
- **FusionSolar Northbound:** ainda não preenchido. Quando tiver, vai em `FUSIONSOLAR_USERNAME` e `FUSIONSOLAR_SYSTEM_CODE` no `.env`.
- **Telegram bot:** ainda não criado. Ver §11 abaixo se for criar.
- **SSH ao servidor:** via Cloudflare Tunnel — `ssh -o ProxyCommand="cloudflared.exe access ssh --hostname ssh.gamasolar.com.br" gama@ssh.gamasolar.com.br`.

---

## 11. Templates de resposta para problemas comuns

### "Quero adicionar credenciais FusionSolar"

```bash
sudo nano /opt/bess-dashboard/.env
# Preencher FUSIONSOLAR_USERNAME e FUSIONSOLAR_SYSTEM_CODE
sudo systemctl restart bess-dashboard
sleep 6
sudo journalctl -u bess-dashboard -f | grep -iE "fusionsolar|battery_soc"
# Em ~6min vê o primeiro fetch real
```

### "Quero criar um Telegram Bot"

1. No Telegram, conversa com `@BotFather` → `/newbot` → siga as instruções → copie o token.
2. Manda uma mensagem qualquer pro bot novo (ele só "vê" você depois disso).
3. Pega o chat_id: `curl https://api.telegram.org/bot<TOKEN>/getUpdates`. Procurar `"chat":{"id":...}`.
4. Edita `.env`:
   ```
   TELEGRAM_BOT_TOKEN=123456:ABC...
   TELEGRAM_CHAT_ID=-100123...
   ```
5. `sudo systemctl restart bess-dashboard`.

### "Quero adicionar mais um usuário (admin ou comum)"

Como `ALLOW_SIGNUP=false`, não dá via UI. Solução SQL:

```bash
EMAIL='novo@gamasolar.com.br'
NAME='Nome do Novo'
PASS='SenhaInicial123'
ROLE='user'  # ou 'admin'
HASH=$(node -e "console.log(require('bcryptjs').hashSync(process.argv[1],10))" "$PASS")
sudo mysql bess_dashboard -e "
  INSERT INTO users (openId, email, name, role, passwordHash, loginMethod, lastSignedIn)
  VALUES ('$EMAIL', '$EMAIL', '$NAME', '$ROLE', '$HASH', 'local', NOW());"
history -c
# Avisa o usuário pra trocar a senha (via SQL — não tem UI ainda)
```

### "Quero rotacionar JWT_SECRET (ex: depois de incidente)"

```bash
NEW_JWT=$(openssl rand -hex 32)
sudo sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$NEW_JWT|" /opt/bess-dashboard/.env
sudo systemctl restart bess-dashboard
# Todos os usuários precisarão relogar.
```

### "Cloudflare Tunnel está derrubado"

```bash
sudo systemctl status cloudflared
sudo journalctl -u cloudflared -n 30 --no-pager
sudo cloudflared tunnel ingress validate
# Restaurar config se necessário:
# sudo cp /etc/cloudflared/config.yml.bak-* /etc/cloudflared/config.yml
sudo systemctl restart cloudflared
```

---

## 12. Para outro Claude que vai trabalhar aqui

**Antes de mexer em qualquer coisa:**

1. Leia o `MIGRATION-CHANGELOG.md` (na raiz do projeto) pra entender o que foi removido/adicionado vs versão Manus.
2. `journalctl -u bess-dashboard -n 100` pra ver estado atual de operação.
3. `systemctl is-active bess-dashboard nginx cloudflared mysql` pra confirmar que tudo está vivo.
4. **Não modifique** estes arquivos sem motivo forte:
   - `server/fusionsolar.ts` — exceto a parte de device-IDs já corrigida (interface tem campos `id`, `devDn`, `devId` opcionais).
   - `server/report-generator.ts` — geração de PDF.
   - `server/db.ts` — accessors do banco; `upsertUser` aceita `passwordHash` corretamente.
   - `shared/energy-flow-logic.ts` — lógica de cálculo de fluxo.
   - `client/src/components/ui/` — primitives shadcn.
5. **Sempre que mudar código backend** (`server/*.ts`), rode `pnpm build` E `sudo systemctl restart bess-dashboard`. Edição direta em arquivo TS não é hot-reloaded em produção.
6. **Sempre que mudar schema** (`drizzle/schema.ts`), rode `pnpm db:push` antes de testar.
7. **Sempre que mudar `.env`**, rode `sudo systemctl restart bess-dashboard`.
8. **Em todo deploy de novo código**, depois do build verifique:
   - `curl -s https://bess.gamasolar.com.br/api/auth/status` retorna JSON
   - Login funciona em janela anônima
   - `journalctl -u bess-dashboard -n 30` sem stack traces

**Convenções do projeto:**

- **Nunca cite a marca do equipamento de automação em texto visível ao operador.** Use "automação", "controlador da bomba" ou equivalente genérico. Vale para labels, toasts, `bess_events.description`, `bess_alarms.description`, `bess_actions.reason`, `bess_state.lastDecision` e **`bess_alarms.type`** — o `AlertBanner` renderiza o `type` cru na tela, então tipos de alarme também são texto visível (`AUTOMACAO_OFFLINE`, não `SONOFF_OFFLINE`). Mensagens tampouco devem expor o tópico MQTT: o operador não precisa dele, e ele muda quando o hardware troca. Motivo: o hardware é trocável (Sonoff Basic → POWR316D → outra marca) e o cliente não precisa saber qual é. Nomes de coluna do banco (`sonoffOnline`, `sonoffPower`, `sonoffOfflineSince`) **ficam como estão** — ninguém os vê e renomeá-los tocaria `control-engine.ts`, caminho crítico protegido pelo §14.

- Frontend usa wouter, não react-router. Routes em `client/src/App.tsx`.
- Tipo `User` em `drizzle/schema.ts`. Inclui `passwordHash` opcional.
- Auth client: `useAuth` hook em `client/src/_core/hooks/useAuth.ts`.
- Auth server: `server/auth.ts` (rotas), `server/_core/context.ts` (verifySession), `server/_core/cookies.ts` (helpers).
- tRPC routers em `server/routers.ts`. Todos sob o `appRouter` raiz com namespaces (`auth.*`, `bess.*`, `system.*`).
- Cookie: nome `app_session_id`, JWT HS256, 1 ano, `Secure HttpOnly SameSite=None`.
- Logs do dashboard prefixam por subsistema: `[Auth]`, `[FusionSolar]`, `[MQTT]`, `[MqttSync]`, `[LoadControl]`, `[AutoFetch]`, `[Reports]`, `[Notification]`, `[BESS]`.

**Coisas a NÃO fazer:**

- Não regerar `JWT_SECRET` casualmente — invalida todas as sessões.
- Não dropar tabelas — backup primeiro.
- Não aumentar a frequência de fetch FusionSolar (rate limit Huawei punitive).
- Não rebuildar com `pnpm install --frozen-lockfile` — vai falhar; sempre usar `--no-frozen-lockfile`.
- Não expor MQTT broker do `srv769185` mais do que já está — vide §5.
- Não esquecer `chmod 600 .env` se editar.
- Não commitar `.env`, `dist/`, `node_modules/`, `storage-data/`.

**Coisas pra confirmar antes de propor mudanças:**

- Esta é uma instalação **em produção** com 2 plantas reais, controlando bombas de irrigação reais. Mudanças críticas (schedulers, control loops, MQTT, FusionSolar) **podem ligar/desligar bomba** sem querer. Sempre raciocinar sobre impacto físico antes de aplicar.
- Sempre perguntar antes de apertar "deploy" em horário comercial.
- Para mudanças no `cloudflared/config.yml`, testar com `cloudflared tunnel ingress validate` antes de `systemctl restart`. Restart causa ~5s de downtime em **todos** os outros sites do tunnel (sigas, helios, nexus, cafeespecial, ssh).

---

## 13. Pra falar com o "user dono do projeto" (Fernando)

- Ele não é dev, é **fundador/operador**. Linguagem clara, sem jargão excessivo. Mas **não infantilizar** — ele entende stack quando explicada bem.
- Confirmar destrutivos antes de executar (especialmente coisas que afetam outros sites na mesma VPS).
- Quando der erro, **explicar a causa**, não só dar o fix. Ele quer entender pra não repetir.
- Linguagem: português brasileiro, tom direto e prestativo, sem floreio.

---

## 14. Disciplina pós-refactor (DECISION-RESPECT-CONFIG.md, 2026-05-01)

**Regra fundamental:** o código respeita a faixa configurada pelo operador na UI, sem inventar margens, projeções, antecipações ou skips. Inteligência é do operador escolher faixa certa pra cada planta.

**Quando aparecer problema operacional** (flapping, overshoot, ciclo curto, 407 sustentado):

1. Observar sintoma e medir (logs, queries DB)
2. Ajustar config na UI (`socMinDesliga`, `socMinReliga`, `cooldownAcao`, `intervaloCritico`)
3. Observar de novo por 24-48h
4. Documentar a descoberta em `DECISION-RESPECT-CONFIG.md` ou em sessão seguinte do CLAUDE.md
5. Só considerar mudança de código se config sozinha não resolver após ≥2 semanas, e mesmo aí: 1 mudança, validada 1-2 semanas antes da próxima

**Anti-padrão a evitar:** adicionar feature adaptativa (projeção, ETA, skip de coleta, watchdog antecipa) em resposta a incidente de 24h. Vimos no incidente 2026-04-29/30 que 3 features adaptativas empilhadas em 48h interagiram causando flapping da bomba e cegueira de PV/load. Reverter ao MVP foi a saída.

**Antes de modificar `decideAction`, `pickPollInterval` ou `pollSite`:** consultar `DECISION-RESPECT-CONFIG.md`. Mudanças nesses caminhos críticos exigem autorização explícita do operador, com diff mostrado antes da edição.

**Caminhos críticos protegidos:**
- `server/control-engine.ts:decideAction` — lógica linear de TURN_ON/TURN_OFF. Sem projeção, sem margem. **Exceção controlada (2026-05-07):** regra TURN_OFF AUTO recebeu bloco de compensação proporcional do overshoot BMS LFP — ver bloco abaixo.
- `server/poll-scheduler.ts:pickPollInterval` — cadência fixa por regras simples. Sem ETA, sem watchdog antecipando.
- `server/poll-scheduler.ts:pollSite` — sempre coleta `getBatteryRealKpi` + (com pause 5s) `getInverterRealKpi`. Sem skip.
- `server/soc-estimator.ts` — fallback Coulomb counting; retorna `null` se histórico insuficiente pós-manobra (não SOC velho).

**Exceção controlada — DECISION-OVERSHOOT-COMPENSATION.md (2026-05-07):**

`decideAction` ganhou compensação proporcional do overshoot do BMS LFP na regra de TURN_OFF AUTO. Quando bomba=ON + `currentBatteryPower<0` + `overshootFactor>0`, antecipa o desligamento em `|currentBatteryPower| × overshootFactor` pp pra absorver o salto pra baixo que o BMS faz quando descarga cessa.

- **Default:** `overshootFactor=0` na UI = feature desligada → comportamento idêntico ao `DECISION-RESPECT-CONFIG`. Operador habilita explicitamente em `/configuracoes` → "Compensação de overshoot".
- **Validação:** período de observação até **2026-05-21** (14 dias). Critérios de aceitação e reversão na seção 6 do doc. Reverter = setar `overshootFactor=0` na UI. **Sem rollback de código necessário.**
- **Não-negociáveis preservados:** sem ETA, sem projeção de SOC, sem compensação no TURN_ON, sem watchdog. Só TURN_OFF AUTO com fórmula determinística e configurável.
- **Auditoria:** cada TURN_OFF compensado registra a fórmula completa em `bess_actions.reason` (`socMinDesliga X + overshoot Ypp [descarga WkW × factor Z]`). Log adicional `[ControlEngine]` no poll quando `factor>0`.

---

## 15. Front E (o front das plantas, desde 2026-12-22)

**O que é.** O único front do sistema. Veio do canvas de design do operador (linha E) e substituiu todos os anteriores. Desde 24/12 também Câmeras, Configurações, Login e Convite estão nele: não existe mais o layout com menu lateral (`DashboardLayout`) nem o tema azul/verde antigo.

**Rotas** (`client/src/pages/e/rotas.ts`, usadas em `client/src/App.tsx`):

| Endereço | Tela |
|---|---|
| `/` | redireciona para `/planta/barragem` |
| `/planta/<planta>` | Agora, foto com marcadores |
| `/planta/<planta>/esquema` | Agora, esquema unifilar |
| `/planta/<planta>/historico` | alarmes ativos (com causa e ação do manual), horas de bomba, produção e consumo, histórico por equipamento |
| `/planta/<planta>/medicoes` | leitura direta e leituras por equipamento |
| `/planta/<planta>/equipamentos` | situação de conexão de cada equipamento e biblioteca de manuais |
| `/planta/<planta>/regras` | regra do controlador da usina (ou limites do sistema), modo, o que o sistema fez; no fim, Configurações e Sair |
| `/planta/<planta>/cameras` | câmeras da planta: com uma câmera abre o vídeo direto; com mais, a grade (`ECameras.tsx`, `e-cameras.css`) |
| `/planta/<planta>/cameras/<id>` | vídeo, movimento (joystick, zoom, foco), posições gravadas, som, falar, foto, limpador, holofote, modo noturno, qualidade e imagem |
| `/configuracoes` | Configurações (só admin), com a barra das plantas; `?planta=` escolhe a planta da barra, `?aba=` a aba |
| `/login`, `/convite/<token>` | entrada, na moldura `Entrada.tsx` |

`<planta>` é `barragem` ou `piscinao`. `/tablet`, `/scada…`, `/planta/<planta>/sinotico…` e `/cameras` redirecionam para a tela equivalente (`enderecoAtual`); `/cameras/<id>` descobre a planta da câmera (`CameraAntiga`). Endereço desconhecido vai para `/planta/barragem`. Use `lerPlanta()` para ler planta, parte e câmera do endereço.

**Câmeras cadastradas** (`bess_cameras`, conferido em 29/12): id 1 "Reservatório" no Piscinão, id 2 "Casa de bombas" na Barragem (TP-Link Tapo). Antes de rodar algo contra "a câmera da Barragem", confira o id no banco: o histórico de outubro chama de câmera 1 a XMeye que estava na Barragem, e esse cadastro hoje é do Piscinão.

**Tema do sistema.** As cores globais (`client/src/index.css`, usadas pelos componentes de `components/ui`) são as do front E: claro em `:root`, escuro em `.dark`, mais `--ok`, `--warn`, `--info`. O `App.tsx` põe ou tira `.dark` no `<html>` conforme a mesma escolha da barra (`useTema`). Nada de cor fixa do Tailwind (`zinc-…`, `emerald-…`) nas telas: use os tokens (`text-muted-foreground`, `text-ok`, `bg-warn/5`…), senão quebra no tema claro. O reset de botões e links do front E (`e-abas.css`) fica na camada `base` do Tailwind, para as classes dos formulários continuarem valendo dentro de `.cx`.

**Como as telas "Agora" são montadas.**

- `e-foto.dc.html`, `e-esquema.dc.html` (monitor), `e-cel-foto.dc.html`, `e-cel-esquema.dc.html` (celular, na largura do aparelho), `e-barra.dc.html` (barra de cima das outras telas, no monitor) e `e-cel-topo.dc.html` (topo de todas as telas, no celular) são **modelos**: a marcação do canvas com campos `{{ campo }}`, `<sc-for>` e `<sc-if>`.
- `e-vals.ts` (`buildE`, `buildBarra`) devolve o valor de cada campo. É função pura: sem React, sem rede.
- `usePlantE.ts` junta as leituras (as mesmas rotas tRPC de antes) no formato que `e-vals.ts` espera.
- `DcView.tsx` + `dc-fill.ts` desenham o modelo num Shadow DOM e trocam só o que mudou a cada leitura.
- Abaixo de 760 px de largura a tela usa o desenho de celular (`CELULAR_MAX` em `e-tela.tsx`).
- Para mudar texto ou número: `e-vals.ts`. Para mudar o desenho: o `.dc.html`. Campo novo no modelo sem valor em `e-vals.ts` quebra o teste, de propósito.

**No celular (abaixo de 760 px), desde 24/12.** Uma navegação só para todas as telas, montada por `Barra` (`e-tela.tsx`), que toda tela já usa:

- **Topo:** `e-cel-topo.dc.html`: uma faixa escura de borda a borda, que continua a faixa do relógio do aparelho, com o logo e o tema numa linha e as plantas em abas na outra. Sem hora: de quando é a leitura aparece na tela Agora, junto da frase (`selo`). A barra do navegador acompanha essa cor (`useFundo`; a tela de entrada, sem esse topo, passa `comTopo = false`). Os modelos `e-cel-*` não têm cabeçalho próprio.
- **Menu de baixo:** `Rodape` (`e-tela.tsx` + `e-tela.css`), fixo, com as seis seções vindas de `buildBarra().menu` (`id`, `curto`). Seção nova entra em `itens` (`e-vals.ts`) e ganha desenho em `ICONE`; sem desenho não compila. Não ponha de volta seções na barra de cima do celular nem menu no fim da página: era o que cortava e escondia seções.
- **Sem escala:** o desenho de celular ocupa a largura do aparelho com as letras no tamanho desenhado (antes era um quadro de 390 px escalado: em aparelho de 360 px tudo encolhia). No esquema, as caixas e setas são em porcentagem; só em 320 px o desenho reduz (`.dz`).
- **Aplicativo instalado:** a página é desenhada por baixo do relógio e do entalhe (`viewport-fit=cover`, `black-translucent`). `index.css` afasta o conteúdo (`env(safe-area-inset-*)` no `body`) e põe uma faixa escura atrás do relógio; o menu de baixo soma `safe-area-inset-bottom`. Elemento novo `position: fixed` no topo ou no pé precisa somar essas áreas.
- **Tabela larga:** no celular vira cartões (`cx-table-m` + `data-th` em cada célula, `PumpHours.tsx`). Rótulos presos a marcas de barra viram legenda (`cx-bar-leg`).
- **Tela Agora (desde 27/12, ramo `visual`):** de cima para baixo, aviso de alarme (faixa), foto, leitura, irrigação de hoje, cargas e manobras.
  - **Foto** 4:3 de borda a borda. Cada marcador de `ARTE.pinsCel` tem o centro do ponto em % da foto (`x`, `y`) e o lado para onde o nome abre (`lado`), escolhido para não cobrir as linhas; mudar a proporção da foto desloca todos os pontos. O marcador traz o valor lido (`k`; sem leitura recente ou sem como saber, só o nome) e, na bateria, uma seta (sobe = carregando). As **linhas de energia** (`fluxosCel`) são curvas calculadas entre os marcadores: das placas ao ponto da bateria (onde fica o quadro) e dali a cada carga. Só andam com potência lida (sol gerando, carga puxando energia), mais depressa com mais potência; sem leitura ficam pontilhadas e paradas. À noite, com leitura recente dizendo que não há sol, a foto escurece (`noite`).
  - **Leitura:** de quando é (`selo`), a frase e "energia agora", três anéis (sol, bateria, consumo) com o caminho da energia (`fx`: sol para a bateria carregando, bateria para o consumo descarregando, e o arco do sol para o consumo). A regra do controlador, embaixo, leva às Regras.
  - **Irrigação hoje:** o tempo e o dia num gráfico só (`diaCel`): área do sol, linha da carga da bateria e, embaixo, a faixa de quando a carga principal esteve ligada (`slots`), no mesmo eixo de horas, com a hora atual marcada. Nada é desenhado depois da hora atual; faixa sem leitura fica em branco.
  - **Tocar abre os detalhes** (`EFolha.tsx`, valores em `folhas` de `buildE`): marcador, anel ou carga abre uma folha que sobe do pé da tela com o que foi lido daquele equipamento (cada inversor, cada bateria com a régua da regra, divisão do consumo, horas da carga) e atalhos para a tela completa. Fecha no X, tocando fora, arrastando para baixo ou com Esc. É um `<dialog>` fora do Shadow DOM; `Nav.abrir` só existe no celular (no monitor o toque no marcador segue levando ao esquema).
  - **Cargas** em lista com etiqueta de estado (`chip`, `det`). **Ligar e Desligar ficam na folha da carga, desabilitados**, com a nota "Só leitura"; no monitor continuam na tela. Quando a Fase 2 existir, é ali que o comando entra.
- **Câmera no celular (desde 27/12):** com a câmera aberta, `ECameras.tsx` monta um console no lugar dos cartões (`.cam-raiz`, `.cam-main`, `.cam-console`; só abaixo de 760 px). `Barra` recebe `semTopo` e mostra só o menu de baixo; o título fica apenas para leitor de tela e o nome da câmera aparece no seletor (ou no selo do vídeo, se a planta tem uma câmera só). O palco é `position: sticky` no alto: o que for comprido rola por baixo dele. As partes da tela (`velocidade`, `grade`, `recursos`, `video`, `imagem`, `sobre`, `palco`) são as mesmas no monitor e no celular; muda só onde entram. Na aba Mover o círculo usa a altura que sobra (`--dial`, de 132 a 230 px; os 326 px da conta são a soma do seletor, das abas, de zoom e foco, da velocidade e do menu: mudou a altura de um deles, mude a conta). O botão de lupa leva o palco a 4:3 cortando as laterais (`data-ampliado`, guardado em `localStorage["cam-ampliado"]`). Aparelho de toque deitado e baixo (`useDeitado`) ou tela cheia: o palco toma a tela (`data-full`), com círculo, zoom, foco, início, foto e os atalhos das posições por cima; a tela cheia tenta deitar a imagem (`screen.orientation.lock`, que só o Android aceita). Em tela cheia os comandos não têm caixa escura (pedido do operador): só traço e letra brancos, com um fio escuro por fora e sombra na letra (`--fio`, `--letra` em `e-cameras.css`) para ler sobre imagem clara ou escura; vale também para a tela cheia do monitor. Trocar de aba ou deitar o aparelho para a câmera antes (`stop`).
- **Uso:** trocar de tela começa no topo e tocar na seção em que já se está volta ao topo (`go` em `useNav`); o Histórico tem atalhos para os cartões (`Atalhos`, `cx-jump`); o menu marca o Histórico com um ponto quando a planta tem alarme ativo (`aviso` em `buildBarra().menu`); enquanto a primeira leitura não chega aparece a forma da tela em cinza (`Esqueleto`), não uma frase solta. Movimento só onde diz alguma coisa: a energia andando e a folha subindo ao toque; a tela Agora não tem animação de entrada. Tudo respeita `prefers-reduced-motion` e não recomeça a cada leitura (o modelo troca só o que mudou).
- **De 760 a 1099 px** (tablet em pé, celular deitado) vale a barra do monitor em duas linhas. As três barras do monitor (`e-barra`, `e-foto`, `e-esquema`) têm a mesma marcação, conferida por teste.

**As outras telas** (`EAbas.tsx`, `PumpHours.tsx`, `e-abas.css`) são React comum, com as cores do tema em variáveis CSS (`.cx` claro, `.cx.dk` escuro). Gráficos usam `var(--sun)`, `var(--bat)` etc., não cores fixas.

**Regras que valem aqui.**

- **Só leitura.** No monitor os botões Ligar/Desligar aparecem **desabilitados**; no celular eles ficam na folha de detalhes da carga, também desabilitados (ver "No celular"). `e-vals.ts` não expõe função de comando. Quem comanda é o controlador da usina. Ligar o comando pelo painel é a Fase 2 (§7, item 12b) e exige autorização do operador.
- **Leitura velha não vira afirmação.** Leitura direta vale por 30 s; a da nuvem, por 20 min. Passou disso, o título diz "Sem leitura recente da usina", os fluxos param e os mostradores mostram "sem leitura".
- **A idade da leitura anda no navegador.** As rotas ao vivo devolvem `ageMs` medido pelo servidor; se o navegador perde a conexão, a última resposta fica guardada e esse número congela. Por isso toda consulta ao vivo passa por `useVivo` (`client/src/lib/vivo.ts`), que soma o tempo desde que a resposta chegou. Consulta ao vivo nova: `useVivo(trpc...useQuery(...))`, nunca `.data` direto com `ageMs < ...`. Vale também para `ControllerRule.tsx`.
- **Sem leitura não é zero nem desligado.** Carga sem retorno do contator e sem leitura do consumo fica com estado desconhecido (`on: null`) e a tela diz "Sem leitura do consumo". Dia sem leitura das horas de bomba mostra "–" e "sem leitura de hoje", não "0 min". Faixa do dia sem consumo lido fica apagada.
- **Bateria desligada.** Leitura direta respondendo com o conversor parado (`pcsRunning = 0`, mesma regra de `server/pump-hours.ts`) vira título e selo "Bateria desligada". Sem isso o selo diz só "Ao vivo", que fala da leitura, não da usina.
- **Por equipamento vem da nuvem.** Potência por inversor, carga por bateria e energia do dia só aparecem com a leitura da nuvem de até 20 min; o total ao lado é o da leitura direta.
- **Carga ligada:** retorno do contator quando a entrada está cabeada; senão, o consumo total da planta, com a **mesma regra** de `PUMP_LOADS` em `server/pump-hours.ts` (`LIGADA` em `e-vals.ts`). O teste compara as duas de 0 a 130 kW; se mudar uma, mude a outra.
- O consumo medido é o total da planta. Só vira "kW da carga" quando ela é a única ligada; senão a tela diz só "ligada".
- **Contator fechado não prova carga rodando.** Contator fechado com o consumo abaixo da faixa vira "contator fechado, sem consumo"; com a bomba do café ligada (Piscinão) o total não separa as duas, e a tela diz "contator fechado", sem dar os poços como ligados. Potências medidas em 24/12: poços ≈ 14 kW, bomba de 100 CV 55–80 kW (parte com ≈ +78 kW). O aviso `POCOS_SEM_CONSUMO` (`server/pocos-alarm.ts`) abre depois de 30 min de contator fechado sem consumo.
- Tema claro/escuro: escolha no navegador (`localStorage["bess-tema"]`); sem escolha, escuro no monitor e claro no celular.
- Convenção de sempre: nenhuma marca do equipamento de automação em texto visível.

**Conferência.** `pnpm vitest run client/src/pages/e server/pump-hours.test.ts` roda os testes do front (campos dos modelos, frases, leitura velha, regra de carga, endereços). `.github/workflows/conferencia.yml` roda `pnpm check`, esses testes e `pnpm build` em cada pull request; não publica nada.

**O que os fronts antigos tinham e o E não tem** (decisão a tomar com o operador, se fizer falta): previsão do tempo (`bess.weather`), ciclos da bateria (`telemetry.cycles`), estatística antiga de bomba (`bess.pumpStats`, trocada pelas horas de bomba). As rotas do servidor continuam lá, sem uso pelo front. O botão de ligar/desligar pela via antiga (`bess.command`) saiu em 24/12 junto com o Sonoff.

**Pendências do front.** (0) "Hoje" e a meia-noite do gráfico do dia usam o fuso do navegador, não o da planta: aberto de outro fuso, as horas de hoje podem aparecer como "sem leitura" perto da virada do dia. (1) As abas das Configurações (`components/settings`) seguem com o desenho dos formulários (cartões e campos de `components/ui`), já nas cores do tema; refazer cada aba no desenho de cartões do E é um passo à parte. A aba "Personalização" (estilo do motor e foto de fundo dos fronts antigos) foi retirada; as colunas `cardCustomization`/`backgroundUrl` ficaram no banco, sem uso. (2) Posição dos marcadores sobre a foto é ilustrativa e fixa em `e-vals.ts` (`ARTE`). (3) Dependências que só os fronts removidos usavam continuam no `package.json` (tirar exige regenerar o lockfile). (4) Fase 2 do comando.

---

*Este arquivo é a fonte de verdade pra contexto operacional do projeto. Atualizar a cada sessão significativa. Última atualização: 2026-12-29 (histórico de 22 a 29/12 e §15, sobre o front e as câmeras; o restante descreve o estado de 2026-10-21).*
