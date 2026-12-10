# Loop Setup — instalação de arena

Wizard local no PC do instalador: `npm run setup` → http://127.0.0.1:8799

Requisitos no PC: Node, OpenSSH (`ssh`/`scp`), mesma rede da Pi (Wi‑Fi de casa, hotspot ou rede do local).
Requisito na Pi: Raspberry Pi OS Bookworm+ (NetworkManager / `nmcli`) e `python3`.

## Passos do wizard (1–10)

| # | Etapa | O que faz |
|---|--------|-----------|
| 1 | Login | Conta admin do painel Loop |
| 2 | Arena | Escolhe/cria venue |
| 3 | Pi SSH | Host/IP + user + **senha do Imager** (sudo). **Procurar Pi** acha a Pi na rede do notebook (só aceita quem responde à sua chave SSH + mesmo hostname) |
| 4 | Wi‑Fi | **Rede de reserva** (hotspot do celular, prioridade 0), redes do local (prioridade 10), troca segura com volta automática, cabo → IP automático |
| 5 | Install | `scp edge/` + `install.sh` (pode demorar). Botão “Só atualizar agent” |
| 6 | Device | Cria device na API e grava `EDGE_TOKEN` em `/etc/replay/edge.env` (rodar de novo cria **outro** device) |
| 7 | Rede cams | **Modo A** (eth0 `192.168.10.1/24`, scan factory/cams) ou **Modo B** (descoberta na rede da arena, IP extra) |
| 8 | Câmeras | **Descobrir RTSP** (ONVIF → caminhos conhecidos), MAC, túnel UI, salva `cameras.json` |
| 9 | RF | Poll códigos → mapa RF→COURT_KEY |
| 10 | Ativar | Health, replay por quadra, Tailscale opcional |

Nav: só avança com etapas anteriores concluídas; botões ficam em busy durante ações longas.

## Acesso à Pi (Wi‑Fi) — antes de sair de casa

1. Passo 4 → **Rede de reserva**: nome + senha do hotspot do celular (iPhone: “Maximizar compatibilidade”; Pi 3 só vê 2,4 GHz).
2. Teste: hotspot ligado → **Trocar pra esta** → notebook no hotspot → **Procurar Pi**. Depois volte pra rede de casa do mesmo jeito.
3. No local: hotspot → notebook no hotspot → Procurar Pi → **Procurar redes** → escolhe a do local → **Salvar e trocar agora** → notebook na rede do local → Procurar Pi.

A troca roda desanexada na Pi (`systemd-run`, log em `/tmp/loop-wifi-switch.log`): se a nova rede falhar, volta pra anterior e, em último caso, pra reserva. A reserva nunca é apagada sem confirmação.

Emergência sem Wi‑Fi: notebook no cabo da Pi (ou no switch do Modo A) com IP `192.168.10.50/24` → `ssh pi@192.168.10.1`.

## Rede das câmeras

### Modo B · rede da arena (câmeras já instaladas, qualquer marca)

- Pi na rede do local: cabo no roteador/switch deles (**Cabo → IP automático**, perfil `loop-eth`) ou Wi‑Fi.
- **Descobrir câmeras** (`loop_discover.py`, root): ARP passivo N s + ONVIF WS‑Discovery + SADP (Hikvision/HiLook) + nmap (vivos, MAC/fabricante, portas 80/443/554/8000/8554/8899/34567/37777). Só escuta e pergunta.
- Câmera com IP fixo de **outra faixa** → **Alcançar com IP extra** (ex. `192.168.10.250/24` no `wlan0`): a Pi alcança sem mexer na câmera. “Continua depois de reiniciar” grava na conexão do NetworkManager — desmarque em testes, senão o IP extra conflita com o Modo A.
- Depois do IP extra, rode a descoberta de novo: o nmap varre a faixa nova ativamente (multicast pelo Wi‑Fi às vezes se perde).
- Câmera sumida: reinicie (tire/recoloque o cabo) **durante** a varredura — ela se anuncia ao ligar.
- **Não mude IP/senha de câmera da arena** sem autorização (pode derrubar o gravador deles).

### Modo A · rede própria

#### Topologia (switch PoE unmanaged)

```
[roteador Wi‑Fi CASA]
        ↑
   Pi wlan0 (SSH / internet)
   Pi eth0 ────── Uplink do Haiz/switch
                    ├─ PoE → cam1
                    └─ PoE → cam2
```

- Cams **não** ficam na Wi‑Fi CASA — só o Pi as enxerga no cabo.
- Pi **não** vai em porta PoE (sem HAT).
- Switch gerenciável/VLAN: opcional; para 1 arena o modelo acima basta.

#### IPs sugeridos

| Host | IP |
|------|-----|
| Pi eth0 | `192.168.10.1/24` (`nmcli` con-name `cams`, `never-default`) |
| Cam 1 | `192.168.10.10` |
| Cam 2 | `192.168.10.11` |
| Gateway nas cams | `192.168.10.1` |

Factory (Intelbras etc.) costuma ser `192.168.1.108`. No wizard: **Scan factory** (coloca eth0 em `192.168.1.50/24` temporário) → **Abrir UI** (túnel `127.0.0.1:18xxx`) → IP estático na cam → **Scan cams** / eth0 de volta pra `10.1`.

### RTSP

**Descobrir RTSP** (passo 8): 1) ONVIF `GetStreamUri` (`loop_onvif.py`: sincroniza relógio da câmera, WS‑Security digest, prefere substream H.264 ≥ 480p) → 2) caminhos conhecidos (Hik, Intelbras/Dahua, genéricos, Tapo, Reolink, XMeye…) em portas 554/8554, num SSH só. **Para no primeiro 401** (senha errada repetida bloqueia a conta em Hik/Intelbras).

