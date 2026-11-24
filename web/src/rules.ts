// Waste streams and bins.
// India's Solid Waste Management Rules, 2026 (in force since 1 April 2026) require every generator to
// separate waste at source into four streams. A ReBin station is mounted on one bin, so it knows which
// stream belongs there and can flag anything that doesn't (contamination).
// Names, colours and notes live in Remote Config (`bin_rules_json`) so a site can change them without
// shipping a new app.

export const STREAMS = ["wet", "dry", "sanitary", "special_care"] as const;
export type Stream = (typeof STREAMS)[number];

// What the model may answer: a stream, or "unknown" when it can't tell.
export const VERDICTS = [...STREAMS, "unknown"] as const;
export type VerdictStream = (typeof VERDICTS)[number];

// The bin a station is mounted on; "none" for hand-held scans (phone, upload).
export type Mount = Stream | "none";

export type Bin = { name: string; short: string; color: string; note: string };
export type BinRules = { label: string; bins: Record<VerdictStream, Bin> };

export const DEFAULT_RULES: BinRules = {
  label: "Solid Waste Management Rules, 2026: four streams",
  bins: {
    wet: { name: "Wet waste", short: "WET", color: "#2e9d4f", note: "Food and garden waste, composted on site" },
    dry: { name: "Dry waste", short: "DRY", color: "#2563eb", note: "Plastic, paper, metal, glass: keep it clean and dry" },
    sanitary: { name: "Sanitary waste", short: "SANITARY", color: "#dc2626", note: "Wrap it in paper first" },
    special_care: { name: "Special care waste", short: "SPECIAL", color: "#ca8a04",
      note: "Batteries, medicines, e-waste, paint: hand over separately" },
    unknown: { name: "Not sure", short: "?", color: "#71717a", note: "Ask the volunteer" },
  },
};

// Below this confidence a verdict never counts as contamination: we only accuse a bin when we're sure.
export const CONTAMINATION_MIN_CONFIDENCE = 0.5;

export function isContamination(v: { stream: VerdictStream; confidence: number }, mount: Mount): boolean {
  return mount !== "none" && v.stream !== "unknown" && v.stream !== mount && v.confidence >= CONTAMINATION_MIN_CONFIDENCE;
}

// Tone patterns the station plays (Hz, ms pairs; 0 Hz is a pause).
export const TONES = {
  ok: [659, 90, 988, 140],
  wrong: [330, 180, 0, 70, 330, 260],
  special: [880, 90, 660, 90, 880, 140],
  unsure: [523, 220],
};
