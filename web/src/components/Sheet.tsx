import type { ReactNode, Ref } from "react";

type Props = { ref: Ref<HTMLDialogElement>; label: string; onClose?: () => void; children: ReactNode };

/**
 * Folha que sobe de baixo. É um `dialog` de verdade: o "voltar" do Android e o Esc fecham a folha, em vez de
 * sair da página; tocar fora também.
 */
export function Sheet({ ref, label, onClose, children }: Props) {
  return (
    <dialog ref={ref} aria-label={label} onClose={onClose} onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()} className="sheet">
      <div className="px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
        <span className="mx-auto mb-4 block h-1 w-10 rounded-full bg-white/25" aria-hidden />
        {children}
      </div>
    </dialog>
  );
}
