import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ImagePlus, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Badge, Button, ErrorNote, Field, inputCls, Modal } from "./ui";

/*
 * Patrocinadores da arena + editor de layout (onde cada logo aparece no replay), um layout por formato:
 * 9:16 (540x960, x/y/w) e 16:9 (1280x720, x16/y16/w16) — cada câmera grava num dos dois.
 * Usado no painel (/painel-novo › arena › Patrocinadores); o portal da arena tem a tela dele (arena/pages/VideoPage)
 * e aproveita daqui os tipos e as contas de posição.
 */

export type Sponsor = {
  id: string;
  name: string;
  /** "logo" = a logo da própria arena no vídeo: a imagem dela se troca na marca, não aqui. */
  kind?: "sponsor" | "logo";
  image_url: string | null;
  image_w: number | null;
  image_h: number | null;
  x: number;
  y: number;
  w: number;
  x16: number;
  y16: number;
  w16: number;
  active: boolean;
  sort: number;
};

export type ReplayFormat = "9:16" | "16:9";
export type Frame = { W: number; H: number; k: number; fx: "x" | "x16"; fy: "y" | "y16"; fw: "w" | "w16" };
/** k = escala das larguras prontas (o mesmo logo ocupa menos fração do quadro deitado). */
export const FRAMES: Record<ReplayFormat, Frame> = {
  "9:16": { W: 540, H: 960, k: 1, fx: "x", fy: "y", fw: "w" },
  "16:9": { W: 1280, H: 720, k: 0.45, fx: "x16", fy: "y16", fw: "w16" },
};
export const boxOf = (s: Sponsor, f: Frame): Box => ({ id: s.id, x: s[f.fx], y: s[f.fy], w: s[f.fw] });

export type SponsorApi = {
  key: unknown[];
  list: () => Promise<{ sponsors: Sponsor[] }>;
  create: (body: { name: string; image?: { type: string; data_base64: string } }) => Promise<{ id: string }>;
  image: (id: string, body: { type: string; data_base64: string }) => Promise<unknown>;
  patch: (id: string, body: Partial<Pick<Sponsor, "name" | "active" | "x" | "y" | "w" | "sort">>) => Promise<unknown>;
  layout: (items: { id: string; x: number; y: number; w: number; sort: number }[], format: ReplayFormat) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
};

const MAX_BYTES = 500_000;
const ERR: Record<string, string> = {
  image_too_large: "Imagem grande demais (máx. 500 KB).",
  invalid_image: "Use PNG ou JPEG (PNG com fundo transparente fica melhor).",
  too_many_sponsors: "Limite de 12 patrocinadores por arena.",
  name_required: "Dê um nome ao patrocinador.",
};
export const sponsorError = (e: unknown) => {
  const code = (e as { code?: string })?.code ?? (e instanceof Error ? e.message : "");
  return ERR[code] ?? "Não deu certo. Tente de novo.";
};

async function fileToImage(file: File): Promise<{ type: string; data_base64: string }> {
  if (!["image/png", "image/jpeg"].includes(file.type)) throw Object.assign(new Error("invalid_image"), { code: "invalid_image" });
  if (file.size > MAX_BYTES) throw Object.assign(new Error("image_too_large"), { code: "image_too_large" });
  const data = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
  return { type: file.type, data_base64: data };
}

/** Altura (fração do quadro) a partir da largura e da proporção da imagem. */
export const hFrac = (s: Pick<Sponsor, "image_w" | "image_h"> & { w: number }, f: Frame = FRAMES["9:16"]) =>
  s.image_w && s.image_h ? (s.w * f.W * (s.image_h / s.image_w)) / f.H : 0.06;

export type Box = { id: string; x: number; y: number; w: number };

