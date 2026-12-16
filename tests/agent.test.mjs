// Funções puras do agent (edge/agent.mjs). LOOP_AGENT_TEST=1: importar não liga câmera, botão nem heartbeat.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.LOOP_AGENT_TEST = "1";
const A = await import("../edge/agent.mjs");

const cfg = (cams, buttons = []) => A.parseCamerasConfig({ cameras: cams, buttons });
const cam = (k, extra = {}) => ({ court_key: k, rtsp: `rtsp://u:p@10.0.0.${k.length}/s`, ...extra });

test("parseCamerasConfig: padrões, botões e quadra sem chave", () => {
  const { cams, buttons } = cfg([cam("q1"), { rtsp: "x" }, cam("q2", { transport: "udp", audio: true, format: "16:9", rotation: 90 })], [
    { rf: "abc", court_key: "q1" },
    { rf: "", court_key: "q2" },
  ]);
  assert.equal(cams.length, 2);
  assert.deepEqual(
    { t: cams[0].transport, a: cams[0].audio, f: cams[0].format, c: cams[0].crop },
    { t: "tcp", a: false, f: "9:16", c: null },
  );
  assert.deepEqual({ t: cams[1].transport, a: cams[1].audio, f: cams[1].format, r: cams[1].rotation }, { t: "udp", a: true, f: "16:9", r: 90 });
  assert.deepEqual(buttons, [["abc", "q1"]]);
});

test("diffCameras: recorte/formato/rotação não reiniciam o ffmpeg e mantêm o objeto", () => {
  const cur = cfg([cam("q1"), cam("q22")]).cams;
  cur[0].rtsp = "rtsp://u:p@10.0.0.99/s"; // IP reencontrado pelo MAC (não está no arquivo)
  const before = cur[0];
  const d = A.diffCameras(cur, cfg([cam("q1", { crop: { x: 0.2, y: 0.5, zoom: 1.5 }, format: "16:9", rotation: 180 }), cam("q22")]).cams);
  assert.deepEqual([d.restart, d.added, d.removed, d.tweaked], [[], [], [], ["q1"]]);
  assert.equal(d.next[0], before, "mesmo objeto");
  assert.equal(d.next[0].rtsp, "rtsp://u:p@10.0.0.99/s", "IP reencontrado preservado");
  assert.deepEqual({ f: d.next[0].format, r: d.next[0].rotation, z: d.next[0].crop.zoom }, { f: "16:9", r: 180, z: 1.5 });
});

test("diffCameras: RTSP, transporte ou som reiniciam só aquela câmera; nova e removida", () => {
  const cur = cfg([cam("q1"), cam("q22"), cam("q333")]).cams;
  const d = A.diffCameras(
    cur,
    cfg([cam("q1", { rtsp: "rtsp://u:p@10.0.0.50/s" }), cam("q22", { audio: true }), cam("q4444")]).cams,
  );
  assert.deepEqual(d.restart, ["q1", "q22"]);
  assert.deepEqual(d.added, ["q4444"]);
  assert.deepEqual(d.removed, ["q333"]);
  assert.deepEqual(d.next.map((c) => c.court_key), ["q1", "q22", "q4444"]);
});

test("diffCameras: nada mudou", () => {
  const cur = cfg([cam("q1")]).cams;
  const d = A.diffCameras(cur, cfg([cam("q1")]).cams);
  assert.deepEqual([d.restart, d.added, d.removed, d.tweaked], [[], [], [], []]);
});

test("normCrop: limites e centro sem zoom = null", () => {
  assert.equal(A.normCrop(null), null);
  assert.equal(A.normCrop({ x: 0.5, y: 0.5, zoom: 1 }), null);
  assert.deepEqual(A.normCrop({ x: -3, y: 9, zoom: 7 }), { x: 0, y: 1, zoom: 2 });
  assert.deepEqual(A.normCrop({ x: "0.12345", y: "a", zoom: 1.25 }), { x: 0.123, y: 0.5, zoom: 1.25 });
});

test("normFormat: só 16:9 ou 9:16", () => {
  assert.equal(A.normFormat("16:9"), "16:9");
  assert.equal(A.normFormat("4:3"), "9:16");
  assert.equal(A.normFormat(undefined), "9:16");
});

test("storyFilter: tamanhos de saída e rotação", () => {
  assert.equal(A.storyFilter(0), "crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=540:960");
  assert.equal(A.storyFilter(90), "transpose=1,scale=540:960");
  assert.match(A.storyFilter(0, null, "16:9"), /scale=1280:720$/);
  assert.match(A.storyFilter(180, { x: 0.2, y: 0.5, zoom: 1.5 }), /^hflip,vflip,crop=w=.*\/1\.5\/2\)\*2.*x=\(iw-ow\)\*0\.2.*scale=540:960$/);
});

