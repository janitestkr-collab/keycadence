'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const { ComposureEngine } = require('../src/composure-engine');
const { createAppServer } = require('../src/server');
const { buildReplayModel, sampleSeriesAt } = require('../public/app.js');

const FORBIDDEN_FIXTURE_MARKERS = [
  '64 bpm',
  '87 wpm',
  '24.0s',
  '33.6s',
  '+9.8 bpm',
  '96.4%',
  '11.5 blinks/min',
  '9.4s',
];

function assertNoFixtureLeak(model, contextLabel) {
  const combined = [
    model.headlineHtml,
    model.headlineText,
    model.sublineHtml,
    model.sublineText,
    model.insights.timingHtml,
    model.insights.exhaleHtml,
    model.insights.blinkHtml,
    JSON.stringify(model.callout || null),
  ].join('\n');

  for (const marker of FORBIDDEN_FIXTURE_MARKERS) {
    assert.equal(
      combined.includes(marker),
      false,
      `${contextLabel}: leaked fixture marker "${marker}" in live replay output`
    );
  }
}

class MockSdkWorker extends EventEmitter {
  constructor() {
    super();
    setImmediate(() => this.emit('message', { type: 'ready', sdkVersion: '3.5.0', hasApiKey: true }));
  }
  send(msg) {
    if (msg.type === 'start') {
      setImmediate(() =>
        this.emit('message', { type: 'started', cameraId: msg.cameraId || 'default', sessionSeq: msg.sessionSeq })
      );
    } else if (msg.type === 'stop') {
      setImmediate(() => this.emit('message', { type: 'stopped', sessionSeq: msg.sessionSeq }));
    } else if (msg.type === 'shutdown') {
      setImmediate(() => {
        this.emit('message', { type: 'stopped', sessionSeq: msg.sessionSeq });
        setImmediate(() => this.emit('exit', 0, null));
      });
    }
  }
  kill() {
    setImmediate(() => this.emit('exit', 0, 'SIGTERM'));
  }
}

