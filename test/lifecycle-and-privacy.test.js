'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');

const { ComposureEngine } = require('../src/composure-engine');
const {
  createAppServer,
  DEFAULT_MAX_CAMERA_SESSION_MS,
  HARD_CUTOFF_WATCHDOG_MS,
  HARD_MAX_CAMERA_SESSION_MS,
} = require('../src/server');
const {
  PUBLIC_SDK_ERROR_CODES,
  compactDecodedMetrics,
  computeIntervalFps,
  encodeDownsampledMirroredBmp,
  mapSafePublicError,
  mapSafePublicErrorCode,
  mapSafePublicErrorPayload,
  redactErrorText,
} = require('../src/sdk-worker.cjs');
const { buildReplayModel, sampleSeriesAt } = require('../public/app.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const APP_JS_SOURCE = fs.readFileSync(path.join(REPO_ROOT, 'public', 'app.js'), 'utf8');
const INDEX_HTML_SOURCE = fs.readFileSync(path.join(REPO_ROOT, 'public', 'index.html'), 'utf8');
const PACKAGE_JSON = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

async function waitForCondition(predicate, timeoutMs = 3000, label = 'condition', intervalMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  assert.ok(predicate(), `Timed out after ${timeoutMs}ms waiting for ${label}`);
  return true;
}

class ConfigurableMockWorker extends EventEmitter {
  constructor(behavior = {}) {
    super();
    this.behavior = behavior;
    this.sent = [];
    this.killed = false;
    this.killSignals = [];
    setImmediate(() => this.emit('message', { type: 'ready', sdkVersion: '3.5.0', hasApiKey: true }));
  }

  send(msg) {
    this.sent.push(msg);
    if (msg.type === 'start') {
      if (typeof this.behavior.onStart === 'function') {
        this.behavior.onStart(msg, this);
        return;
      }
      setImmediate(() =>
        this.emit('message', { type: 'started', cameraId: msg.cameraId || 'default', sessionSeq: msg.sessionSeq })
      );
    } else if (msg.type === 'stop') {
      if (typeof this.behavior.onStop === 'function') {
        this.behavior.onStop(msg, this);
        return;
      }
      setImmediate(() => this.emit('message', { type: 'stopped', sessionSeq: msg.sessionSeq }));
    } else if (msg.type === 'shutdown') {
      if (typeof this.behavior.onShutdown === 'function') {
        this.behavior.onShutdown(msg, this);
        return;
      }
      setImmediate(() => {
        this.emit('message', { type: 'stopped', sessionSeq: msg.sessionSeq });
        setImmediate(() => this.emit('exit', 0, null));
      });
    }
  }

  kill(sig = 'SIGTERM') {
    this.killed = true;
    this.killSignals.push(sig);
    if (typeof this.behavior.onKill === 'function') {
      this.behavior.onKill(sig, this);
      return;
    }
    if (!this.behavior.ignoreKill) {
      setImmediate(() => this.emit('exit', 0, sig));
    }
  }
}

async function openOwnerSse(url, ownerToken) {
  const ac = new AbortController();
  const res = await fetch(`${url}/api/events?token=${encodeURIComponent(ownerToken)}`, { signal: ac.signal });
  assert.equal(res.status, 200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const first = await reader.read();
  let buf = first.value ? decoder.decode(first.value, { stream: true }) : '';
  let closed = Boolean(first.done);
  const pump = (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) {
          closed = true;
          break;
        }
        buf += decoder.decode(value, { stream: true });
      }
    } catch (_) {
      closed = true;
    }
  })();
  return {
    ac,
    get log() {
      return buf;
    },
    get closed() {
      return closed;
    },
    async close() {
      ac.abort();
      await pump;
    },
  };
}

/**
 * Lightweight browser harness executing public/app.js inside a vm context
 * to test real client-side preview isolation, Stop error surfacing, Esc-in-modal,
 * Clear failure handling, Export error surfacing, and Tab navigation without a browser.
 */
function createBrowserHarness({ search = '', fetchImpl = null, visibilityState = 'visible', deferSseOpen = false } = {}) {
  const fetchCalls = [];
  const beaconCalls = [];
  const sseUrls = [];
  const sseInstances = [];
  const createdDownloads = [];
  const windowListeners = new Map();
  const intervals = [];
  const timeouts = [];

  function makeCanvasCtx() {
    const calls = [];
    return {
      _calls: calls,
      clearRect: (...a) => calls.push(['clearRect', ...a]),
      fillRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      ellipse: () => {},
      roundRect: () => {},
      closePath: () => {},
      fill: () => {},
      stroke: () => {},
      fillText: () => {},
      setLineDash: () => {},
      setTransform: () => {},
      save: () => {},
      restore: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
    };
  }

  function makeElement(id, tagName = 'DIV') {
    const listeners = new Map();
    const attrs = new Map();
    let canvasCtx = null;
    const el = {
      id,
      tagName: tagName.toUpperCase(),
      hidden: false,
      disabled: false,
      checked: false,
      open: false,
      textContent: '',
      innerHTML: '',
      title: '',
      src: '',
      width: 320,
      height: 180,
      style: {},
      dataset: {},
      children: [],
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (this._set.has(c)) this._set.delete(c);
            else this._set.add(c);
          } else if (force) this._set.add(c);
          else this._set.delete(c);
        },
        contains(c) { return this._set.has(c); },
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(type, ev = {}) {
        const list = listeners.get(type) || [];
        const results = [];
        for (const fn of list) results.push(fn(ev));
        return results;
      },
      click() {
        if (this.disabled) return;
        return this.dispatchEvent('click', { target: this, preventDefault() {} });
      },
      focus() {
        doc.activeElement = this;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'src') this.src = String(v);
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'src') this.src = '';
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
      replaceChildren() {
        this.children = [];
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, right: 320, bottom: 180, width: 320, height: 180 };
      },
      getContext() {
        if (!canvasCtx) canvasCtx = makeCanvasCtx();
        return canvasCtx;
      },
    };
    return el;
  }

  const elementsById = new Map();
  const tagMap = {
    consentDialog: 'DIALOG',
    consentCheck: 'INPUT',
    confirmCameraBtn: 'BUTTON',
    modalStopCameraBtn: 'BUTTON',
    keyboardOnlyBtn: 'BUTTON',
    camToggleBtn: 'BUTTON',
    openConsentBtn: 'BUTTON',
    closeConsentBtn: 'BUTTON',
    exportJsonBtn: 'BUTTON',
    footerExportBtn: 'BUTTON',
    clearSessionBtn: 'BUTTON',
    footerClearBtn: 'BUTTON',
    restartSprintBtn: 'BUTTON',
    replayNewSprintBtn: 'BUTTON',
    keyboardExhaleBtn: 'BUTTON',
    audioToggleBtn: 'BUTTON',
    pipToggleBtn: 'BUTTON',
    pipCloseBtn: 'BUTTON',
    mirrorPipImg: 'IMG',
    mirrorPipPlaceholder: 'CANVAS',
    breathHorizonCanvas: 'CANVAS',
    replayCanvas: 'CANVAS',
  };

  function getEl(id) {
    if (!elementsById.has(id)) {
      const el = makeElement(id, tagMap[id] || 'DIV');
      if (id === 'previewBadge' || id === 'consentPreviewBadge' || id === 'modalStopCameraBtn' || id === 'studioToast') {
        el.hidden = true;
      }
      elementsById.set(id, el);
    }
    return elementsById.get(id);
  }

  const modeButtons = [makeElement('modeProse', 'BUTTON'), makeElement('modeCode', 'BUTTON')];
  modeButtons[0].dataset.passageMode = 'prose';
  modeButtons[1].dataset.passageMode = 'code';

  const bodyEl = makeElement('body', 'BODY');
  const docListeners = new Map();
  const doc = {
    body: bodyEl,
    activeElement: bodyEl,
    visibilityState,
    fonts: { ready: Promise.resolve() },
    getElementById: getEl,
    querySelectorAll(sel) {
      if (sel === '[data-passage-mode]') return modeButtons;
      return [];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatchEvent(type, ev = {}) {
      const list = docListeners.get(type) || [];
      for (const fn of list) fn(ev);
    },
    createElement(tag) {
      const el = makeElement(`dyn_${tag}`, tag);
      if (tag.toLowerCase() === 'a') {
        el.click = () => createdDownloads.push({ href: el.href, download: el.download });
      }
      return el;
    },
    createDocumentFragment() {
      return { appendChild() {} };
    },
  };

  class StubEventSource {
    constructor(url) {
      this.url = url;
      this.readyState = deferSseOpen ? 0 : 1;
      this.listeners = new Map();
      sseUrls.push(url);
      sseInstances.push(this);
      if (!deferSseOpen) {
        queueMicrotask(() => this.emit('open', {}));
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, dataObj) {
      const list = this.listeners.get(type) || [];
      for (const fn of list) fn({ data: JSON.stringify(dataObj) });
    }
    close() {
      this.readyState = 2;
    }
  }

  const stubFetch = async (url, init = {}) => {
    fetchCalls.push({ url, init });
    if (typeof fetchImpl === 'function') {
      return fetchImpl(url, init);
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { ok: true };
      },
    };
  };

  const win = {
    location: { search },
    devicePixelRatio: 1,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    dispatchEvent(type, ev = {}) {
      const list = windowListeners.get(type) || [];
      for (const fn of list) fn(ev);
    },
  };

  const sandbox = {
    window: win,
    document: doc,
    navigator: {
      sendBeacon(url, payload) {
        beaconCalls.push({ url, payload });
        return true;
      },
    },
    URLSearchParams,
    Blob,
    URL: {
      createObjectURL: () => 'blob:stub',
      revokeObjectURL: () => {},
    },
    performance: { now: () => 1000 },
    requestAnimationFrame: () => 0,
    setTimeout: (fn) => {
      timeouts.push(fn);
      return timeouts.length;
    },
    clearTimeout: () => {},
    setInterval: (fn) => {
      intervals.push(fn);
      return intervals.length;
    },
    clearInterval: () => {},
    fetch: stubFetch,
    EventSource: StubEventSource,
    console,
  };

  vm.runInNewContext(APP_JS_SOURCE, sandbox);

  return {
    window: win,
    document: doc,
    getEl,
    fetchCalls,
    beaconCalls,
    sseUrls,
    sseInstances,
    createdDownloads,
    flushMicrotasks: () => new Promise((r) => setImmediate(r)),
  };
}

// ============================================================================
// Preview isolation (server + all 4 client preview modes)
// ============================================================================
test('Server blocks ?preview=... unless started with --offline', async () => {
  const liveServer = createAppServer({ port: 0, offlineMode: false, apiKey: 'dummy-key-1234' });
  const offlineServer = createAppServer({ port: 0, offlineMode: true, apiKey: '' });

  const liveInfo = await liveServer.start();
  const offlineInfo = await offlineServer.start();
  try {
    const livePreviewRes = await fetch(`${liveInfo.url}/?preview=consent`);
    assert.equal(livePreviewRes.status, 403);

    const liveTensionRes = await fetch(`${liveInfo.url}/index.html?preview=tension`);
    assert.equal(liveTensionRes.status, 403);

    const liveNormalRes = await fetch(`${liveInfo.url}/`);
    assert.equal(liveNormalRes.status, 200);
    assert.equal(liveNormalRes.headers.get('x-keycadence-offline'), '0');

    const offlinePreviewRes = await fetch(`${offlineInfo.url}/?preview=consent`);
    assert.equal(offlinePreviewRes.status, 200);
    assert.equal(offlinePreviewRes.headers.get('x-keycadence-offline'), '1');
  } finally {
    await liveServer.close();
    await offlineServer.close();
  }
});

test('Client preview modes visibly badge Sample Preview (Offline) and make ZERO live requests or unload beacons', async () => {
  for (const mode of ['consent', 'calibrating', 'tension', 'replay']) {
    const h = createBrowserHarness({ search: `?preview=${mode}` });
    await h.flushMicrotasks();

    // Visibly badged as offline sample preview
    assert.equal(h.getEl('previewBadge').hidden, false, `${mode}: previewBadge should be visible`);
    assert.equal(h.sseUrls.length, 0, `${mode}: SSE must not connect in preview`);
    assert.equal(h.fetchCalls.length, 0, `${mode}: zero initial fetch calls in preview`);

    // Attempt to force-submit Consent modal, toggle camera, export, clear, reset, Esc, and unload
    h.getEl('consentCheck').checked = true;
    h.getEl('consentCheck').dispatchEvent('change');
    assert.equal(h.getEl('confirmCameraBtn').disabled, true, `${mode}: confirm button must stay disabled`);
    h.getEl('confirmCameraBtn').disabled = false; // adversarial bypass attempt
    await h.getEl('confirmCameraBtn').click();
    h.getEl('camToggleBtn').disabled = false;
    await h.getEl('camToggleBtn').click();
    h.getEl('exportJsonBtn').disabled = false;
    await h.getEl('exportJsonBtn').click();
    h.getEl('clearSessionBtn').disabled = false;
    await h.getEl('clearSessionBtn').click();
    await h.getEl('restartSprintBtn').click();
    h.window.dispatchEvent('keydown', { key: 'Escape', preventDefault() {} });
    h.window.dispatchEvent('keydown', { key: 'a', preventDefault() {} });
    h.window.dispatchEvent('beforeunload');
    await h.flushMicrotasks();

    assert.equal(h.fetchCalls.length, 0, `${mode}: preview emitted fetch calls: ${JSON.stringify(h.fetchCalls)}`);
    assert.equal(h.beaconCalls.length, 0, `${mode}: preview emitted unload beacon!`);
    assert.equal(h.createdDownloads.length, 0, `${mode}: preview triggered export download!`);
  }
});

