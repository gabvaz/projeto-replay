import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  ExternalLink,
  Film,
  KeyRound,
  Mail,
  MapPin,
  MessageCircle,
  Package,
  Pencil,
  Phone,
  Plus,
  QrCode,
  Receipt,
  Trash2,
  User,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  adminFetch,
  ApiError,
  brl,
  dateBr,
  errorText,
  get,
  num,
  todayBrt,
  VENUE_STATUS_LABEL,
  type AdminClip,
  type CourtRow,
  type VenueDetail,
} from "../../admin/api";
import { equipmentTotal } from "../../admin/equipment";
import { ContractModal } from "../../admin/invoices";
import { CourtModal, DeleteVenueModal } from "../../admin/pages/VenueDetailPage";
import { VENUE_TONE as STATUS_TONE } from "../tones";
import { EquipmentModal } from "../../admin/equipment";
import { DailyChart } from "../../shared/charts";
import { Badge, Button, buttonCls, ErrorNote, Field, inputCls, Loading, Modal, StatusDot, Tabs } from "../../shared/ui";
import { camPageHint, camPageUrl, tsSiteOf } from "../cameras";
import { DeviceList, NewDeviceModal } from "../devices";
import { type VenueCamera, type VenueDetail2 } from "../types";
import { VenueFormModal } from "../VenueForm";
import { AssignFromStockModal, EquipmentList } from "../equipment";
import { InvoiceList } from "../finance";
import { SponsorsManager, type Sponsor, type SponsorApi } from "../../shared/sponsors";
import { P } from "../paths";
import { ActionMenu, Callout, EmptyState, FilterChips, Header, Panel, Section, Stat, useConfirm } from "../ui";

type Tab = "resumo" | "dispositivos" | "quadras" | "clips" | "patrocinadores" | "financeiro" | "equipamentos" | "acesso";

export function VenuePage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = (params.get("aba") as Tab | null) ?? "resumo";
  const setTab = (t: Tab) => setParams(t === "resumo" ? {} : { aba: t }, { replace: true });
  const q = useQuery({ queryKey: ["venue", id], queryFn: () => get<VenueDetail2>(`/venues/${id}`) });
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (q.error) return <ErrorNote>{errorText(q.error)}</ErrorNote>;
  if (!q.data) return <Loading />;
  const d = q.data;
  const v = d.venue;
  const activeDevices = d.devices.filter((x) => !x.revoked_at);
  const overdue = d.invoices.filter((i) => i.overdue).length;
  const activeAccounts = d.accounts.filter((a) => !a.disabled_at).length;

  return (
    <>
      <Header
        crumbs={[{ label: "Arenas", to: P.venues() }, { label: v.name }]}
        title={v.name}
        meta={
          <>
            <Badge tone={STATUS_TONE[v.status]}>{VENUE_STATUS_LABEL[v.status]}</Badge>
            {v.city && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="size-3.5" /> {v.city}
              </span>
            )}
            {v.public_key && <span className="font-mono text-xs text-zinc-500">/arenas/{v.public_key}</span>}
            {overdue > 0 && (
              <button type="button" onClick={() => setTab("financeiro")}>
                <Badge tone="red">{overdue} fatura(s) em atraso</Badge>
              </button>
            )}
          </>
        }
        actions={
          <>
            {v.public_key && (
              <a href={`/arenas/${v.public_key}`} target="_blank" rel="noreferrer" className={buttonCls("subtle")}>
                <ExternalLink className="size-4" /> Abrir galeria
              </a>
            )}
            <Button onClick={() => setEditing(true)}>
              <Pencil className="size-4" /> Editar
            </Button>
          </>
        }
        menu={[
          {
            label: "Apagar arena",
            icon: Trash2,
            danger: true,
            hint: "Remove quadras, Pis, contas, faturas e clips de vez",
            onClick: () => setDeleting(true),
          },
        ]}
      />

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "resumo", label: "Resumo" },
          { id: "dispositivos", label: "Dispositivos", count: activeDevices.length },
          { id: "quadras", label: "Quadras", count: d.courts.length },
          { id: "clips", label: "Clips" },
          { id: "patrocinadores", label: "Patrocinadores" },
          { id: "financeiro", label: "Financeiro" },
          { id: "equipamentos", label: "Equipamentos", count: d.equipment.length },
          { id: "acesso", label: "Acesso ao portal", count: activeAccounts },
        ]}
      />

      {tab === "resumo" && <SummaryTab d={d} goTo={setTab} onEdit={() => setEditing(true)} />}
      {tab === "dispositivos" && <DevicesTab venueId={id} d={d} />}
      {tab === "quadras" && <CourtsTab venueId={id} venueKey={v.public_key} d={d} />}
      {tab === "clips" && <ClipsTab venueId={id} courts={d.courts} />}
      {tab === "patrocinadores" && <SponsorsTab venueId={id} />}
      {tab === "financeiro" && <FinanceTab venueId={id} d={d} />}
      {tab === "equipamentos" && <EquipmentTab venueId={id} d={d} />}
      {tab === "acesso" && <AccessTab venueId={v.id} venueName={v.name} phone={v.contact_phone} accounts={d.accounts} />}

      {editing && <VenueFormModal venueId={id} initial={v} keyHistory={d.key_history} onClose={() => setEditing(false)} />}
      {deleting && (
        <DeleteVenueModal venueId={id} venueName={v.name} onClose={() => setDeleting(false)} onDeleted={() => navigate(P.venues(), { replace: true })} />
      )}
    </>
  );
}

