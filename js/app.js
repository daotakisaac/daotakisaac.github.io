import { EspSession, loadEngine } from "./esp.js";

const $ = (id) => document.getElementById(id);
const hasSerial = "serial" in navigator;

/* ================= State ================= */
const state = {
  boards: [],
  board: null,
  support: null, // board support files
  uploadSpeed: 921600,
  eraseAll: false,
  fw: null, // { name, data, info }
  ports: [],
  port: null,
  busy: false,
  abort: null,
  espSession: null,
};
let saved = {};
try {
  saved = JSON.parse(localStorage.getItem("wf.state")) || {};
} catch (_) {}
const saveState = () => localStorage.setItem("wf.state", JSON.stringify(saved));

/* ================= Terminal Output ================= */
const outEl = $("output");
let partialLine = null;
const tsNow = () => {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0");
};
const scrollTerm = (el) => {
  if ($("autoscroll").checked) el.scrollTop = el.scrollHeight;
};

function log(msg, cls = "info") {
  partialLine = null;
  for (const line of String(msg).split("\n")) {
    const div = document.createElement("div");
    div.className = "l-" + cls;
    if ($("timestamps").checked) {
      const s = document.createElement("span");
      s.className = "ts";
      s.textContent = `[${tsNow()}] `;
      div.append(s);
    }
    div.append(line);
    outEl.append(div);
  }
  while (outEl.childNodes.length > 4000) outEl.removeChild(outEl.firstChild);
  scrollTerm(outEl);
}

function write(text) {
  String(text).split("\n").forEach((p, i) => {
    if (i > 0) partialLine = null;
    if (!p) return;
    if (!partialLine) {
      partialLine = document.createElement("div");
      partialLine.className = "l-info";
      outEl.append(partialLine);
    }
    if (p.includes("\r")) partialLine.textContent = p.split("\r").pop();
    else partialLine.textContent += p;
  });
  scrollTerm(outEl);
}

/* ================= Progress ================= */
function setProgress(frac, text, mode) {
  const pct = Math.max(0, Math.min(100, Math.round(frac * 100)));
  const bar = $("progressBar");
  bar.style.width = pct + "%";
  bar.classList.toggle("err", mode === "err");
  bar.classList.toggle("done", mode === "done");
  $("progressPct").textContent = pct + "%";
  if (text) $("statusText").textContent = text;
}

function setBusy(b) {
  state.busy = b;
  ["btnMonConnect", "board", "port", "btnAddPort", "btnPickFile"].forEach((id) => ($(id).disabled = b || !hasSerial));
  // flashing buttons require a board to be selected
  ["btnUpload", "btnErase", "btnChipInfo"].forEach((id) => ($(id).disabled = b || !hasSerial || !state.board));
  $("btnCancel").classList.toggle("hidden", !b);
}

/* ================= COM port ================= */
const USB_NAMES = {
  "1a86": { "7523": "CH340", "7522": "CH340K", "55d4": "CH9102", "55d3": "CH343" },
  "10c4": { ea60: "CP210x" },
  "0403": { "6001": "FT232R", "6015": "FT231X" },
  "303a": { "1001": "ESP32-S3 USB (JTAG/Serial)", "0002": "ESP32-S3 USB CDC", "4001": "ESP USB CDC" },
};
const h4 = (n) => (n ?? 0).toString(16).padStart(4, "0");
function portLabel(port, i) {
  const info = port.getInfo ? port.getInfo() : {};
  if (info.usbVendorId === undefined) return `Port ${i + 1} – Serial`;
  const v = h4(info.usbVendorId), p = h4(info.usbProductId);
  const name = (USB_NAMES[v] && USB_NAMES[v][p]) || "USB Serial";
  return `Port ${i + 1} – ${name} (${v.toUpperCase()}:${p.toUpperCase()})`;
}

