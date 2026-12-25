'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ComposureEngine,
  VALIDATION_GUIDANCE,
  mapValidationCode,
} = require('../src/composure-engine');
const {
  UNAVAILABLE_METRIC_IDS,
  buildSdkConfig,
  encodeDownsampledMirroredBmp,
  scrubSecret,
} = require('../src/sdk-worker.cjs');

test('Honest calibration gating: never exposes pulse or breath vitals before stable: true', () => {
  const t0 = 100000;
  const engine = new ComposureEngine({ nowMs: t0 });
  engine.startCameraSession(t0);

  // Feed unstable pulse and unstable breathing rate at t=4s
  const snap1 = engine.ingestMetrics(
    {
      cardio: { pulseRate: [{ value: 72, confidence: 20, stable: false }] },
      breathing: {
        rate: [{ value: 14, confidence: 30, stable: false }],
        upperTrace: [{ value: 0.2, stable: false }],
      },
    },
    t0 + 4000
  );

  assert.equal(snap1.state, 'calibrating');
  assert.equal(snap1.calibration.isCalibrating, true);
  assert.equal(snap1.vitals.baselineBpm, null);
  assert.equal(snap1.vitals.pulseDeltaBpm, null);
  assert.equal(snap1.vitals.breathRateBpm, null);

  // Feed stable pulse at t=13s -> locks baseline and exits calibrating
  const snap2 = engine.ingestMetrics(
    {
      cardio: { pulseRate: [{ value: 64.0, confidence: 82, stable: true }] },
    },
    t0 + 13000
  );
  assert.equal(snap2.state, 'calm');
  assert.equal(snap2.calibration.pulseStable, true);
  assert.equal(snap2.vitals.baselineBpm, 64.0);
  assert.equal(snap2.vitals.pulseDeltaBpm, 0.0);
});

