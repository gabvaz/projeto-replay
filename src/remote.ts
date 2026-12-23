/**
 * Manutenção remota da Pi pela nuvem.
 *
 * A Pi só faz conexões de SAÍDA (fica atrás do roteador da arena, sem porta aberta): o admin
 * cria um comando no painel, ele sai na resposta do próximo heartbeat (≤ 60 s), o agent executa
 * e devolve saída/arquivos. Tipos fechados — nada de shell livre.
 */
import { Hono, type Context } from "hono";
import { AGENT_BUNDLE, FIRMWARE_BUNDLE, TOOLS_BUNDLE } from "./generated/agent-bundle";
import { audit, readBody, type Row } from "./queries";
import { randomHex, type Env } from "./lib";

export const COMMAND_TYPES = [
  "diag",
  "snapshot",
  "restart_agent",
  "reboot",
  "update_agent",
  "net_reset_eth",
  "net_restart",
  "get_cameras",
  "set_cameras",
  "wifi_save",
  "update_tools",
  "scan_cameras",
  "test_camera",
  "rf_learn",
  "trigger_clip",
  "camera_config",
  "bench_clip",
  "wifi_list",
  "wifi_edit",
  "tailscale_subnet",
  "live",
  "esp_flash",
] as const;
export type CommandType = (typeof COMMAND_TYPES)[number];

/** Comando pendente há mais que isso (Pi offline) expira em vez de rodar fora de hora. */
const PENDING_TTL_HOURS = 24;
const MAX_OUTPUT = 16_000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const FILE_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,60}$/i;

export const AGENT_LATEST = AGENT_BUNDLE.version;

type CommandRow = {
  id: string;
  device_id: string;
  type: CommandType;
  args: string | null;
  status: string;
  created_by: string | null;
  created_at: string;
  sent_at: string | null;
  done_at: string | null;
  output: string | null;
  files: string | null;
};

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Senha de Wi‑Fi nunca volta pro painel. */
const redactRtsp = (s: string) => s.replace(/(rtsps?:\/\/[^:/@\s]+):[^@\s]+@/gi, "$1:***@");

/** Tipos cujo args leva senha: mascarados na listagem e apagados do banco quando a Pi recebe. */
const SECRET_TYPES = new Set(["wifi_save", "test_camera", "set_cameras", "camera_config", "wifi_edit", "live"]);

function maskArgs(type: string, args: Row | null): Row | null {
  if (!args) return args;
  if (type === "wifi_save" || type === "test_camera" || type === "camera_config" || type === "wifi_edit")
    return { ...args, password: args.password ? "***" : "" };
  if (type === "set_cameras") return JSON.parse(redactRtsp(JSON.stringify(args))) as Row;
  if (type === "live") return { ...args, key: args.key ? "***" : "" };
  return args;
}

function present(r: CommandRow) {
  return { ...r, args: maskArgs(r.type, parseJson<Row | null>(r.args, null)), files: parseJson<Row[]>(r.files, []) };
}

/**
 * Chamado pelo heartbeat: expira os velhos e entrega os pendentes (marca como enviados).
 * Devolve o que vai na resposta pro agent.
 */
export async function takePendingCommands(db: D1Database, deviceId: string) {
  await db
    .prepare(
      `UPDATE device_commands SET status = 'expired', done_at = datetime('now')
       WHERE device_id = ? AND status = 'pending' AND created_at < datetime('now', ?)`,
    )
    .bind(deviceId, `-${PENDING_TTL_HOURS} hours`)
    .run();
  const { results } = await db
    .prepare(
      `SELECT id, type, args FROM device_commands
       WHERE device_id = ? AND status = 'pending' ORDER BY created_at, rowid LIMIT 5`,
    )
    .bind(deviceId)
    .all<{ id: string; type: CommandType; args: string | null }>();
  // Entregue e sem resposta há 10 min (a Pi reiniciou no meio): fecha como falhou, senão fica "executando" pra sempre.
  await db
    .prepare(
      `UPDATE device_commands SET status = 'failed', done_at = datetime('now'),
         output = 'A Pi recebeu mas não respondeu (reiniciou no meio?). Mande de novo.'
       WHERE device_id = ? AND status = 'sent' AND sent_at < datetime('now', '-10 minutes')`,
    )
    .bind(deviceId)
    .run();
  if (!results.length) return [];
  // Entregue = sai da fila; senhas (Wi‑Fi, câmera) são apagadas do banco nesse momento (só a Pi precisava delas).
  await db.batch(
    results.map((r) =>
      SECRET_TYPES.has(r.type)
        ? db
            .prepare("UPDATE device_commands SET status = 'sent', sent_at = datetime('now'), args = ? WHERE id = ?")
            .bind(JSON.stringify(maskArgs(r.type, parseJson<Row>(r.args, {}))), r.id)
        : db.prepare("UPDATE device_commands SET status = 'sent', sent_at = datetime('now') WHERE id = ?").bind(r.id),
    ),
  );
  return results.map((r) => ({ id: r.id, type: r.type, args: parseJson<Row>(r.args, {}) }));
}

