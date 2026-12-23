import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { admin, payloadIssues } from "./admin";
import { arena } from "./arena";
import { adminAuth, arenaAuth, edgeAuth, ensureBootstrapAdmin } from "./auth";
import { ALL_COURTS, hoursLabel, parseHours } from "./game";
import { cleanIndex, FRAME_PROBE, indexBytes, isKeyFrame, planTrim, SLOW, TrimError } from "./mp4";
import { brandOf } from "./queries";
import { clipSponsors, publicSponsors, serveSponsorImage, sponsorsForEdge } from "./sponsors";
import { CRON_ALERTS, runAlerts, runDaily } from "./jobs";
import { adminRemote, edgeRemote, takePendingCommands } from "./remote";
import {
  brtDayStartUtc,
  pastTime,
  retentionDays,
  sha256Hex,
  sqlTime,
  todayBrt,
  type Bindings,
  type Env,
} from "./lib";

type ClipRow = {
  id: string;
  court_id: string;
  object_key: string;
  thumb_key: string | null;
  status: string;
  content_type: string;
  bytes: number | null;
  created_at: string;
  ready_at: string | null;
  device_id: string | null;
  expires_at: string | null;
};

type EventType = "view" | "download" | "share";

const MAX_THUMB_BYTES = 1_000_000;
const HEARTBEAT_HISTORY_MIN = 15;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVICE_EVENT_TYPES = new Set([
  "press",
  "clip_ok",
  "clip_fail",
  "ffmpeg_restart",
  "boot",
  "queue_drop",
  "serial_up",
  "serial_down",
  "rf_ignore",
  "rf_learn",
  "camera_relocated",
  "camera_mac_learned",
]);
const MAX_EVENTS_PER_HEARTBEAT = 50;

const app = new Hono<Env>();

app.use("/api/*", cors());
app.use("/courts/*", cors());
app.use("/clips/*", cors());

