import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { fetchCourts, type CourtListItem } from "../api";
import { AppHeader } from "../components/AppHeader";
import { DirectoryHero, DirectoryRow, ListSkeleton } from "../components/Directory";
import { Logo } from "../components/Logo";
import { paths } from "../routes";
import { BrandLogo } from "../shared/brand";

/** /quadras — todas as quadras de todas as arenas, agrupadas por arena. */
export function CourtsListPage() {
  const courts = useQuery({ queryKey: ["courts"], queryFn: fetchCourts, refetchInterval: 60_000 });
  const list = courts.data?.courts ?? [];

  const groups: { venue: CourtListItem; courts: CourtListItem[] }[] = [];
  for (const co of list) {
    const g = groups.find((x) => x.venue.venue_key === co.venue_key);
    if (g) g.courts.push(co);
    else groups.push({ venue: co, courts: [co] });
  }

  return (
    <>
      <AppHeader />
      <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 pb-10">
        <DirectoryHero
          kicker="LOOP · QUADRAS"
          title="Quadras"
          subtitle={
            <>
              {courts.data ? `${list.length} quadra(s) em ${groups.length} arena(s). ` : ""}
              <Link to={paths.arenas} viewTransition className="font-semibold text-white hover:underline">
                Ver arenas
              </Link>
            </>
          }
        />
        {courts.isPending && <ListSkeleton rows={4} />}
        {courts.data && list.length === 0 && <p className="text-zinc-400">Nenhuma quadra publicada ainda.</p>}
        {groups.map(({ venue, courts: items }, gi) => (
          <section key={venue.venue_key} className="flex flex-col gap-2">
            <Link
              to={paths.arena(venue.venue_key)}
              viewTransition
              className="font-mono flex items-center gap-2 text-[11px] font-medium tracking-wider text-zinc-400 hover:text-white"
            >
              <BrandLogo brand={venue.brand} className="size-6" />
              {venue.venue_name.toUpperCase()}
              {venue.city && <span className="text-zinc-500">· {venue.city}</span>}
            </Link>
            {items.map((co, i) => (
              <DirectoryRow
                key={co.key}
                to={paths.court(co.venue_key, co.key)}
                title={co.name}
                meta={co.venue_name}
                today={co.clips_today}
                last={co.last_clip_at}
                delay={(gi * 3 + i) * 40}
              />
            ))}
          </section>
        ))}
        <footer className="mt-6 flex justify-center">
          <Logo iconOnly className="opacity-50" />
        </footer>
      </main>
    </>
  );
}
