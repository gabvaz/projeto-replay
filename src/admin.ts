import { Hono } from "hono";
import {
  endAdminSession,
  findAccountByEmail,
  findAccountById,
  generatePassword,
  hashPassword,
  isEmail,
  normalizeEmail,
  startAdminSession,
  verifyPassword,
} from "./auth";
import {
  activeContractStmt,
  audit,
  byType,
  cents,
  clipsForDay,
  courtsStmt,
  deleteClip,
  deleteCourt,
  deleteVenue,
  DEVICE_STATS_SQL,
  devicesStmt,
  ensureInvoices,
  invoicesStmt,
  isDate,
  oneOf,
  offlineWindow,
  readBody,
  seriesStartUtc,
  seriesStmt,
  text,
  totalsStmt,
  withDeviceStatus,
  withInvoiceStatus,
  venueCameras,
  type Row,
} from "./queries";
import { brtDayStartUtc, randomHex, sha256Hex, todayBrt, type Env } from "./lib";
import * as sponsors from "./sponsors";
import { sendTestMail } from "./jobs";

export { ensureInvoices, payloadIssues } from "./queries";

export const admin = new Hono<Env>();

const VENUE_STATUS = ["onboarding", "active", "paused", "churned"] as const;
/** Slug público de arena/quadra (URLs /arenas/:arena/:quadra). */
const PUBLIC_KEY_RE = /^[a-z0-9-]{3,32}$/;
const EQUIPMENT_KINDS = ["camera", "pi", "switch", "esp32", "button", "adapter", "other"] as const;
const EQUIPMENT_STATUS = ["stock", "installed", "maintenance", "lost", "retired"] as const;

function slug(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 14);
}

/* ---------------------------------------------------------------- sessão */

admin.post("/session", async (c) => {
  if (!c.req.header("content-type")?.includes("application/json")) {
    return c.json({ error: "json_required" }, 415);
  }
  if (!c.env.SESSION_SECRET) return c.json({ error: "unauthorized" }, 401);
  const body = await readBody<{ email?: string; password?: string }>(c);
  if (!isEmail(body.email) || typeof body.password !== "string" || body.password.length < 8) {
    return c.json({ error: "invalid_credentials" }, 401);
  }
  const account = await findAccountByEmail(c.env.DB, body.email);
  if (
    !account ||
    account.role !== "admin" ||
    account.disabled_at ||
    !(await verifyPassword(body.password, account.password_hash))
  ) {
    return c.json({ error: "invalid_credentials" }, 401);
  }
  const exp = await startAdminSession(c, account);
  return c.json({ ok: true, exp, email: account.email });
});

admin.get("/session", (c) =>
  c.json({ ok: true, exp: c.get("sessionExp") ?? null, email: c.get("accountEmail") ?? null }),
);

/**
 * Conta do admin logado: trocar e-mail e/ou senha. Sempre pede a senha atual.
 * Senha nova muda o selo do cookie: as outras sessões abertas caem; esta continua (cookie novo).
 */
