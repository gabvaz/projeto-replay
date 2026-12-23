/*
 * Preparar a logo (da arena ou de patrocinador) no navegador: tira o fundo liso, acha onde está o desenho,
 * encaixa na moldura e gera o PNG final. O servidor só recebe o resultado (o Worker não processa imagem).
 */

export type Shape = "square" | "rect" | "wide";
export type Edit = { shape: Shape; zoom: number; x: number; y: number; bg: "plate" | "none" };

export const SHAPES: { id: Shape; label: string; w: number; h: number }[] = [
  { id: "square", label: "Quadrada", w: 480, h: 480 },
  { id: "rect", label: "Média", w: 600, h: 400 },
  { id: "wide", label: "Larga", w: 750, h: 250 },
];
export const shapeOf = (id: Shape) => SHAPES.find((s) => s.id === id)!;

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 4;
/** Lado maior da imagem de trabalho: sobra pra logo e não pesa no celular. */
const WORK_MAX = 1000;
/** Canto arredondado do fundo, em relação ao lado menor. */
const RADIUS = 0.14;

type Box = { x: number; y: number; w: number; h: number };
export type Art = {
  full: HTMLCanvasElement;
  /** Sem o fundo liso; null = a imagem não tem fundo liso pra tirar (foto) ou já é transparente. */
  cut: HTMLCanvasElement | null;
  transparent: boolean;
  /** Foto: preenche a moldura inteira, sem margem. */
  photo: boolean;
  /** Cor do fundo: a da própria imagem quando é lisa; senão branco. */
  plate: string;
  plateWhite: boolean;
  /** Desenho claro (some em fundo branco). */
  light: boolean;
  box: Box;
};

function canvas(w: number, h: number) {
  const cv = document.createElement("canvas");
  cv.width = Math.max(1, Math.round(w));
  cv.height = Math.max(1, Math.round(h));
  return cv;
}
const ctx = (cv: HTMLCanvasElement, read = false) => cv.getContext("2d", { willReadFrequently: read })!;

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("invalid_image"));
    img.src = src;
  });
}

