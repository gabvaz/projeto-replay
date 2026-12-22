import { useState } from "react";
import { useSearchParams } from "react-router";
import { shiftDate, shortDate, type DayCount } from "../api";

function dayLabel(date: string, today: string): string {
  if (date === today) return "Hoje";
  if (date === shiftDate(today, -1)) return "Ontem";
  const wd = new Date(`${date}T12:00:00Z`).toLocaleDateString("pt-BR", { weekday: "short", timeZone: "UTC" }).replace(".", "");
  return `${wd} ${shortDate(date)}`;
}

/**
 * Dia que a página mostra: o do endereço (`?d=`) ou o mais recente que tem replay — de manhã e depois da
 * meia-noite "hoje" ainda está vazio, e quem abre a página veio atrás do jogo de ontem. O dia escolhido
 * sozinho não muda com a página aberta (senão a lista pularia embaixo do dedo): quando sai um lance
 * hoje, `freshToday` avisa e a página oferece ir pra ele.
 */
export function useDay(today: string | undefined, days: DayCount[] | undefined) {
  const [params, setParams] = useSearchParams();
  const [auto, setAuto] = useState<string | null>(null);
  if (auto === null && today && days) setAuto(days[0]?.date ?? today);

  const param = params.get("d");
  const date = param ?? auto ?? undefined;
  const setDay = (d: string) => setParams(d === auto ? {} : { d }, { replace: true });
  return {
    date,
    isToday: Boolean(today) && date === today,
    setDay,
    freshToday: Boolean(today) && !param && date !== today && days?.[0]?.date === today,
  };
}

type Props = {
  today: string;
  days: DayCount[];
  date: string;
  /** Quantos estão na lista agora: ela atualiza antes da contagem por dia, e os dois números têm de bater. */
  count?: number;
  onDate: (date: string) => void;
};

/** Dias que têm replay, com a contagem — um toque, sem abrir calendário. "Hoje" aparece sempre. */
export function DayChips({ today, days, date, count, onDate }: Props) {
  const list = days.map((d) => (d.date === date && count !== undefined ? { ...d, count } : d));
  // hoje sempre aparece; o dia do endereço também, mesmo que os replays dele já tenham expirado
  for (const d of [today, date]) if (!list.some((x) => x.date === d)) list.push({ date: d, count: d === date ? (count ?? 0) : 0 });
  list.sort((a, b) => (a.date < b.date ? 1 : -1));
  return (
    <div role="group" aria-label="Escolher o dia" className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
      {list.map((d) => {
        const on = d.date === date;
        return (
          <button
            key={d.date}
            type="button"
            aria-pressed={on}
            onClick={() => onDate(d.date)}
            className={`flex min-h-11 shrink-0 items-baseline gap-1.5 rounded-full border px-4 py-2.5 text-sm font-bold transition active:scale-[0.97] ${
              on ? "border-white bg-white text-ink" : "border-line bg-surface text-zinc-300 hover:text-white"
            }`}
          >
            {dayLabel(d.date, today)}
            <span className={`font-mono text-xs font-medium tabular-nums ${on ? "text-ink/60" : "text-zinc-500"}`}>{d.count}</span>
          </button>
        );
      })}
    </div>
  );
}
