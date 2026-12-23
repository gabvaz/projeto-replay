import { CalendarX2, Check, Send } from "lucide-react";
import { useState, type ReactNode, type Ref } from "react";
import { hoursLabel, hoursParam, inHours, pickHour, type GameHours } from "../../../src/game";
import { dayFull, type ClipSummary } from "../api";
import { paths } from "../routes";
import { RecDot } from "./Logo";
import { Sheet } from "./Sheet";

type Court = { key: string; name: string };

export type Game = {
  arena: { key: string; name: string };
  /** null = todas as quadras. */
  court: Court | null;
  date: string;
  hours: GameHours;
};

const gameText = ({ arena, court, date, hours }: Game) =>
  `Lances do nosso jogo: ${arena.name}${court ? `, ${court.name}` : ""}, ${dayFull(date)}, ${hoursLabel(hours)}`;

const PRIMARY = "flex touch-manipulation items-center justify-center gap-2 rounded-full bg-white font-extrabold whitespace-nowrap text-ink transition-[scale,opacity] duration-150 active:scale-[0.97] disabled:opacity-40";

/** Manda o link que abre só os lances desse jogo (menu do celular; no computador, copia). */
export function ShareGame({ game, disabled, className, label = "Mandar link", onDone }: { game: Game; disabled?: boolean; className: string; label?: string; onDone?: () => void }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const url = `${location.origin}${paths.game(game.arena.key, game.court?.key ?? null, game.date, hoursParam(game.hours))}`;

  async function send() {
    const text = gameText(game);
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Lances do jogo", text, url });
        onDone?.();
        return;
      }
      await navigator.clipboard.writeText(`${text}\n${url}`);
      setState("copied");
      setTimeout(() => setState("idle"), 2000);
    } catch (err) {
      if ((err as DOMException)?.name !== "AbortError") setState("failed");
    }
  }

  return (
    <>
      <button type="button" onClick={() => void send()} disabled={disabled} className={`${PRIMARY} ${className}`}>
        {state === "copied" ? <Check className="size-5 shrink-0" /> : <Send className="size-5 shrink-0" />}
        {state === "copied" ? "Link copiado" : label}
      </button>
      {state === "failed" && (
        <p role="status" className="mt-2 text-sm text-zinc-300">
          Não deu pra abrir o menu. Copie o link: <span className="font-semibold break-all text-white select-all">{url}</span>
        </p>
      )}
    </>
  );
}

function Chips({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend className="pb-2 text-[15px] font-semibold text-zinc-300">{label}</legend>
      <div className="flex flex-wrap gap-2">{children}</div>
    </fieldset>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`min-h-11 touch-manipulation rounded-full px-4 text-base font-bold tabular-nums transition-colors ${on ? "bg-white text-ink" : "bg-white/10 text-white hover:bg-white/20"}`}
    >
      {children}
    </button>
  );
}

export type GameSheetProps = {
  arena: Game["arena"];
  courts: Court[];
  /** Quadra já escolhida na página: não pergunta de novo. */
  court: Court | null;
  date: string;
  /** Replays do dia, de todas as quadras. */
  clips: ClipSummary[];
  /** Hora tocada na lista. */
  hour: number;
  onDone: () => void;
};

