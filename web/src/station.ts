import "./style.css";
import { ensureSignedIn, isConfigured, loadSettings, settings } from "./firebase";
import { classify, downloadOnDeviceModel, impactReport, onDeviceStatus, type ClassifyResult } from "./ai";
import { Station, bytesToBase64 } from "./serial";
import { captureJpeg, fileToJpeg, speak, startCamera } from "./camera";
import { computeStats, saveScan, watchScans } from "./store";
import { CHIMES } from "./rules";
import { renderStats } from "./ui";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const frame = $<HTMLImageElement>("frame");
const video = $<HTMLVideoElement>("video");
const scanBtn = $<HTMLButtonElement>("btn-scan");
const station = new Station();
let mode: "none" | "esp" | "cam" = "none";
let busy = false;
let lastScans: ReturnType<typeof computeStats> | null = null;
let scansForReport: unknown[] = [];

function chip(id: string, text: string, state: "ok" | "warn" | "off") {
  const el = $(id);
  el.textContent = text;
  el.dataset.state = state;
}

let downloading = false;
async function refreshStatus() {
  const nano = await onDeviceStatus();
  if (!downloading) {
    const label = nano === "downloadable" ? "Nano: downloadable — click to download" : `Nano: ${nano}`;
    chip("chip-nano", label, nano === "available" ? "ok" : nano === "unavailable" ? "off" : "warn");
  }
  chip("chip-net", navigator.onLine ? "Cloud: online" : "Cloud: offline", navigator.onLine ? "ok" : "off");
}
$("chip-nano").onclick = async () => {
  if (downloading || (await onDeviceStatus()) !== "downloadable") return;
  downloading = true;
  chip("chip-nano", "Nano: downloading 0%", "warn");
  try {
    await downloadOnDeviceModel((pct) => chip("chip-nano", `Nano: downloading ${pct}%`, "warn"));
  } catch (e: any) {
    console.warn(e);
    alert("Nano download failed: " + (e?.message ?? e));
  } finally {
    downloading = false;
    refreshStatus();
  }
};
addEventListener("online", refreshStatus);
addEventListener("offline", refreshStatus);

function showImage(b64: string) {
  frame.src = "data:image/jpeg;base64," + b64;
  frame.hidden = false;
  video.hidden = mode !== "cam";
  if (mode === "cam") frame.hidden = true;
  $("placeholder").hidden = true;
}

function showResult(r: ClassifyResult) {
  const bin = settings.rules.bins[r.verdict.category] ?? settings.rules.bins.unknown;
  const card = $("result");
  card.classList.remove("idle");
  card.style.setProperty("--bin", bin.color);
  $("r-bin").textContent = bin.name;
  $("r-item").textContent = `${r.verdict.item}${r.verdict.material ? " · " + r.verdict.material : ""}`;
  $("r-tip").textContent = r.verdict.spoken_tip;
  $("r-prep").textContent = [r.verdict.prep, bin.note].filter(Boolean).join(" · ");
  const first = r.trace[0];
  const total = r.trace.reduce((s, t) => s + t.ms, 0);
  $("r-source").textContent = r.escalated
    ? `☁ Escalated to cloud · ${total} ms`
    : first.source === "ON_DEVICE" ? `⚡ On-device · ${total} ms` : `☁ Cloud fallback · ${total} ms`;
  $("r-source").dataset.src = r.escalated ? "esc" : first.source;
  $("r-conf").textContent = `confidence ${(r.verdict.confidence * 100).toFixed(0)}%`;
  $("trace").innerHTML = r.trace
    .map((t) => `<li data-src="${t.source}"><b>${t.tier}</b> · ${t.model} · ${t.ms} ms<br><span>${t.reason}</span></li>`)
    .join("");
}

