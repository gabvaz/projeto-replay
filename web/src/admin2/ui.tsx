import { ChevronRight, Loader2, MoreHorizontal, Search, TriangleAlert, type LucideIcon } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Button, inputCls, Modal } from "../shared/ui";

/*
 * Peças do painel novo. Regras de layout (valem pra todas as telas):
 * - Trilha (breadcrumb) no topo de toda tela que não é do menu: sempre dá pra voltar um nível.
 * - Ação principal da tela: botão branco no canto direito do cabeçalho. Secundárias: botões discretos à esquerda dela.
 * - Ações destrutivas (apagar, revogar) nunca ficam soltas: vão no menu "⋯" do cabeçalho ou da linha, sempre com confirmação.
 * - Criar = "Nova/Novo …"; gravar config na Pi = "Gravar na Pi"; confirmar formulário = "Salvar".
 */

export type Crumb = { label: ReactNode; to?: string };

export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Você está em" className="mb-2 flex min-w-0 flex-wrap items-center gap-1 text-sm text-zinc-500">
      {items.map((c, i) => (
        <span key={i} className="flex min-w-0 items-center gap-1">
          {i > 0 && <ChevronRight className="size-3.5 shrink-0 text-zinc-700" />}
          {c.to ? (
            <Link to={c.to} className="truncate hover:text-white">
              {c.label}
            </Link>
          ) : (
            <span className="truncate text-zinc-400" aria-current="page">
              {c.label}
            </span>
          )}
        </span>
      ))}
    </nav>
  );
}

