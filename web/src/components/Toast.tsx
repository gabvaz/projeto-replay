type Props = { message: string | null; onClick?: () => void };

/** Aviso flutuante embaixo, perto do dedo e sem cobrir a escolha de quadra; quem some com ele é o pai. */
export function Toast({ message, onClick }: Props) {
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[calc(1rem+max(var(--bar,0px),env(safe-area-inset-bottom)))] z-40 flex justify-center px-4">
      {message && (
        <button
          type="button"
          onClick={onClick}
          className="animate-rise-in pointer-events-auto min-h-12 touch-manipulation rounded-full bg-white px-5 text-base font-extrabold text-ink shadow-[0_12px_40px_-8px_rgb(17_18_20/0.7)]"
        >
          {message}
        </button>
      )}
    </div>
  );
}
