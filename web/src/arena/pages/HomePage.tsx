import { useQuery } from "@tanstack/react-query";
import { Camera, CheckCircle2, ExternalLink, ImagePlus, MessageCircle, QrCode, TriangleAlert, WifiOff, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { Logo } from "../../components/Logo";
import { paths } from "../../routes";
import { BrandLogo } from "../../shared/brand";
import { num, whenBrt } from "../../shared/format";
import { get, type HomeData, type OwnerIssue } from "../api";
import { useMe } from "../ArenaLayout";
import { LoadFailed, Panel, pillCls, RowLink, Segmented } from "../ui";

const PERIODS = [
  { id: 1, label: "Hoje" },
  { id: 7, label: "7 dias" },
  { id: 30, label: "30 dias" },
] as const;
type Period = (typeof PERIODS)[number]["id"];

const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} e ${names.at(-1)}`);

function downFor(s: number | null) {
  if (!s || s < 60) return "";
  const min = Math.round(s / 60);
  return min < 60 ? ` há ${min} min` : ` há ${Math.round(min / 60)} h`;
}

function describe(i: OwnerIssue): { icon: LucideIcon; title: string; body: string } {
  switch (i.code) {
    case "offline":
      return {
        icon: WifiOff,
        title: i.since ? `Sem sinal desde ${whenBrt(i.since)}` : "Ainda sem sinal",
        body: "Veja se a caixa do Loop está na tomada e se a internet da arena está funcionando.",
      };
    case "camera":
      return {
        icon: Camera,
        title: `${list(i.courts)} sem imagem`,
        body: `${i.courts.length > 1 ? "As câmeras pararam" : "A câmera parou"}${downFor(i.down_s)}. Veja se ${i.courts.length > 1 ? "elas estão ligadas" : "ela está ligada"}.`,
      };
    case "button":
      return { icon: TriangleAlert, title: "Botões sem resposta", body: "Apertar o botão da quadra não está gerando replay." };
    case "queue":
      return { icon: TriangleAlert, title: "Internet lenta", body: `${i.n} replays esperando pra subir. Eles aparecem na página assim que a internet melhorar.` };
  }
}

function StatusCard({ status, support, arena }: { status: HomeData["status"]; support: string | null; arena: string }) {
  if (status.level === "none") {
    return (
      <Panel className="px-4 py-3.5">
        <p className="font-bold">Equipamento ainda não instalado</p>
        <p className="text-[15px] text-zinc-400">Assim que a gente instalar, o estado das câmeras aparece aqui.</p>
      </Panel>
    );
  }
  if (status.level === "ok") {
    const cams = status.recording ? `${status.recording} ${status.recording > 1 ? "câmeras gravando" : "câmera gravando"}` : "Equipamento ligado";
    const rest = [status.paused.length ? `${list(status.paused)} em pausa` : null, status.buttons_ok ? "botões ligados" : null].filter(Boolean);
    return (
      <div className="flex items-center gap-3.5 rounded-2xl bg-ready/18 px-4 py-3.5">
        <CheckCircle2 className="size-6.5 shrink-0 text-[#4fd68e]" />
        <div className="min-w-0">
          <p className="text-[17px] leading-snug font-extrabold">Tudo funcionando</p>
          <p className="text-[15px] text-zinc-300">{[cams, ...rest].join(", ")}</p>
        </div>
      </div>
    );
  }
  const down = status.level === "down";
  return (
    <div role="alert" className={`flex flex-col gap-3.5 rounded-2xl px-4 py-3.5 ${down ? "bg-red-500/15" : "bg-warn/12"}`}>
      {status.issues.map((i, n) => {
        const { icon: Icon, title, body } = describe(i);
        return (
          <div key={n} className="flex gap-3.5">
            <Icon className={`mt-0.5 size-6 shrink-0 ${down ? "text-red-300" : "text-warn"}`} />
            <div className="min-w-0">
              <p className="text-[17px] leading-snug font-extrabold">{title}</p>
              <p className="text-[15px] text-zinc-300">{body}</p>
            </div>
          </div>
        );
      })}
      {support && (
        <a
          href={`https://wa.me/${support}?text=${encodeURIComponent(`Oi! Preciso de ajuda com o Loop da ${arena}: ${describe(status.issues[0]).title.toLowerCase()}.`)}`}
          target="_blank"
          rel="noreferrer"
          className={`${pillCls("primary", "sm")} self-start`}
        >
          <MessageCircle className="size-4.5" /> Chamar o suporte
        </a>
      )}
    </div>
  );
}

function Skeleton() {
  return (
    <div role="status" aria-label="Carregando" className="flex flex-col gap-6">
      <div className="skeleton h-19 rounded-2xl" />
      <div className="skeleton h-24 rounded-2xl" />
      <div className="skeleton h-72 rounded-2xl" />
    </div>
  );
}