export async function openImage(file: Blob): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const k = Math.min(1, WORK_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = canvas(img.naturalWidth * k, img.naturalHeight * k);
    const g = ctx(cv, true);
    g.imageSmoothingQuality = "high";
    g.drawImage(img, 0, 0, cv.width, cv.height);
    return cv;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const HARD = 28; // diferença de cor que ainda é fundo
const SOFT = 96; // até aqui é borda suavizada: vira meio transparente

export function analyze(full: HTMLCanvasElement): Art {
  const W = full.width;
  const H = full.height;
  const px = ctx(full, true).getImageData(0, 0, W, H);
  const d = px.data;
  const n = W * H;

  let clear = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 200) clear++;
  const transparent = clear > n * 0.02;

  // fundo liso: quase toda a borda da imagem tem a mesma cor
  const edge: number[] = [];
  for (let x = 0; x < W; x++) edge.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) edge.push(y * W, y * W + W - 1);
  const median = (c: number) => edge.map((i) => d[i * 4 + c]).sort((a, b) => a - b)[edge.length >> 1];
  const bg = [median(0), median(1), median(2)];
  const far = (i: number) => Math.max(Math.abs(d[i * 4] - bg[0]), Math.abs(d[i * 4 + 1] - bg[1]), Math.abs(d[i * 4 + 2] - bg[2]));
  const flat = !transparent && edge.filter((i) => far(i) <= HARD).length > edge.length * 0.8;

  let cut: HTMLCanvasElement | null = null;
  let out = d;
  if (flat) {
    // 1 = fundo ligado à borda; depois, os miolos pequenos (dentro de letras) também saem
    const mark = new Uint8Array(n);
    const queue = new Int32Array(n); // no fim de cada enchente, queue[0..tamanho] = os pixels dela
    const flood = (seeds: number[]) => {
      let end = 0;
      const push = (j: number) => {
        if (!mark[j] && far(j) <= HARD) {
          mark[j] = 1;
          queue[end++] = j;
        }
      };
      seeds.forEach(push);
      for (let at = 0; at < end; at++) {
        const i = queue[at];
        const x = i % W;
        if (x > 0) push(i - 1);
        if (x < W - 1) push(i + 1);
        if (i >= W) push(i - W);
        if (i < n - W) push(i + W);
      }
      return end;
    };
    const outside = flood(edge);
    const small = (n - outside) * 0.03;
    for (let i = 0; i < n; i++) {
      if (mark[i] || far(i) > HARD) continue;
      const size = flood([i]);
      if (size >= small) for (let q = 0; q < size; q++) mark[queue[q]] = 3; // área grande faz parte do desenho
    }
    const img = new ImageData(new Uint8ClampedArray(d), W, H);
    out = img.data;
    for (let i = 0; i < n; i++) {
      if (mark[i] === 1) {
        out[i * 4 + 3] = 0;
        continue;
      }
      const f = far(i);
      if (f >= SOFT || mark[i] === 3) continue;
      const x = i % W;
      const near = (x > 0 && mark[i - 1] === 1) || (x < W - 1 && mark[i + 1] === 1) || (i >= W && mark[i - W] === 1) || (i < n - W && mark[i + W] === 1);
      if (!near) continue;
      const a = Math.max(0.08, (f - HARD) / (SOFT - HARD));
      for (let c = 0; c < 3; c++) out[i * 4 + c] = (d[i * 4 + c] - bg[c] * (1 - a)) / a;
      out[i * 4 + 3] = a * 255;
    }
    cut = canvas(W, H);
    ctx(cut).putImageData(img, 0, 0);
  }

  // onde está o desenho, e se ele é claro
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  let lum = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (out[i * 4 + 3] < 24) continue;
    const x = i % W;
    const y = (i / W) | 0;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    lum += out[i * 4] * 0.299 + out[i * 4 + 1] * 0.587 + out[i * 4 + 2] * 0.114;
    count++;
  }
  const box = x1 < 0 ? { x: 0, y: 0, w: W, h: H } : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  const plateWhite = !flat || Math.min(...bg) > 232;
  return {
    full,
    cut,
    transparent,
    photo: !flat && !transparent,
    plate: plateWhite ? "#ffffff" : `rgb(${bg.join(",")})`,
    plateWhite,
    light: count > 0 && lum / count > 205,
    box,
  };
}

export function defaultEdit(art: Art): Edit {
  const ratio = art.box.w / art.box.h;
  return {
    shape: ratio < 1.25 ? "square" : ratio < 2.3 ? "rect" : "wide",
    zoom: 1,
    x: 0,
    y: 0,
    bg: art.transparent && art.light ? "none" : "plate",
  };
}

/** O ajuste guardado no servidor pode ser de outra versão: só aproveita o que faz sentido. */
export function readEdit(raw: Record<string, unknown> | null | undefined, art: Art): Edit {
  const base = defaultEdit(art);
  if (!raw) return base;
  const num = (v: unknown, lo: number, hi: number, or: number) => (typeof v === "number" && v >= lo && v <= hi ? v : or);
  return {
    shape: SHAPES.some((s) => s.id === raw.shape) ? (raw.shape as Shape) : base.shape,
    zoom: num(raw.zoom, ZOOM_MIN, ZOOM_MAX, base.zoom),
    x: num(raw.x, -3, 3, base.x),
    y: num(raw.y, -3, 3, base.y),
    bg: raw.bg === "none" || raw.bg === "plate" ? raw.bg : base.bg,
  };
}

/** Zoom 1 = o desenho cabe inteiro na moldura com respiro (foto: preenche). x/y = deslocamento em frações da moldura. */
function place(art: Art, e: Edit, fw: number, fh: number) {
  const pad = art.photo ? 0 : e.bg === "plate" ? 0.09 : 0.02;
  const kx = (fw * (1 - 2 * pad)) / art.box.w;
  const ky = (fh * (1 - 2 * pad)) / art.box.h;
  const k = (art.photo ? Math.max(kx, ky) : Math.min(kx, ky)) * e.zoom;
  return {
    k,
    left: fw * (0.5 + e.x) - (art.box.x + art.box.w / 2) * k,
    top: fh * (0.5 + e.y) - (art.box.y + art.box.h / 2) * k,
  };
}

