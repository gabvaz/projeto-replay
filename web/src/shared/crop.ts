import type { ReplayFormat } from "./sponsors";

/**
 * Contas do recorte do replay, iguais às do agent (`storyFilter` em edge/agent.mjs): janela = maior do formato
 * que cabe na imagem ÷ zoom, posição x/y de 0 a 1. Usadas no painel (admin2/crop.tsx) e no portal da arena.
 */

export type Crop = { x: number; y: number; zoom: number };

/** Altura do replay por formato. */
export const OUT_H = { "9:16": 960, "16:9": 720 } as const;
export const MAX_ZOOM = 2;
/** Mais que isso de ampliação (pixels do replay ÷ pixels da câmera) e o replay fica visivelmente borrado. */
export const BLUR_AT = 1.9;

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Janela do formato em pixels da imagem (já girada), igual ao ffmpeg. */
export function windowOf(W: number, H: number, c: Crop, format: ReplayFormat) {
  const tall = format === "9:16";
  const base = tall ? Math.min(W, (H * 9) / 16) : Math.min(W, (H * 16) / 9);
  const w = Math.floor(base / c.zoom / 2) * 2;
  const h = Math.floor((tall ? (base * 16) / 9 : (base * 9) / 16) / c.zoom / 2) * 2;
  return { w, h, left: (W - w) * c.x, top: (H - h) * c.y };
}

/** Posição 0–1 a partir do canto da janela em pixels (sem folga = centro). */
export const cropAt = (W: number, H: number, w: number, h: number, left: number, top: number) => ({
  x: W - w > 1 ? round3(clamp(left, 0, W - w) / (W - w)) : 0.5,
  y: H - h > 1 ? round3(clamp(top, 0, H - h) / (H - h)) : 0.5,
});

export const isDefaultCrop = (c?: Partial<Crop> | null) => !c || ((c.zoom ?? 1) === 1 && (c.x ?? 0.5) === 0.5 && (c.y ?? 0.5) === 0.5);

export const cropLabel = (c?: Partial<Crop> | null) =>
  isDefaultCrop(c) ? "centro" : `${(c?.zoom ?? 1) > 1 ? `zoom ${(c?.zoom ?? 1).toFixed(1).replace(".", ",")}× · ` : ""}ajustado`;

/** Gira a foto como o agent gira o vídeo (transpose=1 = 90° horário, transpose=2 = anti-horário). */
export function rotated(img: HTMLImageElement, rotation: number): HTMLCanvasElement {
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

/** Ampliação do replay em relação aos pixels reais da câmera (a foto vem reduzida); 0 = não dá pra saber. */
export function blurOf(winH: number, W: number, H: number, rotation: number, streamHeight: number | null | undefined, format: ReplayFormat) {
  if (!streamHeight) return 0;
  const real = winH * (rotation === 90 || rotation === 270 ? streamHeight / W : streamHeight / H);
  return real ? OUT_H[format] / real : 0;
}
