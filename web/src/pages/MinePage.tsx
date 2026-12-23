import { Clock, SquarePlay } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { dayTitle, expiryLabel, todayBrt } from "../api";
import { AppHeader } from "../components/AppHeader";
import { ClipCard } from "../components/ClipCard";
import { DirectoryHero } from "../components/Directory";
import { frameOf, GRID } from "../components/HourGroup";
import { RecDot } from "../components/Logo";
import { forgetAll, useMyClips, type MyClip } from "../mine";
import { homeArena, usePlaces } from "../places";
import { paths } from "../routes";
import { useScrollMemory } from "../scroll";
import { useTitle } from "../shared/useTitle";

type Day = { id: string; date: string; venue: string; expires: string; clips: MyClip[] };

/** Um grupo por dia e arena; todos os lances de um dia expiram praticamente juntos (vale o primeiro a sair). */
function byDay(clips: MyClip[]): Day[] {
  const days = new Map<string, Day>();
  for (const c of clips) {
    const id = `${c.date_local}-${c.venue_key ?? c.venue_name}`;
    const d = days.get(id) ?? { id, date: c.date_local, venue: c.venue_name, expires: c.expires_at, clips: [] };
    d.clips.push(c);
    if (c.expires_at < d.expires) d.expires = c.expires_at;
    days.set(id, d);
  }
  return [...days.values()];
}

/** Sai do ar hoje ou amanhã. */
const ending = (expires: string) => Date.parse(`${expires.replace(" ", "T")}Z`) - Date.now() < 2 * 86_400_000;

function Empty() {
  const arena = homeArena(usePlaces());
  return (
    <div className="animate-rise-in flex flex-col items-center py-12 text-center">
      <span className="flex size-20 items-center justify-center rounded-full bg-surface-2">
        <SquarePlay className="size-9 text-zinc-300" />
      </span>
      <h2 className="font-display mt-5 text-3xl leading-tight">
        Nenhum lance ainda
        <RecDot />
      </h2>
      <p className="mt-2 max-w-sm text-base text-zinc-300">Os replays que você assistir, enviar ou salvar aparecem aqui sozinhos, sem cadastro.</p>
      <Link
        to={arena ? paths.arena(arena) : paths.arenas}
        viewTransition
        className="mt-6 flex h-13 items-center rounded-full bg-white px-7 text-[17px] font-extrabold text-ink active:scale-[0.97]"
      >
        Procurar meu lance
      </Link>
    </div>
  );
}

/** Limpar pede confirmação no próprio botão. */
function ClearButton() {
  const [sure, setSure] = useState(false);
  return (
    <button
      type="button"
      onClick={() => (sure ? forgetAll() : setSure(true))}
      onBlur={() => setSure(false)}
      className={`min-h-11 touch-manipulation rounded-full px-5 text-[15px] font-bold ${sure ? "bg-white text-ink" : "text-zinc-300 underline decoration-zinc-600 underline-offset-4 hover:text-white"}`}
    >
      {sure ? "Toque de novo pra limpar" : "Limpar esta lista"}
    </button>
  );
}

/** /meus-lances: o que a pessoa assistiu, enviou ou salvou neste aparelho. */
export function MinePage() {
  const clips = useMyClips();
  const kept = useMemo(() => clips.filter((c) => c.kept), [clips]);
  const [tab, setTab] = useState<"kept" | "all" | null>(null);
  const showing = tab ?? (kept.length > 0 ? "kept" : "all");
  const list = showing === "kept" ? kept : clips;
  const days = useMemo(() => byDay(list), [list]);
  const frame = frameOf(list);
  const today = todayBrt();
  const last = days.filter((d) => ending(d.expires));
  const lastCount = last.reduce((n, d) => n + d.clips.length, 0);
  useScrollMemory(true);
  useTitle("loop · Meus lances");

  const segment = (id: "kept" | "all", label: string, n: number) => (
    <button
      type="button"
      aria-pressed={showing === id}
      onClick={() => setTab(id)}
      className={`flex h-11 touch-manipulation items-center gap-2 rounded-full px-4 text-base font-bold transition-colors ${showing === id ? "bg-white text-ink" : "bg-surface-2 text-white hover:bg-white/20"}`}
    >
      {label} <span className={`tabular-nums ${showing === id ? "text-ink/70" : "text-zinc-400"}`}>{n}</span>
    </button>
  );

  return (
    <>
      <AppHeader />
      <main className="mx-auto flex max-w-5xl flex-col gap-5 px-4 pb-10">
        <DirectoryHero title="Meus lances" subtitle={clips.length > 0 ? "Só neste aparelho, sem cadastro." : undefined} />
        {clips.length === 0 ? (
          <Empty />
        ) : (
          <>
            <div role="group" aria-label="Quais lances" className="flex gap-2">
              {segment("kept", "Enviados e salvos", kept.length)}
              {segment("all", "Todos", clips.length)}
            </div>
            {lastCount > 0 && days.length > last.length && (
              <button
                type="button"
                onClick={() => document.getElementById(`dia-${last[0].id}`)?.scrollIntoView({ behavior: "smooth" })}
                className="flex min-h-12 touch-manipulation items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-left text-[15px] font-semibold active:scale-[0.99]"
              >
                <Clock className="size-5 shrink-0 text-warn" />
                {lastCount === 1 ? "1 lance sai" : `${lastCount} lances saem`} do ar até amanhã. Se ainda não salvou, salve no celular.
              </button>
            )}
            {list.length === 0 && <p className="py-8 text-base text-zinc-300">Você ainda não enviou nem salvou nenhum lance. Os que você assistiu estão em “Todos”.</p>}
            {days.map((d, i) => (
              <section key={d.id} id={`dia-${d.id}`} className="scroll-mt-20 pt-1">
                <h2 className="flex items-baseline gap-2 pb-2.5">
                  <span className="text-xl leading-tight font-extrabold">{dayTitle(d.date)}</span>
                  <span className="min-w-0 truncate text-sm font-semibold text-zinc-400">{d.venue}</span>
                  <span className={`ml-auto flex shrink-0 items-center gap-1.5 self-center text-sm font-semibold ${ending(d.expires) ? "text-warn" : "text-zinc-400"}`}>
                    {ending(d.expires) && <Clock className="size-4" />}
                    {expiryLabel(d.expires)}
                  </span>
                </h2>
                <div className={GRID[frame]}>
                  {d.clips.map((c, j) => (
                    <ClipCard key={c.id} clip={c} isToday={d.date === today} frame={frame} showCourt eager={i === 0 && j < 3} />
                  ))}
                </div>
              </section>
            ))}
            <footer className="mt-4 flex flex-col items-center gap-1 text-center text-[13px] text-zinc-400">
              Limpar tira os lances só daqui. Os vídeos seguem na página da quadra até expirar.
              <ClearButton />
            </footer>
          </>
        )}
      </main>
    </>
  );
}
