import { Check, Download, Loader2, RotateCw, Send } from "lucide-react";
import { useRef, useState } from "react";
import { sendEvent } from "../api";

/*
 * Enviar e Salvar um replay — o que quase todo mundo faz depois de achar o lance.
 * Enviar: compartilha o ARQUIVO (WhatsApp/Instagram); sem isso, o link; sem isso, copia o link.
 * Salvar: baixa o vídeo. No iPhone o download cai no app Arquivos, não na galeria: lá o Salvar abre o
 * menu de compartilhar com o arquivo, que tem "Salvar vídeo" (e o IosSaveHint avisa isso).
 * Safari exige gesto recente pro share: se baixar o vídeo demorar e o share for recusado, o arquivo
 * fica guardado e o próximo toque abre o menu na hora.
 */

export const isIOS = () =>
  typeof navigator !== "undefined" &&
  (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

/** O aparelho manda arquivo de vídeo pelo menu de compartilhar? (Computador quase nunca.) */
export const canShareVideo = () =>
  typeof navigator !== "undefined" &&
  typeof navigator.canShare === "function" &&
  navigator.canShare({ files: [new File([], "replay.mp4", { type: "video/mp4" })] });

export type ClipRef = {
  id: string;
  play_url: string;
  download_url: string;
  /** Arquivo feito no aparelho (vídeo em pé), em vez de baixado. `onProgress`: 0 a 1. */
  make?: (onProgress: (p: number) => void) => Promise<Blob>;
};
type State = "idle" | "loading" | "tap-again" | "done" | "failed";
type Size = "md" | "lg";

const base = "flex min-w-0 flex-1 touch-manipulation items-center justify-center gap-2 rounded-full font-extrabold whitespace-nowrap transition-[scale,background-color] duration-150 active:scale-[0.97] disabled:opacity-70";
const sizes: Record<Size, string> = { md: "h-12 px-3 text-base", lg: "h-13 px-3 text-[17px] narrow:gap-1.5 narrow:px-1.5 narrow:text-sm short:h-11 short:text-base" };
const primaryCls = "bg-white text-ink hover:bg-nevoa";
const secondaryCls = "bg-surface-2 text-white hover:bg-white/20";
/** Ação secundária do player: ícone com o nome embaixo. */
export const ICON_ACTION =
  "flex w-14 shrink-0 touch-manipulation flex-col items-center gap-1 rounded-xl py-1.5 text-xs font-semibold text-zinc-200 transition-[scale,color] duration-150 hover:text-white active:scale-90 disabled:opacity-50 short:w-11 narrow:w-12";
const iconName = "whitespace-nowrap short:sr-only";

type ActionProps = {
  clip: ClipRef;
  title: string;
  size?: Size;
  primary?: boolean;
  label?: string;
  /** Celular deitado: só o ícone (o nome continua pro leitor de tela), pra sobrar largura pra barra do vídeo. */
  tight?: boolean;
  /** Ícone com o nome embaixo, em vez de botão cheio. */
  icon?: boolean;
  /** Enviou ou salvou (entra em "Meus lances"). */
  onUsed?: () => void;
};

/** Baixa (ou faz) o vídeo uma vez e abre o menu de compartilhar com o arquivo. */
function useShareFile(clip: ClipRef, title: string) {
  const fileRef = useRef<File | null>(null);
  const [state, setState] = useState<State>("idle");
  const [progress, setProgress] = useState(0);

  async function getFile(src: string): Promise<File> {
    if (fileRef.current) return fileRef.current;
    setState("loading");
    const blob = clip.make ? await clip.make(setProgress) : await (await fetch(src)).blob();
    return (fileRef.current = new File([blob], `replay-${clip.id}${clip.make ? "-stories" : ""}.mp4`, { type: "video/mp4" }));
  }

  async function shareFile(file: File): Promise<boolean> {
    if (typeof navigator.canShare !== "function" || !navigator.canShare({ files: [file] })) return false;
    await navigator.share({ files: [file], title });
    return true;
  }

  /** `src`: de onde baixar; `fallback`: aparelho que não compartilha arquivo. true = enviou (menu ou fallback). */
  async function run(src: string, fallback: () => Promise<void>): Promise<boolean> {
    try {
      if (fileRef.current) {
        if (await shareFile(fileRef.current)) {
          setState("idle");
          return true;
        }
      } else if (typeof navigator.canShare === "function") {
        const file = await getFile(src);
        try {
          if (await shareFile(file)) {
            setState("idle");
            return true;
          }
        } catch (err) {
          if ((err as DOMException)?.name === "NotAllowedError") {
            setState("tap-again");
            return false;
          }
          throw err;
        }
      }
      setState("idle");
      await fallback();
      return true;
    } catch (err) {
      const name = (err as DOMException)?.name;
      setState(name === "AbortError" ? "idle" : fileRef.current ? "tap-again" : clip.make ? "failed" : "idle");
      if (name !== "AbortError") console.warn("compartilhar falhou", err);
      return false;
    }
  }

  /** Sem menu de compartilhar: guarda o arquivo feito no aparelho nos downloads. */
  async function save(): Promise<boolean> {
    try {
      const url = URL.createObjectURL(await getFile(""));
      const a = document.createElement("a");
      a.href = url;
      a.download = fileRef.current!.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setState("done");
      setTimeout(() => setState("idle"), 2000);
      return true;
    } catch (err) {
      console.warn("fazer o vídeo falhou", err);
      setState("failed");
      return false;
    }
  }

  const waiting = clip.make && progress > 0 ? `Preparando ${Math.round(progress * 100)}%` : "Preparando…";
  return { state, setState, run, save, waiting };
}

/** Enviar o arquivo do replay (WhatsApp, Instagram…). */
export function SendButton({ clip, title, size = "md", primary = true, label = "Enviar", tight = false, onUsed }: ActionProps) {
  const { state, setState, run, waiting } = useShareFile(clip, title);
  const pageUrl = `${location.origin}/replay/${clip.id}`;

  async function send() {
    const ok = await run(clip.play_url, async () => {
      if (typeof navigator.share === "function") {
        await navigator.share({ url: pageUrl, title });
        return;
      }
      await navigator.clipboard.writeText(pageUrl);
      setState("done");
      setTimeout(() => setState("idle"), 2000);
    });
    if (!ok) return;
    sendEvent(clip.id, "share");
    onUsed?.();
  }

  const text = { idle: label, loading: waiting, "tap-again": "Toque pra enviar", done: "Link copiado", failed: "Tentar de novo" }[state];
  const Icon = { idle: Send, loading: Loader2, "tap-again": Send, done: Check, failed: RotateCw }[state];
  return (
    <button
      type="button"
      onClick={send}
      disabled={state === "loading"}
      className={`${base} ${sizes[size]} ${tight ? "short:min-w-14 short:flex-none" : ""} ${primary || state === "tap-again" ? primaryCls : secondaryCls} ${state === "tap-again" ? "animate-pulse" : ""}`}
    >
      {!(tight && state === "tap-again") && <Icon className={`size-5 shrink-0 ${state === "loading" ? "animate-spin" : ""}`} />}
      <span className={tight ? (state === "idle" ? "short:sr-only" : "text-sm") : ""}>{text}</span>
    </button>
  );
}

/** Salvar no celular: download comum; no iPhone, o menu com "Salvar vídeo". */
export function SaveButton({ clip, title, size = "md", primary = false, label = "Salvar", tight = false, icon = false, onUsed }: ActionProps) {
  const { state, run, save, waiting } = useShareFile(clip, title);
  if (!isIOS() && !clip.make) {
    return (
      <a href={clip.download_url} download onClick={onUsed} className={icon ? ICON_ACTION : `${base} ${sizes[size]} ${primary ? primaryCls : secondaryCls}`}>
        <Download className={icon ? "size-6" : "size-5 shrink-0"} />
        <span className={icon ? iconName : tight ? "short:sr-only" : ""}>{label}</span>
      </a>
    );
  }
  const text = icon
    ? { idle: label, loading: "Espere…", "tap-again": "De novo", done: label, failed: label }[state]
    : { idle: label, loading: waiting, "tap-again": "Toque pra salvar", done: "Salvo", failed: "Tentar de novo" }[state];
  const Icon = { idle: Download, loading: Loader2, "tap-again": Download, done: icon ? Download : Check, failed: RotateCw }[state];
  const onClick = async () => {
    const ok = isIOS()
      ? await run(clip.download_url, async () => {
          location.href = clip.download_url;
        })
      : await save();
    if (!ok) return;
    if (clip.make) sendEvent(clip.id, "download"); // o arquivo não passou pelo servidor
    onUsed?.();
  };
  return (
    <button
      type="button"
      onClick={() => void onClick()}
      disabled={state === "loading"}
      aria-label={state === "tap-again" ? "Toque pra salvar" : undefined}
      className={icon ? `${ICON_ACTION} ${state === "tap-again" ? "animate-pulse bg-white text-ink hover:text-ink" : ""}` : `${base} ${sizes[size]} ${state === "tap-again" ? `${primaryCls} animate-pulse` : primary ? primaryCls : secondaryCls}`}
    >
      <Icon className={`${icon ? "size-6" : "size-5 shrink-0"} ${state === "loading" ? "animate-spin" : ""}`} />
      <span className={icon ? iconName : tight && state === "idle" ? "short:sr-only" : ""}>{text}</span>
    </button>
  );
}

/** Só no iPhone: o "Salvar" abre o menu, e o vídeo vai pra galeria pelo "Salvar vídeo". */
export function IosSaveHint({ className = "" }: { className?: string }) {
  if (!isIOS()) return null;
  return <p className={`text-xs text-zinc-400 ${className}`}>No iPhone, “Salvar” abre o menu: toque em “Salvar vídeo”.</p>;
}