export function HomePage() {
  const me = useMe().data!;
  const [days, setDays] = useState<Period>(1);
  const q = useQuery({
    queryKey: ["home", days],
    queryFn: () => get<HomeData>(`/home?days=${days}`),
    placeholderData: (prev) => prev,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });
  const o = q.data;
  const t = o?.totals ?? {};
  const noImage = new Set(o?.status.issues.flatMap((i) => (i.code === "camera" ? i.courts : [])));
  const numbers = [
    { n: t.created, label: (t.created ?? 0) === 1 ? "replay" : "replays" },
    { n: t.view, label: "vezes assistidos" },
    { n: (t.download ?? 0) + (t.share ?? 0), label: "salvos ou enviados" },
  ];

  return (
    <>
      <header className="mb-5 flex min-h-13 items-center gap-3.5 md:mb-7">
        {me.brand.logo_url ? (
          <Link to="/arena/marca" aria-label="Ajustar a logo" className="shrink-0">
            <BrandLogo brand={me.brand} className="h-13 w-auto max-w-28" />
          </Link>
        ) : (
          <Link
            to="/arena/marca"
            aria-label="Adicionar a logo da arena"
            className="flex size-13 shrink-0 items-center justify-center rounded-xl border-2 border-dashed border-asfalto text-zinc-300 transition-colors hover:border-white hover:text-white"
          >
            <ImagePlus className="size-5.5" />
          </Link>
        )}
        <h1 className={`font-display min-w-0 flex-1 pb-0.5 ${me.brand.name.length > 16 ? "line-clamp-2 text-xl leading-tight" : "truncate text-[1.9rem] leading-tight"}`}>{me.brand.name}</h1>
        <Logo className="h-8 shrink-0 md:hidden" />
      </header>

      {!o ? (
        q.isError ? (
          <LoadFailed onRetry={() => void q.refetch()} />
        ) : (
          <Skeleton />
        )
      ) : (
        <div className="grid gap-7 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:items-start lg:gap-10">
          <div className="flex flex-col gap-6">
            <StatusCard status={o.status} support={me.support_whatsapp} arena={me.brand.name} />

            <section aria-label="Números">
              <Segmented label="Período dos números" options={PERIODS} value={days} onChange={setDays} />
              <dl className={`mt-4 grid grid-cols-3 gap-3 transition-opacity ${q.isPlaceholderData ? "opacity-50" : ""}`}>
                {numbers.map(({ n, label }) => (
                  <div key={label} className="flex flex-col-reverse justify-end">
                    <dt className="text-sm leading-tight text-zinc-400">{label}</dt>
                    <dd className="font-display text-[2.6rem] leading-none tabular-nums">{num(n)}</dd>
                  </div>
                ))}
              </dl>
              <Link to="/arena/numeros" className="mt-2 inline-flex min-h-11 items-center text-[15px] font-bold text-zinc-300 underline decoration-asfalto underline-offset-4 hover:text-white">
                Ver gráficos
              </Link>
            </section>

            <div className="grid grid-cols-2 gap-3">
              {me.venue.public_key && (
                <a href={paths.arena(me.venue.public_key)} target="_blank" rel="noreferrer" className={pillCls("primary")}>
                  <ExternalLink className="size-4.5" /> Ver a página
                </a>
              )}
              <Link to="/arena/quadras" className={pillCls("dark")}>
                <QrCode className="size-4.5" /> Cartazes QR
              </Link>
            </div>
          </div>

          <section>
            <h2 className="mb-2.5 text-lg font-extrabold">Quadras</h2>
            {o.courts.length ? (
              <Panel className="divide-y divide-line">
                {o.courts.map((co) => (
                  <RowLink
                    key={co.id}
                    to={`/arena/clips?quadra=${encodeURIComponent(co.id)}`}
                    label={co.name}
                    hint={
                      noImage.has(co.name) ? (
                        <span className="text-warn">câmera sem imagem</span>
                      ) : o.status.paused.includes(co.name) ? (
                        "câmera em pausa"
                      ) : co.last_clip_at ? (
                        `último replay ${whenBrt(co.last_clip_at)}`
                      ) : (
                        "nenhum replay ainda"
                      )
                    }
                    media={
                      <span className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-surface-2">
                        {co.thumb_url ? <img src={co.thumb_url} alt="" loading="lazy" className="size-full object-cover" /> : <Camera className="size-5 text-zinc-500" />}
                      </span>
                    }
                  />
                ))}
              </Panel>
            ) : (
              <Panel className="px-4 py-8 text-center text-zinc-400">Nenhuma quadra ainda. A gente cadastra na instalação.</Panel>
            )}
          </section>
        </div>
      )}
    </>
  );
}
