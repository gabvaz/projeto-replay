import { MapPin } from "lucide-react";
import { Link } from "react-router";
import { BrandLogo, type Brand } from "../shared/brand";
import { RecDot } from "./Logo";

type Props = {
  /** Linha de cima (arena, ou "4 quadras" na página da arena). null = sem linha (o "voltar" já diz a arena). */
  venueName?: string | null;
  venueHref?: string | null;
  courtName?: string;
  brand?: Brand;
  /** Câmera gravando agora (sinal real da Pi). Sem sinal, a pílula some — nada de "ao vivo" de enfeite. */
  live?: boolean;
  liveLabel?: string;
  count?: number;
  countLabel?: string;
};

/** Topo compacto da quadra/arena: o conteúdo (o replay) tem de aparecer na primeira tela do celular. */
export function CourtHero({ venueName, venueHref, courtName, brand, live, liveLabel = "câmera ligada", count, countLabel = "hoje" }: Props) {
  const venueLabel = venueName ?? <span className="skeleton inline-block h-3 w-28 rounded" />;
  return (
    <section className="animate-rise-in flex items-center gap-3 pt-1">
      <BrandLogo brand={brand} className="size-12" />
      <div className="min-w-0 flex-1">
        {venueName !== null && (
          <p className="font-mono flex items-center gap-1.5 text-[11px] font-medium tracking-wider text-zinc-400">
            <MapPin className="size-3.5 shrink-0 text-cimento" />
            {venueHref && venueName ? (
              <Link to={venueHref} viewTransition className="truncate hover:text-white">
                {venueLabel}
              </Link>
            ) : (
              <span className="truncate">{venueLabel}</span>
            )}
          </p>
        )}
        <h1 className="font-display mt-0.5 text-4xl leading-none break-words sm:text-5xl">
          {courtName ? (
            <>
              {courtName}
              <RecDot />
            </>
          ) : (
            <span className="skeleton inline-block h-9 w-48 rounded-lg" />
          )}
        </h1>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {live && (
            <span className="font-mono inline-flex items-center gap-1.5 rounded-full border border-ready/40 bg-ready/10 px-2.5 py-0.5 text-[11px] font-medium tracking-wide text-ready">
              <span className="animate-pulse-dot size-1.5 rounded-full bg-ready" />
              {liveLabel}
            </span>
          )}
          {count !== undefined && (
            <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-semibold text-zinc-300">
              <span className="font-mono tabular-nums text-white">{count}</span> {count === 1 ? "replay" : "replays"} {countLabel}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
