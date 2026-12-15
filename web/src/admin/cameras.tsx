import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, Circle, Eye, EyeOff, Radio, Search, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { adminFetch, errorText, type CommandType, type DeviceCommand, type DeviceRow, type VenueDetail } from "./api";
import { Badge, Button, ErrorNote, inputCls } from "../shared/ui";
import { courtHref } from "../routes";

/**
 * Câmeras pelo painel, com a Pi em qualquer lugar: ler o cameras.json, procurar câmeras na porta delas,
 * testar usuário/senha (a Pi abre o vídeo e devolve uma foto), escolher a quadra e gravar.
 * A senha vai só no comando de teste (apagada do servidor quando a Pi recebe); o RTSP completo fica na Pi.
 */

type CamCfg = { court_key: string; rtsp: string; rotation?: number; mac?: string | null; [k: string]: unknown };
type Cfg = { cameras: CamCfg[]; buttons: { rf: string; court_key: string }[] };
type ScanDevice = {
  ip: string;
  mac: string | null;
  vendor: string;
  label: string;
  brand: string;
  likely_camera: boolean;
  in_subnet: boolean;
  ports: number[];
  configured_as: string | null;
  activated?: boolean | null;
};
type CfgResult = { ok: boolean; reason?: string; steps?: string[]; ip?: string; rtsp_path?: string | null };

/** Marca configurável pelo painel (ISAPI / CGI). */
function cfgBrand(text: string): "hikvision" | "intelbras" | null {
  const t = text.toLowerCase();
  if (/hik|hilook|ezviz/.test(t)) return "hikvision";
  if (/intelbras|dahua|imou/.test(t)) return "intelbras";
  return null;
}
const brandOfRtsp = (rtsp: string) =>
  /\/Streaming\/Channels\//i.test(rtsp) ? "hikvision" : /\/cam\/realmonitor/i.test(rtsp) ? "intelbras" : null;