admin.patch("/session/account", async (c) => {
  const accountId = c.get("accountId");
  if (!accountId) return c.json({ error: "no_account" }, 400); // ADMIN_TOKEN (script) não tem conta
  const body = await readBody<{ current_password?: string; email?: string; new_password?: string }>(c);
  const account = await findAccountById(c.env.DB, accountId);
  if (!account || typeof body.current_password !== "string" || !(await verifyPassword(body.current_password, account.password_hash))) {
    return c.json({ error: "wrong_password" }, 403);
  }
  const sets: string[] = [];
  const values: unknown[] = [];
  let email = account.email;
  if (typeof body.email === "string" && normalizeEmail(body.email) !== account.email) {
    if (!isEmail(body.email)) return c.json({ error: "invalid_email" }, 400);
    email = normalizeEmail(body.email);
    const taken = await c.env.DB.prepare("SELECT 1 FROM accounts WHERE email = ? COLLATE NOCASE AND id != ?").bind(email, account.id).first();
    if (taken) return c.json({ error: "email_taken" }, 409);
    sets.push("email = ?");
    values.push(email);
  }
  let passwordHash = account.password_hash;
  if (typeof body.new_password === "string" && body.new_password) {
    if (body.new_password.length < 8 || body.new_password.length > 128) return c.json({ error: "weak_password" }, 400);
    if (body.new_password === body.current_password) return c.json({ error: "same_password" }, 400);
    passwordHash = await hashPassword(body.new_password);
    sets.push("password_hash = ?");
    values.push(passwordHash);
  }
  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE accounts SET ${sets.join(", ")} WHERE id = ?`).bind(...values, account.id),
    audit(c.env.DB, "admin", sets.length === 2 ? "admin.email_password" : sets[0].startsWith("email") ? "admin.email" : "admin.password", account.id, null),
  ]);
  const exp = passwordHash !== account.password_hash ? await startAdminSession(c, { id: account.id, password_hash: passwordHash }) : c.get("sessionExp");
  return c.json({ ok: true, email, exp });
});

admin.delete("/session", (c) => {
  endAdminSession(c);
  return c.json({ ok: true });
});

/* -------------------------------------------------------------- overview */

admin.get("/overview", async (c) => {
  await ensureInvoices(c.env.DB);
  const db = c.env.DB;
  const today = todayBrt();
  const todayStart = brtDayStartUtc(today);
  const seriesStart = seriesStartUtc(30);
  const offline = offlineWindow(c.env);

  const [venues, devices, events30, eventsToday, created7, uniques, series, mrr, invoices, alertsDev, overdueList, top] =
    await db.batch([
      db.prepare("SELECT status, COUNT(*) AS n FROM venues GROUP BY status"),
      db
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN d.last_seen_at > datetime('now', ?) THEN 1 ELSE 0 END) AS online
           FROM devices d JOIN venues v ON v.id = d.venue_id
           WHERE d.revoked_at IS NULL AND v.status IN ('active', 'onboarding')`,
        )
        .bind(offline),
      db
        .prepare(
          `SELECT type, COUNT(*) AS n FROM clip_events
           WHERE created_at >= datetime('now', '-30 days') GROUP BY type`,
        ),
      db
        .prepare("SELECT type, COUNT(*) AS n FROM clip_events WHERE created_at >= ? GROUP BY type")
        .bind(todayStart),
      db.prepare(
        `SELECT COUNT(*) AS n FROM clip_events
         WHERE type = 'created' AND created_at >= datetime('now', '-7 days')`,
      ),
      db.prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT DISTINCT date(created_at, '-3 hours'), ip_hash FROM clip_events
           WHERE type != 'created' AND ip_hash IS NOT NULL
             AND created_at >= datetime('now', '-30 days'))`,
      ),
      db
        .prepare(
          `SELECT date(created_at, '-3 hours') AS day,
                  SUM(type = 'created') AS clips, SUM(type = 'view') AS views,
                  SUM(type = 'download') AS downloads, SUM(type = 'share') AS shares
           FROM clip_events WHERE created_at >= ? GROUP BY day ORDER BY day`,
        )
        .bind(seriesStart),
      db
        .prepare(
          `SELECT COALESCE(SUM(c.monthly_cents), 0) AS cents, COUNT(*) AS n
           FROM contracts c JOIN venues v ON v.id = c.venue_id
           WHERE v.status = 'active' AND c.start_date <= ? AND (c.end_date IS NULL OR c.end_date >= ?)`,
        )
        .bind(today, today),
      db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN status = 'open' THEN amount_cents END), 0) AS open_cents,
             COALESCE(SUM(CASE WHEN status = 'open' AND due_date < ? THEN amount_cents END), 0) AS overdue_cents,
             COALESCE(SUM(CASE WHEN status = 'open' AND due_date < ? THEN 1 END), 0) AS overdue_count,
             COALESCE(SUM(CASE WHEN status = 'paid' AND period = ? THEN amount_cents END), 0) AS paid_month_cents,
             COALESCE(SUM(CASE WHEN status != 'void' AND period = ? THEN amount_cents END), 0) AS due_month_cents
           FROM invoices`,
        )
        .bind(today, today, today.slice(0, 7), today.slice(0, 7)),
      db
        .prepare(
          `SELECT d.id, d.name, d.venue_id, v.name AS venue_name, d.last_seen_at, d.last_payload,
                  CASE WHEN d.last_seen_at > datetime('now', ?) THEN 1 ELSE 0 END AS online
           FROM devices d JOIN venues v ON v.id = d.venue_id
           WHERE d.revoked_at IS NULL AND v.status IN ('active', 'onboarding')`,
        )
        .bind(offline),
      db
        .prepare(
          `SELECT i.id, i.venue_id, v.name AS venue_name, i.period, i.amount_cents, i.due_date
           FROM invoices i JOIN venues v ON v.id = i.venue_id
           WHERE i.status = 'open' AND i.due_date < ? ORDER BY i.due_date LIMIT 20`,
        )
        .bind(today),
      db.prepare(
        `SELECT e.venue_id, v.name AS venue_name,
                SUM(e.type = 'created') AS clips, SUM(e.type = 'view') AS views,
                SUM(e.type = 'download') AS downloads, SUM(e.type = 'share') AS shares
         FROM clip_events e JOIN venues v ON v.id = e.venue_id
         WHERE e.created_at >= datetime('now', '-30 days')
         GROUP BY e.venue_id ORDER BY clips DESC LIMIT 10`,
      ),
    ]);

  const ev30 = byType(events30.results as Row[]);
  const evToday = byType(eventsToday.results as Row[]);
  const dev = (devices.results[0] ?? {}) as Row;

  const alerts: Row[] = [];
  for (const d of (alertsDev.results as Row[]).map(withDeviceStatus)) {
    if (!d.online) {
      alerts.push({ kind: "device_offline", severity: "high", venue_id: d.venue_id, venue_name: d.venue_name, device: d.name, since: d.last_seen_at });
    }
    for (const issue of d.issues as string[]) {
      alerts.push({ kind: "device_health", severity: "medium", venue_id: d.venue_id, venue_name: d.venue_name, device: d.name, detail: issue });
    }
  }
  for (const i of overdueList.results as Row[]) {
    alerts.push({ kind: "invoice_overdue", severity: "medium", venue_id: i.venue_id, venue_name: i.venue_name, period: i.period, amount_cents: i.amount_cents, due_date: i.due_date });
  }

  return c.json({
    today,
    venues: Object.fromEntries((venues.results as Row[]).map((r) => [String(r.status), Number(r.n)])),
    devices: { total: Number(dev.total ?? 0), online: Number(dev.online ?? 0) },
    clips: { today: evToday.created ?? 0, d7: Number((created7.results[0] as Row)?.n ?? 0), d30: ev30.created ?? 0 },
    engagement30: {
      views: ev30.view ?? 0,
      downloads: ev30.download ?? 0,
      shares: ev30.share ?? 0,
      unique_daily_visitors: Number((uniques.results[0] as Row)?.n ?? 0),
    },
    series: series.results,
    finance: { mrr_cents: Number((mrr.results[0] as Row)?.cents ?? 0), contracts: Number((mrr.results[0] as Row)?.n ?? 0), ...(invoices.results[0] as Row) },
    alerts,
    top_venues: top.results,
  });
});

/* ---------------------------------------------------------------- arenas */