async function refreshPorts(preferred) {
  if (!hasSerial) return;
  state.ports = await navigator.serial.getPorts();
  const sel = $("port");
  sel.innerHTML = "";
  if (!state.ports.length) {
    sel.append(new Option("— Click ＋ to select a COM port —", ""));
    state.port = null;
    return;
  }
  if (preferred && state.ports.includes(preferred)) state.port = preferred;
  if (!state.ports.includes(state.port)) state.port = state.ports[Math.min(saved.portIndex ?? 0, state.ports.length - 1)];
  state.ports.forEach((p, i) => {
    const o = new Option(portLabel(p, i), String(i));
    o.selected = p === state.port;
    sel.append(o);
  });
}

async function addPort() {
  try {
    const port = await navigator.serial.requestPort();
    await refreshPorts(port);
    saved.portIndex = state.ports.indexOf(port);
    saveState();
    log(`✔ Selected ${portLabel(port, saved.portIndex)}`, "ok");
  } catch (e) {
    if (e.name !== "NotFoundError") log("Could not select port: " + e.message, "err");
  }
}

function requirePort() {
  if (state.port) return true;
  log("✖ No COM port selected – click the ＋ button next to Port.", "err");
  return false;
}

/* ================= Board ================= */
async function loadBoards() {
  const r = await fetch("boards.json", { cache: "no-cache" });
  const j = await r.json();
  state.boards = j.boards || [];
  const sel = $("board");
  state.boards.forEach((b) => sel.append(new Option(b.name, b.id)));
  sel.value = ""; // no board selected by default
}

const enc = (p) => p.split("/").map(encodeURIComponent).join("/");
const parseHex = (s) => parseInt(String(s), 16);

async function selectBoard(id) {
  const b = state.boards.find((x) => x.id === id);
  if (!b) return;
  state.board = b;
  state.uploadSpeed = b.upload.speed;
  state.eraseAll = !!b.upload.eraseAll;
  $("boardArea").classList.remove("hidden");
  $("toolsArea").classList.remove("hidden");
  $("coreInfo").textContent = b.core ? `· ${b.baseBoard || ""} · ${b.core}` : "";
  renderMenu();
  // load the board support files (bootloader, partitions, boot_app0)
  state.support = null;
  try {
    state.support = await Promise.all(
      (b.supportFiles || []).map(async (f) => {
        const res = await fetch(`${enc(b.folder)}/${encodeURIComponent(f.name)}`, { cache: "no-cache" });
        if (!res.ok) throw new Error(`${f.name}: HTTP ${res.status}`);
        return { name: f.name, address: parseHex(f.address), data: new Uint8Array(await res.arrayBuffer()) };
      })
    );
    log(`✔ Board: ${b.name} – loaded ${state.support.length} support files (${state.support.map((f) => f.name).join(", ")})`, "ok");
  } catch (e) {
    log("✖ Could not load board support files: " + e.message, "err");
  }
  if (state.fw) showFw();
  setBusy(false);
}

function renderMenu() {
  const b = state.board;
  const list = $("menuList");
  list.innerHTML = "";
  for (const [k, v] of b.menu) {
    const row = document.createElement("div");
    row.className = "mi";
    const kEl = document.createElement("span");
    kEl.className = "k";
    kEl.textContent = k;
    row.append(kEl);
    if (v === "@speed") {
      const s = document.createElement("select");
      (b.upload.speeds || [b.upload.speed]).forEach((x) => s.append(new Option(String(x), String(x))));
      s.value = String(state.uploadSpeed);
      s.onchange = () => (state.uploadSpeed = parseInt(s.value));
      row.append(s);
    } else if (v === "@eraseAll") {
      const s = document.createElement("select");
      s.append(new Option("Disabled", "0"), new Option("Enabled", "1"));
      s.value = state.eraseAll ? "1" : "0";
      s.onchange = () => (state.eraseAll = s.value === "1");
      row.append(s);
    } else {
      const vEl = document.createElement("span");
      vEl.className = "v lock";
      vEl.textContent = v;
      row.append(vEl);
    }
    list.append(row);
  }
}

