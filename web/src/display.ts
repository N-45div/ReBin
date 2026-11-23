// Display view — runs on the revived Galaxy J7 Prime next to the bins.
// Shows the latest scan from the station in real time (Firestore), and can also
// scan with the phone's own camera: same hybrid code path, but this phone has no
// Gemini Nano, so Firebase AI Logic falls back to the cloud automatically.
import "./style.css";
import { ensureSignedIn, isConfigured, loadSettings, settings } from "./firebase";
import { classify, onDeviceStatus } from "./ai";
import { captureJpeg, speak, startCamera } from "./camera";
import { computeStats, saveScan, watchScans, type ScanEvent } from "./store";
import { renderStats } from "./ui";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $<HTMLVideoElement>("video");
let stopCam: (() => void) | null = null;
let lastKey = "";

function show(s: Pick<ScanEvent, "item" | "material" | "category" | "source" | "escalated">, tip = "") {
  const bin = settings.rules.bins[s.category] ?? settings.rules.bins.unknown;
  const card = $("latest");
  card.classList.remove("idle");
  card.style.setProperty("--bin", bin.color);
  $("d-bin").textContent = bin.name;
  $("d-item").textContent = s.item + (s.material ? " · " + s.material : "");
  $("d-tip").textContent = tip || bin.note || "";
  $("d-source").textContent = s.escalated ? "☁ escalated to cloud" : s.source === "ON_DEVICE" ? "⚡ on-device" : "☁ cloud";
  $("d-source").dataset.src = s.escalated ? "esc" : s.source;
}

$("btn-scan").onclick = async () => {
  const btn = $<HTMLButtonElement>("btn-scan");
  try {
    if (!stopCam) {
      stopCam = await startCamera(video, "environment");
      video.hidden = false;
      btn.textContent = "Capture";
      return;
    }
    btn.disabled = true;
    $("d-bin").textContent = "Looking…";
    const r = await classify(captureJpeg(video));
    show({ ...r.verdict, source: r.trace[0].source === "ON_DEVICE" ? "ON_DEVICE" : "IN_CLOUD", escalated: r.escalated },
      r.verdict.spoken_tip);
    speak(r.verdict.spoken_tip);
    saveScan(r, "j7-display");
  } catch (e: any) {
    $("d-bin").textContent = "Scan failed";
    $("d-tip").textContent = e?.message ?? String(e);
  } finally {
    btn.disabled = false;
  }
};

(async () => {
  const nano = await onDeviceStatus();
  $("chip-mode").textContent = nano === "available" ? "⚡ Nano on this device" : "☁ cloud mode (no Nano here)";
  if (!isConfigured) { $("d-bin").textContent = "Firebase not configured"; return; }
  await ensureSignedIn();
  await loadSettings();
  watchScans(200, (scans) => {
    renderStats($("stats"), computeStats(scans));
    const s = scans[0];
    if (!s) return;
    const key = `${s.item}|${s.createdAt?.toMillis?.() ?? ""}`;
    if (key !== lastKey) { lastKey = key; show(s); }
  });
})();
