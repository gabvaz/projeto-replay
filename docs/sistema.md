# Loop Replay — referência técnica

> Fonte de verdade do que está **implementado** (dez/2026, agent 0.8.0).
> Substitui `docs/guia-replay.html` / `Replay-guia-sistema.pdf` (out/2026, agent 0.4.5 — histórico).
> Instalação passo a passo: [setup.md](setup.md) · visão geral e comandos: [README](../README.md).

## 1. O produto em uma frase

Jogador aperta um botão na quadra → os ~20 s **anteriores** (buffer circular na Pi) + 3 s depois viram um MP4 → sobem pra nuvem → aparecem na página da quadra (QR). Clips expiram em 7 dias.

Não é NVR, não é live, não transcodifica na nuvem. Gatilho é local (controle RF → ESP32 → Pi). A nuvem só recebe, guarda, lista e entrega.

| Camada | Onde | Faz | Não faz |
|---|---|---|---|
| Quadra | Câmera IP (RTSP) + controle RF 433 MHz | Imagem contínua; aperto | Upload, internet |
| Borda | Raspberry Pi (3 B+ no piloto) + ESP32/RXB6 no USB | Buffer, clip, fila, upload, heartbeat | Servir site |
| Nuvem | Cloudflare Worker + D1 + R2 | Slot de upload, storage, páginas, painel, portal, retenção, alertas | Falar com câmera/ESP |

O Worker **não alcança** a câmera. A API local do agent escuta só em `127.0.0.1:8788`.

## 2. Rede na arena (wizard, passo 7)

**Modo A · rede própria** (você leva as câmeras):

```
Internet ── Wi‑Fi ── Pi wlan0
                     Pi eth0 (192.168.10.1/24, nmcli "cams", never-default) ── Uplink switch PoE ── câmeras 192.168.10.10/.11…
```

**Modo B · rede da arena** (câmeras já instaladas, qualquer marca): Pi entra na rede do local (cabo → `loop-eth` DHCP, ou Wi‑Fi). Descoberta (`setup/pi-tools/loop_discover.py`): ARP passivo + ONVIF WS‑Discovery + SADP (Hikvision/HiLook) + nmap. Câmera com IP fixo de outra faixa → **IP extra** na interface da Pi (`/api/net/alias`, opcionalmente persistido no NetworkManager), sem mexer na câmera.

**Acesso à Pi** (wizard, passo 4, `loop_wifi.py`): perfil `loop-reserva` (hotspot do celular, prioridade 0) + redes do local `loop-<ssid>` (prioridade 10). Troca roda desanexada (`systemd-run`) com volta automática pra rede anterior → reserva. Log: `/tmp/loop-wifi-switch.log`. **Procurar Pi** (notebook): último IP → `<hostname>.local` → OUI Raspberry no ARP → varredura da porta 22, aceitando só quem responde à chave SSH com o mesmo hostname.

Requisitos na Pi: Raspberry Pi OS Bookworm+ (NetworkManager/`nmcli`), `python3`; `nmap` é instalado sob demanda.

## 3. Botão (firmware `firmware/button/button.ino`)

ESP32 + receptor **RXB6 433 MHz** (DATA → GPIO 27, antena ~17 cm), lib `rc-switch`. Botão de fio **desligado** por default (`ENABLE_WIRE_BUTTON=0`; GPIO4 é touch e gerava `BTN` falso — se ligar, use GPIO 16). USB serial 115200, uma linha por mensagem.

| Direção | Linha | Significado |
|---|---|---|
| ESP → Pi | `RF <code>` | Todo código ouvido, **mesmo com o ESP ocupado** (learn; dispara se mapeado) |
| ESP → Pi | `BTN <code>` / `BTN` | Disparo com o ESP livre (com código RF / fio) — com código, é eco do `RF` logo antes |
| ESP → Pi | `HB` | Heartbeat a cada 10 s |
| Pi → ESP | `ACK` · `REC` · `OK` · `ERR` · `BUSY` | Vivo · gravando · clip ok · falhou/sem mapa · ocupado |
| debug → ESP | `T` | Simula aperto |

LED azul (GPIO 2): aceso = conversando com a Pi · apagado = sem host (32 s sem ACK) · pisca 4 Hz = gravando · 2 s + piscadas = OK · pisca rápido = erro. LED vermelho = energia da placa.

Na Pi: regra udev `edge/pi/99-replay-button.rules` cria `/dev/replay-button` para CP210x (`10c4:ea60`), CH340 (`1a86:7523`), CH9102 (`1a86:55d4`), ESP32‑S3/C3 nativo (`303a:1001`). Chip fora da lista = sem symlink = agent não acha o botão.

Um aperto gera várias linhas `RF` do mesmo código (rajada). Sem mapa RF salvo, **todo** aperto dispara replay na 1ª quadra.

**Vários controles (0.10.0):** o ESP é um só pra todos os controles e, enquanto mostra "gravando", não manda `BTN` de outro controle — mas continua mandando `RF <code>`. O agent aceita o aperto pela linha `RF` (o `BTN` logo atrás é só eco) e põe na **fila de replays**: o LED acompanha um replay por vez (REC → OK/ERR); os outros entram em silêncio e saem na sequência. Dois controles **exatamente** juntos podem colidir no rádio (433 MHz é um canal só) — limite físico. O LED desiste do "gravando" em 60 s (`RECORDING_TIMEOUT_MS`): com fila longa o replay sai mesmo se o LED marcar erro.

