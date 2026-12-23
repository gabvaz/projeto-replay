import { House, MapPin, SquarePlay, Star, type LucideIcon } from "lucide-react";
import { Link, Outlet, useLocation } from "react-router";
import { useManifest } from "../install";
import { homeArena, usePlaces } from "../places";
import { paths } from "../routes";

type Tab = { to: string; label: string; icon: LucideIcon; on: boolean; filled?: boolean };

function useTabs(): Tab[] {
  const { pathname } = useLocation();
  const places = usePlaces();
  const arena = homeArena(places);
  const fav = arena !== null && places.favs.includes(arena);
  return [
    { to: paths.home, label: "Início", icon: House, on: pathname === "/" },
    {
      to: arena ? paths.arena(arena) : paths.arenas,
      label: fav ? "Minha arena" : arena ? "Arena" : "Arenas",
      icon: fav ? Star : MapPin,
      on: pathname.startsWith("/arenas") || pathname === paths.courts,
      filled: fav,
    },
    { to: paths.mine, label: "Meus lances", icon: SquarePlay, on: pathname === paths.mine },
  ];
}

/** Barra de baixo no celular, com o dedo por perto; no computador os mesmos atalhos ficam no topo (TopLinks). */
function TabBar() {
  const { pathname } = useLocation();
  const tabs = useTabs();
  return (
    <nav aria-label="Principal" className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-ink pb-[env(safe-area-inset-bottom)] [view-transition-name:tabbar] md:hidden">
      <ul className="mx-auto grid h-14 max-w-md grid-cols-3">
        {tabs.map(({ to, label, icon: Icon, on, filled }) => (
          <li key={label} className="contents">
            <Link
              to={to}
              viewTransition={!on}
              replace={to === pathname}
              aria-current={on ? "page" : undefined}
              onClick={() => to === pathname && window.scrollTo({ top: 0, behavior: "smooth" })}
              className={`flex touch-manipulation flex-col items-center justify-center gap-0.5 text-xs font-bold transition-[color,scale] duration-150 active:scale-95 ${on ? "text-white" : "text-zinc-400"}`}
            >
              <Icon className={`size-6 ${filled ? "fill-current" : ""}`} strokeWidth={on ? 2.4 : 2} />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function TopLinks() {
  const tabs = useTabs().slice(1);
  return (
    <nav aria-label="Principal" className="hidden items-center gap-1 md:flex">
      {tabs.map(({ to, label, on }) => (
        <Link
          key={label}
          to={to}
          viewTransition
          aria-current={on ? "page" : undefined}
          className={`flex h-11 items-center rounded-full px-4 text-base font-bold transition-colors hover:bg-white/10 ${on ? "text-white" : "text-zinc-300"}`}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

/** Moldura das telas públicas de navegar (o replay e o painel não têm barra). `--bar`: a altura que ela ocupa embaixo. */
export function PublicShell() {
  useManifest();
  return (
    <div className="pb-(--bar) [--bar:calc(3.5rem+env(safe-area-inset-bottom))] md:[--bar:0px]">
      <Outlet />
      <TabBar />
    </div>
  );
}
