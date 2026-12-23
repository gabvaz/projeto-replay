import { Pause, Play, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useBackCloses } from "../shared/useBackCloses";
import { canShareVideo, IosSaveHint, SaveButton, SendButton, type ClipRef } from "../components/ClipActions";
import { SLOW_RATE, SlowButton } from "./SlowButton";
import { verticalMaker, type VideoLogo } from "./vertical";
import { clock, useHold, usePlayhead, useSeek } from "./video";

/*
 * Escolher o trecho que vai ser enviado/salvo. Duas pontas (e o meio, que move o trecho inteiro); o vídeo
 * mostra o quadro da ponta que está sendo arrastada e, solto, fica repetindo só o trecho: o que toca é o
 * que vai ser salvo, inclusive em câmera lenta. O corte é feito no servidor (`/clips/:id?start=&end=&slow=`),
 * sem perder qualidade. No vídeo em pé (`tall`), o trecho cortado é refeito no aparelho (vertical.ts).
 */

/** Vídeo em pé: que lado da quadra aparece (0 = esquerda, 1 = direita) e as logos que vão por cima. */
export type Tall = { x: number; logos: VideoLogo[] };

export type Range = { start: number; end: number };
const MIN_SEC = 1;
const PRESETS = [5, 10, 15];

type Grip = "start" | "end" | "move";
const round = (n: number) => Math.round(n * 10) / 10;

/** Trecho inicial: em volta do instante em que a pessoa parou; senão o fim, que é onde o lance está (o botão vem depois da jogada). */
export function initialRange(duration: number, at: number | null, size = 10): Range {
  const len = Math.min(size, duration);
  if (at === null) return { start: round(duration - len), end: round(duration) };
  const start = Math.min(Math.max(0, at - len / 2), duration - len);
  return { start: round(start), end: round(start + len) };
}

/** O arquivo do trecho, na velocidade em que está tocando. */
export function partOf(clip: ClipRef, { start, end }: Range, slow: boolean): ClipRef {
  const url = `/clips/${clip.id}?start=${start}&end=${end}${slow ? "&slow=1" : ""}`;
  return { id: clip.id, play_url: url, download_url: `${url}&download=1` };
}

type Props = {
  clip: ClipRef;
  title: string;
  video: HTMLVideoElement | null;
  duration: number;
  playing: boolean;
  range: Range;
  onRange: (r: Range) => void;
  onHold: (holding: boolean) => void;
  slow: boolean;
  onSlow: () => void;
  /** Nulo = no formato do replay. */
  tall: Tall | null;
  onClose: () => void;
  onUsed: () => void;
};