## 4. Agent (`edge/agent.mjs`, sem deps npm)

Serviço `replay-agent` (user `replay`, `Restart=always`, `MemoryMax=500M` — só vale com o controlador de memória do cgroup ligado; ver Memória abaixo), config `/etc/replay/edge.env` + `/etc/replay/cameras.json`. Sem `EDGE_TOKEN` não sobe.

| Env | Valor instalado¹ | Função |
|---|---|---|
| `API_BASE` | `https://loopreplay.com.br` | Worker |
| `EDGE_TOKEN` | — | Bearer do device (D1 guarda só SHA‑256) |
| `CAMERAS_JSON` | `/etc/replay/cameras.json` | Multi‑câmera + mapa RF (manda sobre o legado) |
| `COURT_KEY` / `RTSP_URL` / `RTSP_TRANSPORT` / `CAMERA_MAC` | — | Legado 1 câmera |
| `PRE_ROLL_SEC` / `POST_ROLL_SEC` / `SEGMENT_SEC` | 20 / 3 / 2 (código: 15 / 3 / 2) | Janela do clip |
| `COOLDOWN_SEC` | 5 | **Por quadra**: ignora a mesma quadra de novo nesse tempo (rajada/repetição do controle); outras quadras não esperam |
| `CLIP_ENCODER` | `auto` | `auto`: autoteste ~45 s depois de subir gera o mesmo clipe no processador (libx264) e no chip de vídeo (`h264_v4l2m2m`, até 2,5 Mbps) a partir de ~18 s reais do buffer de uma câmera (sem câmera/buffer: amostra sintética de 4 s, que subestima o chip — não fica salva e repete em 2 min); confere 540×960 e que o chip entrega os mesmos quadros; usa o chip se for ≥ 20% mais rápido. `hw` força o chip (se passar no teste), `sw` força o processador. Resultado em `STATE_DIR/encoder.json` (refaz quando o agent/ffmpeg muda); falha do chip num clipe real → volta pro processador até o próximo boot. Medido na Pi 3 B+ com 4 câmeras 720p (15/12): processador 8,4–8,7 s, chip 5,8–6,1 s (−30%), mesma qualidade (SSIM 0,995–0,996); arquivo no teste +50% a +140% em cena parada, nos replays reais parecido com o do processador (0,6–3,2 MB). Falta medir na arena com movimento (o teste compara chip até 2,5 × 1,5 Mbps). Não compensaram: redimensionar rápido (`fast_bilinear`, mesmo tempo e qualidade menor) e decodificar no chip (2× mais lento). Só abrir o vídeo da câmera já custa ~3,9 s dos ~6 s |
| `REPLAY_QUEUE_MAX` | 6 | Replays esperando a vez de gerar; passou disso → `BUSY` + evento `queue_drop` |
| `OUTPUT_FORMAT` | `story` (código: vazio) | `story` = 9:16 540×960 re-encode (Pi 3, câmera 720p, cooler: aperto → pronto ~11 s no chip, ~15 s no processador; LED do ESP desiste em 60 s); vazio = copy |
| `CAMERA_ROTATION` | 0 | 0/90/270 (também por câmera no JSON: `rotation`) |
| `BUTTON_SERIAL` | `/dev/replay-button` | Só Linux |
| `BUFFER_DIR` | `/dev/shm/replay` | Segmentos `.ts` (RAM) |
| `OUTBOX_DIR` / `OUTBOX_MAX_MB` | `/var/lib/replay/outbox` / 1000 (200 antigo vira 1000) | Fila offline (todo `.json` ali é clip!) |
| `CAM_STATE_FILE` | `<dirname(OUTBOX_DIR)>/cam-state.json` | IP reencontrado / MAC aprendido |
| `HEARTBEAT_SEC` / `EDGE_PORT` | 60 / 8788 | |
| `DEVICE_ID` / `DEVICE_VENUE_ID` | — | Só informativo: o wizard grava pra saber de qual device/arena a Pi é (o agent ignora) |

¹ Escrito no `edge.env` por `install.sh` / wizard (igual ao `edge/.env.example`); entre parênteses, o padrão do código quando a variável falta.

`cameras.json`:

```json
{ "cameras": [{ "court_key": "quadra-1", "rtsp": "rtsp://admin:SENHA@192.168.10.10:554/Streaming/Channels/102", "transport": "tcp", "rotation": 0, "mac": "A4:14:37:00:00:01" }],
  "buttons": [{ "rf": "7591105", "court_key": "quadra-1", "label": "Q1" }] }
```

