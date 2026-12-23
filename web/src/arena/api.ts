import type { Brand } from "../shared/brand";
import type { DayPoint, HeatCell } from "../shared/charts";

export class UnauthorizedError extends Error {}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/** Cookie de sessão vai sozinho; mutação sempre JSON (o Worker exige, anti-CSRF). */
export async function portalFetch<T>(path: string, method: Method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/portal${path}`, {
    method,
    credentials: "same-origin",
    headers: method === "GET" ? undefined : { "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  return parse<T>(res);
}

/** Upload de arquivo cru (logo). O header custom faz o papel do JSON contra CSRF. */
export async function portalUpload<T>(path: string, file: Blob): Promise<T> {
  const res = await fetch(`/portal${path}`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "content-type": file.type, "x-requested-with": "replay" },
    body: file,
  });
  return parse<T>(res);
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 401) throw new UnauthorizedError();
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `http_${res.status}`);
  return data;
}

export const get = <T>(path: string) => portalFetch<T>(path);

export type Me = {
  venue: { id: string; name: string; city: string | null; public_name: string | null; brand_color: string | null; public_key?: string | null };
  email: string;
  brand: Brand;
  brand_colors: string[];
  /** A imagem original da logo está guardada: dá pra reajustar o recorte sem enviar de novo. */
  logo_source: boolean;
  logo_edit: Record<string, unknown> | null;
  contract: { monthly_cents: number; due_day: number; start_date: string } | null;
  overdue: { n: number; cents: number };
  support_whatsapp: string | null;
  today: string;
};

export type OwnerIssue =
  | { code: "offline"; since: string | null }
  | { code: "camera"; courts: string[]; down_s: number | null }
  | { code: "button" }
  | { code: "queue"; n: number };

export type HomeData = {
  days: number;
  today: string;
  totals: Record<string, number>;
  status: { level: "none" | "ok" | "warn" | "down"; issues: OwnerIssue[]; recording: number; paused: string[]; buttons_ok: boolean | null };
  courts: { id: string; name: string; public_key: string; last_clip_at: string | null; thumb_url: string | null }[];
};

export type VideoCourt = {
  id: string;
  name: string;
  key: string;
  camera: boolean;
  online: boolean;
  paused: boolean;
  format: "9:16" | "16:9";
  crop: { x: number; y: number; zoom: number };
  rotation: number;
  stream_height: number | null;
  ready: boolean;
  photo: { url: string; at: string } | null;
  photo_failed: boolean;
};

export type VideoData = {
  installed: boolean;
  online: boolean;
  last_seen_at: string | null;
  known: boolean;
  reading: boolean;
  shooting: boolean;
  saves: { id: string; status: "pending" | "sent" | "done" | "failed" | "expired" }[];
  courts: VideoCourt[];
};

export type CourtStat = {
  id: string;
  name: string;
  public_key: string;
  clips: number;
  views: number;
  downloads: number;
  shares: number;
};

export type ArenaOverview = {
  days: number;
  today: string;
  totals: Record<string, number>;
  unique_daily_visitors: number;
  series: DayPoint[];
  courts: CourtStat[];
  heatmap: HeatCell[];
};

export type Court = {
  id: string;
  name: string;
  public_key: string;
  clips_7d: number;
  clips_live: number;
  last_clip_at: string | null;
};

export type ArenaClip = {
  id: string;
  status: string;
  bytes: number | null;
  court_id: string;
  court_name: string;
  time_local: string;
  views: number;
  downloads: number;
  thumb_url: string | null;
};

export type ArenaInvoice = {
  id: string;
  period: string;
  amount_cents: number;
  due_date: string;
  status: "open" | "paid" | "void";
  paid_at: string | null;
  overdue: boolean;
};

export const ERROR_LABEL: Record<string, string> = {
  invalid_logo_type: "Use PNG, JPG ou WEBP",
  logo_too_large: "Imagem grande demais. Tente uma menor.",
  invalid_brand_color: "Cor inválida",
  clip_not_found: "Esse replay já foi apagado",
  device_offline: "A caixa do Loop está sem sinal. O enquadramento só salva quando ela voltar.",
  stale_config: "A câmera demorou pra responder. Tente de novo em 1 minuto.",
  camera_not_found: "Essa quadra ainda não tem câmera ligada ao Loop.",
  image_too_large: "Imagem grande demais. Tente uma menor.",
  invalid_image: "Use uma imagem PNG ou JPG",
  too_many_sponsors: "O limite é de 12 patrocinadores.",
  name_required: "Dê um nome ao patrocinador.",
};

export const errorText = (err: unknown) =>
  err instanceof ApiError ? (ERROR_LABEL[err.code] ?? "Não deu certo. Tente de novo.") : "Sem conexão. Confira a internet e tente de novo.";