admin.get("/venues", async (c) => {
  const today = todayBrt();
  const { results } = await c.env.DB.prepare(
    `SELECT v.*,
       (SELECT COUNT(*) FROM courts co WHERE co.venue_id = v.id) AS courts,
       (SELECT COUNT(*) FROM devices d WHERE d.venue_id = v.id AND d.revoked_at IS NULL) AS devices,
       (SELECT COUNT(*) FROM devices d WHERE d.venue_id = v.id AND d.revoked_at IS NULL
          AND d.last_seen_at > datetime('now', ?)) AS devices_online,
       (SELECT COUNT(*) FROM clip_events e WHERE e.venue_id = v.id AND e.type = 'created'
          AND e.created_at >= datetime('now', '-7 days')) AS clips_7d,
       (SELECT COUNT(*) FROM clip_events e WHERE e.venue_id = v.id AND e.type = 'view'
          AND e.created_at >= datetime('now', '-7 days')) AS views_7d,
       (SELECT monthly_cents FROM contracts ct WHERE ct.venue_id = v.id
          AND (ct.end_date IS NULL OR ct.end_date >= ?) ORDER BY ct.start_date DESC LIMIT 1) AS monthly_cents,
       (SELECT COUNT(*) FROM invoices i WHERE i.venue_id = v.id AND i.status = 'open'
          AND i.due_date < ?) AS overdue_count,
       (SELECT COUNT(*) FROM equipment eq WHERE eq.venue_id = v.id) AS equipment
     FROM venues v ORDER BY v.name`,
  )
    .bind(offlineWindow(c.env), today, today)
    .all();
  return c.json({ venues: results });
});

type VenueBody = {
  name: string;
  public_key: string;
  city: string;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  status: string;
  notes: string;
};

/** "Arena São João!" → "arena-sao-joao" (URL /arenas/:arena). */
function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
}

/** Slug livre pra arena: nome → nome-2 → nome-3… */
async function uniqueVenueKey(db: D1Database, name: string, exceptId?: string): Promise<string> {
  let base = slugify(name);
  if (base.length < 3) base = `arena-${base || randomHex(2)}`.slice(0, 28);
  for (let n = 1; n < 50; n++) {
    const key = n === 1 ? base : `${base}-${n}`;
    const hit = await db
      .prepare("SELECT 1 FROM venues WHERE public_key = ? AND id != ?")
      .bind(key, exceptId ?? "")
      .first();
    if (!hit) return key;
  }
  return `${base}-${randomHex(2)}`;
}

admin.post("/venues", async (c) => {
  const body = await readBody<VenueBody>(c);
  const name = text(body.name, 80);
  if (!name) return c.json({ error: "name_required" }, 400);
  const id = `v_${randomHex(6)}`;
  const publicKey = await uniqueVenueKey(c.env.DB, name);
  await c.env.DB.prepare(
    `INSERT INTO venues (id, name, city, contact_name, contact_phone, contact_email, status, notes, public_key)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      name,
      text(body.city, 80),
      text(body.contact_name, 80),
      text(body.contact_phone, 40),
      text(body.contact_email, 120),
      oneOf(VENUE_STATUS, body.status) ?? "onboarding",
      text(body.notes, 2000),
      publicKey,
    )
    .run();
  return c.json({ id, public_key: publicKey }, 201);
});

admin.patch("/venues/:id", async (c) => {
  const body = await readBody<VenueBody>(c);
  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    values.push(v);
  };

  if ("name" in body) {
    const name = text(body.name, 80);
    if (!name) return c.json({ error: "name_required" }, 400);
    set("name", name);
  }
  if ("status" in body) {
    const status = oneOf(VENUE_STATUS, body.status);
    if (!status) return c.json({ error: "invalid_status" }, 400);
    set("status", status);
  }
  if ("public_key" in body) {
    if (typeof body.public_key !== "string" || !PUBLIC_KEY_RE.test(body.public_key)) {
      return c.json({ error: "invalid_public_key" }, 400);
    }
    const hit = await c.env.DB.prepare("SELECT 1 FROM venues WHERE public_key = ? AND id != ?")
      .bind(body.public_key, c.req.param("id"))
      .first();
    if (hit) return c.json({ error: "public_key_taken" }, 409);
    set("public_key", body.public_key);
  }
  // endereço antigo continua levando à arena (venue_key_history, migration 0017)
  const prev =
    "public_key" in body
      ? await c.env.DB.prepare("SELECT public_key FROM venues WHERE id = ?").bind(c.req.param("id")).first<{ public_key: string | null }>()
      : null;
  for (const [col, max] of [["city", 80], ["contact_name", 80], ["contact_phone", 40], ["contact_email", 120], ["notes", 2000]] as const) {
    if (col in body) set(col, text(body[col], max));
  }
  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);

  const result = await c.env.DB.prepare(`UPDATE venues SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...values, c.req.param("id"))
    .run();
  if (!result.meta.changes) return c.json({ error: "venue_not_found" }, 404);
  if (prev?.public_key && prev.public_key !== body.public_key) {
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT OR REPLACE INTO venue_key_history (key, venue_id) VALUES (?, ?)").bind(prev.public_key, c.req.param("id")),
      c.env.DB.prepare("DELETE FROM venue_key_history WHERE key = ?").bind(body.public_key),
      audit(c.env.DB, "admin", "venue.key", `${prev.public_key} -> ${body.public_key}`, c.req.param("id")),
    ]);
  }
  return c.json({ ok: true });
});

/** Apaga arena e dependências. Body: { confirm_name } deve bater com o nome atual. */
admin.delete("/venues/:id", async (c) => {
  const venueId = c.req.param("id");
  const body = await readBody<{ confirm_name?: string }>(c);
  const venue = await c.env.DB.prepare("SELECT id, name FROM venues WHERE id = ?")
    .bind(venueId)
    .first<{ id: string; name: string }>();
  if (!venue) return c.json({ error: "venue_not_found" }, 404);

  const confirm = typeof body.confirm_name === "string" ? body.confirm_name.trim() : "";
  if (!confirm || confirm.toLowerCase() !== venue.name.toLowerCase()) {
    return c.json({ error: "confirm_name_mismatch" }, 400);
  }

  const result = await deleteVenue(c.env, venueId);
  if (!result.ok) return c.json({ error: result.error }, 404);
  // audit depois: a linha da arena já sumiu; registra sem venue_id.
  await audit(c.env.DB, "admin", "venue.delete", `${venue.name} (${venueId}) clips=${result.clips_deleted}`, null).run();
  return c.json({ ok: true, id: venueId, name: venue.name, clips_deleted: result.clips_deleted });
});

