/**
 * Edge agent — buffer circular (1 ou N câmeras) + fila de upload pro Worker.
 *
 * Fonte:
 *   - /etc/replay/cameras.json (ou CAMERAS_JSON / edge/cameras.json) → N RTSP + mapa RF
 *   - senão COURT_KEY + RTSP_URL do edge.env (legado 1 cam)
 *   - RTSP vazio → testsrc
 *
 * Gatilhos:
 *   - BUTTON_SERIAL → BTN / BTN <rfCode> / HB; RF <code> só pra learn
 *   - UI/API local 127.0.0.1
 *   - teclado (Enter/Espaço/R)
 *
 * Uso:
 *   npm run edge
 *   curl -X POST 'http://127.0.0.1:8788/local/replay?court=chave'
 *   curl -s http://127.0.0.1:8788/local/rf/recent
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import {
  appendFile,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  openSync,
  closeSync,
  writeSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  statSync,
  statfsSync,
  constants as fsConstants,
  realpathSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { freemem, homedir, loadavg, networkInterfaces, totalmem } from "node:os";
import { Socket } from "node:net";
import readline from "node:readline";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IS_LINUX = process.platform === "linux";

async function loadDotEnv(file) {
  try {
    const raw = await readFile(file, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  } catch {
    // .env opcional
  }
}

// systemd injeta /etc/replay/edge.env via EnvironmentFile; o .env local serve pro PC.
await loadDotEnv(path.join(__dirname, ".env"));

const API_BASE = (
  process.env.API_BASE ??
  "https://loopreplay.com.br"
).replace(/\/$/, "");
const LEGACY_COURT_KEY = process.env.COURT_KEY ?? "demo01";
const EDGE_TOKEN = process.env.EDGE_TOKEN?.trim() || "";
const AGENT_VERSION = "0.20.0";
/** Câmera instalada deitada → flag de rotação no MP4 (graus horário, sem re-encode). */
const CAMERA_ROTATION = Number(process.env.CAMERA_ROTATION ?? 0);
/** "story" = 9:16 real (720x1280). Câmera landscape → crop central; deitada → transpose. */
const OUTPUT_FORMAT = (process.env.OUTPUT_FORMAT ?? "").trim().toLowerCase();
const THUMB_WIDTH = 480;
const HEARTBEAT_SEC = Number(process.env.HEARTBEAT_SEC ?? 60);
const LEGACY_RTSP_URL = process.env.RTSP_URL?.trim() || "";
const LEGACY_RTSP_TRANSPORT = process.env.RTSP_TRANSPORT === "udp" ? "udp" : "tcp";
const EDGE_PORT = Number(process.env.EDGE_PORT ?? 8788);
const PRE_ROLL_SEC = Number(process.env.PRE_ROLL_SEC ?? 15);
const POST_ROLL_SEC = Number(process.env.POST_ROLL_SEC ?? 3);
const SEGMENT_SEC = Number(process.env.SEGMENT_SEC ?? 2);
/** Por quadra: só filtra a rajada/repetição do mesmo controle. Outras quadras nunca esperam por ela. */
const COOLDOWN_SEC = Number(process.env.COOLDOWN_SEC ?? 5);
/** Replays esperando a vez de gerar (o trecho de cada um já está guardado). Passou disso: BUSY. */
const REPLAY_QUEUE_MAX = Math.max(1, Number(process.env.REPLAY_QUEUE_MAX ?? 6));
// Fila offline: arena sem internet por uma noite não pode perder replays. 200 era o padrão antigo
// gravado no edge.env (instalações até 12/2026) → vira 1000; outro valor explícito é respeitado.
const OUTBOX_MAX_MB = (() => {
  const v = Number(process.env.OUTBOX_MAX_MB ?? 1000);
  return !Number.isFinite(v) || v <= 0 || v === 200 ? 1000 : v;
})();
const BUTTON_SERIAL = process.env.BUTTON_SERIAL?.trim() || "";
/** Sem segmento novo nesse tempo = câmera travada mesmo com o ffmpeg vivo. */
const STALL_SEC = Math.max(3 * SEGMENT_SEC, 6);
/** Câmera sem segmento novo por mais que isso = parada (painel, alerta e "câmera ligada" do site). */
const CAM_DOWN_GRACE_S = 60;
/** ESP32 manda HB a cada 10s. */
const BUTTON_HB_TIMEOUT_MS = 30_000;

const BUFFER_ROOT = process.env.BUFFER_DIR
  ? path.resolve(process.env.BUFFER_DIR)
  : IS_LINUX && existsSync("/dev/shm")
    ? "/dev/shm/replay"
    : path.join(__dirname, ".buffer");
const OUTBOX_DIR = process.env.OUTBOX_DIR
  ? path.resolve(process.env.OUTBOX_DIR)
  : path.join(__dirname, ".outbox");
const EVENTS_FILE = path.join(OUTBOX_DIR, "events.jsonl");
const CAMERAS_JSON =
  process.env.CAMERAS_JSON?.trim() ||
  (IS_LINUX && existsSync("/etc/replay/cameras.json")
    ? "/etc/replay/cameras.json"
    : path.join(__dirname, "cameras.json"));

const SEGMENT_WRAP = Math.ceil((PRE_ROLL_SEC + POST_ROLL_SEC + 10) / SEGMENT_SEC) + 5;
const FFMPEG_BACKOFF_SEC = [1, 2, 5, 10, 30];
const UPLOAD_BACKOFF_SEC = [5, 15, 30, 60, 120, 300];

/** @type {{ court_key: string, rtsp: string, transport: string, rotation: number, bufferDir: string, mac: string, rtspBase: string, relocatingUntil?: number, macCheckAt?: number }[]} */
let cameras = [];
/** @type {Map<string, string>} rf → court_key */
const buttonMap = new Map();
/** @type {Map<string, { proc: import('node:child_process').ChildProcess|null, startedAt: number, backoff: number, restarts: number, restartTimes: number[], fastFails: number, relocations: number }>} */
const buffers = new Map();
/** Últimos códigos RF (learn mode). */
const recentRf = [];
const MAX_RECENT_RF = 30;

let stopping = false;
/** Gerando um clipe agora (a geração é uma por vez; o resto espera em encodeChain). */
let busy = false;
/** Apertos aceitos que ainda não viraram clipe (inclui o que está gerando). */
let replaysPending = 0;
const courtCooldownUntil = new Map();
let encodeChain = Promise.resolve();
let encodeRunning = false; // algo pesado (replay, autoteste, teste de desempenho) gerando agora
let lastButtonHb = 0;
/** Vigia do ESP tentando recuperar sozinho (o aviso “botão sem sinal” espera o fim das tentativas). */
let buttonRecovering = false;
let uploadFailures = 0;
let nextUploadAt = 0;
let flushing = null;

/** cameras.json → câmeras e botões, sem efeito colateral (usado no boot e no recarregar a quente). */
function parseCamerasConfig(parsed) {
  const list = Array.isArray(parsed?.cameras) ? parsed.cameras : [];
  const cams = list
    .map((c) => {
      const court_key = String(c.court_key ?? "").trim();
      if (!court_key) return null;
      const rtsp = String(c.rtsp ?? "").trim();
      return {
        court_key,
        rtsp,
        /** RTSP como veio do cameras.json — chave pra saber se o estado salvo ainda vale. */
        rtspBase: rtsp,
        mac: normMac(c.mac),
        transport: c.transport === "udp" ? "udp" : "tcp",
        rotation: Number(c.rotation ?? CAMERA_ROTATION) || 0,
        /** Som no replay (painel › câmera › Som). Desligado por padrão: privacidade (LGPD). */
        audio: c.audio === true,
        /** Recorte 9:16 (painel › câmera › Recorte); null = centro, sem zoom. */
        crop: normCrop(c.crop),
        /** Formato do replay: "9:16" (padrão) ou "16:9" (painel › câmera › Formato). */
        format: normFormat(c.format),
        /** Pausada pelo painel (câmera em manutenção/retirada): não grava, não gera replay e não alerta. */
        paused: c.paused === true,
        bufferDir: path.join(BUFFER_ROOT, court_key.replace(/[^\w.-]+/g, "_")),
      };
    })
    .filter(Boolean);
  const buttons = [];
  for (const b of Array.isArray(parsed?.buttons) ? parsed.buttons : []) {
    const rf = String(b.rf ?? "").trim();
    const court_key = String(b.court_key ?? "").trim();
    if (rf && court_key) buttons.push([rf, court_key]);
  }
  return { cams, buttons };
}

/** downSince: desde quando a câmera não grava segmento novo (0 = gravando). Nasce “parada” até o 1º segmento. */
function newBufferState() {
  return { proc: null, startedAt: 0, backoff: 0, restarts: 0, restartTimes: [], fastFails: 0, relocations: 0, downSince: Date.now(), retired: false };
}

function loadCamerasConfig() {
  let parsed = null;
  try {
    if (existsSync(CAMERAS_JSON)) {
      parsed = JSON.parse(readFileSync(CAMERAS_JSON, "utf8"));
      log("cameras:", CAMERAS_JSON);
    }
  } catch (err) {
    log("cameras.json inválido — usando legado COURT_KEY/RTSP_URL:", err.message ?? err);
  }

  const { cams, buttons } = parseCamerasConfig(parsed);
  cameras = cams;
  buttonMap.clear();
  for (const [rf, court_key] of buttons) buttonMap.set(rf, court_key);

  if (!cameras.length) {
    cameras = [
      {
        court_key: LEGACY_COURT_KEY,
        rtsp: LEGACY_RTSP_URL,
        rtspBase: LEGACY_RTSP_URL,
        mac: normMac(process.env.CAMERA_MAC),
        transport: LEGACY_RTSP_TRANSPORT,
        rotation: CAMERA_ROTATION,
        bufferDir: BUFFER_ROOT,
      },
    ];
  }

  applyCamState();
  for (const cam of cameras) if (!cam.paused) buffers.set(cam.court_key, newBufferState());
}

/** Câmera exata da quadra (sem cair na primeira, como o camByCourt). */
function camExact(courtKey) {
  return cameras.find((c) => c.court_key === courtKey) ?? null;
}

function defaultCourtKey() {
  return cameras[0]?.court_key ?? LEGACY_COURT_KEY;
}

function resolveCourtKey(hint) {
  if (hint && cameras.some((c) => c.court_key === hint)) return hint;
  return defaultCourtKey();
}

function camByCourt(courtKey) {
  return cameras.find((c) => c.court_key === courtKey) ?? cameras[0];
}

/**
 * Info do ESP (firmware ≥ 1.1.0): versão, tempo ligado e motivo do último reset. Tempo ligado menor que o
 * esperado (anterior + tempo passado) = o ESP reiniciou: conta em `reboots` e vai pro log com o motivo.
 */
let espInfo = null;
function noteEspInfo(line) {
  const kv = Object.fromEntries(
    line
      .slice(5)
      .trim()
      .split(/\s+/)
      .map((p) => p.split("="))
      .filter((p) => p.length === 2),
  );
  const up = Number(kv.UP);
  // linha cortada por um reset do ESP no meio (vem colada no texto de boot da ROM): descarta
  if (!Number.isFinite(up) || !/^[0-9.]{1,20}$/.test(kv.FW ?? "") || !/^[A-Z_]{1,20}$/.test(kv.RESET ?? "")) return;
  const prev = espInfo;
  const rebooted = Boolean(prev && up < prev.up_s + (Date.now() - prev.at) / 1000 - 30);
  espInfo = {
    fw: String(kv.FW ?? "").slice(0, 20) || null,
    up_s: up,
    reset: String(kv.RESET ?? "").slice(0, 20) || null,
    // firmware ≥ 1.2.0: sinais de rádio ouvidos desde o boot do ESP
    rf_heard: Number.isFinite(Number(kv.RF)) ? Number(kv.RF) : null,
    at: Date.now(),
    reboots: (prev?.reboots ?? 0) + (rebooted ? 1 : 0),
  };
  if (!prev || rebooted) log(`ESP: firmware ${espInfo.fw ?? "?"} · ligado há ${up} s · último reset: ${espInfo.reset ?? "?"}${rebooted ? " (reiniciou)" : ""}`);
}
function espState() {
  if (!espInfo) return null;
  const { at, up_s, ...rest } = espInfo;
  return { ...rest, up_s: Math.round(up_s + (Date.now() - at) / 1000), seen_s: Math.round((Date.now() - at) / 1000) };
}

/** Rate-limit rf_learn / rf_ignore por código (evita flood no heartbeat). */
const rfEventCooldownUntil = new Map();
const RF_EVENT_COOLDOWN_MS = 5 * 60_000;

/**
 * Último aperto ouvido por botão (0.17.0): “Quadra 2: último aperto há 4 dias” denuncia pilha fraca ou
 * controle perdido. Guardado em STATE_DIR/buttons-last.json (sobrevive a reinício), gravado no máximo a cada 30 s.
 */
const buttonsLast = new Map();
let buttonsLastDirty = false;
const BUTTONS_LAST_FILE = () => path.join(path.dirname(OUTBOX_DIR), "buttons-last.json");
function loadButtonsLast() {
  try {
    const saved = JSON.parse(readFileSync(BUTTONS_LAST_FILE(), "utf8"));
    for (const [rf, at] of Object.entries(saved)) if (typeof at === "number") buttonsLast.set(rf, at);
  } catch {
    /* primeira vez */
  }
}
function saveButtonsLast() {
  if (!buttonsLastDirty) return;
  buttonsLastDirty = false;
  const keep = [...buttonsLast.entries()].sort((a, b) => b[1] - a[1]).slice(0, 50);
  void writeFile(BUTTONS_LAST_FILE(), JSON.stringify(Object.fromEntries(keep))).catch((err) => log("buttons-last:", err.message ?? err));
}
/** Heartbeat: botões cadastrados (todos, mesmo sem aperto) + até 10 não cadastrados ouvidos por último. */
function buttonsLastState() {
  const out = {};
  for (const rf of buttonMap.keys()) out[rf] = buttonsLast.has(rf) ? new Date(buttonsLast.get(rf)).toISOString() : null;
  const others = [...buttonsLast.entries()].filter(([rf]) => !buttonMap.has(rf)).sort((a, b) => b[1] - a[1]).slice(0, 10);
  for (const [rf, at] of others) out[rf] = new Date(at).toISOString();
  return out;
}

function noteRf(code, { learn = false } = {}) {
  const rf = String(code).trim();
  if (!rf) return;
  buttonsLast.set(rf, Date.now());
  if (buttonsLast.size > 300) {
    // ruído de 433 MHz / controles dos vizinhos: guarda os 200 mais recentes (+ os cadastrados)
    const keep = [...buttonsLast.entries()].sort((a, b) => b[1] - a[1]).slice(0, 200);
    for (const k of [...buttonsLast.keys()]) if (!buttonMap.has(k) && !keep.some(([x]) => x === k)) buttonsLast.delete(k);
  }
  buttonsLastDirty = true;
  recentRf.unshift({ rf, at: new Date().toISOString(), court_key: buttonMap.get(rf) ?? null });
  if (recentRf.length > MAX_RECENT_RF) recentRf.length = MAX_RECENT_RF;
  if (learn && !buttonMap.has(rf)) {
    const key = `learn:${rf}`;
    const until = rfEventCooldownUntil.get(key) ?? 0;
    if (Date.now() >= until) {
      rfEventCooldownUntil.set(key, Date.now() + RF_EVENT_COOLDOWN_MS);
      pushEvent("rf_learn", rf);
    }
  }
}

function pushRfIgnore(rf) {
  const code = String(rf || "").trim() || "(sem código)";
  const key = `ignore:${code}`;
  const until = rfEventCooldownUntil.get(key) ?? 0;
  if (Date.now() < until) return;
  rfEventCooldownUntil.set(key, Date.now() + RF_EVENT_COOLDOWN_MS);
  pushEvent("rf_ignore", code);
}

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

function redactUrl(url) {
  return url.replace(/:([^:@/]+)@/, ":***@");
}

// ==== CAM-LOCATE: reencontra a câmera pelo MAC quando o IP muda ====
// Rede da arena = DHCP que a gente não controla. Se o RTSP falhar seguido e a câmera tiver MAC
// (cameras.json ou aprendido do ARP), varre a(s) faixa(s) da Pi, acha o IP novo e troca na URL.
// Estado em CAM_STATE_FILE (fora do OUTBOX: lá todo .json é clip). Só vale enquanto o
// cameras.json tiver o MESMO rtsp (rtspBase) — trocou a câmera no wizard, o estado velho morre.
const CAM_STATE_FILE =
  process.env.CAM_STATE_FILE?.trim() || path.join(path.dirname(OUTBOX_DIR), "cam-state.json");
const RELOCATE_AFTER_FAILS = 3;
const RELOCATE_COOLDOWN_MS = 120_000;
const LEARN_MAC_AFTER_MS = 30_000;
const LEARN_MAC_RETRY_MS = 5 * 60_000;
const SWEEP_PORT = 554;
const SWEEP_TIMEOUT_MS = 600;
const SWEEP_CONCURRENCY = 64;

/** @type {Record<string, { rtsp_base: string, mac?: string, ip?: string, at?: string }>} */
let camState = {};

function normMac(mac) {
  const hex = String(mac ?? "").replace(/[^0-9a-f]/gi, "");
  return hex.length === 12 && !/^0+$/.test(hex) ? hex.match(/../g).join(":").toUpperCase() : "";
}

const RTSP_HOST_RE = /^(rtsps?:\/\/(?:[^@/]*@)?)(\[[^\]]+\]|[^:/?#]+)/i;

function rtspHost(url) {
  return String(url ?? "").match(RTSP_HOST_RE)?.[2] ?? "";
}

function replaceRtspHost(url, ip) {
  return String(url).replace(RTSP_HOST_RE, (_m, pre) => `${pre}${ip}`);
}

/** ARP do sistema → [{ ip, mac }]. Linux: /proc/net/arp (só entradas completas). Outros: `arp -a`. */
function readArpTable() {
  const out = [];
  if (IS_LINUX) {
    let text = "";
    try {
      text = readFileSync("/proc/net/arp", "utf8");
    } catch {
      return out;
    }
    for (const line of text.split("\n").slice(1)) {
      const [ip, , flags, mac] = line.trim().split(/\s+/);
      if (!ip || !(Number(flags) & 0x2)) continue;
      const m = normMac(mac);
      if (m) out.push({ ip, mac: m });
    }
    return out;
  }
  const r = spawnSync("arp", ["-a"], { encoding: "utf8", windowsHide: true });
  for (const m of String(r.stdout ?? "").matchAll(/(\d+\.\d+\.\d+\.\d+)\D+?([0-9a-f]{2}([-:])[0-9a-f]{2}(?:\3[0-9a-f]{2}){4})/gi)) {
    const mac = normMac(m[2]);
    if (mac) out.push({ ip: m[1], mac });
  }
  return out;
}

function ipToInt(ip) {
  return ip.split(".").reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
}

function intToIp(n) {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");
}

/** Hosts das faixas IPv4 da Pi (inclui IP extra/alias). Faixa maior que /22 vira o /24 da Pi. */
function localSweepTargets() {
  const own = new Set();
  const targets = new Set();
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal || !a.cidr) continue;
      own.add(a.address);
      let prefix = Number(a.cidr.split("/")[1]);
      if (!(prefix >= 22)) prefix = 24;
      if (prefix > 30) continue;
      const size = 2 ** (32 - prefix);
      const base = (ipToInt(a.address) & (~(size - 1) >>> 0)) >>> 0;
      for (let i = 1; i < size - 1; i++) targets.add(intToIp(base + i));
    }
  }
  for (const ip of own) targets.delete(ip);
  return [...targets];
}

