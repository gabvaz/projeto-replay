# Loop Setup — instalação de arena

Wizard local no PC do instalador: `npm run setup` → http://127.0.0.1:8799

Requisitos no PC: Node, OpenSSH (`ssh`/`scp`), mesma rede da Pi (Wi‑Fi de casa, hotspot ou rede do local).
Requisito na Pi: Raspberry Pi OS Bookworm+ (NetworkManager / `nmcli`) e `python3`.

## Passos do wizard (1–10)

| # | Etapa | O que faz |
|---|--------|-----------|
| 1 | Login | Conta admin do painel Loop |
| 2 | Arena | Escolhe/cria venue |
| 3 | Pi SSH | Host/IP + user + **senha do Imager** (sudo). **Procurar Pi** acha a Pi na rede do notebook (só aceita quem responde à sua chave SSH + mesmo hostname; tenta também o Tailscale). **Só câmeras (Pi já instalada)** pula direto pro passo 8 |
| 4 | Wi‑Fi | **Rede de reserva** (hotspot do celular, prioridade 0), redes do local (prioridade 10), troca segura com volta automática, cabo → IP automático |
| 5 | Install | Verifica a Pi sozinho (inclui a **manutenção remota**: instala com um clique se faltar): **sem o Loop** → instala (`scp edge/` + `install.sh`, minutos) · **agent igual ao do notebook e rodando** → só continua · **agent diferente** → atualiza em segundos (ou pula). "Reinstalar tudo" fica disponível |
| 6 | Device | Lê o device atual da Pi. Mesma arena → **Manter device atual**. Outra arena (ou Pi nova) → cria device, grava `EDGE_TOKEN`/`DEVICE_ID` no `edge.env` (mesclado: ajustes manuais ficam) e oferece **revogar o antigo** |
| 7 | Rede cams | **Modo A** (eth0 `192.168.10.1/24`; **Procurar câmeras** = faixa 10.x + escuta ONVIF/SADP/ARP, acha câmera de qualquer faixa; alerta e **Corrigir agora** se o cabo cair na faixa do Wi‑Fi) ou **Modo B** (descoberta na rede da arena, IP extra) |
| 8 | Câmeras | **Carrega o `cameras.json` da Pi** (câmeras, senhas, MAC, controles). **Descobrir RTSP** (ONVIF → caminhos conhecidos), MAC, rotação, túnel UI. COURT_KEY de **outra arena é bloqueado** (é único no sistema). Renomear quadra leva junto o mapa RF |
| 9 | RF | Poll códigos → mapa RF→COURT_KEY |
| 10 | Ativar | Health, replay por quadra, Tailscale opcional |

Nav: só avança com etapas anteriores concluídas; botões ficam em busy durante ações longas. O progresso fica salvo no navegador (recarregar não volta ao passo 1; **senhas não são salvas** — a sudo é pedida de novo no passo 3). **↺ Recomeçar** apaga o progresso.

### Mudar uma Pi de arena (com as câmeras)

1. Passo 2: escolha/crie a arena **nova**.
2. Passos 3–4: SSH e Wi‑Fi do local novo. Passo 5: normalmente só **Continuar** (o wizard confere o agent).
3. Passo 6: o wizard mostra em que arena a Pi está → **Criar device** na nova, revogando o antigo.
4. Passo 7: Modo A, **Scan cams** (as câmeras vêm com o mesmo IP).
5. Passo 8: câmeras já vêm carregadas da Pi; troque só o **COURT_KEY** por nomes da arena nova (ex.: `arena-nova-quadra-1`). Salvar.
6. Passo 9: confira o mapa RF (já acompanha os nomes novos) e salve. Passo 10: replay de teste.

Os replays antigos ficam na arena anterior.

## Antes de ir ao local

