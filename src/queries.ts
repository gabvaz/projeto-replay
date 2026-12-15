import type { Context } from "hono";
import { brtDayStartUtc, deviceOfflineSec, randomHex, todayBrt, type Bindings, type Env } from "./lib";
import { AGENT_BUNDLE } from "./generated/agent-bundle";

/** Helpers e queries usados pelo painel admin e pelo portal da arena. */

export type Row = Record<string, unknown>;

const HOT_TEMP_C = 75;
const QUEUE_ALERT = 3;
const FFMPEG_RESTARTS_ALERT = 3;

export async function readBody<T>(c: Context<Env>): Promise<Partial<T>> {
  return c.req.json<Partial<T>>().catch((): Partial<T> => ({}));
}

export function text(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().slice(0, max);
  return s || null;
}

export function cents(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

export function isDate(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
}

export function oneOf<T extends string>(list: readonly T[], v: unknown): T | null {
  return list.includes(v as T) ? (v as T) : null;
}

export function offlineWindow(env: Bindings): string {
  return `-${deviceOfflineSec(env)} seconds`;
}

export function addMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

export function parsePayload(raw: unknown): Row | null {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as Row;
  } catch {
    return null;
  }
}

export type Issue = { code: string; text: string };

/**
 * Anomalias do heartbeat: viram alerta no painel, forçam histórico no D1 e abrem alerta por
 * e-mail (o `code` é estável pro dedupe; o `text` muda com o valor).
 */
/** Acima disso o LED do botão já pode ter desistido (60 s) e o jogador acha que não gravou. */
const CLIP_SLOW_S = 45;
/** RAM livre abaixo disso (mínimo da última hora) ou serviço acima de 90% do MemoryMax → alerta. */
const MEM_AVAIL_MIN_MB = 100;
const MEM_SVC_RATIO = 0.9;

export function payloadIssueList(p: Row | null): Issue[] {
  if (!p) return [];
  const issues: Issue[] = [];
  if (typeof p.temp_c === "number" && p.temp_c >= HOT_TEMP_C) {
    issues.push({ code: "hot", text: `temp ${p.temp_c.toFixed(0)}°C` });
  }
  if (typeof p.throttled === "string" && !/^0x0$|^0$/.test(p.throttled)) {
    issues.push({ code: "throttled", text: `throttled ${p.throttled}` });
  }
  if (p.buffer_alive === false) issues.push({ code: "buffer", text: "buffer parado" });
  if (typeof p.queue_len === "number" && p.queue_len > QUEUE_ALERT) {
    issues.push({ code: "queue", text: `${p.queue_len} clips na fila` });
  }
  // Enquanto o agent tenta recuperar o ESP sozinho (pulso no EN, reabrir, reiniciar USB) não abre aviso.
  if (p.button_alive === false && p.button_recovering !== true) issues.push({ code: "button", text: "botão sem sinal" });
  const wifi = p.wifi as Row | undefined;
  const viaWifi = typeof p.uplink === "string" && /^wl/.test(p.uplink);
  if (wifi && viaWifi && typeof wifi.dbm === "number" && wifi.dbm <= -80) {
    issues.push({ code: "wifi_weak", text: `Wi‑Fi fraco (${wifi.dbm} dBm)` });
  }
  if (wifi?.reserve === true && viaWifi) {
    issues.push({ code: "reserve", text: "na rede reserva (hotspot)" });
  }
  if (typeof p.net_clash === "string") {
    // cabo e Wi‑Fi na mesma faixa: SSH pela rede local cai (incidente 14/12)
    issues.push({ code: "net_clash", text: `cabo na faixa do Wi‑Fi (${p.net_clash})` });
  }
  if (typeof p.ffmpeg_restarts_1h === "number" && p.ffmpeg_restarts_1h >= FFMPEG_RESTARTS_ALERT) {
    issues.push({ code: "camera", text: `câmera reiniciou ${p.ffmpeg_restarts_1h}x/h` });
  }
  // agent ≥ 0.11.0: o jogador espera mais que isso entre apertar e o vídeo ficar pronto
  const clips = p.clips as Row | undefined;
  if (clips && typeof clips.max_total_s === "number" && clips.max_total_s > CLIP_SLOW_S) {
    issues.push({ code: "clips_slow", text: `replay demorou até ${Math.round(clips.max_total_s)} s (1 h)` });
  }
  // agent ≥ 0.11.3: RAM. Buffer em /dev/shm é RAM e conta no MemoryMax do serviço (500 MB).
  const mem = p.mem as Row | undefined;
  if (mem) {
    const availMin = typeof mem.avail_min_1h_mb === "number" ? mem.avail_min_1h_mb : null;
    const svcMax = typeof mem.svc_max_1h_mb === "number" ? mem.svc_max_1h_mb : null;
    const limit = typeof mem.svc_limit_mb === "number" ? mem.svc_limit_mb : null;
    if (availMin != null && availMin < MEM_AVAIL_MIN_MB) {
      issues.push({ code: "memory", text: `pouca RAM livre (mínimo ${availMin} MB na última hora)` });
    } else if (svcMax != null && limit && svcMax >= limit * MEM_SVC_RATIO) {
      issues.push({ code: "memory", text: `serviço perto do limite de memória (${svcMax} de ${limit} MB)` });
    }
  }
  return issues;
}

