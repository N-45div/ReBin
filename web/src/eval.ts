// Accuracy test, run in Chrome on the hub: Gemini Nano alone vs the full ReBin router, on a labelled set.
import "./style.css";
import { ensureSignedIn, isConfigured, loadSettings } from "./firebase";
import { classify, classifyOnDeviceOnly, onDeviceStatus } from "./ai";
import { esc } from "./ui";

type Item = { label: string; stream: string; image: string; source: string; license: string; author: string };
type Row = { label: string; expected: string; nano?: string; nanoConf?: number; nanoMs?: number; nanoErr?: string;
  router?: string; routerSrc?: string; routerMs?: number; routerErr?: string };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const rows: Row[] = [];

async function toJpeg(url: string): Promise<string> {
  const blob = await (await fetch(url)).blob();
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, 640 / bmp.width);
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return c.toDataURL("image/jpeg", 0.88).split(",")[1];
}

const mark = (got: string | undefined, want: string) => (got === undefined ? "" : got === want ? "✓" : "✗");

function cell(got?: string, want?: string, extra = "", err?: string) {
  if (err) return `<td class="bad">error: ${esc(err).slice(0, 80)}</td>`;
  if (got === undefined) return "<td class=\"hint\">…</td>";
  return `<td class="${got === want ? "good" : "bad"}">${mark(got, want!)} ${esc(got)} <span class="hint">${extra}</span></td>`;
}

function render(items: Item[]) {
  $("rows").innerHTML = rows.map((r, i) => `<tr>
    <td><img src="${esc(items[i].image)}" alt="" loading="lazy"></td>
    <td>${esc(r.label)}</td><td>${esc(r.expected)}</td>
    ${cell(r.nano, r.expected, r.nanoMs ? `${Math.round((r.nanoConf ?? 0) * 100)}% · ${r.nanoMs} ms` : "", r.nanoErr)}
    ${cell(r.router, r.expected, r.routerSrc ? `${r.routerSrc} · ${r.routerMs} ms` : "", r.routerErr)}
  </tr>`).join("");
  const done = rows.filter((r) => r.nano || r.nanoErr);
  const nanoRight = rows.filter((r) => r.nano === r.expected).length;
  const routerRight = rows.filter((r) => r.router === r.expected).length;
  const routed = rows.filter((r) => r.router);
  const escalated = routed.filter((r) => r.routerSrc !== "on-device").length;
  const ms = rows.filter((r) => r.nanoMs).map((r) => r.nanoMs!).sort((a, b) => a - b);
  const median = ms.length ? ms[Math.floor(ms.length / 2)] : 0;
  $("summary").innerHTML = `
    <div class="tile"><b>${nanoRight}/${done.length}</b><span>Nano alone, on this device</span></div>
    <div class="tile"><b>${routerRight}/${routed.length}</b><span>ReBin router (Nano + cloud when unsure)</span></div>
    <div class="tile"><b>${escalated}</b><span>sent to the cloud</span></div>
    <div class="tile"><b>${median} ms</b><span>median Nano time</span></div>`;
}

$("btn-run").onclick = async () => {
  const btn = $<HTMLButtonElement>("btn-run");
  btn.disabled = true;
  const items: Item[] = (await (await fetch("/eval/set.json")).json()).items;
  $("credits").innerHTML = "Photos from Wikimedia Commons: " + items.map((it) =>
    `<a href="${esc(it.source)}" target="_blank" rel="noopener">${esc(it.label)}</a> (${esc(it.author)}, ${esc(it.license)})`).join("; ");
  rows.length = 0;
  items.forEach((it) => rows.push({ label: it.label, expected: it.stream }));
  render(items);
  for (const [i, it] of items.entries()) {
    const r = rows[i];
    let jpeg: string;
    try { jpeg = await toJpeg(it.image); } catch (e: any) { r.nanoErr = r.routerErr = "image: " + e.message; render(items); continue; }
    try {
      const n = await classifyOnDeviceOnly(jpeg);
      Object.assign(r, { nano: n.verdict.stream, nanoConf: n.verdict.confidence, nanoMs: n.ms });
    } catch (e: any) { r.nanoErr = e?.message ?? String(e); }
    render(items);
    if (navigator.onLine) {
      try {
        const res = await classify(jpeg);
        const last = [...res.trace].reverse().find((t) => t.source !== "ERROR") ?? res.trace[0];
        Object.assign(r, {
          router: res.verdict.stream,
          routerSrc: res.escalated ? "escalated" : last.source === "ON_DEVICE" ? "on-device" : "cloud",
          routerMs: res.trace.reduce((s, t) => s + t.ms, 0),
        });
      } catch (e: any) { r.routerErr = e?.message ?? String(e); }
    } else {
      r.routerErr = "offline";
    }
    render(items);
  }
  btn.disabled = false;
  $<HTMLButtonElement>("btn-copy").disabled = false;
};

$("btn-copy").onclick = () => navigator.clipboard.writeText(JSON.stringify(rows, null, 1));

(async () => {
  const nano = await onDeviceStatus();
  const chipEl = $("chip-nano");
  chipEl.textContent = `Nano: ${nano}`;
  chipEl.dataset.state = nano === "available" ? "ok" : "warn";
  $("chip-net").textContent = navigator.onLine ? "Cloud: online" : "Cloud: offline";
  if (isConfigured) { await ensureSignedIn(); await loadSettings(); }
})();
