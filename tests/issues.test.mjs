// Regras de alerta do heartbeat (src/issues.ts) — rodam com --experimental-strip-types.
import { test } from "node:test";
import assert from "node:assert/strict";
import { payloadIssueList } from "../src/issues.ts";

const codes = (p) => payloadIssueList(p).map((i) => i.code);

test("payload vazio ou saudável: sem alerta", () => {
  assert.deepEqual(codes(null), []);
  assert.deepEqual(codes({ temp_c: 50, throttled: "0x0", buffer_alive: true, queue_len: 0 }), []);
});

test("câmera parada por quadra (agent ≥ 0.16.0)", () => {
  const p = { buffer_alive: true, buffers: { q1: { ok: true, down_s: 0 }, q2: { ok: false, down_s: 300 } } };
  const i = payloadIssueList(p);
  assert.deepEqual(i.map((x) => x.code), ["buffer"]);
  assert.match(i[0].text, /q2 há 5 min/);
  assert.doesNotMatch(i[0].text, /q1/);
});

test("todas gravando por quadra: sem alerta mesmo com buffer_alive antigo falso", () => {
  assert.deepEqual(codes({ buffer_alive: false, buffers: { q1: { ok: true, down_s: 0 } } }), []);
});

test("agent antigo: buffer_alive falso continua alertando", () => {
  assert.deepEqual(codes({ buffer_alive: false }), ["buffer"]);
});

test("botão: não alerta enquanto o agent recupera o ESP", () => {
  assert.deepEqual(codes({ button_alive: false, button_recovering: true }), []);
  assert.deepEqual(codes({ button_alive: false }), ["button"]);
});

test("quente, fila, Wi‑Fi fraco, memória", () => {
  assert.deepEqual(
    codes({ temp_c: 80, queue_len: 9, uplink: "wlan0", wifi: { dbm: -85 }, mem: { avail_min_1h_mb: 50 } }),
    ["hot", "queue", "wifi_weak", "memory"],
  );
});

test("rede do local na faixa das câmeras (agent ≥ 0.19.0)", () => {
  const cabo = payloadIssueList({ net_overlap: [{ via: "cabo", ip: "192.168.10.23", action: "desligado" }] });
  assert.equal(cabo.length, 1);
  assert.equal(cabo[0].code, "net_overlap");
  assert.match(cabo[0].text, /cabo desligado.*Wi‑Fi/);
  assert.match(cabo[0].text, /192\.168\.10\.23/);
  const semIp = payloadIssueList({ net_overlap: [{ via: "cabo", ip: null, action: "desligado" }] });
  assert.doesNotMatch(semIp[0].text, /\(/);
  const wifi = payloadIssueList({ net_overlap: [{ via: "wifi", ip: "192.168.10.40", action: "mantido" }] });
  assert.match(wifi[0].text, /Wi‑Fi do local/);
  const pi = payloadIssueList({ net_overlap: [{ via: "wifi", ip: "192.168.10.40", action: "roteador_no_ip_da_pi" }] });
  assert.match(pi[0].text, /sem internet pelo Wi‑Fi/);
  assert.deepEqual(payloadIssueList({ net_overlap: [] }), []);
});

test("câmera pausada não alerta (agent ≥ 0.20.0)", () => {
  const r = payloadIssueList({
    buffers: { q1: { ok: false, paused: true, down_s: 0 }, q2: { ok: true, down_s: 0 } },
  });
  assert.deepEqual(r, []);
  const r2 = payloadIssueList({ buffers: { q1: { ok: false, paused: true }, q2: { ok: false, down_s: 300 } } });
  assert.equal(r2.length, 1);
  assert.match(r2[0].text, /q2/);
  assert.doesNotMatch(r2[0].text, /q1/);
});
