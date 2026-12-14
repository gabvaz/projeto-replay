#!/usr/bin/env python3
"""
Loop Setup — descoberta universal de câmeras (roda NA PI, como root).

Junta 4 fontes, sem depender de marca:
  1. ARP passivo  — escuta a rede por N s. Pega qualquer aparelho que fale,
                    INCLUSIVE com IP fixo de outra faixa (câmera "desconhecida").
  2. nmap         — varre a(s) faixa(s) da Pi: vivos + MAC/fabricante + portas de câmera.
  3. ONVIF        — WS-Discovery (multicast 3702): nome/modelo e endereço do serviço.
  4. SADP         — protocolo da Hikvision/HiLook (multicast 37020): acha mesmo fora
                    da faixa e diz se a câmera está ativada.

Saída: um JSON em stdout. Logs/erros vão no próprio JSON (campo "errors").

  sudo python3 loop_discover.py --listen 20
"""
import argparse
import ipaddress
import json
import os
import re
import socket
import struct
import subprocess
import threading
import time
import uuid
import xml.etree.ElementTree as ET
from urllib.parse import unquote

CAMERA_PORTS = [80, 443, 554, 8000, 8554, 8899, 34567, 37777]
WSD_ADDR = ("239.255.255.250", 3702)
SADP_GROUP = "239.255.255.250"
SADP_PORT = 37020
SKIP_IFACE = re.compile(r"^(lo|tailscale|docker|veth|virbr|zt)")
STRONG_CAM_VENDORS = (
    "hikvision", "ezviz", "dahua", "intelbras", "uniview", "hanwha", "samsung techwin",
    "axis", "vivotek", "xiongmai", "baichuan", "foscam", "amcrest", "imou", "tiandy",
    "milesight", "provision", "grandstream", "jovision", "giga", "hilook",
)

errors = []


def norm_mac(mac):
    if not mac:
        return ""
    hexes = re.sub(r"[^0-9a-fA-F]", "", mac)
    if len(hexes) != 12:
        return ""
    return ":".join(hexes[i:i + 2] for i in range(0, 12, 2)).upper()


def local_tag(el):
    return el.tag.rsplit("}", 1)[-1] if isinstance(el.tag, str) else ""


def find_text(root, name):
    for el in root.iter():
        if local_tag(el) == name and el.text:
            return el.text.strip()
    return ""


# ---------------------------------------------------------------- rede local
def local_networks():
    nets = []
    try:
        out = subprocess.run(["ip", "-o", "-4", "addr", "show"], capture_output=True, text=True, timeout=5).stdout
    except Exception as e:  # noqa: BLE001
        errors.append("ip addr: %s" % e)
        return nets
    for line in out.splitlines():
        m = re.match(r"^\d+:\s+(\S+)\s+inet\s+(\d+\.\d+\.\d+\.\d+)/(\d+)", line)
        if not m or SKIP_IFACE.match(m.group(1)):
            continue
        iface, ip, prefix = m.group(1), m.group(2), int(m.group(3))
        net = ipaddress.ip_network("%s/%d" % (ip, prefix), strict=False)
        scan = net if prefix >= 22 else ipaddress.ip_network("%s/24" % ip, strict=False)
        nets.append({"iface": iface, "ip": ip, "cidr": str(net), "scan_cidr": str(scan)})
    return nets


def default_gateways():
    gws = set()
    try:
        out = subprocess.run(["ip", "-4", "route", "show", "default"], capture_output=True, text=True, timeout=5).stdout
        for m in re.finditer(r"default via (\d+\.\d+\.\d+\.\d+)", out):
            gws.add(m.group(1))
    except Exception:  # noqa: BLE001
        pass
    return gws


def own_macs():
    macs = set()
    try:
        for name in os.listdir("/sys/class/net"):
            try:
                with open("/sys/class/net/%s/address" % name) as f:
                    mac = norm_mac(f.read().strip())
                    if mac and mac != "00:00:00:00:00:00":
                        macs.add(mac)
            except OSError:
                pass
    except OSError:
        pass
    return macs


