import { SponsorStrip } from "../components/SponsorStrip";
import { useQuery } from "@tanstack/react-query";
import { SearchX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router";
import { fetchClips, fetchCourt, NotFoundError, type ClipSummary } from "../api";
import { AppHeader } from "../components/AppHeader";
import { CourtHero } from "../components/CourtHero";
import { EmptyState } from "../components/EmptyState";
import { HourGroup } from "../components/HourGroup";
import { LatestClip } from "../components/LatestClip";
import { RecDot } from "../components/Logo";
import { GallerySkeleton, LatestSkeleton } from "../components/Skeletons";
import { TimeBar } from "../components/TimeBar";
import { Toast } from "../components/Toast";
import { paths } from "../routes";
import { BrandLogo, BrandScope } from "../shared/brand";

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
  // hoje: o mais recente vai no topo, com Enviar/Salvar; o resto fica na grade por hora
  const featured = isToday ? list[0] : undefined;
  const groups = groupByHour(featured ? list.slice(1) : list);
  const c = court.data;
  // arena de uma quadra só: a página da arena pula pra cá, então "voltar" pra ela não faz sentido
  const backTo = venueKey && (c?.courts_count ?? 2) > 1 ? paths.arena(venueKey) : undefined;

  return (
    <BrandScope color={c?.brand?.color}>
      <AppHeader backTo={backTo} backLabel={c?.venue_name} right={<BrandLogo brand={c?.brand} className="size-9" />} />
      <Toast
        message={toast}
        onClick={() => {
          dismissToast();
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      />
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 pb-10">
        <CourtHero
          venueName={c?.venue_name}
          venueHref={backTo ?? null}
          courtName={c?.name}
          live={c?.live && isToday}
          count={clips.data ? list.length : undefined}
          countLabel={isToday ? "hoje" : "neste dia"}
        />

        {featured && <LatestClip key={featured.id} clip={featured} title={`loop · ${c?.venue_name ?? ""} · ${c?.name ?? ""}`} />}
        {!params.get("d") && (clips.isPending || !date) && <LatestSkeleton />}

        <SponsorStrip sponsors={c?.sponsors} variant="inline" />

        {today && (
          <TimeBar
            today={today}
            days={c?.retention_days ?? 7}
            date={date!}
            onDate={(d) => {
              setParams(d === today ? {} : { d }, { replace: true });
              window.scrollTo({ top: 0 });
            }}
            hours={groups.map((g) => ({ hour: g.hour, count: g.clips.length }))}
          />
        )}

        {clips.isPending && <GallerySkeleton featured={false} aspect="aspect-[3/4]" />}

        {clips.data && list.length === 0 && <EmptyState isToday={isToday} />}

        {groups.map((g) => (
          <HourGroup key={g.hour} hour={g.hour} clips={g.clips} isToday={isToday} />
        ))}

        <footer className="mt-4 text-center text-xs text-zinc-600">
          {isToday && clips.data ? "Atualiza sozinho a cada 15 s · " : ""}
          Os vídeos ficam {c?.retention_days ?? 7} dias no ar
        </footer>
      </main>
    </BrandScope>
  );
}