export function TrimPanel({ clip, title, video, duration, playing, range, onRange, onHold, slow, onSlow, tall, onClose, onUsed }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLSpanElement>(null);
  const seek = useSeek(video);
  const hold = useHold(video, onHold);
  const drag = useRef<{ grip: Grip; x: number; from: Range } | null>(null);
  const [grip, setGrip] = useState<Grip | null>(null);
  const cur = useRef(range);
  cur.current = range;
  useBackCloses(onClose);

  // repete só o trecho
  usePlayhead(video, (t) => {
    if (!video) return;
    const { start, end } = cur.current;
    if (!drag.current && !video.paused && !video.seeking && (t >= end - 0.02 || t < start - 0.25)) video.currentTime = start;
    if (head.current) head.current.style.left = `${(Math.min(end, Math.max(start, t)) / duration) * 100}%`;
  });
  useEffect(() => {
    if (!video) return;
    video.loop = false; // o "loop" do vídeo voltaria pro começo do replay, não do trecho
    const again = () => {
      video.currentTime = cur.current.start;
      void video.play().catch(() => {});
    };
    video.addEventListener("ended", again);
    if (video.currentTime < cur.current.start || video.currentTime > cur.current.end) video.currentTime = cur.current.start;
    void video.play().catch(() => {});
    return () => {
      video.removeEventListener("ended", again);
      video.loop = true;
    };
  }, [video]);

  const set = (r: Range, show: number) => {
    onRange({ start: round(r.start), end: round(r.end) });
    seek(show);
  };
  const moveTo = (g: Grip, from: Range, delta: number) => {
    if (g === "start") {
      const start = Math.min(Math.max(0, from.start + delta), from.end - MIN_SEC);
      set({ start, end: from.end }, start);
    } else if (g === "end") {
      const end = Math.max(Math.min(duration, from.end + delta), from.start + MIN_SEC);
      set({ start: from.start, end }, end);
    } else {
      const len = from.end - from.start;
      const start = Math.min(Math.max(0, from.start + delta), duration - len);
      set({ start, end: start + len }, start);
    }
  };

  const grab = (g: Grip) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { grip: g, x: e.clientX, from: range };
    setGrip(g);
    hold.start();
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    moveTo(d.grip, d.from, ((e.clientX - d.x) / track.current!.clientWidth) * duration);
  };
  const drop = () => {
    if (!drag.current) return;
    drag.current = null;
    setGrip(null);
    seek(cur.current.start); // mostra o trecho do começo
    hold.end();
  };
  const keys = (g: Grip) => (e: KeyboardEvent) => {
    const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    moveTo(g, range, dir * (e.shiftKey ? 1 : 0.1));
  };
  const handlers = (g: Grip) => ({ onPointerDown: grab(g), onPointerMove: onMove, onPointerUp: drop, onPointerCancel: drop });

  const len = range.end - range.start;
  const pct = (t: number) => `${(t / duration) * 100}%`;
  const whole = len >= duration - 0.05;
  // trecho = replay inteiro na velocidade normal: o arquivo de sempre
  const flat = whole && !slow ? clip : partOf(clip, range, slow);
  const maker = useMemo(() => (tall ? verticalMaker({ src: flat.play_url, x: tall.x, logos: tall.logos, slow }) : null), [flat.play_url, tall?.x, tall?.logos, slow]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => maker?.cancel(), [maker]);
  const cut: ClipRef = maker ? { ...flat, make: maker.make } : flat;
  const preset = PRESETS.filter((n) => n < duration - 0.5);

  return (
    <section aria-label={tall ? "Vídeo em pé" : "Escolher o trecho"} className="flex flex-col gap-2 short:flex-row short:flex-wrap short:items-center">
      <div className="flex items-center justify-between gap-3 short:contents">
        <h2 className="text-lg leading-tight font-extrabold short:sr-only">
          {tall ? "Vídeo em pé" : "Escolha o trecho"}
          <span className="block text-sm leading-tight font-semibold text-zinc-300 tabular-nums">
            {clock(range.start)} a {clock(range.end)}, {slow && "sai com "}
            {(slow ? len / SLOW_RATE : len).toFixed(1).replace(".", ",")} s
          </span>
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="-mr-3 flex min-h-11 touch-manipulation items-center gap-1.5 rounded-full px-3 text-[15px] font-semibold text-zinc-300 hover:bg-white/10 hover:text-white short:mr-0"
        >
          <X className="size-4" /> <span className="short:sr-only">Cancelar</span>
        </button>
      </div>

      <div className="px-5 short:order-first short:w-full">
        <div ref={track} className="relative h-12 touch-none rounded-lg bg-white/10 select-none short:h-9">
          <div
            {...handlers("move")}
            style={{ left: pct(range.start), width: pct(len) }}
            className="absolute inset-y-0 cursor-grab border-y-[3px] border-white bg-white/20 active:cursor-grabbing"
          />
          <span ref={head} className="pointer-events-none absolute inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-rec" />
          {(["start", "end"] as const).map((g) => (
            <button
              key={g}
              type="button"
              role="slider"
              aria-label={g === "start" ? "Começo do trecho" : "Fim do trecho"}
              aria-valuemin={0}
              aria-valuemax={round(duration)}
              aria-valuenow={range[g]}
              aria-valuetext={`${range[g].toFixed(1).replace(".", ",")} segundos`}
              {...handlers(g)}
              onKeyDown={keys(g)}
              style={{ left: pct(range[g]) }}
              // a ponta visível é fina; a área de toque passa pra fora do trecho
              className={`absolute inset-y-0 flex w-10 touch-none items-stretch outline-none ${g === "start" ? "-translate-x-full justify-end" : "justify-start"} group/grip`}
            >
              <span
                className={`flex w-5 items-center justify-center bg-white group-focus-visible/grip:ring-2 group-focus-visible/grip:ring-rec ${g === "start" ? "rounded-l-lg" : "rounded-r-lg"}`}
              >
                <span className="h-5 w-0.5 rounded-full bg-ink/50" />
              </span>
              {grip === g && (
                <span className={`absolute -top-8 rounded-md bg-white px-2 py-1 text-sm leading-none font-bold text-ink tabular-nums ${g === "start" ? "right-0" : "left-0"}`}>
                  {range[g].toFixed(1).replace(".", ",")} s
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-2 short:contents">
        <button
          type="button"
          onClick={() => (video?.paused ? void video.play().catch(() => {}) : video?.pause())}
          aria-label={playing ? "Pausar" : "Tocar o trecho"}
          className="flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-full bg-surface-2 hover:bg-white/20 short:size-10"
        >
          {playing ? <Pause className="size-5 fill-current" /> : <Play className="size-5 translate-x-px fill-current" />}
        </button>
        <SlowButton on={slow} onToggle={onSlow} label="Lenta" />
        <div role="group" aria-label="Tamanhos prontos" className="ml-auto flex items-center gap-1.5 short:ml-0">
          <span className="text-sm font-semibold text-zinc-300 narrow:sr-only">Últimos</span>
          {preset.map((n) => {
            const on = Math.abs(len - n) < 0.05 && Math.abs(range.end - duration) < 0.15;
            return (
              <button
                key={n}
                type="button"
                aria-pressed={on}
                onClick={() => set(initialRange(duration, null, n), duration - n)}
                className={`min-h-10 touch-manipulation rounded-full px-3 text-sm font-bold whitespace-nowrap tabular-nums narrow:px-2.5 ${on ? "bg-white text-ink" : "bg-surface-2 text-white hover:bg-white/20"}`}
              >
                {n} s
              </button>
            );
          })}
        </div>
      </div>

      {/* trecho novo = arquivo novo: a chave zera o que já estava preparado */}
      <div className="flex gap-2 short:min-w-0 short:flex-1" key={`${cut.play_url} ${tall?.x}`}>
        {canShareVideo() && <SendButton clip={cut} title={title} size="lg" label={tall ? "Enviar" : "Enviar trecho"} onUsed={onUsed} />}
        <SaveButton clip={cut} title={title} size="lg" label={tall ? "Salvar" : "Salvar trecho"} primary={!canShareVideo()} onUsed={onUsed} />
      </div>
      <IosSaveHint className="text-center short:hidden" />
    </section>
  );
}
