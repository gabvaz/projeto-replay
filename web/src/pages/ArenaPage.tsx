import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Star, WifiOff, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { hoursLabel, hoursParam, inHours, parseHours } from "../../../src/game";
import {
  fetchCourt,
  fetchVenue,
  fetchVenueClips,
  isFresh,
  NotFoundError,
  shiftDate,
  todayBrt,
  type ClipDetail,
  type ClipSummary,
  type DayCount,
} from "../api";
import { AppHeader } from "../components/AppHeader";
import { CourtStrip, CourtStripSkeleton } from "../components/CourtStrip";
import { DayPicker } from "../components/DayPicker";
import { NotFound } from "../components/Directory";
import { EmptyState } from "../components/EmptyState";
import { GameEmpty, GameHeader, GameSheet, type Game } from "../components/GameSheet";
import { frameOf, groupByHour, HourGroup } from "../components/HourGroup";
import { HourRail } from "../components/HourRail";
import { HowItWorks } from "../components/HowItWorks";
import { InstallSheet } from "../components/InstallSheet";
import { LatestClip } from "../components/LatestClip";
import { LiveEmbed } from "../components/LiveEmbed";
import { Logo } from "../components/Logo";
import { GallerySkeleton } from "../components/Skeletons";
import { StickyBar } from "../components/StickyBar";
import { SponsorStrip } from "../components/SponsorStrip";
import { TopLinks } from "../components/TabBar";
import { Toast } from "../components/Toast";
import { useInstallWay } from "../install";
import { remember } from "../mine";
import { toggleFav, usePlaces, visited } from "../places";
import { paths } from "../routes";
import { useScrollMemory } from "../scroll";
import { seenClips } from "../seen";
import { BrandLogo, BrandScope } from "../shared/brand";
import { useTitle } from "../shared/useTitle";

/*
 * /arenas/:arena e /arenas/:arena/:quadra — a mesma tela. A lista do dia vem com os replays de todas as
 * quadras; escolher uma quadra só filtra, na hora, sem pedir nada ao servidor nem apagar a lista. O
 * endereço acompanha (o QR de cada quadra cai aqui com ela já escolhida). Com `?d=…&h=19-21` (link do jogo,
 * /jogo/…), só aparecem os lances daquele horário, com a saída pro dia todo.
 */

const POLL_MS = 15_000;
const VENUE_POLL_MS = 30_000;
const TOAST_MS = 4_000;
/** O último lance ganha destaque no topo só enquanto é "o que acabou de acontecer"; depois, está na lista. */
const JUST_NOW_MIN = 30;

const clipsKey = (arena: string, date: string | undefined) => ["venue-clips", arena, date];

/** Avisa quando o poll traz replay que não estava na lista anterior da mesma quadra e dia. */
function useNewClipToast(clips: ClipSummary[] | undefined, scope: string) {
  const seen = useRef<{ scope: string; ids: Set<string> } | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!clips) return;
    const ids = new Set(clips.map((c) => c.id));
    const prev = seen.current;
    seen.current = { scope, ids };
    if (!prev || prev.scope !== scope) return;
    const fresh = clips.filter((c) => !prev.ids.has(c.id)).length;
    if (fresh === 0) return;
    setMessage(fresh === 1 ? "Seu lance ficou salvo." : `Mais ${fresh} lances estão prontos.`);
    const t = setTimeout(() => setMessage(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [clips, scope]);

  return [message, () => setMessage(null)] as const;
}

/**
 * Dia mostrado: o do endereço (`?d=`) ou o mais recente que tem replay (de manhã e depois da meia-noite
 * "hoje" ainda está vazio, e quem abre a página veio atrás do jogo de ontem). O dia escolhido sozinho não
 * muda com a página aberta (senão a lista pularia embaixo do dedo): quando sai um lance hoje, `freshToday`
 * avisa e a página oferece ir pra ele. Cada quadra tem o seu.
 */
function useDay(scope: string, today: string | undefined, days: DayCount[] | undefined) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const [autos, setAutos] = useState<Record<string, string>>({});
  if (!autos[scope] && today && days) setAutos({ ...autos, [scope]: days[0]?.date ?? today });

  const param = params.get("d");
  const auto = autos[scope];
  const date = param ?? auto;
  const h = param ? params.get("h") : null;
  return {
    date,
    /** Horário do jogo, quando a página abriu pelo link dele. Trocar de dia ou de quadra sai do jogo. */
    hours: useMemo(() => parseHours(h), [h]),
    isToday: Boolean(today) && date === today,
    autoOf: (s: string, list: DayCount[]) => autos[s] ?? list[0]?.date ?? today,
    setDay: (d: string) => setParams(d === auto ? {} : { d }, { replace: true, state }),
    freshToday: Boolean(today) && !param && date !== today && days?.[0]?.date === today,
  };
}

