import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { adminFetch, ago, errorText, type CommandType, type DeviceCommand, type DeviceRow } from "./api";
import { Badge, Button, ErrorNote, inputCls, Modal } from "../shared/ui";
import { CamerasManager } from "./cameras";

/** Qualidade do sinal pelo dBm (o % do nmcli varia por driver). */
export function signalLabel(dbm: number | null | undefined): { text: string; tone: string } | null {
  if (typeof dbm !== "number") return null;
  if (dbm >= -60) return { text: "ótimo", tone: "text-ready" };
  if (dbm >= -70) return { text: "bom", tone: "text-ready" };
  if (dbm >= -79) return { text: "fraco", tone: "text-amber-300" };
  return { text: "ruim", tone: "text-red-300" };
}

/** "internet por cabo (eth1)" / "Wi‑Fi “Arena” −62 dBm (bom)" / "rede reserva". */
export function uplinkText(p: DeviceRow["last_payload"]): string | null {
  if (!p?.uplink) return null;
  if (/^wl/.test(p.uplink)) {
    if (p.wifi?.reserve) return `rede reserva “${p.wifi.ssid ?? "loop"}”`;
    const s = signalLabel(p.wifi?.dbm);
    return `Wi‑Fi “${p.wifi?.ssid ?? "?"}”${p.wifi?.dbm != null ? ` ${p.wifi.dbm} dBm` : ""}${s ? ` (${s.text})` : ""}`;
  }
  if (p.uplink === "tailscale0") return "Tailscale";
  return `cabo (${p.uplink})`;
}

/**
 * Manutenção remota: a Pi recebe o comando na resposta do próximo heartbeat (≤ 1 min),
 * executa e devolve saída/arquivos. Funciona com a Pi atrás de qualquer roteador.
 */
export const ACTIONS: { type: CommandType; label: string; hint: string; confirm?: string; danger?: boolean }[] = [
  { type: "diag", label: "Diagnóstico", hint: "Rede, Wi‑Fi, cabo, Tailscale, energia, log do agent" },
  { type: "snapshot", label: "Foto das câmeras", hint: "Um quadro de cada câmera (confere enquadramento)" },
  {
    type: "bench_clip",
    label: "Testar desempenho",
    hint: "Gera um replay real de várias formas (processador × chip de vídeo) e compara tempo e qualidade (~3–4 min)",
    confirm: "Rodar o teste de desempenho? Leva ~3–4 min; um replay apertado nesse tempo espera o teste terminar.",
  },
  { type: "update_agent", label: "Atualizar agent", hint: "Instala o agent da nuvem; volta sozinho se não subir" },
  {
    type: "esp_flash",
    label: "Atualizar firmware do ESP",
    hint: "Grava no ESP o firmware que veio no deploy (sem notebook)",
    confirm:
      "Gravar o firmware novo no ESP do botão? Leva ~1 min (na 1ª vez a Pi instala o esptool: +1–2 min). Nesse tempo o botão não funciona; as câmeras seguem gravando. Se a gravação falhar, o ESP continua com o firmware atual.",
  },
  { type: "restart_agent", label: "Reiniciar agent", hint: "Reinicia só o serviço de replay" },
  {
    type: "update_tools",
    label: "Atualizar scripts",
    hint: "Vigia de rede, helper e trava (um lado por vez); volta sozinho se der errado",
    confirm: "Atualizar os scripts de sistema da Pi? Troca um lado por vez (trava ou vigia/helper); se o novo falhar ou a Pi ficar sem internet, volta o anterior em ~20 min. Se a resposta disser “fica pra depois”, rode de novo em ~30 min.",
  },
  {
    type: "net_reset_eth",
    label: "Cabo → 192.168.10.1",
    hint: "Volta o cabo pra rede das câmeras (Modo A)",
    confirm: "Voltar o cabo da Pi para 192.168.10.1? Use no Modo A (switch PoE com as suas câmeras).",
  },
  {
    type: "net_restart",
    label: "Reiniciar rede",
    hint: "Reconecta Wi‑Fi/internet (~15 s); câmeras não são afetadas",
    confirm: "Reconectar o Wi‑Fi e a internet da Pi? Ela fica ~15 s sem conexão (as câmeras continuam gravando).",
  },
  {
    type: "reboot",
    label: "Reiniciar Pi",
    hint: "Volta em ~1–2 min",
    confirm: "Reiniciar a Pi? Os replays param por 1–2 minutos.",
    danger: true,
  },
];