export function payloadIssues(p: Row | null): string[] {
  return payloadIssueList(p).map((i) => i.text);
}

export function withDeviceStatus(d: Row): Row {
  const payload = parsePayload(d.last_payload);
  return {
    ...d,
    online: Boolean(d.online),
    last_payload: payload,
    issues: payloadIssues(payload),
    agent_latest: AGENT_BUNDLE.version,
  };
}

export function withInvoiceStatus(i: Row): Row {
  const overdue = i.status === "open" && String(i.due_date) < todayBrt();
  return { ...i, overdue };
}

export const byType = (rows: Row[]) =>
  Object.fromEntries(rows.map((r) => [String(r.type), Number(r.n)])) as Record<string, number>;

/** Início (UTC) da janela de `days` dias em BRT terminando hoje. */
export function seriesStartUtc(days = 30): string {
  const today = todayBrt();
  return brtDayStartUtc(
    new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10),
  );
}

/* ------------------------------------------------------------------ marca */

/** Mesma lista do CHECK da migração 0006. */
export const BRAND_COLORS = [
  "#d7ff3a",
  "#ffd23f",
  "#ff9f43",
  "#ff7a7a",
  "#ff7ac0",
  "#b99aff",
  "#4dd4ff",
  "#3ee6a0",
] as const;

export type Brand = { name: string; color: string | null; logo_url: string | null };

/** `logo_key` termina num sufixo aleatório por upload: vira o ?v= (cache imutável). */
export function brandOf(v: Row): Brand {
  const logoKey = typeof v.logo_key === "string" ? v.logo_key : null;
  return {
    name: String(v.public_name || v.name),
    color: typeof v.brand_color === "string" ? v.brand_color : null,
    logo_url: logoKey ? `/brand/${v.id}/logo?v=${logoKey.split("-").pop()}` : null,
  };
}

/* ------------------------------------------------- statements por arena */

export const courtsStmt = (db: D1Database, venueId: string) =>
  db
    .prepare(
      `SELECT co.id, co.name, co.public_key, co.created_at,
         (SELECT COUNT(*) FROM clip_events e WHERE e.court_id = co.id AND e.type = 'created'
            AND e.created_at >= datetime('now', '-7 days')) AS clips_7d,
         (SELECT COUNT(*) FROM clips cl WHERE cl.court_id = co.id AND cl.status = 'ready'
            AND cl.expires_at > datetime('now')) AS clips_live,
         (SELECT MAX(cl.created_at) FROM clips cl WHERE cl.court_id = co.id AND cl.status = 'ready') AS last_clip_at
       FROM courts co WHERE co.venue_id = ? ORDER BY co.name`,
    )
    .bind(venueId);

/** Apertos e clips enviados em 7 dias (tabela `d` = devices): a métrica principal do piloto. */
export const DEVICE_STATS_SQL = ["press", "clip_ok", "clip_fail"]
  .map(
    (t) => `(SELECT COUNT(*) FROM device_events e WHERE e.device_id = d.id AND e.type = '${t}'
             AND e.created_at > datetime('now', '-7 days')) AS ${t}_7d`,
  )
  .join(",\n");

