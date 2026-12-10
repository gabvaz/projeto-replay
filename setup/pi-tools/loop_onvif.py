#!/usr/bin/env python3
"""
Loop Setup — pergunta à câmera (ONVIF) qual é a URL RTSP exata. Roda NA PI, sem root.

Funciona com qualquer marca compatível com ONVIF: não precisa adivinhar caminho.
Credenciais vêm por variável de ambiente (não aparecem no argv):

  ONVIF_HOST=192.168.0.20 ONVIF_USER=admin ONVIF_PASS_B64=... [ONVIF_PORT=80] [ONVIF_XADDR=http://...]
  python3 loop_onvif.py

Saída: JSON em stdout {ok, device, profiles[], recommended, error}.
"""
import base64
import datetime
import hashlib
import json
import os
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from urllib.parse import urlsplit, urlunsplit

TIMEOUT = 6
NS_DEVICE = "http://www.onvif.org/ver10/device/wsdl"
NS_MEDIA = "http://www.onvif.org/ver10/media/wsdl"
NS_SCHEMA = "http://www.onvif.org/ver10/schema"


class OnvifError(Exception):
    pass


def local_tag(el):
    return el.tag.rsplit("}", 1)[-1] if isinstance(el.tag, str) else ""


def first(root, name):
    for el in root.iter():
        if local_tag(el) == name:
            return el
    return None


def text_of(root, name):
    el = first(root, name)
    return (el.text or "").strip() if el is not None and el.text else ""


def utcnow():
    return datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)


def security_header(user, password, offset):
    if not user:
        return ""
    created = (utcnow() + offset).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    nonce = os.urandom(16)
    digest = base64.b64encode(hashlib.sha1(nonce + created.encode() + password.encode()).digest()).decode()
    return (
        '<s:Header><Security s:mustUnderstand="1" '
        'xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">'
        "<UsernameToken><Username>%s</Username>"
        '<Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">%s</Password>'
        '<Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">%s</Nonce>'
        '<Created xmlns="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">%s</Created>'
        "</UsernameToken></Security></s:Header>"
    ) % (xml_escape(user), digest, base64.b64encode(nonce).decode(), created)


def xml_escape(s):
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


class Client:
    def __init__(self, user, password):
        self.user = user
        self.password = password
        self.offset = datetime.timedelta(0)
        mgr = urllib.request.HTTPPasswordMgrWithDefaultRealm()
        self.mgr = mgr
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPDigestAuthHandler(mgr), urllib.request.HTTPBasicAuthHandler(mgr)
        )

    def call(self, url, body, auth=True):
        if self.user:
            self.mgr.add_password(None, url, self.user, self.password)
        header = security_header(self.user, self.password, self.offset) if auth else ""
        env = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">%s<s:Body>%s</s:Body></s:Envelope>'
        ) % (header, body)
        req = urllib.request.Request(
            url, data=env.encode(), headers={"Content-Type": "application/soap+xml; charset=utf-8"}
        )
        try:
            with self.opener.open(req, timeout=TIMEOUT) as r:
                raw = r.read()
        except urllib.error.HTTPError as e:
            raw = e.read() or b""
            if e.code in (401, 403) or b"NotAuthorized" in raw:
                raise OnvifError("not_authorized")
            if not raw:
                raise OnvifError("http_%d" % e.code)
        except Exception as e:  # noqa: BLE001
            raise OnvifError("unreachable: %s" % e)
        try:
            root = ET.fromstring(raw)
        except ET.ParseError:
            raise OnvifError("bad_xml")
        fault = first(root, "Fault")
        if fault is not None:
            txt = " ".join(t.strip() for t in fault.itertext() if t.strip())
            if "NotAuthorized" in txt or "Sender not Authorized" in txt or "not authorized" in txt.lower():
                raise OnvifError("not_authorized")
            raise OnvifError("fault: %s" % txt[:200])
        return root


def sync_clock(client, device_url):
    """Câmera com relógio errado recusa o digest: usa a hora DELA no Created."""
    try:
        root = client.call(device_url, '<GetSystemDateAndTime xmlns="%s"/>' % NS_DEVICE, auth=False)
        utc = first(root, "UTCDateTime")
        if utc is None:
            return
        d = first(utc, "Date")
        t = first(utc, "Time")
        cam = datetime.datetime(
            int(text_of(d, "Year")), int(text_of(d, "Month")), int(text_of(d, "Day")),
            int(text_of(t, "Hour")), int(text_of(t, "Minute")), int(text_of(t, "Second")),
        )
        client.offset = cam - utcnow()
    except Exception:  # noqa: BLE001
        pass


def fix_host(url, host):
    """Algumas câmeras devolvem o IP de fábrica/interno na URL: troca pelo IP que respondeu."""
    try:
        p = urlsplit(url)
        port = ":%d" % p.port if p.port else ""
        userinfo = p.netloc.rsplit("@", 1)[0] + "@" if "@" in p.netloc else ""
        return urlunsplit((p.scheme, "%s%s%s" % (userinfo, host, port), p.path, p.query, p.fragment))
    except ValueError:
        return url


