const STEPS = [
  { id: "login", label: "1 · Login" },
  { id: "arena", label: "2 · Arena" },
  { id: "pi", label: "3 · Pi SSH" },
  { id: "wifi", label: "4 · Wi‑Fi" },
  { id: "bootstrap", label: "5 · Install" },
  { id: "device", label: "6 · Device" },
  { id: "net", label: "7 · Rede cams" },
  { id: "cameras", label: "8 · Câmeras" },
  { id: "rf", label: "9 · RF" },
  { id: "done", label: "10 · Ativar" },
];

const BRANDS = {
  intelbras: {
    label: "Intelbras",
    path: "/cam/realmonitor?channel=1&subtype=1",
  },
  hilook: {
    label: "HiLook / Hikvision",
    path: "/Streaming/Channels/102",
  },
  generico: {
    label: "Genérico / ONVIF",
    path: "/onvif1",
  },
};

const emptyCam = () => ({
  court_key: "",
  brand: "intelbras",
  ip: "",
  cam_user: "admin",
  cam_password: "",
  rtsp: "",
  transport: "tcp",
  rotation: 0,
  /** canal do gravador (DVR/NVR); 1 = câmera IP comum */
  channel: 1,
  rtsp_ok: false,
  tunnel_url: "",
  // Modo B: preenchidos pela descoberta (qualquer marca)
  mac: "",
  label: "",
  onvif_xaddr: "",
  http_port: "",
  rtsp_port: "",
});

const state = {
  step: "login",
  email: "",
  venueId: "",
  venueName: "",
  host: "192.168.0.12",
  user: "pi",
  sudoPassword: "",
  hostname: "loop-arcoplay",
  deviceName: "Pi Arcoplay",
  courtKey: "",
  cameras: [emptyCam()],
  buttons: [],
  scanHosts: [],
  netStatus: null,
  /** "own" = Modo A (rede própria, switch PoE na Pi) · "arena" = Modo B (câmeras já instaladas) */
  netMode: "own",
  /** hostname real da Pi (do teste SSH) — usado pra reconhecê-la depois de trocar de rede */
  piHostname: "",
  wifi: null,
  wifiScan: [],
  switching: null,
  discovery: null,
  listenSec: 20,
  showAllDevices: false,
  lastAssigned: "",
  aliasPersist: true,
  /** slug público da arena escolhida + quadras dela (pra validar COURT_KEY) */
  venueKey: "",
  venueCourts: [],
  /** o que já está na Pi (/etc/replay): device atual, cameras.json */
  piConfig: null,
  devices: null,
  camsLoaded: false,
  /** IP do Tailscale da Pi (100.x), aprendido do status de rede — fallback do Procurar Pi */
  piTailscale: "",
  done: new Set(),
};

/* Progresso sobrevive a recarregar a página. Senhas (sudo, câmeras) e RTSP nunca vão pro storage. */
const LS_KEY = "loop-setup-v1";
const PERSIST_KEYS = [
  "step", "email", "venueId", "venueName", "venueKey", "host", "user", "hostname",
  "deviceName", "netMode", "piHostname", "listenSec", "aliasPersist", "piTailscale",
];

function saveProgress() {
  try {
    const d = { done: [...state.done] };
    for (const k of PERSIST_KEYS) d[k] = state[k];
    localStorage.setItem(LS_KEY, JSON.stringify(d));
  } catch {
    /* storage indisponível: segue sem salvar */
  }
}

function loadProgress() {
  try {
    const d = JSON.parse(localStorage.getItem(LS_KEY) || "null");
    if (!d || typeof d !== "object") return;
    for (const k of PERSIST_KEYS) if (k in d) state[k] = d[k];
    state.done = new Set(Array.isArray(d.done) ? d.done : []);
    if (!STEPS.some((x) => x.id === state.step)) state.step = "login";
  } catch {
    /* ignora progresso corrompido */
  }
}

function resetProgress() {
  try {
    localStorage.removeItem(LS_KEY);
  } catch {
    /* nada */
  }
  location.reload();
}

let rfPollTimer = null;
let busyDepth = 0;

const $ = (sel) => document.querySelector(sel);
const panel = $("#panel");
const logEl = $("#log");

async function api(path, method = "GET", body) {
  const res = await fetch(path, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const bits = [data.error, data.detail].filter(Boolean);
    const msg = bits.length ? bits.join("\n\n") : `http_${res.status}`;
    const err = new Error(msg);
    err.detail = data.detail;
    err.data = data;
    throw err;
  }
  return data;
}

function showLog(text) {
  if (!text) {
    logEl.hidden = true;
    return;
  }
  logEl.hidden = false;
  logEl.textContent = text;
}

function clearRfPoll() {
  if (rfPollTimer) {
    clearInterval(rfPollTimer);
    rfPollTimer = null;
  }
}

function stepIndex(id) {
  return STEPS.findIndex((s) => s.id === id);
}

function canVisit(id) {
  const idx = stepIndex(id);
  if (idx < 0) return false;
  if (state.done.has(id) || state.step === id) return true;
  let firstOpen = STEPS.length;
  for (let i = 0; i < STEPS.length; i++) {
    if (!state.done.has(STEPS[i].id)) {
      firstOpen = i;
      break;
    }
  }
  return idx <= firstOpen;
}

function renderSteps() {
  const nav = $("#steps");
  nav.innerHTML = STEPS.map((s) => {
    const cls = [
      state.step === s.id ? "active" : "",
      state.done.has(s.id) ? "done" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const disabled = canVisit(s.id) ? "" : "disabled";
    return `<button type="button" data-step="${s.id}" class="${cls}" ${disabled}>${s.label}</button>`;
  }).join("") + `<button type="button" class="reset" id="resetWizard" title="Apaga o progresso salvo neste navegador">↺ Recomeçar</button>`;
  $("#resetWizard").onclick = () => {
    if (confirm("Recomeçar o wizard do passo 1? (não mexe na Pi nem na nuvem)")) resetProgress();
  };
  nav.querySelectorAll("button[data-step]").forEach((btn) => {
    btn.onclick = () => {
      if (btn.disabled) return;
      const id = btn.dataset.step;
      if (!canVisit(id)) return;
      state.step = id;
      render();
    };
  });
}

function field(label, key, opts = {}) {
  const val = state[key] ?? "";
  if (opts.type === "password") {
    return `<label>${label}<span class="pw"><input type="password" data-key="${key}" value="${escapeAttr(val)}" autocomplete="off" /><button type="button" class="eye" data-eye title="Mostrar/ocultar">👁</button></span></label>`;
  }
  return `<label>${label}<input data-key="${key}" value="${escapeAttr(val)}" ${opts.placeholder ? `placeholder="${opts.placeholder}"` : ""} /></label>`;
}

function escapeAttr(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function bindInputs(root) {
  root.querySelectorAll("[data-key]").forEach((el) => {
    el.addEventListener("input", () => {
      state[el.dataset.key] = el.value;
    });
  });
}

function actions(primaryLabel, extra = "") {
  return `<div class="actions">
    <button type="button" class="btn primary" id="go">${primaryLabel}</button>
    ${extra}
  </div>
  <p class="msg" id="msg"></p>`;
}

function setMsg(text, ok) {
  const el = $("#msg");
  if (!el) return;
  el.className = `msg ${ok ? "ok" : "err"}`;
  el.textContent = text;
}

async function withBusy(btn, fn, labelBusy) {
  if (!btn) return fn();
  if (btn.disabled && btn.classList.contains("busy")) return;
  const prev = btn.textContent;
  busyDepth += 1;
  btn.disabled = true;
  btn.classList.add("busy");
  if (labelBusy) btn.textContent = labelBusy;
  try {
    return await fn();
  } finally {
    busyDepth = Math.max(0, busyDepth - 1);
    btn.classList.remove("busy");
    btn.textContent = prev;
    btn.disabled = false;
  }
}

function piBody(extra = {}) {
  return {
    host: state.host,
    user: state.user,
    sudo_password: state.sudoPassword,
    ...extra,
  };
}

function buildRtsp(cam) {
  const ip = (cam.ip || "").trim();
  const user = (cam.cam_user || "admin").trim() || "admin";
  const pass = cam.cam_password || "";
  if (!ip) return cam.rtsp || "";
  const brand = BRANDS[cam.brand] || BRANDS.generico;
  const enc = encodeURIComponent(pass);
  const n = Math.min(Math.max(Number(cam.channel) || 1, 1), 64);
  const p = brand.path.replace(/\/Streaming\/Channels\/1(0[12])/, `/Streaming/Channels/${n}$1`).replace(/channel=1/, `channel=${n}`);
  return `rtsp://${user}:${enc}@${ip}:554${p}`;
}

function syncCamFromRtspFields(cam) {
  if (cam.ip && (cam.cam_password || cam.cam_user)) {
    cam.rtsp = buildRtsp(cam);
  }
}

function renderLogin() {
  panel.innerHTML = `
    <p class="hint">Conta admin do painel Loop (ex. admin@loop.app).</p>
    <label>Email<input id="email" value="${escapeAttr(state.email)}" placeholder="admin@loop.app" /></label>
    <label>Senha<input id="password" type="password" autocomplete="current-password" /></label>
    ${actions("Entrar")}
  `;
  $("#go").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      state.email = $("#email").value.trim();
      const password = $("#password").value;
      await api("/api/login", "POST", { email: state.email, password });
      state.done.add("login");
      state.step = "arena";
      render();
    }, "Entrando…").catch((e) => setMsg(String(e.message || e), false));
}

async function renderArena() {
  panel.innerHTML = `<p class="hint">Carregando arenas…</p>`;
  try {
    const data = await api("/api/venues");
    const venues = data.venues || [];
    panel.innerHTML = `
      <p class="hint">Escolha a arena (ex.: Arcoplay) ou crie outra.</p>
      <label>Arena
        <select id="venue">
          ${venues.map((v) => `<option value="${v.id}" ${v.id === state.venueId ? "selected" : ""}>${escapeHtml(v.name)}</option>`).join("")}
        </select>
      </label>
      <div class="row">
        <label>Nova arena (opcional)<input id="newName" placeholder="Nome" /></label>
      </div>
      ${actions("Continuar", `<button type="button" class="btn ghost" id="create">Criar arena</button>`)}
    `;
    $("#create").onclick = (ev) =>
      withBusy(ev.currentTarget, async () => {
        const name = $("#newName").value.trim();
        if (!name) return setMsg("Nome obrigatório", false);
        const created = await api("/api/venues", "POST", { name, status: "onboarding" });
        await chooseVenue(created.id, name);
      }, "Criando…").catch((e) => setMsg(String(e.message || e), false));

    $("#go").onclick = (ev) =>
      withBusy(ev.currentTarget, async () => {
        const sel = $("#venue");
        if (!sel.value) throw new Error("Escolha ou crie uma arena");
        await chooseVenue(sel.value, sel.selectedOptions[0]?.textContent || "");
      }, "…").catch((e) => setMsg(String(e.message || e), false));
  } catch (e) {
    panel.innerHTML = `<p class="msg err">${escapeHtml(e.message)}</p>${actions("Tentar de novo")}`;
    $("#go").onclick = () => render();
  }
}

/** Slug + quadras da arena (o COURT_KEY é único no sistema todo, não por arena). */
async function loadVenue() {
  if (!state.venueId) return;
  const d = await api(`/api/venues/${state.venueId}/detail`);
  state.venueKey = d.venue?.public_key || "";
  state.venueName = d.venue?.name || state.venueName;
  state.venueCourts = (d.courts || []).map((c) => ({ id: c.id, name: c.name, key: c.public_key }));
}

async function chooseVenue(id, name) {
  if (id !== state.venueId) {
    state.devices = null;
    state.deviceName = `Pi ${name}`.slice(0, 60);
  }
  state.venueId = id;
  state.venueName = name;
  await loadVenue();
  state.done.add("arena");
  state.step = "pi";
  render();
}

