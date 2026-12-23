import { useEffect } from "react";

/** Nome da aba. Cada tela pública põe o seu: a prévia que o servidor escreve no link ficaria presa ao navegar. */
export function useTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