/* ------------------------------------------------------------- edge (Pi) */

export const edgeRemote = new Hono<Env>();

/** Agent atual embutido no Worker (gerado no deploy a partir de edge/agent.mjs). */
edgeRemote.get("/agent", (c) =>
  c.json({ version: AGENT_BUNDLE.version, sha256: AGENT_BUNDLE.sha256, source: AGENT_BUNDLE.source }),
);

/** Scripts de sistema (loop-netwatch, loop-ctl) — comando update_tools. */
edgeRemote.get("/tools", (c) => c.json({ version: TOOLS_BUNDLE.version, files: TOOLS_BUNDLE.files }));

/** Firmware do botão (ESP32) que veio no deploy — comando esp_flash (a Pi grava o app em 0x10000). */
edgeRemote.get("/firmware", (c) =>
  FIRMWARE_BUNDLE.version
    ? c.json({ version: FIRMWARE_BUNDLE.version, sha256: FIRMWARE_BUNDLE.sha256, offset: FIRMWARE_BUNDLE.offset, b64: FIRMWARE_BUNDLE.b64 })
    : c.json({ error: "no_firmware" }, 404),
);

async function ownCommand(c: Context<Env>): Promise<CommandRow | null> {
  return c.env.DB.prepare("SELECT * FROM device_commands WHERE id = ? AND device_id = ?")
    .bind(c.req.param("id"), c.get("device").id)
    .first<CommandRow>();
}

edgeRemote.post("/commands/:id/result", async (c) => {
  const cmd = await ownCommand(c);
  if (!cmd) return c.json({ error: "command_not_found" }, 404);
  const body = await readBody<{ ok: boolean; output: string }>(c);
  const output = typeof body.output === "string" ? body.output.slice(0, MAX_OUTPUT) : null;
  await c.env.DB.prepare(
    "UPDATE device_commands SET status = ?, output = ?, done_at = datetime('now') WHERE id = ?",
  )
    .bind(body.ok === false ? "failed" : "done", output, cmd.id)
    .run();
  return c.json({ ok: true });
});

edgeRemote.put("/commands/:id/files/:name", async (c) => {
  const cmd = await ownCommand(c);
  if (!cmd) return c.json({ error: "command_not_found" }, 404);
  const name = c.req.param("name");
  if (!FILE_NAME_RE.test(name)) return c.json({ error: "invalid_name" }, 400);
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > MAX_FILE_BYTES) return c.json({ error: "too_large" }, 413);
  const type = (c.req.header("content-type") || "application/octet-stream").split(";")[0].trim();
  const buf = await c.req.arrayBuffer();
  if (buf.byteLength > MAX_FILE_BYTES) return c.json({ error: "too_large" }, 413);
  const key = `diag/${cmd.device_id}/${cmd.id}/${name}`;
  await c.env.CLIPS.put(key, buf, { httpMetadata: { contentType: type } });
  const files = parseJson<Row[]>(cmd.files, []).filter((f) => f.name !== name);
  files.push({ name, key, type, size: buf.byteLength });
  await c.env.DB.prepare("UPDATE device_commands SET files = ? WHERE id = ?")
    .bind(JSON.stringify(files), cmd.id)
    .run();
  return c.json({ ok: true, key });
});