async function runScan(b64: string, device: string) {
  if (busy) return;
  busy = true;
  scanBtn.disabled = true;
  $("result").classList.add("thinking");
  $("r-bin").textContent = "Looking…";
  try {
    showImage(b64);
    const r = await classify(b64);
    showResult(r);
    speak(r.verdict.spoken_tip || settings.rules.bins[r.verdict.category]?.name);
    if (station.connected) {
      const bin = settings.rules.bins[r.verdict.category] ?? settings.rules.bins.unknown;
      const [title, sub = ""] = bin.name.split(" · ");
      station.send({
        cmd: "result",
        cat: r.verdict.category,
        tones: CHIMES[r.verdict.category],
        title,
        sub,
        item: r.verdict.item.slice(0, 60),
        color: bin.color,
        src: r.escalated ? "escalated to cloud" : r.trace[0].source === "ON_DEVICE" ? "on-device" : "cloud",
      });
    }
    if (isConfigured) saveScan(r, device);
  } catch (e: any) {
    console.error(e);
    $("r-bin").textContent = "Scan failed";
    $("r-tip").textContent = e?.message ?? String(e);
  } finally {
    busy = false;
    scanBtn.disabled = mode === "none";
    $("result").classList.remove("thinking");
  }
}

// ---------- ESP32 station ----------
station.on((e) => {
  if (e.evt === "hello") {
    const cam = e.cam ? `camera ${e.sensor ?? "ok"}` : "no camera";
    chip("chip-esp", `ESP32: ${e.board ?? "connected"} · ${cam}`, e.cam ? "ok" : "warn");
  }
  else if (e.evt === "button") $("r-bin").textContent = "Capturing…"; // firmware sends the JPEG itself
  else if (e.evt === "jpeg") runScan(bytesToBase64(e.jpeg), "esp32-station");
  else if (e.evt === "log") console.debug("[esp32]", e.msg);
});

$("btn-esp").onclick = async () => {
  if (!Station.supported()) { alert("Web Serial needs desktop Chrome."); return; }
  try {
    await station.connect();
    mode = "esp";
    scanBtn.disabled = false;
    chip("chip-esp", "ESP32: connected", "ok");
  } catch (e) { console.warn(e); }
};

$("btn-cam").onclick = async () => {
  try {
    await startCamera(video, "user");
    mode = "cam";
    video.hidden = false; frame.hidden = true; $("placeholder").hidden = true;
    scanBtn.disabled = false;
  } catch (e: any) { alert("Camera error: " + e.message); }
};

$<HTMLInputElement>("file").onchange = async (ev) => {
  const f = (ev.target as HTMLInputElement).files?.[0];
  if (f) runScan(await fileToJpeg(f), "upload");
};

scanBtn.onclick = () => {
  if (mode === "esp") station.send({ cmd: "snap" });
  else if (mode === "cam") runScan(captureJpeg(video), "webcam");
};

// ---------- Impact report (cloud-preferred) ----------
$("btn-report").onclick = async () => {
  const btn = $<HTMLButtonElement>("btn-report");
  btn.disabled = true;
  $("report").textContent = "Writing report…";
  try {
    const r = await impactReport(JSON.stringify({ stats: lastScans, recent: scansForReport.slice(0, 60) }));
    $("report").textContent = r.text;
    $("report-src").textContent = r.source === "ON_DEVICE" ? "⚡ written on-device (offline)" : "☁ written in cloud";
  } catch (e: any) {
    $("report").textContent = "Report failed: " + (e?.message ?? e);
  } finally { btn.disabled = false; }
};

// ---------- boot ----------
(async () => {
  refreshStatus();
  if (!isConfigured) {
    chip("chip-fb", "Firebase: not configured (.env.local)", "off");
    return;
  }
  try {
    await ensureSignedIn();
    await loadSettings();
    chip("chip-fb", `Firebase: ${settings.city}`, "ok");
    watchScans(200, (scans) => {
      lastScans = computeStats(scans);
      scansForReport = scans.map((s) => ({ item: s.item, category: s.category, src: s.source, esc: s.escalated }));
      renderStats($("stats"), lastScans);
    });
  } catch (e: any) {
    console.error(e);
    chip("chip-fb", "Firebase: error — see console", "off");
  }
})();
