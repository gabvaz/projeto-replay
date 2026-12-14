/**
 * Loop Setup — servidor local (notebook do instalador).
 * UI em setup/public · API em /api/*
 *
 *   npm run setup
 */
import { createServer } from "node:http";
import { existsSync, createReadStream, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { networkInterfaces } from "node:os";
import { Socket } from "node:net";
import { lookup } from "node:dns/promises";
import { spawn, spawnSync } from "node:child_process";
import { repoEdgeDir, remoteHome, scpTo, sshExec } from "./ssh.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, "public");
const PORT = Number(process.env.SETUP_PORT ?? 8799);
const API_BASE = (process.env.LOOP_API ?? "https://loopreplay.com.br").replace(/\/$/, "");

/** @type {{ cookie?: string, email?: string }} */
const session = {};

/** @type {Map<string, { child: import('node:child_process').ChildProcess, localPort: number, camIp: string, camPort: number }>} */
const tunnels = new Map();
let nextTunnelPort = 18080;

function parseNmapHosts(stdout) {
  const hosts = [];
  let cur = null;
  for (const line of String(stdout).split(/\r?\n/)) {
    const ip = line.match(/Nmap scan report for (?:.+?\()?(\d+\.\d+\.\d+\.\d+)\)?/);
    if (ip) {
      if (cur) hosts.push(cur);
      cur = { ip: ip[1], mac: "", vendor: "" };
      continue;
    }
    const mac = line.match(/MAC Address:\s*([0-9A-Fa-f:]+)\s*(?:\((.+)\))?/);
    if (mac && cur) {
      cur.mac = mac[1].toUpperCase();
      cur.vendor = (mac[2] || "").trim();
    }
  }
  if (cur) hosts.push(cur);
  return hosts;
}

function parseIpBr(stdout) {
  const ifaces = [];
  for (const line of String(stdout).split(/\r?\n/)) {
    const m = line.match(/^(\S+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const name = m[1];
    const state = m[2];
    const rest = m[3];
    const ipv4 = [...rest.matchAll(/\b(\d+\.\d+\.\d+\.\d+)\/(\d+)\b/g)].map((x) => `${x[1]}/${x[2]}`);
    ifaces.push({ name, state, ipv4 });
  }
  return ifaces;
}

const PI_TOOLS = path.join(__dirname, "pi-tools");
const TUNNEL_HINT =
  "Modo A (rede própria): IP estático 192.168.10.x · máscara 255.255.255.0 · gw 192.168.10.1. " +
  "Modo B (rede da arena): NÃO mude o IP de câmera da arena sem autorização — pode derrubar o gravador deles.";

/** Shell: aspas simples seguras pra qualquer valor. */
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Tira senha de URLs RTSP antes de mandar pra UI/log. */
const redact = (s) => String(s ?? "").replace(/(rtsps?:\/\/[^:/@\s]+):[^@\s]+@/gi, "$1:***@");

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const CIDR_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}\/([12]?\d|3[0-2])$/;
const IFACE_RE = /^[\w.-]{1,15}$/;

/** Coloca usuário/senha numa URL RTSP vinda do ONVIF (que vem sem credencial). */
function withCreds(uri, user, pass) {
  const m = String(uri).match(/^(rtsps?:\/\/)(?:[^@/]*@)?(.*)$/i);
  if (!m) return uri;
  return `${m[1]}${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${m[2]}`;
}

/**
 * Caminhos RTSP conhecidos (fallback quando a câmera não fala ONVIF).
 * {u}/{p} = usuário/senha crus (XMeye/Icsee põe na própria URL).
 */
const RTSP_PATHS = {
  hilook: ["/Streaming/Channels/102", "/Streaming/Channels/101"],
  intelbras: ["/cam/realmonitor?channel=1&subtype=1", "/cam/realmonitor?channel=1&subtype=0"],
  generico: [
    "/onvif1",
    "/onvif2",
    "/stream2",
    "/stream1",
    "/h264Preview_01_sub",
    "/h264Preview_01_main",
    "/live/ch00_1",
    "/live/ch00_0",
    "/12",
    "/11",
    "/user={u}&password={p}&channel=1&stream=1.sdp",
    "/h264",
    "/live",
    "/",
  ],
};

/**
 * Caminhos a testar. `channel` > 1 = câmera N de um gravador (DVR/NVR):
 * Hikvision/HiLook usa /Streaming/Channels/N02 (sub) e N01 (principal); Intelbras/Dahua, channel=N.
 */
function rtspCandidates(brand, channel = 1) {
  const n = Math.min(Math.max(Number(channel) || 1, 1), 64);
  const forChannel = (list) =>
    list.map((p) => p.replace(/\/Streaming\/Channels\/1(0[12])/, `/Streaming/Channels/${n}$1`).replace(/channel=1/g, `channel=${n}`));
  const order = brand === "hilook" ? ["hilook", "intelbras"] : brand === "intelbras" ? ["intelbras", "hilook"] : ["hilook", "intelbras"];
  const vendor = forChannel([...RTSP_PATHS[order[0]], ...RTSP_PATHS[order[1]]]);
  return n > 1 ? vendor : [...vendor, ...RTSP_PATHS.generico];
}

/** Copia um script de setup/pi-tools pra /tmp da Pi. */
async function pushPiTool(host, user, name) {
  const local = path.join(PI_TOOLS, name);
  if (!existsSync(local)) return { ok: false, stderr: `${name} ausente em setup/pi-tools` };
  return scpTo(host, user, local, `/tmp/${name}`, { timeoutMs: 60_000 });
}

/** Último JSON impresso pelo script (apt/nmap podem sujar o stdout antes). */
function lastJson(stdout) {
  const lines = String(stdout).trim().split(/\r?\n/).reverse();
  for (const l of lines) {
    if (l.trim().startsWith("{")) {
      try {
        return JSON.parse(l);
      } catch {
        /* continua */
      }
    }
  }
  return null;
}

async function onvifInfo(host, user, { ip, port = 80, xaddr = "", camUser = "admin", camPass = "" }) {
  const push = await pushPiTool(host, user, "loop_onvif.py");
  if (!push.ok) return { ok: false, error: "scp_failed", detail: push.stderr };
  const env = [
    `ONVIF_HOST=${sq(ip)}`,
    `ONVIF_PORT=${Number(port) || 80}`,
    `ONVIF_USER=${sq(camUser)}`,
    `ONVIF_PASS_B64=${Buffer.from(String(camPass), "utf8").toString("base64")}`,
    /^https?:\/\/[\w.:\-[\]/%?=&]+$/i.test(xaddr) ? `ONVIF_XADDR=${sq(xaddr)}` : "",
  ].filter(Boolean);
  const r = await sshExec(host, user, `${env.join(" ")} python3 /tmp/loop_onvif.py`, { timeoutMs: 60_000 });
  return lastJson(r.stdout) || { ok: false, error: "onvif_script_failed", detail: (r.stderr || r.stdout).slice(-1500) };
}

// ---- Acesso à Pi: Wi‑Fi (NetworkManager) e "achar a Pi" depois de trocar de rede ----

async function wifiTool(host, user, sudoPassword, args = [], env = {}) {
  const push = await pushPiTool(host, user, "loop_wifi.py");
  if (!push.ok) return { ok: false, error: "scp_failed", detail: push.stderr || push.stdout };
  const envStr = Object.entries(env)
    .map(([k, v]) => `${k}=${sq(v)}`)
    .join(" ");
  const cmd = `${envStr} python3 /tmp/loop_wifi.py ${args.map(sq).join(" ")}`.trim();
  const r = await sshExec(host, user, cmd, { sudoPassword, timeoutMs: 90_000 });
  return lastJson(r.stdout) || { ok: false, error: "wifi_tool_failed", detail: (r.stderr || r.stdout).slice(-1500) };
}

/** OUIs da Raspberry Pi Foundation / Raspberry Pi Trading. */
const PI_OUIS = ["B8:27:EB", "DC:A6:32", "E4:5F:01", "D8:3A:DD", "2C:CF:67", "28:CD:C1"];

function tcpOpen(ip, port, timeoutMs = 700) {
  return new Promise((resolve) => {
    const s = new Socket();
    const done = (ok) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
    s.connect(port, ip);
  });
}

/** IPs com MAC de Raspberry na tabela ARP do notebook (Windows/Linux/macOS). */
function arpPiCandidates() {
  const r = spawnSync("arp", ["-a"], { encoding: "utf8", windowsHide: true });
  const out = [];
  for (const m of String(r.stdout ?? "").matchAll(/(\d+\.\d+\.\d+\.\d+)\D+?([0-9a-f]{1,2}[-:][0-9a-f]{1,2}[-:][0-9a-f]{1,2})[-:]/gi)) {
    const oui = m[2]
      .split(/[-:]/)
      .map((x) => x.padStart(2, "0").toUpperCase())
      .join(":");
    if (PI_OUIS.includes(oui)) out.push(m[1]);
  }
  return out;
}

/** Hosts das redes IPv4 do notebook (faixa maior que /22 vira o /24 do notebook). */
function notebookSubnetHosts() {
  const own = new Set();
  const hosts = new Set();
  const toInt = (a) => a.split(".").reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
  const toIp = (n) => [24, 16, 8, 0].map((sh) => (n >>> sh) & 255).join(".");
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal || !a.cidr || a.address.startsWith("169.254.")) continue;
      own.add(a.address);
      let prefix = Number(a.cidr.split("/")[1]);
      if (!(prefix >= 22)) prefix = 24;
      if (prefix > 30) continue;
      const size = 2 ** (32 - prefix);
      const base = (toInt(a.address) & (~(size - 1) >>> 0)) >>> 0;
      for (let i = 1; i < size - 1; i++) hosts.add(toIp(base + i));
    }
  }
  for (const ip of own) hosts.delete(ip);
  return [...hosts];
}

