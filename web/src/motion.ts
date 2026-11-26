// Notices when something new lands in the bin, from the camera feed alone (no button, no scale).
//
// Every frame is shrunk to 64x48 grayscale. The detector keeps a baseline of what the bin looked like
// after the last item. A drop is: motion (a hand), then the scene holds still for `settleMs`, and part of
// it now differs from the baseline. The new item then becomes part of the baseline, so it counts once.

export const GW = 64;
export const GH = 48;

export type Box = { x: number; y: number; w: number; h: number }; // fractions of the frame, 0..1
export type Drop = { box: Box; changed: number };

export type DetectorOptions = {
  pixel: number;     // grey-level difference that counts as "changed"
  motion: number;    // share of pixels moving between frames that counts as motion
  minArea: number;   // share of the frame that must differ from the baseline for a drop
  maxArea: number;   // above this the whole scene changed (light switched, camera moved): rebase instead
  settleMs: number;  // how long the scene must hold still before we look
  warmupMs: number;  // ignore the first moments while the camera's exposure settles
};

const DEFAULTS: DetectorOptions = { pixel: 26, motion: 0.006, minArea: 0.01, maxArea: 0.6, settleMs: 700, warmupMs: 1500 };

function mean(a: ArrayLike<number>) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i];
  return s / a.length;
}

// Pixels that differ, after removing the overall brightness shift (auto-exposure reacts to every hand).
function diffMask(a: ArrayLike<number>, b: ArrayLike<number>, pixel: number): Uint8Array {
  const shift = mean(a) - mean(b);
  const m = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) m[i] = Math.abs(a[i] - b[i] - shift) > pixel ? 1 : 0;
  return m;
}

// Drops isolated specks (sensor noise) by keeping pixels with at least 3 changed neighbours.
function denoise(m: Uint8Array): Uint8Array {
  const out = new Uint8Array(m.length);
  for (let y = 1; y < GH - 1; y++) {
    for (let x = 1; x < GW - 1; x++) {
      const i = y * GW + x;
      if (!m[i]) continue;
      const n = m[i - 1] + m[i + 1] + m[i - GW] + m[i + GW] + m[i - GW - 1] + m[i - GW + 1] + m[i + GW - 1] + m[i + GW + 1];
      if (n >= 3) out[i] = 1;
    }
  }
  return out;
}

function share(m: Uint8Array) {
  let n = 0;
  for (let i = 0; i < m.length; i++) n += m[i];
  return n / m.length;
}