export function ArenaPage() {
  const { arena = "", court } = useParams();
  return <ArenaReplays key={arena} arena={arena} court={court ?? null} />;
}

/** Endereço que não bate (arena trocada, quadra de outra arena, código errado): acha a quadra pelo código. */
function LostCourt({ court, search }: { court: string; search: string }) {
  const q = useQuery({ queryKey: ["court", court], queryFn: () => fetchCourt(court) });
  if (q.isPending) return <div className="min-h-svh" />;
  if (q.data?.venue_key) return <Navigate to={paths.court(q.data.venue_key, court) + search} replace />;
  return (
    <>
      <AppHeader />
      <NotFound title="Quadra não encontrada">
        Confira o código <b className="text-white">{court}</b> ou escaneie de novo o QR ao lado do botão.
      </NotFound>
    </>
  );
}

function ArenaReplays({ arena, court }: { arena: string; court: string | null }) {
  const { search, state } = useLocation() as { search: string; state: { allSearch?: string } | null };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const listTop = useRef<HTMLDivElement>(null);

  const venue = useQuery({ queryKey: ["venue", arena], queryFn: () => fetchVenue(arena), refetchInterval: VENUE_POLL_MS });
  const v = venue.data;
  const today = v?.today;
  const courts = useMemo(() => v?.courts ?? [], [v]);
  const picked = court ? courts.find((co) => co.key === court) : undefined;

  const scope = court ?? "*";
  const days = v ? (court ? (picked?.days ?? []) : v.days) : undefined;
  const { date, hours, isToday, autoOf, setDay, freshToday } = useDay(scope, today, days);

  const loadDay = useCallback(
    (d: string) => ({ queryKey: clipsKey(arena, d), queryFn: () => fetchVenueClips(arena, d) }),
    [arena],
  );
  const clips = useQuery({
    ...loadDay(date ?? ""),
    enabled: Boolean(date),
    staleTime: 5_000,
    refetchInterval: isToday ? POLL_MS : false,
    placeholderData: keepPreviousData,
  });
  const changing = clips.isPlaceholderData;

  // abrindo a página: adianta os replays do dia do endereço (ou de hoje) junto com os dados da arena
  const firstDay = useRef(new URLSearchParams(search).get("d") ?? todayBrt());
  useEffect(() => {
    void queryClient.prefetchQuery({ ...loadDay(firstDay.current), staleTime: 5_000 });
  }, [queryClient, loadDay]);

  const dayList = useMemo(() => {
    const all = clips.data?.clips ?? [];
    return court ? all.filter((c) => c.court_key === court) : all;
  }, [clips.data, court]);
  const list = useMemo(() => (hours ? dayList.filter((c) => inHours(c.hour, hours)) : dayList), [dayList, hours]);

  // cada quadra abre no último dia dela: o que for diferente do dia na tela já vem buscado
  const theirDays = useMemo(() => [...new Set(courts.map((co) => co.days?.[0]?.date).filter((d): d is string => Boolean(d)))].join(), [courts]);
  const ready = Boolean(clips.data);
  useEffect(() => {
    if (!ready || !theirDays) return;
    const t = setTimeout(() => {
      for (const d of theirDays.split(",")) void queryClient.prefetchQuery({ ...loadDay(d), staleTime: 60_000 });
    }, 600);
    return () => clearTimeout(t);
  }, [ready, theirDays, queryClient, loadDay]);

  // saiu lance hoje com outro dia na tela: já busca, pra tocar no aviso e ver na hora
  useEffect(() => {
    if (freshToday && today) void queryClient.prefetchQuery(loadDay(today));
  }, [freshToday, today, queryClient, loadDay]);

  const [toast, dismissToast] = useNewClipToast(court && clips.data && !changing ? list : undefined, `${scope}|${date}|${hours ? hoursParam(hours) : ""}`);
  const [seen] = useState(seenClips);
  useScrollMemory(Boolean(clips.data));
  useTitle(["loop", v?.name, picked?.name].filter(Boolean).join(" · "));

  // atalho "Arena" da barra e arenas favoritas (só neste aparelho)
  const places = usePlaces();
  const fav = places.favs.includes(v?.key ?? "");
  const installWay = useInstallWay();
  const installSheet = useRef<HTMLDialogElement>(null);
  const [starred, setStarred] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (v?.key) visited(v.key, arena);
  }, [v?.key, arena]);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [note]);

  // mandar o jogo pro grupo: a folha abre na hora tocada
  const gameSheet = useRef<HTMLDialogElement>(null);
  const [gameHour, setGameHour] = useState<number | null>(null);
  useEffect(() => {
    if (gameHour !== null) gameSheet.current?.showModal();
  }, [gameHour]);

  // acabou de sair: vai no topo, com Enviar/Salvar ali mesmo; o resto fica na lista por hora.
  const featured = court && !changing && list[0] && isFresh(list[0].time_local, isToday, JUST_NOW_MIN) ? list[0] : undefined;
  const now = useMemo(() => {
    const groups = groupByHour(featured ? list.slice(1) : list);
    return { list, featured, groups, isToday, court, hours, frame: frameOf(list), rail: groups.map((g) => ({ hour: g.hour, count: g.clips.length })) };
  }, [list, featured, isToday, court, hours]);
  // trocando de dia, a lista de antes fica na tela até a nova chegar: nunca aparece vazia
  const settled = useRef(now);
  useEffect(() => {
    if (!changing) settled.current = now;
  }, [now, changing]);
  const shown = changing ? settled.current : now;

  if (venue.error instanceof NotFoundError || (v && court && !picked)) {
    if (court) return <LostCourt court={court} search={search} />;
    return (
      <>
        <AppHeader />
        <NotFound title="Arena não encontrada">
          Confira o endereço <b className="text-white">/arenas/{arena}</b> ou escaneie de novo o QR da quadra.
        </NotFound>
      </>
    );
  }
  // Endereço antigo da arena (trocado no painel) → endereço atual.
  if (v?.key && v.key !== arena) return <Navigate to={(court ? paths.court(v.key, court) : paths.arena(v.key)) + search} replace />;
  // Uma quadra só: a página dela já é a da arena.
  if (v && !court && courts.length === 1) return <Navigate to={paths.court(v.key, courts[0].key) + search} replace />;

  /** Trocar de quadra mantém o dia, se ela tem replay nele; senão vai pro dia mais recente dela. */
  const searchFor = (key: string | null) => {
    const theirs = (key ? courts.find((co) => co.key === key)?.days : v?.days) ?? [];
    return date && date !== autoOf(key ?? "*", theirs) && theirs.some((d) => d.date === date) ? `?d=${date}` : "";
  };
  const hrefOf = (key: string | null) => (key ? paths.court(arena, key) : paths.arena(arena)) + searchFor(key);
  /** "Voltar" do celular: da quadra volta pra "Todas" (se veio dela), e trocar de quadra não empilha páginas. */
  const pick = (key: string | null, e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (key === court) return;
    if (key === null && state?.allSearch === searchFor(null)) return void navigate(-1);
    void navigate(hrefOf(key), { replace: court !== null, state: key === null ? null : { allSearch: court ? state?.allSearch : search } });
  };
  const changeDay = (d: string) => {
    setDay(d);
    // estava no meio da lista: a do outro dia começa do começo
    const top = listTop.current;
    if (top && top.getBoundingClientRect().top < 0) top.scrollIntoView();
  };

  /** Abrindo um replay: o que a tela dele precisa já está aqui, então o vídeo começa sem esperar o servidor. */
  const onOpen = (clip: ClipSummary) => {
    const key = clip.court_key;
    if (!v || !date || !key || changing) return;
    const detail: ClipDetail = {
      ...clip,
      date_local: date,
      court_key: key,
      court_name: clip.court_name ?? "",
      venue_name: v.name,
      venue_key: v.key,
      brand: v.brand,
      sponsors: v.sponsors,
    };
    queryClient.setQueryData(["clip", clip.id], detail);
    queryClient.setQueryData(["clips", key, date], { date, clips: (clips.data?.clips ?? []).filter((c) => c.court_key === key) });
  };

  const star = () => {
    if (!v) return;
    if (!toggleFav(v.key)) return;
    if (!installWay) return setNote("Arena favorita salva.");
    setStarred(true);
    installSheet.current?.showModal();
  };

  const on = courts.filter((c) => c.live).length;
  const longName = (v?.name.length ?? 0) > 11;
  const game: Game | null = v && date && hours ? { arena: { key: v.key, name: v.name }, court: picked ?? null, date, hours } : null;
  const wholeDay = () => {
    if (date) setDay(date);
    window.scrollTo({ top: 0 });
  };
  const streams = courts.filter((co) => co.live_stream && (!court || co.key === court));
  const loading = venue.isPending || (clips.isPending && !venue.isError);
  const sponsors = v?.sponsors?.some((s) => s.image_url) ? <SponsorStrip sponsors={v.sponsors} variant="inline" /> : undefined;
  const failed = !v && venue.isError ? venue : !clips.data && clips.isError ? clips : null;

  return (
    <BrandScope color={v?.brand?.color}>
      <Toast
        message={note ?? toast ?? (freshToday ? "Saiu um lance novo hoje. Toque pra ver." : null)}
        onClick={() => {
          if (note) return setNote(null);
          if (toast) dismissToast();
          else if (today) setDay(today);
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
      />
      <main className="mx-auto max-w-5xl px-4 pt-[env(safe-area-inset-top)] pb-10">
        <header className="flex items-center gap-3 pt-4 pb-3">
          <BrandLogo brand={v?.brand} className="h-11 w-auto max-w-24" />
          <div className="min-w-0 flex-1">
            <h1 className={`font-display ${longName ? "line-clamp-2 text-[1.3rem] leading-[1.15] text-balance" : "truncate pb-0.5 text-[1.75rem] leading-tight"}`}>
              {v?.name ?? <span className="skeleton inline-block h-7 w-40 rounded-lg align-middle" />}
            </h1>
            {(on > 0 || courts.length === 1) && (
              <p className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-zinc-400">
                {courts.length === 1 && <span className="truncate text-zinc-200">{courts[0].name}</span>}
                {on > 0 && (
                  <>
                    <span className="size-2 shrink-0 rounded-full bg-ready" />
                    {picked?.live ? "câmera ligada" : on === 1 ? "1 câmera ligada" : `${on} câmeras ligadas`}
                  </>
                )}
              </p>
            )}
          </div>
          {v && (
            <button
              type="button"
              aria-pressed={fav}
              aria-label={fav ? `Tirar ${v.name} das favoritas` : `Favoritar ${v.name}`}
              onClick={star}
              className="-mr-2 flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-full transition-[scale,background-color] duration-150 hover:bg-white/10 active:scale-90"
            >
              <Star className={`size-6 ${fav ? "fill-current" : "text-zinc-300"}`} />
            </button>
          )}
          <TopLinks />
          <Link to="/" viewTransition aria-label="loop, início" className="-mr-2 flex h-11 shrink-0 items-center">
            <Logo className="h-9" />
          </Link>
        </header>

        {!v ? <CourtStripSkeleton /> : courts.length > 1 && <CourtStrip courts={courts} selected={court} hrefOf={hrefOf} onPick={pick} />}

        <div ref={listTop} />
        {today && date && (
          <StickyBar>
            <DayPicker
              today={today}
              days={days ?? []}
              date={date}
              count={clips.data && !changing ? dayList.length : undefined}
              onDate={changeDay}
              onHint={(d) => void queryClient.prefetchQuery({ ...loadDay(d), staleTime: 5_000 })}
            />
            {hours ? (
              <button
                type="button"
                onClick={wholeDay}
                aria-label={`Só das ${hoursLabel(hours)}. Ver o dia todo`}
                className="flex h-11 touch-manipulation items-center gap-2 rounded-full bg-surface-2 pr-3 pl-4 text-base font-bold whitespace-nowrap tabular-nums transition-[scale,background-color] duration-150 hover:bg-white/20 active:scale-[0.97]"
              >
                {hoursLabel(hours)} <X className="size-4.5" />
              </button>
            ) : (
              <HourRail hours={shown.rail} />
            )}
          </StickyBar>
        )}

        {/* live no YouTube rolando numa quadra: o player aqui mesmo */}
        {streams.length > 0 && (
          <div className="flex flex-col gap-3 pt-2 pb-4">
            {streams.map((co) => (
              <LiveEmbed key={co.key} url={co.live_stream!.watch_url} title={co.name} />
            ))}
          </div>
        )}

        <div className={`flex flex-col gap-6 pt-2 transition-opacity duration-150 ${changing ? "opacity-50 delay-150" : ""}`} aria-busy={changing}>
          {failed ? (
            <div className="flex flex-col items-center gap-4 py-16 text-center">
              <WifiOff className="size-10 text-zinc-500" />
              <p className="text-lg font-bold">Não deu pra carregar os replays.</p>
              <button type="button" onClick={() => void failed.refetch()} className="h-12 rounded-full bg-white px-6 font-extrabold text-ink active:scale-[0.97]">
                Tentar de novo
              </button>
            </div>
          ) : loading ? (
            <GallerySkeleton />
          ) : (
            <>
              {game && list.length > 0 && <GameHeader game={game} count={list.length} />}
              {shown.featured && (
                <LatestClip
                  key={shown.featured.id}
                  clip={shown.featured}
                  title={`loop · ${v?.name ?? ""} · ${picked?.name ?? ""}`}
                  frame={shown.frame}
                  seen={seen.has(shown.featured.id)}
                  onOpen={onOpen}
                  onUsed={() => {
                    if (shown.featured && v && picked && date) remember(shown.featured, { date_local: date, court_key: picked.key, court_name: picked.name, venue_name: v.name, venue_key: v.key }, true);
                  }}
                />
              )}
              {shown.list.length === 0 &&
                (shown.hours && date && today ? (
                  <GameEmpty
                    expired={date <= shiftDate(today, -(v?.retention_days ?? 7))}
                    retention={v?.retention_days ?? 7}
                    hours={shown.hours}
                    hasOthers={dayList.length > 0}
                    onWholeDay={wholeDay}
                  />
                ) : (
                  <EmptyState isToday={shown.isToday} />
                ))}
              {shown.groups.map((g, i) => (
                <HourGroup
                  key={g.hour}
                  hour={g.hour}
                  clips={g.clips}
                  isToday={shown.isToday}
                  frame={shown.frame}
                  seen={seen}
                  showCourt={!shown.court}
                  first={i === 0}
                  hours={shown.hours ? hoursParam(shown.hours) : undefined}
                  onOpen={onOpen}
                  onShare={shown.hours || changing ? undefined : setGameHour}
                  insert={i === 0 ? sponsors : undefined}
                />
              ))}
              {shown.groups.length === 0 && sponsors}
              {shown.hours && list.length > 0 && dayList.length > list.length && (
                <button type="button" onClick={wholeDay} className="h-12 touch-manipulation self-center rounded-full bg-surface-2 px-6 text-base font-bold hover:bg-white/20 active:scale-[0.97]">
                  Ver o dia todo
                </button>
              )}
            </>
          )}
        </div>

        {(list.length > 0 || !isToday) && !loading && (
          <details className="group mt-8 rounded-2xl bg-surface">
            <summary className="flex min-h-13 cursor-pointer list-none items-center justify-between px-4 text-base font-bold">
              Como funciona o botão
              <ChevronDown className="size-5 text-zinc-400 transition-transform group-open:rotate-180" />
            </summary>
            <HowItWorks className="px-4 pb-5" />
          </details>
        )}

        {v && installWay && !loading && (
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => {
              setStarred(false);
              installSheet.current?.showModal();
            }}
            className="mt-3 flex min-h-13 w-full touch-manipulation items-center justify-between rounded-2xl bg-surface px-4 text-left text-base font-bold"
          >
            Colocar o loop na tela inicial
            <ChevronRight className="size-5 text-zinc-400" />
          </button>
        )}

        <footer className="mt-6 text-center text-[13px] text-zinc-400">
          {list.length > 1 ? "Segure o dedo num replay pra ver a prévia. " : ""}
          Os vídeos ficam {v?.retention_days ?? 7} dias no ar.
        </footer>
      </main>
      {v && date && (
        <GameSheet
          ref={gameSheet}
          arena={{ key: v.key, name: v.name }}
          courts={courts}
          court={picked ?? null}
          date={date}
          clips={clips.data?.clips ?? []}
          hour={gameHour}
          onClose={() => setGameHour(null)}
          onDone={() => gameSheet.current?.close()}
        />
      )}
      {v && <InstallSheet ref={installSheet} way={installWay} arena={v.name} justStarred={starred} />}
    </BrandScope>
  );
}
