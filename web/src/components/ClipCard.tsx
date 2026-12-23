import { Eye, Play } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useViewTransitionState } from "react-router";
import { isFresh, isWide, type ClipSummary } from "../api";

export type ClipFrame = "wide" | "tall";

type Props = {
  clip: ClipSummary;
  isToday: boolean;
  className?: string;
  /** Morph thumb→player. Desligar quando o player já está na tela (nomes de transição são únicos). */
  morph?: boolean;
  /** Formato do cartão na grade: "wide" (16:9) ou "tall" (3:4). */
  frame?: ClipFrame;
  /** Já assistido neste aparelho. */
  seen?: boolean;
  /** Escreve o nome da quadra (lista de várias quadras). */
  showCourt?: boolean;
  /** Está na primeira tela: a foto carrega na frente. */
  eager?: boolean;
  /** Horário do jogo na tela ("19-21"): no replay, arrastar passa só pelos lances dele. */
  hours?: string;
  /** Vai abrir o replay (hora de adiantar os dados dele). */
  onOpen?: (clip: ClipSummary) => void;
};

const HOLD_MS = 350;
const HOVER_MS = 450;

/**
 * Prévia animada: segurar o dedo no cartão (ou parar o mouse em cima) toca o lance mudo ali mesmo,
 * sem abrir. Mexer o dedo (rolar a página) cancela. Depois de uma prévia, soltar não abre o replay.
 */
function usePressPreview() {
  const [previewing, setPreviewing] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const shown = useRef(false);

  const stop = () => {
    window.clearTimeout(timer.current);
    start.current = null;
    setPreviewing(false);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const arm = (ms: number, touch: boolean) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      shown.current = touch;
      setPreviewing(true);
      if (touch) navigator.vibrate?.(8); // um toque leve: "pegou"
    }, ms);
  };

  const handlers = {
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      shown.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      if (e.pointerType !== "mouse") arm(HOLD_MS, true);
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const s = start.current;
      if (s && e.pointerType !== "mouse" && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10 && !shown.current) stop();
    },
    onPointerUp: (e: ReactPointerEvent) => {
      if (e.pointerType !== "mouse") stop();
    },
    onPointerCancel: stop,
    onPointerEnter: (e: ReactPointerEvent) => {
      if (e.pointerType === "mouse") arm(HOVER_MS, false);
    },
    onPointerLeave: stop,
    // segurar abre o menu de link/imagem do celular: aqui o segurar é a prévia
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  };

  /** Clique depois de uma prévia de toque: não abre o replay (no mouse, a prévia é só o passar por cima). */
  const swallowClick = (e: React.MouseEvent) => {
    if (shown.current) {
      e.preventDefault();
      shown.current = false;
    }
  };
  return { previewing, handlers, swallowClick };
}

/** O vídeo tem o formato do cartão? (Senão vai inteiro no meio, com a própria imagem desfocada atrás.) */
const fits = (clip: ClipSummary, frame: ClipFrame) => isWide(clip) === (frame === "wide");

/** O lance tocando mudo dentro do cartão: começa ~9 s antes do fim (o botão é apertado logo depois da jogada). */
function PreviewVideo({ clip, frame }: { clip: ClipSummary; frame: ClipFrame }) {
  return (
    <video
      src={clip.play_url}
      muted
      autoPlay
      loop
      playsInline
      preload="auto"
      onLoadedMetadata={(e) => {
        const v = e.currentTarget;
        if (v.duration > 12) v.currentTime = v.duration - 9;
      }}
      className={`pointer-events-none absolute inset-0 size-full ${fits(clip, frame) ? "object-cover" : "object-contain"}`}
    />
  );
}

export function ClipThumb({ clip, transitioning, frame, eager = false }: { clip: ClipSummary; transitioning: boolean; frame: ClipFrame; eager?: boolean }) {
  const [failed, setFailed] = useState(false);
  const style = transitioning ? { viewTransitionName: "clip-media" } : undefined;
  if (!clip.thumb_url || failed) {
    return (
      <div
        style={style}
        className="flex h-full w-full items-center justify-center bg-gradient-to-br from-surface-2 to-ink"
      >
        <Play className="size-8 text-zinc-700" />
      </div>
    );
  }
  if (!fits(clip, frame)) {
    return (
      <div className="relative h-full w-full overflow-hidden">
        <img src={clip.thumb_url} alt="" aria-hidden loading="lazy" className="absolute inset-0 h-full w-full scale-125 object-cover opacity-60 blur-xl" />
        <img
          src={clip.thumb_url}
          alt={`Replay das ${clip.time_local}`}
          loading="lazy"
          onError={() => setFailed(true)}
          style={style}
          className="relative h-full w-full object-contain"
        />
      </div>
    );
  }
  return (
    <img
      src={clip.thumb_url}
      alt={`Replay das ${clip.time_local}`}
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : "auto"}
      decoding="async"
      onError={() => setFailed(true)}
      style={style}
      className="h-full w-full object-cover"
    />
  );
}

export function ClipCard({ clip, isToday, className = "", morph = true, frame = "tall", seen = false, showCourt = false, eager = false, hours, onOpen }: Props) {
  const to = `/replay/${clip.id}`;
  const transitioning = useViewTransitionState(to) && morph;
  const fresh = isFresh(clip.time_local, isToday);
  const { previewing, handlers, swallowClick } = usePressPreview();

  return (
    <Link
      to={to}
      state={{ thumb: clip.thumb_url, aspect: clip.aspect, inApp: true, hours }}
      viewTransition
      draggable={false}
      onClick={(e) => {
        swallowClick(e);
        if (!e.defaultPrevented) onOpen?.(clip);
      }}
      {...handlers}
      className={`group relative block ${frame === "wide" ? "aspect-video" : "aspect-[3/4]"} touch-manipulation overflow-hidden rounded-2xl bg-surface transition-transform duration-150 active:scale-[0.98] [-webkit-touch-callout:none] select-none ${className}`}
    >
      <ClipThumb clip={clip} transitioning={transitioning} frame={frame} eager={eager} />
      {previewing && <PreviewVideo clip={clip} frame={frame} />}
      <span className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/85 to-transparent" />
      <span className="absolute inset-x-0 bottom-0 flex flex-wrap items-baseline gap-x-2 gap-y-1 px-3.5 pb-3">
        <span className={`leading-none font-extrabold tabular-nums ${frame === "wide" ? "text-[1.7rem]" : "text-2xl"}`}>{clip.time_local}</span>
        {fresh && <span className="self-center rounded-full bg-rec-text px-2 py-0.5 text-xs font-bold">Novo</span>}
        {seen && (
          <span className="inline-flex items-center gap-1 self-center text-[13px] font-semibold text-zinc-300">
            <Eye className="size-3.5" /> visto
          </span>
        )}
        {showCourt && clip.court_name && <span className="ml-auto max-w-[60%] truncate text-[15px] font-bold">{clip.court_name}</span>}
      </span>
    </Link>
  );
}
