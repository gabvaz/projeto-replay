#!/usr/bin/env python3
"""
Loop Setup — Wi-Fi e cabo da Pi via NetworkManager (roda NA PI, como root).

  status                 interfaces, redes salvas, conexão ativa, log da última troca
  scan                   redes Wi-Fi que a Pi enxerga
  save                   salva rede (WIFI_SSID_B64, WIFI_PASS_B64, WIFI_ROLE=reserva|arena) sem conectar
  forget NOME            apaga rede salva (recusa a ativa)
  switch NOME            troca pra rede NOME em segundo plano, com volta automática se falhar
  eth dhcp|static        cabo: IP automático (rede da arena) ou 192.168.10.1/24 (Modo A)

Saída: JSON em stdout.
Regra de ouro: a "reserva" (hotspot do celular) nunca é apagada por aqui e tem prioridade
menor que as redes da arena — se a rede da arena falhar, a Pi cai na reserva sozinha.
"""
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import time

LOG = "/tmp/loop-wifi-switch.log"
RESERVA = "loop-reserva"
PRIO = {"reserva": 0, "arena": 10}
ETH_CON = "loop-eth"


def nm(*args, timeout=30):
    r = subprocess.run(["nmcli"] + list(args), capture_output=True, text=True, timeout=timeout)
    return r.returncode, r.stdout, r.stderr


def split_terse(line):
    """nmcli -t -e yes: ':' separa campos, '\\:' e '\\\\' são escapes."""
    out, cur, i = [], "", 0
    while i < len(line):
        c = line[i]
        if c == "\\" and i + 1 < len(line):
            cur += line[i + 1]
            i += 2
            continue
        if c == ":":
            out.append(cur)
            cur = ""
        else:
            cur += c
        i += 1
    out.append(cur)
    return out


def devices():
    _, out, _ = nm("-t", "-e", "yes", "-f", "DEVICE,TYPE,STATE,CONNECTION", "device")
    devs = []
    for line in out.splitlines():
        f = split_terse(line)
        if len(f) >= 4:
            devs.append({"device": f[0], "type": f[1], "state": f[2], "connection": f[3]})
    return devs


def iface_of(kind):
    for d in devices():
        if d["type"] == kind and not d["device"].startswith("p2p"):
            return d["device"]
    return ""


def ipv4_of(dev):
    if not dev:
        return []
    try:
        r = subprocess.run(["ip", "-o", "-4", "addr", "show", "dev", dev], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return []
    return re.findall(r"inet (\d+\.\d+\.\d+\.\d+/\d+)", r.stdout)


def con_field(uuid, field):
    _, out, _ = nm("-g", field, "con", "show", uuid)
    return out.rstrip("\n")


def saved_wifi():
    _, out, _ = nm("-t", "-e", "yes", "-f", "NAME,UUID,TYPE,ACTIVE,DEVICE", "con", "show")
    nets = []
    for line in out.splitlines():
        f = split_terse(line)
        if len(f) < 5 or f[2] != "802-11-wireless":
            continue
        uuid = f[1]
        prio = con_field(uuid, "connection.autoconnect-priority")
        nets.append({
            "name": f[0],
            "uuid": uuid,
            "ssid": con_field(uuid, "802-11-wireless.ssid"),
            "active": f[3] == "yes",
            "priority": int(prio) if prio.lstrip("-").isdigit() else 0,
            "autoconnect": con_field(uuid, "connection.autoconnect") == "yes",
            "reserva": f[0] == RESERVA,
        })
    nets.sort(key=lambda n: (-n["priority"], n["name"]))
    return nets


def eth_info():
    dev = iface_of("ethernet")
    info = {"device": dev, "ipv4": ipv4_of(dev), "connection": "", "method": "", "state": ""}
    for d in devices():
        if d["device"] == dev:
            info["state"] = d["state"]
            info["connection"] = "" if d["connection"] == "--" else d["connection"]
    names = [n for n in (ETH_CON, "cams") if nm("-g", "connection.id", "con", "show", n)[0] == 0]
    if names:
        info["profile"] = names[0]
        info["method"] = con_field(names[0], "ipv4.method")
        info["addresses"] = con_field(names[0], "ipv4.addresses")
    return info


def cmd_status():
    wdev = iface_of("wifi")
    active = next((n for n in saved_wifi() if n["active"]), None)
    log = ""
    try:
        with open(LOG) as f:
            log = f.read()[-1500:]
    except OSError:
        pass
    return {
        "ok": True,
        "nmcli": True,
        "wifi_device": wdev,
        "wifi_ipv4": ipv4_of(wdev),
        "active": active,
        "saved": saved_wifi(),
        "has_reserva": any(n["reserva"] for n in saved_wifi()),
        "eth": eth_info(),
        "hostname": os.uname().nodename,
        "last_switch_log": log,
    }


def cmd_scan():
    wdev = iface_of("wifi")
    nm("dev", "wifi", "rescan", "ifname", wdev, timeout=20)
    time.sleep(3)
    _, out, err = nm("-t", "-e", "yes", "-f", "IN-USE,SSID,SIGNAL,SECURITY,FREQ", "dev", "wifi", "list", "ifname", wdev, timeout=30)
    best = {}
    for line in out.splitlines():
        f = split_terse(line)
        if len(f) < 5 or not f[1]:
            continue
        ssid = f[1]
        sig = int(f[2]) if f[2].isdigit() else 0
        freq = int(re.sub(r"\D", "", f[4]) or 0)
        item = {"ssid": ssid, "signal": sig, "security": f[3] or "aberta", "band": "5GHz" if freq >= 4900 else "2.4GHz", "in_use": f[0].strip() == "*"}
        if ssid not in best or sig > best[ssid]["signal"]:
            best[ssid] = item
    nets = sorted(best.values(), key=lambda n: -n["signal"])
    return {"ok": True, "networks": nets, "error": err.strip()[:300] if not nets else ""}


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:24] or "rede"