/** Uma tentativa TCP por host: o kernel faz ARP e o MAC de quem responder entra na tabela. */
async function arpSweep(ips) {
  let next = 0;
  const worker = async () => {
    while (next < ips.length) {
      const ip = ips[next++];
      await new Promise((resolve) => {
        const s = new Socket();
        const done = () => {
          s.destroy();
          resolve();
        };
        s.setTimeout(SWEEP_TIMEOUT_MS, done);
        s.once("connect", done);
        s.once("error", done);
        s.connect(SWEEP_PORT, ip);
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(SWEEP_CONCURRENCY, ips.length) }, worker));
  await new Promise((r) => setTimeout(r, 300));
}

async function findIpsByMac(mac) {
  await arpSweep(localSweepTargets());
  return readArpTable()
    .filter((e) => e.mac === mac)
    .map((e) => e.ip);
}

function loadCamState() {
  try {
    camState = JSON.parse(readFileSync(CAM_STATE_FILE, "utf8")) || {};
  } catch {
    camState = {};
  }
}

async function saveCamState() {
  try {
    await mkdir(path.dirname(CAM_STATE_FILE), { recursive: true });
    const tmp = `${CAM_STATE_FILE}.tmp`;
    await writeFile(tmp, `${JSON.stringify(camState, null, 2)}\n`, "utf8");
    await rename(tmp, CAM_STATE_FILE);
  } catch (err) {
    log("cam-state: não salvou:", err.message ?? err);
  }
}

/** No boot: aplica MAC aprendido / IP reencontrado, se o cameras.json não mudou desde então. */
function applyCamState() {
  loadCamState();
  for (const cam of cameras) {
    const st = camState[cam.court_key];
    if (!st || st.rtsp_base !== cam.rtspBase || !cam.rtsp) continue;
    if (!cam.mac && st.mac) cam.mac = normMac(st.mac);
    if (st.ip && cam.mac && normMac(st.mac) === cam.mac && st.ip !== rtspHost(cam.rtsp)) {
      cam.rtsp = replaceRtspHost(cam.rtsp, st.ip);
      log(`câmera[${cam.court_key}] usando IP reencontrado ${st.ip} (MAC ${cam.mac})`);
    }
  }
}

async function relocateCamera(cam) {
  if (!cam.mac || !cam.rtsp) return false;
  const now = Date.now();
  if (cam.relocatingUntil && now < cam.relocatingUntil) return false;
  cam.relocatingUntil = now + RELOCATE_COOLDOWN_MS;
  const current = rtspHost(cam.rtsp);
  log(`câmera[${cam.court_key}] sem vídeo em ${current} — procurando MAC ${cam.mac} na rede…`);
  const ips = await findIpsByMac(cam.mac).catch(() => []);
  const found = ips.find((ip) => ip !== current);
  if (!found) {
    log(`câmera[${cam.court_key}] MAC ${cam.mac} ${ips.length ? `continua em ${current}` : "não respondeu na rede"}`);
    return false;
  }
  cam.rtsp = replaceRtspHost(cam.rtsp, found);
  camState[cam.court_key] = { rtsp_base: cam.rtspBase, mac: cam.mac, ip: found, at: new Date().toISOString() };
  await saveCamState();
  const st = buffers.get(cam.court_key);
  if (st) st.relocations += 1;
  pushEvent("camera_relocated", `${cam.court_key} ${current} → ${found} (${cam.mac})`);
  log(`câmera[${cam.court_key}] reencontrada: ${current} → ${found}`);
  return true;
}

/** RTSP rodando e sem MAC configurado: aprende do ARP (só funciona com a câmera na mesma rede local). */
async function learnMacIfNeeded(cam) {
  if (cam.mac || !cam.rtsp) return;
  const now = Date.now();
  if (cam.macCheckAt && now < cam.macCheckAt) return;
  cam.macCheckAt = now + LEARN_MAC_RETRY_MS;
  const host = rtspHost(cam.rtsp);
  const hit = readArpTable().find((e) => e.ip === host);
  if (!hit) return;
  cam.mac = hit.mac;
  camState[cam.court_key] = { ...(camState[cam.court_key] ?? {}), rtsp_base: cam.rtspBase, mac: hit.mac };
  await saveCamState();
  pushEvent("camera_mac_learned", `${cam.court_key} ${host} ${hit.mac}`);
  log(`câmera[${cam.court_key}] MAC aprendido: ${hit.mac}`);
}
// ==== /CAM-LOCATE ====

/** Resolve ffmpeg mesmo se o terminal não tiver PATH atualizado (WinGet). */
function resolveFfmpegBin() {
  if (process.env.FFMPEG_PATH && existsSync(process.env.FFMPEG_PATH)) {
    return process.env.FFMPEG_PATH;
  }

  const which = spawnSync(process.platform === "win32" ? "where" : "which", ["ffmpeg"], {
    encoding: "utf8",
    shell: true,
  });
  if (which.status === 0) {
    const first = which.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (first && existsSync(first)) return first;
  }

  const wingetRoot = path.join(
    process.env.LOCALAPPDATA ?? path.join(homedir(), "AppData", "Local"),
    "Microsoft",
    "WinGet",
    "Packages",
  );
  if (existsSync(wingetRoot)) {
    const stack = [wingetRoot];
    let steps = 0;
    while (stack.length && steps < 400) {
      steps += 1;
      const dir = stack.pop();
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isFile() && ent.name.toLowerCase() === "ffmpeg.exe") return full;
        if (ent.isFile() && ent.name === "ffmpeg") return full;
        if (
          ent.isDirectory() &&
          (ent.name.startsWith("Gyan") ||
            ent.name.startsWith("ffmpeg") ||
            ent.name.includes("full_build") ||
            ent.name === "bin")
        ) {
          stack.push(full);
        }
      }
    }
  }

  for (const g of [
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "ffmpeg", "bin", "ffmpeg.exe"),
    "C:\\ffmpeg\\bin\\ffmpeg.exe",
  ]) {
    if (existsSync(g)) return g;
  }

  return null;
}

const FFMPEG_BIN = resolveFfmpegBin();
if (!FFMPEG_BIN) {
  console.error(
    "ffmpeg não encontrado. Abra um terminal NOVO após instalar, ou no edge/.env:\n" +
      "FFMPEG_PATH=C:\\\\caminho\\\\para\\\\ffmpeg.exe",
  );
  process.exit(1);
}

/** ffmpeg >= 6 ignora a tag "rotate"; usa -display_rotation (anti-horário) na entrada. */
const FFMPEG_MAJOR = Number(
  spawnSync(FFMPEG_BIN, ["-version"], { encoding: "utf8" }).stdout?.match(/ffmpeg version n?(\d+)/)?.[1] ?? 0,
);

function rotationArgs(rotation = CAMERA_ROTATION) {
  if (!rotation) return { input: [], output: [] };
  if (FFMPEG_MAJOR >= 6) return { input: ["-display_rotation", String(-rotation)], output: [] };
  return { input: [], output: ["-metadata:s:v:0", `rotate=${rotation}`] };
}

/** Args depois do -i no concat. story = re-encode 9:16 (Instagram / UI do app). */
/**
 * Recorte 9:16 ajustado no painel (câmera › Recorte): posição do quadro (x, y de 0 a 1 = do canto esquerdo/de
 * cima até o direito/de baixo) e zoom (1 = maior 9:16 que cabe na imagem; 2 = metade disso). Padrão = centro, sem zoom.
 */
function normCrop(c) {
  if (!c || typeof c !== "object") return null;
  const f = (v, lo, hi, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  const crop = { x: f(c.x, 0, 1, 0.5), y: f(c.y, 0, 1, 0.5), zoom: f(c.zoom, 1, 2, 1) };
  const round = (n) => Math.round(n * 1000) / 1000;
  crop.x = round(crop.x);
  crop.y = round(crop.y);
  crop.zoom = round(crop.zoom);
  return crop.zoom === 1 && crop.x === 0.5 && crop.y === 0.5 ? null : crop;
}

/** Formato do replay por câmera (cameras.json › format): "9:16" (540x960, o de sempre) ou "16:9" (1280x720). */
function normFormat(f) {
  return f === "16:9" ? "16:9" : "9:16";
}
const FRAME = { "9:16": { w: 540, h: 960 }, "16:9": { w: 1280, h: 720 } };

/**
 * Quadro do replay: gira se a câmera está deitada/de cabeça pra baixo e recorta no formato da câmera.
 * Sem ajuste: 9:16 = faixa do centro na altura toda (o de sempre); 16:9 = imagem inteira (câmera 16:9).
 * Com ajuste: janela do formato do tamanho do zoom, na posição escolhida — as contas são em fração
 * da imagem, então valem pra qualquer resolução.
 */
function storyFilter(rotation, crop = null, format = "9:16") {
  const pre = rotation === 90 ? "transpose=1," : rotation === 270 ? "transpose=2," : rotation === 180 ? "hflip,vflip," : "";
  const fmt = normFormat(format);
  const { w: OW, h: OH } = FRAME[fmt];
  const c = normCrop(crop);
  if (!c && fmt === "9:16") {
    if (rotation === 90 || rotation === 270) return `${pre}scale=540:960`;
    return `${pre}crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=540:960`;
  }
  const z = c ?? { x: 0.5, y: 0.5, zoom: 1 };
  // largura do maior quadro do formato que cabe na imagem (vírgula escapada: é um filtro só)
  const base = fmt === "9:16" ? "min(iw\\,ih*9/16)" : "min(iw\\,ih*16/9)";
  const ratio = fmt === "9:16" ? "16/9" : "9/16"; // altura = largura × isso
  const w = `trunc(${base}/${z.zoom}/2)*2`;
  const h = `trunc(${base}*${ratio}/${z.zoom}/2)*2`;
  return `${pre}crop=w=${w}:h=${h}:x=(iw-ow)*${z.x}:y=(ih-oh)*${z.y},scale=${OW}:${OH}`;
}

/**
 * Codificação do clipe 9:16. "sw" = libx264 no processador (sempre funciona; ~14–18 s na Pi 3 com 720p).
 * "hw" = h264_v4l2m2m, o codificador H.264 do chip de vídeo da Pi (bcm2835-codec). `hwDecode` também
 * decodifica no chip. Quem escolhe é o autoteste (encoderSelfTest) — nunca vai pro chip sem provar.
 */
const ENCODERS = {
  sw: { dec: [], enc: ["-c:v", "libx264", "-preset", "ultrafast", "-threads", "3", "-crf", "26"] },
  hw: { dec: [], enc: ["-c:v", "h264_v4l2m2m", "-b:v", "2500k"] },
};
let clipEncoder = "sw";

function clipOutputArgs(rotation = CAMERA_ROTATION, mode = clipEncoder, crop = null, format = "9:16") {
  if (OUTPUT_FORMAT === "story") {
    // 540x960 no Pi 3: re-encode bem mais leve que 720x1280 (o LED do ESP desiste em 60 s).
    return ["-vf", storyFilter(rotation, crop, format), ...ENCODERS[mode].enc, "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart"];
  }
  const rot = rotationArgs(rotation);
  return ["-c", "copy", ...rot.output, "-movflags", "+faststart"];
}

function spawnFfmpeg(args, opts = {}) {
  const proc = spawn(FFMPEG_BIN, args, { stdio: ["ignore", "inherit", "pipe"], ...opts });
  // ffmpeg ecoa a URL RTSP (com senha) nos erros; no Pi isso iria pro journald.
  proc.stderr?.on("data", (chunk) => {
    process.stderr.write(chunk.toString("utf8").replace(/(rtsps?:\/\/[^:/@\s]+):[^@\s]+@/g, "$1:***@"));
  });
  proc.on("error", (err) => {
    log("ffmpeg spawn error:", err.message ?? err);
  });
  return proc;
}

/* ---------------------------------------------------------------- eventos */

/** Vão no próximo heartbeat; ficam em disco pra sobreviver a reinício sem internet. */
let pendingEvents = [];
const MAX_PENDING_EVENTS = 500;

function pushEvent(type, detail = null) {
  const ev = { type, detail: detail === null ? null : String(detail).slice(0, 200), at: new Date().toISOString() };
  pendingEvents.push(ev);
  if (pendingEvents.length > MAX_PENDING_EVENTS) pendingEvents = pendingEvents.slice(-MAX_PENDING_EVENTS);
  appendFile(EVENTS_FILE, `${JSON.stringify(ev)}\n`).catch(() => {});
}

async function loadEvents() {
  try {
    const raw = await readFile(EVENTS_FILE, "utf8");
    pendingEvents = raw
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      })
      .slice(-MAX_PENDING_EVENTS);
  } catch {
    pendingEvents = [];
  }
}

async function saveEvents() {
  const body = pendingEvents.map((e) => JSON.stringify(e)).join("\n");
  await writeFile(EVENTS_FILE, body ? `${body}\n` : "");
}

/* ----------------------------------------------------------------- buffer */

async function ensureDirs() {
  await mkdir(BUFFER_ROOT, { recursive: true });
  // trechos de replays que estavam na fila quando o agent parou (reinício/atualização): sem dono agora
  await rm(path.join(BUFFER_ROOT, "_fila"), { recursive: true, force: true }).catch(() => {});
  for (const cam of cameras) await clearBuffer(cam.court_key);
  await mkdir(OUTBOX_DIR, { recursive: true });
}

