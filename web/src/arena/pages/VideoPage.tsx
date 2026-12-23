import { useMutation, useQuery, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import { Camera, Check, ChevronRight, CircleAlert, ImagePlus, Loader2, Plus, RotateCcw, Trash2, WifiOff } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { blurOf, BLUR_AT, MAX_ZOOM, windowOf, type Crop } from "../../shared/crop";
import { ago, whenBrt } from "../../shared/format";
import { boxOf, FRAMES, type Box, type ReplayFormat, type Sponsor } from "../../shared/sponsors";
import { ApiError, errorText, get, portalFetch, type VideoCourt, type VideoData } from "../api";
import { useMe } from "../ArenaLayout";
import { ArenaLogoEditor } from "../image/ArenaLogoEditor";
import { toBase64 } from "../image/art";
import { ImageEditor } from "../image/ImageEditor";
import { FilePick, LoadFailed, Note, Panel, Pill, pillCls, Segmented, Setting, Slider, Switch, Title } from "../ui";
import { CornerPicker, FrameStage, isFree, MAX_W, MIN_W, OverlayStage, resizeBox, shownBox, usePhoto } from "../video/stage";

/*
 * Como o replay sai: enquadrar a câmera, a logo da arena e os patrocinadores, tudo em cima da foto de agora.
 * Enquadramento e formato são por quadra e passam pela caixa do Loop (até 1 min); posição das logos é uma por
 * formato, vale pra todas as quadras e salva na hora.
 */

type Tab = "enquadrar" | "logo" | "patrocinio";
const TABS = [
  { id: "enquadrar", label: "Enquadrar" },
  { id: "logo", label: "Logo" },
  { id: "patrocinio", label: "Patrocínio" },
] as const;
const FORMATS = [
  { id: "16:9", label: "Deitado" },
  { id: "9:16", label: "Em pé" },
] as const;

type Frame = { crop: Crop; format: ReplayFormat };
type Boxes = Record<ReplayFormat, Record<string, Box>>;
const NO_BOXES: Boxes = { "9:16": {}, "16:9": {} };
const CENTER: Crop = { x: 0.5, y: 0.5, zoom: 1 };
const active = (s: string) => s === "pending" || s === "sent";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const sameFrame = (a: Frame, b: Frame) => a.format === b.format && a.crop.x === b.crop.x && a.crop.y === b.crop.y && a.crop.zoom === b.crop.zoom;
const sameBox = (a: Box, b: Box) => Math.abs(a.x - b.x) < 0.0015 && Math.abs(a.y - b.y) < 0.0015 && Math.abs(a.w - b.w) < 0.0015;

export function VideoPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const video = useQuery({
    queryKey: ["video"],
    queryFn: () => get<VideoData>("/video"),
    staleTime: 5_000,
    refetchInterval: (q) => {
      const d = q.state.data;
      return d?.online && (d.reading || d.shooting || d.saves.some((s) => active(s.status))) ? 2_500 : false;
    },
  });
  const sponsors = useQuery({ queryKey: ["sponsors"], queryFn: () => get<{ sponsors: Sponsor[] }>("/sponsors") });

  // ao abrir: pede foto e ajuste atuais, se os que temos estão velhos
  const shoot = useMutation({
    mutationFn: (photo: boolean) => portalFetch("/video/refresh", "POST", { photo }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["video"] }),
  });
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    shoot.mutate(false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- mudanças ainda não salvas */
  const [frames, setFrames] = useState<Record<string, Frame>>({});
  const [boxes, setBoxes] = useState<Boxes>(NO_BOXES);
  const [sent, setSent] = useState<{ ids: string[]; frames: Record<string, Frame> } | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);

  const data = video.data;
  const list = sponsors.data?.sponsors ?? [];
  const dirtyFrames = Object.entries(frames).filter(([id, f]) => {
    const co = data?.courts.find((c) => c.id === id);
    return co && !sameFrame(f, co);
  });
  const dirtyBoxes = (["9:16", "16:9"] as const).flatMap((format) => {
    const items = list.flatMap((s) => {
      const b = boxes[format][s.id];
      return b && !sameBox(b, boxOf(s, FRAMES[format])) ? [{ ...b, sort: s.sort }] : [];
    });
    return items.length ? [{ format, items }] : [];
  });
  const dirty = dirtyFrames.length + dirtyBoxes.length > 0;

  /** Gravar enquadramento parte da configuração lida há pouco; se está velha, pede de novo e espera. */
  async function putFrame(id: string, f: Frame) {
    const put = () => portalFetch<{ id: string }>(`/video/courts/${id}`, "PUT", f);
    try {
      return await put();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "stale_config")) throw e;
      await portalFetch("/video/refresh", "POST", {});
      for (let i = 0; i < 30; i++) {
        await wait(2_500);
        const v = await get<VideoData>("/video");
        if (v.courts.find((c) => c.id === id)?.ready) return put();
      }
      throw e;
    }
  }

  const save = useMutation({
    mutationFn: async () => {
      for (const l of dirtyBoxes) await portalFetch("/sponsors/layout", "PUT", l);
      const ids: string[] = [];
      for (const [id, f] of dirtyFrames) ids.push((await putFrame(id, f)).id);
      return { ids, frames: Object.fromEntries(dirtyFrames) };
    },
    onMutate: () => setSaid(null),
    onSuccess: async (r) => {
      await Promise.all([qc.invalidateQueries({ queryKey: ["video"] }), qc.invalidateQueries({ queryKey: ["sponsors"] })]);
      setFrames({});
      setBoxes(NO_BOXES);
      if (r.ids.length) setSent(r);
      else setSaid({ ok: true, text: "Salvo. Vale pros próximos replays." });
    },
    onError: () => void qc.invalidateQueries({ queryKey: ["sponsors"] }),
  });

  // acompanha o enquadramento até a câmera confirmar
  useEffect(() => {
    if (!sent || !data) return;
    const st = sent.ids.map((id) => data.saves.find((s) => s.id === id)?.status ?? "pending");
    if (st.some(active)) return;
    if (st.every((s) => s === "done")) setSaid({ ok: true, text: "Salvo. Vale pros próximos replays." });
    else {
      setFrames((f) => ({ ...sent.frames, ...f })); // devolve o que a pessoa tinha feito
      setSaid({ ok: false, text: "A câmera não confirmou a mudança. Tente salvar de novo." });
    }
    setSent(null);
  }, [sent, data]);
  useEffect(() => {
    if (!said?.ok) return;
    const t = setTimeout(() => setSaid(null), 4_500);
    return () => clearTimeout(t);
  }, [said]);

  if (!data) {
    return (
      <>
        <Title>Vídeo</Title>
        {video.isError ? (
          <LoadFailed onRetry={() => void video.refetch()} />
        ) : (
          <div role="status" aria-label="Carregando" className="flex flex-col gap-4">
            <div className="skeleton h-11 rounded-full" />
            <div className="skeleton aspect-video rounded-2xl" />
            <div className="skeleton h-13 rounded-full" />
          </div>
        )}
      </>
    );
  }
  if (!data.installed || !data.courts.length) {
    return (
      <>
        <Title>Vídeo</Title>
        <Panel className="px-5 py-10 text-center">
          <p className="font-bold">Nenhuma câmera instalada ainda</p>
          <p className="mt-1 text-[15px] text-zinc-400">Depois da instalação você enquadra a câmera e coloca a sua logo por aqui.</p>
        </Panel>
      </>
    );
  }

  const court = data.courts.find((c) => c.id === params.get("quadra")) ?? data.courts.find((c) => c.camera) ?? data.courts[0];
  const tab = TABS.find((t) => t.id === params.get("aba"))?.id ?? "enquadrar";
  const go = (p: { quadra?: string; aba?: Tab }) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(p)) next.set(k, v);
    setParams(next, { replace: true, preventScrollReset: true });
  };

  return (
    <>
      <Title>Vídeo</Title>
      {data.courts.length > 1 && (
        <div role="group" aria-label="Escolher a quadra" className="no-scrollbar -mx-4 mb-4 flex gap-1 overflow-x-auto px-4 md:mx-0 md:px-0">
          {data.courts.map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={c.id === court.id}
              onClick={() => go({ quadra: c.id })}
              className={`min-h-11 shrink-0 touch-manipulation rounded-full px-4 text-[15px] font-bold whitespace-nowrap transition-colors ${c.id === court.id ? "bg-surface-2 text-white" : "text-zinc-400 hover:text-white"}`}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      <CourtVideo
        key={court.id}
        data={data}
        court={court}
        tab={tab}
        onTab={(aba) => go({ aba })}
        frame={frames[court.id] ?? { crop: court.crop, format: court.format }}
        onFrame={(f) => setFrames((all) => ({ ...all, [court.id]: f }))}
        list={list}
        boxes={boxes}
        onBox={(format, b) => setBoxes((all) => ({ ...all, [format]: { ...all[format], [b.id]: b } }))}
        shoot={shoot}
      />

      {(dirty || save.isPending || sent || said) && (
        <div className="animate-rise-in sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-20 mt-5 rounded-[1.75rem] bg-surface-2 p-2 shadow-[0_8px_30px_rgba(10,11,12,0.7)] md:bottom-4 md:max-w-md">
          <div className="flex flex-col gap-2">
            {save.error && dirty && <Note>{errorText(save.error)}</Note>}
            {(sent || (said && !(said.ok && dirty))) && !save.isPending && (
              <p role="status" className="flex min-h-11 items-center gap-2.5 px-3 text-[15px] font-semibold">
                {sent ? <Loader2 className="size-5 shrink-0 animate-spin" /> : said!.ok ? <Check className="size-5 shrink-0 text-[#4fd68e]" /> : <CircleAlert className="size-5 shrink-0 text-red-300" />}
                {sent ? "Enviando pra câmera. Leva até 1 minuto." : said!.text}
              </p>
            )}
            {(dirty || save.isPending) && (
              <div className="flex gap-3">
                <Pill variant="primary" className="flex-1" loading={save.isPending} disabled={Boolean(sent)} onClick={() => save.mutate()}>
                  {save.isPending ? "Salvando" : "Salvar"}
                </Pill>
                <button
                  type="button"
                  aria-label="Desfazer mudanças"
                  disabled={save.isPending}
                  onClick={() => {
                    setFrames({});
                    setBoxes(NO_BOXES);
                    save.reset();
                    setSaid(null);
                  }}
                  className="flex size-12.5 shrink-0 touch-manipulation items-center justify-center rounded-full transition-colors hover:bg-white/10 disabled:opacity-45"
                >
                  <RotateCcw className="size-5" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function CourtVideo({
  data,
  court,
  tab,
  onTab,
  frame,
  onFrame,
  list,
  boxes,
  onBox,
  shoot,
}: {
  data: VideoData;
  court: VideoCourt;
  tab: Tab;
  onTab: (t: Tab) => void;
  frame: Frame;
  onFrame: (f: Frame) => void;
  list: Sponsor[];
  boxes: Boxes;
  onBox: (format: ReplayFormat, b: Box) => void;
  shoot: UseMutationResult<unknown, Error, boolean>;
}) {
  const photo = usePhoto(court.photo?.url ?? null, court.rotation);
  const { format, crop } = frame;
  const logo = list.find((s) => s.kind === "logo");
  const partners = list.filter((s) => s.kind !== "logo");
  const [picked, setPicked] = useState<string | null>(null);
  const partner = partners.find((s) => s.id === picked && s.active) ?? partners.find((s) => s.active && s.image_url);
  const at = Object.fromEntries(list.map((s) => [s.id, boxes[format][s.id] ?? shownBox(boxOf(s, FRAMES[format]), s, format)]));

  const cams = data.courts.filter((c) => c.camera);
  const mixed = new Set(cams.map((c) => (c.id === court.id ? format : c.format))).size > 1;
  const reach = mixed ? `Vale pras quadras com replay ${format === "16:9" ? "deitado" : "em pé"}.` : "Vale pra todas as quadras.";

  /* ---- sem foto: diz por quê */
  const busy = shoot.isPending || data.reading || data.shooting;
  let empty: ReactNode;
  if (data.known && !court.camera) empty = <Empty icon={Camera} title="Essa quadra ainda não tem câmera ligada ao Loop" />;
  else if (!data.online) empty = <Empty icon={WifiOff} title="Sem foto da câmera" body="A caixa do Loop está sem sinal." />;
  else if (busy) {
    empty = (
      <div className="skeleton absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 text-center" role="status">
        <p className="font-bold">Buscando a foto da câmera</p>
        <p className="text-[15px] text-zinc-300">Pode levar até 1 minuto.</p>
      </div>
    );
  } else if (court.photo && !photo) empty = <div className="skeleton absolute inset-0" />;
  else {
    empty = (
      <Empty icon={Camera} title={court.photo_failed ? "A câmera não mandou a foto" : "Sem foto da câmera"}>
        <Pill size="sm" className="mt-3" onClick={() => shoot.mutate(true)}>
          Tentar de novo
        </Pill>
      </Empty>
    );
  }

  const win = photo && windowOf(photo.W, photo.H, crop, format);
  const free = photo && isFree(photo, crop, format);
  const blurred = photo && win && blurOf(win.h, photo.W, photo.H, court.rotation, court.stream_height, format) > BLUR_AT;
  const shown = (tab === "logo" ? [...partners, ...(logo ? [logo] : [])] : [...(logo ? [logo] : []), ...partners]).filter((s) => s.active);
  const hint =
    tab === "enquadrar"
      ? free
        ? "Arraste o quadro até pegar a jogada inteira."
        : "A imagem inteira aparece. Aproxime pra escolher uma parte."
      : tab === "logo"
        ? logo?.active
          ? "É assim que o replay sai. Arraste a logo."
          : "É assim que o replay sai."
        : partner
          ? "É assim que o replay sai. Arraste as logos."
          : "É assim que o replay sai.";

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:items-start lg:gap-8">
      <div>
        {!data.online && (
          <p className="mb-3 flex items-start gap-3 rounded-2xl bg-warn/12 px-4 py-3 text-[15px] text-amber-100">
            <WifiOff className="mt-0.5 size-5 shrink-0 text-warn" />
            <span>
              Sem sinal{data.last_seen_at ? ` desde ${whenBrt(data.last_seen_at)}` : ""}. O enquadramento só salva quando a caixa do Loop voltar.
            </span>
          </p>
        )}
        {tab === "enquadrar" ? (
          photo ? (
            <FrameStage photo={photo} crop={crop} format={format} court={court.name} onChange={(c) => onFrame({ ...frame, crop: c })} disabled={!data.online} />
          ) : (
            <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-surface">{empty}</div>
          )
        ) : (
          <OverlayStage
            photo={photo}
            crop={crop}
            format={format}
            items={shown}
            boxes={at}
            editable={(id) => (tab === "logo" ? id === logo?.id : id !== logo?.id)}
            selected={tab === "logo" ? (logo?.id ?? null) : (partner?.id ?? null)}
            onSelect={(id) => setPicked(id)}
            onChange={(b) => onBox(format, b)}
          />
        )}
        {(tab === "enquadrar" ? photo && data.online : true) && <p className="mt-2.5 text-center text-[15px] text-zinc-400">{hint}</p>}
      </div>

      <div className="mt-3 lg:mt-0">
        <Segmented big label="O que ajustar" options={TABS} value={tab} onChange={onTab} />
        <div className="mt-3 flex flex-col gap-1">
          {tab === "enquadrar" && court.camera && (
            <>
              <Slider
                label="Zoom"
                min={1}
                max={MAX_ZOOM}
                step={0.05}
                value={crop.zoom}
                text={`${crop.zoom.toFixed(1).replace(".", ",")}x`}
                disabled={!data.online || !photo}
                onChange={(zoom) => onFrame({ ...frame, crop: { ...crop, zoom } })}
              />
              {blurred && <Note tone="amber">Com esse zoom a imagem perde nitidez.</Note>}
              <Setting label="Formato do replay">
                <Segmented
                  label="Formato do replay"
                  options={FORMATS}
                  value={format}
                  // recorte é por formato: ao trocar, volta pro centro
                  onChange={(f) => f !== format && data.online && onFrame(f === court.format ? { crop: court.crop, format: f } : { crop: CENTER, format: f })}
                />
              </Setting>
              <button
                type="button"
                disabled={!data.online || busy}
                onClick={() => shoot.mutate(true)}
                className="flex min-h-13 touch-manipulation items-center justify-between gap-4 text-left disabled:opacity-50"
              >
                <span>
                  <span className="block font-semibold">{busy && photo ? "Tirando outra foto" : "Tirar outra foto da câmera"}</span>
                  {court.photo && <span className="block text-[13px] text-zinc-400">Essa foi tirada {ago(court.photo.at)}</span>}
                </span>
                {busy ? <Loader2 className="size-5.5 animate-spin text-zinc-300" /> : <Camera className="size-5.5 text-zinc-300" />}
              </button>
              {court.paused && <Note tone="amber">Essa câmera está em pausa. O ajuste vale quando ela voltar a gravar.</Note>}
            </>
          )}
          {tab === "logo" && <LogoTab logo={logo} box={logo ? at[logo.id] : null} format={format} reach={reach} onBox={(b) => onBox(format, b)} photo={photo?.url ?? null} />}
          {tab === "patrocinio" && <PartnersTab partners={partners} selected={partner ?? null} onSelect={setPicked} box={partner ? at[partner.id] : null} format={format} reach={reach} onBox={(b) => onBox(format, b)} />}
        </div>
      </div>
    </div>
  );
}

function Empty({ icon: Icon, title, body, children }: { icon: typeof Camera; title: string; body?: string; children?: ReactNode }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 text-center">
      <Icon className="mb-1.5 size-7 text-zinc-400" />
      <p className="font-bold">{title}</p>
      {body && <p className="text-[15px] text-zinc-400">{body}</p>}
      {children}
    </div>
  );
}

const refreshSponsors = (qc: ReturnType<typeof useQueryClient>) => qc.invalidateQueries({ queryKey: ["sponsors"] });

/** Liga/desliga no replay: vale na hora, sem passar pelo Salvar. */
function useToggle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; active: boolean }) => portalFetch(`/sponsors/${v.id}`, "PATCH", { active: v.active }),
    onMutate: (v) => {
      const before = qc.getQueryData<{ sponsors: Sponsor[] }>(["sponsors"]);
      if (before) qc.setQueryData(["sponsors"], { sponsors: before.sponsors.map((s) => (s.id === v.id ? { ...s, active: v.active } : s)) });
      return before;
    },
    onError: (_e, _v, before) => before && qc.setQueryData(["sponsors"], before),
    onSettled: () => void refreshSponsors(qc),
  });
}

function LogoTab({ logo, box, format, reach, onBox, photo }: { logo: Sponsor | undefined; box: Box | null; format: ReplayFormat; reach: string; onBox: (b: Box) => void; photo: string | null }) {
  const me = useMe().data!;
  const [editing, setEditing] = useState<{ file: Blob | null } | null>(null);
  const toggle = useToggle();
  const editor = editing && <ArenaLogoEditor file={editing.file} photo={photo} onClose={() => setEditing(null)} />;

  if (!logo || !box) {
    return (
      <div className="flex flex-col items-start gap-3 pt-1">
        <p className="text-[15px] text-zinc-300">
          {me.brand.logo_url ? "A logo da arena ainda não está no vídeo. Ajuste o recorte e ela entra nos próximos replays." : "Coloque a logo da arena no canto de cada replay. Ela aparece também na página e no cartaz do QR."}
        </p>
        {me.brand.logo_url ? (
          <Pill variant="primary" onClick={() => setEditing({ file: null })}>
            Ajustar a logo
          </Pill>
        ) : (
          <FilePick className={pillCls("primary")} onFile={(file) => setEditing({ file })}>
            <ImagePlus className="size-4.5" /> Enviar logo
          </FilePick>
        )}
        {editor}
      </div>
    );
  }
  return (
    <>
      <Slider
        label="Tamanho"
        min={MIN_W[format]}
        max={MAX_W[format]}
        step={0.01}
        value={box.w}
        text={`${Math.round(box.w * 100)}%`}
        disabled={!logo.active}
        onChange={(w) => onBox(resizeBox(box, logo, format, w))}
      />
      <Setting label="Canto" hint={reach}>
        <CornerPicker box={box} item={logo} format={format} onPick={onBox} />
      </Setting>
      <Setting label="Mostrar no replay">
        <Switch label="Mostrar a logo no replay" checked={logo.active} onChange={(active) => toggle.mutate({ id: logo.id, active })} />
      </Setting>
      <button type="button" onClick={() => setEditing({ file: null })} className="flex min-h-12 touch-manipulation items-center justify-between gap-4 text-left font-semibold">
        Ajustar o recorte <ChevronRight className="size-5 text-zinc-400" />
      </button>
      <FilePick onFile={(file) => setEditing({ file })} className="flex min-h-12 touch-manipulation items-center justify-between gap-4 rounded-lg text-left font-semibold">
        Trocar a imagem <ImagePlus className="size-5 text-zinc-400" />
      </FilePick>
      {toggle.error && <Note>{errorText(toggle.error)}</Note>}
      {editor}
    </>
  );
}

function PartnersTab({
  partners,
  selected,
  onSelect,
  box,
  format,
  reach,
  onBox,
}: {
  partners: Sponsor[];
  selected: Sponsor | null;
  onSelect: (id: string) => void;
  box: Box | null;
  format: ReplayFormat;
  reach: string;
  onBox: (b: Box) => void;
}) {
  const qc = useQueryClient();
  const toggle = useToggle();
  const [editing, setEditing] = useState<{ file: Blob; swap: Sponsor | null } | null>(null);
  const [name, setName] = useState("");
  const remove = useMutation({ mutationFn: (id: string) => portalFetch(`/sponsors/${id}`, "DELETE"), onSuccess: () => refreshSponsors(qc) });
  const error = toggle.error ?? remove.error;

  return (
    <>
      {selected && box && (
        <Slider
          label="Tamanho"
          min={MIN_W[format]}
          max={MAX_W[format]}
          step={0.01}
          value={box.w}
          text={`${Math.round(box.w * 100)}%`}
          onChange={(w) => onBox(resizeBox(box, selected, format, w))}
        />
      )}
      {partners.length ? (
        <>
          <Panel className="mt-1 divide-y divide-line">
            {partners.map((s) => (
              <div key={s.id} className={`flex items-center gap-1 pr-3 ${selected?.id === s.id ? "bg-white/[0.05]" : ""}`}>
                <button
                  type="button"
                  aria-pressed={selected?.id === s.id}
                  disabled={!s.active}
                  onClick={() => onSelect(s.id)}
                  className="flex min-h-16 min-w-0 flex-1 touch-manipulation items-center gap-3 py-2 pl-4 text-left"
                >
                  <span className="flex h-11 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-2">
                    {s.image_url ? <img src={s.image_url} alt="" className="max-h-10 max-w-15 object-contain" /> : <ImagePlus className="size-5 text-zinc-500" />}
                  </span>
                  <span className={`min-w-0 flex-1 truncate font-bold ${s.active ? "" : "text-zinc-400"}`}>{s.name}</span>
                </button>
                <FilePick onFile={(file) => setEditing({ file, swap: s })} className="flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/5 hover:text-white">
                  <span className="sr-only">Trocar a imagem de {s.name}</span>
                  <ImagePlus className="size-5" />
                </FilePick>
                <button
                  type="button"
                  aria-label={`Apagar ${s.name}`}
                  onClick={() => window.confirm(`Apagar o patrocinador ${s.name}? Os replays já feitos continuam com a logo dele.`) && remove.mutate(s.id)}
                  className="mr-1 flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-red-500/15 hover:text-red-200"
                >
                  <Trash2 className="size-5" />
                </button>
                <Switch label={`Mostrar ${s.name} no replay`} checked={s.active} onChange={(active) => toggle.mutate({ id: s.id, active })} />
              </div>
            ))}
          </Panel>
          <p className="mt-2 text-[13px] text-zinc-400">{reach} Também aparecem embaixo do replay, na página.</p>
        </>
      ) : (
        <p className="pt-1 text-[15px] text-zinc-300">Mostre os patrocinadores da arena dentro de cada replay. Eles aparecem também na página, embaixo do vídeo.</p>
      )}
      <FilePick
        className={`${pillCls(partners.length ? "dark" : "primary")} mt-2 self-start`}
        onFile={(file) => {
          setName("");
          setEditing({ file, swap: null });
        }}
      >
        <Plus className="size-5" /> Adicionar patrocinador
      </FilePick>
      {error && <Note>{errorText(error)}</Note>}

      {editing && (
        <ImageEditor
          title={editing.swap ? editing.swap.name : "Novo patrocinador"}
          image={editing.file}
          confirmLabel={editing.swap ? "Trocar imagem" : "Adicionar"}
          canSave={Boolean(editing.swap || name.trim())}
          errorOf={(e) => (e instanceof Error && e.message === "image_too_large" ? "Imagem grande demais. Tente uma menor." : errorText(e))}
          onClose={() => setEditing(null)}
          extra={
            !editing.swap && (
              <label className="mt-2 flex flex-col gap-2">
                <span className="font-semibold">Nome do patrocinador</span>
                <input
                  value={name}
                  maxLength={60}
                  onChange={(e) => setName(e.target.value)}
                  className="min-h-12 rounded-xl bg-surface px-4 text-base outline-none placeholder:text-zinc-500 focus-visible:ring-2 focus-visible:ring-white"
                  placeholder="Açaí do Zé"
                />
              </label>
            )
          }
          onSave={async ({ png }) => {
            const image = { type: "image/png", data_base64: await toBase64(png) };
            if (editing.swap) await portalFetch(`/sponsors/${editing.swap.id}/image`, "PUT", image);
            else onSelect((await portalFetch<{ id: string }>("/sponsors", "POST", { name: name.trim(), image })).id);
            await refreshSponsors(qc);
            setEditing(null);
          }}
        />
      )}
    </>
  );
}