def cmd_save():
    ssid = base64.b64decode(os.environ.get("WIFI_SSID_B64", "")).decode("utf-8")
    pw = base64.b64decode(os.environ.get("WIFI_PASS_B64", "")).decode("utf-8")
    role = os.environ.get("WIFI_ROLE", "arena")
    if role not in PRIO:
        role = "arena"
    if not ssid or len(ssid.encode()) > 32:
        return {"ok": False, "error": "ssid_invalido"}
    if pw and not (8 <= len(pw) <= 63):
        return {"ok": False, "error": "senha_invalida", "detail": "Senha WPA tem de 8 a 63 caracteres (vazio = rede aberta)."}
    wdev = iface_of("wifi")
    name = RESERVA if role == "reserva" else "loop-" + slug(ssid)
    nm("con", "delete", "id", name)
    args = [
        "con", "add", "type", "wifi", "ifname", wdev or "wlan0", "con-name", name, "ssid", ssid,
        "connection.autoconnect", "yes", "connection.autoconnect-priority", str(PRIO[role]),
        "ipv4.method", "auto", "ipv6.method", "auto",
    ]
    if pw:
        args += ["wifi-sec.key-mgmt", "wpa-psk", "wifi-sec.psk", pw]
    code, out, err = nm(*args)
    if code != 0:
        return {"ok": False, "error": "nmcli_add_failed", "detail": (err or out).strip()[:500]}
    return {"ok": True, "name": name, "ssid": ssid, "priority": PRIO[role], "role": role}


def cmd_forget(name):
    for n in saved_wifi():
        if n["name"] == name:
            if n["active"]:
                return {"ok": False, "error": "rede_ativa", "detail": "Não apago a rede em uso (você perderia o acesso)."}
            code, out, err = nm("con", "delete", "uuid", n["uuid"])
            return {"ok": code == 0, "name": name, "detail": (err or out).strip()[:300]}
    return {"ok": False, "error": "nao_encontrada"}


def log(msg):
    with open(LOG, "a") as f:
        f.write("%s %s\n" % (time.strftime("%H:%M:%S"), msg))


