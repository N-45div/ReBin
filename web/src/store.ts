// Firestore persistence for scan events + the stats the station and dashboard show.
import {
  addDoc, collection, limit, onSnapshot, orderBy, query, serverTimestamp, Timestamp,
} from "firebase/firestore";
import { auth, db } from "./firebase";
import type { ClassifyResult } from "./ai";
import { STREAMS, VERDICTS, isContamination, type Mount, type Stream, type VerdictStream } from "./rules";

// Which site's bins: ?station=home-kitchen. Both the station and the dashboard read it.
export const STATION_ID =
  (new URLSearchParams(location.search).get("station") ?? "").replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "demo-society";

export type ScanEvent = {
  item: string;
  material: string;
  stream: VerdictStream;
  recyclable: boolean;
  confidence: number;
  massG: number;
  massSource: "estimate" | "scale";
  bin: Mount;                 // the bin the station is mounted on ("none" = hand-held scan)
  contaminated: boolean;      // it went into a bin it doesn't belong in
  source: "ON_DEVICE" | "IN_CLOUD";
  escalated: boolean;
  latencyMs: number;
  device: string;
  uid: string;
  createdAt: Timestamp | null;
};

export function saveScan(r: ClassifyResult, device: string, bin: Mount) {
  const first = r.trace[0];
  const ev: Omit<ScanEvent, "createdAt"> & { createdAt: any } = {
    item: r.verdict.item,
    material: r.verdict.material,
    stream: r.verdict.stream,
    recyclable: r.verdict.recyclable,
    confidence: r.verdict.confidence,
    massG: r.verdict.est_mass_g,
    massSource: "estimate",
    bin,
    contaminated: isContamination(r.verdict, bin),
    source: first?.source === "ON_DEVICE" ? "ON_DEVICE" : "IN_CLOUD",
    escalated: r.escalated,
    latencyMs: r.trace.reduce((s, t) => s + t.ms, 0),
    device,
    uid: auth.currentUser?.uid ?? "anon",
    createdAt: serverTimestamp(),
  };
  // Not awaited on purpose: with the persistent cache this resolves only once the
  // server acks, but the write is already safely queued locally when offline.
  addDoc(collection(db, "stations", STATION_ID, "scans"), ev).catch((e) => console.warn("saveScan", e));
}

// Scans saved before the four-stream switch used the 2016 categories; map them so old data still counts.
const LEGACY: Record<string, VerdictStream> = {
  wet: "wet", dry_recyclable: "dry", dry_reject: "dry", sanitary: "sanitary",
  hazardous: "special_care", e_waste: "special_care", unknown: "unknown",
};

function normalise(raw: any): ScanEvent {
  const stream: VerdictStream = (VERDICTS as readonly string[]).includes(raw.stream)
    ? raw.stream : LEGACY[raw.category] ?? "unknown";
  return {
    ...raw,
    stream,
    recyclable: raw.recyclable ?? raw.category === "dry_recyclable",
    bin: raw.bin ?? "none",
    contaminated: raw.contaminated ?? false,
    massG: Number(raw.massG) || 0,
  };
}

export function watchScans(n: number, cb: (scans: ScanEvent[]) => void) {
  const q = query(collection(db, "stations", STATION_ID, "scans"), orderBy("createdAt", "desc"), limit(n));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => normalise(d.data()))));
}

export type Stats = {
  total: number;
  totalKg: number;
  kgByStream: Record<Stream, number>;
  countByStream: Record<VerdictStream, number>;
  binned: number;                 // scans from a station mounted on a bin
  contaminated: number;
  contaminationPct: number;
  divertedKg: number;             // correctly binned wet, recyclable dry and special care
  onDevicePct: number;
  escalatedPct: number;
  topItems: [string, number][];
  topMistakes: [string, number][]; // "chips packet → wet bin"
};

export function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

export function computeStats(all: ScanEvent[], since: Date | null = startOfToday()): Stats {
  const scans = since ? all.filter((s) => !s.createdAt || s.createdAt.toMillis() >= since.getTime()) : all;
  const kg = Object.fromEntries(STREAMS.map((s) => [s, 0])) as Record<Stream, number>;
  const count = Object.fromEntries(VERDICTS.map((s) => [s, 0])) as Record<VerdictStream, number>;
  const items = new Map<string, number>();
  const mistakes = new Map<string, number>();
  let onDevice = 0, esc = 0, binned = 0, bad = 0, divertedG = 0, totalG = 0;
  for (const s of scans) {
    count[s.stream]++;
    if (s.stream !== "unknown") kg[s.stream] += s.massG / 1000;
    totalG += s.massG;
    if (s.source === "ON_DEVICE" && !s.escalated) onDevice++; // Nano's answer was final
    if (s.escalated) esc++;
    if (s.bin !== "none") binned++;
    if (s.contaminated) {
      bad++;
      const k = `${s.item.toLowerCase()} → ${s.bin.replace("_", " ")} bin`;
      mistakes.set(k, (mistakes.get(k) ?? 0) + 1);
    } else if (s.stream === "wet" || s.stream === "special_care" || (s.stream === "dry" && s.recyclable)) {
      divertedG += s.massG;
    }
    const name = s.item.toLowerCase();
    items.set(name, (items.get(name) ?? 0) + 1);
  }
  const n = scans.length || 1;
  const top = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const round2 = (x: number) => Math.round(x * 100) / 100;
  return {
    total: scans.length,
    totalKg: round2(totalG / 1000),
    kgByStream: Object.fromEntries(STREAMS.map((s) => [s, round2(kg[s])])) as Record<Stream, number>,
    countByStream: count,
    binned,
    contaminated: bad,
    contaminationPct: binned ? Math.round((bad / binned) * 100) : 0,
    divertedKg: round2(divertedG / 1000),
    onDevicePct: Math.round((onDevice / n) * 100),
    escalatedPct: Math.round((esc / n) * 100),
    topItems: top(items),
    topMistakes: top(mistakes),
  };
}
