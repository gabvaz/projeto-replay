#!/usr/bin/env python3
"""
Configuração de câmera pela Pi (painel › Câmeras › Configurar). Só Python stdlib + `openssl` do sistema.

Entrada: JSON no stdin (a senha não aparece em `ps`):
  {"action": "configure" | "video" | "info",
   "ip": "192.168.1.64", "mac": "aa:bb:..", "brand": "hikvision" | "intelbras" | "dahua",
   "user": "admin", "password": "...",            # senha atual, ou a que vai ser criada na ativação
   "new_ip": "192.168.10.12", "mask": "255.255.255.0", "gateway": "192.168.10.1",
   "iface": "eth0", "video": true}
Saída: JSON {"ok", "steps": [...], "ip", "rtsp_path", "reason"} — uma linha por etapa, pra mostrar no painel.

Etapas (configure): alcançar a câmera (IP temporário /32 na porta das câmeras se ela estiver em outra faixa)
→ conferir que o MAC é o escolhido (IP duplicado = para) → ativar (Hikvision nunca usada: cria a senha)
→ ajustar vídeo pra faixa da Pi → mudar IP → esperar ela responder no IP novo.
Para no primeiro 401: senha errada repetida bloqueia a conta (Hikvision/Intelbras).
"""
import base64
import ipaddress
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

TIMEOUT = 8
TARGET = {"width": 1280, "height": 720, "fps": 20, "kbps": 2048, "gop": 40}
steps = []


def step(msg):
    steps.append(msg)


class Fail(Exception):
    pass


def sh(*cmd, input=None, check=True):
    r = subprocess.run(cmd, input=input, capture_output=True, timeout=30)
    if check and r.returncode != 0:
        raise Fail("%s: %s" % (cmd[0], r.stderr.decode(errors="replace").strip()[:200]))
    return r


# ------------------------------------------------------------------ HTTP (digest/basic)


class Cam:
    def __init__(self, ip, user, password, port=80):
        self.base = "http://%s" % ip if port == 80 else "http://%s:%d" % (ip, port)
        self.user = user
        self.password = password
        self.opener = self._opener()

    def _opener(self):
        pm = urllib.request.HTTPPasswordMgrWithDefaultRealm()
        pm.add_password(None, self.base, self.user, self.password)
        return urllib.request.build_opener(
            urllib.request.HTTPDigestAuthHandler(pm), urllib.request.HTTPBasicAuthHandler(pm)
        )

    def req(self, method, path, body=None, auth=True, ctype="application/xml"):
        data = body.encode() if isinstance(body, str) else body
        r = urllib.request.Request(self.base + path, data=data, method=method)
        if data is not None:
            r.add_header("Content-Type", ctype)
        try:
            op = self.opener if auth else urllib.request.build_opener()
            with op.open(r, timeout=TIMEOUT) as f:
                return f.status, f.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="replace")
            if e.code == 401 and auth:
                raise Fail("usuário ou senha errados (parei aqui pra não bloquear a câmera)")
            return e.code, body
        except (urllib.error.URLError, OSError) as e:
            raise Fail("câmera não respondeu em %s (%s)" % (self.base, getattr(e, "reason", e)))


def strip_ns(xml):
    xml = re.sub(r'\sxmlns(:\w+)?="[^"]+"', "", xml, count=0)
    return ET.fromstring(xml.encode())


def child(el, name):
    for c in el.iter():
        if c.tag.split("}")[-1] == name:
            return c
    return None


def isapi_status(text):
    try:
        root = strip_ns(text)
        return (child(root, "statusString").text or "").strip(), (child(root, "subStatusCode").text or "").strip()
    except Exception:
        return "", ""


# ------------------------------------------------------------------ rede: alcançar a câmera


