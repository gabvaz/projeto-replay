import type { ClipFrame } from "./ClipCard";
import { GRID } from "./HourGroup";

/** Grade carregando. */
export function GallerySkeleton({ frame = "wide" }: { frame?: ClipFrame }) {
  return (
    <div className="flex flex-col gap-4" aria-label="Carregando replays" role="status">
      <div className="skeleton h-6 w-24 rounded-md" />
      <div className={GRID[frame]}>
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className={`skeleton ${frame === "wide" ? "aspect-video" : "aspect-[3/4]"} rounded-xl sm:rounded-2xl`} />
        ))}
      </div>
    </div>
  );
}