/**
 * Acha a Pi na rede em que o NOTEBOOK está: último IP → <hostname>.local → MAC de Raspberry no ARP →
 * varredura da porta 22. Só aceita quem responde à SUA chave SSH (e, se souber, com o mesmo hostname).
 */
async function findPi({ user, hostname, lastHost, tailscaleHost }) {
  const tried = [];
  const seen = new Set();
  const closed = new Set();
  /** Sinais de que a Pi ESTÁ na rede (respondeu pelo nome ou pelo MAC) mas a porta 22 não abre. */
  const alive = [];
  const check = async (host, via) => {
    if (!host) return null;
    if (seen.has(host)) {
      if (closed.has(host) && via !== "último IP") alive.push({ host, via });
      return null;
    }
    seen.add(host);
    if (!(await tcpOpen(host, 22, 2500))) {
      closed.add(host);
      if (via !== "último IP" && via !== "Tailscale") alive.push({ host, via });
      tried.push({ host, via, result: "porta 22 fechada" });
      return null;
    }
    const r = await sshExec(host, user, "hostname");
    const h = (r.stdout || "").trim().split(/\r?\n/)[0] || "";
    if (!r.ok) {
      tried.push({ host, via, result: "SSH recusou a chave" });
      return null;
    }
    if (hostname && h !== hostname) {
      tried.push({ host, via, result: `outra máquina (${h})` });
      return null;
    }
    tried.push({ host, via, result: `ok (${h})` });
    return { host, hostname: h, via };
  };

  let hit = await check(lastHost, "último IP");
  if (hit) return { ok: true, ...hit, tried };
  // Tailscale: funciona em qualquer rede, se o notebook também estiver no Tailscale
  if (tailscaleHost && tailscaleHost !== lastHost) {
    hit = await check(tailscaleHost, "Tailscale");
    if (hit) return { ok: true, ...hit, tried };
  }
  if (hostname) {
    try {
      const { address } = await lookup(`${hostname}.local`, { family: 4 });
      hit = await check(address, `${hostname}.local`);
      if (hit) return { ok: true, ...hit, tried };
    } catch {
      tried.push({ host: `${hostname}.local`, via: "mDNS", result: "não resolveu" });
    }
  }
  for (const ip of arpPiCandidates()) {
    hit = await check(ip, "MAC Raspberry (ARP)");
    if (hit) return { ok: true, ...hit, tried };
  }
  const hosts = notebookSubnetHosts().filter((h) => !seen.has(h));
  const open = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(128, hosts.length) }, async () => {
      while (next < hosts.length) {
        const ip = hosts[next++];
        if (await tcpOpen(ip, 22)) open.push(ip);
      }
    }),
  );
  for (const ip of open.slice(0, 20)) {
    hit = await check(ip, "varredura porta 22");
    if (hit) return { ok: true, ...hit, tried };
  }
  if (alive.length) {
    const ip = alive[0].host;
    return {
      ok: false,
      error: "pi_sem_ssh",
      host: ip,
      hint: `A Pi está na rede (${ip}, achada por ${alive[0].via}), mas não aceita conexão. Causa mais comum: o cabo da Pi ligado no switch com IP na MESMA faixa do Wi‑Fi — ela responde pelo cabo e a resposta se perde. Tire o cabo da Pi do switch e tente de novo; depois, no passo 7, “Configurar eth0 192.168.10.1”.`,
      scanned: hosts.length,
      ssh_hosts: open.length,
      tried,
    };
  }
  return { ok: false, error: "pi_nao_encontrada", scanned: hosts.length, ssh_hosts: open.length, tried };
}

/** Porta das câmeras = a porta de rede DA PI (eth0/end0); adaptador USB (eth1/enx…) é internet por cabo. */
function findEthName(ifaces) {
  const own = ifaces.find((i) => /^(eth0|end0)$/i.test(i.name));
  if (own) return own.name;
  const prefer = ifaces.find((i) => /^(eth|end|enx)/i.test(i.name) && i.state === "UP");
  if (prefer) return prefer.name;
  const any = ifaces.find((i) => /^(eth|en)/i.test(i.name) && !/^lo$/i.test(i.name));
  return any?.name || "eth0";
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  return JSON.parse(raw);
}

