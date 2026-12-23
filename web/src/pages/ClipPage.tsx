import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronUp, Film, Loader2, MoveHorizontal, Pause, Play, Scissors, Smartphone, Volume2, VolumeX, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { inHours, parseHours } from "../../../src/game";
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
import { ICON_ACTION, IosSaveHint, SaveButton, SendButton } from "../components/ClipActions";
import { AppHeader } from "../components/AppHeader";
import { Notice } from "../components/Directory";
import { PhotoSheet } from "../components/PhotoSheet";
import { FrameTools } from "../player/FrameTools";
import { capturePhoto } from "../player/photo";
import { Scrubber } from "../player/Scrubber";
import { SLOW_RATE, SlowButton } from "../player/SlowButton";
import { TallFrame } from "../player/TallFrame";
import { initialRange, partOf, TrimPanel, type Range, type Tall } from "../player/TrimPanel";
import { useZoom, ZOOM_STEPS, type ZoomApi } from "../player/useZoom";
import { canMakeVertical } from "../player/vertical";
import { clock, useFrameStep, useVideo } from "../player/video";
import { forget, remember } from "../mine";
import { courtHref } from "../routes";
import { markSeen } from "../seen";
import { BrandScope } from "../shared/brand";
import { useTitle } from "../shared/useTitle";

/*
 * /replay/:id — o replay em tela cheia, em três áreas que não se misturam:
 *   topo      voltar, qual lance é e quantos são (no computador, também as setas de lance anterior/próximo);
 *   meio      o vídeo. Arrastar pra cima/baixo troca de lance (a pilha do dia da quadra, mais novo em
 *             cima, igual à lista); com zoom, os gestos são só da imagem e a pilha trava (player/useZoom);
 *   embaixo   barra de navegação, som e zoom; câmera lenta (pausado: quadro a quadro e foto); Enviar, Salvar,
 *             Cortar e Stories, o vídeo em pé (ou, no lugar de tudo, a escolha do trecho).
 * O lance da vez toca sozinho (sem som: é o que o celular deixa tocar sem toque; botão de som quando o
 * vídeo tem áudio), toque pausa, dois toques dão zoom. O endereço acompanha o lance (replaceState), então
 * compartilhar o link e recarregar continuam caindo no mesmo replay. Só o da vez e os vizinhos carregam vídeo.
 */

type NavState = { thumb?: string | null; aspect?: ClipAspect; /** Veio de uma lista do site: "voltar" volta pra ela. */ inApp?: boolean; /** Veio do link de um jogo ("19-21"): a pilha é só dos lances dele. */ hours?: string } | null;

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
  /** Arrastando a barra ou andando quadro a quadro: sem o botão grande no meio da imagem. */
  holding: boolean;
  /** Vídeo em pé: o quadro vira 9:16 e arrastar pro lado escolhe o pedaço da quadra. */
  tall: Tall | null;
  onFrame: (x: number) => void;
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

