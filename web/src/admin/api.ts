export class UnauthorizedError extends Error {}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Cookie de sessão vai sozinho; mutação sempre JSON (o Worker exige, anti-CSRF). */
export async function adminFetch<T>(path: string, method: Method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/admin${path}`, {
    method,
    credentials: "same-origin",
    headers: method === "GET" ? undefined : { "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  if (res.status === 401) throw new UnauthorizedError();
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `http_${res.status}`);
  return data;
}

export const get = <T>(path: string) => adminFetch<T>(path);

/* ------------------------------------------------------------------ tipos */

export type DayPoint = { day: string; clips: number; views: number; downloads: number; shares: number };

export type Alert =
  | { kind: "device_offline"; severity: string; venue_id: string; venue_name: string; device: string; since: string | null }
  | { kind: "device_health"; severity: string; venue_id: string; venue_name: string; device: string; detail: string }
  | { kind: "invoice_overdue"; severity: string; venue_id: string; venue_name: string; period: string; amount_cents: number; due_date: string };

export type Overview = {
  today: string;
  venues: Record<string, number>;
  devices: { total: number; online: number };
  clips: { today: number; d7: number; d30: number };
  engagement30: { views: number; downloads: number; shares: number; unique_daily_visitors: number };
  series: DayPoint[];
  finance: {
    mrr_cents: number;
    contracts: number;
    open_cents: number;
    overdue_cents: number;
    overdue_count: number;
    paid_month_cents: number;
    due_month_cents: number;
  };
  alerts: Alert[];
  top_venues: { venue_id: string; venue_name: string; clips: number; views: number; downloads: number; shares: number }[];
};

export type VenueStatus = "onboarding" | "active" | "paused" | "churned";

export type VenueRow = {
  id: string;
  name: string;
  city: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  status: VenueStatus;
  notes: string | null;
  public_key?: string | null;
  created_at: string;
  courts: number;
  devices: number;
  devices_online: number;
  clips_7d: number;
  views_7d: number;
  monthly_cents: number | null;
  overdue_count: number;
  equipment: number;
};

export type DevicePayload = {
  agent_version?: string;
  temp_c?: number;
  throttled?: string;
  buffer_alive?: boolean;
  /** agent ≥ 0.16.0: por quadra. ok = gravou segmento novo no último minuto; down_s = parada há (s). */
  buffers?: Record<string, { ok: boolean; down_s: number; restarts_1h?: number; /** agent ≥ 0.20.0 */ paused?: boolean }>;
  /** agent ≥ 0.17.0: último aperto ouvido por código RF (null = cadastrado e nunca apertado desde a 0.17.0). */
  buttons_last?: Record<string, string | null>;
  /** agent ≥ 0.17.0 + firmware ≥ 1.1.0: versão, tempo ligado e motivo do último reset do ESP. */
  esp?: { fw: string | null; up_s: number; reset: string | null; reboots: number; seen_s: number; rf_heard?: number | null } | null;
  segments?: number;
  load1?: number;
  mem_free_mb?: number;
  mem_total_mb?: number;
  /** agent ≥ 0.11.3: RAM da Pi e do serviço (cgroup: agent + ffmpegs + buffer em /dev/shm), amostrada a cada 5 s. */
  mem?: {
    total_mb: number | null;
    avail_mb: number | null;
    avail_min_1h_mb: number | null;
    swap_used_mb: number | null;
    swap_max_1h_mb: number | null;
    svc_mb: number | null;
    svc_max_1h_mb: number | null;
    svc_peak_mb: number | null;
    svc_limit_mb: number | null;
    shm_mb: number | null;
    shm_max_1h_mb: number | null;
    enc_avail_min_mb: number | null;
    enc_svc_max_mb: number | null;
    samples: number;
  };
  uptime_s?: number;
  queue_len?: number;
  button_alive?: boolean;
  button_recovering?: boolean;
  ffmpeg_restarts?: number;
  ffmpeg_restarts_1h?: number;
  /** agent ≥ 0.6.1: IPs por interface e conflito cabo × Wi‑Fi */
  net?: Record<string, string[]>;
  net_clash?: string;
  /** agent ≥ 0.19.0: rede do local na mesma faixa das câmeras (cabo USB desligado ou Wi‑Fi mantido) */
  net_overlap?: { via: "cabo" | "wifi"; ip: string | null; action: string }[];
  /** agent ≥ 0.8.0: interface por onde a internet sai e o Wi‑Fi conectado */
  uplink?: string;
  wifi?: { con: string; reserve: boolean; ssid: string | null; signal: number | null; freq: string | null; dbm: number | null };
  /** agent ≥ 0.10.0: replays aceitos ainda sem clipe (fila) */
  replays_pending?: number;
  /** agent ≥ 0.11.0: tempos dos replays (última hora) e codificador escolhido pelo autoteste */
  clips?: {
    encoder: "sw" | "hw" | "hw2";
    n_1h?: number;
    avg_total_s?: number | null;
    avg_encode_s?: number | null;
    avg_wait_s?: number | null;
    max_total_s?: number | null;
    last?: { court: string; total_s: number; encode_s: number; wait_s: number; encoder: string; at: string };
  };
  encoder_test?: { chosen: string; at?: string; source?: string; results: Record<string, { ok: boolean; ms?: number; why?: string }> };
  hb?: { last_ms: number | null; slow: number; skipped: number };
  /** agent ≥ 0.12.1: Pi como ponte do Tailscale pra rede das câmeras (4via6) e se a rota já foi aprovada. */
  ts?: { on: boolean; site: number | null; cidr: string | null; prefix: string | null; approved: boolean } | null;
  /** Quadras (court_key) com câmera no cameras.json da Pi. */
  courts?: string[];
  /** Live no YouTube (agent ≥ 0.15.0): null = sem live. */
  live?: {
    court_key: string;
    since: string;
    until: string;
    watch_url: string | null;
    on: boolean;
    restarts: number;
    error: string | null;
  } | null;
};

export type CommandType =
  | "diag"
  | "snapshot"
  | "restart_agent"
  | "reboot"
  | "update_agent"
  | "net_reset_eth"
  | "net_restart"
  | "get_cameras"
  | "set_cameras"
  | "wifi_save"
  | "update_tools"
  | "scan_cameras"
  | "test_camera"
  | "rf_learn"
  | "trigger_clip"
  | "camera_config"
  | "bench_clip"
  | "wifi_list"
  | "wifi_edit"
  | "tailscale_subnet"
  | "live"
  | "esp_flash";

export type DeviceCommand = {
  id: string;
  type: CommandType;
  status: "pending" | "sent" | "done" | "failed" | "expired";
  created_by: string | null;
  created_at: string;
  sent_at: string | null;
  done_at: string | null;
  output: string | null;
  files: { name: string; type: string; size: number }[];
};

export type DeviceEventType =
  | "press"
  | "clip_ok"
  | "clip_fail"
  | "ffmpeg_restart"
  | "boot"
  | "queue_drop"
  | "serial_up"
  | "serial_down"
  | "rf_ignore"
  | "rf_learn"
  | "camera_relocated"
  | "camera_mac_learned";

export type DeviceEvents = {
  events: { id: number; type: DeviceEventType; detail: string | null; created_at: string }[];
  alerts: { id: number; kind: string; detail: string | null; opened_at: string; resolved_at: string | null }[];
};

export type DeviceRow = {
  id: string;
  venue_id: string;
  venue_name?: string;
  kind: string;
  name: string;
  agent_version: string | null;
  last_seen_at: string | null;
  last_payload: DevicePayload | null;
  revoked_at: string | null;
  created_at: string;
  online: boolean;
  issues: string[];
  press_7d: number;
  clip_ok_7d: number;
  clip_fail_7d: number;
  /** número da Pi no endereço 4via6 do Tailscale (192-168-10-10-via-<ts_site>) */
  ts_site?: number | null;
  /** versão do agent embutida no Worker (o que o "Atualizar agent" instala) */
  agent_latest?: string;
  /** Firmware do ESP que veio no deploy (comando esp_flash grava). */
  firmware_latest?: string | null;
};

export type EquipmentKind = "camera" | "pi" | "switch" | "esp32" | "button" | "adapter" | "other";
export type EquipmentStatus = "stock" | "installed" | "maintenance" | "lost" | "retired";

export type EquipmentRow = {
  id: string;
  kind: EquipmentKind;
  model: string | null;
  serial: string | null;
  cost_cents: number | null;
  status: EquipmentStatus;
  venue_id: string | null;
  venue_name?: string | null;
  court_id: string | null;
  court_name?: string | null;
  device_id: string | null;
  device_name?: string | null;
  installed_at: string | null;
  notes: string | null;
  created_at: string;
};

export type EquipmentEvent = {
  id: number;
  type: "assigned" | "returned" | "maintenance" | "note";
  venue_id: string | null;
  venue_name: string | null;
  notes: string | null;
  created_at: string;
};

export type Contract = {
  id: string;
  venue_id: string;
  monthly_cents: number;
  due_day: number;
  start_date: string;
  end_date: string | null;
  notes: string | null;
};

export type Invoice = {
  id: string;
  venue_id: string;
  venue_name?: string;
  period: string;
  amount_cents: number;
  due_date: string;
  status: "open" | "paid" | "void";
  paid_at: string | null;
  paid_method: string | null;
  notes: string | null;
  overdue: boolean;
};

export type CourtRow = {
  id: string;
  name: string;
  public_key: string;
  created_at: string;
  clips_7d: number;
  clips_live: number;
};

export type VenueDetail = {
  venue: Omit<VenueRow, "courts" | "devices" | "devices_online" | "clips_7d" | "views_7d" | "monthly_cents" | "overdue_count" | "equipment">;
  courts: CourtRow[];
  devices: DeviceRow[];
  equipment: EquipmentRow[];
  contract: Contract | null;
  invoices: Invoice[];
  totals30: Record<string, number>;
  series: DayPoint[];
  accounts: VenueAccount[];
};

export type VenueAccount = {
  id: string;
  email: string;
  created_at: string;
  disabled_at: string | null;
};

export type AdminClip = {
  id: string;
  status: string;
  bytes: number | null;
  expires_at: string;
  court_name: string;
  court_key: string;
  venue_name: string;
  time_local: string;
  views: number;
  downloads: number;
  thumb_url: string | null;
  play_url: string;
};

/* ----------------------------------------------------------- formatadores */

export { ago, brl, dateBr, num, periodLabel, todayBrt } from "../shared/format";

/** "1.234,56" / "1234.5" → centavos; null se não for número. */
export function parseBrl(s: string): number | null {
  const t = s.trim().replace(/^R\$\s*/, "");
  if (!t) return null;
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

export const centsInput = (c: number | null | undefined) =>
  c === null || c === undefined ? "" : (c / 100).toFixed(2).replace(".", ",");

export const VENUE_STATUS_LABEL: Record<VenueStatus, string> = {
  onboarding: "Implantação",
  active: "Ativa",
  paused: "Pausada",
  churned: "Cancelada",
};

export const EQUIPMENT_KIND_LABEL: Record<EquipmentKind, string> = {
  camera: "Câmera",
  pi: "Raspberry Pi",
  switch: "Switch PoE",
  esp32: "ESP32",
  button: "Botoeira",
  adapter: "Adaptador",
  other: "Outro",
};

export const EQUIPMENT_STATUS_LABEL: Record<EquipmentStatus, string> = {
  stock: "Estoque",
  installed: "Instalado",
  maintenance: "Manutenção",
  lost: "Perdido",
  retired: "Baixado",
};

export const ERROR_LABEL: Record<string, string> = {
  invalid_credentials: "Email ou senha inválidos",
  invalid_email: "Email inválido",
  email_taken: "Esse email já está em uso",
  account_not_found: "Conta não encontrada",
  name_required: "Nome obrigatório",
  public_key_taken: "Esse código de quadra já existe",
  invalid_public_key: "Código inválido (3–32: a-z, 0-9, -)",
  serial_taken: "Esse número de série já está cadastrado",
  court_not_in_venue: "A quadra não é dessa arena",
  device_not_in_venue: "O dispositivo não é dessa arena",
  invalid_due_day: "Dia de vencimento deve ser entre 1 e 28",
  invalid_monthly_cents: "Valor inválido",
  invalid_start_date: "Data de início inválida",
  invoice_not_open: "Fatura não está em aberto",
  confirm_name_mismatch: "Digite o nome da arena exatamente como aparece",
  venue_not_found: "Arena não encontrada",
  invalid_ip: "IP inválido",
  invalid_path: "Caminho RTSP inválido (começa com /)",
  invalid_port: "Porta inválida",
  invalid_court: "Quadra inválida",
  invalid_password: "Senha WPA tem de 8 a 63 caracteres",
  invalid_args: "Pedido inválido",
  court_in_use: "Uma Pi ainda tem câmera nesta quadra",
  unsupported_brand: "Marca não suportada pra configurar pelo painel (só Hikvision/HiLook e Intelbras/Dahua)",
};

export const errorText = (err: unknown) =>
  err instanceof ApiError ? (ERROR_LABEL[err.code] ?? err.code) : "Erro inesperado";
