import type { Context } from "hono";
import { randomHex, sha256Hex, type Bindings, type Env } from "./lib";
import { audit, readBody, text, type Row } from "./queries";

/*
 * Patrocinadores da arena (migration 0019). Mesmas regras pro painel (/admin/venues/:id/sponsors)
 * e pro portal da arena (/portal/sponsors): quem chama só decide de qual arena é.
 *
 * A Pi recebe a versão no heartbeat (`sponsors_version`); mudou → baixa /edge/sponsors e as imagens
 * e passa a sobrepor no replay. Replays já feitos não mudam (a imagem fica gravada no vídeo).
 */

export const SPONSOR_MAX_BYTES = 500_000;
const MAX_SPONSORS = 12;
const TYPES: Record<string, { ext: string; ok: (b: Uint8Array) => boolean }> = {
  "image/png": { ext: "png", ok: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  "image/jpeg": { ext: "jpg", ok: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
};

/** Largura × altura lidas do cabeçalho do PNG (IHDR) ou do JPEG (SOFn). */
export function imageSize(b: Uint8Array, type: string): { w: number; h: number } | null {
  const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (type === "image/png") {
    if (b.length < 24) return null;
    const w = u32(16);
    const h = u32(20);
    return w && h ? { w, h } : null;
  }
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const h = (b[i + 5] << 8) | b[i + 6];
      const w = (b[i + 7] << 8) | b[i + 8];
      return w && h ? { w, h } : null;
    }
    i += 2 + len;
  }
  return null;
}

const clamp01 = (v: unknown, min = 0, max = 1) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
};

export type SponsorRow = {
  id: string;
  venue_id: string;
  name: string;
  image_key: string | null;
  image_w: number | null;
  image_h: number | null;
  x: number;
  y: number;
  w: number;
  /** Layout no quadro 16:9 (migration 0021). */
  x16: number;
  y16: number;
  w16: number;
  active: number;
  sort: number;
  /** 'logo' = a logo da própria arena (migration 0024): vai no vídeo, mas não é patrocinador. */
  kind: "sponsor" | "logo";
  updated_at: string;
};

export const sponsorImageUrl = (s: Pick<SponsorRow, "venue_id" | "id" | "image_key">) =>
  s.image_key ? `/brand/${s.venue_id}/sponsors/${s.id}?v=${s.image_key.split("-").pop()?.split(".")[0]}` : null;

const present = (s: SponsorRow) => ({
  id: s.id,
  name: s.name,
  kind: s.kind,
  image_url: sponsorImageUrl(s),
  image_w: s.image_w,
  image_h: s.image_h,
  x: s.x,
  y: s.y,
  w: s.w,
  x16: s.x16,
  y16: s.y16,
  w16: s.w16,
  active: Boolean(s.active),
  sort: s.sort,
});

export async function listSponsors(db: D1Database, venueId: string): Promise<SponsorRow[]> {
  const { results } = await db
    .prepare("SELECT * FROM venue_sponsors WHERE venue_id = ? ORDER BY sort, created_at")
    .bind(venueId)
    .all<SponsorRow>();
  return results;
}

/** O que a Pi sobrepõe (ativos e com imagem) e a versão disso — muda quando qualquer coisa visível muda. */
export async function sponsorsForEdge(db: D1Database, venueId: string) {
  const items = (await listSponsors(db, venueId)).filter((s) => s.active && s.image_key && s.image_w && s.image_h);
  const sig = items.map((s) => `${s.id}|${s.image_key}|${s.x}|${s.y}|${s.w}|${s.x16}|${s.y16}|${s.w16}`).join(";");
  const version = items.length ? (await sha256Hex(sig)).slice(0, 12) : "none";
  return {
    version,
    frame: { width: 540, height: 960 },
    /** Replay 16:9 (agent ≥ 0.14): mesmas imagens, posições x16/y16/w16. */
    frame16: { width: 1280, height: 720 },
    items: items.map((s) => ({
      id: s.id,
      ext: s.image_key!.endsWith(".png") ? "png" : "jpg",
      image_w: s.image_w,
      image_h: s.image_h,
      x: s.x,
      y: s.y,
      w: s.w,
      x16: s.x16,
      y16: s.y16,
      w16: s.w16,
    })),
  };
}

/** Pro site público (página da arena e da quadra). */
export const publicSponsors = async (db: D1Database, venueId: string) => shown(await listSponsors(db, venueId));