/** Posições prontas: o resto é ajuste fino arrastando. */
const PRESETS: { id: string; label: string; place: (list: Sponsor[], f: Frame) => Box[] }[] = [
  {
    id: "bottom",
    label: "Faixa embaixo",
    place: (list, f) => {
      const n = list.length;
      const w = Math.min(0.3 * f.k, 0.9 / n - 0.02);
      return list.map((s, i) => {
        const x = 0.05 + i * ((0.9 - w) / Math.max(1, n - 1));
        return { id: s.id, x: n === 1 ? (1 - w) / 2 : x, y: Math.min(0.97 - hFrac({ ...s, w }, f), 0.9), w };
      });
    },
  },
  {
    id: "top",
    label: "Faixa em cima",
    place: (list, f) => {
      const n = list.length;
      const w = Math.min(0.3 * f.k, 0.9 / n - 0.02);
      return list.map((s, i) => ({ id: s.id, x: n === 1 ? (1 - w) / 2 : 0.05 + i * ((0.9 - w) / Math.max(1, n - 1)), y: 0.03, w }));
    },
  },
  {
    id: "corners",
    label: "Cantos",
    place: (list, f) =>
      list.map((s, i) => {
        const w = 0.26 * f.k;
        const h = hFrac({ ...s, w }, f);
        const c = i % 4;
        return { id: s.id, x: c % 2 === 0 ? 0.03 : 0.97 - w, y: c < 2 ? 0.97 - h : 0.03, w };
      }),
  },
  {
    id: "stack",
    label: "Coluna à direita",
    place: (list, f) => {
      let y = 0.03;
      return list.map((s) => {
        const w = 0.22 * f.k;
        const box = { id: s.id, x: 0.97 - w, y, w };
        y = Math.min(0.95, y + hFrac({ ...s, w }, f) + 0.015);
        return box;
      });
    },
  },
];

