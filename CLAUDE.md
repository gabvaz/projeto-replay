# CLAUDE.md — Loop Replay

Replay instantâneo para quadras: câmera RTSP → buffer na Raspberry Pi → botão RF dispara clip → Cloudflare Worker (D1 + R2) → página da quadra/QR. Produção: https://loopreplay.com.br.

Leia antes de mexer: [README.md](README.md) (estado, deploy) · [docs/sistema.md](docs/sistema.md) (referência técnica) · [docs/setup.md](docs/setup.md) (instalação/campo) · [docs/backlog.md](docs/backlog.md).
`docs/guia-replay.html` e o PDF são **históricos** (out/2026) — não use como fonte.

## Idioma

Português do Brasil em UI, docs, mensagens de erro, comentários e commits (`feat: …`, `fix: …`).

## Mapa e comandos

| Caminho | O quê | Roda onde |
|---|---|---|
| `src/` | Worker Hono (`index.ts` público+edge, `admin.ts`, `arena.ts`, `jobs.ts`) | Cloudflare |
| `web/` | SPA React + Vite + TanStack Query + Tailwind v4 | navegador |
| `migrations/` | D1, numeradas `NNNN_nome.sql` | D1 |
| `edge/agent.mjs` | Agent (arquivo único, **sem deps npm**, Node 22) | Pi |
| `edge/pi/` | `install.sh`, systemd, udev, `loop-ctl` (ações root via sudo restrito), `loop-netwatch` (autocura) | Pi |
| `firmware/button/` | ESP32 + RXB6 433 MHz | ESP32 |
| `setup/` | Wizard local (`npm run setup` → `127.0.0.1:8799`), fala com a Pi por SSH | notebook (Windows) |
| `setup/pi-tools/*.py` | Descoberta, ONVIF, Wi‑Fi — **Python stdlib só** | Pi |

```bash
npm run typecheck          # tsc no Worker e no web — rode sempre
npm test                   # node:test sem deps: funções puras do agent (LOOP_AGENT_TEST=1), regras de alerta (src/issues.ts) e corte do replay (src/mp4.ts)
npm run test:worker        # rotas do Worker num wrangler dev local com banco próprio (~30 s) — rode antes de subir
npm run build:firmware     # compila o firmware do ESP (arduino-cli) → firmware/button/dist (vai no deploy; mudou o .ino, rode)
npm run build:web
npm run db:migrate:local && npx wrangler dev --local   # teste ponta a ponta local
npm run setup              # wizard
```

## Regras

- **Produção só com pedido explícito.** Ordem: typecheck → `wrangler d1 time-travel info replay-db` (anote o bookmark) → `db:migrate:remote` → `wrangler versions upload` (prévia) → testar a Preview URL → `wrangler versions deploy <id>@100%` → conferir `/`, uma página de quadra, `/api/health` e o `last_seen_at` do device. Página 500 depois de promover → `wrangler rollback <versão anterior>` na hora. Detalhes em README › Deploy.
- **Migration antes do código** que depende dela. Nunca edite migration já aplicada; crie a próxima.
- **Segredos:** `.env`, `.dev.vars`, `edge/.env`, tokens e senhas de câmera nunca vão pro git nem pra saída de comandos/logs. Redija URLs RTSP (`rtsp://user:***@`).
- **Equipamento de terceiros:** nunca mude IP/senha/config de câmera, gravador ou roteador do local sem autorização. Probe de RTSP para no primeiro 401 (senha errada repetida bloqueia conta Hikvision/Intelbras). Câmera em comodato de outra empresa não é da arena.
- Branch a partir da `main`; não commitar direto nela.

## Armadilhas conhecidas (já custaram tempo)

