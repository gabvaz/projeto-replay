import { useQuery } from "@tanstack/react-query";
import { ArrowRight, CheckCircle2, Flame, WifiOff, Wallet } from "lucide-react";
import { Link } from "react-router";
import { ago, brl, dateBr, get, num, periodLabel, type Alert, type DeviceRow, type Overview } from "../../admin/api";
import { DailyChart } from "../../shared/charts";
import { buttonCls, Loading, Table } from "../../shared/ui";
import { P } from "../paths";
import { Callout, Header, Panel, Section, Stat } from "../ui";

const weekday = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("pt-BR", { weekday: "long", timeZone: "UTC" }).replace(/^./, (c) => c.toUpperCase());

/** Vários alertas de saúde da mesma Pi viram uma linha só (antes: uma linha por alerta). */
type Grouped = Alert | { kind: "device_health"; severity: string; venue_id: string; venue_name: string; device: string; detail: string; details: string[] };
function groupAlerts(alerts: Alert[]): Grouped[] {
  const out: Grouped[] = [];
  const byDevice = new Map<string, Grouped & { details: string[] }>();
  for (const a of alerts) {
    if (a.kind !== "device_health") {
      out.push(a);
      continue;
    }
    const k = `${a.venue_id}|${a.device}`;
    const g = byDevice.get(k);
    if (g) g.details.push(a.detail);
    else {
      const ng = { ...a, details: [a.detail] };
      byDevice.set(k, ng);
      out.push(ng);
    }
  }
  return out;
}

/** Alerta → tela onde se resolve (a Pi, ou as faturas atrasadas), não só a arena. */
function AttentionItem({ alert, devices }: { alert: Grouped; devices: DeviceRow[] }) {
  const venue = (
    <Link to={P.venue(alert.venue_id)} className="text-zinc-400 hover:text-white">
      {alert.venue_name}
    </Link>
  );
  const deviceId =
    alert.kind !== "invoice_overdue"
      ? devices.find((d) => d.venue_id === alert.venue_id && d.name === alert.device && !d.revoked_at)?.id
      : undefined;
  const deviceTo = deviceId ? P.device(deviceId) : P.venue(alert.venue_id, "dispositivos");

  let icon = <Wallet className="size-4 text-amber-400" />;
  let text: React.ReactNode;
  let action = (
    <Link to={P.finance("overdue")} className={buttonCls("subtle", "sm")}>
      Ver faturas atrasadas <ArrowRight className="size-3.5" />
    </Link>
  );
  if (alert.kind === "device_offline") {
    icon = <WifiOff className="size-4 text-red-400" />;
    text = (
      <>
        <strong className="text-white">{alert.device}</strong> está offline <span className="text-zinc-500">({ago(alert.since)})</span>
      </>
    );
    action = (
      <Link to={deviceTo} className={buttonCls("subtle", "sm")}>
        Abrir dispositivo <ArrowRight className="size-3.5" />
      </Link>
    );
  } else if (alert.kind === "device_health") {
    icon = <Flame className="size-4 text-amber-400" />;
    const details = "details" in alert ? alert.details : [alert.detail];
    text = (
      <>
        <strong className="text-white">{alert.device}</strong>: {details.join(" · ")}
      </>
    );
    action = (
      <Link to={deviceTo} className={buttonCls("subtle", "sm")}>
        Abrir dispositivo <ArrowRight className="size-3.5" />
      </Link>
    );
  } else {
    text = (
      <>
        Fatura <strong className="text-white">{periodLabel(alert.period)}</strong> de {brl(alert.amount_cents)} vencida em {dateBr(alert.due_date)}
      </>
    );
  }
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <p className="min-w-0 flex-1 text-sm text-zinc-300">
        {text}
        <span className="block text-xs">{venue}</span>
      </p>
      {action}
    </li>
  );
}

const SEVERITY: Record<Alert["kind"], number> = { device_offline: 0, device_health: 1, invoice_overdue: 2 };

