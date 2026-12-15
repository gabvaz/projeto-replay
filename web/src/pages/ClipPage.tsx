import { SponsorStrip } from "../components/SponsorStrip";
import { useQuery } from "@tanstack/react-query";
import { CalendarClock, Film, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import {
  expiryLabel,
  fetchClip,
  fetchClips,
  NotFoundError,
  sendEvent,
  shiftDate,
  shortDate,
  todayBrt,
  type ClipAspect,
  type ClipDetail,
} from "../api";
import { AppHeader } from "../components/AppHeader";
import { RecDot } from "../components/Logo";
import { ClipCard } from "../components/ClipCard";
import { IosSaveHint, SaveButton, SendButton } from "../components/ClipActions";
import { courtHref, paths } from "../routes";
import { BrandLogo, BrandScope } from "../shared/brand";

/** "hoje" / "ontem" / "13/12". */
function dayWord(date: string): string {
  const today = todayBrt();
  if (date === today) return "hoje";
  if (date === shiftDate(today, -1)) return "ontem";
  return shortDate(date);
}

type NavState = { thumb?: string | null; aspect?: ClipAspect } | null;

function Player({ clip, placeholder, aspect }: { clip?: ClipDetail; placeholder?: string | null; aspect?: ClipAspect }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewed = useRef(false);
  const [started, setStarted] = useState(false);
  const poster = clip?.thumb_url ?? placeholder ?? undefined;
  // em pé (9:16, o padrão) cabe na altura da tela; deitado (16:9) ocupa a largura
  const wide = (clip?.aspect ?? aspect) === "16:9";

  return (
    <div
      style={{ viewTransitionName: "clip-media" }}
      className={`relative mx-auto w-full overflow-hidden rounded-3xl bg-black shadow-[0_30px_80px_-30px_rgb(0_0_0/0.7)] ring-1 ring-line ${
        // cabe entre o título (quadra/hora) e a barra de botões, sem ficar atrás dela
        wide
          ? "aspect-video max-h-[calc(100svh-16rem)] max-w-[calc((100svh-16rem)*16/9)]"
          : "aspect-[9/16] max-h-[calc(100svh-16rem)] max-w-[calc((100svh-16rem)*9/16)]"
      }`}
    >
      {clip ? (
        <video
          ref={videoRef}
          src={clip.play_url}
          poster={poster}
          controls={started}
          playsInline
          preload="metadata"
          className="h-full w-full object-contain"
          onPlay={() => {
            setStarted(true);
            if (viewed.current) return;
            viewed.current = true;
            sendEvent(clip.id, "view");
          }}
        />
      ) : poster ? (
        <img src={poster} alt="" className="h-full w-full object-cover" />
      ) : (
        <div className="skeleton h-full w-full" />
      )}

      {!started && (
        <button
          type="button"
          disabled={!clip}
          onClick={() => void videoRef.current?.play()}
          aria-label="Assistir replay"
          className="group absolute inset-0 flex items-center justify-center bg-gradient-to-t from-black/60 via-transparent to-black/20"
        >
          <span className="flex size-20 items-center justify-center rounded-full bg-white text-ink shadow-[0_0_0_10px_rgb(255_255_255/0.12),0_20px_50px_-10px_rgb(0_0_0/0.6)] transition group-hover:scale-105 group-active:scale-95 group-disabled:opacity-60">
            <Play className="size-8 translate-x-0.5 fill-current" />
          </span>
        </button>
      )}
    </div>
  );
}

function MoreFromCourt({ clip }: { clip: ClipDetail }) {
  const more = useQuery({
    queryKey: ["clips", clip.court_key, clip.date_local],
    queryFn: () => fetchClips(clip.court_key, clip.date_local),
  });
  const others = (more.data?.clips ?? []).filter((c) => c.id !== clip.id);
  if (others.length === 0) return null;
  const isToday = clip.date_local === todayBrt();

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-end justify-between">
        <h2 className="font-display text-3xl leading-none">Mais da quadra.</h2>
        <Link
          to={`${courtHref(clip.venue_key, clip.court_key)}${isToday ? "" : `?d=${clip.date_local}`}`}
          viewTransition
          className="text-sm font-semibold text-white hover:underline"
        >
          Ver todos
        </Link>
      </div>
      <div className="no-scrollbar -mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-1">
        {others.slice(0, 12).map((c, i) => (
          <ClipCard
            key={c.id}
            clip={c}
            isToday={isToday}
            delay={i * 40}
            morph={false}
            className="w-28 shrink-0 snap-start sm:w-32"
          />
        ))}
      </div>
    </section>
  );
}

