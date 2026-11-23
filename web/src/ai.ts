// ReBin hybrid router — the heart of the app.
//
// Tier 1  On-device: Gemini Nano in Chrome via Firebase AI Logic (PREFER_ON_DEVICE).
//         Every scan goes here first: free, private (bin cameras see faces), works offline.
// Tier 2  Cloud fallback: same call, Firebase falls back to a cloud Gemini model
//         automatically on devices without Nano (e.g. the revived 2016 J7 Prime).
// Tier 3  Cloud escalation: when the on-device answer is low-confidence or "unknown"
//         and we're online, re-ask a stronger cloud model (ONLY_IN_CLOUD).
//
// Every decision is recorded in a RouteTrace so the UI can show *why* a path was taken.

import { getGenerativeModel, InferenceMode, InferenceSource, Schema, type GenerativeModel } from "firebase/ai";
import { ai, settings } from "./firebase";
import { CATEGORIES, type Category } from "./rules";

export type Verdict = {
  item: string;
  material: string;
  category: Category;
  confidence: number;
  prep: string;
  spoken_tip: string;
  est_mass_g: number;
};

export type RouteStep = {
  tier: "on-device" | "cloud-fallback" | "cloud-escalation";
  source: "ON_DEVICE" | "IN_CLOUD" | "ERROR";
  model: string;
  ms: number;
  reason: string;
};

export type ClassifyResult = { verdict: Verdict; trace: RouteStep[]; escalated: boolean };

const verdictSchema = Schema.object({
  properties: {
    item: Schema.string({ description: "Short name of the object, e.g. 'PET water bottle'" }),
    material: Schema.string({ description: "Main material, e.g. 'PET plastic', 'banana peel', 'copper + PVC'" }),
    category: Schema.enumString({ enum: [...CATEGORIES] }),
    confidence: Schema.number({ description: "0.0 to 1.0 — how sure you are about the category" }),
    prep: Schema.string({ description: "What to do before disposal, e.g. 'rinse and flatten'. Empty if nothing." }),
    spoken_tip: Schema.string({ description: "One friendly sentence (max 15 words) to say out loud to the person." }),
    est_mass_g: Schema.integer({ description: "Rough mass estimate in grams" }),
  },
});

const SYSTEM = `You are ReBin, a waste-segregation assistant at a community bin station in India.
Look at the single item being held up to the camera and classify it into exactly one category:
- wet: food scraps, peels, tea leaves, flowers, garden waste
- dry_recyclable: CLEAN paper, cardboard, PET/HDPE bottles, metal cans, glass bottles, milk pouches (rinsed)
- dry_reject: multilayer chip/biscuit packets, soiled or mixed plastic, thermocol, ceramics, rubber
- sanitary: diapers, sanitary pads, bandages, used tissues
- hazardous: loose batteries, paint, chemicals, CFL/tube lights, expired medicines, sharps
- e_waste: chargers, cables, phones, earphones, PCBs, remotes, small electronics
- unknown: nothing clearly visible, or you genuinely cannot tell
If food-soiled packaging is visible, it is dry_reject, not dry_recyclable.
Be honest about confidence: below 0.6 if the item is blurry, partly hidden, or ambiguous.
Respond only with JSON matching the schema.`;

const ON_DEVICE_CREATE = {
  expectedInputs: [{ type: "image" }, { type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }],
  initialPrompts: [{ role: "system", content: [{ type: "text", value: SYSTEM }] }],
};

const MODE: Record<string, InferenceMode> = {
  PREFER_ON_DEVICE: InferenceMode.PREFER_ON_DEVICE,
  ONLY_ON_DEVICE: InferenceMode.ONLY_ON_DEVICE,
  PREFER_IN_CLOUD: InferenceMode.PREFER_IN_CLOUD,
  ONLY_IN_CLOUD: InferenceMode.ONLY_IN_CLOUD,
};

let cache: { key: string; hybrid: GenerativeModel; escalation: GenerativeModel } | null = null;

function models() {
  const key = [settings.classifyMode, settings.cloudFallbackModel, settings.escalationModel].join("|");
  if (cache?.key === key) return cache;
  const cloudCfg = {
    responseMimeType: "application/json",
    responseSchema: verdictSchema,
    temperature: 0.2,
  };
  const hybrid = getGenerativeModel(ai, {
    mode: MODE[settings.classifyMode] ?? InferenceMode.PREFER_ON_DEVICE,
    inCloudParams: {
      model: settings.cloudFallbackModel,
      systemInstruction: SYSTEM,
      generationConfig: cloudCfg,
    },
    onDeviceParams: {
      createOptions: ON_DEVICE_CREATE as any,
      promptOptions: { responseConstraint: verdictSchema as any },
    },
  });
  const escalation = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model: settings.escalationModel,
      systemInstruction: SYSTEM + "\nA smaller on-device model was unsure about this item. Look carefully.",
      generationConfig: cloudCfg,
    },
  });
  cache = { key, hybrid, escalation };
  return cache;
}

