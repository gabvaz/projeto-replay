/*
 * Vídeo em pé (9:16, pra Stories) a partir do replay deitado. É refeito no próprio aparelho, com o chip de
 * vídeo dele (WebCodecs): sem custo de servidor e sem passar pela Pi. A biblioteca (`mediabunny`, em
 * verticalRender.ts) só é baixada quando a pessoa pede. O corte tira as logos gravadas no vídeo deitado; elas voltam por cima, na
 * posição que a arena configurou pro formato em pé.
 */

/** Logo que a arena põe no vídeo. Posições em fração do quadro: em pé (x/y/w) e deitado (x16/y16/w16). */
export type VideoLogo = { image_url: string; ratio: number; x: number; y: number; w: number; x16: number; y16: number; w16: number };

export const TALL_W = 720;
export const TALL_H = 1280;
export const BITRATE = 4_000_000;

/** Largura do pedaço em pé, em fração do vídeo deitado. */
export const TALL_SHARE = 9 / 16 / (16 / 9);

/** Começo do pedaço que aparece, em fração da largura. `x`: 0 = esquerda da quadra, 1 = direita. */
export const cropFrom = (x: number) => (1 - TALL_SHARE) * x;

/** Logos pra desenhar por cima. A que já aparece inteira no pedaço escolhido está gravada no vídeo: não repete. */
export function logosFor(x: number, logos: VideoLogo[]): VideoLogo[] {
  const from = cropFrom(x) - 0.005;
  const to = cropFrom(x) + TALL_SHARE + 0.005;
  return logos.filter((l) => l.x16 < from || l.x16 + l.w16 > to);
}

let support: Promise<boolean> | null = null;
/** O aparelho consegue refazer o vídeo? (iPhone: iOS 16.4 ou mais novo.) */
export const canMakeVertical = () => (support ??= checkSupport());
async function checkSupport(): Promise<boolean> {
  if (typeof VideoEncoder === "undefined" || typeof VideoDecoder === "undefined" || typeof OffscreenCanvas === "undefined") return false;
  try {
    const { supported } = await VideoEncoder.isConfigSupported({ codec: "avc1.640028", width: TALL_W, height: TALL_H, bitrate: BITRATE, framerate: 30 });
    return Boolean(supported);
  } catch {
    return false;
  }
}

export type Maker = {
  /** Faz uma vez só: Enviar e Salvar usam o mesmo arquivo. `onProgress`: 0 a 1. */
  make: (onProgress: (p: number) => void) => Promise<Blob>;
  cancel: () => void;
};

export type Job = { src: string; x: number; logos: VideoLogo[]; slow: boolean };

export function verticalMaker(job: Job): Maker {
  const listeners = new Set<(p: number) => void>();
  const abort = new AbortController();
  let running: Promise<Blob> | null = null;
  return {
    make(onProgress) {
      listeners.add(onProgress);
      running ??= import("./verticalRender")
        .then(({ render }) => render(job, abort.signal, (p) => listeners.forEach((l) => l(p))))
        .catch((err) => {
          running = null; // o próximo toque tenta de novo
          throw err;
        });
      return running.finally(() => listeners.delete(onProgress));
    },
    cancel: () => abort.abort(),
  };
}
