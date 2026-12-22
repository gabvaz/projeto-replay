import { Play } from "lucide-react";
import { Link, useViewTransitionState } from "react-router";
import { isFresh, isWide, nowMinutesBrt, type ClipSummary } from "../api";
import { ClipThumb } from "./ClipCard";
import { IosSaveHint, SaveButton, SendButton } from "./ClipActions";

/** "agora" / "há 4 min" / "há 1 h" a partir do HH:MM de hoje (Brasília). */
function agoToday(timeLocal: string): string {
  const [h, m] = timeLocal.split(":").map(Number);
  const min = nowMinutesBrt() - (h * 60 + m);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  return `há ${Math.floor(min / 60)} h`;
}

/**
 * O replay mais recente da quadra, com Enviar e Salvar ali mesmo: é o que quase todo mundo veio buscar
 * (o lance que acabou de acontecer), então resolve sem abrir outra tela. Tocar na imagem abre o replay.
 */
export function LatestClip({ clip, title }: { clip: ClipSummary; title: string }) {
  const to = `/replay/${clip.id}`;
  const transitioning = useViewTransitionState(to);
  const fresh = isFresh(clip.time_local, true);
  const wide = isWide(clip);

  const thumb = (
    <Link
      to={to}
      state={{ thumb: clip.thumb_url, aspect: clip.aspect, inApp: true }}
      viewTransition
      aria-label={`Assistir o replay das ${clip.time_local}`}
      className={`group relative block shrink-0 overflow-hidden bg-surface-2 ${wide ? "aspect-video w-full" : "aspect-[9/16] w-[38%] self-stretch sm:w-48"}`}
    >
      <ClipThumb clip={clip} transitioning={transitioning} frame={wide ? "wide" : "tall"} />
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-white/90 text-ink shadow-[0_10px_30px_-8px_rgb(0_0_0/0.6)] transition group-active:scale-95">
          <Play className="size-5 translate-x-px fill-current" />
        </span>
      </span>
      {fresh && (
        <span className="font-mono absolute top-2 left-2 rounded-full bg-rec px-2 py-0.5 text-[10px] font-medium tracking-wider text-white">NOVO</span>
      )}
    </Link>
  );

  const info = (
    <div>
      <p className="font-mono text-[11px] font-medium tracking-wider text-zinc-400">MAIS RECENTE · {agoToday(clip.time_local).toUpperCase()}</p>
      <p className="font-mono mt-1 text-5xl leading-none tabular-nums">{clip.time_local}</p>
    </div>
  );

  const actions = (
    <div className="flex flex-col gap-2">
      <div className={`flex gap-2 ${wide ? "" : "flex-col"}`}>
        <SendButton clip={clip} title={title} />
        <SaveButton clip={clip} title={title} />
      </div>
      <IosSaveHint />
    </div>
  );

  return (
    <section aria-label="Replay mais recente" className="animate-rise-in overflow-hidden rounded-3xl border border-line bg-surface">
      {wide ? (
        <>
          {thumb}
          <div className="flex flex-col gap-3 p-4">
            {info}
            {actions}
          </div>
        </>
      ) : (
        <div className="flex">
          {thumb}
          <div className="flex min-w-0 flex-1 flex-col justify-between gap-3 p-4">
            {info}
            {actions}
          </div>
        </div>
      )}
    </section>
  );
}