test('ComposureEngine emits complete per-sprint export arrays and live horizon overlay snapshots', () => {
  const t0 = 500000;
  const engine = new ComposureEngine({ nowMs: t0 });
  engine.startCameraSession(t0);

  // 1. Calibration + full 8-sample baseline lock (71 bpm) prior to sprint start
  for (let i = 0; i < 8; i++) {
    engine.ingestMetrics(
      { cardio: { pulseRate: [{ value: 71.0, confidence: 90, stable: true }] } },
      t0 + (14 + i) * 1000
    );
  }
  for (let s = 15; s <= 31; s += 0.5) {
    engine.ingestMetrics(
      { breathing: { upperTrace: [{ value: Math.sin((s * Math.PI * 2) / 4.2), stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }

  // 2. Start sprint at session t=32s
  engine.recordKeystroke(
    { sprintStart: true, mode: 'prose', wpm: 76, isWrong: false, cursor: 1, char: 'f', acc: 100 },
    t0 + 32000
  );
  engine.recordKeystroke(
    { wpm: 78, isWrong: false, cursor: 12, char: 'a', acc: 100 },
    t0 + 36000
  );

  // Smooth breathing for first 7s of sprint (session t=32..39s) + blinks
  for (let s = 32; s <= 39; s += 0.5) {
    engine.ingestMetrics(
      {
        cardio: { pulseRate: [{ value: 72.2, confidence: 88, stable: true }] },
        breathing: { upperTrace: [{ value: Math.sin((s * Math.PI * 2) / 4.2), stable: true, tSec: s }] },
      },
      t0 + s * 1000
    );
  }
  engine.ingestMetrics(
    {
      face: {
        blinking: [
          { detected: true, stable: true, tSec: 34.0 },
          { detected: false, stable: true, tSec: 34.1 },
          { detected: true, stable: true, tSec: 38.0 },
          { detected: false, stable: true, tSec: 38.1 },
        ],
      },
    },
    t0 + 38500
  );

  // Breath-hold flatline from session t=40.0..47.5s (sprint t=8.0..15.5s) + pulse rise to 79.5 (+8.5 bpm)
  for (let s = 40.0; s <= 47.5; s += 0.5) {
    const flatVal = 0.22 + Math.sin(s * 6) * 0.012;
    engine.ingestMetrics(
      {
        cardio: { pulseRate: [{ value: 79.5, confidence: 91, stable: true }] },
        breathing: { upperTrace: [{ value: flatVal, stable: true, tSec: s }] },
        face: { blinking: [{ detected: false, stable: true, tSec: s }] },
      },
      t0 + s * 1000
    );
  }

  // Typo inside hold zone at session t=42.6s (sprint t=10.6s)
  engine.recordKeystroke(
    { wpm: 63, isWrong: true, cursor: 44, char: 'x', acc: 95.2 },
    t0 + 42600
  );

  // Verify live snapshot exposes real live horizon overlay arrays
  const liveSnap = engine.getSnapshot(t0 + 47500);
  assert.equal(liveSnap.state, 'tension');
  assert.ok(typeof liveSnap.elapsedSec === 'number' && liveSnap.elapsedSec >= 47);
  assert.ok(typeof liveSnap.activeHoldStartSec === 'number');
  assert.ok(Array.isArray(liveSnap.recentPulse) && liveSnap.recentPulse.length > 0);
  assert.ok(Array.isArray(liveSnap.recentBlinks) && liveSnap.recentBlinks.length > 0);
  assert.ok(Array.isArray(liveSnap.recentKeystrokes) && liveSnap.recentKeystrokes.some((k) => k.wrong));

  // Smooth exhale descent at session t=48.0..49.2s (sprint t=16.0..17.2s) -> clears tension
  const exhale = [
    { s: 48.0, v: 0.22 },
    { s: 48.3, v: 0.02 },
    { s: 48.6, v: -0.20 },
    { s: 48.9, v: -0.44 },
    { s: 49.2, v: -0.66 },
  ];
  for (const step of exhale) {
    engine.ingestMetrics(
      { breathing: { upperTrace: [{ value: step.v, stable: true, tSec: step.s }] } },
      t0 + step.s * 1000
    );
  }

  // Blink after 11.4s stare gap (38.0 -> 49.4s) + normal recovery blink at 54.0s
  engine.ingestMetrics(
    {
      face: {
        blinking: [
          { detected: true, stable: true, tSec: 49.4 },
          { detected: false, stable: true, tSec: 49.5 },
          { detected: false, stable: true, tSec: 51.5 },
          { detected: false, stable: true, tSec: 53.0 },
          { detected: true, stable: true, tSec: 54.0 },
          { detected: false, stable: true, tSec: 54.1 },
        ],
      },
    },
    t0 + 54200
  );

  // Pulse settles back to 72.5 (+1.5 bpm) at session t=52.5s (3.3s after exhale)
  engine.ingestMetrics(
    { cardio: { pulseRate: [{ value: 72.5, confidence: 90, stable: true }] } },
    t0 + 52500
  );
  engine.recordKeystroke(
    { wpm: 74, isWrong: false, cursor: 120, char: 'd', acc: 95.2 },
    t0 + 58500
  );

  const summary = engine.completeSprint(
    { mode: 'prose', durationSec: 26.5, finalWpm: 74, finalAcc: 95.2 },
    t0 + 58500
  );

  assert.equal(summary.durationSec, 26.5);
  assert.equal(summary.restingBaseBpm, 71);
  assert.equal(summary.finalWpm, 74);
  assert.equal(summary.finalAcc, 95.2);
  assert.equal(summary.cameraUsed, true);
  assert.ok(summary.wpmSamples.length >= 3);
  assert.ok(summary.pulseDeltaSamples.length >= 3);
  assert.ok(summary.breathTrace.length >= 10);
  assert.equal(summary.holdZones.length, 1);
  assert.equal(summary.holdZones[0].clearedBy, 'live_exhale');
  assert.ok(summary.holdZones[0].durationSec >= 6.0);
  assert.ok(summary.holdZones[0].settleSec !== null && summary.holdZones[0].settleSec > 0);
  assert.equal(summary.typos.length, 1);
  assert.equal('char' in summary.typos[0], false, 'Raw typed characters must never be stored or exported');
  assert.equal(summary.errorCount, 1);
  assert.ok(summary.typos[0].t >= 10 && summary.typos[0].t <= 11.5);
  assert.equal(summary.blinks.length, 4);
  assert.equal(summary.blinkGaps.length, 1);
  assert.ok(summary.blinkGaps[0].durationSec >= 11.0);
  assert.ok(summary.timingSequence.leadTimeSec !== null && summary.timingSequence.leadTimeSec > 0);
  assert.equal(summary.timingSequenceLeadSec, summary.timingSequence.leadTimeSec);
});

test('/api/session/export integration emits real live sprint arrays after keystrokes, SDK metrics, and sprint completion', async () => {
  let activeMock = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'test-secret-sprint-key',
    workerFactory: () => {
      activeMock = new MockSdkWorker();
      return activeMock;
    },
  });

  const { url } = await appServer.start();
  try {
    const claimRes = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    });
    assert.equal(claimRes.status, 200);
    const { ownerToken } = await claimRes.json();
    const ownerJsonHeaders = {
      'Content-Type': 'application/json',
      'X-KeyCadence-Owner': ownerToken,
    };

    const ac = new AbortController();
    const sseRes = await fetch(`${url}/api/events?token=${encodeURIComponent(ownerToken)}`, {
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    await reader.read();

    const startRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: ownerJsonHeaders,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);
    assert.ok(activeMock);

    const baseNow = appServer.engine.sessionStartedAtMs;
    // Lock baseline 73 bpm + oscillating trace
    activeMock.emit('message', {
      type: 'metrics',
      sessionSeq: 1,
      atMs: baseNow + 2000,
      metrics: {
        cardio: { pulseRate: [{ value: 73.0, confidence: 92, stable: true }] },
        breathing: {
          upperTrace: [
            { value: -0.6, stable: true, tSec: 1.0 },
            { value: 0.7, stable: true, tSec: 2.0 },
          ],
        },
        face: {
          blinking: [
            { detected: true, stable: true, tSec: 2.0 },
            { detected: false, stable: true, tSec: 2.1 },
            { detected: false, stable: true, tSec: 4.0 },
            { detected: false, stable: true, tSec: 6.0 },
            { detected: false, stable: true, tSec: 8.0 },
            { detected: false, stable: true, tSec: 10.0 },
            { detected: true, stable: true, tSec: 11.2 },
            { detected: false, stable: true, tSec: 11.3 },
          ],
        },
      },
    });

    // Simulate hold + elevated pulse
    for (let s = 3.0; s <= 10.5; s += 0.5) {
      activeMock.emit('message', {
        type: 'metrics',
        sessionSeq: 1,
        atMs: baseNow + s * 1000,
        metrics: {
          cardio: { pulseRate: [{ value: 80.6, confidence: 88, stable: true }] },
          breathing: { upperTrace: [{ value: 0.25, stable: true, tSec: s }] },
        },
      });
    }

    // Record keystrokes over HTTP
    const k1 = await fetch(`${url}/api/session/keystroke`, {
      method: 'POST',
      headers: ownerJsonHeaders,
      body: JSON.stringify({ wpm: 79, isWrong: false, cursor: 1, acc: 100 }),
    });
    assert.equal(k1.status, 200);

    const k2 = await fetch(`${url}/api/session/keystroke`, {
      method: 'POST',
      headers: ownerJsonHeaders,
      body: JSON.stringify({ wpm: 67, isWrong: true, cursor: 18, acc: 94.5 }),
    });
    assert.equal(k2.status, 200);

    const completeRes = await fetch(`${url}/api/session/sprint/complete`, {
      method: 'POST',
      headers: ownerJsonHeaders,
      body: JSON.stringify({
        mode: 'code',
        durationSec: 18.4,
        finalWpm: 79,
        finalAcc: 94.5,
        wpmSamples: [
          { t: 1.2, wpm: 81 },
          { t: 6.4, wpm: 67 },
          { t: 18.4, wpm: 79 },
        ],
        typos: [{ t: 6.4, wpm: 67, cursor: 18 }],
      }),
    });
    assert.equal(completeRes.status, 200);

    const expRes = await fetch(`${url}/api/session/export`, {
      headers: { 'X-KeyCadence-Owner': ownerToken },
    });
    assert.equal(expRes.status, 200);
    const exp = await expRes.json();

    assert.equal(exp.mode, 'code');
    assert.equal(exp.durationSec, 18.4);
    assert.equal(exp.restingBaseBpm, 73);
    assert.equal(exp.finalWpm, 79);
    assert.equal(exp.finalAcc, 94.5);
    assert.equal(exp.rawTextStored, false);
    assert.ok(exp.wpmSamples.length >= 2);
    assert.ok(exp.pulseDeltaSamples.length >= 2);
    assert.ok(exp.breathTrace.length >= 5);
    assert.equal(exp.holdZones.length, 1);
    assert.equal(exp.typos.length, 1);
    assert.equal('char' in exp.typos[0], false);
    assert.equal(exp.blinks.length, 2);
    assert.equal(exp.blinkGaps.length, 1);

    const model = buildReplayModel(exp);
    assertNoFixtureLeak(model, 'server integration live sprint');
    assert.ok(model.sublineText.includes('79 wpm'));
    assert.ok(model.sublineText.includes('73 bpm'));
    ac.abort();
  } finally {
    await appServer.close();
  }
});

test('buildReplayModel renders authentic live headlines, callout, and insights with zero fixture leakage', () => {
  const liveExport = {
    mode: 'prose',
    cameraUsed: true,
    durationSec: 38.4,
    restingBaseBpm: 72,
    peakPulseDeltaBpm: 8.5,
    finalWpm: 79,
    finalAcc: 95.1,
    blinkRatePerMin: 12.5,
    wpmSamples: [
      { t: 2.0, wpm: 84 },
      { t: 10.0, wpm: 83 },
      { t: 12.8, wpm: 66 },
      { t: 22.0, wpm: 86 },
      { t: 38.4, wpm: 79 },
    ],
    pulseDeltaSamples: [
      { t: 2.0, deltaBpm: 1.1 },
      { t: 11.0, deltaBpm: 3.4 },
      { t: 15.6, deltaBpm: 8.5 },
      { t: 18.2, deltaBpm: 6.2 },
      { t: 21.3, deltaBpm: 1.4 },
      { t: 38.4, deltaBpm: 1.0 },
    ],
    breathTrace: [
      { t: 0.0, value: 0.6 },
      { t: 5.0, value: -0.6 },
      { t: 11.0, value: 0.25 },
      { t: 18.2, value: 0.24 },
      { t: 19.2, value: -0.55 },
      { t: 38.4, value: 0.5 },
    ],
    holdZones: [
      { start: 11.0, end: 18.2, durationSec: 7.2, clearedBy: 'live_exhale', settleSec: 3.1 },
    ],
    exhaleResets: [{ t: 18.2, reason: 'live_exhale' }],
    typos: [
      { t: 12.8, wpm: 66, char: 'k' },
      { t: 13.7, wpm: 64, char: 'm' },
    ],
    blinks: [2.4, 6.2, 10.1, 19.0, 23.8, 28.4, 33.0, 37.2],
    blinkGaps: [{ start: 10.1, end: 19.0, durationSec: 8.9 }],
  };

  const model = buildReplayModel(liveExport);
  assert.equal(model.isPreview, false);
  assert.equal(model.durationSec, 38.4);
  assert.ok(model.headlineText.includes('1.8 seconds before'));
  assert.ok(model.sublineText.includes('38s Prose Sprint'));
  assert.ok(model.sublineText.includes('79 wpm'));
  assert.ok(model.sublineText.includes('95.1% acc'));
  assert.ok(model.sublineText.includes('+8.5 bpm'));
  assert.ok(model.sublineText.includes('72 bpm'));
  assert.ok(model.sublineText.includes('1 breath-hold zone'));

  assert.ok(model.callout !== null);
  assert.equal(model.callout.anchorTimeSec, 11.0);
  assert.equal(model.callout.rows[0].t, '11.0s');
  assert.ok(model.callout.rows.some((r) => r.text.includes('+8.5 bpm')));
  assert.ok(model.callout.rows.some((r) => r.text.includes('3.1s')));

  assert.ok(model.insights.timingText.includes('1.8s'));
  assert.ok(model.insights.exhaleText.includes('18.2s'));
  assert.ok(model.insights.exhaleText.includes('3.1s'));
  assert.ok(model.insights.blinkText.includes('12.5 blinks/min'));
  assert.ok(model.insights.blinkText.includes('8.9s'));

  // Interpolation checks
  assert.ok(Math.abs(sampleSeriesAt(liveExport.wpmSamples, 6.0, 'wpm') - 83.5) < 0.1);
  assert.ok(model.isInHoldZone(14.0));
  assert.equal(model.isInHoldZone(4.0), false);

  assertNoFixtureLeak(model, 'live sprint with hold zone');
});

test('buildReplayModel gracefully handles 0-hold calm camera sprints without fixture leakage', () => {
  const calmExport = {
    mode: 'prose',
    cameraUsed: true,
    durationSec: 29.0,
    restingBaseBpm: 69,
    peakPulseDeltaBpm: 2.8,
    finalWpm: 82,
    finalAcc: 98.5,
    blinkRatePerMin: 14.5,
    wpmSamples: [
      { t: 2.0, wpm: 80 },
      { t: 15.0, wpm: 84 },
      { t: 29.0, wpm: 82 },
    ],
    pulseDeltaSamples: [
      { t: 2.0, deltaBpm: 0.8 },
      { t: 15.0, deltaBpm: 2.8 },
      { t: 29.0, deltaBpm: 1.2 },
    ],
    breathTrace: Array.from({ length: 30 }, (_, i) => ({
      t: i,
      value: +Math.sin((i * Math.PI * 2) / 4.4).toFixed(3),
    })),
    holdZones: [],
    exhaleResets: [],
    typos: [{ t: 14.2, wpm: 80, char: 'k' }],
    blinks: [3.1, 7.5, 11.8, 16.2, 20.5, 24.9, 28.4],
    blinkGaps: [],
  };

  const model = buildReplayModel(calmExport);
  assert.equal(model.cameraUsed, true);
  assert.equal(model.callout, null);
  assert.ok(model.headlineText.includes('0 breath-hold zones'));
  assert.ok(model.sublineText.includes('82 wpm'));
  assert.ok(model.sublineText.includes('69 bpm'));
  assert.ok(model.sublineText.includes('0 breath-hold zones'));
  assert.ok(model.insights.timingText.includes('Zero breath-hold zones'));
  assert.ok(model.insights.timingText.includes('1 isolated typo'));
  assert.ok(model.insights.exhaleText.includes('no exhale reset was needed'));
  assert.ok(model.insights.blinkText.includes('zero blink gaps over 8s'));

  assertNoFixtureLeak(model, '0-hold calm camera sprint');
});

test('buildReplayModel gracefully handles keyboard-only runs without fixture leakage', () => {
  const kbExport = {
    mode: 'code',
    cameraUsed: false,
    durationSec: 21.5,
    restingBaseBpm: null,
    peakPulseDeltaBpm: null,
    finalWpm: 68,
    finalAcc: 97.2,
    blinkRatePerMin: null,
    wpmSamples: [
      { t: 2.0, wpm: 65 },
      { t: 11.0, wpm: 70 },
      { t: 21.5, wpm: 68 },
    ],
    pulseDeltaSamples: [],
    breathTrace: [],
    holdZones: [],
    exhaleResets: [],
    typos: [{ t: 9.4, wpm: 66, char: 'z' }],
    blinks: [],
    blinkGaps: [],
  };

  const model = buildReplayModel(kbExport);
  assert.equal(model.cameraUsed, false);
  assert.equal(model.callout, null);
  assert.equal(model.evalPulseDelta(10.0), null);
  assert.equal(model.evalBreath(10.0), null);
  assert.ok(model.evalWpm(10.0) !== null);
  assert.ok(model.headlineText.includes('Keyboard-only'));
  assert.ok(model.headlineText.includes('68 wpm'));
  assert.ok(model.sublineText.includes('Camera off (keyboard-only)'));
  assert.ok(model.insights.timingText.includes('1 typo'));
  assert.ok(model.insights.exhaleText.includes('Camera was off'));
  assert.ok(model.insights.blinkText.includes('only when local camera capture is active'));

  assertNoFixtureLeak(model, 'keyboard-only sprint');
});