function renderPi() {
  panel.innerHTML = `
    <p class="hint">Pi na mesma Wi‑Fi/LAN. SSH com chave (Imager). <strong>Senha = usuário do Imager</strong>, não a do painel Loop.</p>
    <div class="row">
      ${field("Host / IP", "host")}
      ${field("Usuário", "user")}
    </div>
    <div class="row">
      ${field("Hostname desejado", "hostname")}
      ${field("Senha sudo (usuário do Pi)", "sudoPassword", { type: "password" })}
    </div>
    <p class="hint">Não sabe o IP (Pi em rede nova)? <strong>Procurar Pi</strong> varre a rede do notebook e só aceita a máquina que responde à sua chave SSH${state.piHostname ? ` com o nome <code>${escapeHtml(state.piHostname)}</code>` : ""}.</p>
    ${actions(
      "Testar SSH + sudo",
      `<button type="button" class="btn ghost" id="findPi">Procurar Pi</button>
       <button type="button" class="btn ghost" id="onlyCams" title="Pi já instalada e registrada nesta arena: pula Wi‑Fi, instalação e device">Só câmeras (Pi já instalada)</button>`,
    )}
  `;
  bindInputs(panel);
  // Atalho: Pi já instalada e já é device desta arena → direto pra Rede/Câmeras/RF
  $("#onlyCams").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      if (!state.sudoPassword) throw new Error("Preenche a senha do usuário do Pi (Imager)");
      const t = await api("/api/ssh/test", "POST", piBody());
      state.piHostname = t.stdout.split("\n")[0].trim() || state.piHostname;
      if (t.tailscale_ip) state.piTailscale = t.tailscale_ip;
      const [st, cfg] = await Promise.all([api("/api/agent/status", "POST", piBody()), loadPiConfig(true)]);
      if (!st.installed) throw new Error("A Pi ainda não tem o Loop instalado — siga o fluxo completo (passo 4 em diante)");
      if (!cfg.has_token) throw new Error("A Pi ainda não é um device — siga o fluxo (passo 6)");
      state.done.add("pi");
      state.done.add("wifi");
      state.done.add("bootstrap");
      if (cfg.device_venue_id && cfg.device_venue_id !== state.venueId) {
        // é de outra arena: o device precisa ser trocado
        state.step = "device";
        render();
        return setMsg("Esta Pi é device de OUTRA arena — crie o device desta arena (e revogue o antigo) antes das câmeras", false);
      }
      state.done.add("device");
      state.done.add("net");
      state.camsLoaded = false;
      state.cameras = [emptyCam()];
      state.step = "cameras";
      render();
      if (!st.same_agent) setMsg("Atalho ok · o agent da Pi está diferente do notebook: atualize no passo 5 quando der", false);
    }, "Verificando…").catch((e) => setMsg(String(e.message || e).split("\n")[0], false));
  $("#findPi").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      setMsg("Procurando a Pi na rede do notebook… (até ~1 min)", true);
      const r = await api("/api/pi/find", "POST", piBody({ pi_hostname: state.piHostname, tailscale_host: state.piTailscale }));
      state.host = r.host;
      if (r.hostname) state.piHostname = r.hostname;
      render();
      showLog(JSON.stringify(r.tried, null, 2));
      setMsg(`Pi achada: ${r.host} (${r.hostname}) via ${r.via}`, true);
    }, "Procurando…").catch((e) => {
      showLog(JSON.stringify(e.data?.tried || e.message, null, 2));
      setMsg(e.data?.hint || "Pi não encontrada na rede do notebook. O notebook está na mesma rede que ela? (hotspot / Wi‑Fi do local)", false);
    });
  $("#go").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      if (!state.sudoPassword) throw new Error("Preenche a senha do usuário do Pi (Imager)");
      const r = await api("/api/ssh/test", "POST", piBody());
      state.piHostname = r.stdout.split("\n")[0].trim() || state.piHostname;
      if (r.tailscale_ip) state.piTailscale = r.tailscale_ip;
      setMsg(`SSH+sudo ok · ${state.piHostname}`, true);
      state.done.add("pi");
      state.step = "wifi";
      render();
    }, "Testando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });
}

function renderWifiStatus() {
  const w = state.wifi;
  if (!w) return `<p class="hint">Lendo Wi‑Fi da Pi…</p>`;
  if (w.nmcli === false) return `<p class="msg err">${escapeHtml(w.detail || "Pi sem NetworkManager")}</p>`;
  const eth = w.eth || {};
  return `
    <div class="status-grid">
      <div class="status-item ${w.active ? "ok" : "bad"}">
        <span class="k">Wi‑Fi agora (${escapeHtml(w.wifi_device || "?")})</span>
        ${w.active ? `${escapeHtml(w.active.ssid)} · ${escapeHtml((w.wifi_ipv4 || []).join(", ") || "sem IP")}` : "desconectado"}
      </div>
      <div class="status-item ${w.has_reserva ? "ok" : "bad"}">
        <span class="k">Rede de reserva (hotspot)</span>
        ${w.has_reserva ? escapeHtml((w.saved || []).find((n) => n.reserva)?.ssid || "ok") : "FALTA — salve antes de sair de casa"}
      </div>
      <div class="status-item">
        <span class="k">Cabo (${escapeHtml(eth.device || "eth0")})</span>
        ${eth.method === "manual" ? `fixo ${escapeHtml(eth.addresses || "")} (Modo A)` : eth.method === "auto" ? "IP automático (rede do local)" : "sem perfil"}
        ${(eth.ipv4 || []).length ? ` · ${escapeHtml(eth.ipv4.join(", "))}` : ""}
      </div>
      <div class="status-item">
        <span class="k">Nome da Pi</span>
        ${escapeHtml(w.hostname || state.piHostname || "?")}
      </div>
    </div>`;
}

function renderWifiSaved() {
  const nets = state.wifi?.saved || [];
  if (!nets.length) return "";
  return `
    <div class="host-list">
      ${nets
        .map(
          (n) => `
        <div class="host-row">
          <code>${escapeHtml(n.ssid || n.name)}</code>
          ${n.active ? `<span class="badge ok">em uso</span>` : ""}
          ${n.reserva ? `<span class="badge warn">reserva</span>` : ""}
          <span class="mac">prioridade ${n.priority}</span>
          ${n.active ? "" : `<button type="button" class="btn ghost" data-switch="${escapeAttr(n.name)}">Trocar pra esta</button>`}
          ${n.active ? "" : `<button type="button" class="btn ghost" data-forget="${escapeAttr(n.name)}" data-reserva="${n.reserva ? 1 : 0}">Esquecer</button>`}
        </div>`,
        )
        .join("")}
    </div>`;
}

function renderWifiScan() {
  if (!state.wifiScan.length) return "";
  return `
    <div class="host-list">
      ${state.wifiScan
        .map(
          (n, i) => `
        <div class="host-row">
          <code>${escapeHtml(n.ssid)}</code>
          <span class="mac">${n.signal}% · ${escapeHtml(n.band)} · ${escapeHtml(n.security)}</span>
          ${n.in_use ? `<span class="badge ok">em uso</span>` : `<button type="button" class="btn ghost" data-pick="${i}">Escolher</button>`}
        </div>`,
        )
        .join("")}
    </div>`;
}

function renderSwitching() {
  const sw = state.switching;
  if (!sw) return "";
  return `
    <div class="dev-warn">
      <strong>A Pi está trocando para “${escapeHtml(sw.ssid)}”.</strong> A conexão com ela cai agora — é normal.
      <ol>
        <li>Conecte o notebook na rede <strong>${escapeHtml(sw.ssid)}</strong>.</li>
        <li>Espere ~30 s e clique <strong>Procurar Pi</strong>.</li>
        <li>Se a senha estiver errada, a Pi volta sozinha para “${escapeHtml(sw.previous || "reserva")}” — conecte o notebook lá e procure de novo.</li>
      </ol>
      <div class="actions"><button type="button" class="btn primary" id="findAfter">Procurar Pi</button></div>
    </div>`;
}

function renderWifi() {
  panel.innerHTML = `
    <p class="hint">Pra nunca perder o acesso: salve o <strong>hotspot do celular</strong> como reserva. No local, troque a Pi pro Wi‑Fi de lá por aqui — se a senha estiver errada, ela volta sozinha pra rede anterior (ou pra reserva).</p>
    <div id="wifiStatus">${renderWifiStatus()}</div>
    <div id="switching">${renderSwitching()}</div>

    <h3 class="sub">Rede de reserva · hotspot do celular</h3>
    <div class="row">
      <label>Nome do hotspot<input id="resSsid" placeholder="iPhone de …" autocomplete="off" /></label>
      <label>Senha do hotspot<input id="resPass" type="password" autocomplete="off" /></label>
    </div>
    <p class="hint">iPhone: ligue “Maximizar compatibilidade” (Pi 3 só enxerga 2,4 GHz). Android: banda 2,4 GHz. A Pi entra sozinha nele quando não achar outra rede salva.</p>
    <div class="actions"><button type="button" class="btn ghost" id="saveRes">Salvar reserva</button></div>

    <h3 class="sub">Rede do local</h3>
    <div class="actions"><button type="button" class="btn ghost" id="scan">Procurar redes</button></div>
    <div id="scanList">${renderWifiScan()}</div>
    <div class="row">
      <label>Nome da rede<input id="arenaSsid" autocomplete="off" /></label>
      <label>Senha<input id="arenaPass" type="password" autocomplete="off" placeholder="vazio = rede aberta" /></label>
    </div>
    <div class="actions">
      <button type="button" class="btn ghost" id="saveArena">Só salvar</button>
      <button type="button" class="btn ghost" id="saveSwitch">Salvar e trocar agora</button>
    </div>

    <h3 class="sub">Redes salvas na Pi</h3>
    <div id="savedList">${renderWifiSaved()}</div>

    <h3 class="sub">Cabo da Pi</h3>
    <p class="hint">Cabo no roteador/switch do local (Modo B) → IP automático. O Modo A (switch PoE das suas câmeras) volta pro fixo no passo 7.</p>
    <div class="actions"><button type="button" class="btn ghost" id="ethDhcp">Cabo → IP automático</button></div>

    ${actions("Continuar para instalação", `<button type="button" class="btn ghost" id="wifiRefresh">Atualizar</button>`)}
  `;

  const errMsg = (e) => {
    showLog(e.detail || e.data?.detail || e.message || String(e));
    setMsg(String(e.data?.detail || e.message || e).split("\n")[0], false);
  };
  const refresh = async () => {
    state.wifi = await api("/api/wifi/status", "POST", piBody());
    if (state.wifi.hostname) state.piHostname = state.wifi.hostname;
    const st = $("#wifiStatus");
    if (st) st.innerHTML = renderWifiStatus();
    const sv = $("#savedList");
    if (sv) sv.innerHTML = renderWifiSaved();
    bindSaved();
    if (state.wifi.last_switch_log && state.switching === null) showLog(state.wifi.last_switch_log);
  };

  const doSwitch = async (name, ssid) => {
    const prev = state.wifi?.active?.ssid || "";
    if (!window.confirm(`Trocar a Pi para “${ssid}”?\n\nA conexão com ela vai cair. Depois conecte o notebook em “${ssid}” e clique em Procurar Pi.`)) return;
    await api("/api/wifi/switch", "POST", piBody({ name }));
    state.switching = { ssid, previous: prev };
    $("#switching").innerHTML = renderSwitching();
    bindFindAfter();
    setMsg(`Trocando para ${ssid}…`, true);
  };

  const bindFindAfter = () => {
    const b = $("#findAfter");
    if (!b) return;
    b.onclick = (ev) =>
      withBusy(ev.currentTarget, async () => {
        const r = await api("/api/pi/find", "POST", piBody({ pi_hostname: state.piHostname, tailscale_host: state.piTailscale }));
        state.host = r.host;
        state.switching = null;
        await refresh();
        $("#switching").innerHTML = "";
        showLog(state.wifi?.last_switch_log || "");
        setMsg(`Pi de volta: ${r.host} · Wi‑Fi “${state.wifi?.active?.ssid || "?"}”`, true);
      }, "Procurando…").catch((e) => {
        showLog(JSON.stringify(e.data?.tried || e.message, null, 2));
        setMsg(e.data?.hint || "Ainda não achei a Pi. Notebook na mesma rede que ela? Tente de novo em 30 s.", false);
      });
  };
  bindFindAfter();

  const bindSaved = () => {
    panel.querySelectorAll("[data-switch]").forEach((btn) => {
      btn.onclick = (ev) =>
        withBusy(ev.currentTarget, async () => {
          const n = (state.wifi?.saved || []).find((x) => x.name === btn.dataset.switch);
          await doSwitch(btn.dataset.switch, n?.ssid || btn.dataset.switch);
        }, "…").catch(errMsg);
    });
    panel.querySelectorAll("[data-forget]").forEach((btn) => {
      btn.onclick = (ev) =>
        withBusy(ev.currentTarget, async () => {
          if (btn.dataset.reserva === "1" && !window.confirm("Apagar a rede de RESERVA? Sem ela você pode perder o acesso à Pi num local novo.")) return;
          await api("/api/wifi/forget", "POST", piBody({ name: btn.dataset.forget }));
          await refresh();
          setMsg("Rede esquecida", true);
        }, "…").catch(errMsg);
    });
  };
  bindSaved();

  const bindPick = () => {
    panel.querySelectorAll("[data-pick]").forEach((btn) => {
      btn.onclick = () => {
        $("#arenaSsid").value = state.wifiScan[Number(btn.dataset.pick)].ssid;
        $("#arenaPass").focus();
      };
    });
  };

  $("#saveRes").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const ssid = $("#resSsid").value;
      if (!ssid.trim()) throw new Error("Nome do hotspot vazio");
      await api("/api/wifi/save", "POST", piBody({ ssid, password: $("#resPass").value, role: "reserva" }));
      $("#resPass").value = "";
      await refresh();
      setMsg(`Reserva salva: ${ssid}. Teste: desligue o Wi‑Fi de casa e veja a Pi entrar no hotspot.`, true);
    }, "Salvando…").catch(errMsg);

  const saveArena = async () => {
    const ssid = $("#arenaSsid").value;
    if (!ssid.trim()) throw new Error("Escolha ou digite o nome da rede");
    const r = await api("/api/wifi/save", "POST", piBody({ ssid, password: $("#arenaPass").value, role: "arena" }));
    $("#arenaPass").value = "";
    await refresh();
    return r;
  };
  $("#saveArena").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const r = await saveArena();
      setMsg(`Salva: ${r.ssid}. A Pi entra nela sozinha quando estiver no alcance.`, true);
    }, "Salvando…").catch(errMsg);
  $("#saveSwitch").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      if (!state.wifi?.has_reserva && !window.confirm("Ainda não há rede de RESERVA salva. Se a troca der errado você pode perder o acesso. Continuar mesmo assim?")) return;
      const r = await saveArena();
      await doSwitch(r.name, r.ssid);
    }, "Salvando…").catch(errMsg);

  $("#scan").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const r = await api("/api/wifi/scan", "POST", piBody());
      state.wifiScan = r.networks || [];
      $("#scanList").innerHTML = renderWifiScan();
      bindPick();
      setMsg(`${state.wifiScan.length} rede(s) ao alcance da Pi`, true);
    }, "Procurando…").catch(errMsg);
  bindPick();

  $("#ethDhcp").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const r = await api("/api/wifi/eth", "POST", piBody({ mode: "dhcp" }));
      await refresh();
      setMsg(r.connected ? "Cabo com IP automático ✓" : `Cabo em IP automático — ${r.detail}`, true);
    }, "…").catch(errMsg);

  $("#wifiRefresh").onclick = (ev) => withBusy(ev.currentTarget, refresh, "…").catch(errMsg);

  $("#go").onclick = () => {
    if (!state.wifi?.has_reserva && !window.confirm("Sem rede de reserva salva. Seguir mesmo assim?")) return;
    state.done.add("wifi");
    state.step = "bootstrap";
    render();
  };

  if (!state.switching) void refresh().catch(errMsg);
}

