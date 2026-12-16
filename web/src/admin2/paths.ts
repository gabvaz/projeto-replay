/** Rotas do painel (`/painel`; até 16/12/2026 era a prévia em `/painel-novo`). Sempre use estes helpers, nunca string solta. */
export const BASE = "/painel";
/** Painel anterior, mantido por um tempo pra comparar. */
export const OLD_BASE = "/painel-antigo";

const withQuery = (path: string, q: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]).toString();
  return s ? `${path}?${s}` : path;
};

export const P = {
  home: BASE,
  login: `${BASE}/entrar`,
  devices: (filter?: string) => withQuery(`${BASE}/dispositivos`, { f: filter }),
  device: (id: string, aba?: string) => withQuery(`${BASE}/dispositivos/${id}`, { aba }),
  venues: (status?: string) => withQuery(`${BASE}/arenas`, { status }),
  venue: (id: string, aba?: string) => withQuery(`${BASE}/arenas/${id}`, { aba }),
  finance: (filter?: string) => withQuery(`${BASE}/financeiro`, { f: filter }),
  equipment: (status?: string) => withQuery(`${BASE}/equipamentos`, { status }),
  account: `${BASE}/conta`,
};

/** Mesma tela no painel antigo (pra comparar as duas versões). */
export function oldPanelPath(pathname: string, search: string): string {
  const rest = pathname.slice(BASE.length) || "/";
  const q = new URLSearchParams(search);
  const venue = rest.match(/^\/arenas\/([^/]+)/);
  if (venue) {
    const aba = q.get("aba");
    const map: Record<string, string> = { dispositivos: "dispositivos", quadras: "quadras", clips: "clips", financeiro: "financeiro", equipamentos: "equipamentos" };
    return `${OLD_BASE}/arenas/${venue[1]}${aba && map[aba] ? `?aba=${map[aba]}` : ""}`;
  }
  if (rest.startsWith("/dispositivos")) return `${OLD_BASE}/dispositivos`;
  if (rest.startsWith("/arenas")) return `${OLD_BASE}/arenas`;
  if (rest.startsWith("/financeiro")) return `${OLD_BASE}/financeiro`;
  if (rest.startsWith("/equipamentos")) return `${OLD_BASE}/equipamentos`;
  return OLD_BASE;
}