const strongPassword = (p: string) =>
  p.length >= 8 && p.length <= 16 && [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length >= 2;
type ScanResult = { ok: boolean; reason?: string; networks?: { iface: string; cidr: string }[]; devices?: ScanDevice[]; errors?: string[] };
type StreamInfo = {
  codec: string;
  profile?: string;
  width: number;
  height: number;
  fps: number;
  gop_s: number | null;
  kbps: number | null;
  window_s?: number;
};
type TestResult = { ok: boolean; ip: string; path?: string; rtsp?: string; reason?: string; tried?: string[]; stream?: StreamInfo | null };
type LearnResult = { ok: boolean; rf?: string; court_key?: string | null; reason?: string };
type ClipResult = { ok: boolean; clip_id?: string; court_key?: string; enviado?: boolean; reason?: string };

const BRANDS = [
  { v: "auto", t: "Não sei (tenta as comuns)" },
  { v: "hikvision", t: "Hikvision / HiLook" },
  { v: "intelbras", t: "Intelbras" },
  { v: "dahua", t: "Dahua" },
  { v: "generic", t: "Outra" },
];

function parse<T>(s: string | null | undefined): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

const hostOf = (rtsp: string) => (rtsp.match(/^rtsps?:\/\/(?:[^@/]*@)?([^:/?#]+)/i) || [])[1] ?? "";

function brandFromScan(b: string): string {
  const t = b.toLowerCase();
  if (t.includes("hik") || t.includes("hilook") || t.includes("ezviz")) return "hikvision";
  if (t.includes("intelbras")) return "intelbras";
  if (t.includes("dahua") || t.includes("imou")) return "dahua";
  return "auto";
}

/** Faixa boa pra Pi 3 + replay vertical 540×960 (docs/setup.md › Configuração das câmeras). */
function streamIssues(s: StreamInfo): string[] {
  const out: string[] = [];
  const codec = s.codec.toLowerCase();
  if (codec && codec !== "h264") out.push(`codec ${s.codec.toUpperCase()}: use H.264 (a Pi 3 sofre com H.265)`);
  if (s.height && s.height < 720) out.push("resolução baixa: o replay vertical fica borrado — use 1280×720");
  if (s.height > 1080) out.push("acima de 1080p: o clipe demora mais — use 1280×720");
  if (s.fps > 25) out.push("fps alto: o clipe demora mais — use 20");
  else if (s.fps && s.fps < 12) out.push("fps baixo: movimento travado — use 20");
  if (s.gop_s !== null && Math.abs(s.gop_s) > 4)
    out.push(`quadro-chave a cada ${Math.abs(s.gop_s)}${s.gop_s < 0 ? "+" : ""} s (Smart Codec/H.264+ ligado?) — use intervalo = 2× fps`);
  if (s.kbps && s.kbps > 4000) out.push("bitrate alto — 1,5 a 2 Mbps bastam em 720p");
  return out;
}

function StreamLine({ s }: { s: StreamInfo | null | undefined }) {
  if (!s) return null;
  const issues = streamIssues(s);
  const parts = [
    s.width && s.height ? `${s.width}×${s.height}` : null,
    s.fps ? `${s.fps} fps` : null,
    s.codec ? s.codec.toUpperCase().replace("H264", "H.264").replace("HEVC", "H.265") : null,
    s.gop_s !== null ? `quadro-chave ${s.gop_s < 0 ? `>${-s.gop_s}` : s.gop_s} s` : null,
    s.kbps ? `${(s.kbps / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} Mbps` : null,
  ].filter(Boolean);
  return (
    <span className="mt-1 block text-[11px]">
      <span className="font-mono text-zinc-400">{parts.join(" · ")}</span>
      {issues.length === 0 ? (
        <span className="ml-2 text-ready">ok pra Pi</span>
      ) : (
        issues.map((t) => (
          <span key={t} className="mt-0.5 block text-amber-300">
            ⚠ {t}
          </span>
        ))
      )}
    </span>
  );
}

function StatusLine({ cmd, waiting }: { cmd: DeviceCommand | undefined; waiting: string }) {
  if (!cmd) return null;
  if (cmd.status === "pending") return <p className="text-xs text-amber-300">Na fila — a Pi pega em até 1 min…</p>;
  if (cmd.status === "sent") return <p className="text-xs text-sky-300">{waiting}</p>;
  if (cmd.status === "expired") return <p className="text-xs text-zinc-500">Expirou (a Pi não pegou o comando).</p>;
  return null;
}

export function CamerasManager({
  device,
  commands,
  onSent,
}: {
  device: DeviceRow;
  commands: DeviceCommand[];
  onSent: () => void;
}) {
  const qc = useQueryClient();
  const venue = useQuery({
    queryKey: ["venue", device.venue_id],
    queryFn: () => adminFetch<VenueDetail>(`/venues/${device.venue_id}`),
  });
  const courts = venue.data?.courts ?? [];
  const courtName = (key: string) => courts.find((c) => c.public_key === key)?.name ?? key;

  const [ids, setIds] = useState<{ read?: string; scan?: string; test?: string; save?: string; learn?: string; clip?: string; config?: string; video?: string }>({});
  const [learnCourt, setLearnCourt] = useState("");
  const [clipCourt, setClipCourt] = useState("");
  const [learnNote, setLearnNote] = useState("");
  const [cfgDev, setCfgDev] = useState<ScanDevice | null>(null);
  const [cfgForm, setCfgForm] = useState({ password: "", password2: "", new_ip: "", video: true, brand: "" });
  const [videoCourt, setVideoCourt] = useState("");
  const byId = (id?: string) => (id ? commands.find((c) => c.id === id) : undefined);
  const send = useMutation({
    mutationFn: async ({ type, args }: { type: CommandType; args?: unknown; slot: keyof typeof ids }) =>
      adminFetch<{ id: string }>(`/devices/${device.id}/commands`, "POST", { type, args }),
    onSuccess: (r, v) => {
      setIds((s) => ({ ...s, [v.slot]: r.id }));
      onSent();
    },
  });

  /* ---- config atual: a leitura pedida aqui ou, ao abrir, o último "Ler câmeras" concluído.
     Depois de gravar, espera a gravação terminar e só então relê (senão a leitura pode rodar antes). */
  const lastRead = commands.find((c) => c.type === "get_cameras" && c.status === "done");
  const readSource = ids.read ? byId(ids.read) : lastRead;
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [streams, setStreams] = useState<Record<string, StreamInfo>>({});
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (dirty || !readSource || readSource.status !== "done") return;
    const c = parse<Cfg & { streams?: Record<string, StreamInfo> }>(readSource.output);
    if (c && Array.isArray(c.cameras)) setCfg({ cameras: c.cameras, buttons: Array.isArray(c.buttons) ? c.buttons : [] });
    if (c) setStreams(c.streams ?? {});
  }, [readSource?.id, readSource?.status, dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- procurar */
  const scanCmd = byId(ids.scan) ?? commands.find((c) => c.type === "scan_cameras");
  const scan = scanCmd?.status === "done" || scanCmd?.status === "failed" ? parse<ScanResult>(scanCmd.output) : null;

  /* ---- adicionar */
  const [form, setForm] = useState({ ip: "", user: "admin", password: "", brand: "auto", path: "", mac: "" });
  const [showPass, setShowPass] = useState(false);
  const testCmd = byId(ids.test);
  const test = testCmd && (testCmd.status === "done" || testCmd.status === "failed") ? parse<TestResult>(testCmd.output) : null;
  const testImg = testCmd?.files.find((f) => f.type.startsWith("image/"));
  const [court, setCourt] = useState("");
  const [newCourt, setNewCourt] = useState("");
  const [rotation, setRotation] = useState(0);
  const [addErr, setAddErr] = useState("");

  const usedKeys = useMemo(() => new Set((cfg?.cameras ?? []).map((c) => c.court_key)), [cfg]);
  const freeCourts = courts.filter((c) => !usedKeys.has(c.public_key));

  const addCam = useMutation({
    mutationFn: async () => {
      if (!test?.ok || !test.rtsp) throw new Error("teste a câmera primeiro");
      if (!cfg) throw new Error("leia as câmeras da Pi primeiro");
      let key = court;
      if (key === "__new") {
        if (!newCourt.trim()) throw new Error("dê um nome pra quadra nova");
        const r = await adminFetch<{ id: string; public_key: string }>(`/venues/${device.venue_id}/courts`, "POST", {
          name: newCourt.trim(),
        });
        key = r.public_key;
        await qc.invalidateQueries({ queryKey: ["venue", device.venue_id] });
      }
      if (!key) throw new Error("escolha a quadra");
      if (usedKeys.has(key)) throw new Error("essa quadra já tem câmera — remova a antiga antes");
      const cam: CamCfg = { court_key: key, rtsp: test.rtsp, rotation };
      if (form.mac) cam.mac = form.mac;
      return cam;
    },
    onSuccess: (cam) => {
      setCfg((c) => (c ? { ...c, cameras: [...c.cameras.filter((x) => hostOf(x.rtsp) !== test?.ip), cam] } : c));
      setDirty(true);
      setAddErr("");
      setIds((s) => ({ ...s, test: undefined }));
      setForm((f) => ({ ...f, ip: "", password: "", path: "", mac: "" }));
      setCourt("");
      setNewCourt("");
      setRotation(0);
    },
    onError: (e) => setAddErr(errorText(e)),
  });

  function remove(key: string) {
    if (!cfg) return;
    if (cfg.cameras.length <= 1) {
      alert("A Pi precisa de pelo menos uma câmera. Adicione a nova antes de remover esta.");
      return;
    }
    const btns = cfg.buttons.filter((b) => b.court_key === key).length;
    if (!confirm(`Remover a câmera da quadra “${courtName(key)}”?${btns ? ` O botão RF dela (${btns}) também sai.` : ""} Só vale depois de “Gravar na Pi”.`)) return;
    setCfg({ cameras: cfg.cameras.filter((c) => c.court_key !== key), buttons: cfg.buttons.filter((b) => b.court_key !== key) });
    setDirty(true);
  }

  function setRot(key: string, r: number) {
    if (!cfg) return;
    setCfg({ ...cfg, cameras: cfg.cameras.map((c) => (c.court_key === key ? { ...c, rotation: r } : c)) });
    setDirty(true);
  }

  const saveCmd = byId(ids.save);
  const readCmd = byId(ids.read);

  /* ---- botão RF: escuta o próximo aperto e associa à quadra */
  const learnCmd = byId(ids.learn);
  const learnHandled = useRef<string | null>(null);
  useEffect(() => {
    if (!learnCmd || learnHandled.current === learnCmd.id || !cfg) return;
    if (learnCmd.status !== "done" && learnCmd.status !== "failed") return;
    learnHandled.current = learnCmd.id;
    const r = parse<LearnResult>(learnCmd.output);
    if (!r?.ok || !r.rf) {
      setLearnNote(r?.reason ?? learnCmd.output ?? "falhou");
      return;
    }
    const rf = r.rf;
    const prev = cfg.buttons.find((b) => b.rf === rf)?.court_key ?? r.court_key ?? null;
    if (prev === learnCourt) {
      setLearnNote(`Esse botão (${rf}) já é da quadra “${courtName(learnCourt)}”.`);
      return;
    }
    setCfg({ ...cfg, buttons: [...cfg.buttons.filter((b) => b.rf !== rf), { rf, court_key: learnCourt }] });
    setDirty(true);
    setLearnNote(
      `Botão ${rf} → “${courtName(learnCourt)}”${prev ? ` (era de “${courtName(prev)}”)` : ""}. Clique em Gravar na Pi.`,
    );
  }, [learnCmd?.id, learnCmd?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  function removeButton(rf: string) {
    if (!cfg) return;
    setCfg({ ...cfg, buttons: cfg.buttons.filter((b) => b.rf !== rf) });
    setDirty(true);
  }

  const clipCmd = byId(ids.clip);
  const clip = clipCmd && (clipCmd.status === "done" || clipCmd.status === "failed") ? parse<ClipResult>(clipCmd.output) : null;
  /* ---- configurar câmera (ativar / IP / vídeo) */
  const configCmd = byId(ids.config);
  const configRes = configCmd && (configCmd.status === "done" || configCmd.status === "failed") ? parse<CfgResult>(configCmd.output) : null;
  const configHandled = useRef<string | null>(null);
  useEffect(() => {
    if (!configCmd || !configRes?.ok || configHandled.current === configCmd.id || !cfgDev) return;
    configHandled.current = configCmd.id;
    // pronto pra testar: IP novo, marca, caminho do stream ajustado e a senha digitada
    setForm({
      ip: configRes.ip ?? cfgDev.ip,
      user: "admin",
      password: cfgForm.password,
      brand: cfgForm.brand || "auto",
      path: configRes.rtsp_path ?? "",
      mac: cfgDev.mac ?? "",
    });
    setIds((s) => ({ ...s, test: undefined }));
  }, [configCmd?.id, configCmd?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const usedIps = useMemo(() => {
    const set = new Set<string>();
    (scan?.devices ?? []).forEach((d) => set.add(d.ip));
    (cfg?.cameras ?? []).forEach((c) => set.add(hostOf(c.rtsp)));
    return set;
  }, [scan, cfg]);
  const nextFreeIp = () => {
    for (let i = 10; i < 100; i++) if (!usedIps.has(`192.168.10.${i}`)) return `192.168.10.${i}`;
    return "";
  };
  const dupIps = useMemo(() => {
    const n = new Map<string, number>();
    (scan?.devices ?? []).forEach((d) => n.set(d.ip, (n.get(d.ip) ?? 0) + 1));
    return new Set([...n].filter(([, v]) => v > 1).map(([k]) => k));
  }, [scan]);

  /** Marca da câmera: o que ela disse (SADP/ONVIF) ou, se ficou calada, a de outra câmera com o mesmo prefixo de MAC. */
  const brandOf = (d: ScanDevice): "hikvision" | "intelbras" | null => {
    const own = cfgBrand(`${d.brand} ${d.vendor} ${d.label}`);
    if (own || !d.mac) return own;
    const oui = d.mac.slice(0, 8).toLowerCase();
    const twin = (scan?.devices ?? []).find((o) => o !== d && o.mac?.slice(0, 8).toLowerCase() === oui && cfgBrand(`${o.brand} ${o.vendor} ${o.label}`));
    return twin ? cfgBrand(`${twin.brand} ${twin.vendor} ${twin.label}`) : null;
  };

  function openConfig(d: ScanDevice) {
    setCfgDev(d);
    setCfgForm({ password: "", password2: "", new_ip: d.in_subnet ? "" : nextFreeIp(), video: true, brand: brandOf(d) ?? "" });
    setIds((s) => ({ ...s, config: undefined }));
  }

  /* ---- ajustar vídeo de uma câmera já cadastrada (senha: a Pi já tem) */
  const videoCmd = byId(ids.video);
  const videoRes = videoCmd && (videoCmd.status === "done" || videoCmd.status === "failed") ? parse<CfgResult>(videoCmd.output) : null;
  const videoHandled = useRef<string | null>(null);
  useEffect(() => {
    if (!videoCmd || !videoRes?.ok || videoHandled.current === videoCmd.id || !cfg) return;
    videoHandled.current = videoCmd.id;
    const p = videoRes.rtsp_path;
    const cam = cfg.cameras.find((c) => c.court_key === videoCourt);
    if (!p || !cam) return;
    const next = cam.rtsp.replace(/^(rtsps?:\/\/[^/]+)\/.*$/i, `$1${p}`);
    if (next !== cam.rtsp) {
      setCfg({ ...cfg, cameras: cfg.cameras.map((c) => (c.court_key === videoCourt ? { ...c, rtsp: next } : c)) });
      setDirty(true);
    }
  }, [videoCmd?.id, videoCmd?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const venueKey = (venue.data?.venue as { public_key?: string } | undefined)?.public_key;
  const rereadFor = useRef<string | null>(null);
  useEffect(() => {
    if (!saveCmd || rereadFor.current === saveCmd.id) return;
    if (saveCmd.status === "done") {
      rereadFor.current = saveCmd.id;
      setLearnNote("");
      send.mutate({ type: "get_cameras", slot: "read" });
    } else if (saveCmd.status === "failed" || saveCmd.status === "expired") {
      rereadFor.current = saveCmd.id;
      setDirty(true); // não gravou: as alterações continuam aqui
    }
  }, [saveCmd?.id, saveCmd?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex flex-col gap-4">
      {/* ------------------------------------------------ lista */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-zinc-300">
            {cfg ? `${cfg.cameras.length} câmera(s) na Pi` : "Leia as câmeras da Pi pra editar."}
            {dirty && <span className="ml-2 text-amber-300">alterações não gravadas</span>}
          </p>
          <Button
            size="sm"
            variant="ghost"
            loading={send.isPending && send.variables?.slot === "read"}
            onClick={() => {
              setDirty(false);
              send.mutate({ type: "get_cameras", slot: "read" });
            }}
          >
            Ler da Pi
          </Button>
        </div>
        <StatusLine cmd={readCmd} waiting="Lendo…" />
        {cfg && (
          <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
            {cfg.cameras.map((c) => {
              const btns = cfg.buttons.filter((b) => b.court_key === c.court_key);
              return (
                <li key={c.court_key} className="flex flex-wrap items-center gap-3 px-3 py-2">
                  <Camera className="size-4 text-zinc-500" />
                  <span className="min-w-32 flex-1">
                    <span className="block text-sm font-semibold text-zinc-100">{courtName(c.court_key)}</span>
                    <span className="block font-mono text-[11px] text-zinc-500">
                      {hostOf(c.rtsp) || "sem RTSP"} · {c.court_key}
                    </span>
                    <StreamLine s={streams[c.court_key]} />
                    <span className="mt-1 flex flex-wrap items-center gap-1.5">
                      {btns.length === 0 && <span className="text-[11px] text-amber-300">sem botão RF</span>}
                      {btns.map((b) => (
                        <span key={b.rf} className="inline-flex items-center gap-1 rounded-md border border-line px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                          <Radio className="size-3 text-zinc-500" />
                          {b.rf}
                          <button type="button" aria-label={`Remover botão ${b.rf}`} className="text-zinc-500 hover:text-red-300" onClick={() => removeButton(b.rf)}>
                            <X className="size-3" />
                          </button>
                        </span>
                      ))}
                      <button
                        type="button"
                        className="text-[11px] text-sky-300 hover:underline disabled:opacity-50"
                        disabled={learnCmd?.status === "pending" || learnCmd?.status === "sent"}
                        onClick={() => {
                          setLearnCourt(c.court_key);
                          setLearnNote("");
                          send.mutate({ type: "rf_learn", slot: "learn" });
                        }}
                      >
                        + botão
                      </button>
                    </span>
                  </span>
                  {brandOfRtsp(c.rtsp) && (
                    <button
                      type="button"
                      className="text-xs text-sky-300 hover:underline disabled:opacity-50"
                      disabled={videoCmd?.status === "pending" || videoCmd?.status === "sent"}
                      title="A Pi ajusta a câmera pra 1280×720, 20 fps, H.264, quadro-chave 2 s (usa a senha que ela já tem)"
                      onClick={() => {
                        if (!confirm(`Ajustar o vídeo da câmera da “${courtName(c.court_key)}” pra faixa da Pi? A imagem dela pisca uns segundos.`)) return;
                        setVideoCourt(c.court_key);
                        send.mutate({
                          type: "camera_config",
                          args: { action: "video", ip: hostOf(c.rtsp), brand: brandOfRtsp(c.rtsp), password: "" },
                          slot: "video",
                        });
                      }}
                    >
                      Ajustar vídeo
                    </button>
                  )}
                  <button
                    type="button"
                    className="flex items-center gap-1 text-xs text-zinc-200 hover:underline disabled:opacity-50"
                    disabled={dirty || clipCmd?.status === "pending" || clipCmd?.status === "sent"}
                    title={dirty ? "Grave as alterações antes" : "A Pi grava os últimos segundos dessa câmera e envia"}
                    onClick={() => {
                      setClipCourt(c.court_key);
                      send.mutate({ type: "trigger_clip", args: { court_key: c.court_key }, slot: "clip" });
                    }}
                  >
                    <Circle className="size-3 fill-red-500 text-red-500" /> Disparar replay
                  </button>
                  <label className="flex items-center gap-1 text-xs text-zinc-500">
                    girar
                    <select
                      className={`${inputCls} w-20 py-1`}
                      value={Number(c.rotation ?? 0)}
                      onChange={(e) => setRot(c.court_key, Number(e.target.value))}
                    >
                      {[0, 90, 180, 270].map((r) => (
                        <option key={r} value={r}>
                          {r}°
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="flex items-center gap-1 text-xs text-red-300 hover:underline"
                    onClick={() => remove(c.court_key)}
                  >
                    <Trash2 className="size-3.5" /> Remover
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {dirty && cfg && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={send.isPending && send.variables?.slot === "save"}
              onClick={() => {
                if (!confirm("Gravar as câmeras na Pi? O agent reinicia (~30 s sem replay).")) return;
                send.mutate(
                  { type: "set_cameras", args: { config: cfg }, slot: "save" },
                  {
                    onSuccess: () => {
                      setIds((s) => ({ ...s, read: "__aguardando_gravar" }));
                      setDirty(false);
                    },
                  },
                );
              }}
            >
              Gravar na Pi
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDirty(false);
                setIds((s) => ({ ...s, read: undefined }));
                const c = parse<Cfg>(lastRead?.output);
                setCfg(c ? { cameras: c.cameras, buttons: c.buttons ?? [] } : null);
              }}
            >
              Descartar
            </Button>
          </div>
        )}
        {learnCmd?.status === "pending" && (
          <p className="text-xs text-amber-300">Preparando pra escutar o botão da “{courtName(learnCourt)}” (até 1 min)…</p>
        )}
        {learnCmd?.status === "sent" && (
          <p className="text-sm font-semibold text-sky-300">Aperte agora o botão da quadra “{courtName(learnCourt)}” (60 s).</p>
        )}
        {learnNote && <p className="text-xs text-zinc-300">{learnNote}</p>}
        <StatusLine cmd={clipCmd} waiting={`Gravando replay da “${courtName(clipCourt)}”…`} />
        {clip && !clip.ok && <ErrorNote>{clip.reason}</ErrorNote>}
        {clip?.ok && (
          <p className="text-xs text-ready">
            Replay gravado{clip.enviado ? " e enviado" : " (na fila de envio)"}.{" "}
            {clip.court_key && (
              <a className="text-sky-300 hover:underline" href={courtHref(venueKey, clip.court_key)} target="_blank" rel="noreferrer">
                Ver na página da quadra
              </a>
            )}
          </p>
        )}
        <StatusLine cmd={videoCmd} waiting={`Ajustando o vídeo da “${courtName(videoCourt)}”…`} />
        {videoRes && (
          <div className={`text-xs ${videoRes.ok ? "text-ready" : "text-red-300"}`}>
            {(videoRes.steps ?? []).map((t) => (
              <p key={t}>✓ {t}</p>
            ))}
            {!videoRes.ok && <p>✗ {videoRes.reason}</p>}
            {videoRes.ok && dirty && <p className="text-amber-300">O caminho do vídeo mudou — clique em Gravar na Pi.</p>}
          </div>
        )}
        <StatusLine cmd={saveCmd} waiting="Gravando…" />
        {saveCmd?.status === "failed" && <ErrorNote>{saveCmd.output || "falhou"}</ErrorNote>}
        {saveCmd?.status === "done" && <p className="text-xs text-ready">Gravado. A Pi reiniciou o agent com as câmeras novas.</p>}
        {send.error && <ErrorNote>{errorText(send.error)}</ErrorNote>}
      </div>

      {/* ------------------------------------------------ procurar */}
      <div className="flex flex-col gap-2 rounded-xl border border-line p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-zinc-100">Adicionar câmera</h4>
          <Button
            size="sm"
            variant="ghost"
            loading={send.isPending && send.variables?.slot === "scan"}
            onClick={() => send.mutate({ type: "scan_cameras", slot: "scan" })}
          >
            <Search className="size-3.5" /> Procurar câmeras
          </Button>
        </div>
        <StatusLine cmd={byId(ids.scan)} waiting="Procurando na porta das câmeras (~30 s)…" />
        {scan && !scan.ok && <ErrorNote>{scan.reason}</ErrorNote>}
        {scan?.ok && (
          <ul className="flex flex-col gap-1">
            {(scan.devices ?? []).length === 0 && (
              <li className="text-xs text-zinc-500">Nada respondeu na porta das câmeras. Confira o switch e a energia (PoE).</li>
            )}
            {(scan.devices ?? []).map((d) => (
              <li key={d.ip + (d.mac ?? "")} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono text-zinc-100">{d.ip}</span>
                <span className="text-xs text-zinc-500">{d.label || d.vendor || "desconhecido"}</span>
                {d.likely_camera && <Badge tone="blue">câmera</Badge>}
                {d.configured_as && <Badge tone="ready">já é {courtName(d.configured_as)}</Badge>}
                {dupIps.has(d.ip) && <Badge tone="red">IP repetido — deixe só uma ligada</Badge>}
                {d.activated === false && <Badge tone="amber">nunca usada (sem senha)</Badge>}
                {!d.in_subnet && <Badge tone="amber">fora da faixa</Badge>}
                {(!d.in_subnet || d.activated === false) && !dupIps.has(d.ip) && (
                  <button type="button" className="text-xs font-semibold text-sky-300 hover:underline" onClick={() => openConfig(d)}>
                    configurar
                  </button>
                )}
                {d.in_subnet && (
                  <button
                    type="button"
                    className="text-xs text-sky-300 hover:underline"
                    onClick={() => {
                      setForm((f) => ({ ...f, ip: d.ip, brand: brandFromScan(`${d.brand} ${d.vendor} ${d.label}`), mac: d.mac ?? "" }));
                      setIds((s) => ({ ...s, test: undefined }));
                    }}
                  >
                    usar
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        {/* ------------------------------------------------ configurar (ativar / IP / vídeo) */}
        {cfgDev && (
          <div className="flex flex-col gap-2 rounded-lg border border-sky-900/60 bg-sky-950/20 p-3">
            <div className="flex items-center justify-between">
              <p className="text-sm font-semibold text-zinc-100">
                Configurar {cfgDev.label || "câmera"} <span className="font-mono text-xs text-zinc-500">{cfgDev.ip} · {cfgDev.mac}</span>
              </p>
              <button type="button" aria-label="Fechar" className="text-zinc-500 hover:text-zinc-200" onClick={() => setCfgDev(null)}>
                <X className="size-4" />
              </button>
            </div>
            {cfgDev.activated === false ? (
              <p className="text-xs text-zinc-400">Câmera nunca usada: crie a senha dela (8 a 16 caracteres, com 2 tipos: letras, números, símbolos). Anote — é a senha do usuário <code>admin</code>.</p>
            ) : (
              <p className="text-xs text-zinc-400">Senha atual da câmera (usuário <code>admin</code>).</p>
            )}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input className={inputCls} type="password" autoComplete="new-password" placeholder={cfgDev.activated === false ? "Senha nova" : "Senha da câmera"} value={cfgForm.password} onChange={(e) => setCfgForm({ ...cfgForm, password: e.target.value })} />
              {cfgDev.activated === false && (
                <input className={inputCls} type="password" autoComplete="new-password" placeholder="Repita a senha" value={cfgForm.password2} onChange={(e) => setCfgForm({ ...cfgForm, password2: e.target.value })} />
              )}
              <input className={inputCls} placeholder="IP novo (ex.: 192.168.10.12)" value={cfgForm.new_ip} onChange={(e) => setCfgForm({ ...cfgForm, new_ip: e.target.value.trim() })} />
              <select className={inputCls} value={cfgForm.brand} onChange={(e) => setCfgForm({ ...cfgForm, brand: e.target.value })}>
                <option value="">Marca da câmera…</option>
                <option value="hikvision">Hikvision / HiLook</option>
                <option value="intelbras">Intelbras / Dahua</option>
              </select>
              <label className="flex items-center gap-2 text-xs text-zinc-300">
                <input type="checkbox" checked={cfgForm.video} onChange={(e) => setCfgForm({ ...cfgForm, video: e.target.checked })} />
                Ajustar vídeo pra Pi (1280×720, 20 fps, H.264, quadro-chave 2 s)
              </label>
            </div>
            <div>
              <Button
                size="sm"
                loading={send.isPending && send.variables?.slot === "config"}
                disabled={configCmd?.status === "pending" || configCmd?.status === "sent"}
                onClick={() => {
                  const fresh = cfgDev.activated === false;
                  if (!cfgForm.brand) return alert("Escolha a marca da câmera (outras marcas: use o wizard).");
                  if (!cfgForm.password) return alert("Informe a senha.");
                  if (fresh && !strongPassword(cfgForm.password)) return alert("Senha nova: 8 a 16 caracteres, com 2 tipos (letras, números, símbolos).");
                  if (fresh && cfgForm.password !== cfgForm.password2) return alert("As senhas não conferem.");
                  if (!cfgDev.in_subnet && !/^192\.168\.10\.\d{1,3}$/.test(cfgForm.new_ip)) return alert("Informe um IP novo na faixa 192.168.10.x.");
                  if (cfgForm.new_ip && usedIps.has(cfgForm.new_ip) && cfgForm.new_ip !== cfgDev.ip) return alert("Esse IP já está em uso na rede das câmeras.");
                  send.mutate({
                    type: "camera_config",
                    args: {
                      action: "configure",
                      ip: cfgDev.ip,
                      mac: cfgDev.mac ?? "",
                      brand: cfgForm.brand,
                      user: "admin",
                      password: cfgForm.password,
                      new_ip: cfgForm.new_ip,
                      video: cfgForm.video,
                    },
                    slot: "config",
                  });
                }}
              >
                Aplicar
              </Button>
              <span className="ml-2 text-xs text-zinc-500">{cfgDev.activated === false ? "Ativa, " : ""}ajusta o vídeo e muda o IP (~1–2 min; a câmera reinicia).</span>
            </div>
            <StatusLine cmd={configCmd} waiting="A Pi está configurando a câmera (até 2 min)…" />
            {configRes && (
              <div className={`text-xs ${configRes.ok ? "text-ready" : "text-red-300"}`}>
                {(configRes.steps ?? []).map((t) => (
                  <p key={t}>✓ {t}</p>
                ))}
                {!configRes.ok && <p>✗ {configRes.reason}</p>}
                {configRes.ok && <p className="font-semibold">Pronto. Os campos abaixo já foram preenchidos — clique em Testar.</p>}
              </div>
            )}
          </div>
        )}

        {/* ------------------------------------------------ testar */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input className={inputCls} placeholder="IP da câmera (ex.: 192.168.10.12)" value={form.ip} onChange={(e) => setForm({ ...form, ip: e.target.value.trim(), mac: "" })} />
          <select className={inputCls} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })}>
            {BRANDS.map((b) => (
              <option key={b.v} value={b.v}>
                {b.t}
              </option>
            ))}
          </select>
          <input className={inputCls} placeholder="Usuário" autoComplete="off" value={form.user} onChange={(e) => setForm({ ...form, user: e.target.value })} />
          <div className="relative">
            <input
              className={`${inputCls} w-full pr-9`}
              type={showPass ? "text" : "password"}
              autoComplete="off"
              placeholder="Senha da câmera"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
            <button
              type="button"
              aria-label={showPass ? "Esconder senha" : "Mostrar senha"}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
              onClick={() => setShowPass((v) => !v)}
            >
              {showPass ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
          <input
            className={`${inputCls} sm:col-span-2`}
            placeholder="Caminho RTSP (opcional, ex.: /Streaming/Channels/102)"
            value={form.path}
            onChange={(e) => setForm({ ...form, path: e.target.value.trim() })}
          />
        </div>
        <div>
          <Button
            size="sm"
            disabled={!form.ip || !form.user}
            loading={send.isPending && send.variables?.slot === "test"}
            onClick={() =>
              send.mutate({
                type: "test_camera",
                args: { ip: form.ip, user: form.user, password: form.password, brand: form.brand, path: form.path },
                slot: "test",
              })
            }
          >
            Testar
          </Button>
          <span className="ml-2 text-xs text-zinc-500">Para no primeiro erro de senha (não bloqueia a câmera).</span>
        </div>
        <StatusLine cmd={testCmd} waiting="A Pi está abrindo o vídeo…" />
        {test && !test.ok && <ErrorNote>{test.reason}</ErrorNote>}
        {test?.ok && (
          <div className="flex flex-col gap-2">
            {testImg && (
              <img
                src={`/admin/devices/${device.id}/commands/${testCmd!.id}/files/${encodeURIComponent(testImg.name)}`}
                alt="Quadro da câmera"
                className="max-w-md rounded-lg border border-line"
              />
            )}
            <p className="text-xs text-ready">
              Funcionou: <code>{test.rtsp}</code>
            </p>
            <StreamLine s={test.stream} />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <select className={inputCls} value={court} onChange={(e) => setCourt(e.target.value)}>
                <option value="">Quadra…</option>
                {freeCourts.map((c) => (
                  <option key={c.id} value={c.public_key}>
                    {c.name}
                  </option>
                ))}
                <option value="__new">+ Nova quadra</option>
              </select>
              {court === "__new" ? (
                <input className={inputCls} placeholder="Nome da quadra nova" value={newCourt} onChange={(e) => setNewCourt(e.target.value)} />
              ) : (
                <select className={inputCls} value={rotation} onChange={(e) => setRotation(Number(e.target.value))}>
                  {[0, 90, 180, 270].map((r) => (
                    <option key={r} value={r}>
                      girar {r}°
                    </option>
                  ))}
                </select>
              )}
              <Button size="sm" loading={addCam.isPending} onClick={() => addCam.mutate()}>
                Adicionar à lista
              </Button>
            </div>
            <p className="text-xs text-zinc-500">
              Depois clique em <strong>Gravar na Pi</strong>. O botão RF da quadra nova: <strong>+ botão</strong> na lista.
            </p>
            {addErr && <ErrorNote>{addErr}</ErrorNote>}
          </div>
        )}
      </div>
    </div>
  );
}
