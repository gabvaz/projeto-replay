import { useMutation } from "@tanstack/react-query";
import { ArrowRightLeft, Eye, EyeOff, KeyRound, Lock, LockOpen, RefreshCw, Trash2, Wifi } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { adminFetch, ago, errorText, type CommandType, type DeviceCommand, type DeviceRow } from "../admin/api";
import { Badge, Button, ErrorNote, Field, inputCls, Modal } from "../shared/ui";
import { ActionMenu, EmptyState, Panel, Spinner, useConfirm } from "./ui";

type SavedNet = {
  name: string;
  uuid: string;
  ssid: string;
  active: boolean;
  priority: number;
  autoconnect: boolean;
  secured: boolean;
  reserva: boolean;
  hotspot?: boolean;
};

function parse<T>(s: string | null | undefined): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

const running = (c?: DeviceCommand) => c?.status === "pending" || c?.status === "sent";

/**
 * Redes Wi‑Fi que a Pi conhece (agent ≥ 0.11.4: comando `wifi_list`), com trocar senha e esquecer
 * (`wifi_edit`, via loop-ctl). Senha nova vale na próxima conexão e a rede em uso não pode ser esquecida.
 * "Conectar agora" (agent ≥ 0.18.0) troca de rede com volta automática se a nova ficar sem internet em 60 s.
 */