/* ----------------------------------------------------------------- admin */

export const adminRemote = new Hono<Env>();

adminRemote.post("/devices/:id/commands", async (c) => {
  const deviceId = c.req.param("id");
  const body = await readBody<{ type: string; args: Row }>(c);
  const type = String(body.type ?? "");
  if (!(COMMAND_TYPES as readonly string[]).includes(type)) return c.json({ error: "invalid_type" }, 400);
  const device = await c.env.DB.prepare("SELECT id, venue_id, revoked_at, ts_site, last_payload FROM devices WHERE id = ?")
    .bind(deviceId)
    .first<{ id: string; venue_id: string; revoked_at: string | null; ts_site: number | null; last_payload: string | null }>();
  if (!device) return c.json({ error: "device_not_found" }, 404);
  if (device.revoked_at) return c.json({ error: "device_revoked" }, 409);

  let args: Row | null = null;
  if (type === "wifi_save") {
    const ssid = typeof body.args?.ssid === "string" ? body.args.ssid : "";
    const password = typeof body.args?.password === "string" ? body.args.password : "";
    if (!ssid.trim() || new TextEncoder().encode(ssid).length > 32) return c.json({ error: "invalid_ssid" }, 400);
    if (password && (password.length < 8 || password.length > 63)) return c.json({ error: "invalid_password" }, 400);
    args = { ssid, password, role: body.args?.role === "reserva" ? "reserva" : "arena" };
  }
  if (type === "tailscale_subnet") {
    // Pi vira ponte do Tailscale pra rede das câmeras. 4via6: cada Pi tem um número próprio (ts_site), então
    // várias arenas com a mesma faixa 192.168.10.0/24 não se misturam (câmera .10 da Pi 7 = 192-168-10-10-via-7).
    const action = body.args?.action === "off" ? "off" : body.args?.action === "on" ? "on" : null;
    if (!action) return c.json({ error: "invalid_args" }, 400);
    let site = device.ts_site;
    if (action === "on" && !site) {
      const used = await c.env.DB.prepare("SELECT ts_site FROM devices WHERE ts_site IS NOT NULL").all<{ ts_site: number }>();
      const taken = new Set(used.results.map((r) => r.ts_site));
      site = 1;
      while (taken.has(site) && site < 255) site++;
      if (taken.has(site)) return c.json({ error: "no_free_site" }, 409);
      await c.env.DB.prepare("UPDATE devices SET ts_site = ? WHERE id = ?").bind(site, device.id).run();
    }
    // faixa das câmeras = a da porta das câmeras (eth0/end0) que a Pi informou; padrão do Modo A
    let cidr = "192.168.10.0/24";
    try {
      const net = (JSON.parse(device.last_payload ?? "{}") as { net?: Record<string, string[]> }).net ?? {};
      const addr = (net.eth0 ?? net.end0 ?? []).find((a) => /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(a));
      if (addr) cidr = `${addr.split("/")[0].split(".").slice(0, 3).join(".")}.0/24`;
    } catch {
      /* payload antigo: fica o padrão */
    }
    args = { action, site: site ?? 0, cidr };
  }
  if (type === "live") {
    // Live no YouTube: a Pi repassa o vídeo da câmera (sem recodificar) pro endereço de transmissão.
    // A chave é segredo: sai do banco quando a Pi recebe (SECRET_TYPES).
    const a = body.args ?? {};
    const action = a.action === "stop" ? "stop" : a.action === "start" ? "start" : a.action === "link" ? "link" : null;
    if (!action) return c.json({ error: "invalid_args" }, 400);
    const ytRe = /^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\/\S+$/;
    if (action === "stop") args = { action };
    else if (action === "link") {
      // link pra assistir só existe depois que a live começou no YouTube: troca sem reiniciar a transmissão
      const watch = typeof a.watch_url === "string" ? a.watch_url.trim() : "";
      if (watch && !ytRe.test(watch)) return c.json({ error: "invalid_watch_url" }, 400);
      args = { action, watch_url: watch };
    } else {
      const court = typeof a.court_key === "string" ? a.court_key.trim() : "";
      const key = typeof a.key === "string" ? a.key.trim() : "";
      if (!court) return c.json({ error: "court_required" }, 400);
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) return c.json({ error: "invalid_stream_key" }, 400);
      const owned = await c.env.DB.prepare("SELECT 1 FROM courts WHERE public_key = ? AND venue_id = ?").bind(court, device.venue_id).first();
      if (!owned) return c.json({ error: "court_not_found" }, 404);
      const watch = typeof a.watch_url === "string" ? a.watch_url.trim() : "";
      if (watch && !ytRe.test(watch)) return c.json({ error: "invalid_watch_url" }, 400);
      const minutes = Math.min(480, Math.max(15, Number(a.max_minutes) || 180));
      // requested_at: a Pi recusa um "iniciar" que ficou na fila (Pi offline) e chegou muito depois
      args = { action, court_key: court, url: "rtmps://a.rtmps.youtube.com:443/live2", key, watch_url: watch, max_minutes: minutes, requested_at: new Date().toISOString() };
    }
  }
  if (type === "wifi_edit") {
    // Rede já salva na Pi (uuid do NetworkManager, vindo de "wifi_list"): trocar a senha ou esquecer.
    // switch: conectar agora (a Pi volta sozinha pra rede anterior se a nova ficar sem internet)
    const action = ["forget", "password", "switch"].includes(String(body.args?.action)) ? String(body.args?.action) : null;
    const uuid = typeof body.args?.uuid === "string" ? body.args.uuid : "";
    if (!action || !/^[0-9a-f-]{8,64}$/i.test(uuid)) return c.json({ error: "invalid_args" }, 400);
    const password = typeof body.args?.password === "string" ? body.args.password : "";
    if (action === "password" && (password.length < 8 || password.length > 63)) return c.json({ error: "invalid_password" }, 400);
    const name = typeof body.args?.name === "string" ? body.args.name.slice(0, 64) : "";
    args = { action, uuid, name, password: action === "password" ? password : "" };
  }
  if (type === "test_camera") {
    const a = body.args ?? {};
    const ip = typeof a.ip === "string" ? a.ip.trim() : "";
    if (!/^(\d{1,3})(\.\d{1,3}){3}$/.test(ip)) return c.json({ error: "invalid_ip" }, 400);
    const user = typeof a.user === "string" ? a.user : "";
    const password = typeof a.password === "string" ? a.password : "";
    if (!user || user.length > 64 || password.length > 64) return c.json({ error: "invalid_credentials" }, 400);
    const path = typeof a.path === "string" ? a.path.trim() : "";
    if (path && (!path.startsWith("/") || /\s/.test(path) || path.length > 200)) return c.json({ error: "invalid_path" }, 400);
    const brand = ["hikvision", "dahua", "intelbras", "generic"].includes(String(a.brand)) ? String(a.brand) : "auto";
    const port = Number(a.port) || 554;
    if (port < 1 || port > 65535) return c.json({ error: "invalid_port" }, 400);
    args = { ip, port, user, password, path, brand };
  }
  if (type === "camera_config") {
    const a = body.args ?? {};
    const ipRe = /^(\d{1,3})(\.\d{1,3}){3}$/;
    const ip = typeof a.ip === "string" ? a.ip.trim() : "";
    const newIp = typeof a.new_ip === "string" ? a.new_ip.trim() : "";
    if (!ipRe.test(ip) || (newIp && !ipRe.test(newIp))) return c.json({ error: "invalid_ip" }, 400);
    const action = ["configure", "video"].includes(String(a.action)) ? String(a.action) : "configure";
    const brand = String(a.brand ?? "").toLowerCase();
    if (!["hikvision", "hilook", "intelbras", "dahua"].includes(brand)) return c.json({ error: "unsupported_brand" }, 400);
    const user = typeof a.user === "string" && a.user ? a.user : "admin";
    const password = typeof a.password === "string" ? a.password : "";
    if (user.length > 64 || password.length > 64) return c.json({ error: "invalid_credentials" }, 400);
    const mac = typeof a.mac === "string" && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(a.mac) ? a.mac.toLowerCase() : "";
    args = { action, ip, new_ip: newIp, brand, user, password, mac, video: a.video !== false };
  }
  if (type === "trigger_clip") {
    const key = typeof body.args?.court_key === "string" ? body.args.court_key.trim() : "";
    if (key && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(key)) return c.json({ error: "invalid_court" }, 400);
    args = { court_key: key };
  }
  if (type === "bench_clip") {
    const key = typeof body.args?.court_key === "string" ? body.args.court_key.trim() : "";
    if (key && !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(key)) return c.json({ error: "invalid_court" }, 400);
    const runs = Math.min(Math.max(Number(body.args?.runs) || 2, 1), 4);
    args = { court_key: key, runs };
  }
  if (type === "set_cameras") {
    const cfg = body.args?.config as Row | undefined;
    if (!cfg || !Array.isArray(cfg.cameras)) return c.json({ error: "config_required" }, 400);
    const json = JSON.stringify({ config: { cameras: cfg.cameras, buttons: Array.isArray(cfg.buttons) ? cfg.buttons : [] } });
    if (json.length > 20_000) return c.json({ error: "config_too_large" }, 400);
    args = JSON.parse(json) as Row;
  }

  const id = `cmd_${randomHex(8)}`;
  const actor = c.get("accountEmail") ?? "admin";
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO device_commands (id, device_id, type, args, created_by) VALUES (?, ?, ?, ?, ?)",
    ).bind(id, device.id, type, args ? JSON.stringify(args) : null, actor),
    audit(c.env.DB, actor, `device.command.${type}`, device.id, device.venue_id),
  ]);
  return c.json({ id, status: "pending" }, 201);
});

