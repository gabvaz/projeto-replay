import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { clamp, cropAt, MAX_ZOOM, rotated, round3, windowOf, type Crop } from "../../shared/crop";
import { FRAMES, hFrac, type Box, type ReplayFormat, type Sponsor } from "../../shared/sponsors";
import { loadImage } from "../image/art";

/* Os dois palcos da aba Vídeo: a foto inteira com o quadro (enquadrar) e o replay pronto com as logos por cima. */

export type Photo = { url: string; W: number; H: number };

/** Foto da câmera já girada como a Pi gira o vídeo. Enquanto a nova carrega, fica a anterior. */
export function usePhoto(src: string | null, rotation: number): Photo | null {
  const [photo, setPhoto] = useState<Photo | null>(null);
  useEffect(() => {
    if (!src) return setPhoto(null);
    let on = true;
    loadImage(src)
      .then((img) => {
        if (!on) return;
        if (!rotation) return setPhoto({ url: src, W: img.naturalWidth, H: img.naturalHeight });
        const cv = rotated(img, rotation);
        setPhoto({ url: cv.toDataURL("image/jpeg", 0.85), W: cv.width, H: cv.height });
      })
      .catch(() => on && setPhoto(null));
    return () => {
      on = false;
    };
  }, [src, rotation]);
  return photo;
}

const pct = (n: number) => `${n * 100}%`;
type Corner = { right: boolean; bottom: boolean };
const CORNERS: Corner[] = [
  { right: false, bottom: false },
  { right: true, bottom: false },
  { right: false, bottom: true },
  { right: true, bottom: true },
];

/** Sobra foto fora do quadro? (diferença de poucos pixels entre foto e formato não conta) */
export function isFree({ W, H }: Photo, crop: Crop, format: ReplayFormat) {
  const win = windowOf(W, H, crop, format);
  return W - win.w > W * 0.015 || H - win.h > H * 0.015;
}