export const LABEL: Record<CommandType, string> = {
  diag: "Diagnóstico",
  snapshot: "Foto das câmeras",
  restart_agent: "Reiniciar agent",
  reboot: "Reiniciar Pi",
  update_agent: "Atualizar agent",
  net_reset_eth: "Cabo → 192.168.10.1",
  net_restart: "Reiniciar rede",
  get_cameras: "Ler câmeras",
  set_cameras: "Gravar câmeras",
  wifi_save: "Salvar Wi‑Fi",
  update_tools: "Atualizar scripts",
  scan_cameras: "Procurar câmeras",
  test_camera: "Testar câmera",
  rf_learn: "Cadastrar botão",
  trigger_clip: "Disparar replay",
  camera_config: "Configurar câmera",
  bench_clip: "Testar desempenho",
  wifi_list: "Ler redes Wi‑Fi",
  wifi_edit: "Editar rede Wi‑Fi",
  tailscale_subnet: "Acesso às câmeras (Tailscale)",
  live: "Live no YouTube",
  esp_flash: "Atualizar firmware do ESP",
};

export const STATUS: Record<DeviceCommand["status"], { text: string; tone: "zinc" | "amber" | "ready" | "red" | "blue" }> = {
  pending: { text: "na fila (≤ 1 min)", tone: "amber" },
  sent: { text: "executando", tone: "blue" },
  done: { text: "ok", tone: "ready" },
  failed: { text: "falhou", tone: "red" },
  expired: { text: "expirou", tone: "zinc" },
};

