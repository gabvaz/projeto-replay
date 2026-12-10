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
  done: new Set(),
};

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
  }).join("");
  nav.querySelectorAll("button").forEach((btn) => {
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
    return `<label>${label}<input type="password" data-key="${key}" value="${escapeAttr(val)}" autocomplete="off" /></label>`;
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
  return `rtsp://${user}:${enc}@${ip}:554${brand.path}`;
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
        state.venueId = created.id;
        state.venueName = name;
        state.done.add("arena");
        state.step = "pi";
        render();
      }, "Criando…").catch((e) => setMsg(String(e.message || e), false));

    $("#go").onclick = () => {
      const sel = $("#venue");
      state.venueId = sel.value;
      state.venueName = sel.selectedOptions[0]?.textContent || "";
      state.done.add("arena");
      state.step = "pi";
      render();
    };
  } catch (e) {
    panel.innerHTML = `<p class="msg err">${escapeHtml(e.message)}</p>${actions("Tentar de novo")}`;
    $("#go").onclick = () => render();
  }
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
    ${actions("Testar SSH + sudo", `<button type="button" class="btn ghost" id="findPi">Procurar Pi</button>`)}
  `;
  bindInputs(panel);
  $("#findPi").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      setMsg("Procurando a Pi na rede do notebook… (até ~1 min)", true);
      const r = await api("/api/pi/find", "POST", piBody({ pi_hostname: state.piHostname }));
      state.host = r.host;
      if (r.hostname) state.piHostname = r.hostname;
      render();
      showLog(JSON.stringify(r.tried, null, 2));
      setMsg(`Pi achada: ${r.host} (${r.hostname}) via ${r.via}`, true);
    }, "Procurando…").catch((e) => {
      showLog(JSON.stringify(e.data?.tried || e.message, null, 2));
      setMsg("Pi não encontrada na rede do notebook. O notebook está na mesma rede que ela? (hotspot / Wi‑Fi do local)", false);
    });
  $("#go").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      if (!state.sudoPassword) throw new Error("Preenche a senha do usuário do Pi (Imager)");
      const r = await api("/api/ssh/test", "POST", piBody());
      state.piHostname = r.stdout.split("\n")[0].trim() || state.piHostname;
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
        const r = await api("/api/pi/find", "POST", piBody({ pi_hostname: state.piHostname }));
        state.host = r.host;
        state.switching = null;
        await refresh();
        $("#switching").innerHTML = "";
        showLog(state.wifi?.last_switch_log || "");
        setMsg(`Pi de volta: ${r.host} · Wi‑Fi “${state.wifi?.active?.ssid || "?"}”`, true);
      }, "Procurando…").catch((e) => {
        showLog(JSON.stringify(e.data?.tried || e.message, null, 2));
        setMsg("Ainda não achei a Pi. Notebook na mesma rede que ela? Tente de novo em 30 s.", false);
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
  panel.innerHTML = `
    <p class="hint">Copia <code>edge/</code> e roda <code>install.sh</code>. Pode levar vários minutos — não fecha o terminal do setup.</p>
    ${field("Senha sudo (confirma)", "sudoPassword", { type: "password" })}
    ${actions(
      "Instalar na Pi",
      `<button type="button" class="btn ghost" id="upd">Só atualizar agent</button>`,
    )}
  `;
  bindInputs(panel);
  $("#go").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      if (!state.sudoPassword) throw new Error("Senha sudo vazia — volta no passo 3");
      setMsg("Instalando… aguarda", true);
      showLog("scp + install.sh em andamento…");
      const r = await api("/api/bootstrap", "POST", piBody({ hostname: state.hostname }));
      showLog(r.log || "ok");
      setMsg("Install ok", true);
      state.done.add("bootstrap");
      state.step = "device";
      render();
    }, "Instalando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });

  $("#upd").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      if (!state.sudoPassword) throw new Error("Senha sudo necessária");
      const r = await api("/api/agent/update", "POST", piBody());
      showLog(JSON.stringify(r.health || r.detail, null, 2));
      setMsg(r.health?.agent_version ? `Agent ${r.health.agent_version}` : "Agent atualizado", true);
    }, "Atualizando…").catch((e) => {
      showLog(e.detail || e.message || String(e));
      setMsg(String(e.message || e).split("\n")[0], false);
    });
}

function renderDevice() {
  panel.innerHTML = `
    <p class="hint">Cria o device na arena e grava <code>EDGE_TOKEN</code> no Pi. COURT_KEY legado opcional se for usar só <code>cameras.json</code>.</p>
    ${field("Nome do device", "deviceName")}
    ${field("COURT_KEY legado (opcional)", "courtKey", { placeholder: "quadra-1" })}
    ${actions("Criar device + gravar env")}
  `;
  bindInputs(panel);
  $("#go").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      const r = await api("/api/device", "POST", piBody({
        venue_id: state.venueId,
        name: state.deviceName,
        court_key: state.courtKey,
      }));
      setMsg(`Device ${r.device_id} · token gravado`, true);
      state.done.add("device");
      state.step = "net";
      render();
    }, "Gravando…").catch((e) => setMsg(String(e.message || e), false));
}

function renderNetStatus() {
  const s = state.netStatus;
  if (!s) return `<p class="hint">Ainda sem status — clica em Atualizar status.</p>`;
  const ethOk = s.eth_up && (s.eth_ipv4 || []).some((a) => a.startsWith("192.168.10."));
  return `
    <div class="status-grid">
      <div class="status-item ${s.eth_up ? "ok" : "bad"}">
        <span class="k">Ethernet (${escapeHtml(s.eth || "?")})</span>
        ${escapeHtml((s.eth_ipv4 || []).join(", ") || "sem IP")} · ${s.eth_up ? "UP" : "DOWN"}
      </div>
      <div class="status-item ${(s.wlan_ipv4 || []).length ? "ok" : ""}">
        <span class="k">Wi‑Fi (SSH)</span>
        ${escapeHtml((s.wlan_ipv4 || []).join(", ") || "—")}
      </div>
      <div class="status-item ${ethOk ? "ok" : ""}">
        <span class="k">Rede cams</span>
        ${ethOk ? "192.168.10.1/24 ok" : "configure eth0 → 192.168.10.1/24"}
      </div>
    </div>`;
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
      <button type="button" class="btn ghost" id="scanFactory">Scan factory 192.168.1.0/24</button>
      <button type="button" class="btn ghost" id="scanCams">Scan cams 192.168.10.0/24</button>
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

  $("#scanFactory").onclick = (ev) =>
    withBusy(ev.currentTarget, async () => {
      setMsg("Scan factory… (ajusta eth0 pra 192.168.1.50)", true);
      const r = await api("/api/net/scan", "POST", piBody({
        cidr: "192.168.1.0/24",
        prep_address: "192.168.1.50/24",
      }));
      state.scanHosts = r.hosts || [];
      refreshHosts();
      showLog(r.detail || "");
      setMsg(`${state.scanHosts.length} host(s) em 192.168.1.0/24`, true);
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

function renderCameras() {
  const brandOpts = (selected) =>
    Object.entries(BRANDS)
      .map(([k, v]) => `<option value="${k}" ${k === selected ? "selected" : ""}>${v.label}</option>`)
      .join("");

  const rows = state.cameras
    .map((c, i) => {
      const preview = c.rtsp || buildRtsp(c) || "(vazio = testsrc)";
      return `
      <div class="card ${c.rtsp_ok ? "ok-border" : ""}" data-i="${i}">
        <div class="row">
          <label>COURT_KEY<input data-cam="court_key" value="${escapeAttr(c.court_key)}" placeholder="quadra-1" /></label>
          <label>Marca
            <select data-cam="brand">${brandOpts(c.brand || "intelbras")}</select>
          </label>
        </div>
        <div class="row-3">
          <label>IP<input data-cam="ip" value="${escapeAttr(c.ip || "")}" placeholder="${state.netMode === "arena" ? "da descoberta" : "192.168.10.10"}" /></label>
          <label>User<input data-cam="cam_user" value="${escapeAttr(c.cam_user || "admin")}" /></label>
          <label>Senha cam<input data-cam="cam_password" type="password" value="${escapeAttr(c.cam_password || "")}" autocomplete="off" /></label>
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
        <div class="row">
          <label>MAC (reencontra a câmera se o IP mudar)<input data-cam="mac" value="${escapeAttr(c.mac || "")}" placeholder="AA:BB:CC:DD:EE:FF" /></label>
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
    <div class="card-list">${rows}</div>
    <div class="actions">
      <button type="button" class="btn ghost" id="add">+ Câmera</button>
      <button type="button" class="btn primary" id="go">Salvar cameras.json</button>
    </div>
    <p class="msg" id="msg"></p>
  `;

  const sync = () => {
    panel.querySelectorAll(".card").forEach((card) => {
      const i = Number(card.dataset.i);
      card.querySelectorAll("[data-cam]").forEach((el) => {
        state.cameras[i][el.dataset.cam] = el.value;
      });
      const prev = card.querySelector("[data-preview]");
      if (prev) prev.textContent = state.cameras[i].rtsp || buildRtsp(state.cameras[i]) || "(vazio = testsrc)";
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
      setMsg(`RTSP montado: ${cam.rtsp}`, true);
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
      for (const cam of cams) {
        try {
          await api(`/api/venues/${state.venueId}/courts`, "POST", {
            name: cam.court_key,
            public_key: cam.court_key,
          });
        } catch (e) {
          if (!/public_key_taken|taken|409/i.test(String(e.message || e))) throw e;
        }
      }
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
      setMsg(
        emptyRtsp
          ? `Salvo · ${emptyRtsp} cam(s) em testsrc (RTSP vazio)`
          : "cameras.json gravado + agent reiniciado",
        true,
      );
      state.done.add("cameras");
      state.step = "rf";
      render();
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

  const renderRecent = (recent) => {
    const mapped = new Set(state.buttons.map((b) => b.rf));
    $("#rfList").innerHTML =
      recent
        .map((x) => {
          const used = mapped.has(x.rf);
          return `
        <div class="card ${used ? "mapped" : ""}">
          <code>${escapeAttr(x.rf)}</code> · ${escapeAttr(x.at || "")}
          ${used ? " · já mapeado" : `<button type="button" class="btn ghost" data-add="${escapeAttr(x.rf)}">Usar</button>`}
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
}

api("/api/session")
  .then((s) => {
    if (s.logged_in) {
      state.email = s.email || "";
      state.done.add("login");
      state.step = "arena";
    }
  })
  .finally(render);
