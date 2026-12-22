import { Eye, Play } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useViewTransitionState } from "react-router";
import { isFresh, isWide, type ClipSummary } from "../api";

export type ClipFrame = "wide" | "tall";

type Props = {
  clip: ClipSummary;
  isToday: boolean;
  /** Atraso da animação de entrada (ms), pra cascata. */
  delay?: number;
  className?: string;
  /** Morph thumb→player. Desligar quando o player já está na tela (nomes de transição são únicos). */
  morph?: boolean;
  /** Formato do cartão na grade: "wide" (16:9, duas colunas) ou "tall" (3:4, três colunas). */
  frame?: ClipFrame;
  /** Já assistido neste aparelho. */
  seen?: boolean;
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

export function ClipThumb({ clip, transitioning, frame }: { clip: ClipSummary; transitioning: boolean; frame: ClipFrame }) {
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
          className="relative h-full w-full object-contain transition duration-500 group-hover:scale-105"
        />
      </div>
    );
  }
  return (
    <img
      src={clip.thumb_url}
      alt={`Replay das ${clip.time_local}`}
      loading="lazy"
      onError={() => setFailed(true)}
      style={style}
      className="h-full w-full object-cover transition duration-500 group-hover:scale-105"
    />
  );
}

export function ClipCard({ clip, isToday, delay = 0, className = "", morph = true, frame = "tall", seen = false }: Props) {
  const to = `/replay/${clip.id}`;
  const transitioning = useViewTransitionState(to) && morph;
  const fresh = isFresh(clip.time_local, isToday);
  const { previewing, handlers, swallowClick } = usePressPreview();

  return (
    <Link
      to={to}
      state={{ thumb: clip.thumb_url, aspect: clip.aspect, inApp: true }}
      viewTransition
      draggable={false}
      onClick={swallowClick}
      {...handlers}
      style={{ animationDelay: `${delay}ms` }}
      className={`group animate-rise-in relative block ${frame === "wide" ? "aspect-video" : "aspect-[3/4]"} overflow-hidden rounded-xl bg-surface ring-1 ring-line hover:ring-white/30 sm:rounded-2xl transition active:scale-[0.98] [-webkit-touch-callout:none] select-none ${className}`}
    >
      <ClipThumb clip={clip} transitioning={transitioning} frame={frame} />
      {previewing && <PreviewVideo clip={clip} frame={frame} />}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-transparent" />
      <Overlay clip={clip} fresh={fresh} previewing={previewing} />
      {seen && (
        <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-semibold text-zinc-200 backdrop-blur">
          <Eye className="size-3" /> visto
        </span>
      )}
    </Link>
  );
}

function Overlay({ clip, fresh, previewing }: { clip: ClipSummary; fresh: boolean; previewing: boolean }) {
  return (
    <>
      <div className="absolute top-2 left-2 flex flex-col items-start gap-1">
        {fresh && (
          <span className="font-mono rounded-full bg-rec px-2 py-0.5 text-[10px] font-medium tracking-wider text-white">
            NOVO
          </span>
        )}
        {clip.court_name && (
          <span className="font-mono max-w-[9rem] truncate rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-medium tracking-wide text-white backdrop-blur">
            {clip.court_name}
          </span>
        )}
      </div>
      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-1 p-2 sm:p-3">
        <span className="font-mono text-xl leading-none tabular-nums sm:text-2xl">{clip.time_local}</span>
        <span
          className={`flex size-7 shrink-0 items-center justify-center rounded-full backdrop-blur transition sm:size-9 ${
            previewing ? "bg-rec text-white" : "bg-white/15 group-hover:bg-white group-hover:text-ink"
          }`}
        >
          <Play className="size-3.5 translate-x-px fill-current sm:size-4" />
        </span>
      </div>
    </>
  );
}
