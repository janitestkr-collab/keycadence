# KeyCadence

![KeyCadence — Bio-Adaptive Composure Typing Studio](docs/previews/cover-keycadence.png)

KeyCadence is a local-first desktop typing studio powered by the [Presage SmartSpectra Node SDK](https://smartspectra.presagetech.com/). It places keystrokes, typos, pulse baseline delta, chest breathing trace, and blink marks on one clock—and shows honestly when a signal is unmeasured—then isolates rough lines for exact same-span retries and pattern-only syntax drills.

| Proof | Verified Result | Source |
| --- | --- | --- |
| **Live SmartSpectra Webcam Run** | **`4` typos** (last at **`34.76 s`**), first stable pulse lock at **`36.68 s`** (**`+1.92 s` later**, **`83.6 bpm`** baseline, `+2.1 bpm` peak delta), **`0.0 s`** stable breath in a **`24.32 fps`** actual-average run (`30 fps` target, `1,126` frames), **`enableTelemetry: false`** | Recorded seated webcam run (Dec 20, 2026) |
| **Daily-Use Studio Scope** | **20** curated passages (`10` Prose + `10` TypeScript/Python/Rust/SQL) + **Custom Code & `git diff` Line Picker** (strips headers/`-` lines while preserving `++count;` increment hunks, normalizes tabs & auto-indents without false indent typos, RAM only) + **Multi-Language Syntax-Weakness Drills** (`4` languages × `2` nesting depths × `6` categories, unique prompt-ID tracking with `Review` and cross-session `Repeat after withheld` tags, **3-Column Proof Panel** separating `Total Typos` vs category misses and `different lines` vs `improved` counts, strict integer-only Pattern JSON + `Export Schema v1 (Counts Only)`) + **Adaptive Breath-Hold Sensitivity (`4s / 6s / 8s`)** + **Paper / Obsidian** matte themes (`4` a11y modes) + **390px** mobile (`0px` overflow) | `public/passages.js`, `public/app.js`, `src/composure-engine.js` |
| **Zero-Leak Local Privacy** | `enableTelemetry: false`, `rawVideoStored: false`, `rawTextStored: false`, `Esc` requests bounded camera stop, `Clear Session Data` wipes RAM & DOM, zero external font CDNs or cloud AI calls | `src/sdk-worker.cjs`, `src/server.js`, `public/app.js` |

---

## Try It in 60 Seconds (Zero `npm install`, Camera, or Key Required)

Requires **Node.js 20+**. Launch the zero-dependency local studio offline without installing the native SDK or consuming session credits:

```sh
git clone https://github.com/janitestkr-collab/keycadence.git
cd keycadence
npm run start:offline
```

1. **Open `http://127.0.0.1:4317`** — pick **Prose**, **Code**, or **Custom** (paste any paragraph, indented code snippet, or raw `git diff` — file headers and `-` deletions strip automatically while hunk-aware parsing preserves added lines like `+++count;` → `++count;` so you can pick **1–3 exact lines**, with tab normalization and auto-indent preventing false indentation typos while keeping native `Tab` focus non-trapping), choose **Passage / 45s / 60s / Zen**, and start typing on the first keypress (press **Enter** after 20+ characters to finish early).
2. **Scrub or Play the 3-Lane Session Replay** — click **Play** (`Space`, `1×`/`2×`), click **Jump to Overlap** when a breath hold overlaps a typo (`Exhale auto-clear` vs `Manual clear` explicitly tagged), or jump straight to any crimson typo dot or amber breath-hold band on one shared timeline.
3. **Review the 3-Column Proof Panel & open `Patterns`** — Replay separates **1 · Same-Line Retry** (`Total Typos` strictly separated from category misses such as `Parens: 0/4 → 0/4` vs `1/4 → 0/4`, pinned cleanly across all Replay views with a `View Retry` jump button once a retry exists in RAM), **2 · Unseen Check Line** (`This check line` framing — withholding multi-char input from live WPM and from earning `Improved`, persisting withheld prompt keys across sessions in standard exports so retrying a withheld prompt stays tagged `Repeat after withheld — not first-sight`, tagging repeated prompts after exhausting a 4-prompt bank as `Review run (already seen)`, and reporting `different lines run` separately from `independent check lines improved`), and **3 · Multi-Session Return** (`different lines · improved` shown separately alongside the next prompt cursor). Inside **Patterns**, switch across **4 languages (`TypeScript`, `Python`, `Rust`, `SQL`)** and **2 nesting depths (`Standard` / `Deep`)**, pick any category directly or follow the top recommendation, inspect the multi-session trend sparkline (shown once `>= 2` check runs exist), and export/import strictly integer-only `schemaVersion: 1` Pattern JSON (no floating-point fields — percentages are recomputed on read; v1.7 reads `v1.1–v1.6` files seamlessly, stores optional integer-only `progression` with up to 8 check runs, deterministic prompt IDs, `nextCheckIndex`, and `withheldPromptKeys`, and provides **`Export Schema v1 (Counts Only)`** for strict `v1.1–v1.3` validators; no source code, raw keys, timestamps, biometrics, or auto disk writes, and no personal identifiers; reimporting replaces the active baseline cleanly so re-importing never doubles counts, and only the 3+1 pattern-drill attempts stay excluded from baseline export totals). `Clear Session Data` wipes RAM runs, pinned retry references, custom text, diff line pickers, keystroke buffers, hidden replay elements, pattern stats, withheld prompt keys, and progression cursors, and uses a monotonic `clearEpoch` guard to discard delayed sprint completions and pending async pattern-file reads from before the clear.

While the offline server is running, inspect offline **Sample Preview** states directly (offline synthetic replay preview — **Try this line with your keyboard. Camera stays off.** Starting any user-authored action such as **Try this line now (Keyboard)** or **Custom** exits Sample Preview cleanly and removes the preview badge):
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
3. Click **Enable Camera**, review the consent dialog (including **Personal Breath-Hold Sensitivity: `4s Sensitive / 6s Default / 8s Deep Focus`** in RAM and the **Live Webcam Pre-Flight Readiness** panel), check the opt-in box, and select **Start Camera Session**.
4. Center your face and shoulders inside the **Pre-Flight Alignment & Baseline Lock** strip (`12 s` pulse · `30 s` chest breath; zero numbers are fabricated before `stable: true`), or click **Type now (skip calibration)** to begin typing immediately while calibration finishes quietly (gracefully falling back to **Keyboard-only · Breath Unmeasured** if breath signal is absent).
5. Press **Esc** or click **Stop Camera** anytime to send a bounded `stopAsync()` + `destroy()` teardown request (live release awaits worker confirmation and surfaces an explicit error banner if teardown fails).

---

## Architecture & Human-Signal Pipeline

KeyCadence separates hardware capture, signal analysis, HTTP/SSE transport, and rendering into four zero-framework modules with zero external font CDNs:

```text
Webcam (640x480 @ 30fps target)
   └─► src/sdk-worker.cjs       Isolated Node child process (@smartspectra/node-sdk@3.5.0,
                                breathingMetrics + cardioMetrics + faceMetrics,
                                enableTelemetry: false, closed 5-code error allowlist,
                                optional 160x90 mirrored loopback preview gated on visibility)
          └─► src/composure-engine.js  Rolling personal pulse baseline, configurable 4s/6s/8s
                                       flat breath-hold detector (or early cue with >=+6 bpm pulse
                                       lift), smooth downward Exhale auto-clear vs Manual clear,
                                       >=1.5s sustained gate on low-FPS ValidationCode 11, instant
                                       zero-debounce invalidation on severe faults (codes 1, 2, 5, 6)
                 └─► src/server.js     Loopback single-owner SSE stream, /api/session/settings
                                       (RAM-only 4s/6s/8s sensitivity), 300s session limit
                                       (30s breath warmup; configurable up to 900s via MAX_CAMERA_SESSION_MS),
                                       heartbeat lease + bounded Esc hardware teardown
                        └─► public/app.js  Architectural Matte Paper/Obsidian dual theme (4 a11y
                                           modes), git diff + 4-lang code picker with 0 false
                                           indent typos, 60fps GPU caret & ochre aura, Breath
                                           Horizon, 3-Lane Replay + Jump-to-Overlap, 3-Column Proof
                                           Panel, 4-Lang/2-Depth Syntax Drills & 5-sprint RAM rail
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

Runs **95 / 95 automated offline tests** (`0` failures, `0` skips, no API credits; Node.js v24 across `test/composure-engine.test.js`, `test/lifecycle-and-privacy.test.js`, `test/replay-live-wiring.test.js`, `test/server-sse.test.js`, and `test/studio-polish-regressions.test.js`):

- **Signal honesty & camera lifecycle:** calibration gating (`stable: true`), unmeasured breath-coverage fallback (summary, delta, desktop breath graph, and zero-typo caption), `4s / 6s / 8s` breath-hold sensitivity via `ComposureEngine` & `/api/session/settings`, `Exhale auto-clear` vs `Manual clear`, `ValidationCode` debouncing, single-owner SSE isolation, and bounded `Esc` teardown across open modals.
- **Typing integrity & `git diff` editor flow:** pre-input `charIndex` round-trip alignment, 100% full-span retry completion, paste & multi-char burst suppression (`liveWpm`, Replay, and Separate Check Line), hunk-aware `git diff` parsing (`+++count;` → `++count;`), and Tab/Enter auto-indent across TS/Python/Rust/SQL with WCAG non-trapping `Tab`.
- **Cross-session Pattern JSON & Proof Panel:** 4-language × 2-depth drill bank, unique integer prompt-ID tracking (`Review run (already seen)` on cycle #5), cross-session persisted `withheldPromptKeys` (retrying a withheld prompt stays tagged `Repeat after withheld — not first-sight` without inflating independent improvements), separated `Total Typos` vs category misses + pinned `View Retry`, separated `different lines` vs `improved` counts in Columns #2–#3, recursively verified strict integer-only exports (`0` floats) plus `Export Schema v1 (Counts Only)` for v1.1–v1.3 validators, and legacy import handling.
- **Privacy, accessibility & synthetic preview parity:** complete RAM/DOM wipe with monotonic `clearEpoch` guard on delayed completions and async `file.text()` imports, synthetic offline preview clock parity (`20.6s` hold / `24.8s` typo / `26.2s` `+3.8 bpm` / `29.4s` exhale), dual-theme ARIA state, mobile soft-keyboard bridging, and automated checks for forbidden paths or external font CDNs.

---

## Scope and License

KeyCadence is a desktop typing cadence and comfort studio—it is not a medical device and makes no diagnosis, clinical, or treatment claims.
Project code is released under the [MIT License](LICENSE); `@smartspectra/node-sdk@3.5.0` remains subject to Presage's SDK license terms.
