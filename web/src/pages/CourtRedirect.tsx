import { useQuery } from "@tanstack/react-query";
import { Navigate, useLocation, useParams } from "react-router";
import { fetchCourt, NotFoundError } from "../api";
import { AppHeader } from "../components/AppHeader";
import { NotFound } from "../components/Directory";
import { paths } from "../routes";

/** /quadra/:key (QR antigo, código digitado na home) → /arenas/:arena/:quadra. */
export function CourtRedirect({ qr = false }: { qr?: boolean }) {
  const { key = "" } = useParams();
  const { search } = useLocation();
  const court = useQuery({ queryKey: ["court", key], queryFn: () => fetchCourt(key) });

  if (court.data?.venue_key) {
    const to = qr ? paths.courtQr(court.data.venue_key, key) : paths.court(court.data.venue_key, key);
    return <Navigate to={to + search} replace />;
  }
  if (court.error instanceof NotFoundError || (court.data && !court.data.venue_key)) {
    return (
      <>
        <AppHeader />
        <NotFound title="Quadra não encontrada">
          Confira o código <span className="font-mono text-zinc-200">{key}</span> ou escaneie de novo o QR ao lado
          do botão.
        </NotFound>
      </>
    );
  }
  return <div className="min-h-svh bg-ink" />;
}
