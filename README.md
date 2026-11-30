# ReBin ♻ a smart meter for trash

**ReBin clips onto any dustbin and logs every item that goes in: what it is, which of the four waste
streams it belongs to, and whether it went into the wrong bin. Gemini Nano decides on-device by default;
the cloud is called only when it has to be.**

**Live:** [rebin-meter.web.app](https://rebin-meter.web.app) (bin station) ·
[dashboard](https://rebin-meter.web.app/display.html) ·
[accuracy test](https://rebin-meter.web.app/eval.html)

## Why

Since 1 April 2026, India's **Solid Waste Management Rules, 2026** require everyone to separate waste at
source into four streams (wet, dry, sanitary and special care). **Bulk waste generators** (hostels,
campuses, offices and large housing societies) carry extended responsibility for their waste, and the rules
call for online tracking of the waste chain. But nobody measures what actually goes into each bin.
Registers are filled in by hand, and a single wrong item (a chips packet in the wet bin, a battery in the
dry bin) can spoil a whole batch of compost or recyclables.

## What it does

A ReBin camera hangs over a bin and is told which stream that bin is for. Then, with no button to press:

1. **It notices each drop.** It watches the camera feed for motion followed by a still scene with something
   new in it, tells drops from items being taken out, and crops around the new item
   ([web/src/motion.ts](web/src/motion.ts), unit-tested). The camera then takes a 1024×768 photo of it.
2. **Gemini decides which stream the item belongs to**, on-device by default.
3. **It checks the bin.** The right bin gets a chime. A wrong bin is confirmed by the cloud, then gets a
   red screen and, out loud, *"Wrong bin. Chips packets are dry waste."* Batteries and medicines get
   handling advice.
4. **It logs the item** (item, stream, estimated grams, wrong bin or not, where the AI ran) to Firestore,
   with no photos stored.
5. **The manager's dashboard** shows kg per stream today, the wrong-bin rate, the most common mistakes, a
   live feed, and a weekly report written in the cloud.

## Firebase AI Logic hybrid inference

Every model call goes through the Firebase AI Logic Web SDK (`firebase/ai`), routed by
[web/src/ai.ts](web/src/ai.ts):

| Tier | When | How | Why |
|---|---|---|---|
| **1. On-device** | Every drop, on a hub with Gemini Nano (desktop Chrome) | `PREFER_ON_DEVICE` | A busy bin sees hundreds of items a day: on-device costs nothing per item, **photos of people's trash never leave the building**, and it keeps working in a basement with no network |
| **2. Cloud fallback** | The device has no Nano (the manager's phone) | The same call; Firebase falls back automatically | One code path everywhere |
| **3. Cloud escalation** | Nano says `unknown`, is below the confidence threshold, or says the item is in the wrong bin, and we're online | `ONLY_IN_CLOUD` with a 9 s limit; a stronger model can be set in Remote Config, and falls back to the light one if it's slow, overloaded or out of quota | Hard items get a second opinion without freezing the bin |
| Weekly report | On demand | `PREFER_IN_CLOUD`, falling back to Nano offline | Reasoning over a week of events |

Both paths use **structured output** with the same schema (`responseConstraint` on-device, `responseSchema`
in the cloud). Every result carries its `inferenceSource`, and the station shows a **routing trace**
explaining why each path was taken.

### Accuracy

25 everyday items, each photo labelled with its stream ([web/public/eval/set.json](web/public/eval/set.json),
photos from Wikimedia Commons, credited on the test page). Cloud models are scored by
`npm run eval:cloud`, with the app's own prompt, schema and App Check. Gemini Nano is scored in Chrome on
the hub at [/eval.html](https://rebin-meter.web.app/eval.html).

| Model | Role | Right | Time per item |
|---|---|---|---|
| gemini-3.5-flash-lite | cloud fallback | **25/25** (two runs) | ~3.1 s |
| Gemini Nano | on-device (RTX 5050 laptop) | score it on any hub at [/eval.html](https://rebin-meter.web.app/eval.html) | ~5 s |

Cloud results: [web/public/eval/results-cloud.json](web/public/eval/results-cloud.json). These are clear,
well-lit photos; a real bin is harder (other waste, shadows, hands), and that is what escalation is for.

### On a real bin

The first afternoon with the camera over a cardboard-box bin found seven problems that the photo set
didn't. Each one is fixed in the code:

| What happened | Fix |
|---|---|
| The first drop took 80 s: Nano loading onto the GPU, then a cloud model "thinking" | Nano warms up when the station opens; every cloud call gives up after 9 s |
| In a dim bin, camera grain read as constant movement, so drops never fired | Frames are averaged when shrunk, and isolated specks are ignored |
| *Scan now* answered "cardboard": the bin was a cardboard box | The prompt says the bin isn't the item; scans crop to what's new |
| Nano called brown packing paper "organic, 70%" and a ribbon cable "paper strip, 85%" from soft 640×480 crops | Drops are spotted on the stream, then classified from a 1024×768 photo; escalation below 80% |
| A false "wrong bin!" is worse than a slow answer | Every wrong-bin call from Nano gets a cloud second opinion before anyone is warned |
| Lifting an item out revealed the liner, logged as "tissue" or "sanitary pad" | The detector remembers the bin before each drop: going back to that state is a removal |
| A floppy courier bag was counted 7 times as it settled | Same spot and same stream within 20 s is the same item |

After the fixes, every item dropped in the session was classified correctly: packing paper, cardboard and
courier bags as dry, and a medicine strip as special care.

**Why on-device first also protects the cloud.** On a free-tier project, the stronger cloud model
(gemini-3.5-flash) allows about 20 requests a day (testing used them up in minutes) and took over a minute
per answer under load. A bin that sent every drop to the cloud would run out before lunch, or keep people
waiting. So Nano decides by default (about 5 s per item on the RTX 5050 laptop, once warmed up when the
station opens), escalation goes to `gemini-3.5-flash-lite` (25/25, about 3 s), and every cloud call has a
9-second limit after which the station keeps the answer it has.

## Other Firebase products

- **App Check** with **reCAPTCHA Enterprise** on the hosted site (AI Logic enforces it); debug tokens only in
  local dev, and never in a production build.
- **Firestore** with an offline-persistent cache: a station that loses its network keeps logging and syncs
  later. Security rules validate every write ([firestore.rules](firestore.rules)).
- **Remote Config**: routing knobs (`classify_mode`, `escalate_below`, model names) and the bin names,
  colours and notes (`bin_rules_json`), so a site can change them without a release.
- **Authentication**: anonymous sign-in, so every write is attributed.
- **Hosting**: the station, dashboard and accuracy test.

## Hardware

```
 ReBin camera (over the bin)                      Hub: any PC with Chrome
 ESP32-S3 + OV3660 camera ── USB (Web Serial) ──▶  drop detection + Gemini Nano ──▶ Firestore
 1.8" screen · speaker      ◀── what to show ───   (cloud when needed)               │
                                                                                    ▼
                                                                  Manager dashboard (any phone)
```

- **ReBin camera** ([firmware/](firmware/)): an ESP32-S3 camera board streams frames over USB, so no Wi-Fi
  setup and no server, and it shows and plays whatever the station page tells it. Wiring is plug-in jumper
  wires only: [docs/wiring.md](docs/wiring.md).
- **Hub**: Chrome on a PC the site already has. It runs Gemini Nano where the hardware allows and uses the
  cloud where it doesn't.

No hardware? The station works with a webcam or an uploaded photo.

## Run it

```bash
cd web
cp .env.example .env.local   # your Firebase web config
npm install
npm run dev                  # http://localhost:5173 (station), /display.html, /eval.html
npm test                     # drop-detector tests
npm run eval:cloud           # cloud accuracy run (needs an App Check debug token)
```

Firebase setup:
1. Create a project and add a Web app. Copy its config into `web/.env.local`.
2. **AI Logic**: enable the Gemini Developer API.
3. **App Check**: register the web app with reCAPTCHA Enterprise. For local dev, add a debug token under
   *App Check → Manage debug tokens* and set it as `VITE_APPCHECK_DEBUG_TOKEN`.
4. **Authentication**: enable the Anonymous provider.
5. **Firestore**: create the database, then `firebase deploy --only firestore:rules`.
6. Optional, **Remote Config**: override the parameters listed in [web/src/firebase.ts](web/src/firebase.ts).

On-device inference needs desktop Chrome with Gemini Nano (check `chrome://on-device-internals`). Without
it, everything still works through cloud fallback.

## Limits

- Weights are **estimated from the photo** by the model, not measured. A load cell under the bin is the
  next step.
- The station is mounted on one bin and judges one item at a time. Two items dropped together are judged
  as one.
- ReBin's reports are internal monitoring, not a legal filing.

## License

[Apache 2.0](LICENSE)
