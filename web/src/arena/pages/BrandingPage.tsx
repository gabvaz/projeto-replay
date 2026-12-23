import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, ImagePlus } from "lucide-react";
import { useState } from "react";
import { Logo } from "../../components/Logo";
import { BrandLogo, type Brand } from "../../shared/brand";
import { errorText, portalFetch, type Me } from "../api";
import { useMe } from "../ArenaLayout";
import { ArenaLogoEditor } from "../image/ArenaLogoEditor";
import { FilePick, Note, Panel, Pill, pillCls, Title } from "../ui";

/** Vermelho do Loop: o que vale quando a arena não escolhe cor (`null`). */
const DEFAULT_COLOR = "#ff3b2f";

export function BrandingPage() {
  const me = useMe();
  return me.data ? <BrandingForm me={me.data} /> : null;
}

/** Topo da página da arena e do cartaz do QR, com o que está sendo editado. */
function Preview({ brand }: { brand: Brand }) {
  return (
    <div className="flex flex-col gap-4">
      <figure>
        <div className="flex items-center gap-3 rounded-2xl bg-surface p-4">
          <BrandLogo brand={brand} className="h-11 w-auto max-w-24" />
          <p className="font-display min-w-0 flex-1 truncate text-2xl leading-tight">{brand.name}</p>
          <Logo className="h-7 shrink-0" />
        </div>
        <figcaption className="mt-2 text-[13px] text-zinc-400">Página da arena</figcaption>
      </figure>
      <figure>
        <div className="overflow-hidden rounded-2xl bg-paper text-ink">
          <div className="flex h-14 items-center justify-between gap-3 bg-[#0b0c0d] px-4 text-white">
            <Logo className="h-6 shrink-0" />
            <BrandLogo brand={brand} className="h-9 w-auto max-w-24" />
          </div>
          <div className="flex items-center gap-4 p-4">
            <span className="size-16 shrink-0 rounded-xl p-1.5" style={{ background: brand.color ?? DEFAULT_COLOR }}>
              <span className="block size-full rounded-md bg-white" />
            </span>
            <p className="font-display text-3xl leading-none">Quadra 1</p>
          </div>
        </div>
        <figcaption className="mt-2 text-[13px] text-zinc-400">Cartaz do QR</figcaption>
      </figure>
    </div>
  );
}

function BrandingForm({ me }: { me: Me }) {
  const qc = useQueryClient();
  const [name, setName] = useState(me.venue.public_name ?? "");
  const [color, setColor] = useState<string | null>(me.venue.brand_color);
  const [editing, setEditing] = useState<{ file: Blob | null } | null>(null);
  const [saved, setSaved] = useState(false);
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["me"] }), qc.invalidateQueries({ queryKey: ["sponsors"] })]);

  const save = useMutation({
    mutationFn: () => portalFetch("/branding", "PATCH", { public_name: name, brand_color: color }),
    onSuccess: async () => {
      await refresh();
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    },
  });
  const removeLogo = useMutation({ mutationFn: () => portalFetch("/branding/logo", "DELETE"), onSuccess: refresh });
  const dirty = name.trim() !== (me.venue.public_name ?? "") || color !== me.venue.brand_color;
  const error = save.error ?? removeLogo.error;
  const has = Boolean(me.brand.logo_url);

  return (
    <>
      <Title hint="Como os jogadores veem a sua arena na página, no replay e no cartaz.">Marca</Title>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:gap-12">
        <div className="flex flex-col gap-8">
          <section>
            <h2 className="mb-2.5 text-lg font-extrabold">Logo</h2>
            {has ? (
              <Panel className="p-4">
                <div className="flex h-36 items-center justify-center rounded-xl bg-[repeating-conic-gradient(#26282c_0%_25%,#1c1d20_0%_50%)] bg-[length:20px_20px]">
                  <img src={me.brand.logo_url!} alt="Logo da arena" className="max-h-28 max-w-[80%] object-contain" />
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <Pill variant="primary" size="sm" onClick={() => setEditing({ file: null })}>
                    Ajustar
                  </Pill>
                  <FilePick className={pillCls("dark", "sm")} onFile={(file) => setEditing({ file })}>
                    <ImagePlus className="size-4.5" /> Trocar
                  </FilePick>
                  <Pill
                    variant="quiet"
                    size="sm"
                    loading={removeLogo.isPending}
                    onClick={() => window.confirm("Tirar a logo da página, do cartaz e dos próximos replays?") && removeLogo.mutate()}
                  >
                    Tirar
                  </Pill>
                </div>
              </Panel>
            ) : (
              <FilePick
                onFile={(file) => setEditing({ file })}
                className="flex min-h-40 touch-manipulation flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-asfalto px-6 text-center transition-colors hover:border-white"
              >
                <ImagePlus className="size-7 text-zinc-300" />
                <span className="text-[17px] font-extrabold">Enviar logo</span>
                <span className="text-[15px] text-zinc-400">PNG ou JPG. Você recorta e tira o fundo na próxima tela.</span>
              </FilePick>
            )}
          </section>

          <label className="flex flex-col gap-2">
            <span className="text-lg font-extrabold">Nome</span>
            <input
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              placeholder={me.venue.name}
              className="min-h-12 rounded-xl bg-surface px-4 text-base outline-none placeholder:text-zinc-500 focus-visible:ring-2 focus-visible:ring-white"
            />
            <span className="text-[13px] text-zinc-400">Se deixar vazio, aparece {me.venue.name}.</span>
          </label>

          <section>
            <h2 className="mb-1 text-lg font-extrabold">Cor</h2>
            <p className="mb-3 text-[13px] text-zinc-400">Aparece em volta do QR, no cartaz.</p>
            <div role="group" aria-label="Cor da arena" className="flex flex-wrap gap-3">
              {[null, ...me.brand_colors].map((c, i) => (
                <button
                  key={c ?? "padrao"}
                  type="button"
                  aria-label={c ? `Cor ${i}` : "Vermelho do Loop"}
                  aria-pressed={color === c}
                  onClick={() => setColor(c)}
                  className={`flex size-11 touch-manipulation items-center justify-center rounded-full ${color === c ? "ring-2 ring-white ring-offset-3 ring-offset-ink" : ""}`}
                  style={{ background: c ?? DEFAULT_COLOR }}
                >
                  {color === c && <Check className="size-5 text-ink" strokeWidth={3} />}
                </button>
              ))}
            </div>
          </section>

          {error && <Note>{errorText(error)}</Note>}
          <Pill variant="primary" className="sm:self-start sm:px-10" loading={save.isPending} disabled={!dirty && !saved} onClick={() => save.mutate()}>
            {saved && <Check className="size-5" />}
            {saved ? "Salvo" : "Salvar nome e cor"}
          </Pill>
        </div>
        <Preview brand={{ name: name.trim() || me.venue.name, color, logo_url: me.brand.logo_url }} />
      </div>
      {editing && <ArenaLogoEditor file={editing.file} onClose={() => setEditing(null)} />}
    </>
  );
}
