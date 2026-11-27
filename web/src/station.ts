// Bin station: watches one bin through the ReBin camera (or a webcam), notices each item that lands in
// it, asks Gemini which stream it belongs to (on-device first), and warns when it's the wrong bin.
import "./style.css";
import { ensureSignedIn, isConfigured, loadSettings, settings } from "./firebase";
import { classify, downloadOnDeviceModel, onDeviceStatus, warmUpOnDevice, type ClassifyResult } from "./ai";
import { Station, bytesToBase64, type FrameReason } from "./serial";
import { captureJpeg, fileToJpeg, speak, startCamera } from "./camera";
import { STATION_ID, computeStats, saveScan, watchScans, type Stats } from "./store";
import { TONES, isContamination, type Mount } from "./rules";
import { DropDetector, cropJpeg, grayFrom, padBox, type Box } from "./motion";
import { renderStats, sourceLabel } from "./ui";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const frame = $<HTMLImageElement>("frame");
const video = $<HTMLVideoElement>("video");
const scanBtn = $<HTMLButtonElement>("btn-scan");
const autoBox = $<HTMLInputElement>("auto");
const speakAll = $<HTMLInputElement>("speak-all");
const station = new Station();
const detector = new DropDetector();
// Console hook for setup, e.g. rebin.send({ cmd: "tfttab", tab: 1 }) for another screen variant.
Object.assign(window, { rebin: { send: (o: object) => station.send(o) } });
let mode: "none" | "esp" | "cam" = "none";
let busy = false;
let today: Stats | null = null;
let idleTimer = 0;
let showingResult = false;

// ---------- Which bin this station watches ----------
const MOUNTS: Mount[] = ["wet", "dry", "sanitary", "special_care", "none"];
const asMount = (v: string | null): Mount | null => (MOUNTS.includes(v as Mount) ? (v as Mount) : null);
function stored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
let mount: Mount = asMount(new URLSearchParams(location.search).get("bin")) ?? asMount(stored("rebin.mount")) ?? "wet";
const mountSel = $<HTMLSelectElement>("mount");
mountSel.value = mount;
mountSel.onchange = () => {
  mount = mountSel.value as Mount;
  try { localStorage.setItem("rebin.mount", mount); } catch { /* private window */ }
  showIdle();
};

// ---------- Status chips ----------
function chip(id: string, text: string, state: "ok" | "warn" | "off") {
  const el = $(id);
  el.textContent = text;
  el.dataset.state = state;
}

