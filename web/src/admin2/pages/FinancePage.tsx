import { useQuery } from "@tanstack/react-query";
import { Receipt } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { brl, get, VENUE_STATUS_LABEL, type Invoice, type Overview, type VenueRow } from "../../admin/api";
import { ContractModal } from "../../admin/invoices";
import { VENUE_TONE as STATUS_TONE } from "../tones";
import { Badge, Button, Loading, Table } from "../../shared/ui";
import { InvoiceList } from "../finance";
import { P } from "../paths";
import { EmptyState, FilterChips, Header, Panel, Section, Stat } from "../ui";

type Filter = "open" | "overdue" | "paid" | "void" | "all";

export function FinancePage() {
  const [params, setParams] = useSearchParams();
  const filter = (params.get("f") as Filter | null) ?? "open";
  const setFilter = (f: Filter) => setParams(f === "open" ? {} : { f }, { replace: true });
  const [contractFor, setContractFor] = useState<string | null>(null);
  const overview = useQuery({ queryKey: ["overview"], queryFn: () => get<Overview>("/overview") });
  const q = useQuery({
    queryKey: ["invoices", filter],
    queryFn: () => get<{ invoices: Invoice[] }>(filter === "all" ? "/invoices" : `/invoices?status=${filter}`),
  });
  const venues = useQuery({ queryKey: ["venues"], queryFn: () => get<{ venues: VenueRow[] }>("/venues") });
  const f = overview.data?.finance;
  const toReceive = f ? Math.max(0, f.due_month_cents - f.paid_month_cents) : 0;
  const withContract = (venues.data?.venues ?? []).filter((v) => v.monthly_cents !== null);
  const without = (venues.data?.venues ?? []).filter((v) => v.monthly_cents === null && v.status !== "churned");

  const emptyText: Record<Filter, string> = {
    open: "Nenhuma fatura em aberto.",
    overdue: "Nenhuma fatura atrasada.",
    paid: "Nenhuma fatura paga ainda.",
    void: "Nenhuma fatura anulada.",
    all: "Nenhuma fatura ainda.",
  };

  return (
    <>
      <Header title="Financeiro" meta="Mensalidades geradas todo mês a partir dos contratos de cada arena" />

      {f ? (
        <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="MRR" value={brl(f.mrr_cents)} tone="ok" hint={`${f.contracts} contratos ativos`} />
          <Stat label="Recebido no mês" value={brl(f.paid_month_cents)} hint={`de ${brl(f.due_month_cents)} faturados`} to={P.finance("paid")} />
          <Stat label="A receber" value={brl(f.open_cents)} hint={`${brl(toReceive)} ainda deste mês`} to={P.finance()} />
          <Stat
            label="Em atraso"
            value={brl(f.overdue_cents)}
            tone={f.overdue_count ? "bad" : "none"}
            hint={`${f.overdue_count} fatura(s)`}
            to={P.finance("overdue")}
          />
        </div>
      ) : (
        <Loading />
      )}

      <Section title="Faturas" className="mb-10">
        <div className="mb-3">
          <FilterChips<Filter>
            value={filter}
            onChange={setFilter}
            options={[
              { id: "open", label: "Em aberto" },
              { id: "overdue", label: "Atrasadas", count: f?.overdue_count, alert: true },
              { id: "paid", label: "Pagas" },
              { id: "void", label: "Anuladas" },
              { id: "all", label: "Todas" },
            ]}
          />
        </div>
        <Panel pad={false}>
          {q.data ? (
            <InvoiceList
              invoices={q.data.invoices}
              showVenue
              empty={
                <EmptyState
                  icon={Receipt}
                  title={emptyText[filter]}
                  body={withContract.length ? undefined : "As faturas saem dos contratos. Crie o contrato de uma arena na lista abaixo."}
                />
              }
            />
          ) : (
            <Loading />
          )}
        </Panel>
      </Section>

      <Section title="Contratos" description="Quem paga quanto. Reajuste e encerramento ficam na aba Financeiro de cada arena.">
        <Panel pad={false}>
          {!venues.data ? (
            <Loading />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Arena</th>
                  <th>Status</th>
                  <th className="text-right">Mensalidade</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {[...withContract, ...without].map((v) => (
                  <tr key={v.id}>
                    <td>
                      <Link to={P.venue(v.id, "financeiro")} className="font-semibold hover:underline">
                        {v.name}
                      </Link>
                      {v.overdue_count > 0 && <span className="ml-2 text-xs font-semibold text-red-300">{v.overdue_count} em atraso</span>}
                    </td>
                    <td>
                      <Badge tone={STATUS_TONE[v.status]}>{VENUE_STATUS_LABEL[v.status]}</Badge>
                    </td>
                    <td className="text-right font-semibold tabular-nums">
                      {v.monthly_cents !== null ? brl(v.monthly_cents) : <span className="font-medium text-zinc-500">Sem contrato</span>}
                    </td>
                    <td className="text-right whitespace-nowrap">
                      {v.monthly_cents === null ? (
                        <Button size="sm" onClick={() => setContractFor(v.id)}>
                          Criar contrato
                        </Button>
                      ) : (
                        <Link to={P.venue(v.id, "financeiro")} className="text-xs font-semibold text-zinc-400 hover:text-white">
                          Abrir →
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Panel>
      </Section>

      {contractFor && <ContractModal venueId={contractFor} current={null} onClose={() => setContractFor(null)} />}
    </>
  );
}