admin.get("/venues/:id", async (c) => {
  await ensureInvoices(c.env.DB);
  const db = c.env.DB;
  const id = c.req.param("id");

  const venue = await db.prepare("SELECT * FROM venues WHERE id = ?").bind(id).first();
  if (!venue) return c.json({ error: "venue_not_found" }, 404);

  const [cameras, keyHistory] = await Promise.all([
    venueCameras(db, id),
    db.prepare("SELECT key, created_at FROM venue_key_history WHERE venue_id = ? ORDER BY created_at DESC").bind(id).all(),
  ]);
  const [courts, devices, equipment, contract, invoices, totals, series, accounts] = await db.batch([
    courtsStmt(db, id),
    devicesStmt(db, c.env, id),
    db
      .prepare(
        `SELECT eq.*, co.name AS court_name FROM equipment eq
         LEFT JOIN courts co ON co.id = eq.court_id
         WHERE eq.venue_id = ? ORDER BY eq.kind, eq.model`,
      )
      .bind(id),
    activeContractStmt(db, id),
    invoicesStmt(db, id),
    totalsStmt(db, id),
    seriesStmt(db, id),
    db
      .prepare(
        `SELECT id, email, created_at, disabled_at FROM accounts
         WHERE venue_id = ? AND role = 'arena' ORDER BY created_at`,
      )
      .bind(id),
  ]);

  return c.json({
    venue,
    courts: courts.results,
    devices: (devices.results as Row[]).map(withDeviceStatus),
    equipment: equipment.results,
    contract: contract.results[0] ?? null,
    invoices: (invoices.results as Row[]).map(withInvoiceStatus),
    totals30: byType(totals.results as Row[]),
    series: series.results,
    accounts: accounts.results,
    cameras,
    key_history: keyHistory.results,
  });
});

/* ----------------------------------------------- contas do portal arena */

admin.post("/venues/:id/accounts", async (c) => {
  const venueId = c.req.param("id");
  const venue = await c.env.DB.prepare("SELECT 1 FROM venues WHERE id = ?").bind(venueId).first();
  if (!venue) return c.json({ error: "venue_not_found" }, 404);

  const body = await readBody<{ email?: string; password?: string }>(c);
  if (!isEmail(body.email)) return c.json({ error: "invalid_email" }, 400);
  const email = normalizeEmail(body.email);
  const password =
    typeof body.password === "string" && body.password.length >= 8 ? body.password : generatePassword();

  const existing = await findAccountByEmail(c.env.DB, email);
  if (existing) return c.json({ error: "email_taken" }, 409);

  const id = `acc_${randomHex(6)}`;
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO accounts (id, email, password_hash, role, venue_id) VALUES (?, ?, ?, 'arena', ?)`,
    ).bind(id, email, await hashPassword(password), venueId),
    audit(c.env.DB, "admin", "account.create", id, venueId),
  ]);
  return c.json({ id, email, password }, 201);
});

admin.patch("/venues/:id/accounts/:accountId", async (c) => {
  const venueId = c.req.param("id");
  const accountId = c.req.param("accountId");
  const account = await c.env.DB.prepare(
    `SELECT id, email FROM accounts WHERE id = ? AND venue_id = ? AND role = 'arena'`,
  )
    .bind(accountId, venueId)
    .first<{ id: string; email: string }>();
  if (!account) return c.json({ error: "account_not_found" }, 404);

  const body = await readBody<{ password?: string; disabled?: boolean }>(c);
  const stmts = [];
  let password: string | undefined;

  if (body.password !== undefined) {
    password =
      typeof body.password === "string" && body.password.length >= 8 ? body.password : generatePassword();
    stmts.push(
      c.env.DB.prepare(`UPDATE accounts SET password_hash = ?, disabled_at = NULL WHERE id = ?`).bind(
        await hashPassword(password),
        accountId,
      ),
    );
    stmts.push(audit(c.env.DB, "admin", "account.reset_password", accountId, venueId));
  }

  if (typeof body.disabled === "boolean") {
    stmts.push(
      c.env.DB.prepare(
        body.disabled
          ? `UPDATE accounts SET disabled_at = datetime('now') WHERE id = ?`
          : `UPDATE accounts SET disabled_at = NULL WHERE id = ?`,
      ).bind(accountId),
    );
    stmts.push(
      audit(c.env.DB, "admin", body.disabled ? "account.disable" : "account.enable", accountId, venueId),
    );
  }

  if (!stmts.length) return c.json({ error: "nothing_to_update" }, 400);
  await c.env.DB.batch(stmts);
  return c.json({ id: account.id, email: account.email, ...(password ? { password } : {}) });
});

admin.delete("/venues/:id/accounts/:accountId", async (c) => {
  const venueId = c.req.param("id");
  const accountId = c.req.param("accountId");
  const [result] = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE accounts SET disabled_at = datetime('now')
       WHERE id = ? AND venue_id = ? AND role = 'arena' AND disabled_at IS NULL`,
    ).bind(accountId, venueId),
    audit(c.env.DB, "admin", "account.disable", accountId, venueId),
  ]);
  if (!result.meta.changes) return c.json({ error: "account_not_found" }, 404);
  return c.json({ ok: true });
});

/* ---------------------------------------------------------------- quadras */

async function uniquePublicKey(db: D1Database, base: string): Promise<string> {
  let key = base || `q${randomHex(3)}`;
  for (let i = 0; i < 5; i++) {
    const hit = await db.prepare("SELECT 1 FROM courts WHERE public_key = ?").bind(key).first();
    if (!hit) return key;
    key = `${base}${randomHex(2)}`;
  }
  return `${base}${randomHex(4)}`;
}


