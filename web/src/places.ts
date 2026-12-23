import { deviceStore } from "./store";

/** Arenas favoritas e a última visitada, só neste aparelho: é o atalho "Arena" da barra e a ordem das listas. */
export type Places = { favs: string[]; last: string | null };

const store = deviceStore<Places>("loop-arenas", (saved) => {
  const s = (saved ?? {}) as Partial<Places>;
  return {
    favs: Array.isArray(s.favs) ? s.favs.filter((k) => typeof k === "string") : [],
    last: typeof s.last === "string" ? s.last : null,
  };
});

export const usePlaces = store.use;

/** Abriu a página da arena. `from`: o endereço que trouxe até ela, se mudou no painel. */
export function visited(key: string, from: string): void {
  const p = store.get();
  const favs = from === key ? p.favs : [...new Set(p.favs.map((k) => (k === from ? key : k)))];
  if (p.last !== key || favs !== p.favs) store.set({ favs, last: key });
}

/** true = virou favorita. */
export function toggleFav(key: string): boolean {
  const p = store.get();
  const on = !p.favs.includes(key);
  store.set({ ...p, favs: on ? [key, ...p.favs] : p.favs.filter((k) => k !== key) });
  return on;
}

/** Pra onde o atalho leva: a favorita (se tem mais de uma, a visitada por último) ou a última visitada. */
export const homeArena = ({ favs, last }: Places): string | null => (last && favs.includes(last) ? last : (favs[0] ?? last));

/** Favoritas na frente; o resto na ordem que veio. */
export const favsFirst = <T extends { key: string }>(list: T[], { favs }: Places): T[] =>
  [...list].sort((a, b) => Number(favs.includes(b.key)) - Number(favs.includes(a.key)));