/** Registra view/download/share. IP vira hash com sal diário (não rastreia entre dias). */
async function recordEvent(
  c: Context<Env>,
  clip: { id: string; court_id: string; venue_id: string },
  type: EventType,
): Promise<void> {
  const ip = c.req.header("cf-connecting-ip") ?? "";
  const ipHash = ip ? await sha256Hex(`${ip}|${todayBrt()}|${c.env.IP_HASH_SALT ?? ""}`) : null;
  await c.env.DB.prepare(
    "INSERT INTO clip_events (clip_id, court_id, venue_id, type, ip_hash) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(clip.id, clip.court_id, clip.venue_id, type, ipHash)
    .run();
}

app.use("/edge/*", edgeAuth);
app.route("/edge", edgeRemote);
app.use("/admin/*", adminAuth);
app.route("/admin", admin);
app.route("/admin", adminRemote);
app.use("/portal/*", arenaAuth);
app.route("/portal", arena);

/** Links mágicos legados → tela de login email/senha. */
app.get("/acesso/:token", (c) => c.redirect("/arena/entrar", 302));
app.get("/a/:token", (c) => c.redirect("/arena/entrar", 302));

app.get("/brand/:venueId/sponsors/:id", (c) => serveSponsorImage(c, c.req.param("venueId"), c.req.param("id"), true));

app.get("/brand/:venueId/logo", async (c) => {
  const venue = await c.env.DB.prepare("SELECT logo_key FROM venues WHERE id = ?")
    .bind(c.req.param("venueId"))
    .first<{ logo_key: string | null }>();
  if (!venue?.logo_key) return c.json({ error: "logo_not_found" }, 404);
  const object = await c.env.CLIPS.get(venue.logo_key);
  if (!object) return c.json({ error: "logo_not_found" }, 404);

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("x-content-type-options", "nosniff");
  headers.set(
    "cache-control",
    c.req.query("v") ? "public, max-age=31536000, immutable" : "public, max-age=3600",
  );
  return new Response(object.body, { headers });
});

app.get("/api/health", (c) =>
  c.json({
    ok: true,
    service: "projeto-replay",
    core: "upload/download",
    trigger: "local-only",
  }),
);

/**
 * Câmera da quadra gravando agora (o "câmera ligada" do site): a Pi da arena mandou sinal nos últimos
 * 3 min, com a câmera DESSA quadra gravando (agent ≥ 0.16.0: `buffers.<quadra>.ok`; antes, o sinal
 * geral `buffer_alive`) e a quadra no cameras.json dela. Usa o alias `co` (courts); public_key é [a-z0-9-].
 */
const COURT_LIVE_SQL = `EXISTS (
  SELECT 1 FROM devices d, json_each(json_extract(d.last_payload, '$.courts')) j
  WHERE d.venue_id = co.venue_id AND d.revoked_at IS NULL AND d.last_seen_at > datetime('now', '-3 minutes')
    AND j.value = co.public_key
    AND COALESCE(json_extract(d.last_payload, '$.buffers."' || co.public_key || '".ok'),
                 json_extract(d.last_payload, '$.buffer_alive'), 1) = 1)`;

/** Link da live no YouTube rodando nesta quadra (heartbeat da Pi há < 3 min, transmitindo, com link pra assistir). */
const LIVE_STREAM_SQL = `(SELECT json_extract(d.last_payload, '$.live.watch_url') FROM devices d
  WHERE d.venue_id = co.venue_id AND d.revoked_at IS NULL AND d.last_seen_at > datetime('now', '-3 minutes')
    AND json_extract(d.last_payload, '$.live.court_key') = co.public_key
    AND json_extract(d.last_payload, '$.live.on') = 1
  LIMIT 1)`;
const youtubeUrl = (u: string | null | undefined) => Boolean(u && /^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//.test(u));

/**
 * Dias (Brasília) com replay no ar e quantos em cada, do mais novo pro mais antigo: a página abre no dia
 * mais recente que tem lance (de manhã ou depois da meia-noite, "hoje" ainda está vazio) e só oferece
 * dias que têm o que ver. `where` é fixo no código, com um único parâmetro.
 */
async function replayDays(c: Context<Env>, where: string, id: string): Promise<{ date: string; count: number }[]> {
  const { results } = await c.env.DB.prepare(
    `SELECT strftime('%Y-%m-%d', cl.created_at, '-3 hours') AS date, COUNT(*) AS count
     FROM clips cl
     WHERE ${where} AND cl.status = 'ready' AND cl.expires_at > datetime('now') AND cl.created_at >= datetime('now', ?)
     GROUP BY date ORDER BY date DESC`,
  )
    .bind(id, `-${retentionDays(c.env) + 1} days`)
    .all<{ date: string; count: number }>();
  return results;
}

/** Dias com replay de cada quadra da arena: a página troca de quadra sem pedir nada ao servidor. */
async function courtDays(c: Context<Env>, venueId: string): Promise<Map<string, { date: string; count: number }[]>> {
  const { results } = await c.env.DB.prepare(
    `SELECT co.public_key AS court, strftime('%Y-%m-%d', cl.created_at, '-3 hours') AS date, COUNT(*) AS count
     FROM clips cl JOIN courts co ON co.id = cl.court_id
     WHERE co.venue_id = ? AND cl.status = 'ready' AND cl.expires_at > datetime('now') AND cl.created_at >= datetime('now', ?)
     GROUP BY co.id, date ORDER BY date DESC`,
  )
    .bind(venueId, `-${retentionDays(c.env) + 1} days`)
    .all<{ court: string; date: string; count: number }>();
  const byCourt = new Map<string, { date: string; count: number }[]>();
  for (const { court, ...day } of results) byCourt.set(court, [...(byCourt.get(court) ?? []), day]);
  return byCourt;
}

/** Soma os dias das quadras: os da arena inteira, do mais novo pro mais antigo. */
function sumDays(byCourt: Map<string, { date: string; count: number }[]>): { date: string; count: number }[] {
  const total = new Map<string, number>();
  for (const days of byCourt.values()) for (const d of days) total.set(d.date, (total.get(d.date) ?? 0) + d.count);
  return [...total].map(([date, count]) => ({ date, count })).sort((a, b) => (a.date < b.date ? 1 : -1));
}

app.get("/api/courts/:key", async (c) => {
  const court = await c.env.DB.prepare(
    `SELECT co.id, co.public_key AS key, co.name, v.id AS venue_id, v.name AS venue_name,
            v.public_key AS venue_key, v.public_name, v.brand_color, v.logo_key,
            ${COURT_LIVE_SQL} AS live,
            ${LIVE_STREAM_SQL} AS live_url
     FROM courts co JOIN venues v ON v.id = co.venue_id
     WHERE co.public_key = ?`,
  )
    .bind(c.req.param("key"))
    .first<{
      id: string;
      key: string;
      name: string;
      venue_id: string;
      venue_name: string;
      venue_key: string | null;
      public_name: string | null;
      brand_color: string | null;
      logo_key: string | null;
      live: number;
      live_url: string | null;
    }>();

  if (!court) return c.json({ error: "court_not_found" }, 404);
  const brand = brandOf({
    id: court.venue_id,
    name: court.venue_name,
    public_name: court.public_name,
    brand_color: court.brand_color,
    logo_key: court.logo_key,
  });
  const [siblings, days, sponsors] = await Promise.all([
    c.env.DB.prepare("SELECT public_key AS key, name FROM courts WHERE venue_id = ? ORDER BY name")
      .bind(court.venue_id)
      .all<{ key: string; name: string }>(),
    replayDays(c, "cl.court_id = ?", court.id),
    publicSponsors(c.env.DB, court.venue_id),
  ]);
  return c.json({
    key: court.key,
    name: court.name,
    venue_name: brand.name,
    venue_key: court.venue_key,
    brand,
    live: Boolean(court.live),
    courts_count: siblings.results.length,
    /** Quadras da mesma arena (trocar de quadra sem voltar). */
    courts: siblings.results,
    days,
    live_stream: youtubeUrl(court.live_url) ? { watch_url: court.live_url! } : null,
    sponsors,
    retention_days: retentionDays(c.env),
    today: todayBrt(),
  });
});

/* ------------------------------------------------- URLs públicas: /arenas, /quadras */

/** Arenas visíveis ao público: com slug, com quadra e fora de "churned". */
const PUBLIC_VENUE_WHERE = `v.public_key IS NOT NULL AND v.status != 'churned'
  AND EXISTS (SELECT 1 FROM courts co2 WHERE co2.venue_id = v.id)`;

const clipUrls = (id: string, thumbKey: string | null) => ({
  thumb_url: thumbKey ? `/clips/${id}/thumb.jpg` : null,
  play_url: `/clips/${id}`,
  download_url: `/clips/${id}?download=1`,
});

/** /arenas — todas as arenas. */
app.get("/api/venues", async (c) => {
  const dayStart = brtDayStartUtc(todayBrt());
  const { results } = await c.env.DB.prepare(
    `SELECT v.id, v.name, v.public_key AS key, v.city, v.public_name, v.brand_color, v.logo_key,
       (SELECT COUNT(*) FROM courts co WHERE co.venue_id = v.id) AS courts,
       (SELECT COUNT(*) FROM clips cl JOIN courts co ON co.id = cl.court_id
          WHERE co.venue_id = v.id AND cl.status = 'ready' AND cl.created_at >= ?) AS clips_today,
       (SELECT MAX(cl.created_at) FROM clips cl JOIN courts co ON co.id = cl.court_id
          WHERE co.venue_id = v.id AND cl.status = 'ready' AND cl.expires_at > datetime('now')) AS last_clip_at,
       (SELECT cl.id FROM clips cl JOIN courts co ON co.id = cl.court_id
          WHERE co.venue_id = v.id AND cl.status = 'ready' AND cl.expires_at > datetime('now') AND cl.thumb_key IS NOT NULL
          ORDER BY cl.created_at DESC LIMIT 1) AS last_thumb
     FROM venues v
     WHERE ${PUBLIC_VENUE_WHERE}
     ORDER BY COALESCE(v.public_name, v.name)`,
  )
    .bind(dayStart)
    .all<Record<string, unknown> & { key: string; city: string | null; courts: number; clips_today: number; last_clip_at: string | null; last_thumb: string | null }>();

  return c.json({
    venues: results.map((v) => ({
      key: v.key,
      name: brandOf(v).name,
      city: v.city,
      brand: brandOf(v),
      courts: v.courts,
      clips_today: v.clips_today,
      last_clip_at: v.last_clip_at,
      last_thumb_url: v.last_thumb ? `/clips/${v.last_thumb}/thumb.jpg` : null,
    })),
    today: todayBrt(),
  });
});

/** /quadras — todas as quadras de todas as arenas. */
app.get("/api/courts", async (c) => {
  const dayStart = brtDayStartUtc(todayBrt());
  const { results } = await c.env.DB.prepare(
    `SELECT co.public_key AS key, co.name, v.id, v.name AS venue_name, v.public_key AS venue_key,
            v.public_name, v.brand_color, v.logo_key, v.city,
       (SELECT COUNT(*) FROM clips cl WHERE cl.court_id = co.id AND cl.status = 'ready'
          AND cl.created_at >= ?) AS clips_today,
       (SELECT MAX(cl.created_at) FROM clips cl WHERE cl.court_id = co.id AND cl.status = 'ready'
          AND cl.expires_at > datetime('now')) AS last_clip_at,
       (SELECT cl.id FROM clips cl WHERE cl.court_id = co.id AND cl.status = 'ready'
          AND cl.expires_at > datetime('now') AND cl.thumb_key IS NOT NULL
          ORDER BY cl.created_at DESC LIMIT 1) AS last_thumb
     FROM courts co JOIN venues v ON v.id = co.venue_id
     WHERE ${PUBLIC_VENUE_WHERE} AND co.public_key IS NOT NULL
     ORDER BY COALESCE(v.public_name, v.name), co.name`,
  )
    .bind(dayStart)
    .all<Record<string, unknown> & { key: string; name: string; venue_key: string; city: string | null; clips_today: number; last_clip_at: string | null; last_thumb: string | null }>();

  return c.json({
    courts: results.map((r) => {
      const brand = brandOf({ id: r.id, name: r.venue_name, public_name: r.public_name, brand_color: r.brand_color, logo_key: r.logo_key });
      return {
        key: r.key,
        name: r.name,
        venue_key: r.venue_key,
        venue_name: brand.name,
        city: r.city,
        brand,
        clips_today: r.clips_today,
        last_clip_at: r.last_clip_at,
        last_thumb_url: r.last_thumb ? `/clips/${r.last_thumb}/thumb.jpg` : null,
      };
    }),
    today: todayBrt(),
  });
});

/** Endereço atual da arena; um endereço antigo (venue_key_history) leva ao atual. */
async function currentVenueKey(db: D1Database, key: string): Promise<string> {
  const direct = await db.prepare("SELECT 1 FROM venues WHERE public_key = ?").bind(key).first();
  if (direct) return key;
  const moved = await db
    .prepare("SELECT v.public_key FROM venue_key_history h JOIN venues v ON v.id = h.venue_id WHERE h.key = ?")
    .bind(key)
    .first<{ public_key: string | null }>();
  return moved?.public_key ?? key;
}

/** Arena: dados, quadras (com movimento do dia) e últimos replays de todas as quadras. */
app.get("/api/venues/:key", async (c) => {
  const venue = await c.env.DB.prepare(
    `SELECT id, name, public_key AS key, public_name, brand_color, logo_key
     FROM venues WHERE public_key = ?`,
  )
    .bind(await currentVenueKey(c.env.DB, c.req.param("key")))
    .first<{
      id: string;
      name: string;
      key: string;
      public_name: string | null;
      brand_color: string | null;
      logo_key: string | null;
    }>();
  if (!venue) return c.json({ error: "venue_not_found" }, 404);

  const dayStart = brtDayStartUtc(todayBrt());
  const [{ results: courts }, { results: latest }, daysByCourt] = await Promise.all([
    c.env.DB.prepare(
      `SELECT co.public_key AS key, co.name,
         (SELECT COUNT(*) FROM clips cl WHERE cl.court_id = co.id AND cl.status = 'ready'
            AND cl.created_at >= ?) AS clips_today,
         (SELECT MAX(cl.created_at) FROM clips cl WHERE cl.court_id = co.id AND cl.status = 'ready'
            AND cl.expires_at > datetime('now')) AS last_clip_at,
         (SELECT cl.id || '|' || cl.aspect || '|' || (cl.thumb_key IS NOT NULL) FROM clips cl
            WHERE cl.court_id = co.id AND cl.status = 'ready' AND cl.expires_at > datetime('now')
            ORDER BY cl.created_at DESC LIMIT 1) AS last_clip,
         ${COURT_LIVE_SQL} AS live,
         ${LIVE_STREAM_SQL} AS live_url
       FROM courts co WHERE co.venue_id = ? ORDER BY co.name`,
    )
      .bind(dayStart, venue.id)
      .all<{ key: string; name: string; clips_today: number; last_clip_at: string | null; last_clip: string | null; live: number; live_url: string | null }>(),
    c.env.DB.prepare(
      `SELECT cl.id, cl.bytes, cl.expires_at, cl.thumb_key, cl.aspect,
              strftime('%Y-%m-%d', cl.created_at, '-3 hours') AS date_local,
              strftime('%H:%M', cl.created_at, '-3 hours') AS time_local,
              CAST(strftime('%H', cl.created_at, '-3 hours') AS INTEGER) AS hour,
              co.public_key AS court_key, co.name AS court_name
       FROM clips cl JOIN courts co ON co.id = cl.court_id
       WHERE co.venue_id = ? AND cl.status = 'ready' AND cl.expires_at > datetime('now')
       ORDER BY cl.created_at DESC
       LIMIT 12`,
    )
      .bind(venue.id)
      .all<{ id: string; thumb_key: string | null } & Record<string, unknown>>(),
    courtDays(c, venue.id),
  ]);

  const brand = brandOf(venue);
  return c.json({
    key: venue.key,
    name: brand.name,
    brand,
    // foto do último replay de cada quadra (cartão da quadra na página da arena) e câmera ligada
    courts: courts.map(({ last_clip, live, live_url, ...co }) => {
      const [id, aspect, hasThumb] = (last_clip ?? "").split("|");
      return {
        ...co,
        live: Boolean(live),
        live_stream: youtubeUrl(live_url) ? { watch_url: live_url } : null,
        last_thumb_url: id && hasThumb === "1" ? `/clips/${id}/thumb.jpg` : null,
        last_aspect: aspect || null,
        days: daysByCourt.get(co.key) ?? [],
      };
    }),
    sponsors: await publicSponsors(c.env.DB, venue.id),
    latest: latest.map(({ thumb_key, ...clip }) => ({ ...clip, ...clipUrls(clip.id, thumb_key) })),
    days: sumDays(daysByCourt),
    retention_days: retentionDays(c.env),
    today: todayBrt(),
  });
});

/** Ícone na tela inicial: abre direto na arena de onde foi adicionado (no iPhone o atalho não enxerga o que o Safari guardou). */
app.get("/api/venues/:key/manifest", async (c) => {
  const venue = await c.env.DB.prepare("SELECT public_key AS key, COALESCE(public_name, name) AS name FROM venues WHERE public_key = ?")
    .bind(await currentVenueKey(c.env.DB, c.req.param("key")))
    .first<{ key: string; name: string }>();
  if (!venue) return c.json({ error: "venue_not_found" }, 404);
  const base = await (await c.env.ASSETS.fetch(new URL("/manifest.webmanifest", c.req.url))).json<Record<string, unknown>>();
  const start = `/arenas/${encodeURIComponent(venue.key)}`;
  return c.body(JSON.stringify({ ...base, id: start, start_url: start, name: `loop ${venue.name}` }), 200, {
    "content-type": "application/manifest+json",
    "cache-control": "public, max-age=3600",
  });
});

app.get("/api/venues/:key/clips", async (c) => {
  const date = c.req.query("date") ?? todayBrt();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "invalid_date" }, 400);
  const courtFilter = c.req.query("court")?.trim() || null;

  const venue = await c.env.DB.prepare("SELECT id FROM venues WHERE public_key = ?")
    .bind(await currentVenueKey(c.env.DB, c.req.param("key")))
    .first<{ id: string }>();
  if (!venue) return c.json({ error: "venue_not_found" }, 404);

  let courtId: string | null = null;
  if (courtFilter) {
    const court = await c.env.DB.prepare(
      "SELECT id FROM courts WHERE public_key = ? AND venue_id = ?",
    )
      .bind(courtFilter, venue.id)
      .first<{ id: string }>();
    if (!court) return c.json({ error: "court_not_found" }, 404);
    courtId = court.id;
  }

  const dayStart = `${date} 00:00:00`;
  const { results } = await c.env.DB.prepare(
    `SELECT cl.id, cl.bytes, cl.expires_at, cl.thumb_key, cl.aspect,
            strftime('%H:%M', cl.created_at, '-3 hours') AS time_local,
            CAST(strftime('%H', cl.created_at, '-3 hours') AS INTEGER) AS hour,
            co.public_key AS court_key, co.name AS court_name
     FROM clips cl
     JOIN courts co ON co.id = cl.court_id
     WHERE co.venue_id = ? AND cl.status = 'ready' AND cl.expires_at > datetime('now')
       AND (? IS NULL OR cl.court_id = ?)
       AND cl.created_at >= datetime(?, '+3 hours')
       AND cl.created_at < datetime(?, '+1 day', '+3 hours')
     ORDER BY cl.created_at DESC
     LIMIT 500`,
  )
    .bind(venue.id, courtId, courtId, dayStart, dayStart)
    .all<{
      id: string;
      bytes: number | null;
      expires_at: string;
      thumb_key: string | null;
      time_local: string;
      hour: number;
      court_key: string;
      court_name: string;
    }>();

  return c.json({
    date,
    court: courtFilter,
    clips: results.map(({ thumb_key, ...clip }) => ({
      ...clip,
      thumb_url: thumb_key ? `/clips/${clip.id}/thumb.jpg` : null,
      play_url: `/clips/${clip.id}`,
      download_url: `/clips/${clip.id}?download=1`,
    })),
  });
});

