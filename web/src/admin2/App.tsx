import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router";
import { UnauthorizedError } from "../admin/api";
import { LoginPage } from "../admin/pages/LoginPage";
import { Layout } from "./Layout";
import { BASE, P } from "./paths";
import { ConfirmProvider } from "./ui";
import { AccountPage } from "./pages/AccountPage";
import { DevicePage } from "./pages/DevicePage";
import { DevicesPage } from "./pages/DevicesPage";
import { EquipmentPage } from "./pages/EquipmentPage";
import { FinancePage } from "./pages/FinancePage";
import { HomePage } from "./pages/HomePage";
import { VenuePage } from "./pages/VenuePage";
import { VenuesPage } from "./pages/VenuesPage";

function toLogin(err: unknown) {
  if (err instanceof UnauthorizedError && !location.pathname.startsWith(P.login)) {
    location.assign(`${P.login}?next=${encodeURIComponent(location.pathname + location.search)}`);
  }
}

function useNoIndex() {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    const prev = document.title;
    document.title = "loop · Painel";
    return () => {
      meta.remove();
      document.title = prev;
    };
  }, []);
}

/**
 * Painel (`/painel`; foi a prévia em `/painel-novo` até 16/12/2026). O anterior segue em `/painel-antigo`.
 * Mesma API `/admin/*`, mesma sessão e mesmos dados.
 */
export default function AdminApp2() {
  useNoIndex();
  const [client] = useState(
    () =>
      new QueryClient({
        queryCache: new QueryCache({ onError: toLogin }),
        mutationCache: new MutationCache({ onError: toLogin }),
        defaultOptions: {
          queries: {
            retry: (count, err) => !(err instanceof UnauthorizedError) && count < 1,
            staleTime: 15_000,
            refetchOnWindowFocus: true,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <Routes>
          <Route path="entrar" element={<LoginPage />} />
          <Route element={<Layout />}>
            <Route index element={<HomePage />} />
            <Route path="dispositivos" element={<DevicesPage />} />
            <Route path="dispositivos/:id" element={<DevicePage />} />
            <Route path="arenas" element={<VenuesPage />} />
            <Route path="arenas/:id" element={<VenuePage />} />
            <Route path="financeiro" element={<FinancePage />} />
            <Route path="equipamentos" element={<EquipmentPage />} />
            <Route path="conta" element={<AccountPage />} />
            <Route path="*" element={<Navigate to={BASE} replace />} />
          </Route>
        </Routes>
      </ConfirmProvider>
    </QueryClientProvider>
  );
}