admin.post("/venues/:id/courts", async (c) => {
  const body = await readBody<{ name: string; public_key: string }>(c);
  const name = text(body.name, 60);
  if (!name) return c.json({ error: "name_required" }, 400);

  const venue = await c.env.DB.prepare("SELECT name FROM venues WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ name: string }>();
  if (!venue) return c.json({ error: "venue_not_found" }, 404);

  let publicKey: string;
  if (body.public_key !== undefined) {
    if (typeof body.public_key !== "string" || !PUBLIC_KEY_RE.test(body.public_key)) {
      return c.json({ error: "invalid_public_key" }, 400);
    }
    const hit = await c.env.DB.prepare("SELECT 1 FROM courts WHERE public_key = ?").bind(body.public_key).first();
    if (hit) return c.json({ error: "public_key_taken" }, 409);
    publicKey = body.public_key;
  } else {
    publicKey = await uniquePublicKey(c.env.DB, `${slug(venue.name).slice(0, 10)}${slug(name).slice(0, 8)}`);
  }

  const id = `c_${randomHex(6)}`;
  await c.env.DB.prepare("INSERT INTO courts (id, venue_id, name, public_key) VALUES (?, ?, ?, ?)")
    .bind(id, c.req.param("id"), name, publicKey)
    .run();
  return c.json({ id, public_key: publicKey }, 201);
});

admin.patch("/courts/:id", async (c) => {
  const body = await readBody<{ name: string; public_key: string }>(c);
  const sets: string[] = [];
  const values: unknown[] = [];
  if ("name" in body) {
    const name = text(body.name, 60);
    if (!name) return c.json({ error: "name_required" }, 400);
    sets.push("name = ?");
    values.push(name);
  }
  if ("public_key" in body) {
    if (typeof body.public_key !== "string" || !PUBLIC_KEY_RE.test(body.public_key)) {
      return c.json({ error: "invalid_public_key" }, 400);
    }
    const hit = await c.env.DB.prepare("SELECT 1 FROM courts WHERE public_key = ? AND id != ?")
      .bind(body.public_key, c.req.param("id"))
      .first();
    if (hit) return c.json({ error: "public_key_taken" }, 409);
    sets.push("public_key = ?");
    values.push(body.public_key);
  }
  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);

  const result = await c.env.DB.prepare(`UPDATE courts SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...values, c.req.param("id"))
    .run();
  if (!result.meta.changes) return c.json({ error: "court_not_found" }, 404);
  return c.json({ ok: true });
});

/**
 * Apaga quadra + replays dela. Body: { confirm_name } igual ao nome. Recusa enquanto alguma Pi ativa
 * tiver câmera nela (o agent mandaria clipe pra uma quadra que não existe e o upload seria recusado).
 */
admin.delete("/courts/:id", async (c) => {
  const id = c.req.param("id");
  const body = await readBody<{ confirm_name?: string }>(c);
  const court = await c.env.DB.prepare("SELECT id, venue_id, name, public_key FROM courts WHERE id = ?")
    .bind(id)
    .first<{ id: string; venue_id: string; name: string; public_key: string }>();
  if (!court) return c.json({ error: "court_not_found" }, 404);
  const confirm = typeof body.confirm_name === "string" ? body.confirm_name.trim() : "";
  if (!confirm || confirm.toLowerCase() !== court.name.trim().toLowerCase()) {
    return c.json({ error: "confirm_name_mismatch" }, 400);
  }
  const using = (await venueCameras(c.env.DB, court.venue_id)).filter((cam) => cam.court_key === court.public_key);
  if (using.length) {
    return c.json({ error: "court_in_use", devices: [...new Set(using.map((u) => u.device_name))] }, 409);
  }
  const clipsDeleted = await deleteCourt(c.env, id);
  await audit(c.env.DB, "admin", "court.delete", `${court.name} (${court.public_key}) clips=${clipsDeleted}`, court.venue_id).run();
  return c.json({ ok: true, clips_deleted: clipsDeleted });
});

/* ------------------------------------------------------- patrocinadores */

const adminWho = (venueId: string) => ({ venueId, actor: "admin" });
const venueExists = async (db: D1Database, id: string) => Boolean(await db.prepare("SELECT 1 FROM venues WHERE id = ?").bind(id).first());
admin.get("/venues/:id/sponsors", (c) => sponsors.handleList(c, adminWho(c.req.param("id"))));
admin.post("/venues/:id/sponsors", async (c) =>
  (await venueExists(c.env.DB, c.req.param("id"))) ? sponsors.handleCreate(c, adminWho(c.req.param("id"))) : c.json({ error: "venue_not_found" }, 404),
);
admin.put("/venues/:id/sponsors/layout", (c) => sponsors.handleLayout(c, adminWho(c.req.param("id"))));
admin.put("/venues/:id/sponsors/:sid/image", (c) => sponsors.handleImage(c, adminWho(c.req.param("id")), c.req.param("sid")));
admin.patch("/venues/:id/sponsors/:sid", (c) => sponsors.handlePatch(c, adminWho(c.req.param("id")), c.req.param("sid")));
admin.delete("/venues/:id/sponsors/:sid", (c) => sponsors.handleDelete(c, adminWho(c.req.param("id")), c.req.param("sid")));

/* ----------------------------------------------------------- dispositivos */

/** Cadastra um Pi e devolve o token UMA vez (só o hash fica salvo). */
admin.post("/devices", async (c) => {
  const body = await readBody<{ venue_id: string; name: string; kind: string }>(c);
  const name = text(body.name, 60);
  if (!body.venue_id || !name) return c.json({ error: "venue_id_and_name_required" }, 400);

  const venue = await c.env.DB.prepare("SELECT id FROM venues WHERE id = ?").bind(body.venue_id).first();
  if (!venue) return c.json({ error: "venue_not_found" }, 404);

  const id = crypto.randomUUID();
  const token = `dev_${randomHex(32)}`;
  await c.env.DB.prepare(
    "INSERT INTO devices (id, venue_id, kind, name, token_hash) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(id, body.venue_id, text(body.kind, 20) ?? "pi", name, await sha256Hex(token))
    .run();

  return c.json({ id, venue_id: body.venue_id, name, token }, 201);
});

admin.get("/devices", async (c) => {
  const venue = c.req.query("venue");
  const { results } = await c.env.DB.prepare(
    `SELECT d.id, d.venue_id, v.name AS venue_name, d.kind, d.name, d.agent_version,
            d.last_seen_at, d.last_payload, d.revoked_at, d.created_at, d.ts_site,
            CASE WHEN d.last_seen_at > datetime('now', ?) THEN 1 ELSE 0 END AS online,
            ${DEVICE_STATS_SQL}
     FROM devices d JOIN venues v ON v.id = d.venue_id
     WHERE (? IS NULL OR d.venue_id = ?)
     ORDER BY d.revoked_at IS NOT NULL, v.name, d.name`,
  )
    .bind(offlineWindow(c.env), venue ?? null, venue ?? null)
    .all<Row>();
  return c.json({ devices: results.map(withDeviceStatus) });
});

/** E-mail de teste pelo mesmo caminho dos avisos (confere Email Routing + destino verificado). */
admin.post("/alerts/test-email", async (c) => {
  const r = await sendTestMail(c.env);
  return c.json(r, r.status === "failed" ? 502 : 200);
});

/** Linha do tempo do agente (apertos, falhas, reinícios) + alertas recentes. */
admin.get("/devices/:id/events", async (c) => {
  const id = c.req.param("id");
  const [events, alerts] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT id, type, detail, created_at FROM device_events
       WHERE device_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`,
    ).bind(id),
    c.env.DB.prepare(
      `SELECT id, kind, detail, opened_at, resolved_at FROM alerts
       WHERE device_id = ? ORDER BY opened_at DESC LIMIT 20`,
    ).bind(id),
  ]);
  return c.json({ events: events.results, alerts: alerts.results });
});

