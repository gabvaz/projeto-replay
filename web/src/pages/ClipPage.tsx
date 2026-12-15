import { useQuery } from "@tanstack/react-query";
import { CalendarClock, ChevronDown, ChevronLeft, ChevronUp, Film, Play, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  type ClipSummary,
} from "../api";
import { AppHeader } from "../components/AppHeader";
import { IosSaveHint, SaveButton, SendButton } from "../components/ClipActions";
import { RecDot } from "../components/Logo";
import { courtHref } from "../routes";
import { BrandScope } from "../shared/brand";

/*
 * /replay/:id — visualizador em tela cheia. Os replays do mesmo dia da quadra ficam numa pilha vertical
 * (mais novo em cima, igual à galeria): arrastar pra cima/baixo troca de lance, como nos stories.
 * O lance da vez toca sozinho (sem som: é o que o celular deixa tocar sem toque; botão de som quando o
 * vídeo tem áudio), toque pausa. O endereço acompanha o lance (replaceState), então compartilhar o link
 * e recarregar continuam caindo no mesmo replay. Só o lance da vez e os vizinhos carregam vídeo.
 */

type NavState = { thumb?: string | null; aspect?: ClipAspect } | null;

/** "hoje" / "ontem" / "13/12". */
function dayWord(date: string): string {
  const today = todayBrt();
  if (date === today) return "hoje";
  if (date === shiftDate(today, -1)) return "ontem";
  return shortDate(date);
}

const asSummary = (c: ClipDetail): ClipSummary => ({
  id: c.id,
  bytes: c.bytes,
  expires_at: c.expires_at,
  time_local: c.time_local,
  hour: Number(c.time_local.slice(0, 2)),
  thumb_url: c.thumb_url,
  play_url: c.play_url,
  download_url: c.download_url,
  aspect: c.aspect,
});

/** O vídeo tem faixa de áudio? (Safari: audioTracks; Chrome: bytes de áudio decodificados; Firefox: mozHasAudio.) */
function videoHasAudio(el: HTMLVideoElement): boolean {
  const v = el as HTMLVideoElement & { audioTracks?: { length: number }; mozHasAudio?: boolean; webkitAudioDecodedByteCount?: number };
  return Boolean((v.audioTracks && v.audioTracks.length > 0) || v.mozHasAudio || (v.webkitAudioDecodedByteCount ?? 0) > 0);
}

type SlideProps = {
  clip: ClipSummary;
  active: boolean;
  /** Vizinho do lance da vez: já carrega o vídeo pra troca ser na hora. */
  near: boolean;
  muted: boolean;
  morph: boolean;
  onAudio: (id: string, has: boolean) => void;
  onWatched: (id: string) => void;
  onUnmuteBlocked: () => void;
};