adminRemote.get("/devices/:id/commands", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT * FROM device_commands WHERE device_id = ? ORDER BY created_at DESC LIMIT 30",
  )
    .bind(c.req.param("id"))
    .all<CommandRow>();
  return c.json({ commands: results.map(present), agent_latest: AGENT_LATEST, tools_version: TOOLS_BUNDLE.version });
});

adminRemote.post("/devices/:id/commands/:cid/cancel", async (c) => {
  const r = await c.env.DB.prepare(
    "UPDATE device_commands SET status = 'expired', done_at = datetime('now') WHERE id = ? AND device_id = ? AND status = 'pending'",
  )
    .bind(c.req.param("cid"), c.req.param("id"))
    .run();
  if (!r.meta.changes) return c.json({ error: "not_pending" }, 409);
  return c.json({ ok: true });
});

adminRemote.get("/devices/:id/commands/:cid/files/:name", async (c) => {
  const cmd = await c.env.DB.prepare("SELECT files FROM device_commands WHERE id = ? AND device_id = ?")
    .bind(c.req.param("cid"), c.req.param("id"))
    .first<{ files: string | null }>();
  const file = parseJson<Row[]>(cmd?.files ?? null, []).find((f) => f.name === c.req.param("name"));
  if (!file) return c.json({ error: "file_not_found" }, 404);
  const obj = await c.env.CLIPS.get(String(file.key));
  if (!obj) return c.json({ error: "file_not_found" }, 404);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set("cache-control", "private, max-age=300");
  return new Response(obj.body, { headers });
});

/** Diárias: arquivos de diagnóstico ficam 7 dias; histórico de comandos, 60. */
export async function purgeCommands(env: { DB: D1Database; CLIPS: R2Bucket }): Promise<number> {
  const { results } = await env.DB.prepare(
    "SELECT id, files FROM device_commands WHERE files IS NOT NULL AND created_at < datetime('now', '-7 days') LIMIT 200",
  ).all<{ id: string; files: string }>();
  const keys = results.flatMap((r) => parseJson<Row[]>(r.files, []).map((f) => String(f.key)));
  if (keys.length) await env.CLIPS.delete(keys);
  if (results.length) {
    await env.DB.batch(
      results.map((r) => env.DB.prepare("UPDATE device_commands SET files = NULL WHERE id = ?").bind(r.id)),
    );
  }
  await env.DB.prepare("DELETE FROM device_commands WHERE created_at < datetime('now', '-60 days')").run();
  return keys.length;
}
