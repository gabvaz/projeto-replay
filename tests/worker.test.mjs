// Rotas principais do Worker contra um `wrangler dev --local` com banco e R2 próprios (pasta temporária).
// Cria arena, quadra e Pi pela API (ADMIN_TOKEN de teste, só deste Worker local) e percorre o que a Pi e o
// painel fazem: heartbeat, status por câmera, comandos (incl. segredos mascarados), envio de replay e página.
//   npm run test:worker   (~30 s; rode antes de subir)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { indexBytes, planTrim } from "../src/mp4.ts";
import { videoIndex, withFakeKeys } from "./fake-keys.mjs";

const root = path.resolve(import.meta.dirname, "..");
const PORT = 8700 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = `teste-${randomBytes(12).toString("hex")}`;
const persist = mkdtempSync(path.join(tmpdir(), "loop-worker-test-"));
const wrangler = path.join(root, "node_modules", "wrangler", "bin", "wrangler.js");
let server;
let log = "";

const api = async (p, { method = "GET", body, token, raw, headers = {} } = {}) => {
  const res = await fetch(BASE + p, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !raw ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* não é JSON */
  }
  return { status: res.status, json, text };
};
const adm = (p, o = {}) => api(`/admin${p}`, { ...o, token: ADMIN });

before(async () => {
  const mig = spawnSync(process.execPath, [wrangler, "d1", "migrations", "apply", "replay-db", "--local", "--persist-to", persist], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CI: "1" },
  });
  assert.equal(mig.status, 0, `migrations: ${mig.stderr || mig.stdout}`);
  server = spawn(
    process.execPath,
    [wrangler, "dev", "--local", "--port", String(PORT), "--persist-to", persist, "--var", `ADMIN_TOKEN:${ADMIN}`, "--var", "SESSION_SECRET:teste-local"],
    { cwd: root, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] },
  );
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));
  const until = Date.now() + 90_000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {
      /* subindo */
    }
    if (Date.now() > until) throw new Error(`wrangler dev não subiu:\n${log.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 500));
  }
});

after(async () => {
  if (server && server.exitCode === null) {
    const gone = new Promise((r) => server.once("exit", r));
    // wrangler sobe o workerd como filho: no Windows só o taskkill /T derruba a árvore
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    else server.kill();
    await Promise.race([gone, new Promise((r) => setTimeout(r, 5000))]);
  }
  try {
    rmSync(persist, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  } catch (err) {
    console.log(`(pasta temporária ficou: ${persist} — ${err.code})`);
  }
});

const ctx = {};

test("sem credencial: admin e edge recusam", async () => {
  assert.equal((await api("/admin/devices")).status, 401);
  assert.equal((await api("/edge/heartbeat", { method: "POST", body: {} })).status, 401);
  assert.equal((await api("/edge/heartbeat", { method: "POST", body: {}, token: "dev_errado" })).status, 401);
});

test("admin cria arena, quadras e Pi", async () => {
  const v = await adm("/venues", { method: "POST", body: { name: "Arena Teste Automatico" } });
  assert.equal(v.status, 201, v.text);
  ctx.venue = v.json;
  for (const name of ["Quadra Um", "Quadra Dois"]) {
    const c = await adm(`/venues/${ctx.venue.id}/courts`, { method: "POST", body: { name } });
    assert.equal(c.status, 201, c.text);
    (ctx.courts ??= []).push(c.json.public_key);
  }
  const d = await adm("/devices", { method: "POST", body: { venue_id: ctx.venue.id, name: "Pi teste" } });
  assert.equal(d.status, 201, d.text);
  assert.match(d.json.token, /^dev_/);
  ctx.device = d.json;
});

const hb = (extra = {}) =>
  api("/edge/heartbeat", {
    method: "POST",
    token: ctx.device.token,
    body: { agent_version: "0.18.0", courts: ctx.courts, buffer_alive: true, uptime_s: 100, ...extra },
  });

test("câmera ligada é por quadra (buffers.<quadra>.ok)", async () => {
  const [q1, q2] = ctx.courts;
  const r = await hb({ buffers: { [q1]: { ok: true, down_s: 0 }, [q2]: { ok: false, down_s: 300 } } });
  assert.equal(r.status, 200, r.text);
  assert.equal((await api(`/api/courts/${q1}`)).json.live, true);
  assert.equal((await api(`/api/courts/${q2}`)).json.live, false);
  const venue = await api(`/api/venues/${ctx.venue.public_key}`);
  assert.deepEqual(
    venue.json.courts.map((c) => [c.key, c.live]).sort(),
    [
      [q1, true],
      [q2, false],
    ].sort(),
  );
});

test("alerta “câmera parada” só da quadra parada; Pi antiga cai no sinal geral", async () => {
  const dev = (await adm("/devices")).json.devices.find((d) => d.id === ctx.device.id);
  const issues = dev.issues.join(" | ");
  assert.match(issues, new RegExp(`câmera parada: ${ctx.courts[1]} há 5 min`));
  assert.doesNotMatch(issues, new RegExp(ctx.courts[0]));
  await hb({ buffer_alive: true, buffers: undefined });
  assert.equal((await api(`/api/courts/${ctx.courts[1]}`)).json.live, true);
});

test("histórico da Pi pros gráficos (grava a cada 15 min ou quando há alerta)", async () => {
  await hb({ wifi: { dbm: -61 }, mem: { avail_mb: 512 }, temp_c: 80.5 }); // 80 °C = alerta "hot" → grava
  const h = await adm(`/devices/${ctx.device.id}/history?days=1`);
  assert.equal(h.status, 200, h.text);
  const last = h.json.points.at(-1);
  assert.deepEqual([last.temp, last.dbm, last.mem], [80.5, -61, 512]);
});

test("comando: painel cria → heartbeat entrega → Pi responde → painel vê", async () => {
  const c = await adm(`/devices/${ctx.device.id}/commands`, { method: "POST", body: { type: "diag" } });
  assert.equal(c.status, 201, c.text);
  const got = (await hb()).json.commands;
  assert.deepEqual(got.map((x) => [x.id, x.type]), [[c.json.id, "diag"]]);
  assert.equal((await hb()).json.commands.length, 0, "não entrega duas vezes");
  const r = await api(`/edge/commands/${c.json.id}/result`, { method: "POST", token: ctx.device.token, body: { ok: true, output: "tudo certo" } });
  assert.equal(r.status, 200, r.text);
  const list = (await adm(`/devices/${ctx.device.id}/commands`)).json.commands;
  const done = list.find((x) => x.id === c.json.id);
  assert.equal(done.status, "done");
  assert.equal(done.output, "tudo certo");
});

test("live: chave do YouTube some do banco depois de entregue", async () => {
  const key = "abcd-efgh-ijkl-mnop";
  const c = await adm(`/devices/${ctx.device.id}/commands`, {
    method: "POST",
    body: { type: "live", args: { action: "start", court_key: ctx.courts[0], key, max_minutes: 60 } },
  });
  assert.equal(c.status, 201, c.text);
  const sent = (await hb()).json.commands.find((x) => x.id === c.json.id);
  assert.equal(sent.args.key, key, "a Pi recebe a chave");
  const list = (await adm(`/devices/${ctx.device.id}/commands`)).text;
  assert.ok(!list.includes(key), "a chave não aparece mais no painel/banco");
});

test("esp_flash (migration 0023) e /edge/firmware com hash certo", async () => {
  const c = await adm(`/devices/${ctx.device.id}/commands`, { method: "POST", body: { type: "esp_flash" } });
  assert.equal(c.status, 201, c.text);
  const fw = await api("/edge/firmware", { token: ctx.device.token });
  assert.equal(fw.status, 200, fw.text);
  const bin = Buffer.from(fw.json.b64, "base64");
  assert.equal(createHash("sha256").update(bin).digest("hex"), fw.json.sha256);
  assert.match(fw.json.version, /^\d+\.\d+\.\d+$/);
  assert.equal((await api("/edge/firmware")).status, 401);
});

test("wifi_edit: conectar agora (switch) aceito; ação inválida recusada", async () => {
  const uuid = "0f5a2c1e-1111-2222-3333-444455556666";
  const ok = await adm(`/devices/${ctx.device.id}/commands`, { method: "POST", body: { type: "wifi_edit", args: { action: "switch", uuid, name: "loop-casa" } } });
  assert.equal(ok.status, 201, ok.text);
  const bad = await adm(`/devices/${ctx.device.id}/commands`, { method: "POST", body: { type: "wifi_edit", args: { action: "apagar-tudo", uuid } } });
  assert.equal(bad.status, 400);
  const sent = (await hb()).json.commands.filter((x) => x.type === "wifi_edit");
  assert.deepEqual(sent.map((x) => x.args.action), ["switch"]);
});

test("replay: slot → envio → aparece na página da quadra e toca", async () => {
  const q1 = ctx.courts[0];
  const slot = await api("/edge/clips/upload-slot", { method: "POST", token: ctx.device.token, body: { court_key: q1, aspect: "16:9" } });
  assert.equal(slot.status, 200, slot.text);
  const fake = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypmp42"), randomBytes(2048)]);
  const up = await api(slot.json.upload_url, { method: "PUT", token: ctx.device.token, raw: fake, headers: { "content-type": "video/mp4" } });
  assert.equal(up.status, 200, up.text);
  assert.equal(up.json.bytes, fake.length);
  const clips = await api(`/api/courts/${q1}/clips`);
  assert.equal(clips.status, 200, clips.text);
  const listed = JSON.stringify(clips.json);
  assert.ok(listed.includes(slot.json.clip_id), `replay na página da quadra: ${listed.slice(0, 300)}`);
  assert.ok(listed.includes('"16:9"'), "formato do replay vai junto");
  const play = await fetch(`${BASE}/clips/${slot.json.clip_id}`, { headers: { range: "bytes=0-99" } });
  assert.equal(play.status, 206);
  assert.equal((await play.arrayBuffer()).byteLength, 100);
  const other = await api("/edge/clips/upload-slot", { method: "POST", token: ctx.device.token, body: { court_key: "quadra-de-outra-arena" } });
  assert.equal(other.status, 404, "quadra fora da arena da Pi é recusada");
});

test("corte: baixa só o trecho; pedido ruim e arquivo estranho são recusados", async () => {
  const q2 = ctx.courts[1];
  const slot = await api("/edge/clips/upload-slot", { method: "POST", token: ctx.device.token, body: { court_key: q2, aspect: "16:9" } });
  const mp4 = readFileSync(path.join(root, "tests", "fixtures", "replay.mp4"));
  const up = await api(slot.json.upload_url, { method: "PUT", token: ctx.device.token, raw: mp4, headers: { "content-type": "video/mp4" } });
  assert.equal(up.status, 200, up.text);
  const url = `${BASE}/clips/${slot.json.clip_id}`;
  const res = await fetch(`${url}?start=2&end=4&download=1`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition"), /trecho\.mp4/);
  const out = Buffer.from(await res.arrayBuffer());
  assert.equal(out.length, Number(res.headers.get("content-length") ?? out.length));
  assert.equal(out.subarray(4, 8).toString(), "ftyp");
  assert.ok(out.length > 1000 && out.length < mp4.length * 0.6, `${out.length} de ${mp4.length}`);
  // câmera lenta: os mesmos quadros (o arquivo só perde o som), com nome próprio
  const slow = await fetch(`${url}?start=2&end=4&slow=1&download=1`);
  assert.equal(slow.status, 200);
  assert.match(slow.headers.get("content-disposition"), /camera-lenta\.mp4/);
  const slowOut = Buffer.from(await slow.arrayBuffer());
  assert.equal(slowOut.subarray(4, 8).toString(), "ftyp");
  assert.ok(slowOut.length <= out.length, `${slowOut.length} de ${out.length}`);
  for (const q of ["start=4&end=2", "start=a&end=2", "start=1", "start=-1&end=3"]) assert.equal((await fetch(`${url}?${q}`)).status, 400, q);
  assert.equal((await fetch(`${url}?start=50&end=60`)).status, 422);
  // o replay do teste anterior não é um MP4 de verdade
  const fake = (await api(`/api/courts/${ctx.courts[0]}/clips`)).json.clips[0].id;
  assert.equal((await fetch(`${BASE}/clips/${fake}?start=1&end=3`)).status, 422);
});

test("dias com replay e quadras irmãs (achar o lance)", async () => {
  const q = (await api(`/api/courts/${ctx.courts[1]}`)).json;
  assert.deepEqual(q.days, [{ date: q.today, count: 1 }]);
  assert.deepEqual(q.courts.map((c) => c.key).sort(), [...ctx.courts].sort());
  const v = (await api(`/api/venues/${ctx.venue.public_key}`)).json;
  assert.deepEqual(v.days, [{ date: v.today, count: 2 }]);
  // dias por quadra: a página troca de quadra sem pedir de novo, e a soma tem de bater com a da arena
  assert.equal(v.courts.reduce((n, co) => n + co.days.reduce((m, d) => m + d.count, 0), 0), 2);
  assert.deepEqual(v.courts.find((co) => co.key === ctx.courts[1]).days, [{ date: v.today, count: 1 }]);
});

test("link do jogo: prévia com o horário certo e a foto; link torto abre o site sem quebrar", async () => {
  const og = (html, p) => new RegExp(`<meta property="og:${p}" content="([^"]*)"`).exec(html)?.[1];
  const arena = ctx.venue.public_key;
  const [, q2] = ctx.courts;
  const { today } = (await api(`/api/courts/${q2}`)).json;
  const [clip] = (await api(`/api/courts/${q2}/clips`)).json.clips;
  const up = await api(`/edge/clips/${clip.id}/thumbnail`, { method: "PUT", token: ctx.device.token, raw: randomBytes(64), headers: { "content-type": "image/jpeg" } });
  assert.equal(up.status, 200, up.text);

  const hours = `${clip.hour}-${clip.hour + 1}`;
  const page = await api(`/jogo/${arena}/${q2}/${today}/${hours}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /<div id="root">/);
  assert.match(og(page.text, "title"), new RegExp(`^Lances do jogo de ${today.slice(8)}/${today.slice(5, 7)}, ${clip.hour}h `));
  assert.equal(og(page.text, "description"), "Quadra Dois, Arena Teste Automatico. 1 replay pra ver, salvar e enviar.");
  // o wrangler dev se apresenta com o domínio de produção: o que importa é o caminho, com endereço completo
  assert.match(og(page.text, "image"), new RegExp(`^https?://[^/]+/clips/${clip.id}/thumb\\.jpg$`));
  assert.match(og(page.text, "url"), new RegExp(`^https?://[^/]+/jogo/${arena}/${q2}/${today}/${hours}$`));

  // arena toda soma as quadras; outra hora não conta o lance nem põe foto
  assert.match(og((await api(`/jogo/${arena}/todas/${today}/0-24`)).text, "description"), /^Arena Teste Automatico\. 2 replays/);
  const empty = clip.hour === 0 ? "5-6" : `${clip.hour - 1}-${clip.hour}`;
  const none = (await api(`/jogo/${arena}/${q2}/${today}/${empty}`)).text;
  assert.equal(og(none, "description"), "Quadra Dois, Arena Teste Automatico. Veja os replays do jogo.");
  assert.equal(og(none, "image"), undefined);

  for (const bad of [`${arena}/${q2}/${today}/21-19`, `${arena}/${q2}/ontem/19-21`, `${arena}/nao-existe/${today}/19-21`, `nao-existe/${q2}/${today}/19-21`]) {
    const r = await api(`/jogo/${bad}`);
    assert.equal(r.status, 200, bad);
    assert.equal(og(r.text, "title"), "loop", bad);
  }
});