def same_server(url, device_url):
    """Serviço de mídia mora no mesmo HTTP do device_service: usa esquema/host/porta que responderam."""
    try:
        p, d = urlsplit(url), urlsplit(device_url)
        return urlunsplit((d.scheme, d.netloc, p.path or "/", p.query, ""))
    except ValueError:
        return url


def media_url(client, device_url, host):
    try:
        root = client.call(
            device_url,
            '<GetCapabilities xmlns="%s"><Category>Media</Category></GetCapabilities>' % NS_DEVICE,
        )
        media = first(root, "Media")
        if media is not None:
            x = text_of(media, "XAddr")
            if x:
                return same_server(x, device_url)
    except OnvifError as e:
        if str(e) == "not_authorized":
            raise
    root = client.call(
        device_url,
        '<GetServices xmlns="%s"><IncludeCapability>false</IncludeCapability></GetServices>' % NS_DEVICE,
    )
    for svc in root.iter():
        if local_tag(svc) == "Service" and text_of(svc, "Namespace") == NS_MEDIA:
            return same_server(text_of(svc, "XAddr"), device_url)
    raise OnvifError("no_media_service")


def pick_recommended(profiles):
    """H.264 primeiro (a Pi re-encoda o clip); entre eles o menor com altura >= 480 (substream bom)."""
    if not profiles:
        return -1
    idx = list(range(len(profiles)))
    h264 = [i for i in idx if (profiles[i]["encoding"] or "").upper() in ("H264", "H.264")] or idx
    good = [i for i in h264 if (profiles[i]["height"] or 0) >= 480]
    if good:
        return min(good, key=lambda i: profiles[i]["height"])
    return max(h264, key=lambda i: profiles[i]["height"] or 0)


def main():
    host = os.environ.get("ONVIF_HOST", "").strip()
    if not re.match(r"^\d+\.\d+\.\d+\.\d+$", host):
        print(json.dumps({"ok": False, "error": "host_invalido"}))
        return 2
    port = int(os.environ.get("ONVIF_PORT", "80") or 80)
    user = os.environ.get("ONVIF_USER", "admin")
    password = base64.b64decode(os.environ.get("ONVIF_PASS_B64", "")).decode("utf-8", "replace")
    xaddr = os.environ.get("ONVIF_XADDR", "").strip()
    device_url = fix_host(xaddr, host) if xaddr else "http://%s:%d/onvif/device_service" % (host, port)

    client = Client(user, password)
    out = {"ok": False, "device_url": device_url, "device": {}, "profiles": [], "recommended": -1}
    try:
        sync_clock(client, device_url)
        try:
            root = client.call(device_url, '<GetDeviceInformation xmlns="%s"/>' % NS_DEVICE)
            out["device"] = {
                k.lower(): text_of(root, k) for k in ("Manufacturer", "Model", "FirmwareVersion", "SerialNumber")
            }
        except OnvifError as e:
            if str(e) == "not_authorized":
                raise
        murl = media_url(client, device_url, host)
        root = client.call(murl, '<GetProfiles xmlns="%s"/>' % NS_MEDIA)
        for prof in root.iter():
            if local_tag(prof) != "Profiles":
                continue
            token = prof.get("token", "")
            enc = first(prof, "VideoEncoderConfiguration")
            res = first(enc, "Resolution") if enc is not None else None
            item = {
                "token": token,
                "name": text_of(prof, "Name"),
                "encoding": text_of(enc, "Encoding") if enc is not None else "",
                "width": int(text_of(res, "Width") or 0) if res is not None else 0,
                "height": int(text_of(res, "Height") or 0) if res is not None else 0,
                "uri": "",
            }
            try:
                r = client.call(
                    murl,
                    (
                        '<GetStreamUri xmlns="%s"><StreamSetup>'
                        '<Stream xmlns="%s">RTP-Unicast</Stream>'
                        '<Transport xmlns="%s"><Protocol>RTSP</Protocol></Transport>'
                        "</StreamSetup><ProfileToken>%s</ProfileToken></GetStreamUri>"
                    ) % (NS_MEDIA, NS_SCHEMA, NS_SCHEMA, xml_escape(token)),
                )
                uri = text_of(r, "Uri")
                item["uri"] = fix_host(uri, host) if uri else ""
            except OnvifError as e:
                item["error"] = str(e)
            if item["uri"]:
                out["profiles"].append(item)
        out["recommended"] = pick_recommended(out["profiles"])
        out["ok"] = bool(out["profiles"])
        if not out["ok"]:
            out["error"] = "sem_perfis_rtsp"
    except OnvifError as e:
        out["error"] = str(e)
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