/** Clips ready de um dia no fuso de Brasília. */
app.get("/api/courts/:key/clips", async (c) => {
  const date = c.req.query("date") ?? todayBrt();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return c.json({ error: "invalid_date" }, 400);

  const court = await c.env.DB.prepare("SELECT id FROM courts WHERE public_key = ?")
    .bind(c.req.param("key"))
    .first<{ id: string }>();
  if (!court) return c.json({ error: "court_not_found" }, 404);

  const dayStart = `${date} 00:00:00`;
  const { results } = await c.env.DB.prepare(
    `SELECT id, bytes, expires_at, thumb_key, aspect,
            strftime('%H:%M', created_at, '-3 hours') AS time_local,
            CAST(strftime('%H', created_at, '-3 hours') AS INTEGER) AS hour
     FROM clips
     WHERE court_id = ? AND status = 'ready' AND expires_at > datetime('now')
       AND created_at >= datetime(?, '+3 hours')
       AND created_at < datetime(?, '+1 day', '+3 hours')
     ORDER BY created_at DESC
     LIMIT 300`,
  )
    .bind(court.id, dayStart, dayStart)
    .all<{
      id: string;
      bytes: number | null;
      expires_at: string;
      thumb_key: string | null;
      time_local: string;
      hour: number;
    }>();

  return c.json({
    date,
    clips: results.map(({ thumb_key, ...clip }) => ({
      ...clip,
      thumb_url: thumb_key ? `/clips/${clip.id}/thumb.jpg` : null,
      play_url: `/clips/${clip.id}`,
      download_url: `/clips/${clip.id}?download=1`,
    })),
  });
});

