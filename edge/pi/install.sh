#!/usr/bin/env bash
# Instala o agente do replay num Raspberry Pi (Raspberry Pi OS Lite).
#
#   sudo bash edge/pi/install.sh [--hostname NAME] [--tailscale-authkey KEY] [--only PHASE]
#
# Fases --only: pkgs|node|app|udev|journal|service|remote|watchdog|tailscale|all
# Watchdog por último (daemon-reexec derruba SSH).
#
# Idempotente: não sobrescreve edge.env / cameras.json existentes.
set -euo pipefail

NODE_MAJOR=22
HOSTNAME_ARG=""
TS_AUTHKEY="${TS_AUTHKEY:-}"
ONLY="all"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --hostname) HOSTNAME_ARG="$2"; shift 2 ;;
    --tailscale-authkey) TS_AUTHKEY="$2"; shift 2 ;;
    --only) ONLY="$2"; shift 2 ;;
    *) echo "argumento desconhecido: $1" >&2; exit 1 ;;
  esac
done

[[ $EUID -eq 0 ]] || { echo "rode com sudo" >&2; exit 1; }

# Wizard/SSH não têm TTY — evita debconf Dialog/Readline e prompts do needrestart.
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EDGE_DIR="$(dirname "$HERE")"
step() { echo -e "\n==> $*"; }
want() {
  [[ "$ONLY" == "all" || "$ONLY" == "$1" ]]
}

if want pkgs; then
  step "pacotes (ffmpeg, curl, xz, nmap)"
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends ffmpeg curl xz-utils ca-certificates nmap
fi

if want node; then
  step "node $NODE_MAJOR"
  if ! command -v node >/dev/null || [[ "$(node -v)" != v${NODE_MAJOR}.* ]]; then
    case "$(uname -m)" in
      aarch64) ARCH=arm64 ;;
      armv7l) ARCH=armv7l ;;
      x86_64) ARCH=x64 ;;
      *) echo "arquitetura não suportada: $(uname -m)" >&2; exit 1 ;;
    esac
    BASE="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
    FILE="$(curl -fsSL "$BASE/SHASUMS256.txt" | awk '{print $2}' | grep "linux-${ARCH}.tar.xz$")"
    TMP="$(mktemp -d)"
    curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
    (cd "$TMP" && curl -fsSL "$BASE/SHASUMS256.txt" | grep " $FILE\$" | sha256sum -c -)
    tar -xJf "$TMP/$FILE" -C /usr/local --strip-components=1 --exclude CHANGELOG.md --exclude README.md --exclude LICENSE
    rm -rf "$TMP"
  fi
  node -v
fi

if want app; then
  step "usuário replay e pastas"
  id replay >/dev/null 2>&1 || useradd --system --home /var/lib/replay --shell /usr/sbin/nologin replay
  usermod -aG dialout,video replay
  install -d -o replay -g replay -m 750 /var/lib/replay /var/lib/replay/outbox
  install -d -o root -g root -m 755 /opt/replay
  install -o root -g root -m 644 "$EDGE_DIR/agent.mjs" /opt/replay/agent.mjs
  if [[ -f "$EDGE_DIR/cameras.json.example" && ! -f /etc/replay/cameras.json ]]; then
    install -d -o root -g replay -m 750 /etc/replay
    # não copia example como produção — só garante pasta
  fi

  step "configuração /etc/replay/edge.env"
  install -d -o root -g replay -m 750 /etc/replay
  if [[ ! -f /etc/replay/edge.env ]]; then
    cat > /etc/replay/edge.env <<'EOF'
API_BASE=https://loopreplay.com.br
COURT_KEY=
EDGE_TOKEN=
RTSP_URL=
RTSP_TRANSPORT=tcp
CAMERA_ROTATION=0
OUTPUT_FORMAT=story
PRE_ROLL_SEC=20
POST_ROLL_SEC=3
SEGMENT_SEC=2
COOLDOWN_SEC=5
HEARTBEAT_SEC=60
BUTTON_SERIAL=/dev/replay-button
OUTBOX_DIR=/var/lib/replay/outbox
OUTBOX_MAX_MB=1000
CAMERAS_JSON=/etc/replay/cameras.json
EOF
    echo "criado — preencha EDGE_TOKEN (+ COURT_KEY legado ou cameras.json)"
  fi
  chown root:replay /etc/replay/edge.env
  chmod 640 /etc/replay/edge.env
fi

if want udev; then
  step "udev do botão (/dev/replay-button)"
  install -o root -g root -m 644 "$HERE/99-replay-button.rules" /etc/udev/rules.d/99-replay-button.rules
  udevadm control --reload-rules
  udevadm trigger --subsystem-match=tty || true
fi

if want journal; then
  step "journald na memória (menos gravação no cartão)"
  install -d /etc/systemd/journald.conf.d
  cat > /etc/systemd/journald.conf.d/replay.conf <<'EOF'
