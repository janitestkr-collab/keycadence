# KeyCadence

![KeyCadence — Bio-Adaptive Composure Typing Studio](docs/previews/cover-keycadence.png)

KeyCadence is a local-first desktop typing studio powered by the [Presage SmartSpectra Node SDK](https://smartspectra.presagetech.com/). It places keystrokes, typos, pulse baseline delta, chest breathing trace, and blink marks on one clock—and shows honestly when a signal is unmeasured—then isolates rough lines for exact same-span retries and pattern-only syntax drills.

| Proof | Verified Result | Source |
| --- | --- | --- |
| **Live SmartSpectra Webcam Run** | **`4` typos** (last at **`34.76 s`**), first stable pulse lock at **`36.68 s`** (**`+1.92 s` later**, **`83.6 bpm`** baseline, `+2.1 bpm` peak delta), **`0.0 s`** stable breath in a **`24.32 fps`** actual-average run (`30 fps` target, `1,126` frames), **`enableTelemetry: false`** | Recorded seated webcam run (Dec 20, 2026) |
| **Daily-Use Studio Scope** | **20** curated passages (`10` Prose + `10` TypeScript/Python/Rust/SQL) + **Custom Paste** (RAM only) + **Personal Syntax-Weakness Drills** (3 targeted drill lines + **Separate Check Line** + strict `schemaVersion: 1` pattern-only JSON) + **Paper / Obsidian** themes + **390px** mobile (`0px` overflow) | `public/passages.js`, `public/app.js` |
| **Offline Verification Suite** | **`84 / 84`** automated tests passing (`0` failures, `0` skips, `0` API credits) | `npm test` (`Node.js v24.18.0`) |

---

## Try It in 60 Seconds (Zero `npm install`, Camera, or Key Required)

Requires **Node.js 20+**. Launch the zero-dependency local studio offline without installing the native SDK or consuming session credits:

```sh
git clone https://github.com/needpair/keycadence.git
cd keycadence
npm run start:offline
```

1. **Open `http://127.0.0.1:4317`** — pick **Prose**, **Code**, or **Custom**, choose **Passage / 45s / 60s / Zen**, and start typing on the first keypress (press **Enter** after 20+ characters to finish early).
2. **Scrub or Play the 3-Lane Session Replay** — click **Play** (`Space`, `1×`/`2×`) or jump straight to any crimson typo dot or amber breath-hold band on one shared timeline.
3. **Click `Drill Rough Phrase` or open `Patterns`** — isolate the exact rough span for a 100%-completed Attempt 2 comparison in RAM (speed/WPM is withheld across Replay headline, stat strip, timeline, history, and delta if multi-char synthetic input occurs), or review recurring syntax typo categories (`parentheses`, `braces`, `brackets`, `arrows_ops`, `colons_semicolons`, `quotes`), run **3 targeted drill lines + 1 Separate Check Line**, and optionally export/import strict pattern-only JSON (`schemaVersion: 1`, integer counts only—zero source code, keys, timestamps, IDs, or biometrics; importing replaces the active baseline cleanly so re-importing never doubles counts, and only the 3+1 pattern-drill attempts stay excluded from baseline export totals while normal sprints and same-line retries still update your session baseline). `Clear Session Data` wipes RAM runs, custom text, keystroke buffers, hidden replay elements, and pattern stats, and uses a monotonic `clearEpoch` guard to discard delayed sprint completions and pending async pattern-file reads from before the clear.

While the offline server is running, inspect offline **Sample Preview** states directly (offline synthetic replay preview — live engine runs when you type; camera controls stay disabled; starting any user-authored action such as **Try this line now (Keyboard)** or **Custom** exits Sample Preview cleanly and removes the preview badge):
- Breath-hold aura & horizon: `http://127.0.0.1:4317/?preview=tension`
- 3-Lane Obsidian/Paper Session Replay (`20.6s` hold start → `24.8s` bracket `(` typo [`4.2s` lead] → `26.2s` pulse peak [`+3.8 bpm`] → `26.8s` hold end [`6.2s` total hold] → `29.4s` exhale reset): `http://127.0.0.1:4317/?preview=replay`
- Pre-flight baseline lock: `http://127.0.0.1:4317/?preview=calibrating`
- Consent sheet preview: `http://127.0.0.1:4317/?preview=consent`

---

## Studio Interface

### Warm Paper Studio — Eye-Level Typing & Breath Horizon *(Sample Preview, Offline)*
![Paper Studio Live Typing and Breath Horizon](docs/previews/paper-studio-live.png)

### Obsidian Studio — 3-Lane Session Replay & Rough Phrase Drill *(Sample Preview, Offline)*
![Obsidian 3-Lane Session Replay](docs/previews/obsidian-replay.png)

### Explicit Consent Sheet & Responsive 390px Mobile Layout
| Camera Session Consent *(Sample Preview, Offline)* | Mobile 390px Layout *(Live Keyboard-Only Mode)* |
| :---: | :---: |
| ![Camera Consent Sheet](docs/previews/consent-sheet.png) | ![Mobile 390px Live Keyboard-Only Mode](docs/previews/mobile-390.png) |

---

## Enable Live SmartSpectra Camera Signals

Stop the offline server first. A desktop webcam and a Presage developer key are required (`@smartspectra/node-sdk@3.5.0`, pinned).

1. Install dependencies and configure your local key (never committed):
   ```sh
   npm install
   cp .env.example .env
   # Add PRESAGE_API_KEY=... inside .env
   ```
2. Launch `npm start` and open `http://127.0.0.1:4317`.
3. Click **Enable Camera**, review the consent dialog, check the opt-in box, and select **Start Camera Session**.
4. Center your face and shoulders inside the **Pre-Flight Alignment & Baseline Lock** strip (`12 s` pulse · `30 s` chest breath; zero numbers are fabricated before `stable: true`), or click **Type now (skip calibration)** to begin typing immediately while calibration finishes quietly.
5. Press **Esc** or click **Stop Camera** anytime for bounded hardware release (`stopAsync()` + `destroy()`).

---

## Architecture & Human-Signal Pipeline

KeyCadence separates hardware capture, signal analysis, HTTP/SSE transport, and rendering into four zero-framework modules with zero external font CDNs:

```text
Webcam (640x480 @ 30fps target)
   └─► src/sdk-worker.cjs       Isolated Node child process (@smartspectra/node-sdk@3.5.0,
                                breathingMetrics + cardioMetrics + faceMetrics,
                                enableTelemetry: false, closed 5-code error allowlist,
                                optional 160x90 mirrored loopback preview gated on visibility)
          └─► src/composure-engine.js  Rolling personal pulse baseline, >=6.0s flat breath-hold
                                       detector (or >=3.0s with >=+6 bpm pulse lift), smooth
                                       downward exhale clearance, >=1.5s sustained gate on
                                       low-FPS ValidationCode 11, instant zero-debounce
                                       invalidation on severe faults (codes 1, 2, 5, 6)
                 └─► src/server.js     Loopback single-owner SSE stream, 300s session limit
                                       (30s breath warmup; configurable up to 900s via MAX_CAMERA_SESSION_MS),
                                       heartbeat lease + Esc hardware teardown
                        └─► public/app.js  Paper/Obsidian dual theme, 60fps GPU caret & ochre
                                           aura, Breath Horizon, 3-Lane Session Replay,
                                           full-span Rough Phrase Drill, Syntax-Weakness
                                           Drills & 5-sprint transient RAM history rail
```

### Recorded Live Webcam Run (Dec 20, 2026) & What It Drove

When I first ran KeyCadence against a live webcam at the SDK's `1280×720` default under a `54 s` budget, two concrete limits appeared immediately: the session averaged **`24.32 fps`** against the `30 fps` target, stable pulse locked at **`36.68 s`** (`+1.92 s` *after* the fourth typo at `34.76 s`), and chest breathing logged **`0.0 s`** of stable trace before the budget ended. Those measurements directly drove the `640×480 @ 30fps` target profile, `300 s` session limit (`30 s` breath warmup), `1.5 s` sustained low-FPS window, and Pre-Flight Baseline Lock strip built for the next live capture. No claim is made yet that live camera cues improve typing accuracy.

| Metric | Observed Measurement (Dec 20, 2026) |
| --- | --- |
| **Pulse (Live SDK)** | First stable lock at `40.29 s` camera clock (`36.68 s` sprint clock — **`+1.92 s` after typo #4** at `34.76 s`); **`83.6 bpm`** final adaptive baseline; **`+2.1 bpm`** peak relative delta at `37.32 s` (relative to the evolving baseline at sample time, not added onto `83.6`) |
| **Camera Stream (Dual Clock)** | Full camera session: **`24.32 fps`** actual average (`30 fps` target) across `46.26 s` (**`1,126`** sent, `11` dropped, `518 / 1,126` = `46%` aligned) · Frozen at sprint end: **`23.93 fps`** across `42.72 s` (**`1,023`** sent, `42%` aligned) |
| **Prose Sprint & Blinks** | `41.8 s`, `30 WPM`, `98.0%` accuracy, **`4` typos** (`4.57`, `11.15`, `30.34`, **`34.76 s`**); `5` blink events (`14.329 s` valid obs, `7.212 s` max continuous span `< 8 s` rate threshold → rate kept `null`) |
| **Breathing Trace** | **`0.0 s`** stabilized chest breath trace (warm-up timer reached `30s / 30s` without locking under `1280×720` / `54 s` cap) → drove `640×480 @ 30fps` target, `1.5 s` low-FPS gate, `300 s` session limit (`30 s` breath warmup), and Pre-Flight Lock for next live capture |
| **Privacy & Release** | `enableTelemetry: false`, `rawVideoStored: false`, `rawTextStored: false`, bounded hardware release confirmed (`57.89 s` wall clock including startup & stop confirmation) |

---

## Consent and Data Handling

- **Explicit Opt-In & Video-Only:** Camera hardware starts off on every launch and opens only after explicit checkbox opt-in. Audio/microphone capture is never requested.
- **Local In-Memory Processing & Telemetry Off:** Video frames stay strictly in local RAM inside `src/sdk-worker.cjs` with `enableTelemetry: false` per [Presage Telemetry & Privacy Controls](https://smartspectra.presagetech.com/docs/telemetry-and-privacy). Your server-side `PRESAGE_API_KEY` never reaches the browser and is used solely for Presage session authentication/credit accounting on start.
- **Zero Raw Media or Text Storage:** Neither raw video frames nor typed passage characters are persisted to disk (`rawVideoStored: false`, `rawTextStored: false`). Derived timing metrics and the 5-sprint history live strictly in transient RAM until you click **Clear Session Data** or stop the local server (optional downloaded JSON files stay on disk until you delete them).
- **Bounded Teardown Control & Zero Cloud AI:** Press **Esc** or click **Stop Camera** to send a bounded `stopAsync()` + `destroy()` teardown request (verified in offline lifecycle tests and the Dec 20 local run; live release awaits worker confirmation and surfaces an explicit error banner if teardown fails). Static and offline checks verify zero calls to external AI services, analytics endpoints, or remote font hosts.

---

## Verify Locally

```sh
npm test
```

Runs **84 automated offline tests** (`test/composure-engine.test.js`, `test/lifecycle-and-privacy.test.js`, `test/replay-live-wiring.test.js`, `test/server-sse.test.js`, `test/studio-polish-regressions.test.js`) covering honest calibration and unmeasured breath-coverage gating (summary, delta, desktop breath graph, and zero-typo captions), pre-input `charIndex` round-trip alignment with `ComposureEngine`, 100% full-span retry completion, paste blocking & multi-char synthetic input `Speed: Withheld` suppression across Replay headline, top stat strip, SVG timeline, scrub readout, RAM history, and delta, synthetic offline preview internal clock parity (`20.6s` hold / `24.8s` bracket typo / `26.2s` `+3.8 bpm` pulse peak / `26.8s` hold end / `29.4s` exhale trough), breath-hold & smooth exhale detection, `ValidationCode` handling, camera lifecycle & `Esc` teardown across open modals, single-owner SSE isolation, curated passage cycling, dual-theme ARIA state, Session Replay & multi-line span comparison, personal syntax-weakness detection, 3-line targeted drills + Separate Check Line comparison (same minimum-sample gate for recommendation & comparison), strict `schemaVersion: 1` pattern-only JSON active-baseline replacement import (zero same-session doubling) & 3+1 pattern-drill-excluded baseline export, exiting Sample Preview on all user-authored entry points (including direct Custom paste), complete RAM/DOM wipe + monotonic `clearEpoch` guard against delayed async sprint completions and delayed `file.text()` imports, mobile soft-keyboard input bridging, and zero internal/CDN leaks.

---

## Scope and License

KeyCadence is a desktop typing cadence and comfort studio—it is not a medical device and makes no diagnosis, clinical, or treatment claims.
Project code is released under the [MIT License](LICENSE); `@smartspectra/node-sdk@3.5.0` remains subject to Presage's SDK license terms.