app.get("/api/clips/:id", async (c) => {
  const clip = await c.env.DB.prepare(
    `SELECT cl.id, cl.bytes, cl.expires_at, cl.thumb_key, cl.aspect,
            strftime('%Y-%m-%d', cl.created_at, '-3 hours') AS date_local,
            strftime('%H:%M', cl.created_at, '-3 hours') AS time_local,
            co.public_key AS court_key, co.name AS court_name, v.name AS venue_name,
            v.public_key AS venue_key, v.id AS venue_id, v.public_name, v.brand_color, v.logo_key
     FROM clips cl
     JOIN courts co ON co.id = cl.court_id
     JOIN venues v ON v.id = co.venue_id
     WHERE cl.id = ? AND cl.status = 'ready' AND cl.expires_at > datetime('now')`,
  )
    .bind(c.req.param("id"))
    .first<{ id: string; thumb_key: string | null } & Record<string, unknown>>();

  if (!clip) return c.json({ error: "clip_not_found" }, 404);
  const { thumb_key, venue_id, public_name, brand_color, logo_key, ...rest } = clip;
  const brand = brandOf({ id: venue_id, name: rest.venue_name, public_name, brand_color, logo_key });
  return c.json({
    ...rest,
    venue_name: brand.name,
    brand,
    ...(await clipSponsors(c.env.DB, String(venue_id))),
    thumb_url: thumb_key ? `/clips/${clip.id}/thumb.jpg` : null,
    play_url: `/clips/${clip.id}`,
    download_url: `/clips/${clip.id}?download=1`,
  });
});

