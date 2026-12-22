import { useQuery } from "@tanstack/react-query";
import { CalendarClock, ChevronDown, ChevronLeft, ChevronUp, Film, Loader2, Pause, Play, Scissors, Volume2, VolumeX, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import {
  dayWord,
  expiryLabel,
  fetchClip,
  fetchClips,
  NotFoundError,
  sendEvent,
  shortDate,
  todayBrt,
  type ClipAspect,
  type ClipDetail,
  type ClipSummary,
} from "../api";
import { AppHeader } from "../components/AppHeader";
import { IosSaveHint, SaveButton, SendButton } from "../components/ClipActions";
import { RecDot } from "../components/Logo";
import { Scrubber } from "../player/Scrubber";
import { initialRange, TrimPanel, type Range } from "../player/TrimPanel";
import { useZoom, ZOOM_STEPS, type ZoomApi } from "../player/useZoom";
import { clock, useVideo } from "../player/video";
import { courtHref } from "../routes";
import { markSeen } from "../seen";
import { BrandScope } from "../shared/brand";

/*
 * /replay/:id — o replay em tela cheia, em três áreas que não se misturam:
 *   topo      voltar, qual lance é e as setas de lance anterior/próximo;
 *   meio      o vídeo. Arrastar pra cima/baixo troca de lance (a pilha do dia da quadra, mais novo em
 *             cima, igual à lista); com zoom, os gestos são só da imagem e a pilha trava (player/useZoom);
 *   embaixo   barra de navegação, zoom, som e Enviar/Salvar/Cortar (ou a escolha do trecho).
 * O lance da vez toca sozinho (sem som: é o que o celular deixa tocar sem toque; botão de som quando o
 * vídeo tem áudio), toque pausa, dois toques dão zoom. O endereço acompanha o lance (replaceState), então
 * compartilhar o link e recarregar continuam caindo no mesmo replay. Só o da vez e os vizinhos carregam vídeo.
 */

type NavState = { thumb?: string | null; aspect?: ClipAspect; /** Veio de uma lista do site: "voltar" volta pra ela. */ inApp?: boolean } | null;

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
  /** Arrastando a barra ou o corte: a pausa é de passagem, sem o botão grande no meio. */
  holding: boolean;
  onVideo: (el: HTMLVideoElement | null) => void;
  onZoomApi: (api: ZoomApi) => void;
  onZoom: (scale: number, locked: boolean) => void;
  onAudio: (id: string, has: boolean) => void;
  onWatched: (id: string) => void;
  onUnmuteBlocked: () => void;
};

const togglePlay = (el: HTMLVideoElement | null) => {
  if (!el) return;
  if (el.paused) void el.play().catch(() => {});
  else el.pause();
};

