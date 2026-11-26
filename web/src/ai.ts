// ReBin hybrid router — the heart of the app.
//
// Tier 1  On-device: Gemini Nano in Chrome via Firebase AI Logic (PREFER_ON_DEVICE).
//         Every scan goes here first: free (a bin sees hundreds of items a day), private (photos of
//         people's trash never leave the building), and it works in a basement with no network.
// Tier 2  Cloud fallback: same call, Firebase falls back to a cloud Gemini model
//         automatically on devices without Nano (e.g. the manager's phone).
// Tier 3  Cloud escalation: when the on-device answer is low-confidence or "unknown"
//         and we're online, re-ask a stronger cloud model (ONLY_IN_CLOUD).
//
// Every decision is recorded in a RouteTrace so the UI can show *why* a path was taken.

import { getGenerativeModel, InferenceMode, InferenceSource, Schema, type GenerativeModel } from "firebase/ai";
import { ai, settings } from "./firebase";
import { VERDICTS, isContamination, type Mount, type VerdictStream } from "./rules";

export type Verdict = {
  item: string;
  material: string;
  stream: VerdictStream;
  recyclable: boolean;
  confidence: number;
  tip: string;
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
    item: Schema.string({ description: "Short name of the newest item, e.g. 'banana peel', 'chips packet'" }),
    material: Schema.string({ description: "Main material, e.g. 'food', 'multilayer plastic', 'PET', 'paper'" }),
    stream: Schema.enumString({ enum: [...VERDICTS] }),
    recyclable: Schema.boolean({ description: "true only for clean, dry paper, cardboard, rigid plastic, metal or glass" }),
    confidence: Schema.number({ description: "0.0 to 1.0: how sure you are about the stream" }),
    tip: Schema.string({ description: "One short sentence (max 12 words) to say aloud: where it goes, any prep" }),
    est_mass_g: Schema.integer({ description: "Rough mass estimate in grams" }),
  },
});

