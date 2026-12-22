import { useEffect, useRef, useState } from "react";

type Props = {
  /** Horas com replay (mais nova primeiro) e quantos em cada. */
  hours: { hour: number; count: number }[];
};

export const hourId = (h: number) => `h${String(h).padStart(2, "0")}`;
/** Até onde o topo de uma hora conta como "chegou": a altura da faixa fixa e uma folga. */
const REACHED_PX = 110;

/**
 * Atalhos por hora: quase todo mundo lembra mais ou menos a que horas jogou.
 * Tocar numa hora rola até ela; rolando, a hora da vez fica marcada.
 */
export function HourRail({ hours }: Props) {
  const [active, setActive] = useState<number | null>(null);
  const rail = useRef<HTMLDivElement>(null);
  const clicked = useRef<number | null>(null);
  const first = hours[0]?.hour ?? null;

  // hora da vez: a última seção cujo topo já passou da faixa
  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        let cur = first;
        for (const { hour } of hours) {
          const el = document.getElementById(hourId(hour));
          if (el && el.getBoundingClientRect().top < REACHED_PX) cur = hour;
        }
        // no fim da página as últimas horas não chegam ao topo: vale a que foi tocada, se estiver na tela
        const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
        const last = clicked.current;
        const picked = last !== null ? document.getElementById(hourId(last)) : null;
        if (atBottom && last !== null && picked && picked.getBoundingClientRect().top < window.innerHeight) cur = last;
        setActive(cur);
      });
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
    };
  }, [hours, first]);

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
    <nav aria-label="Ir para a hora" className="min-w-0 flex-1">
      <div ref={rail} className="no-scrollbar relative flex items-center overflow-x-auto pr-4">
        {hours.map(({ hour, count }) => (
          <a
            key={hour}
            href={`#${hourId(hour)}`}
            data-hour={hour}
            aria-label={`${hour}h, ${count} ${count === 1 ? "lance" : "lances"}`}
            aria-current={active === hour ? "true" : undefined}
            onClick={(e) => {
              e.preventDefault();
              clicked.current = hour;
              setActive(hour);
              document.getElementById(hourId(hour))?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            className={`flex h-11 shrink-0 touch-manipulation items-center rounded-full px-3.5 text-base font-bold tabular-nums transition-colors ${
              active === hour ? "bg-surface-2 text-white" : "text-zinc-400 hover:text-white"
            }`}
          >
            {hour}h
          </a>
        ))}
      </div>
    </nav>
  );
}
