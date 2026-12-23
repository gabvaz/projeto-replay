import { RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBackCloses } from "../../shared/useBackCloses";
import { Note, Pill, Segmented, Setting, Slider } from "../ui";
import { analyze, clampEdit, defaultEdit, draw, exportPng, openImage, readEdit, render, shapeOf, SHAPES, ZOOM_MAX, ZOOM_MIN, type Art, type Edit } from "./art";

/*
 * Ajustar uma logo em tela cheia: arrasta e aproxima (dois dedos, roda do mouse ou controle), escolhe a moldura
 * e o fundo. Serve pra logo da arena e pros patrocinadores: quem usa recebe o PNG pronto em `onSave`.
 */

type Props = {
  title: string;
  image: Blob;
  initial?: Record<string, unknown> | null;
  confirmLabel: string;
  onSave: (out: { png: Blob; edit: Edit; art: Art }) => Promise<void>;
  errorOf: (e: unknown) => string;
  onClose: () => void;
  /** Campos a mais (nome do patrocinador). */
  extra?: ReactNode;
  canSave?: boolean;
  /** "Onde aparece": recebe a logo como vai ficar. */
  preview?: (url: string) => ReactNode;
};

export function ImageEditor({ title, image, initial, confirmLabel, onSave, errorOf, onClose, extra, canSave = true, preview }: Props) {
  useBackCloses(onClose);
  const [art, setArt] = useState<Art | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [thumb, setThumb] = useState<string | null>(null);
  const stage = useRef<HTMLCanvasElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let on = true;
    openImage(image)
      .then((cv) => {
        if (!on) return;
        const a = analyze(cv);
        setArt(a);
        setEdit(clampEdit(a, readEdit(initial, a)));
      })
      .catch(() => on && setError("Não deu pra abrir essa imagem. Use PNG ou JPG."));
    return () => {
      on = false;
    };
  }, [image]); // eslint-disable-line react-hooks/exhaustive-deps

  // página de trás parada e foco dentro da janela
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const { overflow } = document.documentElement.style;
    document.documentElement.style.overflow = "hidden";
    root.current?.focus();
    return () => {
      document.documentElement.style.overflow = overflow;
      before?.focus?.();
    };
  }, []);

  const change = (p: Partial<Edit>) => art && setEdit((e) => e && clampEdit(art, { ...e, ...p }));

  /* ---- palco: moldura no meio, o que ficou de fora aparece apagado */
  const box = (() => {
    const f = shapeOf(edit?.shape ?? "square");
    const w = f.w >= f.h * 2 ? 0.88 : f.w > f.h ? 0.8 : 0.62; // fração da largura do palco (5:4)
    return { w, h: (w * f.h) / f.w };
  })();
  useEffect(() => {
    const cv = stage.current;
    if (!cv || !art || !edit) return;
    const paint = () => {
      const r = cv.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(r.width * dpr);
      cv.height = Math.round(r.height * dpr);
      const g = cv.getContext("2d")!;
      const w = box.w * cv.width;
      const h = box.h * cv.width;
      const x = (cv.width - w) / 2;
      const y = (cv.height - h) / 2;
      draw(g, art, edit, x, y, w, h, true);
      g.strokeStyle = "rgba(255,255,255,.95)";
      g.lineWidth = 2 * dpr;
      g.beginPath();
      g.roundRect(x - dpr, y - dpr, w + 2 * dpr, h + 2 * dpr, Math.min(w, h) * 0.14 + dpr);
      g.stroke();
    };
    paint();
    const ro = new ResizeObserver(paint);
    ro.observe(cv);
    return () => ro.disconnect();
  }, [art, edit, box.w, box.h]);

  useEffect(() => {
    if (!preview || !art || !edit) return;
    const t = setTimeout(() => setThumb(render(art, edit, 0.5).toDataURL("image/png")), 120);
    return () => clearTimeout(t);
  }, [art, edit, preview]);

  // roda do mouse aproxima sem rolar a página (o onWheel do React é passivo e não consegue segurar a rolagem)
  useEffect(() => {
    const cv = stage.current;
    if (!cv || !art) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setEdit((s) => s && clampEdit(art, { ...s, zoom: s.zoom * (e.deltaY < 0 ? 1.08 : 0.93) }));
    };
    cv.addEventListener("wheel", onWheel, { passive: false });
    return () => cv.removeEventListener("wheel", onWheel);
  }, [art]);

  /* ---- dedo: um arrasta, dois aproximam */
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; zoom: number } | null>(null);
  const spread = () => {
    const [a, b] = [...fingers.current.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  };
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.current.size === 2 && edit) pinch.current = { dist: spread(), zoom: edit.zoom };
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const was = fingers.current.get(e.pointerId);
    if (!was || !art) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const n = fingers.current.size;
    const width = e.currentTarget.getBoundingClientRect().width;
    const dx = (e.clientX - was.x) / n / (width * box.w);
    const dy = (e.clientY - was.y) / n / (width * box.h);
    const zoom = n === 2 && pinch.current ? (pinch.current.zoom * spread()) / pinch.current.dist : null;
    setEdit((s) => s && clampEdit(art, { ...s, x: s.x + dx, y: s.y + dy, zoom: zoom ?? s.zoom }));
  };
  const up = (e: PointerEvent) => {
    fingers.current.delete(e.pointerId);
    pinch.current = null;
  };

  const first = art ? defaultEdit(art) : null;
  const touched = Boolean(first && edit && (edit.zoom !== 1 || edit.x !== 0 || edit.y !== 0 || edit.shape !== first.shape || edit.bg !== first.bg));

  async function save() {
    if (!art || !edit) return;
    setSaving(true);
    setError(null);
    try {
      await onSave({ png: await exportPng(art, edit), edit, art });
    } catch (e) {
      setError(errorOf(e));
      setSaving(false);
    }
  }

  return createPortal(
    <div ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex flex-col bg-ink outline-none">
      <header className="mx-auto flex w-full max-w-xl items-center gap-3 px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3">
        <button type="button" aria-label="Fechar" onClick={onClose} className="flex size-12 touch-manipulation items-center justify-center rounded-full bg-surface-2 transition-colors hover:bg-[#34373c]">
          <X className="size-5.5" />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-center text-lg font-extrabold">{title}</h2>
        <button
          type="button"
          aria-label="Voltar ao ajuste automático"
          disabled={!touched}
          onClick={() => first && setEdit(first)}
          className="flex size-12 touch-manipulation items-center justify-center rounded-full bg-surface-2 transition-[background-color,opacity] hover:bg-[#34373c] disabled:opacity-0"
        >
          <RotateCcw className="size-5" />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-xl px-4 pb-6">
          <canvas
            ref={stage}
            role="img"
            aria-label="Logo na moldura. Arraste pra posicionar."
            className="aspect-[5/4] max-h-[44svh] w-full cursor-grab touch-none rounded-2xl bg-[repeating-conic-gradient(#26282c_0%_25%,#1c1d20_0%_50%)] bg-[length:20px_20px] active:cursor-grabbing"
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          />
          <p className="mt-2.5 mb-2 text-center text-[15px] text-zinc-400">Arraste com um dedo, aproxime com dois.</p>

          {edit && art && (
            <>
              <Slider label="Zoom" min={ZOOM_MIN} max={ZOOM_MAX} step={0.05} value={edit.zoom} text={`${edit.zoom.toFixed(1).replace(".", ",")}x`} onChange={(zoom) => change({ zoom })} />
              <Setting label="Moldura">
                <Segmented label="Moldura" options={SHAPES} value={edit.shape} onChange={(shape) => change({ shape, x: 0, y: 0 })} />
              </Setting>
              {!art.photo && (
                <Setting label="Fundo">
                  <Segmented
                    label="Fundo"
                    options={[
                      { id: "plate", label: art.plateWhite ? "Branco" : "Da imagem" },
                      { id: "none", label: "Sem fundo" },
                    ]}
                    value={edit.bg}
                    onChange={(bg) => change({ bg })}
                  />
                </Setting>
              )}
              {extra}
              {preview && (
                <section className="mt-4">
                  <h3 className="mb-2.5 text-[17px] font-extrabold">Onde aparece</h3>
                  {thumb ? preview(thumb) : <div className="skeleton h-24 rounded-2xl" />}
                </section>
              )}
            </>
          )}
        </div>
      </div>

      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-3 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          {error && <Note>{error}</Note>}
          <Pill variant="primary" loading={saving} disabled={!edit || !canSave} onClick={() => void save()}>
            {saving ? "Enviando" : confirmLabel}
          </Pill>
        </div>
      </footer>
    </div>,
    document.body,
  );
}
