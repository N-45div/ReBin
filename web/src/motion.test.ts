// Run with: npm test (Node 24 runs TypeScript directly).
// Synthetic camera frames: a textured bin interior with sensor noise, a hand, items and light changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DropDetector, GH, GW, padBox, type Drop } from "./motion.ts";

type Rect = { x: number; y: number; w: number; h: number; v: number };

let seed = 1;
const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

function frame(rects: Rect[], brightness = 0): Uint8Array {
  const g = new Uint8Array(GW * GH);
  for (let y = 0; y < GH; y++) {
    for (let x = 0; x < GW; x++) {
      let v = 70 + ((x * 7 + y * 13) % 30); // bin texture
      for (const r of rects) if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) v = r.v;
      g[y * GW + x] = Math.max(0, Math.min(255, v + brightness + (rand() - 0.5) * 12));
    }
  }
  return g;
}

// Plays a scene: each step is [frames, rects, brightness]; returns the drops it produced.
function play(d: DropDetector, steps: [number, Rect[], number?][], t0 = 0) {
  const drops: Drop[] = [];
  let t = t0;
  for (const [n, rects, b] of steps) {
    for (let i = 0; i < n; i++) {
      t += 150;
      const r = d.feed(frame(rects, b ?? 0), t);
      if (r) drops.push(r);
    }
  }
  return { drops, t };
}

const hand = (x: number): Rect => ({ x, y: 0, w: 14, h: 30, v: 190 });
const banana: Rect = { x: 40, y: 30, w: 8, h: 6, v: 220 };
const packet: Rect = { x: 10, y: 8, w: 10, h: 7, v: 20 };

test("a still, noisy bin is not a drop", () => {
  const d = new DropDetector();
  assert.equal(play(d, [[60, []]]).drops.length, 0);
});

test("a hand that drops an item gives exactly one drop, boxed around the item", () => {
  const d = new DropDetector();
  const { drops } = play(d, [
    [15, []],
    ...[10, 20, 30, 38].map((x): [number, Rect[]] => [1, [hand(x)]]),
    [1, [hand(36), banana]],
    ...[24, 12, 2].map((x): [number, Rect[]] => [1, [hand(x), banana]]),
    [20, [banana]],
  ]);
  assert.equal(drops.length, 1);
  const b = drops[0].box;
  assert.ok(b.x * GW <= banana.x && (b.x + b.w) * GW >= banana.x + banana.w, "box covers the item horizontally");
  assert.ok(b.y * GH <= banana.y && (b.y + b.h) * GH >= banana.y + banana.h, "box covers the item vertically");
  assert.ok(b.w < 0.3 && b.h < 0.3, "box is tight, not the whole frame");
});

test("a hand passing through without dropping anything is not a drop", () => {
  const d = new DropDetector();
  const { drops } = play(d, [
    [15, []],
    ...[5, 15, 25, 35, 45, 30, 10].map((x): [number, Rect[]] => [1, [hand(x)]]),
    [20, []],
  ]);
  assert.equal(drops.length, 0);
});

test("auto-exposure shifting the whole image is not a drop", () => {
  const d = new DropDetector();
  assert.equal(play(d, [[15, []], [20, [], 25], [20, [], -20]]).drops.length, 0);
});

test("the light switching on is not a drop", () => {
  const d = new DropDetector();
  const light: Rect = { x: 0, y: 0, w: GW, h: GH, v: 160 };
  assert.equal(play(d, [[15, []], [2, [hand(20)]], [20, [light]]]).drops.length, 0);
});

test("two items dropped one after the other give two drops", () => {
  const d = new DropDetector();
  const first = play(d, [[15, []], [3, [hand(30)]], [15, [banana]]]);
  const second = play(d, [[3, [hand(10), banana]], [15, [banana, packet]]], first.t);
  assert.equal(first.drops.length, 1);
  assert.equal(second.drops.length, 1);
  assert.ok(second.drops[0].box.x < 0.4, "second drop is boxed around the packet");
});

test("a grainy, dim camera still settles and still sees a drop", () => {
  const d = new DropDetector();
  const grainy = (rects: Rect[]) => {
    const g = frame(rects, -30);
    for (let i = 0; i < g.length; i++) g[i] = Math.max(0, Math.min(255, g[i] + (rand() - 0.5) * 30));
    return g;
  };
  let t = 0;
  const drops: unknown[] = [];
  const feed = (n: number, rects: Rect[]) => {
    for (let i = 0; i < n; i++) { t += 330; const r = d.feed(grainy(rects), t); if (r) drops.push(r); }
  };
  feed(10, []);
  assert.equal(d.state, "watching", "grain alone must not read as movement");
  feed(3, [hand(30)]);
  feed(6, [banana]);
  assert.equal(drops.length, 1);
});

test("taking an item back out is not a drop, and putting it back is", () => {
  const d = new DropDetector();
  const put = play(d, [[15, []], [3, [hand(30)]], [15, [banana]]]);
  const takeOut = play(d, [[3, [hand(36), banana]], [15, []]], put.t);
  const putBack = play(d, [[3, [hand(30)]], [15, [banana]]], takeOut.t);
  assert.equal(put.drops.length, 1, "the drop counts");
  assert.equal(takeOut.drops.length, 0, "taking it out reveals the bin as it was: not a drop");
  assert.equal(putBack.drops.length, 1, "putting it back counts again");
});

test("taking out the top item of two is not a drop", () => {
  const d = new DropDetector();
  const two = play(d, [[15, []], [3, [hand(30)]], [15, [banana]], [3, [hand(10), banana]], [15, [banana, packet]]]);
  const out = play(d, [[3, [hand(10), banana, packet]], [15, [banana]]], two.t);
  assert.equal(two.drops.length, 2);
  assert.equal(out.drops.length, 0);
});

test("padBox keeps the crop inside the frame and at least the minimum size", () => {
  const b = padBox({ x: 0.9, y: 0.9, w: 0.05, h: 0.05 });
  assert.ok(b.x + b.w <= 1 && b.y + b.h <= 1 && b.w >= 0.4 && b.h >= 0.4);
});
