import { useQuery } from "@tanstack/react-query";
import { Building2, ChevronRight, MapPin, Plus, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { brl, get, num, VENUE_STATUS_LABEL, type VenueRow, type VenueStatus } from "../../admin/api";
import { VenueFormModal } from "../../admin/pages/VenueForm";
import { VENUE_TONE as STATUS_TONE } from "../tones";
import { Badge, Button, Loading, StatusDot } from "../../shared/ui";
import { P } from "../paths";
import { EmptyState, FilterChips, Header, SearchInput } from "../ui";

type Filter = VenueStatus | "all";

export function VenuesPage() {
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ["venues"], queryFn: () => get<{ venues: VenueRow[] }>("/venues") });
  const [params, setParams] = useSearchParams();
  const status = (params.get("status") as Filter | null) ?? "all";
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");

  const all = q.data?.venues ?? [];
  const count = (s: VenueStatus) => all.filter((v) => v.status === s).length;
  const term = search.trim().toLowerCase();
  const venues = all.filter((v) => (status === "all" || v.status === status) && `${v.name} ${v.city ?? ""}`.toLowerCase().includes(term));

  return (
    <>
      <Header
        title="Arenas"
        meta={q.data ? `${all.length} cadastradas` : undefined}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> Nova arena
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <FilterChips<Filter>
          value={status}
          onChange={(s) => setParams(s === "all" ? {} : { status: s }, { replace: true })}
          options={[
            { id: "all", label: "Todas", count: all.length },
            ...(Object.keys(VENUE_STATUS_LABEL) as VenueStatus[]).map((s) => ({ id: s, label: VENUE_STATUS_LABEL[s], count: count(s) })),
          ]}
        />
        <SearchInput value={search} onChange={setSearch} placeholder="Buscar arena ou cidade" />
      </div>

      {!q.data ? (
        <Loading />
      ) : venues.length === 0 ? (
        <EmptyState
          icon={Building2}
          title="Nenhuma arena encontrada"
          body={all.length ? "Troque o filtro ou a busca." : "Cadastre a primeira arena pra começar."}
          action={
            !all.length && (
              <Button variant="primary" onClick={() => setCreating(true)}>
                <Plus className="size-4" /> Nova arena
              </Button>
            )
          }
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {venues.map((v) => {
            const offline = v.devices - v.devices_online;
            return (
              <Link key={v.id} to={P.venue(v.id)} className="group flex flex-col rounded-xl border border-line bg-surface p-4 transition hover:border-asfalto">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-lg font-bold">{v.name}</p>
                    <p className="flex items-center gap-1 text-xs text-zinc-500">
                      <MapPin className="size-3" /> {v.city ?? "Sem cidade"}
                    </p>
                  </div>
                  <Badge tone={STATUS_TONE[v.status]}>{VENUE_STATUS_LABEL[v.status]}</Badge>
                </div>

                {/* saúde: o que pede ação aparece em cor, o resto fica discreto */}
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                  {v.devices ? (
                    offline ? (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-red-300">
                        <StatusDot online={false} /> {offline} de {v.devices} Pi offline
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-zinc-300">
                        <StatusDot online /> {v.devices_online}/{v.devices} Pi online
                      </span>
                    )
                  ) : (
                    <span className="text-zinc-600">Nenhum Pi cadastrado</span>
                  )}
                  {v.overdue_count > 0 && (
                    <span className="inline-flex items-center gap-1 font-semibold text-red-300">
                      <TriangleAlert className="size-3" /> {v.overdue_count} fatura(s) em atraso
                    </span>
                  )}
                </div>

                <dl className="mt-4 grid grid-cols-[repeat(3,minmax(0,auto))_1fr] gap-x-5 border-t border-line pt-3">
                  {[
                    ["Quadras", num(v.courts)],
                    ["Clips 7d", num(v.clips_7d)],
                    ["Views 7d", num(v.views_7d)],
                    ["Mensal", v.monthly_cents !== null ? brl(v.monthly_cents) : "Sem contrato"],
                  ].map(([label, value]) => (
                    <div key={label} className="min-w-0">
                      <dt className="text-[11px] text-zinc-500">{label}</dt>
                      <dd className={`truncate text-sm font-bold tabular-nums ${value === "Sem contrato" ? "font-medium text-zinc-500" : ""}`}>{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-3 flex items-center justify-between text-xs text-zinc-500">
                  {num(v.equipment)} equipamentos
                  <ChevronRight className="size-4 text-zinc-600 transition group-hover:translate-x-0.5 group-hover:text-white" />
                </p>
              </Link>
            );
          })}
        </div>
      )}

      {creating && <VenueFormModal open onClose={() => setCreating(false)} onSaved={(id) => navigate(P.venue(id))} />}
    </>
  );
}
