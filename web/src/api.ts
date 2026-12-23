import type { PublicSponsor } from "./components/SponsorStrip";
import type { VideoLogo } from "./player/vertical";
import type { Brand } from "./shared/brand";

export type Court = {
  key: string;
  name: string;
  venue_name: string;
  venue_key?: string | null;
  brand?: Brand;
  /** Câmera da quadra gravando agora (Pi mandou sinal há < 3 min com essa quadra). */
  live?: boolean;
  /** Quantas quadras a arena tem (1 = a página da arena pula direto pra quadra). */
  courts_count?: number;
  /** Quadras da mesma arena, pra trocar sem voltar. */
  courts?: { key: string; name: string }[];
  /** Dias com replay, do mais novo pro mais antigo. */
  days: DayCount[];
  /** Live no YouTube no ar agora nesta quadra (painel › Pi › Live). */
  live_stream?: { watch_url: string } | null;
  sponsors?: PublicSponsor[];
  retention_days: number;
  today: string;
};

/** Dia (Brasília) com replay no ar e quantos. */
export type DayCount = { date: string; count: number };

export type VenueCourt = {
  key: string;
  name: string;
  clips_today?: number;
  /** UTC "YYYY-MM-DD HH:MM:SS" do último replay no ar. */
  last_clip_at?: string | null;
  /** Miniatura e formato do último replay (cartão da quadra). */
  last_thumb_url?: string | null;
  last_aspect?: ClipAspect | null;
  live?: boolean;
  /** Live no YouTube no ar agora nesta quadra. */
  live_stream?: { watch_url: string } | null;
  /** Dias com replay nesta quadra, do mais novo pro mais antigo. */
  days?: DayCount[];
};

export type Venue = {
  key: string;
  name: string;
  brand?: Brand;
  courts: VenueCourt[];
  sponsors?: PublicSponsor[];
  /** Últimos replays de todas as quadras (mais novo primeiro). */
  latest?: ClipSummary[];
  /** Dias com replay em qualquer quadra, do mais novo pro mais antigo. */
  days: DayCount[];
  retention_days: number;
  today: string;
};

/** Item de /api/venues (lista de arenas). */
export type VenueListItem = {
  key: string;
  name: string;
  city: string | null;
  brand?: Brand;
  courts: number;
  clips_today: number;
  last_clip_at: string | null;
  /** Foto do último replay. */
  last_thumb_url?: string | null;
};

/** Item de /api/courts (todas as quadras). */
export type CourtListItem = {
  key: string;
  name: string;
  venue_key: string;
  venue_name: string;
  city: string | null;
  brand?: Brand;
  clips_today: number;
  last_clip_at: string | null;
  /** Foto do último replay. */
  last_thumb_url?: string | null;
};

export type ClipAspect = "9:16" | "16:9";
export const isWide = (c?: { aspect?: ClipAspect } | null) => c?.aspect === "16:9";

export type ClipSummary = {
  id: string;
  bytes: number | null;
  expires_at: string;
  time_local: string;
  hour: number;
  thumb_url: string | null;
  play_url: string;
  download_url: string;
  /** Formato do vídeo: "9:16" (em pé, o padrão) ou "16:9" (deitado) — escolhido por câmera no painel. */
  aspect?: ClipAspect;
  /** Presente nos replays da arena (vários quadras). */
  court_key?: string;
  court_name?: string;
  /** "YYYY-MM-DD" (Brasília) — presente nos últimos replays da arena. */
  date_local?: string;
};

export type ClipDetail = {
  id: string;
  bytes: number | null;
  expires_at: string;
  date_local: string;
  time_local: string;
  court_key: string;
  court_name: string;
  venue_name: string;
  venue_key?: string | null;
  brand?: Brand;
  sponsors?: PublicSponsor[];
  /** Logos que vão no vídeo, com a posição em cada formato. */
  video_logos?: VideoLogo[];
  thumb_url: string | null;
  play_url: string;
  download_url: string;
  aspect?: ClipAspect;
};

