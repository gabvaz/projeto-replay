/** Paths públicos e de produto — use estes helpers em vez de strings soltas. */

const e = encodeURIComponent;

export const paths = {
  home: "/",
  /** Todas as arenas. */
  arenas: "/arenas",
  /** Arena: quadras + últimos replays. */
  arena: (venueKey: string) => `/arenas/${e(venueKey)}`,
  /** Todas as quadras de todas as arenas. */
  courts: "/quadras",
  /** Replays de uma quadra. */
  court: (venueKey: string, courtKey: string) => `/arenas/${e(venueKey)}/${e(courtKey)}`,
  courtQr: (venueKey: string, courtKey: string) => `/arenas/${e(venueKey)}/${e(courtKey)}/qr`,
  /** Atalho só com o código da quadra (QR antigo, campo da home): redireciona pra URL completa. */
  courtShort: (courtKey: string) => `/quadra/${e(courtKey)}`,
  replay: (id: string) => `/replay/${e(id)}`,
  painel: "/painel",
  painelEntrar: "/painel/entrar",
  arena_portal: "/arena",
  arenaEntrar: "/arena/entrar",
} as const;

/** Quadra com arena conhecida → URL completa; senão o atalho (o servidor redireciona). */
export const courtHref = (venueKey: string | null | undefined, courtKey: string) =>
  venueKey ? paths.court(venueKey, courtKey) : paths.courtShort(courtKey);