function renderBootstrap() {
  panel.innerHTML = `<p class="hint">Verificando o que já está instalado na Pi…</p>`;
  api("/api/agent/status", "POST", piBody())
    .then((st) => drawBootstrap(st))
    .catch((e) => {
      showLog(e.detail || "");
      drawBootstrap(null, String(e.message || e).split("\n")[0]);
    });
}

function drawBootstrap(st, err = "") {
  const goNext = (msg) => {
    state.done.add("bootstrap");
    state.step = "device";
    render();
    if (msg) setMsg(msg, true);
  };

  // Situação → ação principal. Instalar tudo só quando falta instalação.
  let box = "";
  let primary = "Instalar na Pi";
  let mode = "install";
  if (err) {
    box = `<div class="pi-state move"><span class="k">Não deu pra verificar</span>${escapeHtml(err)}</div>`;
  } else if (!st.installed) {
    box = `<div class="pi-state move"><span class="k">Pi sem o Loop</span>Primeira vez nesta Pi: instale (copia <code>edge/</code> e roda <code>install.sh</code>, alguns minutos).</div>`;
  } else if (st.same_agent && st.running) {
    mode = "skip";
    primary = "Continuar (já está instalado)";
    box = `<div class="pi-state"><span class="k">${st.remote === false ? "Agent em dia" : "Tudo certo"}</span>Agent <strong>${escapeHtml(st.remote_version || st.local_version)}</strong> rodando e igual ao deste notebook.${st.remote === false ? " Falta só a manutenção remota (abaixo)." : " Não precisa instalar nem atualizar."}</div>`;
  } else if (st.same_agent) {
    mode = "update";
    primary = "Reiniciar agent";
    box = `<div class="pi-state move"><span class="k">Agent instalado, mas parado (${escapeHtml(st.service)})</span>O código é o atual. Reinicie; se não voltar, reinstale.</div>`;
  } else {
    mode = "update";
    const sameVer = st.remote_version && st.remote_version === st.local_version;
    primary = sameVer || !st.remote_version ? "Atualizar agent" : `Atualizar agent ${escapeHtml(st.remote_version)} → ${escapeHtml(st.local_version)}`;
    const what = sameVer
      ? `A Pi tem o agent <strong>${escapeHtml(st.remote_version)}</strong>, mas o código é diferente do deste notebook (ajustes depois da versão)`
      : `A Pi tem ${st.remote_version ? `o agent <strong>${escapeHtml(st.remote_version)}</strong>` : "outra versão do agent"}; o notebook tem o <strong>${escapeHtml(st.local_version)}</strong>`;
    box = `<div class="pi-state move"><span class="k">Agent diferente do notebook${st.running ? "" : " · parado"}</span>${what}. Atualizar leva segundos e não mexe em config nem no token. Se preferir, dá pra pular.</div>`;
  }
  const warn =
    (st && st.installed && !st.udev ? `<p class="msg err">Regra do botão (udev) ausente — use <strong>Reinstalar tudo</strong> para o ESP aparecer como <code>/dev/replay-button</code>.</p>` : "") +
    (st && st.installed && !st.remote
      ? `<div class="pi-state move"><span class="k">Falta a manutenção remota</span>Sem ela, a Pi num lugar sem acesso não recebe comandos do painel (diagnóstico, foto, atualizar, reiniciar) nem se corrige sozinha quando perde a rede. Leva ~10 s. <button type="button" class="btn primary" id="remoteInstall">Instalar manutenção remota</button></div>`
      : "");

  const extras = [
    mode !== "install" ? `<button type="button" class="btn ghost" id="full">Reinstalar tudo</button>` : "",
    mode === "update" || err ? `<button type="button" class="btn ghost" id="skip">Pular</button>` : "",
    `<button type="button" class="btn ghost" id="recheck">Verificar de novo</button>`,
  ].join("");

  panel.innerHTML = `
    ${box}
    ${warn}
    ${mode === "skip" ? "" : field("Senha sudo (confirma)", "sudoPassword", { type: "password" })}
    ${actions(primary, extras)}
  `;
  bindInputs(panel);

  const install = (btn) =>
    withBusy(btn, async () => {
      if (!state.sudoPassword) throw new Error("Senha sudo vazia — volta no passo 3");
      setMsg("Instalando… aguarda", true);
      showLog("scp + install.sh em andamento…");
      const r = await api("/api/bootstrap", "POST", piBody({ hostname: state.hostname }));
      showLog(r.log || "ok");
      goNext("Install ok");
    }, "Instalando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });

  const update = (btn) =>
    withBusy(btn, async () => {
      if (!state.sudoPassword) throw new Error("Senha sudo necessária");
      const r = await api("/api/agent/update", "POST", piBody());
      showLog(JSON.stringify(r.health || r.detail, null, 2));
      goNext(r.health?.agent_version ? `Agent ${r.health.agent_version} rodando · siga com o device` : "Agent atualizado");
    }, "Atualizando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });

  $("#go").onclick = (ev) => {
    if (mode === "skip") return goNext("Instalação já estava em dia");
    if (mode === "update") return update(ev.currentTarget);
    return install(ev.currentTarget);
  };
  $("#recheck").onclick = () => renderBootstrap();
  if ($("#remoteInstall")) {
    $("#remoteInstall").onclick = (ev) =>
      withBusy(ev.currentTarget, async () => {
        if (!state.sudoPassword) throw new Error("Preencha a senha sudo (passo 3 ou campo acima)");
        const r = await api("/api/bootstrap", "POST", piBody({ hostname: state.hostname, phase: "remote" }));
        showLog(r.log || "ok");
        renderBootstrap();
      }, "Instalando…").catch((e) => {
        showLog(e.detail || e.message || String(e));
        setMsg(String(e.message || e).split("\n")[0], false);
      });
  }
  if ($("#full")) {
    $("#full").onclick = (ev) => {
      if (!state.sudoPassword) {
        // campo da senha some no modo "tudo certo": pede antes
        drawBootstrap({ ...st, same_agent: false, running: false }, "");
        return setMsg("Preencha a senha sudo e clique em Reinstalar tudo de novo", false);
      }
      if (confirm("Reinstalar tudo (pacotes, serviço, udev)? Leva alguns minutos. Config e token ficam.")) install(ev.currentTarget);
    };
  }
  if ($("#skip")) {
    $("#skip").onclick = () => {
      if (mode === "install" && !confirm("Pular sem verificar a instalação?")) return;
      goNext("Passo 5 pulado");
    };
  }
}

function agoText(utc) {
  if (!utc) return "nunca";
  const t = Date.parse(`${String(utc).replace(" ", "T")}Z`);
  if (!Number.isFinite(t)) return String(utc);
  const min = Math.round((Date.now() - t) / 60000);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `há ${h} h`;
  return `há ${Math.round(h / 24)} dias`;
}

async function loadPiConfig(force = false) {
  if (state.piConfig && !force) return state.piConfig;
  state.piConfig = await api("/api/pi/config", "POST", piBody());
  return state.piConfig;
}

async function loadDevices(force = false) {
  if (state.devices && !force) return state.devices;
  const d = await api("/api/devices");
  state.devices = d.devices || [];
  return state.devices;
}

function deviceLabel(d) {
  const seen = d.online ? "online" : d.last_seen_at ? `visto ${agoText(d.last_seen_at)}` : "ainda sem contato";
  return `${d.name} · ${d.venue_name || "?"} · ${seen}${d.agent_version ? ` · agent ${d.agent_version}` : ""}`;
}

function renderDevice() {
  panel.innerHTML = `<p class="hint">Lendo o que já está na Pi…</p>`;
  if (!state.sudoPassword) {
    panel.innerHTML = `<p class="msg err">Senha sudo vazia — volte no passo 3.</p>`;
    return;
  }
  Promise.all([loadPiConfig(true), loadDevices(true)])
    .then(() => drawDevice())
    .catch((e) => {
      panel.innerHTML = `<p class="msg err">${escapeHtml(String(e.message || e).split("\n")[0])}</p>${actions("Tentar de novo", `<button type="button" class="btn ghost" id="forceNew">Criar device mesmo assim</button>`)}`;
      showLog(e.detail || "");
      $("#go").onclick = () => renderDevice();
      $("#forceNew").onclick = () => {
        state.piConfig = { has_token: false };
        state.devices = state.devices || [];
        drawDevice();
      };
    });
}

function drawDevice() {
  const cfg = state.piConfig || {};
  const all = state.devices || [];
  const active = all.filter((d) => !d.revoked_at);
  const current = cfg.device_id ? all.find((d) => d.id === cfg.device_id) : null;
  const sameVenue = current && current.venue_id === state.venueId && !current.revoked_at;
  const target = escapeHtml(state.venueName || "arena escolhida");

  // Candidatos a "device antigo desta Pi" quando o edge.env não diz qual é (instalação antiga).
  let revokeOptions = [];
  let revokeDefault = "";
  let stateHtml = "";
  if (current && !current.revoked_at) {
    revokeOptions = [current];
    revokeDefault = sameVenue ? "" : current.id;
    stateHtml = sameVenue
      ? `<div class="pi-state"><span class="k">Esta Pi já é um device desta arena</span><strong>${escapeHtml(deviceLabel(current))}</strong></div>`
      : `<div class="pi-state move"><span class="k">Mudança de arena</span>Esta Pi está registrada em <strong>${escapeHtml(current.venue_name || "?")}</strong> (${escapeHtml(current.name)}). Vai virar um device novo em <strong>${target}</strong>; o antigo é revogado e para de aparecer como offline no painel. Os replays antigos continuam na outra arena.</div>`;
  } else if (cfg.has_token) {
    revokeOptions = active;
    const online = active.filter((d) => d.online);
    revokeDefault = online.length === 1 ? online[0].id : "";
    stateHtml = `<div class="pi-state move"><span class="k">A Pi já tem token (instalação antiga, sem identificação)</span>Se ela estava em uso em outro device, escolha qual revogar — ${online.length === 1 ? "o único online agora está marcado (provavelmente esta Pi)" : "confira pelo nome e pelo último contato"}.</div>`;
  } else {
    stateHtml = `<div class="pi-state"><span class="k">Pi sem device</span>Primeira instalação: cria o device em <strong>${target}</strong>.</div>`;
  }

  const revokeHtml = revokeOptions.length
    ? `<label>Revogar device antigo desta Pi
        <select id="revokeId">
          <option value="">— não revogar —</option>
          ${revokeOptions.map((d) => `<option value="${escapeAttr(d.id)}" ${d.id === revokeDefault ? "selected" : ""}>${escapeHtml(deviceLabel(d))}</option>`).join("")}
        </select>
      </label>
      <p class="hint">Revogar invalida o token antigo na nuvem. Só faça com o device que era <strong>desta</strong> Pi — outra Pi com esse token para de enviar replays.</p>`
    : "";

  panel.innerHTML = `
    <p class="hint">Device = a Pi registrada numa arena (token em <code>/etc/replay/edge.env</code>). Arena escolhida: <strong>${target}</strong>.</p>
    ${stateHtml}
    ${sameVenue ? "" : `${field("Nome do device", "deviceName")}${revokeHtml}`}
    ${sameVenue ? actions("Manter device atual", `<button type="button" class="btn ghost" id="newDev">Criar device novo</button>`) : actions(`Criar device em ${target}`)}
  `;
  bindInputs(panel);

  const create = async (revokeId) => {
    const r = await api("/api/device", "POST", piBody({
      venue_id: state.venueId,
      name: state.deviceName,
      revoke_device_id: revokeId || "",
    }));
    state.piConfig = null;
    state.devices = null;
    state.done.add("device");
    state.step = "net";
    render();
    let msg = `Device criado · token gravado na Pi`;
    if (r.revoked) msg += r.revoked.ok ? " · antigo revogado" : ` · NÃO revogou o antigo (${r.revoked.error}) — revogue no painel`;
    setMsg(msg, !r.revoked || r.revoked.ok);
  };

  if (sameVenue) {
    $("#go").onclick = () => {
      state.done.add("device");
      state.step = "net";
      render();
      setMsg(`Mantido: ${current.name}`, true);
    };
    $("#newDev").onclick = () => {
      // força o formulário de criação, oferecendo revogar o atual
      state.piConfig = { ...cfg, device_id: "", has_token: true };
      state.devices = [current];
      drawDevice();
    };
    return;
  }

  $("#go").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      if (!state.deviceName.trim()) throw new Error("Nome do device vazio");
      const revokeId = $("#revokeId")?.value || "";
      if (revokeId) {
        const d = revokeOptions.find((x) => x.id === revokeId);
        if (!confirm(`Criar o device novo e revogar "${d ? d.name : revokeId}"?`)) return;
      }
      await create(revokeId);
    }, "Gravando…").catch((e) => setMsg(String(e.message || e), false));
}

