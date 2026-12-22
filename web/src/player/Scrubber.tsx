import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { clock, useHold, usePlayhead, useSeek } from "./video";

type Props = { video: HTMLVideoElement | null; duration: number; second: number; onHold: (holding: boolean) => void };

/** Barra de navegação do replay: toque ou arraste pra ir a qualquer instante. Área de toque maior que a linha. */
export function Scrubber({ video, duration, second, onHold }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLSpanElement>(null);
  const knob = useRef<HTMLSpanElement>(null);
  const seek = useSeek(video);
  const hold = useHold(video, onHold);
  const dragging = useRef(false);

  const show = (time: number) => {
    const pct = duration ? Math.min(100, (time / duration) * 100) : 0;
    if (fill.current) fill.current.style.width = `${pct}%`;
    if (knob.current) knob.current.style.left = `${pct}%`;
  };
  // arrastando, a bolinha segue o dedo; o vídeo alcança
  usePlayhead(video, (t) => !dragging.current && show(t));

  const go = (e: PointerEvent) => {
    const r = track.current!.getBoundingClientRect();
    const t = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * duration;
    show(t);
    seek(t);
  };
  const release = () => {
    if (!dragging.current) return;
    dragging.current = false;
    hold.end();
  };
  const onKey = (e: KeyboardEvent) => {
    if (!video) return;
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) seek(video.currentTime + step);
    else if (e.key === "Home") seek(0);
    else if (e.key === "End") seek(duration);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label="Posição no vídeo"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={second}
      aria-valuetext={`${clock(second)} de ${clock(duration)}`}
      onKeyDown={onKey}
      onPointerDown={(e) => {
        if (!duration || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
        hold.start();
        go(e);
      }}
      onPointerMove={(e) => dragging.current && go(e)}
      onPointerUp={release}
      onPointerCancel={release}
      className="group flex h-11 w-full min-w-0 flex-1 cursor-pointer touch-none items-center rounded-lg outline-none select-none focus-visible:ring-2 focus-visible:ring-white"
    >
      <div ref={track} className="relative mx-2 h-1 flex-1 rounded-full bg-white/25">
        <span ref={fill} className="absolute inset-y-0 left-0 rounded-full bg-white" />
        <span
          ref={knob}
          className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_2px_8px_rgb(0_0_0/0.5)] transition-[scale] group-active:scale-150"
        />
      </div>
    </div>
  );
}