_vendor_db = None


def vendor_for(mac):
    global _vendor_db
    if not mac:
        return ""
    if _vendor_db is None:
        _vendor_db = {}
        for path in ("/usr/share/nmap/nmap-mac-prefixes",):
            try:
                with open(path, encoding="utf-8", errors="replace") as f:
                    for line in f:
                        if line.startswith("#") or len(line) < 8:
                            continue
                        _vendor_db[line[:6].upper()] = line[7:].strip()
            except OSError:
                pass
    return _vendor_db.get(mac.replace(":", "")[:6], "")


# ---------------------------------------------------------------- ARP passivo
def parse_arp_frame(data):
    """Frame Ethernet com ARP → (op, sender_mac, sender_ip, target_ip) ou None."""
    if len(data) < 42 or data[12:14] != b"\x08\x06":
        return None
    htype, ptype, hlen, plen, op = struct.unpack("!HHBBH", data[14:22])
    if htype != 1 or ptype != 0x0800 or hlen != 6 or plen != 4:
        return None
    sha = data[22:28]
    spa = socket.inet_ntoa(data[28:32])
    tpa = socket.inet_ntoa(data[38:42])
    return op, norm_mac(sha.hex()), spa, tpa


def arp_listener(deadline, seen, lock):
    try:
        s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.ntohs(0x0806))
    except Exception as e:  # noqa: BLE001
        errors.append("arp sniff indisponível (precisa root): %s" % e)
        return
    s.settimeout(0.5)
    while time.time() < deadline:
        try:
            data, addr = s.recvfrom(2048)
        except socket.timeout:
            continue
        except Exception as e:  # noqa: BLE001
            errors.append("arp recv: %s" % e)
            break
        parsed = parse_arp_frame(data)
        if not parsed:
            continue
        op, mac, spa, tpa = parsed
        ip = spa
        if spa == "0.0.0.0":
            # ARP probe (câmera ligando e "reservando" o IP dela): o alvo é o IP que ela quer.
            if op != 1:
                continue
            ip = tpa
        with lock:
            e = seen.setdefault(mac, {"ips": {}, "iface": addr[0], "asked": set()})
            e["ips"][ip] = time.time()
            e["iface"] = addr[0]
            if op == 1 and tpa != ip:
                e["asked"].add(tpa)
    s.close()


# ---------------------------------------------------------------- ONVIF WS-Discovery
WSD_PROBE = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" '
    'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" '
    'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" '
    'xmlns:dn="http://www.onvif.org/ver10/network/wsdl">'
    "<e:Header><w:MessageID>uuid:{mid}</w:MessageID>"
    '<w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>'
    '<w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>'
    "</e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>"
)


def parse_wsd(payload):
    try:
        root = ET.fromstring(payload)
    except ET.ParseError:
        return None
    xaddrs = find_text(root, "XAddrs").split()
    scopes = find_text(root, "Scopes").split()
    if not xaddrs:
        return None
    info = {"xaddrs": xaddrs, "name": "", "hardware": "", "mac": ""}
    for sc in scopes:
        m = re.match(r"onvif://www\.onvif\.org/(name|hardware|MAC|mac)/(.+)$", sc)
        if m:
            key = m.group(1).lower()
            val = unquote(m.group(2)).replace("_", " ").strip()
            if key == "mac":
                info["mac"] = norm_mac(val)
            else:
                info[key] = val
    return info


