import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Receipt, RotateCcw, XCircle } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { adminFetch, brl, dateBr, errorText, periodLabel, type Invoice } from "../admin/api";
import { InvoiceStatus, PayModal } from "../admin/invoices";
import { Button, ErrorNote, Table } from "../shared/ui";
import { P } from "./paths";
import { ActionMenu, EmptyState, useConfirm } from "./ui";

/**
 * Faturas: "Dar baixa" é a única ação em destaque (só nas em aberto); anular/reabrir vão pro menu "⋯", com confirmação.
 */
export function InvoiceList({ invoices, showVenue = false, empty }: { invoices: Invoice[]; showVenue?: boolean; empty?: React.ReactNode }) {
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const [paying, setPaying] = useState<Invoice | null>(null);
  const action = useMutation({
    mutationFn: ({ id, op }: { id: string; op: "void" | "reopen" }) => adminFetch(`/invoices/${id}/${op}`, "POST"),
    onSuccess: () => qc.invalidateQueries(),
  });

  if (!invoices.length) return <>{empty ?? <EmptyState icon={Receipt} title="Nenhuma fatura" />}</>;

  return (
    <>
      <Table>
        <thead>
          <tr>
            {showVenue && <th>Arena</th>}
            <th>Competência</th>
            <th>Vencimento</th>
            <th className="text-right">Valor</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {invoices.map((inv) => (
            <tr key={inv.id}>
              {showVenue && (
                <td>
                  <Link to={P.venue(inv.venue_id, "financeiro")} className="font-semibold hover:underline">
                    {inv.venue_name}
                  </Link>
                </td>
              )}
              <td className="capitalize">{periodLabel(inv.period)}</td>
              <td className={`tabular-nums ${inv.overdue ? "font-semibold text-red-300" : ""}`}>{dateBr(inv.due_date)}</td>
              <td className="text-right font-semibold tabular-nums">{brl(inv.amount_cents)}</td>
              <td>
                <InvoiceStatus inv={inv} />
                {inv.paid_method && <span className="ml-1.5 text-xs text-zinc-500 uppercase">{inv.paid_method}</span>}
              </td>
              <td className="text-right whitespace-nowrap">
                <span className="inline-flex items-center justify-end gap-1.5">
                  {inv.status === "open" && (
                    <Button size="sm" variant="primary" onClick={() => setPaying(inv)}>
                      Dar baixa
                    </Button>
                  )}
                  <ActionMenu
                    size="sm"
                    label="Mais ações da fatura"
                    items={
                      inv.status === "open"
                        ? [
                            {
                              label: "Anular fatura",
                              icon: XCircle,
                              danger: true,
                              onClick: async () => {
                                const ok = await confirm({
                                  title: "Anular essa fatura?",
                                  body: `${inv.venue_name ? `${inv.venue_name} · ` : ""}${periodLabel(inv.period)} · ${brl(inv.amount_cents)}`,
                                  confirmLabel: "Anular",
                                  danger: true,
                                });
                                if (ok) action.mutate({ id: inv.id, op: "void" });
                              },
                            },
                          ]
                        : [
                            {
                              label: "Reabrir fatura",
                              icon: RotateCcw,
                              onClick: async () => {
                                const ok = await confirm({
                                  title: "Reabrir essa fatura?",
                                  body: `${inv.venue_name ? `${inv.venue_name} · ` : ""}${periodLabel(inv.period)} · ${brl(inv.amount_cents)}`,
                                  confirmLabel: "Reabrir",
                                });
                                if (ok) action.mutate({ id: inv.id, op: "reopen" });
                              },
                            },
                          ]
                    }
                  />
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      {action.error && (
        <div className="p-3">
          <ErrorNote>{errorText(action.error)}</ErrorNote>
        </div>
      )}
      {paying && <PayModal inv={paying} onClose={() => setPaying(null)} />}
    </>
  );
}
