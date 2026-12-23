import { useEffect, useSyncExternalStore } from "react";
import { useMatch } from "react-router";
import { isIOS } from "./components/ClipActions";

/*
 * Ícone na tela inicial. No Android o Chrome avisa quando dá pra instalar (`beforeinstallprompt`) e o botão
 * abre o pedido dele; no iPhone e nos outros navegadores só existe o caminho pelo menu, então a página ensina.
 */

type InstallEvent = Event & { prompt: () => Promise<unknown> };

let waiting: InstallEvent | null = null;
let done = false;
const watchers = new Set<() => void>();
const changed = () => watchers.forEach((w) => w());

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); // sem a faixa do Chrome: quem oferece é a página, na hora certa
  waiting = e as InstallEvent;
  changed();
});
window.addEventListener("appinstalled", () => {
  waiting = null;
  done = true;
  changed();
});

const installed = () => done || matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

/** Como dá pra colocar o ícone aqui; null = já tem, ou é computador sem suporte. */
export type InstallWay = "prompt" | "ios" | "menu" | null;
const way = (): InstallWay => (installed() ? null : waiting ? "prompt" : isIOS() ? "ios" : /Android/i.test(navigator.userAgent) ? "menu" : null);

export const useInstallWay = () =>
  useSyncExternalStore((w) => {
    watchers.add(w);
    return () => void watchers.delete(w);
  }, way);

export async function askInstall(): Promise<void> {
  const e = waiting;
  waiting = null; // o navegador só deixa usar o pedido uma vez
  await e?.prompt().catch(() => {});
  changed();
}

/** O que o ícone abre: na página de uma arena, a própria arena; no resto do site, o início. */
export function useManifest(): void {
  const arena = useMatch("/arenas/:arena/*")?.params.arena;
  const href = arena ? `/api/venues/${encodeURIComponent(arena)}/manifest` : "/manifest.webmanifest";
  useEffect(() => {
    const link = document.head.appendChild(Object.assign(document.createElement("link"), { rel: "manifest", href }));
    return () => link.remove();
  }, [href]);
}