function bbox(m: Uint8Array): Box | null {
  let x0 = GW, y0 = GH, x1 = -1, y1 = -1;
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      if (!m[y * GW + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  return { x: x0 / GW, y: y0 / GH, w: (x1 - x0 + 1) / GW, h: (y1 - y0 + 1) / GH };
}

// Grows a box by a margin and to a minimum size, so the model sees the item with some context.
export function padBox(b: Box, margin = 0.25, min = 0.4): Box {
  const w = Math.min(1, Math.max(min, b.w * (1 + 2 * margin)));
  const h = Math.min(1, Math.max(min, b.h * (1 + 2 * margin)));
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const x = Math.min(1 - w, Math.max(0, cx - w / 2));
  const y = Math.min(1 - h, Math.max(0, cy - h / 2));
  return { x, y, w, h };
}

export type DetectorState = "warming up" | "watching" | "movement" | "settling" | "paused";

export class DropDetector {
  private base: Float32Array | null = null;
  // What the bin looked like before each counted drop, newest last. Taking an item back out reveals the
  // newest of these again: that's a removal, not a drop.
  private before: Float32Array[] = [];
  private prev: Uint8Array | null = null;
  private lastMotion = -Infinity;
  private sawMotion = false;
  private startedAt = -1;
  private o: DetectorOptions;
  paused = false;
  // Last frame's readings, for the station's status line.
  state: DetectorState = "warming up";
  motionShare = 0;
  changeShare = 0;

  constructor(opts: Partial<DetectorOptions> = {}) {
    this.o = { ...DEFAULTS, ...opts };
  }

  /** Where this frame differs from the empty bin, for a manual scan; null if nothing new is in it. */
  changedBox(gray: Uint8Array): Box | null {
    if (!this.base) return null;
    const mask = denoise(diffMask(gray, this.base, this.o.pixel));
    const s = share(mask);
    return s < this.o.minArea || s > this.o.maxArea ? null : bbox(mask);
  }

  /** Something was counted: what the bin looks like now becomes its new "empty" state. */
  rebase(gray: ArrayLike<number>) {
    if (this.base) {
      this.before.push(this.base);
      if (this.before.length > 8) this.before.shift();
    }
    this.setBase(gray);
  }

  private setBase(gray: ArrayLike<number>) {
    this.base = Float32Array.from(gray);
    this.sawMotion = false;
  }

  reset() {
    this.base = null;
    this.prev = null;
    this.before = [];
    this.sawMotion = false;
    this.startedAt = -1;
  }

  // Do the changed pixels now look like the bin did before the last drop? Then something was taken out.
  private isRemoval(gray: ArrayLike<number>, mask: Uint8Array): boolean {
    const earlier = this.before[this.before.length - 1];
    if (!earlier) return false;
    const shift = mean(gray) - mean(earlier);
    let changed = 0, stillDifferent = 0;
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      changed++;
      if (Math.abs(gray[i] - earlier[i] - shift) > this.o.pixel) stillDifferent++;
    }
    return changed > 0 && stillDifferent / changed < 0.35;
  }

  /** Feed one GWxGH grayscale frame. Returns a drop when the scene settles with something new in it. */
  feed(gray: Uint8Array, now: number): Drop | null {
    if (this.startedAt < 0) this.startedAt = now;
    if (!this.base || now - this.startedAt < this.o.warmupMs) {
      this.setBase(gray);
      this.prev = gray;
      this.state = "warming up";
      return null;
    }
    // Isolated specks are sensor noise (a dim bin pushes the gain up); a hand is a blob.
    this.motionShare = this.prev ? share(denoise(diffMask(gray, this.prev, this.o.pixel))) : 0;
    this.prev = gray;
    if (this.motionShare > this.o.motion) {
      this.lastMotion = now;
      this.sawMotion = true;
      this.state = "movement";
      return null;
    }
    if (this.paused) { this.state = "paused"; return null; }
    if (now - this.lastMotion < this.o.settleMs) { this.state = "settling"; return null; }

    const mask = denoise(diffMask(gray, this.base, this.o.pixel));
    const changed = share(mask);
    this.changeShare = changed;
    this.state = "watching";
    if (changed < this.o.minArea || !this.sawMotion) {
      // Nothing new, or a slow drift with no hand involved (light changing): follow it gently.
      const b = this.base;
      for (let i = 0; i < b.length; i++) b[i] = b[i] * 0.9 + gray[i] * 0.1;
      if (changed < this.o.minArea) this.sawMotion = false;
      return null;
    }
    if (changed > this.o.maxArea) {
      // The whole scene changed (light switched, camera moved): start over quietly.
      this.before = [];
      this.setBase(gray);
      return null;
    }
    if (this.isRemoval(gray, mask)) {
      // An item was taken back out: the bin is in its earlier state again.
      this.before.pop();
      this.setBase(gray);
      return null;
    }
    this.rebase(gray);
    const box = bbox(mask);
    return box ? { box, changed } : null;
  }
}

// ---------- Browser helpers ----------
let small: OffscreenCanvas | HTMLCanvasElement | null = null;

/** Shrinks any image source to GWxGH grayscale. */
export function grayFrom(src: CanvasImageSource): Uint8Array {
  small ??= typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(GW, GH) : Object.assign(document.createElement("canvas"), { width: GW, height: GH });
  const ctx = small.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
  // High-quality scaling averages each 10x10 block instead of sampling a few pixels, which removes most of
  // the grain a dim scene puts in every frame.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, GW, GH);
  const px = ctx.getImageData(0, 0, GW, GH).data;
  const g = new Uint8Array(GW * GH);
  for (let i = 0; i < g.length; i++) g[i] = (px[i * 4] * 77 + px[i * 4 + 1] * 150 + px[i * 4 + 2] * 29) >> 8;
  return g;
}

/** Crops a box (fractions) out of a source of the given size and returns it as base64 JPEG. */
export function cropJpeg(src: CanvasImageSource, sw: number, sh: number, box: Box, maxW = 640): string {
  const bx = Math.round(box.x * sw), by = Math.round(box.y * sh);
  const bw = Math.max(1, Math.round(box.w * sw)), bh = Math.max(1, Math.round(box.h * sh));
  const scale = Math.min(1, maxW / bw);
  const c = document.createElement("canvas");
  c.width = Math.round(bw * scale);
  c.height = Math.round(bh * scale);
  c.getContext("2d")!.drawImage(src, bx, by, bw, bh, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.88).split(",")[1];
}
