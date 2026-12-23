/**
 * Aba Vídeo do portal da arena: o dono enquadra a câmera e escolhe o formato do replay.
 *
 * A Pi só entende a configuração inteira (`set_cameras`), e nela vão RTSP e IP das câmeras. Nada disso sai
 * daqui: a tela recebe só recorte/formato/foto por quadra, e quem monta o comando é o servidor, a partir da
 * última configuração lida da Pi (senhas já vêm como `***` e a própria Pi completa).
 */
import type { Context } from "hono";
import { randomHex, type Env } from "./lib";
import { audit, offlineWindow, oneOf, readBody, type Row } from "./queries";

type Ctx = Context<Env>;
type Crop = { x: number; y: number; zoom: number };
type Cmd = {
  id: string;
  type: "get_cameras" | "set_cameras" | "snapshot";
  status: "pending" | "sent" | "done" | "failed" | "expired";
  args: string | null;
  output: string | null;
  files: string | null;
  created_by: string | null;
  age_s: number;
  created_at: string;
  done_at: string | null;
};
type DeviceRow = { id: string; online: number; last_seen_at: string | null };
type Camera = Row & { court_key: string };

/** Gravar por cima de uma leitura mais velha que isso poderia desfazer uma mudança feita no local. */
const CONFIG_MAX_AGE_S = 30 * 60;
/** Ao abrir a aba: lê de novo se a leitura/foto for mais velha que isso. */
const REFRESH_AFTER_S = 10 * 60;
/** "Tirar outra foto" seguido: ignora. */
const PHOTO_GAP_S = 10;
const FORMATS = ["9:16", "16:9"] as const;
const PHOTO_RE = /^[a-z0-9][a-z0-9._-]{0,60}\.jpg$/i;

const active = (c: Cmd) => c.status === "pending" || c.status === "sent";
const photoName = (court: string) => `${court.replace(/[^\w.-]+/g, "_")}.jpg`;

function parse<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

const devicesOf = async (c: Ctx) =>
  (
    await c.env.DB.prepare(
      `SELECT id, last_seen_at, CASE WHEN last_seen_at > datetime('now', ?) THEN 1 ELSE 0 END AS online
       FROM devices WHERE venue_id = ? AND revoked_at IS NULL ORDER BY name`,
    )
      .bind(offlineWindow(c.env), c.get("venueId"))
      .all<DeviceRow>()
  ).results;

const commandsOf = async (c: Ctx, deviceId: string) =>
  (
    await c.env.DB.prepare(
      `SELECT id, type, status, args, output, files, created_by, created_at, done_at,
              CAST(strftime('%s', 'now') - strftime('%s', created_at) AS INTEGER) AS age_s
       FROM device_commands
       WHERE device_id = ? AND type IN ('get_cameras', 'set_cameras', 'snapshot')
       ORDER BY created_at DESC, rowid DESC LIMIT 40`,
    )
      .bind(deviceId)
      .all<Cmd>()
  ).results;

/** Configuração em vigor na Pi: a leitura mais nova, ou a gravação mais nova (feita ou a caminho). */
function currentConfig(cmds: Cmd[]): { cameras: Camera[]; buttons: unknown[]; age_s: number } | null {
  for (const cmd of cmds) {
    const cfg =
      cmd.type === "get_cameras" && cmd.status === "done"
        ? parse<Row>(cmd.output)
        : cmd.type === "set_cameras" && (active(cmd) || cmd.status === "done")
          ? (parse<{ config: Row }>(cmd.args)?.config ?? null)
          : null;
    if (!cfg || !Array.isArray(cfg.cameras)) continue;
    return {
      cameras: (cfg.cameras as Camera[]).filter((cam) => typeof cam?.court_key === "string"),
      buttons: Array.isArray(cfg.buttons) ? cfg.buttons : [],
      age_s: cmd.age_s,
    };
  }
  return null;
}

/** Altura do vídeo que a câmera entrega (pra avisar quando o zoom deixa borrado). */
function streamHeight(cmds: Cmd[], court: string): number | null {
  const read = cmds.find((cmd) => cmd.type === "get_cameras" && cmd.status === "done");
  const h = Number((parse<{ streams?: Record<string, Row> }>(read?.output ?? null)?.streams?.[court] ?? {}).height);
  return h > 0 ? h : null;
}

