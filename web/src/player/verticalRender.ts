import { BlobSource, BufferTarget, Conversion, Input, MP4, Mp4OutputFormat, Output } from "mediabunny";
import { BITRATE, logosFor, TALL_H, TALL_W, type Job } from "./vertical";

async function download(url: string, signal: AbortSignal): Promise<Blob> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.blob();
}

/** Lê o trecho, redesenha cada quadro em pé com as logos e grava um MP4 novo. O som, se tiver, vai como está. */
export async function render({ src, x, logos, slow }: Job, signal: AbortSignal, onProgress: (p: number) => void): Promise<Blob> {
  const [blob, images] = await Promise.all([
    download(src, signal),
    // logo que não abre fica de fora; o vídeo sai do mesmo jeito
    Promise.all(logosFor(x, logos).map(async (l) => ({ ...l, img: await download(l.image_url, signal).then(createImageBitmap).catch(() => null) }))),
  ]);
  const input = new Input({ source: new BlobSource(blob), formats: [MP4] });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const canvas = new OffscreenCanvas(TALL_W, TALL_H);
  const ctx = canvas.getContext("2d", { alpha: false })!;
  ctx.imageSmoothingQuality = "high";
  try {
    const conversion = await Conversion.init({
      input,
      output,
      video: {
        codec: "avc",
        // câmera lenta tem metade dos quadros por segundo
        bitrate: slow ? BITRATE * 0.6 : BITRATE,
        forceTranscode: true,
        processedWidth: TALL_W,
        processedHeight: TALL_H,
        process: (frame) => {
          const h = frame.displayHeight;
          const w = Math.min(frame.displayWidth, (h * TALL_W) / TALL_H);
          frame.draw(ctx, (frame.displayWidth - w) * x, 0, w, h, 0, 0, TALL_W, TALL_H);
          for (const l of images) if (l.img) ctx.drawImage(l.img, l.x * TALL_W, l.y * TALL_H, l.w * TALL_W, (l.w * TALL_W) / l.ratio);
          return canvas;
        },
      },
    });
    if (!conversion.isValid) throw new Error("vídeo que esse aparelho não consegue refazer");
    conversion.onProgress = onProgress;
    signal.throwIfAborted();
    signal.addEventListener("abort", () => void conversion.cancel(), { once: true });
    await conversion.execute();
  } finally {
    input.dispose();
    images.forEach((l) => l.img?.close());
  }
  return new Blob([output.target.buffer!], { type: "video/mp4" });
}
