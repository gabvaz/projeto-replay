import type { ClipSummary } from "../api";
import { ClipCard, type ClipFrame } from "./ClipCard";
import { hourId } from "./HourBar";

export const GRID: Record<ClipFrame, string> = {
  wide: "grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3",
  tall: "grid grid-cols-3 gap-2 sm:grid-cols-4 sm:gap-3 md:grid-cols-5",
};

export type HourClips = { hour: number; clips: ClipSummary[] };

/** Hora mais nova primeiro; dentro da hora, a ordem que veio (mais novo primeiro). */
export function groupByHour(clips: ClipSummary[]): HourClips[] {
  const groups = new Map<number, ClipSummary[]>();
  for (const clip of clips) {
    const list = groups.get(clip.hour) ?? [];
    list.push(clip);
    groups.set(clip.hour, list);
  }
  return [...groups.entries()].sort(([a], [b]) => b - a).map(([hour, list]) => ({ hour, clips: list }));
}

/** Um formato só pra página toda (grade alinhada): o da maioria dos replays. */
export const frameOf = (clips: ClipSummary[]): ClipFrame =>
  clips.filter((c) => c.aspect === "16:9").length * 2 >= clips.length ? "wide" : "tall";

type Props = {
  hour: number;
  clips: ClipSummary[];
  isToday: boolean;
  frame: ClipFrame;
  seen: Set<string>;
};

/** Uma hora do dia: título discreto (a barra de horas fixa já mostra onde se está) e a grade. */
export function HourGroup({ hour, clips, isToday, frame, seen }: Props) {
  return (
    <section id={hourId(hour)} className="scroll-mt-[calc(7.75rem+env(safe-area-inset-top))]">
      <h2 className="mb-2 flex items-baseline gap-2">
        <span className="font-mono text-xl leading-none">{String(hour).padStart(2, "0")}h</span>
        <span className="text-xs font-semibold text-zinc-500">
          {clips.length} {clips.length === 1 ? "replay" : "replays"}
        </span>
      </h2>
      <div className={GRID[frame]}>
        {clips.map((clip, i) => (
          <ClipCard
            key={clip.id}
            clip={clip}
            isToday={isToday}
            frame={frame}
            seen={seen.has(clip.id)}
            delay={Math.min(i, 8) * 30}
          />
        ))}
      </div>
    </section>
  );
}