/** Não deixa o desenho sumir da moldura. */
export function clampEdit(art: Art, e: Edit): Edit {
  const f = shapeOf(e.shape);
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, e.zoom));
  const { k } = place(art, { ...e, zoom }, f.w, f.h);
  const mx = 0.5 + (art.box.w * k) / f.w / 2 - 0.12;
  const my = 0.5 + (art.box.h * k) / f.h / 2 - 0.12;
  const r = (v: number, m: number) => Math.round(Math.min(m, Math.max(-m, v)) * 1000) / 1000;
  return { ...e, zoom: Math.round(zoom * 100) / 100, x: r(e.x, mx), y: r(e.y, my) };
}

function frame(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, Math.min(w, h) * RADIUS);
}

/** Desenha a moldura pronta em (x, y); `ghost` mostra apagado o que ficou de fora. */
export function draw(g: CanvasRenderingContext2D, art: Art, e: Edit, x: number, y: number, w: number, h: number, ghost = false) {
  const p = place(art, e, w, h);
  // no fundo branco usa a versão sem fundo, pra não aparecer o quadrado de um branco levemente diferente
  const src = e.bg === "none" || art.plateWhite ? (art.cut ?? art.full) : art.full;
  g.imageSmoothingQuality = "high";
  const paint = () => g.drawImage(src, x + p.left, y + p.top, src.width * p.k, src.height * p.k);
  if (ghost) {
    g.globalAlpha = 0.28;
    paint();
    g.globalAlpha = 1;
  }
  g.save();
  frame(g, x, y, w, h);
  g.clip();
  if (e.bg === "plate") {
    g.fillStyle = art.plate;
    g.fillRect(x, y, w, h);
  } else if (ghost) g.clearRect(x, y, w, h);
  paint();
  g.restore();
}

/** Sem fundo: corta a sobra transparente, senão a logo fica longe do canto no vídeo. */
function trim(cv: HTMLCanvasElement): HTMLCanvasElement {
  const { width: W, height: H } = cv;
  const d = ctx(cv, true).getImageData(0, 0, W, H).data;
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < W * H; i++) {
    if (d[i * 4 + 3] < 16) continue;
    const x = i % W;
    const y = (i / W) | 0;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) return cv;
  const out = canvas(x1 - x0 + 1, y1 - y0 + 1);
  ctx(out).drawImage(cv, -x0, -y0);
  return out;
}

export function render(art: Art, e: Edit, scale = 1): HTMLCanvasElement {
  const f = shapeOf(e.shape);
  const cv = canvas(f.w * scale, f.h * scale);
  draw(ctx(cv, true), art, e, 0, 0, cv.width, cv.height);
  return e.bg === "none" ? trim(cv) : cv;
}

const blobOf = (cv: HTMLCanvasElement, type: string, q?: number) =>
  new Promise<Blob>((resolve, reject) => cv.toBlob((b) => (b ? resolve(b) : reject(new Error("invalid_image"))), type, q));

/** PNG final, reduzido até caber no limite do servidor. */
export async function exportPng(art: Art, e: Edit, max = 480_000): Promise<Blob> {
  for (const s of [1, 0.8, 0.62, 0.48, 0.36]) {
    const b = await blobOf(render(art, e, s), "image/png");
    if (b.size <= max) return b;
  }
  throw new Error("image_too_large");
}

/** Imagem de trabalho pra guardar no servidor e reajustar depois. */
export async function exportSource(art: Art, max = 2_900_000): Promise<Blob> {
  const png = await blobOf(art.full, "image/png");
  if (png.size <= max) return png;
  if (art.transparent) throw new Error("image_too_large");
  return blobOf(art.full, "image/jpeg", 0.92);
}

export const toBase64 = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
