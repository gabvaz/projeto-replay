import { useEffect, useRef, useState, type ReactNode } from "react";

/** Faixa que gruda no topo; só ganha fundo quando está grudada (parada no lugar, ela é parte da página). */
export function StickyBar({ children }: { children: ReactNode }) {
  const mark = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const seen = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && e.boundingClientRect.top < 0));
    seen.observe(mark.current!);
    return () => seen.disconnect();
  }, []);
  return (
    <>
      <div ref={mark} />
      <div className={`sticky top-0 z-20 -mx-4 flex items-center gap-1.5 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2 pl-4 ${stuck ? "bg-ink" : ""}`}>{children}</div>
    </>
  );
}
