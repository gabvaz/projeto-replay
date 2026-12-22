import { useQuery } from "@tanstack/react-query";
import { Camera, ChevronDown } from "lucide-react";
import { useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { agoLabel, dayWord, fetchVenue, fetchVenueClips, NotFoundError, type VenueCourt } from "../api";
import { AppHeader } from "../components/AppHeader";
import { CourtHero } from "../components/CourtHero";
import { DayChips, useDay } from "../components/DayChips";
import { NotFound } from "../components/Directory";
import { EmptyState } from "../components/EmptyState";
import { HourBar } from "../components/HourBar";
import { frameOf, groupByHour, HourGroup } from "../components/HourGroup";
import { HowItWorks } from "../components/HowItWorks";
import { LiveEmbed } from "../components/LiveEmbed";
import { GallerySkeleton } from "../components/Skeletons";
import { SponsorStrip } from "../components/SponsorStrip";
import { Toast } from "../components/Toast";
import { paths } from "../routes";
import { useScrollMemory } from "../scroll";
import { seenClips } from "../seen";
import { BrandLogo, BrandScope } from "../shared/brand";

const POLL_MS = 15_000;

function SectionTitle({ title }: { title: string }) {
  return <h2 className="font-display text-2xl leading-none">{title}</h2>;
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
      <div className="relative aspect-video overflow-hidden bg-surface-2">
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
            <span className="text-zinc-500">{court.last_clip_at ? `último ${agoLabel(court.last_clip_at)}` : "sem replays"}</span>
          )}
        </p>
      </div>
    </Link>
  );
}

/**
 * /arenas/:arena — dois caminhos pro replay: quem sabe a quadra toca nela; quem só lembra a hora procura
 * pelo dia e hora em todas as quadras juntas.
 */
export function ArenaPage() {
  const { arena = "" } = useParams();
  return <ArenaReplays key={arena} arena={arena} />;
}

function ArenaReplays({ arena }: { arena: string }) {
  const { search } = useLocation();
  const venue = useQuery({
    queryKey: ["venue", arena],
    queryFn: () => fetchVenue(arena),
    refetchInterval: POLL_MS,
  });
  const today = venue.data?.today;
  const { date, isToday, setDay, freshToday } = useDay(today, venue.data?.days);
  const clips = useQuery({
    queryKey: ["venue-clips", arena, date],
    queryFn: () => fetchVenueClips(arena, date!),
    // arena de uma quadra só pula pra página da quadra: nem busca
    enabled: Boolean(date) && (venue.data?.courts.length ?? 0) > 1,
    refetchInterval: isToday ? POLL_MS : false,
  });
  const [seen] = useState(seenClips);
  useScrollMemory(Boolean(clips.data));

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
  const list = clips.data?.clips ?? [];
  const groups = groupByHour(list);
  const frame = frameOf(list);
  const live = courts.filter((c) => c.live).length;

  return (
    <BrandScope color={v?.brand?.color}>
      <AppHeader right={<BrandLogo brand={v?.brand} className="size-9" />} />
      <Toast message={freshToday ? "Saiu um lance novo hoje. Toque pra ver." : null} onClick={() => today && setDay(today)} />
      <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 pb-10">
        <CourtHero
          venueName={v ? (courts.length === 1 ? "1 quadra" : `${courts.length} quadras`) : undefined}
          courtName={v?.name}
          live={live > 0}
          liveLabel={live === 1 ? "1 câmera ligada" : `${live} câmeras ligadas`}
          count={clips.data ? list.length : undefined}
          countLabel={date ? dayWord(date) : ""}
        />

        {/* live no YouTube rolando numa quadra: o player aqui mesmo */}
        {courts
          .filter((co) => co.live_stream)
          .map((co) => (
            <LiveEmbed key={co.key} url={co.live_stream!.watch_url} title={co.name} />
          ))}

        <section className="flex flex-col gap-3">
          <SectionTitle title="Em qual quadra você jogou?" />
          {venue.isPending ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="skeleton aspect-[4/3.4] rounded-2xl" />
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

        <SponsorStrip sponsors={v?.sponsors} title="Patrocinadores da arena" />

        {today && date && (
          <section aria-label="Procurar pela hora" className="flex flex-col gap-3">
            <SectionTitle title="Ou procure pela hora" />
            <DayChips today={today} days={v?.days ?? []} date={date} count={clips.data ? list.length : undefined} onDate={setDay} />
          </section>
        )}
        <HourBar hours={groups.map((g) => ({ hour: g.hour, count: g.clips.length }))} />
        {(venue.isPending || clips.isLoading) && <GallerySkeleton />}
        {clips.data && list.length === 0 && <EmptyState isToday={isToday} />}
        {groups.map((g) => (
          <HourGroup key={g.hour} hour={g.hour} clips={g.clips} isToday={isToday} frame={frame} seen={seen} />
        ))}

        <details className="group rounded-2xl border border-line bg-surface">
          <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold text-zinc-300">
            Como funciona o botão
            <ChevronDown className="size-4 text-zinc-500 transition group-open:rotate-180" />
          </summary>
          <HowItWorks className="px-3 pb-3" />
        </details>

        <footer className="text-center text-xs text-zinc-600">Os vídeos ficam {v?.retention_days ?? 7} dias no ar</footer>
      </main>
    </BrandScope>
  );
}
