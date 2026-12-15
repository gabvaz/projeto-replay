import { SponsorStrip } from "../components/SponsorStrip";
import { useQuery } from "@tanstack/react-query";
import { CheckSquare, ExternalLink, SearchX, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useParams, useSearchParams } from "react-router";
import { fetchClips, fetchCourt, NotFoundError, type ClipSummary } from "../api";
import { AppHeader } from "../components/AppHeader";
import { IosSaveHint, MULTI_MAX, MultiActions } from "../components/ClipActions";
import { CourtHero } from "../components/CourtHero";
import { EmptyState } from "../components/EmptyState";
import { HourGroup } from "../components/HourGroup";
import { LatestClip } from "../components/LatestClip";
import { LiveEmbed, youtubeId } from "../components/LiveEmbed";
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

  // a cada 30 s: câmera ligada e live no YouTube aparecem/somem sem recarregar
  const court = useQuery({ queryKey: ["court", key], queryFn: () => fetchCourt(key), refetchInterval: 30_000 });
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

  // "Selecionar": marcar vários replays e enviar/salvar de uma vez
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [limitNote, setLimitNote] = useState(false);
  useEffect(() => {
    setSelecting(false);
    setPicked([]);
  }, [date]);
  const toggle = (id: string) =>
    setPicked((p) => {
      if (p.includes(id)) return p.filter((x) => x !== id);
      if (p.length >= MULTI_MAX) {
        setLimitNote(true);
        setTimeout(() => setLimitNote(false), 2500);
        return p;
      }
      return [...p, id];
    });
  const [tip, setTip] = useState(() => {
    try {
      return !localStorage.getItem("loop-tip-preview");
    } catch {
      return false;
    }
  });
  const closeTip = () => {
    setTip(false);
    try {
      localStorage.setItem("loop-tip-preview", "1");
    } catch {
      /* modo privado */
    }
  };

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
  // hoje: o mais recente vai no topo, com Enviar/Salvar; o resto fica na grade por hora.
  // Selecionando, ele volta pra grade (dá pra marcar junto).
  const featured = isToday && !selecting ? list[0] : undefined;
  const groups = groupByHour(featured ? list.slice(1) : list);
  const pickedSet = new Set(picked);
  const pickedClips = list.filter((x) => pickedSet.has(x.id));
  const shareTitle = `loop · ${court.data?.venue_name ?? ""} · ${court.data?.name ?? ""}`;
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
            action={
              list.length > 1 ? (
                <button
                  type="button"
                  onClick={() => {
                    setSelecting((v) => !v);
                    setPicked([]);
                  }}
                  aria-pressed={selecting}
                  className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-semibold transition ${
                    selecting ? "bg-white text-ink" : "bg-surface text-zinc-300 hover:text-white"
                  }`}
                >
                  {selecting ? <X className="size-4" /> : <CheckSquare className="size-4" />}
                  {selecting ? "Cancelar" : "Selecionar"}
                </button>
              ) : undefined
            }
          />
        )}

        {selecting ? (
          <p className="text-sm text-zinc-400">Toque nos replays pra marcar (até {MULTI_MAX}) e envie ou salve todos de uma vez.</p>
        ) : (
          tip &&
          list.length > 1 && (
            <p className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-xs text-zinc-400">
              <span>
                <strong className="text-zinc-200">Dica:</strong> segure o dedo num replay pra ver a prévia sem abrir.
              </span>
              <button type="button" onClick={closeTip} aria-label="Fechar dica" className="rounded-full p-1 hover:bg-white/10">
                <X className="size-3.5" />
              </button>
            </p>
          )
        )}

        {clips.isPending && <GallerySkeleton featured={false} aspect="aspect-[3/4]" />}

        {clips.data && list.length === 0 && <EmptyState isToday={isToday} />}

        {groups.map((g) => (
          <HourGroup
            key={g.hour}
            hour={g.hour}
            clips={g.clips}
            isToday={isToday}
            selection={selecting ? { ids: pickedSet, toggle } : null}
          />
        ))}

        <footer className={`mt-4 text-center text-xs text-zinc-600 ${selecting ? "pb-36" : ""}`}>
          {isToday && clips.data ? "Atualiza sozinho a cada 15 s · " : ""}
          Os vídeos ficam {c?.retention_days ?? 7} dias no ar
        </footer>
      </main>

      {selecting && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-ink/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl">
          <div className="mx-auto flex max-w-3xl flex-col gap-2 px-4 py-3">
            <p className="text-center text-sm font-semibold">
              {limitNote
                ? `No máximo ${MULTI_MAX} de uma vez`
                : picked.length
                  ? `${picked.length} ${picked.length === 1 ? "replay selecionado" : "replays selecionados"}`
                  : "Nenhum replay selecionado"}
            </p>
            <MultiActions
              clips={pickedClips}
              title={shareTitle}
              onDone={() => {
                setSelecting(false);
                setPicked([]);
              }}
            />
            <IosSaveHint className="text-center" />
          </div>
        </div>
      )}
    </BrandScope>
  );
}