/** view/share vêm do front; download é registrado no próprio GET do arquivo, menos o do vídeo em pé (feito no aparelho). */
app.post("/api/clips/:id/events", async (c) => {
  const body = await c.req.json<{ type?: string }>().catch((): { type?: string } => ({}));
  if (body.type !== "view" && body.type !== "share" && body.type !== "download") {
    return c.json({ error: "invalid_type" }, 400);
  }

  const clip = await c.env.DB.prepare(
    `SELECT cl.id, cl.court_id, co.venue_id
     FROM clips cl JOIN courts co ON co.id = cl.court_id
     WHERE cl.id = ?`,
  )
    .bind(c.req.param("id"))
    .first<{ id: string; court_id: string; venue_id: string }>();
  if (!clip) return c.json({ error: "clip_not_found" }, 404);

  await recordEvent(c, clip, body.type);
  return c.json({ ok: true });
});

/**
 * Pi pede um slot de upload.
 * Body: { court_key: "demo01", clip_id?: string, recorded_at?: ISO, aspect?: "9:16" | "16:9" }
 * Idempotente por clip_id: a fila do Pi repete o pedido depois de queda de internet.
 * recorded_at (até 24h atrás) vira o created_at, pra galeria mostrar a hora do lance.
 */
app.post("/edge/clips/upload-slot", async (c) => {
  const device = c.get("device");
  type SlotBody = { court_key?: string; clip_id?: string; recorded_at?: string; aspect?: string };
  const body = await c.req.json<SlotBody>().catch((): SlotBody => ({}));
  const courtKey = body.court_key;
  if (!courtKey) return c.json({ error: "court_key_required" }, 400);
  if (body.clip_id !== undefined && !UUID_RE.test(String(body.clip_id))) {
    return c.json({ error: "invalid_clip_id" }, 400);
  }

  const court = await c.env.DB.prepare(
    "SELECT id FROM courts WHERE public_key = ? AND venue_id = ?",
  )
    .bind(courtKey, device.venue_id)
    .first<{ id: string }>();

  if (!court) return c.json({ error: "court_not_found" }, 404);

  const clipId = body.clip_id?.toLowerCase() ?? crypto.randomUUID();
  const objectKey = `courts/${court.id}/${clipId}.mp4`;
  const recordedAt = pastTime(body.recorded_at, 24 * 3600_000) ?? sqlTime(new Date());

  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO clips (id, court_id, object_key, status, device_id, created_at, expires_at, aspect)
     VALUES (?, ?, ?, 'pending', ?, ?, datetime(?, ?), ?)`,
  )
    .bind(clipId, court.id, objectKey, device.id, recordedAt, recordedAt, `+${retentionDays(c.env)} days`, body.aspect === "16:9" ? "16:9" : "9:16")
    .run();

  const existing = await c.env.DB.prepare("SELECT device_id, status FROM clips WHERE id = ?")
    .bind(clipId)
    .first<{ device_id: string | null; status: string }>();
  if (existing?.device_id !== device.id) return c.json({ error: "clip_id_taken" }, 409);

  return c.json({
    status: existing.status,
    clip_id: clipId,
    upload_url: `/edge/clips/${clipId}/content`,
    thumbnail_url: `/edge/clips/${clipId}/thumbnail`,
    method: "PUT",
    content_type: "video/mp4",
  });
});

/** Pi faz PUT do MP4 no corpo da request. */
app.put("/edge/clips/:clipId/content", async (c) => {
  const device = c.get("device");
  const clipId = c.req.param("clipId");
  const contentType = c.req.header("content-type") ?? "video/mp4";

  const clip = await c.env.DB.prepare(
    "SELECT id, court_id, object_key, status, created_at FROM clips WHERE id = ? AND device_id = ?",
  )
    .bind(clipId, device.id)
    .first<ClipRow>();

  if (!clip) return c.json({ error: "clip_not_found" }, 404);
  if (clip.status !== "pending") return c.json({ error: "clip_already_uploaded" }, 409);

  const body = c.req.raw.body;
  if (!body) return c.json({ error: "empty_body" }, 400);

  const putResult = await c.env.CLIPS.put(clip.object_key, body, {
    httpMetadata: { contentType },
  });

  const bytes = putResult.size;

  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE clips
       SET status = 'ready', content_type = ?, bytes = ?, ready_at = datetime('now')
       WHERE id = ?`,
    ).bind(contentType, bytes, clipId),
    c.env.DB.prepare(
      `INSERT INTO clip_events (clip_id, court_id, venue_id, type, created_at)
       VALUES (?, ?, ?, 'created', ?)`,
    ).bind(clipId, clip.court_id, device.venue_id, clip.created_at),
  ]);

  return c.json({
    clip_id: clipId,
    status: "ready",
    bytes,
    play_url: `/clips/${clipId}`,
  });
});

/** Miniatura JPG do clip (1 frame extraído no Pi). */
app.put("/edge/clips/:clipId/thumbnail", async (c) => {
  const device = c.get("device");
  const clipId = c.req.param("clipId");

  const clip = await c.env.DB.prepare(
    "SELECT id, court_id FROM clips WHERE id = ? AND device_id = ?",
  )
    .bind(clipId, device.id)
    .first<{ id: string; court_id: string }>();
  if (!clip) return c.json({ error: "clip_not_found" }, 404);

  const bytes = await c.req.arrayBuffer();
  if (!bytes.byteLength) return c.json({ error: "empty_body" }, 400);
  if (bytes.byteLength > MAX_THUMB_BYTES) return c.json({ error: "thumbnail_too_large" }, 413);

  const thumbKey = `courts/${clip.court_id}/${clipId}.jpg`;
  await c.env.CLIPS.put(thumbKey, bytes, { httpMetadata: { contentType: "image/jpeg" } });
  await c.env.DB.prepare("UPDATE clips SET thumb_key = ? WHERE id = ?")
    .bind(thumbKey, clipId)
    .run();

  return c.json({ ok: true, thumb_url: `/clips/${clipId}/thumb.jpg` });
});

/**
 * Saúde do Pi a cada ~60s. O último payload fica em devices.last_payload (o painel lê dali);
 * histórico em heartbeats só a cada 15 min ou quando algo muda — escrita no D1 é o limite do grátis.
 */
