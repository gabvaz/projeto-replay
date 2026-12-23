import { Camera, ChevronLeft, ChevronRight } from "lucide-react";

const STEP =
  "relative flex h-9 w-11 touch-manipulation items-center justify-center rounded-full text-white transition-[scale,background-color] duration-150 after:absolute after:inset-x-0 after:-inset-y-1 hover:bg-white/20 active:scale-90";

/** Com o vídeo pausado: andar um quadro por vez (bola dentro ou fora?) e tirar a foto do lance. */
export function FrameTools({ onStep, onPhoto }: { onStep: (dir: 1 | -1) => void; onPhoto: () => void }) {
  return (
    <div className="ml-auto flex items-center gap-2">
      <div role="group" aria-label="Quadro a quadro" className="flex items-center rounded-full bg-surface-2">
        <button type="button" aria-label="Quadro anterior" onClick={() => onStep(-1)} className={STEP}>
          <ChevronLeft className="size-5" />
        </button>
        <span className="font-bold text-white short:hidden narrow:hidden" aria-hidden>
          Quadro
        </span>
        <button type="button" aria-label="Próximo quadro" onClick={() => onStep(1)} className={STEP}>
          <ChevronRight className="size-5" />
        </button>
      </div>
      <button
        type="button"
        onClick={onPhoto}
        className="relative flex h-9 touch-manipulation items-center gap-1.5 rounded-full bg-surface-2 px-3 font-bold text-white transition-[scale,background-color] duration-150 after:absolute after:inset-x-0 after:-inset-y-1 hover:bg-white/20 active:scale-[0.97]"
      >
        <Camera className="size-4.5" /> Foto
      </button>
    </div>
  );
}