function Slide({ clip, active, near, muted, morph, holding, tall, onFrame, onVideo, onZoomApi, onZoom, onAudio, onWatched, onUnmuteBlocked }: SlideProps) {
  const video = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);
  const [waiting, setWaiting] = useState(false);

  const zoom = useZoom({ stage, frame, enabled: active && !tall, onChange: onZoom, onTap: () => togglePlay(video.current) });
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

  const wide = clip.aspect === "16:9" && !tall;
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
            style={tall ? { objectPosition: `${tall.x * 100}% 50%` } : undefined}
            className={`pointer-events-none size-full ${tall ? "object-cover" : "object-contain"}`}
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
        {tall && <TallFrame {...tall} video={video} onFrame={onFrame} onTap={() => togglePlay(video.current)} />}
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
      <Notice icon={Film} title="Esse replay expirou">
        Os vídeos ficam 7 dias no ar. Na próxima, salve ou envie logo depois do jogo.
      </Notice>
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
  const hours = useMemo(() => parseHours(nav?.hours), [nav?.hours]);
  const list = useMemo<ClipSummary[]>(() => {
    const l = (day.data?.clips ?? []).filter((x) => !hours || inHours(x.hour, hours));
    if (c && l.some((x) => x.id === c.id)) return l;
    return c ? [asSummary(c)] : [];
  }, [day.data, c, hours]);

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
  const stepFrame = useFrameStep(video);
  /** Andou quadro a quadro: está olhando a imagem parada, o botão de tocar não pode ficar na frente. */
  const [looking, setLooking] = useState(false);
  useEffect(() => {
    if (playing) setLooking(false);
  }, [playing]);
  const onStep = useCallback(
    (dir: 1 | -1) => {
      browsed.current = true;
      setLooking(true);
      stepFrame(dir);
    },
    [stepFrame],
  );
  const [photo, setPhoto] = useState<{ blob: Blob; name: string } | null>(null);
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

  // câmera lenta: sem som (arrastado) e volta ao normal em outro lance
  const [slow, setSlow] = useState(false);
  const onSlow = () => setSlow((s) => !s);
  useEffect(() => {
    if (!video) return;
    const rate = (r: number) => (video.defaultPlaybackRate = video.playbackRate = r);
    rate(slow ? SLOW_RATE : 1);
    return () => void rate(1);
  }, [video, slow]);

  // vídeo em pé: usa a escolha do trecho; o lado da quadra fica de um lance pro outro (a câmera é a mesma)
  const [canTall, setCanTall] = useState(false);
  useEffect(() => void canMakeVertical().then(setCanTall), []);
  const [tallOn, setTallOn] = useState(false);
  const [side, setSide] = useState(0.5);
  const [framed, setFramed] = useState(false);
  const logos = useMemo(() => c?.video_logos ?? [], [c?.video_logos]);
  const tall = useMemo<Tall | null>(() => (tallOn ? { x: side, logos } : null), [tallOn, side, logos]);
  const onFrame = useCallback((x: number) => {
    setSide(x);
    setFramed(true);
  }, []);

  const [range, setRange] = useState<Range | null>(null);
  const openTrim = (standing: boolean) => {
    zoomApi.current?.reset();
    setTallOn(standing);
    setRange(initialRange(duration, browsed.current && video ? video.currentTime : null));
  };
  const closeTrim = () => {
    setRange(null);
    setTallOn(false);
  };
  useEffect(() => {
    // enquadrando, o dedo é só do vídeo: a pilha não troca de lance
    const el = scroller.current;
    if (!el || !tallOn) return;
    el.style.overflowY = "hidden";
    return () => void (el.style.overflowY = "");
  }, [tallOn]);
  useEffect(() => {
    // outro lance: zoom e velocidade normais, corte fechado
    setRange(null);
    setTallOn(false);
    setLooking(false);
    setSlow(false);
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

  // a área do vídeo mudou de altura (barra do navegador, celular girou, abriu o corte): segue no mesmo lance.
  // Só quando a altura muda mesmo: realinhar na troca de lance, com o dedo ainda arrastando, pulava dois.
  const idxNow = useRef(idx);
  idxNow.current = idx;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let height = el.clientHeight;
    const keep = new ResizeObserver(() => {
      if (el.clientHeight === height) return;
      height = el.clientHeight;
      el.scrollTop = idxNow.current * height;
    });
    keep.observe(el);
    return () => keep.disconnect();
  }, []);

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

  // teclado (computador): ↑/↓ troca de lance, ←/→ anda no vídeo, vírgula/ponto anda um quadro, espaço pausa
  const trimming = range !== null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = e.target instanceof HTMLElement ? e.target.tagName : "";
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag)) return;
      if (e.key === " " && ["BUTTON", "A"].includes(tag)) return; // espaço num botão/link faz o clique dele
      if (document.querySelector("dialog[open]")) return;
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
      } else if ((e.key === "," || e.key === ".") && !trimming) {
        onStep(e.key === "," ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [video, go, onStep, trimming]);

  const onAudio = useCallback((id: string, has: boolean) => {
    setAudio((a) => (a[id] === has || (a[id] && !has) ? a : { ...a, [id]: has }));
  }, []);
  const onWatched = useCallback(
    (id: string) => {
      if (watched.current.has(id)) return;
      watched.current.add(id);
      markSeen(id);
      sendEvent(id, "view");
      const clip = list.find((x) => x.id === id);
      if (c && clip) remember(clip, c);
    },
    [list, c],
  );
  /** Enviou ou salvou o lance da vez. */
  const onUsed = () => {
    if (c && active) remember(active, c, true);
  };
  useTitle(c && active ? `loop · ${c.venue_name} · ${c.court_name} · ${shortDate(c.date_local)} ${active.time_local}` : "loop");
  /** O que sai no Enviar e no Salvar: o que está tocando (em câmera lenta, o replay inteiro lento). */
  const file = active && slow && duration ? partOf(active, { start: 0, end: duration }, true) : active;
  const gone = detail.error instanceof NotFoundError;
  useEffect(() => {
    if (gone) forget(initialId);
  }, [gone, initialId]);
  const onUnmuteBlocked = useCallback(() => setMuted(true), []);
  const takePhoto = async () => {
    if (!video || !active || !c) return;
    try {
      const blob = await capturePhoto(video);
      setPhoto({ blob, name: `lance-${c.court_key}-${c.date_local}-${active.time_local.replace(":", "h")}.jpg` });
    } catch (err) {
      console.warn("foto falhou", err);
    }
  };

  if (gone) return <Expired />;

  const title = c ? `loop · ${c.venue_name} · ${c.court_name}` : "loop";
  const back = c ? `${courtHref(c.venue_key, c.court_key)}${c.date_local === todayBrt() ? "" : `?d=${c.date_local}`}` : "/";

  const plain = "flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-full transition-[scale,background-color] duration-150 hover:bg-white/10 active:scale-90";
  // no celular o dedo troca de lance; as setas ficam pro mouse e pro leitor de tela
  const arrow = `${plain} not-mouse:sr-only disabled:opacity-30`;
  return (
    <BrandScope color={c?.brand?.color}>
      <div className="fixed inset-x-0 top-0 flex h-dvh touch-pan-y flex-col overflow-hidden bg-black">
        {/* topo: voltar, qual lance é e quantos tem no dia */}
        <header className="z-10 mx-auto grid w-full max-w-5xl shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 px-3 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2 short:pt-1 short:pb-0">
          <Link
            to={back}
            viewTransition
            onClick={(e) => {
              // veio da lista: volta pra ela, no ponto em que estava
              if (!nav?.inApp || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              navigate(-1);
            }}
            className="flex size-11 touch-manipulation items-center justify-center rounded-full bg-surface-2 transition-[scale,background-color] duration-150 hover:bg-white/20 active:scale-90 short:size-10"
            aria-label={c ? `Voltar pra ${c.court_name}` : "Voltar"}
          >
            <ChevronLeft className="size-6 -translate-x-px" />
          </Link>
          <h1 className="min-w-0 text-center short:flex short:items-baseline short:gap-2">
            <span className="block text-xl leading-tight font-extrabold tabular-nums">{active?.time_local ?? "\u00a0"}</span>
            <span className="block max-w-52 truncate text-[13px] leading-tight font-semibold text-zinc-300">
              {c ? `${c.court_name}, ${dayWord(c.date_local)}` : "\u00a0"}
            </span>
          </h1>
          {list.length > 1 && (
            <div className="flex items-center justify-end" role="group" aria-label={hours ? "Outros lances do jogo" : "Outros lances do dia"}>
              <button type="button" onClick={() => go(-1)} disabled={idx === 0} aria-label="Lance mais novo" className={arrow}>
                <ChevronUp className="size-6" />
              </button>
              <span className="px-1 text-sm font-semibold whitespace-nowrap text-zinc-300 tabular-nums">
                {idx + 1} de {list.length}
              </span>
              <button type="button" onClick={() => go(1)} disabled={idx === list.length - 1} aria-label="Lance mais antigo" className={arrow}>
                <ChevronDown className="size-6" />
              </button>
            </div>
          )}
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
                  muted={muted || slow}
                  morph={clip.id === initialId}
                  holding={holding || looking}
                  tall={clip.id === active?.id ? tall : null}
                  onFrame={onFrame}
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
          {tallOn && !framed && (
            <div className="pointer-events-none absolute inset-x-0 bottom-[30%] flex justify-center">
              <span className="animate-rise-in inline-flex items-center gap-2 rounded-full bg-surface-2 px-4 py-2 text-sm font-semibold">
                <MoveHorizontal className="size-4" /> Arraste pro lado pra enquadrar
              </span>
            </div>
          )}
          {hint && list.length > 1 && !locked && !trimming && (
            <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center short:hidden mouse:hidden">
              <span className="animate-rise-in inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-4 py-2 text-sm font-semibold">
                <ChevronUp className="size-4 animate-bounce" /> Arraste pra ver os outros lances do {hours ? "jogo" : "dia"}
              </span>
            </div>
          )}
        </div>

        {/* embaixo: andar no vídeo e o que fazer com ele */}
        <div className="z-10 shrink-0 pb-[env(safe-area-inset-bottom)]">
          <div className="mx-auto max-w-xl px-4 pt-1 pb-4 short:max-w-none short:py-0.5">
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
                slow={slow}
                onSlow={onSlow}
                tall={tall}
                onClose={closeTrim}
                onUsed={onUsed}
              />
            ) : (
              <div className="flex flex-col short:flex-row short:items-center short:gap-1">
                <div className="-ml-3 flex items-center short:min-w-0 short:flex-1">
                  <button
                    type="button"
                    onClick={() => {
                      if (playing) browsed.current = true;
                      togglePlay(video);
                    }}
                    aria-label={playing ? "Pausar" : "Tocar"}
                    className={plain}
                  >
                    {playing ? <Pause className="size-6 fill-current" strokeWidth={1} /> : <Play className="size-6 translate-x-px fill-current" />}
                  </button>
                  <Scrubber
                    video={video}
                    duration={duration}
                    second={second}
                    onHold={(on) => {
                      browsed.current = true;
                      setHolding(on);
                    }}
                  />
                  {active && audio[active.id] && !slow && (
                    <button type="button" onClick={() => setMuted((m) => !m)} aria-label={muted ? "Ligar o som" : "Desligar o som"} className={plain}>
                      {muted ? <VolumeX className="size-6" /> : <Volume2 className="size-6" />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => zoomApi.current?.cycle()}
                    aria-label={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1] ? "Tirar zoom" : "Aumentar zoom"}
                    className={`${plain} -mr-2.5 short:mr-0`}
                  >
                    {zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1] ? <ZoomOut className="size-6" /> : <ZoomIn className="size-6" />}
                  </button>
                </div>
                <div className="mb-3 flex h-9 items-center gap-3 text-sm font-semibold whitespace-nowrap text-zinc-300 tabular-nums short:mb-0 short:gap-2 short:px-1">
                  <span>
                    {clock(second)} / {clock(duration)}
                  </span>
                  {duration > 0 && !playing && !holding ? (
                    <FrameTools onStep={onStep} onPhoto={() => void takePhoto()} />
                  ) : (
                    <>
                      <SlowButton on={slow} onToggle={onSlow} />
                      <span className="ml-auto short:hidden">{active && expiryLabel(active.expires_at)}</span>
                    </>
                  )}
                </div>
                {active && file && (
                  <div className="flex items-center gap-1.5 short:gap-1" key={file.play_url}>
                    <SendButton clip={file} title={title} size="lg" label={slow ? "Enviar lento" : "Enviar"} tight onUsed={onUsed} />
                    <SaveButton clip={file} title={title} icon onUsed={onUsed} />
                    <button type="button" disabled={!duration} onClick={() => openTrim(false)} className={ICON_ACTION}>
                      <Scissors className="size-6" />
                      <span className="short:sr-only">Cortar</span>
                    </button>
                    {canTall && active.aspect === "16:9" && (
                      <button type="button" disabled={!duration} onClick={() => openTrim(true)} aria-label="Vídeo em pé pra Stories" className={ICON_ACTION}>
                        <Smartphone className="size-6" />
                        <span className="short:sr-only">Stories</span>
                      </button>
                    )}
                  </div>
                )}
                <IosSaveHint className="mt-2 text-center short:hidden" />
              </div>
            )}
          </div>
        </div>
        {photo && <PhotoSheet photo={photo.blob} name={photo.name} title={title} onUsed={onUsed} onClose={() => setPhoto(null)} />}
      </div>
    </BrandScope>
  );
}

export function ClipPage() {
  const { id = "" } = useParams();
  return <ReplayViewer key={id} initialId={id} />;
}