export function NetInfo({ device }: { device: DeviceRow }) {
  const p = device.last_payload;
  if (!p?.net) {
    return <p className="text-sm text-zinc-500">IPs da Pi aparecem com o agent ≥ 0.6.1 (use “Atualizar agent”).</p>;
  }
  const up = uplinkText(p);
  const sig = signalLabel(p.wifi?.dbm);
  return (
    <div className="flex flex-col gap-2">
      {up && (
        <p className="text-sm text-zinc-200">
          Internet por <strong>{up}</strong>
          {p.wifi?.reserve && <span className="ml-2 text-xs text-amber-300">poupa dados: só sobem replays recentes</span>}
        </p>
      )}
      {p.wifi && !/^wl/.test(p.uplink ?? "") && (
        <p className="text-xs text-zinc-500">
          Wi‑Fi de reserva: “{p.wifi.ssid ?? "?"}”{p.wifi.dbm != null ? ` ${p.wifi.dbm} dBm` : ""}
          {sig ? ` (${sig.text})` : ""}
        </p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-xs">
        {Object.entries(p.net).map(([iface, addrs]) => (
          <div key={iface} className="contents">
            <dt className="text-zinc-500">{iface}</dt>
            <dd className="text-zinc-200">{addrs.join(", ")}</dd>
          </div>
        ))}
      </dl>
      {p.net_clash && (
        <p className="flex items-start gap-1.5 text-xs text-amber-300">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          Cabo na mesma faixa do Wi‑Fi ({p.net_clash}): SSH pela rede local falha. A Pi corrige sozinha em 15 min se o
          cabo estiver num switch isolado, ou use “Cabo → 192.168.10.1”.
        </p>
      )}
    </div>
  );
}

/** Teste de desempenho devolve JSON; o painel mostra o resumo em texto (o JSON completo fica no comando). */
function outputText(cmd: DeviceCommand): string | null {
  if (cmd.type !== "bench_clip" || !cmd.output) return cmd.output;
  try {
    const o = JSON.parse(cmd.output) as { summary?: string };
    return o.summary ?? cmd.output;
  } catch {
    return cmd.output;
  }
}

export function CommandOutput({ device, cmd }: { device: DeviceRow; cmd: DeviceCommand }) {
  const base = `/admin/devices/${device.id}/commands/${cmd.id}/files`;
  const text = outputText(cmd);
  const videos = cmd.files.filter((f) => f.type.startsWith("video/"));
  return (
    <div className="mt-2 flex flex-col gap-2">
      {cmd.files.some((f) => f.type.startsWith("image/")) && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {cmd.files
            .filter((f) => f.type.startsWith("image/"))
            .map((f) => (
              <a key={f.name} href={`${base}/${encodeURIComponent(f.name)}`} target="_blank" rel="noreferrer">
                <img src={`${base}/${encodeURIComponent(f.name)}`} alt={f.name} className="w-full rounded-lg border border-line" />
                <span className="font-mono text-[11px] text-zinc-500">{f.name}</span>
              </a>
            ))}
        </div>
      )}
      {videos.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {videos.map((f) => (
            <figure key={f.name} className="flex flex-col gap-1">
              <video src={`${base}/${encodeURIComponent(f.name)}`} controls muted playsInline preload="metadata" className="w-full rounded-lg border border-line" />
              <figcaption className="font-mono text-[11px] text-zinc-500">{f.name}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {cmd.files
        .filter((f) => !f.type.startsWith("image/") && !f.type.startsWith("video/"))
        .map((f) => (
          <a
            key={f.name}
            href={`${base}/${encodeURIComponent(f.name)}`}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-xs text-sky-300 hover:underline"
          >
            {f.name} ({Math.ceil(f.size / 1024)} KB) — abrir completo
          </a>
        ))}
      {text && (
        <pre className="max-h-64 overflow-auto rounded-lg bg-black/40 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zinc-300">
          {text}
        </pre>
      )}
    </div>
  );
}

export function CamerasEditor({ device, onSent }: { device: DeviceRow; onSent: () => void }) {
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const send = useMutation({
    mutationFn: (config: unknown) =>
      adminFetch(`/devices/${device.id}/commands`, "POST", { type: "set_cameras", args: { config } }),
    onSuccess: () => {
      setErr("");
      onSent();
    },
    onError: (e) => setErr(errorText(e)),
  });
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-zinc-500">
        Cole o JSON de “Ler câmeras” e edite (rotação, IP, COURT_KEY, mapa RF). Senha pode ficar como <code>***</code>: a Pi
        usa a que já tem. O anterior fica salvo na Pi.
      </p>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={8}
        spellCheck={false}
        placeholder='{"cameras":[{"court_key":"quadra-1","rtsp":"rtsp://admin:***@192.168.10.10:554/Streaming/Channels/102","rotation":0}],"buttons":[]}'
        className="w-full rounded-lg border border-line bg-black/40 p-2 font-mono text-[11px] text-zinc-200"
      />
      {err && <ErrorNote>{err}</ErrorNote>}
      <div>
        <Button
          size="sm"
          loading={send.isPending}
          onClick={() => {
            let cfg: unknown;
            try {
              cfg = JSON.parse(text);
            } catch {
              setErr("JSON inválido");
              return;
            }
            if (confirm("Gravar este cameras.json na Pi? O agent reinicia.")) send.mutate(cfg);
          }}
        >
          Gravar câmeras na Pi
        </Button>
      </div>
    </div>
  );
}

export function WifiSaveForm({ device, onSent, submitLabel = "Salvar na Pi" }: { device: DeviceRow; onSent: () => void; submitLabel?: string }) {
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"arena" | "reserva">("arena");
  const save = useMutation({
    mutationFn: () => adminFetch(`/devices/${device.id}/commands`, "POST", { type: "wifi_save", args: { ssid, password, role } }),
    onSuccess: () => {
      setPassword("");
      onSent();
    },
  });
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="text-xs text-zinc-500">
        A Pi <strong>salva sem trocar</strong> de rede. Uso típico: a arena vai mudar a senha do Wi‑Fi → cadastre a nova antes; quando
        mudar, a Pi entra sozinha. A senha some do servidor assim que a Pi recebe.
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <input className={inputCls} placeholder="Nome da rede (SSID)" value={ssid} onChange={(e) => setSsid(e.target.value)} />
        <input
          className={inputCls}
          type="password"
          autoComplete="off"
          placeholder="Senha (vazio = aberta)"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <select className={inputCls} value={role} onChange={(e) => setRole(e.target.value as "arena" | "reserva")}>
          <option value="arena">Rede do local</option>
          <option value="reserva">Reserva (hotspot/4G)</option>
        </select>
      </div>
      {save.error && <ErrorNote>{errorText(save.error)}</ErrorNote>}
      <div>
        <Button size="sm" type="submit" loading={save.isPending} disabled={!ssid.trim()}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function RemoteModal({ device, onClose }: { device: DeviceRow | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [showCams, setShowCams] = useState(false);
  const key = ["admin", "device-commands", device?.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => adminFetch<{ commands: DeviceCommand[]; agent_latest: string }>(`/devices/${device!.id}/commands`),
    enabled: Boolean(device),
    // enquanto tem comando em andamento, atualiza sozinho
    refetchInterval: (query) =>
      query.state.data?.commands.some((c) => c.status === "pending" || c.status === "sent") ? 4000 : false,
  });
  const run = useMutation({
    mutationFn: (type: CommandType) => adminFetch(`/devices/${device!.id}/commands`, "POST", { type }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  const cancel = useMutation({
    mutationFn: (cid: string) => adminFetch(`/devices/${device!.id}/commands/${cid}/cancel`, "POST"),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
  if (!device) return null;
  const outdated = device.agent_version && q.data?.agent_latest && device.agent_version !== q.data.agent_latest;

  return (
    <Modal open={Boolean(device)} onClose={onClose} title={`Remoto · ${device.name}`} wide>
      <div className="flex max-h-[70svh] flex-col gap-5 overflow-y-auto">
        <p className="text-xs text-zinc-500">
          A Pi pega o comando no próximo contato com a nuvem (até 1 min) — funciona atrás de qualquer roteador, sem
          SSH. {device.online ? "" : "Ela está offline agora: o comando espera até 24 h."}
          {outdated && (
            <span className="ml-1 text-amber-300">
              Agent {device.agent_version} → disponível {q.data!.agent_latest}.
            </span>
          )}
        </p>

        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wider text-zinc-500 uppercase">Rede da Pi</h3>
          <NetInfo device={device} />
        </section>

        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wider text-zinc-500 uppercase">Ações</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {ACTIONS.map((a) => (
              <button
                key={a.type}
                type="button"
                disabled={run.isPending}
                onClick={() => {
                  if (a.confirm && !confirm(a.confirm)) return;
                  run.mutate(a.type);
                }}
                className={`rounded-xl border px-3 py-2 text-left transition hover:bg-white/5 disabled:opacity-50 ${a.danger ? "border-red-500/30" : "border-line"}`}
              >
                <span className={`block text-sm font-semibold ${a.danger ? "text-red-300" : "text-zinc-100"}`}>
                  {a.label}
                  {a.type === "update_agent" && outdated ? " ●" : ""}
                </span>
                <span className="block text-xs text-zinc-500">{a.hint}</span>
              </button>
            ))}
          </div>
          {run.error && <ErrorNote>{errorText(run.error)}</ErrorNote>}
        </section>

        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wider text-zinc-500 uppercase">Salvar rede Wi‑Fi</h3>
          <WifiSaveForm device={device} onSent={() => qc.invalidateQueries({ queryKey: key })} />
        </section>

        <section>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Câmeras</h3>
            <Button size="sm" variant="ghost" onClick={() => setShowCams((v) => !v)}>
              {showCams ? "Fechar JSON" : "Avançado (JSON)"}
            </Button>
          </div>
          <CamerasManager device={device} commands={q.data?.commands ?? []} onSent={() => qc.invalidateQueries({ queryKey: key })} />
          {showCams && (
            <div className="mt-3">
              <CamerasEditor device={device} onSent={() => qc.invalidateQueries({ queryKey: key })} />
            </div>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wider text-zinc-500 uppercase">Histórico</h3>
          {q.isPending ? (
            <p className="text-sm text-zinc-500">Carregando…</p>
          ) : q.error ? (
            <ErrorNote>{errorText(q.error)}</ErrorNote>
          ) : q.data.commands.length ? (
            <ul className="flex flex-col gap-3">
              {q.data.commands.map((c) => (
                <li key={c.id} className="rounded-xl border border-line p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-zinc-100">{LABEL[c.type] ?? c.type}</span>
                    <span className="flex items-center gap-2 text-xs text-zinc-500">
                      <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].text}</Badge>
                      {ago(c.created_at)}
                      {c.created_by ? ` · ${c.created_by}` : ""}
                      {c.status === "pending" && (
                        <button type="button" className="text-red-300 hover:underline" onClick={() => cancel.mutate(c.id)}>
                          cancelar
                        </button>
                      )}
                    </span>
                  </div>
                  {(c.output || c.files.length > 0) && <CommandOutput device={device} cmd={c} />}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-zinc-500">Nenhum comando ainda.</p>
          )}
        </section>
      </div>
    </Modal>
  );
}
