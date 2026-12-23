/** Velocidade da câmera lenta. O arquivo salvo assim é feito no servidor, com a mesma conta (`SLOW` em src/mp4.ts). */
export const SLOW_RATE = 0.5;

/** Liga e desliga a câmera lenta. A área de toque passa um pouco da pílula. */
export function SlowButton({ on, onToggle, label = "Câmera lenta", className = "" }: { on: boolean; onToggle: () => void; label?: string; className?: string }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label="Câmera lenta"
      onClick={onToggle}
      className={`relative h-9 shrink-0 touch-manipulation rounded-full px-3.5 text-sm font-bold whitespace-nowrap transition-[scale,background-color] duration-150 after:absolute after:inset-x-0 after:-inset-y-1 active:scale-[0.97] ${on ? "bg-white text-ink" : "bg-surface-2 text-white hover:bg-white/20"} ${className}`}
    >
      <span className="short:hidden narrow:hidden">{label}</span>
      <span className="hidden short:inline narrow:inline">Lenta</span>
    </button>
  );
}