Presets de marca:

| Marca | Path |
|-------|------|
| Intelbras | `/cam/realmonitor?channel=1&subtype=1` (sub) |
| HiLook / Hik | `/Streaming/Channels/102` (sub; `101` = main) |
| Genérico | `/onvif1` |

Senha com `@` → encode (`Replay@2026` → `Replay%402026`). Transport: **tcp**.

Hikvision/HiLook podem vir com ONVIF desligado (ou exigir usuário ONVIF próprio) — o fallback de caminhos cobre.

## RF

1. ESP no USB que funciona + RXB6 (DATA GPIO 27).
2. Agent ≥ 0.5.1; `BUTTON_SERIAL=/dev/replay-button`.
3. Apertar **controle 433**, não botão de fio do ESP.
4. Wizard passo 9 (poll 3s) → Usar → COURT_KEY → Salvar. Um aperto gera várias linhas do mesmo código (rajada) — normal.
5. Sem mapa salvo, **todo** aperto dispara replay na 1ª quadra.

Códigos errados no mapa = `rf_ignore` / clip na quadra errada. Confira `cameras.json` → `buttons[].rf`.

Firmware: `ENABLE_WIRE_BUTTON=0` (GPIO4 touch gerava `BTN` falso). Regravar após mudanças no `.ino`.

## Tailscale (opcional)

Passo 10 ou SSH:

```bash
# authkey: https://login.tailscale.com/admin/settings/keys
sudo DEBIAN_FRONTEND=noninteractive dpkg --configure -a
curl -fsSL https://tailscale.com/install.sh | sudo sh
sudo tailscale up --ssh --hostname=loop-arcoplay --authkey=tskey-auth-…
```

Wizard já exporta `DEBIAN_FRONTEND=noninteractive` (SSH sem TTY).

## Comandos úteis na Pi

```bash
ssh pi@IP_WIFI
ip -br a
curl -s http://127.0.0.1:8788/health
curl -s http://127.0.0.1:8788/local/rf/recent
sudo cat /etc/replay/cameras.json
sudo journalctl -u replay-agent -f
sudo systemctl restart replay-agent
```

## Troubleshooting

| Sintoma | Causa / fix |
|---------|-------------|
| `REMOTE HOST IDENTIFICATION HAS CHANGED` | Pi reimageada: `ssh-keygen -R IP`. O setup ignora known_hosts. |
| `sudo: no password was provided` | Senha Imager no passo 3; setup manda senha via base64 no remoto. |
| `install.sh: No such file` em `/root/edge` | Path absoluto (home do user); sudo não usa `~` do pi. |
| `argumento desconhecido: --only` | `install.sh` antigo na Pi — scp `edge/` de novo ou use Tailscale do wizard (inline). |
| debconf Dialog / Readline | Normal sem TTY; deve cair em Noninteractive. |
| `dpkg returned error code (2)` no Tailscale | `dpkg --configure -a` + `apt-get -y -f install`, depois reinstalar. |
| `tar: Cannot open: Bad message` (Node) | **Disco/USB/SD com I/O error** — troca mídia de boot. Ver `dmesg \| grep -iE 'I/O\|ext4\|usb'`. |
| RTSP ok no wizard, botão não grava | Mapa RF typo; agent velho sem `/local/rf/recent`; ESP sem código. |
| `BTN sem código` no log | Firmware antigo / GPIO4; ignore se `RF <code>` dispara. Regrava firmware. |
| Painel sem eventos novos | `npm run db:migrate:remote` + deploy + agent 0.5.1 na Pi. |
| Reinstalou e a Pi continua com agent velho (`fonte: testsrc (sem RTSP_URL)`) | Bug antigo: `scp -r` numa `~/edge` existente copiava pra `~/edge/edge`. Corrigido (copia pra `~/edge.new` e troca). Na hora: passo 5 → **Só atualizar agent**. |
| RF: lista vazia (“0 evento(s)”) com LED azul fixo | ESP↔Pi ok; agent velho sem `/local/rf/recent` (atualize) ou controle não decodificado (antena, DATA no GPIO 27, rolling code). |
| LED azul do ESP apagado | ESP sem conversa com a Pi (USB no notebook, cabo só de carga, `/dev/replay-button` ausente pro chip USB). |
| Pi em rede nova, sem SSH | Hotspot de reserva + **Procurar Pi**; ou cabo direto `192.168.10.50/24` → `192.168.10.1`. |
| Modo B por cabo sem IP | eth0 preso no `192.168.10.1` do Modo A → **Cabo → IP automático**. Voltar pro Modo A: “Configurar eth0 192.168.10.1”. |
| Câmera em “outra faixa” | **Alcançar com IP extra** (não mexe na câmera). |

## Checklist pós-install

- [ ] `health`: `agent_version`, `button_alive`, cams `has_rtsp` + `buffer_alive`
- [ ] Rede de reserva (hotspot) salva e testada (passo 4)
- [ ] Replay teste por COURT_KEY (passo 10)
- [ ] Aperto real → clip em `/arenas/<arena>/<quadra>`
- [ ] Modo A: eth0 sobe com `192.168.10.1` após reboot (`nmcli con cams` autoconnect) · Modo B: `loop-eth` (DHCP) ou só Wi‑Fi
- [ ] `/health`: cada câmera com `mac` preenchido (reencontro por MAC)
- [ ] Tailscale (se usado): `tailscale status`