async function clearBuffer(courtKey) {
  const cam = camByCourt(courtKey);
  if (!cam) return;
  try {
    await rm(cam.bufferDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (err) {
    log("warn: limpeza buffer falhou:", cam.court_key, err.message ?? err);
  }
  await mkdir(cam.bufferDir, { recursive: true });
}

/**
 * Som da câmera no buffer (só com `audio: true`): convertido pra AAC mono 16 kHz enquanto grava, porque
 * o G.711 que Intelbras/Hikvision mandam não cabe no MPEG-TS. Câmera sem microfone: `0:a:0?` não acha
 * nada e o buffer segue só com vídeo.
 */
const AUDIO_BUFFER = ["-c:a", "aac", "-b:a", "48k", "-ac", "1", "-ar", "16000"];

function bufferArgs(cam) {
  const pattern = path.join(cam.bufferDir, "seg_%03d.ts");
  const segmentTail = [
    ...(cam.audio ? [] : ["-an"]),
    "-f",
    "segment",
    "-segment_time",
    String(SEGMENT_SEC),
    "-segment_wrap",
    String(SEGMENT_WRAP),
    "-reset_timestamps",
    "1",
    "-segment_format",
    "mpegts",
    pattern,
  ];

  if (cam.rtsp) {
    return [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-rtsp_transport",
      cam.transport,
      "-timeout",
      "5000000",
      "-i",
      cam.rtsp,
      "-map",
      "0:v:0",
      ...(cam.audio ? ["-map", "0:a:0?"] : []),
      "-c:v",
      "copy",
      ...(cam.audio ? AUDIO_BUFFER : []),
      ...segmentTail,
    ];
  }
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-re",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=1280x720:rate=30",
    // sem câmera (dev/teste): tom de teste no lugar do microfone
    ...(cam.audio ? ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000", ...AUDIO_BUFFER] : []),
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-tune",
    "zerolatency",
    "-pix_fmt",
    "yuv420p",
    "-g",
    "60",
    "-keyint_min",
    "60",
    ...segmentTail,
  ];
}

function startBuffer(courtKey) {
  if (stopping) return;
  const cam = camByCourt(courtKey);
  const state = buffers.get(cam.court_key);
  if (!cam || !state) return;
  state.startedAt = Date.now();
  const proc = spawnFfmpeg(bufferArgs(cam));
  state.proc = proc;
  proc.on("exit", (code, signal) => {
    if (state.proc === proc) state.proc = null;
    // retired: câmera trocada/removida a quente — quem a parou decide o que vem depois
    if (stopping || state.retired) return;
    const lived = Date.now() - state.startedAt;
    if (lived > 60_000) state.backoff = 0;
    state.fastFails = lived < 30_000 ? state.fastFails + 1 : 1;
    if (state.fastFails >= RELOCATE_AFTER_FAILS && cam.mac && cam.rtsp) {
      void relocateCamera(cam).then((moved) => {
        if (moved) {
          state.fastFails = 0;
          state.backoff = 0;
        }
      });
    }
    const delay = FFMPEG_BACKOFF_SEC[Math.min(state.backoff++, FFMPEG_BACKOFF_SEC.length - 1)];
    state.restarts += 1;
    state.restartTimes.push(Date.now());
    pushEvent("ffmpeg_restart", `${cam.court_key} code=${code} signal=${signal}`);
    log(`ffmpeg[${cam.court_key}] saiu (code=${code} signal=${signal}) — reinicia em ${delay}s`);
    setTimeout(() => {
      if (state.retired || buffers.get(cam.court_key) !== state) return;
      void clearBuffer(cam.court_key).then(() => {
        if (!state.retired && buffers.get(cam.court_key) === state) startBuffer(cam.court_key);
      });
    }, delay * 1000);
  });
}

/** Para o buffer de uma câmera sem o reinício automático (recarregar a quente). Espera o ffmpeg sair. */
async function retireBuffer(courtKey) {
  const state = buffers.get(courtKey);
  if (!state) return;
  state.retired = true;
  buffers.delete(courtKey);
  const proc = state.proc;
  if (proc && proc.exitCode === null) {
    const gone = new Promise((r) => proc.once("exit", r));
    proc.kill("SIGTERM");
    const t = setTimeout(() => proc.kill("SIGKILL"), 2000);
    await Promise.race([gone, new Promise((r) => setTimeout(r, 4000))]);
    clearTimeout(t);
  }
}

/** Espera os replays aceitos terminarem (até `ms`) antes de mexer em câmera ou reiniciar de propósito. */
async function waitReplays(ms) {
  const until = Date.now() + ms;
  while (replaysPending > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 500));
  return replaysPending === 0;
}

/** Só isso muda o ffmpeg do buffer; rotação, recorte e formato entram na hora de gerar o replay. Pausar = parar o buffer. */
const BUFFER_FIELDS = ["rtspBase", "transport", "audio", "paused"];

/**
 * Recarrega o cameras.json sem reiniciar o agent (0.16.0): o ESP não reseta e as outras quadras seguem
 * gravando. Rotação/recorte/formato valem no próximo replay; câmera trocada (RTSP/som) reinicia só o
 * ffmpeg dela; câmera nova começa a gravar; câmera removida para.
 */
async function reloadCameras() {
  const { cams, buttons } = parseCamerasConfig(JSON.parse(await readFile(CAMERAS_JSON, "utf8")));
  if (!cams.length) throw new Error("cameras.json sem câmeras");
  const old = new Map(cameras.map((c) => [c.court_key, c]));
  const { next, restart, added, removed, tweaked } = diffCameras(cameras, cams);

  if (restart.length || removed.length) await waitReplays(40_000);
  for (const k of [...restart, ...removed]) await retireBuffer(k);
  const removedDirs = removed.map((k) => old.get(k).bufferDir);

  cameras = next;
  buttonMap.clear();
  for (const [rf, court_key] of buttons) buttonMap.set(rf, court_key);
  applyCamState();

  // câmera legada (sem cameras.json) grava direto em BUFFER_ROOT: nunca apagar a raiz (tem a _fila)
  for (const dir of removedDirs) if (path.resolve(dir) !== path.resolve(BUFFER_ROOT)) await rm(dir, { recursive: true, force: true }).catch(() => {});
  for (const k of [...restart, ...added]) {
    if (camExact(k)?.paused) continue; // pausada: o buffer fica parado até retomar
    buffers.set(k, newBufferState());
    await clearBuffer(k);
    startBuffer(k);
  }
  if (live && !camExact(live.court_key)) await liveStop("a câmera saiu do cameras.json");
  else if (live && camExact(live.court_key)?.paused) await liveStop("a câmera foi pausada");
  else if (live && restart.includes(live.court_key) && live.proc) live.proc.kill("SIGTERM"); // reconecta com o vídeo novo

  const summary = { added, restarted: restart, removed, adjusted: tweaked, unchanged: next.length - added.length - restart.length - tweaked.length };
  log("câmeras recarregadas sem reiniciar:", JSON.stringify(summary));
  return summary;
}

/**
 * Compara a lista atual com a nova (puro, testado): câmera de vídeo igual mantém o objeto (IP reencontrado,
 * relocação) e só recebe rotação/recorte/formato; RTSP/transporte/som diferente = reiniciar o ffmpeg dela.
 */
function diffCameras(current, cams) {
  const old = new Map(current.map((c) => [c.court_key, c]));
  const next = [];
  const restart = [];
  const added = [];
  const tweaked = [];
  for (const n of cams) {
    const o = old.get(n.court_key);
    if (!o) {
      next.push(n);
      added.push(n.court_key);
    } else if (BUFFER_FIELDS.some((k) => o[k] !== n[k])) {
      next.push(n);
      restart.push(n.court_key);
    } else {
      // mesmo vídeo: mantém o objeto (IP reencontrado, relocação em curso) e só troca o que vale na geração
      if (o.rotation !== n.rotation || JSON.stringify(o.crop) !== JSON.stringify(n.crop) || o.format !== n.format) tweaked.push(n.court_key);
      Object.assign(o, { rotation: n.rotation, crop: n.crop, format: n.format, mac: n.mac || o.mac });
      next.push(o);
    }
  }
  const removed = [...old.keys()].filter((k) => !cams.some((c) => c.court_key === k));
  return { next, restart, added, removed, tweaked };
}

function startAllBuffers() {
  for (const cam of cameras) startBuffer(cam.court_key);
}

function startStallWatch() {
  setInterval(async () => {
    for (const cam of cameras) {
      const state = buffers.get(cam.court_key);
      if (state?.proc && !cam.mac && cam.rtsp && Date.now() - state.startedAt > LEARN_MAC_AFTER_MS) {
        void learnMacIfNeeded(cam).catch(() => {});
      }
      if (!state) continue;
      const newest = (await listSegmentsNewestFirst(cam.court_key).catch(() => []))[0];
      const fresh = Boolean(state.proc && newest && Date.now() - newest.mtimeMs < STALL_SEC * 1000);
      // status por câmera (0.16.0): conta desde o último segmento novo, atravessando reinícios do ffmpeg
      if (fresh) state.downSince = 0;
      else if (!state.downSince) state.downSince = Date.now();
      if (!state.proc || Date.now() - state.startedAt < (STALL_SEC + PRE_ROLL_SEC) * 1000) continue;
      if (fresh) continue;
      log(`buffer[${cam.court_key}] parado há >${STALL_SEC}s — matando ffmpeg`);
      state.proc.kill("SIGKILL");
    }
  }, SEGMENT_SEC * 1000);
}

async function listSegmentsNewestFirst(courtKey) {
  const cam = camByCourt(courtKey);
  const names = await readdir(cam.bufferDir);
  const segs = [];
  for (const name of names) {
    if (!name.endsWith(".ts")) continue;
    const full = path.join(cam.bufferDir, name);
    try {
      const st = await stat(full);
      segs.push({ name, full, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      /* segmento sobrescrito */
    }
  }
  segs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return segs.filter((s) => s.size > 0);
}

/**
 * `low`: gerar clipe roda com prioridade baixa (nice 10) — o buffer das câmeras (cópia leve), o agent e o
 * sinal de vida não podem esperar por ele. `timeoutMs`: mata se travar (codificador do chip pode travar).
 */
function runFfmpeg(args, label, { low = false, timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const nice = low && IS_LINUX;
    const proc = nice
      ? spawn("nice", ["-n", "10", FFMPEG_BIN, ...args], { stdio: ["ignore", "inherit", "pipe"] })
      : spawnFfmpeg(args);
    if (nice) {
      proc.stderr?.on("data", (chunk) => {
        process.stderr.write(chunk.toString("utf8").replace(/(rtsps?:\/\/[^:/@\s]+):[^@\s]+@/g, "$1:***@"));
      });
      proc.on("error", (err) => log("ffmpeg spawn error:", err.message ?? err));
    }
    const timer = timeoutMs ? setTimeout(() => proc.kill("SIGKILL"), timeoutMs) : null;
    proc.on("exit", (code, signal) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg ${label} exit ${code ?? signal}`));
    });
  });
}

/**
 * Copia na hora os segmentos do lance (pre+post) pra uma pasta só desse replay: o buffer gira a cada
 * ~40 s e o clipe pode esperar a vez na fila. Cópia em /dev/shm é instantânea (~2–5 MB por replay).
 */
async function snapshotWindow(courtKey, dir) {
  const cam = camByCourt(courtKey);
  const wantSec = PRE_ROLL_SEC + POST_ROLL_SEC;
  const segments = await listSegmentsNewestFirst(cam.court_key);

  // O muxer só corta em keyframe: com GOP da câmera > SEGMENT_SEC cada arquivo dura mais que
  // SEGMENT_SEC. A duração real de cada um é o intervalo entre o mtime dele e o do anterior.
  const picked = [];
  let covered = 0;
  for (let i = 0; i < segments.length && covered < wantSec; i++) {
    picked.push(segments[i]);
    const older = segments[i + 1];
    covered += older ? (segments[i].mtimeMs - older.mtimeMs) / 1000 : SEGMENT_SEC;
  }
  if (picked.length < 3 || covered < wantSec / 2) {
    throw new Error(`buffer ainda frio (${cam.court_key}): ${covered.toFixed(0)}s de ${wantSec}s`);
  }

  await mkdir(dir, { recursive: true });
  const files = [];
  for (const [i, s] of picked.reverse().entries()) {
    const dest = path.join(dir, `${String(i).padStart(3, "0")}.ts`);
    await copyFile(s.full, dest);
    files.push(dest);
  }
  return files;
}

/**
 * Saída 9:16 com patrocinadores (imagens já no tamanho final, uma `overlay` cada) e som (se a câmera tiver
 * `audio: true` e o buffer tiver áudio). Sem nenhum dos dois = exatamente o `clipOutputArgs` de sempre.
 */
function storyOutputArgs(rotation, mode, { sponsors = [], audio = false, crop = null, format = "9:16" } = {}) {
  if (!sponsors.length && !audio) return { inputs: [], out: clipOutputArgs(rotation, mode, crop, format) };
  const inputs = sponsors.flatMap((s) => ["-i", s.file]);
  let graph = `[0:v]${storyFilter(rotation, crop, format)}[v0]`;
  sponsors.forEach((s, i) => {
    graph += `;[v${i}][${i + 1}:v]overlay=${s.x}:${s.y}[v${i + 1}]`;
  });
  const out = [
    "-filter_complex",
    graph,
    "-map",
    `[v${sponsors.length}]`,
    ...(audio ? ["-map", "0:a?", "-c:a", "aac", "-b:a", "64k"] : ["-an"]),
    ...ENCODERS[mode].enc,
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
  ];
  return { inputs, out };
}

/** Gera o clipe a partir dos segmentos guardados (concat + recorte/rotação + patrocinadores + som). */
async function encodeClip(outPath, files, rotation, { audio = false, crop = null, format = "9:16" } = {}) {
  const listPath = `${outPath}.concat.txt`;
  const listBody = files.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n");
  await writeFile(listPath, listBody, "utf8");

  const story = OUTPUT_FORMAT === "story";
  const rotationIn = story ? [] : rotationArgs(rotation).input;
  const run = (mode, extras) => {
    const o = story ? storyOutputArgs(rotation, mode, { crop, format, ...extras }) : { inputs: [], out: clipOutputArgs(rotation, mode) };
    return runFfmpeg(
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        ...(story ? ENCODERS[mode].dec : []),
        "-f",
        "concat",
        "-safe",
        "0",
        ...rotationIn,
        "-i",
        listPath,
        ...o.inputs,
        ...o.out,
        outPath,
      ],
      `concat/${mode}`,
      { low: true, timeoutMs: 90_000 },
    );
  };
  // cada formato tem o seu layout (as imagens já vêm no tamanho e posição de cada quadro)
  const extras = { sponsors: story ? (normFormat(format) === "16:9" ? sponsorOverlay.items16 : sponsorOverlay.items) : [], audio };
  // patrocinador/som com problema nunca derruba o replay: tenta de novo sem eles
  const runSafe = async (mode) => {
    try {
      await run(mode, extras);
    } catch (err) {
      if (!extras.sponsors.length && !extras.audio) throw err;
      if (extras.sponsors.length && extras.audio) {
        log(`replay com patrocinador falhou (${err.message}) — gerando sem patrocinador`);
        try {
          return await run(mode, { sponsors: [], audio: true });
        } catch {
          /* som também com problema: cai pro replay simples */
        }
      }
      log(`replay com patrocinador/som falhou (${err.message}) — gerando sem`);
      await run(mode, { sponsors: [], audio: false });
    }
  };
  try {
    const mode = story ? clipEncoder : "sw";
    try {
      await runSafe(mode);
    } catch (err) {
      if (mode === "sw") throw err;
      // chip de vídeo falhou de verdade num clipe: volta pro processador (e fica nele até o próximo boot)
      log(`codificador do chip falhou (${err.message}) — voltando pro processador`);
      clipEncoder = "sw";
      encoderInfo = { ...encoderInfo, chosen: "sw", fallback: String(err.message) };
      await runSafe("sw");
    }
  } finally {
    await rm(listPath, { force: true });
  }
}

/* ---------------------------------------------------------- patrocinadores */

/**
 * Imagens dos patrocinadores da arena, já no tamanho e posição do quadro 540x960 (calculados uma vez,
 * quando mudam). O heartbeat traz `sponsors_version`; mudou → baixa /edge/sponsors e as imagens.
 * Sem internet, segue com as últimas que baixou (ficam em STATE_DIR/sponsors).
 */
/** STATE_DIR é declarado mais abaixo no arquivo: calcular só na hora de usar. */
const sponsorsDir = () => path.join(STATE_DIR, "sponsors");
/** items = quadro 9:16 (540x960); items16 = quadro 16:9 (1280x720). */
let sponsorOverlay = { version: "none", items: [], items16: [] };
let sponsorSync = null;

async function loadSponsorOverlay() {
  try {
    const saved = JSON.parse(await readFile(path.join(sponsorsDir(), "sponsors.json"), "utf8"));
    const items = (saved.items || []).filter((s) => existsSync(s.file));
    const items16 = (saved.items16 || []).filter((s) => existsSync(s.file));
    sponsorOverlay = { version: String(saved.version || "none"), items, items16 };
    if (items.length) log(`patrocinadores: ${items.length} (versão ${sponsorOverlay.version})`);
  } catch {
    /* ainda não baixou nenhum */
  }
}

function maybeSyncSponsors(version) {
  if (typeof version !== "string" || version === sponsorOverlay.version || sponsorSync) return;
  sponsorSync = syncSponsors()
    .catch((err) => log("patrocinadores: falhou baixar —", err.message ?? err))
    .finally(() => {
      sponsorSync = null;
    });
}

async function syncSponsors() {
  const res = await edgeFetch("/edge/sponsors", { method: "GET", headers: {} }, 30_000);
  if (!res.ok) throw new Error(`/edge/sponsors ${res.status}`);
  const cfg = await res.json();
  const dir = path.join(sponsorsDir(), String(cfg.version));
  await mkdir(dir, { recursive: true });
  // um conjunto por formato: 9:16 (x, y, w) e 16:9 (x16, y16, w16, nuvem ≥ migration 0021)
  const frames = [
    { key: "items", W: cfg.frame?.width || 540, H: cfg.frame?.height || 960, sx: "x", sy: "y", sw: "w", suffix: "" },
    ...(cfg.frame16 ? [{ key: "items16", W: cfg.frame16.width || 1280, H: cfg.frame16.height || 720, sx: "x16", sy: "y16", sw: "w16", suffix: "16" }] : []),
  ];
  const out = { items: [], items16: [] };
  for (const s of cfg.items || []) {
    const img = await edgeFetch(`/edge/sponsors/${encodeURIComponent(s.id)}/image`, { method: "GET", headers: {} }, 30_000);
    if (!img.ok) throw new Error(`imagem ${s.id}: ${img.status}`);
    const raw = path.join(dir, `${s.id}.${s.ext === "png" ? "png" : "jpg"}`);
    await writeFile(raw, Buffer.from(await img.arrayBuffer()));
    for (const f of frames) {
      if (typeof s[f.sw] !== "number") continue;
      const { W, H } = f;
      // tamanho final em pixels (par, pro yuv420), sem sair do quadro
      const w = Math.max(16, Math.min(W, Math.round((s[f.sw] * W) / 2) * 2));
      const h = Math.max(2, Math.min(H, Math.round((w * s.image_h) / s.image_w / 2) * 2));
      const x = Math.max(0, Math.min(W - w, Math.round(s[f.sx] * W)));
      const y = Math.max(0, Math.min(H - h, Math.round(s[f.sy] * H)));
      const file = path.join(dir, `${s.id}.scaled${f.suffix}.png`);
      await runFfmpeg(["-hide_banner", "-loglevel", "error", "-y", "-i", raw, "-vf", `scale=${w}:${h}:flags=lanczos,format=rgba`, file], "sponsor/scale", {
        low: true,
        timeoutMs: 30_000,
      });
      out[f.key].push({ id: s.id, file, x, y, w, h });
    }
  }
  const { items, items16 } = out;
  await writeFile(path.join(sponsorsDir(), "sponsors.json"), JSON.stringify({ version: cfg.version, items, items16 }));
  sponsorOverlay = { version: String(cfg.version), items, items16 };
  log(`patrocinadores: ${items.length} (versão ${cfg.version}${items16.length ? `, 16:9: ${items16.length}` : ""})`);
  // versões antigas saem do disco
  for (const name of await readdir(sponsorsDir()).catch(() => [])) {
    if (name !== String(cfg.version) && name !== "sponsors.json") await rm(path.join(sponsorsDir(), name), { recursive: true, force: true });
  }
}

/* ---------------------------------------------------- teste de desempenho (painel) */

/**
 * "Testar desempenho": 18 s de vídeo real de uma câmera (igual a um replay), com as câmeras gravando,
 * em cada forma de gerar o clipe — processador × chip, redimensionamento normal × rápido, decodificar no
 * chip — N vezes cada. Mede tempo, tamanho e qualidade (SSIM contra uma referência de alta qualidade) e
 * devolve um quadro de cada variante + 6 s do processador e do chip pra comparar a olho.
 * Roda na fila de geração: um replay apertado durante o teste espera ele terminar.
 */
async function benchClip(id, args) {
  const cam = camByCourt(resolveCourtKey(args.court_key || null));
  if (!cam) throw new Error("sem câmera");
  const runs = Math.min(Math.max(Number(args.runs) || 2, 1), 4);
  const dir = path.join(BUFFER_ROOT, "_bench");
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const ms = (t) => Math.round(Date.now() - t);
  const tempNow = () => readPiHealth().temp_c ?? null;
  try {
    const segs = await snapshotWindow(cam.court_key, path.join(dir, "seg"));
    const list = path.join(dir, "list.txt");
    await writeFile(list, segs.map((f) => `file '${f}'`).join("\n"));
    const input = path.join(dir, "in.ts");
    await runFfmpeg(["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", input], "bench/in");
    const source = await probeVideo(input);
    const vf = storyFilter(cam.rotation, cam.crop, cam.format);
    const hwAt = (kbps) => ENCODERS.hw.enc.map((a) => (/^\d+k$/.test(a) ? `${kbps}k` : a));
    const out = (v) => path.join(dir, `${v}.mp4`);
    const tail = ["-pix_fmt", "yuv420p", "-an"];
    const base = ["-hide_banner", "-loglevel", "error", "-y"];
    const variants = [
      { id: "decode", label: "só abrir o vídeo da câmera", args: [...base, "-i", input, "-f", "null", "-"] },
      { id: "decode_scale", label: "abrir + recortar/redimensionar", args: [...base, "-i", input, "-vf", vf, "-f", "null", "-"] },
      { id: "sw", label: `processador${clipEncoder === "sw" ? " (em uso)" : ""}`, file: true, args: [...base, "-i", input, "-vf", vf, ...ENCODERS.sw.enc, ...tail, out("sw")] },
      { id: "hw", label: `chip de vídeo até 2,5 Mbps${clipEncoder === "hw" ? " (em uso)" : ""}`, file: true, args: [...base, "-i", input, "-vf", vf, ...ENCODERS.hw.enc, ...tail, out("hw")] },
      { id: "hw_1500", label: "chip de vídeo até 1,5 Mbps", file: true, args: [...base, "-i", input, "-vf", vf, ...hwAt(1500), ...tail, out("hw_1500")] },
    ];
    const results = {};
    const temp0 = tempNow();
    // cada execução entra na fila de geração separada: um replay apertado no meio espera só a etapa atual
    for (const v of variants) {
      const times = [];
      let err = null;
      for (let i = 0; i < (v.file ? runs : 1) && !err; i++) {
        await enqueueEncode(async () => {
          const t = Date.now();
          try {
            await runFfmpeg(v.args, `bench/${v.id}`, { low: true, timeoutMs: 120_000 });
            times.push(ms(t));
          } catch (e) {
            err = String(e.message ?? e);
          }
        });
      }
      results[v.id] = { label: v.label, ok: !err, times, best_s: times.length ? Math.min(...times) / 1000 : null, ...(err ? { error: err } : {}) };
    }
    // referência de qualidade: mesmo recorte, codificado com muita qualidade (só pra comparar)
    const ref = out("ref");
    await enqueueEncode(() =>
      runFfmpeg([...base, "-i", input, "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "14", ...tail, ref], "bench/ref", { low: true, timeoutMs: 180_000 }),
    );
    for (const v of variants.filter((x) => x.file && results[x.id].ok)) {
      const r = await enqueueEncode(() =>
        runProc(IS_LINUX ? "nice" : FFMPEG_BIN, [...(IS_LINUX ? ["-n", "10", FFMPEG_BIN] : []), "-hide_banner", "-i", out(v.id), "-i", ref, "-lavfi", "[0:v][1:v]ssim", "-f", "null", "-"], { timeoutMs: 120_000 }),
      );
      const m = r.out.match(/SSIM .*All:([0-9.]+)/);
      const st = await stat(out(v.id)).catch(() => null);
      results[v.id].ssim = m ? Number(Number(m[1]).toFixed(4)) : null;
      results[v.id].mb = st ? Math.round((st.size / 1048576) * 10) / 10 : null;
    }
    // um quadro de cada (mesmo instante) + 6 s do processador e do chip
    const files = [];
    for (const v of variants.filter((x) => x.file && results[x.id].ok)) {
      const jpg = path.join(dir, `quadro-${v.id}.jpg`);
      const r = await runProc(FFMPEG_BIN, ["-hide_banner", "-loglevel", "error", "-y", "-ss", "12", "-i", out(v.id), "-frames:v", "1", "-q:v", "2", jpg]);
      if (r.code === 0) {
        await commandFile(id, `quadro-${v.id}.jpg`, readFileSync(jpg), "image/jpeg").catch(() => {});
        files.push(`quadro-${v.id}.jpg`);
      }
    }
    for (const v of ["sw", "hw"].filter((x) => results[x]?.ok)) {
      const mp4 = path.join(dir, `trecho-${v}.mp4`);
      const r = await runProc(FFMPEG_BIN, ["-hide_banner", "-loglevel", "error", "-y", "-ss", "6", "-i", out(v), "-t", "6", "-c", "copy", "-movflags", "+faststart", mp4]);
      if (r.code === 0 && (await stat(mp4)).size < 4.8 * 1048576) {
        await commandFile(id, `trecho-${v}.mp4`, readFileSync(mp4), "video/mp4").catch(() => {});
        files.push(`trecho-${v}.mp4`);
      }
    }
    const sw = results.sw?.best_s;
    const lines = [
      `Teste com 18 s reais da câmera ${cam.court_key} (${source ? `${source.width}×${source.height} ${source.codec} ${source.fps} fps` : "?"}), ${runs}x cada, ${cameras.length} câmera(s) gravando. Temperatura ${temp0} → ${tempNow()} °C.`,
      "",
      ...variants.map((v) => {
        const r = results[v.id];
        if (!r.ok) return `✗ ${v.label}: falhou (${r.error})`;
        const vs = sw && v.file && v.id !== "sw" ? ` (${Math.round((1 - r.best_s / sw) * 100)}% ${r.best_s <= sw ? "mais rápido" : "mais lento"})` : "";
        const q = r.ssim != null ? ` · qualidade SSIM ${r.ssim} · ${r.mb} MB` : "";
        return `• ${v.label}: ${r.best_s.toFixed(1)} s${vs}${q}`;
      }),
    ];
    return { ok: true, text: JSON.stringify({ ok: true, court: cam.court_key, source, runs, temp: [temp0, tempNow()], encoder_now: clipEncoder, results, files, summary: lines.join("\n") }) };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ---------------------------------------------------- autoteste do codificador */

const ENCODER_PREF = (process.env.CLIP_ENCODER ?? "auto").toLowerCase(); // auto | hw | sw
let encoderInfo = { chosen: "sw", note: "autoteste ainda não rodou" };

/**
 * Mede a geração de um clipe de 4 s (720p H.264, igual às câmeras) no processador e no chip de vídeo e
 * confere o resultado (540×960, ~todos os quadros). auto: chip só se funcionar e for ≥ 20% mais rápido.
 * Resultado guardado por versão do agent + ffmpeg (não refaz a cada boot).
 */
/**
 * Autoteste do codificador (45 s depois de subir): gera o mesmo clipe no processador e no chip e escolhe.
 * Usa ~18 s de vídeo real do buffer de uma câmera (como um replay); sem câmera/buffer, uma amostra
 * sintética de 4 s — que subestima o chip (no teste real da Pi 3 com 4 câmeras: chip 30% mais rápido,
 * na sintética só 18%). Resultado sintético com câmera configurada não fica salvo: tenta de novo em 2 min.
 * "Chip decodifica e codifica" (hw2) saiu do autoteste: 2× mais lento que o processador nos testes reais.
 */
async function encoderSelfTest({ retry = true } = {}) {
  if (OUTPUT_FORMAT !== "story") return;
  const file = path.join(STATE_DIR, "encoder.json");
  const key = `${AGENT_VERSION}|${FFMPEG_MAJOR}|${ENCODER_PREF}`;
  try {
    const saved = JSON.parse(await readFile(file, "utf8"));
    if (saved.key === key) {
      encoderInfo = saved;
      clipEncoder = saved.chosen;
      log(`codificador do clipe: ${clipEncoder} (autoteste salvo)`);
      return;
    }
  } catch {
    /* sem resultado salvo */
  }
  if (ENCODER_PREF === "sw") {
    encoderInfo = { key, chosen: "sw", note: "CLIP_ENCODER=sw" };
    return;
  }
  const dir = path.join(BUFFER_ROOT, "_enctest");
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  await mkdir(dir, { recursive: true });
  const sample = path.join(dir, "amostra.ts");
  const results = {};
  let source = "sintética";
  let rotation = 0;
  let minFrames = 70;
  try {
    const cam = cameras[0];
    let real = false;
    if (cam) {
      try {
        const segs = await snapshotWindow(cam.court_key, path.join(dir, "seg"));
        const list = path.join(dir, "list.txt");
        await writeFile(list, segs.map((f) => `file '${f}'`).join("\n"));
        await runFfmpeg(["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", sample], "amostra");
        const info = await probeVideo(sample);
        real = true;
        source = `câmera ${cam.court_key}${info ? ` (${info.width}×${info.height} ${info.fps} fps, ${info.window_s ?? "?"} s)` : ""}`;
        rotation = cam.rotation;
        minFrames = 0; // conferido contra o processador abaixo
      } catch (err) {
        log("autoteste: buffer ainda sem vídeo suficiente, usando amostra sintética:", err.message ?? err);
      }
    }
    if (!real) {
      await runFfmpeg(
        ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=20", "-t", "4",
          "-c:v", "libx264", "-preset", "ultrafast", "-g", "40", "-pix_fmt", "yuv420p", "-f", "mpegts", sample],
        "amostra",
        { low: true, timeoutMs: 60_000 },
      );
    }
    for (const mode of ["sw", "hw"]) {
      const out = path.join(dir, `${mode}.mp4`);
      const t = Date.now();
      try {
        await runFfmpeg(
          ["-hide_banner", "-loglevel", "error", "-y", ...ENCODERS[mode].dec, "-i", sample, ...clipOutputArgs(rotation, mode), out],
          `teste/${mode}`,
          { low: true, timeoutMs: 60_000 },
        );
        const ms = Date.now() - t;
        const pr = spawnSync(FFPROBE_BIN, ["-v", "error", "-count_packets", "-select_streams", "v:0",
          "-show_entries", "stream=width,height,codec_name,nb_read_packets", "-of", "json", out], { encoding: "utf8" });
        const st = JSON.parse(pr.stdout || "{}").streams?.[0] ?? {};
        const frames = Number(st.nb_read_packets) || 0;
        // vídeo real: o chip tem que entregar os mesmos quadros que o processador (tolerância de 2%)
        const need = minFrames || Math.max(1, Math.floor((results.sw?.frames ?? 1) * 0.98));
        const ok = st.codec_name === "h264" && st.width === 540 && st.height === 960 && frames >= need;
        results[mode] = ok ? { ok, ms, frames } : { ok, ms, frames, why: `${st.width}x${st.height} ${st.codec_name} ${frames} quadros` };
      } catch (err) {
        results[mode] = { ok: false, why: String(err.message ?? err) };
      }
    }
  } catch (err) {
    results.sample = { ok: false, why: String(err.message ?? err) };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
  const sw = results.sw?.ok ? results.sw.ms : Infinity;
  let chosen = "sw";
  if (results.hw?.ok && (ENCODER_PREF === "hw" || results.hw.ms <= sw * 0.8)) chosen = "hw";
  encoderInfo = { key, chosen, results, source, at: new Date().toISOString() };
  clipEncoder = chosen;
  const synthetic = source === "sintética";
  if (synthetic && cameras.length && retry) {
    setTimeout(() => void enqueueEncode(() => encoderSelfTest({ retry: false })).catch((e) => log("autoteste:", e.message ?? e)), 120_000);
  } else {
    await writeFile(file, JSON.stringify(encoderInfo)).catch(() => {});
  }
  log(`autoteste do codificador (${source}): ${JSON.stringify(results)} → ${chosen}`);
}

/** 1 frame perto do fim (o lance) → JPG pequeno. Só decodifica esse frame; o vídeo não é re-encodado. */
async function buildThumbnail(clipPath, thumbPath) {
  await runFfmpeg(
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-sseof",
      "-2",
      "-i",
      clipPath,
      "-frames:v",
      "1",
      "-vf",
      `scale=${THUMB_WIDTH}:-2`,
      "-q:v",
      "5",
      thumbPath,
    ],
    "thumb",
  );
}

/* ----------------------------------------------------------------- outbox */

/**
 * Cada clip vira <id>.mp4 (+ .jpg) + <id>.json no OUTBOX_DIR. O .json é escrito por último
 * (rename atômico): sem ele o clip não está completo e não é enviado.
 */
const entryPath = (id, ext) => path.join(OUTBOX_DIR, `${id}.${ext}`);

async function listOutbox() {
  const names = await readdir(OUTBOX_DIR).catch(() => []);
  const entries = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      entries.push(JSON.parse(await readFile(path.join(OUTBOX_DIR, name), "utf8")));
    } catch {
      // .json corrompido: some no próximo enforceOutboxLimit
    }
  }
  return entries.sort((a, b) => a.recorded_at.localeCompare(b.recorded_at));
}

async function removeEntry(id) {
  await Promise.all(["mp4", "jpg", "json"].map((ext) => rm(entryPath(id, ext), { force: true })));
}

async function outboxBytes(entries) {
  let total = 0;
  for (const e of entries) {
    for (const ext of ["mp4", "jpg"]) {
      total += await stat(entryPath(e.clip_id, ext)).then((s) => s.size, () => 0);
    }
  }
  return total;
}

/** Sem internet por dias: descarta os mais antigos pra não lotar o SD. */
async function enforceOutboxLimit() {
  const entries = await listOutbox();
  let total = await outboxBytes(entries);
  while (entries.length && total > OUTBOX_MAX_MB * 1048576) {
    const oldest = entries.shift();
    total -= await outboxBytes([oldest]);
    await removeEntry(oldest.clip_id);
    pushEvent("queue_drop", oldest.clip_id);
    log("outbox cheio — descartado", oldest.clip_id);
  }
}

/** Erro que não melhora tentando de novo (quadra apagada, payload inválido). */
class PermanentError extends Error {}

async function edgeFetch(pathname, init, timeoutMs = 120_000) {
  const res = await fetch(`${API_BASE}${pathname}`, {
    ...init,
    headers: { authorization: `Bearer ${EDGE_TOKEN}`, ...init.headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res;
}

async function uploadEntry(entry) {
  const slotRes = await edgeFetch("/edge/clips/upload-slot", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ court_key: entry.court_key, clip_id: entry.clip_id, recorded_at: entry.recorded_at, aspect: entry.aspect ?? "9:16" }),
  });
  if (!slotRes.ok) {
    const msg = `upload-slot ${slotRes.status}: ${await slotRes.text()}`;
    if ([400, 404, 409].includes(slotRes.status)) throw new PermanentError(msg);
    throw new Error(msg);
  }
  const slot = await slotRes.json();

  const putRes = await edgeFetch(slot.upload_url, {
    method: "PUT",
    headers: { "content-type": "video/mp4" },
    body: await readFile(entryPath(entry.clip_id, "mp4")),
  });
  // 409 = já subiu numa tentativa anterior que perdeu a resposta.
  if (!putRes.ok && putRes.status !== 409) {
    throw new Error(`put ${putRes.status}: ${await putRes.text()}`);
  }

  const thumb = await readFile(entryPath(entry.clip_id, "jpg")).catch(() => null);
  if (thumb) {
    const thumbRes = await edgeFetch(slot.thumbnail_url, {
      method: "PUT",
      headers: { "content-type": "image/jpeg" },
      body: thumb,
    }).catch((err) => ({ ok: false, status: 0, text: async () => String(err) }));
    if (!thumbRes.ok) log(`thumbnail ${thumbRes.status}: ${await thumbRes.text()}`);
  }
}

const RESERVE_UPLOAD_WINDOW_MS = 30 * 60_000;
let lastReserveLog = 0;

/** Envia a fila em ordem. Uma execução por vez; quem chama durante uma execução espera a mesma. */
function flushOutbox() {
  if (!flushing) {
    flushing = (async () => {
      const reserve = onReserve();
      let held = 0;
      for (const entry of await listOutbox()) {
        // No hotspot/4G da reserva só sobem replays dos últimos 30 min; a fila antiga espera a rede da arena.
        if (reserve && Date.parse(entry.recorded_at) < Date.now() - RESERVE_UPLOAD_WINDOW_MS) {
          held += 1;
          continue;
        }
        try {
          await uploadEntry(entry);
          await removeEntry(entry.clip_id);
          uploadFailures = 0;
          nextUploadAt = 0;
          pushEvent("clip_ok", entry.clip_id);
          log("enviado:", `${API_BASE}/replay/${entry.clip_id}`);
        } catch (err) {
          if (err instanceof PermanentError) {
            await removeEntry(entry.clip_id);
            pushEvent("clip_fail", `${entry.clip_id} ${err.message}`);
            log("descartado (erro permanente):", err.message);
            continue;
          }
          uploadFailures += 1;
          const delay = UPLOAD_BACKOFF_SEC[Math.min(uploadFailures - 1, UPLOAD_BACKOFF_SEC.length - 1)];
          nextUploadAt = Date.now() + delay * 1000;
          log(`upload falhou (${err.message ?? err}) — tenta de novo em ${delay}s`);
          break;
        }
      }
      if (held && Date.now() - lastReserveLog > 600_000) {
        lastReserveLog = Date.now();
        log(`rede reserva: ${held} replay(s) antigo(s) esperando a rede da arena (poupa dados)`);
      }
    })().finally(() => {
      flushing = null;
    });
  }
  return flushing;
}

function startUploadLoop() {
  setInterval(() => {
    if (Date.now() >= nextUploadAt) void flushOutbox();
  }, 5000);
}

/* ----------------------------------------------------------------- replay */

/* ----------------------------------------------------------------- replay
 * Fila: cada aperto aceito guarda o próprio trecho na hora (depois do post-roll) e espera a vez de gerar.
 * Dois botões quase juntos → os dois replays saem, um depois do outro. Recusa só:
 *   - mesma quadra de novo em < COOLDOWN_SEC (rajada/repetição do mesmo controle) → "cooldown";
 *   - REPLAY_QUEUE_MAX replays já esperando → "queue_full".
 */
const SNAP_ROOT = path.join(BUFFER_ROOT, "_fila");

/** Síncrono (sem await): quem chama decide a resposta pro ESP antes de qualquer outro aperto entrar. */
function replayRejection(courtHint) {
  if (!cameras.length) return "no_camera";
  const cam = camByCourt(resolveCourtKey(courtHint));
  if (!cam) return "no_camera";
  if (cam.paused) return "paused";
  if (Date.now() < (courtCooldownUntil.get(cam.court_key) ?? 0)) return "cooldown";
  if (replaysPending >= REPLAY_QUEUE_MAX) return "queue_full";
  return null;
}

/** Últimos replays: tempo total (aperto → pronto), espera na fila e geração — vai no heartbeat (painel). */
const clipTimes = [];
function clipStats() {
  const hourAgo = Date.now() - 3600_000;
  const last = clipTimes.filter((c) => c.at > hourAgo);
  if (!clipTimes.length) return { encoder: clipEncoder };
  const avg = (k) => (last.length ? Math.round(last.reduce((a, c) => a + c[k], 0) / last.length / 100) / 10 : null);
  const l = clipTimes[clipTimes.length - 1];
  return {
    encoder: clipEncoder,
    n_1h: last.length,
    avg_total_s: avg("total"),
    avg_encode_s: avg("encode"),
    avg_wait_s: avg("wait"),
    max_total_s: last.length ? Math.round(Math.max(...last.map((c) => c.total)) / 100) / 10 : null,
    last: { court: l.court, total_s: Math.round(l.total / 100) / 10, encode_s: Math.round(l.encode / 100) / 10, wait_s: Math.round(l.wait / 100) / 10, encoder: l.encoder, at: new Date(l.at).toISOString() },
  };
}

function enqueueEncode(fn) {
  const run = encodeChain.then(async () => {
    encodeRunning = true;
    try {
      return await fn();
    } finally {
      encodeRunning = false;
    }
  });
  encodeChain = run.catch(() => {});
  return run;
}

async function handleReplay(source = "api", courtHint = null, { quiet = false } = {}) {
  const why = replayRejection(courtHint);
  if (why) {
    if (!quiet) log(`replay ignorado (${why})`);
    return { ok: false, error: why === "no_camera" || why === "paused" ? why : "busy", reason: why };
  }
  const cam = camByCourt(resolveCourtKey(courtHint));
  const courtKey = cam.court_key;
  const rotation = cam.rotation;
  courtCooldownUntil.set(courtKey, Date.now() + COOLDOWN_SEC * 1000);
  replaysPending++;

  const t0 = Date.now();
  const clipId = randomUUID();
  const snapDir = path.join(SNAP_ROOT, clipId);
  pushEvent("press", `${source}:${courtKey}`);
  try {
    log(`replay trigger (${source}) court=${courtKey} — post-roll ${POST_ROLL_SEC}s · na fila: ${replaysPending}`);
    await new Promise((r) => setTimeout(r, POST_ROLL_SEC * 1000));
    const recordedAt = new Date().toISOString();
    const files = await snapshotWindow(courtKey, snapDir);
    const waited = Date.now();
    let encStart = 0;
    let encEnd = 0;
    let encMode = clipEncoder;
    let aspect = "9:16";
    await enqueueEncode(async () => {
      busy = true;
      encStart = Date.now();
      try {
        const mp4 = entryPath(clipId, "mp4");
        encMode = clipEncoder;
        // câmera removida a quente com este replay na fila: usa a do aperto, nunca a 1ª da lista
        const camNow = camExact(courtKey) ?? cam;
        aspect = OUTPUT_FORMAT === "story" ? normFormat(camNow?.format) : "16:9";
        await encodeClip(mp4, files, rotation, { audio: Boolean(camNow?.audio), crop: camNow?.crop, format: aspect });
        encEnd = Date.now();
        await buildThumbnail(mp4, entryPath(clipId, "jpg")).catch((err) => {
          log("thumbnail falhou (clip segue sem):", err.message ?? err);
        });
        const meta = { clip_id: clipId, court_key: courtKey, recorded_at: recordedAt, aspect };
        await writeFile(`${entryPath(clipId, "json")}.tmp`, JSON.stringify(meta));
        await rename(`${entryPath(clipId, "json")}.tmp`, entryPath(clipId, "json"));
        await enforceOutboxLimit();
      } finally {
        busy = false;
      }
    });
    clipTimes.push({ at: Date.now(), court: courtKey, total: Date.now() - t0, wait: encStart - waited, encode: encEnd - encStart, encoder: encMode });
    if (clipTimes.length > 50) clipTimes.shift();
    log(`clip pronto em ${((Date.now() - t0) / 1000).toFixed(1)}s (${courtKey}; fila ${((encStart - waited) / 1000).toFixed(1)}s, geração ${((encEnd - encStart) / 1000).toFixed(1)}s, ${encMode})`);
  } catch (err) {
    log("replay failed:", err.message ?? err);
    await removeEntry(clipId);
    pushEvent("clip_fail", `${courtKey}: ${String(err.message ?? err)}`);
    return { ok: false, error: String(err.message ?? err) };
  } finally {
    replaysPending--;
    await rm(snapDir, { recursive: true, force: true }).catch(() => {});
  }

  return { ok: true, clip_id: clipId, court_key: courtKey };
}

/** UI/teclado: espera a fila pra poder mostrar o link do clip. */
async function replayAndUpload(source, courtHint = null) {
  const result = await handleReplay(source, courtHint);
  if (!result.ok) return result;
  await flushOutbox();
  const court = result.court_key ?? defaultCourtKey();
  return {
    ...result,
    queued: existsSync(entryPath(result.clip_id, "json")),
    gallery: `${API_BASE}/quadra/${court}`,
    play: `${API_BASE}/replay/${result.clip_id}`,
  };
}

/* ------------------------------------------------------------------ serial */

/**
 * CH9102/CP210x: ao abrir a tty o kernel ergue DTR e o ESP32 fica em reset.
 * Por isso cada abertura da porta = 1 reinício do ESP (medido 16/12 com o firmware 1.1.0: reset POWERON, um só).
 * Qualquer OUTRO programa que abra a porta (stty -a, screen, minicom) deixa o ESP mudo até a vigia soltar (~35 s).
 * Herda o fd no python (stdio[3]) e zera DTR/RTS no mesmo file description.
 */
function releaseEspReset(fd) {
  if (typeof fd !== "number" || fd < 0) return;
  // Pulso RTS (como o esptool): libera o ESP do reset do auto-reset USB.
  const py = `
import fcntl, struct, time
TIOCMGET, TIOCMSET = 0x5415, 0x5418
DTR, RTS = 2, 4
fd = 3
def get():
    return struct.unpack("I", fcntl.ioctl(fd, TIOCMGET, struct.pack("I", 0)))[0]
def set(st):
    fcntl.ioctl(fd, TIOCMSET, struct.pack("I", st))
st = get()
set((st | RTS) & ~DTR)   # RTS alto, DTR baixo
time.sleep(0.1)
set(st & ~(DTR | RTS))   # os dois baixos → roda
time.sleep(0.05)
print(f"modem={hex(get())}", flush=True)
`;
  const r = spawnSync("/usr/bin/python3", ["-c", py], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe", fd],
  });
  const out = `${r.stdout || ""}${r.stderr || ""}`.trim();
  if (r.status !== 0) log("botão: falha ao soltar DTR/RTS:", out || `status=${r.status}`);
  else if (out) log("botão: reset USB", out);
}

/**
 * ESP32 via USB (Linux). Protocolo por linha:
 *   ESP32 → Pi: BTN | BTN <rf> | RF <rf> (learn) | HB
 *   Pi → ESP32: ACK, REC, OK, ERR, BUSY
 *   Debug: POST /local/serial-t manda "T"
 */
function startSerial() {
  if (!BUTTON_SERIAL) return;
  if (!IS_LINUX) {
    log("BUTTON_SERIAL só funciona no Linux — ignorado");
    return;
  }

  let reader = null;
  let portFd = -1;
  let retryTimer = null;
  // Vigia: porta aberta e o ESP mudo (travou, ficou preso em reset, ou a ponte USB travou) → recupera sozinho,
  // subindo de nível a cada 35 s sem HB: pulso no EN → reabrir a porta → reiniciar o USB do ESP (loop-ctl).
  // Esgotou: avisa (e-mail) e repete a escada a cada 5 min. Em campo não tem quem desplugue o ESP.
  const SILENT_MS = 35_000;
  const LADDER_REPEAT_MS = 5 * 60_000;
  let openedAt = 0;
  let rxBytes = 0;
  let lastRxAt = 0;
  let bootText = "";
  let gotHb = false;
  let recover = { step: 0, at: 0, exhausted: false };
  let missingSince = 0; // /dev/replay-button sumiu (USB caiu ou ficou desautorizado)
  let openedTarget = ""; // ttyACM0… que está aberto; o USB que volta pode vir como ttyACM1
  const target = () => {
    try {
      return realpathSync(BUTTON_SERIAL);
    } catch {
      return "";
    }
  };
  let lastUsbFixAt = 0;

  const send = (msg) => {
    if (portFd < 0) return;
    try {
      writeSync(portFd, `${msg}\n`);
    } catch (err) {
      log("botão: write falhou:", err.message);
    }
  };
  // expõe pro HTTP de debug (só 127.0.0.1)
  serialSend = send;

  // Gravar o firmware do ESP (0.18.0): o esptool precisa da porta só pra ele. pause() fecha sem reabrir e
  // a vigia fica quieta; resume() reabre (o que reinicia o ESP já com o firmware novo).
  let paused = false;
  serialControl = {
    // Quem fecha o fd é o destroy() do leitor (mesmo com autoClose:false), depois da leitura em andamento
    // terminar. NUNCA closeSync com leitor vivo: era um 2º close no mesmo número — já reaproveitado por outro
    // pipe — que fechava o pipe de outro processo (16/12: saída do `tailscale status` no resultado do esptool
    // e heartbeat travado). O ESP manda HB a cada 10 s: a leitura termina em até ~10 s; espera 15 s no máximo.
    pause: async () => {
      paused = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      const r = reader;
      reader = null; // antes do destroy: o "close" do leitor antigo não chama retry()
      const fd = portFd;
      portFd = -1;
      if (r) {
        if (!r.closed) {
          const stopped = new Promise((res) => r.once("close", () => res(true)));
          r.destroy();
          const ok = await Promise.race([stopped, new Promise((res) => setTimeout(() => res(false), 15_000))]);
          if (!ok) log("botão: a leitura da porta não terminou em 15 s (ESP mudo?) — gravando mesmo assim");
        }
      } else if (fd >= 0) {
        try {
          closeSync(fd); // sem leitor: ninguém mais fecha
        } catch {
          /* já fechado */
        }
      }
      wasConnected = false;
      log("botão: porta solta pra gravar o firmware do ESP");
    },
    resume: () => {
      paused = false;
      recover = { step: 0, at: 0, exhausted: false };
      open();
    },
  };

  /*
   * O LED do ESP é um só pra todos os controles. Ele acompanha UM replay por vez (o "dono": REC → OK/ERR);
   * os que entram enquanto isso vão pra fila em silêncio e saem na sequência.
   * O ESP manda "RF <código>" de TODO aperto que ouve — inclusive ocupado — e "BTN <código>" só quando está
   * livre. Por isso o aperto é aceito pela linha RF, e o BTN logo atrás (mesmo código) é só eco.
   */
  let espInFlight = false;
  let lastRfAccepted = { rf: "", at: 0 };
  const dropNotedUntil = new Map(); // fila cheia: 1 registro por aperto (a rajada do controle repete o código)
  const pressFromSerial = (rf, courtHint, viaRf) => {
    const why = replayRejection(courtHint);
    if (why) {
      if (why === "queue_full") {
        const key = courtHint ?? "?";
        if (Date.now() < (dropNotedUntil.get(key) ?? 0)) return;
        dropNotedUntil.set(key, Date.now() + 2000);
        log(`replay recusado: fila cheia (${REPLAY_QUEUE_MAX})`);
        pushEvent("queue_drop", `fila cheia: ${key}`);
      }
      if (!viaRf || !espInFlight) send(why === "no_camera" ? "ERR" : "BUSY");
      return;
    }
    if (viaRf) lastRfAccepted = { rf, at: Date.now() };
    const owner = !espInFlight;
    if (owner) {
      espInFlight = true;
      send("REC");
    }
    void handleReplay(rf ? `button:${rf}` : "button", courtHint).then((r) => {
      if (owner) {
        espInFlight = false;
        send(r.ok ? "OK" : r.error === "busy" ? "BUSY" : "ERR");
      }
      if (r.ok) void flushOutbox();
    });
  };

  let lastWhy = "";
  let wasConnected = false;
  let lastSerialEvAt = 0;
  const pushSerial = (type, detail) => {
    if (Date.now() - lastSerialEvAt < 15_000) return;
    lastSerialEvAt = Date.now();
    pushEvent(type, detail);
  };
  const retry = (why) => {
    if (stopping || retryTimer) return;
    // Sem ESP32 plugado isso roda a cada 3s; repetir a mesma linha só enche o journal.
    if (why && why !== lastWhy) log(`botão: ${why} — tentando de novo a cada 3s`);
    lastWhy = why ?? "";
    if (wasConnected) {
      wasConnected = false;
      if (!recover.step) pushSerial("serial_down", why || BUTTON_SERIAL);
    }
    // Com leitor, quem fecha o fd é o destroy() (quando a leitura em andamento terminar): nunca closeSync
    // junto — 2º close no mesmo número, já reaproveitado por outro processo (ver serialControl.pause).
    const r = reader;
    const fd = portFd;
    reader = null;
    portFd = -1;
    if (r) r.destroy();
    else if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        /* já fechado */
      }
    }
    if (paused) return; // gravando o firmware: quem reabre é o resume()
    retryTimer = setTimeout(() => {
      retryTimer = null;
      open();
    }, 3000);
  };

  const open = () => {
    if (!existsSync(BUTTON_SERIAL)) {
      if (!missingSince) missingSince = Date.now();
      return retry(`${BUTTON_SERIAL} não existe`);
    }
    missingSince = 0;
    // -hupcl: não derruba DTR ao fechar (evita reset do ESP32 a cada reconexão).
    const stty = spawnSync("stty", ["-F", BUTTON_SERIAL, "115200", "raw", "-echo", "-hupcl"], {
      encoding: "utf8",
    });
    if (stty.status !== 0) return retry(`stty falhou: ${stty.stderr?.trim()}`);

    // Um único open: createReadStream+WriteStream na path erguem DTR duas vezes e o ESP fica em reset.
    try {
      // O_NOCTTY: sem isso a porta vira o terminal do agent e, se o USB some, o kernel manda SIGHUP
      // pro agent (e pro sudo/loop-ctl que ele chamar) — derrubava o agent e o button-usb-reset no meio.
      portFd = openSync(BUTTON_SERIAL, fsConstants.O_RDWR | fsConstants.O_NOCTTY);
    } catch (err) {
      return retry(`open: ${err.message}`);
    }
    openedTarget = target();
    releaseEspReset(portFd);

    reader = createReadStream("", { fd: portFd, highWaterMark: 64, autoClose: false });
    let buf = "";
    let loggedFirst = false;
    lastWhy = "";
    wasConnected = true;
    espInFlight = false;
    openedAt = Date.now();
    rxBytes = 0;
    lastRxAt = 0;
    bootText = "";
    gotHb = false;
    log("botão conectado em", BUTTON_SERIAL);
    if (!recover.step) pushSerial("serial_up", BUTTON_SERIAL);

    reader.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      rxBytes += chunk.length;
      lastRxAt = Date.now();
      if (!gotHb && bootText.length < 600) bootText += text; // boot do ESP: vai pro log se ele não chegar ao 1º HB
      if (!loggedFirst) {
        loggedFirst = true;
        log("botão: rx", JSON.stringify(text.slice(0, 80)));
      }
      buf += text;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r/g, "").trim().toUpperCase();
        buf = buf.slice(nl + 1);
        if (line === "HB") {
          lastButtonHb = Date.now();
          if (!gotHb) {
            gotHb = true;
            log(`botão: 1º HB ${Date.now() - openedAt} ms depois de abrir a porta`);
          }
          if (recover.step) espRecovered();
          send("ACK");
          continue;
        }
        if (line.startsWith("INFO ")) {
          // firmware ≥ 1.1.0: INFO FW=1.1.0 UP=<s> RESET=<motivo> (no boot e a cada 60 s)
          noteEspInfo(line);
          continue;
        }
        if (line.startsWith("RF ") || line === "BTN" || line.startsWith("BTN ")) {
          lastButtonHb = Date.now();
          const fromRf = line.startsWith("RF ");
          const rf = fromRf
            ? line.slice(3).trim()
            : line.startsWith("BTN ")
              ? line.slice(4).trim()
              : "";
          if (rf) noteRf(rf, { learn: fromRf });

          // RF <code> = todo aperto ouvido (learn + disparo se mapeado). BTN / BTN <code> = disparo com o ESP livre.
          let courtHint = null;
          if (rf && buttonMap.has(rf)) courtHint = buttonMap.get(rf);
          else if (rf && buttonMap.size) {
            if (!fromRf) {
              log(`RF ${rf} sem mapa — ignorado`);
              pushRfIgnore(rf);
              send("ERR");
            } else {
              log(`RF ${rf} (learn, sem mapa)`);
            }
            continue;
          } else if (!rf && cameras.length > 1 && buttonMap.size) {
            log("BTN sem código com multi-cam — use controle RF mapeado");
            pushRfIgnore("");
            send("ERR");
            continue;
          } else if (fromRf && !rf) {
            continue;
          }

          if (fromRf) {
            // rajada do mesmo controle (ou repetição em < COOLDOWN_SEC): sem resposta, o ESP não espera nada aqui
            if (replayRejection(courtHint) === "cooldown") continue;
            pressFromSerial(rf, courtHint, true);
            continue;
          }
          // BTN do mesmo código que acabou de entrar pela linha RF: o ESP já recebeu REC
          if (rf && espInFlight && lastRfAccepted.rf === rf && Date.now() - lastRfAccepted.at < 3000) continue;
          pressFromSerial(rf, courtHint, false);
        }
      }
      if (buf.length > 256) buf = "";
    });
    // Só o leitor atual reage: o antigo, destruído no retry, ainda solta EBADF e fecharia a porta nova.
    const mine = reader;
    const onLost = (why) => {
      if (reader === mine) retry(why);
    };
    reader.on("error", (err) => onLost(`leitura: ${err.message}`));
    reader.on("close", () => onLost("porta fechou"));
    // USB some: a leitura da tty devolve EOF (sem erro); com autoClose:false não vem "close".
    reader.on("end", () => onLost("porta encerrou (USB saiu?)"));
  };

  const STEP_LABEL = ["", "pulso de reset no ESP", "reabrindo a porta", "reiniciando o USB do ESP"];
  const espRecovered = () => {
    const how = STEP_LABEL[recover.step] ?? "";
    log(`botão: ESP voltou (depois de: ${how})`);
    pushEvent("serial_up", `ESP voltou sozinho (${how})`);
    recover = { step: 0, at: 0, exhausted: false };
    buttonRecovering = false;
  };
  const watchdog = () => {
    if (stopping || paused) return;
    const now = Date.now();
    // A porta sumiu há 60 s (ex.: USB desautorizado e não religado): o loop-ctl religa a ponte do ESP.
    if (portFd < 0 && missingSince && now - missingSince > 60_000 && now - lastUsbFixAt > LADDER_REPEAT_MS) {
      lastUsbFixAt = now;
      log(`botão: ${BUTTON_SERIAL} sumiu há ${Math.round((now - missingSince) / 1000)} s — religando o USB do ESP`);
      void loopCtl("button-usb-reset", 30_000).then((r) => log(`botão: religar USB → ${r.out.trim() || `exit ${r.code}`}`));
      return;
    }
    if (portFd < 0) return;
    // O USB voltou com outro nome (ttyACM0 → ttyACM1) e o fd aberto é do que morreu: reabre.
    const t = target();
    if (t && openedTarget && t !== openedTarget) {
      retry(`porta mudou (${path.basename(openedTarget)} → ${path.basename(t)})`);
      return;
    }
    if (now - Math.max(lastButtonHb, openedAt, recover.at) < SILENT_MS) return;
    if (recover.step >= 3) {
      if (!recover.exhausted) {
        recover.exhausted = true;
        buttonRecovering = false; // agora sim: “botão sem sinal” (e-mail)
        log("botão: ESP não voltou com as 3 tentativas; repito a cada 5 min");
        pushEvent("serial_down", "ESP sem sinal depois de 3 tentativas — conferir cabo/ESP (repete a cada 5 min)");
      }
      if (now - recover.at < LADDER_REPEAT_MS) return;
      recover.step = 0;
    }
    const step = recover.step + 1;
    const silentS = Math.round((now - Math.max(lastButtonHb, openedAt)) / 1000);
    const rx = rxBytes ? `${rxBytes} bytes, último há ${Math.round((now - lastRxAt) / 1000)} s` : "nada recebido";
    log(`botão: ESP mudo há ${silentS} s desde a última ação (${rx}) — tentativa ${step}/3: ${STEP_LABEL[step]}`);
    if (step === 1 && bootText && !gotHb) log("botão: boot do ESP:", JSON.stringify(bootText.slice(0, 600)));
    if (!recover.exhausted) pushEvent("serial_down", `ESP sem sinal: tentativa ${step}/3 (${STEP_LABEL[step]})`);
    recover = { step, at: now, exhausted: recover.exhausted };
    if (!recover.exhausted) buttonRecovering = true;
    if (step === 1) releaseEspReset(portFd);
    else if (step === 2) retry("sem sinal: reabrindo a porta");
    else
      void loopCtl("button-usb-reset", 30_000).then((r) => {
        const out = r.out.trim();
        if (/uso: loop-ctl/.test(out)) log("botão: scripts da Pi antigos (sem button-usb-reset) — rode “Atualizar scripts”");
        else log(`botão: reiniciar USB → ${out || `exit ${r.code}`}`);
        // a tty some e volta: o leitor fecha e o retry reabre sozinho
      });
  };
  setInterval(watchdog, 5_000).unref?.();

  open();
}

/** Preenchido por startSerial; null se sem botão. */
let serialSend = null;
/** pause/resume da porta do ESP (preenchido por startSerial) — usado pelo comando esp_flash. */
let serialControl = null;

/* --------------------------------------------------------------- remoto */
/*
 * Comandos do painel chegam na resposta do heartbeat (a Pi não aceita conexão de entrada).
 * Ações de root passam por /opt/replay/bin/loop-ctl (sudoers restrito, subcomandos fixos).
 */
const LOOP_CTL = "/opt/replay/bin/loop-ctl";
const STATE_DIR = path.dirname(OUTBOX_DIR);
let runningCommands = false;

function runProc(cmd, args, { timeoutMs = 60_000, input } = {}) {
  return new Promise((resolve) => {
    let out = "";
    let proc;
    try {
      proc = spawn(cmd, args, { stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({ code: -1, out: String(err.message ?? err) });
      return;
    }
    // Sempre resolve (0.18.2): "close" espera os pipes fecharem e, se um pipe ficar preso (16/12: travou o
    // heartbeat inteiro esperando o `tailscale status`), não viria nunca. Saiu ou estourou o tempo → resolve.
    let done = false;
    let grace = null;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ code: code ?? -1, out });
    };
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      grace = setTimeout(() => finish(-1), 2000);
    }, timeoutMs);
    proc.stdout.on("data", (d) => (out += d));
    proc.stderr.on("data", (d) => (out += d));
    proc.on("error", (err) => {
      out += String(err.message ?? err);
      grace ??= setTimeout(() => finish(-1), 2000);
    });
    if (input) proc.stdin.end(input);
    proc.on("exit", (code) => {
      // o "close" normal vem em milissegundos; 10 s cobre o loop de eventos ocupado (spawnSync do heartbeat)
      clearTimeout(grace);
      grace = setTimeout(() => finish(code), 10_000);
    });
    proc.on("close", (code) => finish(code));
  });
}

/** LOOP_CTL_DEV (só teste no notebook): script node no lugar do `sudo loop-ctl`. Na Pi não existe. */
const ctlProc = (args, opts) =>
  process.env.LOOP_CTL_DEV ? runProc(process.execPath, [process.env.LOOP_CTL_DEV, ...args], opts) : runProc("sudo", ["-n", LOOP_CTL, ...args], opts);
const loopCtl = (sub, timeoutMs = 90_000, input) => ctlProc([sub], { timeoutMs, input });

/** Senha "" ou "***" no painel = usar a que a Pi já tem pra esse IP (cameras.json ou teste recente). */
async function knownCamPassword(ip) {
  const pick = (rtsp) => {
    const m = String(rtsp ?? "").match(/^rtsps?:\/\/([^:/@\s]+):([^@\s]+)@/i);
    return m ? { user: decodeURIComponent(m[1]), password: decodeURIComponent(m[2]) } : null;
  };
  const cfg = await readCamerasFile().catch(() => ({ cameras: [] }));
  const cam = (cfg.cameras || []).find((c) => rtspHost(c.rtsp) === ip);
  return (cam && pick(cam.rtsp)) || pick((await readTested())[ip]?.rtsp);
}
const redactRtsp = (s) => String(s).replace(/(rtsps?:\/\/[^:/@\s]+):[^@\s]+@/gi, "$1:***@");

async function commandFile(id, name, body, type) {
  const res = await edgeFetch(`/edge/commands/${id}/files/${encodeURIComponent(name)}`, {
    method: "PUT",
    headers: { "content-type": type },
    body,
  });
  if (!res.ok) throw new Error(`upload ${name} ${res.status}`);
}

async function commandResult(id, ok, output) {
  // Rede piscando bem na hora (ex.: o Tailscale reconfigurando rotas) não pode deixar o comando “Aplicando…” no painel.
  const body = JSON.stringify({ ok, output: String(output ?? "").slice(0, 16_000) });
  for (const wait of [0, 2_000, 5_000, 15_000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await edgeFetch(`/edge/commands/${id}/result`, { method: "POST", headers: { "content-type": "application/json" }, body });
      if (res.status < 500) return; // 4xx (comando vencido/desconhecido) não melhora tentando de novo
      log("resultado do comando: HTTP", res.status);
    } catch (err) {
      log("resultado do comando não enviado:", err.message ?? err);
    }
  }
}

/** Foto de cada câmera: do buffer (sem nova conexão RTSP); sem buffer, direto do RTSP. */
async function snapshotCameras(id) {
  const lines = [];
  for (const cam of cameras) {
    if (cam.paused) {
      lines.push(`${cam.court_key}: pausada`);
      continue;
    }
    const out = path.join(STATE_DIR, `snap-${cam.court_key.replace(/[^\w.-]+/g, "_")}.jpg`);
    let src = null;
    try {
      const segs = await listSegmentsNewestFirst(cam.court_key);
      src = segs[1] ?? segs[0] ?? null; // o mais novo pode estar sendo escrito
    } catch {
      /* sem buffer */
    }
    const input = src ? ["-i", src.full] : cam.rtsp ? ["-rtsp_transport", cam.transport || "tcp", "-timeout", "8000000", "-i", cam.rtsp] : null;
    if (!input) {
      lines.push(`${cam.court_key}: sem buffer e sem RTSP (testsrc)`);
      continue;
    }
    const r = await runProc(FFMPEG_BIN, ["-hide_banner", "-loglevel", "error", "-y", ...input, "-frames:v", "1", "-vf", "scale=960:-2", "-q:v", "4", out], { timeoutMs: 25_000 });
    if (r.code !== 0 || !existsSync(out)) {
      lines.push(`${cam.court_key}: falhou (${redactRtsp(r.out).trim().split("\n").pop() || `exit ${r.code}`})`);
      continue;
    }
    await commandFile(id, `${cam.court_key.replace(/[^\w.-]+/g, "_")}.jpg`, readFileSync(out), "image/jpeg");
    await rm(out, { force: true });
    lines.push(`${cam.court_key}: ok (${src ? "buffer" : "RTSP direto"})`);
  }
  return { ok: lines.some((l) => l.includes(": ok")), text: lines.join("\n") || "nenhuma câmera configurada" };
}

/* ------------------------------------------- câmeras pelo painel (scan/teste) */

/** RTSP testado pelo painel (com senha) fica só na Pi: o "Gravar câmeras" manda `user:***@ip` e ele completa. */
const TESTED_FILE = path.join(STATE_DIR, "tested-cams.json");
const TESTED_TTL_MS = 24 * 3600_000;
const RTSP_PATHS = {
  hikvision: ["/Streaming/Channels/102", "/Streaming/Channels/101"],
  dahua: ["/cam/realmonitor?channel=1&subtype=1", "/cam/realmonitor?channel=1&subtype=0"],
  generic: ["/stream1", "/live/ch0", "/h264/ch1/sub/av_stream", "/onvif1"],
};

/* ------------------------------------------- leitura do stream (resolução, fps, codec, GOP) */

const FFPROBE_BIN = (() => {
  const sib = FFMPEG_BIN ? FFMPEG_BIN.replace(/ffmpeg(\.exe)?$/i, "ffprobe$1") : "";
  return sib && sib !== FFMPEG_BIN && existsSync(sib) ? sib : "ffprobe";
})();

const fpsOf = (s) => {
  const [n, d] = String(s ?? "").split("/").map(Number);
  return n && d ? n / d : n || 0;
};

/**
 * Lê ~N s de vídeo e resume: codec, resolução, fps, intervalo entre quadros-chave e bitrate.
 * input = RTSP (abre uma sessão a mais na câmera) ou segmentos do buffer (concat:a.ts|b.ts, sem tocar na câmera).
 */
async function probeVideo(input, { rtsp = false, seconds = 8 } = {}) {
  const pre = rtsp ? ["-rtsp_transport", "tcp", "-timeout", "8000000"] : [];
  const r = await runProc(
    FFPROBE_BIN,
    ["-v", "error", ...pre, "-i", input, "-select_streams", "v:0", ...(rtsp ? ["-read_intervals", `%+${seconds}`] : []),
      "-show_entries", "stream=codec_name,profile,width,height,avg_frame_rate,r_frame_rate:packet=flags,size", "-of", "json"],
    { timeoutMs: (seconds + 20) * 1000 },
  );
  let j;
  try {
    j = JSON.parse(r.out.slice(r.out.indexOf("{")));
  } catch {
    return null;
  }
  const st = j.streams?.[0];
  if (!st) return null;
  // Conta quadros na ordem do arquivo (os segmentos do buffer zeram o relógio a cada arquivo, então
  // tempo absoluto não serve): GOP = quadros entre quadros-chave ÷ fps.
  const pk = (j.packets || []).map((p) => ({ k: String(p.flags || "").includes("K"), s: Number(p.size) || 0 }));
  const sane = (v) => (v > 0 && v <= 60 ? v : 0); // algumas câmeras anunciam 90000/1 no RTSP
  const fps = sane(fpsOf(st.avg_frame_rate)) || sane(fpsOf(st.r_frame_rate));
  const span = fps ? pk.length / fps : 0;
  const keyIdx = pk.map((p, i) => (p.k ? i : -1)).filter((i) => i >= 0);
  const gaps = fps ? keyIdx.slice(1).map((v, i) => (v - keyIdx[i]) / fps).sort((a, b) => a - b) : [];
  const keys = keyIdx;
  return {
    codec: st.codec_name || "",
    profile: st.profile || "",
    width: st.width || 0,
    height: st.height || 0,
    fps: Math.round(fps * 10) / 10,
    gop_s: gaps.length ? Math.round(gaps[Math.floor(gaps.length / 2)] * 10) / 10 : keys.length === 1 && span ? -Math.round(span) : null,
    kbps: span ? Math.round(pk.reduce((a, p) => a + p.s, 0) * 8 / span / 1000) : null,
    window_s: Math.round(span),
  };
}

/** Faixa de áudio de um arquivo do buffer: { codec, sample_rate } ou null (sem som). */
async function probeAudio(input) {
  const r = await runProc(FFPROBE_BIN, ["-v", "error", "-i", input, "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate", "-of", "json"], {
    timeoutMs: 15_000,
  });
  try {
    const st = JSON.parse(r.out.slice(r.out.indexOf("{"))).streams?.[0];
    return st ? { codec: st.codec_name || "", sample_rate: Number(st.sample_rate) || 0 } : null;
  } catch {
    return null;
  }
}

/** Stream de cada câmera a partir dos últimos segmentos do buffer (não abre sessão nova na câmera). */
async function probeBuffers() {
  const out = {};
  for (const cam of cameras) {
    try {
      const segs = (await listSegmentsNewestFirst(cam.court_key)).slice(1, 6).reverse(); // pula o que está sendo escrito
      if (segs.length < 2) continue;
      const input = `concat:${segs.map((s) => s.full).join("|")}`;
      const info = await probeVideo(input);
      // som ligado: diz se a câmera está mandando áudio de fato (câmera sem microfone = buffer só com vídeo)
      if (info && cam.audio) info.audio = await probeAudio(input);
      if (info) out[cam.court_key] = info;
    } catch {
      /* câmera sem buffer agora */
    }
  }
  return out;
}

async function readTested() {
  try {
    const all = JSON.parse(await readFile(TESTED_FILE, "utf8"));
    const now = Date.now();
    return Object.fromEntries(Object.entries(all).filter(([, v]) => now - Date.parse(v.at) < TESTED_TTL_MS));
  } catch {
    return {};
  }
}

function rtspFailure(out) {
  const t = String(out).toLowerCase();
  if (/\b401\b|unauthorized/.test(t)) return { stop: true, reason: "usuário ou senha errados (parei aqui pra não bloquear a conta da câmera)" };
  if (/\b40[34]\b|\b454\b|not found|describe failed|invalid data/.test(t)) return { stop: false, reason: "caminho RTSP não existe nessa câmera" };
  if (/connection refused/.test(t)) return { stop: true, reason: "câmera recusou a porta RTSP (RTSP desligado ou porta diferente)" };
  if (/no route|network is unreachable/.test(t)) return { stop: true, reason: "sem rota até esse IP (câmera fora da faixa da porta das câmeras)" };
  return { stop: true, reason: "câmera não respondeu (desligada, IP errado ou cabo)" };
}

async function testCamera(id, args) {
  const ip = String(args.ip ?? "").trim();
  if (!/^(\d{1,3})(\.\d{1,3}){3}$/.test(ip) || ip.split(".").some((n) => Number(n) > 255)) throw new Error("IP inválido");
  const port = Number(args.port ?? 554) || 554;
  if (port < 1 || port > 65535) throw new Error("porta inválida");
  const user = String(args.user ?? "");
  const pass = String(args.password ?? "");
  if (!user || user.length > 64 || pass.length > 64) throw new Error("usuário/senha inválidos");
  const custom = String(args.path ?? "").trim();
  if (custom && (!custom.startsWith("/") || /\s/.test(custom) || custom.length > 200)) throw new Error("caminho inválido (começa com /)");
  const brand = String(args.brand ?? "auto");
  const paths = custom ? [custom] : RTSP_PATHS[brand === "intelbras" ? "dahua" : brand] ?? [...RTSP_PATHS.hikvision, ...RTSP_PATHS.dahua, ...RTSP_PATHS.generic];
  const auth = `${encodeURIComponent(user)}:${encodeURIComponent(pass)}@`;
  const out = path.join(STATE_DIR, `test-${ip}.jpg`);
  const tried = [];
  for (const p of paths) {
    const url = `rtsp://${auth}${ip}${port === 554 ? "" : `:${port}`}${p}`;
    await rm(out, { force: true });
    const r = await runProc(FFMPEG_BIN, ["-hide_banner", "-loglevel", "error", "-y", "-rtsp_transport", "tcp", "-timeout", "8000000", "-i", url, "-frames:v", "1", "-vf", "scale=960:-2", "-q:v", "4", out], { timeoutMs: 20_000 });
    if (r.code === 0 && existsSync(out)) {
      const tested = await readTested();
      tested[ip] = { rtsp: url, at: new Date().toISOString() };
      await writeFile(TESTED_FILE, JSON.stringify(tested), { mode: 0o600 });
      await commandFile(id, `camera-${ip.replace(/\./g, "-")}.jpg`, readFileSync(out), "image/jpeg");
      await rm(out, { force: true });
      const stream = await probeVideo(url, { rtsp: true }).catch(() => null);
      return { ok: true, text: JSON.stringify({ ok: true, ip, path: p, rtsp: redactRtsp(url), tried: [...tried, p], stream }) };
    }
    const f = rtspFailure(r.out);
    tried.push(p);
    if (f.stop) return { ok: false, text: JSON.stringify({ ok: false, ip, reason: f.reason, tried }) };
  }
  return { ok: false, text: JSON.stringify({ ok: false, ip, reason: "nenhum caminho RTSP conhecido funcionou — informe o caminho da câmera", tried }) };
}

async function scanCameras() {
  const r = await loopCtl("scan-cams", 150_000);
  let data;
  try {
    data = JSON.parse(r.out.slice(r.out.indexOf("{")));
  } catch {
    return { ok: false, text: JSON.stringify({ ok: false, reason: redactRtsp(r.out).trim().slice(-400) || `exit ${r.code}` }) };
  }
  const current = cameras.map((c) => ({ court_key: c.court_key, ip: rtspHost(c.rtsp), mac: c.mac }));
  const devices = (data.devices || []).map((d) => {
    const mac = normMac(d.mac);
    const used = current.find((c) => (c.ip && (d.ips || [d.ip]).includes(c.ip)) || (mac && c.mac === mac));
    return {
      ip: d.ip,
      mac: mac || null,
      vendor: d.vendor || "",
      label: d.label || "",
      brand: d.brand_guess || "",
      likely_camera: Boolean(d.likely_camera),
      in_subnet: Boolean(d.in_subnet),
      ports: d.ports || [],
      configured_as: used?.court_key ?? null,
      activated: d.sadp ? d.sadp.activated !== false : null,
    };
  });
  return { ok: true, text: JSON.stringify({ ok: true, networks: data.networks || [], devices, errors: data.errors || [] }) };
}

async function readCamerasFile() {
  return JSON.parse(await readFile(CAMERAS_JSON, "utf8"));
}

/** Config nova do painel vem com senhas mascaradas (***): recupera da config atual ou de um teste recente. */
function restorePasswords(next, current, tested = {}) {
  const byKey = new Map((current.cameras || []).map((c) => [c.court_key, c]));
  const byHost = new Map((current.cameras || []).map((c) => [rtspHost(c.rtsp || ""), c]));
  for (const cam of next.cameras) {
    if (typeof cam.rtsp !== "string" || !/:\*\*\*@/.test(cam.rtsp)) continue;
    const host = rtspHost(cam.rtsp);
    const old = byKey.get(cam.court_key) || byHost.get(host) || (tested[host] && { rtsp: tested[host].rtsp });
    const pass = old && (String(old.rtsp).match(/^rtsps?:\/\/[^:/@\s]+:([^@\s]+)@/i) || [])[1];
    if (!pass) throw new Error(`senha de ${cam.court_key} não encontrada na config atual — mande o RTSP completo`);
    cam.rtsp = cam.rtsp.replace(":***@", `:${pass}@`);
  }
  return next;
}

async function runCommand(cmd) {
  const { id, type, args = {} } = cmd;
  log(`comando remoto ${type} (${id})`);
  try {
    switch (type) {
      case "diag": {
        const r = await loopCtl("diag", 60_000);
        const health = JSON.stringify({ agent_version: AGENT_VERSION, ...netSummary(), cameras: cameras.map((c) => ({ court_key: c.court_key, ip: c.rtsp ? rtspHost(c.rtsp) : null, mac: c.mac || null })) }, null, 2);
        const text = `${health}\n${redactRtsp(r.out)}`;
        await commandFile(id, "diag.txt", text, "text/plain; charset=utf-8");
        return commandResult(id, r.code === 0, text.slice(0, 6000));
      }
      case "snapshot": {
        const r = await snapshotCameras(id);
        return commandResult(id, r.ok, r.text);
      }
      case "restart_agent":
      case "reboot":
      case "net_restart":
      case "net_reset_eth": {
        const sub = { restart_agent: "restart-agent", reboot: "reboot", net_restart: "net-restart", net_reset_eth: "eth-cams" }[type];
        // reinício de propósito: deixa os replays já aceitos terminarem antes (até 40 s)
        if (type === "restart_agent" || type === "reboot") await waitReplays(40_000);
        const r = await loopCtl(sub);
        return commandResult(id, r.code === 0, r.out || `exit ${r.code}`);
      }
      case "update_agent": {
        const res = await edgeFetch("/edge/agent", { method: "GET", headers: {} });
        if (!res.ok) throw new Error(`/edge/agent ${res.status}`);
        const pkg = await res.json();
        const sha = createHash("sha256").update(pkg.source).digest("hex");
        if (sha !== pkg.sha256) throw new Error("hash do agent não confere");
        const mine = createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url), "utf8").replace(/\r/g, "")).digest("hex");
        if (mine === pkg.sha256) return commandResult(id, true, `já está no agent ${pkg.version} (igual ao da nuvem)`);
        await writeFile(path.join(STATE_DIR, "agent.new.mjs"), pkg.source, { mode: 0o600 });
        await waitReplays(40_000);
        const r = await loopCtl("install-agent");
        return commandResult(id, r.code === 0, `${AGENT_VERSION} → ${pkg.version}\n${r.out}`);
      }
      case "wifi_list": {
        // Redes Wi‑Fi salvas na Pi (NetworkManager). Só leitura, sem root; senha nunca sai daqui.
        return commandResult(id, true, JSON.stringify({ ok: true, networks: savedWifi() }));
      }
      case "wifi_edit": {
        // Trocar a senha ou esquecer uma rede salva (painel › Rede e Wi‑Fi). JSON no stdin do loop-ctl (senha fora do argv/log).
        // "switch" (0.18.0): conecta agora e volta sozinha pra rede anterior se a nova não tiver internet em 60 s.
        const action = ["forget", "password", "switch"].includes(args.action) ? args.action : null;
        const uuid = String(args.uuid ?? "");
        if (!action || !/^[0-9a-f-]{8,64}$/i.test(uuid)) throw new Error("pedido inválido");
        const password = String(args.password ?? "");
        if (action === "password" && (password.length < 8 || password.length > 63)) throw new Error("senha WPA tem de 8 a 63 caracteres");
        const r = await loopCtl("wifi-edit", action === "switch" ? 200_000 : 30_000, JSON.stringify({ action, uuid, password }));
        if (action === "switch") hbSoon?.(1); // rede nova (ou a volta): o painel vê logo
        if (r.code === 0) return commandResult(id, true, r.out.trim());
        const old = /uso: loop-ctl/.test(r.out);
        return commandResult(id, false, old ? "os scripts da Pi são antigos: rode “Atualizar scripts” e tente de novo" : r.out.trim() || `exit ${r.code}`);
      }
      case "esp_flash": {
        // Firmware do botão vindo do deploy (0.18.0): baixa, confere o hash, solta a porta, o loop-ctl grava com o
        // esptool (instala pelo apt na 1ª vez), reabre a porta e espera o ESP voltar dizendo a versão nova.
        if (!BUTTON_SERIAL || !serialControl) throw new Error("esta Pi não tem ESP configurado (BUTTON_SERIAL)");
        const res = await edgeFetch("/edge/firmware", { method: "GET", headers: {} }, 60_000);
        if (!res.ok) throw new Error(`/edge/firmware ${res.status}`);
        const fw = await res.json();
        const bin = Buffer.from(String(fw.b64 ?? ""), "base64");
        if (!bin.length || createHash("sha256").update(bin).digest("hex") !== fw.sha256) throw new Error("hash do firmware não confere");
        const before = espInfo?.fw ?? "antigo (sem versão)";
        if (espInfo?.fw === fw.version && !args.force) return commandResult(id, true, `o ESP já está no firmware ${fw.version}`);
        await waitReplays(40_000);
        await writeFile(path.join(STATE_DIR, "esp.bin"), bin, { mode: 0o600 });
        buttonRecovering = true; // sem aviso de "botão sem sinal" enquanto grava
        await serialControl.pause();
        await new Promise((r) => setTimeout(r, 500));
        let r;
        try {
          r = await loopCtl("esp-flash", 420_000);
        } finally {
          espInfo = null;
          serialControl.resume();
        }
        const t0 = Date.now();
        while (Date.now() - t0 < 30_000 && !espInfo) await new Promise((res2) => setTimeout(res2, 500));
        buttonRecovering = false;
        const now = espInfo?.fw ?? null;
        const ok = r.code === 0 && now === fw.version;
        const old = /uso: loop-ctl/.test(r.out);
        // o que o esptool disse: do log que o loop-ctl grava (16/12 a saída do sudo veio misturada com outro processo)
        const flog = await readFile("/var/lib/loop-ctl/esp-flash.log", "utf8").catch(() => "");
        const said = flog
          .split("\n")
          .filter((l) => /Chip is|MAC:|Wrote|verified|Hard resetting|rror|Failed|fatal|tentativa/.test(l))
          .slice(-12)
          .join("\n");
        const head = old
          ? "os scripts da Pi são antigos: rode “Atualizar scripts” e tente de novo"
          : ok
            ? `firmware do ESP: ${before} → ${fw.version} (o ESP voltou com a versão nova)`
            : r.code === 0
              ? `gravou, mas o ESP voltou dizendo ${now ?? "nada"} (esperado ${fw.version})`
              : `falhou ao gravar (${before} continua)`;
        return commandResult(id, ok, `${head}${old ? "" : ` (loop-ctl saiu com ${r.code})`}\n${said || r.out.trim().slice(-600)}`);
      }
      case "live": {
        if (args.action === "link") {
          // só o link pra assistir (o site mostra o "Ao vivo"): a transmissão segue sem piscar
          if (!live) return commandResult(id, false, JSON.stringify({ ok: false, reason: "não tem live no ar nesta Pi" }));
          live.watch_url = String(args.watch_url ?? "");
          await liveSave();
          setTimeout(() => hbSoon?.(1), 500);
          return commandResult(id, true, JSON.stringify({ ok: true, link: true }));
        }
        const r = args.action === "stop" ? (await liveStop("pelo painel"), { ok: true, stopped: true }) : await liveStart(args);
        // painel vê o novo estado em segundos: ligada conta como "no ar" depois de 5 s transmitindo
        setTimeout(() => hbSoon?.(1), args.action === "stop" ? 500 : 6_500);
        return commandResult(id, r.ok, JSON.stringify(r));
      }
      case "tailscale_subnet": {
        // Pi vira ponte do Tailscale pra rede das câmeras (4via6). Quem escolhe o número da Pi é a nuvem.
        const a = { action: args.action === "off" ? "off" : "on", site: Number(args.site) || 0, cidr: String(args.cidr ?? "") };
        const r = await loopCtl("ts-subnet", 60_000, JSON.stringify(a));
        if (/uso: loop-ctl/.test(r.out)) {
          return commandResult(id, false, "os scripts da Pi são antigos: rode “Atualizar scripts” e tente de novo");
        }
        let res = null;
        try {
          res = JSON.parse(r.out.slice(r.out.indexOf("{")));
        } catch {
          /* saída inesperada: vai crua */
        }
        if (res?.ok) {
          await writeFile(TS_STATE_FILE(), JSON.stringify(res.on ? { on: true, site: res.site, cidr: res.cidr, prefix: res.prefix } : { on: false }));
          tsCache = { at: 0, value: null };
        }
        return commandResult(id, Boolean(res?.ok), res ? JSON.stringify(res) : r.out || `exit ${r.code}`);
      }
      case "wifi_save": {
        // Salva a rede SEM trocar (ex.: senha nova da arena antes de ela mudar). Senha não vai pro log.
        const ssid = String(args.ssid ?? "");
        const password = String(args.password ?? "");
        if (!ssid.trim() || Buffer.byteLength(ssid) > 32) throw new Error("nome da rede inválido");
        if (password && (password.length < 8 || password.length > 63)) throw new Error("senha WPA tem de 8 a 63 caracteres");
        await writeFile(path.join(STATE_DIR, "wifi.new.json"), JSON.stringify({ ssid, password, role: args.role === "reserva" ? "reserva" : "arena" }), { mode: 0o600 });
        const r = await loopCtl("wifi-save");
        return commandResult(id, r.code === 0, r.out || `exit ${r.code}`);
      }
      case "update_tools": {
        // Scripts de sistema (vigia de rede, helper) vindos da nuvem; o loop-guard (não atualizável) desfaz se a Pi perder a internet.
        const res = await edgeFetch("/edge/tools", { method: "GET", headers: {} });
        if (!res.ok) throw new Error(`/edge/tools ${res.status}`);
        const pkg = await res.json();
        const dir = path.join(STATE_DIR, "tools.new");
        await rm(dir, { recursive: true, force: true });
        await mkdir(dir, { recursive: true, mode: 0o700 });
        for (const f of pkg.files || []) {
          if (!/^[a-z0-9][a-z0-9._-]{0,60}$/i.test(f.name)) throw new Error(`nome inválido: ${f.name}`);
          if (createHash("sha256").update(f.source).digest("hex") !== f.sha256) throw new Error(`hash de ${f.name} não confere`);
          await writeFile(path.join(dir, f.name), f.source, { mode: 0o600 });
        }
        const r = await loopCtl("install-tools", 120_000);
        return commandResult(id, r.code === 0, `${pkg.version || ""}\n${r.out}`.trim());
      }
      case "scan_cameras": {
        const r = await scanCameras();
        return commandResult(id, r.ok, r.text);
      }
      case "test_camera": {
        const r = await testCamera(id, args);
        return commandResult(id, r.ok, r.text);
      }
      case "rf_learn": {
        // Escuta o próximo botão apertado (até 60 s) e devolve o código — o painel associa à quadra.
        if (!BUTTON_SERIAL) throw new Error("esta Pi não tem receptor de botão configurado (BUTTON_SERIAL)");
        if (Date.now() - lastButtonHb > BUTTON_HB_TIMEOUT_MS) {
          return commandResult(id, false, JSON.stringify({ ok: false, reason: "receptor do botão (ESP) sem sinal — confira o USB do ESP na Pi" }));
        }
        const start = Date.now();
        const before = recentRf[0];
        while (Date.now() - start < 60_000) {
          const n = recentRf[0];
          if (n && n !== before) {
            const mapped = buttonMap.get(n.rf) ?? null;
            return commandResult(id, true, JSON.stringify({ ok: true, rf: n.rf, court_key: mapped }));
          }
          await new Promise((r) => setTimeout(r, 300));
        }
        return commandResult(id, false, JSON.stringify({ ok: false, reason: "nenhum botão apertado em 60 s" }));
      }
      case "camera_config": {
        // Ativar (Hikvision nunca usada), mudar IP e ajustar o vídeo pra Pi — loop_camcfg.py como root (IP temporário).
        const a = { ...args };
        if (!a.password || a.password === "***") {
          const known = await knownCamPassword(a.ip);
          if (!known) return commandResult(id, false, JSON.stringify({ ok: false, reason: "informe a senha da câmera", steps: [] }));
          a.user = known.user;
          a.password = known.password;
        }
        const r = await loopCtl("camcfg", 250_000, JSON.stringify(a));
        let res;
        try {
          res = JSON.parse(r.out.slice(r.out.indexOf("{")));
        } catch {
          res = { ok: false, reason: redactRtsp(r.out).trim().slice(-300) || `exit ${r.code}`, steps: [] };
        }
        return commandResult(id, Boolean(res.ok), JSON.stringify(res));
      }
      case "bench_clip": {
        const r = await benchClip(id, args);
        return commandResult(id, r.ok, r.text);
      }
      case "trigger_clip": {
        const key = String(args.court_key ?? "").trim();
        if (key && !cameras.some((c) => c.court_key === key)) throw new Error(`quadra ${key} não tem câmera nesta Pi`);
        const r = await replayAndUpload("painel", key || null);
        if (!r.ok) {
          const why =
            r.reason === "cooldown"
              ? `essa quadra acabou de gravar um replay — tente em ${COOLDOWN_SEC} s`
              : r.reason === "paused"
                ? "essa câmera está pausada no painel"
                : r.reason === "queue_full"
                ? `fila cheia (${REPLAY_QUEUE_MAX} replays esperando) — tente em alguns segundos`
                : r.error === "no_camera"
                  ? "sem câmera"
                  : r.error;
          return commandResult(id, false, JSON.stringify({ ok: false, reason: why }));
        }
        return commandResult(id, true, JSON.stringify({ ok: true, clip_id: r.clip_id, court_key: r.court_key, enviado: !r.queued }));
      }
      case "get_cameras": {
        const cfg = await readCamerasFile();
        for (const c of cfg.cameras || []) if (c.rtsp) c.rtsp = redactRtsp(c.rtsp);
        // streams = leitura do que está chegando agora (fica fora do arquivo; o painel não grava isso de volta)
        return commandResult(id, true, JSON.stringify({ ...cfg, streams: await probeBuffers() }, null, 2));
      }
      case "set_cameras": {
        const next = args.config;
        if (!next || !Array.isArray(next.cameras) || !next.cameras.length) throw new Error("config sem câmeras");
        const merged = restorePasswords(JSON.parse(JSON.stringify(next)), await readCamerasFile().catch(() => ({ cameras: [] })), await readTested());
        await writeFile(path.join(STATE_DIR, "cameras.new.json"), `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 });
        // 0.16.0: "hot" = grava sem reiniciar o agent. loop-ctl antigo ignora o "hot" e reinicia (como antes).
        const r = await ctlProc(["put-cameras", "hot"], { timeoutMs: 90_000 });
        if (r.code !== 0) return commandResult(id, false, r.out || `exit ${r.code}`);
        if (!/sem reiniciar/.test(r.out)) {
          agentWillRestart = true; // loop-ctl antigo: reinicia em 3 s
          return commandResult(id, true, r.out);
        }
        const sum = await reloadCameras();
        const parts = [
          sum.adjusted.length && `ajuste vale no próximo replay: ${sum.adjusted.join(", ")}`,
          sum.restarted.filter((k) => !camExact(k)?.paused).length &&
            `câmera religada: ${sum.restarted.filter((k) => !camExact(k)?.paused).join(", ")}`,
          sum.restarted.filter((k) => camExact(k)?.paused).length && `câmera pausada: ${sum.restarted.filter((k) => camExact(k)?.paused).join(", ")}`,
          sum.added.length && `câmera nova: ${sum.added.join(", ")}`,
          sum.removed.length && `câmera removida: ${sum.removed.join(", ")}`,
        ].filter(Boolean);
        return commandResult(id, true, `cameras.json gravado sem reiniciar o agent — ${parts.join("; ") || "nada mudou no vídeo"}`);
      }
      default:
        return commandResult(id, false, `comando desconhecido: ${type} (agent ${AGENT_VERSION})`);
    }
  } catch (err) {
    return commandResult(id, false, redactRtsp(err.message ?? err));
  }
}

/** Fila: a nuvem já marcou como entregue, então nada pode ser descartado se outro comando ainda roda. */
const commandQueue = [];
const queuedIds = new Set();
async function runCommands(list) {
  if (!Array.isArray(list)) return;
  for (const cmd of list) {
    if (!cmd?.id || queuedIds.has(cmd.id)) continue;
    queuedIds.add(cmd.id);
    commandQueue.push(cmd);
  }
  if (runningCommands) return;
  runningCommands = true;
  try {
    while (commandQueue.length) {
      const cmd = commandQueue.shift();
      await runCommand(cmd);
      if (RESTARTS_AGENT.has(cmd.type) || agentWillRestart) {
        restartingUntil = Date.now() + 30_000;
        commandQueue.length = 0; // o resto já foi marcado como entregue; a nuvem marca como falhou depois
        break;
      }
    }
  } finally {
    runningCommands = false;
    if (queuedIds.size > 500) queuedIds.clear();
  }
}

/** Comando que reinicia o agent rodou: para de pedir comandos (o que chegasse agora se perderia no restart). */
let restartingUntil = 0;
const RESTARTS_AGENT = new Set(["restart_agent", "update_agent"]);
/** set_cameras com loop-ctl antigo (sem o "hot") ainda reinicia o agent. */
let agentWillRestart = false;

/** Painel em uso: heartbeat a cada 5 s por 5 min depois de um comando (respostas rápidas). */
const FAST_HEARTBEAT_SEC = 5;
const FAST_WINDOW_MS = 5 * 60_000;
let fastUntil = 0;
/** Antecipa o próximo heartbeat (preenchido por startHeartbeat). */
let hbSoon = null;

/* --------------------------------------------------------------- heartbeat */

/**
 * IPs da Pi por interface + alerta de conflito: cabo e Wi‑Fi na mesma faixa /24 faz a Pi
 * responder pelo cabo e o SSH pelo Wi‑Fi cair (incidente de 14/12/2026). Vai no heartbeat
 * pra dar pra ver de fora em que rede a Pi está.
 */
/** Separa campos do `nmcli -t` (":" escapado como "\:"). */
function nmFields(line) {
  const out = [];
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && i + 1 < line.length) cur += line[++i];
    else if (line[i] === ":") {
      out.push(cur);
      cur = "";
    } else cur += line[i];
  }
  out.push(cur);
  return out;
}

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 4000 });
  return r.status === 0 ? r.stdout : "";
};

/**
 * Acesso às câmeras pelo Tailscale (0.12.1): o que a Pi anuncia (estado salvo pelo comando) e se a rota
 * já foi aprovada no painel do Tailscale (`tailscale status --json` → Self.PrimaryRoutes). Cache de 2 min.
 */
/* -------------------------------------------------------------------- live */

/**
 * Live no YouTube (0.15.0): repassa o vídeo de uma câmera SEM recodificar (-c:v copy: quase não pesa na Pi,
 * os replays seguem normais) + áudio mudo (o YouTube exige uma faixa de áudio). Uma live por vez.
 * Caiu → reconecta (5 s, 10 s, 20 s… até 60 s). Desliga sozinha no tempo máximo. O estado (com a chave)
 * fica em STATE_DIR/live.json (0600): agent reiniciado volta a transmitir. A chave nunca vai pro log.
 */
const LIVE_FILE = () => path.join(STATE_DIR, "live.json");
let live = null;
let liveTimer = null;

const liveRedact = (s) => (live?.key ? String(s).split(live.key).join("***") : String(s));

function liveArgs(cam, url) {
  const input = cam.rtsp
    ? ["-rtsp_transport", cam.transport || "tcp", "-timeout", "8000000", "-i", cam.rtsp]
    : ["-re", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=20"];
  const video = cam.rtsp ? ["-c:v", "copy"] : ["-c:v", "libx264", "-preset", "ultrafast", "-g", "40", "-pix_fmt", "yuv420p"];
  return [
    "-hide_banner", "-loglevel", "error", ...input,
    "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
    "-map", "0:v:0", "-map", "1:a:0", ...video, "-c:a", "aac", "-b:a", "128k",
    "-f", "flv", url,
  ];
}

async function liveSave() {
  if (!live) return rm(LIVE_FILE(), { force: true });
  const { court_key, url, key, watch_url, since, until } = live;
  await writeFile(LIVE_FILE(), JSON.stringify({ court_key, url, key, watch_url, since, until }), { mode: 0o600 });
}

function liveSpawn() {
  liveTimer = null;
  if (!live || stopping) return;
  if (Date.now() >= live.until) return void liveStop("tempo máximo");
  const cam = camExact(live.court_key);
  if (!cam) return void liveStop("a câmera saiu do cameras.json");
  const proc = spawn(FFMPEG_BIN, liveArgs(cam, `${live.url}/${live.key}`), { stdio: ["ignore", "ignore", "pipe"] });
  live.proc = proc;
  live.upSince = Date.now();
  let err = "";
  proc.stderr.on("data", (d) => {
    err = (err + d.toString("utf8")).slice(-600);
  });
  proc.on("error", (e) => (err = String(e.message ?? e)));
  proc.on("exit", (code) => {
    if (!live || live.proc !== proc) return;
    live.proc = null;
    live.lastErr = redactRtsp(liveRedact(err.trim().split("\n").pop() || `ffmpeg saiu (${code})`)).slice(0, 200);
    if (live.stopping) return;
    const ranFor = Date.now() - live.upSince;
    live.restarts += 1;
    live.streak = ranFor > 60_000 ? 0 : (live.streak ?? 0) + 1;
    const wait = Math.min(60_000, 5_000 * 2 ** Math.min(4, live.streak));
    log(`live: caiu (${live.lastErr}) — reconectando em ${wait / 1000} s`);
    liveTimer = setTimeout(liveSpawn, wait);
  });
  log(`live: transmitindo ${live.court_key} pro YouTube até ${new Date(live.until).toISOString()}`);
}

async function liveStart(a) {
  // pedido que ficou na fila (Pi offline) e chegou bem depois: não começa a transmitir de surpresa
  const asked = Date.parse(String(a.requested_at ?? ""));
  if (Number.isFinite(asked) && Date.now() - asked > 15 * 60_000) {
    return { ok: false, reason: "o pedido chegou mais de 15 min depois (a Pi estava sem internet): inicie de novo" };
  }
  const cam = camByCourt(String(a.court_key ?? ""));
  if (!cam) return { ok: false, reason: "essa quadra não tem câmera nesta Pi" };
  if (cam.paused) return { ok: false, reason: "essa câmera está pausada: retome no painel antes da live" };
  if (!a.url || !a.key) return { ok: false, reason: "faltou o endereço ou a chave da transmissão" };
  await liveStop("trocando de live");
  const minutes = Math.min(480, Math.max(15, Number(a.max_minutes) || 180));
  live = {
    court_key: cam.court_key,
    url: String(a.url).replace(/\/+$/, ""),
    key: String(a.key),
    watch_url: String(a.watch_url ?? ""),
    since: Date.now(),
    until: Date.now() + minutes * 60_000,
    restarts: 0,
    streak: 0,
    lastErr: "",
    proc: null,
  };
  await liveSave();
  liveSpawn();
  return { ok: true, court_key: cam.court_key, until: new Date(live.until).toISOString() };
}

async function liveStop(why) {
  if (liveTimer) clearTimeout(liveTimer);
  liveTimer = null;
  if (!live) return;
  const cur = live;
  cur.stopping = true;
  if (cur.proc && !cur.proc.killed) cur.proc.kill("SIGTERM");
  live = null;
  await rm(LIVE_FILE(), { force: true });
  log(`live: parada (${why})`);
}

/** Vai no heartbeat (sem a chave): o painel mostra e o site acende o "Ao vivo" na quadra. */
function liveState() {
  if (!live) return null;
  const up = Boolean(live.proc) && Date.now() - live.upSince > 5_000;
  return {
    court_key: live.court_key,
    since: new Date(live.since).toISOString(),
    until: new Date(live.until).toISOString(),
    watch_url: live.watch_url || null,
    on: up,
    restarts: live.restarts,
    error: up ? null : live.lastErr || null,
  };
}

/** Agent reiniciou no meio de uma live: volta a transmitir (se ainda está dentro do tempo). */
async function liveResume() {
  try {
    const s = JSON.parse(await readFile(LIVE_FILE(), "utf8"));
    if (!(s.until > Date.now()) || !s.key) return void (await rm(LIVE_FILE(), { force: true }));
    live = { ...s, restarts: 0, streak: 0, lastErr: "", proc: null };
    log("live: retomando depois do reinício");
    liveSpawn();
  } catch {
    /* sem live */
  }
}
setInterval(() => {
  if (live && Date.now() >= live.until) void liveStop("tempo máximo");
}, 30_000).unref();

const TS_STATE_FILE = () => path.join(STATE_DIR, "ts-subnet.json");
let tsCache = { at: 0, value: null };
async function tailscaleState() {
  if (Date.now() - tsCache.at < 120_000) return tsCache.value;
  let value = null;
  try {
    const saved = JSON.parse(await readFile(TS_STATE_FILE(), "utf8"));
    value = { on: Boolean(saved.on), site: saved.site ?? null, cidr: saved.cidr ?? null, prefix: saved.prefix ?? null, approved: false };
    if (value.on && value.prefix) {
      const r = await runProc("tailscale", ["status", "--json"], { timeoutMs: 5_000 });
      const st = JSON.parse(r.out.slice(r.out.indexOf("{")));
      value.approved = (st.Self?.PrimaryRoutes ?? []).includes(value.prefix);
    }
  } catch {
    /* nunca ligado (sem arquivo) ou tailscale fora do ar */
  }
  tsCache = { at: Date.now(), value };
  return value;
}

/** Redes Wi‑Fi salvas no NetworkManager (mesmos campos do wizard, setup/pi-tools/loop_wifi.py → saved_wifi). */
function savedWifi() {
  const nets = [];
  for (const line of run("nmcli", ["-t", "-e", "yes", "-f", "NAME,UUID,TYPE,ACTIVE", "con", "show"]).split("\n")) {
    const f = nmFields(line);
    if (f.length < 4 || f[2] !== "802-11-wireless") continue;
    const get = (field) => run("nmcli", ["-g", field, "con", "show", f[1]]).replace(/\n$/, "");
    const prio = Number(get("connection.autoconnect-priority"));
    nets.push({
      name: f[0],
      uuid: f[1],
      ssid: get("802-11-wireless.ssid"),
      active: f[3] === "yes",
      priority: Number.isFinite(prio) ? prio : 0,
      autoconnect: get("connection.autoconnect") === "yes",
      secured: Boolean(get("802-11-wireless-security.key-mgmt")),
      reserva: f[0] === "loop-reserva",
      hotspot: get("802-11-wireless.mode") === "ap",
    });
  }
  return nets.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
}

/** Wi‑Fi conectado: rede, sinal e se é a reserva (hotspot "loop-reserva"). */
function wifiInfo() {
  const active = run("nmcli", ["-t", "-f", "NAME,TYPE,DEVICE", "con", "show", "--active"])
    .split("\n")
    .map(nmFields)
    .find((f) => f[1] === "802-11-wireless");
  if (!active) return null;
  const dev = active[2];
  const line = run("nmcli", ["-t", "-f", "ACTIVE,SSID,SIGNAL,FREQ", "dev", "wifi", "list", "ifname", dev, "--rescan", "no"])
    .split("\n")
    .map(nmFields)
    .find((f) => f[0] === "yes");
  let dbm = null;
  try {
    const w = readFileSync("/proc/net/wireless", "utf8").split("\n").find((l) => l.trim().startsWith(`${dev}:`));
    const level = w ? Number(w.trim().split(/\s+/)[3]) : NaN;
    if (Number.isFinite(level) && level < 0) dbm = Math.round(level);
  } catch {
    /* sem /proc/net/wireless */
  }
  return {
    con: active[0],
    reserve: active[0] === "loop-reserva",
    ssid: line?.[1] || null,
    signal: line ? Number(line[2]) || null : null,
    freq: line?.[3] || null,
    dbm,
  };
}

let netCache = { at: 0, value: null };

/** Escrito pelo loop-netwatch (root) a cada 2 min quando a rede do local usa a faixa das câmeras. */
const NET_OVERLAP_FILE = process.env.NET_OVERLAP_FILE?.trim() || "/var/lib/loop-netwatch/overlap";

/**
 * Linhas "<via> <ip> <ação>": via = cabo (adaptador USB) | wifi; ação = desligado | mantido |
 * roteador_no_ip_da_pi. IP "-" = adaptador já desligado (sem IP).
 * @returns {{ via: string, ip: string | null, action: string }[]}
 */
function parseNetOverlap(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const [via, ip, action] = line.trim().split(/\s+/);
    if (!/^(cabo|wifi)$/.test(via ?? "") || !ip || !/^[a-z_]{1,40}$/.test(action ?? "")) continue;
    out.push({ via, ip: /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) ? ip : null, action });
  }
  return out.slice(0, 4);
}

function readNetOverlap() {
  try {
    // vigia parado há mais de 10 min → o arquivo pode estar velho
    if (Date.now() - statSync(NET_OVERLAP_FILE).mtimeMs > 10 * 60_000) return [];
    return parseNetOverlap(readFileSync(NET_OVERLAP_FILE, "utf8"));
  } catch {
    return [];
  }
}

/**
 * IPs por interface, por onde a internet sai (rota padrão de menor métrica), Wi‑Fi (rede/sinal/
 * reserva) e conflito: cabo na MESMA faixa do Wi‑Fi sem rota própria (= switch isolado, incidente
 * 14/12). Cabo com rota padrão na mesma rede do Wi‑Fi (adaptador USB no roteador da arena, Modo B)
 * é legítimo e não conta.
 */
function netSummary() {
  if (Date.now() - netCache.at < 20_000 && netCache.value) return netCache.value;
  const net = {};
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    const v4 = (addrs || []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => a.cidr || a.address);
    if (v4.length) net[name] = v4;
  }
  const defaults = run("ip", ["-4", "route", "show", "default"])
    .split("\n")
    .map((l) => ({ dev: (l.match(/\bdev (\S+)/) || [])[1], metric: Number((l.match(/\bmetric (\d+)/) || [])[1] ?? 0) }))
    .filter((r) => r.dev)
    .sort((a, b) => a.metric - b.metric);
  const withDefault = new Set(defaults.map((r) => r.dev));
  const net24 = (a) => String(a).split("/")[0].split(".").slice(0, 3).join(".");
  const wifiNets = new Set(Object.entries(net).filter(([n]) => /^wl/.test(n)).flatMap(([, a]) => a.map(net24)));
  let clash = null;
  for (const [name, addrs] of Object.entries(net)) {
    if (!/^(eth|end|enx)/.test(name) || withDefault.has(name)) continue;
    const hit = addrs.find((a) => wifiNets.has(net24(a)));
    if (hit) clash = hit;
  }
  // Wi‑Fi do local na faixa das câmeras: não é o cabo que está errado (o aviso certo é net_overlap)
  const overlap = readNetOverlap();
  if (overlap.some((o) => o.via === "wifi")) clash = null;
  const wifi = Object.keys(net).some((n) => /^wl/.test(n)) ? wifiInfo() : null;
  const uplink = defaults[0]?.dev ?? null;
  const value = {
    net,
    ...(uplink ? { uplink } : {}),
    ...(wifi ? { wifi } : {}),
    ...(clash ? { net_clash: clash } : {}),
    ...(overlap.length ? { net_overlap: overlap } : {}),
  };
  netCache = { at: Date.now(), value };
  return value;
}

/** Internet saindo pelo hotspot da reserva (4G de alguém): poupa dados. */
function onReserve() {
  const n = netSummary();
  return Boolean(n.wifi?.reserve && n.uplink && /^wl/.test(n.uplink));
}

/* ---------------------------------------------------- memória (RAM) */

/**
 * Amostra a cada 5 s, guarda 1 h: RAM disponível da Pi, memória do serviço (cgroup do systemd — inclui
 * agent, ffmpegs e o buffer em /dev/shm, que é RAM e conta no MemoryMax) e o buffer em si.
 * `memory.peak` do cgroup pega até pico de 1 s que a amostragem perderia (zera quando o serviço reinicia).
 */
const MEM_SAMPLE_MS = 5000;
const memSamples = [];
const CGROUP_DIR = (() => {
  if (!IS_LINUX) return null;
  try {
    const line = readFileSync("/proc/self/cgroup", "utf8").split("\n").find((l) => l.startsWith("0::"));
    return line ? path.join("/sys/fs/cgroup", line.slice(3).trim()) : null;
  } catch {
    return null;
  }
})();

function readCgroup(name) {
  if (!CGROUP_DIR) return null;
  try {
    const v = readFileSync(path.join(CGROUP_DIR, name), "utf8").trim();
    return v === "max" ? null : Number(v);
  } catch {
    return null;
  }
}

function readMeminfo() {
  try {
    const kb = {};
    for (const l of readFileSync("/proc/meminfo", "utf8").split("\n")) {
      const m = l.match(/^(\w+):\s+(\d+)/);
      if (m) kb[m[1]] = Number(m[2]);
    }
    return kb;
  } catch {
    return null;
  }
}

const TMPFS_MAGIC = 0x01021994;
/** Uso do /dev/shm (onde fica o buffer). Só quando o buffer está em RAM (tmpfs); no disco não é memória. */
function shmUsedBytes() {
  try {
    const st = statfsSync(BUFFER_ROOT);
    if (st.type !== TMPFS_MAGIC) return null;
    return (st.blocks - st.bfree) * st.bsize;
  } catch {
    return null;
  }
}

function sampleMemory() {
  const mi = readMeminfo();
  if (!mi) return;
  memSamples.push({
    t: Date.now(),
    avail: mi.MemAvailable * 1024,
    swap: (mi.SwapTotal - mi.SwapFree) * 1024,
    svc: readCgroup("memory.current"),
    shm: shmUsedBytes(),
    enc: encodeRunning,
  });
  const cut = Date.now() - 3600_000;
  while (memSamples.length && memSamples[0].t < cut) memSamples.shift();
}

function memSummary() {
  const mi = readMeminfo();
  if (!mi) return undefined;
  const mb = (b) => (b == null ? null : Math.round(b / 1048576));
  const vals = (k, xs) => xs.map((x) => x[k]).filter((v) => typeof v === "number");
  const min = (k, xs = memSamples) => (vals(k, xs).length ? Math.min(...vals(k, xs)) : null);
  const max = (k, xs = memSamples) => (vals(k, xs).length ? Math.max(...vals(k, xs)) : null);
  const enc = memSamples.filter((x) => x.enc);
  return {
    total_mb: mb(mi.MemTotal * 1024),
    avail_mb: mb(mi.MemAvailable * 1024),
    avail_min_1h_mb: mb(min("avail")),
    swap_used_mb: mb((mi.SwapTotal - mi.SwapFree) * 1024),
    swap_max_1h_mb: mb(max("swap")),
    svc_mb: mb(readCgroup("memory.current")),
    svc_max_1h_mb: mb(max("svc")),
    svc_peak_mb: mb(readCgroup("memory.peak")),
    svc_limit_mb: mb(readCgroup("memory.max")),
    shm_mb: mb(shmUsedBytes()),
    shm_max_1h_mb: mb(max("shm")),
    // durante geração de replay (o momento mais pesado)
    enc_avail_min_mb: enc.length ? mb(min("avail", enc)) : null,
    enc_svc_max_mb: enc.length ? mb(max("svc", enc)) : null,
    samples: memSamples.length,
  };
}

function readPiHealth() {
  const out = {};
  try {
    out.temp_c = Number(readFileSync("/sys/class/thermal/thermal_zone0/temp", "utf8")) / 1000;
  } catch {
    /* sem sensor (PC) */
  }
  const thr = spawnSync("vcgencmd", ["get_throttled"], { encoding: "utf8" });
  if (thr.status === 0) out.throttled = thr.stdout.trim().replace("throttled=", "");
  return out;
}

async function sendHeartbeat() {
  if (Date.now() < restartingUntil) return;
  const hourAgo = Date.now() - 3600_000;
  let segments = 0;
  let bufferAlive = false;
  let ffmpegRestarts = 0;
  let ffmpegRestarts1h = 0;
  /** Por quadra (0.16.0): a nuvem acende "câmera ligada" e abre alerta só da câmera que parou. */
  const perCam = {};
  for (const cam of cameras) {
    if (cam.paused) {
      perCam[cam.court_key] = { ok: false, paused: true, down_s: 0, restarts_1h: 0 };
      continue;
    }
    const state = buffers.get(cam.court_key);
    if (state) {
      state.restartTimes = state.restartTimes.filter((t) => t > hourAgo);
      ffmpegRestarts += state.restarts;
      ffmpegRestarts1h += state.restartTimes.length;
      if (state.proc && state.proc.exitCode === null) bufferAlive = true;
      const down_s = state.downSince ? Math.round((Date.now() - state.downSince) / 1000) : 0;
      perCam[cam.court_key] = { ok: down_s < CAM_DOWN_GRACE_S, down_s, restarts_1h: state.restartTimes.length };
    }
    try {
      segments += (await readdir(cam.bufferDir)).filter((n) => n.endsWith(".ts")).length;
    } catch {
      /* buffer frio */
    }
  }
  const events = pendingEvents.slice(0, 50);
  const payload = {
    agent_version: AGENT_VERSION,
    court_key: defaultCourtKey(),
    courts: cameras.map((c) => c.court_key),
    audio_courts: cameras.filter((c) => c.audio).map((c) => c.court_key),
    sponsors: { version: sponsorOverlay.version, n: sponsorOverlay.items.length },
    ts: await tailscaleState(),
    live: liveState(),
    uptime_s: Math.round(process.uptime()),
    buffer_alive: bufferAlive,
    buffers: perCam,
    buttons_last: buttonsLastState(),
    esp: espState(),
    segments,
    busy,
    replays_pending: replaysPending,
    queue_len: (await listOutbox()).length,
    ffmpeg_restarts: ffmpegRestarts,
    ffmpeg_restarts_1h: ffmpegRestarts1h,
    mem: memSummary(),
    // logo depois de ligar o ESP ainda está conectando: não reporta "botão sem sinal" nos 1ºs 90 s
    ...(BUTTON_SERIAL && process.uptime() > 90
      ? { button_alive: Date.now() - lastButtonHb < BUTTON_HB_TIMEOUT_MS, button_recovering: buttonRecovering }
      : {}),
    load1: loadavg()[0],
    mem_free_mb: Math.round(freemem() / 1048576),
    mem_total_mb: Math.round(totalmem() / 1048576),
    rss_mb: Math.round(process.memoryUsage().rss / 1048576),
    ...readPiHealth(),
    ...netSummary(),
    clips: clipStats(),
    encoder_test: encoderInfo.results ? { chosen: encoderInfo.chosen, results: encoderInfo.results, source: encoderInfo.source, at: encoderInfo.at } : undefined,
    hb: { last_ms: lastHbMs, slow: hbSlow, skipped: hbSkipped },
    events,
  };
  try {
    const res = await edgeFetch(
      "/edge/heartbeat",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) },
      HEARTBEAT_TIMEOUT_MS,
    );
    if (!res.ok) {
      log(`heartbeat ${res.status}: ${await res.text()}`);
      return false;
    }
    // Só tira da fila o que foi enviado; o que chegou durante o fetch fica pro próximo.
    pendingEvents = pendingEvents.slice(events.length);
    await saveEvents();
    const reply = await res.json().catch(() => ({}));
    if (Array.isArray(reply.commands) && reply.commands.length) {
      fastUntil = Date.now() + FAST_WINDOW_MS;
      // o próximo já estava marcado pro ciclo normal (60 s): o modo rápido vale a partir de agora
      hbSoon?.(FAST_HEARTBEAT_SEC);
      void runCommands(reply.commands);
    }
    maybeSyncSponsors(reply.sponsors_version);
    if (Date.now() >= nextUploadAt) void flushOutbox();
    return true;
  } catch (err) {
    log("heartbeat falhou:", err.message ?? err);
    return false;
  }
}

/*
 * Sinal de vida no próprio relógio: o próximo é agendado ANTES de mandar o atual, então gerar/enviar
 * replay (CPU e Wi‑Fi ocupados) não empurra a fila. Cada envio desiste em 20 s; falhou → tenta de novo em
 * 15 s. Se o anterior ainda estiver no ar, pula (não acumula). (Antes: um envio lento — até 120 s —
 * atrasava todos os seguintes; ensaio 14/12 viu 2 min sem sinal durante 2 replays.)
 */
const HEARTBEAT_TIMEOUT_MS = 20_000;
const HEARTBEAT_RETRY_SEC = 15;
let hbInFlight = false;
let lastHbMs = null;
let hbSlow = 0;
let hbSkipped = 0;
/** Heartbeat em andamento há mais que isso = travado → o agent se reinicia (systemd sobe de novo). */
const HB_STUCK_MS = 3 * 60_000;
let hbStartedAt = 0;

function startHeartbeat() {
  let timer = null;
  let nextAt = 0;
  const schedule = (sec) => {
    clearTimeout(timer);
    nextAt = Date.now() + sec * 1000;
    timer = setTimeout(() => void tick(), sec * 1000);
  };
  hbSoon = (sec) => {
    if (nextAt - Date.now() > sec * 1000) schedule(sec);
  };
  const tick = async () => {
    const base = Date.now() < fastUntil || runningCommands ? Math.min(FAST_HEARTBEAT_SEC, HEARTBEAT_SEC) : HEARTBEAT_SEC;
    schedule(base); // o próximo já está marcado antes de mandar este
    if (hbInFlight) {
      hbSkipped++;
      // Preso (0.18.2): o fetch tem timeout, então só fica aqui se algo dentro travou de vez (16/12: Pi
      // "offline" com o agent vivo). Reiniciar o agent é o que resolve: o systemd sobe de novo em 3 s.
      // performance.now(): não pula quando o NTP acerta a hora (Pi sem relógio próprio)
      if (performance.now() - hbStartedAt > HB_STUCK_MS) {
        log(`heartbeat preso há ${Math.round((performance.now() - hbStartedAt) / 1000)} s — reiniciando o agent`);
        pushEvent("boot", "reinício: heartbeat preso");
        void saveEvents().finally(() => hardExit());
      }
      return;
    }
    hbInFlight = true;
    hbStartedAt = performance.now();
    const t = Date.now();
    let ok = false;
    try {
      ok = Boolean(await sendHeartbeat());
    } finally {
      hbInFlight = false;
      lastHbMs = Date.now() - t;
      if (lastHbMs > 10_000) {
        hbSlow++;
        log(`heartbeat lento: ${(lastHbMs / 1000).toFixed(1)}s`);
      }
    }
    // falhou (rede, servidor lento): tenta de novo logo, sem esperar o ciclo inteiro
    if (!ok && nextAt - Date.now() > HEARTBEAT_RETRY_SEC * 1000) schedule(HEARTBEAT_RETRY_SEC);
  };
  void tick();
}

/* ---------------------------------------------------------------- UI local */

function localRecordPage() {
  const court = defaultCourtKey();
  const gallery = `${API_BASE}/quadra/${court}`;
  const opts = cameras
    .map((c) => `<option value="${c.court_key}">${c.court_key}</option>`)
    .join("");
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Replay · local</title>
  <style>
    :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; }
    main { width: min(24rem, 100%); text-align: center; }
    select, button { width: 100%; font: inherit; margin-top: .5rem; padding: .9rem; border-radius: .75rem; }
    button { font-size: 1.35rem; font-weight: 700; border: 0; background: #0a7; color: #fff; cursor: pointer; }
    button:disabled { opacity: .55; cursor: not-allowed; }
    #status { margin-top: 1rem; min-height: 1.5em; opacity: .85; }
    #status[data-state="error"] { color: #c33; }
    #status[data-state="ok"] { color: #0a7; }
    .meta { margin-top: 1.5rem; font-size: .9rem; opacity: .7; }
    a { color: inherit; }
  </style>
</head>
<body>
  <main>
    <h1>Gravar replay</h1>
    <p>Só neste PC · edge local</p>
    <select id="court">${opts}</select>
    <button type="button" id="btn">Gravar agora</button>
    <p id="status" role="status"></p>
    <p class="meta">padrão <code>${court}</code><br />
      <a href="${gallery}" target="_blank" rel="noopener">abrir galeria</a>
    </p>
  </main>
  <script>
    const btn = document.getElementById('btn');
    const courtEl = document.getElementById('court');
    const statusEl = document.getElementById('status');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      statusEl.dataset.state = '';
      statusEl.textContent = 'Gravando…';
      try {
        const q = courtEl.value ? ('?court=' + encodeURIComponent(courtEl.value)) : '';
        const res = await fetch('/local/replay' + q, { method: 'POST' });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'falhou');
        statusEl.dataset.state = 'ok';
        statusEl.innerHTML = data.queued
          ? 'Gravado! Sem internet agora — sobe sozinho quando voltar.'
          : 'Pronto! <a href="' + data.play + '" target="_blank" rel="noopener">ver clip</a>';
      } catch (err) {
        statusEl.dataset.state = 'error';
        statusEl.textContent = String(err.message || err);
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

function startHttp() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/ui")) {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(localRecordPage());
      return;
    }
    if (req.method === "GET" && url.pathname === "/health") {
      const cams = cameras.map((c) => {
        const state = buffers.get(c.court_key);
        return {
          court_key: c.court_key,
          has_rtsp: Boolean(c.rtsp),
          ip: c.rtsp ? rtspHost(c.rtsp) : null,
          mac: c.mac || null,
          relocations: state?.relocations ?? 0,
          buffer_alive: Boolean(state?.proc && state.proc.exitCode === null),
        };
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          busy,
          replays_pending: replaysPending,
          court: defaultCourtKey(),
          cameras: cams,
          buttons: [...buttonMap.entries()].map(([rf, court_key]) => ({ rf, court_key })),
          api: API_BASE,
          buffer_alive: cams.some((c) => c.buffer_alive),
          queue_len: (await listOutbox()).length,
          pending_events: pendingEvents.length,
          ...netSummary(),
          button_alive: BUTTON_SERIAL
            ? Date.now() - lastButtonHb < BUTTON_HB_TIMEOUT_MS
            : undefined,
          local_ui: true,
          agent_version: AGENT_VERSION,
        }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/local/rf/recent") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, recent: recentRf }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/local/replay") {
      let courtHint = url.searchParams.get("court");
      if (req.headers["content-type"]?.includes("application/json")) {
        try {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          if (body.court_key) courtHint = body.court_key;
        } catch {
          /* body opcional */
        }
      }
      const result = await replayAndUpload("http", courtHint);
      res.writeHead(result.ok ? 200 : result.error === "busy" ? 429 : 500, {
        "content-type": "application/json",
      });
      res.end(JSON.stringify(result));
      return;
    }
    // Debug: manda "T" pro ESP32 (firmware trata como aperto). Testa o caminho serial inteiro.
    if (req.method === "POST" && url.pathname === "/local/serial-t") {
      if (!serialSend) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "no_serial" }));
        return;
      }
      serialSend("T");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, sent: "T" }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      log(`porta ${EDGE_PORT} ocupada — API local não subiu`);
      return;
    }
    throw err;
  });
  // 127.0.0.1 = só esta máquina (não expõe na LAN / não vai pra Cloudflare)
  server.listen(EDGE_PORT, "127.0.0.1", () => {
    const ui = `http://127.0.0.1:${EDGE_PORT}/`;
    log(`UI local ${ui}`);
    log(`API local ${ui}local/replay`);
    if (process.env.OPEN_UI === "1") {
      spawn("cmd", ["/c", "start", "", ui], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      }).unref();
    }
  });
}

function startKeyboard() {
  if (!process.stdin.isTTY) return;
  readline.emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);
  process.stdin.on("keypress", (_str, key) => {
    if (!key) return;
    if (key.ctrl && key.name === "c") {
      shutdown();
      return;
    }
    if (key.name === "return" || key.name === "space" || key.name === "r") {
      void replayAndUpload("keyboard").then((r) => log("resultado:", JSON.stringify(r)));
    }
  });
  log("teclas: Enter/Espaço/R = replay · Ctrl+C = sair");
}

/**
 * Sair de verdade. `process.exit` trava enquanto a leitura da porta do botão (fs em tty, thread do libuv
 * bloqueada em read) não volta — o systemd esperava 10 s e matava (SIGKILL); e depois de um erro fatal o
 * agent ficava parado sem sair, sem o systemd reiniciar. Dá 300 ms pro log sair e encerra com SIGKILL.
 */
function hardExit() {
  setTimeout(() => process.kill(process.pid, "SIGKILL"), 300);
}

function shutdown() {
  log("shutdown");
  stopping = true;
  if (buttonsLastDirty) {
    try {
      writeFileSync(BUTTONS_LAST_FILE(), JSON.stringify(Object.fromEntries([...buttonsLast.entries()].sort((a, b) => b[1] - a[1]).slice(0, 50))));
    } catch {
      /* sem disco: perde só o último aperto */
    }
  }
  for (const state of buffers.values()) {
    if (state.proc && !state.proc.killed) state.proc.kill("SIGTERM");
  }
  if (live?.proc && !live.proc.killed) live.proc.kill("SIGTERM"); // live.json fica: volta no próximo boot
  hardExit();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// Hangup de tty (porta do ESP some) nunca derruba o agent.
process.on("SIGHUP", () => log("SIGHUP ignorado"));
process.on("uncaughtException", (err) => {
  log("erro fatal:", err.stack ?? err);
  stopping = true;
  for (const state of buffers.values()) state.proc?.kill("SIGKILL");
  hardExit();
});
process.on("unhandledRejection", (err) => {
  log("promise rejeitada:", err?.stack ?? err);
});

/** Testes (`npm test`) importam o agent pra testar as funções puras: nada liga. */
export { runProc, noteEspInfo, espState, parseCamerasConfig, diffCameras, normCrop, normFormat, storyFilter, redactRtsp, parseNetOverlap };
const TEST_MODE = process.env.LOOP_AGENT_TEST === "1";

if (!EDGE_TOKEN && !TEST_MODE) {
  console.error("EDGE_TOKEN ausente no edge/.env (gere com: npm run admin:device).");
  process.exit(1);
}

if (!TEST_MODE) {
  loadCamerasConfig();
  await ensureDirs();
  loadButtonsLast();
  setInterval(saveButtonsLast, 30_000).unref();
  await loadSponsorOverlay();
  await loadEvents();
  pushEvent("boot", AGENT_VERSION);
  log(`buffers: ${BUFFER_ROOT} · outbox: ${OUTBOX_DIR} · ${cameras.length} câmera(s)`);
  for (const cam of cameras) {
    log(
      `  ${cam.court_key}:`,
      cam.rtsp ? `RTSP/${cam.transport} ${redactUrl(cam.rtsp)}` : "testsrc",
    );
  }
  if (buttonMap.size) log(`RF map: ${buttonMap.size} botão(ões)`);
  startAllBuffers();
  startStallWatch();
  startHttp();
  startKeyboard();
  startSerial();
  sampleMemory();
  setInterval(sampleMemory, MEM_SAMPLE_MS).unref();
  startHeartbeat();
  startUploadLoop();
  void liveResume();
  // autoteste do codificador (chip de vídeo × processador): depois do buffer esquentar, na fila de geração
  // (nunca ao mesmo tempo que um replay); resultado salvo por versão — só roda de novo quando o agent muda.
  setTimeout(() => void enqueueEncode(encoderSelfTest).catch((err) => log("autoteste do codificador:", err.message ?? err)), 45_000);

  log(`warming buffer ~${PRE_ROLL_SEC + 5}s...`);
  log("trigger: botão serial / UI local / POST /local/replay / Enter|Espaço|R");
}
