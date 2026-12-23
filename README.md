# Loop Replay

Sistema de replay instantâneo para arenas: câmera RTSP → buffer na Raspberry Pi → clip sobe pro cloud (Cloudflare Worker + D1 + R2) → QR / galeria.

## Documentação

| Doc | Para quê |
|-----|----------|
| [docs/sistema.md](docs/sistema.md) | **Referência técnica** do que está implementado (rede, firmware, agent, APIs, dados, rotas) |
| [docs/setup.md](docs/setup.md) | Instalação de arena com o wizard + diagnóstico em campo |
| [docs/backlog.md](docs/backlog.md) | Pendências e melhorias combinadas |
| [docs/painel-novo.md](docs/painel-novo.md) | Painel (`/painel`, antes prévia em `/painel-novo`; o anterior em `/painel-antigo`): diagnóstico e o que mudou |
| [CLAUDE.md](CLAUDE.md) | Regras e armadilhas para agentes de IA trabalhando no repo |
| [promptinicial.md](promptinicial.md) | Prompt para abrir um chat/agente novo já com contexto |
| `docs/guia-replay.html` / `Replay-guia-sistema.pdf` | **Histórico** (out/2026, agent 0.4.5) — não usar como referência |

## Arquitetura

```
[controle RF 433] → ESP32+RXB6 (USB) → Pi (agent)
[câmeras PoE] ──switch──► Pi eth0 ──Wi‑Fi/LAN──► API https://loopreplay.com.br
                              │
                         cameras.json + edge.env
```

Duas topologias de rede (wizard, passo 7):

- **Modo A · rede própria** — você leva as câmeras: switch PoE no `eth0` da Pi, rede isolada `192.168.10.0/24`.
- **Modo B · rede da arena** — câmeras já instaladas, qualquer marca: a Pi entra na rede do local (cabo ou Wi‑Fi) e descobre as câmeras (ARP, ONVIF, SADP, nmap), inclusive com IP fixo de outra faixa, **sem alterar nada nelas**.

| Peça | Onde | Função |
|------|------|--------|
| Worker + D1 + R2 | `src/`, `web/` | API, painel admin, clips |
| Edge agent | `edge/agent.mjs` | Buffer ffmpeg, botão/RF, upload, heartbeat |
| Firmware botão | `firmware/button/` | ESP32 + RXB6 → serial `RF` / `BTN` |
| Loop Setup | `setup/` | Wizard local de instalação na Pi |
| Pi tools | `setup/pi-tools/` | Scripts Python que rodam na Pi: descoberta (`loop_discover.py`, também pelo painel), ONVIF (`loop_onvif.py`), Wi‑Fi/cabo (`loop_wifi.py`), configurar câmera Hikvision/Intelbras (`loop_camcfg.py`, pelo painel) |
| Install Pi | `edge/pi/install.sh` | Pacotes, node, systemd, udev, Tailscale |

**Produção:** `https://loopreplay.com.br` · painel `/painel` · portal da arena `/arena`.
Worker `projeto-replay` · D1 `replay-db` · R2 `replay-clips` (conta Cloudflare do Gabriel).