const shown = (rows: SponsorRow[]) =>
  rows.filter((s) => s.active && s.image_key && s.kind !== "logo").map((s) => ({ name: s.name, image_url: sponsorImageUrl(s) }));

/** Página do replay: patrocinadores e as logos com posição, pra redesenhar no vídeo em pé feito no celular. */
export async function clipSponsors(db: D1Database, venueId: string) {
  const rows = await listSponsors(db, venueId);
  return {
    sponsors: shown(rows),
    video_logos: rows
      .filter((s) => s.active && s.image_key && s.image_w && s.image_h)
      .map((s) => ({ image_url: sponsorImageUrl(s), ratio: s.image_w! / s.image_h!, x: s.x, y: s.y, w: s.w, x16: s.x16, y16: s.y16, w16: s.w16 })),
  };
}

/* ------------------------------------------------- handlers (painel e portal) */

type Who = { venueId: string; actor: string };

/** `imageBase`: de onde a tela busca as imagens (a pública não mostra as pausadas). */
export async function handleList(c: Context<Env>, who: Who, imageBase?: string) {
  const list = (await listSponsors(c.env.DB, who.venueId)).map(present);
  return c.json({
    sponsors: imageBase
      ? list.map((s) => ({ ...s, image_url: s.image_url && `${imageBase}/${s.id}/image?${s.image_url.split("?")[1]}` }))
      : list,
  });
}

/**
 * Logo da arena no vídeo: cria (ligada, no canto de cima à direita) ou troca a imagem, mantendo a posição.
 * A imagem no R2 é a mesma da marca (`venues.logo_key`): quem troca/apaga o arquivo é a rota da marca.
 */
export async function setArenaLogo(db: D1Database, venueId: string, image: { key: string; w: number; h: number } | null) {
  if (!image) {
    await db.prepare("DELETE FROM venue_sponsors WHERE venue_id = ? AND kind = 'logo'").bind(venueId).run();
    return;
  }
  const prev = await db
    .prepare("SELECT * FROM venue_sponsors WHERE venue_id = ? AND kind = 'logo'")
    .bind(venueId)
    .first<SponsorRow>();
  // altura (fração do quadro) da imagem nova: não deixa sair por baixo
  const h9 = (w: number) => (w * 540 * (image.h / image.w)) / 960;
  const h16 = (w: number) => (w * 1280 * (image.h / image.w)) / 720;
  if (prev) {
    await db
      .prepare(
        `UPDATE venue_sponsors SET image_key = ?, image_w = ?, image_h = ?, y = ?, y16 = ?, updated_at = datetime('now')
         WHERE id = ?`,
      )
      .bind(image.key, image.w, image.h, Math.max(0, Math.min(prev.y, 1 - h9(prev.w))), Math.max(0, Math.min(prev.y16, 1 - h16(prev.w16))), prev.id)
      .run();
    return;
  }
  // quadrada ocupa menos largura que uma comprida, pra as duas terem presença parecida
  const wide = Math.min(1.6, Math.max(1, Math.sqrt(image.w / image.h)));
  const w = 0.2 * wide;
  const w16 = 0.1 * wide;
  await db
    .prepare(
      `INSERT INTO venue_sponsors (id, venue_id, name, kind, image_key, image_w, image_h, x, y, w, x16, y16, w16, active, sort)
       VALUES (?, ?, 'Logo da arena', 'logo', ?, ?, ?, ?, 0.03, ?, ?, 0.04, ?, 1, 100)`,
    )
    .bind(`sp_${randomHex(6)}`, venueId, image.key, image.w, image.h, 0.97 - w, w, 0.98 - w16, w16)
    .run();
}

/** A logo da arena se troca/apaga na marca, não na lista de patrocinadores. */
const isArenaLogo = async (db: D1Database, venueId: string, id: string) =>
  Boolean(await db.prepare("SELECT 1 FROM venue_sponsors WHERE id = ? AND venue_id = ? AND kind = 'logo'").bind(id, venueId).first());

