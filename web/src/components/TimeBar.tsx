import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { shiftDate, shortDate } from "../api";

type Props = {
  today: string;
  days: number;
  date: string;
  onDate: (date: string) => void;
  /** Horas com replay (mais nova primeiro) e quantos em cada. */
  hours: { hour: number; count: number }[];
  /** Botão fixo à direita (ex.: "Selecionar"), fora da faixa que rola. */
  action?: ReactNode;
};

export const hourId = (h: number) => `h${String(h).padStart(2, "0")}`;

function dayLabel(date: string, today: string): string {
  if (date === today) return "Hoje";
  if (date === shiftDate(today, -1)) return "Ontem";
  const d = new Date(`${date}T12:00:00Z`);
  const wd = d.toLocaleDateString("pt-BR", { weekday: "short", timeZone: "UTC" }).replace(".", "");
  return `${wd} ${shortDate(date)}`;
}

/**
 * Barra fixa embaixo do cabeçalho: o dia (seletor nativo, que no celular abre a roleta do sistema) e
 * atalhos por hora com a contagem. Tocar numa hora rola até ela; rolando, a hora da vez fica marcada.
 */
export function TimeBar({ today, days, date, onDate, hours, action }: Props) {
  const dates = Array.from({ length: days }, (_, i) => shiftDate(today, -i));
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
    const left = chip.offsetLeft - r.clientWidth / 2 + chip.clientWidth / 2;
    r.scrollTo({ left, behavior: "smooth" });
  }, [active]);

  return (
    <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-20 -mx-4 flex items-center border-y border-line bg-ink/90 backdrop-blur-xl">
      <div ref={rail} className="no-scrollbar flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-4 py-2">
        <label className="relative flex shrink-0 items-center gap-1 rounded-full border border-zinc-600 bg-surface px-3 py-1.5 text-sm font-semibold text-white">
          {dayLabel(date, today)}
          <ChevronDown className="size-4 text-zinc-400" />
          <select
            aria-label="Escolher dia"
            value={date}
            onChange={(e) => onDate(e.target.value)}
            className="absolute inset-0 cursor-pointer opacity-0"
          >
            {dates.map((d) => (
              <option key={d} value={d}>
                {dayLabel(d, today)}
                {d === today || d === shiftDate(today, -1) ? ` · ${shortDate(d)}` : ""}
              </option>
            ))}
          </select>
        </label>
        {hours.length > 0 && <span className="mx-0.5 h-5 w-px shrink-0 bg-line" aria-hidden />}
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
            className={`font-mono flex shrink-0 items-baseline gap-1 rounded-full px-3 py-1.5 text-sm tabular-nums transition ${
              active === hour ? "bg-white text-ink" : "bg-surface text-zinc-300 hover:text-white"
            }`}
          >
            {String(hour).padStart(2, "0")}h<span className={`text-[11px] ${active === hour ? "text-ink/60" : "text-zinc-500"}`}>{count}</span>
          </a>
        ))}
      </div>
      {action && <div className="shrink-0 border-l border-line py-2 pr-4 pl-2">{action}</div>}
    </div>
  );
}