/** Escolhe quadra e horário (já vem com a hora tocada) e manda o link. Jogo que passa de uma hora: toca na outra. */
function GameForm({ arena, courts, court, date, clips, hour, onDone }: GameSheetProps) {
  const [hours, setHours] = useState<GameHours>({ from: hour, to: hour + 1 });
  const [picked, setPicked] = useState<Court | null>(() => {
    if (court) return court;
    // só uma quadra teve lance nessa hora: é ela
    const keys = new Set(clips.filter((c) => c.hour === hour).map((c) => c.court_key));
    return keys.size === 1 ? (courts.find((c) => keys.has(c.key)) ?? null) : null;
  });

  const ofCourt = picked ? clips.filter((c) => c.court_key === picked.key) : clips;
  const withClips = courts.filter((co) => clips.some((c) => c.court_key === co.key));
  const all = [...new Set([...ofCourt.map((c) => c.hour), hour])].sort((a, b) => a - b);
  const count = ofCourt.filter((c) => inHours(c.hour, hours)).length;

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-2xl leading-tight font-extrabold">Mandar os lances do jogo</h2>
        <p className="mt-1 text-base text-zinc-300">Quem abrir o link vê só os replays desse horário.</p>
      </div>
      {!court && withClips.length > 1 && (
        <Chips label="Qual quadra?">
          <Chip on={!picked} onClick={() => setPicked(null)}>
            Todas
          </Chip>
          {withClips.map((co) => (
            <Chip key={co.key} on={picked?.key === co.key} onClick={() => setPicked(co)}>
              {co.name}
            </Chip>
          ))}
        </Chips>
      )}
      <Chips label="Que horas foi o jogo? Pode marcar mais de uma.">
        {all.map((h) => (
          <Chip key={h} on={inHours(h, hours)} onClick={() => setHours(pickHour(hours, h))}>
            {h}h
          </Chip>
        ))}
      </Chips>
      <div>
        <p className="pb-3 text-base font-semibold" aria-live="polite">
          {picked ? `${picked.name}, ` : ""}
          {hoursLabel(hours)}: {count === 0 ? "nenhum lance" : count === 1 ? "1 lance" : `${count} lances`}
        </p>
        <ShareGame game={{ arena, court: picked, date, hours }} disabled={count === 0} onDone={onDone} className="h-13 w-full text-[17px]" />
      </div>
    </div>
  );
}

/** `hour` nulo = fechada; cada abertura começa da hora tocada. */
export function GameSheet({ ref, hour, onClose, ...form }: Omit<GameSheetProps, "hour"> & { ref: Ref<HTMLDialogElement>; hour: number | null; onClose: () => void }) {
  return (
    <Sheet ref={ref} label="Mandar os lances do jogo" onClose={onClose}>
      {hour !== null && <GameForm {...form} hour={hour} />}
    </Sheet>
  );
}

/** Chegou pelo link do jogo: de que jogo é, e como passar adiante. */
export function GameHeader({ game, count }: { game: Game; count: number }) {
  return (
    <section aria-label="Lances do jogo" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl bg-surface p-4">
      <div className="min-w-0 flex-1">
        <h2 className="text-xl leading-tight font-extrabold">Lances do jogo</h2>
        <p className="mt-0.5 text-[15px] font-semibold text-zinc-300">
          {game.court ? `${game.court.name}, ` : ""}
          {count === 1 ? "1 replay" : `${count} replays`}
        </p>
      </div>
      <ShareGame game={game} label="Mandar" className="h-12 px-5 text-base" />
    </section>
  );
}

/** O link abriu sem lance nenhum: já expirou, ou ninguém apertou o botão nesse horário. */
export function GameEmpty({ expired, retention, hours, hasOthers, onWholeDay }: { expired: boolean; retention: number; hours: GameHours; hasOthers: boolean; onWholeDay: () => void }) {
  return (
    <div className="animate-rise-in flex flex-col items-center py-12 text-center">
      <span className="flex size-20 items-center justify-center rounded-full bg-surface-2">
        <CalendarX2 className="size-9 text-zinc-300" />
      </span>
      <h2 className="font-display mt-5 text-3xl leading-tight text-balance">
        {expired ? "Esses lances já saíram do ar" : "Nenhum lance nesse horário"}
        <RecDot />
      </h2>
      <p className="mt-2 max-w-sm text-base text-zinc-300">
        {expired ? `Os vídeos ficam ${retention} dias no ar. Na próxima, salve logo depois do jogo.` : `Ninguém apertou o botão entre ${hoursLabel(hours).replace("às", "e").replace("à meia", "e meia")}.`}
      </p>
      {hasOthers && (
        <button type="button" onClick={onWholeDay} className={`${PRIMARY} mt-6 h-13 px-7 text-[17px]`}>
          Ver o dia todo
        </button>
      )}
    </div>
  );
}
