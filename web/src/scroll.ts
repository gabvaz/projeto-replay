import { useLayoutEffect, useRef } from "react";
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

  // layout effect: ao sair, a limpeza roda antes de a tela nova encolher a página (e a rolagem ir pra zero)
  useLayoutEffect(() => {
    let t = 0;
    let y: number | null = null; // rolou e ainda não gravou
    const save = () => {
      window.clearTimeout(t);
      if (y === null) return;
      try {
        sessionStorage.setItem(slot, String(Math.round(y)));
      } catch {
        /* sem armazenamento */
      }
      y = null;
    };
    const onScroll = () => {
      if (!done.current) return;
      y = window.scrollY;
      window.clearTimeout(t);
      t = window.setTimeout(save, 120);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      save(); // rolou e tocou num lance logo em seguida
      window.removeEventListener("scroll", onScroll);
    };
  }, [slot]);
}
