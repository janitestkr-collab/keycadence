'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { fork } = require('child_process');
const { ComposureEngine, ALLOWED_BREATH_HOLD_THRESHOLDS } = require('./composure-engine');
const {
  isFatalSdkError,
  loadApiKey,
  redactErrorText,
  scrubSecret,
} = require('./sdk-worker.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const WORKER_SCRIPT = path.join(__dirname, 'sdk-worker.cjs');
const VALID_PREVIEW_MODES = Object.freeze(new Set(['consent', 'calibrating', 'tension', 'replay']));
const HARD_MAX_CAMERA_SESSION_MS = 900000;
const HARD_CUTOFF_WATCHDOG_MS = 899000;
const DEFAULT_MAX_CAMERA_SESSION_MS = 300000;

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
});

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function resolveNodePathEnv(baseEnv = process.env) {
  const localSdkPath = path.join(REPO_ROOT, 'node_modules', '@smartspectra', 'node-sdk');
  const existing = baseEnv.NODE_PATH ? baseEnv.NODE_PATH.split(path.delimiter).filter(Boolean) : [];
  const customModules = (baseEnv.SMARTSPECTRA_NODE_PATH || '').trim();
  let usedCustomPath = false;

  if (!fs.existsSync(localSdkPath) && customModules && fs.existsSync(customModules)) {
    if (!existing.includes(customModules)) {
      existing.push(customModules);
    }
    usedCustomPath = true;
  }

  const envHasSdk = existing.some((dir) =>
    fs.existsSync(path.join(dir, '@smartspectra', 'node-sdk'))
  );

  return {
    nodePath: existing.join(path.delimiter),
    sdkAvailable: fs.existsSync(localSdkPath) || usedCustomPath || envHasSdk,
    usedFallback: usedCustomPath,
  };
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Request body too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('JSON body must be an object');
          err.statusCode = 400;
          return reject(err);
        }
        resolve(parsed);
      } catch (_) {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function createAppServer(options = {}) {
  const offlineMode = Boolean(options.offlineMode);
  const host = options.host || '127.0.0.1';
  const requestedPort = options.port !== undefined ? options.port : Number(process.env.PORT || 4317);
  let activePort = requestedPort;
  const engine = options.engine || new ComposureEngine();
  const baseEnv = options.env || process.env;
  const apiKey = options.apiKey !== undefined
    ? options.apiKey
    : loadApiKey({
        env: baseEnv,
        localEnvPath: options.localEnvPath,
        fallbackEnvPath: options.fallbackEnvPath,
      });

  // Optional process-scoped control token for local automation wrapper (e.g. hard 60s capture stop)
  const controlToken =
    options.controlToken !== undefined
      ? String(options.controlToken || '')
      : String(baseEnv.KEYCADENCE_CONTROL_TOKEN || '');

  const leaseTimeoutMs = options.leaseTimeoutMs ?? 15000;
  const disconnectGraceMs = options.disconnectGraceMs ?? 2500;
  const startTimeoutMs = options.startTimeoutMs ?? 25000;
  const stopTimeoutMs = options.stopTimeoutMs ?? 4000;
  const killGraceMs = options.killGraceMs ?? 350;
  const expiryTickMs = options.expiryTickMs ?? 1000;

  // Per-session monotonic camera cap (default 300,000 ms / 5 min; hard ceiling 900,000 ms / 15 min).
  // Honors explicit lower or higher MAX_CAMERA_SESSION_MS overrides (e.g. 54000 or 110000) within the ceiling.
  const rawBudget = Number(
    options.maxCameraSessionMs !== undefined
      ? options.maxCameraSessionMs
      : baseEnv.MAX_CAMERA_SESSION_MS !== undefined
        ? baseEnv.MAX_CAMERA_SESSION_MS
        : DEFAULT_MAX_CAMERA_SESSION_MS
  );
  const teardownMarginMs = stopTimeoutMs + killGraceMs * 2 + 500;
  const maxSchedulableBudgetMs = Math.max(50, HARD_MAX_CAMERA_SESSION_MS - teardownMarginMs);
  const maxCameraSessionMs = Number.isFinite(rawBudget) && rawBudget > 0
    ? Math.min(maxSchedulableBudgetMs, Math.max(50, Math.floor(rawBudget)))
    : Math.min(maxSchedulableBudgetMs, DEFAULT_MAX_CAMERA_SESSION_MS);

  const defaultHardCutoffMs = Math.min(
    HARD_CUTOFF_WATCHDOG_MS,
    maxCameraSessionMs + stopTimeoutMs + killGraceMs * 2 + 1000
  );
  const rawHardCutoff = options.hardCutoffMs !== undefined
    ? Number(options.hardCutoffMs)
    : defaultHardCutoffMs;
  const hardCutoffMs = Number.isFinite(rawHardCutoff) && rawHardCutoff > 0
    ? Math.min(HARD_CUTOFF_WATCHDOG_MS, Math.max(50, Math.floor(rawHardCutoff)))
    : defaultHardCutoffMs;

  const nodePathInfo = resolveNodePathEnv(baseEnv);
  const sseClients = new Set(); // Set<{ res, generation }>

  let ownerGeneration = 0;
  let activeOwnerToken = null;
  let ownerVisible = false;
  let ownerLastHeartbeatMs = 0;
  let disconnectStopTimer = null;

  // Per-session monotonic camera cap state (resets cleanly after verified Stop -> hardware release;
  // stays locked if exhausted by auto-cutoff or permanently locked by control stop).
  let cameraBudgetStartedMonoNs = null;
  let cameraBudgetTimer = null;
  let hardCutoffTimer = null;
  let hardCutoffArmed = false;
  let cameraBudgetExhausted = false;
  let cameraLockedByControl = false;
  let mirrorVisible = true;
  let lastStateSseEmitMs = 0;

  let worker = null;
  let workerReady = false;
  let pendingCameraListResolve = null;
  let currentSessionSeq = 0;
  let lifecycleFenceSeq = 0;
  let lastStopSeq = 0;
  let pendingStart = null; // { seq, generation, proc, cancelled, cancelReason, resolve, reject, timer }
  let pendingStop = null;  // { seq, proc, shutdownProcess, stoppedReceived, stopFailedError, exited, finishIfReady, fail }
  let teardownFaultLatched = false;
  let persistentTeardownFailure = null;
  let startInFlight = false;
  let activeStopCount = 0;
  let lifecycleQueue = Promise.resolve();
  let intentionalShutdown = false;

  function safeText(str) {
    return redactErrorText(scrubSecret(String(str || ''), apiKey), apiKey);
  }

  function bumpStopFence() {
    lastStopSeq = ++lifecycleFenceSeq;
    return lastStopSeq;
  }

  function latchTeardownFault(reasonMsg) {
    teardownFaultLatched = true;
    persistentTeardownFailure =
      persistentTeardownFailure ||
      safeText(reasonMsg || 'Camera teardown failed — verify hardware status.');
    return persistentTeardownFailure;
  }

  function isStartBlockedByState() {
    return Boolean(
      startInFlight ||
      activeStopCount > 0 ||
      pendingStart !== null ||
      pendingStop !== null ||
      teardownFaultLatched ||
      persistentTeardownFailure !== null ||
      engine.cameraState !== 'off' ||
      hasLiveWorker()
    );
  }

  function enqueueLifecycle(fn) {
    const run = lifecycleQueue.then(fn, fn);
    lifecycleQueue = run.catch(() => {});
    return run;
  }

  function getBudgetElapsedMs() {
    if (cameraBudgetStartedMonoNs === null) return 0;
    const diffNs = process.hrtime.bigint() - cameraBudgetStartedMonoNs;
    return Math.max(0, Number(diffNs) / 1e6);
  }

  function getBudgetRemainingMs() {
    if (cameraBudgetExhausted || cameraLockedByControl) return 0;
    return Math.max(0, Math.round(maxCameraSessionMs - getBudgetElapsedMs()));
  }

  function clearBudgetTimer() {
    if (cameraBudgetTimer) {
      clearTimeout(cameraBudgetTimer);
      cameraBudgetTimer = null;
    }
  }

  function clearHardCutoffTimer() {
    if (hardCutoffTimer) {
      clearTimeout(hardCutoffTimer);
      hardCutoffTimer = null;
    }
    hardCutoffArmed = false;
  }

  function resetPerSessionBudget() {
    clearBudgetTimer();
    clearHardCutoffTimer();
    cameraBudgetStartedMonoNs = null;
  }

  function buildStatePayload(nowMs = Date.now(), baseSnap = null) {
    const snap = baseSnap || engine.getSnapshot(nowMs);
    const sessionElapsedMs =
      engine.cameraState === 'active' ||
      engine.cameraState === 'starting' ||
      engine.cameraState === 'stopping'
        ? Math.round(getBudgetElapsedMs())
        : 0;
    return {
      ...snap,
      sessionElapsedMs,
      sessionLimitMs: maxCameraSessionMs,
      mirrorVisible,
      calibratingPreview: snap.calibratingPreview || {
        active: false,
        calibrating: true,
        upperTracePreview: [],
      },
    };
  }

  function isOwnerLeaseExpired(nowMs = Date.now()) {
    if (!activeOwnerToken) return true;
    return nowMs - ownerLastHeartbeatMs > leaseTimeoutMs;
  }

  function hasActiveOwnerSse(gen = ownerGeneration) {
    if (!activeOwnerToken || gen !== ownerGeneration) return false;
    for (const client of sseClients) {
      if (client.generation === gen && !client.res.writableEnded && !client.res.destroyed) {
        return true;
      }
    }
    return false;
  }

  function isOwnerEligibleForCamera(gen = ownerGeneration) {
    return (
      Boolean(activeOwnerToken) &&
      gen === ownerGeneration &&
      !isOwnerLeaseExpired() &&
      ownerVisible === true &&
      hasActiveOwnerSse(gen)
    );
  }

  function isAllowedHostHeader(hostHeader) {
    if (!hostHeader || typeof hostHeader !== 'string') return false;
    const lower = hostHeader.trim().toLowerCase();
    const expectedPort = activePort || requestedPort;
    const allowed = new Set([
      `127.0.0.1:${expectedPort}`,
      `localhost:${expectedPort}`,
      `[::1]:${expectedPort}`,
    ]);
    if (expectedPort === 80) {
      allowed.add('127.0.0.1');
      allowed.add('localhost');
      allowed.add('[::1]');
    }
    return allowed.has(lower);
  }

  function isAllowedOrigin(req) {
    const expectedPort = activePort || requestedPort;
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const lower = String(origin).trim().toLowerCase();
      const allowedOrigins = new Set([
        `http://127.0.0.1:${expectedPort}`,
        `http://localhost:${expectedPort}`,
        `http://[::1]:${expectedPort}`,
      ]);
      if (expectedPort === 80) {
        allowedOrigins.add('http://127.0.0.1');
        allowedOrigins.add('http://localhost');
        allowedOrigins.add('http://[::1]');
      }
      if (!allowedOrigins.has(lower)) {
        return false;
      }
    }
    const secFetchSite = req.headers['sec-fetch-site'];
    if (secFetchSite !== undefined) {
      const site = String(secFetchSite).trim().toLowerCase();
      if (site !== 'same-origin' && site !== 'none') {
        return false;
      }
    }
    return true;
  }

  function hasJsonContentType(req) {
    const ct = req.headers['content-type'];
    if (typeof ct !== 'string') return false;
    const mime = ct.split(';')[0].trim().toLowerCase();
    return mime === 'application/json';
  }

  function authorizeRequest(
    req,
    { body = null, queryToken = null, allowControl = false, conflictOnMismatch = false, refreshHeartbeat = true } = {}
  ) {
    const controlHeader = req.headers['x-keycadence-control'];
    if (allowControl && controlToken && typeof controlHeader === 'string' && safeEqual(controlHeader, controlToken)) {
      return { ok: true, role: 'control', generation: ownerGeneration };
    }

    const token =
      (typeof req.headers['x-keycadence-owner'] === 'string' && req.headers['x-keycadence-owner'].trim()) ||
      (body && typeof body.ownerToken === 'string' && body.ownerToken.trim()) ||
      (typeof queryToken === 'string' && queryToken.trim()) ||
      '';

    if (!activeOwnerToken || isOwnerLeaseExpired()) {
      return {
        ok: false,
        status: 403,
        error: 'An active visible studio session claim is required.',
      };
    }

    if (!token) {
      return {
        ok: false,
        status: 403,
        error: 'Missing session owner token.',
      };
    }

    if (!safeEqual(token, activeOwnerToken)) {
      return {
        ok: false,
        status: conflictOnMismatch ? 409 : 403,
        error: conflictOnMismatch
          ? 'Another active studio window owns this local camera session.'
          : 'Invalid session owner token.',
      };
    }

    if (refreshHeartbeat && ownerVisible) {
      ownerLastHeartbeatMs = Date.now();
    }
    return { ok: true, role: 'owner', generation: ownerGeneration };
  }

  function closeSseClients(targetGen = null) {
    for (const client of [...sseClients]) {
      if (targetGen === null || client.generation === targetGen) {
        try {
          client.res.end();
        } catch (_) {}
        sseClients.delete(client);
      }
    }
  }

  function broadcastSse(eventName, payload, targetGen = ownerGeneration) {
    if (targetGen !== ownerGeneration) return;
    if (eventName === 'state') {
      lastStateSseEmitMs = Date.now();
    }
    const raw = JSON.stringify(payload);
    const scrubbed = apiKey && apiKey.length >= 4 ? raw.split(apiKey).join('[REDACTED_KEY]') : raw;
    const frame = `event: ${eventName}\ndata: ${scrubbed}\n\n`;
    for (const client of [...sseClients]) {
      if (client.generation !== targetGen) continue;
      try {
        client.res.write(frame);
      } catch (_) {
        sseClients.delete(client);
      }
    }
  }

  function clearDisconnectTimer() {
    if (disconnectStopTimer) {
      clearTimeout(disconnectStopTimer);
      disconnectStopTimer = null;
    }
  }

  function cancelPendingStart(reason) {
    bumpStopFence();
    if (pendingStart && !pendingStart.cancelled) {
      const ps = pendingStart;
      ps.cancelled = true;
      ps.cancelReason = reason;
      clearTimeout(ps.timer);
      pendingStart = null;
      ps.reject(
        Object.assign(new Error(`Camera start cancelled (${reason}).`), {
          code: 'START_CANCELLED',
          cancelled: true,
          reason,
        })
      );
      return true;
    }
    return false;
  }

  function hasLiveWorker() {
    return Boolean(worker && !worker.__kcExited);
  }

  function spawnWorkerIfNeeded() {
    if (hasLiveWorker()) return worker;

    let proc;
    if (typeof options.workerFactory === 'function') {
      proc = options.workerFactory();
    } else {
      const childEnv = {
        ...process.env,
        ...(options.env || {}),
      };
      if (nodePathInfo.nodePath) {
        childEnv.NODE_PATH = nodePathInfo.nodePath;
      }
      if (nodePathInfo.usedFallback) {
        // Isolate runtime cache directory inside repo-local .tmp when using a custom SDK path
        const tmpRoot = path.join(REPO_ROOT, '.tmp', 'sdk-runtime');
        const localAppData = path.join(tmpRoot, 'localappdata');
        fs.mkdirSync(localAppData, { recursive: true });
        childEnv.LOCALAPPDATA = localAppData;
        childEnv.TEMP = tmpRoot;
        childEnv.TMP = tmpRoot;
      }
      delete childEnv.ELECTRON_RUN_AS_NODE;

      proc = fork(WORKER_SCRIPT, [], {
        cwd: REPO_ROOT,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      // Drain worker stdout/stderr continuously so native C++/MediaPipe logs never fill the Windows 4KB pipe buffer and deadlock start()/stopAsync()
      if (proc.stdout) proc.stdout.resume();
      if (proc.stderr) proc.stderr.resume();
    }

    proc.__kcExited = false;
    worker = proc;
    workerReady = false;

    proc.on('message', (msg) => {
      if (proc !== worker) return;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'ready') {
        workerReady = true;
        return;
      }

      if (msg.type === 'cameras') {
        if (pendingCameraListResolve) {
          const resolve = pendingCameraListResolve;
          pendingCameraListResolve = null;
          resolve(Array.isArray(msg.cameras) ? msg.cameras : []);
        }
        return;
      }

      const msgSeq = msg.sessionSeq;
      const isStaleSeq = typeof msgSeq === 'number' && msgSeq !== currentSessionSeq;

      if (msg.type === 'started') {
        if (isStaleSeq) return;
        if (pendingStart && (msgSeq === undefined || msgSeq === pendingStart.seq)) {
          const ps = pendingStart;
          pendingStart = null;
          clearTimeout(ps.timer);
          ps.resolve(msg);
        }
        return;
      }

      if (msg.type === 'start_failed') {
        if (isStaleSeq) return;
        const cleanMsg = safeText(msg.message || 'Camera failed to start');
        if (pendingStart && (msgSeq === undefined || msgSeq === pendingStart.seq)) {
          const ps = pendingStart;
          pendingStart = null;
          clearTimeout(ps.timer);
          ps.reject(Object.assign(new Error(cleanMsg), { code: msg.code || 'START_FAILED' }));
        } else {
          triggerFatalWorkerTeardown(currentSessionSeq, msg.code || 'START_FAILED', cleanMsg, ownerGeneration);
        }
        return;
      }

      if (msg.type === 'stopped') {
        if (isStaleSeq) return;
        if (pendingStop && pendingStop.proc === proc && (msgSeq === undefined || msgSeq === pendingStop.seq)) {
          pendingStop.stoppedReceived = true;
          pendingStop.finishIfReady();
          return;
        }
        // Unsolicited clean stop for active session
        if (!teardownFaultLatched && (engine.cameraState === 'active' || engine.cameraState === 'stopping')) {
          clearBudgetTimer();
          if (!hasLiveWorker()) {
            clearHardCutoffTimer();
            if (!cameraBudgetExhausted && !cameraLockedByControl) {
              cameraBudgetStartedMonoNs = null;
            }
          }
          const snap = buildStatePayload(Date.now(), engine.confirmCameraStopped(Date.now()));
          broadcastSse('state', snap, ownerGeneration);
        }
        return;
      }

      if (msg.type === 'stop_failed') {
        if (isStaleSeq) return;
        const cleanMsg = safeText(msg.message || 'Camera teardown failed');
        latchTeardownFault(cleanMsg);
        if (pendingStop && pendingStop.proc === proc && (msgSeq === undefined || msgSeq === pendingStop.seq)) {
          pendingStop.stopFailedError = cleanMsg;
          pendingStop.fail(cleanMsg);
          return;
        }
        clearBudgetTimer();
        const snap = buildStatePayload(Date.now(), engine.failCameraState(cleanMsg, 'STOP_FAILED', Date.now()));
        broadcastSse('error', { code: 'STOP_FAILED', message: cleanMsg, retryable: false, fatal: true }, ownerGeneration);
        broadcastSse('state', snap, ownerGeneration);
        return;
      }

      if (msg.type === 'processingStatus') {
        if (isStaleSeq) return;
        // ProcessingStatus.kError === 5 -> always enforce bounded worker teardown (never leave worker running)
        if (msg.statusCode === 5 && (engine.cameraState === 'active' || engine.cameraState === 'starting')) {
          const cleanMsg = 'SmartSpectra processing entered error state.';
          if (pendingStart) {
            const ps = pendingStart;
            pendingStart = null;
            clearTimeout(ps.timer);
            ps.reject(Object.assign(new Error(cleanMsg), { code: 'PROCESSING_ERROR' }));
          } else {
            triggerFatalWorkerTeardown(currentSessionSeq, 'PROCESSING_ERROR', cleanMsg, ownerGeneration);
          }
        }
        return;
      }

      if (msg.type === 'frameStats') {
        // Accept final flushed frameStats even during 'stopping' so Stop telemetry is never dropped
        if (isStaleSeq) return;
        if (!engine.cameraActive && engine.cameraState !== 'stopping' && msg.finalFlush !== true) return;
        engine.ingestFrameStats(msg);
        return;
      }

      if (msg.type === 'validationStatus') {
        if (isStaleSeq || !engine.cameraActive) return;
        const atMs = msg.atMs || Date.now();
        const framing = engine.ingestValidation(msg.code, atMs, msg.fps, {
          framesSent: msg.framesSent,
          framesDropped: msg.framesDropped,
          fpsWindowSec: msg.fpsWindowSec,
          sustainedFps: msg.sustainedFps,
          sustainedFpsWindowSec: msg.sustainedFpsWindowSec,
        });
        broadcastSse('framing', framing, ownerGeneration);
        broadcastSse('state', buildStatePayload(atMs), ownerGeneration);
        return;
      }

      if (msg.type === 'metrics') {
        if (isStaleSeq || !engine.cameraActive) return;
        // Emit automatic exhale toast ONLY when a brand-new live_exhale event is appended in this call
        const prevExhaleCount = engine.exhaleResets.length;
        const atMs = msg.atMs || Date.now();
        const snapshot = engine.ingestMetrics(msg.metrics, atMs);
        broadcastSse('state', buildStatePayload(atMs, snapshot), ownerGeneration);
        if (engine.exhaleResets.length > prevExhaleCount) {
          const freshEvt = engine.exhaleResets[engine.exhaleResets.length - 1];
          if (freshEvt && freshEvt.reason === 'live_exhale') {
            broadcastSse(
              'toast',
              {
                message: 'Smooth exhale detected — aura cleared automatically',
                reason: 'live_exhale',
                t: freshEvt.t,
              },
              ownerGeneration
            );
          }
        }
        return;
      }

      if (msg.type === 'frame') {
        if (isStaleSeq || !engine.cameraActive) return;
        broadcastSse(
          'frame',
          {
            dataUrl: msg.dataUrl,
            width: msg.width,
            height: msg.height,
            atMs: msg.atMs,
          },
          ownerGeneration
        );
        return;
      }

      if (msg.type === 'error') {
        if (isStaleSeq) return;
        const cleanMsg = safeText(msg.message);
        const fatal = msg.fatal === true || isFatalSdkError(msg.code, msg.retryable);
        if (!fatal) {
          broadcastSse(
            'error',
            {
              code: msg.code,
              message: cleanMsg,
              retryable: Boolean(msg.retryable),
              fatal: false,
            },
            ownerGeneration
          );
          return;
        }
        if (pendingStart) {
          const ps = pendingStart;
          pendingStart = null;
          clearTimeout(ps.timer);
          ps.reject(Object.assign(new Error(cleanMsg || `Fatal SDK error (${msg.code})`), { code: msg.code }));
        } else if (engine.cameraState === 'active' || engine.cameraState === 'starting') {
          triggerFatalWorkerTeardown(
            currentSessionSeq,
            msg.code,
            cleanMsg || `Fatal SDK error (${msg.code})`,
            ownerGeneration
          );
        } else {
          broadcastSse('error', { code: msg.code, message: cleanMsg, retryable: false, fatal: true }, ownerGeneration);
        }
      }
    });

    proc.on('exit', (exitCode, signal) => {
      proc.__kcExited = true;
      if (proc === worker) {
        worker = null;
        workerReady = false;
      }
      if (pendingCameraListResolve) {
        const resolve = pendingCameraListResolve;
        pendingCameraListResolve = null;
        resolve([]);
      }
      if (pendingStart && pendingStart.proc === proc) {
        const ps = pendingStart;
        pendingStart = null;
        clearTimeout(ps.timer);
        ps.reject(
          Object.assign(
            new Error(`Camera worker exited before starting (code=${exitCode ?? 'null'}, signal=${signal ?? 'null'}).`),
            { code: 'WORKER_EXITED' }
          )
        );
      }
      if (pendingStop && pendingStop.proc === proc) {
        pendingStop.exited = true;
        if (!pendingStop.stoppedReceived && !pendingStop.stopFailedError) {
          pendingStop.stopFailedError = `Camera worker exited without stop confirmation (code=${exitCode ?? 'null'}, signal=${signal ?? 'null'}).`;
          latchTeardownFault(pendingStop.stopFailedError);
        }
        pendingStop.finishIfReady();
        return;
      }
      if (!intentionalShutdown && (engine.cameraState === 'active' || engine.cameraState === 'starting' || engine.cameraState === 'stopping')) {
        clearBudgetTimer();
        clearHardCutoffTimer();
        const cleanMsg = 'Camera worker exited unexpectedly — camera session stopped.';
        latchTeardownFault(cleanMsg);
        const nowMs = Date.now();
        const snap = buildStatePayload(nowMs, engine.failCameraState(cleanMsg, 'WORKER_EXITED', nowMs));
        broadcastSse('error', { code: 'WORKER_EXITED', message: cleanMsg, retryable: false, fatal: true }, ownerGeneration);
        broadcastSse('state', snap, ownerGeneration);
      }
    });

    return proc;
  }

  function waitForProcessExit(proc, timeoutMs) {
    if (!proc || proc.__kcExited) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      const onExit = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(true);
      };
      const t = setTimeout(() => {
        if (done) return;
        done = true;
        if (typeof proc.off === 'function') proc.off('exit', onExit);
        else if (typeof proc.removeListener === 'function') proc.removeListener('exit', onExit);
        resolve(Boolean(proc.__kcExited));
      }, timeoutMs);
      proc.once('exit', onExit);
    });
  }

  /**
   * Bounded worker teardown: sends `shutdown` (triggering stopAsync() + destroy()),
   * awaits BOTH `stopped` AND `exit`, and escalates SIGTERM -> SIGKILL on timeout or stop_failed.
   * Never reports ok:true if forced-killed or stop_failed occurred.
   */
  async function teardownWorkerBounded(proc, seq, shutdownProcess = true) {
    if (!proc || proc.__kcExited) {
      if (proc === worker) {
        worker = null;
        workerReady = false;
      }
      return { ok: true, exited: true, forcedKill: false, errorMsg: null };
    }

    const result = await new Promise((resolve) => {
      let settled = false;
      const settle = (ok, errorMsg = null, timedOut = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (pendingStop && pendingStop.proc === proc && pendingStop.seq === seq) {
          pendingStop = null;
        }
        resolve({ ok, errorMsg, timedOut });
      };

      const stateObj = {
        seq,
        proc,
        shutdownProcess,
        stoppedReceived: false,
        stopFailedError: null,
        exited: Boolean(proc.__kcExited),
        finishIfReady() {
          if (stateObj.stopFailedError) {
            settle(false, stateObj.stopFailedError, false);
            return;
          }
          if (shutdownProcess) {
            if (stateObj.stoppedReceived && stateObj.exited) {
              settle(true, null, false);
            }
          } else if (stateObj.stoppedReceived) {
            settle(true, null, false);
          }
        },
        fail(errMsg) {
          settle(false, errMsg, false);
        },
      };
      pendingStop = stateObj;

      const timer = setTimeout(() => {
        settle(false, 'Camera worker did not confirm stop before timeout.', true);
      }, stopTimeoutMs);

      try {
        proc.send({ type: shutdownProcess ? 'shutdown' : 'stop', sessionSeq: seq });
      } catch (err) {
        settle(false, safeText(err && err.message ? err.message : String(err)), false);
      }
    });

    let forcedKill = false;
    if (shutdownProcess && !proc.__kcExited) {
      // Escalate SIGTERM -> SIGKILL so delayed startup or failed stop NEVER escapes teardown
      forcedKill = true;
      try {
        proc.kill('SIGTERM');
      } catch (_) {}
      const exitedAfterTerm = await waitForProcessExit(proc, killGraceMs);
      if (!exitedAfterTerm && !proc.__kcExited) {
        try {
          proc.kill('SIGKILL');
        } catch (_) {}
        await waitForProcessExit(proc, killGraceMs);
      }
    }

    if (proc.__kcExited && proc === worker) {
      worker = null;
      workerReady = false;
    }

    return {
      ok: Boolean(result.ok && (!shutdownProcess || proc.__kcExited) && !forcedKill),
      exited: Boolean(proc.__kcExited),
      forcedKill,
      errorMsg: result.errorMsg,
    };
  }

  function triggerFatalWorkerTeardown(seq, code, cleanMsg, targetGen) {
    enqueueLifecycle(async () => {
      if (seq !== currentSessionSeq && !hasLiveWorker()) return;
      clearBudgetTimer();
      clearHardCutoffTimer();
      clearDisconnectTimer();
      const proc = worker;
      if (proc && !proc.__kcExited) {
        const td = await teardownWorkerBounded(proc, seq, true);
        if (!td.ok) {
          latchTeardownFault(td.errorMsg || cleanMsg);
        }
      }
      const nowMs = Date.now();
      const snap = buildStatePayload(nowMs, engine.failCameraState(cleanMsg, code, nowMs));
      broadcastSse('error', { code, message: cleanMsg, retryable: false, fatal: true }, targetGen);
      broadcastSse('state', snap, targetGen);
    });
  }

  function armHardCutoffWatchdog(expectedGen) {
    if (hardCutoffArmed) return;
    hardCutoffArmed = true;
    const remainingHardMs = Math.max(0, Math.round(hardCutoffMs - getBudgetElapsedMs()));
    const fireHardCutoff = () => {
      hardCutoffTimer = null;
      hardCutoffArmed = false;
      cameraBudgetExhausted = true;
      cancelPendingStart('hard_cutoff_exceeded');
      const proc = worker;
      if (proc && !proc.__kcExited) {
        const errMsg = 'Hard safety cutoff reached — camera worker forcefully terminated.';
        latchTeardownFault(errMsg);
        try {
          proc.kill('SIGKILL');
        } catch (_) {}
        const nowMs = Date.now();
        const snap = buildStatePayload(nowMs, engine.failCameraState(errMsg, 'HARD_CUTOFF_KILL', nowMs));
        broadcastSse('error', { code: 'HARD_CUTOFF_KILL', message: errMsg, retryable: false, fatal: true }, expectedGen);
        broadcastSse('state', snap, expectedGen);
      } else if (engine.cameraState === 'active' || engine.cameraState === 'starting') {
        stopWorkerSerialized(true, 'hard_cutoff_exceeded', null).catch(() => {});
      }
    };
    hardCutoffTimer = setTimeout(fireHardCutoff, remainingHardMs);
    if (typeof hardCutoffTimer.unref === 'function') hardCutoffTimer.unref();
  }

  function armCameraBudgetTimer(expectedGen) {
    clearBudgetTimer();
    if (cameraBudgetStartedMonoNs === null) {
      cameraBudgetStartedMonoNs = process.hrtime.bigint();
    }
    // Independent last-resort hard cutoff watchdog for this session
    armHardCutoffWatchdog(expectedGen);
    const remainingMs = Math.max(0, Math.round(maxCameraSessionMs - getBudgetElapsedMs()));
    const fireBudgetStop = () => {
      cameraBudgetTimer = null;
      cameraBudgetExhausted = true;
      cancelPendingStart('camera_budget_exceeded');
      // Announce "camera hardware stopped" ONLY after acknowledged clean worker exit (NEVER before shutdown)
      stopWorkerSerialized(true, 'camera_budget_exceeded', null)
        .then((res) => {
          if (
            res &&
            res.ok &&
            engine.cameraState === 'off' &&
            !hasLiveWorker() &&
            !teardownFaultLatched &&
            !persistentTeardownFailure
          ) {
            broadcastSse(
              'toast',
              { message: 'Hard camera session budget reached — camera hardware stopped.' },
              expectedGen
            );
          }
        })
        .catch(() => {});
    };
    if (remainingMs <= 0) {
      fireBudgetStop();
      return false;
    }
    cameraBudgetTimer = setTimeout(fireBudgetStop, remainingMs);
    if (typeof cameraBudgetTimer.unref === 'function') cameraBudgetTimer.unref();
    return true;
  }

  async function stopWorkerInternal(shutdownProcess = true, reason = 'user_stop', expectedGen = null) {
    clearDisconnectTimer();
    clearBudgetTimer();

    if (expectedGen !== null && expectedGen !== ownerGeneration) {
      return {
        ok: false,
        status: 409,
        error: 'Stale owner generation — stop request ignored.',
        state: buildStatePayload(Date.now()),
        reason,
      };
    }

    const seq = currentSessionSeq;

    if (!hasLiveWorker()) {
      clearHardCutoffTimer();
      // Persist forced/failed teardown failure through ALL retries — NEVER mask forced/unexpected exit as clean 200/off
      if (teardownFaultLatched || persistentTeardownFailure) {
        const errText = latchTeardownFault(persistentTeardownFailure);
        if (engine.cameraState !== 'error') {
          engine.failCameraState(errText, 'STOP_FAILED', Date.now());
        }
        const snap = buildStatePayload(Date.now());
        broadcastSse('state', snap, ownerGeneration);
        return {
          ok: false,
          status: 500,
          error: errText,
          state: snap,
          reason,
        };
      }
      if (
        !cameraBudgetExhausted &&
        !cameraLockedByControl &&
        reason !== 'camera_budget_exceeded' &&
        reason !== 'hard_cutoff_exceeded' &&
        reason !== 'control_stop'
      ) {
        cameraBudgetStartedMonoNs = null;
      }
      if (engine.cameraState !== 'off') {
        const nowMs = Date.now();
        const snap = buildStatePayload(nowMs, engine.confirmCameraStopped(nowMs));
        broadcastSse('state', snap, ownerGeneration);
        return { ok: true, status: 200, state: snap, reason };
      }
      return { ok: true, status: 200, state: buildStatePayload(Date.now()), reason };
    }

    const stoppingNowMs = Date.now();
    const stoppingSnap = buildStatePayload(stoppingNowMs, engine.beginCameraStop(stoppingNowMs));
    broadcastSse('state', stoppingSnap, ownerGeneration);

    const proc = worker;
    const result = await teardownWorkerBounded(proc, seq, shutdownProcess);

    // Latch fault on any failed/forced teardown AND check teardownFaultLatched even if a retry later succeeds!
    if (!result.ok || teardownFaultLatched || persistentTeardownFailure) {
      clearHardCutoffTimer();
      const cleanMsg = latchTeardownFault(
        result.errorMsg || persistentTeardownFailure || 'Camera teardown failed — verify hardware status.'
      );
      const errNowMs = Date.now();
      const snap = buildStatePayload(errNowMs, engine.failCameraState(cleanMsg, 'STOP_FAILED', errNowMs));
      broadcastSse('error', { code: 'STOP_FAILED', message: cleanMsg, retryable: false, fatal: true }, ownerGeneration);
      broadcastSse('state', snap, ownerGeneration);
      return { ok: false, status: 500, error: cleanMsg, state: snap, reason };
    }

    // Verified clean stopAsync() + destroy() + worker process exit: clear watchdog and reset per-session cap
    // so the user can initiate a fresh Consent Start in the same server process with zero zombie workers.
    clearHardCutoffTimer();
    if (
      !cameraBudgetExhausted &&
      !cameraLockedByControl &&
      reason !== 'camera_budget_exceeded' &&
      reason !== 'hard_cutoff_exceeded' &&
      reason !== 'control_stop'
    ) {
      cameraBudgetStartedMonoNs = null;
    }

    const stoppedNowMs = Date.now();
    const stoppedSnap = buildStatePayload(stoppedNowMs, engine.confirmCameraStopped(stoppedNowMs));
    broadcastSse('state', stoppedSnap, ownerGeneration);
    return { ok: true, status: 200, state: stoppedSnap, reason };
  }

  function stopWorkerSerialized(shutdownProcess = true, reason = 'user_stop', expectedGen = null) {
    activeStopCount += 1;
    // Advance monotonic stop fence and latch immediate cancellation if a camera start is in flight or pending body!
    if (expectedGen === null || expectedGen === ownerGeneration) {
      cancelPendingStart(reason);
    }
    return enqueueLifecycle(async () => {
      try {
        return await stopWorkerInternal(shutdownProcess, reason, expectedGen);
      } finally {
        activeStopCount = Math.max(0, activeStopCount - 1);
      }
    });
  }

  function startCameraSerialized(cameraId = null, expectedGen = ownerGeneration, requestSeq = ++lifecycleFenceSeq) {
    startInFlight = true;
    return enqueueLifecycle(async () => {
      try {
        // Recheck monotonic stop fence, owner generation, active visible SSE, budget, and state on dequeue
        if (requestSeq < lastStopSeq) {
          return {
            ok: false,
            status: 409,
            error: 'Camera start was superseded by a newer stop or revocation.',
            state: buildStatePayload(Date.now()),
          };
        }

        if (expectedGen !== ownerGeneration || !isOwnerEligibleForCamera(expectedGen)) {
          return {
            ok: false,
            status: 403,
            error: 'An active visible studio window with a connected SSE stream is required to start the camera.',
            state: buildStatePayload(Date.now()),
          };
        }

        if (cameraBudgetExhausted || cameraLockedByControl || (cameraBudgetStartedMonoNs !== null && getBudgetRemainingMs() <= 0)) {
          cameraBudgetExhausted = true;
          return {
            ok: false,
            status: 409,
            error: 'Camera session budget is exhausted or locked after capture stop.',
            state: buildStatePayload(Date.now()),
          };
        }

        if (
          activeStopCount > 0 ||
          teardownFaultLatched ||
          persistentTeardownFailure !== null ||
          engine.cameraState !== 'off' ||
          hasLiveWorker()
        ) {
          return {
            ok: false,
            status: 409,
            error: `Cannot start camera while state is "${engine.cameraState}".`,
            state: buildStatePayload(Date.now()),
          };
        }

        currentSessionSeq += 1;
        const seq = currentSessionSeq;
        const startNowMs = Date.now();
        const startingSnap = buildStatePayload(startNowMs, engine.beginCameraStart(startNowMs));
        broadcastSse('state', startingSnap, expectedGen);

        // Start monotonic per-session camera budget from startup
        const budgetOk = armCameraBudgetTimer(expectedGen);
        if (!budgetOk) {
          const snap = buildStatePayload(Date.now(), engine.confirmCameraStopped(Date.now()));
          broadcastSse('state', snap, expectedGen);
          return {
            ok: false,
            status: 409,
            error: 'Camera session budget exhausted before startup.',
            state: snap,
          };
        }

        let proc;
        try {
          proc = spawnWorkerIfNeeded();
        } catch (err) {
          resetPerSessionBudget();
          const cleanMsg = safeText(err && err.message ? err.message : String(err));
          const nowMs = Date.now();
          const snap = buildStatePayload(nowMs, engine.failCameraState(cleanMsg, 'WORKER_SPAWN_FAILED', nowMs));
          broadcastSse('error', { code: 'WORKER_SPAWN_FAILED', message: cleanMsg, retryable: false, fatal: true }, expectedGen);
          broadcastSse('state', snap, expectedGen);
          return { ok: false, status: 500, error: cleanMsg, state: snap };
        }

        try {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              if (pendingStart && pendingStart.seq === seq) {
                pendingStart = null;
                reject(
                  Object.assign(new Error('Timed out waiting for camera worker to confirm start.'), {
                    code: 'START_TIMEOUT',
                  })
                );
              }
            }, startTimeoutMs);
            pendingStart = {
              seq,
              generation: expectedGen,
              proc,
              cancelled: false,
              cancelReason: null,
              resolve,
              reject,
              timer,
            };
            try {
              proc.send({ type: 'start', cameraId: cameraId || null, sessionSeq: seq, mirrorVisible });
            } catch (sendErr) {
              pendingStart = null;
              clearTimeout(timer);
              reject(sendErr);
            }
          });
        } catch (err) {
          // Force bounded worker teardown immediately on cancel, timeout, status 5, or fatal start error
          clearBudgetTimer();
          const td = await teardownWorkerBounded(proc, seq, true);
          clearHardCutoffTimer();
          if (err && err.cancelled === true) {
            if (td.ok && !teardownFaultLatched) {
              if (!cameraBudgetExhausted && !cameraLockedByControl) {
                cameraBudgetStartedMonoNs = null;
              }
              const nowMs = Date.now();
              const stoppedSnap = buildStatePayload(nowMs, engine.confirmCameraStopped(nowMs));
              broadcastSse('state', stoppedSnap, expectedGen);
              return {
                ok: false,
                status: 409,
                cancelled: true,
                error: safeText(err.message || 'Camera start cancelled.'),
                state: stoppedSnap,
              };
            }
            const cleanTeardownErr = latchTeardownFault(td.errorMsg || 'Camera start cancellation teardown failed.');
            const nowMs = Date.now();
            const errSnap = buildStatePayload(nowMs, engine.failCameraState(cleanTeardownErr, 'STOP_FAILED', nowMs));
            broadcastSse('error', { code: 'STOP_FAILED', message: cleanTeardownErr, retryable: false, fatal: true }, expectedGen);
            broadcastSse('state', errSnap, expectedGen);
            return { ok: false, status: 500, error: cleanTeardownErr, state: errSnap };
          }

          if (!td.ok) {
            latchTeardownFault(td.errorMsg || 'Camera teardown failed after start error.');
          }
          const cleanMsg = safeText(err && err.message ? err.message : String(err));
          const code = err && err.code !== undefined ? err.code : 'START_FAILED';
          const nowMs = Date.now();
          const snap = buildStatePayload(nowMs, engine.failCameraState(cleanMsg, code, nowMs));
          broadcastSse('error', { code, message: cleanMsg, retryable: false, fatal: true }, expectedGen);
          broadcastSse('state', snap, expectedGen);
          return { ok: false, status: 502, error: cleanMsg, state: snap };
        }

        // Recheck stop fence, eligibility & budget after worker acknowledged start (in case revoked mid-flight)
        if (
          requestSeq < lastStopSeq ||
          expectedGen !== ownerGeneration ||
          !isOwnerEligibleForCamera(expectedGen) ||
          cameraBudgetExhausted ||
          cameraLockedByControl ||
          getBudgetRemainingMs() <= 0
        ) {
          clearBudgetTimer();
          const td = await teardownWorkerBounded(proc, seq, true);
          clearHardCutoffTimer();
          if (td.ok && !teardownFaultLatched) {
            if (!cameraBudgetExhausted && !cameraLockedByControl) {
              cameraBudgetStartedMonoNs = null;
            }
            const nowMs = Date.now();
            const stoppedSnap = buildStatePayload(nowMs, engine.confirmCameraStopped(nowMs));
            broadcastSse('state', stoppedSnap, expectedGen);
            return {
              ok: false,
              status: 409,
              error: 'Session visibility, SSE stream, or camera budget was revoked during startup.',
              state: stoppedSnap,
            };
          }
          const cleanTeardownErr = latchTeardownFault(td.errorMsg || 'Failed to tear down revoked camera startup.');
          const nowMs = Date.now();
          const errSnap = buildStatePayload(nowMs, engine.failCameraState(cleanTeardownErr, 'STOP_FAILED', nowMs));
          broadcastSse('state', errSnap, expectedGen);
          return { ok: false, status: 500, error: errSnap.cameraError.message, state: errSnap };
        }

        const activeNowMs = Date.now();
        const activeSnap = buildStatePayload(activeNowMs, engine.confirmCameraStarted(activeNowMs));
        broadcastSse('state', activeSnap, expectedGen);
        return { ok: true, status: 200, state: activeSnap };
      } finally {
        startInFlight = false;
      }
    });
  }

  // Heartbeat lease monitor: automatically stops camera, closes old SSE, wipes history & releases stale owner
  const leaseSweepMs = Math.min(2000, Math.max(50, Math.floor(leaseTimeoutMs / 3)));
  const leaseInterval = setInterval(() => {
    if (!activeOwnerToken) return;
    if (!isOwnerLeaseExpired()) return;

    const expiredGen = ownerGeneration;
    closeSseClients(expiredGen);
    cancelPendingStart('lease_expired');

    if (engine.cameraState === 'active' || engine.cameraState === 'starting' || hasLiveWorker()) {
      stopWorkerSerialized(true, 'lease_expired', expiredGen).then((res) => {
        if (res && res.ok && expiredGen === ownerGeneration && isOwnerLeaseExpired() && !hasLiveWorker() && engine.cameraState === 'off') {
          engine.resetAll(Date.now());
          activeOwnerToken = null;
          ownerVisible = false;
          ownerLastHeartbeatMs = 0;
        }
      });
    } else if (engine.cameraState === 'off' && !hasLiveWorker()) {
      engine.resetAll(Date.now());
      activeOwnerToken = null;
      ownerVisible = false;
      ownerLastHeartbeatMs = 0;
    }
  }, leaseSweepMs);
  if (typeof leaseInterval.unref === 'function') leaseInterval.unref();

  // Periodic 1s server-side expiry tick pushes expiry & session-timer snapshots over SSE during SDK silence
  const expiryInterval = setInterval(() => {
    if (!engine.cameraActive || sseClients.size === 0) return;
    const nowMs = Date.now();
    const prevPulse = engine.pulseStable;
    const prevBreath = engine.breathStable;
    const prevRate = engine.breathRateStable;
    const prevBlink = engine.blinkStable;
    const prevState = engine.state;
    const prevLowFpsSustained = engine.lowFpsSustained;
    const snap = engine.getSnapshot(nowMs);
    const changed =
      prevPulse !== engine.pulseStable ||
      prevBreath !== engine.breathStable ||
      prevRate !== engine.breathRateStable ||
      prevBlink !== engine.blinkStable ||
      prevState !== engine.state ||
      prevLowFpsSustained !== engine.lowFpsSustained ||
      engine.state === 'calibrating' ||
      nowMs - lastStateSseEmitMs >= 1000;
    if (changed) {
      broadcastSse('state', buildStatePayload(nowMs, snap), ownerGeneration);
    }
  }, expiryTickMs);
  if (typeof expiryInterval.unref === 'function') expiryInterval.unref();

  function sendJson(res, statusCode, obj) {
    const raw = JSON.stringify(obj);
    const scrubbed = apiKey && apiKey.length >= 4 ? raw.split(apiKey).join('[REDACTED_KEY]') : raw;
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(scrubbed);
  }

  function serveStatic(reqPath, urlObj, res) {
    // Strictly forbid ?preview=... in live mode (403) and reject empty/unknown preview modes in offline mode (400)
    if (urlObj.searchParams.has('preview')) {
      if (!offlineMode) {
        res.writeHead(403, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end('Preview routes are available only when KeyCadence is started in offline mode (--offline).');
        return;
      }
      const modeVal = (urlObj.searchParams.get('preview') || '').trim().toLowerCase();
      if (!VALID_PREVIEW_MODES.has(modeVal)) {
        res.writeHead(400, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end('Invalid offline preview mode. Allowed values: consent, calibrating, tension, replay.');
        return;
      }
    }

    const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
    const resolved = path.resolve(PUBLIC_DIR, '.' + cleanPath);
    if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const headers = {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    };
    if (ext === '.html') {
      headers['X-KeyCadence-Offline'] = offlineMode ? '1' : '0';
    }
    res.writeHead(200, headers);
    fs.createReadStream(resolved).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', `http://${host}`);
    const pathname = urlObj.pathname;

    try {
      // Strict Host header validation on every request (blocks DNS rebinding)
      if (!isAllowedHostHeader(req.headers.host)) {
        sendJson(res, 403, { ok: false, error: 'Forbidden host header.' });
        return;
      }

      // Strict same-origin Origin / Sec-Fetch-Site & JSON Content-Type validation on mutations
      if (req.method === 'POST') {
        if (!isAllowedOrigin(req)) {
          sendJson(res, 403, { ok: false, error: 'Cross-origin mutation rejected.' });
          return;
        }
        if (!hasJsonContentType(req)) {
          sendJson(res, 415, { ok: false, error: 'Content-Type: application/json is required.' });
          return;
        }
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          app: 'KeyCadence',
          offlineMode,
          sdkAvailable: nodePathInfo.sdkAvailable,
          hasApiKey: Boolean(apiKey),
          cameraState: engine.cameraState,
          cameraActive: engine.cameraActive,
          cameraBudgetMs: maxCameraSessionMs,
          cameraHardCutoffMs: hardCutoffMs,
          cameraBudgetElapsedMs: Math.round(getBudgetElapsedMs()),
          cameraBudgetRemainingMs: getBudgetRemainingMs(),
          sessionElapsedMs:
            engine.cameraState === 'active' ||
            engine.cameraState === 'starting' ||
            engine.cameraState === 'stopping'
              ? Math.round(getBudgetElapsedMs())
              : 0,
          sessionLimitMs: maxCameraSessionMs,
          mirrorVisible,
          cameraBudgetExhausted: cameraBudgetExhausted || cameraLockedByControl,
          cameraTeardownFailed: Boolean(teardownFaultLatched || persistentTeardownFailure),
          ownerBound: Boolean(activeOwnerToken && !isOwnerLeaseExpired()),
          ownerGeneration,
          telemetryEnabled: false,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/claim') {
        const body = await readJsonBody(req);
        if (body.visible !== true) {
          sendJson(res, 403, {
            ok: false,
            error: 'A visible loopback studio window is required to claim the local session.',
          });
          return;
        }

        const callerToken =
          (typeof req.headers['x-keycadence-owner'] === 'string' && req.headers['x-keycadence-owner'].trim()) ||
          (typeof body.ownerToken === 'string' && body.ownerToken.trim()) ||
          '';

        // Fast-path refresh for existing unexpired owner
        if (activeOwnerToken && !isOwnerLeaseExpired()) {
          if (callerToken && safeEqual(callerToken, activeOwnerToken)) {
            ownerVisible = true;
            ownerLastHeartbeatMs = Date.now();
            sendJson(res, 200, {
              ok: true,
              ownerToken: activeOwnerToken,
              ownerGeneration,
              leaseMs: leaseTimeoutMs,
              offlineMode,
            });
            return;
          }
          sendJson(res, 409, {
            ok: false,
            error: 'Another active studio window already owns this local session.',
          });
          return;
        }

        // Serialize owner replacement strictly AFTER confirmed worker shutdown, closing old SSE, and wiping prior owner history
        if (activeOwnerToken && isOwnerLeaseExpired()) {
          cancelPendingStart('lease_expired');
        }

        const claimResult = await enqueueLifecycle(async () => {
          // Re-check inside serialized queue in case another claim already ran
          if (activeOwnerToken && !isOwnerLeaseExpired()) {
            if (callerToken && safeEqual(callerToken, activeOwnerToken)) {
              ownerVisible = true;
              ownerLastHeartbeatMs = Date.now();
              return {
                status: 200,
                body: {
                  ok: true,
                  ownerToken: activeOwnerToken,
                  ownerGeneration,
                  leaseMs: leaseTimeoutMs,
                  offlineMode,
                },
              };
            }
            return {
              status: 409,
              body: {
                ok: false,
                error: 'Another active studio window already owns this local session.',
              },
            };
          }

          // Block reassignment if lifecycle is currently stopping or in unresolved error state
          if (engine.cameraState === 'stopping' || engine.cameraState === 'error') {
            return {
              status: 409,
              body: {
                ok: false,
                error: `Cannot claim session while camera lifecycle is "${engine.cameraState}".`,
              },
            };
          }

          // Close all prior owner SSE streams before teardown & handover
          closeSseClients(null);

          if (hasLiveWorker() || engine.cameraState !== 'off') {
            const stopRes = await stopWorkerInternal(true, 'owner_handover', null);
            if (!stopRes.ok || hasLiveWorker() || engine.cameraState !== 'off') {
              return {
                status: 409,
                body: {
                  ok: false,
                  error: 'Cannot reassign session until previous camera worker shuts down cleanly.',
                },
              };
            }
          }

          // Wipe all prior owner history (typos, metrics, sprints, telemetry) so Owner 2 starts completely clean
          engine.resetAll(Date.now());
          engine.setBreathHoldThresholdSec(6);
          mirrorVisible = true;
          ownerGeneration += 1;
          activeOwnerToken = crypto.randomBytes(24).toString('hex');
          ownerVisible = true;
          ownerLastHeartbeatMs = Date.now();

          return {
            status: 200,
            body: {
              ok: true,
              ownerToken: activeOwnerToken,
              ownerGeneration,
              leaseMs: leaseTimeoutMs,
              offlineMode,
            },
          };
        });

        sendJson(res, claimResult.status, claimResult.body);
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/heartbeat') {
        const body = await readJsonBody(req);
        const auth = authorizeRequest(req, { body, refreshHeartbeat: false });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        // Hidden heartbeats MUST NOT extend the lease and immediately revoke active/starting/pending-body capture
        if (body.visible !== true) {
          ownerVisible = false;
          bumpStopFence();
          if (engine.cameraState === 'active' || engine.cameraState === 'starting') {
            await stopWorkerSerialized(true, 'owner_hidden', auth.generation);
          }
          sendJson(res, 200, {
            ok: true,
            visible: false,
            revoked: true,
            leaseMs: leaseTimeoutMs,
            cameraState: engine.cameraState,
          });
          return;
        }
        ownerVisible = true;
        ownerLastHeartbeatMs = Date.now();
        sendJson(res, 200, {
          ok: true,
          visible: true,
          leaseMs: leaseTimeoutMs,
          ownerGeneration: auth.generation,
          cameraState: engine.cameraState,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/release') {
        const body = await readJsonBody(req);
        const auth = authorizeRequest(req, { body, refreshHeartbeat: false });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        cancelPendingStart('owner_released');
        const releaseResult = await enqueueLifecycle(async () => {
          if (auth.generation !== ownerGeneration) {
            return { status: 409, body: { ok: false, error: 'Stale owner generation.' } };
          }
          if (engine.cameraState === 'active' || engine.cameraState === 'starting' || hasLiveWorker()) {
            const stopRes = await stopWorkerInternal(true, 'owner_released', auth.generation);
            if (!stopRes.ok) {
              return {
                status: 500,
                body: { ok: false, error: stopRes.error || 'Failed to release camera hardware during session release.' },
              };
            }
          }
          if (engine.cameraState === 'error' || engine.cameraState === 'stopping') {
            return {
              status: 409,
              body: { ok: false, error: `Cannot release session while camera state is "${engine.cameraState}".` },
            };
          }
          closeSseClients(auth.generation);
          // Wipe owner history on release so a fresh owner can never export prior owner's typos/metrics
          engine.resetAll(Date.now());
          mirrorVisible = true;
          activeOwnerToken = null;
          ownerVisible = false;
          ownerLastHeartbeatMs = 0;
          return { status: 200, body: { ok: true } };
        });
        sendJson(res, releaseResult.status, releaseResult.body);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        const auth = authorizeRequest(req, { allowControl: true });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        sendJson(res, 200, buildStatePayload(Date.now()));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/cameras') {
        const auth = authorizeRequest(req);
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        if (offlineMode) {
          sendJson(res, 200, { cameras: [], offlineMode: true });
          return;
        }
        const proc = spawnWorkerIfNeeded();
        const cameras = await new Promise((resolve) => {
          pendingCameraListResolve = resolve;
          const timer = setTimeout(() => {
            if (pendingCameraListResolve === resolve) {
              pendingCameraListResolve = null;
              resolve([]);
            }
          }, 3000);
          const orig = pendingCameraListResolve;
          pendingCameraListResolve = (list) => {
            clearTimeout(timer);
            orig(list);
          };
          try {
            proc.send({ type: 'list-cameras' });
          } catch (_) {
            clearTimeout(timer);
            pendingCameraListResolve = null;
            resolve([]);
          }
        });
        sendJson(res, 200, { cameras });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/events') {
        if (!isAllowedOrigin(req)) {
          sendJson(res, 403, { ok: false, error: 'Cross-origin event stream rejected.' });
          return;
        }
        const auth = authorizeRequest(req, {
          queryToken: urlObj.searchParams.get('token'),
        });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }

        const streamGen = auth.generation;
        clearDisconnectTimer();
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        const clientEntry = { res, generation: streamGen };
        sseClients.add(clientEntry);
        // Send immediate initial state snapshot
        res.write(`event: state\ndata: ${JSON.stringify(buildStatePayload(Date.now()))}\n\n`);

        const heartbeat = setInterval(() => {
          if (streamGen !== ownerGeneration) {
            clearInterval(heartbeat);
            sseClients.delete(clientEntry);
            try { res.end(); } catch (_) {}
            return;
          }
          try {
            res.write(': ping\n\n');
          } catch (_) {
            clearInterval(heartbeat);
            sseClients.delete(clientEntry);
          }
        }, 15000);
        if (typeof heartbeat.unref === 'function') heartbeat.unref();

        req.on('close', () => {
          clearInterval(heartbeat);
          sseClients.delete(clientEntry);
          if (
            streamGen === ownerGeneration &&
            !hasActiveOwnerSse(streamGen) &&
            (engine.cameraState === 'active' || engine.cameraState === 'starting')
          ) {
            clearDisconnectTimer();
            disconnectStopTimer = setTimeout(() => {
              disconnectStopTimer = null;
              if (
                streamGen === ownerGeneration &&
                !hasActiveOwnerSse(streamGen) &&
                (engine.cameraState === 'active' || engine.cameraState === 'starting')
              ) {
                stopWorkerSerialized(true, 'owner_sse_disconnected', streamGen).catch(() => {});
              }
            }, disconnectGraceMs);
            if (typeof disconnectStopTimer.unref === 'function') disconnectStopTimer.unref();
          }
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/start') {
        // Mint monotonic requestSeq BEFORE await readJsonBody(req) and immediately reject non-off/busy states on arrival!
        const requestSeq = ++lifecycleFenceSeq;
        if (
          cameraBudgetExhausted ||
          cameraLockedByControl ||
          (cameraBudgetStartedMonoNs !== null && getBudgetRemainingMs() <= 0)
        ) {
          cameraBudgetExhausted = true;
          req.resume();
          sendJson(res, 409, {
            ok: false,
            error: 'Camera session budget is exhausted or locked after capture stop.',
            state: buildStatePayload(Date.now()),
          });
          return;
        }
        if (isStartBlockedByState()) {
          req.resume();
          sendJson(res, 409, {
            ok: false,
            error: `Cannot start camera while state is "${engine.cameraState}".`,
            state: buildStatePayload(Date.now()),
          });
          return;
        }

        const body = await readJsonBody(req);
        // Immediately reject after body read if a Stop/revocation/lease-expiry occurred while body was in flight OR state left 'off'
        if (requestSeq < lastStopSeq || isStartBlockedByState()) {
          sendJson(res, 409, {
            ok: false,
            error:
              requestSeq < lastStopSeq
                ? 'Camera start was superseded by a newer stop or revocation.'
                : `Cannot start camera while state is "${engine.cameraState}".`,
            state: buildStatePayload(Date.now()),
          });
          return;
        }

        const auth = authorizeRequest(req, { body, conflictOnMismatch: true });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        if (body.consented !== true) {
          sendJson(res, 400, {
            ok: false,
            error: 'Explicit camera consent is required before activating camera hardware.',
          });
          return;
        }
        if (body.visible !== true || !ownerVisible) {
          sendJson(res, 403, {
            ok: false,
            error: 'Studio window must be visible to start camera capture.',
          });
          return;
        }
        if (!hasActiveOwnerSse(auth.generation)) {
          sendJson(res, 403, {
            ok: false,
            error: 'An active owner SSE stream is required before activating camera hardware.',
          });
          return;
        }
        if (offlineMode && typeof options.workerFactory !== 'function') {
          sendJson(res, 409, {
            ok: false,
            offlineMode: true,
            error: 'Server is running in offline mode — camera hardware activation is disabled.',
          });
          return;
        }
        if (!apiKey && typeof options.workerFactory !== 'function') {
          sendJson(res, 400, {
            ok: false,
            error: 'PRESAGE_API_KEY is not configured. Add it to .env or continue in keyboard-only mode.',
          });
          return;
        }
        // Re-verify budget, stop fence, and state before enqueueing
        if (cameraBudgetExhausted || cameraLockedByControl || (cameraBudgetStartedMonoNs !== null && getBudgetRemainingMs() <= 0)) {
          cameraBudgetExhausted = true;
          sendJson(res, 409, {
            ok: false,
            error: 'Camera session budget is exhausted or locked after capture stop.',
            state: buildStatePayload(Date.now()),
          });
          return;
        }
        if (requestSeq < lastStopSeq || isStartBlockedByState()) {
          sendJson(res, 409, {
            ok: false,
            error:
              requestSeq < lastStopSeq
                ? 'Camera start was superseded by a newer stop or revocation.'
                : `Cannot start camera while state is "${engine.cameraState}".`,
            state: buildStatePayload(Date.now()),
          });
          return;
        }

        if (typeof body.mirrorVisible === 'boolean') {
          mirrorVisible = body.mirrorVisible;
        }
        if (body.breathHoldThresholdSec !== undefined) {
          const threshRes = engine.setBreathHoldThresholdSec(body.breathHoldThresholdSec);
          if (!threshRes.ok) {
            sendJson(res, 400, { ok: false, error: threshRes.error });
            return;
          }
        }

        const result = await startCameraSerialized(body.cameraId || null, auth.generation, requestSeq);
        sendJson(res, result.status, {
          ok: result.ok,
          error: result.error,
          state: result.state,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/mirror') {
        const body = await readJsonBody(req);
        const auth = authorizeRequest(req, { body, conflictOnMismatch: true });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        if (typeof body.visible !== 'boolean') {
          sendJson(res, 400, {
            ok: false,
            error: 'Boolean field "visible" is required.',
          });
          return;
        }
        mirrorVisible = body.visible;
        let forwarded = false;
        if (hasLiveWorker() && typeof worker.send === 'function') {
          try {
            worker.send({ type: 'set-mirror-visible', visible: mirrorVisible });
            forwarded = true;
          } catch (_) {
            forwarded = false;
          }
        }
        const snap = buildStatePayload(Date.now());
        broadcastSse('state', snap, auth.generation);
        sendJson(res, 200, {
          ok: true,
          visible: mirrorVisible,
          forwarded,
          state: snap,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/camera/stop') {
        const body = await readJsonBody(req);
        const auth = authorizeRequest(req, { body, allowControl: true });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        if (auth.role === 'control') {
          // Control stop permanently locks out reactivation for this capture server instance
          cameraLockedByControl = true;
        }
        const expectedGen = auth.role === 'control' ? null : auth.generation;
        const result = await stopWorkerSerialized(
          true,
          auth.role === 'control' ? 'control_stop' : 'user_stop',
          expectedGen
        );
        sendJson(res, result.status, {
          ok: result.ok,
          error: result.error,
          state: result.state,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/keystroke') {
        const body = await readJsonBody(req);
        const auth = authorizeRequest(req, { body });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        engine.recordKeystroke(
          {
            wpm: body.wpm,
            isWrong: Boolean(body.isWrong),
            cursor:
              typeof body.cursor === 'number' && Number.isFinite(body.cursor) && body.cursor >= 0
                ? Math.floor(body.cursor)
                : 0,
            acc: typeof body.acc === 'number' ? body.acc : null,
            sprintStart: Boolean(body.sprintStart),
            mode: body.mode === 'code' || body.mode === 'prose' ? body.mode : null,
          },
          Date.now()
        );
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/sprint/reset') {
        const body = await readJsonBody(req);
        const auth = authorizeRequest(req, { body });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        const nowMs = Date.now();
        const snap = buildStatePayload(
          nowMs,
          engine.resetSprint(
            { mode: body.mode === 'code' || body.mode === 'prose' ? body.mode : null },
            nowMs
          )
        );
        sendJson(res, 200, { ok: true, state: snap });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/sprint/complete') {
        const body = await readJsonBody(req, 262144);
        const auth = authorizeRequest(req, { body });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        const summary = engine.completeSprint(body, Date.now());
        sendJson(res, 200, { ok: true, summary });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/settings') {
        const body = await readJsonBody(req);
        const auth = authorizeRequest(req, { body });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        if (body.breathHoldThresholdSec === undefined) {
          sendJson(res, 400, {
            ok: false,
            error: `Field "breathHoldThresholdSec" (${ALLOWED_BREATH_HOLD_THRESHOLDS.join('/')}) is required.`,
          });
          return;
        }
        const threshRes = engine.setBreathHoldThresholdSec(body.breathHoldThresholdSec);
        if (!threshRes.ok) {
          sendJson(res, 400, { ok: false, error: threshRes.error });
          return;
        }
        const snap = buildStatePayload(Date.now());
        broadcastSse('state', snap, auth.generation);
        sendJson(res, 200, {
          ok: true,
          breathHoldThresholdSec: threshRes.breathHoldThresholdSec,
          state: snap,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/exhale-fallback') {
        const body = await readJsonBody(req);
        const auth = authorizeRequest(req, { body });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        const nowMs = Date.now();
        const snap = buildStatePayload(nowMs, engine.triggerKeyboardExhaleFallback(nowMs));
        broadcastSse('state', snap, auth.generation);
        sendJson(res, 200, { ok: true, state: snap });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/clear') {
        const body = await readJsonBody(req);
        const auth = authorizeRequest(req, { body });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        // Block Clear while camera lifecycle is starting, stopping, or in unresolved error state
        if (
          startInFlight ||
          activeStopCount > 0 ||
          pendingStart !== null ||
          pendingStop !== null ||
          teardownFaultLatched ||
          persistentTeardownFailure !== null ||
          engine.cameraState === 'starting' ||
          engine.cameraState === 'stopping' ||
          engine.cameraState === 'error'
        ) {
          sendJson(res, 409, {
            ok: false,
            error: `Cannot clear session while camera lifecycle is "${engine.cameraState}". Resolve camera transition first.`,
            state: buildStatePayload(Date.now()),
          });
          return;
        }
        const clearRes = engine.clearSessionData(Date.now());
        if (clearRes && clearRes.blocked) {
          sendJson(res, 409, {
            ok: false,
            error: `Cannot clear session while camera lifecycle is "${engine.cameraState}".`,
            state: buildStatePayload(Date.now()),
          });
          return;
        }
        const snap = buildStatePayload(Date.now());
        broadcastSse('state', snap, auth.generation);
        sendJson(res, 200, { ok: true, state: snap });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/session/export') {
        const auth = authorizeRequest(req, { allowControl: true });
        if (!auth.ok) {
          sendJson(res, auth.status, { ok: false, error: auth.error });
          return;
        }
        if (auth.role === 'owner' && auth.generation !== ownerGeneration) {
          sendJson(res, 403, { ok: false, error: 'Stale owner generation.' });
          return;
        }
        sendJson(res, 200, engine.buildReplaySummary(Date.now()));
        return;
      }

      if (req.method === 'GET') {
        serveStatic(pathname, urlObj, res);
        return;
      }

      sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    } catch (err) {
      const code = err && typeof err.statusCode === 'number' ? err.statusCode : 500;
      sendJson(res, code, { ok: false, error: safeText(err && err.message ? err.message : String(err)) });
    }
  });

  async function close() {
    intentionalShutdown = true;
    clearInterval(leaseInterval);
    clearInterval(expiryInterval);
    clearDisconnectTimer();
    clearBudgetTimer();
    if (hardCutoffTimer) {
      clearTimeout(hardCutoffTimer);
      hardCutoffTimer = null;
    }
    cancelPendingStart('server_close');
    closeSseClients(null);
    await stopWorkerSerialized(true, 'server_close', null);
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    engine,
    host,
    get port() {
      return activePort;
    },
    get ownerGeneration() {
      return ownerGeneration;
    },
    broadcastSse,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(requestedPort, host, () => {
          const addr = server.address();
          activePort = addr.port;
          resolve({ host, port: addr.port, url: `http://${host}:${addr.port}` });
        });
      });
    },
    close,
  };
}

if (require.main === module) {
  const offlineMode =
    process.argv.includes('--offline') || process.env.KEYCADENCE_OFFLINE === '1';
  const appServer = createAppServer({ offlineMode });
  appServer
    .start()
    .then(({ url }) => {
      console.log(`KeyCadence Studio listening on ${url}${offlineMode ? ' (offline mode)' : ''}`);
      console.log('Camera stays OFF until you opt in via the Consent Gate.');
    })
    .catch((err) => {
      console.error('Failed to start KeyCadence server:', err.message);
      process.exitCode = 1;
    });

  const handleSignal = async () => {
    await appServer.close();
    process.exit(0);
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
}

module.exports = {
  createAppServer,
  resolveNodePathEnv,
  VALID_PREVIEW_MODES,
  HARD_MAX_CAMERA_SESSION_MS,
  HARD_CUTOFF_WATCHDOG_MS,
  DEFAULT_MAX_CAMERA_SESSION_MS,
};