function ClipView({ id }: { id: string }) {
  const nav = useLocation().state as NavState;
  const clip = useQuery({ queryKey: ["clip", id], queryFn: () => fetchClip(id) });

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  if (clip.error instanceof NotFoundError) {
    return (
      <>
        <AppHeader />
        <main className="animate-rise-in mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-20 text-center">
          <div className="flex size-20 items-center justify-center rounded-full bg-surface ring-1 ring-line">
            <Film className="size-9 text-zinc-600" />
          </div>
          <h1 className="font-display text-4xl leading-none">
            Esse replay expirou
            <RecDot />
          </h1>
          <p className="text-zinc-400">
            Os vídeos ficam disponíveis por 7 dias. Na próxima, baixe ou compartilhe logo depois do
            jogo.
          </p>
          <Link to="/" className="mt-2 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-ink">
            Ir para o início
          </Link>
        </main>
      </>
    );
  }

  const c = clip.data;

  return (
    <BrandScope color={c?.brand?.color}>
      <AppHeader backTo={c ? courtHref(c.venue_key, c.court_key) : undefined} backLabel={c?.court_name} />
      <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 pt-1 pb-[calc(6.5rem+env(safe-area-inset-bottom))]">
        {/* qual replay é este: quadra e hora antes do vídeo (embaixo, a barra de botões cobria) */}
        <div className="animate-rise-in flex items-end justify-between gap-3">
          {c ? (
            <>
              <div className="min-w-0">
                <p className="font-mono flex items-center gap-1.5 truncate text-[11px] font-medium tracking-wider text-zinc-400">
                  <BrandLogo brand={c.brand} className="size-5 rounded-md" />
                  {c.venue_key ? (
                    <Link to={paths.arena(c.venue_key)} viewTransition className="truncate hover:text-white">
                      {c.venue_name}
                    </Link>
                  ) : (
                    c.venue_name
                  )}
                </p>
                <h1 className="font-display mt-0.5 truncate text-3xl leading-none">
                  <Link to={courtHref(c.venue_key, c.court_key)} viewTransition className="hover:text-zinc-300">
                    {c.court_name}
                  </Link>
                  <RecDot />
                </h1>
              </div>
              <p className="font-mono shrink-0 text-right leading-none">
                <span className="block text-3xl tabular-nums">{c.time_local}</span>
                <span className="mt-1 block text-[11px] tracking-wider text-zinc-400 uppercase">{dayWord(c.date_local)}</span>
              </p>
            </>
          ) : (
            <div className="skeleton h-9 w-56 rounded-md" />
          )}
        </div>

        <Player clip={c} placeholder={nav?.thumb} aspect={nav?.aspect} />

        {c && (
          <div className="flex flex-col items-center gap-1 text-center">
            <p className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
              <CalendarClock className="size-3.5" />
              {expiryLabel(c.expires_at)}: baixe ou envie antes
            </p>
            <IosSaveHint />
          </div>
        )}

        {c && <SponsorStrip sponsors={c.sponsors} />}

        {c && <MoreFromCourt clip={c} />}
      </main>

      {c && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-ink/85 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl">
          <div className="mx-auto flex max-w-3xl gap-3 px-4 py-3">
            <SendButton clip={c} title={`loop · ${c.venue_name} · ${c.court_name}`} size="lg" />
            <SaveButton clip={c} title={`loop · ${c.venue_name} · ${c.court_name}`} size="lg" />
          </div>
        </div>
      )}
    </BrandScope>
  );
}

export function ClipPage() {
  const { id = "" } = useParams();
  return <ClipView key={id} id={id} />;
}