function Slide({ clip, active, near, muted, morph, onAudio, onWatched, onUnmuteBlocked }: SlideProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);

  // entrou: toca do começo; saiu: para e volta pro começo
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (!active) {
      el.pause();
      el.currentTime = 0;
      setProgress(0);
      return;
    }
    el.muted = muted;
    el.play()
      .then(() => setPaused(false))
      .catch(() => {
        if (!el.muted) {
          // o navegador não deixou tocar com som sem um toque: toca mudo
          el.muted = true;
          onUnmuteBlocked();
          el.play().then(() => setPaused(false)).catch(() => setPaused(true));
        } else setPaused(true);
      });
  }, [active, near]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (video.current && active) video.current.muted = muted;
  }, [muted, active]);

  function toggle() {
    const el = video.current;
    if (!el) return;
    if (el.paused) void el.play().then(() => setPaused(false)).catch(() => setPaused(true));
    else {
      el.pause();
      setPaused(true);
    }
  }

  const wide = clip.aspect === "16:9";
  return (
    <article
      data-clip={clip.id}
      aria-label={`Replay das ${clip.time_local}`}
      // o vídeo fica entre o topo (quadra/hora) e a barra de botões: nada cobre os logos gravados nele
      className="relative flex h-full w-full shrink-0 snap-start snap-always items-center justify-center overflow-hidden bg-black px-2 pt-[calc(4.5rem+env(safe-area-inset-top))] pb-[calc(8rem+env(safe-area-inset-bottom))]"
      onClick={toggle}
    >
      <div
        style={morph ? { viewTransitionName: "clip-media" } : undefined}
        className={`relative max-h-full max-w-full overflow-hidden rounded-2xl ${wide ? "aspect-video w-full" : "aspect-[9/16] h-full"}`}
      >
        {near ? (
          <video
            ref={video}
            src={clip.play_url}
            poster={clip.thumb_url ?? undefined}
            muted
            loop
            playsInline
            preload={active ? "auto" : "metadata"}
            className="size-full object-contain"
            onLoadedData={(e) => active && onAudio(clip.id, videoHasAudio(e.currentTarget))}
            onTimeUpdate={(e) => {
              const el = e.currentTarget;
              if (el.duration) setProgress(el.currentTime / el.duration);
              if (active && el.currentTime > 2) onWatched(clip.id);
              if (active && el.currentTime > 0.5) onAudio(clip.id, videoHasAudio(el));
            }}
          />
        ) : clip.thumb_url ? (
          <img src={clip.thumb_url} alt="" loading="lazy" className="size-full object-contain" />
        ) : null}
      </div>

      {active && paused && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex size-20 items-center justify-center rounded-full bg-white/90 text-ink shadow-[0_20px_50px_-10px_rgb(0_0_0/0.6)]">
            <Play className="size-8 translate-x-0.5 fill-current" />
          </span>
        </span>
      )}

      {/* progresso do lance, logo acima da barra de botões */}
      <span className="pointer-events-none absolute inset-x-4 bottom-[calc(7.4rem+env(safe-area-inset-bottom))] h-0.5 rounded-full bg-white/15">
        <span className="block h-full bg-white" style={{ width: `${Math.round(progress * 1000) / 10}%` }} />
      </span>
    </article>
  );
}

function Expired() {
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
        <p className="text-zinc-400">Os vídeos ficam disponíveis por 7 dias. Na próxima, baixe ou compartilhe logo depois do jogo.</p>
        <Link to="/" className="mt-2 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-ink">
          Ir para o início
        </Link>
      </main>
    </>
  );
}

