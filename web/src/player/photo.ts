/** Foto do lance: o quadro que está na tela, só com o pedaço que aparece quando tem zoom. */
export async function capturePhoto(video: HTMLVideoElement): Promise<Blob> {
  const area = (video.closest("article") ?? video).getBoundingClientRect();
  const box = video.getBoundingClientRect();
  const left = Math.max(0, area.left - box.left) / box.width;
  const top = Math.max(0, area.top - box.top) / box.height;
  const right = Math.min(box.width, area.right - box.left) / box.width;
  const bottom = Math.min(box.height, area.bottom - box.top) / box.height;
  const w = (right - left) * video.videoWidth;
  const h = (bottom - top) * video.videoHeight;
  // com zoom o pedaço é pequeno: aumenta pra não chegar miúdo no WhatsApp
  const scale = Math.max(1, 1280 / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d", { alpha: false })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(video, left * video.videoWidth, top * video.videoHeight, w, h, 0, 0, canvas.width, canvas.height);
  return new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("foto vazia"))), "image/jpeg", 0.92));
}