/**
 * Histórico pros gráficos do painel (Pi › Resumo): sinal do Wi‑Fi, RAM livre, temperatura e tempo do replay,
 * do histórico de heartbeats (1 a cada HEARTBEAT_HISTORY_MIN + anomalias; 7 dias). Só os números, já extraídos.
 */
admin.get("/devices/:id/history", async (c) => {
  const days = Math.min(7, Math.max(1, Number(c.req.query("days")) || 1));
  const { results } = await c.env.DB.prepare(
    `SELECT created_at AS t,
            json_extract(payload, '$.wifi.dbm') AS dbm,
            COALESCE(json_extract(payload, '$.mem.avail_mb'), json_extract(payload, '$.mem_free_mb')) AS mem,
            json_extract(payload, '$.temp_c') AS temp,
            CASE WHEN json_extract(payload, '$.clips.n_1h') > 0 THEN json_extract(payload, '$.clips.avg_total_s') END AS clip
     FROM heartbeats WHERE device_id = ? AND created_at > datetime('now', ?)
     ORDER BY created_at, id`,
  )
    .bind(c.req.param("id"), `-${days} days`)
    .all<{ t: string; dbm: number | null; mem: number | null; temp: number | null; clip: number | null }>();
  return c.json({ days, points: results });
});

admin.post("/devices/:id/revoke", async (c) => {
  const result = await c.env.DB.prepare(
    "UPDATE devices SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL",
  )
    .bind(c.req.param("id"))
    .run();
  if (!result.meta.changes) return c.json({ error: "device_not_found" }, 404);
  return c.json({ ok: true });
});

/* ----------------------------------------------------------- equipamentos */

type EquipmentBody = {
  kind: string;
  model: string;
  serial: string;
  cost_cents: number;
  status: string;
  venue_id: string | null;
  court_id: string | null;
  device_id: string | null;
  notes: string;
  event_note: string;
};

admin.get("/equipment", async (c) => {
  const { status, venue, kind } = c.req.query();
  const { results } = await c.env.DB.prepare(
    `SELECT eq.*, v.name AS venue_name, co.name AS court_name, d.name AS device_name
     FROM equipment eq
     LEFT JOIN venues v ON v.id = eq.venue_id
     LEFT JOIN courts co ON co.id = eq.court_id
     LEFT JOIN devices d ON d.id = eq.device_id
     WHERE (? IS NULL OR eq.status = ?) AND (? IS NULL OR eq.venue_id = ?) AND (? IS NULL OR eq.kind = ?)
     ORDER BY eq.created_at DESC
     LIMIT 1000`,
  )
    .bind(status ?? null, status ?? null, venue ?? null, venue ?? null, kind ?? null, kind ?? null)
    .all();
  return c.json({ equipment: results });
});

async function checkPlacement(
  db: D1Database,
  venueId: string | null,
  courtId: string | null,
  deviceId: string | null,
): Promise<string | null> {
  if (venueId && !(await db.prepare("SELECT 1 FROM venues WHERE id = ?").bind(venueId).first())) {
    return "venue_not_found";
  }
  if (courtId) {
    const court = await db.prepare("SELECT venue_id FROM courts WHERE id = ?").bind(courtId).first<{ venue_id: string }>();
    if (!court || court.venue_id !== venueId) return "court_not_in_venue";
  }
  if (deviceId) {
    const dev = await db.prepare("SELECT venue_id FROM devices WHERE id = ?").bind(deviceId).first<{ venue_id: string }>();
    if (!dev || dev.venue_id !== venueId) return "device_not_in_venue";
  }
  return null;
}