function ReplayViewer({ initialId }: { initialId: string }) {
  const nav = useLocation().state as NavState;
  const detail = useQuery({ queryKey: ["clip", initialId], queryFn: () => fetchClip(initialId) });
  const c = detail.data;
  const day = useQuery({
    queryKey: ["clips", c?.court_key, c?.date_local],
    queryFn: () => fetchClips(c!.court_key, c!.date_local),
    enabled: Boolean(c),
    refetchOnWindowFocus: false,
  });

  // pilha do dia (a mesma ordem da galeria); sem ela ainda, só o replay do link
  const list = useMemo<ClipSummary[]>(() => {
    const l = day.data?.clips ?? [];
    if (c && l.some((x) => x.id === c.id)) return l;
    return c ? [asSummary(c)] : [];
  }, [day.data, c]);

  const [activeId, setActiveId] = useState(initialId);
  const [muted, setMuted] = useState(true);
  const [audio, setAudio] = useState<Record<string, boolean>>({});
  const [hint, setHint] = useState(true);
  const watched = useRef(new Set<string>());
  const scroller = useRef<HTMLDivElement>(null);
  const idx = Math.max(0, list.findIndex((x) => x.id === activeId));
  const active = list[idx];

  // a pilha chegou/mudou: deixa na tela o lance da vez, sem animação
  const ids = list.map((x) => x.id).join(",");
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = idx * el.clientHeight;
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps

  // barra de endereço do celular aparece/some: continua no mesmo lance
  useEffect(() => {
    const onResize = () => {
      const el = scroller.current;
      if (el) el.scrollTop = idx * el.clientHeight;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [idx]);

  useEffect(() => {
    const t = setTimeout(() => setHint(false), 3500);
    return () => clearTimeout(t);
  }, []);

  const raf = useRef(0);
  function onScroll() {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const el = scroller.current;
      if (!el || !list.length) return;
      const i = Math.min(list.length - 1, Math.max(0, Math.round(el.scrollTop / el.clientHeight)));
      const id = list[i].id;
      if (id !== activeId) {
        setActiveId(id);
        setHint(false);
        window.history.replaceState(window.history.state, "", `/replay/${id}`);
        if (c) document.title = `loop · ${c.venue_name} · ${c.court_name} · ${shortDate(c.date_local)} ${list[i].time_local}`;
      }
    });
  }

  // setas/teclado: alvo calculado a partir do lance da vez (ou do alvo ainda em andamento), pra
  // dois toques seguidos andarem dois lances mesmo com a rolagem suave no meio do caminho
  const target = useRef<number | null>(null);
  useEffect(() => {
    if (target.current === idx) target.current = null;
  }, [idx]);
  const go = useCallback(
    (delta: number) => {
      const el = scroller.current;
      if (!el || !list.length) return;
      const to = Math.min(list.length - 1, Math.max(0, (target.current ?? idx) + delta));
      target.current = to;
      el.scrollTo({ top: to * el.clientHeight, behavior: "smooth" });
    },
    [idx, list.length],
  );

  // teclado (computador): ↑/↓ troca de lance, espaço pausa
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = e.target instanceof HTMLElement ? e.target.tagName : "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (e.key === " " && ["BUTTON", "A"].includes(tag)) return; // espaço num botão/link faz o clique dele
      if (["ArrowDown", "PageDown", "j"].includes(e.key)) {
        e.preventDefault();
        go(1);
      } else if (["ArrowUp", "PageUp", "k"].includes(e.key)) {
        e.preventDefault();
        go(-1);
      } else if (e.key === " ") {
        e.preventDefault();
        document.querySelector<HTMLElement>(`[data-clip="${activeId}"]`)?.click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeId, go]);

  const onAudio = useCallback((id: string, has: boolean) => {
    setAudio((a) => (a[id] === has || (a[id] && !has) ? a : { ...a, [id]: has }));
  }, []);
  const onWatched = useCallback((id: string) => {
    if (watched.current.has(id)) return;
    watched.current.add(id);
    sendEvent(id, "view");
  }, []);
  const onUnmuteBlocked = useCallback(() => setMuted(true), []);

  if (detail.error instanceof NotFoundError) return <Expired />;

  const title = c ? `loop · ${c.venue_name} · ${c.court_name}` : "loop";
  const back = c ? `${courtHref(c.venue_key, c.court_key)}${c.date_local === todayBrt() ? "" : `?d=${c.date_local}`}` : "/";

  return (
    <BrandScope color={c?.brand?.color}>
      <div className="fixed inset-0 bg-black">
        <div ref={scroller} onScroll={onScroll} className="no-scrollbar h-full snap-y snap-mandatory overflow-y-scroll overscroll-contain">
          {list.length ? (
            list.map((clip, i) => (
              <Slide
                key={clip.id}
                clip={clip}
                active={clip.id === active?.id}
                near={Math.abs(i - idx) <= 1}
                muted={muted}
                morph={clip.id === initialId}
                onAudio={onAudio}
                onWatched={onWatched}
                onUnmuteBlocked={onUnmuteBlocked}
              />
            ))
          ) : (
            // ainda carregando: a foto que veio da galeria, no lugar do vídeo
            <div className="flex h-full items-center justify-center" style={{ viewTransitionName: "clip-media" }}>
              {nav?.thumb ? <img src={nav.thumb} alt="" className="max-h-full max-w-full object-contain" /> : <div className="skeleton size-full" />}
            </div>
          )}
        </div>

        {/* topo: voltar pra quadra, qual lance é, posição na pilha e som */}
        <div className="pointer-events-none absolute inset-x-0 top-0 pt-[env(safe-area-inset-top)]">
          <div className="mx-auto flex max-w-3xl items-start justify-between gap-3 px-3 pt-2 pb-2">
            <Link
              to={back}
              viewTransition
              className="pointer-events-auto flex min-w-0 items-center gap-1 rounded-2xl py-1 pr-3 pl-1 hover:bg-white/10"
              aria-label={c ? `Voltar pra ${c.court_name}` : "Voltar"}
            >
              <ChevronLeft className="size-6 shrink-0" />
              <span className="min-w-0">
                <span className="font-display block truncate text-2xl leading-none">{c?.court_name ?? " "}</span>
                <span className="font-mono mt-0.5 block text-xs tracking-wide text-zinc-300">
                  {active && c ? (
                    <>
                      <span className="text-white tabular-nums">{active.time_local}</span> · {dayWord(c.date_local)}
                    </>
                  ) : (
                    " "
                  )}
                </span>
              </span>
            </Link>
            <div className="pointer-events-auto flex shrink-0 items-center gap-2">
              {active && audio[active.id] && (
                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? "Ligar o som" : "Desligar o som"}
                  className="flex size-10 items-center justify-center rounded-full bg-black/40 backdrop-blur hover:bg-black/60"
                >
                  {muted ? <VolumeX className="size-5" /> : <Volume2 className="size-5" />}
                </button>
              )}
              {list.length > 1 && (
                <span className="font-mono rounded-full bg-black/40 px-2.5 py-1 text-xs tabular-nums backdrop-blur">
                  {idx + 1} de {list.length}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* computador: setas pra trocar de lance */}
        {list.length > 1 && (
          <div className="absolute top-1/2 right-4 hidden -translate-y-1/2 flex-col gap-2 sm:flex">
            <button
              type="button"
              onClick={() => go(-1)}
              disabled={idx === 0}
              aria-label="Lance mais novo"
              className="flex size-11 items-center justify-center rounded-full bg-white/10 backdrop-blur hover:bg-white/20 disabled:opacity-30"
            >
              <ChevronUp className="size-6" />
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              disabled={idx === list.length - 1}
              aria-label="Lance mais antigo"
              className="flex size-11 items-center justify-center rounded-full bg-white/10 backdrop-blur hover:bg-white/20 disabled:opacity-30"
            >
              <ChevronDown className="size-6" />
            </button>
          </div>
        )}

        {hint && list.length > 1 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-[calc(9rem+env(safe-area-inset-bottom))] flex justify-center">
            <span className="animate-rise-in inline-flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs font-semibold backdrop-blur">
              <ChevronUp className="size-4 animate-bounce" /> Arraste pra ver os outros lances do dia
            </span>
          </div>
        )}

        {/* baixo: Enviar e Salvar do lance da vez, sempre à mão */}
        <div className="absolute inset-x-0 bottom-0 bg-black/70 pt-3 pb-[env(safe-area-inset-bottom)] backdrop-blur-md">
          <div className="mx-auto flex max-w-3xl flex-col gap-1.5 px-4 pb-3">
            {active && (
              <div className="flex gap-3" key={active.id}>
                <SendButton clip={active} title={title} size="lg" />
                <SaveButton clip={active} title={title} size="lg" />
              </div>
            )}
            <p className="flex min-h-4 items-center justify-center gap-1.5 text-center text-[11px] text-zinc-400">
              {active && (
                <>
                  <CalendarClock className="size-3.5" />
                  {expiryLabel(active.expires_at)}
                </>
              )}
            </p>
            <IosSaveHint className="text-center" />
          </div>
        </div>
      </div>
    </BrandScope>
  );
}

export function ClipPage() {
  const { id = "" } = useParams();
  return <ReplayViewer key={id} initialId={id} />;
}
