import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { adminFetch, ago, errorText, type DeviceEvents, type DeviceEventType, type DevicePayload, type DeviceRow } from "./api";
import { Badge, Button, Empty, ErrorNote, Field, inputCls, Modal, StatusDot, Table } from "../shared/ui";
import { RemoteModal, uplinkText } from "./remote";

/** Parado há mais que isso e não revogado = candidato a limpeza (Pi trocada, duplicada…). */
export const STALE_DAYS = 7;
export function staleDays(d: DeviceRow): number | null {
  if (d.revoked_at || d.online || !d.last_seen_at) return null;
  const t = Date.parse(`${d.last_seen_at.replace(" ", "T")}Z`);
  const days = (Date.now() - t) / 86_400_000;
  return days >= STALE_DAYS ? Math.floor(days) : null;
}

export function uptime(s?: number): string {
  if (!s) return "—";
  const h = Math.floor(s / 3600);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${Math.floor((s % 3600) / 60)}m`;
}

/** Apertos que viraram clip enviado; abaixo de 90% no piloto = investigar. */
export function ButtonRate({ d }: { d: DeviceRow }) {
  if (!d.press_7d) return <span className="text-zinc-500">—</span>;
  const rate = Math.round((d.clip_ok_7d / d.press_7d) * 100);
  return (
    <span className="tabular-nums">
      <span className={rate >= 90 ? "text-ready" : rate >= 70 ? "text-amber-300" : "text-red-300"}>{rate}%</span>
      <span className="ml-1.5 text-xs text-zinc-500">
        {d.clip_ok_7d}/{d.press_7d}
      </span>
    </span>
  );
}

export const EVENT_LABEL: Record<DeviceEventType, string> = {
  press: "Botão apertado",
  clip_ok: "Clip enviado",
  clip_fail: "Clip falhou",
  ffmpeg_restart: "Câmera reiniciada",
  boot: "Agente iniciou",
  queue_drop: "Descartado da fila",
  serial_up: "ESP conectado",
  serial_down: "ESP desconectou",
  rf_ignore: "RF ignorado (sem mapa)",
  rf_learn: "RF novo (learn)",
  camera_relocated: "Câmera reencontrada (IP mudou)",
  camera_mac_learned: "MAC da câmera aprendido",
};

export const EVENT_TONE: Partial<Record<DeviceEventType, string>> = {
  clip_ok: "text-ready",
  clip_fail: "text-red-300",
  queue_drop: "text-red-300",
  ffmpeg_restart: "text-amber-300",
  serial_up: "text-ready",
  serial_down: "text-amber-300",
  rf_ignore: "text-amber-300",
  rf_learn: "text-sky-300",
  camera_relocated: "text-amber-300",
  camera_mac_learned: "text-sky-300",
};

export const EVENT_FILTERS: { id: "all" | DeviceEventType; label: string }[] = [
  { id: "all", label: "Todos" },
  { id: "press", label: "Apertos" },
  { id: "clip_ok", label: "Clips ok" },
  { id: "clip_fail", label: "Falhas" },
  { id: "rf_learn", label: "RF learn" },
  { id: "rf_ignore", label: "RF ignore" },
  { id: "serial_up", label: "Serial" },
  { id: "boot", label: "Boot" },
];

function DeviceEventsModal({ device, onClose }: { device: DeviceRow | null; onClose: () => void }) {
  const [filter, setFilter] = useState<"all" | DeviceEventType>("all");
  const q = useQuery({
    queryKey: ["admin", "device-events", device?.id],
    queryFn: () => adminFetch<DeviceEvents>(`/devices/${device!.id}/events`),
    enabled: Boolean(device),
  });
  const events =
    filter === "all"
      ? q.data?.events ?? []
      : (q.data?.events ?? []).filter((e) => {
          if (filter === "serial_up") return e.type === "serial_up" || e.type === "serial_down";
          return e.type === filter;
        });

  return (
    <Modal open={Boolean(device)} onClose={onClose} title={device ? `Eventos · ${device.name}` : ""}>
      {q.isPending ? (
        <p className="text-sm text-zinc-500">Carregando…</p>
      ) : q.error ? (
        <ErrorNote>{errorText(q.error)}</ErrorNote>
      ) : (
        <div className="flex max-h-[60svh] flex-col gap-4 overflow-y-auto">
          {q.data.alerts.length > 0 && (
            <section>
              <h3 className="mb-2 text-xs font-semibold tracking-wider text-zinc-500 uppercase">Alertas</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {q.data.alerts.map((a) => (
                  <li key={a.id} className="flex justify-between gap-3">
                    <span className={a.resolved_at ? "text-zinc-400" : "text-amber-300"}>{a.detail ?? a.kind}</span>
                    <span className="shrink-0 text-xs text-zinc-500">
                      {ago(a.opened_at)}
                      {a.resolved_at ? ` · resolvido ${ago(a.resolved_at)}` : " · aberto"}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Agente</h3>
              <select
                className={`${inputCls} w-auto py-1 text-xs`}
                value={filter}
                onChange={(e) => setFilter(e.target.value as "all" | DeviceEventType)}
              >
                {EVENT_FILTERS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </div>
            {events.length ? (
              <ul className="flex flex-col gap-1 text-sm">
                {events.map((e) => (
                  <li key={e.id} className="flex justify-between gap-3">
                    <span className={EVENT_TONE[e.type] ?? "text-zinc-300"}>
                      {EVENT_LABEL[e.type] ?? e.type}
                      {e.detail && <span className="ml-2 font-mono text-[11px] text-zinc-600">{e.detail}</span>}
                    </span>
                    <span className="shrink-0 text-xs text-zinc-500">{ago(e.created_at)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-zinc-500">
                {filter === "all" ? "Nenhum evento ainda (agente ≥ 0.5.1)." : "Nenhum evento neste filtro."}
              </p>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}

export const ENCODER_LABEL: Record<string, string> = { sw: "processador", hw: "chip de vídeo", hw2: "chip de vídeo (dec+enc)" };

/** RAM (agent ≥ 0.11.3): livre agora/mínimo 1 h, serviço (agent + ffmpegs + buffer) contra o limite do systemd. */
function MemLine({ p }: { p: DevicePayload | null | undefined }) {
  const m = p?.mem;
  if (!m || m.avail_mb == null) return null;
  const tight =
    (m.avail_min_1h_mb != null && m.avail_min_1h_mb < 150) ||
    (m.svc_limit_mb != null && m.svc_max_1h_mb != null && m.svc_max_1h_mb >= m.svc_limit_mb * 0.8);
  const title = [
    `RAM livre agora ${m.avail_mb} MB de ${m.total_mb} MB; menor na última hora ${m.avail_min_1h_mb ?? "?"} MB`,
    m.enc_avail_min_mb != null ? `menor gerando replay ${m.enc_avail_min_mb} MB` : null,
    `serviço agora ${m.svc_mb ?? "?"} MB; maior na última hora ${m.svc_max_1h_mb ?? "?"} MB; pico desde que o agent subiu ${m.svc_peak_mb ?? "?"} MB; limite ${m.svc_limit_mb ?? "sem"} MB`,
    `buffer (/dev/shm) ${m.shm_mb ?? "?"} MB, maior na última hora ${m.shm_max_1h_mb ?? "?"} MB`,
    `swap em uso ${m.swap_used_mb ?? 0} MB`,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <p className={`text-[11px] ${tight ? "text-amber-300" : "text-zinc-400"}`} title={title}>
      RAM: {m.avail_mb} MB livres (mín. 1 h {m.avail_min_1h_mb ?? "?"}) · serviço {m.svc_mb ?? "?"}
      {m.svc_limit_mb ? `/${m.svc_limit_mb}` : ""} MB (pico {m.svc_peak_mb ?? m.svc_max_1h_mb ?? "?"}) · buffer {m.shm_mb ?? "?"} MB
      {m.swap_used_mb ? ` · swap ${m.swap_used_mb} MB` : ""}
    </p>
  );
}

/** Tempos de replay (agent ≥ 0.11.0): o que o jogador espera entre apertar e o vídeo ficar pronto. */
function ClipTimes({ p }: { p: DevicePayload | null | undefined }) {
  const c = p?.clips;
  if (!c) return null;
  const enc = ENCODER_LABEL[c.encoder] ?? c.encoder;
  const t = p?.encoder_test?.results;
  const ms = (m: string) => (t?.[m]?.ok && t[m].ms ? `${(t[m].ms! / 1000).toFixed(1)} s` : "falhou");
  const src = p?.encoder_test?.source;
  const title = t
    ? `Autoteste${src ? ` (vídeo ${src})` : ""}: processador ${ms("sw")} · chip ${ms("hw")}` +
      (t.hw2 ? ` · chip dec+enc ${ms("hw2")}` : "")
    : undefined;
  if (!c.n_1h) {
    return (
      <p className="text-[11px] text-zinc-500" title={title}>
        replays: gerando no {enc}
        {c.last ? ` · último ${c.last.total_s} s` : ""}
      </p>
    );
  }
  const slow = (c.max_total_s ?? 0) > 40;
  return (
    <p className={`text-[11px] ${slow ? "text-amber-300" : "text-zinc-400"}`} title={title}>
      replays (1 h): {c.n_1h} · média {c.avg_total_s} s (geração {c.avg_encode_s} s, fila {c.avg_wait_s} s) · pior {c.max_total_s} s · {enc}
    </p>
  );
}

/** Manda um e-mail de teste pelo mesmo caminho dos avisos de equipamento. */
export function TestAlertEmail() {
  const send = useMutation({
    mutationFn: () => adminFetch<{ status: "sent" | "skipped" | "failed"; to: string[]; error?: string }>("/alerts/test-email", "POST"),
  });
  const r = send.data;
  return (
    <div className="flex flex-col items-end gap-1">
      <Button size="sm" variant="ghost" loading={send.isPending} onClick={() => send.mutate()}>
        Testar e-mail de aviso
      </Button>
      {r?.status === "sent" && <span className="text-xs text-ready">Enviado pra {r.to.join(", ")} — confira a caixa (e o spam).</span>}
      {r?.status === "skipped" && <span className="text-xs text-amber-300">E-mail de aviso ainda não configurado no servidor.</span>}
      {send.error && <span className="text-xs text-red-300">Falhou: {errorText(send.error)}</span>}
    </div>
  );
}

export function DeviceTable({ devices, showVenue = false }: { devices: DeviceRow[]; showVenue?: boolean }) {
  const qc = useQueryClient();
  const [eventsOf, setEventsOf] = useState<DeviceRow | null>(null);
  const [remoteOf, setRemoteOf] = useState<DeviceRow | null>(null);
  const revoke = useMutation({
    mutationFn: (id: string) => adminFetch(`/devices/${id}/revoke`, "POST"),
    onSuccess: () => qc.invalidateQueries(),
  });
  const stale = devices.filter((d) => staleDays(d) !== null);
  const revokeStale = useMutation({
    mutationFn: async () => {
      for (const d of stale) await adminFetch(`/devices/${d.id}/revoke`, "POST");
    },
    onSuccess: () => qc.invalidateQueries(),
  });

  if (!devices.length) return <Empty>Nenhum dispositivo.</Empty>;

  return (
    <>
      <DeviceEventsModal device={eventsOf} onClose={() => setEventsOf(null)} />
      <RemoteModal device={remoteOf ? devices.find((d) => d.id === remoteOf.id) ?? remoteOf : null} onClose={() => setRemoteOf(null)} />
      {stale.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3 py-2 text-sm">
          <span className="text-zinc-400">
            {stale.length} dispositivo(s) parado(s) há mais de {STALE_DAYS} dias: {stale.map((d) => d.name).join(", ")}
          </span>
          <Button
            size="sm"
            variant="danger"
            loading={revokeStale.isPending}
            onClick={() => {
              if (confirm(`Revogar ${stale.length} dispositivo(s) parado(s)?\n\n${stale.map((d) => `• ${d.name} (${staleDays(d)} dias sem contato)`).join("\n")}`)) {
                revokeStale.mutate();
              }
            }}
          >
            Revogar parados
          </Button>
        </div>
      )}
      <Table>
        <thead>
          <tr>
            <th>Dispositivo</th>
            {showVenue && <th>Arena</th>}
            <th>Status</th>
            <th>Botão 7d</th>
            <th>Temp.</th>
            <th>Buffer</th>
            <th>Fila</th>
            <th>Uptime</th>
            <th>Versão</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {devices.map((d) => {
            const p = d.last_payload;
            const revoked = Boolean(d.revoked_at);
            return (
              <tr key={d.id} className={revoked ? "opacity-50" : ""}>
                <td>
                  <p className="font-semibold">{d.name}</p>
                  <p className="font-mono text-[11px] text-zinc-600">{d.id.slice(0, 8)}</p>
                  {uplinkText(p) && <p className="text-[11px] text-zinc-400">internet: {uplinkText(p)}</p>}
                  <ClipTimes p={p} />
                  <MemLine p={p} />
                  {p?.net && (
                    <p className="font-mono text-[11px] text-zinc-500">
                      {Object.entries(p.net)
                        .filter(([i]) => !/^(lo|docker)/.test(i))
                        .map(([i, a]) => `${i} ${a.map((x) => x.split("/")[0]).join(",")}`)
                        .join(" · ")}
                    </p>
                  )}
                </td>
                {showVenue && (
                  <td>
                    <Link to={`/painel-antigo/arenas/${d.venue_id}`} className="hover:text-white">
                      {d.venue_name}
                    </Link>
                  </td>
                )}
                <td>
                  {revoked ? (
                    <Badge>Revogado</Badge>
                  ) : (
                    <span className="inline-flex items-center gap-2">
                      <StatusDot online={d.online} />
                      <span className={d.online ? "text-zinc-200" : "text-red-300"}>{d.online ? "Online" : "Offline"}</span>
                      <span className="text-xs text-zinc-500">{ago(d.last_seen_at)}</span>
                    </span>
                  )}
                  {d.issues.map((i) => (
                    <span key={i} className="mt-1 flex items-center gap-1 text-xs text-amber-300">
                      <TriangleAlert className="size-3" /> {i}
                    </span>
                  ))}
                </td>
                <td>
                  <ButtonRate d={d} />
                </td>
                <td className="tabular-nums">{p?.temp_c !== undefined ? `${p.temp_c.toFixed(0)}°C` : "—"}</td>
                <td className="tabular-nums">
                  {p?.buffer_alive === undefined ? "—" : p.buffer_alive ? `${p.segments ?? 0} seg.` : <span className="text-red-300">parado</span>}
                </td>
                <td className="tabular-nums">
                  {p?.queue_len === undefined ? "—" : <span className={p.queue_len > 0 ? "text-amber-300" : ""}>{p.queue_len}</span>}
                </td>
                <td className="tabular-nums">{uptime(p?.uptime_s)}</td>
                <td className="font-mono text-xs">
                  {d.agent_version ?? "—"}
                  {d.agent_version && d.agent_latest && d.agent_version !== d.agent_latest && !revoked && (
                    <span className="block text-[10px] text-amber-300">→ {d.agent_latest}</span>
                  )}
                </td>
                <td className="text-right whitespace-nowrap">
                  <Button size="sm" variant="ghost" onClick={() => setEventsOf(d)}>
                    Eventos
                  </Button>
                  {!revoked && (
                    <Button size="sm" variant="ghost" onClick={() => setRemoteOf(d)}>
                      Remoto
                    </Button>
                  )}
                  {!revoked && (
                    <Button
                      size="sm"
                      variant="danger"
                      loading={revoke.isPending && revoke.variables === d.id}
                      onClick={() => {
                        if (confirm(`Revogar "${d.name}"? O Pi para de subir clips até receber um token novo.`)) {
                          revoke.mutate(d.id);
                        }
                      }}
                    >
                      Revogar
                    </Button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </>
  );
}

/** Cria o Pi e mostra o token UMA vez — o D1 só guarda o hash. */
export function CreateDeviceModal({ venueId, open, onClose }: { venueId: string; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [copied, setCopied] = useState(false);
  const create = useMutation({
    mutationFn: () => adminFetch<{ id: string; token: string }>("/devices", "POST", { venue_id: venueId, name }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const envLine = create.data ? `EDGE_TOKEN=${create.data.token}` : "";

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={create.data ? "Token gerado" : "Novo dispositivo"}
      footer={
        create.data ? (
          <Button variant="primary" onClick={onClose}>
            Já copiei
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancelar
            </Button>
            <Button variant="primary" loading={create.isPending} disabled={!name.trim()} onClick={() => create.mutate()}>
              Gerar token
            </Button>
          </>
        )
      }
    >
      {create.data ? (
        <div className="flex flex-col gap-3">
          <p className="flex items-start gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-sm text-amber-200">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" />
            Esse token não aparece de novo. Cole no <code className="font-mono">/etc/replay/edge.env</code> do Pi
            (ou <code className="font-mono">edge/.env</code> no PC).
          </p>
          <div className="flex items-center gap-2 rounded-lg border border-line bg-ink p-2">
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-white">{envLine}</code>
            <Button
              size="sm"
              onClick={() => {
                void navigator.clipboard.writeText(envLine);
                setCopied(true);
              }}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              {copied ? "Copiado" : "Copiar"}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <Field label="Nome" hint="Ex.: Pi quadra 1-3, Pi entrada">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <div className="mt-3">
            <ErrorNote>{create.error && errorText(create.error)}</ErrorNote>
          </div>
        </>
      )}
    </Modal>
  );
}