function send(res, status, data, headers = {}) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  res.writeHead(status, {
    "content-type": typeof data === "string" ? "text/plain; charset=utf-8" : "application/json",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(body);
}

async function adminFetch(pathname, { method = "GET", body } = {}) {
  if (!session.cookie) throw Object.assign(new Error("not_logged_in"), { status: 401 });
  const res = await fetch(`${API_BASE}/admin${pathname}`, {
    method,
    headers: {
      cookie: session.cookie,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(data.error || `http_${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/**
 * Grava um arquivo de root na Pi sem passar por /tmp (o conteúdo vai em base64 dentro
 * do script sudo). Usado pro edge.env (token) e cameras.json (senhas RTSP).
 */
async function writeRootFile(host, user, sudoPassword, { dest, content, mode = "640", group = "replay", after = "" }) {
  const b64 = Buffer.from(String(content), "utf8").toString("base64");
  const dir = path.posix.dirname(dest);
  const script = [
    "set -e",
    `install -d -o root -g ${group} -m 750 ${JSON.stringify(dir)}`,
    `TMP=$(mktemp ${JSON.stringify(`${dir}/.loop-XXXXXX`)})`,
    `echo ${b64} | base64 -d > "$TMP"`,
    `chown root:${group} "$TMP" && chmod ${mode} "$TMP"`,
    `mv -f "$TMP" ${JSON.stringify(dest)}`,
    after,
  ].filter(Boolean).join("\n");
  return sshExec(host, user, script, { sudoPassword });
}

/** Lê edge.env (sem devolver o token) + cameras.json da Pi. */
async function readPiConfig(host, user, sudoPassword) {
  const py = [
    "python3 - <<'PY'",
    "import json",
    "env = {}",
    "try:",
    "    for l in open('/etc/replay/edge.env', encoding='utf-8'):",
    "        l = l.strip()",
    "        if '=' in l and not l.startswith('#'):",
    "            k, v = l.split('=', 1); env[k.strip()] = v.strip()",
    "except FileNotFoundError:",
    "    pass",
    "cams = None",
    "try:",
    "    cams = json.load(open('/etc/replay/cameras.json', encoding='utf-8'))",
    "except Exception:",
    "    cams = None",
    "print('LOOPCFG' + json.dumps({",
    "    'has_env': bool(env), 'has_token': bool(env.get('EDGE_TOKEN')),",
    "    'device_id': env.get('DEVICE_ID', ''), 'device_venue_id': env.get('DEVICE_VENUE_ID', ''),",
    "    'court_key': env.get('COURT_KEY', ''), 'cameras': cams}))",
    "PY",
  ].join("\n");
  const r = await sshExec(host, user, py, { sudoPassword, timeoutMs: 30_000 });
  const line = String(r.stdout || "").split(/\r?\n/).find((l) => l.startsWith("LOOPCFG"));
  if (!r.ok || !line) return { ok: false, detail: (r.stderr || r.stdout || "").slice(-1500) };
  return { ok: true, ...JSON.parse(line.slice("LOOPCFG".length)) };
}

const DEFAULT_EDGE_ENV = [
  "API_BASE=https://loopreplay.com.br",
  "COURT_KEY=",
  "EDGE_TOKEN=",
  "RTSP_URL=",
  "RTSP_TRANSPORT=tcp",
  "CAMERA_ROTATION=0",
  "OUTPUT_FORMAT=story",
  "PRE_ROLL_SEC=20",
  "POST_ROLL_SEC=3",
  "SEGMENT_SEC=2",
  "COOLDOWN_SEC=5",
  "HEARTBEAT_SEC=60",
  "BUTTON_SERIAL=/dev/replay-button",
  "OUTBOX_DIR=/var/lib/replay/outbox",
  "OUTBOX_MAX_MB=1000",
  "CAMERAS_JSON=/etc/replay/cameras.json",
].join("\n");

/** Troca/insere KEY=valor mantendo o resto do edge.env (ajustes manuais ficam). */
export function mergeEnv(text, updates) {
  const lines = String(text || DEFAULT_EDGE_ENV).replace(/\r/g, "").split("\n");
  const seen = new Set();
  const out = lines.map((l) => {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && Object.prototype.hasOwnProperty.call(updates, m[1])) {
      seen.add(m[1]);
      return `${m[1]}=${updates[m[1]]}`;
    }
    return l;
  });
  while (out.length && out[out.length - 1] === "") out.pop();
  for (const [k, v] of Object.entries(updates)) if (!seen.has(k)) out.push(`${k}=${v}`);
  return `${out.join("\n")}\n`;
}

/** Host vai pro `ssh user@host`: nada de "-opção" nem espaço. */
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,252}$/;

function piOpts(body) {
  const host = String(body.host ?? "").trim();
  const user = String(body.user ?? "pi").trim() || "pi";
  return {
    host: HOST_RE.test(host) ? host : "",
    user: /^[a-z_][a-z0-9_-]{0,31}$/i.test(user) ? user : "pi",
    sudoPassword: body.sudo_password ?? body.password ?? "",
  };
}

/**
 * O wizard roda SSH na Pi com a sua chave: só aceita pedidos da própria página.
 * Bloqueia outro site aberto no navegador (CSRF) — POST com JSON força preflight e
 * conferimos a origem.
 */
function localRequestOk(req) {
  if (req.method === "GET") return true;
  const origin = req.headers.origin;
  if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return false;
  const ct = String(req.headers["content-type"] || "");
  return ct === "" || ct.startsWith("application/json");
}

async function handleApi(req, res, url) {
  if (!localRequestOk(req)) return send(res, 403, { ok: false, error: "origem_nao_permitida" });
  try {
    if (req.method === "GET" && url.pathname === "/api/session") {
      return send(res, 200, { ok: true, logged_in: Boolean(session.cookie), email: session.email ?? null, api: API_BASE });
    }

    if (req.method === "POST" && url.pathname === "/api/login") {
      const body = await readJson(req);
      const loginRes = await fetch(`${API_BASE}/admin/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: body.email, password: body.password }),
      });
      const data = await loginRes.json().catch(() => ({}));
      if (!loginRes.ok) return send(res, loginRes.status, { ok: false, error: data.error || "login_failed" });
      let pairs = [];
      if (typeof loginRes.headers.getSetCookie === "function") {
        pairs = loginRes.headers.getSetCookie().map((c) => c.split(";")[0].trim()).filter(Boolean);
      }
      if (!pairs.length) {
        const sc = loginRes.headers.get("set-cookie");
        if (sc) pairs = [sc.split(";")[0].trim()];
      }
      if (!pairs.length) return send(res, 500, { ok: false, error: "no_session_cookie" });
      session.cookie = pairs.join("; ");
      session.email = body.email;
      return send(res, 200, { ok: true, email: session.email });
    }

    if (req.method === "POST" && url.pathname === "/api/logout") {
      session.cookie = undefined;
      session.email = undefined;
      return send(res, 200, { ok: true });
    }

    if (req.method === "GET" && url.pathname === "/api/venues") {
      const data = await adminFetch("/venues");
      return send(res, 200, data);
    }

    if (req.method === "POST" && url.pathname === "/api/venues") {
      const body = await readJson(req);
      const data = await adminFetch("/venues", { method: "POST", body });
      return send(res, 201, data);
    }

    if (req.method === "GET" && url.pathname.startsWith("/api/venues/") && url.pathname.endsWith("/detail")) {
      const id = url.pathname.split("/")[3];
      const data = await adminFetch(`/venues/${id}`);
      return send(res, 200, data);
    }

    if (req.method === "POST" && url.pathname.match(/^\/api\/venues\/[^/]+\/courts$/)) {
      const id = url.pathname.split("/")[3];
      const body = await readJson(req);
      const data = await adminFetch(`/venues/${id}/courts`, { method: "POST", body });
      return send(res, 201, data);
    }

    if (req.method === "POST" && url.pathname === "/api/ssh/test") {
      const { host, user, sudoPassword } = piOpts(await readJson(req));
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!sudoPassword) {
        return send(res, 400, { ok: false, error: "sudo_password_required", detail: "Preencha a senha do usuário do Pi (a do Imager)." });
      }
      const r = await sshExec(host, user, "hostname; uptime; ip -4 -br addr show tailscale0 2>/dev/null || true");
      if (!r.ok) return send(res, 400, { ok: false, error: "ssh_failed", detail: r.stderr || r.stdout });
      const tailscale_ip = (String(r.stdout).match(/tailscale0\s+\S+\s+(100\.\d+\.\d+\.\d+)/) || [])[1] || "";
      const s = await sshExec(host, user, "whoami", { sudoPassword });
      const sudo_ok = s.ok && /\broot\b/.test(s.stdout);
      if (!sudo_ok) {
        return send(res, 400, {
          ok: false,
          error: "sudo_failed",
          detail: (s.stderr || s.stdout || "senha sudo incorreta").slice(-2000),
        });
      }
      return send(res, 200, { ok: true, stdout: r.stdout.trim(), sudo_ok: true, tailscale_ip });
    }

    if (req.method === "POST" && url.pathname === "/api/bootstrap") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const hostname = String(body.hostname ?? "loop-arcoplay").trim();
      // só uma fase do install.sh (ex.: "remote" numa Pi já instalada)
      const phase = ["remote", "udev", "service", "watchdog"].includes(String(body.phase)) ? String(body.phase) : "";
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!sudoPassword) {
        return send(res, 400, { ok: false, error: "sudo_password_required", detail: "Volte no passo 3 e preencha a senha sudo." });
      }
      const edge = repoEdgeDir();
      if (!existsSync(edge)) return send(res, 500, { ok: false, error: "edge_dir_missing" });

      const home = await remoteHome(host, user);
      if (!home.ok) return send(res, 500, { ok: false, error: "home_failed", detail: home.detail });
      const remoteEdge = `${home.home}/edge`;

      // scp -r numa pasta que JÁ existe copia pra dentro dela (~/edge/edge) e o install.sh
      // rodava a cópia velha. Copia pra uma pasta nova e troca.
      const staging = `${remoteEdge}.new`;
      await sshExec(host, user, `rm -rf ${JSON.stringify(staging)}`);
      const scp = await scpTo(host, user, edge, staging);
      if (scp.ok) {
        const swap = await sshExec(host, user, `rm -rf ${JSON.stringify(remoteEdge)} && mv ${JSON.stringify(staging)} ${JSON.stringify(remoteEdge)}`);
        if (!swap.ok) return send(res, 500, { ok: false, error: "swap_failed", detail: swap.stderr || swap.stdout });
      }
      if (!scp.ok) return send(res, 500, { ok: false, error: "scp_failed", detail: scp.stderr || scp.stdout });

      // Instala tudo menos watchdog reexec agressivo (já adiado no script).
      // Path absoluto: sob sudo, ~ vira /root e quebra.
      const install = await sshExec(
        host,
        user,
        `bash ${sq(`${remoteEdge}/pi/install.sh`)} --hostname ${sq(hostname)}${phase ? ` --only ${phase}` : ""}`,
        { sudoPassword, timeoutMs: 600_000 },
      );
      if (!install.ok) {
        return send(res, 500, {
          ok: false,
          error: "install_failed",
          detail: (install.stderr || install.stdout).slice(-4000),
        });
      }
      return send(res, 200, { ok: true, log: install.stdout.slice(-4000) });
    }

    if (req.method === "POST" && url.pathname === "/api/pi/config") {
      const { host, user, sudoPassword } = piOpts(await readJson(req));
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!sudoPassword) return send(res, 400, { ok: false, error: "sudo_password_required" });
      const r = await readPiConfig(host, user, sudoPassword);
      if (!r.ok) return send(res, 500, { ok: false, error: "config_read_failed", detail: r.detail });
      return send(res, 200, r);
    }

    if (req.method === "GET" && url.pathname === "/api/devices") {
      const data = await adminFetch("/devices");
      return send(res, 200, data);
    }

    if (req.method === "POST" && url.pathname === "/api/device") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const venueId = body.venue_id;
      const name = String(body.name ?? "Pi").trim();
      if (!venueId || !host) return send(res, 400, { ok: false, error: "venue_and_host_required" });
      if (!sudoPassword) return send(res, 400, { ok: false, error: "sudo_password_required" });

      // edge.env atual (com token) só pra mesclar; não sai daqui.
      const cur = await sshExec(host, user, "cat /etc/replay/edge.env 2>/dev/null || true", { sudoPassword });
      if (!cur.ok) return send(res, 500, { ok: false, error: "env_read_failed", detail: cur.stderr || cur.stdout });

      const created = await adminFetch("/devices", {
        method: "POST",
        body: { venue_id: venueId, name, kind: "pi" },
      });
      const token = created.token;
      if (!token) return send(res, 500, { ok: false, error: "no_token_returned" });

      const updates = { EDGE_TOKEN: token, DEVICE_ID: created.id, DEVICE_VENUE_ID: venueId };
      const courtKey = String(body.court_key ?? "").trim();
      if (courtKey) updates.COURT_KEY = courtKey;
      const envText = mergeEnv(cur.stdout.trim() ? cur.stdout : "", updates);

      const apply = await writeRootFile(host, user, sudoPassword, {
        dest: "/etc/replay/edge.env",
        content: envText,
        after: "rm -f /tmp/edge.env; systemctl restart replay-agent || true",
      });
      if (!apply.ok) {
        return send(res, 500, {
          ok: false,
          error: "apply_env_failed",
          detail: redact(apply.stderr || apply.stdout),
          orphan_device_id: created.id,
        });
      }

      // Só revoga o antigo depois que o token novo está gravado na Pi.
      let revoked = null;
      const revokeId = String(body.revoke_device_id ?? "").trim();
      if (revokeId && revokeId !== created.id) {
        try {
          await adminFetch(`/devices/${encodeURIComponent(revokeId)}/revoke`, { method: "POST" });
          revoked = { id: revokeId, ok: true };
        } catch (e) {
          revoked = { id: revokeId, ok: false, error: String(e.message || e) };
        }
      }

      return send(res, 200, {
        ok: true,
        device_id: created.id,
        name: created.name,
        token_set: true,
        revoked,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/pi/health") {
      const { host, user } = piOpts(await readJson(req));
      const r = await sshExec(host, user, "curl -sS --max-time 5 http://127.0.0.1:8788/health || echo FAIL");
      if (!r.ok || r.stdout.includes("FAIL")) {
        return send(res, 400, { ok: false, error: "health_failed", detail: r.stderr || r.stdout });
      }
      try {
        return send(res, 200, { ok: true, health: JSON.parse(r.stdout) });
      } catch {
        return send(res, 400, { ok: false, error: "bad_health_json", detail: r.stdout });
      }
    }

    if (req.method === "POST" && url.pathname === "/api/rtsp/test") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const rtsp = String(body.rtsp ?? "").trim();
      if (!rtsp) return send(res, 400, { ok: false, error: "rtsp_required" });
      const safe = rtsp.replace(/'/g, `'\\''`);
      const r = await sshExec(
        host,
        user,
        `ffprobe -v error -rtsp_transport tcp -timeout 5000000 -show_entries stream=codec_type -of csv=p=0 '${safe}' 2>&1 | head -20`,
        { sudoPassword, timeoutMs: 60_000 },
      );
      const ok = r.ok && /video/i.test(r.stdout);
      return send(res, ok ? 200 : 400, { ok, detail: redact((r.stdout || r.stderr).slice(0, 2000)) });
    }

    if (req.method === "POST" && url.pathname === "/api/cameras") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const config = {
        cameras: Array.isArray(body.cameras) ? body.cameras : [],
        buttons: Array.isArray(body.buttons) ? body.buttons : [],
      };
      const apply = await writeRootFile(host, user, sudoPassword, {
        dest: "/etc/replay/cameras.json",
        content: `${JSON.stringify(config, null, 2)}\n`,
        after: "rm -f /tmp/cameras.json; systemctl restart replay-agent",
      });
      if (!apply.ok) return send(res, 500, { ok: false, error: "apply_failed", detail: redact(apply.stderr || apply.stdout) });
      return send(res, 200, { ok: true, config });
    }

    if (req.method === "POST" && url.pathname === "/api/rf/recent") {
      const { host, user } = piOpts(await readJson(req));
      const r = await sshExec(host, user, "curl -sS --max-time 5 http://127.0.0.1:8788/local/rf/recent");
      if (!r.ok) return send(res, 400, { ok: false, error: "rf_failed", detail: r.stderr || r.stdout });
      try {
        return send(res, 200, JSON.parse(r.stdout));
      } catch {
        return send(res, 400, { ok: false, error: "bad_json", detail: r.stdout });
      }
    }

    if (req.method === "POST" && url.pathname === "/api/replay/test") {
      const body = await readJson(req);
      const { host, user } = piOpts(body);
      const court = String(body.court_key ?? "").trim();
      const q = court ? `?court=${encodeURIComponent(court)}` : "";
      const r = await sshExec(
        host,
        user,
        `curl -sS --max-time 120 -X POST 'http://127.0.0.1:8788/local/replay${q}'`,
        { timeoutMs: 180_000 },
      );
      if (!r.ok) return send(res, 400, { ok: false, error: "replay_failed", detail: r.stderr || r.stdout });
      try {
        return send(res, 200, JSON.parse(r.stdout));
      } catch {
        return send(res, 400, { ok: false, error: "bad_json", detail: r.stdout });
      }
    }

    if (req.method === "POST" && url.pathname === "/api/tailscale") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const authkey = String(body.authkey ?? "").trim();
      const hostname = String(body.hostname ?? "loop-arcoplay").trim();
      if (!authkey) return send(res, 400, { ok: false, error: "authkey_required" });
      // Inline: DEBIAN_FRONTEND=noninteractive (SSH sem TTY). dpkg --configure -a recupera apt quebrado.
      const script = [
        "set -euo pipefail",
        "export DEBIAN_FRONTEND=noninteractive",
        "export NEEDRESTART_MODE=a",
        "dpkg --configure -a || true",
        "apt-get -y -f install || true",
        "if ! command -v tailscale >/dev/null; then",
        "  curl -fsSL https://tailscale.com/install.sh | sh",
        "fi",
        `hostnamectl set-hostname ${sq(hostname)} || true`,
        // --accept-dns=false: o DNS do Tailscale (100.100.100.100) derruba a internet da Pi quando o Tailscale cai (14/12)
        `tailscale up --ssh --accept-dns=false --hostname ${sq(hostname)} --authkey ${sq(authkey)}`,
        "tailscale status || true",
      ].join("\n");
      const r = await sshExec(host, user, script, { sudoPassword, timeoutMs: 180_000 });
      return send(res, r.ok ? 200 : 500, {
        ok: r.ok,
        detail: (r.stdout || r.stderr).slice(-3000),
      });
    }

    if (req.method === "POST" && url.pathname === "/api/net/status") {
      const { host, user } = piOpts(await readJson(req));
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      const r = await sshExec(host, user, "ip -br a");
      if (!r.ok) return send(res, 400, { ok: false, error: "ip_failed", detail: r.stderr || r.stdout });
      const ifaces = parseIpBr(r.stdout);
      const eth = findEthName(ifaces);
      const ethIface = ifaces.find((i) => i.name === eth);
      const wlan = ifaces.find((i) => /^wlan/i.test(i.name));
      return send(res, 200, {
        ok: true,
        eth,
        eth_up: ethIface?.state === "UP",
        eth_ipv4: ethIface?.ipv4 || [],
        wlan_ipv4: wlan?.ipv4 || [],
        // adaptador USB‑Ethernet no roteador do local = internet por cabo
        wired_extra: ifaces.filter((i) => i.name !== eth && /^(eth|end|enx)/i.test(i.name)).map((i) => ({ name: i.name, state: i.state, ipv4: i.ipv4 })),
        ifaces,
        raw: r.stdout.trim(),
      });
    }

    if (req.method === "POST" && url.pathname === "/api/net/cams-ip") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const address = String(body.address ?? "192.168.10.1/24").trim();
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!sudoPassword) return send(res, 400, { ok: false, error: "sudo_password_required" });
      const st = await sshExec(host, user, "ip -br a");
      const ifaces = parseIpBr(st.stdout || "");
      const eth = findEthName(ifaces);
      const script = [
        "set -euo pipefail",
        `IF=${JSON.stringify(eth)}`,
        "nmcli con delete cams 2>/dev/null || true",
        "nmcli con delete loop-eth 2>/dev/null || true",
        `nmcli con add type ethernet ifname "$IF" con-name cams ipv4.method manual ipv4.addresses ${sq(address)} ipv4.never-default yes connection.autoconnect yes`,
        // sem cabo o "up" falha, mas o perfil fica salvo e sobe sozinho quando o cabo tiver sinal
        'nmcli con up cams >/dev/null 2>&1 || echo "AVISO: cabo sem sinal — configuração salva, ativa quando o cabo voltar"',
        "ip -br a",
      ].join("\n");
      const r = await sshExec(host, user, script, { sudoPassword, timeoutMs: 60_000 });
      if (!r.ok) return send(res, 500, { ok: false, error: "cams_ip_failed", detail: (r.stderr || r.stdout).slice(-3000) });
      return send(res, 200, { ok: true, eth, address, detail: r.stdout.slice(-2000) });
    }

    if (req.method === "POST" && url.pathname === "/api/net/scan") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const cidr = String(body.cidr ?? "192.168.10.0/24").trim();
      const prepAddr = String(body.prep_address ?? "").trim(); // ex. 192.168.1.50/24 pra factory
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!sudoPassword) return send(res, 400, { ok: false, error: "sudo_password_required" });
      const st = await sshExec(host, user, "ip -br a");
      const ifaces = parseIpBr(st.stdout || "");
      const eth = findEthName(ifaces);
      const lines = [
        "set -euo pipefail",
        `IF=${JSON.stringify(eth)}`,
        "command -v nmap >/dev/null || apt-get install -y -qq nmap",
      ];
      if (prepAddr) {
        lines.push(
          "nmcli con delete cams 2>/dev/null || true",
        "nmcli con delete loop-eth 2>/dev/null || true",
          `nmcli con add type ethernet ifname "$IF" con-name cams ipv4.method manual ipv4.addresses ${sq(prepAddr)} ipv4.never-default yes connection.autoconnect yes`,
          "nmcli con up cams",
          "sleep 1",
        );
      }
      if (!/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(cidr)) return send(res, 400, { ok: false, error: "cidr_invalido" });
      lines.push(`nmap -sn ${sq(cidr)}`, "ip -br a");
      const r = await sshExec(host, user, lines.join("\n"), { sudoPassword, timeoutMs: 120_000 });
      if (!r.ok) return send(res, 500, { ok: false, error: "scan_failed", detail: (r.stderr || r.stdout).slice(-3000) });
      const selfIps = new Set();
      for (const iface of parseIpBr(r.stdout)) {
        for (const cid of iface.ipv4) selfIps.add(cid.split("/")[0]);
      }
      const hosts = parseNmapHosts(r.stdout).filter((h) => !selfIps.has(h.ip));
      return send(res, 200, { ok: true, cidr, eth, hosts, detail: r.stdout.slice(-2500) });
    }

    // Modo B (rede da arena): acha câmera de qualquer marca na rede onde a Pi está,
    // inclusive com IP fixo de outra faixa. Não mexe em nada na rede nem nas câmeras.
    if (req.method === "POST" && url.pathname === "/api/net/discover") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const listen = Math.min(Math.max(Number(body.listen_sec) || 20, 5), 120);
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!sudoPassword) return send(res, 400, { ok: false, error: "sudo_password_required" });
      const push = await pushPiTool(host, user, "loop_discover.py");
      if (!push.ok) return send(res, 500, { ok: false, error: "scp_failed", detail: push.stderr || push.stdout });
      const script = [
        "export DEBIAN_FRONTEND=noninteractive",
        "command -v nmap >/dev/null || apt-get install -y -qq nmap >/dev/null 2>&1 || { apt-get update -qq >/dev/null 2>&1 && apt-get install -y -qq nmap >/dev/null 2>&1; } || true",
        `python3 /tmp/loop_discover.py --listen ${listen}`,
      ].join("\n");
      const r = await sshExec(host, user, script, { sudoPassword, timeoutMs: (listen + 240) * 1000 });
      const data = lastJson(r.stdout);
      if (!data) {
        return send(res, 500, { ok: false, error: "discover_failed", detail: (r.stderr || r.stdout).slice(-3000) });
      }
      return send(res, 200, data);
    }

    // IP extra na interface da Pi pra alcançar câmera de outra faixa SEM mudar a câmera.
    // persist=true grava na conexão do NetworkManager (sobrevive a reboot).
    if (req.method === "POST" && url.pathname === "/api/net/alias") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const action = body.action === "remove" ? "remove" : "add";
      const address = String(body.address ?? "").trim();
      const iface = String(body.iface ?? "").trim();
      const persist = Boolean(body.persist);
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!sudoPassword) return send(res, 400, { ok: false, error: "sudo_password_required" });
      if (!CIDR_RE.test(address)) return send(res, 400, { ok: false, error: "address_invalido", detail: "ex.: 192.168.1.250/24" });
      if (!IFACE_RE.test(iface)) return send(res, 400, { ok: false, error: "iface_invalida" });
      const lines = [`IF=${sq(iface)}`, `ADDR=${sq(address)}`];
      if (action === "add") {
        lines.push(
          'if ip -o -4 addr show dev "$IF" | grep -q " $ADDR "; then echo "@@JA_EXISTE"; else ip addr add "$ADDR" dev "$IF"; echo "@@ADICIONADO"; fi',
        );
        if (persist) {
          lines.push(
            'if command -v nmcli >/dev/null; then CON=$(nmcli -g GENERAL.CONNECTION device show "$IF" | head -1); if [ -n "$CON" ]; then nmcli con mod "$CON" +ipv4.addresses "$ADDR" && echo "@@PERSISTIDO $CON"; else echo "@@SEM_CONEXAO_NM"; fi; else echo "@@SEM_NMCLI"; fi',
          );
        }
      } else {
        lines.push(
          'ip addr del "$ADDR" dev "$IF" 2>/dev/null && echo "@@REMOVIDO" || echo "@@NAO_ESTAVA"',
          'if command -v nmcli >/dev/null; then CON=$(nmcli -g GENERAL.CONNECTION device show "$IF" | head -1); [ -n "$CON" ] && nmcli con mod "$CON" -ipv4.addresses "$ADDR" 2>/dev/null && echo "@@DESPERSISTIDO" || true; fi',
        );
      }
      lines.push('ip -br a show dev "$IF"');
      const r = await sshExec(host, user, lines.join("\n"), { sudoPassword, timeoutMs: 30_000 });
      if (!r.ok) return send(res, 500, { ok: false, error: "alias_failed", detail: (r.stderr || r.stdout).slice(-2000) });
      const persisted = /@@PERSISTIDO/.test(r.stdout);
      return send(res, 200, {
        ok: true,
        action,
        address,
        iface,
        persisted,
        warning: persist && !persisted ? "IP extra ativo só até reiniciar a Pi (sem NetworkManager nessa interface)" : "",
        detail: r.stdout.slice(-1500),
      });
    }

    if (req.method === "POST" && url.pathname === "/api/onvif/info") {
      const body = await readJson(req);
      const { host, user } = piOpts(body);
      const ip = String(body.ip ?? "").trim();
      if (!host || !IPV4_RE.test(ip)) return send(res, 400, { ok: false, error: "host_and_ip_required" });
      const info = await onvifInfo(host, user, {
        ip,
        port: body.port,
        xaddr: String(body.onvif_xaddr ?? ""),
        camUser: String(body.cam_user ?? "admin") || "admin",
        camPass: String(body.cam_password ?? ""),
      });
      for (const p of info.profiles || []) p.uri = redact(p.uri);
      return send(res, info.ok ? 200 : 400, info);
    }

    // ---- Wi‑Fi da Pi ----
    if (req.method === "POST" && url.pathname.startsWith("/api/wifi/")) {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!sudoPassword) return send(res, 400, { ok: false, error: "sudo_password_required" });
      const action = url.pathname.slice("/api/wifi/".length);
      let r;
      if (action === "status") r = await wifiTool(host, user, sudoPassword, ["status"]);
      else if (action === "scan") r = await wifiTool(host, user, sudoPassword, ["scan"]);
      else if (action === "save") {
        const ssid = String(body.ssid ?? "");
        if (!ssid.trim()) return send(res, 400, { ok: false, error: "ssid_required" });
        r = await wifiTool(host, user, sudoPassword, ["save"], {
          WIFI_SSID_B64: Buffer.from(ssid, "utf8").toString("base64"),
          WIFI_PASS_B64: Buffer.from(String(body.password ?? ""), "utf8").toString("base64"),
          WIFI_ROLE: body.role === "reserva" ? "reserva" : "arena",
        });
      } else if (action === "forget" || action === "switch") {
        const name = String(body.name ?? "");
        if (!/^[\w .@#+()-]{1,64}$/.test(name)) return send(res, 400, { ok: false, error: "nome_invalido" });
        r = await wifiTool(host, user, sudoPassword, [action, name]);
      } else if (action === "eth") {
        r = await wifiTool(host, user, sudoPassword, ["eth", body.mode === "static" ? "static" : "dhcp"]);
      } else return send(res, 404, { ok: false, error: "not_found" });
      return send(res, r.ok ? 200 : 400, r);
    }

    if (req.method === "POST" && url.pathname === "/api/pi/find") {
      const body = await readJson(req);
      const { user } = piOpts(body);
      const r = await findPi({
        user,
        hostname: String(body.pi_hostname ?? "").trim(),
        lastHost: String(body.host ?? "").trim(),
        tailscaleHost: /^100\.\d+\.\d+\.\d+$/.test(String(body.tailscale_host ?? "")) ? String(body.tailscale_host) : "",
      });
      return send(res, r.ok ? 200 : 404, r);
    }

    // Quais IPs respondem agora (ping OU porta RTSP 554/80), visto da Pi. Um SSH só.
    if (req.method === "POST" && url.pathname === "/api/net/reach") {
      const body = await readJson(req);
      const { host, user } = piOpts(body);
      const ips = (Array.isArray(body.ips) ? body.ips : []).map(String).filter((ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)).slice(0, 32);
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!ips.length) return send(res, 200, { ok: true, reach: {} });
      const script = ips
        .map((ip) => `( if ping -c 1 -W 1 ${ip} >/dev/null 2>&1 || timeout 1 bash -c 'echo > /dev/tcp/${ip}/554' 2>/dev/null || timeout 1 bash -c 'echo > /dev/tcp/${ip}/80' 2>/dev/null; then echo "R ${ip} 1"; else echo "R ${ip} 0"; fi ) &`)
        .concat(["wait"])
        .join("\n");
      const r = await sshExec(host, user, script, { timeoutMs: 30_000 });
      if (!r.ok && !r.stdout) return send(res, 500, { ok: false, error: "ssh_failed", detail: r.stderr });
      const reach = {};
      for (const m of String(r.stdout).matchAll(/^R (\S+) ([01])$/gm)) reach[m[1]] = m[2] === "1";
      return send(res, 200, { ok: true, reach });
    }

    if (req.method === "POST" && url.pathname === "/api/net/ping") {
      const body = await readJson(req);
      const { host, user } = piOpts(body);
      const ip = String(body.ip ?? "").trim();
      if (!host || !HOST_RE.test(ip)) return send(res, 400, { ok: false, error: "host_and_ip_required" });
      const r = await sshExec(host, user, `ping -c 2 -W 2 ${sq(ip)}`);
      return send(res, 200, { ok: r.ok, detail: (r.stdout || r.stderr).slice(0, 1500) });
    }

    // Descobre a URL RTSP de qualquer câmera:
    //   1) ONVIF GetStreamUri (exato, qualquer marca)  2) caminhos conhecidos num só SSH.
    // Para no PRIMEIRO 401: senha errada repetida bloqueia a conta em Hikvision/Intelbras.
    if (req.method === "POST" && url.pathname === "/api/rtsp/probe") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      const ip = String(body.ip ?? "").trim();
      const camUser = String(body.cam_user ?? "admin").trim() || "admin";
      const camPass = String(body.cam_password ?? "");
      const transport = body.transport === "udp" ? "udp" : "tcp";
      const brand = String(body.brand ?? "");
      const channel = Math.min(Math.max(Number(body.channel) || 1, 1), 64);
      // canal > 1 = gravador: o ONVIF do gravador lista vários canais em ordem própria → vai direto pelos caminhos
      const skipOnvif = Boolean(body.skip_onvif) || channel > 1;
      if (!host || !IPV4_RE.test(ip)) return send(res, 400, { ok: false, error: "host_and_ip_required" });

      const ffprobeLine = (u) =>
        `timeout 12 ffprobe -v error -rtsp_transport ${transport} -timeout 5000000 -show_entries stream=codec_type -of csv=p=0 ${sq(u)} 2>&1 | head -5`;
      const attempts = [];

      // 1) ONVIF
      let onvif = null;
      if (!skipOnvif) {
        onvif = await onvifInfo(host, user, {
          ip,
          port: body.http_port,
          xaddr: String(body.onvif_xaddr ?? ""),
          camUser,
          camPass,
        });
        if (onvif.error === "not_authorized") {
          return send(res, 401, {
            ok: false,
            error: "senha_incorreta",
            detail: "A câmera recusou usuário/senha (ONVIF). Confira antes de tentar de novo: várias tentativas erradas bloqueiam a conta.",
            attempts: [{ path: "onvif", ok: false, detail: "not_authorized" }],
          });
        }
        if (onvif.ok) {
          const order = [...onvif.profiles.keys()];
          if (onvif.recommended >= 0) order.sort((a, b) => (a === onvif.recommended ? -1 : b === onvif.recommended ? 1 : 0));
          const urls = order.map((i) => withCreds(onvif.profiles[i].uri, camUser, camPass));
          const script = urls
            .map((u, i) =>
              [
                `OUT=$(${ffprobeLine(u)})`,
                `echo "@@TRY ${i} $(echo "$OUT" | tr '\\n' ' ' | cut -c1-200)"`,
                `if echo "$OUT" | grep -qi video; then echo "@@OK ${i}"; exit 0; fi`,
              ].join("\n"),
            )
            .join("\n");
          const r = await sshExec(host, user, script, { sudoPassword, timeoutMs: 20_000 * urls.length + 10_000 });
          for (const m of r.stdout.matchAll(/^@@TRY (\d+) (.*)$/gm)) {
            const prof = onvif.profiles[order[Number(m[1])]];
            attempts.push({ path: `onvif:${prof.name || prof.token} ${prof.width}x${prof.height} ${prof.encoding}`, ok: false, detail: redact(m[2]) });
          }
          const ok = r.stdout.match(/^@@OK (\d+)$/m);
          if (ok) {
            const prof = onvif.profiles[order[Number(ok[1])]];
            attempts[attempts.length - 1].ok = true;
            return send(res, 200, {
              ok: true,
              rtsp: urls[Number(ok[1])],
              path: `ONVIF · ${prof.name || prof.token} ${prof.width}x${prof.height} ${prof.encoding}`,
              source: "onvif",
              device: onvif.device,
              attempts,
            });
          }
        } else {
          attempts.push({ path: "onvif", ok: false, detail: String(onvif.error || "sem ONVIF") });
        }
      }

      // 2) Caminhos conhecidos — porta 554 ou 8554, um SSH só.
      const enc = encodeURIComponent(camPass);
      const paths = rtspCandidates(brand, channel);
      const portScript = [
        `P=""; for port in ${Number(body.rtsp_port) || 554} 554 8554; do if timeout 3 bash -c "</dev/tcp/${ip}/$port" 2>/dev/null; then P=$port; break; fi; done`,
        'echo "@@PORT $P"',
        '[ -z "$P" ] && exit 0',
      ];
      const tries = paths.map((p, i) => {
        const pth = p.replace("{u}", encodeURIComponent(camUser)).replace("{p}", enc);
        const u = `rtsp://${encodeURIComponent(camUser)}:${enc}@${ip}:__PORT__${pth}`;
        return [
          `U=${sq(u)}; U=\${U/__PORT__/$P}`,
          `OUT=$(timeout 12 ffprobe -v error -rtsp_transport ${transport} -timeout 5000000 -show_entries stream=codec_type -of csv=p=0 "$U" 2>&1 | head -5)`,
          `echo "@@TRY ${i} $(echo "$OUT" | tr '\\n' ' ' | cut -c1-200)"`,
          `if echo "$OUT" | grep -qi video; then echo "@@OK ${i} $P"; exit 0; fi`,
          `if echo "$OUT" | grep -qiE '401|unauthori[sz]ed'; then echo "@@AUTH ${i}"; exit 0; fi`,
        ].join("\n");
      });
      const r = await sshExec(host, user, [...portScript, ...tries].join("\n"), {
        sudoPassword,
        timeoutMs: 15_000 * paths.length + 20_000,
      });
      const port = (r.stdout.match(/^@@PORT (\d*)$/m) || [])[1] || "";
      if (!port) {
        attempts.push({ path: "rtsp", ok: false, detail: "portas 554/8554 fechadas" });
        return send(res, 400, {
          ok: false,
          error: "rtsp_fechado",
          detail: "Nenhuma porta RTSP (554/8554) respondeu. Câmera fora de alcance, RTSP desligado ou câmera de nuvem (ative o RTSP no app dela).",
          attempts,
        });
      }
      for (const m of r.stdout.matchAll(/^@@TRY (\d+) (.*)$/gm)) {
        attempts.push({ path: paths[Number(m[1])].replace("{p}", "***"), ok: false, detail: redact(m[2]) });
      }
      if (/^@@AUTH/m.test(r.stdout)) {
        return send(res, 401, {
          ok: false,
          error: "senha_incorreta",
          detail: "A câmera respondeu 401 (usuário/senha). Parei pra não bloquear a conta dela.",
          attempts,
        });
      }
      const ok = r.stdout.match(/^@@OK (\d+) (\d+)$/m);
      if (ok) {
        const i = Number(ok[1]);
        const pth = paths[i].replace("{u}", encodeURIComponent(camUser)).replace("{p}", enc);
        attempts[attempts.length - 1].ok = true;
        return send(res, 200, {
          ok: true,
          rtsp: `rtsp://${encodeURIComponent(camUser)}:${enc}@${ip}:${ok[2]}${pth}`,
          path: paths[i].replace("{p}", "***"),
          source: "paths",
          attempts,
        });
      }
      return send(res, 400, { ok: false, error: "probe_failed", attempts });
    }

    if (req.method === "POST" && url.pathname === "/api/cam/tunnel") {
      const body = await readJson(req);
      const { host, user } = piOpts(body);
      const camIp = String(body.cam_ip ?? "").trim();
      const camPort = Number(body.cam_port ?? 80) || 80;
      if (!host || !camIp) return send(res, 400, { ok: false, error: "host_and_cam_ip_required" });

      const key = `${host}|${camIp}|${camPort}`;
      const existing = tunnels.get(key);
      if (existing && !existing.child.killed) {
        return send(res, 200, {
          ok: true,
          url: `http://127.0.0.1:${existing.localPort}`,
          local_port: existing.localPort,
          cam_ip: camIp,
          reused: true,
          hint: TUNNEL_HINT,
        });
      }

      const localPort = nextTunnelPort++;
      const child = spawn(
        "ssh",
        [
          "-o",
          "BatchMode=yes",
          "-o",
          "StrictHostKeyChecking=no",
          "-o",
          "UserKnownHostsFile=/dev/null",
          "-o",
          "LogLevel=ERROR",
          "-o",
          "ConnectTimeout=12",
          "-N",
          "-L",
          `${localPort}:${camIp}:${camPort}`,
          `${user}@${host}`,
        ],
        { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      );
      let err = "";
      child.stderr?.on("data", (d) => {
        err += d.toString("utf8");
      });
      await new Promise((r) => setTimeout(r, 800));
      if (child.exitCode != null) {
        return send(res, 500, { ok: false, error: "tunnel_failed", detail: err || "ssh exited" });
      }
      tunnels.set(key, { child, localPort, camIp, camPort });
      child.on("exit", () => tunnels.delete(key));
      return send(res, 200, {
        ok: true,
        url: `http://127.0.0.1:${localPort}`,
        local_port: localPort,
        cam_ip: camIp,
        reused: false,
        hint: TUNNEL_HINT,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/cam/tunnel/close") {
      const body = await readJson(req);
      const { host } = piOpts(body);
      const camIp = String(body.cam_ip ?? "").trim();
      const camPort = Number(body.cam_port ?? 80) || 80;
      const key = `${host}|${camIp}|${camPort}`;
      const t = tunnels.get(key);
      if (t) {
        t.child.kill("SIGTERM");
        tunnels.delete(key);
      }
      return send(res, 200, { ok: true });
    }

    // Passo 5: a Pi já tem o agent? É igual ao do notebook? (não precisa de sudo)
    if (req.method === "POST" && url.pathname === "/api/agent/status") {
      const { host, user } = piOpts(await readJson(req));
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      const agent = path.join(repoEdgeDir(), "agent.mjs");
      const localSrc = existsSync(agent) ? await readFile(agent, "utf8") : "";
      const localHash = createHash("sha256").update(localSrc.replace(/\r/g, "")).digest("hex");
      const localVersion = (localSrc.match(/const AGENT_VERSION = "([^"]+)"/) || [])[1] || "";
      const script = [
        // compara sem \r: do Windows o arquivo chega com CRLF
        "echo FILE:$(test -f /opt/replay/agent.mjs && tr -d '\\r' < /opt/replay/agent.mjs | sha256sum | cut -d' ' -f1)",
        "echo SVC:$(systemctl is-active replay-agent 2>/dev/null)",
        "echo NODE:$(node -v 2>/dev/null)",
        "echo UDEV:$(test -f /etc/udev/rules.d/99-replay-button.rules && echo ok)",
        // manutenção remota (agent ≥ 0.6.1): helper + vigia de rede
        "echo REMOTE:$(test -x /opt/replay/bin/loop-ctl && test -x /opt/replay/bin/loop-guard && test -f /etc/sudoers.d/loop-replay && systemctl is-enabled loop-netwatch.timer loop-guard.timer 2>/dev/null | sort -u | tr -d '\\n')",
        "echo HEALTH:$(curl -sS --max-time 4 http://127.0.0.1:8788/health 2>/dev/null | head -c 4000)",
      ].join("\n");
      const r = await sshExec(host, user, script, { timeoutMs: 30_000 });
      if (!r.ok) return send(res, 500, { ok: false, error: "ssh_failed", detail: r.stderr || r.stdout });
      const get = (k) => (String(r.stdout).split(/\r?\n/).find((l) => l.startsWith(`${k}:`)) || "").slice(k.length + 1).trim();
      let health = null;
      try {
        health = JSON.parse(get("HEALTH"));
      } catch {
        /* agent fora do ar */
      }
      const remoteHash = get("FILE");
      return send(res, 200, {
        ok: true,
        installed: Boolean(remoteHash) && get("SVC") !== "" && Boolean(get("NODE")),
        same_agent: Boolean(remoteHash) && remoteHash === localHash,
        service: get("SVC") || "ausente",
        running: get("SVC") === "active" && Boolean(health),
        node: get("NODE"),
        udev: get("UDEV") === "ok",
        remote: get("REMOTE") === "enabled",
        remote_version: health?.agent_version || "",
        local_version: localVersion,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/agent/update") {
      const body = await readJson(req);
      const { host, user, sudoPassword } = piOpts(body);
      if (!host) return send(res, 400, { ok: false, error: "host_required" });
      if (!sudoPassword) return send(res, 400, { ok: false, error: "sudo_password_required" });
      const agent = path.join(repoEdgeDir(), "agent.mjs");
      if (!existsSync(agent)) return send(res, 500, { ok: false, error: "agent_missing" });
      const scp = await scpTo(host, user, agent, "/tmp/agent.mjs");
      if (!scp.ok) return send(res, 500, { ok: false, error: "scp_failed", detail: scp.stderr || scp.stdout });
      const apply = await sshExec(
        host,
        user,
        "install -o root -g root -m 644 /tmp/agent.mjs /opt/replay/agent.mjs && systemctl restart replay-agent && sleep 2 && curl -sS http://127.0.0.1:8788/health",
        { sudoPassword, timeoutMs: 60_000 },
      );
      if (!apply.ok) return send(res, 500, { ok: false, error: "update_failed", detail: (apply.stderr || apply.stdout).slice(-2000) });
      let health = null;
      try {
        health = JSON.parse(apply.stdout.trim().split("\n").pop());
      } catch {
        /* ignore */
      }
      return send(res, 200, { ok: true, health, detail: apply.stdout.slice(-1500) });
    }

    return send(res, 404, { error: "not_found" });
  } catch (err) {
    const status = err.status ?? 500;
    return send(res, status, { ok: false, error: err.message, detail: err.data });
  }
}

function serveStatic(req, res, url) {
  let rel = url.pathname === "/" ? "/index.html" : url.pathname;
  rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, "");
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC) || !existsSync(file) || !statSync(file).isFile()) {
    send(res, 404, "not found");
    return;
  }
  const ext = path.extname(file);
  res.writeHead(200, { "content-type": MIME[ext] || "application/octet-stream" });
  createReadStream(file).pipe(res);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  if (url.pathname.startsWith("/api/")) return handleApi(req, res, url);
  return serveStatic(req, res, url);
});

server.listen(PORT, "127.0.0.1", () => {
  const ui = `http://127.0.0.1:${PORT}/`;
  console.log(`Loop Setup → ${ui}`);
  if (process.env.OPEN_UI !== "0") {
    const opener =
      process.platform === "win32"
        ? spawn("cmd", ["/c", "start", "", ui], { detached: true, stdio: "ignore", windowsHide: true })
        : spawn("xdg-open", [ui], { detached: true, stdio: "ignore" });
    opener.unref?.();
  }
});