// ============================================================================
// Safe revocation, Stop error surfacing, Esc-in-modal, SSE disconnect & lease
// ============================================================================
test('Failed worker stop surfaces HTTP 500 error state instead of faking Camera Off', async () => {
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'dummy-key-stop-fail',
    workerFactory: () =>
      new ConfigurableMockWorker({
        onShutdown(msg, w) {
          setImmediate(() => {
            w.emit('message', {
              type: 'stop_failed',
              sessionSeq: msg.sessionSeq,
              message: 'stopAsync threw native device busy error',
            });
          });
        },
      }),
  });

  const { url } = await appServer.start();
  try {
    const claimRes = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    });
    const { ownerToken } = await claimRes.json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const startRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);

    const stopRes = await fetch(`${url}/api/camera/stop`, {
      method: 'POST',
      headers: hdr,
      body: '{}',
    });
    assert.equal(stopRes.status, 500);
    const stopBody = await stopRes.json();
    assert.equal(stopBody.ok, false);
    assert.equal(stopBody.state.cameraState, 'error');
    assert.ok(stopBody.error.includes('device busy'));
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Client surfaces Stop rejection instead of showing hardware released, and Esc inside modal stops active camera', async () => {
  let stopShouldFail = true;
  const h = createBrowserHarness({
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_owner_12345' }; } };
      }
      if (url === '/api/camera/start') {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, state: { cameraState: 'active', cameraActive: true, state: 'calibrating' } };
          },
        };
      }
      if (url === '/api/camera/stop') {
        if (stopShouldFail) {
          return {
            ok: false,
            status: 500,
            async json() {
              return {
                ok: false,
                error: 'Camera teardown failed — device busy',
                state: { cameraState: 'error', cameraActive: false, cameraError: { code: 'STOP_FAILED', message: 'device busy' } },
              };
            },
          };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, state: { cameraState: 'off', cameraActive: false, state: 'calm' } };
          },
        };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });

  await h.flushMicrotasks();

  // Opt in and start camera
  h.getEl('consentCheck').checked = true;
  h.getEl('consentCheck').dispatchEvent('change');
  await h.getEl('confirmCameraBtn').click();
  await h.flushMicrotasks();
  assert.equal(h.document.body.dataset.camera, 'on');

  // Reopen Consent modal while camera is active -> Stop button inside modal is visible!
  h.getEl('openConsentBtn').click();
  assert.equal(h.getEl('consentDialog').open, true);
  assert.equal(h.getEl('modalStopCameraBtn').hidden, false);

  // Press Esc while modal is open -> closes modal AND requests /api/camera/stop (which fails with 500)
  h.window.dispatchEvent('keydown', { key: 'Escape', preventDefault() {} });
  await h.flushMicrotasks();
  await h.flushMicrotasks();

  const stopCalls = h.fetchCalls.filter((c) => c.url === '/api/camera/stop');
  assert.equal(stopCalls.length, 1, 'Esc with Consent modal open must request /api/camera/stop');
  assert.equal(h.document.body.dataset.camera, 'error', 'Rejected Stop must surface error state, not off');
  assert.equal(
    h.getEl('studioToast').textContent.toLowerCase().includes('hardware released'),
    false,
    'Rejected Stop must NEVER display hardware released'
  );
  assert.equal(h.getEl('camToggleBtn').disabled, false, 'Retry Stop must remain enabled');

  // Retry Stop when server succeeds -> transitions to off
  stopShouldFail = false;
  await h.getEl('camToggleBtn').click();
  await h.flushMicrotasks();
  assert.equal(h.document.body.dataset.camera, 'off');
});

test('Server automatically stops camera on owner SSE disconnect and on missed heartbeat lease expiry', async () => {
  // Part A: SSE disconnect auto-stop
  const srvDisconnect = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'dummy-key-disc',
    disconnectGraceMs: 80,
    leaseTimeoutMs: 5000,
    workerFactory: () => new ConfigurableMockWorker(),
  });
  const infoA = await srvDisconnect.start();
  try {
    const { ownerToken } = await (await fetch(`${infoA.url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };

    const ac = new AbortController();
    const sseRes = await fetch(`${infoA.url}/api/events?token=${encodeURIComponent(ownerToken)}`, { signal: ac.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body.getReader();
    await reader.read();

    const startRes = await fetch(`${infoA.url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);
    assert.equal(srvDisconnect.engine.cameraActive, true);

    // Owner SSE disconnects -> grace timer stops camera automatically
    ac.abort();
    await waitForCondition(
      () => srvDisconnect.engine.cameraState === 'off' && srvDisconnect.engine.cameraActive === false,
      2000,
      'disconnect grace auto-stop'
    );
    assert.equal(srvDisconnect.engine.cameraActive, false);
    assert.equal(srvDisconnect.engine.cameraState, 'off');
  } finally {
    await srvDisconnect.close();
  }

  // Part B: Heartbeat lease expiry auto-stop
  const srvLease = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'dummy-key-lease',
    leaseTimeoutMs: 140,
    disconnectGraceMs: 5000,
    workerFactory: () => new ConfigurableMockWorker(),
  });
  const infoB = await srvLease.start();
  try {
    const { ownerToken } = await (await fetch(`${infoB.url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sseB = await openOwnerSse(infoB.url, ownerToken);

    const startRes = await fetch(`${infoB.url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);
    assert.equal(srvLease.engine.cameraActive, true);

    // Miss heartbeats past leaseTimeoutMs -> server stops camera automatically & closes stale SSE
    await waitForCondition(
      () => srvLease.engine.cameraState === 'off' && srvLease.engine.cameraActive === false,
      2500,
      'heartbeat lease expiry auto-stop'
    );
    assert.equal(srvLease.engine.cameraActive, false);
    assert.equal(srvLease.engine.cameraState, 'off');
    await sseB.close();
  } finally {
    await srvLease.close();
  }
});

