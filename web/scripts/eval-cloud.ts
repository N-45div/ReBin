// Cloud accuracy run: sends every photo in public/eval/set.json through Firebase AI Logic (with App Check)
// using the same system prompt and schema as the app, for each cloud model, and scores the stream.
//   npm run eval:cloud                       # the app's cloud fallback and escalation models
//   npm run eval:cloud -- gemini-3.5-flash-lite
// Needs .env.local with the Firebase config and a registered App Check debug token.
// The on-device half of the comparison runs in Chrome: open /eval.html.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const env: Record<string, string> = {};
for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^"|"$/g, "");
}
const key = env.VITE_FIREBASE_API_KEY, project = env.VITE_FIREBASE_PROJECT_ID, appId = env.VITE_FIREBASE_APP_ID;
const ai = readFileSync("src/ai.ts", "utf8");
const SYSTEM = ai.match(/const SYSTEM = `([\s\S]*?)`;/)![1];
const PROMPT = ai.match(/const PROMPT = "([^"]+)";/)![1];
const STREAMS = ["wet", "dry", "sanitary", "special_care", "unknown"];
const models = process.argv.slice(2).length ? process.argv.slice(2) : ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
const set = JSON.parse(readFileSync("public/eval/set.json", "utf8")).items as
  { label: string; stream: string; image: string }[];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ex = await fetch(`https://firebaseappcheck.googleapis.com/v1/projects/${project}/apps/${appId}:exchangeDebugToken?key=${key}`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ debugToken: env.VITE_APPCHECK_DEBUG_TOKEN }),
});
const appCheck = ((await ex.json()) as { token?: string }).token;
if (!appCheck) throw new Error(`App Check exchange failed (${ex.status})`);

const schema = {
  type: "OBJECT",
  properties: {
    item: { type: "STRING" }, material: { type: "STRING" }, stream: { type: "STRING", enum: STREAMS },
    recyclable: { type: "BOOLEAN" }, confidence: { type: "NUMBER" }, tip: { type: "STRING" }, est_mass_g: { type: "INTEGER" },
  },
  required: ["item", "material", "stream", "recyclable", "confidence", "tip", "est_mass_g"],
};

async function classify(model: string, b64: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const t0 = performance.now();
    const res = await fetch(`https://firebasevertexai.googleapis.com/v1beta/projects/${project}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key, "X-Firebase-AppCheck": appCheck! },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts: [{ text: PROMPT }, { inlineData: { mimeType: "image/jpeg", data: b64 } }] }],
        generationConfig: { responseMimeType: "application/json", responseSchema: schema, temperature: 0.2 },
      }),
    });
    if (res.status === 429 || res.status === 500 || res.status === 503) { await sleep(8000 * (attempt + 1)); continue; }
    const body: any = await res.json();
    if (!res.ok) throw new Error(`${model}: ${res.status} ${body?.error?.message ?? ""}`);
    const v = JSON.parse(body.candidates[0].content.parts[0].text);
    return { ...v, ms: Math.round(performance.now() - t0) };
  }
  throw new Error(`${model}: still rate-limited`);
}

const images: string[] = [];
for (const it of set) {
  const r = await fetch(it.image, { headers: { "User-Agent": "ReBin-eval/0.1 (hackathon accuracy test)" } });
  images.push(Buffer.from(await r.arrayBuffer()).toString("base64"));
  await sleep(300);
}

// Results are kept per model, so one model can be re-run without the others.
const OUT = "public/eval/results-cloud.json";
const results: Record<string, unknown> = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")).results : {};
for (const model of models) {
  let right = 0, ms = 0;
  const rows: unknown[] = [];
  console.log(`\n${model}`);
  for (const [i, it] of set.entries()) {
    const v = await classify(model, images[i]);
    const ok = v.stream === it.stream;
    right += ok ? 1 : 0;
    ms += v.ms;
    rows.push({ label: it.label, expected: it.stream, got: v.stream, confidence: v.confidence, item: v.item, ms: v.ms });
    console.log(`${ok ? "✓" : "✗"} ${it.label.padEnd(22)} expected ${it.stream.padEnd(12)} got ${String(v.stream).padEnd(12)} ` +
      `${(v.confidence * 100).toFixed(0).padStart(3)}%  "${v.item}"  ${v.ms} ms`);
    await sleep(4000);
  }
  console.log(`${model}: ${right}/${set.length} right, ${Math.round(ms / set.length)} ms per item on average`);
  results[model] = { when: new Date().toISOString(), right, of: set.length, avgMs: Math.round(ms / set.length), rows };
  writeFileSync(OUT, JSON.stringify({ results }, null, 1));
}
