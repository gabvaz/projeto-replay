import { useEffect, useRef } from "react";

type Watcher = { onclose: (() => void) | null; destroy: () => void };

/** "Voltar" do Android (e Esc) fecha só o que está aberto por cima, sem sair da página. */
export function useBackCloses(close: () => void) {
  const now = useRef(close);
  now.current = close;
  useEffect(() => {
    const Ctor = (window as unknown as { CloseWatcher?: new () => Watcher }).CloseWatcher;
    if (Ctor) {
      const w = new Ctor();
      w.onclose = () => now.current();
      return () => w.destroy();
    }
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && now.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
