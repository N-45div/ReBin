import type { Stats } from "./store";
import { settings } from "./firebase";
import type { Category } from "./rules";

export function renderStats(el: HTMLElement, s: Stats) {
  const bars = Object.entries(s.byCategory)
    .sort((a, b) => b[1] - a[1])
    .map(([cat, n]) => {
      const bin = settings.rules.bins[cat as Category];
      const pct = Math.round((n / (s.total || 1)) * 100);
      return `<div class="cat"><span class="dot" style="background:${bin?.color ?? "#999"}"></span>
        <span class="cat-name">${cat.replace("_", " ")}</span>
        <span class="cat-bar"><i style="width:${pct}%;background:${bin?.color ?? "#999"}"></i></span>
        <span class="cat-n">${n}</span></div>`;
    })
    .join("");
  el.innerHTML = `
    <div class="tiles">
      <div class="tile"><b>${s.total}</b><span>items sorted</span></div>
      <div class="tile"><b>${s.divertedKg} kg</b><span>kept out of landfill (est.)</span></div>
      <div class="tile"><b>${s.onDevicePct}%</b><span>answered on-device</span></div>
      <div class="tile"><b>${s.eWasteItems}</b><span>e-waste items rescued</span></div>
    </div>
    <div class="cats">${bars || '<p class="hint">No scans yet.</p>'}</div>`;
}
