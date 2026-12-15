import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, ShieldCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { adminFetch, ago, errorText, type DeviceCommand, type DeviceRow } from "../admin/api";
import { Button, ErrorNote } from "../shared/ui";
import { Callout, Panel, Spinner, useConfirm } from "./ui";

const utc = (s: string) => Date.parse(s.replace(" ", "T") + "Z");
/** Entregue há mais de 3 min e a Pi seguiu mandando heartbeat: a resposta se perdeu (o ts-subnet leva < 1 min). */
const unconfirmed = (c: DeviceCommand | undefined, lastSeen: string | null) =>
  c?.status === "sent" && !!c.sent_at && !!lastSeen && utc(lastSeen) - utc(c.sent_at) > 3 * 60_000;

/**
 * Pi como ponte do Tailscale pra rede das câmeras (4via6): a página de cada câmera abre de qualquer lugar
 * no computador com Tailscale (192-168-10-10-via-<número da Pi>). Ligar = comando `tailscale_subnet`;
 * aprovar a rota é no painel do Tailscale (a Pi informa no heartbeat quando foi aprovada).
 */
export function TailscaleAccess({ device, commands, onSent }: { device: DeviceRow; commands: DeviceCommand[]; onSent: () => void }) {
  const { confirm } = useConfirm();
  const [sentId, setSentId] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: (action: "on" | "off") => adminFetch<{ id: string }>(`/devices/${device.id}/commands`, "POST", { type: "tailscale_subnet", args: { action } }),
    onSuccess: (r) => {
      setSentId(r.id);
      onSent();
    },
  });
  const p = device.last_payload;
  const ts = p?.ts;
  const tsIp = (p?.net?.tailscale0 ?? [])[0]?.split("/")[0];
  const last = (sentId ? commands.find((c) => c.id === sentId) : undefined) ?? commands.find((c) => c.type === "tailscale_subnet");
  // Sem resposta (a nuvem fecha como “falhou” em 10 min, src/remote.ts): não é erro do ts-subnet, só falta a confirmação.
  const lost = unconfirmed(last, device.last_seen_at) || (last?.status === "failed" && !!last.output?.startsWith("A Pi recebeu mas não respondeu"));
  const running = (c?: DeviceCommand) => !lost && (c?.status === "pending" || c?.status === "sent");
  const oldAgent = p !== null && p !== undefined && !("ts" in p);
  const example = ts?.site ? `http://192-168-10-10-via-${ts.site}/` : null;
  let result: { ok?: boolean; reason?: string } | null = null;
  try {
    result = last?.output ? JSON.parse(last.output) : null;
  } catch {
    result = null;
  }

  return (
    <Panel>
      <div className="flex flex-col gap-3">
        {!tsIp && (
          <Callout tone="warn">A Pi não está no Tailscale (sem IP 100.x). Instale/entre pelo wizard (passo 10) antes.</Callout>
        )}
        {oldAgent && <Callout tone="info">Precisa do agent 0.12.1 (Manutenção › Atualizar agent) e dos scripts novos (Atualizar scripts).</Callout>}

        {ts?.on ? (
          ts.approved ? (
            <Callout tone="ok" icon={CheckCircle2}>
              <p className="font-semibold">Ativo: as câmeras desta Pi abrem de qualquer lugar com o Tailscale ligado no computador.</p>
              <p className="mt-0.5 text-xs">
                Ex.: câmera 192.168.10.10 → <span className="font-mono">{example}</span>. O link “Página da câmera” já usa esse endereço.
              </p>
            </Callout>
          ) : (
            <Callout tone="warn" icon={TriangleAlert}>
              <p className="font-semibold">Ligado na Pi. Falta aprovar a rota no Tailscale (uma vez só):</p>
              <ol className="mt-1 list-decimal pl-5 text-xs leading-relaxed">
                <li>
                  Abra o{" "}
                  <a href="https://login.tailscale.com/admin/machines" target="_blank" rel="noreferrer" className="font-semibold underline">
                    painel do Tailscale › Machines
                  </a>
                  .
                </li>
                <li>Na máquina desta Pi{tsIp ? ` (${tsIp})` : ""}: “⋯” › Edit route settings.</li>
                <li>
                  Marque a rota <span className="font-mono">{ts.prefix}</span> (rede das câmeras {ts.cidr}, Pi nº {ts.site}) e salve.
                </li>
              </ol>
              <p className="mt-1 text-xs">A Pi confere a aprovação a cada ~2 min; este aviso some sozinho.</p>
            </Callout>
          )
        ) : (
          <div className="flex flex-col gap-1 text-sm text-zinc-300">
            <p>
              Faz a Pi abrir a rede das câmeras pro <strong>seu Tailscale</strong>: a página de configuração de cada câmera passa a abrir do seu
              computador, de qualquer lugar, sem SSH nem wizard.
            </p>
            <p className="text-xs text-zinc-500">
              Só os aparelhos da sua conta do Tailscale enxergam. Nada muda nas câmeras nem na internet da Pi; dá pra desligar quando quiser.
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {ts?.on ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={running(last) || send.isPending}
              onClick={async () => {
                const ok = await confirm({
                  title: "Desligar o acesso às câmeras pelo Tailscale?",
                  body: "A Pi para de anunciar a rede das câmeras. Os links voltam a abrir só de dentro da rede das câmeras.",
                  confirmLabel: "Desligar",
                });
                if (ok) send.mutate("off");
              }}
            >
              Desligar
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              loading={send.isPending}
              disabled={running(last) || !tsIp}
              onClick={async () => {
                const ok = await confirm({
                  title: "Ligar o acesso às câmeras pelo Tailscale?",
                  body:
                    "A Pi passa a encaminhar o tráfego do seu Tailscale pra rede das câmeras (só os aparelhos da sua conta). Ela não cai e nada muda nas câmeras.\n\nDepois, aprove a rota no painel do Tailscale (o passo a passo aparece aqui).",
                  confirmLabel: "Ligar",
                });
                if (ok) send.mutate("on");
              }}
            >
              <ShieldCheck className="size-3.5" /> Ligar acesso pelo Tailscale
            </Button>
          )}
          <a
            href="https://tailscale.com/kb/1201/4via6-subnets"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-white"
          >
            Como funciona <ExternalLink className="size-3" />
          </a>
        </div>

        {last && (
          <div className="text-xs">
            {running(last) && (
              <p className="flex items-center gap-2 text-sky-300">
                <Spinner className="size-3" /> {last.status === "pending" ? "Na fila — a Pi pega em até 1 min…" : "Aplicando…"}
              </p>
            )}
            {lost && (
              <p className="text-zinc-500">A Pi não confirmou a última mudança; o quadro acima mostra o que ela informou por último.</p>
            )}
            {last.status === "done" && result?.ok && <p className="text-zinc-500">Última mudança aplicada {ago(last.done_at ?? last.created_at)}.</p>}
            {!lost && (last.status === "failed" || (last.status === "done" && result && !result.ok)) && <ErrorNote>{result?.reason ?? last.output ?? "falhou"}</ErrorNote>}
          </div>
        )}
        {send.error && <ErrorNote>{errorText(send.error)}</ErrorNote>}
      </div>
    </Panel>
  );
}