export function WifiNetworks({ device, commands, onSent }: { device: DeviceRow; commands: DeviceCommand[]; onSent: () => void }) {
  const { confirm } = useConfirm();
  const [readId, setReadId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [editing, setEditing] = useState<SavedNet | null>(null);
  const byId = (id: string | null) => (id ? commands.find((c) => c.id === id) : undefined);
  const send = useMutation({
    mutationFn: ({ type, args }: { type: CommandType; args?: unknown }) => adminFetch<{ id: string }>(`/devices/${device.id}/commands`, "POST", { type, args }),
    onSuccess: (r, v) => {
      if (v.type === "wifi_list") setReadId(r.id);
      else setEditId(r.id);
      onSent();
    },
  });
  const read = () => send.mutate({ type: "wifi_list" });

  const readCmd = byId(readId) ?? commands.find((c) => c.type === "wifi_list");
  const lastDone = commands.find((c) => c.type === "wifi_list" && c.status === "done");
  const result = parse<{ ok: boolean; networks: SavedNet[] }>(lastDone?.output);
  const editCmd = byId(editId);

  // depois de editar/esquecer, relê a lista pra mostrar o estado real da Pi
  const reread = useRef<string | null>(null);
  useEffect(() => {
    if (!editCmd || reread.current === editCmd.id) return;
    if (editCmd.status === "done") {
      reread.current = editCmd.id;
      read();
    }
  }, [editCmd?.id, editCmd?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const oldAgent = readCmd?.status === "failed" && /comando desconhecido/.test(readCmd.output ?? "");

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-zinc-500">
          {lastDone ? `Lido da Pi ${ago(lastDone.done_at ?? lastDone.created_at)}.` : "Ainda não lido."} A rede em uso não cai: senha nova vale na próxima conexão.
        </p>
        <Button size="sm" variant="ghost" loading={send.isPending && send.variables?.type === "wifi_list"} disabled={running(readCmd)} onClick={read}>
          <RefreshCw className="size-3.5" /> Ler redes da Pi
        </Button>
      </div>

      {running(readCmd) && (
        <p className="flex items-center gap-2 text-xs text-sky-300">
          <Spinner className="size-3" /> {readCmd?.status === "pending" ? "Na fila — a Pi pega em até 1 min…" : "Lendo…"}
        </p>
      )}
      {oldAgent && <ErrorNote>Esta Pi tem um agent antigo. Atualize o agent (Manutenção › Atualizar agent) pra ver as redes.</ErrorNote>}
      {readCmd?.status === "failed" && !oldAgent && <ErrorNote>{readCmd.output || "falhou"}</ErrorNote>}

      <Panel pad={false}>
        {!result ? (
          <EmptyState icon={Wifi} title="Redes salvas ainda não lidas" body="Clique em “Ler redes da Pi”." />
        ) : result.networks.length === 0 ? (
          <EmptyState icon={Wifi} title="Nenhuma rede Wi‑Fi salva" />
        ) : (
          <ul className="divide-y divide-line">
            {result.networks.map((n) => (
              <li key={n.uuid} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                {n.secured ? <Lock className="size-4 shrink-0 text-zinc-500" /> : <LockOpen className="size-4 shrink-0 text-amber-300" />}
                <div className="min-w-[10rem] flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-semibold text-white">
                    {n.ssid || n.name}
                    {n.active && <Badge tone="ready">em uso</Badge>}
                    {n.reserva && <Badge tone="amber">reserva</Badge>}
                    {n.hotspot && <Badge tone="blue">hotspot da Pi</Badge>}
                    {!n.secured && <Badge>aberta</Badge>}
                  </p>
                  <p className="text-xs text-zinc-500">
                    perfil <span className="font-mono">{n.name}</span> · prioridade {n.priority} · {n.autoconnect ? "conecta sozinha" : "não conecta sozinha"}
                  </p>
                </div>
                <span className="flex items-center gap-1.5">
                  {!n.hotspot && (
                    <Button size="sm" onClick={() => setEditing(n)} disabled={running(editCmd)}>
                      <KeyRound className="size-3.5" /> Trocar senha
                    </Button>
                  )}
                  <ActionMenu
                    size="sm"
                    label={`Mais ações da rede ${n.ssid || n.name}`}
                    items={[
                      {
                        label: "Conectar agora",
                        icon: ArrowRightLeft,
                        disabled: n.active || n.hotspot || running(editCmd),
                        hint: n.active ? "Já é a rede em uso" : "Testa a internet; sem internet em 60 s, volta pra rede atual",
                        onClick: async () => {
                          const ok = await confirm({
                            title: `Conectar a Pi em “${n.ssid || n.name}” agora?`,
                            body: "A Pi sai da rede atual e testa a internet pela rede nova por até 60 s. Sem internet (senha errada, rede fora de alcance), ela volta sozinha pra rede atual. Durante a troca (até ~2 min) a Pi pode ficar sem sinal no painel; os replays seguem sendo gravados e sobem depois.",
                            confirmLabel: "Conectar agora",
                          });
                          if (ok) send.mutate({ type: "wifi_edit", args: { action: "switch", uuid: n.uuid, name: n.name } });
                        },
                      },
                      {
                        label: "Esquecer rede",
                        icon: Trash2,
                        danger: true,
                        disabled: n.active || running(editCmd),
                        hint: n.active ? "É a rede em uso: não dá pra esquecer daqui" : "A Pi apaga esta rede salva",
                        onClick: async () => {
                          const ok = await confirm({
                            title: `Esquecer “${n.ssid || n.name}”?`,
                            body: n.reserva
                              ? "É a rede de RESERVA (hotspot do celular/4G): sem ela, a Pi não tem pra onde ir se a internet do local cair."
                              : "A Pi não entra mais nesta rede sozinha. Pra voltar, salve a rede de novo.",
                            confirmLabel: "Esquecer rede",
                            danger: true,
                          });
                          if (ok) send.mutate({ type: "wifi_edit", args: { action: "forget", uuid: n.uuid, name: n.name } });
                        },
                      },
                    ]}
                  />
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {editCmd && (
        <div className="text-xs">
          {running(editCmd) && (
            <p className="flex items-center gap-2 text-sky-300">
              <Spinner className="size-3" /> {editCmd.status === "pending" ? "Na fila — a Pi pega em até 1 min…" : "Aplicando…"}
            </p>
          )}
          {editCmd.status === "done" && <p className="text-ready">{editCmd.output}</p>}
          {editCmd.status === "failed" && <ErrorNote>{editCmd.output || "falhou"}</ErrorNote>}
          {editCmd.status === "expired" && <p className="text-zinc-500">Expirou (a Pi não pegou o comando).</p>}
        </div>
      )}
      {send.error && <ErrorNote>{errorText(send.error)}</ErrorNote>}

      {editing && (
        <PasswordModal
          net={editing}
          loading={send.isPending}
          onClose={() => setEditing(null)}
          onSave={(password) =>
            send.mutate(
              { type: "wifi_edit", args: { action: "password", uuid: editing.uuid, name: editing.name, password } },
              { onSuccess: () => setEditing(null) },
            )
          }
        />
      )}
    </div>
  );
}

function PasswordModal({ net, loading, onClose, onSave }: { net: SavedNet; loading: boolean; onClose: () => void; onSave: (p: string) => void }) {
  const [pw, setPw] = useState("");
  const [show, setShow] = useState(false);
  const valid = pw.length >= 8 && pw.length <= 63;
  return (
    <Modal
      open
      onClose={onClose}
      title={`Senha de “${net.ssid || net.name}”`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button variant="primary" disabled={!valid} loading={loading} onClick={() => onSave(pw)}>
            Gravar na Pi
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-zinc-400">
          {net.active
            ? "É a rede em uso: a Pi continua conectada e usa a senha nova na próxima conexão (ex.: quando a arena trocar a senha no roteador)."
            : "A Pi usa a senha nova da próxima vez que entrar nesta rede."}{" "}
          A senha some do servidor assim que a Pi recebe.
        </p>
        <Field label="Senha nova" hint="8 a 63 caracteres (WPA).">
          <div className="relative">
            <input
              className={`${inputCls} pr-9`}
              type={show ? "text" : "password"}
              autoComplete="new-password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              autoFocus
            />
            <button
              type="button"
              aria-label={show ? "Esconder senha" : "Mostrar senha"}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
              onClick={() => setShow((v) => !v)}
            >
              {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </Field>
      </div>
    </Modal>
  );
}