def onvif_discover(nets, wait):
    found = {}
    socks = []
    for n in nets:
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
            s.bind((n["ip"], 0))
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(n["ip"]))
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
            s.setblocking(False)
            for _ in range(2):
                s.sendto(WSD_PROBE.format(mid=uuid.uuid4()).encode(), WSD_ADDR)
            socks.append(s)
        except Exception as e:  # noqa: BLE001
            errors.append("onvif %s: %s" % (n["iface"], e))
    end = time.time() + wait
    while time.time() < end and socks:
        for s in socks:
            try:
                data, addr = s.recvfrom(65535)
            except (BlockingIOError, socket.timeout):
                continue
            except Exception:  # noqa: BLE001
                continue
            info = parse_wsd(data)
            if info:
                found[addr[0]] = info
        time.sleep(0.05)
    for s in socks:
        s.close()
    return found


# ---------------------------------------------------------------- SADP (Hikvision / HiLook)
def parse_sadp(payload):
    try:
        root = ET.fromstring(payload)
    except ET.ParseError:
        return None
    if local_tag(root) != "ProbeMatch":
        return None
    ip = find_text(root, "IPv4Address")
    if not ip:
        return None
    return {
        "ip": ip,
        "mac": norm_mac(find_text(root, "MAC")),
        "model": find_text(root, "DeviceDescription") or find_text(root, "DeviceType"),
        "sn": find_text(root, "DeviceSN"),
        "mask": find_text(root, "IPv4SubnetMask"),
        "gateway": find_text(root, "IPv4Gateway"),
        "dhcp": find_text(root, "DHCP").lower() == "true",
        "activated": find_text(root, "Activated").lower() != "false",
        "http_port": find_text(root, "HttpPort"),
        "firmware": find_text(root, "SoftwareVersion"),
    }


def sadp_discover(nets, wait):
    found = {}
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("", SADP_PORT))
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_LOOP, 0)
        s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 2)
        for n in nets:
            try:
                mreq = socket.inet_aton(SADP_GROUP) + socket.inet_aton(n["ip"])
                s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
            except OSError:
                pass
        s.setblocking(False)
        probe = '<?xml version="1.0" encoding="utf-8"?><Probe><Uuid>%s</Uuid><Types>inquiry</Types></Probe>'
        for n in nets:
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(n["ip"]))
            for _ in range(2):
                s.sendto((probe % str(uuid.uuid4()).upper()).encode(), (SADP_GROUP, SADP_PORT))
    except Exception as e:  # noqa: BLE001
        errors.append("sadp: %s" % e)
        return found
    end = time.time() + wait
    while time.time() < end:
        try:
            data, _addr = s.recvfrom(65535)
        except (BlockingIOError, socket.timeout):
            time.sleep(0.05)
            continue
        except Exception:  # noqa: BLE001
            continue
        info = parse_sadp(data)
        if info:
            found[info["mac"] or info["ip"]] = info
    s.close()
    return found


# ---------------------------------------------------------------- nmap
def parse_nmap_xml(xml_text):
    hosts = {}
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return hosts
    for h in root.findall("host"):
        st = h.find("status")
        if st is not None and st.get("state") != "up":
            continue
        ip, mac, vendor = "", "", ""
        for a in h.findall("address"):
            if a.get("addrtype") == "ipv4":
                ip = a.get("addr", "")
            elif a.get("addrtype") == "mac":
                mac = norm_mac(a.get("addr", ""))
                vendor = a.get("vendor", "") or ""
        if not ip:
            continue
        ports = []
        for p in h.findall("ports/port"):
            ps = p.find("state")
            if ps is not None and ps.get("state") == "open":
                ports.append(int(p.get("portid")))
        hosts[ip] = {"mac": mac, "vendor": vendor, "ports": sorted(ports)}
    return hosts


def run_nmap(args, timeout):
    try:
        r = subprocess.run(["nmap"] + args + ["-oX", "-"], capture_output=True, text=True, timeout=timeout)
        return r.stdout
    except FileNotFoundError:
        errors.append("nmap não instalado")
    except subprocess.TimeoutExpired:
        errors.append("nmap timeout (%s)" % " ".join(args[-1:]))
    return ""


