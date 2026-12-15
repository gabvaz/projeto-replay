import { useQuery } from "@tanstack/react-query";
import { Mail, Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { get, type DeviceRow } from "../../admin/api";
import { TestAlertEmail } from "../../admin/devices";
import { Button, Loading } from "../../shared/ui";
import { DeviceList, NewDeviceModal } from "../devices";
import { FilterChips, Header, Panel, SearchInput } from "../ui";

type Filter = "all" | "offline" | "issues" | "revoked";

export function DevicesPage() {
  const q = useQuery({
    queryKey: ["devices"],
    queryFn: () => get<{ devices: DeviceRow[] }>("/devices"),
    refetchInterval: 30_000,
  });
  const [params, setParams] = useSearchParams();
  const filter = (params.get("f") as Filter | null) ?? "all";
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);

  const all = q.data?.devices ?? [];
  const active = all.filter((d) => !d.revoked_at);
  const offline = active.filter((d) => !d.online);
  const issues = active.filter((d) => d.issues.length);
  const revoked = all.filter((d) => d.revoked_at);
  const term = search.trim().toLowerCase();
  const list = { all: active, offline, issues, revoked }[filter].filter(
    (d) => !term || `${d.name} ${d.venue_name ?? ""} ${d.id}`.toLowerCase().includes(term),
  );
  const versions = new Map<string, number>();
  active.forEach((d) => d.agent_version && versions.set(d.agent_version, (versions.get(d.agent_version) ?? 0) + 1));
  const latest = active.find((d) => d.agent_latest)?.agent_latest;
  const outdated = active.filter((d) => d.agent_version && latest && d.agent_version !== latest).length;

  return (
    <>
      <Header
        title="Dispositivos"
        meta={
          q.data && (
            <>
              <span>
                <strong className={offline.length ? "text-red-300" : "text-ready"}>
                  {active.length - offline.length}/{active.length}
                </strong>{" "}
                online
              </span>
              <span title="Versões do agent nas Pis ativas">
                Agent {[...versions].map(([v, n]) => (versions.size > 1 ? `${v} (${n})` : v)).join(", ") || "—"}
                {outdated > 0 && <span className="text-amber-300"> · {outdated} desatualizada(s)</span>}
              </span>
              <span className="text-zinc-600">atualiza a cada 30 s</span>
            </>
          )
        }
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus className="size-4" /> Novo dispositivo
          </Button>
        }
      />

      {!q.data ? (
        <Loading />
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <FilterChips<Filter>
              value={filter}
              onChange={(f) => setParams(f === "all" ? {} : { f }, { replace: true })}
              options={[
                { id: "all", label: "Ativos", count: active.length },
                { id: "offline", label: "Offline", count: offline.length, alert: true },
                { id: "issues", label: "Com alerta", count: issues.length, alert: true },
                { id: "revoked", label: "Revogados", count: revoked.length },
              ]}
            />
            <SearchInput value={search} onChange={setSearch} placeholder="Buscar Pi ou arena" />
          </div>
          <DeviceList devices={list} showVenue />
        </>
      )}

      <Panel className="mt-8 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <Mail className="mt-0.5 size-4 shrink-0 text-zinc-500" />
          <div>
            <p className="text-sm font-semibold text-zinc-200">Avisos por e-mail</p>
            <p className="text-xs text-zinc-500">
              A cada 5 min: Pi offline &gt; 10 min, quente, buffer parado, fila, botão, Wi‑Fi, câmera, replay lento, RAM.
            </p>
          </div>
        </div>
        <TestAlertEmail />
      </Panel>

      {creating && <NewDeviceModal onClose={() => setCreating(false)} />}
    </>
  );
}