function renderNetStatus() {
  const s = state.netStatus;
  if (!s) return `<p class="hint">Ainda sem status — clica em Atualizar status.</p>`;
  const ethOk = s.eth_up && (s.eth_ipv4 || []).some((a) => a.startsWith("192.168.10."));
  const net24 = (a) => String(a).split("/")[0].split(".").slice(0, 3).join(".");
  const wl = new Set((s.wlan_ipv4 || []).map(net24));
  const clash = (s.eth_ipv4 || []).find((a) => wl.has(net24(a)));
  return `${clash ? `<p class="msg err">O cabo da Pi está em <strong>${escapeHtml(clash)}</strong>, a mesma faixa do Wi‑Fi. Assim a Pi responde pelo cabo e o SSH pelo Wi‑Fi cai. Clique em <strong>Configurar eth0 192.168.10.1</strong> assim que terminar o que precisava nessa faixa. <button type="button" class="btn primary" data-fix-clash>Corrigir agora</button></p>` : ""}
    <div class="status-grid">
      <div class="status-item ${s.eth_up ? "ok" : "bad"}">
        <span class="k">Ethernet (${escapeHtml(s.eth || "?")})</span>
        ${escapeHtml((s.eth_ipv4 || []).join(", ") || "sem IP")} · ${s.eth_up ? "UP" : "DOWN"}
      </div>
      <div class="status-item ${(s.wlan_ipv4 || []).length ? "ok" : ""}">
        <span class="k">Wi‑Fi (SSH)</span>
        ${escapeHtml((s.wlan_ipv4 || []).join(", ") || "—")}
      </div>
      ${(s.wired_extra || [])
        .map(
          (w) => `<div class="status-item ${w.ipv4?.length ? "ok" : ""}">
        <span class="k">Internet por cabo (${escapeHtml(w.name)})</span>
        ${escapeHtml((w.ipv4 || []).join(", ") || "sem IP")} · ${w.state === "UP" ? "UP" : "DOWN"}
      </div>`,
        )
        .join("")}
      <div class="status-item ${ethOk ? "ok" : ""}">
        <span class="k">Rede cams</span>
        ${ethOk ? "192.168.10.1/24 ok" : s.eth_up ? "configure eth0 → 192.168.10.1/24" : "aguardando cabo"}
      </div>
    </div>
    ${s.eth_up ? "" : `<p class="msg err">Cabo da Pi sem sinal (eth0 DOWN): confira se o switch está ligado na tomada e o cabo está firme na porta <strong>Uplink</strong> e na Pi. Quando o sinal voltar, o IP 192.168.10.1 volta sozinho — clique em Atualizar status.</p>`}`;
}

function renderHostList() {
  if (!state.scanHosts.length) return "";
  return `
    <p class="hint">Hosts achados — manda pra uma câmera do passo 8:</p>
    <div class="host-list">
      ${state.scanHosts
        .map(
          (h, i) => `
        <div class="host-row">
          <code>${escapeHtml(h.ip)}</code>
          <span class="mac">${escapeHtml(h.mac || "")} ${escapeHtml(h.vendor || "")}</span>
          <button type="button" class="btn ghost" data-use-host="${i}">Usar na cam 1</button>
          ${state.cameras.length > 1 ? `<button type="button" class="btn ghost" data-use-host2="${i}">Cam 2</button>` : ""}
        </div>`,
        )
        .join("")}
    </div>`;
}

function normMac(mac) {
  const hex = String(mac || "").replace(/[^0-9a-f]/gi, "");
  return hex.length === 12 ? hex.match(/../g).join(":").toUpperCase() : "";
}

function modeSwitch() {
  const m = state.netMode;
  return `
    <div class="mode-switch">
      <button type="button" class="mode ${m === "own" ? "active" : ""}" data-mode="own">
        <strong>A · Rede própria</strong>
        <span>Eu levo as câmeras · switch PoE ligado na Pi</span>
      </button>
      <button type="button" class="mode ${m === "arena" ? "active" : ""}" data-mode="arena">
        <strong>B · Rede da arena</strong>
        <span>Câmeras já instaladas · qualquer marca · cabo ou Wi‑Fi</span>
      </button>
    </div>`;
}

function bindModeSwitch() {
  panel.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.onclick = () => {
      if (state.netMode === btn.dataset.mode) return;
      state.netMode = btn.dataset.mode;
      render();
    };
  });
}

function renderNetStatusArena() {
  const s = state.netStatus;
  if (!s) return `<p class="hint">Lendo interfaces da Pi…</p>`;
  const ifaces = (s.ifaces || []).filter((i) => !/^(lo|tailscale|docker|veth)/.test(i.name));
  return `
    <div class="status-grid">
      ${ifaces
        .map(
          (i) => `
        <div class="status-item ${i.ipv4.some((a) => a.startsWith("192.168.10.1/")) ? "bad" : i.ipv4.length ? "ok" : ""}">
          <span class="k">${escapeHtml(i.name)} · ${escapeHtml(i.state)}</span>
          ${escapeHtml(i.ipv4.join(", ") || "sem IP")}
          ${i.ipv4.some((a) => a.startsWith("192.168.10.1/")) ? `<br/><span class="warn-text">IP fixo do Modo A — na rede do local use “Cabo → IP automático”</span>` : ""}
        </div>`,
        )
        .join("")}
    </div>`;
}

/** IP extra sugerido pra alcançar câmera de outra faixa, sem colidir com o que foi visto na rede. */
function pickAlias(d) {
  if (!d.suggested_alias) return "";
  const [ip, prefix] = d.suggested_alias.split("/");
  const used = new Set((state.discovery?.devices || []).flatMap((x) => x.ips || [x.ip]));
  const parts = ip.split(".").map(Number);
  while (used.has(parts.join(".")) && parts[3] > 2) parts[3] -= 1;
  return `${parts.join(".")}/${prefix}`;
}

/** CIDR de uma interface da Pi que já contém esse IP (ex.: IP extra ativo) — ou "". */
function piCidrCovering(ip) {
  const toInt = (a) => a.split(".").reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
  const target = toInt(ip);
  for (const i of state.netStatus?.ifaces || []) {
    for (const cidr of i.ipv4 || []) {
      const [addr, bits] = cidr.split("/");
      const b = Number(bits);
      if (!b || addr.startsWith("127.")) continue;
      const mask = b === 32 ? 0xffffffff : (~((1 << (32 - b)) - 1)) >>> 0;
      if ((toInt(addr) & mask) === (target & mask)) return { cidr, iface: i.name };
    }
  }
  return null;
}

/** Índice da câmera (passo 8) que já usa este aparelho da descoberta — por MAC ou IP. */
function camIndexFor(d) {
  return state.cameras.findIndex((c) => (d.mac && normMac(c.mac) === d.mac) || (c.ip && c.ip === d.ip));
}

function camOptions() {
  const free = state.cameras.findIndex((c) => !c.ip);
  const sel = free >= 0 ? String(free) : "new";
  return [
    ...state.cameras.map(
      (c, i) => `<option value="${i}" ${sel === String(i) ? "selected" : ""}>Cam ${i + 1}${c.court_key ? ` · ${escapeHtml(c.court_key)}` : ""}${c.ip ? ` (${escapeHtml(c.ip)})` : ""}</option>`,
    ),
    `<option value="new" ${sel === "new" ? "selected" : ""}>+ Nova câmera</option>`,
  ].join("");
}