app.post("/edge/heartbeat", async (c) => {
  const device = c.get("device");
  const payload = await c.req
    .json<Record<string, unknown>>()
    .catch((): Record<string, unknown> => ({}));
  const agentVersion = typeof payload.agent_version === "string" ? payload.agent_version : null;
  // Eventos vão pra device_events; o resto é o "último estado" do device.
  const { events: rawEvents, ...state } = payload;
  const events = (Array.isArray(rawEvents) ? rawEvents : [])
    .slice(0, MAX_EVENTS_PER_HEARTBEAT)
    .flatMap((e: unknown) => {
      const ev = e as Record<string, unknown> | null;
      const at = pastTime(ev?.at, 30 * 86400_000);
      if (!ev || !DEVICE_EVENT_TYPES.has(String(ev.type)) || !at) return [];
      const detail = typeof ev.detail === "string" ? ev.detail.slice(0, 200) : null;
      return [{ type: String(ev.type), detail, at }];
    });
  const json = JSON.stringify(state).slice(0, 4000);

  const prev = await c.env.DB.prepare(
    `SELECT d.agent_version,
            (SELECT MAX(created_at) FROM heartbeats h WHERE h.device_id = d.id) AS last_history
     FROM devices d WHERE d.id = ?`,
  )
    .bind(device.id)
    .first<{ agent_version: string | null; last_history: string | null }>();

  const historyDue =
    !prev?.last_history ||
    Date.parse(`${prev.last_history.replace(" ", "T")}Z`) <= Date.now() - HEARTBEAT_HISTORY_MIN * 60_000;
  const anomaly =
    payloadIssues(state).length > 0 || (agentVersion !== null && agentVersion !== prev?.agent_version);

  const stmts = [
    c.env.DB.prepare(
      `UPDATE devices
       SET last_seen_at = datetime('now'), last_payload = ?, agent_version = COALESCE(?, agent_version)
       WHERE id = ?`,
    ).bind(json, agentVersion, device.id),
  ];
  if (historyDue || anomaly) {
    stmts.push(
      c.env.DB.prepare("INSERT INTO heartbeats (device_id, payload) VALUES (?, ?)").bind(device.id, json),
    );
  }
  for (const ev of events) {
    stmts.push(
      c.env.DB.prepare(
        "INSERT INTO device_events (device_id, type, detail, created_at) VALUES (?, ?, ?, ?)",
      ).bind(device.id, ev.type, ev.detail, ev.at),
    );
  }
  await c.env.DB.batch(stmts);
  // Comandos remotos do painel saem aqui (a Pi não aceita conexão de entrada).
  const commands = await takePendingCommands(c.env.DB, device.id);
  // Patrocinadores: a Pi compara a versão e baixa /edge/sponsors quando muda.
  const sponsorsVersion = (await sponsorsForEdge(c.env.DB, device.venue_id)).version;

  return c.json({
    ok: true,
    device_id: device.id,
    history: historyDue || anomaly,
    events: events.length,
    server_time: new Date().toISOString(),
    commands,
    sponsors_version: sponsorsVersion,
  });
});

/** Patrocinadores da arena da Pi, com posição (frações do quadro 540x960). Imagem em /edge/sponsors/:id/image. */
app.get("/edge/sponsors", async (c) => c.json(await sponsorsForEdge(c.env.DB, c.get("device").venue_id)));
app.get("/edge/sponsors/:id/image", (c) => serveSponsorImage(c, c.get("device").venue_id, c.req.param("id"), false));

app.get("/clips/:clipId/thumb.jpg", async (c) => {
  const clip = await c.env.DB.prepare(
    "SELECT thumb_key FROM clips WHERE id = ? AND expires_at > datetime('now')",
  )
    .bind(c.req.param("clipId"))
    .first<{ thumb_key: string | null }>();
  if (!clip?.thumb_key) return c.json({ error: "thumbnail_not_found" }, 404);

  const object = await c.env.CLIPS.get(clip.thumb_key);
  if (!object) return c.json({ error: "thumbnail_not_found" }, 404);

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", "public, max-age=86400");
  return new Response(object.body, { headers });
});

/** Índice do vídeo: quase sempre cabe nos primeiros 64 KB; acima do teto não é clipe nosso. */
const INDEX_PROBE = 64 * 1024;
const INDEX_MAX = 4 * 1024 * 1024;
/** Marcas falsas seguidas que valem a pena conferir (na prática, uma). */
const MAX_FAKE_KEYS = 5;

/** `/clips/:id?start=&end=` — só o trecho pedido (segundos), sem recodificar; `&slow=1`, em câmera lenta. Ver src/mp4.ts. */
async function serveTrim(c: Context<Env>, clip: ClipRow & { venue_id: string }, asDownload: boolean): Promise<Response> {
  const start = Number(c.req.query("start"));
  const end = Number(c.req.query("end"));
  const slow = c.req.query("slow") === "1";
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return c.json({ error: "invalid_range" }, 400);

  const read = async (offset: number, length: number) => {
    const o = await c.env.CLIPS.get(clip.object_key, { range: { offset, length } });
    return o ? new Uint8Array(await o.arrayBuffer()) : null;
  };
  let head = await read(0, INDEX_PROBE);
  if (!head) return c.json({ error: "object_missing" }, 404);

  let plan;
  try {
    const size = indexBytes(head);
    if (size === null || size > INDEX_MAX) throw new TrimError("índice fora do começo do arquivo");
    if (size > head.length) head = (await read(0, size)) ?? head;
    head = cleanIndex(head) ?? head;
    const index = head;
    // e, se sobrou alguma marca falsa de quadro-chave, confere no próprio quadro antes de começar por ele
    const fake = new Set<number>();
    for (;;) {
      plan = planTrim(index, start, end, slow ? SLOW : 1, fake);
      const frame = fake.size < MAX_FAKE_KEYS && (await read(plan.key, FRAME_PROBE));
      if (!frame || isKeyFrame(frame)) break;
      fake.add(plan.key);
    }
  } catch (err) {
    // RangeError = índice truncado/corrompido lido além do fim
    if (!(err instanceof TrimError || err instanceof RangeError)) throw err;
    console.warn(`corte recusado ${clip.id}: ${err.message}`);
    return c.json({ error: "trim_unsupported" }, 422);
  }

  const part = await c.env.CLIPS.get(clip.object_key, { range: { offset: plan.from, length: plan.to - plan.from } });
  if (!part) return c.json({ error: "object_missing" }, 404);

  const { readable, writable } = new FixedLengthStream(plan.head.length + plan.to - plan.from);
  const send = async () => {
    const w = writable.getWriter();
    await w.write(plan.head);
    w.releaseLock();
    await part.body.pipeTo(writable);
  };
  // quem cancela o download derruba o envio: não é erro
  c.executionCtx.waitUntil(send().catch(() => {}));
  if (asDownload) c.executionCtx.waitUntil(recordEvent(c, clip, "download"));

  const headers = new Headers({ "content-type": "video/mp4", "cache-control": "private, max-age=60" });
  if (asDownload) headers.set("content-disposition", `attachment; filename="replay-${clip.id}-${slow ? "camera-lenta" : "trecho"}.mp4"`);
  return new Response(readable, { headers });
}

