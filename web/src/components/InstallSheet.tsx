import { EllipsisVertical, Share, Smartphone, SquarePlus } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { askInstall, type InstallWay } from "../install";
import { Sheet } from "./Sheet";

function Step({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-4">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-white/10">{icon}</span>
      <span className="text-base font-semibold">{children}</span>
    </li>
  );
}

/** Ícone do loop na tela inicial, abrindo direto na arena. */
export function InstallSheet({ ref, way, arena, justStarred }: { ref: RefObject<HTMLDialogElement | null>; way: InstallWay; arena: string; justStarred: boolean }) {
  const close = () => ref.current?.close();
  return (
    <Sheet ref={ref} label="Colocar o loop na tela inicial">
      <div className="flex flex-col gap-5">
        <div>
          <h2 className="text-2xl leading-tight font-extrabold text-balance">{justStarred ? `${arena} é sua arena favorita` : "Coloque o loop na tela inicial"}</h2>
          <p className="mt-1 text-base text-zinc-300">
            {justStarred ? "Quer também um ícone na tela inicial? Ele abre direto aqui, sem procurar o QR." : `O ícone abre direto na ${arena}, sem procurar o QR.`}
          </p>
        </div>
        {way === "ios" && (
          <ol className="flex flex-col gap-3">
            <Step icon={<Share className="size-5.5" />}>Toque em Compartilhar, no menu do navegador</Step>
            <Step icon={<SquarePlus className="size-5.5" />}>Escolha “Adicionar à Tela de Início”</Step>
          </ol>
        )}
        {way === "menu" && (
          <ol className="flex flex-col gap-3">
            <Step icon={<EllipsisVertical className="size-5.5" />}>Abra o menu do navegador</Step>
            <Step icon={<SquarePlus className="size-5.5" />}>Escolha “Adicionar à tela inicial”</Step>
          </ol>
        )}
        <div className="flex flex-col gap-1">
          {way === "prompt" && (
            <button
              type="button"
              onClick={() => {
                close();
                void askInstall();
              }}
              className="flex h-13 touch-manipulation items-center justify-center gap-2 rounded-full bg-white text-[17px] font-extrabold text-ink active:scale-[0.97]"
            >
              <Smartphone className="size-5" /> Colocar ícone
            </button>
          )}
          <button type="button" onClick={close} className={`h-12 touch-manipulation rounded-full text-base font-bold ${way === "prompt" ? "text-zinc-300 hover:text-white" : "bg-white/10 text-white hover:bg-white/20"}`}>
            {way === "prompt" ? "Agora não" : "Entendi"}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