class Reach:
    """IP temporário /32 + rota /32 só pra câmera, se ela estiver fora da faixa da porta das câmeras."""

    def __init__(self, iface, cam_ip):
        self.iface, self.cam_ip, self.added = iface, cam_ip, []

    def __enter__(self):
        out = sh("ip", "-4", "-o", "addr", "show", "dev", self.iface).stdout.decode()
        nets = [ipaddress.ip_interface(m) for m in re.findall(r"inet (\S+)", out)]
        if any(ipaddress.ip_address(self.cam_ip) in n.network for n in nets):
            return self
        net = ipaddress.ip_network(self.cam_ip + "/24", strict=False)
        alias = next(str(h) for h in (net.network_address + 253, net.network_address + 252) if str(h) != self.cam_ip)
        sh("ip", "addr", "add", alias + "/32", "dev", self.iface, check=False)
        self.added.append(("addr", alias))
        sh("ip", "route", "replace", self.cam_ip + "/32", "dev", self.iface, "src", alias)
        self.added.append(("route", self.cam_ip))
        step("IP temporário %s na %s pra alcançar a câmera em %s" % (alias, self.iface, self.cam_ip))
        return self

    def __exit__(self, *a):
        for kind, v in reversed(self.added):
            if kind == "route":
                sh("ip", "route", "del", v + "/32", "dev", self.iface, check=False)
            else:
                sh("ip", "addr", "del", v + "/32", "dev", self.iface, check=False)


def mac_at(ip, iface):
    sh("ping", "-c", "1", "-W", "1", "-I", iface, ip, check=False)
    out = sh("ip", "neigh", "show", ip, "dev", iface, check=False).stdout.decode()
    m = re.search(r"lladdr ([0-9a-f:]{17})", out, re.I)
    return m.group(1).lower() if m else ""


def check_mac(ip, iface, mac):
    if not mac:
        return
    seen = mac_at(ip, iface)
    if seen and seen != mac.lower():
        raise Fail(
            "quem respondeu em %s foi %s, não a câmera escolhida (%s) — IP duplicado? deixe só ela ligada"
            % (ip, seen, mac.lower())
        )
    if seen:
        step("MAC conferido (%s)" % seen)


def wait_for(ip, iface, mac, secs=120):
    end = time.time() + secs
    while time.time() < end:
        seen = mac_at(ip, iface)
        if seen and (not mac or seen == mac.lower()):
            return True
        time.sleep(3)
    return False


# ------------------------------------------------------------------ Hikvision / HiLook (ISAPI)


def hik_activated(cam):
    code, text = cam.req("GET", "/SDK/activateStatus", auth=False)
    if code != 200:
        return True  # sem a rota = firmware sem ativação (ou já ativada)
    return "<Activated>false</Activated>" not in text.replace(" ", "")


def password_ok(p):
    kinds = sum(bool(re.search(rx, p)) for rx in (r"[a-z]", r"[A-Z]", r"\d", r"[^A-Za-z0-9]"))
    return 8 <= len(p) <= 16 and kinds >= 2 and p.isascii()


def hik_activate(cam, password):
    """POST /ISAPI/Security/challenge (RSA 1024) → chave aleatória → AES-128-ECB da senha → PUT /ISAPI/System/activate."""
    if not password_ok(password):
        raise Fail("senha nova precisa de 8 a 16 caracteres com 2 tipos (letras, números, símbolos)")
    with tempfile.TemporaryDirectory() as d:
        key = os.path.join(d, "k.pem")
        sh("openssl", "genrsa", "-out", key, "1024")
        mod = sh("openssl", "rsa", "-in", key, "-noout", "-modulus").stdout.decode().strip().split("=", 1)[1]
        pub = base64.b64encode(mod.lower().zfill(192).encode()).decode()
        code, text = cam.req("POST", "/ISAPI/Security/challenge",
                             "<?xml version='1.0' encoding='UTF-8'?><PublicKey><key>%s</key></PublicKey>" % pub, auth=False)
        m = re.search(r"<key>([^<]+)</key>", text)
        if code != 200 or not m:
            raise Fail("a câmera não aceitou a troca de chaves da ativação (%s)" % code)
        enc = bytes.fromhex(base64.b64decode(m.group(1)).decode())
        rnd = sh("openssl", "pkeyutl", "-decrypt", "-inkey", key, "-pkeyopt", "rsa_padding_mode:pkcs1",
                 input=enc).stdout.decode(errors="replace")[-32:]
        if not re.fullmatch(r"[0-9a-fA-F]{32}", rnd):
            raise Fail("resposta da ativação ilegível (firmware diferente?)")
    pw = password.encode("ascii")
    pw += bytes(16 - len(pw))
    plain = rnd[:16].encode() + pw
    cipher = sh("openssl", "enc", "-aes-128-ecb", "-K", rnd.lower(), "-nopad", input=plain).stdout
    payload = base64.b64encode(cipher.hex().encode()).decode()
    code, text = cam.req("PUT", "/ISAPI/System/activate",
                         "<?xml version='1.0' encoding='UTF-8'?><ActivateInfo><password>%s</password></ActivateInfo>" % payload,
                         auth=False)
    if code != 200:
        s, sub = isapi_status(text)
        raise Fail("ativação recusada (%s %s %s)" % (code, s, sub))
    step("câmera ativada com a senha nova")