export const devicesStmt = (db: D1Database, env: Bindings, venueId: string) =>
  db
    .prepare(
      `SELECT d.id, d.venue_id, d.kind, d.name, d.agent_version, d.last_seen_at, d.last_payload, d.revoked_at,
              d.created_at, d.ts_site, CASE WHEN d.last_seen_at > datetime('now', ?) THEN 1 ELSE 0 END AS online,
              ${DEVICE_STATS_SQL}
       FROM devices d WHERE d.venue_id = ? ORDER BY d.revoked_at IS NOT NULL, d.name`,
    )
    .bind(offlineWindow(env), venueId);

export const invoicesStmt = (db: D1Database, venueId: string) =>
  db.prepare("SELECT * FROM invoices WHERE venue_id = ? ORDER BY period DESC LIMIT 24").bind(venueId);

export const activeContractStmt = (db: D1Database, venueId: string) =>
  db
    .prepare(
      `SELECT * FROM contracts WHERE venue_id = ? AND (end_date IS NULL OR end_date >= ?)
       ORDER BY start_date DESC LIMIT 1`,
    )
    .bind(venueId, todayBrt());

export const totalsStmt = (db: D1Database, venueId: string, days = 30) =>
  db
    .prepare(
      `SELECT type, COUNT(*) AS n FROM clip_events
       WHERE venue_id = ? AND created_at >= datetime('now', ?) GROUP BY type`,
    )
    .bind(venueId, `-${days} days`);

export const seriesStmt = (db: D1Database, venueId: string, days = 30) =>
  db
    .prepare(
      `SELECT date(created_at, '-3 hours') AS day,
              SUM(type = 'created') AS clips, SUM(type = 'view') AS views,
              SUM(type = 'download') AS downloads, SUM(type = 'share') AS shares
       FROM clip_events WHERE venue_id = ? AND created_at >= ? GROUP BY day ORDER BY day`,
    )
    .bind(venueId, seriesStartUtc(days));

/** Clips de um dia (BRT). `venueId` null = todas as arenas (admin). */
export async function clipsForDay(
  db: D1Database,
  date: string,
  venueId: string | null,
  courtId: string | null = null,
): Promise<Row[]> {
  const start = brtDayStartUtc(date);
  const { results } = await db
    .prepare(
      `SELECT cl.id, cl.status, cl.bytes, cl.thumb_key, cl.aspect, cl.expires_at, co.id AS court_id,
              co.name AS court_name, co.public_key AS court_key, v.name AS venue_name,
              strftime('%H:%M', cl.created_at, '-3 hours') AS time_local,
              (SELECT COUNT(*) FROM clip_events e WHERE e.clip_id = cl.id AND e.type = 'view') AS views,
              (SELECT COUNT(*) FROM clip_events e WHERE e.clip_id = cl.id AND e.type = 'download') AS downloads
       FROM clips cl
       JOIN courts co ON co.id = cl.court_id
       JOIN venues v ON v.id = co.venue_id
       WHERE (? IS NULL OR co.venue_id = ?) AND (? IS NULL OR co.id = ?)
         AND cl.created_at >= ? AND cl.created_at < datetime(?, '+1 day')
       ORDER BY cl.created_at DESC
       LIMIT 300`,
    )
    .bind(venueId, venueId, courtId, courtId, start, start)
    .all<Row>();
  return results.map(({ thumb_key, ...clip }) => ({
    ...clip,
    thumb_url: thumb_key ? `/clips/${clip.id}/thumb.jpg` : null,
    play_url: `/clips/${clip.id}`,
  }));
}

