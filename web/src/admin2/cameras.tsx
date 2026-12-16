import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Camera, Crop, ExternalLink, Circle, Eye, EyeOff, MapPin, Plus, Radio, RefreshCw, Search, SlidersHorizontal, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { adminFetch, errorText, type CommandType, type DeviceCommand, type DeviceRow, type VenueDetail } from "../admin/api";
import { Badge, Button, ErrorNote, inputCls, Modal } from "../shared/ui";
import { courtHref } from "../routes";
import { ActionMenu, Panel, Section, useConfirm } from "./ui";
import { CropModal, cropLabel, type Crop as CropCfg } from "./crop";

/**
 * Câmeras pelo painel (versão nova da tela). A lógica é a mesma de `admin/cameras.tsx`
 * (mesmos comandos, mesmas regras e mesmos textos de segurança); muda a organização:
 * cada câmera é um cartão com a ação principal (Disparar replay) visível e o resto no menu "⋯",
 * o resultado de cada ação aparece no próprio cartão, "Gravar na Pi" fica numa faixa fixa
 * enquanto houver alteração e "Adicionar câmera" vira um passo a passo (1 encontrar · 2 testar · 3 quadra).
 */

type CamCfg = { court_key: string; rtsp: string; rotation?: number; mac?: string | null; [k: string]: unknown };
/** name: apelido do controle (ex.: "Controle azul") — opcional, só pro painel. */
type Cfg = { cameras: CamCfg[]; buttons: { rf: string; court_key: string; name?: string }[] };

/** Botão sem aperto há mais que isso = suspeito (pilha fraca, controle perdido). */
const BUTTON_STALE_DAYS = 3;

