import { useQuery } from "@tanstack/react-query";
import { Camera, ChevronDown } from "lucide-react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { agoLabel, fetchVenue, NotFoundError, type VenueCourt } from "../api";
import { AppHeader } from "../components/AppHeader";
import { ClipCard } from "../components/ClipCard";
import { CourtHero } from "../components/CourtHero";
import { NotFound } from "../components/Directory";
import { HowItWorks } from "../components/HowItWorks";
import { LiveEmbed } from "../components/LiveEmbed";
import { SponsorStrip } from "../components/SponsorStrip";
import { paths } from "../routes";
import { BrandLogo, BrandScope } from "../shared/brand";

const POLL_MS = 15_000;

function SectionTitle({ title, aside }: { title: string; aside?: string }) {
  return (
    <h2 className="flex items-baseline gap-2">
      <span className="font-display text-2xl leading-none">{title}</span>
      {aside && <span className="text-xs font-semibold text-zinc-500">{aside}</span>}
    </h2>
  );
}

/** Cartão da quadra: foto do último replay (reconhece a quadra de relance), câmera ligada e movimento do dia. */
function CourtCard({ arena, court, delay }: { arena: string; court: VenueCourt; delay: number }) {
  const today = court.clips_today ?? 0;
  return (
    <Link
      to={paths.court(arena, court.key)}
      viewTransition
      style={{ animationDelay: `${delay}ms` }}
      className="group animate-rise-in flex flex-col overflow-hidden rounded-2xl border border-line bg-surface transition hover:border-white/30 active:scale-[0.98]"
    >
      <div className="relative aspect-[4/3] overflow-hidden bg-surface-2">
        {court.last_thumb_url ? (
          <img src={court.last_thumb_url} alt="" loading="lazy" className="size-full object-cover transition duration-500 group-hover:scale-105" />
        ) : (
          <span className="flex size-full items-center justify-center">
            <Camera className="size-7 text-zinc-700" />
          </span>
        )}
        {court.live_stream && (
          <span className="font-mono absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-rec px-2 py-0.5 text-[10px] font-medium tracking-wider text-white">
            ▶ LIVE
          </span>
        )}
        {court.live && (
          <span className="font-mono absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-medium tracking-wider text-white backdrop-blur">
            <span className="animate-pulse-dot size-1.5 rounded-full bg-ready" />
            AO VIVO
          </span>
        )}
      </div>
      <div className="flex flex-col gap-0.5 p-3">
        <p className="truncate text-base leading-tight font-bold">{court.name}</p>
        <p className="font-mono truncate text-[11px] tracking-wide">
          {today > 0 ? (
            <>
              <span className="text-rec">{today} hoje</span>
              <span className="text-zinc-500"> · {agoLabel(court.last_clip_at)}</span>
            </>
          ) : (
            <span className="text-zinc-500">sem replay hoje</span>
          )}
        </p>
      </div>
    </Link>
  );
}

/** /arenas/:arena — escolher a quadra (com foto e status), o que rolou hoje e os patrocinadores. */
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
          Confira o endereço <span className="font-mono text-zinc-200">/arenas/{arena}</span> ou escaneie de novo o QR da quadra.
        </NotFound>
      </>
    );
  }

  const v = venue.data;
  // Endereço antigo da arena (trocado no painel) → endereço atual.
  if (v?.key && v.key !== arena) return <Navigate to={paths.arena(v.key) + search} replace />;
  const courts = v?.courts ?? [];
  // Uma quadra só: a página dela já é a da arena.
  if (v && courts.length === 1) return <Navigate to={paths.court(v.key, courts[0].key) + search} replace />;
  const todayClips = (v?.latest ?? []).filter((c) => c.date_local === v?.today);
  const total = courts.reduce((n, c) => n + (c.clips_today ?? 0), 0);
  const live = courts.filter((c) => c.live).length;

  return (
    <BrandScope color={v?.brand?.color}>
      <AppHeader right={<BrandLogo brand={v?.brand} className="size-9" />} />
      <main className="mx-auto flex max-w-3xl flex-col gap-7 px-4 pb-10">
        <CourtHero
          venueName={v ? (courts.length === 1 ? "1 quadra" : `${courts.length} quadras`) : undefined}
          courtName={v?.name}
          live={live > 0}
          liveLabel={live === 1 ? "1 câmera ligada" : `${live} câmeras ligadas`}
          count={v ? total : undefined}
        />

        {/* live no YouTube rolando numa quadra: o player aqui mesmo */}
        {courts
          .filter((co) => co.live_stream)
          .map((co) => (
            <LiveEmbed key={co.key} url={co.live_stream!.watch_url} title={co.name} />
          ))}

        <section className="flex flex-col gap-3">
          <SectionTitle title="Escolha a quadra" />
          {venue.isPending ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="skeleton aspect-[4/3.9] rounded-2xl" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {courts.map((co, i) => (
                <CourtCard key={co.key} arena={v?.key ?? arena} court={co} delay={i * 40} />
              ))}
            </div>
          )}
        </section>

        {todayClips.length > 0 && (
          <section className="flex flex-col gap-3">
            <SectionTitle title="Hoje na arena" aside={`${total} ${total === 1 ? "replay" : "replays"}`} />
            <div className="no-scrollbar -mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pb-1">
              {todayClips.map((clip, i) => (
                <ClipCard key={clip.id} clip={clip} isToday compact morph={false} delay={Math.min(i, 8) * 40} className="w-28 shrink-0 snap-start sm:w-32" />
              ))}
            </div>
          </section>
        )}

        <SponsorStrip sponsors={v?.sponsors} title="Patrocinadores da arena" />

        <details className="group rounded-2xl border border-line bg-surface">
          <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold text-zinc-300">
            Como funciona o botão
            <ChevronDown className="size-4 text-zinc-500 transition group-open:rotate-180" />
          </summary>
          <HowItWorks className="px-3 pb-3" />
        </details>

        <footer className="text-center text-xs text-zinc-600">Atualiza sozinho a cada 15 s · os vídeos ficam {v?.retention_days ?? 7} dias no ar</footer>
      </main>
    </BrandScope>
  );
}