> **Estado (23/12/2026):** produção = `main` (versão `c84c54dd`, 23/12: link do jogo, Meus lances, arena favorita e ícone, câmera lenta, quadro a quadro, foto do lance e vídeo em pé pra Stories; **falta testar em celular real**): **painel do dono novo em `/arena`** (23/12: Início com a situação do equipamento; aba Vídeo pra enquadrar a câmera, pôr a logo da arena no replay e posicionar patrocinadores; recorte da logo no navegador — testado com Pi simulada, falta na Pi da Arcoplay e em celular real; nenhuma conta de dono criada ainda), painel novo em `/painel` (anterior em `/painel-antigo`), patrocinadores (painel e portal), som por câmera, **acesso às câmeras pelo Tailscale** (Pi como ponte 4via6), formato 9:16/16:9 e recorte por câmera e **páginas públicas pensadas pro celular** (**interface nova de 22/12:** arena e quadra na mesma tela, com as quadras em círculos que filtram na hora; abre no dia mais recente com replay; dia e hora numa linha; replays grandes, um por linha; replay em tela cheia com Enviar em destaque, barra de navegação, zoom que não troca de lance e **corte de trecho** pra enviar/salvar; prévia ao segurar o cartão). Scripts da nuvem com **menos gravação no cartão** (logs na memória, Bluetooth/áudio desligados — incidente 21/12: pendrive da Pi de teste corrompido, Pi refeita num SD novo com o backup). Porta das câmeras reconhecida pela **placa (MAC)**, não pelo nome `eth0` (22/12). Câmeras da Arcoplay sem data/hora na imagem desde 22/12 (o relógio delas zera a cada queda de energia). Agent da nuvem **0.20.0** (pausar câmera pelo painel; rede do local na faixa das câmeras protegida e avisada; porta do ESP fechada uma vez só; firmware do ESP pelo painel — firmware 1.2.0 no deploy —, trocar Wi‑Fi com volta automática; botões com nome e último aperto, ESP com versão/motivo de reset — firmware 1.1.0 gravado na Pi de teste —, gráficos da Pi; câmeras gravadas sem reiniciar e status por câmera desde a 0.16.0); a Pi de teste está na 0.12.5 com scripts `51d76f06bfb1` (vigia do ESP simulado e ok) e o **acesso pelo Tailscale ativo** (site 1, rota aprovada; câmera .10 = `http://192-168-10-10-via-1/`) já na 0.14.0 (replay 16:9 1280×720 na Pi 3: 7,8 s gerando no chip, 13,6 s do aperto ao pronto, 3,4 MB); o ESP ficou sem sinal depois do restart das 13:38 (BRT) — conferir o USB. Migrations em produção até a **0024**. Bookmarks do Time Travel: antes da 0024 (`7736fe8c`) `0000445f-00000000-0000514a-7af982e8065b8944fa7dd7eecd8ddc2f` · antes da 0023 `00003dca-00000012-00005143-50843887b20c33cbf629b651ccb97868` · antes da 0022 `00003dc7-0000013a-00005142-42ee463f7c1cc502fc9160e72c273931` · antes da 0021 `00003dc6-0000013e-00005142-1c9eaa32e0b49bdd3292621735a277e4` · antes da 0020 `00003dc3-0000038c-00005142-6225995f1b41fa55487f06a18fc203b3` · antes da 0019 `00003dc3-0000016a-00005142-e94320efed33876d61bd28105d9ae523` · antes da 0017/0018 `00003dc3-00000112-00005142-67945e949f89c0f8b47bb6d811f989e3`. Versão anterior (rollback do código): `15501858`. Bookmark antes da `15501858` (sem migration): `000043cd-0000001c-00005149-a3aca96ce4906b60804521cb4a66e3cd`. Bookmark antes da `75d81c53` (sem migration): `000043bd-0000001c-00005149-103d977223b507a9902a46926ca8adc9`. Bookmark antes da `f3674e7e` (sem migration): `000043b9-00000004-00005149-d719c1de1e657a5748fe1f8d537de67b`. Bookmark antes de 21/12 (sem migration): `00004330-000000c4-00005148-466f566e54cda843cf8a48ee83857315`. Bookmark antes da 0.20.0 (sem migration): `00003dd6-0000027e-00005143-b3b24908441ed7f2aaa8aca5fda29712` · antes da 0.19.0 (sem migration): `00003dd6-0000012a-00005143-225998ae6391138c303bb0c7ca2ee602`. Bookmarks sem migration: antes da 0.17.1 `00003dc9-000001c2-00005143-3bc981822ac7630029012db987f48da6` · antes da 0.17.0 `00003dc9-0000016e-00005143-6d19bfa7d7b475d854212db691e84bee` · antes da 0.16.0 `00003dc9-00000020-00005143-a7fe6e45f06b7782b9ee5ff4083c2612`. A arena de teste é “Arcoplay” (`/arenas/arcoplay`; `/arenas/arcoplay-2` redireciona).

URLs públicas:

| URL | Página |
|-----|--------|
| `/arenas` | Todas as arenas (com quadra e fora de `churned`) |
| `/arenas/:arena` | Arena: quadras em círculos com foto (filtram na hora), dia e hora numa linha, replays grandes + patrocinadores |
| `/quadras` | Todas as quadras, agrupadas por arena |
| `/arenas/:arena/:quadra` | A mesma tela com a quadra escolhida (QR): o que acabou de sair com Enviar/Salvar, atalhos por hora, outros dias, prévia ao segurar · `/qr` = cartaz |
| `/replay/:id` | Replay em tela cheia; arrastar troca pros outros lances do dia da quadra |
| `/jogo/:arena/:quadra/:dia/:horas` | Link do jogo pro grupo (`…/2026-12-21/19-21`; quadra `todas` = arena toda): abre só com os lances do horário, com prévia |
| `/meus-lances` | O que a pessoa assistiu, enviou ou salvou naquele aparelho, sem cadastro |

`:arena` = `venues.public_key` (gerado do nome ao criar; migration 0011 preencheu os vazios) · `:quadra` = `courts.public_key`.
Atalhos/antigos redirecionam (301): `/quadra/:key[/qr]`, `/q/:key`, `/c/:key`, `/galeria/:key[?court=]`, `/g/:key`. QR impresso antigo continua funcionando.

## Desenvolvimento

```bash
npm install
npm run db:migrate:local
npm run dev          # Worker (wrangler)
npm run dev:web      # Vite (web/)
npm run typecheck
```

Scripts úteis:

| Script | Uso |
|--------|-----|
| `npm run setup` | Wizard de instalação (PC na mesma LAN da Pi) |
| `npm run edge` | Roda o agent local (dev / testsrc) |
| `npm run admin:device` | Cria device + token (CLI) |

## Deploy

Credenciais: `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` no `.env` da raiz (gitignored; token "loop-replay-deploy": Workers + D1, só a conta e a zona `loopreplay.com.br`). `account_id` também está no `wrangler.jsonc`.

Ordem (sempre):

```bash
npm run typecheck
npx wrangler d1 time-travel info replay-db          # anote o bookmark (ponto de restauração)
npx wrangler d1 migrations list replay-db --remote  # o que está pendente
npm run db:migrate:remote                           # 1º banco…
npm run build:agent && npm run build:web            # …depois o código:
npx wrangler versions upload --message "…"          # sobe SEM tráfego → imprime a "Version Preview URL"
# testar na prévia: /, /arenas/<arena>, /painel, /api/health (todos 200)
npx wrangler versions deploy <version-id>@100% -y   # só então vai pra produção
```

> **Por que prévia:** em 14/12 um `npm run deploy` subiu com o `index.html` quebrado (500 em todas as páginas, API ok) — a mesma build, reenviada, funcionou. Testar a prévia antes de promover evita derrubar o site. `npm run deploy` direto continua existindo, mas só pra emergência.

- Migration **antes** do deploy: código novo pode gravar valores que o banco antigo recusa (ex.: CHECK de `device_events`).
- Teste local antes: `rm -rf .wrangler/state && npm run db:migrate:local`, semear dados, `npm run build:web && npx wrangler dev --local`.
- Depois: conferir `/api/health`, a página de uma quadra e se o device continua com `last_seen_at` atualizando (heartbeat a cada 60 s).
- Logo depois do `versions deploy`, por uns 30 s o Cloudflare mistura as duas versões e a página pode abrir em branco (JS da versão nova pedido à antiga, que devolve HTML). Espere e confira de novo antes de pensar em rollback; nada disso fica em cache.
- Rollback do banco: `npx wrangler d1 time-travel restore replay-db --bookmark=<bookmark>` · do código: `npx wrangler rollback`.

## Edge (Pi)

Config:

- `/etc/replay/edge.env` — token, API, serial (ver `edge/.env.example`)
- `/etc/replay/cameras.json` — N câmeras + mapa RF (ver `edge/cameras.json.example`)

Multi-cam: cada entrada tem `court_key` + `rtsp` (+ `mac` opcional); `buttons[]` mapeia código RF → `court_key`.  
Sem RTSP → `testsrc`. Transport padrão: **tcp**.