const cropOf = (cam: Row): Crop => {
  const c = (cam.crop && typeof cam.crop === "object" ? cam.crop : {}) as Row;
  const n = (v: unknown, d: number) => (Number.isFinite(Number(v ?? NaN)) ? Number(v) : d);
  return { x: n(c.x, 0.5), y: n(c.y, 0.5), zoom: n(c.zoom, 1) };
};

export async function handleVideo(c: Ctx) {
  const venueId = c.get("venueId");
  const [devices, courts] = await Promise.all([
    devicesOf(c),
    c.env.DB.prepare("SELECT id, name, public_key AS key FROM courts WHERE venue_id = ? ORDER BY name")
      .bind(venueId)
      .all<{ id: string; name: string; key: string }>(),
  ]);
  const perDevice = await Promise.all(devices.map(async (d) => ({ d, cmds: await commandsOf(c, d.id) })));

  const out = courts.results.map((co) => {
    for (const { d, cmds } of perDevice) {
      const cfg = currentConfig(cmds);
      const cam = cfg?.cameras.find((x) => x.court_key === co.key);
      if (!cfg || !cam) continue;
      const shots = cmds.filter((x) => x.type === "snapshot");
      const name = photoName(co.key);
      const shot = shots.find((x) => parse<Row[]>(x.files)?.some((f) => f.name === name));
      const newest = shots.find((x) => !active(x));
      return {
        ...co,
        camera: true,
        online: Boolean(d.online),
        paused: cam.paused === true,
        format: cam.format === "16:9" ? "16:9" : "9:16",
        crop: cropOf(cam),
        rotation: Number(cam.rotation) || 0,
        stream_height: streamHeight(cmds, co.key),
        /** Dá pra salvar: a configuração foi lida há pouco. */
        ready: Boolean(d.online) && cfg.age_s <= CONFIG_MAX_AGE_S,
        photo: shot ? { url: `/portal/video/photos/${shot.id}/${name}`, at: shot.done_at ?? shot.created_at } : null,
        /** A última tentativa de foto terminou sem esta câmera. */
        photo_failed: Boolean(newest && newest !== shot && newest.age_s < REFRESH_AFTER_S),
      };
    }
    return { ...co, camera: false, online: devices.some((d) => d.online), paused: false, format: "9:16", crop: cropOf({}), rotation: 0, stream_height: null, ready: false, photo: null, photo_failed: false };
  });

  const all = perDevice.flatMap((x) => x.cmds);
  return c.json({
    installed: devices.length > 0,
    online: devices.some((d) => d.online),
    last_seen_at: devices.map((d) => d.last_seen_at).filter(Boolean).sort().at(-1) ?? null,
    /** Já leu a configuração alguma vez (senão ainda não dá pra saber que quadra tem câmera). */
    known: perDevice.some((x) => currentConfig(x.cmds)),
    reading: all.some((x) => x.type === "get_cameras" && active(x)),
    shooting: all.some((x) => x.type === "snapshot" && active(x)),
    saves: all.filter((x) => x.type === "set_cameras").slice(0, 8).map((x) => ({ id: x.id, status: x.status })),
    courts: out,
  });
}

const insertCommand = (c: Ctx, deviceId: string, type: Cmd["type"], args: Row | null = null) => {
  const id = `cmd_${randomHex(8)}`;
  return {
    id,
    stmt: c.env.DB.prepare("INSERT INTO device_commands (id, device_id, type, args, created_by) VALUES (?, ?, ?, ?, ?)").bind(
      id,
      deviceId,
      type,
      args ? JSON.stringify(args) : null,
      `arena:${c.get("venueId")}`,
    ),
  };
};