/** Cria com nome e, opcional, a imagem já junto (JSON: { name, image: { type, data_base64 } }). */
export async function handleCreate(c: Context<Env>, who: Who) {
  const body = await readBody<{ name: string; image: { type: string; data_base64: string } }>(c);
  const name = text(body.name, 60);
  if (!name) return c.json({ error: "name_required" }, 400);
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM venue_sponsors WHERE venue_id = ? AND kind = 'sponsor'").bind(who.venueId).first<{ n: number }>();
  if (Number(count?.n ?? 0) >= MAX_SPONSORS) return c.json({ error: "too_many_sponsors" }, 400);
  const id = `sp_${randomHex(6)}`;
  // novo patrocinador entra na faixa de baixo, depois dos que já existem (nos dois formatos)
  const sort = Number(count?.n ?? 0);
  await c.env.DB.prepare("INSERT INTO venue_sponsors (id, venue_id, name, sort, x, x16) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, who.venueId, name, sort, Math.min(0.69, 0.03 + (sort % 3) * 0.33), 0.02 + (sort % 5) * 0.17)
    .run();
  if (body.image) {
    const r = await saveImage(c.env, who, id, body.image);
    if ("error" in r) {
      await c.env.DB.prepare("DELETE FROM venue_sponsors WHERE id = ?").bind(id).run();
      return c.json({ error: r.error }, r.status);
    }
  }
  await audit(c.env.DB, who.actor, "sponsor.create", `${name} (${id})`, who.venueId).run();
  return c.json({ id }, 201);
}

async function saveImage(
  env: Bindings,
  who: Who,
  id: string,
  img: { type?: string; data_base64?: string },
): Promise<{ ok: true } | { error: string; status: 400 | 413 }> {
  const type = String(img.type ?? "");
  const kind = TYPES[type];
  if (!kind || typeof img.data_base64 !== "string") return { error: "invalid_image", status: 400 };
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(img.data_base64), (ch) => ch.charCodeAt(0));
  } catch {
    return { error: "invalid_image", status: 400 };
  }
  if (bytes.byteLength > SPONSOR_MAX_BYTES) return { error: "image_too_large", status: 413 };
  if (!kind.ok(bytes)) return { error: "invalid_image", status: 400 };
  const size = imageSize(bytes, type);
  if (!size || size.w > 4000 || size.h > 4000) return { error: "invalid_image", status: 400 };
  const prev = await env.DB.prepare("SELECT image_key FROM venue_sponsors WHERE id = ? AND venue_id = ?")
    .bind(id, who.venueId)
    .first<{ image_key: string | null }>();
  if (!prev) return { error: "sponsor_not_found", status: 400 };
  const key = `brand/${who.venueId}/sponsors/${id}-${randomHex(4)}.${kind.ext}`;
  await env.CLIPS.put(key, bytes, { httpMetadata: { contentType: type } });
  await env.DB.prepare(
    "UPDATE venue_sponsors SET image_key = ?, image_w = ?, image_h = ?, updated_at = datetime('now') WHERE id = ?",
  )
    .bind(key, size.w, size.h, id)
    .run();
  if (prev.image_key) await env.CLIPS.delete(prev.image_key);
  return { ok: true };
}

export async function handleImage(c: Context<Env>, who: Who, id: string) {
  if (await isArenaLogo(c.env.DB, who.venueId, id)) return c.json({ error: "is_arena_logo" }, 409);
  const body = await readBody<{ type: string; data_base64: string }>(c);
  const r = await saveImage(c.env, who, id, body);
  if ("error" in r) return c.json({ error: r.error }, r.error === "sponsor_not_found" ? 404 : r.status);
  await audit(c.env.DB, who.actor, "sponsor.image", id, who.venueId).run();
  return c.json({ ok: true });
}

/** Nome, ativo e posição de um patrocinador. */
export async function handlePatch(c: Context<Env>, who: Who, id: string) {
  const body = await readBody<{ name: string; active: boolean; x: number; y: number; w: number; x16: number; y16: number; w16: number; sort: number }>(c);
  const sets: string[] = [];
  const values: unknown[] = [];
  if ("name" in body) {
    const name = text(body.name, 60);
    if (!name) return c.json({ error: "name_required" }, 400);
    sets.push("name = ?");
    values.push(name);
  }
  if ("active" in body) {
    sets.push("active = ?");
    values.push(body.active ? 1 : 0);
  }
  for (const [k, min, max] of [["x", 0, 0.98], ["y", 0, 0.98], ["w", 0.05, 1], ["x16", 0, 0.98], ["y16", 0, 0.98], ["w16", 0.03, 1]] as const) {
    if (k in body) {
      const v = clamp01(body[k], min, max);
      if (v === null) return c.json({ error: "invalid_position" }, 400);
      sets.push(`${k} = ?`);
      values.push(v);
    }
  }
  if ("sort" in body && Number.isInteger(body.sort)) {
    sets.push("sort = ?");
    values.push(body.sort);
  }
  if (!sets.length) return c.json({ error: "nothing_to_update" }, 400);
  const r = await c.env.DB.prepare(
    `UPDATE venue_sponsors SET ${sets.join(", ")}, updated_at = datetime('now') WHERE id = ? AND venue_id = ?`,
  )
    .bind(...values, id, who.venueId)
    .run();
  if (!r.meta.changes) return c.json({ error: "sponsor_not_found" }, 404);
  return c.json({ ok: true });
}