def nmap_scan(nets):
    alive = {}
    for n in nets:
        alive.update(parse_nmap_xml(run_nmap(["-sn", "-n", n["scan_cidr"]], 90)))
    if not alive:
        return alive
    ports = parse_nmap_xml(
        run_nmap(["-n", "-Pn", "-T4", "--open", "-p", ",".join(map(str, CAMERA_PORTS))] + sorted(alive), 120)
    )
    for ip, info in ports.items():
        if ip in alive:
            alive[ip]["ports"] = info["ports"]
    return alive


# ---------------------------------------------------------------- junção
def brand_guess(text):
    t = text.lower()
    if any(k in t for k in ("hikvision", "hilook", "ezviz")):
        return "hilook"
    if any(k in t for k in ("dahua", "intelbras", "imou")):
        return "intelbras"
    return "generico"


def suggest_alias(ip, mask=""):
    """IP livre provável na faixa da câmera, pra Pi alcançá-la sem mexer nela."""
    try:
        prefix = ipaddress.ip_network("0.0.0.0/%s" % mask).prefixlen if mask else 24
    except ValueError:
        prefix = 24
    prefix = min(max(prefix, 16), 30)
    net = ipaddress.ip_network("%s/%d" % (ip, prefix), strict=False)
    bcast = int(net.broadcast_address)
    cand = ipaddress.ip_address(bcast - 5)
    if str(cand) == ip:
        cand = ipaddress.ip_address(bcast - 6)
    return "%s/%d" % (cand, prefix)


def merge(nets, arp_seen, nm, wsd, sadp, gws, mymacs, myips):
    devs = {}
    by_ip = {}

    def get(mac, ip):
        key = mac or ("ip:" + ip)
        if not mac and ip in by_ip:
            key = by_ip[ip]
        d = devs.get(key)
        if d is None:
            d = devs[key] = {
                "ip": ip, "ips": [], "mac": mac, "vendor": "", "iface": "", "ports": [],
                "sources": [], "onvif": None, "sadp": None,
            }
        if ip and ip not in d["ips"]:
            d["ips"].append(ip)
        if ip:
            by_ip[ip] = key
        return d

    for mac, e in arp_seen.items():
        if mac in mymacs:
            continue
        ips = sorted(e["ips"].items(), key=lambda kv: kv[1], reverse=True)
        d = get(mac, ips[0][0])
        for ip, _t in ips[1:]:
            if ip not in d["ips"]:
                d["ips"].append(ip)
                by_ip[ip] = mac
        d["iface"] = e["iface"]
        d["sources"].append("arp")
    for ip, h in nm.items():
        if ip in myips:
            continue
        d = get(h["mac"] or by_ip_mac(by_ip, devs, ip), ip)
        d["ip"] = ip
        d["vendor"] = d["vendor"] or h["vendor"]
        d["ports"] = sorted(set(d["ports"]) | set(h["ports"]))
        d["sources"].append("nmap")
    for key, s in sadp.items():
        d = get(s["mac"] or by_ip_mac(by_ip, devs, s["ip"]), s["ip"])
        d["ip"] = s["ip"]
        d["sadp"] = s
        d["sources"].append("sadp")
    for ip, w in wsd.items():
        d = get(w["mac"] or by_ip_mac(by_ip, devs, ip), ip)
        d["onvif"] = w
        d["sources"].append("onvif")

    local = [ipaddress.ip_network(n["cidr"]) for n in nets]
    out = []
    for d in devs.values():
        if d["ip"] in myips or d["mac"] in mymacs:
            continue
        if d["mac"] and not d["vendor"]:
            d["vendor"] = vendor_for(d["mac"])
        try:
            addr = ipaddress.ip_address(d["ip"])
            d["in_subnet"] = any(addr in n for n in local)
        except ValueError:
            d["in_subnet"] = False
        d["is_gateway"] = d["ip"] in gws
        if not d["iface"]:
            for n in nets:
                if d["in_subnet"] and ipaddress.ip_address(d["ip"]) in ipaddress.ip_network(n["cidr"]):
                    d["iface"] = n["iface"]
                    break
            else:
                d["iface"] = nets[0]["iface"] if nets else ""
        score = 0
        if d["onvif"]:
            score += 3
        if d["sadp"]:
            score += 3
        if 554 in d["ports"] or 8554 in d["ports"]:
            score += 2
        if set(d["ports"]) & {8000, 34567, 37777}:
            score += 1
        text = " ".join(
            filter(None, [
                d["vendor"],
                (d["onvif"] or {}).get("name", ""),
                (d["onvif"] or {}).get("hardware", ""),
                (d["sadp"] or {}).get("model", ""),
                "hikvision" if d["sadp"] else "",
            ])
        )
        if any(k in text.lower() for k in STRONG_CAM_VENDORS):
            score += 2
        d["score"] = score
        d["likely_camera"] = score >= 2 and not d["is_gateway"]
        d["brand_guess"] = brand_guess(text)
        d["label"] = (
            (d["onvif"] or {}).get("hardware")
            or (d["sadp"] or {}).get("model")
            or (d["onvif"] or {}).get("name")
            or d["vendor"]
            or ""
        )
        d["suggested_alias"] = "" if d["in_subnet"] else suggest_alias(d["ip"], (d["sadp"] or {}).get("mask", ""))
        d["sources"] = sorted(set(d["sources"]))
        out.append(d)

    def sort_key(d):
        try:
            ipn = int(ipaddress.ip_address(d["ip"]))
        except ValueError:
            ipn = 0
        return (not d["likely_camera"], -d["score"], ipn)

    return sorted(out, key=sort_key)


