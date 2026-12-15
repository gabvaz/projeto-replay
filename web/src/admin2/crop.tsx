import { useMutation, useQuery } from "@tanstack/react-query";
import { Camera, RotateCcw, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { adminFetch, ago, errorText, type DeviceCommand, type DeviceRow } from "../admin/api";
import type { ReplayFormat, Sponsor } from "../shared/sponsors";
import { Button, ErrorNote, Modal } from "../shared/ui";
import { Spinner } from "./ui";

/**
 * Recorte do replay de uma câmera (no formato dela, 9:16 ou 16:9): arrasta o quadro sobre a foto atual e
 * escolhe o zoom. Mesmas contas do agent (`storyFilter` em edge/agent.mjs): janela = maior do formato que cabe ÷ zoom,
 * posição x/y de 0 a 1. Fica no cameras.json (campo `crop`) e vai pra Pi no “Gravar na Pi”.
 */

export type Crop = { x: number; y: number; zoom: number };

/** Altura do replay e tamanho da prévia por formato. */
const OUT = { "9:16": { h: 960, pw: 216, ph: 384 }, "16:9": { h: 720, pw: 384, ph: 216 } } as const;
const MAX_ZOOM = 2;
/** Mais que isso de ampliação (pixels do replay ÷ pixels da câmera) e o replay fica visivelmente borrado. */
const BLUR_AT = 1.9;

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Janela do formato em pixels da imagem (já girada), igual ao ffmpeg. */
function windowOf(W: number, H: number, c: Crop, format: ReplayFormat) {
  const tall = format === "9:16";
  const base = tall ? Math.min(W, (H * 9) / 16) : Math.min(W, (H * 16) / 9);
  const w = Math.floor(base / c.zoom / 2) * 2;
  const h = Math.floor((tall ? (base * 16) / 9 : (base * 9) / 16) / c.zoom / 2) * 2;
  return { w, h, left: (W - w) * c.x, top: (H - h) * c.y };
}

export const isDefaultCrop = (c?: Partial<Crop> | null) => !c || ((c.zoom ?? 1) === 1 && (c.x ?? 0.5) === 0.5 && (c.y ?? 0.5) === 0.5);

export const cropLabel = (c?: Partial<Crop> | null) =>
  isDefaultCrop(c) ? "centro" : `${(c?.zoom ?? 1) > 1 ? `zoom ${(c?.zoom ?? 1).toFixed(1).replace(".", ",")}× · ` : ""}ajustado`;

/** Gira a foto como o agent gira o vídeo (transpose=1 = 90° horário, transpose=2 = anti-horário). */
function rotated(img: HTMLImageElement, rotation: number): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  const side = rotation === 90 || rotation === 270;
  cv.width = side ? img.naturalHeight : img.naturalWidth;
  cv.height = side ? img.naturalWidth : img.naturalHeight;
  const g = cv.getContext("2d")!;
  g.translate(cv.width / 2, cv.height / 2);
  g.rotate((rotation * Math.PI) / 180);
  g.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  return cv;
}

const snapName = (court: string) => `${court.replace(/[^\w.-]+/g, "_")}.jpg`;

