import "@fontsource-variable/urbanist";
import "@fontsource/dm-mono/400.css";
import "@fontsource/dm-mono/500.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider, useLocation, useParams } from "react-router";
import { NotFoundError } from "./api";
import { ArenaPage } from "./pages/ArenaPage";
import { ArenasPage } from "./pages/ArenasPage";
import { ClipPage } from "./pages/ClipPage";
import { CourtPage } from "./pages/CourtPage";
import { CourtRedirect } from "./pages/CourtRedirect";
import { CourtsListPage } from "./pages/CourtsListPage";
import { HomePage } from "./pages/HomePage";
import { paths } from "./routes";
import "./index.css";

const QrPage = lazy(() => import("./pages/QrPage").then((m) => ({ default: m.QrPage })));
const AdminApp = lazy(() => import("./admin/AdminApp"));
/** Painel novo (prévia de UX/UI), lado a lado com o atual pra comparar. */
const AdminApp2 = lazy(() => import("./admin2/App"));
const ArenaApp = lazy(() => import("./arena/ArenaApp"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err) => !(err instanceof NotFoundError) && count < 2,
      refetchOnWindowFocus: true,
    },
  },
});

/** Compat: `/galeria/:key?court=x` e `/g/:key` → /arenas/:key[/x] (o servidor também redireciona). */
/** /painel-novo/… (prévia, até 16/12/2026) → mesma tela em /painel/…, com a query. */
function PainelNovoRedirect() {
  const loc = useLocation();
  return <Navigate to={`${loc.pathname.replace(/^\/painel-novo/, "/painel")}${loc.search}`} replace />;
}

function LegacyGallery() {
  const { key = "" } = useParams();
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const court = params.get("court");
  params.delete("court");
  const rest = params.toString() ? `?${params}` : "";
  return <Navigate to={(court ? paths.court(key, court) : paths.arena(key)) + rest} replace />;
}
function LegacyReplay() {
  const { id = "" } = useParams();
  const { search } = useLocation();
  return <Navigate to={paths.replay(id) + search} replace />;
}

const router = createBrowserRouter([
  { path: "/", element: <HomePage /> },
  { path: "/arenas", element: <ArenasPage /> },
  { path: "/arenas/:arena", element: <ArenaPage /> },
  { path: "/arenas/:arena/:court", element: <CourtPage /> },
  {
    path: "/arenas/:arena/:court/qr",
    element: (
      <Suspense fallback={null}>
        <QrPage />
      </Suspense>
    ),
  },
  { path: "/quadras", element: <CourtsListPage /> },
  { path: "/replay/:id", element: <ClipPage /> },
  // Atalhos e URLs antigas (QR impresso, links compartilhados)
  { path: "/quadra/:key", element: <CourtRedirect /> },
  { path: "/quadra/:key/qr", element: <CourtRedirect qr /> },
  { path: "/q/:key", element: <CourtRedirect /> },
  { path: "/q/:key/qr", element: <CourtRedirect qr /> },
  { path: "/galeria/:key", element: <LegacyGallery /> },
  { path: "/g/:key", element: <LegacyGallery /> },
  { path: "/v/:id", element: <LegacyReplay /> },
  // Painel novo é o /painel (16/12/2026); o anterior fica em /painel-antigo por um tempo.
  {
    path: "/painel/*",
    element: (
      <Suspense fallback={<div className="min-h-svh bg-ink" />}>
        <AdminApp2 />
      </Suspense>
    ),
  },
  {
    path: "/painel-antigo/*",
    element: (
      <Suspense fallback={<div className="min-h-svh bg-ink" />}>
        <AdminApp />
      </Suspense>
    ),
  },
  // links e favoritos do período de prévia
  { path: "/painel-novo/*", element: <PainelNovoRedirect /> },
  {
    path: "/arena/*",
    element: (
      <Suspense fallback={<div className="min-h-svh bg-ink" />}>
        <ArenaApp />
      </Suspense>
    ),
  },
  { path: "*", element: <HomePage /> },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