let downloading = false;
async function refreshStatus() {
  const nano = await onDeviceStatus();
  if (!downloading) {
    const label = nano === "downloadable" ? "Nano: downloadable, click to download" : `Nano: ${nano}`;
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

// ---------- The station's own screen and speaker ----------
type Show = { bg: string; title: string; big: string; sub: string; foot: string; tones?: number[] };
function sendShow(s: Show) {
  if (station.connected) station.send({ cmd: "show", ...s });
}

function showIdle() {
  showingResult = false;
  const bins = settings.rules.bins;
  sendShow({
    bg: "#10151a",
    title: mount === "none" ? "REBIN" : `${bins[mount].short} BIN`,
    big: `${today?.totalKg ?? 0} kg`,
    sub: `today, ${today?.contaminationPct ?? 0}% wrong bin`,
    foot: "drop it in",
  });
}

// ---------- What the camera sees ----------
function showStill(b64: string) {
  frame.src = "data:image/jpeg;base64," + b64;
  frame.hidden = false;
  video.hidden = true;
  $("placeholder").hidden = true;
}

let boxTimer = 0;
function showBox(b: Box) {
  const el = $("boxmark");
  Object.assign(el.style, { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
  el.hidden = false;
  clearTimeout(boxTimer);
  boxTimer = setTimeout(() => (el.hidden = true), 4000);
}

// What the drop detector sees, live: helps aim the camera and light the bin.
function showDetector() {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  $("detector").textContent = !autoBox.checked
    ? "Automatic detection is off: press Scan now"
    : `👁 ${detector.state} · movement ${pct(detector.motionShare)} · new in the bin ${pct(detector.changeShare)}`;
}

// ---------- Classify and react ----------
// A floppy bag, or a hand adjusting an item, settles several times: the same spot and the same stream
// within 20 s is the same item, so it isn't counted or announced again.
let lastCounted: { box: Box; stream: string; at: number } | null = null;
function overlap(a: Box, b: Box) {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = w * h;
  return inter / (a.w * a.h + b.w * b.h - inter);
}
function sameItemAgain(box: Box | undefined, stream: string): boolean {
  const now = performance.now();
  const again = !!box && !!lastCounted && now - lastCounted.at < 20_000 && lastCounted.stream === stream &&
    overlap(box, lastCounted.box) > 0.5;
  if (box) lastCounted = { box, stream, at: now };
  return again;
}

function showResult(r: ClassifyResult, quiet = false) {
  const v = r.verdict;
  const bin = settings.rules.bins[v.stream] ?? settings.rules.bins.unknown;
  const wrong = isContamination(v, mount);
  const right = mount !== "none" && v.stream === mount;
  const card = $("result");
  card.classList.remove("idle");
  card.style.setProperty("--bin", wrong ? "#b91c1c" : bin.color);
  $("r-verdict").textContent =
    mount === "none" ? "" : wrong ? "✗ Wrong bin" : right ? "✓ Right bin" : "? Not sure";
  $("r-bin").textContent = bin.name;
  $("r-item").textContent = [v.item, v.material, v.est_mass_g ? `~${v.est_mass_g} g` : ""].filter(Boolean).join(" · ");
  $("r-tip").textContent = v.tip || bin.note;
  const total = r.trace.reduce((s, t) => s + t.ms, 0);
  const src = { source: r.trace[0].source === "ON_DEVICE" ? "ON_DEVICE" : "IN_CLOUD", escalated: r.escalated } as const;
  $("r-source").textContent = `${sourceLabel(src)} · ${total} ms`;
  $("r-source").dataset.src = r.escalated ? "esc" : src.source;
  $("r-conf").textContent = `confidence ${(v.confidence * 100).toFixed(0)}%` +
    (quiet ? " · same item as before, not counted again" : "");
  $("trace").innerHTML = "";
  for (const t of r.trace) {
    const li = document.createElement("li");
    li.dataset.src = t.source;
    li.innerHTML = `<b></b> · <span class="m"></span> · ${t.ms} ms<br><span></span>`;
    li.querySelector("b")!.textContent = t.tier;
    li.querySelector(".m")!.textContent = t.model;
    li.querySelector("span:last-child")!.textContent = t.reason;
    $("trace").append(li);
  }

  // Out loud: always for mistakes and special care, otherwise only if asked to.
  const say = wrong
    ? `Wrong bin. ${v.tip || `That's ${bin.name.toLowerCase()}.`}`
    : v.stream === "special_care" || v.stream === "unknown" || speakAll.checked ? v.tip || bin.name : "";
  if (say && !quiet) speak(say);

  const tones = quiet ? [] : wrong ? TONES.wrong : v.stream === "special_care" ? TONES.special
    : v.stream === "unknown" ? TONES.unsure : TONES.ok;
  showingResult = true;
  sendShow({
    bg: wrong ? "#b91c1c" : bin.color,
    title: wrong ? "WRONG BIN" : right ? "RIGHT BIN" : bin.short,
    big: v.item,
    sub: wrong ? `goes in ${bin.short}` : `${bin.name.toLowerCase()}${v.est_mass_g ? ` ~${v.est_mass_g} g` : ""}`,
    foot: r.escalated ? "cloud (escalated)" : src.source === "ON_DEVICE" ? "on-device" : "cloud",
    tones,
  });
  clearTimeout(idleTimer);
  idleTimer = setTimeout(showIdle, 7000);
}

async function runScan(b64: string, device: string, box?: Box) {
  if (busy) return;
  busy = true;
  detector.paused = true;
  scanBtn.disabled = true;
  // Start from a clean card, so the last item's verdict doesn't sit under "Looking…".
  const card = $("result");
  card.classList.add("thinking", "idle");
  card.style.removeProperty("--bin");
  for (const id of ["r-verdict", "r-item", "r-tip", "r-source", "r-conf"]) $(id).textContent = "";
  $("trace").innerHTML = "";
  $("r-bin").textContent = "Looking…";
  sendShow({ bg: "#10151a", title: "REBIN", big: "Looking...", sub: "", foot: "" });
  try {
    const r = await classify(b64, mount);
    const again = sameItemAgain(box, r.verdict.stream);
    showResult(r, again);
    // An "unknown" is usually a false trigger (a shadow, a hand): show it, but don't log it.
    if (isConfigured && r.verdict.stream !== "unknown" && !again) saveScan(r, device, mount);
  } catch (e: any) {
    console.error(e);
    $("r-bin").textContent = "Scan failed";
    $("r-tip").textContent = e?.message ?? String(e);
    showIdle();
  } finally {
    busy = false;
    detector.paused = false;
    scanBtn.disabled = mode === "none";
    $("result").classList.remove("thinking");
  }
}

// ---------- ReBin camera (ESP32-S3 over USB) ----------
// Drops are spotted on the 640x480 stream; the item is then classified from a 1024x768 photo the camera
// takes on request, cropped to the same box. If the photo doesn't come, the stream frame is used.
let pendingDrop: { box: Box; fallback: string; timer: number } | null = null;

function scanDrop(box: Box, fallbackJpeg: string) {
  showBox(box);
  if (!station.connected) { runScan(fallbackJpeg, "rebin-camera", box); return; }
  detector.paused = true;
  const timer = setTimeout(() => {
    const p = pendingDrop;
    pendingDrop = null;
    if (p) runScan(p.fallback, "rebin-camera", p.box);
  }, 2500);
  pendingDrop = { box, fallback: fallbackJpeg, timer };
  station.send({ cmd: "snap" });
}

let decoding = false;
async function onCameraFrame(jpeg: Uint8Array, why: FrameReason) {
  if (why === "stream" && decoding) return; // behind: skip this frame
  decoding = true;
  try {
    const blob = new Blob([jpeg as BlobPart], { type: "image/jpeg" });
    const old = frame.src;
    frame.src = URL.createObjectURL(blob);
    if (old.startsWith("blob:")) URL.revokeObjectURL(old);
    frame.hidden = false;
    $("placeholder").hidden = true;
    const bmp = await createImageBitmap(blob);
    if (why !== "stream" && pendingDrop) {
      // The high-res photo of a drop we just spotted: crop it to the same box.
      const p = pendingDrop;
      pendingDrop = null;
      clearTimeout(p.timer);
      try {
        runScan(cropJpeg(bmp, bmp.width, bmp.height, p.box, 800), "rebin-camera", p.box);
      } finally {
        bmp.close();
      }
      return;
    }
    if (why !== "stream") {
      // Button or "Scan now": crop around whatever is new in the bin, else send the whole view.
      try {
        const g = grayFrom(bmp);
        const box = detector.changedBox(g);
        if (box) {
          const b = padBox(box);
          showBox(b);
          runScan(cropJpeg(bmp, bmp.width, bmp.height, b), "rebin-camera", b);
        } else {
          runScan(bytesToBase64(jpeg), "rebin-camera");
        }
        detector.rebase(g); // counted now: don't count it again as a drop
      } finally {
        bmp.close();
      }
      return;
    }
    try {
      const drop = detector.feed(grayFrom(bmp), performance.now());
      showDetector();
      if (drop && autoBox.checked && !busy && !pendingDrop) {
        const box = padBox(drop.box);
        scanDrop(box, cropJpeg(bmp, bmp.width, bmp.height, box));
      }
    } finally {
      bmp.close();
    }
  } finally {
    decoding = false;
  }
}

station.on((e) => {
  if (e.evt === "hello") {
    const cam = e.cam ? `camera ${e.sensor ?? "ok"}` : "no camera";
    chip("chip-esp", `Camera: ${e.board ?? "connected"} · ${cam}`, e.cam ? "ok" : "warn");
    showIdle();
  } else if (e.evt === "button") {
    $("r-bin").textContent = "Capturing…";
  } else if (e.evt === "jpeg") {
    onCameraFrame(e.jpeg, e.why);
  } else if (e.evt === "log") {
    console.debug("[rebin-camera]", e.msg);
  }
});

$("btn-esp").onclick = async () => {
  if (!Station.supported()) { alert("Web Serial needs desktop Chrome."); return; }
  try {
    await station.connect();
    stopWebcam();
    mode = "esp";
    autoBox.checked = true;
    detector.reset();
    scanBtn.disabled = false;
    chip("chip-esp", "Camera: connected", "ok");
    await station.send({ cmd: "stream", fps: 3 });
  } catch (e) { console.warn(e); }
};

// ---------- Webcam (no ReBin camera at hand) ----------
let stopCam: (() => void) | null = null;
let camTimer = 0;
function stopWebcam() {
  clearInterval(camTimer);
  stopCam?.();
  stopCam = null;
}

$("btn-cam").onclick = async () => {
  try {
    stopWebcam();
    if (station.connected) await station.send({ cmd: "stream", fps: 0 });
    stopCam = await startCamera(video, "user");
    mode = "cam";
    // A laptop camera usually faces a person, who moves all the time: start with manual scans.
    autoBox.checked = false;
    video.hidden = false; frame.hidden = true; $("placeholder").hidden = true;
    scanBtn.disabled = false;
    detector.reset();
    camTimer = setInterval(() => {
      if (mode !== "cam" || video.readyState < 2) return;
      const drop = detector.feed(grayFrom(video), performance.now());
      showDetector();
      if (drop && autoBox.checked && !busy) {
        const box = padBox(drop.box);
        showBox(box);
        runScan(cropJpeg(video, video.videoWidth, video.videoHeight, box), "webcam", box);
      }
    }, 150);
  } catch (e: any) { alert("Camera error: " + e.message); }
};

$<HTMLInputElement>("file").onchange = async (ev) => {
  const f = (ev.target as HTMLInputElement).files?.[0];
  if (!f) return;
  const b64 = await fileToJpeg(f);
  if (mode === "cam") { stopWebcam(); mode = "none"; }
  showStill(b64);
  runScan(b64, "upload");
};

scanBtn.onclick = () => {
  if (mode === "esp") station.send({ cmd: "snap" });
  else if (mode === "cam") {
    const g = grayFrom(video);
    const box = detector.changedBox(g);
    const b = box ? padBox(box) : null;
    if (b) showBox(b);
    runScan(b ? cropJpeg(video, video.videoWidth, video.videoHeight, b) : captureJpeg(video), "webcam", b ?? undefined);
    detector.rebase(g);
  }
};

// ---------- boot ----------
$<HTMLAnchorElement>("dash-link").href = `/display.html?station=${encodeURIComponent(STATION_ID)}`;
(async () => {
  refreshStatus();
  if (!isConfigured) {
    chip("chip-fb", "Firebase: not configured (.env.local)", "off");
    return;
  }
  try {
    await ensureSignedIn();
    await loadSettings();
    chip("chip-fb", `Firebase: ${STATION_ID}`, "ok");
    if ((await onDeviceStatus()) === "available") {
      chip("chip-nano", "Nano: warming up…", "warn");
      warmUpOnDevice()
        .then(() => chip("chip-nano", "Nano: ready", "ok"))
        .catch((e) => { console.warn("Nano warm-up", e); refreshStatus(); });
    }
    watchScans(500, (scans) => {
      today = computeStats(scans);
      renderStats($("stats"), today);
      if (!showingResult) showIdle();
    });
  } catch (e: any) {
    console.error(e);
    chip("chip-fb", "Firebase: error, see console", "off");
  }
})();