function renderDiscovery() {
  const r = state.discovery;
  if (!r) return "";
  const all = r.devices || [];
  const list = state.showAllDevices ? all : all.filter((d) => d.likely_camera);
  const nets = (r.networks || []).map((n) => `${n.iface} ${n.cidr}`).join(" · ");
  const head = `
    <p class="hint">Rede(s): <code>${escapeHtml(nets || "?")}</code> · ${all.length} aparelho(s) · <strong>${all.filter((d) => d.likely_camera).length} câmera(s) provável(is)</strong> · escuta ${r.listen_sec}s</p>
    ${(r.errors || []).length ? `<p class="hint warn-text">Avisos: ${escapeHtml(r.errors.join(" · "))}</p>` : ""}`;
  if (!list.length) {
    return `${head}<p class="hint">Nenhuma câmera reconhecida. Marque “Mostrar todos”, reinicie a câmera durante uma nova varredura ou confira se a Pi está na mesma rede delas.</p>`;
  }
  const cards = list
    .map((d) => {
      const i = all.indexOf(d);
      const badges = [
        d.onvif ? `<span class="badge ok">ONVIF</span>` : "",
        d.sadp ? `<span class="badge ok">SADP</span>` : "",
        d.ports?.includes(554) ? `<span class="badge">RTSP 554</span>` : "",
        d.ports?.includes(8554) ? `<span class="badge">RTSP 8554</span>` : "",
        !d.in_subnet ? `<span class="badge warn">outra faixa</span>` : "",
        d.sadp && d.sadp.activated === false ? `<span class="badge bad">não ativada</span>` : "",
        d.is_gateway ? `<span class="badge">roteador</span>` : "",
      ].join("");
      const alias = pickAlias(d);
      const covered = !d.in_subnet ? piCidrCovering(d.ip) : null;
      const used = camIndexFor(d);
      const usedCam = used >= 0 ? state.cameras[used] : null;
      const just = state.lastAssigned && state.lastAssigned === (d.mac || d.ip);
      return `
      <div class="dev-card ${d.likely_camera ? "cam" : ""} ${used >= 0 ? "assigned" : ""} ${just ? "just" : ""}">
        <div class="dev-head">
          ${used >= 0 ? `<span class="cam-tag">✓ Cam ${used + 1}</span>` : ""}
          <code>${escapeHtml(d.ip)}</code>
          <span class="dev-label">${escapeHtml(d.label || "aparelho")}</span>
          ${badges}
        </div>
        <div class="dev-meta">${escapeHtml(d.mac || "MAC ?")} · ${escapeHtml(d.vendor || "fabricante ?")} · via ${escapeHtml(d.iface || "?")} · ${escapeHtml((d.sources || []).join("+"))}${d.ports?.length ? ` · portas ${d.ports.join(",")}` : ""}</div>
        ${
          covered
            ? `<div class="dev-ok">IP fixo de outra faixa, <strong>alcançável</strong> pelo IP extra <code>${escapeHtml(covered.cidr)}</code> da Pi (${escapeHtml(covered.iface)}) ✓
                <div class="actions">
                  <button type="button" class="btn ghost" data-unalias="${i}" data-addr="${escapeAttr(covered.cidr)}" data-iface="${escapeAttr(covered.iface)}">Remover IP extra</button>
                </div>
              </div>`
            : !d.in_subnet
              ? `<div class="dev-warn">IP fixo de outra faixa: a Pi ainda não alcança. Dá pra alcançar <strong>sem mexer na câmera</strong> com um IP extra na Pi (<code>${escapeHtml(alias)}</code> em ${escapeHtml(d.iface)}).
                  <div class="actions">
                    <button type="button" class="btn ghost" data-alias="${i}">Alcançar com IP extra</button>
                  </div>
                </div>`
              : ""
        }
        ${
          d.sadp && d.sadp.activated === false
            ? `<div class="dev-warn">Câmera Hikvision/HiLook <strong>não ativada</strong>: ela só gera vídeo depois de criar a senha (página da câmera ou SADP). Se for da arena, peça ao responsável.</div>`
            : ""
        }
        ${
          usedCam
            ? `<div class="assigned-note">
                Escolhida como <strong>Cam ${used + 1}</strong>${usedCam.court_key ? ` · ${escapeHtml(usedCam.court_key)}` : ""}. No passo 8 ela já vem com IP${usedCam.mac ? ", MAC" : ""} e modelo — falta COURT_KEY, senha e “Descobrir RTSP”.
              </div>
              <div class="actions">
                <button type="button" class="btn ghost" data-unuse="${i}">Desfazer</button>
                <button type="button" class="btn ghost" data-ui="${i}">Abrir UI</button>
              </div>`
            : `<div class="actions">
                <select data-target="${i}">${camOptions()}</select>
                <button type="button" class="btn primary" data-use="${i}">Usar</button>
                <button type="button" class="btn ghost" data-ui="${i}">Abrir UI</button>
              </div>`
        }
      </div>`;
    })
    .join("");
  const picked = state.cameras
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => c.ip);
  const summary = picked.length
    ? `<div class="picked">
        <strong>${picked.length} câmera(s) escolhida(s):</strong>
        ${picked.map(({ c, idx }) => `<span class="cam-tag">Cam ${idx + 1}</span> ${escapeHtml(c.ip)}${c.label ? ` · ${escapeHtml(c.label)}` : ""}`).join(" &nbsp; ")}
      </div>`
    : "";
  return `${head}${summary}<div class="dev-list">${cards}</div>`;
}

function renderNetArena() {
  panel.innerHTML = `
    ${modeSwitch()}
    <p class="hint">A Pi entra na rede da arena e procura câmeras de <strong>qualquer marca</strong> (ARP, ONVIF, SADP e portas). A varredura só escuta e pergunta — <strong>não altera nada</strong> na rede nem nas câmeras.</p>
    <ul class="checklist">
      <li>Pi na rede da arena: cabo no roteador/switch deles (melhor) ou Wi‑Fi da arena</li>
      <li>Usuário e senha das câmeras (ou do gravador) com o responsável</li>
      <li>Não mude IP/senha de câmera da arena sem autorização — pode derrubar o gravador deles</li>
    </ul>
    <div id="netStatus">${renderNetStatusArena()}</div>
    <div class="actions"><button type="button" class="btn ghost" id="ethDhcpB">Cabo da Pi → IP automático (rede do local)</button></div>
    <div class="row">
      <label>Escutar a rede por (s)<input id="listenSec" type="number" min="5" max="120" value="${escapeAttr(state.listenSec)}" /></label>
      <label class="check"><input type="checkbox" id="showAll" ${state.showAllDevices ? "checked" : ""} /> Mostrar todos os aparelhos</label>
    </div>
    <label class="check"><input type="checkbox" id="aliasPersist" ${state.aliasPersist ? "checked" : ""} /> IP extra continua depois de reiniciar a Pi</label>
    <div class="actions">
      <button type="button" class="btn primary" id="discover">Descobrir câmeras</button>
      <button type="button" class="btn ghost" id="netRefresh">Atualizar status</button>
    </div>
    <p class="hint">Câmera não apareceu? Reinicie ela (tire e recoloque o cabo) <strong>durante</strong> a varredura: ao ligar, toda câmera se anuncia na rede — mesmo com IP de outra faixa.</p>
    <div id="discoverList">${renderDiscovery()}</div>
    ${actions("Continuar para câmeras")}
  `;
  bindModeSwitch();

  const paint = () => {
    const el = $("#discoverList");
    if (el) el.innerHTML = renderDiscovery();
    const n = state.cameras.filter((c) => c.ip).length;
    const go = $("#go");
    if (go) go.textContent = n ? `Continuar com ${n} câmera(s) →` : "Continuar para câmeras";
    bindDevices();
  };

  const refreshStatus = async () => {
    state.netStatus = await api("/api/net/status", "POST", piBody());
    const el = $("#netStatus");
    if (el) el.innerHTML = renderNetStatusArena();
  };

  const bindDevices = () => {
    const devs = state.discovery?.devices || [];
    panel.querySelectorAll("[data-use]").forEach((btn) => {
      btn.onclick = () => {
        const d = devs[Number(btn.dataset.use)];
        const sel = panel.querySelector(`[data-target="${btn.dataset.use}"]`);
        if (!d || !sel) return;
        let idx = sel.value === "new" ? state.cameras.length : Number(sel.value);
        if (sel.value === "new") state.cameras.push(emptyCam());
        const cam = state.cameras[idx];
        const xaddr = (d.onvif?.xaddrs || []).find((x) => /^https?:\/\/\d+\.\d+\.\d+\.\d+/.test(x)) || "";
        Object.assign(cam, {
          ip: d.ip,
          mac: d.mac || "",
          label: d.label || "",
          brand: d.brand_guess || "generico",
          onvif_xaddr: xaddr,
          http_port: d.sadp?.http_port || (d.ports?.includes(80) ? "80" : ""),
          rtsp_port: d.ports?.includes(554) ? "554" : d.ports?.includes(8554) ? "8554" : "",
          rtsp: "",
          rtsp_ok: false,
        });
        state.lastAssigned = d.mac || d.ip;
        paint();
        setMsg(`✓ ${d.ip} agora é a Cam ${idx + 1}.`, true);
      };
    });
    panel.querySelectorAll("[data-unuse]").forEach((btn) => {
      btn.onclick = () => {
        const d = devs[Number(btn.dataset.unuse)];
        const idx = d ? camIndexFor(d) : -1;
        if (idx < 0) return;
        const cam = state.cameras[idx];
        if (!cam.court_key && state.cameras.length > 1) state.cameras.splice(idx, 1);
        else Object.assign(cam, { ip: "", mac: "", label: "", onvif_xaddr: "", http_port: "", rtsp_port: "", rtsp: "", rtsp_ok: false });
        state.lastAssigned = "";
        paint();
        setMsg(`${d.ip} desfeita.`, true);
      };
    });
    panel.querySelectorAll("[data-alias]").forEach((btn) => {
      btn.onclick = (ev) =>
        withBusy(ev.currentTarget, async () => {
          const d = devs[Number(btn.dataset.alias)];
          const address = pickAlias(d);
          const r = await api("/api/net/alias", "POST", piBody({ action: "add", address, iface: d.iface, persist: state.aliasPersist }));
          showLog(r.detail || "");
          await refreshStatus().catch(() => {});
          paint();
          setMsg(`IP extra ${address} em ${d.iface}${r.persisted ? " (permanente)" : ""}${r.warning ? ` — ${r.warning}` : ""}. Agora a Pi alcança ${d.ip}.`, true);
        }, "Adicionando…").catch((e) => {
          showLog(e.detail || e.message || String(e));
          setMsg(String(e.message || e).split("\n")[0], false);
        });
    });
    panel.querySelectorAll("[data-unalias]").forEach((btn) => {
      btn.onclick = (ev) =>
        withBusy(ev.currentTarget, async () => {
          const r = await api("/api/net/alias", "POST", piBody({ action: "remove", address: btn.dataset.addr, iface: btn.dataset.iface }));
          showLog(r.detail || "");
          await refreshStatus().catch(() => {});
          paint();
          setMsg("IP extra removido", true);
        }, "Removendo…").catch((e) => setMsg(String(e.message || e).split("\n")[0], false));
    });
    panel.querySelectorAll("[data-ui]").forEach((btn) => {
      btn.onclick = (ev) =>
        withBusy(ev.currentTarget, async () => {
          const d = devs[Number(btn.dataset.ui)];
          const port = Number(d.sadp?.http_port) || (d.ports?.includes(80) ? 80 : d.ports?.includes(443) ? 443 : 80);
          const r = await api("/api/cam/tunnel", "POST", piBody({ cam_ip: d.ip, cam_port: port }));
          showLog(r.hint || "");
          setMsg(`Página da câmera via Pi: ${r.url}`, true);
          window.open(r.url, "_blank", "noopener");
        }, "Túnel…").catch((e) => setMsg(String(e.message || e).split("\n")[0], false));
    });
  };
  bindDevices();

  $("#ethDhcpB").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const r = await api("/api/wifi/eth", "POST", piBody({ mode: "dhcp" }));
      await refreshStatus().catch(() => {});
      setMsg(r.connected ? "Cabo com IP automático ✓" : `Cabo em IP automático — ${r.detail}`, true);
    }, "…").catch((e) => setMsg(String(e.data?.detail || e.message || e).split("\n")[0], false));

  $("#listenSec").oninput = (e) => {
    state.listenSec = Math.min(Math.max(Number(e.target.value) || 20, 5), 120);
  };
  $("#showAll").onchange = (e) => {
    state.showAllDevices = e.target.checked;
    paint();
  };
  $("#aliasPersist").onchange = (e) => {
    state.aliasPersist = e.target.checked;
  };

  $("#netRefresh").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      await refreshStatus();
      showLog(state.netStatus.raw || "");
      setMsg("Status ok", true);
    }, "…").catch((e) => setMsg(String(e.message || e), false));

  $("#discover").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      setMsg(`Escutando a rede por ${state.listenSec}s + varredura… (dá pra reiniciar câmeras agora)`, true);
      const r = await api("/api/net/discover", "POST", piBody({ listen_sec: state.listenSec }));
      state.discovery = r;
      paint();
      const n = (r.devices || []).filter((d) => d.likely_camera).length;
      setMsg(`${n} câmera(s) provável(is) · ${(r.devices || []).length} aparelho(s) na rede`, n > 0);
    }, "Descobrindo…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });

  $("#go").onclick = () => {
    state.done.add("net");
    state.step = "cameras";
    render();
  };

  void refreshStatus().catch(() => {});
}