export function Header({
  crumbs,
  title,
  meta,
  actions,
  menu,
}: {
  crumbs?: Crumb[];
  title: ReactNode;
  meta?: ReactNode;
  /** Secundárias primeiro, principal por último (fica na ponta direita). */
  actions?: ReactNode;
  menu?: MenuItem[];
}) {
  return (
    <header className="mb-6">
      {crumbs && <Breadcrumbs items={crumbs} />}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-3xl leading-tight md:text-4xl">{title}</h1>
          {meta && <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-zinc-400">{meta}</div>}
        </div>
        {(actions || menu?.length) && (
          <div className="flex flex-wrap items-center gap-2">
            {actions}
            {menu && menu.length > 0 && <ActionMenu items={menu} label="Mais ações" />}
          </div>
        )}
      </div>
    </header>
  );
}

/* ------------------------------------------------------------------ menu ⋯ */

export type MenuItem = {
  label: string;
  icon?: LucideIcon;
  onClick?: () => void;
  href?: string;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
};

export function ActionMenu({ items, label = "Mais ações", size = "md" }: { items: MenuItem[]; label?: string; size?: "sm" | "md" }) {
  const [open, setOpen] = useState(false);
  // posição fixa (calculada do botão): o menu não é cortado por tabela com rolagem lateral
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
    const close = () => setOpen(false);
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`inline-flex items-center justify-center rounded-lg border border-line text-zinc-300 transition hover:border-asfalto hover:text-white ${size === "sm" ? "size-7" : "size-9"}`}
      >
        <MoreHorizontal className="size-4" />
      </button>
      {open && pos && (
        <div
          role="menu"
          style={{ position: "fixed", top: pos.top, right: pos.right }}
          className="z-50 w-64 overflow-hidden rounded-xl border border-line bg-surface p-1 text-left whitespace-normal shadow-2xl"
        >
          {items.map((it) => {
            const Icon = it.icon;
            const cls = `flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition disabled:opacity-40 ${
              it.danger ? "text-red-300 hover:bg-red-500/10" : "text-zinc-200 hover:bg-white/5"
            }`;
            const body = (
              <>
                {Icon && <Icon className="mt-0.5 size-4 shrink-0" />}
                <span className="min-w-0">
                  <span className="block font-semibold">{it.label}</span>
                  {it.hint && <span className="block text-xs text-zinc-500">{it.hint}</span>}
                </span>
              </>
            );
            return it.href ? (
              <a key={it.label} role="menuitem" href={it.href} target="_blank" rel="noreferrer" className={cls} onClick={() => setOpen(false)}>
                {body}
              </a>
            ) : (
              <button
                key={it.label}
                role="menuitem"
                type="button"
                disabled={it.disabled}
                className={cls}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  it.onClick?.();
                }}
              >
                {body}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------- confirmação/aviso */

type ConfirmOpts = { title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean; alertOnly?: boolean };
type ConfirmCtx = { confirm: (o: ConfirmOpts) => Promise<boolean>; alert: (title: string, body?: ReactNode) => Promise<void> };
const Ctx = createContext<ConfirmCtx | null>(null);

/** Troca o confirm()/alert() do navegador por uma janela do painel, com título, explicação e o verbo da ação no botão. */
export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), []);
  const alert = useCallback(
    (title: string, body?: ReactNode) => new Promise<void>((resolve) => setState({ title, body, alertOnly: true, resolve: () => resolve() })),
    [],
  );
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  return (
    <Ctx.Provider value={{ confirm, alert }}>
      {children}
      {state && (
        <Modal
          open
          onClose={() => close(false)}
          title={state.title}
          footer={
            state.alertOnly ? (
              <Button variant="primary" onClick={() => close(true)} autoFocus>
                Entendi
              </Button>
            ) : (
              <>
                <Button variant="ghost" onClick={() => close(false)}>
                  Cancelar
                </Button>
                <Button variant={state.danger ? "danger" : "primary"} onClick={() => close(true)} autoFocus>
                  {state.confirmLabel ?? "Confirmar"}
                </Button>
              </>
            )
          }
        >
          {state.body && <div className="text-sm whitespace-pre-line text-zinc-300">{state.body}</div>}
        </Modal>
      )}
    </Ctx.Provider>
  );
}

export function useConfirm(): ConfirmCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("ConfirmProvider ausente");
  return c;
}

/* ----------------------------------------------------------- filtros/busca */

export type ChipOption<T extends string> = { id: T; label: string; count?: number; alert?: boolean };

export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  label = "Filtrar",
}: {
  options: ChipOption<T>[];
  value: T;
  onChange: (id: T) => void;
  label?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="no-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1">
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.id)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-semibold transition ${
              active ? "border-white bg-white text-ink" : "border-line text-zinc-400 hover:border-asfalto hover:text-white"
            }`}
          >
            {o.label}
            {o.count !== undefined && (
              <span
                className={`rounded-full px-1.5 text-xs tabular-nums ${
                  o.alert && o.count > 0 ? "bg-rec text-white" : active ? "bg-ink/10 text-ink" : "bg-white/5 text-zinc-400"
                }`}
              >
                {o.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative min-w-48 flex-1 sm:max-w-xs">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-zinc-600" />
      <input type="search" className={`${inputCls} pl-9`} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} aria-label={placeholder} />
    </div>
  );
}

/* ---------------------------------------------------------------- números */

const TONE_TEXT = { ok: "text-ready", bad: "text-red-300", warn: "text-warn", none: "text-white" } as const;

/** Número com rótulo. Com `to`, vira atalho pra lista filtrada. */
export function Stat({
  label,
  value,
  hint,
  tone = "none",
  to,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: keyof typeof TONE_TEXT;
  to?: string;
}) {
  const body = (
    <>
      <p className="text-xs font-semibold text-zinc-500">{label}</p>
      <p className={`font-display mt-1 text-3xl leading-none tabular-nums ${TONE_TEXT[tone]}`}>{value}</p>
      {hint && <p className="mt-1.5 text-xs text-zinc-500">{hint}</p>}
    </>
  );
  const cls = "block rounded-xl border border-line bg-surface p-4";
  return to ? (
    <Link to={to} className={`${cls} group transition hover:border-asfalto`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** Bloco de tela com título e ação própria à direita (ex.: "Nova quadra"). */
export function Section({
  title,
  description,
  actions,
  children,
  className = "",
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div className="min-w-0">
            {title && <h2 className="text-base font-bold text-white">{title}</h2>}
            {description && <p className="text-sm text-zinc-500">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Panel({ children, className = "", pad = true }: { children: ReactNode; className?: string; pad?: boolean }) {
  return <div className={`rounded-xl border border-line bg-surface ${pad ? "p-4" : ""} ${className}`}>{children}</div>;
}

export function EmptyState({ icon: Icon, title, body, action }: { icon?: LucideIcon; title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-12 text-center">
      {Icon && <Icon className="size-7 text-zinc-600" />}
      <p className="font-semibold text-zinc-200">{title}</p>
      {body && <p className="max-w-md text-sm text-zinc-500">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Faixa de aviso dentro da tela (não some sozinha). */
export function Callout({
  tone = "warn",
  icon: Icon = TriangleAlert,
  children,
  action,
}: {
  tone?: "warn" | "bad" | "ok" | "info";
  icon?: LucideIcon;
  children: ReactNode;
  action?: ReactNode;
}) {
  const t = {
    warn: "border-warn/30 bg-warn/10 text-amber-200",
    bad: "border-red-500/30 bg-red-500/10 text-red-200",
    ok: "border-ready/30 bg-ready/10 text-emerald-200",
    info: "border-sky-400/30 bg-sky-400/10 text-sky-200",
  }[tone];
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-4 py-3 text-sm ${t}`}>
      <Icon className="size-4 shrink-0" />
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

export function Spinner({ className = "size-4" }: { className?: string }) {
  return <Loader2 className={`${className} animate-spin`} />;
}

/** Lista de pares rótulo → valor (detalhes técnicos legíveis, no lugar de texto corrido ou tooltip). */
export function DefList({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,auto)_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-zinc-500">{k}</dt>
          <dd className="min-w-0 text-zinc-200 tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}
