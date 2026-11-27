import type { ScanEvent, Stats } from "./store";
import { settings } from "./firebase";
import { STREAMS } from "./rules";

// Item names come from a model: never put them in HTML unescaped.
export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

// Just enough markdown for a model-written report: bullets, bold, italics. Everything is escaped first,
// so the model can't inject HTML.
export function miniMarkdown(text: string): string {
  const inline = (s: string) =>
    esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, "$1<i>$2</i>");
  const out: string[] = [];
  let list = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const bullet = line.match(/^[*-]\s+(.*)$/);
    if (bullet) {
      if (!list) { out.push("<ul>"); list = true; }
      out.push(`<li>${inline(bullet[1])}</li>`);
      continue;
    }
    if (list) { out.push("</ul>"); list = false; }
    if (line) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push("</ul>");
  return out.join("");
}

export function sourceLabel(s: Pick<ScanEvent, "source" | "escalated">): string {
  return s.escalated ? "☁ escalated to cloud" : s.source === "ON_DEVICE" ? "⚡ on-device" : "☁ cloud";
}

export function renderStats(el: HTMLElement, s: Stats) {
  const maxKg = Math.max(0.001, ...STREAMS.map((k) => s.kgByStream[k]));
  const bars = STREAMS.map((k) => {
    const bin = settings.rules.bins[k];
    const pct = Math.round((s.kgByStream[k] / maxKg) * 100);
    return `<div class="cat"><span class="dot" style="background:${bin.color}"></span>
      <span class="cat-name">${esc(bin.name)}</span>
      <span class="cat-bar"><i style="width:${pct}%;background:${bin.color}"></i></span>
      <span class="cat-n">${s.kgByStream[k]} kg · ${s.countByStream[k]}</span></div>`;
  }).join("");
  const mistakes = s.topMistakes.length
    ? `<h3>Most common mistakes today</h3><ul class="mistakes">${s.topMistakes
        .map(([k, n]) => `<li>${esc(k)} <b>×${n}</b></li>`).join("")}</ul>`
    : "";
  el.innerHTML = `
    <div class="tiles">
      <div class="tile"><b>${s.total}</b><span>items today</span></div>
      <div class="tile"><b>${s.totalKg} kg</b><span>logged (est.)</span></div>
      <div class="tile ${s.contaminationPct > 10 ? "bad" : ""}"><b>${s.contaminationPct}%</b><span>in the wrong bin</span></div>
      <div class="tile"><b>${s.onDevicePct}%</b><span>decided on-device</span></div>
    </div>
    <div class="cats">${s.total ? bars : '<p class="hint">Nothing logged today yet.</p>'}</div>
    ${mistakes}`;
}
