import { Hand, QrCode, Trophy } from "lucide-react";

const STEPS = [
  { icon: Trophy, title: "Jogue", text: "Fez um ponto bonito? Não precisa parar o jogo." },
  { icon: Hand, title: "Aperte", text: "O botão na quadra salva os últimos 20 segundos." },
  { icon: QrCode, title: "Reveja", text: "O QR abre seus replays. Salve e envie." },
] as const;

export function HowItWorks({ className = "" }: { className?: string }) {
  return (
    <ol className={`flex flex-col gap-5 text-left ${className}`}>
      {STEPS.map(({ icon: Icon, title, text }) => (
        <li key={title} className="flex items-center gap-4">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-surface-2">
            <Icon className="size-5.5" />
          </span>
          <span className="min-w-0">
            <span className="block text-lg leading-tight font-extrabold">{title}</span>
            <span className="block text-[15px] leading-snug text-zinc-300">{text}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
