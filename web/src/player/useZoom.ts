import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/*
 * Zoom no vídeo do replay. A regra que evita a confusão com a troca de lance: com a imagem no tamanho
 * normal, um dedo arrastando troca de lance; com zoom (ou com dois dedos), o gesto é só do vídeo e a
 * pilha fica travada até o zoom voltar ao normal.
 *
 * Gestos: pinça, dois toques (liga/desliga no ponto tocado), arrastar com zoom; no computador, Ctrl+roda
 * (ou pinça do touchpad), roda com zoom ligado e arrastar com o mouse. O botão da barra passa por ZOOM_STEPS.
 * O transform vai direto no elemento (sem render do React a cada movimento).
 */

export const ZOOM_MAX = 5;
export const ZOOM_STEPS = [1, 2, 3];
const DOUBLE_TAP_ZOOM = 2.5;
const DOUBLE_TAP_MS = 260;
const SLOP_PX = 8;

type View = { s: number; x: number; y: number };
type Point = { x: number; y: number };

const HOME: View = { s: 1, x: 0, y: 0 };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type ZoomApi = { cycle: () => void; reset: () => void };

type Options = {
  /** Área visível do lance (recebe os gestos). */
  stage: RefObject<HTMLElement | null>;
  /** Quadro do vídeo (recebe o transform). */
  frame: RefObject<HTMLElement | null>;
  enabled: boolean;
  /** Zoom mudou; `locked` = a pilha de lances não pode rolar agora. */
  onChange: (scale: number, locked: boolean) => void;
  /** Um toque simples no vídeo. */
  onTap: () => void;
};