/** Layout inteiro de uma vez (editor do painel): [{ id, x, y, w, sort }] no quadro 9:16, ou no 16:9 com `format: "16:9"`. */
export async function handleLayout(c: Context<Env>, who: Who) {
  const body = await readBody<{ items: Row[]; format: string }>(c);
  const wide = body.format === "16:9";
  const items = Array.isArray(body.items) ? body.items.slice(0, MAX_SPONSORS + 1) : [];
  if (!items.length) return c.json({ error: "nothing_to_update" }, 400);
  const stmts: D1PreparedStatement[] = [];
  for (const [i, it] of items.entries()) {
    const x = clamp01(it.x, 0, 0.98);
    const y = clamp01(it.y, 0, 0.98);
    const w = clamp01(it.w, wide ? 0.03 : 0.05, 1);
    if (typeof it.id !== "string" || x === null || y === null || w === null) return c.json({ error: "invalid_position" }, 400);
    const cols = wide ? "x16 = ?, y16 = ?, w16 = ?" : "x = ?, y = ?, w = ?";
    stmts.push(
      c.env.DB.prepare(
        `UPDATE venue_sponsors SET ${cols}, sort = ?, updated_at = datetime('now') WHERE id = ? AND venue_id = ?`,
      ).bind(x, y, w, Number.isInteger(it.sort) ? it.sort : i, it.id, who.venueId),
    );
  }
  stmts.push(audit(c.env.DB, who.actor, "sponsor.layout", `${wide ? "16:9" : "9:16"}: ${items.length} item(s)`, who.venueId));
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
}

export async function handleDelete(c: Context<Env>, who: Who, id: string) {
  if (await isArenaLogo(c.env.DB, who.venueId, id)) return c.json({ error: "is_arena_logo" }, 409);
  const s = await c.env.DB.prepare("SELECT name, image_key FROM venue_sponsors WHERE id = ? AND venue_id = ?")
    .bind(id, who.venueId)
    .first<{ name: string; image_key: string | null }>();
  if (!s) return c.json({ error: "sponsor_not_found" }, 404);
  if (s.image_key) await c.env.CLIPS.delete(s.image_key);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM venue_sponsors WHERE id = ?").bind(id),
    audit(c.env.DB, who.actor, "sponsor.delete", `${s.name} (${id})`, who.venueId),
  ]);
  return c.json({ ok: true });
}

/** Apaga todos os patrocinadores da arena (R2 + D1) — usado ao apagar a arena. */
export async function deleteVenueSponsors(env: Bindings, venueId: string) {
  const rows = await listSponsors(env.DB, venueId);
  const keys = rows.map((r) => r.image_key).filter((k): k is string => Boolean(k));
  if (keys.length) await env.CLIPS.delete(keys);
  await env.DB.prepare("DELETE FROM venue_sponsors WHERE venue_id = ?").bind(venueId).run();
}

/** Imagem (pública: /brand/:venueId/sponsors/:id; Pi: /edge/sponsors/:id/image). */
export async function serveSponsorImage(c: Context<Env>, venueId: string, id: string, publicOnly: boolean) {
  const s = await c.env.DB.prepare("SELECT image_key, active FROM venue_sponsors WHERE id = ? AND venue_id = ?")
    .bind(id, venueId)
    .first<{ image_key: string | null; active: number }>();
  if (!s?.image_key || (publicOnly && !s.active)) return c.json({ error: "sponsor_not_found" }, 404);
  const obj = await c.env.CLIPS.get(s.image_key);
  if (!obj) return c.json({ error: "sponsor_not_found" }, 404);
  return new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "cache-control": publicOnly ? "public, max-age=86400" : "no-store",
    },
  });
}
