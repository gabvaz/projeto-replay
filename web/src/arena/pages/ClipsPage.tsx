import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { todayBrt } from "../../shared/format";
import { errorText, get, portalFetch, type ArenaClip, type Court } from "../api";
import { LoadFailed, Note, Panel, Title } from "../ui";

const chip = (on: boolean) =>
  `min-h-11 shrink-0 touch-manipulation rounded-full px-4 text-[15px] font-bold whitespace-nowrap transition-colors ${on ? "bg-surface-2 text-white" : "text-zinc-400 hover:text-white"}`;

export function ClipsPage() {
  const qc = useQueryClient();
  const [date, setDate] = useState(todayBrt());
  const [params, setParams] = useSearchParams();
  const court = params.get("quadra") ?? "";
  const setCourt = (id: string) => setParams(id ? { quadra: id } : {}, { replace: true });
  const courts = useQuery({ queryKey: ["courts"], queryFn: () => get<{ courts: Court[] }>("/courts") });
  const q = useQuery({
    queryKey: ["clips", date, court],
    queryFn: () => get<{ clips: ArenaClip[] }>(`/clips?date=${date}${court ? `&court=${court}` : ""}`),
  });
  const del = useMutation({
    mutationFn: (id: string) => portalFetch(`/clips/${id}`, "DELETE"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["clips"] }),
  });

  return (
    <>
      <Title hint="Se um jogador pedir, apague o replay aqui. Ele some da página na hora.">Replays</Title>
      <div role="group" aria-label="Escolher a quadra" className="no-scrollbar -mx-4 mb-3 flex gap-1 overflow-x-auto px-4 md:mx-0 md:px-0">
        {[{ id: "", name: "Todas" }, ...(courts.data?.courts ?? [])].map((co) => (
          <button key={co.id} type="button" aria-pressed={court === co.id} onClick={() => setCourt(co.id)} className={chip(court === co.id)}>
            {co.name}
          </button>
        ))}
      </div>
      <div className="mb-4 flex items-center justify-between gap-3">
        <input
          type="date"
          aria-label="Dia"
          className="min-h-11 rounded-full bg-surface px-4 text-[15px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-white"
          value={date}
          max={todayBrt()}
          onChange={(e) => setDate(e.target.value)}
        />
        {q.data && (
          <p className="text-[15px] text-zinc-400 tabular-nums">
            {q.data.clips.length} {q.data.clips.length === 1 ? "replay" : "replays"}
          </p>
        )}
      </div>
      {del.error && <Note>{errorText(del.error)}</Note>}

        {!q.data ? (
          q.isError ? (
            <LoadFailed onRetry={() => void q.refetch()} />
          ) : (
            <div role="status" aria-label="Carregando" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="skeleton aspect-[4/3.6] rounded-2xl" />
              ))}
            </div>
          )
        ) : !q.data.clips.length ? (
          <Panel className="px-4 py-10 text-center text-zinc-400">Nenhum replay nesse dia. Escolha outra data ou outra quadra.</Panel>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {q.data.clips.map((cl) => (
              <li key={cl.id} className="overflow-hidden rounded-2xl bg-surface">
                <a href={`/replay/${cl.id}`} target="_blank" rel="noreferrer" className="relative block aspect-video bg-surface-2">
                  {cl.thumb_url && <img src={cl.thumb_url} alt="" loading="lazy" className="size-full object-cover" />}
                </a>
                <div className="flex items-center gap-1 py-1.5 pr-1 pl-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[15px] font-bold tabular-nums">{cl.time_local}</p>
                    <p className="truncate text-[13px] text-zinc-400">{cl.status === "ready" ? cl.court_name : "chegando"}</p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Apagar o replay das ${cl.time_local} da ${cl.court_name}`}
                    disabled={del.isPending && del.variables === cl.id}
                    onClick={() => confirm("Apagar esse replay de vez? Não dá pra desfazer.") && del.mutate(cl.id)}
                    className="flex size-11 shrink-0 touch-manipulation items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-red-500/15 hover:text-red-200 disabled:opacity-40"
                  >
                    <Trash2 className="size-4.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
    </>
  );
}
