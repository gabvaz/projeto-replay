import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Camera, ChevronDown, Cpu, RefreshCw, Stethoscope, TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import {
  adminFetch,
  ago,
  errorText,
  get,
  type CommandType,
  type DeviceCommand,
  type DeviceEvents,
  type DeviceEventType,
  type DeviceRow,
} from "../../admin/api";
import { ButtonRate, EVENT_FILTERS, EVENT_LABEL, EVENT_TONE, uptime } from "../../admin/devices";
import { ACTIONS, CamerasEditor, CommandOutput, LABEL, NetInfo, STATUS, WifiSaveForm } from "../../admin/remote";
import { courtHref } from "../../routes";
import { Badge, Button, ErrorNote, Loading, Tabs } from "../../shared/ui";
import { CamerasManager, bufferInfo, espText } from "../cameras";
import { DeviceHistory } from "../history";
import { WifiNetworks } from "../wifi";
import { TailscaleAccess } from "../tailscale";
import { LiveControl } from "../live";
import { DeviceStatus, Issues, MemoryInfo, ReplayTimes } from "../devices";
import { P } from "../paths";
import { Callout, EmptyState, FilterChips, Header, Panel, Section, Spinner, Stat, useConfirm } from "../ui";

type Tab = "resumo" | "cameras" | "rede" | "manutencao" | "eventos";
type Action = (typeof ACTIONS)[number];

const GROUPS: { title: string; types: CommandType[] }[] = [
  { title: "Verificar", types: ["diag", "snapshot", "bench_clip"] },
  { title: "Atualizar", types: ["update_agent", "update_tools", "esp_flash"] },
  { title: "Reiniciar", types: ["restart_agent", "reboot"] },
];
const NET_TYPES: CommandType[] = ["net_reset_eth", "net_restart"];
const actionOf = (t: CommandType) => ACTIONS.find((a) => a.type === t)!;

