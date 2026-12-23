/*
 * Horário de um jogo no link que vai pro grupo (`/jogo/…/19-21`, `?h=19-21`): das 19h às 21h, sem contar as
 * 21h. Puro e sem dependências: o Worker usa pra prévia do link e o site, pra filtrar a lista.
 */

export type GameHours = { from: number; to: number };

/** Quadra do link quando ele vale pra arena inteira. */
export const ALL_COURTS = "todas";

export function parseHours(value: string | null | undefined): GameHours | null {
  const m = /^(\d{1,2})-(\d{1,2})$/.exec(value ?? "");
  if (!m) return null;
  const from = Number(m[1]);
  const to = Number(m[2]);
  return from < to && to <= 24 ? { from, to } : null;
}

export const hoursParam = (h: GameHours) => `${h.from}-${h.to}`;

/** "19h às 21h" / "22h à meia-noite". */
export const hoursLabel = (h: GameHours) => `${h.from}h ${h.to === 24 ? "à meia-noite" : `às ${h.to}h`}`;

export const inHours = (hour: number, h: GameHours) => hour >= h.from && hour < h.to;

/** Tocar numa hora: fora do intervalo estica até ela; dentro, fica só ela. */
export function pickHour(h: GameHours, hour: number): GameHours {
  if (inHours(hour, h)) return { from: hour, to: hour + 1 };
  return { from: Math.min(h.from, hour), to: Math.max(h.to, hour + 1) };
}