def do_switch(name, prev):
    """Roda desanexado (systemd-run): o SSH que pediu a troca vai cair."""
    open(LOG, "w").close()
    log("trocando para %s (anterior: %s)" % (name, prev or "-"))
    time.sleep(3)
    code, out, err = nm("--wait", "45", "con", "up", "id", name, timeout=70)
    if code == 0:
        log("OK conectado em %s · IP %s" % (name, ", ".join(ipv4_of(iface_of("wifi"))) or "?"))
        return
    log("FALHOU %s: %s" % (name, (err or out).strip()[:300]))
    for back in [prev, RESERVA]:
        if not back or back == name:
            continue
        code, _, err = nm("--wait", "45", "con", "up", "id", back, timeout=70)
        if code == 0:
            log("VOLTOU para %s · IP %s" % (back, ", ".join(ipv4_of(iface_of("wifi"))) or "?"))
            return
        log("falhou voltar para %s: %s" % (back, err.strip()[:200]))
    log("sem rede conhecida — NetworkManager segue tentando sozinho as redes salvas")


def cmd_switch(name):
    nets = saved_wifi()
    if not any(n["name"] == name for n in nets):
        return {"ok": False, "error": "nao_encontrada"}
    prev = next((n["name"] for n in nets if n["active"]), "")
    if prev == name:
        return {"ok": True, "already": True, "name": name}
    me = os.path.abspath(__file__)
    keep = "/var/lib/loop-setup"
    os.makedirs(keep, exist_ok=True)
    stable = os.path.join(keep, "loop_wifi.py")
    shutil.copyfile(me, stable)
    argv = [sys.executable or "/usr/bin/python3", stable, "_do_switch", name, prev]
    started = False
    if shutil.which("systemd-run"):
        unit = "loop-wifi-switch-%d" % int(time.time())
        r = subprocess.run(["systemd-run", "--unit", unit, "--collect"] + argv, capture_output=True, timeout=15)
        started = r.returncode == 0
    if not started:
        # Plano B: processo desanexado da sessão SSH (sobrevive à queda da conexão).
        subprocess.Popen(argv, start_new_session=True, stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {"ok": True, "name": name, "previous": prev, "log": LOG}


def cmd_eth(mode):
    dev = iface_of("ethernet") or "eth0"
    for n in ("cams", ETH_CON):
        nm("con", "delete", "id", n)
    if mode == "static":
        args = ["con", "add", "type", "ethernet", "ifname", dev, "con-name", "cams", "ipv4.method", "manual",
                "ipv4.addresses", "192.168.10.1/24", "ipv4.never-default", "yes", "connection.autoconnect", "yes"]
        name = "cams"
    else:
        args = ["con", "add", "type", "ethernet", "ifname", dev, "con-name", ETH_CON, "ipv4.method", "auto",
                "connection.autoconnect", "yes", "connection.autoconnect-priority", "50"]
        name = ETH_CON
    code, out, err = nm(*args)
    if code != 0:
        return {"ok": False, "error": "nmcli_add_failed", "detail": (err or out).strip()[:500]}
    up_code, _, up_err = nm("--wait", "15", "con", "up", "id", name, timeout=25)
    return {
        "ok": True,
        "mode": mode,
        "device": dev,
        "connected": up_code == 0,
        "detail": "" if up_code == 0 else "sem cabo/DHCP agora — conecta sozinho quando o cabo for ligado (%s)" % up_err.strip()[:120],
        "eth": eth_info(),
    }


def main():
    if not shutil.which("nmcli"):
        print(json.dumps({"ok": False, "nmcli": False, "error": "sem_networkmanager",
                          "detail": "Esta Pi não usa NetworkManager (Raspberry Pi OS antigo). Use Bookworm ou mais novo."}))
        return
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    if cmd == "_do_switch":
        do_switch(sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else "")
        return
    if cmd == "status":
        res = cmd_status()
    elif cmd == "scan":
        res = cmd_scan()
    elif cmd == "save":
        res = cmd_save()
    elif cmd == "forget":
        res = cmd_forget(sys.argv[2])
    elif cmd == "switch":
        res = cmd_switch(sys.argv[2])
    elif cmd == "eth":
        res = cmd_eth("static" if sys.argv[2:3] == ["static"] else "dhcp")
    else:
        res = {"ok": False, "error": "comando_desconhecido"}
    print(json.dumps(res))


if __name__ == "__main__":
    main()
