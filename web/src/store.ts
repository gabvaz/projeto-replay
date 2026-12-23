import { useSyncExternalStore } from "react";

/**
 * Lista ou escolha guardada só neste aparelho (localStorage) que as telas acompanham na hora, inclusive em
 * outra aba. Sem armazenamento (modo privado), só não guarda.
 */
export function deviceStore<T>(key: string, parse: (saved: unknown) => T) {
  let cache: { raw: string | null; value: T } | null = null;
  const watchers = new Set<() => void>();

  const get = (): T => {
    let raw: string | null = null;
    let saved: unknown = null;
    try {
      raw = localStorage.getItem(key);
      if (cache?.raw !== raw) saved = JSON.parse(raw ?? "null");
    } catch {
      /* sem armazenamento ou valor estranho */
    }
    if (!cache || cache.raw !== raw) cache = { raw, value: parse(saved) };
    return cache.value;
  };
  const set = (value: T) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      return;
    }
    for (const w of watchers) w();
  };
  const subscribe = (w: () => void) => {
    const onStorage = (e: StorageEvent) => (e.key === key || e.key === null) && w();
    watchers.add(w);
    window.addEventListener("storage", onStorage);
    return () => {
      watchers.delete(w);
      window.removeEventListener("storage", onStorage);
    };
  };
  return { get, set, use: () => useSyncExternalStore(subscribe, get) };
}
