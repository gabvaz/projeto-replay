/**
 * Regras de alerta do heartbeat da Pi (sem dependências: testadas em `tests/`).
 */

export type Row = Record<string, unknown>;

const HOT_TEMP_C = 75;
const QUEUE_ALERT = 3;
const FFMPEG_RESTARTS_ALERT = 3;

export type Issue = { code: string; text: string };

/**
 * Anomalias do heartbeat: viram alerta no painel, forçam histórico no D1 e abrem alerta por
 * e-mail (o `code` é estável pro dedupe; o `text` muda com o valor).
 */
/** Acima disso o LED do botão já pode ter desistido (60 s) e o jogador acha que não gravou. */
const CLIP_SLOW_S = 45;
/** RAM livre abaixo disso (mínimo da última hora) ou serviço acima de 90% do MemoryMax → alerta. */
const MEM_AVAIL_MIN_MB = 100;
const MEM_SVC_RATIO = 0.9;

export function payloadIssueList(p: Row | null): Issue[] {
  if (!p) return [];
  const issues: Issue[] = [];
  if (typeof p.temp_c === "number" && p.temp_c >= HOT_TEMP_C) {
    issues.push({ code: "hot", text: `temp ${p.temp_c.toFixed(0)}°C` });
  }
  if (typeof p.throttled === "string" && !/^0x0$|^0$/.test(p.throttled)) {
    issues.push({ code: "throttled", text: `throttled ${p.throttled}` });
  }
  // agent ≥ 0.16.0: por câmera (parada > 60 s). Antes: um sinal só, falso quando TODAS paravam.
  const bufs = p.buffers && typeof p.buffers === "object" ? (p.buffers as Record<string, Row>) : null;
  // pausada no painel (agent ≥ 0.20.0) não é câmera parada
  const down = bufs ? Object.entries(bufs).filter(([, b]) => b && b.ok === false && b.paused !== true) : [];
  if (down.length) {
    const mins = (s: unknown) => (typeof s === "number" ? ` há ${Math.max(1, Math.round(s / 60))} min` : "");
    issues.push({ code: "buffer", text: `câmera parada: ${down.map(([k, b]) => `${k}${mins(b.down_s)}`).join(", ")}` });
  } else if (!bufs && p.buffer_alive === false) issues.push({ code: "buffer", text: "buffer parado" });
  if (typeof p.queue_len === "number" && p.queue_len > QUEUE_ALERT) {
    issues.push({ code: "queue", text: `${p.queue_len} clips na fila` });
  }
  // Enquanto o agent tenta recuperar o ESP sozinho (pulso no EN, reabrir, reiniciar USB) não abre aviso.
  if (p.button_alive === false && p.button_recovering !== true) issues.push({ code: "button", text: "botão sem sinal" });
  const wifi = p.wifi as Row | undefined;
  const viaWifi = typeof p.uplink === "string" && /^wl/.test(p.uplink);
  if (wifi && viaWifi && typeof wifi.dbm === "number" && wifi.dbm <= -80) {
    issues.push({ code: "wifi_weak", text: `Wi‑Fi fraco (${wifi.dbm} dBm)` });
  }
  if (wifi?.reserve === true && viaWifi) {
    issues.push({ code: "reserve", text: "na rede reserva (hotspot)" });
  }
  if (typeof p.net_clash === "string") {
    // cabo e Wi‑Fi na mesma faixa: SSH pela rede local cai (incidente 14/12)
    issues.push({ code: "net_clash", text: `cabo na faixa do Wi‑Fi (${p.net_clash})` });
  }
  // agent ≥ 0.19.0: a rede do local usa a mesma faixa das câmeras (ex.: roteador em 192.168.10.x)
  if (Array.isArray(p.net_overlap) && p.net_overlap.length) {
    const ov = p.net_overlap as Row[];
    const ip = (o: Row) => (typeof o.ip === "string" ? ` (${o.ip})` : "");
    const cabo = ov.find((o) => o.via === "cabo");
    const wifi = ov.find((o) => o.via === "wifi");
    if (cabo) {
      issues.push({
        code: "net_overlap",
        text: `rede do cabo de internet usa a faixa das câmeras${ip(cabo)}: cabo desligado, internet pelo Wi‑Fi`,
      });
    } else if (wifi) {
      issues.push({
        code: "net_overlap",
        text:
          wifi.action === "roteador_no_ip_da_pi"
            ? `roteador do Wi‑Fi usa o IP da Pi nas câmeras${ip(wifi)}: sem internet pelo Wi‑Fi`
            : `Wi‑Fi do local usa a faixa das câmeras${ip(wifi)}: câmeras seguem, acesso pela rede local falha`,
      });
    }
  }
  if (typeof p.ffmpeg_restarts_1h === "number" && p.ffmpeg_restarts_1h >= FFMPEG_RESTARTS_ALERT) {
    issues.push({ code: "camera", text: `câmera reiniciou ${p.ffmpeg_restarts_1h}x/h` });
  }
  // agent ≥ 0.11.0: o jogador espera mais que isso entre apertar e o vídeo ficar pronto
  const clips = p.clips as Row | undefined;
  if (clips && typeof clips.max_total_s === "number" && clips.max_total_s > CLIP_SLOW_S) {
    issues.push({ code: "clips_slow", text: `replay demorou até ${Math.round(clips.max_total_s)} s (1 h)` });
  }
  // agent ≥ 0.11.3: RAM. Buffer em /dev/shm é RAM e conta no MemoryMax do serviço (500 MB).
  const mem = p.mem as Row | undefined;
  if (mem) {
    const availMin = typeof mem.avail_min_1h_mb === "number" ? mem.avail_min_1h_mb : null;
    const svcMax = typeof mem.svc_max_1h_mb === "number" ? mem.svc_max_1h_mb : null;
    const limit = typeof mem.svc_limit_mb === "number" ? mem.svc_limit_mb : null;
    if (availMin != null && availMin < MEM_AVAIL_MIN_MB) {
      issues.push({ code: "memory", text: `pouca RAM livre (mínimo ${availMin} MB na última hora)` });
    } else if (svcMax != null && limit && svcMax >= limit * MEM_SVC_RATIO) {
      issues.push({ code: "memory", text: `serviço perto do limite de memória (${svcMax} de ${limit} MB)` });
    }
  }
  return issues;
}

export function payloadIssues(p: Row | null): string[] {
  return payloadIssueList(p).map((i) => i.text);
}
