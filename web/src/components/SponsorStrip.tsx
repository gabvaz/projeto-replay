export type PublicSponsor = { name: string; image_url: string | null };

/**
 * Patrocinadores da arena no site (também ficam gravados no vídeo, na posição definida no painel).
 * "inline": faixa de "Oferecimento" no meio da lista; "block": seção com logos maiores.
 */
export function SponsorStrip({ sponsors, variant = "block", title = "Patrocínio" }: { sponsors?: PublicSponsor[] | null; variant?: "inline" | "block"; title?: string }) {
  const list = (sponsors ?? []).filter((s) => s.image_url);
  if (!list.length) return null;
  if (variant === "inline") {
    return (
      <section aria-label="Patrocinadores" className="flex items-center gap-4 overflow-hidden rounded-2xl bg-surface px-4 py-3">
        <p className="shrink-0 text-[13px] font-semibold text-zinc-400">Oferecimento</p>
        <ul className="no-scrollbar flex min-w-0 flex-1 items-center gap-4 overflow-x-auto">
          {list.map((s) => (
            <li key={s.image_url} className="flex h-10 shrink-0 items-center">
              <img src={s.image_url!} alt={s.name} title={s.name} loading="lazy" className="max-h-10 max-w-28 rounded-md object-contain" />
            </li>
          ))}
        </ul>
      </section>
    );
  }
  return (
    <section aria-label="Patrocinadores" className="flex flex-col items-center gap-2">
      <p className="text-[13px] font-semibold text-zinc-400">{title}</p>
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