- **Buffer:** ffmpeg contínuo por câmera, `-c:v copy -an`, segmentos MPEG‑TS com `segment_wrap`. Backoff de restart 1/2/5/10/30 s (zera após 60 s vivo). Watchdog de stall mata o ffmpeg sem segmento novo há `max(3×SEGMENT, 6)` s.
- **Clip (fila, 0.10.0):** aperto aceito → espera post-roll → **copia na hora** os segmentos do lance (pela duração real) pra `BUFFER_DIR/_fila/<clip>/` (o buffer gira a cada ~40 s; 2–5 MB por replay em RAM) → espera a vez na fila (`encodeChain`: um re-encode por vez) → MP4 + thumb na outbox (`.json` por último = atômico) → upload com backoff 5 s → 5 min. `_fila/` é limpa no boot (replays que estavam na fila num reinício se perdem). Heartbeat/`/health`: `busy` (gerando agora) e `replays_pending` (aceitos ainda sem clipe). Recusa: mesma quadra em < `COOLDOWN_SEC` ou fila cheia (`REPLAY_QUEUE_MAX`).
- **Acesso às câmeras pelo Tailscale (0.12.1):** comando `tailscale_subnet` (`on`/`off`) → `loop-ctl ts-subnet` (JSON no stdin): liga o repasse de pacotes (`/etc/sysctl.d/99-loop-tailscale.conf`) e `tailscale set --advertise-routes=<prefixo 4via6>` (`tailscale debug via <nº> <faixa>`; `set` não mexe nas outras opções, ex. `--accept-dns=false`). O número da Pi (`devices.ts_site`, 1–255, único) é escolhido pela nuvem; a faixa é a da porta das câmeras (`net.eth0`). A rota precisa ser aprovada no painel do Tailscale (Machines › Edit route settings). Heartbeat `ts`: `{on, site, cidr, prefix, approved}` (`approved` = prefixo em `Self.PrimaryRoutes` do `tailscale status --json`, cache 2 min). Com `approved`, o painel monta o link da câmera `http://192-168-10-X-via-<nº>/`. Estado em `STATE_DIR/ts-subnet.json`.
- **Som (0.12.0):** por câmera, `audio: true` no `cameras.json` (painel › câmera › Som; **desligado por padrão** — privacidade). O buffer pega a 1ª faixa de áudio (`0:a:0?`, câmera sem microfone segue só com vídeo) e converte pra AAC mono 16 kHz 48 kbps (G.711 não cabe no MPEG-TS); o replay sai com AAC 64 kbps. A leitura das câmeras (`get_cameras` → `streams[*].audio`) diz se o som está chegando.
- **Recorte (0.13.0):** por câmera, `crop: {x, y, zoom}` no `cameras.json` (painel › câmera › **Recorte**). Janela 9:16 = maior que cabe na imagem ÷ `zoom` (1–2), posição `x`/`y` de 0 a 1 (canto esquerdo/de cima → direito/de baixo); sem `crop` = faixa do centro na altura toda, como antes. Contas em fração da imagem (`storyFilter`), então valem pra qualquer resolução e giro. O editor usa a foto da câmera (comando `snapshot`) e mostra a prévia com os patrocinadores; avisa quando o zoom deixa o replay borrado (menos de ~505 linhas reais pras 960). Giro 180° passou a desvirar o replay 9:16 (antes era ignorado).
- **Formato (0.14.0):** por câmera, `format: "16:9"` no `cameras.json` (painel › câmera › **Formato**; sem o campo = 9:16). 16:9 sai em **1280×720** (≈1,8× os pixels do 9:16: a geração demora mais na Pi 3), com o recorte no formato (janela 16:9 ÷ zoom; sem ajuste = imagem inteira) e os patrocinadores no **layout 16:9** da arena (`x16/y16/w16`, migration 0021; `/edge/sponsors` manda `frame16` e a Pi prepara os dois conjuntos de logos). O formato vai no `upload-slot` (`aspect`) e fica em `clips.aspect`; o site se ajusta: player deitado na largura, cartão da galeria com o vídeo inteiro sobre a própria imagem desfocada, destaque deitado. Trocar o formato zera o recorte daquela câmera.
- **Câmeras a quente e status por câmera (0.16.0):** “Gravar na Pi” (comando `set_cameras`) grava o `cameras.json` com `loop-ctl put-cameras hot` e o agent relê sem reiniciar (`reloadCameras`/`diffCameras`): rotação, recorte e formato só entram na geração do replay, então valem no próximo replay sem parar o buffer; RTSP/transporte/som diferente para e religa só o ffmpeg daquela quadra (depois dos replays aceitos, até 40 s); quadra nova começa a gravar e a removida para. O heartbeat leva `buffers.<quadra> = {ok, down_s, restarts_1h}` (parada = sem segmento novo há mais de 60 s, contando através dos reinícios do ffmpeg). A nuvem usa isso no “câmera ligada” da quadra (`COURT_LIVE_SQL`; Pi antiga cai no `buffer_alive` geral) e no alerta `buffer` (“câmera parada: <quadra> há N min”, `src/issues.ts`).
- **Live no YouTube (0.15.0):** painel novo › Pi › Câmeras e botões › **Live no YouTube** (quadra, chave do YouTube Studio, link pra assistir opcional, desliga em 1–8 h). Comando `live` (`start`/`stop`; a chave é segredo, mascarada ao entregar). A Pi roda um ffmpeg à parte: RTSP da câmera → `-c:v copy` + `anullsrc` AAC → `rtmps://a.rtmps.youtube.com:443/live2/<chave>`; não passa pela fila de geração (quase não usa CPU; ~2–4 Mbps de upload). Caiu → reconecta (5 s dobrando até 60 s; volta a 5 s depois de 1 min no ar). `live.json` em `STATE_DIR` guarda o estado pra retomar depois de reinício. Câmera em H.265 não serve (copy precisa de H.264). Heartbeat `live: {court_key, since, until, watch_url, on, restarts, error}`; `/api/courts/:key` (e cada quadra em `/api/venues/:key`) devolve `live_stream` quando a live dessa quadra está no ar com link: a arena e a quadra mostram o **player do YouTube embutido** (youtube-nocookie, mudo e tocando) quando o link tem o id do vídeo (`/live/ID`, `youtu.be/ID`, `watch?v=ID`); com o link do canal (`@canal/live`) fica só o botão “Assistir no YouTube”.
- **Patrocinadores (0.12.0):** heartbeat devolve `sponsors_version`; mudou → `GET /edge/sponsors` (posição em frações do quadro 540×960) + `/edge/sponsors/:id/image`; a Pi redimensiona cada imagem uma vez pro tamanho final e guarda em `STATE_DIR/sponsors/<versão>/` (sem internet, usa a última). Cada replay 9:16 aplica uma `overlay` por patrocinador depois do recorte (+~5% no tempo medido). Falhou com patrocinador → gera de novo sem ele (mantendo o som); falhou com som → gera sem. Replays já feitos não mudam. Heartbeat leva `sponsors: {version, n}` e `audio_courts`.
- **Memória (0.11.3):** o agent amostra a cada 5 s e guarda 1 h: `MemAvailable`/swap (`/proc/meminfo`), memória do serviço (`memory.current`/`memory.peak`/`memory.max` do cgroup do systemd — inclui agent, ffmpegs e o buffer em `/dev/shm`, que é RAM e conta no `MemoryMax=500M`) e o uso do `/dev/shm` (só quando o buffer é tmpfs). **Na Pi de teste os campos do serviço vêm vazios:** o controlador de memória do cgroup está desligado (padrão do Raspberry Pi OS; liga com `cgroup_enable=memory` no `/boot/firmware/cmdline.txt` + reboot) — nesse caso o `MemoryMax` também não é aplicado e só vale a RAM total. Heartbeat `mem` traz agora, mínimo/máximo da última hora e os valores durante geração de replay (`enc_*`). Painel: linha “RAM” no dispositivo (âmbar com < 150 MB livres ou serviço ≥ 80% do limite); alerta `memory` com < 100 MB livres (mínimo 1 h) ou serviço ≥ 90% do limite. Medido 15/12 (4 câmeras 720p, cena parada): 641 MB disponíveis de 905 em repouso; **mínimo 489 MB** no pior caso (Testar desempenho + 4 replays seguidos); swap 0; `/dev/shm` 9 MB (24 MB no pico). Estimativa na arena com movimento: buffer ~40 MB, 6 replays na fila ~36 MB.
- **Saída do agent (0.11.3):** `process.exit` travava com a leitura da porta do botão (fs em tty bloqueia uma thread do libuv) — o systemd esperava `TimeoutStopSec` (10 s) e matava; depois de erro fatal o agent podia ficar parado sem sair. Agora `hardExit()`: mata os ffmpegs, espera 300 ms pro log e se encerra com SIGKILL (o systemd reinicia em 3 s quando é erro).
- **Reencontro por MAC (0.6.0):** 3 falhas rápidas (<30 s) → varre as faixas IPv4 da Pi (conexão TCP 554 por host força ARP), acha o MAC, troca o host na URL, salva no `cam-state.json`, evento `camera_relocated`. Cooldown 2 min. MAC vem do `cameras.json` ou é aprendido do ARP após 30 s gravando (`camera_mac_learned`). Estado só vale enquanto o `rtsp` do `cameras.json` for o mesmo.
- **Rede (0.8.0):** `uplink` (interface da rota padrão = por onde a internet sai), `wifi` (`ssid`, `dbm`, `signal`, `con`, `reserve`). `net_clash` só conta cabo **sem rota padrão própria** (adaptador USB no roteador da arena é legítimo). Porta das câmeras = `eth0`/`end0` (helper e wizard).
- **Rede (0.6.1):** heartbeat e `/health` levam `net` (`{eth0: ["192.168.10.1/24"], wlan0: [...], tailscale0: [...]}`) e `net_clash` quando o cabo está na mesma /24 do Wi‑Fi (a Pi passa a responder pelo cabo e o SSH pelo Wi‑Fi cai).
- **HTTP local (`127.0.0.1:8788`):** `/health` (versão, botão, câmeras com `ip`/`mac`/`relocations`/`buffer_alive`, fila, `net`), `/ui`, `POST /local/replay?court=`, `/local/rf/recent`, `/local/serial-t`.
- **Heartbeat (0.11.0):** relógio próprio — o próximo é agendado antes de mandar o atual; cada envio desiste em 20 s; falhou → tenta de novo em 15 s; anterior ainda no ar → pula (`hb.skipped`). Antes, um envio lento (até 120 s) empurrava os seguintes (ensaio 14/12: 2 min sem sinal durante 2 replays). Payload leva `clips` (tempos da última hora: total aperto→pronto, fila, geração, codificador; painel mostra e `clips_slow` > 45 s vira aviso) e `encoder_test`. Geração de clipe roda com `nice 10` (buffer, agent e heartbeat primeiro).
- **Heartbeat:** `POST /edge/heartbeat` a cada 60 s com estado + eventos (`boot`, `press`, `clip_ok`, `clip_fail`, `ffmpeg_restart`, `queue_drop`, `serial_up`/`serial_down`, `rf_learn`/`rf_ignore`, `camera_relocated`/`camera_mac_learned`). Tipo fora de `DEVICE_EVENT_TYPES` é descartado pelo Worker.

