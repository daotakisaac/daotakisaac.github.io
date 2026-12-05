// Flash ESP32 / ESP8266 with esptool-js (loaded from CDN, bundled copy as fallback)
import { md5 } from "./md5.js";

export const BUNDLED_VERSION = "0.7.1";
const BUNDLED_URL = new URL("./vendor/esptool-js.bundle.js", import.meta.url).href;
const ENGINE_KEY = "wf.engineVersion";

let cached = null; // { spec, version, mod, source }

export function getEngineSpec() {
  return localStorage.getItem(ENGINE_KEY) || "latest";
}
export function setEngineSpec(spec) {
  localStorage.setItem(ENGINE_KEY, spec);
  cached = null;
}

function semverGte(a, b) {
  const pa = a.split(/[.-]/).map((x) => parseInt(x) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return true;
}

/** List esptool-js versions on npm (via jsDelivr) */
export async function listEngineVersions() {
  const r = await fetch("https://data.jsdelivr.com/v1/packages/npm/esptool-js", { cache: "no-store" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  const versions = (j.versions || []).map((v) => (typeof v === "string" ? v : v.version)).filter((v) => semverGte(v, "0.4.0") && !/-/.test(v));
  return { latest: j.tags && j.tags.latest, versions };
}

async function resolveVersion(spec) {
  if (/^\d+\.\d+\.\d+/.test(spec)) return spec;
  const r = await fetch(`https://data.jsdelivr.com/v1/packages/npm/esptool-js/resolved?specifier=${encodeURIComponent(spec)}`, { cache: "no-store" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  if (!j.version) throw new Error("Could not resolve version");
  return j.version;
}

/** Load the esptool-js engine. Returns { version, mod, source } */
export async function loadEngine(log = () => {}) {
  const spec = getEngineSpec();
  if (cached && cached.spec === spec) return cached;
  if (spec === "bundled") {
    const mod = await import(BUNDLED_URL);
    cached = { spec, version: BUNDLED_VERSION, mod, source: "bundled" };
    return cached;
  }
  try {
    const version = await resolveVersion(spec);
    const mod = await import(`https://cdn.jsdelivr.net/npm/esptool-js@${version}/bundle.js`);
    cached = { spec, version, mod, source: "jsDelivr CDN" };
  } catch (e) {
    log(`⚠ Could not load esptool-js "${spec}" from CDN (${e.message}). Using bundled version ${BUNDLED_VERSION}.`, "warn");
    const mod = await import(BUNDLED_URL);
    cached = { spec, version: BUNDLED_VERSION, mod, source: "bundled (fallback)" };
  }
  return cached;
}

const u8ToBstr = (u8) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return s;
};
const bstrToU8 = (s) => {
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
};

/**
 * Session for talking to an ESP chip.
 * opts: { port, baud, log, write, debug }
 */
export class EspSession {
  constructor(opts) {
    this.opts = opts;
    this.transport = null;
    this.loader = null;
    this.engine = null;
  }

  async connect() {
    const { port, baud, log, write } = this.opts;
    this.engine = await loadEngine(log);
    const { ESPLoader, Transport } = this.engine.mod;
    log(`esptool-js v${this.engine.version} (${this.engine.source})`, "cmd");
    this.transport = new Transport(port, false);
    const terminal = {
      clean() {},
      writeLine: (d) => log(String(d)),
      write: (d) => write(String(d)),
    };
    this.loader = new ESPLoader({
      transport: this.transport,
      baudrate: baud,
      romBaudrate: 115200,
      terminal,
      debugLogging: !!this.opts.debug,
    });
    log("Connecting to chip (auto boot mode via DTR/RTS)...");
    log("If it fails to connect: hold the BOOT/FLASH (GPIO0) button on the board and click Upload again.", "info");
    const desc = await this.loader.main();
    this.chipName = this.loader.chip && this.loader.chip.CHIP_NAME;
    return desc;
  }

  get useU8() {
    return semverGte(this.engine.version, "0.6.0");
  }

  async writeFlash({ files, flashMode, flashFreq, flashSize, eraseAll, compress, verify, onProgress }) {
    const u8 = this.useU8;
    if (flashSize === "detect" && !semverGte(this.engine.version, "0.6.0")) flashSize = "keep";
    const fileArray = files.map((f) => ({ data: u8 ? f.data : u8ToBstr(f.data), address: f.address }));
    const sizes = files.map((f) => f.data.length);
    const totalAll = sizes.reduce((a, b) => a + b, 0);
    await this.loader.writeFlash({
      fileArray,
      flashMode,
      flashFreq,
      flashSize,
      eraseAll,
      compress,
      reportProgress: (idx, written, total) => {
        const before = sizes.slice(0, idx).reduce((a, b) => a + b, 0);
        const scaled = total ? (written / total) * sizes[idx] : 0;
        onProgress && onProgress((before + scaled) / totalAll, idx);
      },
      calculateMD5Hash: verify ? (img) => md5(typeof img === "string" ? bstrToU8(img) : img) : undefined,
    });
  }

  async eraseFlash() {
    await this.loader.eraseFlash();
  }

  async flashId() {
    try {
      await this.loader.flashId();
    } catch (_) {}
  }

  async after(mode = "hard_reset") {
    try {
      await this.loader.after(mode);
    } catch (e) {
      this.opts.log("⚠ Reset after upload failed: " + e.message, "warn");
    }
  }

  async disconnect() {
    try {
      if (this.transport) await this.transport.disconnect();
    } catch (_) {}
    // make sure the port is closed
    try {
      if (this.opts.port.readable || this.opts.port.writable) await this.opts.port.close();
    } catch (_) {}
  }
}