Agent atual: **0.11.4** (na branch do painel novo; produção roda 0.11.3) · Pi em lugar sem acesso: painel → Dispositivos → **Remoto** (ver [setup.md](docs/setup.md#pi-em-lugar-sem-acesso-manutenção-remota))

- 0.12.1: comando `tailscale_subnet` — a Pi vira **ponte do Tailscale pra rede das câmeras** (4via6: câmera `.10` da Pi nº 7 = `http://192-168-10-10-via-7/`, de qualquer lugar com Tailscale). `loop-ctl ts-subnet` (precisa de “Atualizar scripts”); aprovar a rota no painel do Tailscale. Heartbeat leva `ts` (ligado/aprovado). Migration 0020.
- 0.12.2: o resultado de um comando é reenviado até 4 vezes (a rede piscou quando o Tailscale passou a anunciar a rota e o `tailscale_subnet` da Pi de teste ficou “Aplicando…”). No painel novo, comando sem confirmação aparece como “a Pi não confirmou”, sem spinner nem erro.
- `loop-ctl ts-subnet` (scripts `dacd9455bc05`): grava `accept_ra = 2` junto com o forwarding — com `forwarding=1` o kernel ignora o RA, a rota IPv6 padrão some e o tailscaled perde a coordenação (Pi “offline” no painel do Tailscale, rota nunca aparece). O “Desligar” zera o forwarding na hora.
- 0.12.3: **vigia do ESP** — porta aberta e 35 s sem HB → recupera sozinho em 3 níveis (pulso no EN → reabrir a porta → `loop-ctl button-usb-reset`, que re-enumera a ponte USB sem cortar energia). Enquanto tenta, o heartbeat leva `button_recovering` e não abre aviso; esgotou → “botão sem sinal” (e-mail) e repete a cada 5 min. O log guarda o boot do ESP quando ele não chega ao 1º HB. Precisa de “Atualizar scripts” pro 3º nível.
- 0.12.4: a porta do ESP abre com `O_NOCTTY` e o agent ignora SIGHUP — sem isso, quando o USB sumia o kernel derrubava o agent e o `button-usb-reset` no meio (ESP ficava com `authorized=0` até alguém mexer; achado na simulação). Porta sumida há 60 s → o agent chama `button-usb-reset`, que religa a ponte serial desautorizada (CH9102/CP210x/FTDI/ESP).
- 0.12.5: USB do ESP saindo → a leitura dá EOF (sem erro nem "close") e o agent ficava preso ao `ttyACM0` morto enquanto o ESP voltava como `ttyACM1`. Agora EOF reabre a porta, e o vigia reabre se `/dev/replay-button` passar a apontar pra outra tty.
- 0.12.6: só o leitor atual da porta reage a erro/EOF (o antigo soltava EBADF depois do “reabrir” e fechava a porta nova). **Simulado na Pi de teste (15/12)**: ESP preso em reset uma vez → volta na tentativa 1 (0,3 s); preso de novo a cada 50 ms → tentativas 1 e 2 falham, a 3 (USB) solta e o ESP volta em 61 ms, agent sem reiniciar; porta sumida (USB desautorizado) → religada em 60 s. Sem e-mail durante as tentativas. Script: segura o EN pelo RTS da própria tty (usuário `pi` está no grupo `dialout`).
- 0.13.0: **recorte ajustável por câmera** (`crop` no `cameras.json`: posição + zoom até 2×), editado no painel novo com a foto da câmera e prévia com patrocinadores. Giro 180° agora desvira o replay 9:16.
- 0.14.0: **formato por câmera** — `format: "16:9"` no `cameras.json` gera o replay deitado em 1280×720 (recorte no formato, patrocinadores no layout 16:9 da arena, `aspect` no upload). Migration 0021 (`clips.aspect`, `venue_sponsors.x16/y16/w16`). Site e painel se ajustam ao formato.
- 0.15.0: **live no YouTube** — comando `live` (migration 0022): a Pi repassa o vídeo de uma câmera pro YouTube sem recodificar (`-c:v copy` + áudio mudo AAC, que o YouTube exige), uma live por vez, reconecta sozinha (5→60 s) e desliga no tempo máximo (15 min–8 h). Chave da transmissão sai do banco quando a Pi recebe; estado em `live.json` (0600) pra voltar depois de reinício. Heartbeat leva `live`; o site mostra “Ao vivo agora · Assistir no YouTube” na quadra quando há link pra assistir.
- 0.15.1: comando chegou → o próximo heartbeat vem em 5 s (o “modo rápido” só começava depois do heartbeat de 60 s já marcado; valia pra todo comando). Live: heartbeat extra logo depois de ligar/desligar (status no painel em ~5–10 s); “iniciar” que ficou na fila mais de 15 min (Pi sem internet) é recusado em vez de começar a transmitir de surpresa. Painel mostra o estado pedido assim que a Pi confirma; cartão da quadra na arena ganha selo “▶ LIVE”. Link pra assistir pode ser colado com a live no ar (ação `link` do comando `live`, sem reiniciar a transmissão) — o YouTube só dá o link depois que a live começa.
- 0.16.0: **“Gravar na Pi” sem reiniciar o agent** — o comando `set_cameras` chama `loop-ctl put-cameras hot` e o agent relê o `cameras.json`: rotação/recorte/formato valem no próximo replay sem parar nada; RTSP/transporte/som diferente religa só o ffmpeg daquela câmera (espera os replays aceitos terminarem, até 40 s); câmera nova começa a gravar, removida para (live dela também). O ESP não reseta. loop-ctl antigo ignora o `hot` e reinicia como antes. **Status por câmera:** heartbeat `buffers: {<quadra>: {ok, down_s, restarts_1h}}` (parada = sem segmento novo há > 60 s); o “câmera ligada” do site e o alerta “câmera parada: <quadra> há N min” passam a ser por quadra. Atualizar agent/reiniciar/reboot pelo painel esperam a fila de replays (até 40 s). `install-agent` cria o drop-in `SuccessExitStatus=SIGKILL` (parada não aparece mais como “failed”). Testes: `npm test`.
- 0.20.0: **pausar câmera** pelo painel (Câmeras › “Pausada” + Gravar na Pi, sem reiniciar): `paused: true` no `cameras.json` — o agent para o buffer dela, recusa replay/live dessa quadra, manda `buffers.<quadra>.paused` e a nuvem não alerta (nem conta como parada); a quadra aparece fora do ar na página pública. Retomar = desmarcar e gravar.
- 0.19.0: **rede do local na faixa das câmeras** (ex.: roteador da arena em `192.168.10.x`): o `loop-netwatch` põe a rota das câmeras na frente (métrica 10 no perfil `cams`), desliga o adaptador USB que pegar IP nessa faixa (internet segue no Wi‑Fi; tenta de novo só se for replugado ou a Pi reiniciar) e escreve `/var/lib/loop-netwatch/overlap`; o agent manda `net_overlap` e o painel/e-mail avisam. Wi‑Fi nessa faixa fica (é a internet) e não dispara mais o “cabo → 192.168.10.1” a cada 15 min (que derrubava as câmeras por alguns segundos). Inclui as correções da 0.18.3 (nunca publicada sozinha):
- 0.18.3: **causa real do travamento de 16/12**: o `destroy()` do leitor da porta do ESP já fecha o fd (mesmo com `autoClose:false`); o agent fechava de novo (`closeSync`) e, com o número já reaproveitado por outro processo, fechava o pipe dele. Agora só o `destroy()` fecha. Também (revisão de código): gravação do ESP com tempo total ≤ 360 s (< 420 s do agent), `grep` do log não derruba o `esp-flash`, teste de internet do “Conectar agora” limitado a 60 s de verdade, folga de 10 s no `runProc`, detector de heartbeat preso com relógio monotônico, replay de câmera removida usa a câmera do aperto, lista de últimos apertos limitada.
- 0.18.2: **agent não trava mais o heartbeat** (16/12 a Pi ficou “offline” com o agent vivo depois de gravar o ESP): a porta do ESP só é fechada depois que a leitura em andamento termina (leitura na fila + fd reaproveitado liam o pipe de outro processo); `runProc` sempre devolve (sai/estoura o tempo → resolve, mesmo com pipe preso); heartbeat preso > 3 min → o agent se reinicia sozinho.
- 0.18.1: gravação do ESP com `--no-stub` (o `esptool` do Debian vem sem o stub flasher — dfsg; grava pela ROM do ESP32); resultado lido do log do loop-ctl.
- 0.18.0: **firmware do ESP pelo painel** (Manutenção › Atualizar firmware do ESP; comando `esp_flash`, migration 0023): o binário vem no deploy (`npm run build:firmware` → `firmware/button/dist/`, embutido no bundle e servido em `/edge/firmware`), a Pi confere o hash, solta a porta, grava o app (0x10000) com o `esptool` do Debian (apt na 1ª vez) e confere a versão que o ESP manda. Firmware **1.2.0**: `INFO` com `RF=` (sinais de rádio ouvidos desde o boot). **Trocar de Wi‑Fi pelo painel** (Rede e Wi‑Fi › ⋯ › Conectar agora; `wifi_edit` ação `switch`): testa a internet pelo Wi‑Fi novo por 60 s e volta sozinha pra rede anterior se não tiver. **Testes do Worker**: `npm run test:worker` (wrangler dev local com banco próprio).
- 0.17.1: linha `INFO` do ESP cortada pelo reset (vem colada no texto de boot do chip) é descartada. Investigado 16/12: abrir a porta do ESP = 1 reinício dele (hardware: DTR/RTS no CH9102); não há reinício duplo.
- 0.17.0: **botões** — último aperto ouvido por código RF (`buttons_last` no heartbeat, salvo em `STATE_DIR/buttons-last.json`); o painel mostra “· há 3 h” em cada botão (âmbar depois de 3 dias ou “nunca apertado”), nome por botão (`buttons[].name` no cameras.json, só pro painel) e **Testar botão** (usa o `rf_learn`: escuta o próximo aperto e diz a quadra; botão cadastrado gera replay de verdade). **ESP**: firmware **1.1.0** manda `INFO FW=… UP=… RESET=…` no boot e a cada 60 s; o agent leva `esp: {fw, up_s, reset, reboots}` e o painel mostra versão, tempo ligado e motivo do último reset (travou/queda de tensão em vermelho). ESP com firmware antigo segue funcionando (“firmware antigo”). **Gráficos** de Wi‑Fi, RAM, temperatura e tempo do replay (24 h / 7 dias, do histórico de heartbeats: `GET /admin/devices/:id/history`). **Painel novo vira o `/painel`**; o anterior em `/painel-antigo`.
- 0.12.0: **som por câmera** (`audio: true` no `cameras.json`, desligado por padrão: buffer converte pra AAC 16 kHz, replay sai com som) e **patrocinadores gravados no replay** (heartbeat traz `sponsors_version`; mudou → baixa `/edge/sponsors`, guarda em `STATE_DIR/sponsors` e sobrepõe na posição do layout). Patrocinador/som com problema nunca derruba o replay. Migration 0019.
- 0.11.4: comandos `wifi_list` (redes Wi‑Fi salvas na Pi) e `wifi_edit` (trocar senha / esquecer, via `loop-ctl wifi-edit` — precisa de “Atualizar scripts”). Migration 0018.
- 0.11.3: **RAM no painel** (livre agora/mínimo 1 h, durante replay, buffer, swap; aviso < 100 MB) e o agent sai na hora (antes travava 10 s na porta do botão até o SIGKILL).
- 0.11.2: autoteste do codificador com **vídeo real** da câmera → na Pi 3 escolhe o **chip de vídeo** (replay ~30% mais rápido: geração 10,4 → 6,8–7,8 s, total 14,7 → 10,6–11,6 s). **Testar desempenho** no painel (`bench_clip`).
- 0.11.0: sinal de vida com relógio próprio (não atrasa durante replay), tempos de replay no painel (`clips_slow` > 45 s vira aviso), geração com `nice 10`.
- 0.10.0: **fila de replays** — dois botões quase juntos geram os dois (cópia do lance na hora, geração um por vez, cooldown por quadra).
- 0.9.x: câmeras pelo painel (procurar, testar, adicionar/remover, configurar Hikvision/Intelbras, ajustar vídeo, leitura do stream), **+ botão** (aprender RF) e **Disparar replay**.

- 0.5.1: eventos `serial_*` / `rf_*` no heartbeat → painel.
- 0.8.0: rede no painel (saída de internet, Wi‑Fi/sinal, reserva), failover cabo↔Wi‑Fi e hotspot de reserva, fila offline 1000 MB, `wifi_save` e `update_tools`.
- 0.7.0: **manutenção remota** — executa comandos do painel (diagnóstico, foto, atualizar, reiniciar, rede, câmeras) via `loop-ctl`.
- 0.6.1: heartbeat e `/health` com `net` (IPs por interface) e `net_clash` (cabo na mesma faixa do Wi‑Fi — ver [incidente 14/12](docs/setup.md#incidente-1412-ssh-sumindo-em-casa)).
- 0.6.0: **reencontra a câmera pelo MAC** quando o IP muda (DHCP da arena): após 3 falhas rápidas do RTSP varre a(s) faixa(s) da Pi, acha o MAC e troca o host na URL. MAC vem do `cameras.json` ou é aprendido do ARP após 30 s gravando. Estado em `/var/lib/replay/cam-state.json` (só vale enquanto o `rtsp` do `cameras.json` for o mesmo). `/health` mostra `ip`, `mac`, `relocations` por câmera.
  - Eventos `camera_relocated` / `camera_mac_learned` aceitos no Worker desde a migration 0011.

```bash
curl -s http://127.0.0.1:8788/health
sudo journalctl -u replay-agent -f
# atualizar só o agent (ou wizard → passo 5 → "Só atualizar agent"):
scp edge/agent.mjs pi@IP:/tmp/agent.mjs
ssh pi@IP 'sudo install -o root -g root -m 644 /tmp/agent.mjs /opt/replay/agent.mjs && sudo systemctl restart replay-agent'
```

## Botão RF (ESP32)

- RXB6 DATA → **GPIO 27**, VCC/GND, antena ~17 cm  
- Wire button **desligado** por default (`ENABLE_WIRE_BUTTON=0`) — GPIO4 é touch e gera falso `BTN`  
- Gravar: Arduino IDE + board esp32 + lib `rc-switch` · sketch `firmware/button/button.ino`  
- Na Pi: symlink `/dev/replay-button` (udev do `install.sh`)

## Painel admin

Dispositivos: status, temperatura, internet, **tempos de replay** (média, geração, fila, pior, processador/chip) e **RAM** por Pi · **Eventos**: `boot`, `press`, `clip_ok` / `clip_fail`, `ffmpeg_restart`, `queue_drop`, `serial_up` / `serial_down`, `rf_learn` / `rf_ignore`, `camera_relocated` / `camera_mac_learned` · **Remoto**: comandos e câmeras (ver [setup.md](docs/setup.md#pi-em-lugar-sem-acesso-manutenção-remota)).

**Avisos por e-mail** (cron a cada 5 min): Pi offline > 10 min, quente, throttled, buffer parado, fila, botão sem sinal, Wi‑Fi fraco, rede reserva, cabo na faixa do Wi‑Fi, câmera reiniciando, replay lento, pouca RAM. Envio pelo Email Routing da Cloudflare (`avisos@loopreplay.com.br` → `gabrieltenoriovaz@gmail.com`, binding `EMAIL` com destino verificado). Botão **Testar e-mail de aviso** no topo de Dispositivos.

Tipo novo de evento exige migration (CHECK de `device_events`) + `DEVICE_EVENT_TYPES` (`src/index.ts`) + rótulo no painel (`web/src/admin/`). Ver [docs/sistema.md](docs/sistema.md#6-dados-d1).

## Instalação de arena

Guia completo (rede cams, wizard, RF, Tailscale, troubleshooting): **[docs/setup.md](docs/setup.md)**.

Resumo:

```bash
npm run setup   # http://127.0.0.1:8799
```

Modo A (switch PoE burro tipo Haiz, câmeras suas):

```
Pi eth0 ── Uplink do switch
Cams    ── portas PoE
Pi wlan ── Wi‑Fi da casa (SSH / wizard)
Rede cams: 192.168.10.0/24 (Pi = .1)
```

Modo B (câmeras da arena): Pi no roteador/switch da arena (cabo → IP automático) ou no Wi‑Fi de lá.

**Acesso à Pi em local novo:** salve o hotspot do celular como **rede de reserva** (wizard, passo 4) antes de sair. Na arena: hotspot → notebook no hotspot → **Procurar Pi** → troca a Pi pro Wi‑Fi do local (com volta automática se a senha estiver errada).

## Licença

ISC · ver `package.json`.
