import { SponsorStrip } from "../components/SponsorStrip";
import { useQuery } from "@tanstack/react-query";
import { SearchX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router";
import { fetchClips, fetchCourt, NotFoundError, type ClipSummary } from "../api";
import { AppHeader } from "../components/AppHeader";
import { CourtHero } from "../components/CourtHero";
import { DayPicker } from "../components/DayPicker";
import { EmptyState } from "../components/EmptyState";
import { FeaturedClip } from "../components/FeaturedClip";
import { HourGroup } from "../components/HourGroup";
import { Logo, RecDot } from "../components/Logo";
import { GallerySkeleton } from "../components/Skeletons";
import { Toast } from "../components/Toast";
import { paths } from "../routes";
import { BrandScope } from "../shared/brand";

const POLL_MS = 15_000;
const TOAST_MS = 4_000;

function groupByHour(clips: ClipSummary[]): { hour: number; clips: ClipSummary[] }[] {
  const groups = new Map<number, ClipSummary[]>();
  for (const clip of clips) {
    const list = groups.get(clip.hour) ?? [];
    list.push(clip);
    groups.set(clip.hour, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => b - a)
    .map(([hour, list]) => ({ hour, clips: list }));
}

/** Avisa quando o poll traz clip que não estava na lista anterior. */
function useNewClipToast(clips: ClipSummary[] | undefined, date: string | undefined) {
  const seen = useRef<{ date?: string; ids: Set<string> } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!clips) return;
    const ids = new Set(clips.map((c) => c.id));
    const prev = seen.current;
    seen.current = { date, ids };
    if (!prev || prev.date !== date) return;
    const fresh = clips.filter((c) => !prev.ids.has(c.id)).length;
    if (fresh === 0) return;
    setMessage(fresh === 1 ? "Seu lance ficou salvo." : `Mais ${fresh} lances estão prontos.`);
    const t = setTimeout(() => setMessage(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [clips, date]);

  return [message, () => setMessage(null)] as const;
}

/** /arenas/:arena/:court — replays de uma quadra. */
export function CourtPage() {
  const { arena = "", court: key = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const { search } = useLocation();

  const court = useQuery({ queryKey: ["court", key], queryFn: () => fetchCourt(key) });
  const today = court.data?.today;
  const date = params.get("d") ?? today;
  const isToday = date === today;

  const clips = useQuery({
    queryKey: ["clips", key, date],
    queryFn: () => fetchClips(key, date!),
    enabled: Boolean(date),
    refetchInterval: isToday ? POLL_MS : false,
  });

  const [toast, dismissToast] = useNewClipToast(clips.data?.clips, date);

  // Quadra existe mas a arena do endereço está errada → URL certa.
  const venueKey = court.data?.venue_key;
  if (venueKey && venueKey !== arena) {
    return <Navigate to={paths.court(venueKey, key) + search} replace />;
  }

  if (court.error instanceof NotFoundError) {
    return (
      <>
        <AppHeader />
        <main className="animate-rise-in mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-20 text-center">
          <SearchX className="size-12 text-zinc-600" />
          <h1 className="font-display text-4xl leading-none">
            Quadra não encontrada
            <RecDot />
          </h1>
          <p className="text-zinc-400">
            Confira o código <span className="font-mono text-zinc-200">{key}</span> ou escaneie de
            novo o QR ao lado do botão.
          </p>
          <Link to="/" className="mt-2 rounded-full bg-white px-5 py-2.5 text-sm font-bold text-ink">
            Voltar ao início
          </Link>
        </main>
      </>
    );
  }

  const list = clips.data?.clips ?? [];
  const featured = isToday ? list[0] : undefined;
  const groups = groupByHour(featured ? list.slice(1) : list);

  return (
    <BrandScope color={court.data?.brand?.color}>
      <AppHeader backTo={venueKey ? paths.arena(venueKey) : undefined} backLabel={court.data?.venue_name} />
      <Toast
        message={toast}
        onClick={() => {
          dismissToast();
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      />
      <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 pb-10">
        <CourtHero
          venueName={court.data?.venue_name}
          venueHref={venueKey ? paths.arena(venueKey) : null}
          courtName={court.data?.name}
          brand={court.data?.brand}
          isToday={isToday}
          count={clips.data ? list.length : undefined}
        />

        {today && (
          <DayPicker
            today={today}
            days={court.data?.retention_days ?? 7}
            value={date!}
            onChange={(d) => setParams(d === today ? {} : { d }, { replace: true })}
          />
        )}

        {clips.isPending && <GallerySkeleton />}

        {clips.data && list.length === 0 && <EmptyState isToday={isToday} />}

        {featured && <FeaturedClip key={featured.id} clip={featured} />}

        {groups.map((g) => (
          <HourGroup key={g.hour} hour={g.hour} clips={g.clips} isToday={isToday} />
        ))}

        <SponsorStrip sponsors={court.data?.sponsors} />

        <footer className="mt-6 flex flex-col items-center gap-2 text-center text-xs text-zinc-600">
          <Logo iconOnly className="opacity-50" />
          {isToday && clips.data
            ? "Atualiza sozinho a cada 15s"
            : `Vídeos ficam disponíveis por ${court.data?.retention_days ?? 7} dias`}
        </footer>
      </main>
    </BrandScope>
  );
}
