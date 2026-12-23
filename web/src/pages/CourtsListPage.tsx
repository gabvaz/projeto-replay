import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { fetchCourts, type CourtListItem } from "../api";
import { AppHeader } from "../components/AppHeader";
import { DirectoryHero, DirectoryRow, ListSkeleton } from "../components/Directory";
import { paths } from "../routes";
import { useScrollMemory } from "../scroll";
import { BrandLogo } from "../shared/brand";
import { useTitle } from "../shared/useTitle";

/** /quadras: todas as quadras de todas as arenas, agrupadas por arena. */
export function CourtsListPage() {
  const courts = useQuery({ queryKey: ["courts"], queryFn: fetchCourts, refetchInterval: 60_000 });
  const list = courts.data?.courts ?? [];
  useScrollMemory(!courts.isPending);
  useTitle("loop · Quadras");

  const groups: { venue: CourtListItem; courts: CourtListItem[] }[] = [];
  for (const co of list) {
    const g = groups.find((x) => x.venue.venue_key === co.venue_key);
    if (g) g.courts.push(co);
    else groups.push({ venue: co, courts: [co] });
  }

  return (
    <>
      <AppHeader />
      <main className="mx-auto flex max-w-5xl flex-col gap-6 px-4 pb-12">
        <DirectoryHero title="Quadras" subtitle="Escolha a quadra onde você jogou." />
        {courts.isPending && <ListSkeleton rows={4} />}
        {courts.isError && !courts.data && <p className="text-zinc-300">Não deu pra carregar as quadras. Tente de novo em instantes.</p>}
        {courts.data && list.length === 0 && <p className="text-zinc-300">Nenhuma quadra publicada ainda.</p>}
        {groups.map(({ venue, courts: items }) => (
          <section key={venue.venue_key}>
            <h2>
              <Link to={paths.arena(venue.venue_key)} viewTransition className="flex min-h-11 items-center gap-3 text-xl font-extrabold">
                <BrandLogo brand={venue.brand} className="size-9" />
                {venue.venue_name}
                {venue.city && <span className="text-[15px] font-semibold text-zinc-400">{venue.city}</span>}
              </Link>
            </h2>
            <div className="grid sm:grid-cols-2 sm:gap-x-8 lg:grid-cols-3">
              {items.map((co) => (
                <DirectoryRow key={co.key} to={paths.court(co.venue_key, co.key)} photo={co.last_thumb_url} title={co.name} today={co.clips_today} last={co.last_clip_at} />
              ))}
            </div>
          </section>
        ))}
        <Link to={paths.arenas} viewTransition className="flex min-h-11 items-center self-start text-base font-bold text-zinc-300 underline decoration-zinc-600 underline-offset-4 hover:text-white">
          Ver arenas
        </Link>
      </main>
    </>
  );
}
