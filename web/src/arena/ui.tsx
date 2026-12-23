import { ChevronRight, Loader2, type LucideIcon } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link } from "react-router";
import { Logo } from "../components/Logo";

/*
 * Peças do portal do dono, pensadas pro dedo (alvos ≥ 44 px): botões são pílulas, cartões têm raio 16 px.
 * O painel do admin continua com as de shared/ui.
 */

/** Cabeçalho da tela. No computador a marca já está no menu do lado. */
export function Title({ children, hint, actions }: { children: ReactNode; hint?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-5">
      <div className="flex min-h-11 items-center gap-3">
        <h1 className="font-display min-w-0 flex-1 truncate pb-0.5 text-[1.9rem] leading-tight">{children}</h1>
        {actions}
        <Logo className="h-8 shrink-0 md:hidden" />
      </div>
      {hint && <p className="mt-0.5 max-w-[60ch] text-[15px] text-zinc-400">{hint}</p>}
    </header>
  );
}

type Variant = "primary" | "dark" | "quiet" | "danger";

export function pillCls(variant: Variant = "dark", size: "md" | "sm" = "md") {
  const v = {
    primary: "bg-white text-ink hover:bg-nevoa",
    dark: "bg-surface-2 text-white hover:bg-[#34373c]",
    quiet: "text-zinc-300 hover:bg-white/5 hover:text-white",
    danger: "bg-red-500/15 text-red-200 hover:bg-red-500/25",
  }[variant];
  const s = size === "sm" ? "min-h-11 px-4 text-sm" : "min-h-12.5 px-5 text-[15px]";
  return `inline-flex touch-manipulation items-center justify-center gap-2 rounded-full font-bold whitespace-nowrap transition-[background-color,scale,opacity] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 ${v} ${s}`;
}

export function Pill({
  variant,
  size,
  loading,
  className = "",
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "md" | "sm"; loading?: boolean }) {
  return (
    <button type="button" disabled={disabled || loading} className={`${pillCls(variant, size)} ${className}`} {...rest}>
      {loading && <Loader2 className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

/** Escolha entre poucas opções. `big` = troca o conteúdo da tela; senão é um ajuste numa linha. */
export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  big = false,
  className = "",
}: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  big?: boolean;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={`grid auto-cols-fr grid-flow-col rounded-full bg-surface p-1 ${className}`}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.id)}
            className={`touch-manipulation rounded-full px-3.5 font-bold whitespace-nowrap transition-colors duration-150 ${big ? "min-h-11 text-[15px]" : "min-h-9.5 text-sm"} ${
              on ? (big ? "bg-white text-ink" : "bg-surface-2 text-white") : "text-zinc-400 hover:text-white"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Switch({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-8 w-13.5 shrink-0 touch-manipulation rounded-full transition-colors duration-200 before:absolute before:-inset-2 disabled:opacity-50 ${checked ? "bg-ready" : "bg-surface-2"}`}
    >
      <span className={`absolute top-1 left-1 size-6 rounded-full bg-white transition-transform duration-200 ${checked ? "translate-x-5.5" : ""}`} />
    </button>
  );
}

/** Linha de ajuste: nome à esquerda, controle à direita. */
export function Setting({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-4">
      <span className="min-w-0">
        <span className="block font-semibold">{label}</span>
        {hint && <span className="block text-[13px] text-zinc-400">{hint}</span>}
      </span>
      {children}
    </div>
  );
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  text,
  onChange,
  disabled,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  text: string;
  onChange: (n: number) => void;
  disabled?: boolean;
}) {
  return (
    <label className="flex min-h-12 items-center gap-4">
      <span className="w-18 shrink-0 font-semibold">{label}</span>
      <input
        type="range"
        className="slider min-w-0 flex-1"
        style={{ "--at": `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={text}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="w-11 shrink-0 text-right text-[15px] font-bold tabular-nums">{text}</span>
    </label>
  );
}

const rowCls = "flex min-h-14 w-full touch-manipulation items-center gap-3.5 px-4 py-2.5 text-left transition-colors hover:bg-white/[0.03] active:bg-white/[0.06]";

/** Item de lista que leva a algum lugar. */
export function RowLink({ to, href, icon: Icon, label, hint, media }: { to?: string; href?: string; icon?: LucideIcon; label: ReactNode; hint?: ReactNode; media?: ReactNode }) {
  const body = (
    <>
      {media ?? (Icon && <Icon className="size-5.5 shrink-0 text-zinc-300" />)}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-bold">{label}</span>
        {hint && <span className="block truncate text-[13px] text-zinc-400">{hint}</span>}
      </span>
      <ChevronRight className="size-5 shrink-0 text-zinc-500" />
    </>
  );
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className={rowCls}>
      {body}
    </a>
  ) : (
    <Link to={to!} className={rowCls}>
      {body}
    </Link>
  );
}

export const Panel = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <div className={`overflow-hidden rounded-2xl bg-surface ${className}`}>{children}</div>
);

/** Botão que abre a escolha de imagem (o `input` de verdade fica escondido, mas recebe foco). */
export function FilePick({ onFile, className, children }: { onFile: (f: File) => void; className?: string; children: ReactNode }) {
  return (
    <label className={`${className ?? pillCls("dark")} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-white`}>
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onFile(f);
          e.target.value = "";
        }}
      />
      {children}
    </label>
  );
}

export function Note({ tone = "red", children }: { tone?: "red" | "amber"; children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className={`rounded-2xl px-4 py-3 text-[15px] ${tone === "red" ? "bg-red-500/12 text-red-200" : "bg-warn/12 text-amber-200"}`}>
      {children}
    </p>
  );
}

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 py-16 text-center">
      <p className="text-zinc-300">Não deu pra carregar. Confira a internet e tente de novo.</p>
      <Pill variant="dark" onClick={onRetry}>
        Tentar de novo
      </Pill>
    </div>
  );
}