function renderNet() {
  if (state.netMode === "arena") return renderNetArena();
  panel.innerHTML = `
    ${modeSwitch()}
    <p class="hint">Topologia: <strong>cams → PoE</strong> · <strong>Pi eth0 → Uplink</strong> (não PoE). Wi‑Fi da Pi fica na CASA pro SSH.</p>
    <ul class="checklist">
      <li>Câmeras no PoE do switch</li>
      <li>Pi cabo no <strong>Uplink</strong> do Haiz</li>
      <li>PC/SSH na Wi‑Fi CASA (mesmo IP do passo 3)</li>
    </ul>
    <div id="netStatus">${renderNetStatus()}</div>
    <div class="actions">
      <button type="button" class="btn ghost" id="netRefresh">Atualizar status</button>
      <button type="button" class="btn primary" id="netCamsIp">Configurar eth0 192.168.10.1</button>
    </div>
    <div class="actions">
      <button type="button" class="btn primary" id="findCams" title="Varre 192.168.10.x e escuta a rede (ONVIF, SADP, ARP): acha câmera em qualquer faixa, inclusive de fábrica, sem mexer no cabo">Procurar câmeras</button>
      <button type="button" class="btn ghost" id="scanCams">Scan cams 192.168.10.0/24</button>
      <button type="button" class="btn ghost" id="scanFactory">Scan factory 192.168.1.0/24</button>
    </div>
    <div id="hostList">${renderHostList()}</div>
    <p class="hint">Factory: cams novas costumam ser <code>192.168.1.108</code>. Depois do scan, no passo Câmeras abre a UI (túnel), seta IP <code>192.168.10.10</code>/<code>.11</code>, gw <code>.1</code>, e volta eth0 pra <code>10.1</code>.</p>
    ${actions("Continuar para câmeras")}
  `;

  const refreshHosts = () => {
    const el = $("#hostList");
    if (el) el.innerHTML = renderHostList();
    bindHostButtons();
  };

  const bindHostButtons = () => {
    panel.querySelectorAll("[data-use-host]").forEach((btn) => {
      btn.onclick = () => {
        const h = state.scanHosts[Number(btn.dataset.useHost)];
        if (!h) return;
        if (!state.cameras[0]) state.cameras[0] = emptyCam();
        state.cameras[0].ip = h.ip;
        if (normMac(h.mac)) state.cameras[0].mac = normMac(h.mac);
        syncCamFromRtspFields(state.cameras[0]);
        setMsg(`Cam 1 IP = ${h.ip}`, true);
      };
    });
    panel.querySelectorAll("[data-use-host2]").forEach((btn) => {
      btn.onclick = () => {
        const h = state.scanHosts[Number(btn.dataset.useHost2)];
        if (!h) return;
        if (state.cameras.length < 2) state.cameras.push(emptyCam());
        state.cameras[1].ip = h.ip;
        syncCamFromRtspFields(state.cameras[1]);
        setMsg(`Cam 2 IP = ${h.ip}`, true);
      };
    });
  };
  bindHostButtons();
  bindModeSwitch();

  $("#netRefresh").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      state.netStatus = await api("/api/net/status", "POST", piBody());
      $("#netStatus").innerHTML = renderNetStatus();
      showLog(state.netStatus.raw || "");
      setMsg("Status ok", true);
    }, "…").catch((e) => setMsg(String(e.message || e), false));

  $("#netCamsIp").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const r = await api("/api/net/cams-ip", "POST", piBody({ address: "192.168.10.1/24" }));
      showLog(r.detail || "");
      state.netStatus = await api("/api/net/status", "POST", piBody());
      $("#netStatus").innerHTML = renderNetStatus();
      setMsg(`eth0 → ${r.address}`, true);
    }, "Configurando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });

  // alerta de conflito cabo × Wi‑Fi: corrige direto
  panel.addEventListener("click", (ev) => {
    const btn = ev.target.closest?.("[data-fix-clash]");
    if (!btn) return;
    withBusy(btn, async () => {
      const r = await api("/api/net/cams-ip", "POST", piBody({ address: "192.168.10.1/24" }));
      showLog(r.detail || "");
      state.netStatus = await api("/api/net/status", "POST", piBody());
      $("#netStatus").innerHTML = renderNetStatus();
      setMsg("Cabo de volta em 192.168.10.1", true);
    }, "Corrigindo…").catch((e) => setMsg(String(e.message || e).split("\n")[0], false));
  });

  // Um botão só: varredura da faixa das câmeras + escuta da rede (acha câmera de qualquer faixa)
  $("#findCams").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      setMsg(`Procurando: 192.168.10.x + escuta de ${state.listenSec}s (ONVIF, SADP, ARP)… dá pra religar câmeras agora`, true);
      const [scan, disc] = await Promise.all([
        api("/api/net/scan", "POST", piBody({ cidr: "192.168.10.0/24" })).catch(() => ({ hosts: [] })),
        api("/api/net/discover", "POST", piBody({ listen_sec: state.listenSec })).catch(() => ({ devices: [] })),
      ]);
      const byIp = new Map();
      for (const h of scan.hosts || []) byIp.set(h.ip, { ...h });
      for (const d of disc.devices || []) {
        if (!d.likely_camera && !byIp.has(d.ip)) continue;
        const prev = byIp.get(d.ip) || { ip: d.ip, mac: "", vendor: "" };
        const tags = [d.onvif ? "ONVIF" : "", d.sadp ? "SADP" : "", !d.in_subnet ? "outra faixa" : "", d.sadp?.activated === false ? "não ativada" : ""].filter(Boolean);
        byIp.set(d.ip, {
          ip: d.ip,
          mac: prev.mac || d.mac || "",
          vendor: [prev.vendor || d.vendor || d.model || "", tags.length ? `(${tags.join(", ")})` : ""].filter(Boolean).join(" "),
          out: !d.in_subnet,
        });
      }
      state.scanHosts = [...byIp.values()].sort((a, b) => Number(a.out || 0) - Number(b.out || 0));
      refreshHosts();
      const out = state.scanHosts.filter((h) => h.out).length;
      setMsg(
        `${state.scanHosts.length} aparelho(s)${out ? ` · ${out} em outra faixa: abra a UI pelo passo Câmeras e mude o IP pra 192.168.10.x, ou use o Modo B (IP extra)` : ""}`,
        state.scanHosts.length > 0,
      );
    }, "Procurando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });

  $("#scanFactory").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const wl = (state.netStatus?.wlan_ipv4 || []).find((a) => a.startsWith("192.168.1."));
      if (
        wl &&
        !confirm(
          `O Wi‑Fi da Pi está em ${wl}, a mesma faixa do Scan factory.\n\nCom o cabo e o Wi‑Fi na mesma faixa, a lista mistura aparelhos do Wi‑Fi e a conexão com a Pi pode cair. Prefira a Pi no hotspot (outra faixa) para este scan.\n\nContinuar mesmo assim?`,
        )
      )
        return;
      setMsg("Scan factory… (ajusta eth0 pra 192.168.1.50)", true);
      const r = await api("/api/net/scan", "POST", piBody({
        cidr: "192.168.1.0/24",
        prep_address: "192.168.1.50/24",
      }));
      state.scanHosts = r.hosts || [];
      refreshHosts();
      showLog(r.detail || "");
      if (!state.scanHosts.length) {
        // nada de fábrica: devolve o cabo pra 192.168.10.1 (não deixa o eth0 na faixa do Wi‑Fi)
        await api("/api/net/cams-ip", "POST", piBody({ address: "192.168.10.1/24" })).catch(() => {});
        setMsg("Nenhuma câmera de fábrica · cabo da Pi de volta em 192.168.10.1", true);
      } else {
        setMsg(`${state.scanHosts.length} host(s) em 192.168.1.0/24 · o cabo da Pi ficou em 192.168.1.50: ao terminar, clique em Configurar eth0 192.168.10.1`, true);
      }
    }, "Escaneando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });

  $("#scanCams").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      await api("/api/net/cams-ip", "POST", piBody({ address: "192.168.10.1/24" }));
      const r = await api("/api/net/scan", "POST", piBody({ cidr: "192.168.10.0/24" }));
      state.scanHosts = r.hosts || [];
      state.netStatus = await api("/api/net/status", "POST", piBody());
      $("#netStatus").innerHTML = renderNetStatus();
      refreshHosts();
      showLog(r.detail || "");
      setMsg(`${state.scanHosts.length} host(s) em 192.168.10.0/24`, true);
    }, "Escaneando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });

  $("#go").onclick = () => {
    state.done.add("net");
    state.step = "cameras";
    render();
  };

  // auto status
  void api("/api/net/status", "POST", piBody())
    .then((s) => {
      state.netStatus = s;
      const el = $("#netStatus");
      if (el) el.innerHTML = renderNetStatus();
    })
    .catch(() => {});
}

const COURT_KEY_RE = /^[a-z0-9-]{3,32}$/;

/** Mostra o RTSP sem a senha (tela e mensagens). */
function maskRtsp(u) {
  return String(u || "").replace(/(rtsps?:\/\/[^:/@\s]+):[^@\s]+@/i, "$1:***@");
}

function brandFromPath(p) {
  if (/\/Streaming\/Channels/i.test(p)) return "hilook";
  if (/\/cam\/realmonitor/i.test(p)) return "intelbras";
  return "generico";
}

/** cameras.json da Pi → câmeras do wizard (IP, usuário e senha saem do RTSP). */
function camsFromConfig(cfg) {
  const list = Array.isArray(cfg?.cameras) ? cfg.cameras : [];
  return list.map((c) => {
    const cam = { ...emptyCam(), court_key: c.court_key || "", rtsp: c.rtsp || "", transport: c.transport === "udp" ? "udp" : "tcp", rotation: Number(c.rotation) || 0, mac: c.mac || "" };
    try {
      const u = new URL(String(c.rtsp || "").replace(/^rtsps?:/i, "http:"));
      cam.ip = u.hostname;
      cam.cam_user = decodeURIComponent(u.username || "admin");
      cam.cam_password = decodeURIComponent(u.password || "");
      if (u.port && u.port !== "554") cam.rtsp_port = u.port;
      cam.brand = brandFromPath(u.pathname);
    } catch {
      /* RTSP fora do padrão: fica só no campo manual */
    }
    return cam;
  });
}