export function SponsorsManager({
  api,
  confirm = async (title) => window.confirm(title),
  background,
}: {
  api: SponsorApi;
  confirm?: (title: string, body?: string) => Promise<boolean>;
  /** Quadro de um replay da arena, pra posicionar por cima do vídeo real. */
  background?: string | null;
}) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: api.key, queryFn: api.list });
  const refresh = () => qc.invalidateQueries({ queryKey: api.key });
  const [creating, setCreating] = useState(false);
  const patch = useMutation({ mutationFn: ({ id, body }: { id: string; body: Parameters<SponsorApi["patch"]>[1] }) => api.patch(id, body), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => api.remove(id), onSuccess: refresh });
  const swap = useMutation({
    mutationFn: async ({ id, file }: { id: string; file: File }) => api.image(id, await fileToImage(file)),
    onSuccess: refresh,
  });

  const sponsors = q.data?.sponsors ?? [];
  const shown = sponsors.filter((s) => s.active && s.image_url);
  const [format, setFormat] = useState<ReplayFormat>("9:16");

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-zinc-400">
              {sponsors.length ? `${shown.length} aparecendo no replay · ${sponsors.length} cadastrado(s)` : "Nenhum patrocinador ainda."}
            </p>
            <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
              <Plus className="size-3.5" /> Novo patrocinador
            </Button>
          </div>
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
            {sponsors.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <span className="flex h-10 w-16 shrink-0 items-center justify-center rounded-md bg-[repeating-conic-gradient(#2a2c30_0%_25%,#1c1d20_0%_50%)] bg-[length:12px_12px]">
                  {s.image_url ? <img src={s.image_url} alt="" className="max-h-9 max-w-14 object-contain" /> : <ImagePlus className="size-4 text-zinc-600" />}
                </span>
                <span className="min-w-[8rem] flex-1">
                  <span className="block text-sm font-semibold break-words text-white">{s.name}</span>
                  <span className="text-xs text-zinc-500">
                    {!s.image_url ? <span className="text-amber-300">sem imagem</span> : s.active ? "aparece no replay" : "pausado"}
                  </span>
                </span>
                <label className="flex items-center gap-1.5 text-xs text-zinc-300">
                  <input type="checkbox" checked={s.active} onChange={(e) => patch.mutate({ id: s.id, body: { active: e.target.checked } })} />
                  Ativo
                </label>
                {s.kind !== "logo" && (
                <label className="cursor-pointer rounded-lg px-2 py-1 text-xs font-semibold text-zinc-300 hover:bg-white/5">
                  {s.image_url ? "Trocar imagem" : "Enviar imagem"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) swap.mutate({ id: s.id, file: f });
                      e.target.value = "";
                    }}
                  />
                </label>
                )}
                {s.kind !== "logo" && (
                <button
                  type="button"
                  aria-label={`Apagar ${s.name}`}
                  className="rounded-lg p-1.5 text-zinc-500 hover:bg-red-500/10 hover:text-red-300"
                  onClick={async () => {
                    if (await confirm(`Apagar o patrocinador “${s.name}”?`, "Some dos próximos replays. Os replays já feitos continuam com o logo.")) remove.mutate(s.id);
                  }}
                >
                  <Trash2 className="size-4" />
                </button>
                )}
              </li>
            ))}
            {!sponsors.length && <li className="px-3 py-8 text-center text-sm text-zinc-500">Cadastre o primeiro: nome + logo (PNG transparente fica melhor).</li>}
          </ul>
          {(patch.error || remove.error || swap.error) && <ErrorNote>{sponsorError(patch.error ?? remove.error ?? swap.error)}</ErrorNote>}
          <p className="text-xs text-zinc-500">
            Os logos ficam gravados no vídeo (aparecem também quando baixam ou compartilham) e são mostrados embaixo do replay no site. Mudanças valem pros
            replays novos; a Pi pega em até 1 min.
          </p>
        </div>

        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-zinc-500">Layout do replay</span>
            <div role="tablist" aria-label="Formato do replay" className="inline-flex rounded-lg border border-line p-0.5">
              {(["9:16", "16:9"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  role="tab"
                  aria-selected={format === f}
                  onClick={() => setFormat(f)}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold ${format === f ? "bg-white text-ink" : "text-zinc-400 hover:text-white"}`}
                >
                  {f === "9:16" ? "Em pé (9:16)" : "Deitado (16:9)"}
                </button>
              ))}
            </div>
          </div>
          <p className="text-xs text-zinc-500">
            {format === "9:16"
              ? "Vale para as câmeras com replay em pé (o padrão)."
              : "Vale para as câmeras com replay deitado (16:9). Cada formato tem o seu layout."}
          </p>
          <LayoutEditor key={format} api={api} sponsors={shown} format={format} background={format === "9:16" ? background : null} onSaved={refresh} />
        </div>
      </div>

      {creating && <NewSponsorModal api={api} onClose={() => setCreating(false)} onSaved={refresh} />}
    </div>
  );
}

function NewSponsorModal({ api, onClose, onSaved }: { api: SponsorApi; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const save = useMutation({
    mutationFn: async () => api.create({ name: name.trim(), image: file ? await fileToImage(file) : undefined }),
    onSuccess: () => {
      onSaved();
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Novo patrocinador"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim() || !file} onClick={() => save.mutate()}>
            Salvar
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Nome">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Açaí do Zé" autoFocus />
        </Field>
        <Field label="Logo" hint="PNG ou JPEG até 500 KB. PNG com fundo transparente fica melhor sobre o vídeo.">
          <input type="file" accept="image/png,image/jpeg" className="text-sm text-zinc-300" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        {preview && (
          <div className="flex h-24 items-center justify-center rounded-xl bg-[repeating-conic-gradient(#2a2c30_0%_25%,#1c1d20_0%_50%)] bg-[length:16px_16px]">
            <img src={preview} alt="" className="max-h-20 max-w-[80%] object-contain" />
          </div>
        )}
        <p className="text-xs text-zinc-500">Ele entra na faixa de baixo; depois ajuste a posição no layout.</p>
        {save.error && <ErrorNote>{sponsorError(save.error)}</ErrorNote>}
      </div>
    </Modal>
  );
}

/** Quadro do replay (9:16 ou 16:9) com os logos: arrasta pra mover, puxa o canto pra mudar o tamanho. */
function LayoutEditor({
  api,
  sponsors,
  format,
  background,
  onSaved,
}: {
  api: SponsorApi;
  sponsors: Sponsor[];
  format: ReplayFormat;
  background?: string | null;
  onSaved: () => void;
}) {
  const f = FRAMES[format];
  const wide = format === "16:9";
  const stage = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = useState<Record<string, Box>>({});
  const [dirty, setDirty] = useState(false);
  const drag = useRef<{ id: string; mode: "move" | "size"; px: number; py: number; start: Box } | null>(null);
  const sig = sponsors.map((s) => `${s.id}:${s[f.fx]}:${s[f.fy]}:${s[f.fw]}`).join("|");
  useEffect(() => {
    if (dirty) return;
    setBoxes(Object.fromEntries(sponsors.map((s) => [s.id, boxOf(s, f)])));
  }, [sig, dirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () => api.layout(sponsors.map((s, i) => ({ ...(boxes[s.id] ?? boxOf(s, f)), id: s.id, sort: i })), format),
    onSuccess: () => {
      setDirty(false);
      onSaved();
    },
  });

  const clampBox = (b: Box, s: Sponsor): Box => {
    const w = Math.min(1, Math.max(wide ? 0.03 : 0.05, b.w));
    const h = hFrac({ ...s, w }, f);
    return { ...b, w, x: Math.min(1 - w, Math.max(0, b.x)), y: Math.min(1 - h, Math.max(0, b.y)) };
  };

  function onDown(e: ReactPointerEvent, s: Sponsor, mode: "move" | "size") {
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id: s.id, mode, px: e.clientX, py: e.clientY, start: boxes[s.id] ?? boxOf(s, f) };
  }
  function onMove(e: ReactPointerEvent) {
    const d = drag.current;
    const rect = stage.current?.getBoundingClientRect();
    if (!d || !rect) return;
    const s = sponsors.find((x) => x.id === d.id);
    if (!s) return;
    const dx = (e.clientX - d.px) / rect.width;
    const dy = (e.clientY - d.py) / rect.height;
    const next = d.mode === "move" ? { ...d.start, x: d.start.x + dx, y: d.start.y + dy } : { ...d.start, w: d.start.w + dx };
    setBoxes((b) => ({ ...b, [d.id]: clampBox(next, s) }));
    setDirty(true);
  }
  const onUp = () => {
    drag.current = null;
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-semibold text-zinc-500">Posição pronta:</span>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={!sponsors.length}
            className="rounded-full border border-line px-2.5 py-1 text-xs font-semibold text-zinc-300 hover:border-asfalto hover:text-white disabled:opacity-40"
            onClick={() => {
              setBoxes(Object.fromEntries(p.place(sponsors, f).map((b) => [b.id, clampBox(b, sponsors.find((s) => s.id === b.id)!)])));
              setDirty(true);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-start gap-4">
        <div
          ref={stage}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          className={`relative touch-none overflow-hidden rounded-2xl bg-zinc-800 ring-1 ring-line select-none ${
            wide ? "aspect-video w-[min(100%,480px)]" : "aspect-[9/16] w-[min(100%,300px)]"
          }`}
          style={background ? { backgroundImage: `url(${background})`, backgroundSize: "cover", backgroundPosition: "center" } : undefined}
        >
          {!background && <span className="absolute inset-0 flex items-center justify-center text-xs text-zinc-600">quadro do replay ({format})</span>}
          {/* onde o lance costuma estar: evite cobrir */}
          <span
            className={`pointer-events-none absolute rounded-xl border border-dashed border-white/25 ${
              wide ? "inset-x-[18%] top-[16%] bottom-[20%]" : "inset-x-[12%] top-[22%] bottom-[22%]"
            }`}
          />
          {sponsors.map((s) => {
            const b = boxes[s.id] ?? boxOf(s, f);
            return (
              <div
                key={s.id}
                onPointerDown={(e) => onDown(e, s, "move")}
                className="absolute cursor-move outline outline-1 outline-white/40 hover:outline-white"
                style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${hFrac({ ...s, w: b.w }, f) * 100}%` }}
                title={`${s.name} — arraste pra mover`}
              >
                {s.image_url && <img src={s.image_url} alt={s.name} draggable={false} className="pointer-events-none size-full object-contain" />}
                <span
                  onPointerDown={(e) => onDown(e, s, "size")}
                  className="absolute -right-1.5 -bottom-1.5 size-3.5 cursor-nwse-resize rounded-sm border border-ink bg-white"
                  title="Puxe pra mudar o tamanho"
                />
              </div>
            );
          })}
        </div>
        <div className="flex min-w-[10rem] flex-1 flex-col gap-2 text-xs text-zinc-500">
          <p>Arraste cada logo pra posicionar; puxe o quadradinho do canto pra mudar o tamanho.</p>
          <p>A área tracejada é onde o lance costuma aparecer: deixe os logos nas bordas.</p>
          {!sponsors.length && <Badge tone="amber">Nenhum patrocinador ativo com imagem</Badge>}
          <div className="mt-1 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
              Salvar layout
            </Button>
            {dirty && (
              <Button size="sm" variant="ghost" onClick={() => setDirty(false)}>
                <RotateCcw className="size-3.5" /> Descartar
              </Button>
            )}
          </div>
          {save.error && <ErrorNote>{sponsorError(save.error)}</ErrorNote>}
        </div>
      </div>
    </div>
  );
}
