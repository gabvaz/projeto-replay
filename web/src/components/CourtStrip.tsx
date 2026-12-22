import { Camera, LayoutGrid } from "lucide-react";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import type { VenueCourt } from "../api";

type Props = {
  courts: VenueCourt[];
  /** Quadra escolhida; null = todas. */
  selected: string | null;
  hrefOf: (key: string | null) => string;
  onPick: (key: string | null, e: MouseEvent) => void;
};

/** Quadras em círculos com a foto do último replay (reconhece de relance): tocar só filtra a lista. */
export function CourtStrip({ courts, selected, hrefOf, onPick }: Props) {
  const rail = useRef<HTMLDivElement>(null);

  // veio pelo QR de uma quadra que está fora da tela: traz o círculo dela pra vista
  useEffect(() => {
    const r = rail.current;
    const el = r?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!r || !el) return;
    const left = el.offsetLeft - r.clientWidth / 2 + el.clientWidth / 2;
    if (el.offsetLeft < r.scrollLeft || el.offsetLeft + el.clientWidth > r.scrollLeft + r.clientWidth) r.scrollTo({ left });
  }, [selected]);

  const item = (key: string | null, name: string, media: ReactNode, live = false, stream = false) => {
    const on = key === selected;
    return (
      <a
        key={key ?? "*"}
        href={hrefOf(key)}
        aria-current={on ? "page" : undefined}
        aria-label={`${name}${stream ? ", ao vivo no YouTube" : live ? ", câmera ligada" : ""}`}
        onClick={(e) => onPick(key, e)}
        draggable={false}
        className="group flex w-[4.5rem] shrink-0 touch-manipulation flex-col items-center gap-1.5 [-webkit-touch-callout:none] select-none"
      >
        <span className={`relative size-16 rounded-full border-2 p-[3px] transition-[border-color,scale] duration-150 group-active:scale-95 ${on ? "border-white" : stream ? "border-rec" : "border-transparent"}`}>
          <span className={`flex size-full items-center justify-center overflow-hidden rounded-full bg-surface-2 transition-opacity ${on ? "" : "opacity-80"}`}>{media}</span>
          {stream && (
            <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-full bg-rec-text px-1.5 text-[11px] leading-4.5 font-bold whitespace-nowrap text-white ring-2 ring-ink">Ao vivo</span>
          )}
        </span>
        <span className={`w-full truncate text-center text-[13px] leading-tight ${on ? "font-extrabold text-white" : "font-semibold text-zinc-400"}`}>{name}</span>
      </a>
    );
  };

  return (
    <nav aria-label="Escolher a quadra" className="-mx-4">
      <div ref={rail} className="no-scrollbar relative flex gap-1.5 overflow-x-auto px-3 pb-2">
        {item(null, "Todas", <LayoutGrid className="size-5.5 text-zinc-300" />)}
        {courts.map((co) =>
          item(
            co.key,
            co.name,
            co.last_thumb_url ? (
              <img src={co.last_thumb_url} alt="" draggable={false} className="size-full object-cover" />
            ) : (
              <Camera className="size-5 text-zinc-500" />
            ),
            co.live,
            Boolean(co.live_stream),
          ),
        )}
      </div>
    </nav>
  );
}

export function CourtStripSkeleton() {
  return (
    <div className="-mx-4 flex gap-1.5 overflow-hidden px-3 pb-2" aria-hidden>
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex w-[4.5rem] shrink-0 flex-col items-center gap-1.5 py-[5px]">
          <div className="skeleton size-[3.4rem] rounded-full" />
          <div className="skeleton h-3 w-12 rounded" />
        </div>
      ))}
    </div>
  );
}
