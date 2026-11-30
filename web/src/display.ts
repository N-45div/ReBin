// Manager dashboard: what went into which bin today, live, plus a report written in the cloud.
// Open it on any phone. A phone has no Gemini Nano, so "Scan with this phone" runs through the same
// hybrid code path and Firebase AI Logic falls back to the cloud automatically.
import "./style.css";
import { ensureSignedIn, isConfigured, loadSettings, settings } from "./firebase";
import { classify, onDeviceStatus, wasteReport } from "./ai";
import { captureJpeg, speak, startCamera } from "./camera";
import { STATION_ID, computeStats, saveScan, watchScans, type ScanEvent } from "./store";
import { esc, miniMarkdown, renderStats, sourceLabel } from "./ui";
import type { Stream } from "./rules";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $<HTMLVideoElement>("video");
let stopCam: (() => void) | null = null;
let all: ScanEvent[] = [];

function renderRecent(scans: ScanEvent[]) {
  const bins = settings.rules.bins;
  const today = new Date().toDateString();
  const rows = scans.slice(0, 8).map((s) => {
    const bin = bins[s.stream] ?? bins.unknown;
    const d = s.createdAt?.toDate();
    const time = d?.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const t = !d ? "now" : d.toDateString() === today ? time : `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
    const where = s.contaminated ? ` · in the ${esc(bins[s.bin as Stream]?.short ?? s.bin)} bin ✗` : "";
    return `<li class="${s.contaminated ? "bad" : ""}">
      <span class="dot" style="background:${bin.color}"></span>
      <span class="r-item">${esc(s.item)}</span>
      <span class="r-meta">${esc(bin.short)}${where} · ${sourceLabel(s)} · ${t}</span></li>`;
  });
  $("recent").innerHTML = rows.join("") || '<p class="hint">Nothing yet. Drop something in a ReBin bin.</p>';
}

$("btn-report").onclick = async () => {
  const btn = $<HTMLButtonElement>("btn-report");
  btn.disabled = true;
  $("report").textContent = "Writing the report…";
  try {
    const week = new Date(Date.now() - 7 * 864e5);
    const s = computeStats(all, week);
    const summary = {
      period: "last 7 days",
      items: s.total,
      kg_by_stream: s.kgByStream,
      items_by_stream: s.countByStream,
      kg_total: s.totalKg,
      items_in_wrong_bin: s.contaminated,
      wrong_bin_pct: s.contaminationPct,
      top_mistakes: s.topMistakes,
      top_items: s.topItems,
      decided_on_device_pct: s.onDevicePct,
      escalated_to_cloud_pct: s.escalatedPct,
    };
    const r = await wasteReport(JSON.stringify(summary));
    $("report").innerHTML = miniMarkdown(r.text);
    $("report-src").textContent = r.source === "ON_DEVICE" ? "⚡ written on-device (offline)" : "☁ written in the cloud";
  } catch (e: any) {
    $("report").textContent = "Report failed: " + (e?.message ?? e);
  } finally {
    btn.disabled = false;
  }
};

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
    const v = r.verdict;
    const bin = settings.rules.bins[v.stream] ?? settings.rules.bins.unknown;
    const card = $("latest");
    card.classList.remove("idle");
    card.style.setProperty("--bin", bin.color);
    $("d-bin").textContent = bin.name;
    $("d-item").textContent = [v.item, v.material].filter(Boolean).join(" · ");
    $("d-tip").textContent = v.tip || bin.note;
    const src = { source: r.trace[0].source === "ON_DEVICE" ? "ON_DEVICE" : "IN_CLOUD", escalated: r.escalated } as const;
    $("d-source").textContent = sourceLabel(src);
    $("d-source").dataset.src = r.escalated ? "esc" : src.source;
    speak(v.tip);
    if (v.stream !== "unknown") saveScan(r, "phone", "none");
  } catch (e: any) {
    $("d-bin").textContent = "Scan failed";
    $("d-tip").textContent = e?.message ?? String(e);
  } finally {
    btn.disabled = false;
  }
};

(async () => {
  document.querySelector(".brand small")!.textContent = `dashboard · ${STATION_ID}`;
  const nano = await onDeviceStatus();
  const onDevice = nano === "available";
  $("chip-mode").textContent = onDevice ? "⚡ Nano on this device" : "☁ cloud mode";
  $("mode-note").textContent = onDevice
    ? "This device runs Gemini Nano, so scans stay on it."
    : "This device has no on-device model, so its scans run in the cloud through the same Firebase SDK.";
  if (!isConfigured) { $("d-bin").textContent = "Firebase not configured"; return; }
  await ensureSignedIn();
  await loadSettings();
  watchScans(500, (scans) => {
    all = scans;
    $<HTMLButtonElement>("btn-report").disabled = false; // the report needs the data first
    renderStats($("stats"), computeStats(scans));
    renderRecent(scans);
  });
})();
