# Loop Replay

Sistema de replay instantâneo para arenas: câmera RTSP → buffer na Raspberry Pi → clip sobe pro cloud (Cloudflare Worker + D1 + R2) → QR / galeria.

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
| Pi tools | `setup/pi-tools/` | Scripts Python que o wizard roda na Pi: descoberta (`loop_discover.py`), ONVIF (`loop_onvif.py`), Wi‑Fi/cabo (`loop_wifi.py`) |
| Install Pi | `edge/pi/install.sh` | Pacotes, node, systemd, udev, Tailscale |

**Produção:** `https://loopreplay.com.br` · painel `/painel` · portal da arena `/arena`.

URLs públicas:

| URL | Página |
|-----|--------|
| `/arenas` | Todas as arenas (com quadra e fora de `churned`) |
| `/arenas/:arena` | Arena: quadras (câmeras) + últimos replays |
| `/quadras` | Todas as quadras, agrupadas por arena |
| `/arenas/:arena/:quadra` | Replays da quadra (por dia) · `/qr` = cartaz |
| `/replay/:id` | Um replay |

`:arena` = `venues.public_key` (gerado do nome ao criar; migration 0011 preencheu os vazios) · `:quadra` = `courts.public_key`.
Atalhos/antigos redirecionam (301): `/quadra/:key[/qr]`, `/q/:key`, `/c/:key`, `/galeria/:key[?court=]`, `/g/:key`. QR impresso antigo continua funcionando.

## Desenvolvimento

```bash
npm install
npm run db:migrate:local
npm run dev          # Worker (wrangler)
npm run dev:web      # Vite (web/)
npm run typecheck
npm run deploy       # build web + wrangler deploy
npm run db:migrate:remote
```

Scripts úteis:

| Script | Uso |
|--------|-----|
| `npm run setup` | Wizard de instalação (PC na mesma LAN da Pi) |
| `npm run edge` | Roda o agent local (dev / testsrc) |
| `npm run admin:device` | Cria device + token (CLI) |

## Edge (Pi)

Config:

- `/etc/replay/edge.env` — token, API, serial (ver `edge/.env.example`)
- `/etc/replay/cameras.json` — N câmeras + mapa RF (ver `edge/cameras.json.example`)

Multi-cam: cada entrada tem `court_key` + `rtsp` (+ `mac` opcional); `buttons[]` mapeia código RF → `court_key`.  
Sem RTSP → `testsrc`. Transport padrão: **tcp**.

Agent atual: **0.6.0**

- 0.5.1: eventos `serial_*` / `rf_*` no heartbeat → painel.
- 0.6.0: **reencontra a câmera pelo MAC** quando o IP muda (DHCP da arena): após 3 falhas rápidas do RTSP varre a(s) faixa(s) da Pi, acha o MAC e troca o host na URL. MAC vem do `cameras.json` ou é aprendido do ARP após 30 s gravando. Estado em `/var/lib/replay/cam-state.json` (só vale enquanto o `rtsp` do `cameras.json` for o mesmo). `/health` mostra `ip`, `mac`, `relocations` por câmera.
  - Eventos `camera_relocated` / `camera_mac_learned` ainda **não** estão em `DEVICE_EVENT_TYPES` nem no CHECK de `device_events` → o Worker descarta (só aparecem no journal). Pendente: migration 0011 + deploy.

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

Dispositivos → **Eventos**: `boot`, `press`, `clip_ok` / `clip_fail`, `ffmpeg_restart`, `queue_drop`, `serial_up` / `serial_down`, `rf_learn` / `rf_ignore`.

Migration dos novos tipos: `migrations/0010_device_events_rf_serial.sql` (`npm run db:migrate:remote`).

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