/** Foto inteira: arrastar o quadro escolhe a parte que aparece; puxar um canto aproxima. */
export function FrameStage({ photo, crop, format, court, onChange, disabled }: { photo: Photo; crop: Crop; format: ReplayFormat; court: string; onChange: (c: Crop) => void; disabled?: boolean }) {
  const { W, H } = photo;
  const win = windowOf(W, H, crop, format);
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ px: number; py: number; left: number; top: number; corner: Corner | null } | null>(null);
  const free = isFree(photo, crop, format);

  const down = (e: PointerEvent<HTMLElement>, corner: Corner | null) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, left: win.left, top: win.top, corner };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    const r = root.current?.getBoundingClientRect();
    if (!d || !r) return;
    const k = W / r.width; // pixels da foto por pixel da tela
    if (!d.corner) {
      onChange({ ...crop, ...cropAt(W, H, win.w, win.h, d.left + (e.clientX - d.px) * k, d.top + (e.clientY - d.py) * k) });
      return;
    }
    // canto oposto fica parado
    const start = windowOf(W, H, crop, format);
    const ax = d.corner.right ? start.left : start.left + start.w;
    const ay = d.corner.bottom ? start.top : start.top + start.h;
    const x = (e.clientX - r.left) * k;
    const y = (e.clientY - r.top) * k;
    const w = Math.max(Math.abs(x - ax), Math.abs(y - ay) * (start.w / start.h));
    const zoom = Math.round(clamp(windowOf(W, H, { x: 0, y: 0, zoom: 1 }, format).w / Math.max(1, w), 1, MAX_ZOOM) * 100) / 100;
    const n = windowOf(W, H, { ...crop, zoom }, format);
    onChange({ zoom, ...cropAt(W, H, n.w, n.h, d.corner.right ? ax : ax - n.w, d.corner.bottom ? ay : ay - n.h) });
  };
  const up = () => {
    drag.current = null;
  };
  const key = (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const by = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[e.key];
    if (!by || disabled) return;
    e.preventDefault();
    onChange({ ...crop, x: W - win.w > 1 ? round3(clamp(crop.x + by[0], 0, 1)) : 0.5, y: H - win.h > 1 ? round3(clamp(crop.y + by[1], 0, 1)) : 0.5 });
  };

  return (
    <div ref={root} className="relative w-full overflow-hidden rounded-2xl bg-surface select-none" style={{ aspectRatio: `${W} / ${H}` }}>
      <img src={photo.url} alt={`Foto da câmera da ${court}`} draggable={false} className="absolute inset-0 size-full" />
      <div
        role="slider"
        tabIndex={0}
        aria-label="Parte da quadra que aparece no replay"
        aria-valuenow={Math.round(crop.x * 100)}
        aria-valuetext={`${Math.round(crop.x * 100)}% pra direita, ${Math.round(crop.y * 100)}% pra baixo`}
        onPointerDown={(e) => down(e, null)}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={key}
        className={`absolute shadow-[0_0_0_9999px_rgba(10,11,12,0.62)] outline-2 -outline-offset-2 outline-white ${free && !disabled ? "cursor-move touch-none" : ""}`}
        style={{ left: pct(win.left / W), top: pct(win.top / H), width: pct(win.w / W), height: pct(win.h / H) }}
      >
        {!disabled &&
          CORNERS.map((c) => (
            <span
              key={`${c.right}${c.bottom}`}
              onPointerDown={(e) => down(e, c)}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              className={`absolute size-11 touch-none ${c.right ? "right-0" : "left-0"} ${c.bottom ? "bottom-0" : "top-0"} ${c.right === c.bottom ? "cursor-nwse-resize" : "cursor-nesw-resize"}`}
            >
              <span
                className={`absolute size-6 border-white ${c.right ? "right-0 border-r-[5px]" : "left-0 border-l-[5px]"} ${c.bottom ? "bottom-0 border-b-[5px]" : "top-0 border-t-[5px]"}`}
              />
            </span>
          ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ logos por cima do replay */

export const MIN_W = { "9:16": 0.08, "16:9": 0.05 } as const;
export const MAX_W = { "9:16": 0.7, "16:9": 0.45 } as const;
/** Respiro da borda nos cantos prontos. */
const MARGIN = { "9:16": { x: 0.04, y: 0.025 }, "16:9": { x: 0.02, y: 0.035 } } as const;

export type Item = Pick<Sponsor, "id" | "name" | "image_url" | "image_w" | "image_h">;

export function fitBox(b: Box, s: Item, format: ReplayFormat): Box {
  const w = clamp(b.w, MIN_W[format], MAX_W[format]);
  const h = hFrac({ ...s, w }, FRAMES[format]);
  return { id: b.id, w: round3(w), x: round3(clamp(b.x, 0, 1 - w)), y: round3(clamp(b.y, 0, Math.max(0, 1 - h))) };
}

/** Onde a imagem sai de verdade: a Pi puxa pra dentro do quadro o que passaria da borda. */
export function shownBox(b: Box, s: Item, format: ReplayFormat): Box {
  const h = hFrac({ ...s, w: b.w }, FRAMES[format]);
  return { ...b, x: clamp(b.x, 0, Math.max(0, 1 - b.w)), y: clamp(b.y, 0, Math.max(0, 1 - h)) };
}

export function cornerBox(b: Box, s: Item, format: ReplayFormat, c: Corner): Box {
  const m = MARGIN[format];
  const h = hFrac({ ...s, w: b.w }, FRAMES[format]);
  return fitBox({ ...b, x: c.right ? 1 - m.x - b.w : m.x, y: c.bottom ? 1 - m.y - h : m.y }, s, format);
}

/** Muda o tamanho sem sair do lugar: a borda mais perto do canto da tela fica parada. */
export function resizeBox(b: Box, s: Item, format: ReplayFormat, w: number): Box {
  const f = FRAMES[format];
  const h0 = hFrac({ ...s, w: b.w }, f);
  const h1 = hFrac({ ...s, w }, f);
  const right = b.x + b.w / 2 > 0.5;
  const bottom = b.y + h0 / 2 > 0.5;
  return fitBox({ ...b, w, x: right ? b.x + b.w - w : b.x, y: bottom ? b.y + h0 - h1 : b.y }, s, format);
}

export function CornerPicker({ box, item, format, onPick }: { box: Box; item: Item; format: ReplayFormat; onPick: (b: Box) => void }) {
  return (
    <div role="group" aria-label="Canto" className="grid grid-cols-2 gap-1">
      {CORNERS.map((c) => {
        const to = cornerBox(box, item, format, c);
        const on = Math.abs(to.x - box.x) < 0.01 && Math.abs(to.y - box.y) < 0.01;
        return (
          <button
            key={`${c.right}${c.bottom}`}
            type="button"
            aria-pressed={on}
            aria-label={`Canto de ${c.bottom ? "baixo" : "cima"}, ${c.right ? "direita" : "esquerda"}`}
            onClick={() => onPick(to)}
            className="group flex h-8 w-13 touch-manipulation items-center justify-center"
          >
            <span className={`h-6.5 w-11 rounded-md transition-colors ${on ? "bg-white" : "bg-surface-2 group-hover:bg-asfalto"}`} />
          </button>
        );
      })}
    </div>
  );
}

/** O replay como ele sai: foto recortada e logos. Só os itens de `editable` se mexem. */
export function OverlayStage({
  photo,
  crop,
  format,
  items,
  boxes,
  editable,
  selected,
  onSelect,
  onChange,
  empty,
}: {
  photo: Photo | null;
  crop: Crop;
  format: ReplayFormat;
  items: Item[];
  boxes: Record<string, Box>;
  editable: (id: string) => boolean;
  selected: string | null;
  onSelect: (id: string) => void;
  onChange: (b: Box) => void;
  empty?: ReactNode;
}) {
  const f = FRAMES[format];
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<{ corner: Corner | null; px: number; py: number; start: Box; item: Item } | null>(null);
  const win = photo && windowOf(photo.W, photo.H, crop, format);

  const down = (e: PointerEvent<HTMLElement>, item: Item, corner: Corner | null) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { corner, px: e.clientX, py: e.clientY, start: boxes[item.id], item };
    onSelect(item.id);
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    const r = root.current?.getBoundingClientRect();
    if (!d || !r) return;
    const dx = (e.clientX - d.px) / r.width;
    const dy = (e.clientY - d.py) / r.height;
    if (d.corner) {
      // o canto oposto ao puxado fica parado
      const s = d.start;
      const w = clamp(s.w + (d.corner.right ? dx : -dx), MIN_W[format], Math.min(MAX_W[format], d.corner.right ? 1 - s.x : s.x + s.w));
      const grow = hFrac({ ...d.item, w }, f) - hFrac({ ...d.item, w: s.w }, f);
      onChange(fitBox({ ...s, w, x: d.corner.right ? s.x : s.x + s.w - w, y: d.corner.bottom ? s.y : s.y - grow }, d.item, format));
    } else onChange(fitBox({ ...d.start, x: d.start.x + dx, y: d.start.y + dy }, d.item, format));
  };
  const up = () => {
    drag.current = null;
  };

  return (
    <div
      ref={root}
      className={`relative overflow-hidden rounded-2xl bg-surface-2 select-none ${format === "16:9" ? "aspect-video w-full" : "mx-auto aspect-[9/16] h-[min(46svh,32rem)]"}`}
    >
      {photo && win ? (
        <img
          src={photo.url}
          alt="Como o replay sai"
          draggable={false}
          className="absolute max-w-none"
          style={{ width: pct(photo.W / win.w), height: pct(photo.H / win.h), left: pct(-win.left / win.w), top: pct(-win.top / win.h) }}
        />
      ) : (
        empty
      )}
      {items.map((it) => {
        const b = boxes[it.id];
        if (!b || !it.image_url) return null;
        const style = { left: pct(b.x), top: pct(b.y), width: pct(b.w), height: pct(hFrac({ ...it, w: b.w }, f)) };
        const img = <img src={it.image_url} alt={it.name} draggable={false} className="pointer-events-none size-full" />;
        if (!editable(it.id)) {
          return (
            <div key={it.id} className="absolute" style={style}>
              {img}
            </div>
          );
        }
        const on = selected === it.id;
        // bolinha de tamanho no canto virado pro centro: nunca sai do quadro nem cobre uma logo pequena
        const grip = { right: b.x + b.w / 2 < 0.5, bottom: b.y + hFrac({ ...it, w: b.w }, f) / 2 < 0.5 };
        return (
          <div
            key={it.id}
            role="slider"
            tabIndex={0}
            aria-label={`Posição de ${it.name}`}
            aria-valuenow={Math.round(b.x * 100)}
            aria-valuetext={`${Math.round(b.x * 100)}% pra direita, ${Math.round(b.y * 100)}% pra baixo`}
            onPointerDown={(e) => down(e, it, null)}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
            onKeyDown={(e) => {
              const s = e.shiftKey ? 0.05 : 0.01;
              const by = ({ ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] } as Record<string, [number, number]>)[e.key];
              if (!by) return;
              e.preventDefault();
              onSelect(it.id);
              onChange(fitBox({ ...b, x: b.x + by[0], y: b.y + by[1] }, it, format));
            }}
            className={`absolute cursor-move touch-none outline-2 outline-offset-2 before:absolute before:-inset-2 ${on ? "outline-white" : "outline-white/45"}`}
            style={style}
          >
            {img}
            {on && (
              <span
                onPointerDown={(e) => down(e, it, grip)}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                className={`absolute size-11 touch-none ${grip.right ? "-right-9" : "-left-9"} ${grip.bottom ? "-bottom-9" : "-top-9"} ${grip.right === grip.bottom ? "cursor-nwse-resize" : "cursor-nesw-resize"}`}
              >
                <span
                  className={`absolute size-5 rounded-full bg-white shadow-[0_1px_4px_rgba(17,18,20,0.5)] ${grip.right ? "left-0.5" : "right-0.5"} ${grip.bottom ? "top-0.5" : "bottom-0.5"}`}
                />
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