function fwInfo(html, cls = "") {
  const el = $("fwInfo");
  el.innerHTML = html;
  el.className = "fw-info " + (cls || "muted");
}

const fmtSize = (n) => (n >= 1048576 ? (n / 1048576).toFixed(2) + " MB" : (n / 1024).toFixed(1) + " KB");
const fmtAddr = (n) => "0x" + n.toString(16).toUpperCase();
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Analyze file: merged (bootloader + partition table) or app only
function analyzeFw(data) {
  const b = state.board;
  if (data.length < 0x20 || data[0] !== 0xe9) {
    return { error: "Not an ESP firmware file (missing 0xE9 magic byte at start)." };
  }
  const chipId = data[12] | (data[13] << 8);
  if (b.chipId !== undefined && chipId !== b.chipId) {
    return { error: `File was built for a different chip (chip id ${chipId}), not ${b.chip}.` };
  }
  const merged = data.length > 0x8002 && data[0x8000] === 0xaa && data[0x8001] === 0x50;
  if (merged) return { merged: true };
  if (b.appMaxSize && data.length > b.appMaxSize) {
    return { error: `App ${fmtSize(data.length)} exceeds the app partition (${fmtSize(b.appMaxSize)}) of the Partition Scheme.` };
  }
  return { merged: false };
}

// Files to flash (same as Arduino IDE upload command)
function buildFlashList() {
  const fw = state.fw;
  if (fw.info.merged) return [{ name: fw.name, address: 0, data: fw.data }];
  if (!state.support) throw new Error("Board support files (bootloader/partitions) are not loaded.");
  return [...state.support, { name: fw.name, address: parseHex(state.board.appAddress), data: fw.data }];
}

function showFw() {
  const fw = state.fw;
  if (!fw) return;
  if (fw.info.error) {
    fwInfo(`✖ ${esc(fw.name)}: ${esc(fw.info.error)}`, "err");
    return;
  }
  const kind = fw.info.merged ? "merged – flashed as a single file @ 0x0" : `app – flashed with bootloader, partitions, boot_app0`;
  fwInfo(`✔ ${esc(fw.name)} · ${fmtSize(fw.data.length)}<br>${kind}`, "ok");
}

async function pickLocalFile(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  state.fw = { name: file.name, data, info: analyzeFw(data) };
  $("btnPickFile").textContent = "📂 " + file.name;
  showFw();
  log(`+ ${file.name} (${fmtSize(data.length)})`, "cmd");
}


/* ================= Serial Monitor ================= */
const monEl = $("monitor");
const monitor = { open: false, port: null, reader: null, loop: null, decoder: null, atLineStart: true, pending: "", timer: 0, chars: 0 };
// Keep the monitor light: the page must always read the port quickly, otherwise the
// ESP32 USB CDC blocks Serial.print() on the board (host backpressure) and the board lags.
const MON_MAX_CHARS = 200000; // text kept on screen (~2500 lines)
const MON_FLUSH_MS = 50; // redraw at most 20 times per second

