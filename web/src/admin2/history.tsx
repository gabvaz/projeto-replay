/**
 * Gráficos da Pi (Pi › Resumo): sinal do Wi‑Fi, RAM livre, temperatura e tempo do replay ao longo do tempo,
 * do histórico de heartbeats (1 ponto a cada 15 min + os de alerta; 7 dias). Uma medida por gráfico (cada
 * uma com o seu eixo), linha de referência tracejada no limite do alerta, cruz + valor ao passar o mouse.
 * Buraco de mais de 1 h sem ponto (Pi desligada/sem internet) quebra a linha.
 */
import { useQuery } from "@tanstack/react-query";
import { useState, type PointerEvent } from "react";
import { adminFetch } from "../admin/api";
import { Section } from "./ui";

type Point = { t: string; dbm: number | null; mem: number | null; temp: number | null; clip: number | null };
type Serie = { t: number; v: number }[];

const W = 320;
const H = 120;
const PAD = { l: 34, r: 8, t: 10, b: 20 };
const GAP_MS = 60 * 60_000;
const LINE = "#38bdf8"; // sky-400: uma série por gráfico, sem legenda

const utc = (s: string) => Date.parse(`${s.replace(" ", "T")}Z`);
/** Horário de Brasília (UTC−3 fixo): "14:30" ou "08/12 14:30". */
const brt = (ms: number, withDay: boolean) => {
  const iso = new Date(ms - 3 * 3600_000).toISOString();
  return withDay ? `${iso.slice(8, 10)}/${iso.slice(5, 7)} ${iso.slice(11, 16)}` : iso.slice(11, 16);
};

function Chart({
  title,
  unit,
  serie,
  fmt,
  refLine,
  from,
  to,
  floor,
}: {
  title: string;
  unit: string;
  serie: Serie;
  fmt: (v: number) => string;
  refLine?: { v: number; label: string };
  from: number;
  to: number;
  floor?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const vals = serie.map((p) => p.v);
  const last = serie.at(-1);
  let lo = Math.min(...vals, ...(refLine ? [refLine.v] : []), ...(floor !== undefined ? [floor] : []));
  let hi = Math.max(...vals, ...(refLine ? [refLine.v] : []));
  if (!serie.length) {
    lo = 0;
    hi = 1;
  }
  if (hi - lo < 1e-9) {
    hi += 1;
    lo -= 1;
  }
  const span = hi - lo;
  hi += span * 0.08;
  lo -= span * 0.08;
  const x = (t: number) => PAD.l + ((t - from) / (to - from)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);

  // segmentos sem buracos > 1 h
  const segs: Serie[] = [];
  for (const p of serie) {
    const cur = segs.at(-1);
    if (!cur || p.t - cur[cur.length - 1].t > GAP_MS) segs.push([p]);
    else cur.push(p);
  }
  const multiDay = to - from > 36 * 3600_000;
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!serie.length) return;
    const r = e.currentTarget.getBoundingClientRect();
    const t = from + (((e.clientX - r.left) / r.width) * W - PAD.l) / (W - PAD.l - PAD.r) * (to - from);
    let best = 0;
    for (let i = 1; i < serie.length; i++) if (Math.abs(serie[i].t - t) < Math.abs(serie[best].t - t)) best = i;
    setHover(best);
  };
  const h = hover !== null ? serie[hover] : null;

  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs font-semibold text-zinc-400">{title}</p>
        <p className="font-mono text-sm text-white">
          {h ? (
            <>
              {fmt(h.v)} {unit} <span className="text-xs text-zinc-500">· {brt(h.t, multiDay)}</span>
            </>
          ) : last ? (
            <>
              {fmt(last.v)} {unit} <span className="text-xs text-zinc-500">· agora</span>
            </>
          ) : (
            <span className="text-xs text-zinc-500">sem dados</span>
          )}
        </p>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="mt-1 block w-full touch-none select-none"
        role="img"
        aria-label={`${title}: ${serie.length} pontos${last ? `, último ${fmt(last.v)} ${unit}` : ""}`}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setHover(null)}
      >
        {/* eixo y: mínimo e máximo, discretos */}
        {[hi - span * 0.08, lo + span * 0.08].map((v, i) => (
          <g key={i}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke="#27272a" strokeWidth={1} />
            <text x={PAD.l - 4} y={y(v) + 3} textAnchor="end" fontSize={9} fill="#71717a">
              {fmt(v)}
            </text>
          </g>
        ))}
        {/* eixo x: início, meio, fim */}
        {[from, (from + to) / 2, to].map((t, i) => (
          <text key={i} x={x(t)} y={H - 6} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"} fontSize={9} fill="#71717a">
            {i === 2 ? "agora" : brt(t, multiDay)}
          </text>
        ))}
        {refLine && (
          <g>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(refLine.v)} y2={y(refLine.v)} stroke="#a1a1aa" strokeWidth={1} strokeDasharray="3 3" />
            <text x={W - PAD.r} y={y(refLine.v) - 3} textAnchor="end" fontSize={9} fill="#a1a1aa">
              {refLine.label}
            </text>
          </g>
        )}
        {segs.map((sg, i) =>
          sg.length === 1 ? (
            <circle key={i} cx={x(sg[0].t)} cy={y(sg[0].v)} r={2} fill={LINE} />
          ) : (
            <polyline
              key={i}
              points={sg.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ")}
              fill="none"
              stroke={LINE}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ),
        )}
        {h && (
          <g>
            <line x1={x(h.t)} x2={x(h.t)} y1={PAD.t} y2={H - PAD.b} stroke="#52525b" strokeWidth={1} />
            <circle cx={x(h.t)} cy={y(h.v)} r={4} fill={LINE} stroke="#18181b" strokeWidth={2} />
          </g>
        )}
      </svg>
    </div>
  );
}

