import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { DailyChart, Heatmap } from "../../shared/charts";
import { num } from "../../shared/format";
import { get, type ArenaOverview } from "../api";
import { LoadFailed, Panel, Segmented, Title } from "../ui";

const PERIODS = [
  { id: 7, label: "7 dias" },
  { id: 30, label: "30 dias" },
  { id: 90, label: "90 dias" },
] as const;
const WORDS = { clips: "replays", views: "vezes assistidos", downloads: "salvos" };

export function NumbersPage() {
  const [days, setDays] = useState<(typeof PERIODS)[number]["id"]>(30);
  const q = useQuery({
    queryKey: ["overview", days],
    queryFn: () => get<ArenaOverview>(`/overview?days=${days}`),
    placeholderData: (prev) => prev,
  });
  const o = q.data;
  const t = o?.totals ?? {};
  const numbers = [
    { n: t.created, label: "replays" },
    { n: t.view, label: "vezes assistidos" },
    { n: t.download, label: "salvos no celular" },
    { n: t.share, label: "enviados" },
    { n: o?.unique_daily_visitors, label: "visitas de jogadores, uma por dia" },
  ];

  return (
    <>
      <Title hint="Como os jogadores usam o replay da sua arena.">Números</Title>
      <Segmented label="Período" options={PERIODS} value={days} onChange={setDays} className="md:max-w-sm" />
      {!o ? (
        q.isError ? (
          <LoadFailed onRetry={() => void q.refetch()} />
        ) : (
          <div role="status" aria-label="Carregando" className="mt-6 flex flex-col gap-4">
            <div className="skeleton h-28 rounded-2xl" />
            <div className="skeleton h-56 rounded-2xl" />
          </div>
        )
      ) : (
        <div className={`mt-6 flex flex-col gap-7 transition-opacity ${q.isPlaceholderData ? "opacity-50" : ""}`}>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-5">
            {numbers.map(({ n, label }) => (
              <div key={label} className="flex flex-col-reverse justify-end">
                <dt className="text-sm leading-tight text-zinc-400">{label}</dt>
                <dd className="font-display text-4xl leading-none tabular-nums">{num(n)}</dd>
              </div>
            ))}
          </dl>
          <div className="grid gap-7 lg:grid-cols-2">
            <section className="min-w-0">
              <h2 className="mb-2.5 text-lg font-extrabold">Por dia</h2>
              <Panel className="p-4">
                <DailyChart series={o.series} today={o.today} days={days} words={WORDS} />
              </Panel>
            </section>
            <section className="min-w-0">
              <h2 className="mb-2.5 text-lg font-extrabold">Horários com mais replays</h2>
              <Panel className="p-4">
                <Heatmap cells={o.heatmap} word="replays" />
              </Panel>
            </section>
          </div>
          <section>
            <h2 className="mb-2.5 text-lg font-extrabold">Por quadra</h2>
            <Panel className="divide-y divide-line">
              {o.courts.map((co) => (
                <div key={co.id} className="flex items-center gap-4 px-4 py-3">
                  <span className="min-w-0 flex-1 truncate font-bold">{co.name}</span>
                  <span className="text-right text-[15px] text-zinc-300 tabular-nums">
                    {num(co.clips)} {co.clips === 1 ? "replay" : "replays"}
                    <span className="block text-[13px] text-zinc-400">
                      {num(co.views)} vezes assistidos, {num(co.downloads)} salvos
                    </span>
                  </span>
                </div>
              ))}
              {!o.courts.length && <p className="px-4 py-8 text-center text-zinc-400">Nenhuma quadra cadastrada ainda.</p>}
            </Panel>
          </section>
        </div>
      )}
    </>
  );
}