/** "há 5 min", "há 3 h", "há 4 dias" — último aperto ouvido pela Pi (agent ≥ 0.17.0). */
function pressAgo(iso: string | null | undefined): { text: string; stale: boolean } | null {
  if (iso === undefined) return null;
  if (iso === null) return { text: "nunca apertado", stale: true };
  const s = (Date.now() - Date.parse(iso)) / 1000;
  const text = s < 90 ? "agora" : s < 3600 ? `há ${Math.round(s / 60)} min` : s < 86400 * 2 ? `há ${Math.round(s / 3600)} h` : `há ${Math.round(s / 86400)} dias`;
  return { text, stale: s > BUTTON_STALE_DAYS * 86400 };
}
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
  /** agent ≥ 0.12 com som ligado: áudio que chega no buffer (null = câmera não manda som). */
  audio?: { codec: string; sample_rate: number } | null;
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
    <div className="text-xs">
      <span className="font-mono text-zinc-400">{parts.join(" · ")}</span>
      {issues.length === 0 ? (
        <span className="ml-2 font-semibold text-ready">ok pra Pi</span>
      ) : (
        <ul className="mt-1 flex flex-col gap-0.5">
          {issues.map((t) => (
            <li key={t} className="text-amber-300">
              ⚠ {t}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Página web da câmera (configuração). Com a Pi como ponte do Tailscale (4via6, rota aprovada), o endereço
 * é 192-168-10-10-via-<número da Pi> e abre de qualquer lugar no computador com Tailscale; senão, o IP
 * direto (só na rede das câmeras).
 */
export const camPageUrl = (host: string, ports?: number[], tsSite?: number | null) => {
  const scheme = ports && !ports.includes(80) && ports.includes(443) ? "https" : "http";
  return tsSite && /^\d+\.\d+\.\d+\.\d+$/.test(host) ? `${scheme}://${host.replace(/\./g, "-")}-via-${tsSite}/` : `${scheme}://${host}/`;
};
/** Número da Pi pro link via Tailscale, só se a rota estiver ligada e aprovada. */
/** "1.2.3" ≥ "1.2.0"? (versão do agent no heartbeat) */
export function agentAtLeast(v: string | undefined, min: string): boolean {
  if (!v) return false;
  const a = v.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
}

/** Câmera gravando agora? (agent ≥ 0.16.0; antes não há sinal por câmera) */
export function CamRecording({ b }: { b?: { ok: boolean; down_s: number; paused?: boolean } }) {
  if (!b) return null;
  if (b.paused) return <span className="text-zinc-400">❚❚ pausada</span>;
  const mins = Math.max(1, Math.round(b.down_s / 60));
  return b.ok ? (
    <span className="text-ready">● gravando</span>
  ) : (
    <span className="text-red-300">● parada{b.down_s >= 60 ? ` há ${mins >= 60 ? `${Math.round(mins / 60)} h` : `${mins} min`}` : ""}</span>
  );
}

/** Resumo do buffer pro painel: "4/4", "parado: x" (por câmera no agent ≥ 0.16.0). */
export function bufferInfo(p: DeviceRow["last_payload"] | undefined): { text: string; bad: boolean; down: string[] } | null {
  if (!p || p.buffer_alive === undefined) return null;
  const b = p.buffers;
  if (b && Object.keys(b).length) {
    // pausada (agent ≥ 0.20.0) não conta como parada nem no total
    const paused = Object.keys(b).filter((k) => b[k].paused);
    const keys = Object.keys(b).filter((k) => !b[k].paused);
    const down = keys.filter((k) => !b[k].ok);
    const tail = paused.length ? ` · ${paused.length} pausada${paused.length > 1 ? "s" : ""}` : "";
    return { text: `${keys.length - down.length}/${keys.length}${tail}`, bad: down.length > 0, down };
  }
  return { text: p.buffer_alive ? `${p.segments ?? 0} seg.` : "parado", bad: !p.buffer_alive, down: [] };
}

/** Motivo do último reset do ESP (firmware ≥ 1.1.0), em português. */
const ESP_RESET: Record<string, string> = {
  POWERON: "ligou na energia",
  EXT: "reset pelo pino EN (vigia da Pi)",
  SW: "reinício por software",
  PANIC: "travou (erro no firmware)",
  INT_WDT: "travou (watchdog)",
  TASK_WDT: "travou (watchdog)",
  WDT: "travou (watchdog)",
  BROWNOUT: "queda de tensão na energia",
  DEEPSLEEP: "acordou do sono",
  SDIO: "reset via SDIO",
  UNKNOWN: "motivo desconhecido",
};

/** "firmware 1.1.0 · ligado há 3 h · último reset: ligou na energia" — ou o aviso de firmware antigo. */
export function espText(p: DeviceRow["last_payload"] | undefined): { line: string; bad: boolean } | null {
  if (!p || !agentAtLeast(p.agent_version, "0.17.0") || p.button_alive === undefined) return null;
  const e = p.esp;
  if (!e) return { line: "firmware antigo (sem versão) — regravar pelo notebook pra ver versão e motivo de reset", bad: false };
  const h = e.up_s / 3600;
  const up = h < 1 ? `${Math.round(e.up_s / 60)} min` : h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} dias`;
  const reset = ESP_RESET[e.reset ?? ""] ?? e.reset ?? "?";
  const bad = /^(PANIC|INT_WDT|TASK_WDT|WDT|BROWNOUT)$/.test(e.reset ?? "");
  const rf = typeof e.rf_heard === "number" ? ` · rádio: ${e.rf_heard} sinal(is) desde que ligou` : "";
  return { line: `firmware ${e.fw ?? "?"} · ligado há ${up} · último reset: ${reset}${e.reboots ? ` · reiniciou ${e.reboots}x desde o agent` : ""}${rf}`, bad };
}

export const tsSiteOf = (d: { last_payload?: DeviceRow["last_payload"] } | undefined | null) =>
  d?.last_payload?.ts?.on && d.last_payload.ts.approved ? d.last_payload.ts.site : null;
export const camPageHint = (tsSite?: number | null) =>
  tsSite
    ? "Abre a página de configuração da câmera pelo Tailscale: funciona de qualquer lugar com o Tailscale ligado no computador."
    : "Abre a página de configuração da câmera direto do seu computador: só funciona na rede das câmeras. Pra abrir de longe, ligue “Acesso às câmeras pelo Tailscale” em Rede e Wi‑Fi.";
export const CAM_PAGE_HINT = camPageHint(null);

function StatusLine({ cmd, waiting }: { cmd: DeviceCommand | undefined; waiting: string }) {
  if (!cmd) return null;
  if (cmd.status === "pending") return <p className="text-xs text-amber-300">Na fila — a Pi pega em até 1 min…</p>;
  if (cmd.status === "sent") return <p className="text-xs text-sky-300">{waiting}</p>;
  if (cmd.status === "expired") return <p className="text-xs text-zinc-500">Expirou (a Pi não pegou o comando).</p>;
  return null;
}

function Step({ n, title, done, children }: { n: number; title: string; done?: boolean; children: ReactNode }) {
  return (
    <li className="relative flex gap-3 pb-6 last:pb-0">
      <span
        className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${done ? "bg-ready text-white" : "bg-white/10 text-zinc-300"}`}
      >
        {n}
      </span>
      <div className="min-w-0 flex-1">
        <p className="mb-2 text-sm font-semibold text-zinc-100">{title}</p>
        {children}
      </div>
    </li>
  );
}

export function CamerasManager({ device, commands, onSent }: { device: DeviceRow; commands: DeviceCommand[]; onSent: () => void }) {
  const qc = useQueryClient();
  const { confirm, alert } = useConfirm();
  const venue = useQuery({
    queryKey: ["venue", device.venue_id],
    queryFn: () => adminFetch<VenueDetail>(`/venues/${device.venue_id}`),
  });
  const courts = venue.data?.courts ?? [];
  const courtName = (key: string) => courts.find((c) => c.public_key === key)?.name ?? key;

  const [ids, setIds] = useState<{ read?: string; scan?: string; test?: string; save?: string; learn?: string; clip?: string; config?: string; video?: string; btntest?: string }>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const lastPress = device.last_payload?.buttons_last;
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

  /* ---- config atual (mesma regra do painel atual) */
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
    onError: (e) => setAddErr(e instanceof Error && !("code" in e) ? e.message : errorText(e)),
  });

  async function remove(key: string) {
    if (!cfg) return;
    if (cfg.cameras.length <= 1) {
      await alert("Não dá pra remover a última câmera", "A Pi precisa de pelo menos uma câmera. Adicione a nova antes de remover esta.");
      return;
    }
    const btns = cfg.buttons.filter((b) => b.court_key === key).length;
    const ok = await confirm({
      title: `Remover a câmera da “${courtName(key)}”?`,
      body: `${btns ? `O botão RF dela (${btns}) também sai. ` : ""}Só vale depois de “Gravar na Pi”.`,
      confirmLabel: "Remover",
      danger: true,
    });
    if (!ok) return;
    setCfg({ cameras: cfg.cameras.filter((c) => c.court_key !== key), buttons: cfg.buttons.filter((b) => b.court_key !== key) });
    setDirty(true);
  }

  /**
   * Muda a câmera de quadra. Quadra de destino com câmera = troca as duas.
   * Botões RF são da quadra (o controle fica nela): só acompanham a câmera se pedido.
   */
  function moveCamera(from: string, to: string, withButtons: boolean) {
    if (!cfg || from === to) return;
    const other = cfg.cameras.find((c) => c.court_key === to);
    const cameras = cfg.cameras.map((c) => (c.court_key === from ? { ...c, court_key: to } : other && c === other ? { ...c, court_key: from } : c));
    const buttons = withButtons
      ? cfg.buttons.map((b) => (b.court_key === from ? { ...b, court_key: to } : other && b.court_key === to ? { ...b, court_key: from } : b))
      : cfg.buttons;
    setCfg({ cameras, buttons });
    setStreams((st) => {
      const next = { ...st };
      delete next[from];
      delete next[to];
      if (st[from]) next[to] = st[from];
      if (other && st[to]) next[from] = st[to];
      return next;
    });
    setDirty(true);
  }
  const [moving, setMoving] = useState<string | null>(null);

  /** Pausar (agent ≥ 0.20.0): câmera fica no cadastro, mas não grava, não gera replay e não alerta. Vale depois de "Gravar na Pi". */
  async function setPaused(key: string, on: boolean) {
    if (!cfg) return;
    if (on) {
      const ok = await confirm({
        title: `Pausar a câmera da “${courtName(key)}”?`,
        body:
          "Ela para de gravar, os botões dessa quadra não geram replay e o painel não avisa que ela está parada. O cadastro (endereço, senha, recorte, botões) fica guardado.\n\nUse quando a câmera estiver em manutenção ou desligada de propósito. Vale depois de \"Gravar na Pi\".",
        confirmLabel: "Pausar",
      });
      if (!ok) return;
    }
    setCfg({
      ...cfg,
      cameras: cfg.cameras.map((c) => {
        if (c.court_key !== key) return c;
        const { paused: _old, ...rest } = c; // eslint-disable-line @typescript-eslint/no-unused-vars
        return on ? { ...rest, paused: true } : rest;
      }),
    });
    setDirty(true);
  }

  /** Som no replay: desligado por padrão; ligar avisa da privacidade (LGPD). Vale depois de "Gravar na Pi". */
  async function setAudio(key: string, on: boolean) {
    if (!cfg) return;
    if (on) {
      const ok = await confirm({
        title: `Ligar o som da “${courtName(key)}”?`,
        body:
          "Os replays desta quadra passam a ter o som da câmera, inclusive conversas, e ficam num link público. Avise os jogadores (placa na quadra).\n\nSó funciona se a câmera tiver microfone com áudio ligado; depois de gravar, a leitura da câmera mostra se o som está chegando.",
        confirmLabel: "Ligar o som",
      });
      if (!ok) return;
    }
    setCfg({ ...cfg, cameras: cfg.cameras.map((c) => (c.court_key === key ? { ...c, audio: on } : c)) });
    setDirty(true);
  }

  const [cropping, setCropping] = useState<string | null>(null);
  function setCropOf(key: string, crop: CropCfg | null) {
    if (!cfg) return;
    setCfg({
      ...cfg,
      cameras: cfg.cameras.map((c) => {
        if (c.court_key !== key) return c;
        const { crop: _old, ...rest } = c; // eslint-disable-line @typescript-eslint/no-unused-vars
        return crop ? { ...rest, crop } : rest;
      }),
    });
    setDirty(true);
  }

  function setFormat(key: string, f: "9:16" | "16:9") {
    if (!cfg) return;
    // recorte é por formato: trocar o formato volta pro padrão (centro, sem zoom)
    setCfg({
      ...cfg,
      cameras: cfg.cameras.map((c) => {
        if (c.court_key !== key) return c;
        const { crop: _old, format: _f, ...rest } = c; // eslint-disable-line @typescript-eslint/no-unused-vars
        return f === "16:9" ? { ...rest, format: f } : rest;
      }),
    });
    setDirty(true);
  }

  function setRot(key: string, r: number) {
    if (!cfg) return;
    setCfg({ ...cfg, cameras: cfg.cameras.map((c) => (c.court_key === key ? { ...c, rotation: r } : c)) });
    setDirty(true);
  }

  const saveCmd = byId(ids.save);
  const readCmd = byId(ids.read);

  /* ---- botão RF */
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
    setLearnNote(`Botão ${rf} → “${courtName(learnCourt)}”${prev ? ` (era de “${courtName(prev)}”)` : ""}. Clique em Gravar na Pi.`);
  }, [learnCmd?.id, learnCmd?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  function renameButton(rf: string, name: string) {
    if (!cfg) return;
    const clean = name.trim().slice(0, 40);
    setCfg({ ...cfg, buttons: cfg.buttons.map((b) => (b.rf === rf ? { ...b, name: clean || undefined } : b)) });
    setDirty(true);
    setRenaming(null);
  }

  /* ---- testar botão: escuta o próximo aperto (mesmo comando do cadastro) e diz de qual quadra ele é */
  const btnTestCmd = byId(ids.btntest);
  const btnTest = btnTestCmd && (btnTestCmd.status === "done" || btnTestCmd.status === "failed") ? parse<LearnResult>(btnTestCmd.output) : null;
  const btnLabel = (rf: string) => {
    const b = cfg?.buttons.find((x) => x.rf === rf);
    return b?.name ? `“${b.name}” (${rf})` : rf;
  };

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

  /* ---- ajustar vídeo de uma câmera já cadastrada */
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
      setDirty(true);
    }
  }, [saveCmd?.id, saveCmd?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveToPi() {
    if (!cfg) return;
    const hot = agentAtLeast(device.last_payload?.agent_version, "0.16.0");
    const ok = await confirm({
      title: "Gravar as câmeras na Pi?",
      body: hot
        ? "Recorte, formato e rotação valem no próximo replay, sem parar a gravação. Câmera trocada ou som ligado/desligado religa só aquela câmera (~10 s)."
        : "O agent reinicia (~30 s sem replay).",
      confirmLabel: "Gravar na Pi",
    });
    if (!ok) return;
    send.mutate(
      { type: "set_cameras", args: { config: cfg }, slot: "save" },
      {
        onSuccess: () => {
          setIds((s) => ({ ...s, read: "__aguardando_gravar" }));
          setDirty(false);
        },
      },
    );
  }

  function discard() {
    setDirty(false);
    setIds((s) => ({ ...s, read: undefined }));
    const c = parse<Cfg>(lastRead?.output);
    setCfg(c ? { cameras: c.cameras, buttons: c.buttons ?? [] } : null);
  }

  async function applyConfig() {
    if (!cfgDev) return;
    const fresh = cfgDev.activated === false;
    if (!cfgForm.brand) return alert("Escolha a marca da câmera", "Outras marcas: use o wizard.");
    if (!cfgForm.password) return alert("Informe a senha");
    if (fresh && !strongPassword(cfgForm.password)) return alert("Senha fraca", "Senha nova: 8 a 16 caracteres, com 2 tipos (letras, números, símbolos).");
    if (fresh && cfgForm.password !== cfgForm.password2) return alert("As senhas não conferem");
    if (!cfgDev.in_subnet && !/^192\.168\.10\.\d{1,3}$/.test(cfgForm.new_ip)) return alert("IP novo inválido", "Informe um IP novo na faixa 192.168.10.x.");
    if (cfgForm.new_ip && usedIps.has(cfgForm.new_ip) && cfgForm.new_ip !== cfgDev.ip) return alert("IP em uso", "Esse IP já está em uso na rede das câmeras.");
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
  }

  const busy = (c?: DeviceCommand) => c?.status === "pending" || c?.status === "sent";
  const tsSite = tsSiteOf(device);

  return (
    <div className="flex flex-col gap-8">
      {/* -------------------------------------------- faixa fixa: alterações pendentes */}
      {dirty && cfg && (
        <div className="sticky top-16 z-20 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warn/40 bg-[#2a2410] px-4 py-3 shadow-xl md:top-4">
          <p className="text-sm font-semibold text-amber-200">Alterações ainda não gravadas na Pi</p>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={discard}>
              Descartar
            </Button>
            <Button size="sm" variant="primary" loading={send.isPending && send.variables?.slot === "save"} onClick={saveToPi}>
              Gravar na Pi
            </Button>
          </div>
        </div>
      )}
      {(saveCmd || send.error) && (
        <div className="-mt-4 flex flex-col gap-1">
          <StatusLine cmd={saveCmd} waiting="Gravando…" />
          {saveCmd?.status === "failed" && <ErrorNote>{saveCmd.output || "falhou"}</ErrorNote>}
          {saveCmd?.status === "done" && <p className="text-xs text-ready">Gravado. {saveCmd.output}</p>}
          {send.error && <ErrorNote>{errorText(send.error)}</ErrorNote>}
        </div>
      )}

      {/* -------------------------------------------- câmeras cadastradas */}
      <Section
        title={cfg ? `Câmeras na Pi (${cfg.cameras.length})` : "Câmeras na Pi"}
        description="Leitura do cameras.json da Pi. Alterações valem depois de “Gravar na Pi”. O link “Página” abre a configuração da câmera."
        actions={
          <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="ghost"
            title="Escuta o próximo botão apertado (60 s) e diz de qual quadra ele é. Botão cadastrado gera um replay de verdade."
            disabled={busy(btnTestCmd)}
            onClick={() => send.mutate({ type: "rf_learn", slot: "btntest" })}
          >
            <Radio className="size-3.5" /> Testar botão
          </Button>
          <Button
            size="sm"
            variant="ghost"
            loading={send.isPending && send.variables?.slot === "read"}
            onClick={() => {
              setDirty(false);
              send.mutate({ type: "get_cameras", slot: "read" });
            }}
          >
            <RefreshCw className="size-3.5" /> Ler da Pi
          </Button>
          </div>
        }
      >
        <StatusLine cmd={readCmd} waiting="Lendo…" />
        {btnTestCmd && (
          <div className="flex flex-col gap-1">
            {btnTestCmd.status === "pending" && <p className="text-xs text-amber-300">Preparando pra escutar o botão (até 1 min)…</p>}
            {btnTestCmd.status === "sent" && <p className="text-sm font-semibold text-sky-300">Aperte agora qualquer botão (60 s).</p>}
            {btnTest && !btnTest.ok && <ErrorNote>{btnTest.reason ?? "falhou"}</ErrorNote>}
            {btnTest?.ok && btnTest.rf && (
              <p className={`text-sm ${btnTest.court_key ? "text-ready" : "text-amber-300"}`}>
                Botão {btnLabel(btnTest.rf)}{" "}
                {btnTest.court_key ? <>→ quadra <strong>{courtName(btnTest.court_key)}</strong> (gerou um replay)</> : "não está cadastrado nesta Pi"}
              </p>
            )}
          </div>
        )}
        {!cfg ? (
          <Panel>
            <p className="text-sm text-zinc-400">Clique em “Ler da Pi” pra ver e editar as câmeras.</p>
          </Panel>
        ) : (
          <ul className="grid gap-3 xl:grid-cols-2">
            {cfg.cameras.map((c) => {
              const btns = cfg.buttons.filter((b) => b.court_key === c.court_key);
              const brand = brandOfRtsp(c.rtsp);
              const learning = learnCourt === c.court_key && busy(learnCmd);
              return (
                <li key={c.court_key} className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4">
                  <div className="flex flex-wrap items-start gap-3">
                    <Camera className="mt-0.5 size-4 shrink-0 text-zinc-500" />
                    <div className="min-w-[12rem] flex-1">
                      <p className="truncate font-semibold text-white">
                        Câmera <span className="font-mono">{hostOf(c.rtsp) || "sem RTSP"}</span>
                      </p>
                      {/* quadra da câmera, explícita e com atalho pra mudar */}
                      <button
                        type="button"
                        onClick={() => setMoving(c.court_key)}
                        className="mt-1 inline-flex max-w-full items-center gap-1.5 rounded-md bg-white/5 px-2 py-0.5 text-xs text-zinc-300 transition hover:bg-white/10"
                        title="Mudar a câmera de quadra"
                      >
                        <MapPin className="size-3 shrink-0 text-zinc-500" />
                        <span>
                          Quadra <strong className="text-white">{courtName(c.court_key)}</strong>
                        </span>
                        <span className="text-zinc-500">· mudar</span>
                      </button>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[11px]">
                        <span className="truncate font-mono text-zinc-600">{c.court_key}</span>
                        <CamRecording b={device.last_payload?.buffers?.[c.court_key]} />
                        {hostOf(c.rtsp) && (
                          <a
                            href={camPageUrl(hostOf(c.rtsp), undefined, tsSite)}
                            target="_blank"
                            rel="noreferrer"
                            title={camPageHint(tsSite)}
                            className="inline-flex items-center gap-1 font-semibold text-sky-300 hover:underline"
                          >
                            <ExternalLink className="size-3" /> Página da câmera
                          </a>
                        )}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      disabled={dirty || busy(clipCmd)}
                      title={dirty ? "Grave as alterações antes" : "A Pi grava os últimos segundos dessa câmera e envia"}
                      onClick={() => {
                        setClipCourt(c.court_key);
                        send.mutate({ type: "trigger_clip", args: { court_key: c.court_key }, slot: "clip" });
                      }}
                    >
                      <Circle className="size-3 fill-red-500 text-red-500" /> Disparar replay
                    </Button>
                    <ActionMenu
                      size="sm"
                      label={`Mais ações da câmera ${courtName(c.court_key)}`}
                      items={[
                        ...(brand
                          ? [
                              {
                                label: "Ajustar vídeo",
                                icon: SlidersHorizontal,
                                hint: "1280×720, 20 fps, H.264, quadro-chave 2 s (usa a senha que a Pi já tem)",
                                disabled: busy(videoCmd),
                                onClick: async () => {
                                  const ok = await confirm({
                                    title: `Ajustar o vídeo da câmera da “${courtName(c.court_key)}”?`,
                                    body: "A Pi deixa a câmera na faixa ideal. A imagem dela pisca uns segundos.",
                                    confirmLabel: "Ajustar vídeo",
                                  });
                                  if (!ok) return;
                                  setVideoCourt(c.court_key);
                                  send.mutate({
                                    type: "camera_config",
                                    args: { action: "video", ip: hostOf(c.rtsp), brand, password: "" },
                                    slot: "video",
                                  });
                                },
                              },
                            ]
                          : []),
                        ...(hostOf(c.rtsp)
                          ? [{ label: "Abrir página da câmera", icon: ExternalLink, href: camPageUrl(hostOf(c.rtsp), undefined, tsSite), hint: tsSite ? "Pelo Tailscale" : "Precisa estar na rede das câmeras" }]
                          : []),
                        { label: "Mudar de quadra", icon: ArrowLeftRight, hint: "Outra quadra da arena (troca se ela já tiver câmera)", onClick: () => setMoving(c.court_key) },
                        { label: "Remover câmera", icon: Trash2, danger: true, onClick: () => void remove(c.court_key) },
                      ]}
                    />
                  </div>

                  <StreamLine s={streams[c.court_key]} />
                  {c.audio === true && streams[c.court_key] && "audio" in streams[c.court_key] && (
                    <p className={`-mt-1 text-xs ${streams[c.court_key].audio ? "text-ready" : "text-amber-300"}`}>
                      {streams[c.court_key].audio
                        ? `som chegando: ${streams[c.court_key].audio!.codec.toUpperCase()} ${Math.round(streams[c.court_key].audio!.sample_rate / 1000)} kHz`
                        : "som ligado, mas a câmera não está mandando áudio (sem microfone ou áudio desligado nela)"}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                    <span className="text-xs font-semibold text-zinc-500">Botões</span>
                    {btns.length === 0 && <span className="text-xs text-amber-300">nenhum</span>}
                    {btns.map((b) => {
                      const last = pressAgo(lastPress ? (lastPress[b.rf] ?? null) : undefined);
                      return renaming === b.rf ? (
                        <form
                          key={b.rf}
                          className="inline-flex items-center gap-1"
                          onSubmit={(e) => {
                            e.preventDefault();
                            renameButton(b.rf, String(new FormData(e.currentTarget).get("name") ?? ""));
                          }}
                        >
                          <input name="name" autoFocus defaultValue={b.name ?? ""} placeholder={`nome do botão ${b.rf}`} maxLength={40} className={`${inputCls} w-40 py-0.5 text-xs`} onBlur={(e) => renameButton(b.rf, e.target.value)} />
                        </form>
                      ) : (
                        <span
                          key={b.rf}
                          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] ${last?.stale ? "border-warn/50 text-amber-200" : "border-line text-zinc-300"}`}
                          title={`Código ${b.rf}${last ? ` · último aperto: ${last.text}` : ""}`}
                        >
                          <Radio className="size-3 text-zinc-500" />
                          <button type="button" className={b.name ? "font-medium hover:underline" : "font-mono hover:underline"} title="Dar um nome a este botão" onClick={() => setRenaming(b.rf)}>
                            {b.name || b.rf}
                          </button>
                          {last && <span className={last.stale ? "text-amber-300" : "text-zinc-500"}>· {last.text}</span>}
                          <button type="button" aria-label={`Remover botão ${b.rf}`} className="text-zinc-500 hover:text-red-300" onClick={() => removeButton(b.rf)}>
                            <X className="size-3" />
                          </button>
                        </span>
                      );
                    })}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy(learnCmd)}
                      onClick={() => {
                        setLearnCourt(c.court_key);
                        setLearnNote("");
                        send.mutate({ type: "rf_learn", slot: "learn" });
                      }}
                    >
                      <Plus className="size-3.5" /> Cadastrar botão
                    </Button>
                    {agentAtLeast(device.last_payload?.agent_version, "0.20.0") && (
                      <label
                        className={`ml-auto flex items-center gap-1.5 text-xs ${c.paused === true ? "text-amber-300" : "text-zinc-300"}`}
                        title="Câmera em manutenção ou desligada de propósito: não grava, não gera replay e não alerta"
                      >
                        <input type="checkbox" checked={c.paused === true} onChange={(e) => void setPaused(c.court_key, e.target.checked)} />
                        Pausada
                      </label>
                    )}
                    <label
                      className={`${agentAtLeast(device.last_payload?.agent_version, "0.20.0") ? "" : "ml-auto "}flex items-center gap-1.5 text-xs text-zinc-300`}
                      title="Som no replay (desligado por padrão)"
                    >
                      <input type="checkbox" checked={c.audio === true} onChange={(e) => void setAudio(c.court_key, e.target.checked)} />
                      Som
                    </label>
                    <label className="flex items-center gap-1.5 text-xs text-zinc-500" title="Formato do replay desta câmera">
                      Formato
                      <select
                        className={`${inputCls} w-32 py-1`}
                        value={c.format === "16:9" ? "16:9" : "9:16"}
                        onChange={(e) => setFormat(c.court_key, e.target.value === "16:9" ? "16:9" : "9:16")}
                      >
                        <option value="9:16">Em pé (9:16)</option>
                        <option value="16:9">Deitado (16:9)</option>
                      </select>
                    </label>
                    <Button
                      size="sm"
                      variant="ghost"
                      title="Onde o quadro do replay pega a imagem desta câmera"
                      onClick={() => setCropping(c.court_key)}
                    >
                      <Crop className="size-3.5" /> Recorte: {cropLabel(c.crop as Partial<CropCfg> | undefined)}
                    </Button>
                    <label className="flex items-center gap-1.5 text-xs text-zinc-500">
                      Girar
                      <select className={`${inputCls} w-20 py-1`} value={Number(c.rotation ?? 0)} onChange={(e) => setRot(c.court_key, Number(e.target.value))}>
                        {[0, 90, 180, 270].map((r) => (
                          <option key={r} value={r}>
                            {r}°
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {/* resultados das ações desta câmera, aqui mesmo */}
                  {learnCourt === c.court_key && (learnCmd || learnNote) && (
                    <div>
                      {learnCmd?.status === "pending" && <p className="text-xs text-amber-300">Preparando pra escutar o botão (até 1 min)…</p>}
                      {learning && learnCmd?.status === "sent" && (
                        <p className="text-sm font-semibold text-sky-300">Aperte agora o botão da quadra “{courtName(learnCourt)}” (60 s).</p>
                      )}
                      {learnNote && <p className="text-xs text-zinc-300">{learnNote}</p>}
                    </div>
                  )}
                  {clipCourt === c.court_key && clipCmd && (
                    <div>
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
                    </div>
                  )}
                  {videoCourt === c.court_key && videoCmd && (
                    <div>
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
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {/* -------------------------------------------- adicionar (passo a passo) */}
      <Section title="Adicionar câmera" description="Encontre a câmera na porta das câmeras, teste usuário e senha e escolha a quadra.">
        <Panel>
          <ol>
            <Step n={1} title="Encontrar a câmera" done={Boolean(form.ip)}>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" loading={send.isPending && send.variables?.slot === "scan"} onClick={() => send.mutate({ type: "scan_cameras", slot: "scan" })}>
                  <Search className="size-3.5" /> Procurar câmeras
                </Button>
                <span className="text-xs text-zinc-500">ou digite o IP no passo 2.</span>
              </div>
              <div className="mt-2">
                <StatusLine cmd={byId(ids.scan)} waiting="Procurando na porta das câmeras (~30 s)…" />
              </div>
              {scan && !scan.ok && <ErrorNote>{scan.reason}</ErrorNote>}
              {scan?.ok && (
                <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                  {(scan.devices ?? []).length === 0 && (
                    <li className="px-3 py-2 text-xs text-zinc-500">Nada respondeu na porta das câmeras. Confira o switch e a energia (PoE).</li>
                  )}
                  {(scan.devices ?? []).map((d) => (
                    <li key={d.ip + (d.mac ?? "")} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                      <span className="font-mono text-zinc-100">{d.ip}</span>
                      <span className="text-xs text-zinc-500">{d.label || d.vendor || "desconhecido"}</span>
                      {d.likely_camera && <Badge tone="blue">câmera</Badge>}
                      {d.configured_as && <Badge tone="ready">já é {courtName(d.configured_as)}</Badge>}
                      {dupIps.has(d.ip) && <Badge tone="red">IP repetido — deixe só uma ligada</Badge>}
                      {d.activated === false && <Badge tone="amber">nunca usada (sem senha)</Badge>}
                      {!d.in_subnet && <Badge tone="amber">fora da faixa</Badge>}
                      <span className="ml-auto flex gap-1.5">
                        {(d.ports.includes(80) || d.ports.includes(443)) && (
                          <a href={camPageUrl(d.ip, d.ports, d.in_subnet ? tsSite : null)} target="_blank" rel="noreferrer" title={camPageHint(d.in_subnet ? tsSite : null)} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold text-sky-300 hover:bg-white/5">
                            <ExternalLink className="size-3" /> Página
                          </a>
                        )}
                        {(!d.in_subnet || d.activated === false) && !dupIps.has(d.ip) && (
                          <Button size="sm" onClick={() => openConfig(d)}>
                            Configurar
                          </Button>
                        )}
                        {d.in_subnet && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setForm((f) => ({ ...f, ip: d.ip, brand: brandFromScan(`${d.brand} ${d.vendor} ${d.label}`), mac: d.mac ?? "" }));
                              setIds((s) => ({ ...s, test: undefined }));
                            }}
                          >
                            Usar
                          </Button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              {cfgDev && (
                <div className="mt-3 flex flex-col gap-3 rounded-lg border border-sky-900/60 bg-sky-950/20 p-3">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-semibold text-zinc-100">
                      Configurar {cfgDev.label || "câmera"}{" "}
                      <span className="font-mono text-xs text-zinc-500">
                        {cfgDev.ip} · {cfgDev.mac}
                      </span>
                    </p>
                    <button type="button" aria-label="Fechar" className="text-zinc-500 hover:text-zinc-200" onClick={() => setCfgDev(null)}>
                      <X className="size-4" />
                    </button>
                  </div>
                  <p className="text-xs text-zinc-400">
                    {cfgDev.activated === false
                      ? "Câmera nunca usada: crie a senha dela (8 a 16 caracteres, com 2 tipos: letras, números, símbolos). Anote — é a senha do usuário admin."
                      : "Senha atual da câmera (usuário admin)."}
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      className={inputCls}
                      type="password"
                      autoComplete="new-password"
                      placeholder={cfgDev.activated === false ? "Senha nova" : "Senha da câmera"}
                      value={cfgForm.password}
                      onChange={(e) => setCfgForm({ ...cfgForm, password: e.target.value })}
                    />
                    {cfgDev.activated === false && (
                      <input
                        className={inputCls}
                        type="password"
                        autoComplete="new-password"
                        placeholder="Repita a senha"
                        value={cfgForm.password2}
                        onChange={(e) => setCfgForm({ ...cfgForm, password2: e.target.value })}
                      />
                    )}
                    <input
                      className={inputCls}
                      placeholder="IP novo (ex.: 192.168.10.12)"
                      value={cfgForm.new_ip}
                      onChange={(e) => setCfgForm({ ...cfgForm, new_ip: e.target.value.trim() })}
                    />
                    <select className={inputCls} value={cfgForm.brand} onChange={(e) => setCfgForm({ ...cfgForm, brand: e.target.value })}>
                      <option value="">Marca da câmera…</option>
                      <option value="hikvision">Hikvision / HiLook</option>
                      <option value="intelbras">Intelbras / Dahua</option>
                    </select>
                    <label className="flex items-center gap-2 text-xs text-zinc-300 sm:col-span-2">
                      <input type="checkbox" checked={cfgForm.video} onChange={(e) => setCfgForm({ ...cfgForm, video: e.target.checked })} />
                      Ajustar vídeo pra Pi (1280×720, 20 fps, H.264, quadro-chave 2 s)
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="primary" loading={send.isPending && send.variables?.slot === "config"} disabled={busy(configCmd)} onClick={applyConfig}>
                      Aplicar configuração
                    </Button>
                    <span className="text-xs text-zinc-500">
                      {cfgDev.activated === false ? "Ativa, " : ""}ajusta o vídeo e muda o IP (~1–2 min; a câmera reinicia).
                    </span>
                  </div>
                  <StatusLine cmd={configCmd} waiting="A Pi está configurando a câmera (até 2 min)…" />
                  {configRes && (
                    <div className={`text-xs ${configRes.ok ? "text-ready" : "text-red-300"}`}>
                      {(configRes.steps ?? []).map((t) => (
                        <p key={t}>✓ {t}</p>
                      ))}
                      {!configRes.ok && <p>✗ {configRes.reason}</p>}
                      {configRes.ok && <p className="font-semibold">Pronto. O passo 2 já foi preenchido — clique em Testar.</p>}
                    </div>
                  )}
                </div>
              )}
            </Step>

            <Step n={2} title="Testar usuário e senha" done={Boolean(test?.ok)}>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input className={inputCls} placeholder="IP da câmera (ex.: 192.168.10.12)" value={form.ip} onChange={(e) => setForm({ ...form, ip: e.target.value.trim(), mac: "" })} />
                <select className={inputCls} value={form.brand} onChange={(e) => setForm({ ...form, brand: e.target.value })} aria-label="Marca">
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
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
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
                <span className="text-xs text-zinc-500">Para no primeiro erro de senha (não bloqueia a câmera).</span>
              </div>
              <div className="mt-2">
                <StatusLine cmd={testCmd} waiting="A Pi está abrindo o vídeo…" />
              </div>
              {test && !test.ok && <ErrorNote>{test.reason}</ErrorNote>}
              {test?.ok && (
                <div className="mt-2 flex flex-col gap-2">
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
                </div>
              )}
            </Step>

            <Step n={3} title="Escolher a quadra e adicionar">
              {!test?.ok ? (
                <p className="text-xs text-zinc-500">Disponível depois que o teste funcionar.</p>
              ) : (
                <div className="flex flex-col gap-2">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                    <select className={inputCls} value={court} onChange={(e) => setCourt(e.target.value)} aria-label="Quadra">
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
                      <select className={inputCls} value={rotation} onChange={(e) => setRotation(Number(e.target.value))} aria-label="Girar">
                        {[0, 90, 180, 270].map((r) => (
                          <option key={r} value={r}>
                            girar {r}°
                          </option>
                        ))}
                      </select>
                    )}
                    <Button size="sm" variant="primary" loading={addCam.isPending} onClick={() => addCam.mutate()}>
                      Adicionar à lista
                    </Button>
                  </div>
                  <p className="text-xs text-zinc-500">
                    Depois clique em <strong>Gravar na Pi</strong> (faixa amarela no topo). O botão RF da quadra nova: <strong>Cadastrar botão</strong> no cartão
                    dela.
                  </p>
                  {addErr && <ErrorNote>{addErr}</ErrorNote>}
                </div>
              )}
            </Step>
          </ol>
        </Panel>
      </Section>
      {cropping && cfg && (
        <CropModal
          device={device}
          commands={commands}
          onSent={onSent}
          court={cropping}
          courtName={courtName(cropping)}
          rotation={Number(cfg.cameras.find((c) => c.court_key === cropping)?.rotation ?? 0)}
          format={cfg.cameras.find((c) => c.court_key === cropping)?.format === "16:9" ? "16:9" : "9:16"}
          initial={cfg.cameras.find((c) => c.court_key === cropping)?.crop as Partial<CropCfg> | undefined}
          streamHeight={streams[cropping]?.height}
          onClose={() => setCropping(null)}
          onApply={(crop) => {
            setCropOf(cropping, crop);
            setCropping(null);
          }}
        />
      )}
      {moving && cfg && (
        <MoveCameraModal
          from={moving}
          host={hostOf(cfg.cameras.find((c) => c.court_key === moving)?.rtsp ?? "")}
          cfg={cfg}
          courts={courts}
          venueId={device.venue_id}
          courtName={courtName}
          onClose={() => setMoving(null)}
          onApply={(to, withButtons) => {
            moveCamera(moving, to, withButtons);
            setMoving(null);
          }}
        />
      )}
    </div>
  );
}

function MoveCameraModal({
  from,
  host,
  cfg,
  courts,
  venueId,
  courtName,
  onClose,
  onApply,
}: {
  from: string;
  host: string;
  cfg: Cfg;
  courts: VenueDetail["courts"];
  venueId: string;
  courtName: (key: string) => string;
  onClose: () => void;
  onApply: (to: string, withButtons: boolean) => void;
}) {
  const qc = useQueryClient();
  const [to, setTo] = useState("");
  const [newName, setNewName] = useState("");
  const [withButtons, setWithButtons] = useState(false);
  const options = courts.filter((c) => c.public_key !== from);
  const occupant = (key: string) => cfg.cameras.find((c) => c.court_key === key);
  const fromButtons = cfg.buttons.filter((b) => b.court_key === from);
  const target = to && to !== "__new" ? occupant(to) : undefined;
  const create = useMutation({
    mutationFn: () => adminFetch<{ id: string; public_key: string }>(`/venues/${venueId}/courts`, "POST", { name: newName.trim() }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ["venue", venueId] });
      onApply(r.public_key, withButtons);
    },
  });
  const apply = () => (to === "__new" ? create.mutate() : onApply(to, withButtons));

  return (
    <Modal
      open
      onClose={onClose}
      title="Mudar câmera de quadra"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" disabled={!to || (to === "__new" && !newName.trim())} loading={create.isPending} onClick={apply}>
            {target ? "Trocar as câmeras" : "Mudar de quadra"}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-zinc-400">
        Câmera <span className="font-mono text-zinc-200">{host || "sem RTSP"}</span>, hoje na quadra{" "}
        <strong className="text-white">{courtName(from)}</strong>. Vale depois de “Gravar na Pi”.
      </p>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-xs font-semibold text-zinc-400">Levar pra quadra</legend>
        {options.map((c) => {
          const occ = occupant(c.public_key);
          return (
            <label key={c.id} className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${to === c.public_key ? "border-white/50 bg-white/5" : "border-line"}`}>
              <input type="radio" name="to" checked={to === c.public_key} onChange={() => setTo(c.public_key)} />
              <span className="flex-1 font-semibold text-zinc-100">{c.name}</span>
              {occ ? (
                <span className="text-xs text-amber-300">
                  tem a câmera <span className="font-mono">{hostOf(occ.rtsp)}</span> → troca
                </span>
              ) : (
                <span className="text-xs text-zinc-500">sem câmera</span>
              )}
            </label>
          );
        })}
        <label className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${to === "__new" ? "border-white/50 bg-white/5" : "border-line"}`}>
          <input type="radio" name="to" checked={to === "__new"} onChange={() => setTo("__new")} />
          <span className="font-semibold text-zinc-100">Nova quadra</span>
          {to === "__new" && (
            <input className={`${inputCls} ml-auto max-w-56 py-1`} placeholder="Nome da quadra" value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus />
          )}
        </label>
      </fieldset>

      <label className="mt-4 flex items-start gap-2 text-sm text-zinc-300">
        <input type="checkbox" className="mt-1" checked={withButtons} onChange={(e) => setWithButtons(e.target.checked)} />
        <span>
          Levar os botões RF junto{fromButtons.length ? ` (${fromButtons.map((b) => b.rf).join(", ")})` : ""}
          <span className="block text-xs text-zinc-500">
            O controle fica na quadra, então normalmente ele não muda. Marque só se o botão também estava cadastrado na quadra errada.
          </span>
        </span>
      </label>
      {to && !target && !withButtons && fromButtons.length > 0 && (
        <p className="mt-3 text-xs text-amber-300">
          A quadra {courtName(from)} fica sem câmera: o botão dela não vai gerar replay até ter uma câmera de novo.
        </p>
      )}
      {create.error && (
        <div className="mt-3">
          <ErrorNote>{errorText(create.error)}</ErrorNote>
        </div>
      )}
    </Modal>
  );
}