function parseVerdict(text: string): Verdict {
  let raw: any;
  try { raw = JSON.parse(text); } catch {
    const m = text.match(/\{[\s\S]*\}/);
    raw = m ? JSON.parse(m[0]) : {};
  }
  const category: Category = (CATEGORIES as readonly string[]).includes(raw.category) ? raw.category : "unknown";
  return {
    item: String(raw.item ?? "Unidentified item"),
    material: String(raw.material ?? ""),
    category,
    confidence: Math.max(0, Math.min(1, Number(raw.confidence ?? 0))),
    prep: String(raw.prep ?? ""),
    spoken_tip: String(raw.spoken_tip ?? ""),
    est_mass_g: Math.max(0, Math.round(Number(raw.est_mass_g ?? 0))),
  };
}

const PROMPT = "Classify the item in this photo for waste segregation.";

export async function classify(jpegBase64: string): Promise<ClassifyResult> {
  const { hybrid, escalation } = models();
  const image = { type: "inlineData" as const, inlineData: { mimeType: "image/jpeg", data: jpegBase64 } };
  const trace: RouteStep[] = [];

  // Tier 1/2 — one hybrid call; Firebase decides on-device vs cloud fallback.
  let t0 = performance.now();
  const res = await hybrid.generateContent([PROMPT, image]);
  const source = res.response.inferenceSource === InferenceSource.ON_DEVICE ? "ON_DEVICE" : "IN_CLOUD";
  let verdict = parseVerdict(res.response.text());
  trace.push({
    tier: source === "ON_DEVICE" ? "on-device" : "cloud-fallback",
    source,
    model: source === "ON_DEVICE" ? "Gemini Nano (Chrome)" : settings.cloudFallbackModel,
    ms: Math.round(performance.now() - t0),
    reason: source === "ON_DEVICE"
      ? "Nano available on this device → private, free, offline-capable"
      : "No on-device model here → Firebase fell back to cloud",
  });

  // Tier 3 — escalate uncertain on-device answers to a stronger cloud model.
  const unsure = verdict.category === "unknown" || verdict.confidence < settings.escalateBelow;
  let escalated = false;
  if (unsure && source === "ON_DEVICE") {
    if (!navigator.onLine) {
      trace.push({ tier: "cloud-escalation", source: "ERROR", model: settings.escalationModel, ms: 0,
        reason: `Low confidence (${verdict.confidence.toFixed(2)}) but offline → kept on-device answer` });
    } else {
      t0 = performance.now();
      try {
        const r2 = await escalation.generateContent([PROMPT, image]);
        verdict = parseVerdict(r2.response.text());
        escalated = true;
        trace.push({ tier: "cloud-escalation", source: "IN_CLOUD", model: settings.escalationModel,
          ms: Math.round(performance.now() - t0),
          reason: `On-device confidence below ${settings.escalateBelow} → asked a stronger cloud model` });
      } catch (e: any) {
        trace.push({ tier: "cloud-escalation", source: "ERROR", model: settings.escalationModel,
          ms: Math.round(performance.now() - t0), reason: "Escalation failed: " + (e?.message ?? e) });
      }
    }
  }
  return { verdict, trace, escalated };
}

// Checks whether Chrome's built-in model is usable for image+text on this device.
export async function onDeviceStatus(): Promise<string> {
  const LM = (globalThis as any).LanguageModel;
  if (!LM) return "unavailable";
  try {
    return await LM.availability({
      expectedInputs: ON_DEVICE_CREATE.expectedInputs,
      expectedOutputs: ON_DEVICE_CREATE.expectedOutputs,
    });
  } catch { return "unavailable"; }
}

// Downloads Gemini Nano (first run only). Must be called from a user gesture.
export async function downloadOnDeviceModel(onProgress: (pct: number) => void): Promise<void> {
  const LM = (globalThis as any).LanguageModel;
  if (!LM) throw new Error("Prompt API not available in this browser");
  const session = await LM.create({
    expectedInputs: ON_DEVICE_CREATE.expectedInputs,
    expectedOutputs: ON_DEVICE_CREATE.expectedOutputs,
    monitor(m: EventTarget) {
      m.addEventListener("downloadprogress", (e: any) => onProgress(Math.round((e.loaded ?? 0) * 100)));
    },
  });
  session.destroy?.();
}

// Weekly impact report — heavy reasoning over many events, so prefer the cloud
// (falls back to Nano if offline).
export async function impactReport(summaryJson: string): Promise<{ text: string; source: string }> {
  const model = getGenerativeModel(ai, {
    mode: InferenceMode.PREFER_IN_CLOUD,
    inCloudParams: { model: settings.reportModel },
  });
  const res = await model.generateContent(
    `You write a short weekly report for a housing society's waste committee in India.
Using this JSON summary of bin-station scans, write 4-6 bullet points: what went well,
the biggest segregation mistakes, and one concrete action for next week. Be specific, no fluff.
Mass figures are rough AI estimates — say so once.\n\n${summaryJson}`,
  );
  return {
    text: res.response.text(),
    source: res.response.inferenceSource === InferenceSource.ON_DEVICE ? "ON_DEVICE" : "IN_CLOUD",
  };
}