/** Troca IP/usuário/senha dentro de um RTSP já existente, mantendo porta e caminho. */
function rewriteRtsp(cam) {
  const m = String(cam.rtsp || "").match(/^(rtsps?:\/\/)(?:[^@/]*@)?([^/:?#]+)(:\d+)?(.*)$/i);
  if (!m || !cam.ip) return cam.rtsp;
  const auth = `${encodeURIComponent(cam.cam_user || "admin")}:${encodeURIComponent(cam.cam_password || "")}@`;
  return `${m[1]}${auth}${cam.ip.trim()}${m[3] || ""}${m[4] || ""}`;
}

function friendlyCourtName(key) {
  const m = String(key).match(/quadra-?(\d+)$/i);
  return m ? `Quadra ${m[1]}` : key;
}

/**
 * Câmeras do cameras.json da Pi → só as que respondem agora (ping/554/80, visto da Pi).
 * Se nenhuma responde, devolve todas (talvez estejam ligando) com aviso.
 */
async function loadCamsFromPi() {
  const cfg = await loadPiConfig(true);
  const all = camsFromConfig(cfg.cameras);
  const buttons = Array.isArray(cfg.cameras?.buttons) ? cfg.cameras.buttons : [];
  if (!all.length) return { cams: [], buttons, off: [], note: "" };
  let reach = {};
  try {
    reach = (await api("/api/net/reach", "POST", piBody({ ips: all.map((c) => c.ip).filter(Boolean) }))).reach || {};
  } catch {
    return { cams: all, buttons, off: [], note: "não deu pra testar quais estão na rede" };
  }
  const on = all.filter((c) => c.ip && reach[c.ip]);
  const off = all.filter((c) => !(c.ip && reach[c.ip]));
  if (!on.length) return { cams: all, buttons, off: [], note: "nenhuma respondeu agora — mantive todas; confira cabo/PoE" };
  const keys = new Set(on.map((c) => c.court_key));
  return { cams: on, buttons: buttons.filter((b) => keys.has(b.court_key)), off, note: "" };
}

function loadedMsg(r) {
  const bits = [`${r.cams.length} câmera(s) na rede carregada(s) da Pi`];
  if (r.off.length) bits.push(`fora da rede, não carregada(s): ${r.off.map((c) => `${c.court_key || "?"} (${c.ip || "sem IP"})`).join(", ")}`);
  if (r.note) bits.push(r.note);
  return `${bits.join(" · ")} · confira o COURT_KEY`;
}

function isPristineCams() {
  return state.cameras.length === 1 && !state.cameras[0].ip && !state.cameras[0].court_key && !state.cameras[0].rtsp;
}

/**
 * Garante as quadras na arena escolhida. COURT_KEY é único no sistema todo:
 * se já for de OUTRA arena, para aqui (senão o upload do clip é recusado na nuvem).
 */
async function ensureCourts(keys) {
  await loadVenue();
  const mine = new Set(state.venueCourts.map((c) => c.key));
  for (const key of keys) {
    if (mine.has(key)) continue;
    try {
      await api(`/api/venues/${state.venueId}/courts`, "POST", { name: friendlyCourtName(key), public_key: key });
    } catch (e) {
      if (/public_key_taken|409/i.test(String(e.message || e))) {
        const sug = state.venueKey ? `${state.venueKey}-${key}`.slice(0, 32) : `outra-${key}`;
        throw new Error(`COURT_KEY "${key}" já é de outra arena. Use um nome único, ex.: "${sug}".`);
      }
      throw e;
    }
  }
  await loadVenue();
}

function renderCameras() {
  if (!state.camsLoaded && isPristineCams() && state.sudoPassword) {
    state.camsLoaded = true;
    panel.innerHTML = `<p class="hint">Lendo o cameras.json da Pi…</p>`;
    loadCamsFromPi()
      .then((r) => {
        if (r.cams.length) {
          state.cameras = r.cams;
          state.buttons = r.buttons;
        }
        renderCameras();
        if (r.cams.length) setMsg(loadedMsg(r), true);
      })
      .catch(() => renderCameras());
    return;
  }
  const brandOpts = (selected) =>
    Object.entries(BRANDS)
      .map(([k, v]) => `<option value="${k}" ${k === selected ? "selected" : ""}>${v.label}</option>`)
      .join("");

  const rows = state.cameras
    .map((c, i) => {
      const preview = maskRtsp(c.rtsp || buildRtsp(c)) || "(vazio = testsrc)";
      return `
      <div class="card ${c.rtsp_ok ? "ok-border" : ""}" data-i="${i}">
        <div class="row">
          <label>COURT_KEY<input data-cam="court_key" value="${escapeAttr(c.court_key)}" placeholder="ex.: ${escapeAttr(state.venueKey ? `${state.venueKey}-quadra-${i + 1}` : `quadra-${i + 1}`)}" /></label>
          <label>Marca
            <select data-cam="brand">${brandOpts(c.brand || "intelbras")}</select>
          </label>
        </div>
        <div class="row-3">
          <label>IP<input data-cam="ip" value="${escapeAttr(c.ip || "")}" placeholder="${state.netMode === "arena" ? "da descoberta" : "192.168.10.10"}" /></label>
          <label>User<input data-cam="cam_user" value="${escapeAttr(c.cam_user || "admin")}" /></label>
          <label>Senha cam<span class="pw"><input data-cam="cam_password" type="password" value="${escapeAttr(c.cam_password || "")}" autocomplete="off" /><button type="button" class="eye" data-eye title="Mostrar/ocultar">👁</button></span></label>
        </div>
        <div class="row">
          <label>Transport
            <select data-cam="transport">
              <option value="tcp" ${c.transport !== "udp" ? "selected" : ""}>tcp</option>
              <option value="udp" ${c.transport === "udp" ? "selected" : ""}>udp</option>
            </select>
          </label>
          <label>RTSP manual (opcional)<input data-cam="rtsp" value="${escapeAttr(c.rtsp || "")}" placeholder="auto pela marca/IP/senha" /></label>
        </div>
        <div class="row-4">
          <label>MAC (reencontra a câmera se o IP mudar)<input data-cam="mac" value="${escapeAttr(c.mac || "")}" placeholder="AA:BB:CC:DD:EE:FF" /></label>
          <label>Canal (gravador)
            <input data-cam="channel" type="number" min="1" max="64" value="${escapeAttr(c.channel || 1)}" title="Câmera ligada num DVR/NVR: número do canal. Câmera IP comum: 1" />
          </label>
          <label>Rotação
            <select data-cam="rotation">
              ${[0, 90, 270].map((r) => `<option value="${r}" ${Number(c.rotation) === r ? "selected" : ""}>${r === 0 ? "0° (normal)" : `${r}° (câmera deitada)`}</option>`).join("")}
            </select>
          </label>
          <label>Modelo<input value="${escapeAttr(c.label || "")}" disabled placeholder="—" /></label>
        </div>
        <p class="rtsp-preview" data-preview>${escapeHtml(preview)}</p>
        ${c.tunnel_url ? `<div class="tunnel-box">UI: <a href="${escapeAttr(c.tunnel_url)}" target="_blank" rel="noopener">${escapeHtml(c.tunnel_url)}</a>${state.netMode === "arena" ? " · câmera da arena: não mude IP/senha sem autorização" : " · gw <code>192.168.10.1</code>"}</div>` : ""}
        <div class="actions">
          <button type="button" class="btn ghost" data-build="${i}">Montar RTSP</button>
          <button type="button" class="btn ghost" data-test="${i}">Testar RTSP</button>
          <button type="button" class="btn ghost" data-probe="${i}">Descobrir RTSP</button>
          <button type="button" class="btn ghost" data-tunnel="${i}">Abrir UI</button>
          <button type="button" class="btn ghost" data-del="${i}">Remover</button>
        </div>
      </div>`;
    })
    .join("");

  panel.innerHTML = `
    <p class="hint">Uma cam por quadra. <strong>Descobrir RTSP</strong> pergunta a URL exata pra câmera (ONVIF, qualquer marca) e, se ela não falar ONVIF, testa os caminhos conhecidos — parando no 1º erro de senha pra não bloquear a conta. Transport: <strong>tcp</strong>.</p>
    <div class="pi-state">
      <span class="k">COURT_KEY · arena ${escapeHtml(state.venueName || "?")}</span>
      ${state.venueCourts.length
        ? `Quadras desta arena: ${state.venueCourts.map((c) => `<code>${escapeHtml(c.key)}</code>`).join(" ")} — use uma delas ou crie outra.`
        : `Arena ainda sem quadras: as que você digitar serão criadas.`}
      O nome é <strong>único no sistema todo</strong> (vira a URL da quadra): numa arena nova use algo como <code>${escapeHtml(state.venueKey || "arena")}-quadra-1</code>.
    </div>
    <div class="card-list">${rows}</div>
    <div class="actions">
      <button type="button" class="btn ghost" id="add">+ Câmera</button>
      <button type="button" class="btn ghost" id="loadPi">Carregar da Pi</button>
      <button type="button" class="btn primary" id="go">Salvar cameras.json</button>
    </div>
    <p class="msg" id="msg"></p>
  `;

  const sync = () => {
    panel.querySelectorAll(".card").forEach((card) => {
      const i = Number(card.dataset.i);
      card.querySelectorAll("[data-cam]").forEach((el) => {
        const k = el.dataset.cam;
        const prevVal = state.cameras[i][k];
        state.cameras[i][k] = k === "court_key" ? el.value.trim().toLowerCase() : el.value;
        // renomeou a quadra: controles RF que apontavam pra ela acompanham
        if (k === "court_key" && prevVal && prevVal !== state.cameras[i][k]) {
          for (const b of state.buttons) if (b.court_key === prevVal) b.court_key = state.cameras[i][k];
        }
        // RTSP já montado/carregado: IP, usuário e senha novos entram nele (caminho fica)
        if (["ip", "cam_user", "cam_password"].includes(k) && prevVal !== el.value && state.cameras[i].rtsp) {
          state.cameras[i].rtsp = rewriteRtsp(state.cameras[i]);
          state.cameras[i].rtsp_ok = false;
          const rtspEl = card.querySelector('[data-cam="rtsp"]');
          if (rtspEl && rtspEl !== el) rtspEl.value = state.cameras[i].rtsp;
        }
      });
      const prev = card.querySelector("[data-preview]");
      if (prev) prev.textContent = maskRtsp(state.cameras[i].rtsp || buildRtsp(state.cameras[i])) || "(vazio = testsrc)";
    });
  };

  panel.querySelectorAll("[data-cam]").forEach((el) => {
    el.addEventListener("input", sync);
    el.addEventListener("change", sync);
  });

  $("#add").onclick = () => {
    sync();
    state.cameras.push(emptyCam());
    render();
  };

  $("#loadPi").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const r = await loadCamsFromPi();
      if (!r.cams.length) throw new Error("A Pi ainda não tem câmeras no cameras.json");
      if (!isPristineCams() && !confirm("Trocar as câmeras desta tela pelas que estão salvas na Pi e respondem agora?")) return;
      state.cameras = r.cams;
      state.buttons = r.buttons;
      render();
      setMsg(loadedMsg(r), true);
    }, "Lendo…").catch((e) => setMsg(String(e.message || e).split("\n")[0], false));

  panel.querySelectorAll("[data-del]").forEach((btn) => {
    btn.onclick = () => {
      sync();
      state.cameras.splice(Number(btn.dataset.del), 1);
      if (!state.cameras.length) state.cameras.push(emptyCam());
      render();
    };
  });

  panel.querySelectorAll("[data-build]").forEach((btn) => {
    btn.onclick = () => {
      sync();
      const cam = state.cameras[Number(btn.dataset.build)];
      cam.rtsp = buildRtsp(cam);
      cam.rtsp_ok = false;
      render();
      setMsg(`RTSP montado: ${maskRtsp(cam.rtsp)}`, true);
    };
  });

  panel.querySelectorAll("[data-test]").forEach((btn) => {
    btn.onclick = (ev) =>
      withBusy(ev.currentTarget, async () => {
        sync();
        const cam = state.cameras[Number(btn.dataset.test)];
        if (!cam.rtsp) cam.rtsp = buildRtsp(cam);
        if (!cam.rtsp) throw new Error("RTSP vazio");
        const r = await api("/api/rtsp/test", "POST", piBody({ rtsp: cam.rtsp }));
        cam.rtsp_ok = true;
        setMsg(`RTSP ok: ${cam.court_key || cam.ip || "?"}`, true);
        showLog(r.detail || "video");
        render();
      }, "Testando…").catch((e) => {
        const cam = state.cameras[Number(btn.dataset.test)];
        if (cam) cam.rtsp_ok = false;
        showLog(e.detail || e.message || String(e));
        setMsg(String(e.message || e).split("\n")[0], false);
      });
  });

  panel.querySelectorAll("[data-probe]").forEach((btn) => {
    btn.onclick = (ev) =>
      withBusy(ev.currentTarget, async () => {
        sync();
        const cam = state.cameras[Number(btn.dataset.probe)];
        if (!cam.ip) throw new Error("Preenche o IP");
        const r = await api("/api/rtsp/probe", "POST", piBody({
          ip: cam.ip,
          cam_user: cam.cam_user || "admin",
          cam_password: cam.cam_password || "",
          transport: cam.transport || "tcp",
          brand: cam.brand || "",
          onvif_xaddr: cam.onvif_xaddr || "",
          http_port: Number(cam.http_port) || undefined,
          rtsp_port: Number(cam.rtsp_port) || undefined,
          channel: Number(cam.channel) || 1,
        }));
        cam.rtsp = r.rtsp;
        cam.rtsp_ok = true;
        if (r.device?.model && !cam.label) cam.label = [r.device.manufacturer, r.device.model].filter(Boolean).join(" ");
        showLog(JSON.stringify(r.attempts, null, 2));
        setMsg(`RTSP ok · ${r.path}`, true);
        render();
      }, "Descobrindo…").catch((e) => {
        showLog(JSON.stringify(e.data?.attempts || e.detail || e.message, null, 2));
        const msg = e.data?.error === "senha_incorreta" ? `Senha incorreta: ${e.data.detail}` : String(e.message || e).split("\n")[0];
        setMsg(msg, false);
      });
  });

  panel.querySelectorAll("[data-tunnel]").forEach((btn) => {
    btn.onclick = (ev) =>
      withBusy(ev.currentTarget, async () => {
        sync();
        const cam = state.cameras[Number(btn.dataset.tunnel)];
        if (!cam.ip) throw new Error("Preenche o IP");
        const r = await api("/api/cam/tunnel", "POST", piBody({ cam_ip: cam.ip, cam_port: Number(cam.http_port) || 80 }));
        cam.tunnel_url = r.url;
        setMsg(`Túnel ${r.url}`, true);
        showLog(r.hint || "");
        render();
        window.open(r.url, "_blank", "noopener");
      }, "Túnel…").catch((e) => {
        showLog(e.detail || e.message || String(e));
        setMsg(String(e.message || e).split("\n")[0], false);
      });
  });

  $("#go").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      sync();
      for (const cam of state.cameras) {
        if (!cam.rtsp && cam.ip) cam.rtsp = buildRtsp(cam);
      }
      const cams = state.cameras.filter((c) => c.court_key);
      if (!cams.length) throw new Error("Pelo menos uma cam com COURT_KEY");
      const keys = cams.map((c) => c.court_key);
      const bad = keys.find((k) => !COURT_KEY_RE.test(k));
      if (bad) throw new Error(`COURT_KEY "${bad}" inválido: 3–32 caracteres, só a-z, 0-9 e hífen`);
      if (new Set(keys).size !== keys.length) throw new Error("Duas câmeras com o mesmo COURT_KEY");
      await ensureCourts(keys);
      const orphan = state.buttons.filter((b) => !keys.includes(b.court_key));
      state.buttons = state.buttons.filter((b) => keys.includes(b.court_key));
      const payload = cams.map((c) => ({
        court_key: c.court_key,
        rtsp: c.rtsp || "",
        transport: c.transport || "tcp",
        rotation: Number(c.rotation) || 0,
        ...(normMac(c.mac) ? { mac: normMac(c.mac) } : {}),
      }));
      await api("/api/cameras", "POST", piBody({
        cameras: payload,
        buttons: state.buttons,
      }));
      const emptyRtsp = payload.filter((c) => !c.rtsp).length;
      const notes = [];
      if (emptyRtsp) notes.push(`${emptyRtsp} cam(s) em testsrc (RTSP vazio)`);
      if (orphan.length) notes.push(`${orphan.length} controle(s) RF sem quadra removido(s) — mapeie de novo`);
      state.done.add("cameras");
      state.step = "rf";
      render();
      setMsg(notes.length ? `Salvo · ${notes.join(" · ")}` : "cameras.json gravado + agent reiniciado", true);
    }, "Salvando…").catch((e) => setMsg(String(e.message || e), false));
}

