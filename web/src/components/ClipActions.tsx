import { Check, Download, Loader2, Send } from "lucide-react";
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

export type ClipRef = { id: string; play_url: string; download_url: string };
type State = "idle" | "loading" | "tap-again" | "done";
type Size = "md" | "lg";

const base = "flex flex-1 touch-manipulation items-center justify-center gap-2 rounded-2xl font-bold transition active:scale-[0.98] disabled:opacity-70";
const sizes: Record<Size, string> = { md: "px-3 py-2.5 text-sm", lg: "px-3 py-3.5 text-base whitespace-nowrap narrow:gap-1.5 narrow:px-1.5 narrow:text-sm short:py-2.5" };
const primaryCls = "bg-white text-ink hover:bg-nevoa";
const secondaryCls = "border border-line bg-surface-2 text-white hover:border-zinc-600";

type ActionProps = {
  clip: ClipRef;
  title: string;
  size?: Size;
  primary?: boolean;
  label?: string;
  /** Celular deitado: só o ícone (o nome continua pro leitor de tela), pra sobrar largura pra barra do vídeo. */
  tight?: boolean;
};

/** Baixa o vídeo uma vez e abre o menu de compartilhar com o arquivo. */
function useShareFile(clip: ClipRef, title: string) {
  const fileRef = useRef<File | null>(null);
  const [state, setState] = useState<State>("idle");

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
        setState("loading");
        const blob = await (await fetch(src)).blob();
        fileRef.current = new File([blob], `replay-${clip.id}.mp4`, { type: "video/mp4" });
        try {
          if (await shareFile(fileRef.current)) {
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
      setState(name === "AbortError" || !fileRef.current ? "idle" : "tap-again");
      if (name !== "AbortError") console.warn("compartilhar falhou", err);
      return false;
    }
  }

  return { state, setState, run };
}

/** Enviar o arquivo do replay (WhatsApp, Instagram…). */
export function SendButton({ clip, title, size = "md", primary = true, label = "Enviar", tight = false }: ActionProps) {
  const { state, setState, run } = useShareFile(clip, title);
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
    if (ok) sendEvent(clip.id, "share");
  }

  const text = { idle: label, loading: "Preparando…", "tap-again": "Toque pra enviar", done: "Link copiado" }[state];
  const Icon = { idle: Send, loading: Loader2, "tap-again": Send, done: Check }[state];
  return (
    <button
      type="button"
      onClick={send}
      disabled={state === "loading"}
      className={`${base} ${sizes[size]} ${primary || state === "tap-again" ? primaryCls : secondaryCls} ${state === "tap-again" ? "animate-pulse" : ""}`}
    >
      <Icon className={`size-5 shrink-0 ${state === "loading" ? "animate-spin" : ""}`} />
      <span className={tight && state === "idle" ? "short:sr-only" : ""}>{text}</span>
    </button>
  );
}

/** Salvar no celular: download comum; no iPhone, o menu com "Salvar vídeo". */
export function SaveButton({ clip, title, size = "md", primary = false, label = "Salvar", tight = false }: ActionProps) {
  const { state, run } = useShareFile(clip, title);
  if (!isIOS()) {
    return (
      <a href={clip.download_url} download className={`${base} ${sizes[size]} ${primary ? primaryCls : secondaryCls}`}>
        <Download className="size-5 shrink-0" />
        <span className={tight ? "short:sr-only" : ""}>{label}</span>
      </a>
    );
  }
  const text = { idle: label, loading: "Preparando…", "tap-again": "Toque pra salvar", done: label }[state];
  return (
    <button
      type="button"
      onClick={() =>
        void run(clip.download_url, async () => {
          location.href = clip.download_url;
        })
      }
      disabled={state === "loading"}
      className={`${base} ${sizes[size]} ${state === "tap-again" ? `${primaryCls} animate-pulse` : secondaryCls}`}
    >
      {state === "loading" ? <Loader2 className="size-5 shrink-0 animate-spin" /> : <Download className="size-5 shrink-0" />}
      <span className={tight && state === "idle" ? "short:sr-only" : ""}>{text}</span>
    </button>
  );
}

/** Só no iPhone: o "Salvar" abre o menu, e o vídeo vai pra galeria pelo "Salvar vídeo". */
export function IosSaveHint({ className = "" }: { className?: string }) {
  if (!isIOS()) return null;
  return <p className={`text-[11px] text-zinc-500 ${className}`}>No iPhone, “Salvar” abre o menu: toque em “Salvar vídeo”.</p>;
}