test("ícone na tela inicial abre direto na arena", async () => {
  const res = await fetch(`${BASE}/api/venues/${ctx.venue.public_key}/manifest`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /^application\/manifest\+json/);
  const m = await res.json();
  assert.equal(m.start_url, `/arenas/${ctx.venue.public_key}`);
  assert.equal(m.name, "loop Arena Teste Automatico");
  for (const { src } of m.icons) assert.match((await fetch(BASE + src)).headers.get("content-type"), /^image\/png/, src);
  assert.equal((await fetch(`${BASE}/api/venues/nao-existe/manifest`)).status, 404);
});

/* ------------------------------------------------------------------ portal da arena */

/** PNG 300x200 mínimo (só o cabeçalho importa pro servidor ler o tamanho). */
const png = (w, h) => {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const dono = (p, o = {}) => api(`/portal${p}`, { ...o, headers: { cookie: ctx.cookie, ...(o.raw ? { "x-requested-with": "replay" } : {}), ...o.headers } });
const answer = (id, body) => api(`/edge/commands/${id}/result`, { method: "POST", token: ctx.device.token, body });

test("portal: dono entra e vê só a arena dele no Início", async () => {
  const cred = { email: "dono@teste.local", password: `t-${randomBytes(8).toString("hex")}` };
  const acc = await adm(`/venues/${ctx.venue.id}/accounts`, { method: "POST", body: cred });
  assert.equal(acc.status, 201, acc.text);
  const res = await fetch(`${BASE}/portal/session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cred) });
  assert.equal(res.status, 200);
  ctx.cookie = res.headers.get("set-cookie").split(";")[0];
  await hb({ buffers: { [ctx.courts[0]]: { ok: true }, [ctx.courts[1]]: { ok: false, down_s: 120 } }, button_alive: true });
  const h = await dono("/home?days=1");
  assert.equal(h.status, 200, h.text);
  assert.equal(h.json.totals.created, 2);
  assert.deepEqual([h.json.status.level, h.json.status.recording, h.json.status.buttons_ok], ["warn", 1, true]);
  assert.deepEqual(h.json.status.issues, [{ code: "camera", courts: ["Quadra Dois"], down_s: 120 }]);
  assert.equal(h.json.courts.length, 2);
  assert.equal((await api("/portal/home")).status, 401);
});

test("portal: enquadrar muda só a quadra escolhida e não mostra senha nem endereço da câmera", async () => {
  const [q1, q2] = ctx.courts;
  assert.equal((await dono("/video")).json.known, false);
  assert.equal((await dono("/video/refresh", { method: "POST", body: {} })).json.requested, 2);
  assert.equal((await dono("/video/refresh", { method: "POST", body: { photo: true } })).json.requested, 0, "já pedido: não repete");
  const cmds = (await hb()).json.commands;
  assert.deepEqual(cmds.map((x) => x.type).sort(), ["get_cameras", "snapshot"]);
  const config = {
    cameras: [
      { court_key: q1, rtsp: "rtsp://admin:***@192.168.10.11/ch1", rotation: 90, mac: "aa:bb:cc:dd:ee:ff", audio: true },
      { court_key: q2, rtsp: "rtsp://admin:***@192.168.10.12/ch1", format: "16:9", crop: { x: 0.2, y: 0.5, zoom: 1.5 } },
    ],
    buttons: [{ rf: "123", court_key: q1 }],
  };
  const read = cmds.find((x) => x.type === "get_cameras").id;
  const shot = cmds.find((x) => x.type === "snapshot").id;
  await answer(read, { ok: true, output: JSON.stringify({ ...config, streams: { [q1]: { height: 720 } } }) });
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), randomBytes(64)]);
  assert.equal((await api(`/edge/commands/${shot}/files/${q1}.jpg`, { method: "PUT", token: ctx.device.token, raw: jpg, headers: { "content-type": "image/jpeg" } })).status, 200);
  await answer(shot, { ok: true, output: "ok" });

  const v = await dono("/video");
  assert.ok(!/rtsp|192\.168|aa:bb|123/.test(v.text.replace(/cmd_[0-9a-f]+/g, "")), "nada técnico sai pro dono");
  const [a, b] = [q1, q2].map((k) => v.json.courts.find((x) => x.key === k));
  assert.deepEqual([a.format, a.crop, a.rotation, a.stream_height, a.ready], ["9:16", { x: 0.5, y: 0.5, zoom: 1 }, 90, 720, true]);
  assert.deepEqual([b.format, b.crop.zoom, b.photo, b.photo_failed], ["16:9", 1.5, null, true]);
  assert.equal((await dono(a.photo.url.replace("/portal", ""))).status, 200);
  assert.equal((await api(a.photo.url)).status, 401);

  for (const body of [{ format: "4:3" }, { format: "9:16", crop: { x: 2, y: 0, zoom: 1 } }, { format: "9:16", crop: { x: 0.5, y: 0.5, zoom: 9 } }])
    assert.equal((await dono(`/video/courts/${a.id}`, { method: "PUT", body })).status, 400);
  assert.equal((await dono("/video/courts/outra", { method: "PUT", body: { format: "9:16", crop: null } })).status, 404);

  // duas quadras seguidas, antes da Pi buscar: a segunda gravação leva a primeira junto
  const s1 = await dono(`/video/courts/${a.id}`, { method: "PUT", body: { format: "16:9", crop: { x: 0.1, y: 0.9, zoom: 1.25 } } });
  assert.equal(s1.status, 201, s1.text);
  assert.equal((await dono(`/video/courts/${b.id}`, { method: "PUT", body: { format: "9:16", crop: null } })).status, 201);
  const sent = (await hb()).json.commands.filter((x) => x.type === "set_cameras").at(-1).args.config;
  assert.deepEqual(sent.buttons, config.buttons);
  assert.deepEqual(sent.cameras[0], { ...config.cameras[0], format: "16:9", crop: { x: 0.1, y: 0.9, zoom: 1.25 } });
  assert.deepEqual(sent.cameras[1], { court_key: q2, rtsp: config.cameras[1].rtsp });
  await answer(s1.json.id, { ok: true, output: "gravado" });
  assert.equal((await dono("/video")).json.saves.find((x) => x.id === s1.json.id).status, "done");
});

test("portal: logo da arena vai pro vídeo, não vira patrocinador e sai junto com a marca", async () => {
  const up = (p, raw, type = "image/png") => dono(p, { method: "PUT", raw, headers: { "content-type": type } });
  assert.equal((await up("/branding/logo/source", png(900, 600))).status, 200);
  const edit = JSON.stringify({ shape: "wide", zoom: 1.2, bg: "plate" });
  const r = await up(`/branding/logo?edit=${encodeURIComponent(edit)}`, png(300, 200));
  assert.equal(r.status, 200, r.text);
  assert.equal((await up("/branding/logo", Buffer.from("<svg onload=alert(1)>"), "image/svg+xml")).status, 415);
  const me = (await dono("/me")).json;
  assert.deepEqual([me.logo_source, me.logo_edit.zoom], [true, 1.2]);
  assert.equal((await fetch(BASE + me.brand.logo_url)).status, 200);
  assert.equal((await dono("/branding/logo/source")).status, 200);

  const mine = async () => (await dono("/sponsors")).json.sponsors.find((s) => s.kind === "logo");
  const logo = await mine();
  assert.deepEqual([logo.active, logo.image_w, logo.image_h], [true, 300, 200]);
  const edge = async () => (await api("/edge/sponsors", { token: ctx.device.token })).json;
  assert.deepEqual((await edge()).items.map((x) => [x.id, x.ext]), [[logo.id, "png"]]);
  assert.equal((await api(`/edge/sponsors/${logo.id}/image`, { token: ctx.device.token })).status, 200);
  assert.deepEqual((await api(`/api/venues/${ctx.venue.public_key}`)).json.sponsors, [], "não aparece como patrocinador no site");
  // vídeo em pé feito no celular: a página do replay recebe a logo com a posição nos dois formatos
  const [clip] = (await api(`/api/courts/${ctx.courts[1]}/clips`)).json.clips;
  const page = (await api(`/api/clips/${clip.id}`)).json;
  assert.deepEqual(page.sponsors, []);
  assert.equal(page.video_logos.length, 1);
  const [vl] = page.video_logos;
  assert.deepEqual([vl.ratio, vl.x, vl.y, vl.w, vl.x16, vl.y16, vl.w16], [1.5, logo.x, logo.y, logo.w, logo.x16, logo.y16, logo.w16]);
  assert.equal((await fetch(BASE + vl.image_url)).status, 200);
  const event = (type) => api(`/api/clips/${clip.id}/events`, { method: "POST", body: { type } });
  assert.equal((await event("download")).status, 200, "salvou o vídeo em pé");
  assert.equal((await event("outro")).status, 400);
  assert.equal((await dono(`/sponsors/${logo.id}`, { method: "DELETE", body: {} })).status, 409);

  // logo nova e bem mais alta: mantém a posição escolhida, sem sair do quadro
  const moved = await dono("/sponsors/layout", { method: "PUT", body: { format: "16:9", items: [{ id: logo.id, x: 0.4, y: 0.9, w: 0.1 }] } });
  assert.equal(moved.status, 200, moved.text);
  const swapped = await up("/branding/logo", png(200, 400));
  assert.equal(swapped.status, 200, swapped.text);
  const taller = await mine();
  assert.equal(taller.id, logo.id);
  assert.equal(taller.x16, 0.4);
  assert.ok(taller.y16 + (0.1 * 1280 * 2) / 720 <= 1.0001, String(taller.y16));

  await dono(`/sponsors/${logo.id}`, { method: "PATCH", body: { active: false } });
  assert.equal((await edge()).version, "none", "desligada: a Pi não sobrepõe nada");
  assert.equal((await dono(`/sponsors/${logo.id}/image`)).status, 200, "a tela do dono ainda mostra");
  assert.equal((await dono("/branding/logo", { method: "DELETE", body: {} })).status, 200);
  assert.equal(await mine(), undefined);
  assert.equal((await dono("/branding/logo/source")).status, 404);
});

test("corte: marca falsa de quadro-chave (chip de vídeo da Pi) não rouba o começo do trecho", async () => {
  const mp4 = readFileSync(path.join(root, "tests", "fixtures", "replay.mp4"));
  const plan = planTrim(new Uint8Array(mp4.subarray(0, indexBytes(mp4))), 2, 4);
  const marked = Buffer.from(mp4);
  marked[plan.key + 4] = 0x41; // tipo 1: quadro comum, com o índice ainda dizendo que é quadro-chave
  const slot = await api("/edge/clips/upload-slot", { method: "POST", token: ctx.device.token, body: { court_key: ctx.courts[1], aspect: "16:9" } });
  const up = await api(slot.json.upload_url, { method: "PUT", token: ctx.device.token, raw: marked, headers: { "content-type": "video/mp4" } });
  assert.equal(up.status, 200, up.text);
  const res = await fetch(`${BASE}/clips/${slot.json.clip_id}?start=2&end=4`);
  assert.equal(res.status, 200);
  const size = (await res.arrayBuffer()).byteLength;
  assert.ok(size > plan.head.length + plan.to - plan.from, "voltou um quadro-chave");
});

test("replay inteiro: sai sem as marcas falsas de quadro-chave, igual por qualquer pedaço pedido", async () => {
  const mp4 = readFileSync(path.join(root, "tests", "fixtures", "replay.mp4"));
  const { keys } = videoIndex(mp4);
  const marked = withFakeKeys(mp4, [keys[1] + 3, keys[2] + 5, keys[3] + 1]);
  const slot = await api("/edge/clips/upload-slot", { method: "POST", token: ctx.device.token, body: { court_key: ctx.courts[1], aspect: "16:9" } });
  const up = await api(slot.json.upload_url, { method: "PUT", token: ctx.device.token, raw: marked, headers: { "content-type": "video/mp4" } });
  assert.equal(up.status, 200, up.text);
  const url = `${BASE}/clips/${slot.json.clip_id}`;
  const get = async (range, q = "") => {
    const r = await fetch(url + q, range ? { headers: { range } } : {});
    return { status: r.status, len: r.headers.get("content-length"), range: r.headers.get("content-range"), etag: r.headers.get("etag"), body: Buffer.from(await r.arrayBuffer()) };
  };
  const all = await get();
  assert.equal(all.status, 200);
  assert.equal(all.body.length, marked.length);
  assert.deepEqual(videoIndex(all.body).keys, keys);
  const end = videoIndex(marked).moov.end + 8;
  assert.ok(all.body.subarray(end).equals(marked.subarray(end)), "depois do índice, os mesmos bytes");
  assert.ok((await get(null, "?download=1")).body.equals(all.body), "o arquivo salvo também");
  for (const [a, b] of [[0, null], [0, 1], [10, 200], [end - 5, end + 5], [end - 5, null], [end, end + 99], [70000, null]]) {
    if (a >= marked.length) continue;
    const r = await get(`bytes=${a}-${b ?? ""}`);
    assert.equal(r.status, 206);
    const last = Math.min(b ?? marked.length - 1, marked.length - 1);
    assert.equal(r.range, `bytes ${a}-${last}/${marked.length}`);
    assert.ok(r.body.equals(all.body.subarray(a, last + 1)), `pedaço ${a}-${b}`);
  }
  const same = await fetch(url, { headers: { "if-none-match": all.etag } });
  assert.equal(same.status, 304);
  const head = await fetch(url, { method: "HEAD" });
  assert.equal(head.status, 200);
});