Instalação: `edge/pi/install.sh` (fases `pkgs|node|app|udev|journal|service|watchdog|tailscale`, idempotente, não sobrescreve `edge.env`/`cameras.json`). Watchdog de hardware + journald 50 MB.

## 4b. Manutenção remota

- **Canal:** `device_commands` (migration 0012). Admin cria (`POST /admin/devices/:id/commands`), o heartbeat devolve até 5 pendentes em `commands` e marca `sent`; o agent executa e manda `POST /edge/commands/:id/result` e arquivos em `PUT /edge/commands/:id/files/:name` (R2 `diag/<device>/<cmd>/`, 7 dias). Pendente > 24 h expira.
- **Tipos:** `diag`, `snapshot`, `update_agent`, `update_tools`, `restart_agent`, `reboot`, `net_reset_eth`, `net_restart`, `get_cameras` (+ `streams`: leitura de cada câmera a partir dos últimos segmentos do buffer, sem sessão nova na câmera), `set_cameras` (senha `***` é recuperada da config atual ou de um `test_camera` recente), `scan_cameras` (`loop-ctl scan-cams` → `loop_discover.py --iface eth0`, vem no bundle de scripts), `test_camera` (ffmpeg tenta os caminhos RTSP da marca, para no 1º 401, devolve foto e a leitura do stream — `probeVideo`: codec, resolução, fps, intervalo de quadro-chave, bitrate, via ffprobe ~8 s; RTSP completo fica só na Pi em `tested-cams.json`, 24 h), `camera_config` (`loop-ctl camcfg` → `loop_camcfg.py`, JSON com a senha no stdin: alcança a câmera com IP temporário /32 na porta das câmeras, confere o MAC (IP duplicado para), ativa Hikvision nunca usada — `POST /ISAPI/Security/challenge` RSA‑1024 + AES‑128‑ECB via `openssl` → `PUT /ISAPI/System/activate` —, ajusta vídeo pela capacidade do stream (ISAPI `Streaming/channels/10x` · Intelbras/Dahua `configManager.cgi Encode[0]…`) e muda o IP (ISAPI `Network/interfaces/1/ipAddress` + reboot · `Network.eth0.*`); para no 1º 401; `action=video` sem senha usa a da `cameras.json`), `rf_learn` (escuta o próximo botão RF por 60 s e devolve o código; o painel associa à quadra e grava com `set_cameras`), `trigger_clip` (replay da quadra pelo painel, mesmo caminho do botão), `bench_clip` (“Testar desempenho”: copia ~18 s reais do buffer de uma câmera e gera o clipe de cada forma — processador, chip de vídeo até 2,5 Mbps e até 1,5 Mbps — N vezes cada, mais “só abrir” e “abrir + recortar” pra separar o custo; mede tempo, tamanho e SSIM contra uma referência libx264 crf 14; devolve um quadro de cada e 6 s do processador e do chip. Cada etapa entra separada na fila de geração, então um replay apertado no meio espera só a etapa atual; migration 0016), `wifi_save`, `wifi_list` (0.11.4: redes salvas no NetworkManager — nome, SSID, em uso, prioridade, reserva, com/sem senha; sem root, senha nunca sai da Pi), `wifi_edit` (0.11.4: `password` troca a senha de uma rede salva pelo uuid — na rede em uso vale na próxima conexão, sem derrubar; `forget` apaga uma rede que **não** está em uso; `loop-ctl wifi-edit`, JSON no stdin; senha mascarada/apagada como no `wifi_save`). Depois de receber comando, o agent faz heartbeat a cada 5 s por 5 min (e enquanto há comando rodando); comandos que chegam com outro em andamento entram numa fila (antes eram descartados e ficavam "executando"). Senhas (`wifi_save`, `test_camera`, `set_cameras`) são mascaradas na listagem e apagadas do D1 na entrega. Senha do `camera_config` também é mascarada. Migrations 0012–0016, 0018 e 0020. Tipo novo = CHECK da migration + `COMMAND_TYPES` (`src/remote.ts`) + `runCommand` no agent + `ACTIONS`/`LABEL` em `web/src/admin/remote.tsx`.
- **Root:** o agent (usuário `replay`) só pode `sudo -n /opt/replay/bin/loop-ctl <sub>` (`/etc/sudoers.d/loop-replay`); subcomandos fixos, entradas em `/var/lib/replay/{agent,cameras}.new.*`. Ações que derrubam o agent rodam com atraso (`systemd-run --on-active`) pra o resultado chegar antes.
- **Update de scripts:** `GET /edge/tools` (`loop-netwatch`, `loop-ctl`, `loop-guard`, com sha256) → `loop-ctl install-tools` (bash -n + autoteste do `loop-ctl`/`loop-guard` novos, anteriores em `/opt/replay/bin/prev`). **Um lado por vez**, 30 min entre eles: vigia/helper novos são vigiados pelo `loop-guard` (volta se a Pi ficar 20 min sem internet em 3 h); `loop-guard` novo é vigiado pelo `loop-netwatch` (volta se parar de rodar 15 min ou a Pi ficar 20 min sem internet; confirmado após 30 min ok). Se vier tudo junto, troca só o `loop-guard` e avisa pra rodar de novo.
- **Update do agent:** `GET /edge/agent` devolve o `edge/agent.mjs` embutido no Worker (`scripts/gen-agent-bundle.mjs` → `src/generated/agent-bundle.ts`, gerado em dev/typecheck/deploy) com sha256. Anterior fica em `/opt/replay/agent.prev.mjs`.
- **Autocura:** `loop-netwatch.timer` (2 min, root) — ver [setup.md](setup.md#pi-em-lugar-sem-acesso-manutenção-remota). Instalado pela fase `remote` do `install.sh` (wizard passo 5).

## 5. Nuvem (Worker `projeto-replay`)

`src/index.ts` (público + edge), `src/remote.ts` (comandos remotos), `src/admin.ts` (`/admin`, painel), `src/arena.ts` (`/portal`, portal da arena), `src/auth.ts` (PBKDF2‑SHA256 100k, cookie de sessão), `src/jobs.ts` (crons), `src/queries.ts`, `src/lib.ts`.

Bindings: D1 `DB` (`replay-db`), R2 `CLIPS` (`replay-clips`), `ASSETS` (SPA `web/dist`), `EMAIL` (opcional). Vars: `RETENTION_DAYS=7`, `DEVICE_OFFLINE_SEC=180`, `APP_URL`, `SUPPORT_WHATSAPP`, `ALERT_EMAIL_FROM/TO`. Secrets: `SESSION_SECRET`, `IP_HASH_SALT`, `BOOTSTRAP_ADMIN_*`, `ADMIN_TOKEN`.

`assets.run_worker_first` lista os paths que o Worker trata antes do SPA (inclui `/quadra/*`, `/galeria/*`, `/g/*` pros redirects e `/jogo/*` pra prévia do link). **Rota nova de servidor fora de `/api/*` precisa entrar ali.**

Crons: `*/5 * * * *` alertas de equipamento (offline > 10 min + anomalias do heartbeat de `payloadIssueList` em `src/queries.ts`: `hot`, `throttled`, `buffer`, `queue`, `button`, `wifi_weak`, `reserve`, `net_clash`, `camera`, `clips_slow`, `memory`; abre/fecha em `alerts`, e-mail via binding `EMAIL` — Email Routing da zona, remetente `ALERT_EMAIL_FROM`, destino verificado `ALERT_EMAIL_TO`; `POST /admin/alerts/test-email` manda um teste) · `0 9 * * *` (06:00 BRT) retenção (apaga D1 + R2 vencidos), faturas e resumo do dia.

Fuso: Brasília UTC‑3 fixo; "hoje" é BRT.

### APIs

| Público | |
|---|---|
| `GET /api/health` | |
| `GET /api/venues` | Arenas públicas (slug, quadra, status ≠ churned) com `courts`, `clips_today`, `last_clip_at`, `last_thumb_url` (foto do último replay) |
| `GET /api/venues/:key` | Arena + quadras (movimento do dia, foto do último replay e `days` de cada uma) + `days` da arena + `latest` (12 últimos replays) |
| `GET /api/venues/:key/clips?date=&court=` | Galeria por dia |
| `GET /api/courts` | Todas as quadras públicas (com `last_thumb_url`) |
| `GET /api/courts/:key` · `/clips?date=` | Quadra e replays do dia |
| `GET /api/clips/:id` · `POST /api/clips/:id/events` | Detalhe (traz `video_logos`: logo da arena e patrocinadores ativos com a posição nos dois formatos, pro vídeo em pé) · eventos (view/download/share; IP vira hash com sal diário) |
| `GET /clips/:id` (`?download=1`) · `/clips/:id/thumb.jpg` | Mídia do R2. Com `?start=&end=` (segundos), só o trecho, **sem recodificar** (`src/mp4.ts`: índice novo + o pedaço contínuo do arquivo; começa no instante exato por edit list). Com `&slow=1`, câmera lenta: os mesmos quadros com o dobro da duração no índice (`SLOW`), sem som. O chip de vídeo da Pi marca no índice quadros-chave que não são (os que eram na câmera, a cada ~2 s): buscar um ponto logo depois de uma mostrava a imagem parada. O Worker entrega o arquivo (inteiro, em pedaços ou salvo) com o índice limpo e do mesmo tamanho (`cleanIndex`: o chip solta um quadro-chave a cada 12 quadros exatos; o que sobra é falso); o arquivo no R2 não muda. No corte, ainda confere os primeiros bytes do quadro inicial (`isKeyFrame`). 400 = pedido inválido, 422 = trecho/arquivo que não dá pra cortar |
| `GET /replay/:id` | Página com OG |
| `GET /jogo/:arena/:quadra/:dia/:horas` | **Link do jogo**, com OG (título com dia e horário, quantos replays, foto do último). `:quadra` = `todas` pra arena toda; `:horas` = `19-21` (não atravessa a meia-noite). Regras em `src/game.ts`, o mesmo arquivo que o site usa. Endereço torto abre o site sem prévia |
| `GET /api/venues/:key/manifest` | Manifest do ícone na tela inicial, abrindo direto na arena (o do resto do site é `web/public/manifest.webmanifest`) |
| `GET /brand/:venueId/logo` · `/acesso/:token` · `/a/:token` | Logo · links de acesso do portal |

| Edge (Bearer do device) | |
|---|---|
| `POST /edge/clips/upload-slot` | `court_key` precisa ser da arena do device |
| `PUT /edge/clips/:id/content` · `/thumbnail` | |
| `POST /edge/heartbeat` | Devolve até 5 comandos pendentes (`commands`) |
| `POST /edge/commands/:id/result` · `PUT /edge/commands/:id/files/:name` | Resultado e arquivos de comando remoto (até 5 MB cada, R2 7 dias) |
| `GET /edge/agent` · `GET /edge/tools` | Agent e scripts da Pi embutidos no Worker (com sha256) |

Admin (`/admin/*`, sessão): `session` (+ `PATCH session/account`: o admin logado troca e-mail e/ou senha, sempre com a senha atual; o cookie é assinado com um selo da senha, então trocar a senha derruba as outras sessões e esta recebe cookie novo), `overview`, `venues` (CRUD; `public_key` gerado do nome e editável — o anterior vai pra `venue_key_history` e `/arenas/<antigo>` redireciona; o detalhe traz `cameras` = câmera de cada quadra pela última leitura do cameras.json + heartbeat, e `key_history`), `venues/:id/accounts`, `venues/:id/courts`, `courts/:id` (DELETE: digita o nome, apaga os replays da quadra no R2/D1, recusa com `court_in_use` se uma Pi ativa ainda tem câmera nela; `clip_events` ficam), `devices` (+ `events`, `revoke`, `commands` — criar/listar/cancelar/arquivos), `alerts/test-email`, `equipment` (+ `events`), `venues/:id/contract`, `invoices` (`pay`/`void`/`reopen`), `clips`.

Portal (`/portal/*`, sessão da arena): `session`, `me`, `home` (situação do equipamento + números + quadras), `overview`, `courts`, `devices`, `clips` (apagar), `invoices`, `branding` (+ `logo`, `logo/source`), `sponsors` (+ `layout`, `:id/image`), `video` (+ `refresh`, `courts/:id`, `photos/…`).

**Logo da arena no vídeo:** é uma linha de `venue_sponsors` com `kind = 'logo'` (no máximo uma por arena), criada quando o dono salva a logo; vai pra Pi junto com os patrocinadores e não aparece como patrocinador no site. O recorte é feito no navegador (`web/src/arena/image/`); o servidor guarda a imagem original (`venues.logo_src_key`) e o ajuste (`logo_edit`) pra reabrir depois. **Enquadrar pelo portal:** `src/portal-video.ts` monta o `set_cameras` a partir da última configuração lida da Pi (até 30 min) e nunca devolve RTSP nem IP pro dono; só recorte e formato mudam. Patrocinadores no painel: `venues/:id/sponsors` (mesmas rotas e regras, `src/sponsors.ts`). Imagem pública: `/brand/:arena/sponsors/:id`; `/api/clips/:id` e `/api/courts/:key` trazem `sponsors` (faixa “Patrocínio” no site).

### Front (`web/`, React + Vite + TanStack Query, `web/src/routes.ts`)

| Rota | Página |
|---|---|
| `/` | Início: arenas com a foto do último replay, código da quadra, como funciona |
| `/arenas` · `/arenas/:arena` | Arenas (cartões com a foto do último replay) · arena. **Arena e quadra são a mesma tela** (`ArenaPage`, uma rota só): quadras em círculos com foto no topo (“Todas” primeiro), dia numa pílula que abre a folha de dias com replay, atalhos por hora ao lado (a faixa gruda no topo) e os replays grandes, um por linha no celular (em pé: dois). Os replays do dia vêm de uma vez pra arena inteira e **escolher a quadra só filtra**, sem pedido nem lista vazia; trocando de dia, a lista de antes fica até a nova chegar. Arena de uma quadra só vai direto pra ela. |
| `/quadras` | Todas as quadras |
| `/jogo/:arena/:quadra/:dia/:horas` | Link do jogo: cai na tela da quadra com `?d=…&h=19-21`, só com os lances daquele horário (e o replay só passa por eles). O “Mandar pro grupo” no título de cada hora abre a folha que monta o link (`GameSheet.tsx`). Sem lance no horário ou já expirado: tela própria com saída pro dia todo |
| `/meus-lances` | O que a pessoa assistiu, enviou ou salvou **neste aparelho** (`web/src/mine.ts`, `localStorage`, sem cadastro nem servidor), por dia e arena, com a validade. Lance que expirou ou foi apagado sai sozinho |
| `/arenas/:arena/:quadra` (+ `/qr`) | A mesma tela com a quadra já escolhida (é onde o QR cai). **Abre no dia mais recente que tem replay** daquela quadra (`courts[].days`; de manhã e depois da meia-noite “hoje” ainda está vazio); o dia escolhido fica em `?d=`. Lance de até 30 min aparece em cima (“Acabou de sair”) com Enviar/Salvar. Lance novo hoje com outro dia aberto só avisa, sem mexer na lista. Arena errada no endereço é corrigida pelo código da quadra. `/qr` = cartaz. |
| `/replay/:id` | Replay em tela cheia, em três áreas que não se misturam: topo (voltar, hora e quadra, “1 de 6”; com mouse, também as setas de lance), vídeo e controles (barra, som e zoom; câmera lenta; Enviar em destaque, Salvar, Cortar e Stories). **Vídeo:** arrastar troca de lance do dia; pinça, dois toques ou o botão dão **zoom** (até 5×) e, com zoom, arrastar só move a imagem — a pilha trava (`web/src/player/useZoom.ts`); toque pausa. **Controles:** barra de navegação, tempo, som (se houver), Enviar, Salvar e **Cortar** (`web/src/player/TrimPanel.tsx`: duas pontas, 5/10/15 s finais, o vídeo repete só o trecho; Enviar/Salvar trecho). **Câmera lenta** (`web/src/player/SlowButton.tsx`): metade da velocidade, sem som, volta ao normal em outro lance; ligada, Enviar e Salvar (inteiro ou trecho) mandam o arquivo já em câmera lenta. **Pausado**, no lugar da câmera lenta: **quadro a quadro** (`useFrameStep` em `web/src/player/video.ts`; a duração do quadro é medida no próprio vídeo) e **Foto** (`web/src/player/photo.ts`: JPEG do quadro na tela, só com o pedaço que aparece no zoom; feita no aparelho, sem evento). **Stories** (só replay deitado, em aparelho que codifica vídeo): a mesma escolha do trecho com o quadro em pé; arrastar pro lado escolhe o pedaço da quadra e as logos aparecem na posição 9:16. O arquivo (720×1280) é refeito no aparelho com WebCodecs (`web/src/player/vertical.ts` e `verticalRender.ts`, biblioteca `mediabunny`, ~108 KB comprimida, baixada só no uso) a partir do trecho já cortado; logo gravada que aparece inteira no pedaço não é repetida. Salvar conta como “download” pelo evento do site. Começa sem som; computador: ↑/↓ lance, ←/→ 2 s, vírgula/ponto um quadro, espaço pausa, Ctrl+roda zoom. O endereço acompanha o lance (`replaceState`). “view” conta depois de 2 s assistindo |
| (barra) | Início, Arenas, Quadras, Arena e Meus lances ficam dentro do `PublicShell` (`TabBar.tsx`): barra embaixo no celular, links no topo no computador. A **estrela** no topo da arena guarda a favorita (`web/src/places.ts`, no aparelho): vira “Minha arena” na barra e vem primeiro nas listas. **Ícone na tela inicial** em `web/src/install.ts` (Android: pedido do Chrome; iPhone e outros: passo a passo). O manifest só existe nessas telas: no painel, o ícone abriria o site. No iPhone o ícone tem armazenamento separado do Safari: favorita e Meus lances não passam pra ele, por isso ele já abre na arena |
| `/painel/*` | Admin: arenas, dispositivos, equipamentos, financeiro |
| `/arena/*` | Portal do dono: Início (`/arena`), Replays (`clips`), Vídeo (`video`: enquadrar, logo, patrocínio), Mais (`mais`): Marca (`marca`), Quadras e cartazes (`quadras`), Números (`numeros`), Faturas (`faturas`). `status`, `personalizar` e `patrocinadores` redirecionam |
| `/quadra/:key`, `/q/:key`, `/c/:key`, `/galeria/:key`, `/g/:key`, `/v/:id` | Antigos → redirect (servidor 301 + cliente) |

“Câmera ligada” / “ao vivo” (site público) = a Pi da arena mandou heartbeat há menos de 3 min, com `buffer_alive` e a quadra em `last_payload.courts` (`COURT_LIVE_SQL` em `src/index.ts`). Sem isso a pílula some — não há mais “AO VIVO” só por ser hoje.

## 6. Dados (D1)

Migrations em `migrations/0001…0022` (0019 `venue_sponsors`; 0020 comando `tailscale_subnet` + `devices.ts_site`). `venue_sponsors`: imagem no R2 (`brand/<arena>/sponsors/…`), `x`/`y`/`w` em frações do quadro 9:16, `active`, `sort`. `device_commands` (0012+): CHECK com os tipos de comando remoto — tipo novo recria a tabela.

`venues` (slug `public_key`, status `onboarding|active|paused|churned`, marca) · `courts` (`public_key` global, `venue_id`) · `clips` (`status`, `object_key`, `thumb_key`, `expires_at`, `device_id`) · `clip_events` · `devices` (`token_hash`, `agent_version`, `last_seen_at`, `last_payload`) · `device_events` (CHECK com os tipos aceitos) · `heartbeats` · `equipment` / `equipment_events` · `alerts` · `accounts` · `venue_access_links` · `contracts` / `invoices` · `audit_log` · `replay_requests`.

**Novo tipo de evento do agent = 3 lugares:** migration recriando `device_events` com o CHECK novo, `DEVICE_EVENT_TYPES` em `src/index.ts`, `DeviceEventType` + `EVENT_LABEL`/cores em `web/src/admin/`.

## 7. Deploy

Ver [README › Deploy](../README.md#deploy). Ordem: **migração remota antes do deploy**; anote o bookmark do Time Travel antes de migrar.

## 8. Mapa do repositório

| Caminho | |
|---|---|
| `src/` | Worker (Hono) |
| `web/` | SPA (público, `/painel`, `/arena`) |
| `migrations/` | D1 |
| `edge/agent.mjs` · `edge/pi/` | Agent · install/systemd/udev |
| `edge/cameras.json.example` · `edge/.env.example` | Configs de exemplo |
| `firmware/button/` | ESP32 + RXB6 |
| `setup/` | Wizard local (`npm run setup`): `server.mjs`, `ssh.mjs`, `public/`, `pi-tools/*.py` |
| `scripts/` | `create-device`, e2e |
| `docs/` | Esta referência, `setup.md`, guia antigo (histórico) |