export function DeviceHistory({ deviceId }: { deviceId: string }) {
  const [days, setDays] = useState<1 | 7>(1);
  const q = useQuery({
    queryKey: ["device-history", deviceId, days],
    queryFn: () => adminFetch<{ points: Point[] }>(`/devices/${deviceId}/history?days=${days}`),
    refetchInterval: 5 * 60_000,
  });
  const pts = q.data?.points ?? [];
  const to = Date.now();
  const from = to - days * 86400_000;
  const serie = (k: keyof Omit<Point, "t">): Serie =>
    pts.flatMap((p) => (typeof p[k] === "number" ? [{ t: utc(p.t), v: p[k] as number }] : []));
  const range = (
    <div className="flex gap-1">
      {([1, 7] as const).map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => setDays(d)}
          className={`rounded-md px-2 py-1 text-xs ${days === d ? "bg-white/10 text-white" : "text-zinc-400 hover:text-white"}`}
        >
          {d === 1 ? "24 h" : "7 dias"}
        </button>
      ))}
    </div>
  );

  return (
    <Section title="Histórico" description="Um ponto a cada 15 min (mais os de alerta). Linha quebrada = Pi sem sinal. Tracejado = limite do alerta." actions={range}>
      {q.isLoading ? (
        <p className="text-sm text-zinc-500">Carregando…</p>
      ) : !pts.length ? (
        <p className="text-sm text-zinc-500">Sem histórico nesse período.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Chart title="Sinal do Wi‑Fi" unit="dBm" serie={serie("dbm")} fmt={(v) => v.toFixed(0)} refLine={{ v: -80, label: "fraco" }} from={from} to={to} />
          <Chart title="RAM livre" unit="MB" serie={serie("mem")} fmt={(v) => v.toFixed(0)} refLine={{ v: 100, label: "pouca" }} floor={0} from={from} to={to} />
          <Chart title="Temperatura" unit="°C" serie={serie("temp")} fmt={(v) => v.toFixed(0)} refLine={{ v: 75, label: "quente" }} from={from} to={to} />
          <Chart title="Aperto → replay pronto" unit="s" serie={serie("clip")} fmt={(v) => v.toFixed(1)} refLine={{ v: 45, label: "lento" }} floor={0} from={from} to={to} />
        </div>
      )}
    </Section>
  );
}
