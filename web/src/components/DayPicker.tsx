import { Check, ChevronDown } from "lucide-react";
import { useRef } from "react";
import { shiftDate, shortDate, type DayCount } from "../api";

function dayLabel(date: string, today: string): string {
  if (date === today) return "Hoje";
  if (date === shiftDate(today, -1)) return "Ontem";
  const wd = new Date(`${date}T12:00:00Z`).toLocaleDateString("pt-BR", { weekday: "short", timeZone: "UTC" }).replace(".", "");
  return `${wd[0].toUpperCase()}${wd.slice(1)} ${shortDate(date)}`;
}

type Props = {
  today: string;
  days: DayCount[];
  date: string;
  /** Quantos estão na lista agora: ela atualiza antes da contagem por dia, e os dois números têm de bater. */
  count?: number;
  onDate: (date: string) => void;
  /** O dedo encostou num dia: dá pra ir buscando os replays dele. */
  onHint?: (date: string) => void;
};

/**
 * O dia mostrado, num botão só; tocar abre a folha com os dias que têm replay. É um `dialog` de verdade:
 * o "voltar" do Android e o Esc fecham a folha, em vez de sair da página.
 */
export function DayPicker({ today, days, date, count, onDate, onHint }: Props) {
  const sheet = useRef<HTMLDialogElement>(null);
  const list = days.map((d) => (d.date === date && count !== undefined ? { ...d, count } : d));
  // hoje sempre aparece; o dia do endereço também, mesmo que os replays dele já tenham expirado
  for (const d of [today, date]) if (!list.some((x) => x.date === d)) list.push({ date: d, count: d === date ? (count ?? 0) : 0 });
  list.sort((a, b) => (a.date < b.date ? 1 : -1));

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`Dia: ${dayLabel(date, today)}. Trocar`}
        onClick={() => sheet.current?.showModal()}
        className="flex h-11 shrink-0 touch-manipulation items-center gap-1 rounded-full bg-white pr-3 pl-4 text-base font-extrabold text-ink transition-transform active:scale-[0.97]"
      >
        {dayLabel(date, today)}
        <ChevronDown className="size-4.5" strokeWidth={2.5} />
      </button>
      <dialog
        ref={sheet}
        aria-label="Escolher o dia"
        onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
        className="sheet"
      >
        <div className="px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <span className="mx-auto mb-4 block h-1 w-10 rounded-full bg-white/25" aria-hidden />
          <ul className="flex flex-col">
            {list.map((d) => {
              const on = d.date === date;
              return (
                <li key={d.date}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onPointerDown={() => onHint?.(d.date)}
                    onClick={() => {
                      sheet.current?.close();
                      if (!on) onDate(d.date);
                    }}
                    className={`flex h-14 w-full touch-manipulation items-center gap-3 rounded-2xl px-4 text-left text-lg font-bold transition-colors active:bg-white/10 ${on ? "bg-white/10" : ""}`}
                  >
                    {dayLabel(d.date, today)}
                    <span className="ml-auto text-base font-semibold text-zinc-400 tabular-nums">
                      {d.count === 0 ? "nenhum lance" : d.count === 1 ? "1 lance" : `${d.count} lances`}
                    </span>
                    <Check className={`size-5 ${on ? "" : "invisible"}`} strokeWidth={2.5} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </dialog>
    </>
  );
}
