import { nowMinutesBrt, type ClipSummary } from "../api";
import { ClipCard, type ClipFrame } from "./ClipCard";
import { IosSaveHint, SaveButton, SendButton } from "./ClipActions";

/** "agora" / "há 4 min" / "há 1 h" a partir do HH:MM de hoje (Brasília). */
function agoToday(timeLocal: string): string {
  const [h, m] = timeLocal.split(":").map(Number);
  const min = nowMinutesBrt() - (h * 60 + m);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  return `há ${Math.floor(min / 60)} h`;
}

type Props = { clip: ClipSummary; title: string; frame: ClipFrame; seen: boolean; onOpen?: (clip: ClipSummary) => void; onUsed?: () => void };

/**
 * O lance que acabou de acontecer, com Enviar e Salvar ali mesmo: é o que quase todo mundo na quadra veio
 * buscar, então resolve sem abrir outra tela. Tocar na imagem abre o replay.
 */
export function LatestClip({ clip, title, frame, seen, onOpen, onUsed }: Props) {
  return (
    <section aria-label="Replay mais recente" className="sm:max-w-md">
      <h2 className="flex items-baseline gap-2 pb-2.5">
        <span className="text-xl leading-none font-extrabold">Acabou de sair</span>
        <span className="text-sm font-semibold text-zinc-400">{agoToday(clip.time_local)}</span>
      </h2>
      <div className={frame === "tall" ? "mx-auto max-w-72" : ""}>
        <ClipCard clip={clip} isToday frame={frame} seen={seen} eager onOpen={onOpen} />
      </div>
      <div className="mt-2.5 flex gap-2">
        <SendButton clip={clip} title={title} onUsed={onUsed} />
        <SaveButton clip={clip} title={title} onUsed={onUsed} />
      </div>
      <IosSaveHint className="mt-2 text-center" />
    </section>
  );
}