- [ ] Hotspot do celular salvo **e testado** como rede de reserva (passo 4)
- [ ] Wizard reiniciado com o código atual (`npm run setup`)
- [ ] Levar: Pi + fonte, ESP + controles, notebook, celular, **cabo de rede**, switch PoE (se Modo A)
- [ ] Combinar com o responsável: nome/senha do Wi‑Fi, usuário/senha das câmeras ou do gravador, **autorização** pra Pi acessar as câmeras
- [ ] Saber **de quem são as câmeras** (arena × empresa de outro sistema de replay em comodato)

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

### Configuração das câmeras (vídeo)

A Pi **copia** o vídeo pro buffer (barato em qualquer resolução) e **recodifica** só na hora do clipe (recorte 9:16 → 540×960, no **chip de vídeo** da Pi quando o autoteste mostra que compensa — na Pi 3 com 720p ele é ~30% mais rápido que o processador). O custo do clipe depende do que entra: resolução, fps e codec. Na página web de cada câmera, no stream que a Pi usa:

| Item | Usar | Por quê |
|---|---|---|
| Codec | **H.264** | H.265 a Pi 3 decodifica em software, muito devagar |
| Smart Codec / H.264+ / H.265+ | **desligado** | espaça os quadros-chave (8–10 s): clipe começa fora do ponto e o buffer erra a conta |
| Resolução | **1280×720** | < 720 linhas: o recorte vertical fica com < 405 px e o replay sai borrado; 1080p: melhor imagem, clipe mais lento |
| FPS | **20** (máx. 25) | 30 deixa o clipe mais lento sem ganho visível |
| Bitrate | **VBR 1,5–2 Mbps** | suficiente pra 720p; 4 câmeras ≈ 8 Mbps no switch |
| Intervalo de quadro I (I‑frame / GOP) | **2× o FPS** (40 a 20 fps) | 1 quadro-chave a cada 2 s = tamanho do segmento do buffer |

- **Qual stream:** se o **sub‑stream** aceita 720p, configure ele e deixe o caminho padrão (Hik `/Streaming/Channels/102`, Intelbras `subtype=1`). Câmera de entrada costuma limitar o sub‑stream a 640×480 ou menos — aí configure o **principal** em 720p e use o caminho `/Streaming/Channels/101` ou `…subtype=0` no campo Caminho do painel/wizard.
- **Onde fica** (nomes variam por firmware): Hikvision/HiLook → *Configuração › Vídeo/Áudio › Vídeo* (Tipo de stream, Resolução, Taxa de quadros, Codificação, H.264+, Intervalo de quadro I). Intelbras/Dahua → *Câmera › Vídeo / Codificação* (Stream principal/extra, Compressão, Smart Codec, Resolução, FPS, Bitrate, Intervalo de quadro I).
- **Pelo painel (Hikvision/HiLook, Intelbras/Dahua):** **Ajustar vídeo** na câmera cadastrada ou **configurar** na câmera achada aplica esta tabela sozinho (escolhe o sub‑stream se ele tem 720p, senão o principal, e devolve o caminho certo).
- **Conferir:** painel › Remoto › Câmeras mostra o que está chegando de cada câmera (`1280×720 · 20 fps · H.264 · quadro-chave 2 s · 1,8 Mbps`) e avisa o que está fora da faixa; o **Testar** mostra o mesmo antes de adicionar. A leitura da lista vem do buffer (não abre sessão nova na câmera).

## RF

1. ESP no USB que funciona + RXB6 (DATA GPIO 27).
2. Agent ≥ 0.5.1; `BUTTON_SERIAL=/dev/replay-button`.
3. Apertar **controle 433**, não botão de fio do ESP.
4. **Pelo painel:** Remoto → Câmeras → **+ botão** na quadra → aperte o controle em até 60 s (associa e grava sozinho; × remove). **Pelo wizard:** passo 9 (poll 3s) → Usar → COURT_KEY → Salvar. Um aperto gera várias linhas do mesmo código (rajada) — normal.
5. Sem mapa salvo, **todo** aperto dispara replay na 1ª quadra.

