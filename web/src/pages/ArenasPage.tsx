import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { fetchVenues } from "../api";
import { AppHeader } from "../components/AppHeader";
import { CityMeta, DirectoryHero, DirectoryRow, ListSkeleton } from "../components/Directory";
import { Logo } from "../components/Logo";
import { paths } from "../routes";

/** /arenas — todas as arenas com loop. */
export function ArenasPage() {
  const venues = useQuery({ queryKey: ["venues"], queryFn: fetchVenues, refetchInterval: 60_000 });
  const list = venues.data?.venues ?? [];

  return (
    <>
      <AppHeader />
      <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 pb-10">
        <DirectoryHero
          kicker="LOOP · ARENAS"
          title="Arenas"
          subtitle={
            <>
              Escolha a arena pra ver as quadras e os últimos replays.{" "}
              <Link to={paths.courts} viewTransition className="font-semibold text-white hover:underline">
                Ver todas as quadras
              </Link>
            </>
          }
        />
        {venues.isPending && <ListSkeleton />}
        {venues.data && list.length === 0 && <p className="text-zinc-400">Nenhuma arena publicada ainda.</p>}
        <div className="flex flex-col gap-2">
          {list.map((v, i) => (
            <DirectoryRow
              key={v.key}
              to={paths.arena(v.key)}
              brand={v.brand ?? null}
              title={v.name}
              meta={<CityMeta city={v.city}>{v.courts === 1 ? "1 quadra" : `${v.courts} quadras`}</CityMeta>}
              today={v.clips_today}
              last={v.last_clip_at}
              delay={i * 40}
            />
          ))}
        </div>
        <footer className="mt-6 flex justify-center">
          <Logo iconOnly className="opacity-50" />
        </footer>
      </main>
    </>
  );
}