export class NotFoundError extends Error {}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (res.status === 404) throw new NotFoundError(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json() as Promise<T>;
}

export const fetchCourt = (key: string) => getJson<Court>(`/api/courts/${encodeURIComponent(key)}`);

export const fetchClips = (key: string, date: string) =>
  getJson<{ date: string; clips: ClipSummary[] }>(
    `/api/courts/${encodeURIComponent(key)}/clips?date=${date}`,
  );

export const fetchVenue = (key: string) => getJson<Venue>(`/api/venues/${encodeURIComponent(key)}`);

export const fetchVenues = () => getJson<{ venues: VenueListItem[]; today: string }>("/api/venues");

export const fetchCourts = () => getJson<{ courts: CourtListItem[]; today: string }>("/api/courts");

export const fetchVenueClips = (key: string, date: string, court?: string | null) => {
  const q = new URLSearchParams({ date });
  if (court) q.set("court", court);
  return getJson<{ date: string; court: string | null; clips: ClipSummary[] }>(
    `/api/venues/${encodeURIComponent(key)}/clips?${q}`,
  );
};

export const fetchClip = (id: string) => getJson<ClipDetail>(`/api/clips/${encodeURIComponent(id)}`);

export function sendEvent(id: string, type: "view" | "share" | "download"): void {
  void fetch(`/api/clips/${encodeURIComponent(id)}/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type }),
    keepalive: true,
  }).catch(() => {});
}

/** "2026-10-13" ± n dias, sem passar por fuso local do aparelho. */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Minutos desde 00:00 em Brasília agora (UTC-3 fixo, igual ao Worker). */
export function nowMinutesBrt(): number {
  const d = new Date(Date.now() - 3 * 3600_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

/** "YYYY-MM-DD" de hoje em Brasília. */
export const todayBrt = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

/** "hoje" / "ontem" / "13/12". */
export function dayWord(date: string): string {
  const today = todayBrt();
  if (date === today) return "hoje";
  if (date === shiftDate(today, -1)) return "ontem";
  return shortDate(date);
}

/** Clip de hoje feito há menos de `windowMin` minutos. */
export function isFresh(timeLocal: string, isToday: boolean, windowMin = 10): boolean {
  if (!isToday) return false;
  const [h, m] = timeLocal.split(":").map(Number);
  const diff = nowMinutesBrt() - (h * 60 + m);
  return diff >= 0 && diff < windowMin;
}

/** "expira hoje" / "expira amanhã" / "expira em 6 dias". */
export function expiryLabel(expiresAtUtc: string): string {
  const ms = new Date(`${expiresAtUtc.replace(" ", "T")}Z`).getTime() - Date.now();
  const days = Math.floor(ms / 86_400_000);
  if (ms <= 0 || days < 1) return "Expira hoje";
  if (days === 1) return "Expira amanhã";
  return `Expira em ${days} dias`;
}

const weekday = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("pt-BR", { weekday: "long", timeZone: "UTC" }).replace("-feira", "");

/** "segunda, 21/12": pra texto que vai ser lido em outro dia (mensagem do grupo). */
export const dayFull = (date: string) => `${weekday(date)}, ${shortDate(date)}`;

/** Título de um dia: "Hoje" / "Ontem" / "Segunda, 21/12". */
export function dayTitle(date: string): string {
  const today = todayBrt();
  const t = date === today || date === shiftDate(today, -1) ? dayWord(date) : dayFull(date);
  return t[0].toUpperCase() + t.slice(1);
}

/** "2026-10-13" → "13/10". */
export const shortDate = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;

/** "2026-10-20 18:00:00" (UTC) → "20/10" em Brasília. */
export function formatExpiry(expiresAtUtc: string): string {
  const d = new Date(`${expiresAtUtc.replace(" ", "T")}Z`);
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
}
