import { useMutation, useQuery } from "@tanstack/react-query";
import { Eye, EyeOff, Radio, Square } from "lucide-react";
import { useState } from "react";
import { adminFetch, ago, errorText, type DeviceCommand, type DeviceRow, type VenueDetail } from "../admin/api";
import { Button, ErrorNote, inputCls } from "../shared/ui";
import { Callout, Panel, Spinner, useConfirm } from "./ui";

const running = (c?: DeviceCommand) => c?.status === "pending" || c?.status === "sent";
const DURATIONS = [60, 120, 180, 240, 480];
const ERR: Record<string, string> = {
  invalid_stream_key: "Chave inválida: copie a “Chave da transmissão” do YouTube Studio.",
  invalid_watch_url: "O link pra assistir tem de ser do YouTube (youtube.com ou youtu.be).",
  court_required: "Escolha a quadra.",
  court_not_found: "Essa quadra não é desta arena.",
};

/**
 * Live no YouTube pela Pi (comando `live`): a Pi repassa o vídeo da câmera da quadra pro YouTube, sem
 * recodificar. A chave da transmissão sai do banco assim que a Pi recebe. Desliga sozinha no tempo máximo.
 */
export function LiveControl({ device, commands, onSent }: { device: DeviceRow; commands: DeviceCommand[]; onSent: () => void }) {
  const { confirm } = useConfirm();
  const venue = useQuery({ queryKey: ["venue", device.venue_id], queryFn: () => adminFetch<VenueDetail>(`/venues/${device.venue_id}`) });
  const p = device.last_payload;
  const piCourts: string[] = Array.isArray(p?.courts) ? p.courts : [];
  const courts = (venue.data?.courts ?? []).filter((c) => piCourts.includes(c.public_key));
  const courtName = (k: string) => venue.data?.courts.find((c) => c.public_key === k)?.name ?? k;
  const oldAgent = p != null && !("live" in p);
  // a Pi já confirmou o último comando, mas o status dela (heartbeat) ainda é de antes: mostra o que foi pedido
  const lastLive = commands.find((c) => c.type === "live");
  const lastOut = (() => {
    try {
      return lastLive?.status === "done" ? (JSON.parse(lastLive.output ?? "") as { ok?: boolean; stopped?: boolean; link?: boolean }) : null;
    } catch {
      return null;
    }
  })();
  const newer = Boolean(lastLive?.done_at && device.last_seen_at && lastLive.done_at >= device.last_seen_at);
  const stoppedNow = newer && Boolean(lastOut?.stopped);
  const startingNow = newer && Boolean(lastOut?.ok && !lastOut.stopped && !lastOut.link) && !p?.live;
  const live = stoppedNow ? null : (p?.live ?? null);

  const [court, setCourt] = useState("");
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [watch, setWatch] = useState("");
  const [minutes, setMinutes] = useState(180);
  const [linkEdit, setLinkEdit] = useState<string | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: (args: Record<string, unknown>) => adminFetch<{ id: string }>(`/devices/${device.id}/commands`, "POST", { type: "live", args }),
    onSuccess: (r) => {
      setSentId(r.id);
      setKey("");
      onSent();
    },
  });
  const last = (sentId ? commands.find((c) => c.id === sentId) : undefined) ?? commands.find((c) => c.type === "live");
  let result: { ok?: boolean; reason?: string } | null = null;
  try {
    result = last?.status === "done" || last?.status === "failed" ? JSON.parse(last.output ?? "") : null;
  } catch {
    result = null;
  }
  const selected = court || courts[0]?.public_key || "";
  const err = send.error ? (ERR[(send.error as { code?: string }).code ?? ""] ?? errorText(send.error)) : null;

  return (
    <Panel>
      <div className="flex flex-col gap-4">
        {oldAgent && <Callout tone="info">Precisa do agent 0.15.0 (Manutenção › Atualizar agent).</Callout>}

        {startingNow ? (
          <p className="flex items-center gap-2 text-sm text-sky-300">
            <Spinner className="size-3.5" /> A Pi começou a transmitir; o status aparece em alguns segundos.
          </p>
        ) : live ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <span
                className={`font-mono inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs font-medium tracking-wider ${
                  live.on ? "bg-rec text-white" : "bg-amber-500/15 text-amber-300"
                }`}
              >
                <span className={`size-2 rounded-full ${live.on ? "animate-pulse-dot bg-white" : "bg-amber-300"}`} />
                {live.on ? "AO VIVO" : "RECONECTANDO"}
              </span>
              <span className="text-sm text-zinc-200">
                <strong>{courtName(live.court_key)}</strong> · desde {ago(live.since.replace("T", " ").slice(0, 19))} · desliga sozinha às{" "}
                {new Date(live.until).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" })}
              </span>
            </div>
            {live.error && <ErrorNote>Última falha: {live.error}</ErrorNote>}
            {live.restarts > 0 && <p className="text-xs text-zinc-500">Reconectou {live.restarts} vez(es).</p>}
            {/* o link do YouTube só existe depois que a live começa: cola aqui, sem reiniciar a transmissão */}
            <form
              className="flex flex-col gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                send.mutate({ action: "link", watch_url: (linkEdit ?? live.watch_url ?? "").trim() });
                setLinkEdit(null);
              }}
            >
              <span className="text-xs font-semibold text-zinc-400">Link pra assistir (aparece como “Ao vivo” na página da quadra)</span>
              <div className="flex flex-wrap gap-2">
                <input
                  className={`${inputCls} min-w-0 flex-1`}
                  value={linkEdit ?? live.watch_url ?? ""}
                  onChange={(e) => setLinkEdit(e.target.value)}
                  placeholder="YouTube Studio › Compartilhar › Copiar link"
                />
                <Button type="submit" disabled={linkEdit === null || running(last) || send.isPending}>
                  Salvar link
                </Button>
              </div>
              {live.watch_url && (
                <a href={live.watch_url} target="_blank" rel="noreferrer" className="text-sm font-semibold text-sky-300 hover:underline">
                  Abrir a live no YouTube
                </a>
              )}
            </form>
            <div>
              <Button
                variant="danger"
                disabled={running(last) || send.isPending}
                onClick={async () => {
                  const ok = await confirm({ title: "Encerrar a live?", body: "A transmissão para na hora; os replays seguem normais.", confirmLabel: "Encerrar", danger: true });
                  if (ok) send.mutate({ action: "stop" });
                }}
              >
                <Square className="size-4" /> Encerrar live
              </Button>
            </div>
          </div>
        ) : courts.length === 0 ? (
          <p className="text-sm text-zinc-500">{venue.isPending ? "Carregando quadras…" : "Nenhuma câmera nesta Pi ainda."}</p>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              send.mutate({ action: "start", court_key: selected, key: key.trim(), watch_url: watch.trim(), max_minutes: minutes });
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-400">
                Quadra
                <select className={inputCls} value={selected} onChange={(e) => setCourt(e.target.value)}>
                  {courts.map((c) => (
                    <option key={c.public_key} value={c.public_key}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-400">
                Desliga sozinha depois de
                <select className={inputCls} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
                  {DURATIONS.map((m) => (
                    <option key={m} value={m}>
                      {m / 60} h
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-400">
              Chave da transmissão (YouTube Studio › Transmitir ao vivo › Configurações do stream)
              <span className="relative">
                <input
                  className={`${inputCls} pr-10 font-mono`}
                  type={showKey ? "text" : "password"}
                  autoComplete="off"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder="xxxx-xxxx-xxxx-xxxx-xxxx"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  aria-label={showKey ? "Esconder chave" : "Mostrar chave"}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-zinc-400 hover:text-white"
                >
                  {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </span>
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-400">
              Link pra assistir (opcional; se ainda não tem, cole depois que a live começar — ou use o fixo do canal: youtube.com/@seucanal/live)
              <input className={inputCls} value={watch} onChange={(e) => setWatch(e.target.value)} placeholder="https://youtube.com/live/…" />
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant="primary" loading={send.isPending} disabled={!key.trim() || running(last)}>
                <Radio className="size-4" /> Iniciar live
              </Button>
              <p className="text-xs text-zinc-500">
                Sem recodificar: a Pi aguenta e os replays seguem normais. Usa ~2–4 Mbps da internet da arena enquanto estiver no ar.
              </p>
            </div>
          </form>
        )}

        {last && running(last) && (
          <p className="flex items-center gap-2 text-xs text-sky-300">
            <Spinner className="size-3" /> {last.status === "pending" ? "Na fila — a Pi pega em até 1 min…" : "Aplicando…"}
          </p>
        )}
        {result && !result.ok && <ErrorNote>{result.reason ?? "A Pi não conseguiu iniciar a live."}</ErrorNote>}
        {last?.status === "failed" && !result && <ErrorNote>{last.output ?? "falhou"}</ErrorNote>}
        {err && <ErrorNote>{err}</ErrorNote>}
        {!live && last?.status === "done" && result?.ok && <p className="text-xs text-zinc-500">Último comando {ago(last.done_at ?? last.created_at)}; o status aparece no próximo sinal da Pi.</p>}
      </div>
    </Panel>
  );
}
