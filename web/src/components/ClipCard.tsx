import { Check, Play } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useViewTransitionState } from "react-router";
import { isFresh, isWide, type ClipSummary } from "../api";

type Props = {
  clip: ClipSummary;
  isToday: boolean;
  /** Atraso da animação de entrada (ms), pra cascata. */
  delay?: number;
  className?: string;
  /** Morph thumb→player. Desligar quando o player já está na tela (nomes de transição são únicos). */
  morph?: boolean;
  /** Grade da quadra: cartão mais baixo (3:4) — o que diferencia os lances é o horário, não a foto. */
  compact?: boolean;
  /** Modo "selecionar vários": o cartão vira um botão de marcar em vez de abrir o replay. */
  selecting?: boolean;
  selected?: boolean;
  onToggle?: () => void;
};

const HOLD_MS = 350;
const HOVER_MS = 450;

/**
 * Prévia animada: segurar o dedo no cartão (ou parar o mouse em cima) toca o lance mudo ali mesmo,
 * sem abrir. Mexer o dedo (rolar a página) cancela. Depois de uma prévia, soltar não abre o replay.
 */
function usePressPreview(enabled: boolean) {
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

  const handlers = enabled
    ? {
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
      }
    : {};

  /** Clique depois de uma prévia de toque: não abre o replay (no mouse, a prévia é só o passar por cima). */
  const swallowClick = (e: React.MouseEvent) => {
    if (shown.current) {
      e.preventDefault();
      shown.current = false;
    }
  };
  return { previewing, handlers, swallowClick };
}

/** O lance tocando mudo dentro do cartão: começa ~9 s antes do fim (o botão é apertado logo depois da jogada). */
function PreviewVideo({ clip }: { clip: ClipSummary }) {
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
      className={`pointer-events-none absolute inset-0 size-full ${isWide(clip) ? "object-contain" : "object-cover"}`}
    />
  );
}

export function ClipThumb({ clip, transitioning }: { clip: ClipSummary; transitioning: boolean }) {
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
  if (isWide(clip)) {
    // replay deitado no cartão em pé: o vídeo inteiro no meio, a própria imagem desfocada preenchendo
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

export function ClipCard({ clip, isToday, delay = 0, className = "", morph = true, compact = false, selecting = false, selected = false, onToggle }: Props) {
  const to = `/replay/${clip.id}`;
  const transitioning = useViewTransitionState(to) && morph;
  const fresh = isFresh(clip.time_local, isToday);
  const { previewing, handlers, swallowClick } = usePressPreview(!selecting);

  const shell = `group animate-rise-in relative block ${compact ? "aspect-[3/4]" : "aspect-[9/16]"} overflow-hidden rounded-xl bg-surface ring-1 sm:rounded-2xl transition active:scale-[0.98] [-webkit-touch-callout:none] select-none ${className}`;
  const body = (
    <>
      <ClipThumb clip={clip} transitioning={transitioning} />
      {previewing && <PreviewVideo clip={clip} />}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/10 to-transparent" />
      <Overlay clip={clip} fresh={fresh} compact={compact} previewing={previewing} />
      {selecting && (
        <span
          className={`absolute top-2 right-2 flex size-6 items-center justify-center rounded-full border-2 ${
            selected ? "border-white bg-white text-ink" : "border-white/80 bg-black/30"
          }`}
          aria-hidden
        >
          {selected && <Check className="size-4" strokeWidth={3} />}
        </span>
      )}
    </>
  );

  if (selecting) {
    return (
      <button
        type="button"
        onClick={onToggle}
        aria-pressed={selected}
        aria-label={`Replay das ${clip.time_local}${selected ? ", selecionado" : ""}`}
        style={{ animationDelay: `${delay}ms` }}
        className={`${shell} w-full text-left ${selected ? "ring-2 ring-white" : "ring-line opacity-90"}`}
      >
        {body}
      </button>
    );
  }

  return (
    <Link
      to={to}
      state={{ thumb: clip.thumb_url, aspect: clip.aspect }}
      viewTransition
      draggable={false}
      onClick={swallowClick}
      {...handlers}
      style={{ animationDelay: `${delay}ms` }}
      className={`${shell} ring-line hover:ring-white/30`}
    >
      {body}
    </Link>
  );
}

function Overlay({ clip, fresh, compact, previewing }: { clip: ClipSummary; fresh: boolean; compact: boolean; previewing: boolean }) {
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
        <span className={`font-mono leading-none tabular-nums ${compact ? "text-xl sm:text-2xl" : "text-2xl sm:text-3xl"}`}>{clip.time_local}</span>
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
