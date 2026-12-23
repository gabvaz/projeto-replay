import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { fetchVenues } from "../api";
import { AppHeader } from "../components/AppHeader";
import { ArenaCard, ListSkeleton } from "../components/Directory";
import { HowItWorks } from "../components/HowItWorks";
import { RecDot } from "../components/Logo";
import { favsFirst, usePlaces } from "../places";
import { paths } from "../routes";
import { useScrollMemory } from "../scroll";
import { useTitle } from "../shared/useTitle";

function CourtCodeForm() {
  const navigate = useNavigate();
  const id = useId();
  const [code, setCode] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    const key = code.trim().toLowerCase().replace(/\s+/g, "");
    if (key) navigate(paths.courtShort(key), { viewTransition: true });
  }

  return (
    <form onSubmit={submit} className="w-full max-w-md">
      <label htmlFor={id} className="mb-2 block text-base font-bold">
        Tem o código da quadra?
      </label>
      <div className="flex h-14 items-center gap-2 rounded-full bg-surface-2 pr-1.5 pl-5 focus-within:ring-2 focus-within:ring-white">
        <input
          id={id}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="ex.: quadra01"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          className="min-w-0 flex-1 bg-transparent text-lg font-semibold outline-none placeholder:text-zinc-400"
        />
        <button type="submit" disabled={!code.trim()} aria-label="Ver replays" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-white text-ink transition-opacity disabled:opacity-40">
          <ArrowRight className="size-5" strokeWidth={2.5} />
        </button>
      </div>
      <p className="mt-2 text-[15px] text-zinc-300">Ou escaneie o QR ao lado do botão.</p>
    </form>
  );
}

/** Quantas arenas cabem no início antes de mandar pra lista completa. */
const HOME_ARENAS = 4;

export function HomePage() {
  const venues = useQuery({ queryKey: ["venues"], queryFn: fetchVenues });
  const places = usePlaces();
  const list = favsFirst(venues.data?.venues ?? [], places);
  useScrollMemory(!venues.isPending);
  useTitle("loop");

  return (
    <>
      <AppHeader />
      <main className="mx-auto flex max-w-5xl flex-col gap-10 px-4 pb-14">
        <section className="grid gap-8 pt-2 lg:grid-cols-2 lg:items-start lg:gap-14 lg:pt-10">
          <div>
            <h1 className="font-display text-[2.6rem] leading-[1.02] sm:text-6xl">
              Seu melhor lance
              <RecDot />
              <br />
              Em 20 segundos
              <RecDot />
            </h1>
            <p className="mt-3 max-w-md text-lg leading-snug text-zinc-300">Apertou o botão, o vídeo tá no seu celular. Sem app, sem cadastro.</p>
          </div>
          {(venues.isPending || list.length > 0) && (
            <div className="flex flex-col gap-3">
              <h2 className="text-xl font-extrabold">Onde você jogou?</h2>
              {venues.isPending && <ListSkeleton rows={1} card />}
              {list.slice(0, HOME_ARENAS).map((v) => (
                <ArenaCard key={v.key} to={paths.arena(v.key)} photo={v.last_thumb_url} brand={v.brand} name={v.name} city={v.city} courts={v.courts} today={v.clips_today} last={v.last_clip_at} fav={places.favs.includes(v.key)} />
              ))}
              <p className="flex gap-6">
                {[
                  { to: paths.arenas, label: "Todas as arenas" },
                  { to: paths.courts, label: "Todas as quadras" },
                ].map((l) => (
                  <Link key={l.to} to={l.to} viewTransition className="flex min-h-11 items-center text-base font-bold text-zinc-300 underline decoration-zinc-600 underline-offset-4 hover:text-white">
                    {l.label}
                  </Link>
                ))}
              </p>
            </div>
          )}
        </section>

        <CourtCodeForm />

        <section className="flex flex-col gap-5">
          <h2 className="text-xl font-extrabold">Como funciona</h2>
          <HowItWorks />
        </section>

        <footer className="text-[13px] text-zinc-400">Os vídeos ficam 7 dias no ar.</footer>
      </main>
    </>
  );
}