function renderRf() {
  panel.innerHTML = `
    <p class="hint">Aperte o <strong>controle 433</strong> perto do RXB6 (não o botão do ESP). Poll automático a cada 3s. Se aparecer “BTN sem código” no log do agent = GPIO4 touch — ignore se o RF gravar.</p>
    <div class="actions">
      <button type="button" class="btn ghost" id="poll">Buscar agora</button>
    </div>
    <div id="rfList" class="card-list"></div>
    <p class="hint">Mapa RF → COURT_KEY</p>
    <div class="card-list" id="mapList"></div>
    ${actions("Salvar mapa RF")}
  `;

  const courtKeys = state.cameras.filter((c) => c.court_key).map((c) => c.court_key);

  const drawMap = () => {
    $("#mapList").innerHTML = state.buttons
      .map(
        (b, i) => `
      <div class="card mapped">
        <div class="row">
          <label>RF<input data-b="rf" data-i="${i}" value="${escapeAttr(b.rf)}" /></label>
          <label>COURT_KEY
            <select data-b="court_key" data-i="${i}">
              ${courtKeys
                .map(
                  (ck) =>
                    `<option value="${escapeAttr(ck)}" ${ck === b.court_key ? "selected" : ""}>${escapeAttr(ck)}</option>`,
                )
                .join("")}
            </select>
          </label>
        </div>
        <button type="button" class="btn ghost" data-rm="${i}">Remover</button>
      </div>`,
      )
      .join("") || `<p class="hint">Nenhum botão mapeado ainda.</p>`;
    $("#mapList").querySelectorAll("[data-b]").forEach((el) => {
      el.onchange = el.oninput = () => {
        state.buttons[Number(el.dataset.i)][el.dataset.b] = el.value;
      };
    });
    $("#mapList").querySelectorAll("[data-rm]").forEach((btn) => {
      btn.onclick = () => {
        state.buttons.splice(Number(btn.dataset.rm), 1);
        drawMap();
      };
    });
  };

  const renderRecent = (recentRaw) => {
    const mapped = new Set(state.buttons.map((b) => b.rf));
    // um aperto manda o mesmo código várias vezes: agrupa (mais recente primeiro)
    const groups = new Map();
    for (const x of recentRaw) {
      const g = groups.get(x.rf);
      if (g) {
        g.n += 1;
        if (String(x.at || "") > String(g.at || "")) g.at = x.at;
      } else groups.set(x.rf, { rf: x.rf, at: x.at, n: 1 });
    }
    const recent = [...groups.values()].sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
    $("#rfList").innerHTML =
      recent
        .map((x) => {
          const used = mapped.has(x.rf);
          const court = state.buttons.find((b) => b.rf === x.rf)?.court_key;
          return `
        <div class="card ${used ? "mapped" : ""}">
          <code>${escapeAttr(x.rf)}</code>${x.n > 1 ? ` · ${x.n}×` : ""} · ${escapeAttr(x.at || "")}${used && court ? ` · → ${escapeAttr(court)}` : ""}
          ${used ? "" : `<button type="button" class="btn ghost" data-add="${escapeAttr(x.rf)}">Usar</button>`}
        </div>`;
        })
        .join("") || `<p class="hint">Nenhum RF ainda — aperte o controle.</p>`;
    $("#rfList").querySelectorAll("[data-add]").forEach((btn) => {
      btn.onclick = () => {
        const rf = btn.dataset.add;
        if (state.buttons.some((b) => b.rf === rf)) return;
        const idx = state.buttons.length;
        const court_key = courtKeys[idx] || courtKeys[0] || "";
        state.buttons.push({ rf, court_key, label: rf });
        drawMap();
        setMsg(`RF ${rf} → ${court_key || "?"}`, true);
      };
    });
  };

  const pollOnce = async (silent) => {
    try {
      const r = await api("/api/rf/recent", "POST", piBody());
      const recent = r.recent || [];
      renderRecent(recent);
      if (!silent) setMsg(`${recent.length} evento(s)`, true);
    } catch (e) {
      if (!silent) setMsg(String(e.message || e), false);
    }
  };

  drawMap();
  void pollOnce(true);
  clearRfPoll();
  rfPollTimer = setInterval(() => void pollOnce(true), 3000);

  $("#poll").onclick = (ev) =>
    withBusy(ev.currentTarget, () => pollOnce(false), "…");

  $("#go").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      if (!state.buttons.length) {
        const ok = confirm("Nenhum RF mapeado. Salvar mesmo assim?");
        if (!ok) return;
      }
      const rfs = state.buttons.map((b) => b.rf);
      if (new Set(rfs).size !== rfs.length) throw new Error("RF duplicado no mapa");
      for (const b of state.buttons) {
        if (!b.rf) throw new Error("RF vazio");
        if (!courtKeys.includes(b.court_key)) throw new Error(`COURT_KEY inválida: ${b.court_key}`);
      }
      await api("/api/cameras", "POST", piBody({
        cameras: state.cameras
          .filter((c) => c.court_key)
          .map((c) => ({
            court_key: c.court_key,
            rtsp: c.rtsp || buildRtsp(c) || "",
            transport: c.transport || "tcp",
            rotation: Number(c.rotation) || 0,
            ...(normMac(c.mac) ? { mac: normMac(c.mac) } : {}),
          })),
        buttons: state.buttons,
      }));
      setMsg("Mapa RF salvo", true);
      state.done.add("rf");
      state.step = "done";
      render();
    }, "Salvando…").catch((e) => setMsg(String(e.message || e), false));
}

function renderDone() {
  const courts = state.cameras.filter((c) => c.court_key).map((c) => c.court_key);
  panel.innerHTML = `
    <p class="hint">Health do agent, clip de teste por quadra, Tailscale opcional.</p>
    <div id="healthBox" class="status-grid"></div>
    <div class="actions">
      <button type="button" class="btn primary" id="go">Checar health</button>
      <button type="button" class="btn ghost" id="upd">Atualizar agent</button>
    </div>
    <div class="row" style="margin-top:1rem">
      <label>Quadra p/ teste
        <select id="courtTest">
          ${courts.map((c) => `<option value="${escapeAttr(c)}">${escapeAttr(c)}</option>`).join("")}
        </select>
      </label>
    </div>
    <div class="actions">
      <button type="button" class="btn ghost" id="replay">Testar replay</button>
    </div>
    <label style="margin-top:1rem">Tailscale authkey (opcional)
      <input id="tskey" placeholder="tskey-auth-…" />
    </label>
    <p class="hint">Chave: <a href="https://login.tailscale.com/admin/settings/keys" target="_blank" rel="noopener">login.tailscale.com/admin/settings/keys</a></p>
    <div class="actions"><button type="button" class="btn ghost" id="ts">Ativar Tailscale</button></div>
    <p class="msg" id="msg"></p>
  `;

  const paintHealth = (h) => {
    if (!h) return;
    const items = [
      { k: "agent", v: h.agent_version || "?", ok: Boolean(h.agent_version) },
      { k: "button_alive", v: String(h.button_alive), ok: h.button_alive === true },
      { k: "buttons", v: String((h.buttons || []).length), ok: (h.buttons || []).length > 0 },
      { k: "buffer", v: String(h.buffer_alive), ok: Boolean(h.buffer_alive) },
      ...(h.cameras || []).map((c) => ({
        k: c.court_key,
        v: `${c.has_rtsp ? "rtsp" : "testsrc"} · buf=${c.buffer_alive}`,
        ok: c.buffer_alive,
      })),
    ];
    $("#healthBox").innerHTML = items
      .map(
        (it) => `
      <div class="status-item ${it.ok ? "ok" : "bad"}">
        <span class="k">${escapeHtml(it.k)}</span>
        ${escapeHtml(it.v)}
      </div>`,
      )
      .join("");
  };

  $("#go").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const r = await api("/api/pi/health", "POST", piBody());
      showLog(JSON.stringify(r.health, null, 2));
      paintHealth(r.health);
      setMsg(r.health?.ok ? "Agent online" : "Health estranho", Boolean(r.health?.ok));
      state.done.add("done");
      renderSteps();
    }, "…").catch((e) => setMsg(String(e.message || e), false));

  $("#upd").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const r = await api("/api/agent/update", "POST", piBody());
      paintHealth(r.health);
      showLog(JSON.stringify(r.health || r.detail, null, 2));
      setMsg(r.health?.agent_version ? `Agent ${r.health.agent_version}` : "Atualizado", true);
    }, "…").catch((e) => setMsg(String(e.message || e), false));

  $("#replay").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const court = $("#courtTest")?.value || courts[0] || state.courtKey;
      const r = await api("/api/replay/test", "POST", piBody({ court_key: court }));
      showLog(JSON.stringify(r, null, 2));
      setMsg(r.ok ? `Clip ${r.clip_id} · ${court}` : r.error, Boolean(r.ok));
    }, "Gravando…").catch((e) => setMsg(String(e.message || e), false));

  $("#ts").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const authkey = $("#tskey").value.trim();
      if (!authkey) throw new Error("Cole a authkey");
      const r = await api("/api/tailscale", "POST", piBody({ authkey, hostname: state.hostname }));
      showLog(r.detail || "");
      setMsg(r.ok ? "Tailscale ok" : "Falhou", r.ok);
    }, "Ativando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });
}

function render() {
  clearRfPoll();
  showLog("");
  saveProgress();
  renderSteps();
  const titles = {
    login: "Login Loop",
    arena: "Escolher arena",
    pi: "Conectar na Pi",
    wifi: "Wi‑Fi da Pi",
    bootstrap: "Instalar agent",
    device: "Registrar device",
    net: "Rede das câmeras",
    cameras: "Câmeras / quadras",
    rf: "Botões RF",
    done: "Ativar e testar",
  };
  const subs = {
    login: "Mesma conta do painel admin",
    arena: "Venue onde o device vai aparecer",
    pi: "SSH + senha sudo do Imager",
    wifi: "Reserva no hotspot · rede do local · cabo",
    bootstrap: "edge/ + install.sh na Pi",
    device: "EDGE_TOKEN em /etc/replay/edge.env",
    net: state.netMode === "arena" ? "Pi na rede da arena · câmeras de qualquer marca" : "Pi eth0 → uplink · cams → PoE",
    cameras: "RTSP via ONVIF ou marca · túnel UI · MAC",
    rf: "Mapa RF → COURT_KEY",
    done: "Health · replay · Tailscale",
  };
  $("#title").textContent = titles[state.step] || "Loop Setup";
  $("#subtitle").textContent = subs[state.step] || "Wizard local · mesma rede da Pi";

  if (state.step === "login") renderLogin();
  else if (state.step === "arena") void renderArena();
  else if (state.step === "pi") renderPi();
  else if (state.step === "wifi") renderWifi();
  else if (state.step === "bootstrap") renderBootstrap();
  else if (state.step === "device") renderDevice();
  else if (state.step === "net") renderNet();
  else if (state.step === "cameras") renderCameras();
  else if (state.step === "rf") renderRf();
  else renderDone();

  const needsSudo = stepIndex(state.step) > stepIndex("pi");
  if (needsSudo && !state.sudoPassword) {
    panel.insertAdjacentHTML(
      "afterbegin",
      `<p class="msg err">A senha sudo não fica salva ao recarregar a página — preencha de novo no <strong>passo 3</strong>.</p>`,
    );
  }
}

// 👁 mostra/oculta qualquer campo de senha
document.addEventListener("click", (ev) => {
  const btn = ev.target.closest?.("[data-eye]");
  if (!btn) return;
  ev.preventDefault();
  const input = btn.parentElement?.querySelector("input");
  if (!input) return;
  const show = input.type === "password";
  input.type = show ? "text" : "password";
  btn.classList.toggle("on", show);
});

loadProgress();
api("/api/session")
  .then(async (s) => {
    if (s.logged_in) {
      state.email = s.email || "";
      state.done.add("login");
      if (state.step === "login") state.step = "arena";
      if (state.venueId) await loadVenue().catch(() => {});
    } else {
      state.done.delete("login");
      state.step = "login";
    }
  })
  .catch(() => {
    state.step = "login";
  })
  .finally(render);