def opts(el):
    return [x.strip() for x in (el.attrib.get("opt") or "").split(",") if x.strip()] if el is not None else []


def hik_stream_caps(cam, ch):
    code, text = cam.req("GET", "/ISAPI/Streaming/channels/%s/capabilities" % ch)
    if code != 200:
        return None
    root = strip_ns(text)
    ws, hs = opts(child(root, "videoResolutionWidth")), opts(child(root, "videoResolutionHeight"))
    fr = [int(x) for x in opts(child(root, "maxFrameRate")) if x.isdigit()]
    res = set(zip(ws, hs))
    return {"has720": ("1280", "720") in res, "fps": fr, "codecs": opts(child(root, "videoCodecType"))}


def hik_video(cam):
    caps = {ch: hik_stream_caps(cam, ch) for ch in ("102", "101")}
    ch = "102" if caps.get("102") and caps["102"]["has720"] else "101"
    c = caps.get(ch)
    if not c:
        raise Fail("não consegui ler as opções de vídeo da câmera")
    if not c["has720"]:
        raise Fail("a câmera não oferece 1280×720 nem no stream principal")
    code, text = cam.req("GET", "/ISAPI/Streaming/channels/%s" % ch)
    if code != 200:
        raise Fail("não consegui ler o stream %s (%s)" % (ch, code))
    raw = text
    want_fps = TARGET["fps"] * 100
    fps = want_fps if not c["fps"] or want_fps in c["fps"] else min(c["fps"], key=lambda v: abs(v - want_fps))
    sets = {
        "videoCodecType": "H.264",
        "videoResolutionWidth": str(TARGET["width"]),
        "videoResolutionHeight": str(TARGET["height"]),
        "videoQualityControlType": "VBR",
        "vbrUpperCap": str(TARGET["kbps"]),
        "maxFrameRate": str(fps),
        "GovLength": str(int(round(fps / 100 * 2))),
    }
    for tag, val in sets.items():
        raw = re.sub(r"(<%s>)[^<]*(</%s>)" % (tag, tag), r"\g<1>%s\g<2>" % val, raw, count=1)
    # Smart Codec / H.264+ desligado (espaça os quadros-chave)
    raw = re.sub(r"(<SmartCodec>\s*<enabled>)true(</enabled>)", r"\1false\2", raw)
    code, text = cam.req("PUT", "/ISAPI/Streaming/channels/%s" % ch, raw)
    if code != 200:
        s, sub = isapi_status(text)
        raise Fail("câmera recusou o ajuste de vídeo (%s %s %s)" % (code, s, sub))
    step("vídeo: stream %s em 1280×720, %d fps, H.264, quadro-chave a cada 2 s, VBR %d kbps%s"
         % (ch, fps // 100, TARGET["kbps"], "" if ch == "102" else " (sub-stream não tem 720p: usei o principal)"))
    return "/Streaming/Channels/%s" % ch


def hik_set_ip(cam, new_ip, mask, gw):
    code, text = cam.req("GET", "/ISAPI/System/Network/interfaces/1/ipAddress")
    if code != 200:
        raise Fail("não consegui ler a rede da câmera (%s)" % code)
    raw = re.sub(r"(<addressingType>)[^<]*(</addressingType>)", r"\g<1>static\g<2>", text, count=1)
    raw = re.sub(r"(<IPAddress[^>]*>.*?<ipAddress>)[^<]*(</ipAddress>)", r"\g<1>%s\g<2>" % new_ip, raw, count=1, flags=re.S)
    raw = re.sub(r"(<subnetMask>)[^<]*(</subnetMask>)", r"\g<1>%s\g<2>" % mask, raw, count=1)
    raw = re.sub(r"(<DefaultGateway>\s*<ipAddress>)[^<]*(</ipAddress>)", r"\g<1>%s\g<2>" % gw, raw, count=1)
    code, text = cam.req("PUT", "/ISAPI/System/Network/interfaces/1/ipAddress", raw)
    s, sub = isapi_status(text)
    if code != 200:
        raise Fail("câmera recusou o IP novo (%s %s %s)" % (code, s, sub))
    if "reboot" in (s + sub).lower():
        cam.req("PUT", "/ISAPI/System/reboot", "")
        step("IP %s gravado; câmera reiniciando pra aplicar" % new_ip)
    else:
        step("IP %s gravado" % new_ip)


# ------------------------------------------------------------------ Intelbras / Dahua (CGI)


def dahua_set(cam, params):
    q = "&".join("%s=%s" % (k, urllib.parse.quote(str(v), safe="")) for k, v in params.items())
    code, text = cam.req("GET", "/cgi-bin/configManager.cgi?action=setConfig&" + q)
    return code == 200 and "OK" in text, text.strip()[:120]


def dahua_video(cam):
    for fmt, path in (("ExtraFormat", "/cam/realmonitor?channel=1&subtype=1"), ("MainFormat", "/cam/realmonitor?channel=1&subtype=0")):
        p = "Encode[0].%s[0].Video." % fmt
        ok, txt = dahua_set(cam, {
            p + "Compression": "H.264", p + "Width": TARGET["width"], p + "Height": TARGET["height"],
            p + "FPS": TARGET["fps"], p + "BitRateControl": "VBR", p + "BitRate": TARGET["kbps"],
            p + "GOP": TARGET["fps"] * 2,
        })
        if ok:
            dahua_set(cam, {"SmartEncode[0].Enable": "false"})  # nem toda câmera tem; ignora erro
            step("vídeo: %s em 1280×720, %d fps, H.264, quadro-chave a cada 2 s, VBR %d kbps"
                 % ("sub-stream" if fmt == "ExtraFormat" else "stream principal", TARGET["fps"], TARGET["kbps"]))
            return path
    raise Fail("câmera recusou o ajuste de vídeo (%s)" % txt)


def dahua_set_ip(cam, new_ip, mask, gw):
    ok, txt = dahua_set(cam, {"Network.eth0.IPAddress": new_ip, "Network.eth0.SubnetMask": mask,
                              "Network.eth0.DefaultGateway": gw, "Network.eth0.DhcpEnable": "false"})
    if not ok:
        raise Fail("câmera recusou o IP novo (%s)" % txt)
    step("IP %s gravado" % new_ip)


# ------------------------------------------------------------------ main


def main():
    a = json.loads(sys.stdin.read() or "{}")
    action = a.get("action", "configure")
    ip, mac = a["ip"], (a.get("mac") or "").lower()
    brand = (a.get("brand") or "").lower()
    brand = "hikvision" if brand in ("hikvision", "hilook", "ezviz") else "dahua" if brand in ("intelbras", "dahua") else brand
    iface = a.get("iface") or os.environ.get("LOOP_IFACE") or "eth0"
    user, password = a.get("user") or "admin", a.get("password") or ""
    new_ip = a.get("new_ip") or ""
    if brand not in ("hikvision", "dahua"):
        raise Fail("marca não suportada pra configurar pelo painel (só Hikvision/HiLook e Intelbras/Dahua)")
    for v in [ip] + ([new_ip] if new_ip else []):
        ipaddress.ip_address(v)
    out = {"ok": True, "ip": ip, "rtsp_path": None}
    with Reach(iface, ip):
        cam = Cam(ip, user, password)
        check_mac(ip, iface, mac)
        if brand == "hikvision" and not hik_activated(cam):
            hik_activate(cam, password)
            time.sleep(3)
            cam = Cam(ip, "admin", password)
        if action in ("configure", "video") and a.get("video", True):
            out["rtsp_path"] = hik_video(cam) if brand == "hikvision" else dahua_video(cam)
        if action == "configure" and new_ip and new_ip != ip:
            gw = a.get("gateway") or "192.168.10.1"
            mask = a.get("mask") or "255.255.255.0"
            (hik_set_ip if brand == "hikvision" else dahua_set_ip)(cam, new_ip, mask, gw)
    if action == "configure" and new_ip and new_ip != ip:
        if wait_for(new_ip, iface, mac):
            step("câmera respondendo em %s" % new_ip)
            out["ip"] = new_ip
        else:
            raise Fail("IP gravado, mas a câmera não respondeu em %s em 2 min — procure de novo daqui a pouco" % new_ip)
    return out


if __name__ == "__main__":
    try:
        res = main()
    except Fail as e:
        res = {"ok": False, "reason": str(e)}
    except Exception as e:  # noqa: BLE001
        res = {"ok": False, "reason": "erro inesperado: %s" % e}
    res["steps"] = steps
    print(json.dumps(res, ensure_ascii=False))
