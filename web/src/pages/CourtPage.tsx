import { useQuery } from "@tanstack/react-query";
import { ExternalLink, SearchX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { dayWord, fetchClips, fetchCourt, isFresh, NotFoundError, type ClipSummary } from "../api";
import { AppHeader } from "../components/AppHeader";
import { CourtHero } from "../components/CourtHero";
import { DayChips, useDay } from "../components/DayChips";
import { EmptyState } from "../components/EmptyState";
import { HourBar } from "../components/HourBar";
import { frameOf, groupByHour, HourGroup } from "../components/HourGroup";
import { LatestClip } from "../components/LatestClip";
import { LiveEmbed, youtubeId } from "../components/LiveEmbed";
import { RecDot } from "../components/Logo";
import { GallerySkeleton } from "../components/Skeletons";
import { SponsorStrip } from "../components/SponsorStrip";
import { Toast } from "../components/Toast";
import { paths } from "../routes";
import { useScrollMemory } from "../scroll";
import { seenClips } from "../seen";
import { BrandLogo, BrandScope } from "../shared/brand";

const POLL_MS = 15_000;
const TOAST_MS = 4_000;
/** O último lance ganha destaque no topo só enquanto é "o que acabou de acontecer"; depois, está na lista. */
const JUST_NOW_MIN = 30;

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
  const { arena = "", court = "" } = useParams();
  return <CourtReplays key={court} arena={arena} courtKey={court} />;
}

function CourtReplays({ arena, courtKey: key }: { arena: string; courtKey: string }) {
  const { search } = useLocation();

  // a cada 30 s: câmera ligada e live no YouTube aparecem/somem sem recarregar
  const court = useQuery({ queryKey: ["court", key], queryFn: () => fetchCourt(key), refetchInterval: 30_000 });
  const today = court.data?.today;
  const { date, isToday, setDay, freshToday } = useDay(today, court.data?.days);

  const clips = useQuery({
    queryKey: ["clips", key, date],
    queryFn: () => fetchClips(key, date!),
    enabled: Boolean(date),
    refetchInterval: isToday ? POLL_MS : false,
  });

  const [toast, dismissToast] = useNewClipToast(clips.data?.clips, date);
  const [seen] = useState(seenClips);
  useScrollMemory(Boolean(clips.data));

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
  // acabou de sair: vai no topo, com Enviar/Salvar ali mesmo; o resto fica na grade por hora.
  const featured = list[0] && isFresh(list[0].time_local, isToday, JUST_NOW_MIN) ? list[0] : undefined;
  const groups = groupByHour(featured ? list.slice(1) : list);
  const frame = frameOf(list);
  const c = court.data;
  // arena de uma quadra só: a página da arena pula pra cá, então "voltar" pra ela não faz sentido
  const backTo = venueKey && (c?.courts_count ?? 2) > 1 ? paths.arena(venueKey) : undefined;

  return (
    <BrandScope color={c?.brand?.color}>
      <AppHeader backTo={backTo} backLabel={c?.venue_name} right={<BrandLogo brand={c?.brand} className="size-9" />} />
      <Toast
        message={toast ?? (freshToday ? "Saiu um lance novo hoje. Toque pra ver." : null)}
        onClick={() => {
          if (toast) dismissToast();
          else if (today) setDay(today);
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      />
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 pb-10">
        <CourtHero
          venueName={backTo ? null : c?.venue_name}
          courtName={c?.name}
          live={c?.live && isToday}
          count={clips.data ? list.length : undefined}
          countLabel={date ? dayWord(date) : ""}
        />

        {/* leu o QR errado ou jogou em mais de uma: troca de quadra sem voltar */}
        {venueKey && (c?.courts?.length ?? 0) > 1 && (
          <nav aria-label="Trocar de quadra" className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto border-b border-line px-4">
            {c!.courts!.map((co) => (
              <Link
                key={co.key}
                to={paths.court(venueKey, co.key)}
                replace
                aria-current={co.key === key ? "page" : undefined}
                className={`-mb-px flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm font-bold transition ${
                  co.key === key ? "border-white text-white" : "border-transparent text-zinc-400 hover:text-white"
                }`}
              >
                {co.name}
              </Link>
            ))}
          </nav>
        )}

        {c?.live_stream && youtubeId(c.live_stream.watch_url) && <LiveEmbed url={c.live_stream.watch_url} title={c.name} />}
        {c?.live_stream && !youtubeId(c.live_stream.watch_url) && (
          <a
            href={c.live_stream.watch_url}
            target="_blank"
            rel="noreferrer"
            className="animate-rise-in flex items-center justify-between gap-3 rounded-2xl bg-rec px-4 py-3 text-white transition active:scale-[0.99]"
          >
            <span className="flex items-center gap-2.5">
              <span className="animate-pulse-dot size-2.5 rounded-full bg-white" />
              <span>
                <span className="font-mono block text-[11px] font-medium tracking-wider opacity-80">AO VIVO AGORA</span>
                <span className="block text-base font-bold">Assistir no YouTube</span>
              </span>
            </span>
            <ExternalLink className="size-5" />
          </a>
        )}

        {featured && <LatestClip key={featured.id} clip={featured} title={`loop · ${c?.venue_name ?? ""} · ${c?.name ?? ""}`} />}

        <SponsorStrip sponsors={c?.sponsors} variant="inline" />

        {today && date && (
          <section aria-label="Procurar o replay" className="flex flex-col gap-3">
            <h2 className="font-display text-2xl leading-none">Quando foi o lance?</h2>
            <DayChips today={today} days={c?.days ?? []} date={date} count={clips.data ? list.length : undefined} onDate={setDay} />
          </section>
        )}

        <HourBar hours={groups.map((g) => ({ hour: g.hour, count: g.clips.length }))} />

        {clips.isPending && <GallerySkeleton />}

        {clips.data && list.length === 0 && <EmptyState isToday={isToday} />}

        {groups.map((g) => (
          <HourGroup
            key={g.hour}
            hour={g.hour}
            clips={g.clips}
            isToday={isToday}
            frame={frame}
            seen={seen}
          />
        ))}

        <footer className="mt-4 text-center text-xs text-zinc-600">
          {list.length > 1 ? "Segure o dedo num replay pra ver a prévia · " : ""}
          Os vídeos ficam {c?.retention_days ?? 7} dias no ar
        </footer>
      </main>
    </BrandScope>
  );
}
