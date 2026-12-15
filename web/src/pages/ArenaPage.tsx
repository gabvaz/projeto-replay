import { useQuery } from "@tanstack/react-query";
import { Navigate, useLocation, useParams } from "react-router";
import { fetchVenue, NotFoundError } from "../api";
import { AppHeader } from "../components/AppHeader";
import { ClipCard } from "../components/ClipCard";
import { CourtHero } from "../components/CourtHero";
import { DirectoryRow, ListSkeleton, NotFound } from "../components/Directory";
import { EmptyState } from "../components/EmptyState";
import { Logo } from "../components/Logo";
import { GallerySkeleton } from "../components/Skeletons";
import { paths } from "../routes";
import { BrandScope } from "../shared/brand";

const POLL_MS = 15_000;

function SectionTitle({ title, aside }: { title: string; aside?: string }) {
  return (
    <h2 className="flex items-center gap-3">
      <span className="font-display text-3xl leading-none">{title}</span>
      <span className="h-px flex-1 bg-line" />
      {aside && <span className="text-xs font-semibold text-zinc-500">{aside}</span>}
    </h2>
  );
}

/** /arenas/:arena — a arena, suas quadras (câmeras) e os últimos replays de todas elas. */
export function ArenaPage() {
  const { arena = "" } = useParams();
  const { search } = useLocation();
  const venue = useQuery({
    queryKey: ["venue", arena],
    queryFn: () => fetchVenue(arena),
    refetchInterval: POLL_MS,
  });

  if (venue.error instanceof NotFoundError) {
    return (
      <>
        <AppHeader />
        <NotFound title="Arena não encontrada">
          Confira o endereço <span className="font-mono text-zinc-200">/arenas/{arena}</span> ou veja a{" "}
          <a href={paths.arenas} className="font-semibold text-white underline">
            lista de arenas
          </a>
          .
        </NotFound>
      </>
    );
  }

  const v = venue.data;
  // Endereço antigo da arena (trocado no painel) → endereço atual.
  if (v?.key && v.key !== arena) return <Navigate to={paths.arena(v.key) + search} replace />;
  const courts = v?.courts ?? [];
  const latest = v?.latest ?? [];
  const today = courts.reduce((n, c) => n + (c.clips_today ?? 0), 0);

  return (
    <BrandScope color={v?.brand?.color}>
      <AppHeader backTo={paths.arenas} backLabel="Arenas" />
      <main className="mx-auto flex max-w-3xl flex-col gap-8 px-4 pb-10">
        <CourtHero
          venueName={v ? (courts.length === 1 ? "1 quadra" : `${courts.length} quadras`) : undefined}
          courtName={v?.name}
          brand={v?.brand}
          isToday
          count={v ? today : undefined}
        />

        <section className="flex flex-col gap-3">
          <SectionTitle title="Quadras" aside={v ? `${courts.length}` : undefined} />
          {venue.isPending && <ListSkeleton rows={2} />}
          <div className="flex flex-col gap-2">
            {courts.map((co, i) => (
              <DirectoryRow
                key={co.key}
                to={paths.court(arena, co.key)}
                title={co.name}
                meta="Câmera · ver replays"
                today={co.clips_today ?? 0}
                last={co.last_clip_at ?? null}
                delay={i * 40}
              />
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <SectionTitle title="Últimos replays" aside={latest.length ? `${latest.length}` : undefined} />
          {venue.isPending && <GallerySkeleton />}
          {v && latest.length === 0 && <EmptyState isToday />}
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 sm:gap-3 md:grid-cols-5">
            {latest.map((clip, i) => (
              <ClipCard key={clip.id} clip={clip} isToday={clip.date_local === v?.today} delay={Math.min(i, 8) * 40} />
            ))}
          </div>
        </section>

        <footer className="mt-6 flex flex-col items-center gap-2 text-center text-xs text-zinc-600">
          <Logo iconOnly className="opacity-50" />
          {`Atualiza sozinho a cada 15s · vídeos ficam ${v?.retention_days ?? 7} dias`}
        </footer>
      </main>
    </BrandScope>
  );
}
