'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const { createAppServer } = require('../src/server');

class MockSdkWorker extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
    this.killed = false;
    setImmediate(() => this.emit('message', { type: 'ready', sdkVersion: '3.5.0', hasApiKey: true }));
  }
  send(msg) {
    this.sent.push(msg);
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
    this.killed = true;
    setImmediate(() => this.emit('exit', 0, 'SIGTERM'));
  }
}

test('Server enforces single-owner claim, explicit camera consent, never leaks API key, streams SSE frames/state, and cleans up on stop', async () => {
  const FAKE_SECRET = 'presage_live_SUPER_SECRET_KEY_123456';
  let activeMock = null;

  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: FAKE_SECRET,
    workerFactory: () => {
      activeMock = new MockSdkWorker();
      return activeMock;
    },
  });

  const { url } = await appServer.start();
  try {
    // 1. Health check reports telemetryEnabled: false and NEVER leaks raw API key
    const healthRes = await fetch(`${url}/api/health`);
    const healthText = await healthRes.text();
    assert.equal(healthRes.status, 200);
    assert.equal(healthText.includes(FAKE_SECRET), false);
    const health = JSON.parse(healthText);
    assert.equal(health.telemetryEnabled, false);
    assert.equal(health.cameraActive, false);
    assert.equal(health.cameraState, 'off');
    assert.equal(health.hasApiKey, true);

    // 2. Claim single-owner visible session
    const claimRes = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    });
    assert.equal(claimRes.status, 200);
    const { ownerToken } = await claimRes.json();
    assert.ok(typeof ownerToken === 'string' && ownerToken.length >= 32);

    const ownerHeaders = {
      'Content-Type': 'application/json',
      'X-KeyCadence-Owner': ownerToken,
    };

    // 3. Starting camera WITHOUT consent is rejected with 400
    const noConsentRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ consented: false }),
    });
    assert.equal(noConsentRes.status, 400);
    assert.equal(activeMock, null);

    // 4. Connect owner-bound SSE stream and verify events
    const ac = new AbortController();
    const sseRes = await fetch(`${url}/api/events?token=${encodeURIComponent(ownerToken)}`, {
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();
    let sseLog = '';

    const pump = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          sseLog += decoder.decode(value, { stream: true });
        }
      } catch (_) {}
    })();

    // 5. Start camera WITH explicit consent & visible active SSE -> awaits worker started & enters calibrating state
    const startRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);
    const startData = await startRes.json();
    assert.equal(startData.state.state, 'calibrating');
    assert.equal(startData.state.cameraState, 'active');
    assert.ok(activeMock !== null);

    // 6. Simulate worker sending validation, error containing secret, and mirrored PiP frame
    activeMock.emit('message', {
      type: 'validationStatus',
      code: 0,
      fps: 29.4,
      framesSent: 30,
      framesDropped: 1,
      sustainedFps: 29.1,
      sessionSeq: 1,
      atMs: Date.now(),
    });
    activeMock.emit('message', {
      type: 'error',
      code: 5,
      message: `Network hiccup for key ${FAKE_SECRET}`,
      retryable: true,
      sessionSeq: 1,
    });
    activeMock.emit('message', {
      type: 'frame',
      dataUrl: 'data:image/bmp;base64,Qk0=',
      width: 160,
      height: 90,
      sessionSeq: 1,
      atMs: Date.now(),
    });

    await new Promise((r) => setTimeout(r, 120));

    assert.equal(sseLog.includes(FAKE_SECRET), false, 'Secret leaked over SSE!');
    assert.ok(sseLog.includes('[REDACTED_KEY]'), 'Expected scrubbed error in SSE stream');
    assert.ok(sseLog.includes('Aligned · Ready · 29 fps'), 'Expected plain-English framing over SSE');
    assert.ok(sseLog.includes('data:image/bmp;base64,Qk0='), 'Expected mirrored PiP frame over SSE');

    // 7. Stop camera -> awaits confirmed stop and releases worker cleanly
    const stopRes = await fetch(`${url}/api/camera/stop`, {
      method: 'POST',
      headers: ownerHeaders,
      body: '{}',
    });
    assert.equal(stopRes.status, 200);
    const stopData = await stopRes.json();
    assert.equal(stopData.state.cameraActive, false);
    assert.equal(stopData.state.cameraState, 'off');

    // 8. Export JSON & Clear Session Data endpoints work cleanly for bound owner
    const expRes = await fetch(`${url}/api/session/export`, {
      headers: { 'X-KeyCadence-Owner': ownerToken },
    });
    assert.equal(expRes.status, 200);
    const expJson = await expRes.json();
    assert.equal(expJson.telemetryEnabled, false);
    assert.equal(expJson.rawVideoStored, false);
    assert.equal(expJson.rawTextStored, false);
    assert.equal(expJson.sdkTelemetry.framesSent, 30);
    assert.equal(expJson.sdkTelemetry.framesDropped, 1);

    const clrRes = await fetch(`${url}/api/session/clear`, {
      method: 'POST',
      headers: ownerHeaders,
      body: '{}',
    });
    assert.equal(clrRes.status, 200);

    ac.abort();
    await pump;
  } finally {
    await appServer.close();
  }
});