/** Apaga vídeo + miniatura no R2 e a linha no D1. `venueId` restringe à arena (portal). */
export async function deleteClip(env: Bindings, clipId: string, venueId: string | null = null): Promise<boolean> {
  const clip = await env.DB.prepare(
    `SELECT cl.object_key, cl.thumb_key FROM clips cl JOIN courts co ON co.id = cl.court_id
     WHERE cl.id = ? AND (? IS NULL OR co.venue_id = ?)`,
  )
    .bind(clipId, venueId, venueId)
    .first<{ object_key: string; thumb_key: string | null }>();
  if (!clip) return false;
  await env.CLIPS.delete(clip.thumb_key ? [clip.object_key, clip.thumb_key] : [clip.object_key]);
  await env.DB.prepare("DELETE FROM clips WHERE id = ?").bind(clipId).run();
  return true;
}

/**
 * Apaga arena inteira: clips/R2, devices, quadras, contas portal, financeiro.
 * Equipamentos voltam pro estoque (não apaga o ativo físico).
 */
export async function deleteVenue(
  env: Bindings,
  venueId: string,
): Promise<{ ok: true; clips_deleted: number } | { ok: false; error: "venue_not_found" }> {
  const venue = await env.DB.prepare("SELECT id, logo_key FROM venues WHERE id = ?")
    .bind(venueId)
    .first<{ id: string; logo_key: string | null }>();
  if (!venue) return { ok: false, error: "venue_not_found" };

  const clips = (
    await env.DB.prepare(
      `SELECT cl.id, cl.object_key, cl.thumb_key
       FROM clips cl JOIN courts co ON co.id = cl.court_id
       WHERE co.venue_id = ?`,
    )
      .bind(venueId)
      .all<{ id: string; object_key: string; thumb_key: string | null }>()
  ).results;

  const r2Keys: string[] = [];
  for (const cl of clips) {
    r2Keys.push(cl.object_key);
    if (cl.thumb_key) r2Keys.push(cl.thumb_key);
  }
  if (venue.logo_key) r2Keys.push(venue.logo_key);
  const sponsorKeys = (
    await env.DB.prepare("SELECT image_key FROM venue_sponsors WHERE venue_id = ? AND image_key IS NOT NULL")
      .bind(venueId)
      .all<{ image_key: string }>()
  ).results.map((r) => r.image_key);
  r2Keys.push(...sponsorKeys);
  // R2 delete aceita batch; fatia pra não estourar limite.
  for (let i = 0; i < r2Keys.length; i += 100) {
    await env.CLIPS.delete(r2Keys.slice(i, i + 100));
  }

  const deviceIds = (
    await env.DB.prepare("SELECT id FROM devices WHERE venue_id = ?").bind(venueId).all<{ id: string }>()
  ).results.map((d) => d.id);
  const equipmentIds = (
    await env.DB.prepare("SELECT id FROM equipment WHERE venue_id = ?").bind(venueId).all<{ id: string }>()
  ).results.map((e) => e.id);

  const stmts: D1PreparedStatement[] = [];
  stmts.push(env.DB.prepare("DELETE FROM clip_events WHERE venue_id = ?").bind(venueId));
  stmts.push(
    env.DB.prepare(
      `DELETE FROM clips WHERE court_id IN (SELECT id FROM courts WHERE venue_id = ?)`,
    ).bind(venueId),
  );

  if (deviceIds.length) {
    const ph = deviceIds.map(() => "?").join(",");
    stmts.push(env.DB.prepare(`DELETE FROM device_events WHERE device_id IN (${ph})`).bind(...deviceIds));
    stmts.push(env.DB.prepare(`DELETE FROM alerts WHERE device_id IN (${ph})`).bind(...deviceIds));
    stmts.push(env.DB.prepare(`DELETE FROM heartbeats WHERE device_id IN (${ph})`).bind(...deviceIds));
  }

  if (equipmentIds.length) {
    const ph = equipmentIds.map(() => "?").join(",");
    stmts.push(env.DB.prepare(`DELETE FROM equipment_events WHERE equipment_id IN (${ph})`).bind(...equipmentIds));
  }
  stmts.push(
    env.DB.prepare(
      `UPDATE equipment
       SET venue_id = NULL, court_id = NULL, device_id = NULL, status = 'stock', installed_at = NULL
       WHERE venue_id = ?`,
    ).bind(venueId),
  );

  stmts.push(env.DB.prepare("DELETE FROM invoices WHERE venue_id = ?").bind(venueId));
  stmts.push(env.DB.prepare("DELETE FROM contracts WHERE venue_id = ?").bind(venueId));
  stmts.push(env.DB.prepare("DELETE FROM accounts WHERE venue_id = ? AND role = 'arena'").bind(venueId));
  stmts.push(env.DB.prepare("DELETE FROM venue_access_links WHERE venue_id = ?").bind(venueId));
  stmts.push(env.DB.prepare("DELETE FROM devices WHERE venue_id = ?").bind(venueId));
  stmts.push(env.DB.prepare("DELETE FROM courts WHERE venue_id = ?").bind(venueId));
  stmts.push(env.DB.prepare("DELETE FROM venue_key_history WHERE venue_id = ?").bind(venueId));
  stmts.push(env.DB.prepare("DELETE FROM venue_sponsors WHERE venue_id = ?").bind(venueId));
  stmts.push(env.DB.prepare("DELETE FROM audit_log WHERE venue_id = ?").bind(venueId));
  stmts.push(env.DB.prepare("DELETE FROM venues WHERE id = ?").bind(venueId));

  await env.DB.batch(stmts);
  return { ok: true, clips_deleted: clips.length };
}

