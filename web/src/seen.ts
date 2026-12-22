/** Replays já assistidos neste aparelho: na lista, o "visto" ajuda quem está procurando entre lances parecidos. */
const KEY = "loop-vistos";
const MAX = 300;

function read(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return []; // modo privado ou valor estranho
  }
}

export const seenClips = () => new Set(read());

export function markSeen(id: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([id, ...read().filter((x) => x !== id)].slice(0, MAX)));
  } catch {
    /* sem armazenamento: só não marca */
  }
}