Códigos errados no mapa = `rf_ignore` / clip na quadra errada. Confira `cameras.json` → `buttons[].rf`.

Firmware: `ENABLE_WIRE_BUTTON=0` (GPIO4 touch gerava `BTN` falso). Regravar após mudanças no `.ino`.

**Não abra a porta do ESP na Pi** (`stty -F /dev/replay-button`, `screen`, `minicom`, `cat`): abrir a tty liga DTR/RTS e, nessa placa (CH9102 `1a86:55d4`), isso segura o ESP em reset — ele fica mudo até a vigia do agent dar o pulso (~35 s). Pelo mesmo motivo, **cada reinício do agent reinicia o ESP uma vez** (< 1 s sem botão); desde a 0.16.0 o “Gravar na Pi” não reinicia mais o agent. Pra ver o que o ESP manda, use o log do agent (`journalctl -u replay-agent | grep botão`) ou o painel (Pi › Resumo › Botão).

**Atualizar o firmware sem notebook (agent ≥ 0.18.0):** painel › Pi › Manutenção › **Atualizar firmware do ESP** (selo com a versão nova quando o ESP está atrás). A Pi grava o firmware que veio no deploy (~1 min; na 1ª vez instala o `esptool` pelo apt) e confere a versão. Falhou no meio: o ESP pode ficar sem app — rode de novo (o esptool entra no modo de gravação sozinho) ou, em último caso, pelo notebook (abaixo).

**Regravar o ESP pelo notebook** (firmware atual: **1.2.0**; versão, tempo ligado, motivo de reset e sinais de rádio vão pro painel):
1. Tire o ESP do USB da Pi (o painel pode avisar "botão sem sinal" enquanto isso).
2. No notebook: `powershell -ExecutionPolicy Bypass -File firmware\button\gravar.ps1` — compila, pede pra ligar o ESP no USB, acha a porta nova, grava e confere a linha `INFO FW=1.1.0 …` (até 75 s). Porta já conhecida: `-Port COM5`. Travou em "Connecting...": segure o **BOOT** do ESP.
3. Ligue o ESP de volta na Pi. Em ~1 min o painel (Pi › Resumo › Botão) mostra "firmware 1.1.0 · ligado há … · último reset: ligou na energia".

## Tailscale (opcional)

Passo 10 ou SSH:

```bash
# authkey: https://login.tailscale.com/admin/settings/keys
sudo DEBIAN_FRONTEND=noninteractive dpkg --configure -a
curl -fsSL https://tailscale.com/install.sh | sudo sh
sudo tailscale up --ssh --hostname=loop-arcoplay --authkey=tskey-auth-…
```

Wizard já exporta `DEBIAN_FRONTEND=noninteractive` (SSH sem TTY).

## Diagnóstico no local (pelo notebook)

Quando não se sabe onde as câmeras estão. Notebook no Wi‑Fi do local, **PowerShell** (no `cmd`, digite `powershell` antes):

```powershell
# 1) Quem está na rede (assume /24 da faixa do notebook)
$ip=(Get-NetIPConfiguration|?{$_.IPv4DefaultGateway}|select -f 1).IPv4Address.IPAddress;$p=$ip -replace '\.\d+$','';"Notebook: $ip";$t=1..254|%{(New-Object Net.NetworkInformation.Ping).SendPingAsync("$p.$_",400)};[Threading.Tasks.Task]::WaitAll($t);arp -a

# 2) Porta de vídeo (554 = RTSP), porta Intelbras/Dahua (37777) e web (80) em IPs suspeitos
3,4,5|%{$i="192.168.1.$_";"$i  RTSP:"+(Test-NetConnection $i -Port 554 -InformationLevel Quiet -WarningAction SilentlyContinue)+"  Intelbras:"+(Test-NetConnection $i -Port 37777 -InformationLevel Quiet -WarningAction SilentlyContinue)+"  Web:"+(Test-NetConnection $i -Port 80 -InformationLevel Quiet -WarningAction SilentlyContinue)}

# 3) Rede maior (ex.: 10.0.0.0/16): varre 10.0.0–3.x e já testa RTSP em quem respondeu
$t=foreach($a in 0..3){foreach($b in 1..254){(New-Object Net.NetworkInformation.Ping).SendPingAsync("10.0.$a.$b",500)}};[Threading.Tasks.Task]::WaitAll($t);$ips=(arp -a|Select-String '(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f-]{17})\s+din').Matches|%{,@($_.Groups[1].Value,$_.Groups[2].Value)};foreach($x in $ips){$c=New-Object Net.Sockets.TcpClient;try{$ok=$c.ConnectAsync($x[0],554).Wait(700)}catch{$ok=$false};$c.Close();"$($x[0])  $($x[1])  RTSP:$ok"}
```

