import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router";

/**
 * Página recém-aberta pelo endereço/QR (não é recarregar nem voltar): começa do topo. Precisa disso porque o
 * React Router chama a primeira página de "POP" e dá a ela sempre a mesma chave ("default").
 */
let freshVisit = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "navigate";

/**
 * Voltar do replay cai no mesmo ponto da lista (sem isso, a cada lance aberto a busca recomeça do topo).
 * `ready`: a lista já está na tela, senão não há altura pra rolar. Página nova começa do topo.
 */
export function useScrollMemory(ready: boolean): void {
  const { key, pathname } = useLocation();
  const nav = useNavigationType();
  const slot = `loop-rolagem:${pathname}:${key}`;
  const first = useRef({ slot, nav }); // trocar de dia mexe no endereço (replace), mas a página é a mesma
  const done = useRef(false);

  useLayoutEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    let y = 0;
    if (first.current.nav === "POP" && !freshVisit) {
      try {
        y = Number(sessionStorage.getItem(first.current.slot)) || 0;
      } catch {
        /* sem armazenamento */
      }
    }
    freshVisit = false;
    window.scrollTo(0, y);
  }, [ready]);

  useEffect(() => {
    let t = 0;
    const onScroll = () => {
      if (!done.current) return;
      const y = window.scrollY;
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        try {
          sessionStorage.setItem(slot, String(Math.round(y)));
        } catch {
          /* sem armazenamento */
        }
      }, 120);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("scroll", onScroll);
    };
  }, [slot]);
}