test('Breath-hold flatline detector (>= 6s) triggers tension, and live exhale descent clears automatically', () => {
  const t0 = 200000;
  const engine = new ComposureEngine({ nowMs: t0 });
  engine.startCameraSession(t0);

  // Establish baseline pulse (64 bpm) and normal oscillating upperTrace (t=0..10s)
  engine.ingestMetrics(
    { cardio: { pulseRate: [{ value: 64, confidence: 85, stable: true }] } },
    t0 + 1000
  );

  for (let s = 1; s <= 10; s += 0.5) {
    const val = Math.sin((s * Math.PI * 2) / 4.4);
    engine.ingestMetrics(
      { breathing: { upperTrace: [{ value: val, stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }
  assert.equal(engine.state, 'calm');

  // Inject flatline upperTrace from t=11s..18.5s (7.5s flat hold >= 6.0s threshold)
  for (let s = 11; s <= 18.5; s += 0.5) {
    const flatVal = 0.28 + Math.sin(s * 7) * 0.015;
    engine.ingestMetrics(
      {
        cardio: { pulseRate: [{ value: 72.4, confidence: 88, stable: true }] },
        breathing: { upperTrace: [{ value: flatVal, stable: true, tSec: s }] },
      },
      t0 + s * 1000
    );
  }

  const tensionSnap = engine.getSnapshot(t0 + 18500);
  assert.equal(tensionSnap.state, 'tension');
  assert.ok(tensionSnap.vitals.breathHoldSec >= 6.0, `Expected >=6s hold, got ${tensionSnap.vitals.breathHoldSec}`);
  assert.ok(tensionSnap.vitals.pulseElevated, 'Expected +8.4 bpm >= +6.0 bpm threshold');

  // Record a typo during the hold to verify Timing Sequence lead calculation
  engine.recordKeystroke({ wpm: 68, isWrong: true, cursor: 42 }, t0 + 14000);

  // Inject smooth live exhale descent over 1.2s (0.30 -> -0.55)
  const exhaleSteps = [
    { s: 19.0, v: 0.25 },
    { s: 19.3, v: 0.05 },
    { s: 19.6, v: -0.18 },
    { s: 19.9, v: -0.42 },
    { s: 20.2, v: -0.62 },
  ];
  for (const step of exhaleSteps) {
    engine.ingestMetrics(
      { breathing: { upperTrace: [{ value: step.v, stable: true, tSec: step.s }] } },
      t0 + step.s * 1000
    );
  }

  const clearedSnap = engine.getSnapshot(t0 + 20200);
  assert.equal(clearedSnap.state, 'calm');
  assert.equal(clearedSnap.vitals.breathHoldSec, 0);
  assert.equal(clearedSnap.lastExhaleEvent.reason, 'live_exhale');

  const replay = engine.buildReplaySummary();
  assert.equal(replay.telemetryEnabled, false);
  assert.equal(replay.rawVideoStored, false);
  assert.equal(replay.holdZones.length, 1);
  assert.ok(replay.timingSequenceLeadSec !== null && replay.timingSequenceLeadSec >= 0);
});

test('Blink-rate & blink-gap (>8s) tracking with rising-edge debounce', () => {
  const t0 = 300000;
  const engine = new ComposureEngine({ nowMs: t0 });
  engine.startCameraSession(t0);

  // Consecutive detected:true frames at t=2.0..2.1 count as ONE blink
  engine.ingestMetrics(
    {
      face: {
        blinking: [
          { detected: true, stable: true, tSec: 2.0 },
          { detected: true, stable: true, tSec: 2.05 },
          { detected: false, stable: true, tSec: 2.1 },
          { detected: true, stable: true, tSec: 6.0 },
          { detected: false, stable: true, tSec: 6.1 },
          // Continuous face tracking with no blinks (9.5s stare gap -> next blink at 15.5s)
          { detected: false, stable: true, tSec: 8.0 },
          { detected: false, stable: true, tSec: 10.0 },
          { detected: false, stable: true, tSec: 12.0 },
          { detected: false, stable: true, tSec: 14.0 },
          { detected: true, stable: true, tSec: 15.5 },
          { detected: false, stable: true, tSec: 15.6 },
        ],
      },
    },
    t0 + 16000
  );

  const replay = engine.buildReplaySummary();
  assert.equal(replay.blinks.length, 3);
  assert.equal(replay.blinkGaps.length, 1);
  assert.ok(replay.blinkGaps[0].durationSec >= 9.4);

  const snap = engine.getSnapshot(t0 + 16000);
  assert.ok(typeof snap.vitals.blinkRatePerMin === 'number' && snap.vitals.blinkRatePerMin > 0);
});

test('Validation framing mapper emits zero raw enum names and debounces transient motion blips', () => {
  for (const codeStr of Object.keys(VALIDATION_GUIDANCE)) {
    const mapped = mapValidationCode(Number(codeStr), 29.1);
    assert.doesNotMatch(mapped.label, /\bk[A-Z][A-Za-z0-9]+\b/, `Raw enum leaked in ${mapped.label}`);
    assert.doesNotMatch(mapped.shortLabel, /\bk[A-Z][A-Za-z0-9]+\b/);
  }

  const t0 = 400000;
  const engine = new ComposureEngine({ nowMs: t0, framingDebounceMs: 450 });
  engine.startCameraSession(t0);

  // Initial aligned state
  const f1 = engine.ingestValidation(0, t0 + 100, 29);
  assert.equal(f1.status, 'aligned');
  assert.equal(f1.label, 'Aligned · Ready · 29 fps');

  // Brief 200ms kFaceTooLow (16) glance should NOT flip away from aligned
  const f2 = engine.ingestValidation(16, t0 + 300, 29);
  assert.equal(f2.status, 'aligned');

  // Sustained 500ms kFaceTooLow (16) DOES show plain-English cue
  const f3 = engine.ingestValidation(16, t0 + 800, 29);
  assert.equal(f3.status, 'adjust');
  assert.equal(f3.label, 'Move slightly higher');
});

test('Amber coaching (7, 12) keeps stable signals, but loss of face (1) revokes them immediately', () => {
  const start = 420000;
  const engine = new ComposureEngine({ nowMs: start, framingDebounceMs: 450 });
  engine.startCameraSession(start);
  engine.ingestValidation(0, start + 100, 30);

  const sample = (bpm) => ({
    cardio: { pulseRate: [{ value: bpm, stable: true }] },
    breathing: {
      upperTrace: [{ value: 0.3, stable: true }],
      rate: [{ value: 14, stable: true }],
    },
    face: { blinking: [{ detected: true, stable: true }] },
  });
  const assertStable = (snap, bpm) => {
    assert.equal(snap.vitals.currentPulseBpm, bpm);
    assert.equal(snap.vitals.breathRateBpm, 14);
    assert.equal(snap.upperTrace.at(-1)?.value, 0.3);
    assert.equal(snap.calibration.blinkStable, true);
  };

  let now = start + 31000;
  let bpm = 70;
  assertStable(engine.ingestMetrics(sample(bpm), now), bpm);
  for (const [code, label] of [[7, 'Keep shoulders in frame'], [12, 'Hold steady']]) {
    now += 100;
    engine.ingestValidation(code, now);
    assertStable(engine.getSnapshot(now), bpm);
    now += 450;
    const cue = engine.ingestValidation(code, now);
    assert.equal(cue.status, 'adjust');
    assert.equal(cue.ringTone, 'amber');
    assert.equal(cue.label, label);
    assertStable(engine.getSnapshot(now), bpm);
    bpm += 1;
    assertStable(engine.ingestMetrics(sample(bpm), now), bpm);
  }

  now += 1;
  engine.ingestValidation(1, now);
  const revoked = engine.getSnapshot(now);
  assert.equal(revoked.framing.code, 12, 'display label is still debouncing');
  assert.equal(revoked.vitals.currentPulseBpm, null);
  assert.equal(revoked.vitals.breathRateBpm, null);
  assert.deepEqual(revoked.upperTrace, []);
  assert.equal(revoked.calibration.blinkStable, false);
  assert.equal(engine.ingestMetrics(sample(73), now + 1).vitals.currentPulseBpm, null);
});

test('SDK worker config enforces enableTelemetry: false, zero unavailable metrics, secret scrubbing, and mirrored BMP', () => {
  const cfg = buildSdkConfig('fixture-secret-raw-99999', {
    breathingMetrics: [0, 1, 2],
    cardioMetrics: [15, 16, 17],
    faceMetrics: [11, 12, 13, 14],
    SmartSpectraLogLevel: { kWarning: 2 },
  });
  assert.equal(cfg.enableTelemetry, false);
  for (const forbidden of UNAVAILABLE_METRIC_IDS) {
    assert.equal(cfg.requestedMetrics.includes(forbidden), false);
  }
  assert.equal(cfg.requestedMetrics.length, 10);

  const scrubbed = scrubSecret('Auth error with fixture-secret-raw-99999 failed', 'fixture-secret-raw-99999');
  assert.equal(scrubbed.includes('fixture-secret-raw-99999'), false);
  assert.ok(scrubbed.includes('[REDACTED_KEY]'));

  // Test 4x2 kRGB buffer (left half red, right half green) -> mirrored BMP swaps left/right
  const w = 4;
  const h = 2;
  const rgb = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 3;
      if (x < 2) {
        rgb[idx] = 255; rgb[idx + 1] = 0; rgb[idx + 2] = 0; // Red on left
      } else {
        rgb[idx] = 0; rgb[idx + 1] = 255; rgb[idx + 2] = 0; // Green on right
      }
    }
  }
  const bmpUri = encodeDownsampledMirroredBmp(rgb, w, h, w * 3, 0, 4, 2);
  assert.ok(bmpUri && bmpUri.startsWith('data:image/bmp;base64,'));
  const bmpBuf = Buffer.from(bmpUri.split(',')[1], 'base64');
  assert.equal(bmpBuf.toString('ascii', 0, 2), 'BM');
  // Bottom-left pixel (x=0, row=0 in BMP) should now be GREEN (B=0, G=255, R=0) because it was mirrored!
  assert.equal(bmpBuf[54], 0);
  assert.equal(bmpBuf[55], 255);
  assert.equal(bmpBuf[56], 0);
});