/** O pedaço `[offset, offset+length)` do arquivo com o começo trocado por `head` (mesmo tamanho do original). */
function withHead(c: Context<Env>, body: ReadableStream<Uint8Array>, offset: number, length: number, head: Uint8Array): ReadableStream {
  const { readable, writable } = new FixedLengthStream(length);
  const send = async () => {
    const r = body.getReader();
    const w = writable.getWriter();
    try {
      for (let at = offset; at < head.length; ) {
        const { done, value } = await r.read();
        if (done) break;
        const chunk = value.slice();
        chunk.set(head.subarray(at, at + chunk.length));
        await w.write(chunk);
        at += chunk.length;
      }
    } finally {
      r.releaseLock();
      w.releaseLock();
    }
    await body.pipeTo(writable);
  };
  // quem fecha o vídeo no meio derruba o envio: não é erro
  c.executionCtx.waitUntil(send().catch(() => body.cancel().catch(() => {})));
  return readable;
}

/** Stream / download do vídeo (bucket permanece privado). Com `start`/`end`, só o trecho. */
app.get("/clips/:clipId", async (c) => {
  const clipId = c.req.param("clipId");
  const asDownload = c.req.query("download") === "1";

  const clip = await c.env.DB.prepare(
    `SELECT cl.id, cl.court_id, cl.object_key, cl.status, co.venue_id
     FROM clips cl JOIN courts co ON co.id = cl.court_id
     WHERE cl.id = ? AND cl.expires_at > datetime('now')`,
  )
    .bind(clipId)
    .first<ClipRow & { venue_id: string }>();

  if (!clip) return c.json({ error: "clip_not_found" }, 404);
  if (clip.status !== "ready") return c.json({ error: "clip_not_ready" }, 409);
  if (c.req.query("start") !== undefined || c.req.query("end") !== undefined) return serveTrim(c, clip, asDownload);

  // o índice (começo do arquivo) sai sem as marcas falsas de quadro-chave do chip da Pi; lido junto, sem atrasar o play
  const from = /^bytes=(\d+)-/.exec(c.req.header("range") ?? "bytes=0-")?.[1];
  const wantsIndex = c.req.method !== "HEAD" && from !== undefined && Number(from) < INDEX_PROBE;
  const [object, head] = await Promise.all([
    c.env.CLIPS.get(clip.object_key, { range: c.req.raw.headers, onlyIf: c.req.raw.headers }),
    wantsIndex
      ? c.env.CLIPS.get(clip.object_key, { range: { offset: 0, length: INDEX_PROBE } })
          .then(async (o) => o && cleanIndex(new Uint8Array(await o.arrayBuffer())))
          .catch(() => null)
      : null,
  ]);
  if (!object) return c.json({ error: "object_missing" }, 404);

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", "private, max-age=60");
  if (asDownload) {
    headers.set("content-disposition", `attachment; filename="replay-${clipId}.mp4"`);
  }

  if (!("body" in object)) return new Response(null, { status: 304, headers });

  if (asDownload && !c.req.header("range")) {
    c.executionCtx.waitUntil(recordEvent(c, clip, "download"));
  }

  if (c.req.header("range") && object.range && "offset" in object.range) {
    const offset = object.range.offset ?? 0;
    const length = object.range.length ?? object.size - offset;
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("content-length", String(length));
    const body = head && offset < head.length ? withHead(c, object.body, offset, length, head) : object.body;
    return new Response(body, { status: 206, headers });
  }

  headers.set("content-length", String(object.size));
  return new Response(head ? withHead(c, object.body, 0, object.size, head) : object.body, { headers });
});

/** Página do clip com og:* pra prévia no WhatsApp/Instagram; o resto é o SPA. */
async function clipOgPage(c: Context<Env>, id: string) {
  const indexRes = await c.env.ASSETS.fetch(new URL("/", c.req.url));
  const clip = await c.env.DB.prepare(
    `SELECT cl.id, cl.thumb_key, co.name AS court_name, COALESCE(v.public_name, v.name) AS venue_name,
            strftime('%d/%m %H:%M', cl.created_at, '-3 hours') AS when_local
     FROM clips cl
     JOIN courts co ON co.id = cl.court_id
     JOIN venues v ON v.id = co.venue_id
     WHERE cl.id = ? AND cl.status = 'ready' AND cl.expires_at > datetime('now')`,
  )
    .bind(id)
    .first<{
      id: string;
      thumb_key: string | null;
      court_name: string;
      venue_name: string;
      when_local: string;
    }>();
  if (!clip) return indexRes;

  const origin = new URL(c.req.url).origin;
  return withPreview(indexRes, {
    title: `loop · ${clip.venue_name} · ${clip.court_name} · ${clip.when_local}`,
    url: `${origin}/replay/${clip.id}`,
    image: clip.thumb_key ? `${origin}/clips/${clip.id}/thumb.jpg` : null,
  });
}

/**
 * Link do jogo (`/jogo/:arena/:quadra/:dia/19-21`), que vai pro grupo: aqui só entra a prévia; o site abre a
 * quadra já filtrada. Endereço próprio pra página do QR (`/arenas/*`) continuar saindo direto dos arquivos.
 */
