export type PublicSponsor = { name: string; image_url: string | null };

/**
 * Patrocinadores da arena no site (também ficam gravados no vídeo, na posição definida no painel).
 * "inline": faixa fina de "Oferecimento" perto do topo (quadra); "block": seção com logos maiores (arena, replay).
 */
export function SponsorStrip({ sponsors, variant = "block", title = "Patrocínio" }: { sponsors?: PublicSponsor[] | null; variant?: "inline" | "block"; title?: string }) {
  const list = (sponsors ?? []).filter((s) => s.image_url);
  if (!list.length) return null;
  if (variant === "inline") {
    return (
      <section aria-label="Patrocinadores" className="flex items-center gap-3 overflow-hidden rounded-2xl border border-line bg-surface px-3 py-2">
        <p className="font-mono shrink-0 text-[10px] font-medium tracking-wider text-zinc-500 uppercase">Oferecimento</p>
        <ul className="no-scrollbar flex min-w-0 flex-1 items-center gap-4 overflow-x-auto">
          {list.map((s) => (
            <li key={s.image_url} className="flex h-8 shrink-0 items-center">
              <img src={s.image_url!} alt={s.name} title={s.name} loading="lazy" className="max-h-8 max-w-24 object-contain" />
            </li>
          ))}
        </ul>
      </section>
    );
  }
  return (
    <section aria-label="Patrocinadores" className="flex flex-col items-center gap-2">
      <p className="font-mono text-[10px] font-medium tracking-wider text-zinc-500 uppercase">{title}</p>
      <ul className="flex flex-wrap items-center justify-center gap-x-5 gap-y-3">
        {list.map((s) => (
          <li key={s.image_url} className="flex h-12 items-center">
            <img src={s.image_url!} alt={s.name} title={s.name} loading="lazy" className="max-h-12 max-w-32 object-contain" />
          </li>
        ))}
      </ul>
    </section>
  );
}
