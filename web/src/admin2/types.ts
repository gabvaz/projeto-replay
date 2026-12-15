import type { VenueDetail } from "../admin/api";

/** Câmera de uma Pi da arena, por quadra (GET /admin/venues/:id → cameras). */
export type VenueCamera = {
  court_key: string;
  device_id: string;
  device_name: string;
  /** Só o IP/host; o RTSP completo fica na Pi. */
  host: string | null;
  rotation: number | null;
  /** A Pi está gravando esta quadra agora (heartbeat). */
  live: boolean;
  /** Última leitura do cameras.json (null = só pelo heartbeat). */
  read_at: string | null;
};

export type VenueDetail2 = VenueDetail & {
  cameras?: VenueCamera[];
  /** Endereços antigos da arena que redirecionam pro atual. */
  key_history?: { key: string; created_at: string }[];
};

/** Mesmo slug do servidor (`slugify` em src/admin.ts): "Arena São João!" → "arena-sao-joao". */
export function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
}

export const VENUE_KEY_RE = /^[a-z0-9-]{3,32}$/;