// ============================================================================
// Single-owner session binding, Host/Origin/Content-Type enforcement
// ============================================================================
test('Server rejects unauthorized/second-client claims & starts (403/409) and validates Host, Origin, and Content-Type', async () => {
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'dummy-key-owner',
    workerFactory: () => new ConfigurableMockWorker(),
  });
  const { url, port } = await appServer.start();
  try {
    // 1. Bad Host header rejected (403)
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/api/health', method: 'GET', headers: { Host: `evil.example:${port}` } },
        (res) => { res.resume(); resolve(res.statusCode); }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(badHostStatus, 403);

    // 2. Cross-origin Origin on POST rejected (403)
    const crossOriginRes = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ visible: true }),
    });
    assert.equal(crossOriginRes.status, 403);

    // 3. Non-JSON Content-Type on POST rejected (415)
    const wrongCtRes = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"visible":true}',
    });
    assert.equal(wrongCtRes.status, 415);

    // 4. Hidden client cannot claim session (403)
    const hiddenClaimRes = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: false }),
    });
    assert.equal(hiddenClaimRes.status, 403);

    // 5. Unclaimed /api/camera/start rejected (403)
    const unauthStartRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ consented: true }),
    });
    assert.equal(unauthStartRes.status, 403);

    // 6. First visible owner claims session
    const claim1 = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
      body: JSON.stringify({ visible: true }),
    });
    assert.equal(claim1.status, 200);
    const { ownerToken } = await claim1.json();

    // 7. Second client claim rejected with 409 Conflict
    const claim2 = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    });
    assert.equal(claim2.status, 409);

    // 8. Second client start with bogus token rejected with 409; missing token -> 403
    const startSecond = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': 'forged_second_client_token' },
      body: JSON.stringify({ consented: true }),
    });
    assert.equal(startSecond.status, 409);

    // 9. Unauthorized SSE, export, clear rejected with 403
    const badSse = await fetch(`${url}/api/events?token=wrong`);
    assert.equal(badSse.status, 403);
    const badExport = await fetch(`${url}/api/session/export`);
    assert.equal(badExport.status, 403);
    const badClear = await fetch(`${url}/api/session/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(badClear.status, 403);

    // 10. Bound owner with active visible SSE CAN start cleanly
    const sse = await openOwnerSse(url, ownerToken);
    const startOwner = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken },
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startOwner.status, 200);
    await sse.close();
  } finally {
    await appServer.close();
  }
});

// ============================================================================
// Independent stability revocation, unstable exclusion & framing reset
// ============================================================================
test('Unstable/rejected samples immediately revoke vitals, never form holds/exhales, and unusable framing resets', () => {
  const t0 = 600000;
  const engine = new ComposureEngine({ nowMs: t0, framingDebounceMs: 100 });
  engine.startCameraSession(t0);

  // 1. Pulse locks at 71 bpm, then a rejected sample (stable: false) arrives -> MUST NOT retain 71 bpm
  engine.ingestMetrics({ cardio: { pulseRate: [{ value: 71.0, confidence: 88, stable: true }] } }, t0 + 1000);
  assert.equal(engine.getSnapshot(t0 + 1000).vitals.currentPulseBpm, 71.0);

  const afterReject = engine.ingestMetrics(
    { cardio: { pulseRate: [{ value: 71.0, confidence: 20, stable: false }] } },
    t0 + 1500
  );
  assert.equal(afterReject.calibration.pulseStable, false);
  assert.equal(afterReject.vitals.currentPulseBpm, null);
  assert.equal(afterReject.vitals.baselineBpm, null);

  // 2. Two unstable trace points must NOT enter breathTrace or yield "Steady breath across the full sprint"
  engine.ingestMetrics(
    {
      breathing: {
        upperTrace: [
          { value: 0.4, stable: false, tSec: 2.0 },
          { value: -0.3, stable: false, tSec: 3.0 },
        ],
      },
    },
    t0 + 3000
  );
  const unstableSummary = engine.buildReplaySummary(t0 + 3000);
  assert.equal(unstableSummary.breathTrace.length, 0);
  const unstableModel = buildReplayModel(unstableSummary);
  assert.equal(unstableModel.headlineText.includes('Steady breath across the full sprint'), false);

  // 3. One stable point followed by unstable flats and a descent must NOT produce tension or live_exhale
  engine.ingestMetrics(
    { breathing: { upperTrace: [{ value: 0.3, stable: true, tSec: 4.0 }] } },
    t0 + 4000
  );
  for (let s = 4.5; s <= 11.5; s += 0.5) {
    engine.ingestMetrics(
      { breathing: { upperTrace: [{ value: 0.3, stable: false, tSec: s }] } },
      t0 + s * 1000
    );
  }
  for (const [s, v] of [[12.0, 0.25], [12.3, 0.0], [12.6, -0.3], [12.9, -0.6]]) {
    engine.ingestMetrics(
      { breathing: { upperTrace: [{ value: v, stable: false, tSec: s }] } },
      t0 + s * 1000
    );
  }
  const snapAfterUnstable = engine.getSnapshot(t0 + 13000);
  assert.notEqual(snapAfterUnstable.state, 'tension');
  assert.equal(snapAfterUnstable.lastExhaleEvent, null);
  assert.equal(engine.holdZones.length, 0);

  // 4. Unusable framing (kNoFaceFound = 1) resets active signals & returns to calibrating
  engine.ingestMetrics({ cardio: { pulseRate: [{ value: 68, confidence: 90, stable: true }] } }, t0 + 14000);
  engine.ingestValidation(0, t0 + 14100, 29);
  assert.equal(engine.getSnapshot(t0 + 14100).calibration.pulseStable, true);
  engine.ingestValidation(1, t0 + 14200, 29);
  engine.ingestValidation(1, t0 + 14400, 29); // exceeds 100ms debounce -> commits unusable framing
  const snapBadFrame = engine.getSnapshot(t0 + 14400);
  assert.equal(snapBadFrame.calibration.pulseStable, false);
  assert.equal(snapBadFrame.state, 'calibrating');
});

// ============================================================================
// Real SDK microsecond timestamps, 9.6s gap no-fake-hold, same-batch blinks, unrounded 6.0s
// ============================================================================
test('Preserves real SDK microsecond timestamps, rejects 9.6s gap fake holds, preserves same-batch blink times, and compares unrounded 6.0s', () => {
  // 1. compactDecodedMetrics preserves Long & numeric timestamps
  const fakeLong = (n) => ({ toNumber: () => n });
  const compact = compactDecodedMetrics(
    {
      cardio: { pulseRate: [{ value: 70, confidence: 85, stable: true, timestamp: fakeLong(1765600001000000) }] },
      breathing: {
        rate: [{ value: 14, confidence: 80, stable: true, timestamp: 1765600002000000 }],
        upperTrace: [
          { value: 0.3, stable: true, timestamp: fakeLong(1765600002000000) },
          { value: 0.28, stable: true, timestamp: fakeLong(1765600002500000) },
        ],
      },
      face: {
        blinking: [
          { detected: true, stable: true, timestamp: fakeLong(1765600003100000) },
          { detected: false, stable: true, timestamp: fakeLong(1765600003200000) },
          { detected: true, stable: true, timestamp: fakeLong(1765600004800000) },
        ],
      },
    },
    1765600005000000
  );
  assert.equal(compact.batchTimestampUs, 1765600005000000);
  assert.equal(compact.cardio.pulseRate[0].timestampUs, 1765600001000000);
  assert.equal(compact.breathing.upperTrace[1].timestampUs, 1765600002500000);
  assert.equal(compact.face.blinking[0].timestampUs, 1765600003100000);
  assert.equal(compact.face.blinking[2].timestampUs, 1765600004800000);

  // 2. 9.6s gap in worker-shaped timestampUs batches MUST NOT produce an 11.6s fake hold
  const t0 = 1765600000000; // epoch ms
  const engine = new ComposureEngine({ nowMs: t0 });
  engine.startCameraSession(t0);

  // 2s of flat samples (t=1.0..3.0s)
  for (let s = 1.0; s <= 3.0; s += 0.5) {
    engine.ingestMetrics(
      {
        breathing: {
          upperTrace: [{ value: 0.3, stable: true, timestampUs: (t0 + s * 1000) * 1000 }],
        },
      },
      t0 + s * 1000
    );
  }
  // 9.6s silence gap -> resume at t=12.6s with 2 more flat points
  for (let s = 12.6; s <= 13.6; s += 0.5) {
    engine.ingestMetrics(
      {
        breathing: {
          upperTrace: [{ value: 0.3, stable: true, timestampUs: (t0 + s * 1000) * 1000 }],
        },
      },
      t0 + s * 1000
    );
  }
  assert.notEqual(engine.state, 'tension', 'A 9.6s gap must never fabricate a breath-hold');
  assert.equal(engine.holdZones.length, 0);

  // 3. Same-batch blinks with distinct timestampUs preserve distinct times (not [5,5]) & ignore stable:false
  const blinkEngine = new ComposureEngine({ nowMs: t0 });
  blinkEngine.startCameraSession(t0);
  blinkEngine.ingestMetrics(
    {
      face: {
        blinking: [
          { detected: true, stable: false, timestampUs: (t0 + 1000) * 1000 },
          { detected: false, stable: false, timestampUs: (t0 + 1200) * 1000 },
          { detected: true, stable: true, timestampUs: (t0 + 2100) * 1000 },
          { detected: true, stable: true, timestampUs: (t0 + 2150) * 1000 }, // deduped rising edge
          { detected: false, stable: true, timestampUs: (t0 + 2250) * 1000 },
          { detected: true, stable: true, timestampUs: (t0 + 4400) * 1000 },
          { detected: false, stable: true, timestampUs: (t0 + 4500) * 1000 },
        ],
      },
    },
    t0 + 5000
  );
  assert.deepEqual(blinkEngine.blinks, [2.1, 4.4]);

  // 4. Unrounded duration comparison to 6.0s: 5.96s must NOT trigger >= 6.0s hold
  const edgeEngine = new ComposureEngine({ nowMs: t0 });
  edgeEngine.startCameraSession(t0);
  for (let ms = 1000; ms <= 6960; ms += 496) {
    edgeEngine.ingestMetrics(
      {
        breathing: {
          upperTrace: [{ value: 0.3, stable: true, timestampUs: (t0 + ms) * 1000 }],
        },
      },
      t0 + ms
    );
  }
  assert.notEqual(edgeEngine.state, 'tension', '5.96s unrounded must NOT round up to trigger 6.0s hold');
  assert.equal(edgeEngine.activeHoldZone, null);
});

// ============================================================================
// Exhale detector — reject single-point step (-0.55), accept smooth 0.24 drop, close non-flat holds
// ============================================================================
test('Exhale detector rejects single-point -0.55 step, accepts smooth 0.24 drop over 1.2s, and closes rising holds without inventing live_exhale', () => {
  const t0 = 700000;

  // Case A: Flat 0.30 for 6.5s followed by ONE point at -0.55 at +0.1s -> MUST NOT clear as live_exhale
  const engA = new ComposureEngine({ nowMs: t0 });
  engA.startCameraSession(t0);
  for (let s = 1.0; s <= 7.5; s += 0.5) {
    engA.ingestMetrics(
      { breathing: { upperTrace: [{ value: 0.30, stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }
  assert.equal(engA.state, 'tension');
  engA.ingestMetrics(
    { breathing: { upperTrace: [{ value: -0.55, stable: true, tSec: 7.6 }] } },
    t0 + 7600
  );
  assert.equal(engA.lastExhaleEvent, null, 'Single-point -0.55 step jump must NEVER trigger live_exhale');
  assert.equal(engA.exhaleResets.length, 0);

  // Case B: Smooth 0.24 drop over 1.2s -> clears via live_exhale
  const engB = new ComposureEngine({ nowMs: t0 });
  engB.startCameraSession(t0);
  for (let s = 1.0; s <= 7.5; s += 0.5) {
    engB.ingestMetrics(
      { breathing: { upperTrace: [{ value: 0.30, stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }
  assert.equal(engB.state, 'tension');
  const smoothDrop = [
    [7.8, 0.24],
    [8.1, 0.18],
    [8.4, 0.12],
    [8.7, 0.06],
  ];
  for (const [s, v] of smoothDrop) {
    engB.ingestMetrics(
      { breathing: { upperTrace: [{ value: v, stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }
  assert.equal(engB.state, 'calm');
  assert.equal(engB.lastExhaleEvent?.reason, 'live_exhale');

  // Case C: Flat 6.5s hold followed by 4s of rising motion -> closes hold cleanly WITHOUT fabricating live_exhale
  const engC = new ComposureEngine({ nowMs: t0 });
  engC.startCameraSession(t0);
  for (let s = 1.0; s <= 7.5; s += 0.5) {
    engC.ingestMetrics(
      { breathing: { upperTrace: [{ value: 0.30, stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }
  assert.equal(engC.state, 'tension');
  for (let i = 1; i <= 8; i++) {
    const s = 7.5 + i * 0.5;
    engC.ingestMetrics(
      { breathing: { upperTrace: [{ value: 0.30 + i * 0.10, stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }
  assert.equal(engC.state, 'calm', 'Tension must not stick forever through 4s of rising motion');
  assert.equal(engC.exhaleResets.length, 0, 'Rising motion must NOT fabricate a live_exhale reset');
  assert.equal(engC.holdZones.length, 1);
  assert.equal(engC.holdZones[0].clearedBy, 'breath_resumed');
});

// ============================================================================
// Replay freeze, open hold closed on Stop, keyboard-only isolation, early cue vs >=6s hold
// ============================================================================
test('Freezes completed sprint replay, preserves open hold on Stop, isolates keyboard-only sprints, and distinguishes short tension cues', () => {
  const t0 = 800000;
  const engine = new ComposureEngine({ nowMs: t0 });
  engine.startCameraSession(t0);

  // Build hold during sprint 1 (t=0..6.5s) and complete sprint BEFORE any exhale
  for (let s = 0.0; s <= 6.5; s += 0.5) {
    engine.ingestMetrics(
      {
        cardio: { pulseRate: [{ value: 72.0, confidence: 90, stable: true }] },
        breathing: { upperTrace: [{ value: 0.25, stable: true, tSec: s }] },
      },
      t0 + s * 1000
    );
  }
  const frozen = engine.completeSprint({ mode: 'prose', durationSec: 6.5, finalWpm: 75, finalAcc: 98.0 }, t0 + 6500);
  assert.equal(frozen.exhaleResets.length, 0);
  assert.equal(frozen.holdZones.length, 1);
  assert.equal(frozen.holdZones[0].clearedBy, null);

  // Inject post-sprint exhale samples AFTER sprint completion -> MUST NOT mutate frozen replay!
  for (const [s, v] of [[6.8, 0.1], [7.1, -0.15], [7.4, -0.4], [7.7, -0.65]]) {
    engine.ingestMetrics(
      { breathing: { upperTrace: [{ value: v, stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }
  const afterLaterSamples = engine.buildReplaySummary(t0 + 8000);
  assert.equal(afterLaterSamples.exhaleResets.length, 0, 'Later samples must never mutate completed sprint replay');
  assert.equal(afterLaterSamples.holdZones[0].clearedBy, null);

  // Stop camera during an open hold -> open hold MUST be preserved (not discarded)
  const engStop = new ComposureEngine({ nowMs: t0 });
  engStop.startCameraSession(t0);
  for (let s = 0.0; s <= 6.5; s += 0.5) {
    engStop.ingestMetrics(
      { breathing: { upperTrace: [{ value: 0.25, stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }
  engStop.stopCameraSession(t0 + 6600);
  const afterStopSummary = engStop.buildReplaySummary(t0 + 6600);
  assert.equal(afterStopSummary.holdZones.length, 1);
  assert.equal(afterStopSummary.holdZones[0].clearedBy, 'camera_stopped');

  // New keyboard-only sprint after camera stop MUST NOT inherit cameraUsed or 72 bpm
  engStop.resetSprint({ mode: 'prose' }, t0 + 8000);
  engStop.recordKeystroke({ sprintStart: true, wpm: 80, isWrong: false, cursor: 1, acc: 100 }, t0 + 9000);
  const kbSummary = engStop.completeSprint({ mode: 'prose', durationSec: 5.0, finalWpm: 80, finalAcc: 100 }, t0 + 14000);
  assert.equal(kbSummary.cameraUsed, false);
  assert.equal(kbSummary.restingBaseBpm, null);
  assert.equal(kbSummary.blinkRatePerMin, null);

  // Early trigger above +6 bpm cleared at 4.3s -> tracked as tensionCue, NOT "no reset"
  const engCue = new ComposureEngine({ nowMs: t0 });
  engCue.startCameraSession(t0);
  engCue.ingestMetrics({ cardio: { pulseRate: [{ value: 64.0, confidence: 90, stable: true }] } }, t0 + 500);
  for (let s = 1.0; s <= 5.0; s += 0.5) {
    engCue.ingestMetrics(
      {
        cardio: { pulseRate: [{ value: 72.5, confidence: 90, stable: true }] },
        breathing: { upperTrace: [{ value: 0.28, stable: true, tSec: s }] },
      },
      t0 + s * 1000
    );
  }
  assert.equal(engCue.state, 'tension');
  assert.equal(engCue.activeHoldZone, null);
  assert.ok(engCue.activeTensionCue !== null);
  // Clear at 5.3s (4.3s flat + smooth exhale)
  for (const [s, v] of [[5.3, 0.2], [5.6, 0.0], [5.9, -0.22], [6.2, -0.45]]) {
    engCue.ingestMetrics(
      { breathing: { upperTrace: [{ value: v, stable: true, tSec: s }] } },
      t0 + s * 1000
    );
  }
  const cueSummary = engCue.completeSprint({ mode: 'prose', durationSec: 7.0, finalWpm: 78, finalAcc: 99 }, t0 + 7000);
  assert.equal(cueSummary.holdZones.length, 0);
  assert.equal(cueSummary.tensionCues.length, 1);
  const cueModel = buildReplayModel(cueSummary);
  assert.equal(cueModel.insights.exhaleText.includes('no exhale reset was needed'), false);
  assert.ok(cueModel.insights.exhaleText.toLowerCase().includes('short tension cue'));
});

// ============================================================================
// Fatal error 14, path redaction, stale stopped guard, BMP formats 4..6 rejection
// ============================================================================
test('Handles fatal SDK error 14, redacts filesystem paths, ignores stale stopped events, and rejects BMP pixel formats 4..6', async () => {
  // 1. Path & secret redaction (construct synthetic path strings dynamically)
  const winPathA = ['C:', 'Users', 'dev', 'secret.dll'].join('\\');
  const winPathB = ['D:', 'Workspace', 'demo', 'key.txt'].join('\\');
  const posixPath = ['', 'Users', 'alice', 'app.log'].join('/');
  const redacted = redactErrorText(
    `Failed loading ${winPathA} and ${winPathB} with fixture-abc12345 and ${posixPath}`,
    'fixture-abc12345'
  );
  assert.equal(redacted.includes(winPathA), false);
  assert.equal(redacted.includes(winPathB), false);
  assert.equal(redacted.includes(posixPath), false);
  assert.equal(redacted.includes('fixture-abc12345'), false);
  assert.ok(redacted.includes('[REDACTED_PATH]'));
  assert.ok(redacted.includes('[REDACTED_KEY]'));

  // 2. BMP encoder explicitly rejects pixel formats 4 (kNV12), 5 (kNV21), 6 (kYUYV)
  const buf = Buffer.alloc(16 * 16 * 4, 128);
  assert.ok(encodeDownsampledMirroredBmp(buf, 8, 8, 24, 0, 4, 4) !== null);
  assert.ok(encodeDownsampledMirroredBmp(buf, 8, 8, 32, 3, 4, 4) !== null);
  assert.equal(encodeDownsampledMirroredBmp(buf, 8, 8, 24, 4, 4, 4), null);
  assert.equal(encodeDownsampledMirroredBmp(buf, 8, 8, 24, 5, 4, 4), null);
  assert.equal(encodeDownsampledMirroredBmp(buf, 8, 8, 24, 6, 4, 4), null);
  assert.equal(encodeDownsampledMirroredBmp(buf, 8, 8, 24, -1, 4, 4), null);

  // 3. Fatal SDK error 14 + stale stopped event guard on server
  let activeMock = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'fixture-camera-errors',
    workerFactory: () => {
      activeMock = new ConfigurableMockWorker();
      return activeMock;
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const s1 = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(s1.status, 200);
    assert.equal(appServer.engine.cameraState, 'active');

    // Stale stopped event with old sessionSeq (0) MUST NOT clobber active session (1)
    activeMock.emit('message', { type: 'stopped', sessionSeq: 0 });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(appServer.engine.cameraState, 'active');
    assert.equal(appServer.engine.cameraActive, true);

    // Fatal SDK error 14 (kSustainedLowFrameRate) triggers bounded teardown, transitions engine to error & redacts path
    const fatalWinPath = ['C:', 'Windows', 'System32', 'mf.dll'].join('\\');
    activeMock.emit('message', {
      type: 'error',
      code: 14,
      retryable: false,
      fatal: true,
      sessionSeq: 1,
      message: `Sustained low FPS at ${fatalWinPath}`,
    });
    await waitForCondition(
      () => appServer.engine.cameraState === 'error' && appServer.engine.cameraActive === false,
      2000,
      'fatal SDK error 14 teardown'
    );
    assert.equal(appServer.engine.cameraState, 'error');
    assert.equal(appServer.engine.cameraActive, false);
    assert.equal(appServer.engine.cameraError.message.includes(fatalWinPath), false);
    assert.ok(appServer.engine.cameraError.message.includes('[REDACTED_PATH]'));
    await sse.close();
  } finally {
    await appServer.close();
  }
});

// ============================================================================
// Retention/Deletion, Storage, Sharing, Tab Navigation, Pinning & Telemetry
// ============================================================================
test('Privacy & UI hygiene: failed Clear/Export surface errors, succeeded Clear purges PiP/Replay DOM, Tab preserves control focus, 0 Google Fonts, pinned 3.5.0', async () => {
  // 1. Zero Google Fonts in public/index.html & exact 3.5.0 pin in package.json
  assert.equal(INDEX_HTML_SOURCE.includes('fonts.googleapis.com'), false);
  assert.equal(INDEX_HTML_SOURCE.includes('fonts.gstatic.com'), false);
  assert.equal(PACKAGE_JSON.dependencies['@smartspectra/node-sdk'], '3.5.0');

  // 2. Failed Clear surfaces error; succeeded Clear purges PiP img.src and Replay DOM; failed Export surfaces error
  let clearShouldFail = true;
  const h = createBrowserHarness({
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_clear_test' }; } };
      }
      if (url === '/api/session/clear') {
        if (clearShouldFail) {
          return { ok: false, status: 500, async json() { return { ok: false, error: 'Server clear failed' }; } };
        }
        return { ok: true, status: 200, async json() { return { ok: true, state: { cameraState: 'off', cameraActive: false, state: 'calm' } }; } };
      }
      if (url === '/api/session/export') {
        return { ok: false, status: 500, async json() { return { ok: false, error: 'Export endpoint failure' }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  await h.flushMicrotasks();

  // Populate PiP image and Replay headline as if a session had occurred
  h.getEl('mirrorPipImg').setAttribute('src', 'data:image/bmp;base64,Qk0=');
  h.getEl('replayHeadline').textContent = 'Previous sprint headline';

  // Failed Clear MUST surface error and MUST NOT claim cleared
  await h.getEl('clearSessionBtn').click();
  await h.flushMicrotasks();
  assert.ok(h.getEl('studioToast').textContent.toLowerCase().includes('failed'));
  assert.equal(h.getEl('mirrorPipImg').src, 'data:image/bmp;base64,Qk0=');

  // Succeeded Clear purges PiP img.src, hidden replay canvas, and mentions downloaded JSON copies persist
  clearShouldFail = false;
  await h.getEl('clearSessionBtn').click();
  await h.flushMicrotasks();
  assert.equal(h.getEl('mirrorPipImg').src, '');
  assert.equal(h.getEl('replayHeadline').textContent, 'Sprint Composure Replay');
  assert.ok(h.getEl('studioToast').textContent.includes('remain on disk'));

  // Failed Export surfaces error toast and does NOT download a fake fallback JSON
  await h.getEl('exportJsonBtn').click();
  await h.flushMicrotasks();
  assert.equal(h.createdDownloads.length, 0);
  assert.ok(h.getEl('studioToast').textContent.toLowerCase().includes('export'));

  // Tab pressed while a button has focus MUST NOT be intercepted (preventDefault NOT called)
  h.getEl('openConsentBtn').focus();
  let tabPrevented = false;
  h.window.dispatchEvent('keydown', {
    key: 'Tab',
    preventDefault() {
      tabPrevented = true;
    },
  });
  assert.equal(tabPrevented, false, 'Tab must preserve native keyboard navigation when a control is focused');
});


// ============================================================================
// Additional coverage for preview, session and signal boundaries
// ============================================================================

test('Empty ?preview= and unknown ?preview= stay strictly in offline read-only preview mode (server 400/403 + client zero fetches)', async () => {
  // 1. Offline server rejects empty ?preview= and unknown ?preview=foo with 400
  const srvOffline = createAppServer({ port: 0, offlineMode: true, apiKey: '' });
  const offInfo = await srvOffline.start();
  try {
    const emptyRes = await fetch(`${offInfo.url}/?preview=`);
    assert.equal(emptyRes.status, 400);
    const bareRes = await fetch(`${offInfo.url}/?preview`);
    assert.equal(bareRes.status, 400);
    const unknownRes = await fetch(`${offInfo.url}/?preview=unknown`);
    assert.equal(unknownRes.status, 400);
    const validRes = await fetch(`${offInfo.url}/?preview=consent`);
    assert.equal(validRes.status, 200);
  } finally {
    await srvOffline.close();
  }

  // 2. Client VM with empty ?preview= shows Sample Preview badge and emits ZERO fetches, SSE, beacons, or downloads
  for (const q of ['?preview=', '?preview', '?preview=unknown']) {
    const h = createBrowserHarness({ search: q });
    await h.flushMicrotasks();
    assert.equal(h.getEl('previewBadge').hidden, false, `${q}: badge must be visible`);
    assert.equal(h.sseUrls.length, 0, `${q}: must not open SSE`);
    h.getEl('camToggleBtn').click();
    h.getEl('exportJsonBtn').click();
    h.getEl('clearSessionBtn').click();
    h.window.dispatchEvent('keydown', { key: 'a', preventDefault() {} });
    h.window.dispatchEvent('keydown', { key: 'r', altKey: true, preventDefault() {} });
    h.window.dispatchEvent('beforeunload');
    await h.flushMicrotasks();
    assert.equal(h.fetchCalls.length, 0, `${q}: emitted fetch calls`);
    assert.equal(h.beaconCalls.length, 0, `${q}: emitted beacon`);
    assert.equal(h.createdDownloads.length, 0, `${q}: emitted download`);
  }
});

test('Delayed-start + Stop immediately latches cancellation and runs bounded worker teardown (never returns 200)', async () => {
  let mockWorker = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'key-delayed-stop',
    startTimeoutMs: 5000,
    stopTimeoutMs: 500,
    killGraceMs: 100,
    workerFactory: () => {
      mockWorker = new ConfigurableMockWorker({
        onStart() {
          // Intentionally never emits 'started' on its own (delayed startup)
        },
      });
      return mockWorker;
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    // Fire delayed Start without awaiting yet
    const startPromise = fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });

    await waitForCondition(
      () => appServer.engine.cameraState === 'starting',
      2000,
      'delayed start entering starting state'
    );
    assert.equal(appServer.engine.cameraState, 'starting');

    // Stop while still in 'starting' -> must immediately cancel start & run shutdown
    const stopRes = await fetch(`${url}/api/camera/stop`, {
      method: 'POST',
      headers: hdr,
      body: '{}',
    });
    const startRes = await startPromise;

    assert.equal(startRes.status, 409, 'Cancelled Start must NOT return 200');
    assert.equal(stopRes.status, 200);
    assert.ok(mockWorker.sent.some((m) => m.type === 'shutdown'), 'Worker must receive shutdown command');
    assert.equal(appServer.engine.cameraState, 'off');
    assert.equal(appServer.engine.cameraActive, false);
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Start timeout, processingStatus 5, and SIGKILL fallback force bounded cleanup and block Clear/restart/reassignment in error state', async () => {
  // Part A: Delayed-start timeout with unresponsive worker escalates SIGTERM -> SIGKILL
  let hungWorker = null;
  const srvTimeout = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'key-start-timeout',
    startTimeoutMs: 100,
    stopTimeoutMs: 100,
    killGraceMs: 60,
    workerFactory: () => {
      hungWorker = new ConfigurableMockWorker({
        onStart() {},
        onShutdown() {}, // ignores shutdown
        onKill(sig, w) {
          if (sig === 'SIGKILL') {
            setImmediate(() => w.emit('exit', null, 'SIGKILL'));
          }
        },
      });
      return hungWorker;
    },
  });
  const infoA = await srvTimeout.start();
  try {
    const { ownerToken } = await (await fetch(`${infoA.url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(infoA.url, ownerToken);

    const startRes = await fetch(`${infoA.url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 502);
    assert.ok(hungWorker.sent.some((m) => m.type === 'shutdown'), 'Timeout must send shutdown');
    assert.ok(hungWorker.killSignals.includes('SIGTERM'), 'Timeout must escalate to SIGTERM');
    assert.ok(hungWorker.killSignals.includes('SIGKILL'), 'Timeout must escalate to SIGKILL');
    assert.equal(srvTimeout.engine.cameraState, 'error');

    // Clear, restart, and new-owner claim MUST be blocked while cameraState === 'error'
    const clearRes = await fetch(`${infoA.url}/api/session/clear`, {
      method: 'POST',
      headers: hdr,
      body: '{}',
    });
    assert.equal(clearRes.status, 409, 'Clear must be blocked while cameraState is error');
    assert.equal(srvTimeout.engine.cameraState, 'error');

    const restartRes = await fetch(`${infoA.url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(restartRes.status, 409, 'Restart must be blocked while cameraState is error');

    await sse.close();
  } finally {
    await srvTimeout.close();
  }

  // Part B: processingStatus === 5 while active forces bounded worker shutdown
  let statusWorker = null;
  const srvProcErr = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'key-proc-err',
    workerFactory: () => {
      statusWorker = new ConfigurableMockWorker();
      return statusWorker;
    },
  });
  const infoB = await srvProcErr.start();
  try {
    const { ownerToken } = await (await fetch(`${infoB.url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(infoB.url, ownerToken);

    const startRes = await fetch(`${infoB.url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);

    statusWorker.emit('message', { type: 'processingStatus', statusCode: 5, sessionSeq: 1 });
    await waitForCondition(
      () => srvProcErr.engine.cameraState === 'error' && srvProcErr.engine.cameraActive === false,
      2000,
      'processingStatus 5 shutdown'
    );
    assert.ok(statusWorker.sent.some((m) => m.type === 'shutdown'), 'processingStatus 5 must trigger worker shutdown');
    assert.equal(srvProcErr.engine.cameraState, 'error');
    assert.equal(srvProcErr.engine.cameraActive, false);
    await sse.close();
  } finally {
    await srvProcErr.close();
  }
});

test('Requires connected visible owner SSE at camera start and revokes immediately on hidden heartbeat', async () => {
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'key-vis-sse',
    workerFactory: () => new ConfigurableMockWorker(),
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };

    // Start WITHOUT SSE connected -> rejected 403
    const noSseRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(noSseRes.status, 403);

    // Connect SSE, then start with visible: false -> rejected 403
    const sse = await openOwnerSse(url, ownerToken);
    const hiddenStart = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: false }),
    });
    assert.equal(hiddenStart.status, 403);

    // Valid visible start with SSE succeeds
    const okStart = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(okStart.status, 200);
    assert.equal(appServer.engine.cameraActive, true);

    // Hidden heartbeat MUST NOT extend lease and immediately revokes camera
    const hbHidden = await fetch(`${url}/api/session/heartbeat`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ visible: false }),
    });
    assert.equal(hbHidden.status, 200);
    const hbJson = await hbHidden.json();
    assert.equal(hbJson.revoked, true);
    assert.equal(appServer.engine.cameraActive, false);
    assert.equal(appServer.engine.cameraState, 'off');
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Owner replacement waits for confirmed shutdown, closes old SSE, wipes prior owner typos/metrics, and advances ownerGeneration', async () => {
  let mockWorker = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'fixture-handover',
    leaseTimeoutMs: 120,
    disconnectGraceMs: 5000,
    workerFactory: () => {
      mockWorker = new ConfigurableMockWorker();
      return mockWorker;
    },
  });
  const { url } = await appServer.start();
  try {
    // Owner 1 claims, opens SSE, activates camera, and records a typo at cursor 7
    const c1 = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr1 = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': c1.ownerToken };
    const sse1 = await openOwnerSse(url, c1.ownerToken);

    const start1 = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr1,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(start1.status, 200);

    await fetch(`${url}/api/session/keystroke`, {
      method: 'POST',
      headers: hdr1,
      body: JSON.stringify({ wpm: 72, isWrong: true, cursor: 7, acc: 85.7, sprintStart: true, mode: 'prose' }),
    });

    // Wait safely past leaseTimeoutMs (120ms) under any CPU load, then Owner 2 claims immediately
    const leaseWaitStart = Date.now();
    await waitForCondition(() => Date.now() - leaseWaitStart >= 180, 2000, 'lease expiry window');

    let claim2Res = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    });
    if (claim2Res.status === 409) {
      await new Promise((r) => setTimeout(r, 120));
      claim2Res = await fetch(`${url}/api/session/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visible: true }),
      });
    }
    assert.equal(claim2Res.status, 200);
    const c2 = await claim2Res.json();
    assert.ok(c2.ownerGeneration > c1.ownerGeneration, 'ownerGeneration must advance monotonically');
    assert.equal(appServer.engine.cameraState, 'off', 'Previous worker must be shut down before Owner 2 gets 200');
    assert.ok(mockWorker.sent.some((m) => m.type === 'shutdown'));

    // Owner 2 export MUST NOT contain Owner 1's typo at cursor 7
    const exp2 = await (await fetch(`${url}/api/session/export`, {
      headers: { 'X-KeyCadence-Owner': c2.ownerToken },
    })).json();
    assert.equal(exp2.typos.length, 0, 'Owner 2 must NEVER see Owner 1 typos');
    assert.equal(exp2.errorCount, 0);
    assert.equal(exp2.sessionTelemetry, null);

    // Owner 1 token is permanently rejected
    const oldExp = await fetch(`${url}/api/session/export`, {
      headers: { 'X-KeyCadence-Owner': c1.ownerToken },
    });
    assert.equal(oldExp.status, 403);

    // Clean release also wipes Owner 2 history before Owner 3 claims
    await fetch(`${url}/api/session/keystroke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': c2.ownerToken },
      body: JSON.stringify({ wpm: 80, isWrong: true, cursor: 11, acc: 90, sprintStart: true, mode: 'prose' }),
    });
    const rel2 = await fetch(`${url}/api/session/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': c2.ownerToken },
      body: '{}',
    });
    assert.equal(rel2.status, 200);

    const c3 = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const exp3 = await (await fetch(`${url}/api/session/export`, {
      headers: { 'X-KeyCadence-Owner': c3.ownerToken },
    })).json();
    assert.equal(exp3.typos.length, 0, 'Owner 3 must NEVER see released Owner 2 typos');

    await sse1.close();
  } finally {
    await appServer.close();
  }
});

test('Repeated code-1 (no-face) framing gates all metric ingestion and NEVER accumulates tension', () => {
  const t0 = 900000;
  const engine = new ComposureEngine({ nowMs: t0, framingDebounceMs: 100 });
  engine.startCameraSession(t0);
  engine.ingestValidation(0, t0 + 100, 30);
  engine.ingestValidation(1, t0 + 200, 30);
  engine.ingestValidation(1, t0 + 350, 30); // commits unusable framing (code 1)
  assert.equal(engine.currentFramingStatus, 'unusable');

  // Feed repeated code 1 alongside 8 seconds of stable flat synthetic upperTrace + elevated pulse
  for (let s = 1.0; s <= 9.0; s += 0.5) {
    engine.ingestValidation(1, t0 + s * 1000, 30);
    engine.ingestMetrics(
      {
        cardio: { pulseRate: [{ value: 82, confidence: 95, stable: true }] },
        breathing: { upperTrace: [{ value: 0.30, stable: true, tSec: s }] },
      },
      t0 + s * 1000
    );
  }
  const snap = engine.getSnapshot(t0 + 9000);
  assert.equal(snap.state, 'calibrating', 'Repeated code 1 must NEVER enter tension');
  assert.equal(snap.calibration.breathStable, false);
  assert.equal(snap.calibration.pulseStable, false);
  assert.equal(engine.holdZones.length, 0);
  assert.equal(engine.activeHoldZone, null);
});

test('Periodic server expiry timer pushes stale expiry snapshots over SSE during total SDK silence', async () => {
  let mockWorker = null;
  const engine = new ComposureEngine({
    breathTraceStaleAfterSec: 0.15,
    pulseStaleAfterSec: 0.25,
    blinkStaleAfterSec: 0.25,
  });
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'key-silence-expiry',
    engine,
    expiryTickMs: 80,
    workerFactory: () => {
      mockWorker = new ConfigurableMockWorker();
      return mockWorker;
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const startRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);

    // Emit one valid metrics batch, then TOTAL SDK silence
    mockWorker.emit('message', {
      type: 'metrics',
      sessionSeq: 1,
      atMs: Date.now(),
      metrics: {
        cardio: { pulseRate: [{ value: 68, confidence: 90, stable: true }] },
        breathing: { upperTrace: [{ value: 0.2, stable: true }] },
      },
    });
    await waitForCondition(
      () => engine.pulseStable === true && engine.breathStable === true,
      2000,
      'initial stable pulse and breath'
    );
    assert.equal(engine.pulseStable, true);
    assert.equal(engine.breathStable, true);

    // Wait for periodic expiry ticks during complete SDK silence
    await waitForCondition(
      () =>
        engine.breathStable === false &&
        engine.pulseStable === false &&
        engine.state === 'calibrating' &&
        sse.log.includes('"pulseStable":false'),
      2500,
      'periodic expiry ticks during silence'
    );
    assert.equal(engine.breathStable, false);
    assert.equal(engine.pulseStable, false);
    assert.equal(engine.state, 'calibrating');
    assert.ok(sse.log.includes('"pulseStable":false'), 'SSE must push expired state snapshot during silence');
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Preserves explicit null midpoint breaks in replay/scrubbing and requires >= 50% valid sprint coverage for full-sprint steady breath', () => {
  const t0 = 950000;
  const engine = new ComposureEngine({ nowMs: t0 });
  engine.startCameraSession(t0);

  // Valid at 0s, invalid midpoint at 0.5s, valid at 1.0s
  engine.ingestMetrics({ breathing: { upperTrace: [{ value: 0.4, stable: true, tSec: 0.0 }] } }, t0);
  engine.ingestMetrics({ breathing: { upperTrace: [{ value: 0.2, stable: false, tSec: 0.5 }] } }, t0 + 500);
  engine.ingestMetrics({ breathing: { upperTrace: [{ value: 0.6, stable: true, tSec: 1.0 }] } }, t0 + 1000);

  const summary = engine.buildReplaySummary(t0 + 1000);
  assert.ok(summary.breathTrace.some((p) => p.value === null), 'Invalid midpoint must insert explicit null break');
  const model = buildReplayModel(summary);
  assert.equal(model.evalBreath(0.5), null, 'Scrubbing invalid midpoint 0.5s MUST return null, never interpolated value');
  assert.equal(sampleSeriesAt(model.breathTrace, 0.5, 'norm', 1.5), null);

  // Three points at 0s / 2s / 4s in a 60s sprint MUST NOT claim "Steady breath across the full sprint"
  const sparseModel = buildReplayModel({
    mode: 'prose',
    cameraUsed: true,
    durationSec: 60.0,
    finalWpm: 78,
    finalAcc: 99.0,
    breathTrace: [
      { t: 0.0, value: 0.2 },
      { t: 2.0, value: -0.2 },
      { t: 4.0, value: 0.2 },
    ],
    holdZones: [],
    typos: [],
    blinks: [],
    blinkGaps: [],
  });
  assert.equal(
    sparseModel.headlineText.includes('Steady breath across the full sprint'),
    false,
    '3 sparse points in a 60s sprint must NEVER claim steady breath across the full sprint'
  );
  assert.ok(sparseModel.breathCoverageRatio < 0.5);
});

test('0s-only blink observation followed by 15s silence expires before sprint freeze and NEVER creates a 15s stare gap', () => {
  const t0 = 960000;
  const engine = new ComposureEngine({ nowMs: t0 });
  engine.startCameraSession(t0);

  // Single stable negative blink observation at t=0s, then total silence for 15s
  engine.ingestMetrics(
    { face: { blinking: [{ detected: false, stable: true, tSec: 0.0 }] } },
    t0
  );
  const frozen = engine.completeSprint(
    { mode: 'prose', durationSec: 15.0, finalWpm: 80, finalAcc: 99.0 },
    t0 + 15000
  );
  assert.equal(frozen.blinkGaps.length, 0, 'Silence after 0s observation MUST NEVER fabricate a 15s stare gap');
  assert.equal(frozen.blinkRatePerMin, null, 'Rate denominator must be bounded to continuous valid observation');
});

test('Both 4-step AND 36-step smooth 0.24 drops over 1.2s clear identically via live_exhale while single-point -0.55 stays rejected', () => {
  const t0 = 970000;

  function runDrop(stepCount) {
    const eng = new ComposureEngine({ nowMs: t0 });
    eng.startCameraSession(t0);
    for (let s = 1.0; s <= 7.5; s += 0.5) {
      eng.ingestMetrics(
        { breathing: { upperTrace: [{ value: 0.30, stable: true, tSec: s }] } },
        t0 + s * 1000
      );
    }
    assert.equal(eng.state, 'tension');
    for (let i = 1; i <= stepCount; i++) {
      const s = 7.5 + (1.2 * i) / stepCount;
      const v = 0.30 - (0.24 * i) / stepCount;
      eng.ingestMetrics(
        { breathing: { upperTrace: [{ value: v, stable: true, tSec: s }] } },
        t0 + Math.round(s * 1000)
      );
    }
    return eng;
  }

  const eng4 = runDrop(4);
  const eng36 = runDrop(36);
  assert.equal(eng4.state, 'calm', '4-step smooth 0.24 drop must clear');
  assert.equal(eng4.lastExhaleEvent?.reason, 'live_exhale');
  assert.equal(eng36.state, 'calm', '36-step smooth 0.24 drop must clear identically');
  assert.equal(eng36.lastExhaleEvent?.reason, 'live_exhale');

  // Single-point -0.55 jump remains rejected
  const engJump = new ComposureEngine({ nowMs: t0 });
  engJump.startCameraSession(t0);
  for (let s = 1.0; s <= 7.5; s += 0.5) {
    engJump.ingestMetrics({ breathing: { upperTrace: [{ value: 0.30, stable: true, tSec: s }] } }, t0 + s * 1000);
  }
  engJump.ingestMetrics({ breathing: { upperTrace: [{ value: -0.55, stable: true, tSec: 7.6 }] } }, t0 + 7600);
  assert.equal(engJump.exhaleResets.length, 0);
});

test('Stopped hold leaves primaryExhaleSec null and trace invalidation after earlier exhale emits zero duplicate exhale toasts', async () => {
  // Part A: Stopped 6.5s hold with no exhale resets -> primaryExhaleSec === null in BOTH engine & replay model
  const t0 = 980000;
  const eng = new ComposureEngine({ nowMs: t0 });
  eng.startCameraSession(t0);
  for (let s = 0.0; s <= 6.5; s += 0.5) {
    eng.ingestMetrics({ breathing: { upperTrace: [{ value: 0.28, stable: true, tSec: s }] } }, t0 + s * 1000);
  }
  eng.stopCameraSession(t0 + 6500);
  const summary = eng.buildReplaySummary(t0 + 6500);
  assert.equal(summary.holdZones[0].clearedBy, 'camera_stopped');
  assert.equal(summary.timingSequence.primaryExhaleSec, null, 'Engine primaryExhaleSec must be null for stopped hold');
  const model = buildReplayModel(summary);
  assert.equal(model.timingSequence.primaryExhaleSec, null, 'Replay model primaryExhaleSec must be null for stopped hold');

  // Part B: Second hold invalidated by unstable trace while pulse stays stable emits ONLY 1 toast total
  let mockWorker = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'key-toast-dedup',
    workerFactory: () => {
      mockWorker = new ConfigurableMockWorker();
      return mockWorker;
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    const base = appServer.engine.sessionStartedAtMs;

    // Hold 1 + genuine live_exhale -> 1 toast
    for (let s = 1.0; s <= 7.5; s += 0.5) {
      mockWorker.emit('message', {
        type: 'metrics',
        sessionSeq: 1,
        atMs: base + s * 1000,
        metrics: {
          cardio: { pulseRate: [{ value: 66, confidence: 90, stable: true }] },
          breathing: { upperTrace: [{ value: 0.30, stable: true, tSec: s }] },
        },
      });
    }
    for (const [s, v] of [[7.8, 0.24], [8.1, 0.18], [8.4, 0.12], [8.7, 0.06]]) {
      mockWorker.emit('message', {
        type: 'metrics',
        sessionSeq: 1,
        atMs: base + s * 1000,
        metrics: { breathing: { upperTrace: [{ value: v, stable: true, tSec: s }] } },
      });
    }

    // Hold 2 invalidated by unstable trace while pulse stays stable -> MUST NOT emit a second exhale toast!
    for (let s = 10.0; s <= 16.5; s += 0.5) {
      mockWorker.emit('message', {
        type: 'metrics',
        sessionSeq: 1,
        atMs: base + s * 1000,
        metrics: {
          cardio: { pulseRate: [{ value: 67, confidence: 90, stable: true }] },
          breathing: { upperTrace: [{ value: 0.30, stable: true, tSec: s }] },
        },
      });
    }
    mockWorker.emit('message', {
      type: 'metrics',
      sessionSeq: 1,
      atMs: base + 17000,
      metrics: {
        cardio: { pulseRate: [{ value: 67, confidence: 90, stable: true }] },
        breathing: { upperTrace: [{ value: 0.30, stable: false, tSec: 17.0 }] },
      },
    });

    await new Promise((r) => setTimeout(r, 80));
    const toastMatches = sse.log.match(/event: toast/g) || [];
    assert.equal(toastMatches.length, 1, `Expected exactly 1 exhale toast, got ${toastMatches.length}`);
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Failed sprint completion/export surfaces typing-only fallback error (never "Replay ready") and scrubs spaced Windows/POSIX/UNC paths', async () => {
  // 1. Spaced path redaction
  const winSpaced = ['C:', 'Users', 'Some Person', 'Private', 'test.txt'].join('\\');
  const posixSpaced = ['', 'Users', 'Some Person', 'Private', 'test.txt'].join('/');
  const uncSpaced = ['\\\\fileserver', 'My Share', 'Some Person', 'doc.log'].join('\\');
  const out = redactErrorText(
    `Failed reading ${winSpaced} and ${posixSpaced} plus ${uncSpaced} (errno 2)`,
    'secret-val'
  );
  assert.equal(out.includes('Some Person'), false, `Spaced dir leaked: ${out}`);
  assert.equal(out.includes('Person'), false, `Partial spaced dir leaked: ${out}`);
  assert.equal(out.includes('Private'), false, `Subdir leaked: ${out}`);
  assert.equal(out.includes('test.txt'), false, `Filename leaked: ${out}`);
  assert.equal(out.includes('doc.log'), false, `UNC filename leaked: ${out}`);

  // 2. Client finishLiveSprint surfaces failure cleanly when complete + export both fail
  const h = createBrowserHarness({
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_fb_test' }; } };
      }
      if (url === '/api/session/sprint/complete' || url === '/api/session/export') {
        return { ok: false, status: 500, async json() { return { ok: false, error: 'Server sync unavailable' }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  await h.flushMicrotasks();

  // Type full prose passage to trigger finishLiveSprint()
  const passage =
    'steady typing depends less on raw speed than on noticing the quiet pause around a missed key, easing your shoulders, and letting the next line fall back into rhythm';
  for (const ch of passage) {
    h.window.dispatchEvent('keydown', { key: ch, preventDefault() {} });
  }
  await h.flushMicrotasks();
  await h.flushMicrotasks();

  const toastText = h.getEl('studioToast').textContent;
  assert.equal(toastText.includes('Composure Replay ready'), false, 'Fallback must NEVER announce Replay ready');
  assert.ok(toastText.toLowerCase().includes('typing-only'), `Expected typing-only fallback notice, got: ${toastText}`);
});

test('Enforces nonrenewable monotonic camera budget, blocks reactivation after control stop, computes (N-1)/span FPS, and preserves flushed sessionTelemetry across New Sprint', async () => {
  // 1. Exact interval FPS math: (N - 1) / (t_last - t_first)
  const fpsRes = computeIntervalFps(700, 1000, 24300, 0.5);
  assert.equal(fpsRes.windowSec, 23.3);
  assert.equal(fpsRes.fps, +((699 / 23.3)).toFixed(2));

  // 2. Server hard monotonic camera budget auto-stops & blocks reactivation
  const CONTROL = 'ctrl_token_budget_test_12345';
  let mockWorker = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'key-budget',
    controlToken: CONTROL,
    maxCameraSessionMs: 180,
    workerFactory: () => {
      mockWorker = new ConfigurableMockWorker();
      return mockWorker;
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const start1 = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(start1.status, 200);

    // Emit 308 frames, complete sprint, then emit 700 frames before budget expires
    mockWorker.emit('message', {
      type: 'frameStats',
      sessionSeq: 1,
      framesSent: 308,
      framesDropped: 2,
      sustainedFps: 29.5,
      sustainedFpsWindowSec: 10.4,
    });
    await fetch(`${url}/api/session/sprint/complete`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ mode: 'prose', durationSec: 10.4, finalWpm: 76, finalAcc: 98.2 }),
    });
    mockWorker.emit('message', {
      type: 'frameStats',
      sessionSeq: 1,
      framesSent: 700,
      framesDropped: 3,
      sustainedFps: 29.8,
      sustainedFpsWindowSec: 23.5,
      finalFlush: true,
    });

    // Wait for nonrenewable monotonic budget (180ms) to auto-stop camera
    await waitForCondition(
      () => appServer.engine.cameraActive === false && appServer.engine.cameraState === 'off',
      2500,
      'camera budget expiry auto-stop'
    );
    assert.equal(appServer.engine.cameraActive, false);
    assert.equal(appServer.engine.cameraState, 'off');

    // Reactivation after budget exhaustion MUST be rejected with 409
    const restartBlocked = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(restartBlocked.status, 409);

    // Click New Sprint (resetSprint) after Stop -> /api/session/export STILL retains immutable sprint AND flushed 700-frame sessionTelemetry!
    await fetch(`${url}/api/session/sprint/reset`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ mode: 'prose' }),
    });
    const exp = await (await fetch(`${url}/api/session/export`, {
      headers: { 'X-KeyCadence-Control': CONTROL },
    })).json();
    assert.ok(exp.sprint !== null, 'Immutable completed sprint must survive New Sprint');
    assert.equal(exp.sprint.sdkTelemetry.framesSent, 308);
    assert.ok(exp.sessionTelemetry !== null, 'Flushed sessionTelemetry must NOT be null after New Sprint');
    assert.equal(exp.sessionTelemetry.framesSent, 700, 'Flushed sessionTelemetry must preserve 700 frames up to Stop');

    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Native Tab and Shift+Tab never call preventDefault on body, runway, or buttons; Alt+R resets sprint', async () => {
  const h = createBrowserHarness({
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_tab_test' }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  await h.flushMicrotasks();

  for (const target of [h.document.body, h.getEl('typingRunway'), h.getEl('openConsentBtn')]) {
    h.document.activeElement = target;
    for (const shiftKey of [false, true]) {
      let prevented = false;
      h.window.dispatchEvent('keydown', {
        key: 'Tab',
        shiftKey,
        preventDefault() {
          prevented = true;
        },
      });
      assert.equal(prevented, false, `Tab (shift=${shiftKey}) must NEVER be intercepted on ${target.id}`);
    }
  }

  // Alt+R resets sprint and calls preventDefault
  let altRPrevented = false;
  h.window.dispatchEvent('keydown', {
    key: 'r',
    altKey: true,
    preventDefault() {
      altRPrevented = true;
    },
  });
  assert.equal(altRPrevented, true, 'Alt+R should trigger sprint reset');
  assert.ok(h.getEl('studioToast').textContent.includes('Fresh sprint ready'));
});

// ============================================================================
// Camera lifecycle and replay coverage
// ============================================================================

test('Esc during delayed EventSource open invalidates pending UI start attempt (zero POST /api/camera/start)', async () => {
  const h = createBrowserHarness({
    deferSseOpen: true,
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_delayed_sse' }; } };
      }
      if (url === '/api/camera/stop') {
        return {
          ok: true,
          status: 200,
          async json() { return { ok: true, state: { cameraState: 'off', cameraActive: false, state: 'calm' } }; },
        };
      }
      if (url === '/api/camera/start') {
        return {
          ok: true,
          status: 200,
          async json() { return { ok: true, state: { cameraState: 'active', cameraActive: true, state: 'calibrating' } }; },
        };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  await h.flushMicrotasks();

  // Open Consent dialog, check consent, click Start Camera Session while SSE open is still pending
  h.getEl('openConsentBtn').click();
  h.getEl('consentCheck').checked = true;
  h.getEl('consentCheck').dispatchEvent('change');
  h.getEl('confirmCameraBtn').click();
  await h.flushMicrotasks();

  assert.ok(h.sseInstances.length >= 1, 'Expected EventSource to be created');
  // Press Esc BEFORE EventSource fires open
  h.window.dispatchEvent('keydown', { key: 'Escape', preventDefault() {} });
  await h.flushMicrotasks();

  // Now deliver delayed SSE open event and flush microtasks
  h.sseInstances[0].readyState = 1;
  h.sseInstances[0].emit('open', {});
  await h.flushMicrotasks();
  await h.flushMicrotasks();

  const startCalls = h.fetchCalls.filter((c) => c.url === '/api/camera/start');
  const stopCalls = h.fetchCalls.filter((c) => c.url === '/api/camera/stop');
  assert.equal(startCalls.length, 0, `Esc during delayed SSE open MUST NEVER issue POST /api/camera/start (got ${startCalls.length})`);
  assert.ok(stopCalls.length >= 1, 'Esc should issue Stop');
});

test('POST /api/session/clear during starting returns HTTP 409 and never resets startup to off', async () => {
  let mockWorker = null;
  let pendingStartMsg = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'key-clear-starting',
    workerFactory: () => {
      mockWorker = new ConfigurableMockWorker({
        onStart(msg) {
          pendingStartMsg = msg;
        },
      });
      return mockWorker;
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const startPromise = fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    await waitForCondition(
      () => appServer.engine.cameraState === 'starting' && pendingStartMsg !== null,
      2000,
      'clear-during-starting state'
    );
    assert.equal(appServer.engine.cameraState, 'starting');

    // Clear during starting MUST return 409 and keep state as starting
    const clearRes = await fetch(`${url}/api/session/clear`, {
      method: 'POST',
      headers: hdr,
      body: '{}',
    });
    assert.equal(clearRes.status, 409, 'Clear during starting must return HTTP 409');
    assert.equal(appServer.engine.cameraState, 'starting', 'Clear must never reset starting state to off');

    // Finish startup cleanly so test tears down cleanly
    mockWorker.emit('message', { type: 'started', cameraId: 'default', sessionSeq: pendingStartMsg.sessionSeq });
    const startRes = await startPromise;
    assert.equal(startRes.status, 200);
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('POST /api/camera/start during stopping rejects immediately with HTTP 409 and spawns 0 second worker', async () => {
  let spawnCount = 0;
  let releaseShutdown = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'key-busy-start',
    workerFactory: () => {
      spawnCount += 1;
      return new ConfigurableMockWorker({
        onShutdown(msg, w) {
          releaseShutdown = () => {
            w.emit('message', { type: 'stopped', sessionSeq: msg.sessionSeq });
            setImmediate(() => w.emit('exit', 0, null));
          };
        },
      });
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const start1 = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(start1.status, 200);
    assert.equal(spawnCount, 1);

    // Begin Stop (stalled until releaseShutdown is called)
    const stopPromise = fetch(`${url}/api/camera/stop`, {
      method: 'POST',
      headers: hdr,
      body: '{}',
    });
    await waitForCondition(
      () => appServer.engine.cameraState === 'stopping' && typeof releaseShutdown === 'function',
      2000,
      'start-during-stopping state'
    );
    assert.equal(appServer.engine.cameraState, 'stopping');

    // Submit Start DURING stopping -> MUST reject immediately with 409 (never queue behind Stop!)
    const start2 = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(start2.status, 409, 'Start during stopping must reject immediately with HTTP 409');

    releaseShutdown();
    const stopRes = await stopPromise;
    assert.equal(stopRes.status, 200);
    await waitForCondition(
      () => appServer.engine.cameraState === 'off',
      2000,
      'camera off after released shutdown'
    );

    assert.equal(spawnCount, 1, 'Zero second worker may be spawned after rejected busy Start');
    assert.equal(appServer.engine.cameraState, 'off');
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Default 300s reusable budget & 900s ceiling reserve teardown margin, toast waits for clean exit, forced-stop persists across retries, and hard cutoff kills stalled worker', async () => {
  // 1. Verify updated reusable 300s default budget & 900s ceiling reserve full teardown margin
  assert.equal(HARD_MAX_CAMERA_SESSION_MS, 900000);
  assert.equal(DEFAULT_MAX_CAMERA_SESSION_MS, 300000);
  assert.equal(HARD_CUTOFF_WATCHDOG_MS, 899000);
  assert.ok(DEFAULT_MAX_CAMERA_SESSION_MS + 2500 + 350 + 350 < HARD_CUTOFF_WATCHDOG_MS);

  // 1b. Clean verified Stop resets per-session budget so a fresh consented Start succeeds in the same server process
  const reuseServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'fixture-reuse',
    workerFactory: () => new ConfigurableMockWorker(),
  });
  const { url: reuseUrl } = await reuseServer.start();
  try {
    const { ownerToken } = await (await fetch(`${reuseUrl}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(reuseUrl, ownerToken);

    const s1 = await fetch(`${reuseUrl}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(s1.status, 200);
    const stop1 = await fetch(`${reuseUrl}/api/camera/stop`, { method: 'POST', headers: hdr, body: '{}' });
    assert.equal(stop1.status, 200);
    const s2 = await fetch(`${reuseUrl}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(s2.status, 200, 'Reusable 300s session must allow fresh consented Start after clean Stop');
    await fetch(`${reuseUrl}/api/camera/stop`, { method: 'POST', headers: hdr, body: '{}' });
    await sse.close();
  } finally {
    await reuseServer.close();
  }

  // 2. Real short-budget probe with stalled worker ignoring shutdown & SIGTERM (exiting only on SIGKILL):
  //    - Toast "hardware stopped" MUST NOT fire before clean exit (and never fires on forced SIGKILL!)
  //    - Forced teardown persists across retries (subsequent user_stop AND control_stop BOTH return 500 / error!)
  const CONTROL = 'fixture_persist_stop_12345';
  let mockWorker = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'fixture-persist',
    controlToken: CONTROL,
    maxCameraSessionMs: 120,
    stopTimeoutMs: 80,
    killGraceMs: 40,
    workerFactory: () => {
      mockWorker = new ConfigurableMockWorker({
        onShutdown() {
          // Stall completely (never emit stopped or exit)
        },
        onKill(sig, w) {
          if (sig === 'SIGKILL') {
            setImmediate(() => w.emit('exit', null, 'SIGKILL'));
          }
        },
      });
      return mockWorker;
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const startRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);

    // Wait deterministically for budget -> stopTimeout -> SIGTERM -> SIGKILL -> error state
    await waitForCondition(
      () =>
        mockWorker &&
        mockWorker.killSignals.includes('SIGKILL') &&
        appServer.engine.cameraState === 'error',
      3000,
      'forced SIGKILL teardown after budget expiry'
    );
    assert.deepEqual(mockWorker.killSignals, ['SIGTERM', 'SIGKILL']);
    assert.equal(appServer.engine.cameraState, 'error');
    assert.equal(
      sse.log.includes('camera hardware stopped'),
      false,
      'Forced/unacknowledged teardown MUST NEVER emit "camera hardware stopped" toast'
    );

    // Subsequent user_stop AND control_stop retries MUST persist error / HTTP 500 (never mask forced exit as clean 200/off!)
    const retryUser = await fetch(`${url}/api/camera/stop`, { method: 'POST', headers: hdr, body: '{}' });
    assert.equal(retryUser.status, 500, 'Retry user stop after forced exit must return HTTP 500');
    const retryUserBody = await retryUser.json();
    assert.equal(retryUserBody.ok, false);
    assert.equal(retryUserBody.state.cameraState, 'error');

    const retryCtrl = await fetch(`${url}/api/camera/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KeyCadence-Control': CONTROL },
      body: '{}',
    });
    assert.equal(retryCtrl.status, 500, 'Retry control stop after forced exit must return HTTP 500');
    const retryCtrlBody = await retryCtrl.json();
    assert.equal(retryCtrlBody.ok, false);
    assert.equal(retryCtrlBody.state.cameraState, 'error');
    await sse.close();
  } finally {
    await appServer.close();
  }

  // 3. Independent uncancelable hard cutoff watchdog kills a stalled worker directly if stopTimeout exceeds hardCutoffMs
  let stalledWorker = null;
  const hardServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'fixture-watchdog',
    maxCameraSessionMs: 60,
    stopTimeoutMs: 5000,
    killGraceMs: 500,
    hardCutoffMs: 150,
    workerFactory: () => {
      stalledWorker = new ConfigurableMockWorker({
        onShutdown() {},
        onKill(sig, w) {
          if (sig === 'SIGKILL') setImmediate(() => w.emit('exit', null, 'SIGKILL'));
        },
      });
      return stalledWorker;
    },
  });
  const { url: hardUrl } = await hardServer.start();
  try {
    const { ownerToken } = await (await fetch(`${hardUrl}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(hardUrl, ownerToken);

    const startRes = await fetch(`${hardUrl}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);

    await waitForCondition(
      () =>
        stalledWorker &&
        stalledWorker.killSignals.includes('SIGKILL') &&
        hardServer.engine.cameraState === 'error',
      3000,
      'hard cutoff watchdog SIGKILL'
    );
    assert.ok(stalledWorker.killSignals.includes('SIGKILL'), 'Independent hard cutoff watchdog must SIGKILL stalled worker');
    assert.equal(hardServer.engine.cameraState, 'error');
    await sse.close();
  } finally {
    await hardServer.close();
  }
});

test('0 -> 1 validation gates metric ingestion IMMEDIATELY before 450ms display debounce', () => {
  const base = 2_000_000;
  const eng = new ComposureEngine({ nowMs: base, framingDebounceMs: 450 });
  eng.startCameraSession(base);

  // Align framing (code 0) and establish stable pulse & breath
  eng.ingestValidation(0, base + 1000, 30);
  eng.ingestMetrics(
    {
      cardio: { pulseRate: [{ value: 70, confidence: 92, stable: true, tSec: 1.0 }] },
      breathing: { upperTrace: [{ value: 0.4, stable: true, tSec: 1.0 }] },
    },
    base + 1000
  );
  assert.equal(eng.pulseStable, true);
  assert.equal(eng.breathStable, true);
  assert.equal(eng.framing.code, 0);

  // Transition 0 -> 1 (no-face). At +50ms (< 450ms display debounce!), UI label is still debounced,
  // but rawFramingStatus MUST ALREADY gate ingestion & revoke live signals immediately!
  eng.ingestValidation(1, base + 1050, 30);
  assert.equal(eng.framing.code, 0, 'UI display label stays debounced at 50ms');
  assert.equal(eng.rawFramingStatus, 'unusable', 'rawFramingStatus must flip immediately');
  assert.equal(eng.breathStable, false, 'Live breath stability must revoke immediately on 0 -> 1');

  const traceLenBefore = eng.upperTrace.length;
  eng.ingestMetrics(
    {
      cardio: { pulseRate: [{ value: 74, confidence: 95, stable: true, tSec: 1.1 }] },
      breathing: { upperTrace: [{ value: 0.5, stable: true, tSec: 1.1 }] },
    },
    base + 1100
  );
  assert.equal(eng.breathStable, false, 'Stable trace MUST be rejected during 450ms display debounce');
  assert.equal(eng.pulseStable, false, 'Stable pulse MUST be rejected during 450ms display debounce');
  assert.equal(
    eng.upperTrace.filter((p) => p.t >= 1.09 && p.value !== null).length,
    0,
    'Zero valid trace samples may be ingested after 0 -> 1 before debounce expires'
  );
  assert.equal(eng.upperTrace.length, traceLenBefore);
});

test('Preserves terminal invalid-tail null breaks, refuses lone-sample extrapolation, and reports exact 50% coverage without claiming full sprint', () => {
  const base = 3_000_000;
  const eng = new ComposureEngine({ nowMs: base });
  eng.startCameraSession(base);
  eng.ingestValidation(0, base, 30);
  eng.startSprint({ mode: 'prose' }, base);

  // Single valid sample at 0s followed by unstable tail at 0.5s (no subsequent valid sample!)
  eng.ingestMetrics(
    {
      cardio: { pulseRate: [{ value: 70, confidence: 90, stable: true, tSec: 0.0 }] },
      breathing: { upperTrace: [{ value: 0.704, stable: true, tSec: 0.0 }] },
    },
    base
  );
  eng.ingestMetrics(
    {
      cardio: { pulseRate: [{ value: 70, confidence: 10, stable: false, tSec: 0.5 }] },
      breathing: { upperTrace: [{ value: 0.704, stable: false, tSec: 0.5 }] },
    },
    base + 500
  );
  const frozen = eng.completeSprint({ mode: 'prose', durationSec: 2.0, finalWpm: 72, finalAcc: 98.0 }, base + 2000);
  const model = buildReplayModel(frozen);

  // Terminal null breaks MUST be preserved and scrubbing at 0.5s MUST return null (never extrapolate lone sample!)
  assert.equal(frozen.breathTrace[frozen.breathTrace.length - 1].value, null, 'Terminal breath null break must be preserved');
  assert.equal(frozen.pulseDeltaSamples[frozen.pulseDeltaSamples.length - 1].deltaBpm, null, 'Terminal pulse null break must be preserved');
  assert.equal(model.evalBreath(0.5), null, 'Scrub at invalid 0.5s tail must return null for breath');
  assert.equal(model.evalPulseDelta(0.5), null, 'Scrub at invalid 0.5s tail must return null for pulse');
  assert.equal(sampleSeriesAt([{ t: 0, value: 0.704 }], 0.5, 'value', 1.5), null, 'Lone sample must never extrapolate to 0.5s');

  // Coverage wording: 50% (30/60s) must state exact observed fraction and NOT claim "across the full sprint"
  const halfCoverageModel = buildReplayModel({
    mode: 'prose',
    cameraUsed: true,
    durationSec: 60.0,
    finalWpm: 75,
    finalAcc: 98.0,
    breathTrace: Array.from({ length: 31 }, (_, i) => ({ t: i, value: Math.sin(i * 0.5) })),
    holdZones: [],
    typos: [],
  });
  assert.equal(
    halfCoverageModel.headlineText.includes('across the full sprint'),
    false,
    `50% coverage must NEVER claim "across the full sprint": ${halfCoverageModel.headlineText}`
  );
  assert.ok(
    halfCoverageModel.headlineText.includes('50%') && halfCoverageModel.headlineText.includes('30.0/60.0s'),
    `50% coverage must state exact observed fraction: ${halfCoverageModel.headlineText}`
  );

  // >= 85% coverage (52/60s) MAY say "across the full sprint" with exact coverage fraction
  const fullCoverageModel = buildReplayModel({
    mode: 'prose',
    cameraUsed: true,
    durationSec: 60.0,
    finalWpm: 75,
    finalAcc: 98.0,
    breathTrace: Array.from({ length: 53 }, (_, i) => ({ t: i, value: Math.sin(i * 0.5) })),
    holdZones: [],
    typos: [],
  });
  assert.ok(
    fullCoverageModel.headlineText.includes('across the full sprint') && fullCoverageModel.headlineText.includes('87%'),
    `>=85% coverage should state full sprint with exact fraction: ${fullCoverageModel.headlineText}`
  );
});

test('1-blink+15s-silence and pre-sprint-blink-only both yield null sprint blinkRatePerMin (zero fabricated 4/min or 3/min)', () => {
  // Case 1: 1 positive blink observation at 0s then 15s silence
  const base1 = 4_000_000;
  const eng1 = new ComposureEngine({ nowMs: base1 });
  eng1.startCameraSession(base1);
  eng1.ingestValidation(0, base1, 30);
  eng1.startSprint({ mode: 'prose' }, base1);
  eng1.ingestMetrics(
    { face: { blinking: [{ detected: true, stable: true, tSec: 0.0 }] } },
    base1
  );
  const sum1 = eng1.completeSprint({ mode: 'prose', durationSec: 15.0, finalWpm: 70, finalAcc: 99.0 }, base1 + 15000);
  assert.equal(sum1.blinkRatePerMin, null, 'Server rate must be null for 1-sample + 15s silence');
  const rep1 = buildReplayModel(sum1);
  assert.equal(rep1.blinkRatePerMin, null, 'Replay must NOT fabricate 4/min from 1 sample + 15s silence');
  assert.equal(
    rep1.insights.blinkText.includes('comfortable visual cadence'),
    false,
    `Unknown blink rate must NEVER claim comfortable visual cadence: ${rep1.insights.blinkText}`
  );

  // Case 2: 1 pre-sprint blink at 2s, continuous observation through 10..20s sprint with 0 sprint blinks
  const base2 = 5_000_000;
  const eng2 = new ComposureEngine({ nowMs: base2 });
  eng2.startCameraSession(base2);
  eng2.ingestValidation(0, base2, 30);
  for (let s = 0; s <= 9; s += 1) {
    eng2.ingestMetrics(
      { face: { blinking: [{ detected: s === 2, stable: true, tSec: s }] } },
      base2 + s * 1000
    );
  }
  eng2.startSprint({ mode: 'prose' }, base2 + 10000);
  for (let s = 10; s <= 20; s += 1) {
    eng2.ingestMetrics(
      { face: { blinking: [{ detected: false, stable: true, tSec: s }] } },
      base2 + s * 1000
    );
  }
  const sum2 = eng2.completeSprint({ mode: 'prose', durationSec: 10.0, finalWpm: 78, finalAcc: 98.5 }, base2 + 20000);
  assert.equal(sum2.blinks.length, 0);
  assert.equal(sum2.blinkRatePerMin, null, 'Pre-sprint-blink-only sprint must yield null sprint blinkRatePerMin (never 3/min rolling fallback)');
});

test('Completion 500 + null-sprint export surfaces sync warning, and replay window lookup stays strictly inside [start, end]', async () => {
  // 1. Completion 500 followed by export 200 with sprint: null MUST surface sync warning (NEVER "Composure Replay ready")
  const h = createBrowserHarness({
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_null_sprint' }; } };
      }
      if (url === '/api/session/sprint/complete') {
        return { ok: false, status: 500, async json() { return { ok: false, error: 'Sprint completion failed' }; } };
      }
      if (url === '/api/session/export') {
        return {
          ok: true,
          status: 200,
          async json() {
            return { app: 'KeyCadence', mode: 'prose', cameraUsed: false, sprint: null, sessionTelemetry: null };
          },
        };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  await h.flushMicrotasks();

  const passage =
    'steady typing depends less on raw speed than on noticing the quiet pause around a missed key, easing your shoulders, and letting the next line fall back into rhythm';
  for (const ch of passage) {
    h.window.dispatchEvent('keydown', { key: ch, preventDefault() {} });
  }
  await h.flushMicrotasks();
  await h.flushMicrotasks();

  const toastText = h.getEl('studioToast').textContent;
  assert.equal(toastText.includes('Composure Replay ready'), false, `Null-sprint export MUST NEVER announce Replay ready: ${toastText}`);
  assert.ok(toastText.toLowerCase().includes('typing-only') || toastText.toLowerCase().includes('failed'), `Expected sync warning toast, got: ${toastText}`);

  // 2. Replay post-exhale pulse minimum lookup stays strictly inside [clearedHold.end, clearedHold.end + settleSec] (no +2s overshoot!)
  const strictModel = buildReplayModel({
    mode: 'prose',
    cameraUsed: true,
    durationSec: 30.0,
    restingBaseBpm: 70,
    finalWpm: 80,
    finalAcc: 98.0,
    holdZones: [{ start: 10.0, end: 16.0, durationSec: 6.0, clearedBy: 'live_exhale', settleSec: 2.0 }],
    pulseDeltaSamples: [
      { t: 12.0, deltaBpm: 9.0 },
      { t: 16.0, deltaBpm: 7.0 },
      { t: 17.5, deltaBpm: 3.5 },
      { t: 18.0, deltaBpm: 3.2 }, // exact end of stated [16.0, 18.0] window
      { t: 19.5, deltaBpm: 0.5 }, // 1.5s PAST stated 2.0s settle window — MUST NOT be used!
    ],
    breathTrace: Array.from({ length: 31 }, (_, i) => ({ t: i, value: Math.sin(i * 0.5) })),
  });
  assert.ok(
    strictModel.insights.exhaleText.includes('+3.2 bpm'),
    `Expected strict [16.0, 18.0] window min (+3.2 bpm), got: ${strictModel.insights.exhaleText}`
  );
  assert.equal(
    strictModel.insights.exhaleText.includes('+0.5 bpm'),
    false,
    `Overshoot sample at 19.5s (+0.5 bpm) MUST NOT leak into 2.0s settle claim: ${strictModel.insights.exhaleText}`
  );
});

test('Native SDK/OS errors map to strict fixed allowlist before IPC and redactErrorText scrubs /srv and unquoted multi-word spaced filenames', () => {
  // 1. Strict allowlist mapping NEVER leaks arbitrary native text, paths, or dynamic numeric codes
  const mappedAuth = mapSafePublicError(2, 'sdk_error');
  assert.equal(mappedAuth, 'SmartSpectra authentication failed. Verify PRESAGE_API_KEY.');
  const mappedUnknown = mapSafePublicError(999, 'sdk_error');
  assert.equal(mappedUnknown.includes('999'), false, `Unknown code must never interpolate dynamic number: ${mappedUnknown}`);
  assert.equal(PUBLIC_SDK_ERROR_CODES.includes(mapSafePublicErrorCode(999, 'sdk_error', false)), true);
  const mappedStop = mapSafePublicError('STOP_ASYNC_FAILED', 'stopAsync');
  assert.equal(mappedStop.includes('stopAsync'), true);
  assert.equal(mappedStop.includes('/srv'), false);

  // 2. redactErrorText scrubs /srv/... and unquoted multi-word spaced filenames completely
  const srvPath = '/srv/internal/secrets/client-token.json';
  const winNotes = ['C:', 'Users', 'Foo', 'Project Secret Notes.txt'].join('\\');
  const posixNotes = '/home/alice/Project Secret Notes.txt';
  const scrubbed = redactErrorText(
    `Native open failed on ${srvPath} and ${winNotes} and ${posixNotes}`,
    'top-secret-key'
  );
  for (const forbidden of ['/srv', 'internal', 'client-token.json', 'Project', 'Secret', 'Notes.txt', 'alice']) {
    assert.equal(scrubbed.includes(forbidden), false, `Path fragment "${forbidden}" leaked in: ${scrubbed}`);
  }
});

test('Offline consent preview unhides #consentPreviewBadge inside dialog header; live mode keeps it hidden', async () => {
  const offlineH = createBrowserHarness({ search: '?preview=consent' });
  await offlineH.flushMicrotasks();
  assert.equal(offlineH.getEl('consentDialog').open, true);
  assert.equal(offlineH.getEl('consentPreviewBadge').hidden, false, 'Offline consent dialog must show #consentPreviewBadge');

  const liveH = createBrowserHarness({
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_live_badge' }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  await liveH.flushMicrotasks();
  liveH.getEl('openConsentBtn').click();
  assert.equal(liveH.getEl('consentPreviewBadge').hidden, true, 'Live consent dialog must keep #consentPreviewBadge hidden');
});

// ============================================================================
// Concurrent requests, teardown failures and sample boundaries
// ============================================================================

test('Start headers sent during stopping with delayed body delivered after Stop -> HTTP 409, 0 second worker', async () => {
  let spawnCount = 0;
  let releaseShutdown = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'fixture-headers-stopping',
    workerFactory: () => {
      spawnCount += 1;
      return new ConfigurableMockWorker({
        onShutdown(msg, w) {
          releaseShutdown = () => {
            w.emit('message', { type: 'stopped', sessionSeq: msg.sessionSeq });
            setImmediate(() => w.emit('exit', 0, null));
          };
        },
      });
    },
  });
  const { url, port } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const start1 = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(start1.status, 200);
    assert.equal(spawnCount, 1);

    // Begin Stop (held in stopping until releaseShutdown)
    const stopPromise = fetch(`${url}/api/camera/stop`, { method: 'POST', headers: hdr, body: '{}' });
    await waitForCondition(
      () => appServer.engine.cameraState === 'stopping' && typeof releaseShutdown === 'function',
      2000,
      'delayed headers stopping state'
    );
    assert.equal(appServer.engine.cameraState, 'stopping');

    // Send Start HEADERS while state === 'stopping', then finish Stop cleanly and deliver delayed body!
    let startReq = null;
    const delayedStart = new Promise((resolve) => {
      startReq = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/camera/start',
          method: 'POST',
          headers: hdr,
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c.toString('utf8'); });
          res.on('end', () => resolve({ status: res.statusCode, body: raw }));
        }
      );
      startReq.on('error', () => {});
      startReq.flushHeaders();
    });

    await new Promise((r) => setTimeout(r, 30));
    releaseShutdown();
    const stopRes = await stopPromise;
    assert.equal(stopRes.status, 200);

    if (!startReq.destroyed && !startReq.writableEnded) {
      startReq.write(JSON.stringify({ consented: true, visible: true }));
      startReq.end();
    }

    const start2Res = await delayedStart;
    assert.equal(start2Res.status, 409, `Delayed Start headers during stopping MUST return HTTP 409, got ${start2Res.status}`);
    assert.equal(spawnCount, 1, 'Zero second worker may be spawned');
    assert.equal(appServer.engine.cameraState, 'off');
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Stop processed while Start body is pending -> Start returns HTTP 409, 0 workers spawned', async () => {
  let spawnCount = 0;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'fixture-stop-before-body',
    workerFactory: () => {
      spawnCount += 1;
      return new ConfigurableMockWorker();
    },
  });
  const { url, port } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    // Send Start headers while state === 'off', holding body until AFTER Stop completes
    let finishStartReq = null;
    const startResponsePromise = new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/camera/start',
          method: 'POST',
          headers: hdr,
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c.toString('utf8'); });
          res.on('end', () => resolve({ status: res.statusCode, body: raw }));
        }
      );
      req.on('error', reject);
      req.flushHeaders();
      finishStartReq = () => {
        req.write(JSON.stringify({ consented: true, visible: true }));
        req.end();
      };
    });

    // Give server a moment to receive Start headers & mint requestSeq before body arrives
    await new Promise((r) => setTimeout(r, 40));

    // Issue Stop BEFORE Start body is delivered
    const stopRes = await fetch(`${url}/api/camera/stop`, { method: 'POST', headers: hdr, body: '{}' });
    assert.equal(stopRes.status, 200);
    const stopJson = await stopRes.json();
    assert.equal(stopJson.state.cameraState, 'off');

    // Now deliver the delayed Start body -> MUST be rejected with HTTP 409 via requestSeq < lastStopSeq!
    finishStartReq();
    const startRes = await startResponsePromise;
    assert.equal(startRes.status, 409, `Superseded pending-body Start MUST return HTTP 409, got ${startRes.status}`);
    assert.equal(spawnCount, 0, 'Zero workers may be spawned for superseded Start');
    assert.equal(appServer.engine.cameraState, 'off');
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Initial stale off SSE snapshot during Start POST still causes Esc to send POST /api/camera/stop', async () => {
  let resolveStartFetch = null;
  const h = createBrowserHarness({
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_stale_sse_start' }; } };
      }
      if (url === '/api/camera/start') {
        return new Promise((resolve) => {
          resolveStartFetch = () =>
            resolve({
              ok: true,
              status: 200,
              async json() { return { ok: true, state: { cameraState: 'active', cameraActive: true, state: 'calibrating' } }; },
            });
        });
      }
      if (url === '/api/camera/stop') {
        return {
          ok: true,
          status: 200,
          async json() { return { ok: true, state: { cameraState: 'off', cameraActive: false, state: 'calm' } }; },
        };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  await h.flushMicrotasks();

  // Click confirmed Start so POST /api/camera/start is in flight
  h.getEl('openConsentBtn').click();
  h.getEl('consentCheck').checked = true;
  h.getEl('consentCheck').dispatchEvent('change');
  h.getEl('confirmCameraBtn').click();
  await h.flushMicrotasks();
  await h.flushMicrotasks();

  assert.equal(h.fetchCalls.filter((c) => c.url === '/api/camera/start').length, 1, 'Start POST should be in flight');
  assert.ok(h.sseInstances.length >= 1);

  // Deliver an initial stale 'off' SSE snapshot WHILE Start POST is in flight!
  h.sseInstances[0].emit('state', {
    data: JSON.stringify({ cameraState: 'off', cameraActive: false, state: 'calm' }),
  });
  await h.flushMicrotasks();

  // Press Esc -> MUST STILL send POST /api/camera/stop despite the stale 'off' SSE snapshot!
  h.window.dispatchEvent('keydown', { key: 'Escape', preventDefault() {} });
  await h.flushMicrotasks();
  await h.flushMicrotasks();

  const stopCalls = h.fetchCalls.filter((c) => c.url === '/api/camera/stop');
  assert.equal(stopCalls.length, 1, `Esc during Start POST after stale off SSE MUST send POST /api/camera/stop (got ${stopCalls.length})`);

  // Resolve the superseded Start fetch cleanly -> UI must ignore stale response & stay off
  resolveStartFetch();
  await h.flushMicrotasks();
  await h.flushMicrotasks();
  assert.equal(h.getEl('camToggleBtn').textContent.includes('Enable Camera'), true);
});

test('Failed Stop where worker survives both SIGTERM & SIGKILL latches fault so acknowledged retry STILL returns 500/error', async () => {
  const CONTROL = 'fixture_worker_alive_12345';
  let shutdownCount = 0;
  let mockWorker = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'fixture-survive',
    controlToken: CONTROL,
    stopTimeoutMs: 60,
    killGraceMs: 30,
    workerFactory: () => {
      mockWorker = new ConfigurableMockWorker({
        onShutdown(msg, w) {
          shutdownCount += 1;
          if (shutdownCount === 1) {
            // First Stop: emit stop_failed and DO NOT exit (survives both SIGTERM and SIGKILL!)
            setImmediate(() => {
              w.emit('message', { type: 'stop_failed', sessionSeq: msg.sessionSeq, message: 'stopAsync failed' });
            });
          } else {
            // Retry Stop: now worker cleanly acknowledges stopped + exit
            setImmediate(() => {
              w.emit('message', { type: 'stopped', sessionSeq: msg.sessionSeq });
              setImmediate(() => w.emit('exit', 0, null));
            });
          }
        },
        onKill() {
          // Survives BOTH SIGTERM and SIGKILL on first attempt!
        },
      });
      return mockWorker;
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const startRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);

    // First Stop: fails and worker survives SIGTERM + SIGKILL -> 500/error
    const stop1 = await fetch(`${url}/api/camera/stop`, { method: 'POST', headers: hdr, body: '{}' });
    assert.equal(stop1.status, 500);
    const stop1Body = await stop1.json();
    assert.equal(stop1Body.ok, false);
    assert.equal(stop1Body.state.cameraState, 'error');
    assert.deepEqual(mockWorker.killSignals, ['SIGTERM', 'SIGKILL']);

    // Retry Stop (worker acknowledges stopped + exit now) -> MUST STILL return 500/error (NEVER 200/off!)
    const retryUser = await fetch(`${url}/api/camera/stop`, { method: 'POST', headers: hdr, body: '{}' });
    assert.equal(retryUser.status, 500, `Acknowledged retry after surviving-worker fault MUST return 500, got ${retryUser.status}`);
    const retryUserBody = await retryUser.json();
    assert.equal(retryUserBody.ok, false);
    assert.equal(retryUserBody.state.cameraState, 'error');

    // Control Stop retry -> MUST ALSO return 500/error!
    const retryCtrl = await fetch(`${url}/api/camera/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KeyCadence-Control': CONTROL },
      body: '{}',
    });
    assert.equal(retryCtrl.status, 500, `Control retry after fault MUST return 500, got ${retryCtrl.status}`);
    const retryCtrlBody = await retryCtrl.json();
    assert.equal(retryCtrlBody.ok, false);
    assert.equal(retryCtrlBody.state.cameraState, 'error');
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Unexpected active worker SIGKILL latches fault so subsequent control/user Stop stays 500/error', async () => {
  const CONTROL = 'fixture_forced_stop_12345';
  let mockWorker = null;
  const appServer = createAppServer({
    port: 0,
    offlineMode: false,
    apiKey: 'fixture-sigkill',
    controlToken: CONTROL,
    workerFactory: () => {
      mockWorker = new ConfigurableMockWorker();
      return mockWorker;
    },
  });
  const { url } = await appServer.start();
  try {
    const { ownerToken } = await (await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    })).json();
    const hdr = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };
    const sse = await openOwnerSse(url, ownerToken);

    const startRes = await fetch(`${url}/api/camera/start`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ consented: true, visible: true }),
    });
    assert.equal(startRes.status, 200);

    // Simulate unexpected active worker SIGKILL
    mockWorker.emit('exit', null, 'SIGKILL');
    await waitForCondition(
      () => appServer.engine.cameraState === 'error',
      2000,
      'unexpected SIGKILL error latch'
    );
    assert.equal(appServer.engine.cameraState, 'error');

    // Control Stop MUST return 500/error (NEVER 200/off!)
    const ctrlStop = await fetch(`${url}/api/camera/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KeyCadence-Control': CONTROL },
      body: '{}',
    });
    assert.equal(ctrlStop.status, 500, `Control Stop after unexpected SIGKILL MUST return 500, got ${ctrlStop.status}`);
    const ctrlBody = await ctrlStop.json();
    assert.equal(ctrlBody.ok, false);
    assert.equal(ctrlBody.state.cameraState, 'error');

    // Owner Stop MUST ALSO return 500/error
    const userStop = await fetch(`${url}/api/camera/stop`, { method: 'POST', headers: hdr, body: '{}' });
    assert.equal(userStop.status, 500);
    const userBody = await userStop.json();
    assert.equal(userBody.ok, false);
    assert.equal(userBody.state.cameraState, 'error');
    await sse.close();
  } finally {
    await appServer.close();
  }
});

test('Isolated lone sample returns null at +/-30ms and +/-50ms (exact timestamp match only)', () => {
  const lone = [{ t: 1.0, value: 0.704 }];
  assert.equal(sampleSeriesAt(lone, 1.0, 'value', 1.5), 0.704, 'Exact timestamp match returns sample value');
  assert.equal(sampleSeriesAt(lone, 1.03, 'value', 1.5), null, 'Lone sample must NOT extend +30ms');
  assert.equal(sampleSeriesAt(lone, 1.05, 'value', 1.5), null, 'Lone sample must NOT extend +50ms');
  assert.equal(sampleSeriesAt(lone, 0.97, 'value', 1.5), null, 'Lone sample must NOT extend -30ms');
  assert.equal(sampleSeriesAt(lone, 1.05, 'value'), null, 'Lone sample without maxGapSec must NOT extend +50ms');

  // Contiguous valid segment interpolates strictly inside [1.0, 2.0] and never extends +30ms outside
  const seg = [{ t: 1.0, value: 0.2 }, { t: 2.0, value: 0.8 }];
  assert.ok(Math.abs(sampleSeriesAt(seg, 1.5, 'value', 1.5) - 0.5) < 1e-6);
  assert.equal(sampleSeriesAt(seg, 0.97, 'value', 1.5), null);
  assert.equal(sampleSeriesAt(seg, 2.03, 'value', 1.5), null);
});

test('7.996s span and disjoint 4s+4s spans both yield null blinkRatePerMin', () => {
  // Case 1: Single uninterrupted span of 7.996s (< 8.0 exact float) with 1 blink -> MUST NOT round up to 8.00!
  const base1 = 6_000_000;
  const eng1 = new ComposureEngine({ nowMs: base1 });
  eng1.startCameraSession(base1);
  eng1.ingestValidation(0, base1, 30);
  eng1.startSprint({ mode: 'prose' }, base1);
  const times1 = [0.0, 1.5, 3.0, 4.5, 6.0, 7.996];
  for (let i = 0; i < times1.length; i++) {
    const tSec = times1[i];
    eng1.ingestMetrics(
      { face: { blinking: [{ detected: i === 1, stable: true, tSec }] } },
      base1 + Math.round(tSec * 1000)
    );
  }
  const sum1 = eng1.completeSprint({ mode: 'prose', durationSec: 10.0, finalWpm: 75, finalAcc: 98.0 }, base1 + 10000);
  assert.equal(sum1.blinks.length, 1);
  assert.equal(sum1.blinkRatePerMin, null, '7.996s observation MUST gate BEFORE rounding -> null (never 7.5/min)');
  const rep1 = buildReplayModel(sum1);
  assert.equal(rep1.blinkRatePerMin, null, 'Replay must preserve null blinkRatePerMin for 7.996s span');

  // Case 2: Two disjoint 4.0s spans (0..4s and 10..14s, sum=8.0s, maxContinuous=4.0s) with 1 blink -> MUST yield null!
  const base2 = 7_000_000;
  const eng2 = new ComposureEngine({ nowMs: base2 });
  eng2.startCameraSession(base2);
  eng2.ingestValidation(0, base2, 30);
  eng2.startSprint({ mode: 'prose' }, base2);
  const segA = [0.0, 1.0, 2.0, 3.0, 4.0];
  const segB = [10.0, 11.0, 12.0, 13.0, 14.0]; // 6s gap > maxBlinkSampleGapSec (2.5s) splits segments
  for (const tSec of segA) {
    eng2.ingestMetrics(
      { face: { blinking: [{ detected: tSec === 2.0, stable: true, tSec }] } },
      base2 + tSec * 1000
    );
  }
  for (const tSec of segB) {
    eng2.ingestMetrics(
      { face: { blinking: [{ detected: false, stable: true, tSec }] } },
      base2 + tSec * 1000
    );
  }
  const sum2 = eng2.completeSprint({ mode: 'prose', durationSec: 15.0, finalWpm: 76, finalAcc: 99.0 }, base2 + 15000);
  assert.equal(sum2.blinks.length, 1);
  assert.equal(sum2.validBlinkObsSec, 8);
  assert.equal(sum2.maxContinuousBlinkObsSec, 4);
  assert.equal(sum2.blinkRatePerMin, null, 'Two disjoint 4s spans MUST yield null (never 7.5/min)');
  const rep2 = buildReplayModel(sum2);
  assert.equal(rep2.blinkRatePerMin, null, 'Replay must preserve null blinkRatePerMin for disjoint 4s+4s spans');

  // Case 3: Single uninterrupted 8.0s span (0..8s) with 1 blink -> valid 7.5/min
  const base3 = 8_000_000;
  const eng3 = new ComposureEngine({ nowMs: base3 });
  eng3.startCameraSession(base3);
  eng3.ingestValidation(0, base3, 30);
  eng3.startSprint({ mode: 'prose' }, base3);
  for (let tSec = 0; tSec <= 8; tSec += 1) {
    eng3.ingestMetrics(
      { face: { blinking: [{ detected: tSec === 3, stable: true, tSec }] } },
      base3 + tSec * 1000
    );
  }
  const sum3 = eng3.completeSprint({ mode: 'prose', durationSec: 10.0, finalWpm: 77, finalAcc: 99.0 }, base3 + 10000);
  assert.equal(sum3.blinkRatePerMin, 7.5, 'Single uninterrupted 8.0s span with 1 blink yields 7.5/min');
});

test('Typo at 17.5s outside [10.0, 16.0] hold zone counts as 0 (no +2.0s tail overshoot)', () => {
  const model = buildReplayModel({
    mode: 'prose',
    cameraUsed: true,
    durationSec: 25.0,
    finalWpm: 74,
    finalAcc: 97.5,
    holdZones: [{ start: 10.0, end: 16.0, durationSec: 6.0, clearedBy: 'live_exhale', settleSec: 2.0 }],
    typos: [{ t: 17.5, wpm: 68, cursor: 55 }],
    breathTrace: Array.from({ length: 26 }, (_, i) => ({ t: i, value: Math.sin(i * 0.5) })),
  });
  assert.equal(model.timingSequence.typosDuringHolds, 0, 'Typo at 17.5s must NOT count inside [10.0, 16.0] hold');
  assert.equal(model.timingSequence.matchedHolds, 0);
  assert.equal(model.timingSequence.leadTimeSec, null);
  assert.ok(model.headlineText.includes('zero typos during the hold'), `Expected zero typos headline, got: ${model.headlineText}`);

  // Typo inside [10.0, 16.0] still matches cleanly
  const modelIn = buildReplayModel({
    mode: 'prose',
    cameraUsed: true,
    durationSec: 25.0,
    finalWpm: 74,
    finalAcc: 97.5,
    holdZones: [{ start: 10.0, end: 16.0, durationSec: 6.0, clearedBy: 'live_exhale', settleSec: 2.0 }],
    typos: [
      { t: 13.5, wpm: 66, cursor: 40 },
      { t: 17.5, wpm: 68, cursor: 55 },
    ],
    breathTrace: Array.from({ length: 26 }, (_, i) => ({ t: i, value: Math.sin(i * 0.5) })),
  });
  assert.equal(modelIn.timingSequence.typosDuringHolds, 1, 'Only the 13.5s typo is strictly inside [10.0, 16.0]');
  assert.equal(modelIn.timingSequence.leadTimeSec, 3.5);
});

test('Raw string err.code (/srv/...) and unknown code 999 map strictly to closed 5-code enum + fixed public text', () => {
  const allowedSet = new Set(PUBLIC_SDK_ERROR_CODES);
  assert.deepEqual([...PUBLIC_SDK_ERROR_CODES].sort(), [
    'SDK_AUTH_FAILED',
    'SDK_CAMERA_ERROR',
    'SDK_FATAL_ERROR',
    'SDK_INTERNAL_ERROR',
    'SDK_SHUTDOWN_ERROR',
  ]);

  const leakyCode = '/srv/mock/Project Secret Notes.txt';
  for (const ctx of ['start', 'sdk_error', 'stopAsync', 'destroy', 'generic']) {
    for (const fatal of [false, true]) {
      const pLeaky = mapSafePublicErrorPayload(leakyCode, ctx, fatal);
      assert.equal(allowedSet.has(pLeaky.code), true, `Code "${pLeaky.code}" not in closed allowlist`);
      assert.equal(pLeaky.code.includes('/srv'), false);
      assert.equal(pLeaky.code.includes('Secret'), false);
      assert.equal(pLeaky.message.includes('/srv'), false);
      assert.equal(pLeaky.message.includes('Secret'), false);

      const pUnknown = mapSafePublicErrorPayload(999, ctx, fatal);
      assert.equal(allowedSet.has(pUnknown.code), true, `Code "${pUnknown.code}" not in closed allowlist`);
      assert.equal(pUnknown.code.includes('999'), false);
      assert.equal(pUnknown.message.includes('999'), false, `Dynamic 999 leaked in message: ${pUnknown.message}`);
    }
  }

  // Verify specific semantic mappings into the closed 5-code enum
  assert.equal(mapSafePublicErrorCode(2, 'sdk_error', true), 'SDK_AUTH_FAILED');
  assert.equal(mapSafePublicErrorCode(3, 'sdk_error', true), 'SDK_CAMERA_ERROR');
  assert.equal(mapSafePublicErrorCode(8, 'sdk_error', true), 'SDK_FATAL_ERROR');
  assert.equal(mapSafePublicErrorCode('STOP_ASYNC_FAILED', 'stopAsync', true), 'SDK_SHUTDOWN_ERROR');
  assert.equal(mapSafePublicErrorCode(5, 'sdk_error', false), 'SDK_INTERNAL_ERROR');

  // Verify sdk-worker.cjs source NEVER forwards raw `code` or `err.code` over IPC directly
  const workerSource = fs.readFileSync(path.join(REPO_ROOT, 'src', 'sdk-worker.cjs'), 'utf8');
  assert.equal(workerSource.includes('code: errCode'), false, 'sdk-worker.cjs must never forward raw errCode over IPC');
  assert.equal(workerSource.includes('SmartSpectra SDK reported error code ${'), false, 'sdk-worker.cjs must never interpolate numeric error codes');
});
