import { ChartColumn, LogOut, MessageCircle, Palette, QrCode, Receipt } from "lucide-react";
import { useLogout, useMe } from "../ArenaLayout";
import { Panel, Pill, RowLink, Title } from "../ui";

const ITEMS = [
  { to: "/arena/marca", label: "Marca da arena", hint: "Logo, nome e cor", icon: Palette },
  { to: "/arena/quadras", label: "Quadras e cartazes", hint: "QR pra imprimir e link de cada quadra", icon: QrCode },
  { to: "/arena/numeros", label: "Números", hint: "Gráficos por dia, horário e quadra", icon: ChartColumn },
  { to: "/arena/faturas", label: "Faturas", hint: "Mensalidade do Loop", icon: Receipt },
];

/** Menu do celular para o que não cabe na barra de baixo. */
export function MorePage() {
  const logout = useLogout();
  const me = useMe().data;
  return (
    <>
      <Title>Mais</Title>
      <Panel className="divide-y divide-line">
        {ITEMS.map((i) => (
          <RowLink key={i.to} {...i} />
        ))}
        {me?.support_whatsapp && (
          <RowLink
            href={`https://wa.me/${me.support_whatsapp}?text=${encodeURIComponent(`Oi! Sou da ${me.brand.name}.`)}`}
            label="Falar com o suporte"
            hint="Pelo WhatsApp"
            icon={MessageCircle}
          />
        )}
      </Panel>
      <Pill className="mt-5 w-full" onClick={logout}>
        <LogOut className="size-4.5" /> Sair deste aparelho
      </Pill>
    </>
  );
}
