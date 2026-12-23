import { useMemo } from "react";
import type { ClipDetail, ClipSummary } from "./api";
import { deviceStore } from "./store";

/*
 * "Meus lances": os replays que a pessoa assistiu, enviou ou salvou neste aparelho, sem cadastro. Guarda o
 * que a tela mostra (não pede nada ao servidor); replay que expirou sai da lista sozinho.
 */

export type MyClip = ClipSummary & {
  date_local: string;
  court_key: string;
  court_name: string;
  venue_name: string;
  venue_key: string | null;
  /** Enviou ou salvou (e não só assistiu). */
  kept: boolean;
};

const MAX = 300;
const text = (v: unknown): v is string => typeof v === "string";
const alive = (c: MyClip) => Date.parse(`${c.expires_at.replace(" ", "T")}Z`) > Date.now();

const store = deviceStore<MyClip[]>("loop-meus-lances", (saved) =>
  (Array.isArray(saved) ? (saved as MyClip[]) : []).filter((c) => c && text(c.id) && text(c.expires_at) && text(c.date_local) && text(c.time_local) && text(c.court_name)),
);

/** De qual quadra e dia é o replay: o que a lista do dia não traz em cada item. */
export type ClipPlace = Pick<ClipDetail, "date_local" | "court_key" | "court_name" | "venue_name" | "venue_key">;

export function remember(clip: ClipSummary, place: ClipPlace, kept = false): void {
  const list = store.get().filter(alive);
  const before = list.find((c) => c.id === clip.id);
  const { id, bytes, expires_at, time_local, hour, thumb_url, play_url, download_url, aspect } = clip;
  const { date_local, court_key, court_name, venue_name, venue_key = null } = place;
  const entry: MyClip = {
    ...{ id, bytes, expires_at, time_local, hour, thumb_url, play_url, download_url, aspect },
    ...{ date_local, court_key, court_name, venue_name, venue_key },
    kept: kept || Boolean(before?.kept),
  };
  store.set([entry, ...list.filter((c) => c.id !== clip.id)].slice(0, MAX));
}

/** O replay saiu do ar antes da hora (apagado no painel). */
export function forget(id: string): void {
  if (store.get().some((c) => c.id === id)) store.set(store.get().filter((c) => c.id !== id));
}

export const forgetAll = () => store.set([]);

/** Os que ainda estão no ar, do lance mais novo pro mais antigo. */
export function useMyClips(): MyClip[] {
  const saved = store.use();
  return useMemo(() => saved.filter(alive).sort((a, b) => (`${a.date_local} ${a.time_local}` < `${b.date_local} ${b.time_local}` ? 1 : -1)), [saved]);
}
