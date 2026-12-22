import { useEffect, useRef, useState } from "react";

type Props = {
  /** Horas com replay (mais nova primeiro) e quantos em cada. */
  hours: { hour: number; count: number }[];
};

export const hourId = (h: number) => `h${String(h).padStart(2, "0")}`;

/**
 * Atalhos por hora, fixos embaixo do cabeçalho: quase todo mundo lembra mais ou menos a que horas jogou.
 * Tocar numa hora rola até ela; rolando, a hora da vez fica marcada.
 */
export function HourBar({ hours }: Props) {
  const [active, setActive] = useState<number | null>(null);
  const rail = useRef<HTMLDivElement>(null);
  const clicked = useRef<number | null>(null);

  // hora da vez: a última seção cujo topo já passou da barra
  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        let cur: number | null = null;
        for (const { hour } of hours) {
          const el = document.getElementById(hourId(hour));
          if (el && el.getBoundingClientRect().top < 140) cur = hour;
        }
        // no fim da página as últimas horas não chegam ao topo: vale a que foi tocada, se estiver na tela
        const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
        const picked = clicked.current !== null ? document.getElementById(hourId(clicked.current)) : null;
        if (atBottom && picked && picked.getBoundingClientRect().top < window.innerHeight) cur = clicked.current;
        setActive(cur);
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
    };
  }, [hours]);

  // mantém o atalho da vez visível na faixa (rolagem só horizontal, sem mexer na página)
  useEffect(() => {
    if (active === null || !rail.current) return;
    const chip = rail.current.querySelector<HTMLElement>(`[data-hour="${active}"]`);
    if (!chip) return;
    const r = rail.current;
    r.scrollTo({ left: chip.offsetLeft - r.clientWidth / 2 + chip.clientWidth / 2, behavior: "smooth" });
  }, [active]);

  if (!hours.length) return null;
  return (
    <nav
      aria-label="Ir para a hora"
      className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-20 -mx-4 flex items-center border-y border-line bg-ink/90 backdrop-blur-xl"
    >
      <div ref={rail} className="no-scrollbar relative flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-4 py-2">
        {hours.map(({ hour, count }) => (
          <a
            key={hour}
            href={`#${hourId(hour)}`}
            data-hour={hour}
            onClick={(e) => {
              e.preventDefault();
              clicked.current = hour;
              setActive(hour);
              document.getElementById(hourId(hour))?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            className={`font-mono flex min-h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-base tabular-nums transition ${
              active === hour ? "bg-white text-ink" : "bg-surface text-zinc-200 hover:text-white"
            }`}
          >
            {String(hour).padStart(2, "0")}h<span className={`text-xs ${active === hour ? "text-ink/60" : "text-zinc-500"}`}>{count}</span>
          </a>
        ))}
      </div>
    </nav>
  );
}
