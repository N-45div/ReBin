# ReBin ♻ — a waste-sorting station built from e-waste

**ReBin tells you which bin your trash goes in — privately, offline, for free — using on-device Gemini Nano, and only calls the cloud when it has to.**

In India, the biggest thing that keeps recycling from working is that waste isn't separated at source: one food-soiled packet in the dry bin can ruin a whole batch of recyclables. ReBin is a talking bin station for housing societies, campuses and offices. Hold an item up to the camera and it says, out loud, which bin it goes in and how to prep it ("PET bottle — rinse it, then the blue bin").

The station itself is built from hardware people already have: an ESP32 camera board, a laptop, and a **2016 Galaxy J7 Prime** rescued from a drawer as the bin-side display.

## How it uses Firebase AI Logic hybrid inference

All AI runs through the Firebase AI Logic Web SDK (`firebase/ai`). Each scan goes through a three-tier router ([web/src/ai.ts](web/src/ai.ts)):

| Tier | When | Mode | Why |
|---|---|---|---|
| **1. On-device** | Every scan, on a device with Gemini Nano (Chrome desktop) | `PREFER_ON_DEVICE` | A camera at a bin sees people's faces, so images stay on the device. Scanning all day is free. Works offline. |
| **2. Cloud fallback** | The device has no Nano (for example the J7 Prime) | same call: Firebase falls back automatically | The same code runs everywhere, so no user is left out. |
| **3. Cloud escalation** | On-device answer is `unknown` or below the confidence threshold, and we're online | `ONLY_IN_CLOUD` with a stronger model | Hard items (Tetra Pak, blister packs, tube lights) get a second opinion. |
| Weekly report | On demand | `PREFER_IN_CLOUD` | Heavy reasoning over many events. Falls back to Nano when offline. |

Each response's `inferenceSource` is shown in the UI along with a **routing trace** explaining *why* each path was taken. Classifications use **structured JSON output** on both paths (`responseConstraint` on-device, `responseSchema` in the cloud).

### Other Firebase products
- **App Check**: required for AI Logic (reCAPTCHA Enterprise in production, debug tokens in dev).
- **Remote Config**: routing knobs (`classify_mode`, `escalate_below`, model names) and **city segregation rules** (`city_rules_json`). Bengaluru, Indore and Pune use different bin systems, so a station switches cities without a new release.
- **Firestore**: scan events with an offline-persistent cache, so a station that loses internet keeps logging and syncs later. Live stats drive the J7 display.
- **Authentication**: anonymous sign-in, so every write is attributed (enforced in [firestore.rules](firestore.rules)).

## Hardware

```
ESP32-S3 camera board ──USB (Web Serial)──▶ Laptop Chrome ──▶ Firebase AI Logic
  camera · mic · speaker                     Gemini Nano on GPU     ├─ on-device (Nano)
  button → snap → JPEG                                              └─ cloud Gemini
                                                    │
                                                    ▼ Firestore (realtime)
                                  Galaxy J7 Prime (2016) display: big bin colour + stats,
                                  scans with its own camera through cloud fallback
```

- **ESP32-S3** ([firmware/](firmware/)): captures JPEG frames, streams them over USB to Chrome via the Web Serial API (no WiFi or server needed), and plays a per-category chime on its speaker.
- **Laptop**: Chrome runs Gemini Nano on the GPU.
- **Galaxy J7 Prime**: runs the display page ([web/display.html](web/display.html)).

No hardware? The hosted app works with a webcam or an uploaded photo.

## Run it

```bash
cd web
cp .env.example .env.local   # fill in your Firebase web config
npm install
npm run dev                  # http://localhost:5173 (station) and /display.html
```

Firebase setup:
1. Create a project and add a Web app. Copy its config into `web/.env.local`.
2. **AI Logic**: enable the Gemini Developer API.
3. **App Check**: register the web app with reCAPTCHA Enterprise. For local dev, run once, copy the debug token from the browser console into *App Check → Manage debug tokens*, and set it as `VITE_APPCHECK_DEBUG_TOKEN`.
4. **Authentication**: enable the Anonymous provider.
5. **Firestore**: create the database, then run `firebase deploy --only firestore:rules`.
6. Optional: **Remote Config**: add the parameters listed in [web/src/firebase.ts](web/src/firebase.ts) to override the defaults.

On-device inference needs desktop Chrome 139+ with Gemini Nano. Check `chrome://on-device-internals`. Without it, everything still works through cloud fallback.

## License

[Apache 2.0](LICENSE)