[Journal]
SystemMaxUse=50M
EOF
  # logs na memória: desligar no tranco no meio de uma gravação estraga o cartão (incidente 21/12).
  # O loop-netwatch também garante isso (e desliga Bluetooth/áudio) nas Pis já instaladas.
  printf '[Journal]\nStorage=volatile\nRuntimeMaxUse=30M\n' > /etc/systemd/journald.conf.d/loop-volatile.conf
  systemctl restart systemd-journald
  rm -rf /var/log/journal/*
fi

if want service; then
  step "serviço replay-agent"
  install -o root -g root -m 644 "$HERE/replay-agent.service" /etc/systemd/system/replay-agent.service
  systemctl daemon-reload
  systemctl enable replay-agent >/dev/null
  if grep -qE '^EDGE_TOKEN=$' /etc/replay/edge.env 2>/dev/null; then
    echo "EDGE_TOKEN vazio — serviço habilitado mas não iniciado"
  else
    systemctl restart replay-agent
  fi
fi

if want remote; then
  step "manutenção remota (loop-ctl via sudo restrito + vigia de rede)"
  install -d -o root -g root -m 755 /opt/replay/bin
  install -o root -g root -m 755 "$HERE/loop-ctl" /opt/replay/bin/loop-ctl
  install -o root -g root -m 755 "$HERE/loop-netwatch" /opt/replay/bin/loop-netwatch
  # loop-guard: desfaz atualização remota que derrube a rede (pela nuvem só troca sozinho, ver loop-ctl install-tools)
  install -o root -g root -m 755 "$HERE/loop-guard" /opt/replay/bin/loop-guard
  # sudoers: valida antes de ativar (arquivo quebrado em sudoers.d trava o sudo inteiro)
  install -o root -g root -m 440 "$HERE/sudoers-loop-replay" /etc/sudoers.d/.loop-replay.new
  if visudo -cf /etc/sudoers.d/.loop-replay.new >/dev/null; then
    mv -f /etc/sudoers.d/.loop-replay.new /etc/sudoers.d/loop-replay
  else
    rm -f /etc/sudoers.d/.loop-replay.new
    echo "sudoers inválido — manutenção remota desativada" >&2
  fi
  install -o root -g root -m 644 "$HERE/loop-netwatch.service" /etc/systemd/system/loop-netwatch.service
  install -o root -g root -m 644 "$HERE/loop-netwatch.timer" /etc/systemd/system/loop-netwatch.timer
  install -o root -g root -m 644 "$HERE/loop-guard.service" /etc/systemd/system/loop-guard.service
  install -o root -g root -m 644 "$HERE/loop-guard.timer" /etc/systemd/system/loop-guard.timer
  systemctl daemon-reload
  systemctl enable --now loop-netwatch.timer loop-guard.timer >/dev/null
  # DNS nunca no Tailscale (100.100.100.100): se ele cai, a Pi fica sem resolver nomes (14/12)
  command -v tailscale >/dev/null && tailscale set --accept-dns=false 2>/dev/null || true
  # Wi‑Fi da Pi 3 sem economia de energia (com ela, conexões de entrada às vezes não chegam)
  install -d /etc/NetworkManager/conf.d
  printf '[connection]\nwifi.powersave = 2\n' > /etc/NetworkManager/conf.d/loop-wifi-powersave.conf
fi

if want tailscale; then
  step "tailscale (acesso remoto sem abrir porta)"
  export DEBIAN_FRONTEND=noninteractive
  export NEEDRESTART_MODE=a
  # SSH sem TTY: debconf Dialog/Readline falham; Noninteractive é o esperado.
  dpkg --configure -a 2>/dev/null || true
  apt-get -y -f install 2>/dev/null || true
  if ! command -v tailscale >/dev/null; then
    if ! curl -fsSL https://tailscale.com/install.sh | sh; then
      echo "tailscale install falhou (dpkg/apt) — pode instalar depois no wizard ou: curl -fsSL https://tailscale.com/install.sh | sudo sh" >&2
    fi
  fi
  if command -v tailscale >/dev/null; then
    # --accept-dns=false: com o DNS do Tailscale (100.100.100.100), a Pi perde a internet toda vez que o Tailscale cai
    TS_ARGS=(--ssh --accept-dns=false)
    [[ -n "$HOSTNAME_ARG" ]] && TS_ARGS+=(--hostname "$HOSTNAME_ARG")
    if [[ -n "$TS_AUTHKEY" ]]; then
      tailscale up "${TS_ARGS[@]}" --authkey "$TS_AUTHKEY" ||
        echo "tailscale up falhou — rode manualmente: sudo tailscale up --ssh"
    else
      tailscale set --accept-dns=false 2>/dev/null || true
      echo "sem --tailscale-authkey: rode 'sudo tailscale up --ssh --accept-dns=false' e abra o link de login"
    fi
  fi
fi

# Watchdog por último: daemon-reexec derruba SSH.
if want watchdog; then
  step "watchdog de hardware (Pi trava → reboot)"
  BOOT_CONFIG=/boot/firmware/config.txt
  [[ -f $BOOT_CONFIG ]] || BOOT_CONFIG=/boot/config.txt
  if [[ -f $BOOT_CONFIG ]] && ! grep -q '^dtparam=watchdog=on' "$BOOT_CONFIG"; then
    echo "dtparam=watchdog=on" >> "$BOOT_CONFIG"
    NEEDS_REBOOT=1
  fi
  install -d /etc/systemd/system.conf.d
  cat > /etc/systemd/system.conf.d/watchdog.conf <<'EOF'
[Manager]
RuntimeWatchdogSec=15
RebootWatchdogSec=2min
EOF
  # Evita derrubar a sessão SSH no meio do bootstrap completo:
  # com --only watchdog (ou depois de reconectar) o reexec é ok.
  if [[ "$ONLY" == "watchdog" ]]; then
    systemctl daemon-reexec
  else
    echo "watchdog configurado — rode: sudo systemctl daemon-reexec  (ou --only watchdog) depois"
    NEEDS_REBOOT=1
  fi
fi

step "pronto"
echo "logs:    journalctl -u replay-agent -f"
echo "config:  sudo nano /etc/replay/edge.env && sudo systemctl restart replay-agent"
echo "cams:    sudo nano /etc/replay/cameras.json"
echo "saúde:   curl -s 127.0.0.1:8788/health"
[[ "${NEEDS_REBOOT:-0}" == 1 ]] && echo "REINICIE o Pi quando puder (sudo reboot) — watchdog / reexec"
exit 0