export function CropModal({
  device,
  commands,
  onSent,
  court,
  courtName,
  rotation,
  format,
  initial,
  streamHeight,
  onApply,
  onClose,
}: {
  device: DeviceRow;
  commands: DeviceCommand[];
  onSent: () => void;
  court: string;
  courtName: string;
  rotation: number;
  format: ReplayFormat;
  initial?: Partial<Crop> | null;
  /** Altura do vídeo da câmera (da leitura da Pi), pra avisar perda de nitidez. */
  streamHeight?: number;
  onApply: (c: Crop | null) => void;
  onClose: () => void;
}) {
  const [crop, setCrop] = useState<Crop>({ x: initial?.x ?? 0.5, y: initial?.y ?? 0.5, zoom: initial?.zoom ?? 1 });

  /* ---- foto: a mais recente com esta câmera (até 15 min); senão pede uma */
  const [snapId, setSnapId] = useState<string | null>(null);
  const fresh = (c: DeviceCommand) => Date.now() - Date.parse(`${(c.done_at ?? c.created_at).replace(" ", "T")}Z`) < 15 * 60_000;
  const recent = commands.find((c) => c.type === "snapshot" && c.status === "done" && c.files.some((f) => f.name === snapName(court)) && fresh(c));
  const snapCmd = (snapId ? commands.find((c) => c.id === snapId) : undefined) ?? (snapId ? undefined : recent);
  const ask = useMutation({
    mutationFn: () => adminFetch<{ id: string }>(`/devices/${device.id}/commands`, "POST", { type: "snapshot" }),
    onSuccess: (r) => {
      setSnapId(r.id);
      onSent();
    },
  });
  const asked = useRef(false);
  useEffect(() => {
    if (!recent && !asked.current) {
      asked.current = true;
      ask.mutate();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const file = snapCmd?.status === "done" ? snapCmd.files.find((f) => f.name === snapName(court)) : undefined;
  const src = file ? `/admin/devices/${device.id}/commands/${snapCmd!.id}/files/${encodeURIComponent(file.name)}` : null;
  const waiting = ask.isPending || snapCmd?.status === "pending" || snapCmd?.status === "sent";

  const [frame, setFrame] = useState<HTMLCanvasElement | null>(null);
  const [frameUrl, setFrameUrl] = useState("");
  useEffect(() => {
    if (!src) return;
    const img = new Image();
    img.onload = () => {
      const cv = rotated(img, rotation);
      setFrame(cv);
      setFrameUrl(cv.toDataURL("image/jpeg", 0.85));
    };
    img.src = src;
  }, [src, rotation]);

  /* ---- patrocinadores ativos da arena, pra prévia */
  const sponsors = useQuery({
    queryKey: ["sponsors", device.venue_id],
    queryFn: () => adminFetch<{ sponsors: Sponsor[] }>(`/venues/${device.venue_id}/sponsors`),
    enabled: Boolean(device.venue_id),
  });
  const active = (sponsors.data?.sponsors ?? []).filter((s) => s.active && s.image_url);

  /* ---- editor: foto inteira com o quadro arrastável */
  const W = frame?.width ?? 16;
  const H = frame?.height ?? 9;
  const win = windowOf(W, H, crop, format);
  const { h: OUT_H, pw: PREVIEW_W, ph: PREVIEW_H } = OUT[format];
  const wideOut = format === "16:9";
  const stageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ px: number; py: number; left: number; top: number } | null>(null);
  const onDown = (e: ReactPointerEvent) => {
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, left: win.left, top: win.top };
  };
  const onMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    const box = stageRef.current?.getBoundingClientRect();
    if (!d || !box) return;
    const k = W / box.width; // pixels da imagem por pixel da tela
    const left = clamp(d.left + (e.clientX - d.px) * k, 0, W - win.w);
    const top = clamp(d.top + (e.clientY - d.py) * k, 0, H - win.h);
    setCrop((c) => ({ ...c, x: W - win.w > 0 ? round3(left / (W - win.w)) : 0.5, y: H - win.h > 0 ? round3(top / (H - win.h)) : 0.5 }));
  };
  const onUp = () => {
    drag.current = null;
  };

  /* ---- prévia 9:16 */
  const previewRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = previewRef.current;
    if (!cv) return;
    const g = cv.getContext("2d")!;
    g.fillStyle = "#18181b";
    g.fillRect(0, 0, cv.width, cv.height);
    if (frame) g.drawImage(frame, win.left, win.top, win.w, win.h, 0, 0, cv.width, cv.height);
  }, [frame, win.left, win.top, win.w, win.h]);

  // nitidez: pixels reais da câmera na janela (a foto vem reduzida pra 960 de largura)
  const camH = streamHeight || 0;
  const scaleToCam = camH && frame ? (rotation === 90 || rotation === 270 ? camH / frame.width : camH / frame.height) : 0;
  const realWinH = scaleToCam ? win.h * scaleToCam : 0;
  const blur = realWinH ? OUT_H / realWinH : 0;

  const dirty = useMemo(
    () => crop.x !== (initial?.x ?? 0.5) || crop.y !== (initial?.y ?? 0.5) || crop.zoom !== (initial?.zoom ?? 1),
    [crop, initial],
  );

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={`Recorte do replay (${format}) — ${courtName}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            variant="primary"
            disabled={!dirty}
            onClick={() => onApply(isDefaultCrop(crop) ? null : { x: round3(crop.x), y: round3(crop.y), zoom: round3(crop.zoom) })}
          >
            Usar este recorte
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-zinc-400">
          Arraste o quadro sobre a foto da câmera e ajuste o zoom. Vale para os próximos replays desta quadra, depois de <strong>Gravar na Pi</strong>.
        </p>
        <div className={`flex flex-col gap-4 ${wideOut ? "" : "md:flex-row md:items-start"}`}>
          <div className="min-w-0 flex-1">
            <div
              ref={stageRef}
              className="relative w-full overflow-hidden rounded-lg border border-line bg-zinc-900"
              style={{ aspectRatio: `${W} / ${H}` }}
            >
              {frame ? (
                <>
                  <img src={frameUrl} alt={`Foto da câmera da ${courtName}`} className="absolute inset-0 size-full select-none" draggable={false} />
                  {/* escurece o que fica de fora */}
                  <div
                    className="absolute cursor-move touch-none border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]"
                    style={{ left: `${(win.left / W) * 100}%`, top: `${(win.top / H) * 100}%`, width: `${(win.w / W) * 100}%`, height: `${(win.h / H) * 100}%` }}
                    onPointerDown={onDown}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                    role="slider"
                    aria-label="Posição do recorte"
                    aria-valuetext={`x ${Math.round(crop.x * 100)}%, y ${Math.round(crop.y * 100)}%`}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      const step = e.shiftKey ? 0.1 : 0.02;
                      const mv: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
                      const m = mv[e.key];
                      if (!m) return;
                      e.preventDefault();
                      setCrop((c) => ({ ...c, x: round3(clamp(c.x + m[0], 0, 1)), y: round3(clamp(c.y + m[1], 0, 1)) }));
                    }}
                  />
                </>
              ) : (
                <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-zinc-400">
                  {waiting ? (
                    <>
                      <Spinner className="size-4" /> Tirando foto da câmera…
                    </>
                  ) : snapCmd?.status === "failed" || (snapCmd?.status === "done" && !file) ? (
                    "A Pi não conseguiu a foto desta câmera."
                  ) : (
                    "Sem foto."
                  )}
                </div>
              )}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <label className="flex flex-1 items-center gap-2 text-sm text-zinc-300">
                Zoom
                <input
                  type="range"
                  min={1}
                  max={MAX_ZOOM}
                  step={0.05}
                  value={crop.zoom}
                  onChange={(e) => setCrop((c) => ({ ...c, zoom: Number(e.target.value) }))}
                  className="flex-1 accent-white"
                  aria-label="Zoom"
                />
                <span className="w-12 text-right font-mono text-xs">{crop.zoom.toFixed(2).replace(".", ",")}×</span>
              </label>
              <Button size="sm" variant="ghost" onClick={() => setCrop({ x: 0.5, y: 0.5, zoom: 1 })} disabled={isDefaultCrop(crop)}>
                <RotateCcw className="size-3.5" /> Centro, sem zoom
              </Button>
              <Button size="sm" variant="ghost" loading={ask.isPending} disabled={waiting} onClick={() => ask.mutate()}>
                <Camera className="size-3.5" /> Foto nova
              </Button>
            </div>
            {snapCmd?.status === "done" && file && (
              <p className="mt-1 text-xs text-zinc-500">Foto de {ago(snapCmd.done_at ?? snapCmd.created_at)}.</p>
            )}
            {blur > BLUR_AT && (
              <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-300">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                Com esse zoom a câmera ({camH}p) entrega só {Math.round(realWinH)} linhas para as 960 do replay: a imagem fica borrada. Diminua o zoom ou use
                a câmera em resolução maior.
              </p>
            )}
            {ask.error && <ErrorNote>{errorText(ask.error)}</ErrorNote>}
          </div>

          <div className="flex shrink-0 flex-col items-center gap-1.5">
            <div className="relative overflow-hidden rounded-lg border border-line" style={{ width: PREVIEW_W, height: PREVIEW_H }}>
              <canvas ref={previewRef} width={PREVIEW_W * 2} height={PREVIEW_H * 2} className="size-full" />
              {active.map((s) => (
                <img
                  key={s.id}
                  src={s.image_url!}
                  alt={s.name}
                  className="pointer-events-none absolute"
                  style={
                    wideOut
                      ? { left: s.x16 * PREVIEW_W, top: s.y16 * PREVIEW_H, width: s.w16 * PREVIEW_W }
                      : { left: s.x * PREVIEW_W, top: s.y * PREVIEW_H, width: s.w * PREVIEW_W }
                  }
                />
              ))}
            </div>
            <p className="text-xs text-zinc-500">Prévia do replay{active.length ? " com os patrocinadores" : ""}</p>
          </div>
        </div>
      </div>
    </Modal>
  );
}