/* ----------------------------------------------------------------- resumo */

function SummaryTab({ d, goTo, onEdit }: { d: VenueDetail; goTo: (t: Tab) => void; onEdit: () => void }) {
  const t = d.totals30;
  const v = d.venue;
  const active = d.devices.filter((x) => !x.revoked_at);
  const offline = active.filter((x) => !x.online);
  const withIssues = active.filter((x) => x.online && x.issues.length);
  const open = d.invoices.filter((i) => i.status === "open");
  const overdue = open.filter((i) => i.overdue);
  const c = d.contract;
  const contacts = [
    { icon: User, value: v.contact_name },
    { icon: Phone, value: v.contact_phone, href: v.contact_phone ? `https://wa.me/55${v.contact_phone.replace(/\D/g, "")}` : undefined },
    { icon: Mail, value: v.contact_email, href: v.contact_email ? `mailto:${v.contact_email}` : undefined },
  ].filter((x) => x.value);

  return (
    <div className="flex flex-col gap-8">
      {/* saúde da arena num relance: Pis, contrato, faturas — cada um leva pra aba certa */}
      <div className="grid gap-3 md:grid-cols-3">
        <button type="button" onClick={() => goTo("dispositivos")} className="rounded-xl border border-line bg-surface p-4 text-left transition hover:border-asfalto">
          <p className="text-xs font-semibold text-zinc-500">Dispositivos</p>
          {active.length ? (
            <>
              <p className={`font-display mt-1 text-3xl leading-none ${offline.length ? "text-red-300" : "text-ready"}`}>
                {active.length - offline.length}/{active.length} online
              </p>
              <p className="mt-1.5 text-xs text-zinc-500">
                {offline.length
                  ? `Offline: ${offline.map((x) => x.name).join(", ")}`
                  : withIssues.length
                    ? `Com alerta: ${withIssues.map((x) => x.name).join(", ")}`
                    : "Tudo funcionando"}
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-zinc-400">Nenhum Pi cadastrado.</p>
          )}
        </button>
        <button type="button" onClick={() => goTo("financeiro")} className="rounded-xl border border-line bg-surface p-4 text-left transition hover:border-asfalto">
          <p className="text-xs font-semibold text-zinc-500">Contrato</p>
          {c ? (
            <>
              <p className="font-display mt-1 text-3xl leading-none">
                {brl(c.monthly_cents)}
                <span className="text-base text-zinc-500">/mês</span>
              </p>
              <p className="mt-1.5 text-xs text-zinc-500">Vence dia {c.due_day}</p>
            </>
          ) : (
            <p className="mt-2 text-sm text-zinc-400">Sem contrato ativo — criar na aba Financeiro.</p>
          )}
        </button>
        <button type="button" onClick={() => goTo("financeiro")} className="rounded-xl border border-line bg-surface p-4 text-left transition hover:border-asfalto">
          <p className="text-xs font-semibold text-zinc-500">Faturas</p>
          <p className={`font-display mt-1 text-3xl leading-none ${overdue.length ? "text-red-300" : ""}`}>
            {overdue.length ? `${overdue.length} em atraso` : `${open.length} em aberto`}
          </p>
          <p className="mt-1.5 text-xs text-zinc-500">{brl(open.reduce((s, i) => s + i.amount_cents, 0))} a receber</p>
        </button>
      </div>

      <Section title="Últimos 30 dias">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Clips" value={num(t.created)} />
          <Stat label="Views" value={num(t.view)} hint={t.created ? `${((t.view ?? 0) / t.created).toFixed(1)} por clip` : undefined} />
          <Stat label="Downloads" value={num(t.download)} />
          <Stat label="Shares" value={num(t.share)} />
        </div>
      </Section>

      <div className="grid gap-6 lg:grid-cols-3">
        <Section title="Uso diário" className="lg:col-span-2">
          <Panel>
            <DailyChart series={d.series} today={todayBrt()} />
          </Panel>
        </Section>
        <Section
          title="Contato"
          actions={
            <button type="button" onClick={onEdit} className="text-xs font-semibold text-zinc-400 hover:text-white">
              Editar
            </button>
          }
        >
          <Panel>
            {contacts.length ? (
              <ul className="flex flex-col gap-2.5 text-sm">
                {contacts.map(({ icon: Icon, value, href }) => (
                  <li key={value} className="flex items-center gap-2">
                    <Icon className="size-4 shrink-0 text-zinc-500" />
                    {href ? (
                      <a href={href} target="_blank" rel="noreferrer" className="truncate hover:text-white hover:underline">
                        {value}
                      </a>
                    ) : (
                      <span className="truncate">{value}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-zinc-500">Sem contato cadastrado.</p>
            )}
            {v.notes && <p className="mt-4 border-t border-line pt-3 text-sm whitespace-pre-line text-zinc-400">{v.notes}</p>}
            <p className="mt-4 text-xs text-zinc-600">Cliente desde {dateBr(v.created_at.slice(0, 10))}</p>
          </Panel>
        </Section>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- dispositivos */

function DevicesTab({ venueId, d }: { venueId: string; d: VenueDetail }) {
  const [creating, setCreating] = useState(false);
  return (
    <Section
      title="Raspberry Pi da arena"
      description="Clique numa Pi pra ver detalhes, câmeras e manutenção remota."
      actions={
        <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
          <Plus className="size-3.5" /> Novo dispositivo
        </Button>
      }
    >
      {d.devices.length ? (
        <DeviceList devices={d.devices} />
      ) : (
        <Panel>
          <EmptyState
            icon={Cpu}
            title="Nenhum Pi nesta arena"
            body="Instale pelo wizard (npm run setup) — ele cria o dispositivo sozinho — ou gere um token aqui pra instalação manual."
          />
        </Panel>
      )}
      {creating && <NewDeviceModal venueId={venueId} onClose={() => setCreating(false)} />}
    </Section>
  );
}

/* ---------------------------------------------------------------- quadras */

function CourtsTab({ venueId, venueKey, d }: { venueId: string; venueKey?: string | null; d: VenueDetail2 }) {
  const courtPath = (key: string) => (venueKey ? `/arenas/${venueKey}/${key}` : `/quadra/${key}`);
  const [modal, setModal] = useState<CourtRow | "new" | null>(null);
  const [deleting, setDeleting] = useState<CourtRow | null>(null);
  const cams = d.cameras ?? [];
  const camsOf = (key: string) => cams.filter((c) => c.court_key === key);
  const gear = (courtId: string) => d.equipment.filter((e) => e.kind === "camera" && e.court_id === courtId);
  return (
    <Section
      title="Quadras"
      description="Cada quadra tem uma página pública, um cartaz com QR e a câmera que grava pra ela."
      actions={
        <Button size="sm" variant="primary" onClick={() => setModal("new")}>
          <Plus className="size-3.5" /> Nova quadra
        </Button>
      }
    >
      <Panel pad={false}>
        {d.courts.length ? (
          <ul className="divide-y divide-line">
            {d.courts.map((co) => {
              const attached = camsOf(co.public_key);
              const models = gear(co.id);
              return (
                <li key={co.id} className="grid gap-3 px-4 py-3 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.4fr)_auto] md:items-center">
                  <div className="min-w-0">
                    <p className="font-semibold">{co.name}</p>
                    <p className="truncate font-mono text-xs text-zinc-500">{courtPath(co.public_key)}</p>
                    <p className="text-xs text-zinc-400 tabular-nums">
                      {num(co.clips_7d)} clips 7d · {num(co.clips_live)} no ar
                    </p>
                  </div>
                  {/* câmera ligada a esta quadra (Pi + IP), ou o aviso de que não tem */}
                  <div className="min-w-0 text-sm">
                    {attached.length ? (
                      attached.map((c) => (
                        <div key={c.device_id + c.court_key} className="-mx-2 flex items-center gap-1">
                        <Link
                          to={P.device(c.device_id, "cameras")}
                          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 hover:bg-white/5"
                          title="Abrir as câmeras desta Pi"
                        >
                          <Camera className="size-4 shrink-0 text-zinc-500" />
                          <span className="min-w-0">
                            <span className="block truncate text-zinc-200">
                              {c.host ? <span className="font-mono">{c.host}</span> : "câmera"}
                              {c.rotation ? <span className="text-zinc-500"> · girada {c.rotation}°</span> : null}
                            </span>
                            <span className="flex items-center gap-1.5 truncate text-xs text-zinc-500">
                              <StatusDot online={c.live} /> {c.live ? "gravando" : "na config, sem gravar"} · {c.device_name}
                            </span>
                          </span>
                        </Link>
                        {c.host && (
                          <a
                            href={camPageUrl(c.host, undefined, tsSiteOf(d.devices.find((x) => x.id === c.device_id)))}
                            target="_blank"
                            rel="noreferrer"
                            title={camPageHint(tsSiteOf(d.devices.find((x) => x.id === c.device_id)))}
                            aria-label={`Página da câmera ${c.host}`}
                            className="shrink-0 rounded-lg p-1.5 text-sky-300 hover:bg-white/5"
                          >
                            <ExternalLink className="size-3.5" />
                          </a>
                        )}
                        </div>
                      ))
                    ) : (
                      <span className="flex items-center gap-2 text-xs text-amber-300">
                        <Camera className="size-4 shrink-0" /> Sem câmera
                      </span>
                    )}
                    {models.length > 0 && (
                      <p className="mt-0.5 truncate text-xs text-zinc-500">Equipamento: {models.map((m) => m.model ?? "câmera").join(", ")}</p>
                    )}
                  </div>
                  <span className="flex flex-wrap items-center gap-1.5 md:justify-end">
                    <a href={`${courtPath(co.public_key)}/qr`} target="_blank" rel="noreferrer" className={buttonCls("subtle", "sm")}>
                      <QrCode className="size-3.5" /> Cartaz
                    </a>
                    <a href={courtPath(co.public_key)} target="_blank" rel="noreferrer" className={buttonCls("ghost", "sm")}>
                      <ExternalLink className="size-3.5" /> Página
                    </a>
                    <Button size="sm" variant="ghost" onClick={() => setModal(co)}>
                      <Pencil className="size-3.5" /> Editar
                    </Button>
                    <ActionMenu
                      size="sm"
                      label={`Mais ações da quadra ${co.name}`}
                      items={[{ label: "Apagar quadra", icon: Trash2, danger: true, hint: "Apaga a quadra e os replays dela", onClick: () => setDeleting(co) }]}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            icon={QrCode}
            title="Nenhuma quadra"
            body="Cadastre a primeira pra gerar a página e o QR."
            action={
              <Button variant="primary" onClick={() => setModal("new")}>
                <Plus className="size-4" /> Nova quadra
              </Button>
            }
          />
        )}
      </Panel>
      {cams.length > 0 && (
        <p className="mt-2 text-xs text-zinc-600">
          Câmeras: última leitura do cameras.json de cada Pi + o que ela diz estar gravando. Pra mudar uma câmera de quadra: Pi → Câmeras e botões → “⋯” → Mudar de quadra.
        </p>
      )}
      {modal && <CourtModal venueId={venueId} court={modal === "new" ? undefined : modal} onClose={() => setModal(null)} />}
      {deleting && <DeleteCourtModal court={deleting} cameras={camsOf(deleting.public_key)} onClose={() => setDeleting(null)} />}
    </Section>
  );
}

/** Apagar quadra: digita o nome pra confirmar; bloqueado enquanto uma Pi tiver câmera nela. */
function DeleteCourtModal({ court, cameras, onClose }: { court: CourtRow; cameras: VenueCamera[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [confirmName, setConfirmName] = useState("");
  const del = useMutation({
    mutationFn: () => adminFetch<{ ok: true; clips_deleted: number }>(`/courts/${court.id}`, "DELETE", { confirm_name: confirmName }),
    onSuccess: () => {
      void qc.invalidateQueries();
      onClose();
    },
  });
  const match = confirmName.trim().toLowerCase() === court.name.trim().toLowerCase();
  const blocked = cameras.length > 0;
  const serverBlock = del.error instanceof ApiError && del.error.code === "court_in_use";

  return (
    <Modal
      open
      onClose={onClose}
      title={`Apagar “${court.name}”?`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          {!blocked && (
            <Button variant="danger" disabled={!match} loading={del.isPending} onClick={() => del.mutate()}>
              <Trash2 className="size-4" /> Apagar de vez
            </Button>
          )}
        </>
      }
    >
      {blocked ? (
        <div className="flex flex-col gap-3 text-sm text-zinc-300">
          <p>
            Esta quadra ainda tem câmera em <strong className="text-white">{[...new Set(cameras.map((c) => c.device_name))].join(", ")}</strong>.
            Se apagar agora, os replays dela seriam recusados.
          </p>
          <p>Antes, mude a câmera de quadra ou remova ela da Pi (e grave na Pi):</p>
          <div className="flex flex-wrap gap-2">
            {[...new Map(cameras.map((c) => [c.device_id, c])).values()].map((c) => (
              <Link key={c.device_id} to={P.device(c.device_id, "cameras")} className={buttonCls("subtle", "sm")} onClick={onClose}>
                <Camera className="size-3.5" /> Câmeras de {c.device_name}
              </Link>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-zinc-300">
            Apaga a quadra e <strong className="text-white">todos os replays dela</strong> (vídeos e registros). A página
            <span className="font-mono"> /{court.public_key}</span> e o QR impresso param de funcionar. Os números de uso da arena continuam.
            Equipamentos ligados a ela ficam sem quadra.
          </p>
          <Field label={`Digite o nome da quadra pra confirmar: ${court.name}`}>
            <input className={inputCls} value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder={court.name} autoComplete="off" autoFocus />
          </Field>
          {del.error && (
            <ErrorNote>
              {serverBlock ? "Uma Pi passou a usar esta quadra. Recarregue e mude a câmera de quadra antes." : errorText(del.error)}
            </ErrorNote>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ clips */

function shiftDay(date: string, days: number) {
  const dt = new Date(`${date}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function ClipsTab({ venueId, courts }: { venueId: string; courts: CourtRow[] }) {
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const today = todayBrt();
  const [date, setDate] = useState(today);
  const [court, setCourt] = useState("all");
  const q = useQuery({
    queryKey: ["admin-clips", venueId, date],
    queryFn: () => get<{ clips: AdminClip[] }>(`/clips?venue=${venueId}&date=${date}`),
  });
  const del = useMutation({
    mutationFn: (clipId: string) => adminFetch(`/clips/${clipId}`, "DELETE"),
    onSuccess: () => qc.invalidateQueries(),
  });
  const clips = (q.data?.clips ?? []).filter((c) => court === "all" || c.court_key === court);
  const byCourt = (key: string) => (q.data?.clips ?? []).filter((c) => c.court_key === key).length;

  return (
    <Section
      title={q.data ? `${clips.length} clip(s) em ${dateBr(date)}` : "Clips"}
      actions={
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" aria-label="Dia anterior" onClick={() => setDate(shiftDay(date, -1))}>
            <ChevronLeft className="size-4" />
          </Button>
          <input type="date" className={`${inputCls} w-auto! py-1`} value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="Dia" />
          <Button size="sm" variant="ghost" aria-label="Dia seguinte" disabled={date >= today} onClick={() => setDate(shiftDay(date, 1))}>
            <ChevronRight className="size-4" />
          </Button>
          {date !== today && (
            <Button size="sm" variant="ghost" onClick={() => setDate(today)}>
              Hoje
            </Button>
          )}
        </div>
      }
    >
      {courts.length > 1 && (
        <div className="mb-3">
          <FilterChips
            value={court}
            onChange={setCourt}
            label="Quadra"
            options={[{ id: "all", label: "Todas", count: q.data?.clips.length }, ...courts.map((c) => ({ id: c.public_key, label: c.name, count: q.data ? byCourt(c.public_key) : undefined }))]}
          />
        </div>
      )}
      {!q.data ? (
        <Loading />
      ) : !clips.length ? (
        <Panel>
          <EmptyState icon={Film} title="Nenhum clip nesse dia" body="Use as setas pra ver outros dias." />
        </Panel>
      ) : (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {clips.map((cl) => (
            <li key={cl.id} className="overflow-hidden rounded-xl border border-line bg-surface">
              <a href={`/replay/${cl.id}`} target="_blank" rel="noreferrer" className="relative flex aspect-video items-center justify-center bg-surface-2">
                {cl.thumb_url ? (
                  <img src={cl.thumb_url} alt="" loading="lazy" className="size-full object-cover" />
                ) : (
                  <Film className="size-6 text-zinc-600" aria-hidden />
                )}
                <span className="absolute top-1.5 left-1.5 rounded bg-black/70 px-1.5 py-0.5 text-xs font-bold tabular-nums">{cl.time_local}</span>
                {cl.status !== "ready" && (
                  <span className="absolute top-1.5 right-1.5">
                    <Badge tone="amber">{cl.status}</Badge>
                  </span>
                )}
              </a>
              <div className="flex items-center gap-2 px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold">{cl.court_name}</p>
                  <p className="text-[11px] text-zinc-500 tabular-nums">
                    {cl.views} views · {cl.downloads} dl
                    {cl.bytes ? ` · ${(cl.bytes / 1_048_576).toFixed(1)} MB` : ""}
                  </p>
                </div>
                <ActionMenu
                  size="sm"
                  label="Mais ações do clip"
                  items={[
                    { label: "Abrir replay", icon: ExternalLink, href: `/replay/${cl.id}` },
                    {
                      label: "Apagar clip",
                      icon: Trash2,
                      danger: true,
                      disabled: del.isPending && del.variables === cl.id,
                      onClick: async () => {
                        const ok = await confirm({
                          title: "Apagar esse clip de vez?",
                          body: `${cl.court_name} · ${cl.time_local}. Apaga o vídeo (R2) e o registro no banco.`,
                          confirmLabel: "Apagar",
                          danger: true,
                        });
                        if (ok) del.mutate(cl.id);
                      },
                    },
                  ]}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      {del.error && <ErrorNote>{errorText(del.error)}</ErrorNote>}
    </Section>
  );
}

/* --------------------------------------------------------- patrocinadores */

function SponsorsTab({ venueId }: { venueId: string }) {
  const { confirm } = useConfirm();
  const base = `/venues/${venueId}/sponsors`;
  const api: SponsorApi = {
    key: ["sponsors", venueId],
    list: () => get<{ sponsors: Sponsor[] }>(base),
    create: (body) => adminFetch(base, "POST", body),
    image: (sid, body) => adminFetch(`${base}/${sid}/image`, "PUT", body),
    patch: (sid, body) => adminFetch(`${base}/${sid}`, "PATCH", body),
    layout: (items, format) => adminFetch(`${base}/layout`, "PUT", { items, format }),
    remove: (sid) => adminFetch(`${base}/${sid}`, "DELETE"),
  };
  return (
    <Section
      title="Patrocinadores"
      description="Logos gravados no replay, na posição que você escolher. A arena também pode cuidar disso pelo portal."
    >
      <SponsorsManager
        api={api}
        confirm={(title, body) => confirm({ title, body, confirmLabel: "Apagar", danger: true })}
      />
    </Section>
  );
}

/* ------------------------------------------------------------- financeiro */

function FinanceTab({ venueId, d }: { venueId: string; d: VenueDetail }) {
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const [editing, setEditing] = useState(false);
  const end = useMutation({
    mutationFn: () => adminFetch(`/venues/${venueId}/contract`, "DELETE"),
    onSuccess: () => qc.invalidateQueries(),
  });
  const c = d.contract;
  const open = d.invoices.filter((i) => i.status === "open");
  const overdue = open.filter((i) => i.overdue);
  const paid = d.invoices.filter((i) => i.status === "paid");

  return (
    <div className="flex flex-col gap-8">
      <div className="grid gap-3 sm:grid-cols-3">
        <Panel>
          <p className="text-xs font-semibold text-zinc-500">Contrato</p>
          {c ? (
            <>
              <p className="font-display mt-1 text-3xl leading-none text-white tabular-nums">
                {brl(c.monthly_cents)}
                <span className="text-base text-zinc-500">/mês</span>
              </p>
              <p className="mt-1.5 text-xs text-zinc-500">
                Vence dia {c.due_day} · desde {dateBr(c.start_date)}
                {c.end_date && ` · até ${dateBr(c.end_date)}`}
              </p>
            </>
          ) : (
            <p className="mt-2 text-sm text-zinc-400">Sem contrato ativo.</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant={c ? "subtle" : "primary"} onClick={() => setEditing(true)}>
              {c ? "Reajustar" : "Criar contrato"}
            </Button>
            {c && !c.end_date && (
              <Button
                size="sm"
                variant="ghost"
                loading={end.isPending}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Encerrar o contrato hoje?",
                    body: "Para de gerar faturas novas.",
                    confirmLabel: "Encerrar contrato",
                    danger: true,
                  });
                  if (ok) end.mutate();
                }}
              >
                Encerrar
              </Button>
            )}
          </div>
        </Panel>
        <Stat
          label="Em aberto"
          value={brl(open.reduce((s, i) => s + i.amount_cents, 0))}
          tone={overdue.length ? "bad" : "none"}
          hint={overdue.length ? `${overdue.length} atrasada(s)` : `${open.length} fatura(s)`}
        />
        <Stat label="Recebido" value={brl(paid.reduce((s, i) => s + i.amount_cents, 0))} hint={`${paid.length} fatura(s) pagas`} />
      </div>
      <Section title="Faturas">
        <Panel pad={false}>
          <InvoiceList
            invoices={d.invoices}
            empty={<EmptyState icon={Receipt} title="Nenhuma fatura" body={c ? "As faturas são geradas todo mês a partir do contrato." : "Crie o contrato pra começar a gerar as faturas."} />}
          />
        </Panel>
      </Section>
      {editing && <ContractModal venueId={venueId} current={c} onClose={() => setEditing(false)} />}
    </div>
  );
}

/* ----------------------------------------------------------- equipamentos */

function EquipmentTab({ venueId, d }: { venueId: string; d: VenueDetail }) {
  const [creating, setCreating] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const live = d.equipment.filter((e) => e.status !== "retired" && e.status !== "lost");
  return (
    <Section
      title="Cedidos à arena"
      description={`${brl(equipmentTotal(live))} em equipamento`}
      actions={
        <>
          <Button size="sm" onClick={() => setAssigning(true)}>
            Ceder do estoque
          </Button>
          <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
            <Plus className="size-3.5" /> Novo equipamento
          </Button>
        </>
      }
    >
      <Panel pad={false}>
        <EquipmentList
          items={d.equipment}
          showVenue={false}
          empty={<EmptyState icon={Package} title="Nada cedido a esta arena" body="Ceda um item do estoque ou cadastre um novo." />}
        />
      </Panel>
      {creating && <EquipmentModal venueId={venueId} onClose={() => setCreating(false)} />}
      {assigning && <AssignFromStockModal venueId={venueId} venueName={d.venue.name} onClose={() => setAssigning(false)} />}
    </Section>
  );
}

/* ------------------------------------------------------ acesso ao portal */

/** Contas email/senha do portal da arena. Senha gerada só aparece uma vez. */
function AccessTab({
  venueId,
  venueName,
  phone,
  accounts,
}: {
  venueId: string;
  venueName: string;
  phone: string | null;
  accounts: VenueDetail["accounts"];
}) {
  const qc = useQueryClient();
  const { confirm } = useConfirm();
  const [email, setEmail] = useState("");
  const [revealed, setRevealed] = useState<{ email: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["venue", venueId] });

  const create = useMutation({
    mutationFn: () => adminFetch<{ id: string; email: string; password: string }>(`/venues/${venueId}/accounts`, "POST", { email: email.trim() }),
    onSuccess: (r) => {
      setEmail("");
      setRevealed({ email: r.email, password: r.password });
      setCopied(false);
      refresh();
    },
  });
  const reset = useMutation({
    mutationFn: (accountId: string) => adminFetch<{ email: string; password: string }>(`/venues/${venueId}/accounts/${accountId}`, "PATCH", { password: "" }),
    onSuccess: (r) => {
      setRevealed({ email: r.email, password: r.password });
      setCopied(false);
      refresh();
    },
  });
  const disable = useMutation({
    mutationFn: (accountId: string) => adminFetch(`/venues/${venueId}/accounts/${accountId}`, "DELETE"),
    onSuccess: refresh,
  });
  const enable = useMutation({
    mutationFn: (accountId: string) => adminFetch(`/venues/${venueId}/accounts/${accountId}`, "PATCH", { disabled: false }),
    onSuccess: refresh,
  });

  const message = revealed
    ? `Oi! Acesso ao portal da ${venueName} no loop:\n${window.location.origin}/arena/entrar\nEmail: ${revealed.email}\nSenha: ${revealed.password}`
    : "";
  const waNumber = phone?.replace(/\D/g, "");

  return (
    <div className="flex flex-col gap-6">
      <Section title="Nova conta" description="A arena entra em /arena com e-mail e senha. A senha é gerada aqui e aparece uma vez só.">
        <Panel>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (email.trim()) create.mutate();
            }}
          >
            <label className="min-w-[14rem] flex-1">
              <span className="mb-1 block text-xs font-semibold text-zinc-400">E-mail do responsável</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={inputCls} placeholder="responsavel@arena.com" />
            </label>
            <Button type="submit" variant="primary" loading={create.isPending} disabled={!email.trim()}>
              <Plus className="size-4" /> Nova conta
            </Button>
          </form>
          {create.isError && (
            <div className="mt-2">
              <ErrorNote>{errorText(create.error)}</ErrorNote>
            </div>
          )}
        </Panel>
      </Section>

      {revealed && (
        <Callout
          tone="warn"
          icon={KeyRound}
          action={
            <span className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => {
                  void navigator.clipboard.writeText(`${revealed.email}\n${revealed.password}`);
                  setCopied(true);
                }}
              >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copied ? "Copiado" : "Copiar"}
              </Button>
              <a
                href={`https://wa.me/${waNumber ? `55${waNumber}` : ""}?text=${encodeURIComponent(message)}`}
                target="_blank"
                rel="noreferrer"
                className={buttonCls("primary", "sm")}
              >
                <MessageCircle className="size-3.5" /> Enviar no WhatsApp
              </a>
            </span>
          }
        >
          <p className="font-semibold">Senha aparece só agora. Mande pro responsável.</p>
          <p className="mt-1 font-mono text-xs text-white">
            {revealed.email} · {revealed.password}
          </p>
        </Callout>
      )}

      <Section title={`Contas (${accounts.length})`}>
        <Panel pad={false}>
          {accounts.length === 0 ? (
            <EmptyState icon={Building2} title="Nenhuma conta" body="A arena ainda não entra no portal." />
          ) : (
            <ul className="divide-y divide-line">
              {accounts.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div className="min-w-0">
                    <p className={`truncate text-sm font-semibold ${a.disabled_at ? "text-zinc-500 line-through" : "text-white"}`}>{a.email}</p>
                    <p className="text-xs text-zinc-500">
                      {a.disabled_at ? `Desativada ${dateBr(a.disabled_at.slice(0, 10))}` : `Desde ${dateBr(a.created_at.slice(0, 10))}`}
                    </p>
                  </div>
                  <span className="flex items-center gap-1.5">
                    {a.disabled_at ? (
                      <Button size="sm" loading={enable.isPending && enable.variables === a.id} onClick={() => enable.mutate(a.id)}>
                        Reativar
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        loading={reset.isPending && reset.variables === a.id}
                        onClick={async () => {
                          const ok = await confirm({
                            title: `Gerar nova senha pra ${a.email}?`,
                            body: "A senha atual para de funcionar na hora.",
                            confirmLabel: "Gerar nova senha",
                          });
                          if (ok) reset.mutate(a.id);
                        }}
                      >
                        Resetar senha
                      </Button>
                    )}
                    <ActionMenu
                      size="sm"
                      label="Mais ações da conta"
                      items={
                        a.disabled_at
                          ? [
                              {
                                label: "Resetar senha",
                                icon: KeyRound,
                                onClick: async () => {
                                  const ok = await confirm({ title: `Gerar nova senha pra ${a.email}?`, confirmLabel: "Gerar nova senha" });
                                  if (ok) reset.mutate(a.id);
                                },
                              },
                            ]
                          : [
                              {
                                label: "Desativar conta",
                                icon: Trash2,
                                danger: true,
                                hint: "A pessoa para de entrar no portal",
                                onClick: async () => {
                                  const ok = await confirm({ title: `Desativar ${a.email}?`, body: "Dá pra reativar depois.", confirmLabel: "Desativar", danger: true });
                                  if (ok) disable.mutate(a.id);
                                },
                              },
                            ]
                      }
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </Section>
      <p className="text-xs text-zinc-600">
        Portal da arena: <Link to="/arena/entrar" className="underline">/arena/entrar</Link>
      </p>
    </div>
  );
}
