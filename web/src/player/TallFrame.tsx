import { useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import type { Tall } from "./TrimPanel";
import { logosFor, TALL_SHARE } from "./vertical";

const SLOP_PX = 6;
const clamp = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Por cima do vídeo em pé: as logos no lugar em que vão sair e a área de arrastar. Durante o gesto só o
 * vídeo se mexe (direto no elemento); a escolha sobe pra tela quando o dedo solta.
 */
export function TallFrame({ x, logos, video, onFrame, onTap }: Tall & { video: RefObject<HTMLVideoElement | null>; onFrame: (x: number) => void; onTap: () => void }) {
  const drag = useRef<{ at: number; from: number; to: number; moved: boolean } | null>(null);

  const onMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.at;
    if (!d.moved && Math.abs(dx) < SLOP_PX) return;
    d.moved = true;
    // o que sobra do vídeo deitado pros lados do quadro
    d.to = clamp(d.from - dx / (e.currentTarget.clientWidth * (1 / TALL_SHARE - 1)));
    if (video.current) video.current.style.objectPosition = `${d.to * 100}% 50%`;
  };
  const drop = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) onFrame(d.to);
    else if (e.type === "pointerup") onTap();
  };
  const onKey = (e: KeyboardEvent) => {
    const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    onFrame(clamp(x + dir * 0.05));
  };

  return (
    <>
      {logosFor(x, logos).map((l) => (
        <img key={l.image_url} src={l.image_url} alt="" draggable={false} className="pointer-events-none absolute" style={{ left: `${l.x * 100}%`, top: `${l.y * 100}%`, width: `${l.w * 100}%` }} />
      ))}
      <div
        role="slider"
        tabIndex={0}
        aria-label="Lado da quadra que aparece"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(x * 100)}
        aria-valuetext={x < 0.34 ? "Esquerda" : x > 0.66 ? "Direita" : "Meio"}
        onKeyDown={onKey}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { at: e.clientX, from: x, to: x, moved: false };
        }}
        onPointerMove={onMove}
        onPointerUp={drop}
        onPointerCancel={drop}
        className="absolute inset-0 cursor-grab touch-none outline-none select-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset active:cursor-grabbing"
      />
    </>
  );
}