Como ler:

- **Fabricante pelo MAC** (6 primeiros dígitos): consultar em maclookup.app. Câmera/gravador têm MAC fixo do fabricante (Hikvision, Intelbras, Dahua…).
- **MAC "aleatório"** — 2º dígito `2`, `6`, `A` ou `E` (ex.: `fa-…`, `5e-…`, `36-…`) — é celular/notebook com privacidade de Wi‑Fi, nunca câmera.
- **Intelbras não é sinônimo de câmera**: a marca também faz roteadores/mesh (Twibi). Dois MACs quase iguais em redes diferentes (`…b5-ba` / `…b5-bb`) = **o mesmo roteador** servindo as duas.
- **RTSP:True** = câmera ou gravador acessível. Tudo `False` = não é câmera (ou vídeo desligado).
- Mesmo nome de Wi‑Fi em 2,4 e 5 GHz = mesma rede (band steering), não precisa testar de novo.
- Se só o notebook ver a câmera, o teste definitivo é o **Descobrir câmeras** do passo 7 (acha IP de outra faixa, que estes comandos não pegam).

### Câmeras atrás de gravador ou de outro sistema

Caso real (Arcoplay, 10/12/2026): nenhuma câmera nos dois Wi‑Fi do local. Havia um **DVR analógico** (conectores BNC + baluns, fonte 12 V central) atrás de um roteador separado (sem Wi‑Fi visível), e as câmeras de replay eram de **outra empresa em comodato**, numa rede isolada do gateway dela.

