import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Logo } from "../../components/Logo";
import { get, errorText, portalUpload, type HomeData } from "../api";
import { useMe } from "../ArenaLayout";
import { exportSource } from "./art";
import { ImageEditor } from "./ImageEditor";

/** Logo da arena: `file` = imagem nova; null = reajustar a que já está lá. */
export function ArenaLogoEditor({ file, photo, onClose }: { file: Blob | null; photo?: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const me = useMe().data!;
  const [image, setImage] = useState<Blob | null>(file);
  const [failed, setFailed] = useState(false);
  const old = !file;

  // reajustar: abre a imagem original (ou a própria logo, se for de antes do recorte existir)
  useEffect(() => {
    if (file) return;
    const src = me.logo_source ? "/portal/branding/logo/source" : me.brand.logo_url;
    if (!src) return setFailed(true);
    fetch(src, { credentials: "same-origin" })
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error("logo"))))
      .then(setImage)
      .catch(() => setFailed(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (failed) onClose();
  }, [failed]); // eslint-disable-line react-hooks/exhaustive-deps

  const name = me.brand.name;
  // fundo do exemplo "Replay": a foto que já está na tela ou a capa do último replay
  const home = useQuery({ queryKey: ["home", 1], queryFn: () => get<HomeData>("/home?days=1"), staleTime: 60_000, enabled: !photo });
  const bg = photo ?? home.data?.courts.find((c) => c.thumb_url)?.thumb_url ?? null;
  const preview = useCallback(
    (url: string) => (
      <div className="grid grid-cols-3 gap-3 text-center text-[13px] text-zinc-400">
        <figure>
          <div className="flex h-24 flex-col items-center justify-center gap-1.5 overflow-hidden rounded-2xl bg-surface px-2">
            <img src={url} alt="" className="h-9 max-w-full object-contain" />
            <span className="font-display w-full truncate text-[15px] text-white">{name}</span>
          </div>
          <figcaption className="mt-1.5">Página da arena</figcaption>
        </figure>
        <figure>
          <div className="relative h-24 overflow-hidden rounded-2xl bg-surface-2">
            {bg && <img src={bg} alt="" className="absolute inset-0 size-full object-cover" />}
            <img src={url} alt="" className="absolute top-2 right-2 h-7 max-w-[60%] object-contain object-right" />
          </div>
          <figcaption className="mt-1.5">Replay</figcaption>
        </figure>
        <figure>
          <div className="flex h-24 flex-col overflow-hidden rounded-2xl bg-paper">
            <div className="flex h-10 items-center justify-between gap-1 bg-ink px-2">
              <Logo className="h-4 shrink-0" />
              <img src={url} alt="" className="h-7 max-w-[55%] object-contain object-right" />
            </div>
            <span className="font-display flex flex-1 items-center justify-center text-sm text-ink">Quadra</span>
          </div>
          <figcaption className="mt-1.5">Cartaz do QR</figcaption>
        </figure>
      </div>
    ),
    [name, bg],
  );

  if (!image) return null;
  return (
    <ImageEditor
      title="Ajustar logo"
      image={image}
      initial={old && me.logo_source ? me.logo_edit : null}
      confirmLabel="Usar esta logo"
      errorOf={(e) => (e instanceof Error && e.message === "image_too_large" ? "Imagem grande demais. Tente uma menor." : errorText(e))}
      onClose={onClose}
      preview={preview}
      onSave={async ({ png, edit, art }) => {
        if (!old || !me.logo_source) await portalUpload("/branding/logo/source", await exportSource(art));
        await portalUpload(`/branding/logo?edit=${encodeURIComponent(JSON.stringify(edit))}`, png);
        await Promise.all([qc.fetchQuery({ queryKey: ["me"], queryFn: () => get("/me"), staleTime: 0 }), qc.invalidateQueries({ queryKey: ["sponsors"] })]);
        onClose();
      }}
    />
  );
}
