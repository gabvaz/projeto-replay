import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, EyeOff } from "lucide-react";
import { useState, type FormEvent } from "react";
import { adminFetch, ApiError, errorText, get } from "../../admin/api";
import { Button, ErrorNote, Field, inputCls, Loading } from "../../shared/ui";
import { Header, Panel, Section } from "../ui";

const ERR: Record<string, string> = {
  wrong_password: "Senha atual errada.",
  invalid_email: "E-mail inválido.",
  email_taken: "Esse e-mail já é de outra conta (admin ou arena).",
  weak_password: "A senha nova precisa ter de 8 a 128 caracteres.",
  same_password: "A senha nova é igual à atual.",
  no_account: "Sessão sem conta (token de script): entre com e-mail e senha.",
  nothing_to_update: "Nada mudou.",
};
const msg = (e: unknown) => (e instanceof ApiError && ERR[e.code]) || errorText(e);

function PasswordInput({ value, onChange, autoComplete, autoFocus }: { value: string; onChange: (v: string) => void; autoComplete: string; autoFocus?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        className={`${inputCls} pr-9`}
        type={show ? "text" : "password"}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoFocus={autoFocus}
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
  );
}

/** Minha conta: e-mail e senha de quem entra no painel. Sempre pede a senha atual. */
export function AccountPage() {
  const qc = useQueryClient();
  const session = useQuery({ queryKey: ["session"], queryFn: () => get<{ ok: true; exp: number | null; email: string | null }>("/session") });
  const current = session.data?.email ?? "";

  const [email, setEmail] = useState("");
  const [emailPw, setEmailPw] = useState("");
  const [pw, setPw] = useState({ current: "", next: "", again: "" });

  const save = useMutation({
    mutationFn: (body: { current_password: string; email?: string; new_password?: string }) =>
      adminFetch<{ ok: true; email: string }>("/session/account", "PATCH", body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["session"] }),
  });
  const which = save.variables?.new_password ? "password" : "email";

  function submitEmail(e: FormEvent) {
    e.preventDefault();
    save.mutate({ current_password: emailPw, email: email.trim() }, { onSuccess: () => { setEmail(""); setEmailPw(""); } });
  }
  function submitPassword(e: FormEvent) {
    e.preventDefault();
    save.mutate({ current_password: pw.current, new_password: pw.next }, { onSuccess: () => setPw({ current: "", next: "", again: "" }) });
  }

  if (!session.data) return <Loading />;
  const mismatch = pw.again.length > 0 && pw.again !== pw.next;

  return (
    <>
      <Header title="Minha conta" meta={current ? <>Você entra como <strong className="text-zinc-200">{current}</strong></> : "Sessão sem conta (token de script)"} />

      <div className="grid gap-8 lg:grid-cols-2">
        <Section title="E-mail de acesso" description="É o e-mail que você digita pra entrar no painel.">
          <Panel>
            <form className="flex flex-col gap-3" onSubmit={submitEmail}>
              <Field label="E-mail novo">
                <input className={inputCls} type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={current} />
              </Field>
              <Field label="Senha atual" hint="Pra confirmar que é você.">
                <PasswordInput value={emailPw} onChange={setEmailPw} autoComplete="current-password" />
              </Field>
              {save.isError && which === "email" && <ErrorNote>{msg(save.error)}</ErrorNote>}
              {save.isSuccess && which === "email" && (
                <p className="flex items-center gap-1.5 text-sm text-ready">
                  <Check className="size-4" /> E-mail trocado. Use {save.data.email} no próximo login.
                </p>
              )}
              <div>
                <Button type="submit" variant="primary" loading={save.isPending && which === "email"} disabled={!email.trim() || !emailPw}>
                  Salvar e-mail
                </Button>
              </div>
            </form>
          </Panel>
        </Section>

        <Section title="Senha" description="Ao trocar, as outras sessões abertas (outros navegadores) saem; esta continua.">
          <Panel>
            <form className="flex flex-col gap-3" onSubmit={submitPassword}>
              <Field label="Senha atual">
                <PasswordInput value={pw.current} onChange={(v) => setPw({ ...pw, current: v })} autoComplete="current-password" />
              </Field>
              <Field label="Senha nova" hint="Mínimo 8 caracteres.">
                <PasswordInput value={pw.next} onChange={(v) => setPw({ ...pw, next: v })} autoComplete="new-password" />
              </Field>
              <Field label="Repita a senha nova">
                <PasswordInput value={pw.again} onChange={(v) => setPw({ ...pw, again: v })} autoComplete="new-password" />
              </Field>
              {mismatch && <p className="text-xs text-amber-300">As senhas novas não conferem.</p>}
              {save.isError && which === "password" && <ErrorNote>{msg(save.error)}</ErrorNote>}
              {save.isSuccess && which === "password" && (
                <p className="flex items-center gap-1.5 text-sm text-ready">
                  <Check className="size-4" /> Senha trocada. As outras sessões foram encerradas.
                </p>
              )}
              <div>
                <Button
                  type="submit"
                  variant="primary"
                  loading={save.isPending && which === "password"}
                  disabled={!pw.current || pw.next.length < 8 || pw.next !== pw.again}
                >
                  Salvar senha
                </Button>
              </div>
            </form>
          </Panel>
        </Section>
      </div>
    </>
  );
}
