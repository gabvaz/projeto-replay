import { ExternalLink } from "lucide-react";

/** Id do vídeo a partir do link da live (youtube.com/live/ID, youtu.be/ID, watch?v=ID). Link do canal (@canal/live) não tem id. */
export function youtubeId(url: string): string | null {
  try {
    const u = new URL(url);
    const id =
      u.hostname === "youtu.be"
        ? u.pathname.slice(1)
        : u.pathname.startsWith("/live/") || u.pathname.startsWith("/embed/") || u.pathname.startsWith("/shorts/")
          ? u.pathname.split("/")[2]
          : u.searchParams.get("v");
    return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * Live no YouTube na página: o player embutido (mudo e tocando, como o YouTube deixa) quando o link tem o id
 * do vídeo; com o link do canal (sem id) fica só o botão pra abrir no YouTube.
 */
export function LiveEmbed({ url, title }: { url: string; title: string }) {
  const id = youtubeId(url);
  return (
    <section aria-label="Ao vivo" className="animate-rise-in overflow-hidden rounded-2xl border border-rec/40 bg-surface">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5">
        <span className="flex min-w-0 items-center gap-2">
          <span className="animate-pulse-dot size-2.5 shrink-0 rounded-full bg-rec" />
          <span className="font-mono truncate text-[11px] font-medium tracking-wider text-rec">AO VIVO · {title.toUpperCase()}</span>
        </span>
        <a href={url} target="_blank" rel="noreferrer" className="flex shrink-0 items-center gap-1 text-xs font-semibold text-zinc-300 hover:text-white">
          Abrir no YouTube <ExternalLink className="size-3.5" />
        </a>
      </div>
      {id && (
        <div className="relative aspect-video bg-black">
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=1&playsinline=1&rel=0`}
            title={`Ao vivo — ${title}`}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            loading="lazy"
            className="absolute inset-0 size-full"
          />
        </div>
      )}
    </section>
  );
}