- **Line endings:** a working tree no Windows é CRLF (`core.autocrlf=true`); o repo guarda LF. Commitando de Linux/WSL use `git -c core.autocrlf=input …`, senão o diff vira o arquivo inteiro. `.gitattributes` força LF em `*.sh`, `*.service`, `*.rules`, `*.py` (rodam na Pi).
- **Tipo novo de evento do agent = 3 lugares:** migration recriando `device_events` (CHECK), `DEVICE_EVENT_TYPES` em `src/index.ts`, `DeviceEventType` + `EVENT_LABEL`/cores em `web/src/admin/`. Faltou um → o Worker descarta em silêncio ou o insert falha.
- **Rota de servidor fora de `/api/*`** (redirects, OG) precisa estar em `assets.run_worker_first` no `wrangler.jsonc`, senão o SPA responde antes.
- **Outbox do agent:** todo `.json` em `OUTBOX_DIR` é tratado como clip. Estado extra vai em outro lugar (`CAM_STATE_FILE`).
- **Agent é arquivo único:** `install.sh` e o "Só atualizar agent" do wizard (`/api/agent/update` em `setup/server.mjs`) copiam só `agent.mjs`. Módulo novo exige mudar os dois.
- **Rede da Pi:** o `eth0` nunca pode ficar na mesma /24 do Wi‑Fi (salvo Modo B com cabo e Wi‑Fi na mesma rede do local) — a Pi responde pelo cabo e todo SSH dá timeout, mas o heartbeat segue (parece “online”). Diagnóstico: `net`/`net_clash` no `last_payload`; teste: tirar o cabo. Ver docs/setup.md › Incidente 14/12.
- **Comando remoto novo = 4 lugares:** CHECK de `device_commands` (migration), `COMMAND_TYPES` em `src/remote.ts`, `runCommand` no agent (+ subcomando em `edge/pi/loop-ctl` se precisar de root) e `ACTIONS`/`LABEL` em `web/src/admin/remote.tsx`. Nada de shell livre: tipos fechados.
- **`loop-guard` × `loop-netwatch`/`loop-ctl`: um lado por vez.** Os três vão no bundle da nuvem (`update_tools`), mas o `loop-ctl install-tools` nunca troca a trava e o que ela vigia na mesma rodada (30 min entre um e outro): o `loop-guard` desfaz vigia/helper ruins e o `loop-netwatch` desfaz um `loop-guard` ruim (parou de rodar ou Pi sem internet). Não quebre essa alternância. Porta das câmeras = a porta **da placa**, reconhecida pelo MAC da Raspberry (`b8:27:eb…`, `eth_name` no `loop-ctl`), e o perfil `cams` fica preso a esse MAC — **não ao nome**: com o adaptador USB plugado no boot ele pode virar `eth0` e a placa `eth1` (Arcoplay 21/12, câmeras fora). Adaptador USB = internet por cabo (`loop-usb-<nome>`).
- **`src/generated/agent-bundle.ts` é gerado** (`npm run build:agent`, já incluso em dev/typecheck/deploy) — não editar nem commitar.
- **Pi 3 B+:** ~900 MB RAM, `MemoryMax=500M` (só vale com `cgroup_enable=memory`; na Pi de teste está desligado); buffer em `/dev/shm` (é RAM). Nada de deps pesadas. Clipe sai no chip de vídeo (`h264_v4l2m2m`) quando o autoteste mostra ganho ≥ 20%; decodificar no chip e `fast_bilinear` foram medidos e não compensam.
- **Agent não usa `process.exit`:** a leitura da porta do botão (fs em tty) trava a saída do Node. Use `hardExit()` (SIGKILL em 300 ms).
- **Trabalho pesado no agent passa por `enqueueEncode`** (replay, autoteste, teste de desempenho): um ffmpeg pesado por vez; quebre testes longos em etapas pra um replay não esperar o teste inteiro.
- **Wizard → Pi:** `sshExec` manda script e senha sudo em base64 (OpenSSH do Windows quebra stdin). Linha de comando do Windows tem limite (~32 k): scripts grandes vão por `scp` pra `/tmp/<nome>` (`pushPiTool`), não inline.
- **`scp -r` numa pasta que já existe** copia pra dentro dela (`~/edge/edge`). O bootstrap copia pra `~/edge.new` e troca.
- **Wizard:** progresso em `localStorage` (`loop-setup-v1`, **nunca** senhas/RTSP); o passo 8 carrega o `cameras.json` da Pi e o salvar **regrava o arquivo inteiro**. Arquivo com segredo vai pra Pi por `writeRootFile` (base64 no script sudo), nunca por `/tmp`. `edge.env` é mesclado (`mergeEnv`) e guarda `DEVICE_ID`/`DEVICE_VENUE_ID` pra saber de qual device/arena a Pi é.
- **Slugs:** `courts.public_key` é único global (o wizard bloqueia COURT_KEY de outra arena — senão o upload é recusado); `venues.public_key` segue `/^[a-z0-9-]{3,32}$/` e é gerado do nome (`uniqueVenueKey` em `admin.ts`).
- **Tempo:** D1 guarda UTC `YYYY-MM-DD HH:MM:SS`; "hoje" da UI é Brasília fixo (UTC‑3) — use `todayBrt()` / `brtDayStartUtc()`.
- **URLs públicas:** use os helpers de `web/src/routes.ts` (`paths.court(arena, quadra)`, `courtHref`), nunca string solta. URLs antigas (`/quadra`, `/q`, `/c`, `/galeria`, `/g`, `/v`) precisam continuar redirecionando — tem QR impresso.

## Testar sem hardware

- **Worker/web:** migrations locais + dados semeados com `wrangler d1 execute --local` + `wrangler dev --local`; telas com Playwright.
- **Wizard:** dá pra rodar `setup/server.mjs` com `ssh`/`scp`/`sudo`/`ffprobe`/`nmcli` falsos no `PATH` (scripts que executam localmente) e um servidor ONVIF falso — foi assim que os endpoints de descoberta, RTSP e Wi‑Fi foram validados.
- **Pi tools:** `python3 -m py_compile`; os parsers (`parse_arp_frame`, `parse_sadp`, `parse_wsd`, `parse_nmap_xml`) aceitam bytes/strings de exemplo.
- **Agent:** `npm run edge` sem `RTSP_URL` usa `testsrc`; `CAMERAS_JSON`, `OUTBOX_DIR`, `BUFFER_DIR`, `EDGE_PORT` apontáveis pra `/tmp`.