function Slide({ clip, active, near, muted, morph, holding, onVideo, onZoomApi, onZoom, onAudio, onWatched, onUnmuteBlocked }: SlideProps) {
  const video = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [waiting, setWaiting] = useState(false);

  const zoom = useZoom({ stage, frame, enabled: active, onChange: onZoom, onTap: () => togglePlay(video.current) });
  useEffect(() => {
    if (!active) return;
    onZoomApi(zoom);
    onVideo(video.current);
    return () => onVideo(null);
  }, [active, near, zoom, onZoomApi, onVideo]);

  // entrou: toca do começo; saiu: para e volta pro começo
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (!active) {
      el.pause();
      el.currentTime = 0;
      setPaused(false);
      return;
    }
    el.muted = muted;
    el.play().catch((err) => {
      if ((err as DOMException)?.name === "AbortError") return; // trocou de lance antes de começar
      if (!el.muted) {
        // o navegador não deixou tocar com som sem um toque: toca mudo
        el.muted = true;
        onUnmuteBlocked();
        el.play().catch(() => setPaused(true));
      } else setPaused(true);
    });
  }, [active, near]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (video.current && active) video.current.muted = muted;
  }, [muted, active]);

  // internet lenta: só avisa se a espera passar de um piscar
  const waitTimer = useRef(0);
  const wait = (on: boolean) => {
    window.clearTimeout(waitTimer.current);
    if (on) waitTimer.current = window.setTimeout(() => setWaiting(true), 350);
    else setWaiting(false);
  };
  useEffect(() => () => window.clearTimeout(waitTimer.current), []);

  const wide = clip.aspect === "16:9";
  return (
    <article
      ref={stage}
      data-clip={clip.id}
      aria-label={`Replay das ${clip.time_local}`}
      className="@container-[size] relative flex h-full w-full shrink-0 touch-pan-y snap-start snap-always items-center justify-center overflow-hidden bg-black select-none"
    >
      <div
        ref={frame}
        // o maior quadro do formato que cabe na área
        style={{ width: wide ? "min(100cqw, 100cqh * 16 / 9)" : "min(100cqw, 100cqh * 9 / 16)", ...(morph ? { viewTransitionName: "clip-media" } : {}) }}
        className={`relative max-h-full will-change-transform ${wide ? "aspect-video" : "aspect-[9/16]"}`}
      >
        {near ? (
          <video
            ref={video}
            src={clip.play_url}
            poster={clip.thumb_url ?? undefined}
            muted
            loop
            playsInline
            draggable={false}
            preload={active ? "auto" : "metadata"}
            className="pointer-events-none size-full object-contain"
            onPlay={() => setPaused(false)}
            onPause={() => setPaused(true)}
            onWaiting={() => wait(true)}
            onSeeking={() => wait(true)}
            onSeeked={() => wait(false)}
            onPlaying={() => wait(false)}
            onLoadedData={(e) => active && onAudio(clip.id, videoHasAudio(e.currentTarget))}
            onTimeUpdate={(e) => {
              const el = e.currentTarget;
              if (active && !el.paused && el.currentTime > 2) onWatched(clip.id);
              if (active && el.currentTime > 0.5) onAudio(clip.id, videoHasAudio(el));
            }}
          />
        ) : clip.thumb_url ? (
          <img src={clip.thumb_url} alt="" loading="lazy" draggable={false} className="size-full object-contain" />
        ) : null}
      </div>

      {active && waiting ? (
        <Loader2 className="pointer-events-none absolute top-1/2 left-1/2 -mt-6 -ml-6 size-12 animate-spin text-white/90" />
      ) : (
        active &&
        paused &&
        !holding && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="flex size-16 items-center justify-center rounded-full bg-white/90 text-ink shadow-[0_20px_50px_-10px_rgb(0_0_0/0.6)]">
              <Play className="size-7 translate-x-0.5 fill-current" />
            </span>
          </span>
        )
      )}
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
  const navigate = useNavigate();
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

  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const { duration, playing, second } = useVideo(video);
  const [holding, setHolding] = useState(false);
  /** Já mexeu na barra ou pausou: o corte abre em volta de onde a pessoa está. */
  const browsed = useRef(false);

  const zoomApi = useRef<ZoomApi | null>(null);
  const [zoom, setZoom] = useState(1);
  const [locked, setLocked] = useState(false);
  const onZoomApi = useCallback((api: ZoomApi) => void (zoomApi.current = api), []);
  const onZoom = useCallback((scale: number, lock: boolean) => {
    setZoom(Math.round(scale * 10) / 10);
    setLocked(lock);
    // na hora, sem esperar o render: a pinça não pode arrastar a pilha junto
    if (scroller.current) scroller.current.style.overflowY = lock ? "hidden" : "";
  }, []);

  const [range, setRange] = useState<Range | null>(null);
  useEffect(() => {
    // outro lance: zoom normal e corte fechado
    setRange(null);
    setZoom(1);
    setLocked(false);
    if (scroller.current) scroller.current.style.overflowY = "";
    browsed.current = false;
  }, [activeId]);

  // a pilha chegou/mudou: deixa na tela o lance da vez, sem animação
  const ids = list.map((x) => x.id).join(",");
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = idx * el.clientHeight;
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps

  // a área do vídeo mudou de altura (barra do navegador, celular girou, abriu o corte): segue no mesmo lance
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const keep = new ResizeObserver(() => {
      el.scrollTop = idx * el.clientHeight;
    });
    keep.observe(el);
    return () => keep.disconnect();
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
      zoomApi.current?.reset();
      const to = Math.min(list.length - 1, Math.max(0, (target.current ?? idx) + delta));
      target.current = to;
      el.scrollTo({ top: to * el.clientHeight, behavior: "smooth" });
    },
    [idx, list.length],
  );

  // teclado (computador): ↑/↓ troca de lance, ←/→ anda no vídeo, espaço pausa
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
      } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && video) {
        e.preventDefault();
        video.currentTime = Math.max(0, Math.min(video.duration - 0.05, video.currentTime + (e.key === "ArrowLeft" ? -2 : 2)));
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlay(video);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [video, go]);

  const onAudio = useCallback((id: string, has: boolean) => {
    setAudio((a) => (a[id] === has || (a[id] && !has) ? a : { ...a, [id]: has }));
  }, []);
  const onWatched = useCallback((id: string) => {
    if (watched.current.has(id)) return;
    watched.current.add(id);
    markSeen(id);
    sendEvent(id, "view");
  }, []);
  const onUnmuteBlocked = useCallback(() => setMuted(true), []);

  if (detail.error instanceof NotFoundError) return <Expired />;

  const title = c ? `loop · ${c.venue_name} · ${c.court_name}` : "loop";
  const back = c ? `${courtHref(c.venue_key, c.court_key)}${c.date_local === todayBrt() ? "" : `?d=${c.date_local}`}` : "/";

  const round = "flex size-10 shrink-0 touch-manipulation items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20 disabled:opacity-30";
  return (
    <BrandScope color={c?.brand?.color}>
      <div className="fixed inset-x-0 top-0 flex h-dvh touch-pan-y flex-col overflow-hidden bg-black">
        {/* topo: voltar, qual lance é e os outros lances do dia */}
        <header className="z-10 shrink-0 pt-[env(safe-area-inset-top)]">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-2 py-1.5 short:py-0.5">
            <Link
              to={back}
              viewTransition
              onClick={(e) => {
                // veio da lista: volta pra ela, no ponto em que estava
                if (!nav?.inApp || e.metaKey || e.ctrlKey) return;
                e.preventDefault();
                navigate(-1);
              }}
              className="flex min-h-12 min-w-0 items-center gap-1 rounded-2xl py-1 pr-3 pl-1 hover:bg-white/10 short:min-h-10"
              aria-label={c ? `Voltar pra ${c.court_name}` : "Voltar"}
            >
              <ChevronLeft className="size-6 shrink-0" />
              <span className="min-w-0">
                <span className="font-display block truncate text-xl leading-tight">{c?.court_name ?? "\u00a0"}</span>
                <span className="font-mono block text-xs tracking-wide text-zinc-300">
                  {active && c ? (
                    <>
                      <span className="text-white tabular-nums">{active.time_local}</span> · {dayWord(c.date_local)}
                    </>
                  ) : (
                    "\u00a0"
                  )}
                </span>
              </span>
            </Link>
            {list.length > 1 && (
              <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Outros lances do dia">
                <button type="button" onClick={() => go(-1)} disabled={idx === 0} aria-label="Lance mais novo" className={round}>
                  <ChevronUp className="size-6" />
                </button>
                <span className="font-mono min-w-14 text-center text-xs text-zinc-300 tabular-nums">
                  {idx + 1} de {list.length}
                </span>
                <button type="button" onClick={() => go(1)} disabled={idx === list.length - 1} aria-label="Lance mais antigo" className={round}>
                  <ChevronDown className="size-6" />
                </button>
              </div>
            )}
          </div>
        </header>

        <div className="relative min-h-0 flex-1">
          <div
            ref={scroller}
            onScroll={onScroll}
            className="no-scrollbar h-full snap-y snap-mandatory overflow-y-scroll overscroll-contain"
          >
            {list.length ? (
              list.map((clip, i) => (
                <Slide
                  key={clip.id}
                  clip={clip}
                  active={clip.id === active?.id}
                  near={Math.abs(i - idx) <= 1}
                  muted={muted}
                  morph={clip.id === initialId}
                  holding={holding}
                  onVideo={setVideo}
                  onZoomApi={onZoomApi}
                  onZoom={onZoom}
                  onAudio={onAudio}
                  onWatched={onWatched}
                  onUnmuteBlocked={onUnmuteBlocked}
                />
              ))
            ) : (
              // ainda carregando: a foto que veio da galeria, no lugar do vídeo
              <div className="flex h-full items-center justify-center" style={{ viewTransitionName: "clip-media" }}>
                {nav?.thumb ? <img src={nav.thumb} alt="" className="size-full object-contain" /> : <div className="skeleton size-full" />}
              </div>
            )}
          </div>

          {zoom > 1 && (
            <button
              type="button"
              onClick={() => zoomApi.current?.reset()}
              className="absolute top-2 left-1/2 flex min-h-10 -translate-x-1/2 touch-manipulation items-center gap-2 rounded-full bg-black/70 px-4 text-sm font-semibold backdrop-blur"
            >
              <ZoomOut className="size-4" /> Tirar zoom
            </button>
          )}
          {hint && list.length > 1 && !locked && (
            <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center short:hidden">
              <span className="animate-rise-in inline-flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1.5 text-xs font-semibold backdrop-blur">
                <ChevronUp className="size-4 animate-bounce" /> Arraste pra ver os outros lances do dia
              </span>
            </div>
          )}
        </div>

        {/* embaixo: andar no vídeo e o que fazer com ele */}
        <div className="z-10 shrink-0 bg-ink pb-[env(safe-area-inset-bottom)]">
          <div className="mx-auto max-w-3xl px-3 pt-1.5 pb-3 short:max-w-none short:py-1.5">
            {range && active && duration > 0 ? (
              <TrimPanel
                key={active.id}
                clip={active}
                title={title}
                video={video}
                duration={duration}
                playing={playing}
                range={range}
                onRange={setRange}
                onHold={setHolding}
                onClose={() => setRange(null)}
              />
            ) : (
              <div className="flex flex-col gap-1.5 short:flex-row short:items-center short:gap-2">
                <Scrubber
                  video={video}
                  duration={duration}
                  second={second}
                  onHold={(on) => {
                    browsed.current = true;
                    setHolding(on);
                  }}
                />
                <div className="flex items-center gap-2 px-1">
                  <button
                    type="button"
                    onClick={() => {
                      if (playing) browsed.current = true;
                      togglePlay(video);
                    }}
                    aria-label={playing ? "Pausar" : "Tocar"}
                    className={round}
                  >
                    {playing ? <Pause className="size-5 fill-current" /> : <Play className="size-5 translate-x-px fill-current" />}
                  </button>
                  <span className="font-mono text-sm whitespace-nowrap text-zinc-300 tabular-nums">
                    <span className="text-white">{clock(second)}</span> / {clock(duration)}
                  </span>
                  <span className="flex-1 short:hidden" />
                  {active && audio[active.id] && (
                    <button type="button" onClick={() => setMuted((m) => !m)} aria-label={muted ? "Ligar o som" : "Desligar o som"} className={round}>
                      {muted ? <VolumeX className="size-5" /> : <Volume2 className="size-5" />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => zoomApi.current?.cycle()}
                    aria-label={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1] ? "Tirar zoom" : "Aumentar zoom"}
                    className={`flex h-10 shrink-0 touch-manipulation items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold transition ${zoom > 1 ? "bg-white text-ink" : "bg-white/10 hover:bg-white/20"}`}
                  >
                    <ZoomIn className="size-5" />
                    {zoom > 1 ? <span className="font-mono tabular-nums">{String(zoom).replace(".", ",")}×</span> : <span className="short:sr-only">Zoom</span>}
                  </button>
                </div>
                {active && (
                  <div className="mt-1 flex gap-2 short:mt-0" key={active.id}>
                    <SendButton clip={active} title={title} size="lg" tight />
                    <SaveButton clip={active} title={title} size="lg" tight />
                    <button
                      type="button"
                      disabled={!duration}
                      onClick={() => setRange(initialRange(duration, browsed.current && video ? video.currentTime : null))}
                      className="flex flex-1 touch-manipulation items-center justify-center gap-2 rounded-2xl border border-line bg-surface-2 px-3 py-3.5 text-base font-bold whitespace-nowrap transition hover:border-zinc-600 active:scale-[0.98] disabled:opacity-60 narrow:gap-1.5 narrow:px-1.5 narrow:text-sm short:py-2.5"
                    >
                      <Scissors className="size-5 shrink-0" /> <span className="short:sr-only">Cortar</span>
                    </button>
                  </div>
                )}
                <p className="flex min-h-4 items-center justify-center gap-1.5 text-center text-xs text-zinc-400 short:hidden">
                  {active && (
                    <>
                      <CalendarClock className="size-3.5" />
                      {expiryLabel(active.expires_at)}
                    </>
                  )}
                </p>
                <IosSaveHint className="text-center short:hidden" />
              </div>
            )}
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
