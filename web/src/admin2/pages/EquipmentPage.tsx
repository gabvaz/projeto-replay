import { useQuery } from "@tanstack/react-query";
import { Package, Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import {
  brl,
  EQUIPMENT_KIND_LABEL,
  EQUIPMENT_STATUS_LABEL,
  get,
  num,
  type EquipmentKind,
  type EquipmentRow,
  type EquipmentStatus,
} from "../../admin/api";
import { EquipmentModal, equipmentTotal } from "../../admin/equipment";
import { Button, inputCls, Loading } from "../../shared/ui";
import { EquipmentList } from "../equipment";
import { P } from "../paths";
import { EmptyState, FilterChips, Header, Panel, SearchInput, Stat } from "../ui";

type StatusFilter = EquipmentStatus | "all";

export function EquipmentPage() {
  const q = useQuery({
    queryKey: ["equipment"],
    queryFn: () => get<{ equipment: EquipmentRow[] }>("/equipment"),
    refetchOnWindowFocus: false,
  });
  const [params, setParams] = useSearchParams();
  const status = (params.get("status") as StatusFilter | null) ?? "all";
  const setStatus = (s: StatusFilter) => setParams(s === "all" ? {} : { status: s }, { replace: true });
  const [creating, setCreating] = useState(false);
  const [kind, setKind] = useState<EquipmentKind | "">("");
  const [search, setSearch] = useState("");

  const all = q.data?.equipment ?? [];
  const term = search.trim().toLowerCase();
  const items = all.filter(
    (e) =>
      (status === "all" || e.status === status) &&
      (!kind || e.kind === kind) &&
      (!term || `${e.model ?? ""} ${e.serial ?? ""} ${e.venue_name ?? ""}`.toLowerCase().includes(term)),
  );
  const by = (s: EquipmentStatus) => all.filter((e) => e.status === s);

  return (
    <>
      <Header
        title="Equipamentos"
        meta="Inventário em comodato"
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> Novo equipamento
          </Button>
        }
      />

      {!q.data ? (
        <Loading />
      ) : (
        <>
          <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Instalados" value={num(by("installed").length)} hint={brl(equipmentTotal(by("installed")))} tone="ok" to={P.equipment("installed")} />
            <Stat label="Em estoque" value={num(by("stock").length)} hint={brl(equipmentTotal(by("stock")))} to={P.equipment("stock")} />
            <Stat
              label="Manutenção"
              value={num(by("maintenance").length)}
              tone={by("maintenance").length ? "warn" : "none"}
              to={P.equipment("maintenance")}
            />
            <Stat
              label="Patrimônio"
              value={brl(equipmentTotal(all.filter((e) => e.status !== "retired" && e.status !== "lost")))}
              hint={`${num(by("lost").length)} perdidos · ${num(by("retired").length)} baixados`}
            />
          </div>

          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <FilterChips<StatusFilter>
              value={status}
              onChange={setStatus}
              label="Status"
              options={[
                { id: "all", label: "Todos", count: all.length },
                ...(Object.keys(EQUIPMENT_STATUS_LABEL) as EquipmentStatus[]).map((s) => ({ id: s, label: EQUIPMENT_STATUS_LABEL[s], count: by(s).length })),
              ]}
            />
            <div className="flex flex-1 flex-wrap justify-end gap-2">
              <select className={`${inputCls} w-auto!`} value={kind} onChange={(e) => setKind(e.target.value as EquipmentKind | "")} aria-label="Tipo">
                <option value="">Todos os tipos</option>
                {Object.entries(EQUIPMENT_KIND_LABEL).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
              <SearchInput value={search} onChange={setSearch} placeholder="Modelo, série ou arena" />
            </div>
          </div>

          <Panel pad={false}>
            <EquipmentList
              items={items}
              empty={
                <EmptyState
                  icon={Package}
                  title={all.length ? "Nada com esse filtro" : "Nenhum equipamento cadastrado"}
                  body={all.length ? "Troque o filtro ou a busca." : "Cadastre câmeras, Pis, switches e botões pra controlar o que está em cada arena."}
                  action={
                    !all.length && (
                      <Button variant="primary" onClick={() => setCreating(true)}>
                        <Plus className="size-4" /> Novo equipamento
                      </Button>
                    )
                  }
                />
              }
            />
          </Panel>
        </>
      )}

      {creating && <EquipmentModal onClose={() => setCreating(false)} />}
    </>
  );
}
