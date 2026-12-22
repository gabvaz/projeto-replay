import { useEffect, useRef, useState } from "react";

/** 7.4 → "0:07". */
export const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s + 0.05));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

/** Duração, tocando ou não, e o tempo (em segundos inteiros: o que muda na tela) do vídeo da vez. */
export function useVideo(el: HTMLVideoElement | null) {
  const [state, set] = useState({ duration: 0, playing: false, second: 0 });
  useEffect(() => {
    if (!el) return;
    const read = () => {
      const next = { duration: Number.isFinite(el.duration) ? el.duration : 0, playing: !el.paused, second: Math.floor(el.currentTime + 0.05) };
      set((s) => (s.duration === next.duration && s.playing === next.playing && s.second === next.second ? s : next));
    };
    read();
    const events = ["loadedmetadata", "durationchange", "play", "pause", "timeupdate", "seeking", "seeked"];
    events.forEach((e) => el.addEventListener(e, read));
    return () => events.forEach((e) => el.removeEventListener(e, read));
  }, [el]);
  return state;
}

/** Chama `paint(instante)` a cada quadro da tela enquanto toca, e a cada mudança quando parado. */
export function usePlayhead(el: HTMLVideoElement | null, paint: (time: number) => void) {
  const fn = useRef(paint);
  fn.current = paint;
  useEffect(() => {
    if (!el) return;
    let raf = 0;
    const loop = () => {
      fn.current(el.currentTime);
      raf = el.paused ? 0 : requestAnimationFrame(loop);
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(loop);
    };
    loop();
    const events = ["play", "seeking", "seeked", "timeupdate", "loadedmetadata"];
    events.forEach((e) => el.addEventListener(e, kick));
    return () => {
      cancelAnimationFrame(raf);
      events.forEach((e) => el.removeEventListener(e, kick));
    };
  }, [el]);
}

/**
 * Ir pra um instante enquanto o dedo arrasta: um pedido por vez. Sem isso, cada pixel vira uma busca nova
 * e o vídeo só mostra a imagem quando o dedo para.
 */
export function useSeek(el: HTMLVideoElement | null) {
  const want = useRef<number | null>(null);
  useEffect(() => {
    want.current = null;
    if (!el) return;
    const onSeeked = () => {
      const t = want.current;
      want.current = null;
      if (t !== null && Math.abs(t - el.currentTime) > 0.02) el.currentTime = t;
    };
    el.addEventListener("seeked", onSeeked);
    return () => el.removeEventListener("seeked", onSeeked);
  }, [el]);
  return (t: number) => {
    if (!el) return;
    // no fim exato o vídeo "termina" e volta pro começo
    const to = Math.min(Math.max(0, t), Math.max(0, (el.duration || t) - 0.05));
    if (el.seeking) want.current = to;
    else el.currentTime = to;
  };
}

/** Pausa enquanto arrasta; ao soltar, continua tocando se estava tocando. */
export function useHold(el: HTMLVideoElement | null, onHold: (holding: boolean) => void) {
  const was = useRef(false);
  return {
    start: () => {
      if (!el) return;
      was.current = !el.paused;
      onHold(true);
      el.pause();
    },
    end: () => {
      onHold(false);
      if (el && was.current) void el.play().catch(() => {});
    },
  };
}
