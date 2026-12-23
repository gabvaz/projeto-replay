import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { fetchVenues } from "../api";
import { AppHeader } from "../components/AppHeader";
import { ArenaCard, DirectoryHero, ListSkeleton } from "../components/Directory";
import { favsFirst, usePlaces } from "../places";
import { paths } from "../routes";
import { useScrollMemory } from "../scroll";
import { useTitle } from "../shared/useTitle";

/** /arenas: todas as arenas com loop. */
export function ArenasPage() {
  const venues = useQuery({ queryKey: ["venues"], queryFn: fetchVenues, refetchInterval: 60_000 });
  const places = usePlaces();
  const list = favsFirst(venues.data?.venues ?? [], places);
  useScrollMemory(!venues.isPending);
  useTitle("loop · Arenas");

  return (
    <>
      <AppHeader />
      <main className="mx-auto flex max-w-5xl flex-col gap-5 px-4 pb-12">
        <DirectoryHero title="Arenas" subtitle="Escolha a arena onde você jogou." />
        {venues.isPending && <ListSkeleton rows={2} card />}
        {venues.isError && !venues.data && <p className="text-zinc-300">Não deu pra carregar as arenas. Tente de novo em instantes.</p>}
        {venues.data && list.length === 0 && <p className="text-zinc-300">Nenhuma arena publicada ainda.</p>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((v) => (
            <ArenaCard key={v.key} to={paths.arena(v.key)} photo={v.last_thumb_url} brand={v.brand} name={v.name} city={v.city} courts={v.courts} today={v.clips_today} last={v.last_clip_at} fav={places.favs.includes(v.key)} />
          ))}
        </div>
        <Link to={paths.courts} viewTransition className="flex min-h-11 items-center self-start text-base font-bold text-zinc-300 underline decoration-zinc-600 underline-offset-4 hover:text-white">
          Ver todas as quadras
        </Link>
      </main>
    </>
  );
}