export type VenueCamera = {
  court_key: string;
  device_id: string;
  device_name: string;
  /** IP/host da câmera (só o host: usuário e senha do RTSP nunca saem daqui). */
  host: string | null;
  rotation: number | null;
  /** A Pi diz no heartbeat que está gravando esta quadra. */
  live: boolean;
  /** Quando o cameras.json foi lido pela última vez (null = só pelo heartbeat). */
  read_at: string | null;
};

/**
 * Câmeras das Pis ativas da arena, por quadra: última leitura do cameras.json ("Ler câmeras")
 * cruzada com o heartbeat (`courts` = quadras que o agent está gravando agora).
 */
export async function venueCameras(db: D1Database, venueId: string): Promise<VenueCamera[]> {
  const { results } = await db
    .prepare(
      `SELECT d.id, d.name, d.last_payload, dc.output AS cameras_output, dc.done_at AS read_at
       FROM devices d
       LEFT JOIN device_commands dc ON dc.id = (
         SELECT x.id FROM device_commands x
         WHERE x.device_id = d.id AND x.type = 'get_cameras' AND x.status = 'done'
         ORDER BY x.done_at DESC LIMIT 1)
       WHERE d.venue_id = ? AND d.revoked_at IS NULL`,
    )
    .bind(venueId)
    .all<{ id: string; name: string; last_payload: string | null; cameras_output: string | null; read_at: string | null }>();
  const out: VenueCamera[] = [];
  for (const r of results) {
    const p = parsePayload(r.last_payload);
    const live = new Set(Array.isArray(p?.courts) ? (p.courts as unknown[]).filter((k): k is string => typeof k === "string") : []);
    const seen = new Set<string>();
    let cams: { court_key?: unknown; rtsp?: unknown; rotation?: unknown }[] = [];
    try {
      cams = r.cameras_output ? ((JSON.parse(r.cameras_output) as { cameras?: typeof cams }).cameras ?? []) : [];
    } catch {
      /* saída antiga/inválida: fica só o heartbeat */
    }
    for (const cam of cams) {
      if (typeof cam.court_key !== "string" || !cam.court_key) continue;
      seen.add(cam.court_key);
      const host = typeof cam.rtsp === "string" ? (cam.rtsp.match(/^rtsps?:\/\/(?:[^@/]*@)?([^:/?#]+)/i)?.[1] ?? null) : null;
      out.push({
        court_key: cam.court_key,
        device_id: r.id,
        device_name: r.name,
        host,
        rotation: typeof cam.rotation === "number" ? cam.rotation : null,
        live: live.has(cam.court_key),
        read_at: r.read_at,
      });
    }
    for (const k of live) {
      if (!seen.has(k)) out.push({ court_key: k, device_id: r.id, device_name: r.name, host: null, rotation: null, live: true, read_at: null });
    }
  }
  return out;
}

/**
 * Apaga uma quadra: replays dela (R2 + D1) e a quadra. Equipamentos ligados a ela ficam sem quadra.
 * Os eventos de uso (clip_events) ficam: guardam venue_id e mantêm os números da arena.
 */
export async function deleteCourt(env: Bindings, courtId: string): Promise<number> {
  const clips = (
    await env.DB.prepare("SELECT object_key, thumb_key FROM clips WHERE court_id = ?")
      .bind(courtId)
      .all<{ object_key: string; thumb_key: string | null }>()
  ).results;
  const r2Keys = clips.flatMap((c) => (c.thumb_key ? [c.object_key, c.thumb_key] : [c.object_key]));
  for (let i = 0; i < r2Keys.length; i += 100) await env.CLIPS.delete(r2Keys.slice(i, i + 100));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM clips WHERE court_id = ?").bind(courtId),
    env.DB.prepare("UPDATE equipment SET court_id = NULL WHERE court_id = ?").bind(courtId),
    env.DB.prepare("DELETE FROM courts WHERE id = ?").bind(courtId),
  ]);
  return clips.length;
}

export function audit(
  db: D1Database,
  actor: string,
  action: string,
  target: string | null,
  venueId: string | null,
): D1PreparedStatement {
  return db
    .prepare("INSERT INTO audit_log (actor, action, target, venue_id) VALUES (?, ?, ?, ?)")
    .bind(actor, action, target, venueId);
}

/* ---------------------------------------------------------------- faturas */

/**
 * Gera faturas de contratos ativos até o mês corrente (BRT). Idempotente:
 * só tenta meses depois do último já gerado e pula meses que a arena já tem fatura
 * (ex.: paga no contrato anterior); UNIQUE(venue_id, period) segura corrida.
 * Retorna o venue_id de cada fatura nova.
 */
export async function ensureInvoices(db: D1Database): Promise<string[]> {
  const current = todayBrt().slice(0, 7);
  const { results } = await db
    .prepare(
      `SELECT c.id, c.venue_id, c.monthly_cents, c.due_day, c.start_date, c.end_date,
              (SELECT MAX(period) FROM invoices i WHERE i.contract_id = c.id) AS last_period
       FROM contracts c
       WHERE c.end_date IS NULL OR c.end_date >= c.start_date
       ORDER BY c.start_date DESC`,
    )
    .all<{
      id: string;
      venue_id: string;
      monthly_cents: number;
      due_day: number;
      start_date: string;
      end_date: string | null;
      last_period: string | null;
    }>();

  const pending = results
    .map((c) => ({
      ...c,
      first: c.last_period ? addMonth(c.last_period) : c.start_date.slice(0, 7),
      last: c.end_date && c.end_date.slice(0, 7) < current ? c.end_date.slice(0, 7) : current,
    }))
    .filter((c) => c.first <= c.last);
  if (!pending.length) return [];

  const venueIds = [...new Set(pending.map((c) => c.venue_id))].slice(0, 90);
  const minPeriod = pending.reduce((m, c) => (c.first < m ? c.first : m), current);
  const existing = await db
    .prepare(
      `SELECT venue_id, period FROM invoices
       WHERE period >= ? AND venue_id IN (${venueIds.map(() => "?").join(",")})`,
    )
    .bind(minPeriod, ...venueIds)
    .all<{ venue_id: string; period: string }>();
  const taken = new Set(existing.results.map((r) => `${r.venue_id}|${r.period}`));

  const stmts: D1PreparedStatement[] = [];
  const generated: string[] = [];
  for (const c of pending) {
    if (!venueIds.includes(c.venue_id)) continue;
    let period = c.first;
    for (let guard = 0; period <= c.last && guard < 120; guard++, period = addMonth(period)) {
      const key = `${c.venue_id}|${period}`;
      if (taken.has(key)) continue;
      taken.add(key);
      generated.push(c.venue_id);
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO invoices (id, venue_id, contract_id, period, amount_cents, due_date)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            `inv_${randomHex(8)}`,
            c.venue_id,
            c.id,
            period,
            c.monthly_cents,
            `${period}-${String(c.due_day).padStart(2, "0")}`,
          ),
      );
    }
  }
  if (stmts.length) await db.batch(stmts);
  return generated;
}
