import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Package, Pencil, Undo2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import {
  adminFetch,
  brl,
  dateBr,
  EQUIPMENT_KIND_LABEL,
  EQUIPMENT_STATUS_LABEL,
  errorText,
  get,
  type EquipmentRow,
} from "../admin/api";
import { EquipmentModal, HistoryModal } from "../admin/equipment";
import { EQUIPMENT_TONE as STATUS_TONE } from "./tones";
import { Badge, Button, ErrorNote, Loading, Modal, Table } from "../shared/ui";
import { P } from "./paths";
import { ActionMenu, EmptyState, useConfirm } from "./ui";

/** Inventário: "Editar" visível em cada linha; histórico e devolver no menu "⋯". */
export function EquipmentList({ items, showVenue = true, empty }: { items: EquipmentRow[]; showVenue?: boolean; empty?: React.ReactNode }) {
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const [editing, setEditing] = useState<EquipmentRow | null>(null);
  const [history, setHistory] = useState<EquipmentRow | null>(null);
  const giveBack = useMutation({
    mutationFn: (id: string) => adminFetch(`/equipment/${id}`, "PATCH", { venue_id: null }),
    onSuccess: () => qc.invalidateQueries(),
  });

  if (!items.length) return <>{empty ?? <EmptyState icon={Package} title="Nenhum equipamento" />}</>;

  return (
    <>
      <Table>
        <thead>
          <tr>
            <th>Equipamento</th>
            <th>Status</th>
            {showVenue && <th>Arena</th>}
            <th>Onde</th>
            <th className="text-right">Custo</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {items.map((e) => (
            <tr key={e.id}>
              <td>
                <p className="font-semibold">
                  {EQUIPMENT_KIND_LABEL[e.kind]}
                  {e.model && <span className="font-normal text-zinc-400"> · {e.model}</span>}
                </p>
                <p className="font-mono text-[11px] text-zinc-600">{e.serial ?? "sem série"}</p>
              </td>
              <td>
                <Badge tone={STATUS_TONE[e.status]}>{EQUIPMENT_STATUS_LABEL[e.status]}</Badge>
                {e.installed_at && <p className="mt-1 text-[11px] text-zinc-500">desde {dateBr(e.installed_at)}</p>}
              </td>
              {showVenue && (
                <td>
                  {e.venue_id ? (
                    <Link to={P.venue(e.venue_id, "equipamentos")} className="hover:underline">
                      {e.venue_name}
                    </Link>
                  ) : (
                    <span className="text-zinc-600">—</span>
                  )}
                </td>
              )}
              <td className="text-xs text-zinc-400">{[e.court_name, e.device_name].filter(Boolean).join(" · ") || <span className="text-zinc-600">—</span>}</td>
              <td className="text-right tabular-nums">{e.cost_cents !== null ? brl(e.cost_cents) : "—"}</td>
              <td className="text-right whitespace-nowrap">
                <span className="inline-flex items-center justify-end gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => setEditing(e)}>
                    <Pencil className="size-3.5" /> Editar
                  </Button>
                  <ActionMenu
                    size="sm"
                    label="Mais ações do equipamento"
                    items={[
                      { label: "Histórico", icon: History, onClick: () => setHistory(e) },
                      ...(e.venue_id
                        ? [
                            {
                              label: "Devolver ao estoque",
                              icon: Undo2,
                              onClick: async () => {
                                const ok = await confirm({
                                  title: `Devolver ${EQUIPMENT_KIND_LABEL[e.kind]} ao estoque?`,
                                  body: `${e.model ?? ""} ${e.serial ? `(${e.serial})` : ""} sai de ${e.venue_name ?? "da arena"} e fica registrado no histórico.`,
                                  confirmLabel: "Devolver",
                                });
                                if (ok) giveBack.mutate(e.id);
                              },
                            },
                          ]
                        : []),
                    ]}
                  />
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      {giveBack.error && (
        <div className="p-3">
          <ErrorNote>{errorText(giveBack.error)}</ErrorNote>
        </div>
      )}
      {editing && <EquipmentModal item={editing} onClose={() => setEditing(null)} />}
      {history && <HistoryModal item={history} onClose={() => setHistory(null)} />}
    </>
  );
}

/** Atalho: ceder um item do estoque pra arena sem sair da página dela (antes: ir em Equipamentos, editar, trocar a arena). */
export function AssignFromStockModal({ venueId, venueName, onClose }: { venueId: string; venueName: string; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["equipment"], queryFn: () => get<{ equipment: EquipmentRow[] }>("/equipment") });
  const assign = useMutation({
    mutationFn: (id: string) => adminFetch(`/equipment/${id}`, "PATCH", { venue_id: venueId }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const stock = (q.data?.equipment ?? []).filter((e) => e.status === "stock" && !e.venue_id);
  return (
    <Modal open onClose={onClose} title="Ceder do estoque">
      <p className="mb-3 text-sm text-zinc-400">
        O item vira <strong className="text-zinc-200">Instalado</strong> em {venueName} e a cessão fica no histórico. Quadra e Pi: em “Editar”, depois.
      </p>
      {!q.data ? (
        <Loading />
      ) : stock.length === 0 ? (
        <EmptyState icon={Package} title="Estoque vazio" body="Cadastre o item como novo equipamento." />
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {stock.map((e) => (
            <li key={e.id} className="flex items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">
                  {EQUIPMENT_KIND_LABEL[e.kind]}
                  {e.model && <span className="font-normal text-zinc-400"> · {e.model}</span>}
                </p>
                <p className="font-mono text-[11px] text-zinc-600">{e.serial ?? "sem série"}</p>
              </div>
              {assign.isSuccess && assign.variables === e.id ? (
                <Badge tone="ready">Cedido</Badge>
              ) : (
                <Button size="sm" loading={assign.isPending && assign.variables === e.id} onClick={() => assign.mutate(e.id)}>
                  Ceder
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {assign.error && (
        <div className="mt-3">
          <ErrorNote>{errorText(assign.error)}</ErrorNote>
        </div>
      )}
    </Modal>
  );
}
