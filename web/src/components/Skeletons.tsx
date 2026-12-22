import type { ClipFrame } from "./ClipCard";
import { GRID } from "./HourGroup";

/** Lista carregando, no mesmo formato da que vai aparecer. */
export function GallerySkeleton({ frame = "wide" }: { frame?: ClipFrame }) {
  return (
    <div aria-label="Carregando replays" role="status">
      <div className="skeleton mb-2.5 h-5 w-24 rounded-md" />
      <div className={GRID[frame]}>
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className={`skeleton ${frame === "wide" ? "aspect-video" : "aspect-[3/4]"} rounded-2xl`} />
        ))}
      </div>
    </div>
  );
}