admin.post("/equipment", async (c) => {
  const body = await readBody<EquipmentBody>(c);
  const kind = oneOf(EQUIPMENT_KINDS, body.kind);
  if (!kind) return c.json({ error: "invalid_kind" }, 400);
  const venueId = text(body.venue_id ?? null, 40);
  const courtId = venueId ? text(body.court_id ?? null, 40) : null;
  const deviceId = venueId ? text(body.device_id ?? null, 40) : null;
  const placementError = await checkPlacement(c.env.DB, venueId, courtId, deviceId);
  if (placementError) return c.json({ error: placementError }, 400);

  const status = oneOf(EQUIPMENT_STATUS, body.status) ?? (venueId ? "installed" : "stock");
  const id = `eq_${randomHex(6)}`;
  const serial = text(body.serial, 80);
  if (serial && (await c.env.DB.prepare("SELECT 1 FROM equipment WHERE serial = ?").bind(serial).first())) {
    return c.json({ error: "serial_taken" }, 409);
  }

  const stmts = [
    c.env.DB.prepare(
      `INSERT INTO equipment (id, kind, model, serial, cost_cents, status, venue_id, court_id, device_id, installed_at, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      kind,
      text(body.model, 80),
      serial,
      cents(body.cost_cents),
      status,
      venueId,
      courtId,
      deviceId,
      venueId ? todayBrt() : null,
      text(body.notes, 2000),
    ),
  ];
  if (venueId) {
    stmts.push(
      c.env.DB.prepare("INSERT INTO equipment_events (equipment_id, type, venue_id, notes) VALUES (?, 'assigned', ?, ?)")
        .bind(id, venueId, text(body.event_note, 500)),
    );
  }
  await c.env.DB.batch(stmts);
  return c.json({ id }, 201);
});

admin.patch("/equipment/:id", async (c) => {
  const id = c.req.param("id");
  const body = await readBody<EquipmentBody>(c);
  const current = await c.env.DB.prepare("SELECT * FROM equipment WHERE id = ?")
    .bind(id)
    .first<{ venue_id: string | null; court_id: string | null; device_id: string | null; status: string }>();
  if (!current) return c.json({ error: "equipment_not_found" }, 404);

  const sets: string[] = [];
  const values: unknown[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    values.push(v);
  };
  const events: { type: string; venue_id: string | null }[] = [];
  const note = text(body.event_note, 500);

  if ("kind" in body) {
    const kind = oneOf(EQUIPMENT_KINDS, body.kind);
    if (!kind) return c.json({ error: "invalid_kind" }, 400);
    set("kind", kind);
  }
  if ("model" in body) set("model", text(body.model, 80));
  if ("serial" in body) {
    const serial = text(body.serial, 80);
    if (serial) {
      const hit = await c.env.DB.prepare("SELECT 1 FROM equipment WHERE serial = ? AND id != ?").bind(serial, id).first();
      if (hit) return c.json({ error: "serial_taken" }, 409);
    }
    set("serial", serial);
  }
  if ("cost_cents" in body) set("cost_cents", cents(body.cost_cents));
  if ("notes" in body) set("notes", text(body.notes, 2000));

  const venueChanged = "venue_id" in body && (body.venue_id ?? null) !== current.venue_id;
  const venueId = "venue_id" in body ? text(body.venue_id ?? null, 40) : current.venue_id;
  const courtId = "court_id" in body ? text(body.court_id ?? null, 40) : venueChanged ? null : current.court_id;
  const deviceId = "device_id" in body ? text(body.device_id ?? null, 40) : venueChanged ? null : current.device_id;
  if (venueId || courtId || deviceId) {
    const placementError = await checkPlacement(c.env.DB, venueId, courtId, deviceId);
    if (placementError) return c.json({ error: placementError }, 400);
  }

  let status = "status" in body ? oneOf(EQUIPMENT_STATUS, body.status) : current.status;
  if (!status) return c.json({ error: "invalid_status" }, 400);

  if (venueChanged) {
    if (current.venue_id) events.push({ type: "returned", venue_id: current.venue_id });
    if (venueId) {
      events.push({ type: "assigned", venue_id: venueId });
      if (!("status" in body)) status = "installed";
      set("installed_at", todayBrt());
    } else {
      if (!("status" in body)) status = "stock";
      set("installed_at", null);
    }
    set("venue_id", venueId);
  }
  if (venueChanged || "court_id" in body) set("court_id", courtId);
  if (venueChanged || "device_id" in body) set("device_id", deviceId);
  if (status !== current.status) {
    set("status", status);
    if (status === "maintenance") events.push({ type: "maintenance", venue_id: venueId });
  }
  if (!sets.length && !note) return c.json({ error: "nothing_to_update" }, 400);
  if (!events.length && note) events.push({ type: "note", venue_id: venueId });

  const stmts: D1PreparedStatement[] = [];
  if (sets.length) {
    stmts.push(c.env.DB.prepare(`UPDATE equipment SET ${sets.join(", ")} WHERE id = ?`).bind(...values, id));
  }
  for (const e of events) {
    stmts.push(
      c.env.DB.prepare("INSERT INTO equipment_events (equipment_id, type, venue_id, notes) VALUES (?, ?, ?, ?)")
        .bind(id, e.type, e.venue_id, note),
    );
  }
  await c.env.DB.batch(stmts);
  return c.json({ ok: true, events: events.map((e) => e.type) });
});

admin.get("/equipment/:id/events", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT e.*, v.name AS venue_name FROM equipment_events e
     LEFT JOIN venues v ON v.id = e.venue_id
     WHERE e.equipment_id = ? ORDER BY e.created_at DESC, e.id DESC`,
  )
    .bind(c.req.param("id"))
    .all();
  return c.json({ events: results });
});

/* ------------------------------------------------------------- financeiro */

admin.put("/venues/:id/contract", async (c) => {
  const venueId = c.req.param("id");
  const body = await readBody<{ monthly_cents: number; due_day: number; start_date: string; notes: string }>(c);
  const monthly = cents(body.monthly_cents);
  const dueDay = Number(body.due_day);
  if (monthly === null) return c.json({ error: "invalid_monthly_cents" }, 400);
  if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 28) return c.json({ error: "invalid_due_day" }, 400);
  if (!isDate(body.start_date)) return c.json({ error: "invalid_start_date" }, 400);

  const venue = await c.env.DB.prepare("SELECT 1 FROM venues WHERE id = ?").bind(venueId).first();
  if (!venue) return c.json({ error: "venue_not_found" }, 404);

  const startPeriod = body.start_date.slice(0, 7);
  const dayBefore = new Date(Date.parse(`${body.start_date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const id = `ct_${randomHex(6)}`;

  await c.env.DB.batch([
    // Contrato anterior encerra na véspera; faturas abertas dele a partir do novo início caem.
    c.env.DB.prepare(
      `DELETE FROM invoices WHERE venue_id = ? AND status = 'open' AND period >= ?`,
    ).bind(venueId, startPeriod),
    c.env.DB.prepare(
      `UPDATE contracts SET end_date = ? WHERE venue_id = ? AND (end_date IS NULL OR end_date >= ?)`,
    ).bind(dayBefore, venueId, body.start_date),
    c.env.DB.prepare(
      `INSERT INTO contracts (id, venue_id, monthly_cents, due_day, start_date, notes) VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(id, venueId, monthly, dueDay, body.start_date, text(body.notes, 2000)),
  ]);
  const generated = (await ensureInvoices(c.env.DB)).filter((v) => v === venueId).length;
  return c.json({ id, generated });
});

