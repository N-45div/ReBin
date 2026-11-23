// Firestore persistence for scan events + impact stats.
import {
  addDoc, collection, limit, onSnapshot, orderBy, query, serverTimestamp, Timestamp,
} from "firebase/firestore";
import { auth, db } from "./firebase";
import type { ClassifyResult } from "./ai";
import type { Category } from "./rules";

export const STATION_ID = new URLSearchParams(location.search).get("station") || "demo-society";

export type ScanEvent = {
  item: string;
  material: string;
  category: Category;
  confidence: number;
  massG: number;
  source: "ON_DEVICE" | "IN_CLOUD";
  escalated: boolean;
  latencyMs: number;
  device: string;
  uid: string;
  createdAt: Timestamp | null;
};

export async function saveScan(r: ClassifyResult, device: string) {
  const first = r.trace[0];
  const ev: Omit<ScanEvent, "createdAt"> & { createdAt: any } = {
    item: r.verdict.item,
    material: r.verdict.material,
    category: r.verdict.category,
    confidence: r.verdict.confidence,
    massG: r.verdict.est_mass_g,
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

export function watchScans(n: number, cb: (scans: ScanEvent[]) => void) {
  const q = query(collection(db, "stations", STATION_ID, "scans"), orderBy("createdAt", "desc"), limit(n));
  return onSnapshot(q, (snap) => cb(snap.docs.map((d) => d.data() as ScanEvent)));
}

export type Stats = {
  total: number;
  onDevicePct: number;
  escalatedPct: number;
  divertedKg: number;           // mass kept out of landfill (everything except dry_reject/unknown)
  eWasteItems: number;
  byCategory: Record<string, number>;
};

export function computeStats(scans: ScanEvent[]): Stats {
  const by: Record<string, number> = {};
  let onDevice = 0, esc = 0, divertedG = 0, ew = 0;
  for (const s of scans) {
    by[s.category] = (by[s.category] ?? 0) + 1;
    if (s.source === "ON_DEVICE") onDevice++;
    if (s.escalated) esc++;
    if (s.category !== "dry_reject" && s.category !== "unknown") divertedG += s.massG || 0;
    if (s.category === "e_waste") ew++;
  }
  const n = scans.length || 1;
  return {
    total: scans.length,
    onDevicePct: Math.round((onDevice / n) * 100),
    escalatedPct: Math.round((esc / n) * 100),
    divertedKg: Math.round(divertedG / 10) / 100,
    eWasteItems: ew,
    byCategory: by,
  };
}