function monFlush() {
  clearTimeout(monitor.timer);
  monitor.timer = 0;
  if (!monitor.pending) return;
  let text = monitor.pending;
  monitor.pending = "";
  if (text.length > MON_MAX_CHARS) text = text.slice(-MON_MAX_CHARS);
  monEl.append(document.createTextNode(text));
  monitor.chars += text.length;
  // drop the oldest output once over the limit
  while (monitor.chars > MON_MAX_CHARS && monEl.firstChild) {
    monitor.chars -= monEl.firstChild.textContent.length;
    monEl.removeChild(monEl.firstChild);
  }
  scrollTerm(monEl);
}
function monSchedule() {
  // never let unrendered text grow without bound (e.g. while the tab is in the background)
  if (monitor.pending.length > MON_MAX_CHARS * 2) monitor.pending = monitor.pending.slice(-MON_MAX_CHARS);
  if (!monitor.timer) monitor.timer = setTimeout(monFlush, MON_FLUSH_MS);
}
function monText(t) {
  t = t.replace(/\r(?!\n)/g, "\n").replace(/\r/g, "");
  if ($("timestamps").checked) {
    let out = "";
    for (const ch of t) {
      if (monitor.atLineStart) {
        out += `[${tsNow()}] `;
        monitor.atLineStart = false;
      }
      out += ch;
      if (ch === "\n") monitor.atLineStart = true;
    }
    t = out;
  }
  monitor.pending += t;
  monSchedule();
}
function monSys(msg, cls = "l-cmd") {
  monFlush();
  const d = document.createElement("div");
  d.className = cls;
  d.textContent = msg;
  monEl.append(d);
  monitor.chars += msg.length;
  monitor.atLineStart = true;
  scrollTerm(monEl);
}
function monUi() {
  $("btnMonConnect").textContent = monitor.open ? "Disconnect" : "Connect";
  $("btnMonConnect").classList.toggle("danger", monitor.open);
  $("btnMonConnect").classList.toggle("primary", !monitor.open);
  $("monDot").classList.toggle("on", monitor.open);
  $("monInput").disabled = !monitor.open;
  $("btnMonSend").disabled = !monitor.open;
}

async function monStart() {
  if (monitor.open || !requirePort()) return;
  const port = state.port;
  const baud = parseInt($("monBaud").value);
  try {
    await port.open({ baudRate: baud, bufferSize: 65536 });
    await port.setSignals({ dataTerminalReady: false, requestToSend: false }).catch(() => {});
  } catch (e) {
    monSys(`✖ Could not open port: ${e.message}`, "l-err");
    return;
  }
  monitor.open = true;
  monitor.port = port;
  monitor.decoder = new TextDecoder();
  monSys(`— Connected @ ${baud} baud —`);
  monUi();
  monitor.loop = (async () => {
    while (monitor.open && port.readable) {
      monitor.reader = port.readable.getReader();
      try {
        while (true) {
          const { value, done } = await monitor.reader.read();
          if (done) break;
          if (value) monText(monitor.decoder.decode(value, { stream: true }));
        }
      } catch (e) {
        if (monitor.open) monSys("⚠ " + e.message, "l-warn");
      } finally {
        try {
          monitor.reader.releaseLock();
        } catch (_) {}
      }
    }
    if (monitor.open) {
      monitor.open = false;
      try {
        await port.close();
      } catch (_) {}
      monSys("— Connection lost —", "l-warn");
      monUi();
    }
  })();
}

async function monStop() {
  if (!monitor.open) return;
  monitor.open = false;
  try {
    await monitor.reader.cancel();
  } catch (_) {}
  try {
    await monitor.loop;
  } catch (_) {}
  try {
    await monitor.port.close();
  } catch (_) {}
  monSys("— Disconnected —");
  monUi();
}

async function monSend(text) {
  const eol = $("monEol").value.replace("\\r", "\r").replace("\\n", "\n");
  const w = monitor.port.writable.getWriter();
  try {
    await w.write(new TextEncoder().encode(text + eol));
  } finally {
    w.releaseLock();
  }
  monFlush();
  const d = document.createElement("div");
  d.className = "tx";
  d.textContent = "→ " + text;
  monitor.chars += d.textContent.length;
  monEl.append(d);
  monitor.atLineStart = true;
  scrollTerm(monEl);
}

async function monReset() {
  if (!monitor.open) {
    monSys("Connect before resetting.", "l-warn");
    return;
  }
  await monitor.port.setSignals({ dataTerminalReady: false, requestToSend: true });
  await new Promise((r) => setTimeout(r, 120));
  await monitor.port.setSignals({ dataTerminalReady: false, requestToSend: false });
  monSys("— Reset —");
}