app.get("/jogo/:arena/:court/:date/:hours", async (c) => {
  const { arena: venueKey, court, date } = c.req.param();
  const indexRes = await c.env.ASSETS.fetch(new URL("/", c.req.url));
  const hours = parseHours(c.req.param("hours"));
  if (!hours || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return indexRes;

  const venue = await c.env.DB.prepare("SELECT id, COALESCE(public_name, name) AS name FROM venues WHERE public_key = ?")
    .bind(await currentVenueKey(c.env.DB, venueKey))
    .first<{ id: string; name: string }>();
  if (!venue) return indexRes;
  const picked =
    court === ALL_COURTS
      ? null
      : await c.env.DB.prepare("SELECT id, name FROM courts WHERE public_key = ? AND venue_id = ?").bind(court, venue.id).first<{ id: string; name: string }>();
  if (court !== ALL_COURTS && !picked) return indexRes;

  const dayStart = `${date} 00:00:00`;
  const found = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n, MAX(CASE WHEN cl.thumb_key IS NOT NULL THEN cl.created_at || '|' || cl.id END) AS last
     FROM clips cl JOIN courts co ON co.id = cl.court_id
     WHERE co.venue_id = ? AND (? IS NULL OR cl.court_id = ?) AND cl.status = 'ready' AND cl.expires_at > datetime('now')
       AND cl.created_at >= datetime(?, '+3 hours', ?) AND cl.created_at < datetime(?, '+3 hours', ?)`,
  )
    .bind(venue.id, picked?.id ?? null, picked?.id ?? null, dayStart, `+${hours.from} hours`, dayStart, `+${hours.to} hours`)
    .first<{ n: number; last: string | null }>();

  const url = new URL(c.req.url);
  const thumb = found?.last?.split("|")[1];
  const where = picked ? `${picked.name}, ${venue.name}` : venue.name;
  const n = found?.n ?? 0;
  return withPreview(indexRes, {
    title: `Lances do jogo de ${date.slice(8, 10)}/${date.slice(5, 7)}, ${hoursLabel(hours)}`,
    description: n > 0 ? `${where}. ${n === 1 ? "1 replay" : `${n} replays`} pra ver, salvar e enviar.` : `${where}. Veja os replays do jogo.`,
    url: `${url.origin}${url.pathname}`,
    image: thumb ? `${url.origin}/clips/${thumb}/thumb.jpg` : null,
  });
});

/** Página do site com a prévia que o WhatsApp/Instagram mostra no link. */
function withPreview(page: Response, p: { title: string; description?: string; url: string; image: string | null }): Response {
  const content = (value: string | null | undefined) => ({
    element(el: Element) {
      if (value) el.setAttribute("content", value);
      else el.remove();
    },
  });
  const out = new HTMLRewriter()
    .on("title", {
      element(el) {
        el.setInnerContent(p.title);
      },
    })
    .on('meta[property="og:title"]', content(p.title))
    .on('meta[property="og:url"]', content(p.url))
    .on('meta[property="og:image"]', content(p.image));
  if (p.description) out.on('meta[property="og:description"]', content(p.description));
  return out.transform(page);
}

app.get("/replay/:id", (c) => clipOgPage(c, c.req.param("id")));
app.get("/v/:id", (c) => clipOgPage(c, c.req.param("id")));

/**
 * URLs antigas de quadra (QR impresso!) → /arenas/:arena/:quadra. Quadra inexistente: deixa o SPA
 * mostrar "quadra não encontrada".
 */
async function courtRedirect(c: Context<Env>, key: string, suffix = ""): Promise<Response> {
  const row = await c.env.DB.prepare(
    `SELECT v.public_key AS venue_key FROM courts co JOIN venues v ON v.id = co.venue_id WHERE co.public_key = ?`,
  )
    .bind(key)
    .first<{ venue_key: string | null }>();
  if (!row?.venue_key) return c.env.ASSETS.fetch(c.req.raw);
  const search = new URL(c.req.url).search;
  return c.redirect(`/arenas/${encodeURIComponent(row.venue_key)}/${encodeURIComponent(key)}${suffix}${search}`, 301);
}

function galleryRedirect(c: Context<Env>, key: string): Response {
  const url = new URL(c.req.url);
  const court = url.searchParams.get("court");
  url.searchParams.delete("court");
  const base = `/arenas/${encodeURIComponent(key)}${court ? `/${encodeURIComponent(court)}` : ""}`;
  return c.redirect(`${base}${url.search}`, 301);
}

app.get("/quadra/:key", (c) => courtRedirect(c, c.req.param("key")));
app.get("/quadra/:key/qr", (c) => courtRedirect(c, c.req.param("key"), "/qr"));
app.get("/galeria/:key", (c) => galleryRedirect(c, c.req.param("key")));

app.get("/c/:key", (c) => c.redirect(`/quadra/${c.req.param("key")}`, 301));
app.get("/q/:key", (c) => c.redirect(`/quadra/${c.req.param("key")}${new URL(c.req.url).search}`, 301));
app.get("/q/:key/qr", (c) => c.redirect(`/quadra/${c.req.param("key")}/qr`, 301));
app.get("/g/:key", (c) => galleryRedirect(c, c.req.param("key")));

/** Mantido p/ compatibilidade; o front usa /api/courts/:key/clips. */
app.get("/courts/:publicKey/clips", async (c) => {
  const court = await c.env.DB.prepare(
    "SELECT id, name, public_key FROM courts WHERE public_key = ?",
  )
    .bind(c.req.param("publicKey"))
    .first<{ id: string; name: string; public_key: string }>();
  if (!court) return c.json({ error: "court_not_found" }, 404);

  const limit = Math.min(Number(c.req.query("limit") ?? 50), 100);
  const { results } = await c.env.DB.prepare(
    `SELECT id, court_id, status, content_type, bytes, created_at, ready_at, expires_at
     FROM clips
     WHERE court_id = ? AND status = 'ready' AND expires_at > datetime('now')
     ORDER BY created_at DESC
     LIMIT ?`,
  )
    .bind(court.id, limit)
    .all<ClipRow>();

  return c.json({
    court,
    clips: results.map((clip) => ({
      ...clip,
      play_url: `/clips/${clip.id}`,
      download_url: `/clips/${clip.id}?download=1`,
    })),
  });
});

export default {
  async fetch(request, env, ctx) {
    await ensureBootstrapAdmin(env);
    return app.fetch(request, env, ctx);
  },
  async scheduled(controller, env, ctx) {
    const job = controller.cron === CRON_ALERTS ? "alerts" : "daily";
    ctx.waitUntil(
      (job === "alerts" ? runAlerts(env) : runDaily(env)).then((r) =>
        console.log(JSON.stringify({ event: job, ...r })),
      ),
    );
  },
} satisfies ExportedHandler<Bindings>;