export function useZoom({ stage, frame, enabled, onChange, onTap }: Options): ZoomApi {
  const view = useRef<View>(HOME);
  const cb = useRef({ onChange, onTap });
  cb.current = { onChange, onTap };
  const [api] = useState<ZoomApi>(() => ({ cycle: () => {}, reset: () => {} }));

  /** Aplica, sem deixar a imagem sair da área (sobra só anda até a borda). */
  const apply = useCallback(
    (v: View, { animate = false, gesture = false } = {}) => {
      const st = stage.current;
      const fr = frame.current;
      if (!st || !fr) return;
      const s = clamp(v.s, 1, ZOOM_MAX);
      const limX = Math.max(0, (fr.offsetWidth * s - st.clientWidth) / 2);
      const limY = Math.max(0, (fr.offsetHeight * s - st.clientHeight) / 2);
      const next = s === 1 ? HOME : { s, x: clamp(v.x, -limX, limX), y: clamp(v.y, -limY, limY) };
      view.current = next;
      fr.style.transition = animate ? "transform 180ms ease-out" : "none";
      fr.style.transform = s === 1 ? "" : `translate(${next.x}px, ${next.y}px) scale(${s})`;
      // com zoom, nenhum gesto é do navegador (rolar a pilha, zoom da página)
      st.style.touchAction = s === 1 ? "" : "none";
      cb.current.onChange(s, gesture || s > 1);
    },
    [stage, frame],
  );

  /** Zoom mantendo parado o ponto `p` (relativo ao centro da área). */
  const zoomAt = useCallback(
    (s: number, p: Point, opts?: { animate?: boolean; gesture?: boolean }) => {
      const v = view.current;
      const to = clamp(s, 1, ZOOM_MAX);
      apply({ s: to, x: p.x - ((p.x - v.x) / v.s) * to, y: p.y - ((p.y - v.y) / v.s) * to }, opts);
    },
    [apply],
  );

  api.reset = () => {
    if (view.current.s !== 1) apply(HOME, { animate: true });
  };
  api.cycle = () => {
    const next = ZOOM_STEPS.find((z) => z > view.current.s + 0.05) ?? 1;
    zoomAt(next, { x: 0, y: 0 }, { animate: true });
  };

  // saiu do lance: volta ao tamanho normal
  useEffect(() => {
    if (!enabled && view.current.s !== 1) {
      view.current = HOME;
      if (frame.current) frame.current.style.transform = "";
      if (stage.current) stage.current.style.touchAction = "";
    }
  }, [enabled, frame, stage]);

  useEffect(() => {
    const st = stage.current;
    if (!st || !enabled) return;

    const local = (x: number, y: number): Point => {
      const r = st.getBoundingClientRect();
      return { x: x - r.left - r.width / 2, y: y - r.top - r.height / 2 };
    };
    const mid = (t: TouchList): Point => local((t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

    let pinch: { d: number; m: Point; v: View } | null = null;
    let drag: { x: number; y: number; v: View } | null = null;
    let moved = false;
    let lastTap: { at: number; x: number; y: number } | null = null;
    let tapTimer = 0;

    const startPinch = (e: TouchEvent) => {
      pinch = { d: dist(e.touches), m: mid(e.touches), v: view.current };
      drag = null;
      moved = true;
      cb.current.onChange(view.current.s, true); // trava a pilha já no começo da pinça
    };
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        startPinch(e);
      } else if (e.touches.length === 1) {
        moved = false;
        const t = e.touches[0];
        drag = { x: t.clientX, y: t.clientY, v: view.current };
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();
        if (!pinch) startPinch(e);
        const p = pinch!;
        const m = mid(e.touches);
        const s = clamp((p.v.s * dist(e.touches)) / p.d, 1, ZOOM_MAX);
        // o ponto da imagem que estava entre os dedos continua entre eles
        apply({ s, x: m.x - ((p.m.x - p.v.x) / p.v.s) * s, y: m.y - ((p.m.y - p.v.y) / p.v.s) * s }, { gesture: true });
      } else if (drag) {
        const t = e.touches[0];
        const dx = t.clientX - drag.x;
        const dy = t.clientY - drag.y;
        if (Math.hypot(dx, dy) > SLOP_PX) moved = true;
        if (view.current.s > 1) {
          if (e.cancelable) e.preventDefault();
          if (moved) apply({ s: drag.v.s, x: drag.v.x + dx, y: drag.v.y + dy });
        }
      }
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (pinch && e.touches.length < 2) {
        pinch = null;
        if (view.current.s < 1.08) apply(HOME, { animate: true });
        else apply(view.current);
        // sobrou um dedo: continua arrastando dali, sem pulo
        const t = e.touches[0];
        drag = t ? { x: t.clientX, y: t.clientY, v: view.current } : null;
        return;
      }
      if (e.touches.length === 0) drag = null;
    };

    // toque/clique: um = tocar/pausar; dois = zoom no ponto
    const onClick = (e: MouseEvent) => {
      if (moved) {
        moved = false;
        return;
      }
      const now = performance.now();
      if (lastTap && now - lastTap.at < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
        window.clearTimeout(tapTimer);
        lastTap = null;
        if (view.current.s > 1) apply(HOME, { animate: true });
        else zoomAt(DOUBLE_TAP_ZOOM, local(e.clientX, e.clientY), { animate: true });
        return;
      }
      lastTap = { at: now, x: e.clientX, y: e.clientY };
      window.clearTimeout(tapTimer);
      tapTimer = window.setTimeout(() => cb.current.onTap(), DOUBLE_TAP_MS);
    };

    const onMouseDown = (e: MouseEvent) => {
      moved = false;
      if (e.button !== 0 || view.current.s === 1) return;
      e.preventDefault();
      const from = { x: e.clientX, y: e.clientY, v: view.current };
      const move = (m: MouseEvent) => {
        const dx = m.clientX - from.x;
        const dy = m.clientY - from.y;
        if (Math.hypot(dx, dy) > 3) moved = true;
        apply({ s: from.v.s, x: from.v.x + dx, y: from.v.y + dy });
      };
      const up = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && view.current.s === 1) return; // roda normal: troca de lance
      e.preventDefault();
      zoomAt(view.current.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), local(e.clientX, e.clientY));
    };
    const onResize = () => apply(view.current); // girou o celular: a imagem continua dentro da área
    // Safari: a pinça também dispara o zoom da página
    const onGesture = (e: Event) => e.preventDefault();

    st.addEventListener("touchstart", onTouchStart, { passive: false });
    st.addEventListener("touchmove", onTouchMove, { passive: false });
    st.addEventListener("touchend", onTouchEnd);
    st.addEventListener("touchcancel", onTouchEnd);
    st.addEventListener("click", onClick);
    st.addEventListener("mousedown", onMouseDown);
    st.addEventListener("wheel", onWheel, { passive: false });
    st.addEventListener("gesturestart", onGesture);
    window.addEventListener("resize", onResize);
    return () => {
      window.clearTimeout(tapTimer);
      st.removeEventListener("touchstart", onTouchStart);
      st.removeEventListener("touchmove", onTouchMove);
      st.removeEventListener("touchend", onTouchEnd);
      st.removeEventListener("touchcancel", onTouchEnd);
      st.removeEventListener("click", onClick);
      st.removeEventListener("mousedown", onMouseDown);
      st.removeEventListener("wheel", onWheel);
      st.removeEventListener("gesturestart", onGesture);
      window.removeEventListener("resize", onResize);
    };
  }, [enabled, apply, zoomAt, stage]);

  return api;
}