export function HomePage() {
  const q = useQuery({ queryKey: ["overview"], queryFn: () => get<Overview>("/overview"), refetchOnWindowFocus: false });
  const devices = useQuery({ queryKey: ["devices"], queryFn: () => get<{ devices: DeviceRow[] }>("/devices"), refetchInterval: 30_000 });
  if (!q.data) return <Loading />;
  const o = q.data;
  const toReceive = Math.max(0, Number(o.finance.due_month_cents) - Number(o.finance.paid_month_cents));
  const alerts = groupAlerts([...o.alerts].sort((a, b) => SEVERITY[a.kind] - SEVERITY[b.kind]));
  const offline = o.devices.total - o.devices.online;

  return (
    <>
      <Header title="Início" meta={`${weekday(o.today)}, ${dateBr(o.today)}`} />

      {/* 1. O que pede ação vem primeiro */}
      {alerts.length ? (
        <Section title={`Precisa de atenção (${alerts.length})`} className="mb-8">
          <Panel pad={false}>
            <ul className="divide-y divide-line">
              {alerts.map((a, i) => (
                <AttentionItem key={i} alert={a} devices={devices.data?.devices ?? []} />
              ))}
            </ul>
          </Panel>
        </Section>
      ) : (
        <div className="mb-8">
          <Callout tone="ok" icon={CheckCircle2}>
            Tudo certo: {o.devices.online}/{o.devices.total} Pis online e nenhuma fatura em atraso.
          </Callout>
        </div>
      )}

      {/* 2. Números, separados por assunto; cada um abre a lista correspondente */}
      <div className="mb-8 grid gap-6 xl:grid-cols-2">
        <Section title="Operação">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat
              label="Pis online"
              value={`${o.devices.online}/${o.devices.total}`}
              tone={offline ? "bad" : "ok"}
              hint={offline ? `${offline} offline` : "tudo no ar"}
              to={P.devices(offline ? "offline" : undefined)}
            />
            <Stat label="Clips hoje" value={num(o.clips.today)} hint={`${num(o.clips.d7)} em 7d · ${num(o.clips.d30)} em 30d`} />
            <Stat
              label="Views 30d"
              value={num(o.engagement30.views)}
              hint={`${num(o.engagement30.downloads)} downloads · ${num(o.engagement30.shares)} shares`}
            />
          </div>
        </Section>
        <Section title="Negócio">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat
              label="Arenas ativas"
              value={num(o.venues.active)}
              hint={`${num(o.venues.onboarding)} em implantação`}
              to={P.venues("active")}
            />
            <Stat label="MRR" value={brl(o.finance.mrr_cents)} tone="ok" hint={`${o.finance.contracts} contratos ativos`} to={P.finance()} />
            <Stat
              label="Em atraso"
              value={brl(o.finance.overdue_cents)}
              tone={o.finance.overdue_count ? "bad" : "none"}
              hint={`${o.finance.overdue_count} faturas · ${brl(toReceive)} a receber no mês`}
              to={P.finance(o.finance.overdue_count ? "overdue" : undefined)}
            />
          </div>
        </Section>
      </div>

      {/* 3. Contexto */}
      <Section title="Uso diário" description={`${num(o.engagement30.unique_daily_visitors)} visitas únicas em 30 dias (1 pessoa por dia).`} className="mb-8">
        <Panel>
          <DailyChart series={o.series} today={o.today} />
        </Panel>
      </Section>

      <Section title="Arenas mais ativas" description="Últimos 30 dias">
        <Panel pad={false}>
          {o.top_venues.length ? (
            <Table>
              <thead>
                <tr>
                  <th>Arena</th>
                  <th className="text-right">Clips</th>
                  <th className="text-right">Views</th>
                  <th className="text-right">Downloads</th>
                  <th className="text-right">Shares</th>
                  <th className="text-right">Views/clip</th>
                </tr>
              </thead>
              <tbody>
                {o.top_venues.map((v) => (
                  <tr key={v.venue_id}>
                    <td>
                      <Link to={P.venue(v.venue_id)} className="font-semibold hover:underline">
                        {v.venue_name}
                      </Link>
                    </td>
                    <td className="text-right tabular-nums">{num(v.clips)}</td>
                    <td className="text-right tabular-nums">{num(v.views)}</td>
                    <td className="text-right tabular-nums">{num(v.downloads)}</td>
                    <td className="text-right tabular-nums">{num(v.shares)}</td>
                    <td className="text-right text-zinc-400 tabular-nums">{v.clips ? (v.views / v.clips).toFixed(1) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <p className="px-4 py-10 text-center text-sm text-zinc-500">Sem uso nos últimos 30 dias.</p>
          )}
        </Panel>
      </Section>
    </>
  );
}