/* ================= Upload / Erase / Chip Info ================= */
async function withBusy(title, fn) {
  if (state.busy || !requirePort()) return false;
  if (monitor.open) await monStop();
  setBusy(true);
  state.abort = { aborted: false };
  showTab("output");
  log("");
  log(`══════ ${title} – ${state.board.name} ══════`, "cmd");
  setProgress(0, title + "…");
  const t0 = performance.now();
  let ok = false;
  try {
    await fn();
    ok = true;
    setProgress(1, `✔ ${title} done (${((performance.now() - t0) / 1000).toFixed(1)} s)`, "done");
  } catch (e) {
    const msg = state.abort.aborted ? "Cancelled" : e.message || String(e);
    log("✖ " + msg, "err");
    if (/Failed to open|already open|Access denied|NetworkError/i.test(msg)) log("  → The port is in use by another program (Arduino IDE, Serial Monitor…). Close it and try again.", "warn");
    setProgress(parseFloat($("progressBar").style.width) / 100 || 0, "✖ " + msg, "err");
  } finally {
    state.espSession = null;
    setBusy(false);
  }
  if (ok && title === "Upload" && $("reopenMonitor").checked) {
    await new Promise((r) => setTimeout(r, 600));
    showTab("monitor");
    await monStart();
  }
  return ok;
}

async function espRun(fn) {
  const sess = new EspSession({ port: state.port, baud: state.uploadSpeed, log, write });
  state.espSession = sess;
  try {
    await sess.connect();
    if (state.abort.aborted) throw new Error("Cancelled");
    const want = (state.board.chip || "").toUpperCase();
    const got = (sess.chipName || "").toUpperCase();
    if (want && got && want !== got) throw new Error(`Detected chip is ${sess.chipName}, not ${state.board.chip} of the selected board.`);
    await fn(sess);
  } finally {
    await sess.disconnect();
  }
}

async function doUpload() {
  if (!state.board) {
    log("✖ No board selected.", "err");
    return;
  }
  if (!state.fw) {
    log("✖ No .bin file selected – click 'Choose .bin file'.", "err");
    return;
  }
  if (state.fw.info.error) {
    log("✖ " + state.fw.info.error, "err");
    return;
  }
  let files;
  try {
    files = buildFlashList();
  } catch (e) {
    log("✖ " + e.message, "err");
    return;
  }
  const up = state.board.upload;
  await withBusy("Upload", () =>
    espRun(async (sess) => {
      log(`Upload Speed ${state.uploadSpeed} · flash mode/freq/size: ${up.flashMode}/${up.flashFreq}/${up.flashSize}${state.eraseAll ? " · erase all flash first" : ""}`);
      files.forEach((f) => log(`  • ${fmtAddr(f.address).padEnd(8)} ${f.name} (${fmtSize(f.data.length)})`));
      await sess.writeFlash({
        files,
        flashMode: up.flashMode,
        flashFreq: up.flashFreq,
        flashSize: up.flashSize,
        eraseAll: state.eraseAll,
        compress: true,
        verify: true,
        onProgress: (f, idx) => setProgress(f, `Writing ${files[idx].name}…`),
      });
      log("✔ Firmware uploaded successfully", "ok");
      await sess.after(up.after || "hard_reset");
    })
  );
}

async function doErase() {
  if (!confirm("Erase the ENTIRE flash of the chip? (program, data, saved settings…)")) return;
  await withBusy("Erase Flash", () =>
    espRun(async (sess) => {
      log("Erasing flash (10–60 seconds)…");
      const t = setInterval(() => write("."), 1000);
      try {
        await sess.eraseFlash();
      } finally {
        clearInterval(t);
      }
      log("✔ Flash erased", "ok");
      await sess.after("hard_reset");
    })
  );
}

async function doChipInfo() {
  await withBusy("Chip Info", () =>
    espRun(async (sess) => {
      await sess.flashId();
      await sess.after("hard_reset");
    })
  );
}

