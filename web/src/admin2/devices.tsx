import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight, Copy, Cpu, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { adminFetch, ago, errorText, get, type DevicePayload, type DeviceRow, type VenueRow } from "../admin/api";
import { ButtonRate, ENCODER_LABEL, STALE_DAYS, staleDays, uptime } from "../admin/devices";
import { uplinkText } from "../admin/remote";
import { Badge, Button, ErrorNote, Field, inputCls, Modal, StatusDot } from "../shared/ui";
import { P } from "./paths";
import { DefList, EmptyState, useConfirm } from "./ui";
import { bufferInfo } from "./cameras";

/** Status em uma palavra + quando a Pi falou com a nuvem. */
export function DeviceStatus({ d }: { d: DeviceRow }) {
  if (d.revoked_at) return <Badge>Revogado</Badge>;
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <StatusDot online={d.online} />
      <span className={d.online ? "text-zinc-100" : "font-semibold text-red-300"}>{d.online ? "Online" : "Offline"}</span>
      <span className="text-xs text-zinc-500">{ago(d.last_seen_at)}</span>
    </span>
  );
}

export function Issues({ d }: { d: DeviceRow }) {
  if (d.revoked_at || !d.issues.length) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {d.issues.map((i) => (
        <span key={i} className="inline-flex items-center gap-1 rounded-md bg-warn/10 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300">
          <TriangleAlert className="size-3" /> {i}
        </span>
      ))}
    </span>
  );
}

function Metric({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold text-zinc-600 lg:hidden">{label}</p>
      <div className="text-sm tabular-nums">{children}</div>
    </div>
  );
}

const COLS = "lg:grid-cols-[minmax(0,2.2fr)_minmax(0,1.1fr)_7rem_4rem_5rem_3rem_5rem_6rem_1.25rem]";

/**
 * Lista de Pis: uma linha por Pi com o que decide se precisa de ação (status, alertas, botão, temperatura, buffer, fila).
 * A linha inteira abre a página da Pi, onde ficam os detalhes técnicos e todas as ações.
 */
