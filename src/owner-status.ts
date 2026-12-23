/**
 * O que o dono da arena precisa saber sobre o equipamento, em códigos (o texto é da tela).
 * Sem dependências: testado em `tests/issues.test.mjs`. O painel do admin usa `issues.ts`, com detalhe técnico.
 */

type Row = Record<string, unknown>;

export type OwnerIssue =
  | { code: "offline"; since: string | null }
  | { code: "camera"; courts: string[]; down_s: number | null }
  | { code: "button" }
  | { code: "queue"; n: number };

export type OwnerStatus = {
  /** none = nada instalado; ok = tudo certo. */
  level: "none" | "ok" | "warn" | "down";
  issues: OwnerIssue[];
  /** Câmeras gravando agora e as pausadas de propósito (nomes das quadras). */
  recording: number;
  paused: string[];
  /** null = o equipamento não informou. */
  buttons_ok: boolean | null;
};

/** Internet lenta/caída com replays guardados na caixa: até isso é normal. */
const QUEUE_OK = 3;

export function ownerStatus(
  devices: { online: boolean; last_seen_at: string | null; payload: Row | null }[],
  courtNames: Record<string, string>,
): OwnerStatus {
  const issues: OwnerIssue[] = [];
  let recording = 0;
  const paused: string[] = [];
  let buttons: boolean | null = null;

  for (const d of devices) {
    if (!d.online) {
      issues.push({ code: "offline", since: d.last_seen_at });
      continue;
    }
    const p = d.payload ?? {};
    const bufs = p.buffers && typeof p.buffers === "object" ? (p.buffers as Record<string, Row>) : {};
    const down: string[] = [];
    let downS: number | null = null;
    for (const [key, b] of Object.entries(bufs)) {
      // quadra apagada do painel mas ainda na Pi: não é assunto do dono
      const name = courtNames[key];
      if (!name || !b) continue;
      if (b.paused === true) paused.push(name);
      else if (b.ok === false) {
        down.push(name);
        if (typeof b.down_s === "number") downS = Math.max(downS ?? 0, b.down_s);
      } else recording++;
    }
    if (down.length) issues.push({ code: "camera", courts: down, down_s: downS });
    if (typeof p.button_alive === "boolean") {
      // o equipamento ainda está tentando recuperar sozinho: não alarma
      const ok = p.button_alive || p.button_recovering === true;
      buttons = buttons === false ? false : ok;
      if (!ok) issues.push({ code: "button" });
    }
    if (typeof p.queue_len === "number" && p.queue_len > QUEUE_OK) issues.push({ code: "queue", n: p.queue_len });
  }

  const level = !devices.length ? "none" : issues.some((i) => i.code === "offline") ? "down" : issues.length ? "warn" : "ok";
  return { level, issues, recording, paused, buttons_ok: buttons };
}
