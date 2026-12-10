import { ChevronRight, MapPin, SearchX } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { agoLabel } from "../api";
import { BrandLogo, type Brand } from "../shared/brand";
import { RecDot } from "./Logo";

/** Título de página de lista (/arenas, /quadras). */
export function DirectoryHero({ kicker, title, subtitle }: { kicker: string; title: string; subtitle?: ReactNode }) {
  return (
    <section className="animate-rise-in flex flex-col gap-2 pt-2 pb-1">
      <p className="font-mono text-[11px] font-medium tracking-wider text-zinc-400">{kicker}</p>
      <h1 className="font-display text-6xl leading-[0.92] sm:text-7xl">
        {title}
        <RecDot />
      </h1>
      {subtitle && <p className="text-zinc-400">{subtitle}</p>}
    </section>
  );
}

/** Pílula "3 hoje" / "há 5 min". */
function Activity({ today, last }: { today: number; last: string | null }) {
  return (
    <span className="font-mono flex flex-col items-end gap-0.5 text-right text-[11px] tracking-wide tabular-nums">
      <span className={today > 0 ? "text-rec" : "text-zinc-500"}>
        {today > 0 ? `${today} hoje` : "0 hoje"}
      </span>
      <span className="text-zinc-500">{agoLabel(last)}</span>
    </span>
  );
}

/** Linha clicável de arena ou quadra. */
export function DirectoryRow({
  to,
  brand,
  title,
  meta,
  today,
  last,
  delay = 0,
}: {
  to: string;
  brand?: Brand | null;
  title: string;
  meta?: ReactNode;
  today: number;
  last: string | null;
  delay?: number;
}) {
  return (
    <Link
      to={to}
      viewTransition
      style={{ animationDelay: `${delay}ms` }}
      className="group animate-rise-in flex items-center gap-3 rounded-2xl border border-line bg-surface p-3 transition hover:border-white/30 active:scale-[0.99] sm:p-4"
    >
      {brand !== undefined && <BrandLogo brand={brand} className="size-12 shrink-0" />}
      <div className="min-w-0 flex-1">
        <p className="truncate text-lg font-bold leading-tight">{title}</p>
        {meta && (
          <p className="font-mono mt-0.5 flex items-center gap-1.5 truncate text-[11px] tracking-wide text-zinc-400">
            {meta}
          </p>
        )}
      </div>
      <Activity today={today} last={last} />
      <ChevronRight className="size-5 shrink-0 text-zinc-600 transition group-hover:translate-x-0.5 group-hover:text-white" />
    </Link>
  );
}

export function CityMeta({ city, children }: { city?: string | null; children?: ReactNode }) {
  return (
    <>
      {city && (
        <>
          <MapPin className="size-3.5 shrink-0 text-cimento" />
          {city}
          {children ? " · " : ""}
        </>
      )}
      {children}
    </>
  );
}

export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton h-[74px] rounded-2xl" />
      ))}
    </div>
  );
}

export function NotFound({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="animate-rise-in mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-20 text-center">
      <SearchX className="size-12 text-zinc-600" />
      <h1 className="font-display text-4xl leading-none">
        {title}
        <RecDot />
      </h1>
      <p className="text-zinc-400">{children}</p>
      <Link to="/" className="mt-2 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-ink">
        Voltar ao início
      </Link>
    </main>
  );
}