async function doCancel() {
  if (!state.abort) return;
  state.abort.aborted = true;
  log("■ Cancelling…", "warn");
  if (state.espSession) await state.espSession.disconnect();
}

/* ================= Tabs ================= */
function showTab(name) {
  document.querySelectorAll("#console .tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll("#console .tab-pane").forEach((p) => p.classList.toggle("active", p.id === "pane-" + name));
  if (name === "monitor") scrollTerm(monEl);
}

/* ================= Events ================= */
function bind() {
  $("board").addEventListener("change", (e) => selectBoard(e.target.value));
  $("btnPickFile").onclick = () => $("fileInput").click();
  $("fileInput").addEventListener("change", async (e) => {
    if (e.target.files[0]) await pickLocalFile(e.target.files[0]);
    e.target.value = "";
  });

  $("port").addEventListener("change", (e) => {
    state.port = state.ports[parseInt(e.target.value)] || null;
    saved.portIndex = parseInt(e.target.value);
    saveState();
  });
  $("btnAddPort").onclick = addPort;

  $("reopenMonitor").checked = saved.reopenMonitor ?? true;
  $("reopenMonitor").addEventListener("change", (e) => {
    saved.reopenMonitor = e.target.checked;
    saveState();
  });

  $("btnUpload").onclick = doUpload;
  $("btnErase").onclick = doErase;
  $("btnChipInfo").onclick = doChipInfo;
  $("btnCancel").onclick = doCancel;

  document.querySelectorAll("#console .tab").forEach((t) => (t.onclick = () => showTab(t.dataset.tab)));
  $("btnClear").onclick = () => {
    if (document.querySelector("#console .tab.active").dataset.tab === "output") outEl.innerHTML = "";
    else {
      monEl.innerHTML = "";
      monitor.pending = "";
      monitor.chars = 0;
    }
  };
  $("btnMonConnect").onclick = () => (monitor.open ? monStop() : monStart());
  $("btnMonReset").onclick = monReset;
  $("monBaud").value = saved.monBaud || "115200";
  $("monBaud").addEventListener("change", async (e) => {
    saved.monBaud = e.target.value;
    saveState();
    if (monitor.open) {
      await monStop();
      await monStart();
    }
  });
  $("monForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!monitor.open) return;
    try {
      await monSend($("monInput").value);
      $("monInput").value = "";
    } catch (err) {
      monSys("✖ Send failed: " + err.message, "l-err");
    }
  });

  if (hasSerial) {
    navigator.serial.addEventListener("connect", async (e) => {
      await refreshPorts(state.port ? undefined : e.target);
      log(`🔌 Plugged in: ${portLabel(e.target, state.ports.indexOf(e.target))}`, "cmd");
    });
    navigator.serial.addEventListener("disconnect", async (e) => {
      log(`⏏ Unplugged: ${portLabel(e.target, state.ports.indexOf(e.target))}`, "warn");
      if (state.port === e.target && !state.busy) state.port = null;
      await refreshPorts();
    });
  }
}

async function preloadEngine() {
  const badge = $("engineBadge");
  try {
    const eng = await loadEngine(log);
    badge.textContent = `esptool-js v${eng.version}`;
    badge.title = "ESP flashing engine – source: " + eng.source;
    badge.classList.add("ok");
  } catch (e) {
    badge.textContent = "esptool-js: error";
    log("✖ Could not load esptool-js: " + e.message, "err");
  }
}

async function init() {
  bind();
  monUi();
  if (!hasSerial) {
    $("unsupported").classList.remove("hidden");
    log("✖ This browser does not support Web Serial. Use Chrome / Edge on a desktop computer.", "err");
  }
  log("Steps: select Board → click ＋ to select COM port → choose .bin file → Upload", "cmd");
  try {
    await loadBoards();
  } catch (e) {
    log("✖ Could not read boards.json: " + e.message, "err");
  }
  await refreshPorts();
  setBusy(false);
  preloadEngine();
}

init();
