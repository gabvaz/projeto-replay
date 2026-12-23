import { useQuery } from "@tanstack/react-query";
import { Check, ExternalLink, QrCode, Share2 } from "lucide-react";
import { useState } from "react";
import { num, whenBrt } from "../../shared/format";
import { courtHref } from "../../routes";
import { get, type Court } from "../api";
import { useMe } from "../ArenaLayout";
import { LoadFailed, Panel, Pill, pillCls, Title } from "../ui";

function ShareButton({ court, venueKey }: { court: Court; venueKey?: string | null }) {
  const [copied, setCopied] = useState(false);
  const url = `${location.origin}${courtHref(venueKey, court.public_key)}`;
  return (
    <Pill
      size="sm"
      onClick={async () => {
        if (navigator.share) {
          await navigator.share({ title: court.name, text: "Seus lances na quadra:", url }).catch(() => {});
        } else {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }
      }}
    >
      {copied ? <Check className="size-4.5" /> : <Share2 className="size-4.5" />}
      {copied ? "Copiado" : "Enviar link"}
    </Pill>
  );
}

export function CourtsPage() {
  const venueKey = useMe().data?.venue.public_key;
  const q = useQuery({ queryKey: ["courts"], queryFn: () => get<{ courts: Court[] }>("/courts") });

  return (
    <>
      <Title hint="Imprima o cartaz com o QR e cole perto do botão de cada quadra.">Quadras</Title>
      {!q.data ? (
        q.isError ? (
          <LoadFailed onRetry={() => void q.refetch()} />
        ) : (
          <div role="status" aria-label="Carregando" className="grid gap-3 md:grid-cols-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton h-32 rounded-2xl" />
            ))}
          </div>
        )
      ) : !q.data.courts.length ? (
        <Panel className="px-4 py-8 text-center text-zinc-400">Nenhuma quadra ainda. A gente cadastra na instalação.</Panel>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.courts.map((co) => (
            <div key={co.id} className="rounded-2xl bg-surface p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-lg font-extrabold">{co.name}</p>
                  <p className="text-sm text-zinc-400 tabular-nums">
                    {num(co.clips_7d)} {co.clips_7d === 1 ? "replay" : "replays"} em 7 dias{co.last_clip_at ? `, último ${whenBrt(co.last_clip_at)}` : ""}
                  </p>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap gap-2">
                <a href={`${courtHref(venueKey, co.public_key)}/qr`} target="_blank" rel="noreferrer" className={pillCls("primary", "sm")}>
                  <QrCode className="size-4.5" /> Cartaz QR
                </a>
                <a href={courtHref(venueKey, co.public_key)} target="_blank" rel="noreferrer" className={pillCls("dark", "sm")}>
                  <ExternalLink className="size-4.5" /> Abrir
                </a>
                <ShareButton court={co} venueKey={venueKey} />
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
