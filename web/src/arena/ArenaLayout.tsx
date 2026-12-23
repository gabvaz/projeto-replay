import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChartColumn, Crop, Film, House, LogOut, Menu, Palette, QrCode, Receipt, TriangleAlert } from "lucide-react";
import { useEffect } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { LogoIcon } from "../components/Logo";
import { BrandLogo, BrandScope } from "../shared/brand";
import { brl } from "../shared/format";
import { get, portalFetch, type Me } from "./api";
import { LoadFailed } from "./ui";

const NAV = [
  { to: "/arena", label: "Início", icon: House, end: true, mobile: true },
  { to: "/arena/clips", label: "Replays", icon: Film, mobile: true },
  { to: "/arena/video", label: "Vídeo", icon: Crop, mobile: true },
  { to: "/arena/marca", label: "Marca", icon: Palette },
  { to: "/arena/quadras", label: "Quadras e cartazes", icon: QrCode },
  { to: "/arena/numeros", label: "Números", icon: ChartColumn },
  { to: "/arena/faturas", label: "Faturas", icon: Receipt },
] as const;
/** Telas que no celular ficam dentro de "Mais". */
const IN_MORE = NAV.filter((n) => !("mobile" in n)).map((n) => n.to as string);

const tabCls = (on: boolean) =>
  `flex min-h-14 touch-manipulation flex-col items-center justify-center gap-1 text-xs font-bold transition-colors ${on ? "text-white" : "text-zinc-400"}`;

export const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => get<Me>("/me") });

export function useLogout() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  return async () => {
    await portalFetch("/session", "DELETE").catch(() => {});
    qc.clear();
    navigate("/arena/entrar", { replace: true });
  };
}

export function ArenaLayout() {
  const me = useMe();
  const logout = useLogout();
  const { pathname } = useLocation();

  useEffect(() => {
    if (me.data) document.title = `${me.data.brand.name} · loop`;
  }, [me.data]);

  if (!me.data) {
    return (
      <div className="mx-auto min-h-svh max-w-5xl px-4 pt-[calc(1rem+env(safe-area-inset-top))]">
        {me.isError ? (
          <LoadFailed onRetry={() => void me.refetch()} />
        ) : (
          <div role="status" aria-label="Carregando" className="flex flex-col gap-6">
            <div className="skeleton h-13 w-48 rounded-xl" />
            <div className="skeleton h-19 rounded-2xl" />
          </div>
        )}
      </div>
    );
  }
  const { brand, overdue } = me.data;

  return (
    <BrandScope color={brand.color} className="min-h-svh md:flex">
      <aside className="sticky top-0 hidden h-svh w-64 shrink-0 flex-col border-r border-line bg-ink/60 p-4 md:flex">
        <div className="mb-8 flex items-center gap-3 px-2">
          {brand.logo_url ? <BrandLogo brand={brand} className="size-10" /> : <LogoIcon className="size-8" />}
          <div className="min-w-0">
            <p className="truncate font-semibold">{brand.name}</p>
            <p className="text-[13px] text-zinc-400">Portal da arena</p>
          </div>
        </div>
        <nav className="flex flex-col gap-1">
          {NAV.map(({ to, label, icon: Icon, ...rest }) => (
            <NavLink
              key={to}
              to={to}
              end={"end" in rest}
              className={({ isActive }) =>
                `flex min-h-11 items-center gap-3 rounded-full px-4 text-[15px] font-bold transition-colors ${
                  isActive ? "bg-white text-ink" : "text-zinc-400 hover:bg-white/5 hover:text-white"
                }`
              }
            >
              <Icon className="size-4.5" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-3">
          <button
            type="button"
            onClick={logout}
            className="flex min-h-11 items-center gap-3 rounded-full px-4 text-[15px] font-bold text-zinc-400 transition-colors hover:bg-white/5 hover:text-white"
          >
            <LogOut className="size-4.5" />
            Sair
          </button>
        </div>
      </aside>

      <main className="min-w-0 flex-1 px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:px-8 md:pt-8 md:pb-10">
        <div className="mx-auto max-w-5xl">
          {overdue.n > 0 && (
            <Link
              to="/arena/faturas"
              className="mb-4 flex items-center gap-3 rounded-2xl bg-red-500/15 px-4 py-3 text-[15px] text-red-100"
            >
              <TriangleAlert className="size-5 shrink-0 text-red-300" />
              <span>
                {overdue.n === 1 ? "1 mensalidade atrasada" : `${overdue.n} mensalidades atrasadas`}, <span className="font-bold">{brl(overdue.cents)}</span>
              </span>
            </Link>
          )}
          <Outlet />
        </div>
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-line bg-ink/92 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden">
        {NAV.filter((n) => "mobile" in n).map(({ to, label, icon: Icon, ...rest }) => (
          <NavLink
            key={to}
            to={to}
            end={"end" in rest}
            className={({ isActive }) => tabCls(isActive)}
          >
            <Icon className="size-5.5" />
            {label}
          </NavLink>
        ))}
        <NavLink
          to="/arena/mais"
          className={({ isActive }) => tabCls(isActive || IN_MORE.some((to) => pathname.startsWith(to)))}
        >
          <Menu className="size-5.5" />
          Mais
        </NavLink>
      </nav>
    </BrandScope>
  );
}