const SYSTEM = `You are ReBin, a camera above a dustbin in an Indian housing society, campus or office.
The photo shows an item someone just dropped in or is holding up; it may be cropped around that item, and
other waste may be visible around it. Classify the newest item into one of the four waste streams of
India's Solid Waste Management Rules, 2026:
- wet: food scraps, peels, cooked food, tea leaves, eggshells, flowers, garden waste, food-soiled tissue
- dry: plastic (bottles, bags, wrappers, multilayer chip or biscuit packets), paper, cardboard, metal, glass,
  cloth, rubber, wood, thermocol
- sanitary: diapers, sanitary pads, tampons, condoms, bandages, cotton or tissue with blood or body fluids
- special_care: batteries, e-waste (chargers, cables, phones, bulbs), expired medicines, syringes, paint,
  chemicals, pesticides, CFL or tube lights, aerosol cans
- unknown: nothing new is clearly visible, or you genuinely cannot tell
recyclable is true only for clean, dry paper, cardboard, rigid plastic, metal or glass.
The bin itself is not the item: ignore its walls, its liner bag and any sheet lining its bottom (a bin can
be a cardboard box). If you only see the bin, answer unknown.
Look-alikes: brown crumpled or shredded packing paper and cardboard scraps are dry, not leaves or food;
cables and wires are special_care; a foil-lined snack packet is dry even if it looks metallic.
Be honest about confidence: below 0.6 if the item is blurry, partly hidden or ambiguous.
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

let cache: { key: string; hybrid: GenerativeModel; escalation: GenerativeModel; spare: GenerativeModel } | null = null;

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
  const cloudOnly = (model: string) => getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: {
      model,
      systemInstruction: SYSTEM + "\nA smaller on-device model was unsure about this item. Look carefully.",
      generationConfig: cloudCfg,
    },
  });
  // The stronger model is sometimes overloaded ("high demand"); the lighter one is the spare.
  cache = { key, hybrid, escalation: cloudOnly(settings.escalationModel), spare: cloudOnly(settings.cloudFallbackModel) };
  return cache;
}

const overloaded = (e: any) =>
  /\b(429|500|503)\b|high demand|overloaded|unavailable|exhausted|timed out/i.test(String(e?.message ?? e));

// A bin can't wait a minute for a busy cloud model: past this, keep what we have.
const CLOUD_TIMEOUT_MS = 9000;
function withTimeout<T>(p: Promise<T>, ms = CLOUD_TIMEOUT_MS): Promise<T> {
  return Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error(`timed out after ${ms / 1000} s`)), ms))]);
}

// Loading Nano onto the GPU takes several seconds the first time. Do it when the station opens, not on
// the first item someone drops in. Scans wait for it, so two calls never fight over a session.
let warming: Promise<void> | null = null;
export function warmUpOnDevice(): Promise<void> {
  warming ??= (async () => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, 64, 64);
    const data = c.toDataURL("image/jpeg", 0.8).split(",")[1];
    await models().hybrid.generateContent([PROMPT, { type: "inlineData" as const, inlineData: { mimeType: "image/jpeg", data } }]);
  })();
  return warming;
}

function parseVerdict(text: string): Verdict {
  let raw: any;
  try { raw = JSON.parse(text); } catch {
    const m = text.match(/\{[\s\S]*\}/);
    raw = m ? JSON.parse(m[0]) : {};
  }
  const stream: VerdictStream = (VERDICTS as readonly string[]).includes(raw.stream) ? raw.stream : "unknown";
  return {
    item: String(raw.item ?? "Unidentified item").slice(0, 80),
    material: String(raw.material ?? "").slice(0, 80),
    stream,
    recyclable: stream === "dry" && raw.recyclable === true,
    confidence: Math.max(0, Math.min(1, Number(raw.confidence ?? 0))),
    tip: String(raw.tip ?? "").slice(0, 160),
    est_mass_g: Math.max(0, Math.min(20000, Math.round(Number(raw.est_mass_g ?? 0)))),
  };
}

const PROMPT = "Which waste stream does the newest item in this photo belong to?";

// `mount` is the bin the station watches: Nano's "wrong bin" calls get a cloud second opinion before
// anyone is told off, while "right bin" calls stay on-device.
export async function classify(jpegBase64: string, mount: Mount = "none"): Promise<ClassifyResult> {
  await warming?.catch(() => {});
  const { hybrid, escalation, spare } = models();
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
  const unsure = verdict.stream === "unknown" || verdict.confidence < settings.escalateBelow;
  const accusing = isContamination(verdict, mount);
  let escalated = false;
  if ((unsure || accusing) && source === "ON_DEVICE") {
    const why = unsure
      ? `On-device confidence below ${settings.escalateBelow}`
      : "Nano says it's the wrong bin: checking with the cloud before warning anyone";
    if (!navigator.onLine) {
      trace.push({ tier: "cloud-escalation", source: "ERROR", model: settings.escalationModel, ms: 0,
        reason: `${why}, but offline → kept on-device answer` });
    } else {
      t0 = performance.now();
      try {
        const r2 = await withTimeout(escalation.generateContent([PROMPT, image]));
        verdict = parseVerdict(r2.response.text());
        escalated = true;
        trace.push({ tier: "cloud-escalation", source: "IN_CLOUD", model: settings.escalationModel,
          ms: Math.round(performance.now() - t0), reason: `${why} → asked the cloud model` });
      } catch (e: any) {
        trace.push({ tier: "cloud-escalation", source: "ERROR", model: settings.escalationModel,
          ms: Math.round(performance.now() - t0), reason: "Escalation failed: " + (e?.message ?? e) });
        if (overloaded(e) && settings.cloudFallbackModel !== settings.escalationModel) {
          t0 = performance.now();
          try {
            const r3 = await withTimeout(spare.generateContent([PROMPT, image]));
            verdict = parseVerdict(r3.response.text());
            escalated = true;
            trace.push({ tier: "cloud-escalation", source: "IN_CLOUD", model: settings.cloudFallbackModel,
              ms: Math.round(performance.now() - t0), reason: "Stronger model slow or overloaded → asked the lighter cloud model" });
          } catch (e2: any) {
            trace.push({ tier: "cloud-escalation", source: "ERROR", model: settings.cloudFallbackModel,
              ms: Math.round(performance.now() - t0), reason: "Kept the on-device answer: " + (e2?.message ?? e2) });
          }
        }
      }
    }
  }
  return { verdict, trace, escalated };
}

// Gemini Nano alone, no cloud at all: used by the accuracy page (and works with Wi-Fi off).
let nanoOnly: GenerativeModel | null = null;
export async function classifyOnDeviceOnly(jpegBase64: string): Promise<{ verdict: Verdict; ms: number }> {
  nanoOnly ??= getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: ON_DEVICE_CREATE as any,
      promptOptions: { responseConstraint: verdictSchema as any },
    },
  });
  const image = { type: "inlineData" as const, inlineData: { mimeType: "image/jpeg", data: jpegBase64 } };
  const t0 = performance.now();
  const res = await nanoOnly.generateContent([PROMPT, image]);
  return { verdict: parseVerdict(res.response.text()), ms: Math.round(performance.now() - t0) };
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

// Waste report for the site manager: heavy reasoning over many events, so prefer the cloud
// (falls back to Nano if offline).
export async function wasteReport(summaryJson: string): Promise<{ text: string; source: string }> {
  const ask = (model: string) => getGenerativeModel(ai, {
    mode: InferenceMode.PREFER_IN_CLOUD,
    inCloudParams: { model },
  }).generateContent(REPORT_PROMPT + summaryJson);
  let res;
  try {
    res = await withTimeout(ask(settings.reportModel), 30_000);
  } catch (e) {
    if (!overloaded(e) || settings.reportModel === settings.cloudFallbackModel) throw e;
    res = await withTimeout(ask(settings.cloudFallbackModel), 30_000); // stronger model slow, overloaded or out of quota
  }
  return {
    text: res.response.text(),
    source: res.response.inferenceSource === InferenceSource.ON_DEVICE ? "ON_DEVICE" : "IN_CLOUD",
  };
}

const REPORT_PROMPT = `You write a short waste report for the manager of a housing society, campus or office
in India, which must separate waste into the four streams of the Solid Waste Management Rules, 2026 (wet, dry,
sanitary, special care). Using this JSON summary of what ReBin's bin cameras logged, write at most 6 short
bullets: the quantity per stream and its share, contamination (which bins received the wrong waste, and the
top mistakes), how many decisions ran on-device, and two concrete actions for next week. Be specific, no
fluff. Masses are AI estimates from photos: say so once. This is an internal monitoring summary, not a legal
filing.\n\n`;
