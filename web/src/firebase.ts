// Firebase bootstrap: App, App Check, Auth, Firestore, Remote Config, AI Logic.
import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { getAuth, signInAnonymously, type User } from "firebase/auth";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "firebase/firestore";
import { getRemoteConfig, fetchAndActivate, getValue } from "firebase/remote-config";
import { getAI, GoogleAIBackend } from "firebase/ai";
import { DEFAULT_RULES, type BinRules } from "./rules";

const env = import.meta.env;

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};

export const isConfigured = Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);

export const app = initializeApp(firebaseConfig);

// App Check is enforced for Firebase AI Logic. In local dev we use a debug token; the hosted build uses
// a reCAPTCHA Enterprise key. The debug token is dev-only: in a production build this block is dead
// code and the token never reaches the bundle (anyone holding it could skip App Check).
if (env.DEV && (env.VITE_APPCHECK_DEBUG_TOKEN || !env.VITE_RECAPTCHA_ENTERPRISE_KEY)) {
  (self as any).FIREBASE_APPCHECK_DEBUG_TOKEN = env.VITE_APPCHECK_DEBUG_TOKEN || true;
}
export const appCheck = initializeAppCheck(app, {
  provider: new ReCaptchaEnterpriseProvider(env.VITE_RECAPTCHA_ENTERPRISE_KEY || "debug-mode"),
  isTokenAutoRefreshEnabled: true,
});

// Offline-first Firestore: events written while the station is offline are queued
// on disk and synced when connectivity returns.
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

export const auth = getAuth(app);
export const ai = getAI(app, { backend: new GoogleAIBackend() });

// A station that signed in before keeps its identity with no network: wait for the saved session and
// only sign in when there isn't one (so the offline demo boots).
export async function ensureSignedIn(): Promise<User> {
  await auth.authStateReady();
  if (auth.currentUser) return auth.currentUser;
  return (await signInAnonymously(auth)).user;
}

// ---------- Remote Config: routing knobs + bin rules ----------
export type Settings = {
  city: string;
  rules: BinRules;
  classifyMode: "PREFER_ON_DEVICE" | "ONLY_ON_DEVICE" | "PREFER_IN_CLOUD" | "ONLY_IN_CLOUD";
  escalateBelow: number;          // confidence threshold for cloud escalation
  cloudFallbackModel: string;     // used when on-device is unavailable
  escalationModel: string;        // stronger model for hard items
  reportModel: string;            // compliance report
};

const defaults: Settings = {
  city: "delhi",
  rules: DEFAULT_RULES,
  classifyMode: "PREFER_ON_DEVICE",
  escalateBelow: 0.8,  // Nano said "wet, 70%" for brown packing paper in the first real test
  cloudFallbackModel: "gemini-3.5-flash-lite",
  // Escalation sends Nano's unsure items to a cloud model. flash-lite scored 25/25 in ~3 s; the stronger
  // gemini-3.5-flash allows ~20 requests a day on the free tier and took over a minute in testing. A
  // stronger model can be set in Remote Config: past 9 s the router falls back to the light one.
  escalationModel: "gemini-3.5-flash-lite",
  reportModel: "gemini-3.5-flash-lite",
};

export let settings: Settings = { ...defaults };

export async function loadSettings(): Promise<Settings> {
  const rc = getRemoteConfig(app);
  rc.settings.minimumFetchIntervalMillis = env.DEV ? 10_000 : 600_000;
  rc.defaultConfig = {
    city: defaults.city,
    bin_rules_json: JSON.stringify(defaults.rules),
    classify_mode: defaults.classifyMode,
    escalate_below: defaults.escalateBelow,
    cloud_fallback_model: defaults.cloudFallbackModel,
    escalation_model: defaults.escalationModel,
    report_model: defaults.reportModel,
  };
  try { await fetchAndActivate(rc); } catch (e) { console.warn("Remote Config fetch failed; using cached/defaults", e); }
  let rules = defaults.rules;
  try {
    const parsed = JSON.parse(getValue(rc, "bin_rules_json").asString()) as BinRules;
    rules = { ...defaults.rules, ...parsed, bins: { ...defaults.rules.bins, ...parsed.bins } };
  } catch { /* keep defaults */ }
  settings = {
    city: getValue(rc, "city").asString(),
    rules,
    classifyMode: getValue(rc, "classify_mode").asString() as Settings["classifyMode"],
    escalateBelow: getValue(rc, "escalate_below").asNumber(),
    cloudFallbackModel: getValue(rc, "cloud_fallback_model").asString(),
    escalationModel: getValue(rc, "escalation_model").asString(),
    reportModel: getValue(rc, "report_model").asString(),
  };
  return settings;
}
