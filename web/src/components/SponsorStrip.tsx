export type PublicSponsor = { name: string; image_url: string | null };

/** Patrocinadores da arena no site (também ficam gravados no vídeo, na posição definida no painel). */
export function SponsorStrip({ sponsors }: { sponsors?: PublicSponsor[] | null }) {
  const list = (sponsors ?? []).filter((s) => s.image_url);
  if (!list.length) return null;
  return (
    <section aria-label="Patrocinadores" className="flex flex-col items-center gap-2">
      <p className="font-mono text-[10px] font-medium tracking-wider text-zinc-500 uppercase">Patrocínio</p>
      <ul className="flex flex-wrap items-center justify-center gap-x-5 gap-y-3">
        {list.map((s) => (
          <li key={s.image_url} className="flex h-10 items-center">
            <img src={s.image_url!} alt={s.name} title={s.name} loading="lazy" className="max-h-10 max-w-28 object-contain" />
          </li>
        ))}
      </ul>
    </section>
  );
}