test("redactRtsp: senha nunca aparece", () => {
  assert.equal(A.redactRtsp("rtsp://admin:S3nh%40!@10.0.0.2:554/x"), "rtsp://admin:***@10.0.0.2:554/x");
  assert.equal(A.redactRtsp("erro em RTSP://u:x@h/a e rtsp://v:y@h/b"), "erro em RTSP://u:***@h/a e rtsp://v:***@h/b");
});

test("ESP: INFO do firmware 1.1.0 e reinício detectado pelo tempo ligado", () => {
  A.noteEspInfo("INFO FW=1.1.0 UP=100 RESET=POWERON");
  let e = A.espState();
  assert.deepEqual({ fw: e.fw, reset: e.reset, reboots: e.reboots }, { fw: "1.1.0", reset: "POWERON", reboots: 0 });
  assert.ok(e.up_s >= 100 && e.up_s < 105);
  A.noteEspInfo("INFO FW=1.1.0 UP=160 RESET=POWERON"); // 60 s depois (relógio do teste não andou: tolera 30 s)
  assert.equal(A.espState().reboots, 0);
  A.noteEspInfo("INFO FW=1.1.0 UP=3 RESET=BROWNOUT");
  e = A.espState();
  assert.deepEqual({ reset: e.reset, reboots: e.reboots }, { reset: "BROWNOUT", reboots: 1 });
  A.noteEspInfo("INFO lixo"); // sem UP: ignora
  A.noteEspInfo("INFO FW=1.1.0 UP=0 RESET=POWERON\uFFFDETS JUL 29 2019"); // cortada por reset (visto na Pi 16/12)
  assert.equal(A.espState().reset, "BROWNOUT");
});

test("ESP: firmware 1.2.0 manda RF (sinais ouvidos)", () => {
  A.noteEspInfo("INFO FW=1.2.0 UP=10 RESET=POWERON RF=7");
  assert.equal(A.espState().rf_heard, 7);
  A.noteEspInfo("INFO FW=1.1.0 UP=20 RESET=POWERON"); // 1.1.0 não manda RF
  assert.equal(A.espState().rf_heard, null);
});

test("runProc: processo sai mas um neto segura a saída → resolve em segundos (não trava o heartbeat)", async () => {
  // o filho sai na hora; o neto herda o stdout e fica 20 s vivo: antes da 0.18.2 o "close" só vinha em 20 s
  const code = "require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{},20000)'],{stdio:['ignore','inherit','inherit'],detached:true}).unref();console.log('filho ok')";
  const t0 = Date.now();
  const r = await A.runProc(process.execPath, ["-e", code], { timeoutMs: 60_000 });
  assert.ok(Date.now() - t0 < 14_000, `demorou ${Date.now() - t0} ms`); // folga de 10 s depois do exit (o neto vive 20 s)
  assert.equal(r.code, 0);
  assert.match(r.out, /filho ok/);
});

test("runProc: estourou o tempo → mata e resolve", async () => {
  const t0 = Date.now();
  const r = await A.runProc(process.execPath, ["-e", "setTimeout(()=>{},60000)"], { timeoutMs: 500 });
  assert.ok(Date.now() - t0 < 5000);
  assert.notEqual(r.code, 0);
});

test("parseNetOverlap: linhas do loop-netwatch", () => {
  assert.deepEqual(A.parseNetOverlap("cabo 192.168.10.23 desligado\nwifi 192.168.10.40 mantido"), [
    { via: "cabo", ip: "192.168.10.23", action: "desligado" },
    { via: "wifi", ip: "192.168.10.40", action: "mantido" },
  ]);
  assert.deepEqual(A.parseNetOverlap("cabo - desligado"), [{ via: "cabo", ip: null, action: "desligado" }]);
  assert.deepEqual(A.parseNetOverlap(""), []);
  assert.deepEqual(A.parseNetOverlap("lixo qualquer\nwifi 1.2.3.4 Mantido!"), []);
});

test("pausar câmera: parse e diff tratam como troca do buffer", () => {
  const cur = cfg([cam("q1"), cam("q2")]).cams;
  assert.equal(cur[0].paused, false);
  const p = cfg([cam("q1", { paused: true }), cam("q2")]).cams;
  assert.equal(p[0].paused, true);
  const d = A.diffCameras(cur, p);
  assert.deepEqual(d.restart, ["q1"]);
  assert.deepEqual(d.removed, []);
  const back = A.diffCameras(p, cfg([cam("q1"), cam("q2")]).cams);
  assert.deepEqual(back.restart, ["q1"]);
  // só "true" pausa (string ou 1 não)
  assert.equal(cfg([cam("q1", { paused: "true" })]).cams[0].paused, false);
});