export function DeviceList({ devices, showVenue = false }: { devices: DeviceRow[]; showVenue?: boolean }) {
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const stale = devices.filter((d) => staleDays(d) !== null);
  const revokeStale = useMutation({
    mutationFn: async () => {
      for (const d of stale) await adminFetch(`/devices/${d.id}/revoke`, "POST");
    },
    onSuccess: () => qc.invalidateQueries(),
  });

  if (!devices.length) return <EmptyState icon={Cpu} title="Nenhum dispositivo aqui" body="Troque o filtro ou cadastre uma Pi nova." />;

  return (
    <div className="flex flex-col gap-3">
      {stale.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-4 py-3 text-sm">
          <span className="text-zinc-400">
            <strong className="text-zinc-200">{stale.length} parada(s) há mais de {STALE_DAYS} dias</strong> (Pi trocada ou duplicada?):{" "}
            {stale.map((d) => d.name).join(", ")}
          </span>
          <Button
            size="sm"
            variant="ghost"
            loading={revokeStale.isPending}
            onClick={async () => {
              const ok = await confirm({
                title: `Revogar ${stale.length} dispositivo(s) parado(s)?`,
                body: `${stale.map((d) => `• ${d.name} (${staleDays(d)} dias sem contato)`).join("\n")}\n\nEles param de subir clips até receberem um token novo.`,
                confirmLabel: "Revogar parados",
                danger: true,
              });
              if (ok) revokeStale.mutate();
            }}
          >
            Revogar parados…
          </Button>
        </div>
      )}
      <div className="overflow-hidden rounded-xl border border-line bg-surface">
        <div
          className={`hidden gap-4 border-b border-line px-4 py-2 text-[11px] font-semibold tracking-wide text-zinc-500 uppercase lg:grid ${COLS}`}
          aria-hidden
        >
          <span>Dispositivo</span>
          <span>Status</span>
          <span>Botão 7d</span>
          <span>Temp.</span>
          <span>Buffer</span>
          <span>Fila</span>
          <span>Uptime</span>
          <span>Versão</span>
          <span />
        </div>
        <ul className="divide-y divide-line">
          {devices.map((d) => {
            const p = d.last_payload;
            const revoked = Boolean(d.revoked_at);
            const net = uplinkText(p);
            return (
              <li key={d.id}>
                <Link
                  to={P.device(d.id)}
                  className={`group grid grid-cols-2 items-center gap-x-4 gap-y-2 px-4 py-3 transition hover:bg-white/[0.03] sm:grid-cols-4 ${COLS} ${revoked ? "opacity-55" : ""}`}
                >
                  <div className="col-span-2 min-w-0 sm:col-span-4 lg:col-span-1">
                    <p className="truncate font-semibold text-white">{d.name}</p>
                    <p className="truncate text-xs text-zinc-500">
                      {showVenue && d.venue_name ? <span className="text-zinc-300">{d.venue_name}</span> : null}
                      {showVenue && d.venue_name ? " · " : ""}
                      {net ?? <span className="font-mono">{d.id.slice(0, 8)}</span>}
                    </p>
                  </div>
                  <div className="col-span-2 min-w-0 sm:col-span-4 lg:col-span-1">
                    <DeviceStatus d={d} />
                  </div>
                  <Metric label="Botão 7d">
                    <ButtonRate d={d} />
                  </Metric>
                  <Metric label="Temp.">
                    <span className={p?.temp_c !== undefined && p.temp_c >= 75 ? "text-amber-300" : ""}>
                      {p?.temp_c !== undefined ? `${p.temp_c.toFixed(0)}°C` : "—"}
                    </span>
                  </Metric>
                  <Metric label={p?.buffers ? "Câmeras" : "Buffer"}>
                    {bufferInfo(p) ? <span className={bufferInfo(p)!.bad ? "text-red-300" : ""}>{bufferInfo(p)!.text}</span> : "—"}
                  </Metric>
                  <Metric label="Fila">
                    {p?.queue_len === undefined ? "—" : <span className={p.queue_len > 0 ? "text-amber-300" : ""}>{p.queue_len}</span>}
                  </Metric>
                  <Metric label="Uptime">{uptime(p?.uptime_s)}</Metric>
                  <Metric label="Versão">
                    <span className="font-mono text-xs">
                      {d.agent_version ?? "—"}
                      {d.agent_version && d.agent_latest && d.agent_version !== d.agent_latest && !revoked && (
                        <span className="block text-[10px] text-amber-300">→ {d.agent_latest}</span>
                      )}
                    </span>
                  </Metric>
                  <ChevronRight className="hidden size-4 text-zinc-600 transition group-hover:translate-x-0.5 group-hover:text-white lg:block" />
                  {/* alertas numa linha própria, embaixo: não esticam a coluna de status */}
                  <div className="col-span-2 empty:hidden sm:col-span-4 lg:col-span-full">
                    <Issues d={d} />
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/* --------------------------------------------------- detalhes legíveis da Pi */

/** Tempos de replay (agent ≥ 0.11.0) em lista, com o autoteste visível (antes ficava num tooltip). */
export function ReplayTimes({ p }: { p: DevicePayload | null | undefined }) {
  const c = p?.clips;
  if (!c) return <p className="text-sm text-zinc-500">Aparece com o agent ≥ 0.11.0.</p>;
  const enc = ENCODER_LABEL[c.encoder] ?? c.encoder;
  const t = p?.encoder_test?.results;
  const ms = (m: string) => (t?.[m]?.ok && t[m].ms ? `${(t[m].ms! / 1000).toFixed(1)} s` : "falhou");
  const slow = (c.max_total_s ?? 0) > 40;
  const rows: [React.ReactNode, React.ReactNode][] = [];
  if (c.n_1h) {
    rows.push(["Replays (1 h)", c.n_1h]);
    rows.push(["Média aperto → pronto", `${c.avg_total_s} s`]);
    rows.push(["Geração / fila", `${c.avg_encode_s} s / ${c.avg_wait_s} s`]);
    rows.push(["Pior", <span className={slow ? "text-amber-300" : ""}>{c.max_total_s} s</span>]);
  } else {
    rows.push(["Replays (1 h)", "nenhum"]);
    if (c.last) rows.push(["Último", `${c.last.total_s} s`]);
  }
  rows.push(["Gerando no", enc]);
  if (t) {
    rows.push([
      "Autoteste",
      <span>
        processador {ms("sw")} · chip {ms("hw")}
        {t.hw2 ? ` · chip dec+enc ${ms("hw2")}` : ""}
        {p?.encoder_test?.source && <span className="block text-xs text-zinc-500">vídeo {p.encoder_test.source}</span>}
      </span>,
    ]);
  }
  return <DefList rows={rows} />;
}

/** RAM (agent ≥ 0.11.3), em lista. Âmbar com a mesma regra do painel atual. */
export function MemoryInfo({ p }: { p: DevicePayload | null | undefined }) {
  const m = p?.mem;
  if (!m || m.avail_mb == null) return <p className="text-sm text-zinc-500">Aparece com o agent ≥ 0.11.3.</p>;
  const tight =
    (m.avail_min_1h_mb != null && m.avail_min_1h_mb < 150) ||
    (m.svc_limit_mb != null && m.svc_max_1h_mb != null && m.svc_max_1h_mb >= m.svc_limit_mb * 0.8);
  return (
    <div className="flex flex-col gap-2">
      {tight && <p className="text-xs font-semibold text-amber-300">Pouca folga de memória.</p>}
      <DefList
        rows={[
          ["Livre agora", `${m.avail_mb} MB de ${m.total_mb} MB`],
          ["Mínimo na última hora", <span className={tight ? "text-amber-300" : ""}>{m.avail_min_1h_mb ?? "?"} MB</span>],
          ...(m.enc_avail_min_mb != null ? ([["Mínimo gerando replay", `${m.enc_avail_min_mb} MB`]] as [string, string][]) : []),
          [
            "Serviço (agent + ffmpeg + buffer)",
            `${m.svc_mb ?? "?"}${m.svc_limit_mb ? ` / ${m.svc_limit_mb}` : ""} MB · pico ${m.svc_peak_mb ?? m.svc_max_1h_mb ?? "?"} MB`,
          ],
          ["Buffer (/dev/shm)", `${m.shm_mb ?? "?"} MB · máx. 1 h ${m.shm_max_1h_mb ?? "?"} MB`],
          ["Swap", `${m.swap_used_mb ?? 0} MB`],
        ]}
      />
    </div>
  );
}

/* ---------------------------------------------------------- novo dispositivo */

/** Cria a Pi e mostra o token uma vez (o D1 só guarda o hash). Sem `venueId`, escolhe a arena aqui. */
export function NewDeviceModal({ venueId, onClose }: { venueId?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [venue, setVenue] = useState(venueId ?? "");
  const [copied, setCopied] = useState(false);
  const venues = useQuery({
    queryKey: ["venues"],
    queryFn: () => get<{ venues: VenueRow[] }>("/venues"),
    enabled: !venueId,
  });
  const create = useMutation({
    mutationFn: () => adminFetch<{ id: string; token: string }>("/devices", "POST", { venue_id: venue, name }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const envLine = create.data ? `EDGE_TOKEN=${create.data.token}` : "";

  return (
    <Modal
      open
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
            <Button variant="primary" loading={create.isPending} disabled={!name.trim() || !venue} onClick={() => create.mutate()}>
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
            Esse token não aparece de novo. Cole no <code className="font-mono">/etc/replay/edge.env</code> da Pi (ou{" "}
            <code className="font-mono">edge/.env</code> no PC).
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
          <p className="text-xs text-zinc-500">
            Na instalação pelo wizard (passo 6), o token é gravado na Pi sozinho — este caminho é pra instalação manual.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {!venueId && (
            <Field label="Arena">
              <select className={inputCls} value={venue} onChange={(e) => setVenue(e.target.value)} autoFocus>
                <option value="">Escolha a arena…</option>
                {venues.data?.venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Nome" hint="Ex.: Pi quadra 1-3, Pi entrada">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} autoFocus={Boolean(venueId)} />
          </Field>
          <ErrorNote>{create.error && errorText(create.error)}</ErrorNote>
        </div>
      )}
    </Modal>
  );
}