/** Comandos da Pi: lista (atualiza sozinha enquanto há algo rodando), executar e cancelar. */
function useCommands(device: DeviceRow | undefined) {
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const key = ["admin", "device-commands", device?.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => adminFetch<{ commands: DeviceCommand[]; agent_latest: string }>(`/devices/${device!.id}/commands`),
    enabled: Boolean(device),
    refetchInterval: (query) => (query.state.data?.commands.some((c) => c.status === "pending" || c.status === "sent") ? 4000 : false),
  });
  const run = useMutation({
    mutationFn: (type: CommandType) => adminFetch<{ id: string }>(`/devices/${device!.id}/commands`, "POST", { type }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const cancel = useMutation({
    mutationFn: (cid: string) => adminFetch(`/devices/${device!.id}/commands/${cid}/cancel`, "POST"),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  /** Pede confirmação quando a ação tem risco (mesmos textos do painel atual) e devolve o id do comando. */
  async function start(a: Action): Promise<string | null> {
    if (a.confirm) {
      const ok = await confirm({ title: `${a.label}?`, body: a.confirm, confirmLabel: a.label, danger: a.danger });
      if (!ok) return null;
    }
    const r = await run.mutateAsync(a.type);
    return r.id;
  }
  return { q, run, cancel, start, refresh: () => qc.invalidateQueries({ queryKey: key }) };
}

/** Saída do comando em texto legível quando dá (ex.: “Disparar replay”), senão a saída original. */
function friendlyResult(cmd: DeviceCommand, venueKey?: string | null): ReactNode {
  if (!cmd.output || !cmd.output.startsWith("{")) return null;
  try {
    const o = JSON.parse(cmd.output) as Record<string, unknown>;
    if (cmd.type === "trigger_clip") {
      return o.ok ? (
        <p className="text-sm text-ready">
          Replay gravado{o.enviado ? " e enviado" : " (na fila de envio)"}.{" "}
          {typeof o.court_key === "string" && (
            <a className="text-sky-300 hover:underline" href={courtHref(venueKey ?? undefined, o.court_key)} target="_blank" rel="noreferrer">
              Ver na página da quadra
            </a>
          )}
        </p>
      ) : (
        <p className="text-sm text-red-300">Falhou: {String(o.reason ?? "sem motivo")}</p>
      );
    }
    if (cmd.type === "get_cameras" && Array.isArray(o.cameras)) {
      return <p className="text-sm text-zinc-300">{o.cameras.length} câmera(s) lidas da Pi.</p>;
    }
    if ("ok" in o && o.ok === false && o.reason) return <p className="text-sm text-red-300">Falhou: {String(o.reason)}</p>;
  } catch {
    /* saída não é JSON: mostra como veio */
  }
  return null;
}

function CommandItem({
  device,
  cmd,
  open,
  highlight,
  onCancel,
  venueKey,
}: {
  device: DeviceRow;
  cmd: DeviceCommand;
  open: boolean;
  highlight?: boolean;
  onCancel: () => void;
  venueKey?: string | null;
}) {
  const s = STATUS[cmd.status];
  const running = cmd.status === "pending" || cmd.status === "sent";
  const hasBody = Boolean(cmd.output || cmd.files.length);
  const friendly = friendlyResult(cmd, venueKey);
  return (
    <details open={open || running} className={`group rounded-xl border bg-surface ${highlight ? "border-white/40" : "border-line"}`}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 text-sm font-semibold text-zinc-100">{LABEL[cmd.type] ?? cmd.type}</span>
        <Badge tone={s.tone}>
          {running && <Spinner className="size-3" />}
          {s.text}
        </Badge>
        <span className="text-xs text-zinc-500">
          {ago(cmd.created_at)}
          {cmd.created_by ? ` · ${cmd.created_by}` : ""}
        </span>
        {cmd.status === "pending" && (
          <button
            type="button"
            className="text-xs font-semibold text-red-300 hover:underline"
            onClick={(e) => {
              e.preventDefault();
              onCancel();
            }}
          >
            Cancelar
          </button>
        )}
        {hasBody && <ChevronDown className="size-4 text-zinc-500 transition group-open:rotate-180" />}
      </summary>
      {hasBody && (
        <div className="border-t border-line px-4 pb-4">
          {friendly && <div className="pt-3">{friendly}</div>}
          {friendly ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-zinc-500 hover:text-zinc-300">Ver saída completa</summary>
              <CommandOutput device={device} cmd={cmd} />
            </details>
          ) : (
            <CommandOutput device={device} cmd={cmd} />
          )}
        </div>
      )}
    </details>
  );
}

function CommandFeed({
  device,
  commands,
  focusId,
  onCancel,
  venueKey,
  filter,
  empty = "Nenhum comando ainda.",
}: {
  device: DeviceRow;
  commands: DeviceCommand[];
  focusId: string | null;
  onCancel: (id: string) => void;
  venueKey?: string | null;
  filter?: (c: DeviceCommand) => boolean;
  empty?: string;
}) {
  const list = filter ? commands.filter(filter) : commands;
  if (!list.length) return <p className="text-sm text-zinc-500">{empty}</p>;
  return (
    <div className="flex flex-col gap-2">
      {list.map((c, i) => (
        <CommandItem
          key={c.id}
          device={device}
          cmd={c}
          open={c.id === focusId || (i === 0 && !focusId)}
          highlight={c.id === focusId}
          onCancel={() => onCancel(c.id)}
          venueKey={venueKey}
        />
      ))}
    </div>
  );
}

/** Botão de ação com o último resultado dela embaixo (não precisa caçar no histórico). */
function ActionButton({
  a,
  last,
  disabled,
  onRun,
  badge,
}: {
  a: Action;
  last?: DeviceCommand;
  disabled: boolean;
  onRun: () => void;
  badge?: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onRun}
      className={`flex w-full flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition hover:bg-white/5 disabled:opacity-50 ${
        a.danger ? "border-red-500/30" : "border-line"
      }`}
    >
      <span className={`flex w-full items-center gap-2 text-sm font-semibold ${a.danger ? "text-red-300" : "text-zinc-100"}`}>
        <span className="flex-1">{a.label}</span>
        {badge}
      </span>
      <span className="text-xs text-zinc-500">{a.hint}</span>
      {last && (
        <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
          Última: <Badge tone={STATUS[last.status].tone}>{STATUS[last.status].text}</Badge> {ago(last.created_at)}
        </span>
      )}
    </button>
  );
}

export function DevicePage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (params.get("aba") as Tab | null) ?? "resumo";
  const setTab = (t: Tab) => setParams(t === "resumo" ? {} : { aba: t }, { replace: true });
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const [focusId, setFocusId] = useState<string | null>(null);
  const [showJson, setShowJson] = useState(false);

  const list = useQuery({ queryKey: ["devices"], queryFn: () => get<{ devices: DeviceRow[] }>("/devices"), refetchInterval: 30_000 });
  const device = list.data?.devices.find((d) => d.id === id);
  const cmds = useCommands(device);
  const revoke = useMutation({
    mutationFn: () => adminFetch(`/devices/${id}/revoke`, "POST"),
    onSuccess: () => qc.invalidateQueries(),
  });
  const venueKey = useQuery({
    queryKey: ["venues"],
    queryFn: () => get<{ venues: { id: string; public_key?: string | null }[] }>("/venues"),
    enabled: Boolean(device),
  }).data?.venues.find((v) => v.id === device?.venue_id)?.public_key;

  if (list.isPending) return <Loading />;
  if (!device) {
    return (
      <EmptyState
        icon={Cpu}
        title="Dispositivo não encontrado"
        body="Ele pode ter sido apagado junto com a arena."
        action={
          <Link to={P.devices()} className="text-sm font-semibold text-white underline">
            Voltar pra Dispositivos
          </Link>
        }
      />
    );
  }

  const p = device.last_payload;
  const revoked = Boolean(device.revoked_at);
  const commands = cmds.q.data?.commands ?? [];
  const latest = cmds.q.data?.agent_latest ?? device.agent_latest;
  const outdated = device.agent_version && latest && device.agent_version !== latest;
  // firmware do ESP: só dá pra comparar com agent ≥ 0.17.0 (que lê a versão); sem versão = firmware antigo
  const fwLatest = device.firmware_latest ?? null;
  const fwNow = device.last_payload?.esp?.fw ?? null;
  const fwOutdated = Boolean(fwLatest && device.last_payload?.button_alive !== undefined && fwNow !== fwLatest);
  const running = commands.filter((c) => c.status === "pending" || c.status === "sent").length;
  const lastOf = (t: CommandType) => commands.find((c) => c.type === t);

  async function runAndShow(t: CommandType, goTo: Tab = "manutencao") {
    try {
      const cid = await cmds.start(actionOf(t));
      if (!cid) return;
      setFocusId(cid);
      if (tab !== goTo) setTab(goTo);
    } catch {
      /* erro aparece embaixo das ações */
    }
  }

  const pickupNote = (
    <p className="text-xs text-zinc-500">
      A Pi pega o comando no próximo contato com a nuvem (até 1 min) — funciona atrás de qualquer roteador, sem SSH.
      {!device.online && <span className="text-amber-300"> Ela está offline agora: o comando espera até 24 h.</span>}
    </p>
  );

  return (
    <>
      <Header
        crumbs={[{ label: "Dispositivos", to: P.devices() }, { label: device.name }]}
        title={device.name}
        meta={
          <>
            <DeviceStatus d={device} />
            {device.venue_name && (
              <Link to={P.venue(device.venue_id, "dispositivos")} className="font-semibold text-zinc-300 hover:text-white">
                {device.venue_name}
              </Link>
            )}
            <span className="font-mono text-xs">
              agent {device.agent_version ?? "—"}
              {outdated && !revoked && <span className="text-amber-300"> → {latest} disponível</span>}
            </span>
          </>
        }
        actions={
          !revoked && (
            <>
              <Button onClick={() => runAndShow("snapshot")} disabled={cmds.run.isPending}>
                <Camera className="size-4" /> Foto das câmeras
              </Button>
              <Button variant="primary" onClick={() => runAndShow("diag")} disabled={cmds.run.isPending}>
                <Stethoscope className="size-4" /> Diagnóstico
              </Button>
            </>
          )
        }
        menu={
          revoked
            ? undefined
            : [
                {
                  label: "Revogar dispositivo",
                  icon: Ban,
                  danger: true,
                  hint: "A Pi para de subir clips até receber um token novo",
                  onClick: async () => {
                    const ok = await confirm({
                      title: `Revogar “${device.name}”?`,
                      body: "A Pi para de subir clips até receber um token novo.",
                      confirmLabel: "Revogar",
                      danger: true,
                    });
                    if (ok) revoke.mutate();
                  },
                },
              ]
        }
      />

      {revoked && (
        <div className="mb-6">
          <Callout tone="info" icon={Ban}>
            Revogado {ago(device.revoked_at)}. A Pi não sobe clips nem recebe comandos com este token.
          </Callout>
        </div>
      )}

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "resumo", label: "Resumo" },
          { id: "cameras", label: "Câmeras e botões" },
          { id: "rede", label: "Rede e Wi‑Fi" },
          { id: "manutencao", label: "Manutenção", count: running || undefined },
          { id: "eventos", label: "Eventos" },
        ]}
      />
      {(cmds.run.error || revoke.error) && (
        <div className="mb-4">
          <ErrorNote>{errorText(cmds.run.error ?? revoke.error)}</ErrorNote>
        </div>
      )}

      {/* ------------------------------------------------------------ resumo */}
      {tab === "resumo" && (
        <div className="flex flex-col gap-8">
          {(outdated || device.issues.length > 0 || (!device.online && !revoked)) && !revoked && (
            <div className="flex flex-col gap-2">
              {!device.online && (
                <Callout tone="bad" icon={TriangleAlert}>
                  Offline: último contato {ago(device.last_seen_at)}. Comandos ficam na fila por até 24 h.
                </Callout>
              )}
              {device.issues.length > 0 && (
                <Callout tone="warn">
                  <span className="font-semibold">Alertas agora:</span> <Issues d={device} />
                </Callout>
              )}
              {outdated && (
                <Callout
                  tone="info"
                  icon={RefreshCw}
                  action={
                    <Button size="sm" variant="primary" onClick={() => runAndShow("update_agent")}>
                      Atualizar agent
                    </Button>
                  }
                >
                  Agent {device.agent_version} → disponível {latest}. Se o novo não subir, a Pi volta sozinha pro anterior.
                </Callout>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Botão 7d" value={<span className="text-2xl"><ButtonRate d={device} /></span>} hint="apertos que viraram clip" />
            <Stat
              label="Temperatura"
              value={p?.temp_c !== undefined ? `${p.temp_c.toFixed(0)}°C` : "—"}
              tone={p?.temp_c !== undefined && p.temp_c >= 75 ? "warn" : "none"}
              hint={p?.throttled && p.throttled !== "0x0" ? `throttled ${p.throttled}` : "sem throttling"}
            />
            <Stat
              label={p?.buffers ? "Câmeras gravando" : "Buffer"}
              value={bufferInfo(p)?.text ?? "—"}
              tone={bufferInfo(p)?.bad ? "bad" : "none"}
              hint={bufferInfo(p)?.down.length ? `parada: ${bufferInfo(p)!.down.join(", ")}` : p?.buffers ? "todas gravando" : p?.buffer_alive ? "segmentos gravando" : undefined}
            />
            <Stat label="Fila" value={p?.queue_len ?? "—"} tone={p?.queue_len ? "warn" : "none"} hint={p?.replays_pending ? `${p.replays_pending} replay(s) esperando` : "replays esperando envio"} />
            <Stat label="Uptime" value={uptime(p?.uptime_s)} />
            <Stat
              label="Botão (ESP)"
              value={p?.button_alive === undefined ? "—" : p.button_alive ? "ok" : p.button_recovering ? "recuperando…" : "sem sinal"}
              tone={p?.button_alive === false || espText(p)?.bad ? "bad" : "none"}
              hint={espText(p)?.line}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Section title="Replays" description="Do aperto ao vídeo pronto">
              <Panel>
                <ReplayTimes p={p} />
              </Panel>
            </Section>
            <Section title="Memória (RAM)">
              <Panel>
                <MemoryInfo p={p} />
              </Panel>
            </Section>
            <Section title="Internet" actions={<button type="button" onClick={() => setTab("rede")} className="text-xs font-semibold text-zinc-400 hover:text-white">Rede e Wi‑Fi →</button>}>
              <Panel>
                <NetInfo device={device} />
              </Panel>
            </Section>
          </div>

          <DeviceHistory deviceId={device.id} />

          <p className="font-mono text-[11px] text-zinc-600">
            id {device.id} · cadastrado {ago(device.created_at)}
          </p>
        </div>
      )}

      {/* ----------------------------------------------------------- câmeras */}
      {tab === "cameras" &&
        (revoked ? (
          <p className="text-sm text-zinc-500">Dispositivo revogado: sem comandos.</p>
        ) : (
          <div className="flex flex-col gap-6">
            {pickupNote}
            <Section title="Live no YouTube" description="Transmite a imagem de uma câmera ao vivo, sem ir à arena.">
              <LiveControl device={device} commands={commands} onSent={cmds.refresh} />
            </Section>
            <CamerasManager device={device} commands={commands} onSent={cmds.refresh} />
            <div>
              <Button size="sm" variant="ghost" onClick={() => setShowJson((v) => !v)}>
                {showJson ? "Fechar edição avançada (JSON)" : "Edição avançada (JSON)"}
              </Button>
              {showJson && (
                <Panel className="mt-2">
                  <CamerasEditor device={device} onSent={cmds.refresh} />
                </Panel>
              )}
            </div>
          </div>
        ))}

      {/* -------------------------------------------------------------- rede */}
      {tab === "rede" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Section title="Rede da Pi" description="Por onde a internet sai e os IPs de cada interface">
            <Panel>
              <NetInfo device={device} />
            </Panel>
          </Section>
          {!revoked && (
            <>
              <Section title="Ações de rede">
                <div className="flex flex-col gap-2">
                  {NET_TYPES.map((t) => (
                    <ActionButton
                      key={t}
                      a={actionOf(t)}
                      last={lastOf(t)}
                      disabled={cmds.run.isPending}
                      onRun={() => runAndShow(t, "rede")}
                    />
                  ))}
                </div>
                <div className="mt-3">
                  <CommandFeed
                    device={device}
                    commands={commands}
                    focusId={focusId}
                    onCancel={(cid) => cmds.cancel.mutate(cid)}
                    filter={(c) => NET_TYPES.includes(c.type) || c.type === "wifi_save"}
                    empty="Nenhuma ação de rede ainda."
                  />
                </div>
              </Section>
              <Section
                title="Acesso às câmeras pelo Tailscale"
                description="Abrir a página de configuração das câmeras de qualquer lugar."
                className="lg:col-span-2"
              >
                <TailscaleAccess device={device} commands={commands} onSent={cmds.refresh} />
              </Section>
              <Section title="Redes Wi‑Fi salvas na Pi" className="lg:col-span-2">
                <WifiNetworks device={device} commands={commands} onSent={cmds.refresh} />
              </Section>
              <Section title="Adicionar rede Wi‑Fi" className="lg:col-span-2">
                <Panel>
                  <WifiSaveForm device={device} onSent={cmds.refresh} submitLabel="Gravar na Pi" />
                </Panel>
              </Section>
            </>
          )}
        </div>
      )}

      {/* -------------------------------------------------------- manutenção */}
      {tab === "manutencao" &&
        (revoked ? (
          <CommandFeed device={device} commands={commands} focusId={null} onCancel={() => {}} venueKey={venueKey} />
        ) : (
          <div className="grid gap-6 lg:grid-cols-[20rem_1fr]">
            <div className="flex flex-col gap-5 lg:sticky lg:top-6 lg:self-start">
              {pickupNote}
              {GROUPS.map((g) => (
                <div key={g.title}>
                  <p className="mb-2 text-[11px] font-semibold tracking-wider text-zinc-500 uppercase">{g.title}</p>
                  <div className="flex flex-col gap-2">
                    {g.types.map((t) => (
                      <ActionButton
                        key={t}
                        a={actionOf(t)}
                        last={lastOf(t)}
                        disabled={cmds.run.isPending}
                        onRun={() => runAndShow(t)}
                        badge={
                          t === "update_agent" && outdated ? (
                            <Badge tone="amber">{latest}</Badge>
                          ) : t === "esp_flash" && fwOutdated ? (
                            <Badge tone="amber">{fwLatest}</Badge>
                          ) : undefined
                        }
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <Section title="Resultados" description="Mais recente primeiro. O que você acabou de pedir abre aqui.">
              {cmds.q.isPending ? (
                <Loading />
              ) : (
                <CommandFeed device={device} commands={commands} focusId={focusId} onCancel={(cid) => cmds.cancel.mutate(cid)} venueKey={venueKey} />
              )}
            </Section>
          </div>
        ))}

      {/* ----------------------------------------------------------- eventos */}
      {tab === "eventos" && <EventsTab device={device} />}
    </>
  );
}

function EventsTab({ device }: { device: DeviceRow }) {
  const [filter, setFilter] = useState<"all" | DeviceEventType>("all");
  const q = useQuery({
    queryKey: ["admin", "device-events", device.id],
    queryFn: () => adminFetch<DeviceEvents>(`/devices/${device.id}/events`),
  });
  if (q.isPending) return <Loading />;
  if (q.error) return <ErrorNote>{errorText(q.error)}</ErrorNote>;
  const events =
    filter === "all"
      ? q.data.events
      : q.data.events.filter((e) => (filter === "serial_up" ? e.type === "serial_up" || e.type === "serial_down" : e.type === filter));
  const open = q.data.alerts.filter((a) => !a.resolved_at);
  const closed = q.data.alerts.filter((a) => a.resolved_at);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <Section title="Eventos do agent">
        <div className="mb-3">
          <FilterChips<"all" | DeviceEventType>
            value={filter}
            onChange={setFilter}
            options={EVENT_FILTERS.map((f) => ({ id: f.id, label: f.label }))}
          />
        </div>
        <Panel pad={false}>
          {events.length ? (
            <ul className="divide-y divide-line">
              {events.map((e) => (
                <li key={e.id} className="flex items-baseline justify-between gap-3 px-4 py-2 text-sm">
                  <span className={EVENT_TONE[e.type] ?? "text-zinc-300"}>
                    {EVENT_LABEL[e.type] ?? e.type}
                    {e.detail && <span className="ml-2 font-mono text-[11px] text-zinc-600">{e.detail}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-zinc-500">{ago(e.created_at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-8 text-center text-sm text-zinc-500">
              {filter === "all" ? "Nenhum evento ainda (agente ≥ 0.5.1)." : "Nenhum evento neste filtro."}
            </p>
          )}
        </Panel>
      </Section>
      <Section title="Alertas">
        <Panel pad={false}>
          {q.data.alerts.length ? (
            <ul className="divide-y divide-line">
              {[...open, ...closed].map((a) => (
                <li key={a.id} className="px-4 py-2.5 text-sm">
                  <p className={a.resolved_at ? "text-zinc-400" : "font-semibold text-amber-300"}>{a.detail ?? a.kind}</p>
                  <p className="text-xs text-zinc-500">
                    {ago(a.opened_at)}
                    {a.resolved_at ? ` · resolvido ${ago(a.resolved_at)}` : " · aberto"}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-8 text-center text-sm text-zinc-500">Nenhum alerta.</p>
          )}
        </Panel>
      </Section>
    </div>
  );
}
