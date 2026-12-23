import { useQuery } from "@tanstack/react-query";
import { MessageCircle } from "lucide-react";
import { brl, dateBr, periodLabel } from "../../shared/format";
import { useMe } from "../ArenaLayout";
import { get, type ArenaInvoice } from "../api";
import { LoadFailed, Panel, pillCls, Title } from "../ui";

function status(inv: ArenaInvoice): { text: string; cls: string } {
  if (inv.status === "paid") return { text: "Pago", cls: "text-[#4fd68e]" };
  if (inv.status === "void") return { text: "Cancelada", cls: "text-zinc-400" };
  if (inv.overdue) return { text: "Atrasada", cls: "text-red-300" };
  return { text: "Em aberto", cls: "text-white" };
}

export function InvoicesPage() {
  const me = useMe();
  const q = useQuery({
    queryKey: ["invoices"],
    queryFn: () => get<{ invoices: ArenaInvoice[]; contract: { monthly_cents: number; due_day: number } | null }>("/invoices"),
  });
  const open = q.data?.invoices.filter((i) => i.status === "open") ?? [];
  const overdue = open.filter((i) => i.overdue).length;
  const wa = me.data?.support_whatsapp;

  return (
    <>
      <Title hint="Mensalidade do Loop.">Faturas</Title>
      {!q.data ? (
        q.isError ? (
          <LoadFailed onRetry={() => void q.refetch()} />
        ) : (
          <div role="status" aria-label="Carregando" className="flex flex-col gap-6">
            <div className="skeleton h-16 rounded-2xl" />
            <div className="skeleton h-48 rounded-2xl" />
          </div>
        )
      ) : (
        <div className="max-w-2xl">
          <dl className="mb-6 grid grid-cols-2 gap-4">
            <div className="flex flex-col-reverse justify-end">
              <dt className="text-sm text-zinc-400">{open.length ? `em aberto, ${open.length === 1 ? "1 fatura" : `${open.length} faturas`}` : "em aberto"}</dt>
              <dd className="font-display text-3xl leading-tight tabular-nums">{brl(open.reduce((s, i) => s + i.amount_cents, 0))}</dd>
            </div>
            {q.data.contract && (
              <div className="flex flex-col-reverse justify-end">
                <dt className="text-sm text-zinc-400">por mês, vence dia {q.data.contract.due_day}</dt>
                <dd className="font-display text-3xl leading-tight tabular-nums">{brl(q.data.contract.monthly_cents)}</dd>
              </div>
            )}
          </dl>

          {overdue > 0 && (
            <div role="alert" className="mb-6 flex flex-col items-start gap-3 rounded-2xl bg-red-500/15 px-4 py-3.5">
              <p className="font-bold">{overdue === 1 ? "Tem uma mensalidade atrasada." : `Tem ${overdue} mensalidades atrasadas.`}</p>
              {wa && (
                <a
                  href={`https://wa.me/${wa}?text=${encodeURIComponent(`Oi! Quero acertar a mensalidade da ${me.data?.brand.name}.`)}`}
                  target="_blank"
                  rel="noreferrer"
                  className={pillCls("primary", "sm")}
                >
                  <MessageCircle className="size-4.5" /> Acertar pelo WhatsApp
                </a>
              )}
            </div>
          )}

          <Panel className="divide-y divide-line">
            {q.data.invoices.map((inv) => {
              const st = status(inv);
              return (
                <div key={inv.id} className="flex min-h-16 items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-bold capitalize">{periodLabel(inv.period)}</p>
                    <p className="text-[13px] text-zinc-400">{inv.status === "paid" && inv.paid_at ? `pago em ${dateBr(inv.paid_at)}` : `vence ${dateBr(inv.due_date)}`}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-bold tabular-nums">{brl(inv.amount_cents)}</p>
                    <p className={`text-[13px] font-semibold ${st.cls}`}>{st.text}</p>
                  </div>
                </div>
              );
            })}
            {!q.data.invoices.length && <p className="px-5 py-10 text-center text-[15px] text-zinc-400">Nenhuma fatura ainda.</p>}
          </Panel>
          <p className="mt-3 text-[13px] text-zinc-400">Pagamento por Pix direto pelo portal chega em breve.</p>
        </div>
      )}
    </>
  );
}