- **DVR/NVR em rede:** ligar a Pi por cabo na mesma rede dele (porta livre do roteador/switch onde está o cabo do gravador). Vídeo por canal — Intelbras/Dahua: `rtsp://user:senha@IP:554/cam/realmonitor?channel=N&subtype=0`. No passo 8, campo **Canal (gravador)** = `N`: Montar/Descobrir RTSP já usam o canal. Hikvision: `/Streaming/Channels/N01` (main) ou `N02` (sub). DVR analógico rende 720p/1080p simples.
- **Câmeras de outro sistema de replay** (comodato = pertencem à empresa, não à arena): **não usar** sem autorização dela. Caminho: Modo A com câmeras próprias.
- Nunca mudar IP/senha de câmera ou gravador do local sem autorização.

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
| **SSH some do nada** (Procurar Pi: “está na rede mas não aceita conexão”), Pi continua online no painel | **Cabo da Pi com IP na mesma faixa do Wi‑Fi** (ex.: eth0 `192.168.1.50` e Wi‑Fi `192.168.1.6`): a Pi responde pelo cabo e a resposta se perde. Tire o cabo da Pi → SSH volta pelo Wi‑Fi → passo 7 **Configurar eth0 192.168.10.1** → recoloque o cabo. Ver [incidente 14/12](#incidente-1412-ssh-sumindo-em-casa). |
| `REMOTE HOST IDENTIFICATION HAS CHANGED` | Pi reimageada: `ssh-keygen -R IP`. O setup ignora known_hosts. |
| `sudo: no password was provided` | Senha Imager no passo 3; setup manda senha via base64 no remoto. |
| `install.sh: No such file` em `/root/edge` | Path absoluto (home do user); sudo não usa `~` do pi. |
| `argumento desconhecido: --only` | `install.sh` antigo na Pi — scp `edge/` de novo ou use Tailscale do wizard (inline). |
| debconf Dialog / Readline | Normal sem TTY; deve cair em Noninteractive. |
| `dpkg returned error code (2)` no Tailscale | `dpkg --configure -a` + `apt-get -y -f install`, depois reinstalar. |
| `tar: Cannot open: Bad message` (Node) | **Disco/USB/SD com I/O error** — troca mídia de boot. Ver `dmesg \| grep -iE 'I/O\|ext4\|usb'`. |
| RTSP ok no wizard, botão não grava | Mapa RF typo; agent velho sem `/local/rf/recent`; ESP sem código. |
| `BTN sem código` no log | Firmware antigo / GPIO4; ignore se `RF <code>` dispara. Regrava firmware. |
| Painel sem eventos novos | `npm run db:migrate:remote` + deploy + agent em dia na Pi (painel → Remoto → **Atualizar agent**). |
| Replay demorando (aviso “replay lento”) | Painel → linha de tempos: **fila** alta = muitos apertos juntos; **geração** alta = câmera fora da tabela de vídeo (veja Remoto → Câmeras) ou Pi quente/throttled. **Testar desempenho** mostra processador × chip. |
| Reinstalou e a Pi continua com agent velho (`fonte: testsrc (sem RTSP_URL)`) | Bug antigo: `scp -r` numa `~/edge` existente copiava pra `~/edge/edge`. Corrigido (copia pra `~/edge.new` e troca). Na hora: passo 5 → **Só atualizar agent**. |
| RF: lista vazia (“0 evento(s)”) com LED azul fixo | ESP↔Pi ok; agent velho sem `/local/rf/recent` (atualize) ou controle não decodificado (antena, DATA no GPIO 27, rolling code). |
| LED azul do ESP apagado | ESP sem conversa com a Pi (USB no notebook, cabo só de carga, `/dev/replay-button` ausente pro chip USB). |
| Pi em rede nova, sem SSH | Hotspot de reserva + **Procurar Pi**; ou cabo direto `192.168.10.50/24` → `192.168.10.1`. |
| Modo B por cabo sem IP | eth0 preso no `192.168.10.1` do Modo A → **Cabo → IP automático**. Voltar pro Modo A: “Configurar eth0 192.168.10.1”. |
| Câmera em “outra faixa” | **Alcançar com IP extra** (não mexe na câmera). |
| Nenhuma câmera no Wi‑Fi do local | Ver [Diagnóstico no local](#diagnóstico-no-local-pelo-notebook): provavelmente atrás de DVR/roteador separado ou de outro sistema. |
| Imagem de lado | `rotation` (0/90/270) por câmera no `cameras.json` (painel → Remoto → Câmeras → Avançado, ou wizard passo 8). |
| Device duplicado/antigo no painel | Passo 6 oferece revogar o antigo ao criar o novo. Instalações antigas (sem `DEVICE_ID` no `edge.env`): escolha na lista o que era desta Pi, ou revogue no painel. |

## Checklist pós-install

- [ ] `health`: `agent_version`, `button_alive`, cams `has_rtsp` + `buffer_alive`
- [ ] Rede de reserva (hotspot) salva e testada (passo 4)
- [ ] Replay teste por COURT_KEY (passo 10)
- [ ] Aperto real → clip em `/arenas/<arena>/<quadra>`
- [ ] Modo A: eth0 sobe com `192.168.10.1` após reboot (`nmcli con cams` autoconnect) · Modo B: `loop-eth` (DHCP) ou só Wi‑Fi
- [ ] `/health`: cada câmera com `mac` preenchido (reencontro por MAC)
- [ ] Tailscale (se usado): `tailscale status`

## Pi em lugar sem acesso: manutenção remota

A Pi fica atrás do roteador da arena (sem porta aberta, às vezes sem ninguém pra mexer). Três camadas, da mais simples à mais forte:

1. **Painel → Dispositivos → Remoto** (sem rede local, sem SSH). O comando sai na resposta do próximo heartbeat (≤ 1 min):
   **Diagnóstico** (IPs, Wi‑Fi, cabo, Tailscale, energia, log do agent) · **Foto das câmeras** (confere enquadramento) · **Atualizar agent** (instala o da nuvem; se não subir, a Pi volta sozinha pro anterior) · **Atualizar scripts** (vigia de rede, helper e trava `loop-guard`, um lado por vez — se a resposta disser "fica pra depois", rode de novo em ~30 min) · **Reiniciar agent** · **Cabo → 192.168.10.1** · **Reiniciar rede** · **Reiniciar Pi** · **Câmeras** (lista com quadra/IP/rotação e **Remover**; **Procurar câmeras** varre a porta das câmeras; **Testar** abre o vídeo com usuário/senha e devolve uma foto — para no 1º erro de senha; escolhe a quadra ou cria uma nova; **Gravar na Pi** reinicia o agent. Câmera Hikvision/HiLook ou Intelbras/Dahua "fora da faixa" (IP de fábrica) ou "nunca usada": **configurar** — cria a senha (ativação Hikvision), ajusta o vídeo pra Pi e muda o IP pra 192.168.10.x; os campos de teste já vêm preenchidos. Duas no mesmo IP de fábrica: o painel avisa "IP repetido" — deixe só uma ligada por vez. **Pausada** em cada câmera (agent ≥ 0.20.0): manutenção ou câmera retirada de propósito — para de gravar, não gera replay e não alerta; desmarque e grave pra voltar. **Ajustar vídeo** em cada câmera cadastrada aplica a tabela de vídeo com a senha que a Pi já tem (se o caminho mudar, grave na Pi). Outras marcas: wizard. **+ botão** em cada quadra: a Pi escuta o próximo aperto (60 s) e associa o código — × remove; **Disparar replay** grava os últimos segundos daquela câmera e envia (teste de ponta a ponta sem ir à quadra). JSON cru em "Avançado"). Depois do 1º comando a Pi fala com a nuvem a cada 5 s por 5 min, então o resto responde rápido · **Testar desempenho** (~4 min: gera um replay real de uma câmera no processador e no chip de vídeo, 2–3 vezes cada, e mostra tempo, qualidade, tamanho, um quadro de cada e 6 s de vídeo pra comparar; replay apertado no meio espera só a etapa atual) · **Salvar rede Wi‑Fi** (sem trocar — ex.: a arena vai mudar a senha; a senha some do servidor quando a Pi recebe).
   O painel mostra **por onde a internet sai** (cabo, Wi‑Fi com sinal em dBm, ou **rede reserva**) e alerta Wi‑Fi fraco (≤ −80 dBm). Também: **tempos de replay** da última hora (média, geração, fila, pior, processador ou chip; passe o mouse pra ver o autoteste) e **RAM** (livre agora e mínimo da última hora, buffer; amarelo com < 150 MB).
   **Avisos por e-mail** chegam pra `gabrieltenoriovaz@gmail.com` quando a Pi fica offline > 10 min ou aparece alerta (temperatura, buffer, botão, câmera, Wi‑Fi, replay lento, RAM…). Botão **Testar e-mail de aviso** no topo de Dispositivos.
   Pi offline? O comando espera até 24 h.
2. **Autocura** (`loop-netwatch`, a cada 2 min):
   - duas saídas (cabo + Wi‑Fi): a principal sem internet e a outra com → troca (failover) e volta quando a principal se recupera;
   - sem internet 5 min e o **hotspot de reserva visível** → entra nele; na reserva há 1 h → testa a rede da arena (1×/h) e volta se lá ainda não tiver internet. Na reserva só sobem replays dos últimos 30 min (poupa o 4G); o resto da fila espera;
   - sem internet 10 min → reconecta o Wi‑Fi/saídas de internet (o cabo das câmeras nunca é tocado); 30 min → reinicia a Pi (no máx. 1×/6 h);
   - porta das câmeras num perfil que não é o `cams` → volta pro `cams` na hora;
   - adaptador USB‑Ethernet (eth1/enx…) com cabo e sem perfil → cria `loop-usb-<porta>` (DHCP, métrica 50) e liga: vira a saída principal e o Wi‑Fi fica de reserva (o NetworkManager da Pi não cria sozinho — achado do ensaio de 14/12);
   - cabo das câmeras na faixa do Wi‑Fi num switch isolado por 15 min → cabo volta pra `192.168.10.1`;
   - **rede do local na faixa das câmeras** (roteador em `192.168.10.x`): a rota das câmeras fica sempre na frente; adaptador USB que pegar IP nessa faixa é desligado (internet no Wi‑Fi; tenta de novo ao replugar ou reiniciar) e o painel avisa. Wi‑Fi nessa faixa continua (câmeras seguem; acesso à Pi pela rede local falha). Roteador do local **no próprio `192.168.10.1`** = sem internet pelo Wi‑Fi: use outra rede ou o adaptador numa rede de outra faixa;
   - agent novo que não sobe em 5 min → volta o anterior;
   - **menos gravação no cartão**: logs do sistema na memória (`journald` volatile, até 30 MB; somem no reboot, o histórico que importa fica na nuvem) e Bluetooth/áudio desligados; o estado do vigia só é regravado quando muda. Na Pi de teste as gravações de rotina caíram pela metade (~70 → ~35 KB/min). Motivo: incidente 21/12 (pendrive genérico com `/usr` corrompido depois de desligamentos no tranco).
   Fila offline: **1000 MB** (~200 replays). Log: `/var/lib/loop-netwatch/netwatch.log` (sai no Diagnóstico).
   O `loop-guard` (5 min) só existe pra desfazer **atualização remota de scripts** que deixe a Pi sem internet por 20 min. Ele também é atualizado pela nuvem, mas nunca junto com o vigia: quando é ele que muda, o vigia volta o anterior se o novo parar de rodar ou a Pi cair.
3. **Tailscale**: a Pi tem um IP `100.x` que funciona de qualquer rede. Com o Tailscale no notebook (mesma conta), o wizard e o SSH alcançam a Pi de casa; o **Procurar Pi** já tenta esse IP (aprendido no passo 3).

**Internet por cabo (recomendado em local sem acesso):** adaptador **USB‑Ethernet** (RTL8153/AX88179) da Pi até o roteador da arena = internet principal; a porta da própria Pi (eth0) continua nas câmeras; o Wi‑Fi fica de reserva (failover automático). O wizard (passo 7) mostra "Internet por cabo (eth1)".

**Reserva permanente (locais críticos):** um roteador 4G pequeno no local com a rede salva como **reserva** (passo 4 ou Remoto → Salvar rede Wi‑Fi → "Reserva") vira failover sem ninguém presente.

**Antes de deixar a Pi no local:**
- [ ] Passo 5 sem pendência (agent em dia **e** “manutenção remota” instalada)
- [ ] Painel → Remoto → **Diagnóstico** e **Foto das câmeras** funcionando
- [ ] Wi‑Fi do local **e** hotspot reserva salvos (passo 4). Senha do Wi‑Fi vai mudar? Painel → Remoto → **Salvar rede Wi‑Fi** antes
- [ ] Painel mostra a saída esperada (cabo ou Wi‑Fi) e sinal ≥ −70 dBm se for Wi‑Fi
- [ ] Tailscale da Pi logado (`tailscale` aparece no Diagnóstico com IP 100.x)
- [ ] Fonte oficial da Pi (sem “throttled”) e cabo/switch firmes

## Ensaio 14/12: roteador desligado → Pi sem DNS

**Sintoma:** roteador desligado 13 min e religado; a Pi voltou pro Wi‑Fi, tinha internet por IP (ping 1.1.1.1 ok), mas não resolvia nomes → offline na nuvem.
**Causa:** o Tailscale (MagicDNS) era dono do `/etc/resolv.conf` (`nameserver 100.100.100.100`); com o Tailscale desconectado, nenhum DNS funcionava.
**Correção:** Tailscale sempre com `--accept-dns=false` (install, wizard e o vigia de rede corrige sozinho); o vigia também detecta "internet por IP sem DNS" e refaz o DNS na hora. Lição: em local sem acesso, nada além do roteador pode ser dono do DNS.

**Mesmo ensaio, 2º achado:** aos 10 min sem internet a autocura fazia `nmcli networking off/on` — desligava **também o cabo das câmeras**, e ao religar o NetworkManager escolheu o perfil antigo `netplan-eth0` (DHCP) em vez do `cams` → câmera fora por 20 min. **Correção:** reconectar só Wi‑Fi/saídas de internet (nunca a porta das câmeras), `cams` com prioridade 100, perfis concorrentes da eth0 sem autoconnect, e o vigia devolve a eth0 pro `cams` na hora se outro perfil pegar o cabo.

## Incidente 14/12: SSH sumindo em casa

**Sintomas** (~1h perdida): SSH da Pi caía e voltava; “Procurar Pi” dizia “não encontrada”; reiniciar a Pi não resolvia; pelo cabo direto também não respondia; câmeras “falhando”.

**Causa raiz:** o `eth0` da Pi ficou com IP **na mesma faixa do Wi‑Fi** (192.168.1.x). O **Scan factory** troca o cabo pra `192.168.1.50/24` e o perfil ficava gravado. Com o cabo com sinal (switch ligado), o Linux manda as respostas pra 192.168.1.x **pelo cabo** — que não leva ao roteador — e toda conexão de entrada dá timeout. A saída pra internet (heartbeat) seguia pelo Wi‑Fi, por isso a Pi parecia “online” no painel. Quando o cabo ficava sem sinal, o SSH voltava — daí o “intermitente”.

**O que confundiu o diagnóstico:**
- “Pi não encontrada”, quando ela estava na rede (o nome `loop-arcoplay.local` resolvia) — só a porta 22 não abria.
- Suspeitas erradas: Wi‑Fi 5 GHz × 2,4 GHz isolado (notebook estava em 2,4 GHz), IP trocado pelo DHCP (era o mesmo), energia (sem undervoltage).
- Câmeras “falhando” = estavam **desconectadas** do switch.
- Sem ver os IPs da Pi de fora: só deu pra fechar o diagnóstico tirando o cabo.

**O que mudou** (wizard + agent 0.6.1):
- Scan factory sem câmera de fábrica devolve o cabo pra `192.168.10.1`; com câmera, avisa pra devolver.
- Passo 7 mostra alerta vermelho quando cabo e Wi‑Fi estão na mesma faixa.
- “Configurar eth0” funciona sem cabo (perfil salvo, sobe quando houver sinal).
- Procurar Pi diferencia **“não está na rede”** de **“está na rede mas não aceita conexão”** (com a instrução de tirar o cabo) e tenta o **Tailscale** da Pi (aprendido no passo 3; o notebook precisa estar no Tailscale).
- Agent 0.6.1 manda `net` (IPs por interface) e `net_clash` no heartbeat e no `/health` — dá pra ver no banco/painel em que rede a Pi está.

**Regra:** o cabo da Pi **nunca** fica na faixa do Wi‑Fi dela, exceto no Modo B quando cabo e Wi‑Fi são **da mesma rede do local** (aí não há problema).

