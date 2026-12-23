import { Share2 } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import type { ClipSummary } from "../api";
import { ClipCard, type ClipFrame } from "./ClipCard";
import { hourId } from "./HourRail";

/** Deitado: um por linha no celular (dá pra reconhecer o lance sem abrir). Em pé: dois. */
export const GRID: Record<ClipFrame, string> = {
  wide: "grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3 lg:grid-cols-3",
  tall: "grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4",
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
  /** Mostra o nome da quadra no cartão (lista de todas as quadras). */
  showCourt: boolean;
  /** Primeira hora da página: as fotos dela carregam na frente. */
  first?: boolean;
  /** Horário do jogo aberto pelo link ("19-21"), se for o caso. */
  hours?: string;
  onOpen?: (clip: ClipSummary) => void;
  /** Mandar os lances desta hora pro grupo. */
  onShare?: (hour: number) => void;
  /** Vai no meio da lista, depois do segundo lance (patrocínio). */
  insert?: ReactNode;
};

/** Uma hora do dia: título e os replays dela. */
export function HourGroup({ hour, clips, isToday, frame, seen, showCourt, first = false, hours, onOpen, onShare, insert }: Props) {
  return (
    <section id={hourId(hour)} className="scroll-mt-[calc(4rem+env(safe-area-inset-top))]">
      <div className={`flex items-center justify-between gap-3 ${onShare ? "min-h-11 pb-1" : "pb-2.5"}`}>
        <h2 className="flex items-baseline gap-2">
          <span className="text-xl leading-none font-extrabold">{hour}h</span>
          <span className="text-sm font-semibold text-zinc-400">
            {clips.length} {clips.length === 1 ? "lance" : "lances"}
          </span>
        </h2>
        {onShare && (
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={`Mandar os lances das ${hour}h pro grupo`}
            onClick={() => onShare(hour)}
            className="-mr-3 flex h-11 touch-manipulation items-center gap-2 rounded-full px-3 text-[15px] font-bold text-zinc-300 transition-colors hover:text-white active:bg-white/10"
          >
            <Share2 className="size-4.5" /> Mandar pro grupo
          </button>
        )}
      </div>
      <div className={GRID[frame]}>
        {clips.map((clip, i) => (
          <Fragment key={clip.id}>
            <ClipCard
              clip={clip}
              isToday={isToday}
              frame={frame}
              seen={seen.has(clip.id)}
              showCourt={showCourt}
              eager={first && i < 3}
              hours={hours}
              onOpen={onOpen}
            />
            {insert && i === Math.min(1, clips.length - 1) && <div className="col-span-full empty:hidden">{insert}</div>}
          </Fragment>
        ))}
      </div>
    </section>
  );
}
