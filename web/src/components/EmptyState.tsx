import { RecDot } from "./Logo";
import { HowItWorks } from "./HowItWorks";

/** Botoeira sendo apertada, com onda saindo. */
function ButtonIllustration() {
  return (
    <div className="relative mx-auto flex size-36 items-center justify-center" aria-hidden>
      <span className="animate-ring absolute size-24 rounded-full border-2 border-rec" />
      <span className="animate-ring absolute size-24 rounded-full border-2 border-rec [animation-delay:0.3s]" />
      <div className="relative size-24 rounded-full bg-surface-2 shadow-[inset_0_-6px_0_rgb(0_0_0/0.5)] ring-1 ring-line">
        <div className="animate-press absolute inset-3 rounded-full bg-rec shadow-[0_6px_0_var(--color-lime-dim),0_0_40px_color-mix(in_oklab,var(--color-rec)_35%,transparent)]" />
      </div>
    </div>
  );
}

export function EmptyState({ isToday }: { isToday: boolean }) {
  return (
    <div className="animate-rise-in flex flex-col items-center gap-6 py-8 text-center">
      <ButtonIllustration />
      <div>
        <p className="font-display text-3xl leading-tight">
          {isToday ? "Nenhum lance ainda" : "Nenhum lance neste dia"}
          <RecDot />
        </p>
        <p className="mx-auto mt-2 max-w-sm text-base text-zinc-300">
          {isToday ? "Aperte o botão da quadra depois do lance. O replay aparece aqui sozinho." : "Ninguém apertou o botão nesse dia. Escolha outro dia acima."}
        </p>
      </div>
      {isToday && <HowItWorks className="w-full max-w-md" />}
    </div>
  );
}
