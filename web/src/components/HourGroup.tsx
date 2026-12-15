import type { ClipSummary } from "../api";
import { ClipCard } from "./ClipCard";
import { hourId } from "./TimeBar";

type Props = {
  hour: number;
  clips: ClipSummary[];
  isToday: boolean;
  /** Modo "selecionar vários" da quadra. */
  selection?: { ids: Set<string>; toggle: (id: string) => void } | null;
};

/** Uma hora do dia: título discreto (a barra de horas fixa já mostra onde se está) e a grade compacta. */
export function HourGroup({ hour, clips, isToday, selection }: Props) {
  return (
    <section id={hourId(hour)} className="scroll-mt-[calc(7rem+env(safe-area-inset-top))]">
      <h2 className="mb-2 flex items-baseline gap-2">
        <span className="font-mono text-xl leading-none">{String(hour).padStart(2, "0")}h</span>
        <span className="text-xs font-semibold text-zinc-500">
          {clips.length} {clips.length === 1 ? "replay" : "replays"}
        </span>
      </h2>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 sm:gap-3 md:grid-cols-5">
        {clips.map((clip, i) => (
          <ClipCard
            key={clip.id}
            clip={clip}
            isToday={isToday}
            compact
            delay={Math.min(i, 8) * 30}
            selecting={Boolean(selection)}
            selected={selection?.ids.has(clip.id)}
            onToggle={() => selection?.toggle(clip.id)}
          />
        ))}
      </div>
    </section>
  );
}
