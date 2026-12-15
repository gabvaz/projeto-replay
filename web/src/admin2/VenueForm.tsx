import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { adminFetch, ApiError, errorText, VENUE_STATUS_LABEL, type VenueStatus } from "../admin/api";
import { Button, ErrorNote, Field, inputCls, Modal } from "../shared/ui";
import { slugify, VENUE_KEY_RE } from "./types";

type Fields = {
  name: string;
  city: string;
  contact_name: string;
  contact_phone: string;
  contact_email: string;
  status: VenueStatus;
  notes: string;
};

const EMPTY: Fields = { name: "", city: "", contact_name: "", contact_phone: "", contact_email: "", status: "onboarding", notes: "" };

type Props = {
  onClose: () => void;
  /** Sem id = criar. */
  venueId?: string;
  initial?: Partial<Record<keyof Fields | "public_key", string | null>>;
  keyHistory?: { key: string }[];
  onSaved?: (id: string) => void;
};

/**
 * Formulário da arena (painel novo). Igual ao atual + o endereço público (/arenas/…):
 * ao editar, o endereço acompanha o nome até você mexer nele; o antigo continua funcionando (redireciona).
 */
export function VenueFormModal({ onClose, venueId, initial, keyHistory = [], onSaved }: Props) {
  const qc = useQueryClient();
  const [f, setF] = useState<Fields>(
    () => Object.fromEntries(Object.entries(EMPTY).map(([k, empty]) => [k, initial?.[k as keyof Fields] ?? empty])) as Fields,
  );
  const currentKey = initial?.public_key ?? "";
  const [key, setKey] = useState(currentKey);
  // o endereço segue o nome enquanto ele era o gerado do nome e ninguém editou o campo
  const [follow, setFollow] = useState(!currentKey || currentKey === slugify(initial?.name ?? ""));
  const set = (k: keyof Fields) => (e: { target: { value: string } }) => {
    const next = { ...f, [k]: e.target.value };
    setF(next);
    if (k === "name" && follow && venueId) setKey(slugify(e.target.value));
  };
  const keyChanged = Boolean(venueId) && key !== currentKey;
  const keyInvalid = keyChanged && !VENUE_KEY_RE.test(key);

  const save = useMutation({
    mutationFn: () =>
      venueId
        ? adminFetch<{ ok: true }>(`/venues/${venueId}`, "PATCH", keyChanged ? { ...f, public_key: key } : f).then(() => ({ id: venueId }))
        : adminFetch<{ id: string }>("/venues", "POST", f),
    onSuccess: ({ id }) => {
      void qc.invalidateQueries();
      onSaved?.(id);
      onClose();
    },
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={venueId ? "Editar arena" : "Nova arena"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" loading={save.isPending} disabled={!f.name.trim() || keyInvalid} onClick={() => save.mutate()}>
            Salvar
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label="Nome">
            <input className={inputCls} value={f.name} onChange={set("name")} placeholder="Arena Beach Recife" autoFocus />
          </Field>
        </div>
        <div className="sm:col-span-2">
          {venueId ? (
            <Field
              label="Endereço da arena"
              hint={
                keyChanged ? (
                  <span className={keyInvalid ? "text-red-300" : "text-amber-300"}>
                    {keyInvalid
                      ? "Use 3 a 32 caracteres: letras minúsculas, números e hífen."
                      : `O endereço antigo (/arenas/${currentKey}) continua funcionando e leva pro novo. QR das quadras não muda.`}
                  </span>
                ) : (
                  <>
                    {follow ? "Acompanha o nome da arena." : "Fixo (editado à mão)."}
                    {keyHistory.length > 0 && <> Endereços antigos que redirecionam: {keyHistory.map((h) => h.key).join(", ")}.</>}
                  </>
                )
              }
            >
              <div className="flex items-stretch overflow-hidden rounded-lg border border-line focus-within:border-white/40">
                <span className="flex items-center bg-surface-2 px-2.5 font-mono text-xs text-zinc-500">/arenas/</span>
                <input
                  className="min-w-0 flex-1 bg-ink px-3 py-2 font-mono text-sm text-white outline-none"
                  value={key}
                  onChange={(e) => {
                    setFollow(false);
                    setKey(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"));
                  }}
                />
                {!follow && slugify(f.name) !== key && slugify(f.name).length >= 3 && (
                  <button
                    type="button"
                    className="border-l border-line px-2.5 text-xs font-semibold text-zinc-400 hover:text-white"
                    onClick={() => {
                      setFollow(true);
                      setKey(slugify(f.name));
                    }}
                  >
                    Usar o nome
                  </button>
                )}
              </div>
            </Field>
          ) : (
            f.name.trim() && (
              <p className="text-xs text-zinc-500">
                Endereço: <span className="font-mono text-zinc-300">/arenas/{slugify(f.name) || "…"}</span> (gerado do nome; dá pra mudar depois)
              </p>
            )
          )}
        </div>
        <Field label="Cidade">
          <input className={inputCls} value={f.city} onChange={set("city")} placeholder="Recife/PE" />
        </Field>
        <Field label="Status">
          <select className={inputCls} value={f.status} onChange={set("status")}>
            {Object.entries(VENUE_STATUS_LABEL).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Contato">
          <input className={inputCls} value={f.contact_name} onChange={set("contact_name")} placeholder="Nome do responsável" />
        </Field>
        <Field label="WhatsApp">
          <input className={inputCls} value={f.contact_phone} onChange={set("contact_phone")} placeholder="(81) 9…" inputMode="tel" />
        </Field>
        <div className="sm:col-span-2">
          <Field label="E-mail">
            <input className={inputCls} value={f.contact_email} onChange={set("contact_email")} type="email" />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Observações">
            <textarea className={`${inputCls} min-h-20`} value={f.notes} onChange={set("notes")} />
          </Field>
        </div>
      </div>
      <div className="mt-4">
        <ErrorNote>
          {save.error &&
            (save.error instanceof ApiError && save.error.code === "public_key_taken"
              ? `O endereço /arenas/${key} já é de outra arena. Escolha outro.`
              : errorText(save.error))}
        </ErrorNote>
      </div>
    </Modal>
  );
}