def by_ip_mac(by_ip, devs, ip):
    key = by_ip.get(ip)
    if key and devs.get(key, {}).get("mac"):
        return devs[key]["mac"]
    return ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--listen", type=int, default=20, help="segundos escutando ARP (5–120)")
    ap.add_argument("--no-nmap", action="store_true")
    ap.add_argument("--iface", default="", help="só esta interface (ex.: eth0 = porta das câmeras)")
    args = ap.parse_args()
    listen = min(max(args.listen, 5), 120)

    nets = local_networks()
    if args.iface:
        nets = [n for n in nets if n["iface"] == args.iface]
        if not nets:
            errors.append("%s sem IPv4 (cabo das câmeras desligado?)" % args.iface)
    gws = default_gateways()
    mymacs = own_macs()
    myips = {n["ip"] for n in nets}

    arp_seen, lock = {}, threading.Lock()
    deadline = time.time() + listen
    t = threading.Thread(target=arp_listener, args=(deadline, arp_seen, lock), daemon=True)
    t.start()

    wsd = onvif_discover(nets, 4)
    sadp = sadp_discover(nets, 4)
    nm = {} if args.no_nmap else nmap_scan(nets)
    # Segunda rodada no fim da escuta: pega quem demorou pra responder.
    remaining = deadline - time.time()
    if remaining > 8:
        time.sleep(remaining - 8)
    wsd.update(onvif_discover(nets, 3))
    sadp.update(sadp_discover(nets, 3))
    t.join(timeout=max(0, deadline - time.time()) + 2)

    with lock:
        if args.iface:
            arp_seen = {m: e for m, e in arp_seen.items() if e.get("iface") == args.iface}
        devices = merge(nets, arp_seen, nm, wsd, sadp, gws, mymacs, myips)
    if args.iface:
        devices = [d for d in devices if d.get("iface") in ("", args.iface)]
    print(json.dumps({
        "ok": True,
        "listen_sec": listen,
        "networks": nets,
        "gateways": sorted(gws),
        "devices": devices,
        "errors": errors,
    }, default=list))


if __name__ == "__main__":
    main()