/** Pede à Pi a configuração e uma foto de cada câmera, só se as que temos estão velhas (ou `photo: true`). */
export async function handleVideoRefresh(c: Ctx) {
  const body = await readBody<{ photo: boolean }>(c);
  const stmts: D1PreparedStatement[] = [];
  for (const d of await devicesOf(c)) {
    if (!d.online) continue; // ficaria na fila e rodaria fora de hora
    const cmds = await commandsOf(c, d.id);
    const cfg = currentConfig(cmds);
    if (!cmds.some((x) => x.type === "get_cameras" && active(x)) && (!cfg || cfg.age_s > REFRESH_AFTER_S)) {
      stmts.push(insertCommand(c, d.id, "get_cameras").stmt);
    }
    const shot = cmds.find((x) => x.type === "snapshot");
    const minAge = body.photo === true ? PHOTO_GAP_S : REFRESH_AFTER_S;
    if (!shot || (!active(shot) && shot.age_s > minAge)) stmts.push(insertCommand(c, d.id, "snapshot").stmt);
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json({ requested: stmts.length }, stmts.length ? 201 : 200);
}

/** Recorte e formato de uma quadra. O resto da configuração segue igual. */
export async function handleVideoSave(c: Ctx, courtId: string) {
  const venueId = c.get("venueId");
  const body = await readBody<{ crop: Partial<Crop> | null; format: string }>(c);
  const format = oneOf(FORMATS, body.format);
  if (!format) return c.json({ error: "invalid_format" }, 400);
  const raw = body.crop ?? { x: 0.5, y: 0.5, zoom: 1 };
  const inside = (v: unknown, lo: number, hi: number) => (typeof v === "number" && v >= lo && v <= hi ? Math.round(v * 1000) / 1000 : null);
  const x = inside(raw.x, 0, 1);
  const y = inside(raw.y, 0, 1);
  const zoom = inside(raw.zoom, 1, 2);
  if (x === null || y === null || zoom === null) return c.json({ error: "invalid_crop" }, 400);

  const court = await c.env.DB.prepare("SELECT public_key AS key, name FROM courts WHERE id = ? AND venue_id = ?")
    .bind(courtId, venueId)
    .first<{ key: string; name: string }>();
  if (!court) return c.json({ error: "court_not_found" }, 404);

  for (const d of await devicesOf(c)) {
    const cfg = currentConfig(await commandsOf(c, d.id));
    if (!cfg?.cameras.some((cam) => cam.court_key === court.key)) continue;
    if (!d.online) return c.json({ error: "device_offline" }, 409);
    if (cfg.age_s > CONFIG_MAX_AGE_S) return c.json({ error: "stale_config" }, 409);
    const cameras = cfg.cameras.map((cam) => {
      if (cam.court_key !== court.key) return cam;
      const { crop: _crop, format: _format, ...rest } = cam;
      const centered = x === 0.5 && y === 0.5 && zoom === 1;
      // sem o campo = padrão (centro / 9:16), como o painel do admin grava
      return { ...rest, ...(centered ? {} : { crop: { x, y, zoom } }), ...(format === "16:9" ? { format } : {}) };
    });
    const cmd = insertCommand(c, d.id, "set_cameras", { config: { cameras, buttons: cfg.buttons } });
    await c.env.DB.batch([
      cmd.stmt,
      audit(c.env.DB, `arena:${venueId}`, "video.crop", `${court.name}: ${format} x ${x} y ${y} zoom ${zoom}`, venueId),
    ]);
    return c.json({ id: cmd.id }, 201);
  }
  return c.json({ error: "camera_not_found" }, 404);
}

/** Foto da câmera (só das Pis da arena da sessão). */
export async function handleVideoPhoto(c: Ctx, cmdId: string, name: string) {
  if (!PHOTO_RE.test(name)) return c.json({ error: "photo_not_found" }, 404);
  const cmd = await c.env.DB.prepare(
    `SELECT k.files FROM device_commands k JOIN devices d ON d.id = k.device_id
     WHERE k.id = ? AND k.type = 'snapshot' AND d.venue_id = ?`,
  )
    .bind(cmdId, c.get("venueId"))
    .first<{ files: string | null }>();
  const file = parse<Row[]>(cmd?.files ?? null)?.find((f) => f.name === name);
  const obj = file ? await c.env.CLIPS.get(String(file.key)) : null;
  if (!obj) return c.json({ error: "photo_not_found" }, 404);
  return new Response(obj.body, {
    headers: { "content-type": "image/jpeg", "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600" },
  });
}
