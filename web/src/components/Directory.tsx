import { Camera, ChevronRight, MapPin, SearchX, Star, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { dayWord } from "../api";
import { BrandLogo, type Brand } from "../shared/brand";
import { RecDot } from "./Logo";

/** Título de página de lista (/arenas, /quadras). */
export function DirectoryHero({ title, subtitle }: { title: string; subtitle?: ReactNode }) {
  return (
    <section className="flex flex-col gap-1 pt-2">
      <h1 className="font-display text-4xl leading-tight">
        {title}
        <RecDot />
      </h1>
      {subtitle && <p className="text-base text-zinc-300">{subtitle}</p>}
    </section>
  );
}

/** "2 lances hoje" ou, sem nenhum, o dia do último ("último lance ontem", "último lance em 19/12"). */
export function activityLabel(today: number, last: string | null): string {
  if (today > 0) return `${today} ${today === 1 ? "lance" : "lances"} hoje`;
  if (!last) return "nenhum lance ainda";
  const day = dayWord(new Date(Date.parse(`${last.replace(" ", "T")}Z`) - 3 * 3600_000).toISOString().slice(0, 10));
  return `último lance ${day.includes("/") ? "em " : ""}${day}`;
}

/** Linha clicável de arena ou quadra, com a foto do último replay. */
export function DirectoryRow({ to, photo, title, today, last }: { to: string; photo?: string | null; title: string; today: number; last: string | null }) {
  return (
    <Link
      to={to}
      viewTransition
      className="group -mx-2 flex items-center gap-4 rounded-2xl p-2 transition-[scale,background-color] duration-150 hover:bg-surface active:scale-[0.99] active:bg-surface"
    >
      <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-2">
        {photo ? <img src={photo} alt="" loading="lazy" className="size-full object-cover" /> : <Camera className="size-5 text-zinc-500" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-lg leading-tight font-extrabold">{title}</span>
        <span className="mt-0.5 block truncate text-[15px] font-semibold text-zinc-400">{activityLabel(today, last)}</span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-zinc-500" />
    </Link>
  );
}

/** Arena em cartão grande, com a foto do último replay (mesmo desenho dos cartões de replay). */
export function ArenaCard({ to, photo, brand, name, city, courts, today, last, fav = false }: { to: string; photo?: string | null; brand?: Brand | null; name: string; city: string | null; courts: number; today: number; last: string | null; fav?: boolean }) {
  return (
    <Link
      to={to}
      viewTransition
      className={`relative flex ${photo ? "aspect-video" : ""} flex-col justify-end overflow-hidden rounded-2xl bg-surface-2 transition-transform duration-150 active:scale-[0.98]`}
    >
      {photo && <img src={photo} alt="" className="absolute inset-0 size-full object-cover" />}
      {photo && <span className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent" />}
      <span className="relative flex items-end gap-3 p-4">
        <BrandLogo brand={brand} className="size-12" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="font-display truncate pb-0.5 text-[1.75rem] leading-tight">{name}</span>
            {fav && <Star aria-label="Arena favorita" className="size-5 shrink-0 fill-current" />}
          </span>
          <span className="flex items-center gap-1 truncate text-[15px] font-semibold text-zinc-200">
            {city && (
              <>
                <MapPin className="size-4 shrink-0" />
                <span className="truncate">{city},</span>
              </>
            )}
            {courts === 1 ? "1 quadra" : `${courts} quadras`}, {activityLabel(today, last)}
          </span>
        </span>
        <ChevronRight className="mb-1 size-6 shrink-0" />
      </span>
    </Link>
  );
}

export function ListSkeleton({ rows = 3, card = false }: { rows?: number; card?: boolean }) {
  return (
    <div className="flex flex-col gap-3" role="status" aria-label="Carregando">
      {Array.from({ length: rows }, (_, i) =>
        card ? (
          <div key={i} className="skeleton aspect-video rounded-2xl" />
        ) : (
          <div key={i} className="flex items-center gap-4 py-2">
            <div className="skeleton size-16 rounded-full" />
            <div className="skeleton h-5 w-40 rounded-md" />
          </div>
        ),
      )}
    </div>
  );
}

/** Tela de aviso (não encontrado, expirado): o que houve e a saída. */
export function Notice({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex max-w-md flex-col items-center px-6 pt-16 pb-20 text-center">
      <span className="flex size-20 items-center justify-center rounded-full bg-surface-2">
        <Icon className="size-9 text-zinc-300" />
      </span>
      <h1 className="font-display mt-5 text-3xl leading-tight">
        {title}
        <RecDot />
      </h1>
      <p className="mt-2 text-base text-zinc-300">{children}</p>
      <Link to="/" viewTransition className="mt-6 flex h-13 items-center rounded-full bg-white px-7 text-[17px] font-extrabold text-ink active:scale-[0.97]">
        Ir para o início
      </Link>
    </main>
  );
}

export function NotFound({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Notice icon={SearchX} title={title}>
      {children}
    </Notice>
  );
}
