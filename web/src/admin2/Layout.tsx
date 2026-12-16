import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Building2, CircleUser, Cpu, House, Loader2, LogOut, Package, Wallet, type LucideIcon } from "lucide-react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { Logo } from "../components/Logo";
import { adminFetch, get, type DeviceRow, type Overview } from "../admin/api";
import { BASE, oldPanelPath, P } from "./paths";

type NavItem = { to: string; label: string; icon: LucideIcon; end?: boolean; badge?: number; badgeHint?: string };

/** Contagens que pedem ação: aparecem no menu, em qualquer tela. */
function useNavBadges() {
  const devices = useQuery({
    queryKey: ["devices"],
    queryFn: () => get<{ devices: DeviceRow[] }>("/devices"),
    refetchInterval: 30_000,
  });
  const overview = useQuery({ queryKey: ["overview"], queryFn: () => get<Overview>("/overview"), staleTime: 60_000 });
  const active = (devices.data?.devices ?? []).filter((d) => !d.revoked_at);
  const deviceProblems = active.filter((d) => !d.online || d.issues.length).length;
  return { deviceProblems, overdue: overview.data?.finance.overdue_count ?? 0 };
}

export function Layout() {
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const session = useQuery({ queryKey: ["session"], queryFn: () => get<{ ok: true; exp: number | null; email?: string | null }>("/session") });
  const { deviceProblems, overdue } = useNavBadges();

  async function logout() {
    await adminFetch("/session", "DELETE").catch(() => {});
    qc.clear();
    navigate(P.login, { replace: true });
  }

  const groups: { title: string; items: NavItem[] }[] = [
    {
      title: "Operação",
      items: [
        { to: BASE, label: "Início", icon: House, end: true },
        { to: `${BASE}/dispositivos`, label: "Dispositivos", icon: Cpu, badge: deviceProblems, badgeHint: "Pis offline ou com alerta" },
        { to: `${BASE}/arenas`, label: "Arenas", icon: Building2 },
      ],
    },
    {
      title: "Gestão",
      items: [
        { to: `${BASE}/financeiro`, label: "Financeiro", icon: Wallet, badge: overdue, badgeHint: "faturas em atraso" },
        { to: `${BASE}/equipamentos`, label: "Equipamentos", icon: Package },
      ],
    },
  ];
  const all = groups.flatMap((g) => g.items);
  const oldHref = oldPanelPath(location.pathname, location.search);

  if (!session.data) {
    return (
      <div className="flex min-h-svh items-center justify-center text-zinc-500">
        <Loader2 className="size-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="min-h-svh md:flex">
      <aside className="sticky top-0 hidden h-svh w-60 shrink-0 flex-col border-r border-line bg-ink/60 p-4 md:flex">
        <div className="mb-7 flex items-center gap-2 px-2">
          <Logo className="h-7" />
          <span className="font-mono ml-auto rounded-md bg-white/5 px-1.5 py-0.5 text-[10px] font-medium tracking-wider text-zinc-400">ADMIN</span>
        </div>
        <nav className="flex flex-col gap-5" aria-label="Menu do painel">
          {groups.map((g) => (
            <div key={g.title}>
              <p className="mb-1.5 px-3 text-[11px] font-semibold tracking-wider text-zinc-600 uppercase">{g.title}</p>
              <div className="flex flex-col gap-0.5">
                {g.items.map((it) => (
                  <SideLink key={it.to} item={it} />
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-1 border-t border-line pt-3">
          <NavLink
            to={P.account}
            title="Trocar e-mail ou senha"
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-semibold transition ${isActive ? "bg-white text-ink" : "text-zinc-400 hover:bg-white/5 hover:text-white"}`
            }
          >
            <CircleUser className="size-4 shrink-0" />
            <span className="min-w-0">
              <span className="block">Minha conta</span>
              {session.data.email && <span className="block truncate text-[11px] font-medium opacity-70">{session.data.email}</span>}
            </span>
          </NavLink>
          <a href={oldHref} className="flex items-center gap-3 rounded-lg px-3 py-2 text-xs font-semibold text-zinc-500 transition hover:bg-white/5 hover:text-white">
            <ArrowUpRight className="size-4" />
            Ver esta tela no painel antigo
          </a>
          <button
            type="button"
            onClick={logout}
            className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-semibold text-zinc-500 transition hover:bg-white/5 hover:text-white"
          >
            <LogOut className="size-4" />
            Sair
          </button>
        </div>
      </aside>

      <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-line bg-ink/85 px-4 py-3 pt-[calc(0.75rem+env(safe-area-inset-top))] backdrop-blur-xl md:hidden">
        <Logo className="h-6" />
        <div className="flex items-center gap-1">
          <a href={oldHref} className="rounded-lg px-2 py-1.5 text-xs font-semibold text-zinc-500 hover:bg-white/5">
            Painel antigo
          </a>
          <NavLink to={P.account} aria-label="Minha conta" className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5">
            <CircleUser className="size-5" />
          </NavLink>
          <button type="button" onClick={logout} aria-label="Sair" className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5">
            <LogOut className="size-5" />
          </button>
        </div>
      </header>

      <main className="min-w-0 flex-1 px-4 pt-6 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-8 md:pt-8 md:pb-12">
        <div className="mx-auto max-w-6xl">
          <Outlet />
        </div>
      </main>

      <nav
        aria-label="Menu do painel"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-ink/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden"
      >
        {all.map(({ to, label, icon: Icon, end, badge }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `relative flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold ${isActive ? "text-white" : "text-zinc-500"}`
            }
          >
            <span className="relative">
              <Icon className="size-5" />
              {!!badge && <span className="absolute -top-1 -right-2 min-w-4 rounded-full bg-rec px-1 text-[9px] leading-4 text-white">{badge}</span>}
            </span>
            {label}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

function SideLink({ item: { to, label, icon: Icon, end, badge, badgeHint } }: { item: NavItem }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-semibold transition ${
          isActive ? "bg-white text-ink" : "text-zinc-400 hover:bg-white/5 hover:text-white"
        }`
      }
    >
      <Icon className="size-4" />
      <span className="flex-1">{label}</span>
      {!!badge && (
        <span title={`${badge} ${badgeHint ?? ""}`} className="min-w-5 rounded-full bg-rec px-1.5 text-center text-[11px] leading-5 font-bold text-white tabular-nums">
          {badge}
        </span>
      )}
    </NavLink>
  );
}