admin.delete("/venues/:id/contract", async (c) => {
  const body = await readBody<{ end_date: string }>(c);
  const endDate = isDate(body.end_date) ? body.end_date : todayBrt();
  const result = await c.env.DB.prepare(
    `UPDATE contracts SET end_date = ? WHERE venue_id = ? AND (end_date IS NULL OR end_date >= ?)`,
  )
    .bind(endDate, c.req.param("id"), endDate)
    .run();
  if (!result.meta.changes) return c.json({ error: "contract_not_found" }, 404);
  return c.json({ ok: true, end_date: endDate });
});

admin.get("/invoices", async (c) => {
  await ensureInvoices(c.env.DB);
  const { status, venue } = c.req.query();
  const today = todayBrt();
  const dbStatus = status === "overdue" ? "open" : (status ?? null);
  const { results } = await c.env.DB.prepare(
    `SELECT i.*, v.name AS venue_name FROM invoices i JOIN venues v ON v.id = i.venue_id
     WHERE (? IS NULL OR i.status = ?) AND (? IS NULL OR i.venue_id = ?)
       AND (? = 0 OR i.due_date < ?)
     ORDER BY i.due_date DESC, v.name
     LIMIT 500`,
  )
    .bind(dbStatus, dbStatus, venue ?? null, venue ?? null, status === "overdue" ? 1 : 0, today)
    .all<Row>();
  return c.json({ invoices: results.map(withInvoiceStatus) });
});

admin.post("/invoices/:id/pay", async (c) => {
  const body = await readBody<{ method: string; paid_at: string; notes: string }>(c);
  const paidAt = isDate(body.paid_at) ? body.paid_at : todayBrt();
  const result = await c.env.DB.prepare(
    `UPDATE invoices SET status = 'paid', paid_at = ?, paid_method = ?, notes = COALESCE(?, notes)
     WHERE id = ? AND status = 'open'`,
  )
    .bind(paidAt, text(body.method, 30) ?? "pix", text(body.notes, 500), c.req.param("id"))
    .run();
  if (!result.meta.changes) return c.json({ error: "invoice_not_open" }, 409);
  return c.json({ ok: true });
});

admin.post("/invoices/:id/void", async (c) => {
  const body = await readBody<{ notes: string }>(c);
  const result = await c.env.DB.prepare(
    `UPDATE invoices SET status = 'void', notes = COALESCE(?, notes) WHERE id = ? AND status = 'open'`,
  )
    .bind(text(body.notes, 500), c.req.param("id"))
    .run();
  if (!result.meta.changes) return c.json({ error: "invoice_not_open" }, 409);
  return c.json({ ok: true });
});

/** Desfaz baixa/anulação lançada por engano. */
admin.post("/invoices/:id/reopen", async (c) => {
  const result = await c.env.DB.prepare(
    `UPDATE invoices SET status = 'open', paid_at = NULL, paid_method = NULL WHERE id = ? AND status != 'open'`,
  )
    .bind(c.req.param("id"))
    .run();
  if (!result.meta.changes) return c.json({ error: "invoice_already_open" }, 409);
  return c.json({ ok: true });
});

/* ------------------------------------------------------------------ clips */


admin.get("/clips", async (c) => {
  const date = c.req.query("date") ?? todayBrt();
  if (!isDate(date)) return c.json({ error: "invalid_date" }, 400);
  const clips = await clipsForDay(c.env.DB, date, c.req.query("venue") ?? null);
  return c.json({ date, clips });
});

/** Apaga clip (vídeo + miniatura) no R2 + metadados no D1. Takedown/LGPD. */
admin.delete("/clips/:clipId", async (c) => {
  const clipId = c.req.param("clipId");
  const venue = await c.env.DB.prepare(
    "SELECT co.venue_id FROM clips cl JOIN courts co ON co.id = cl.court_id WHERE cl.id = ?",
  )
    .bind(clipId)
    .first<{ venue_id: string }>();
  if (!(await deleteClip(c.env, clipId))) return c.json({ error: "clip_not_found" }, 404);
  await audit(c.env.DB, "admin", "clip.delete", clipId, venue?.venue_id ?? null).run();
  return c.json({ ok: true, clip_id: clipId, deleted: true });
});