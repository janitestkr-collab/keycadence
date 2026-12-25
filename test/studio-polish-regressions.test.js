'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const passages = require('../public/passages.js');
const {
  buildReplayModel,
  extractRoughPhrase,
  sliceAttemptToSpan,
  computeAttemptDelta,
  hasValidBreathMeasurement,
} = require('../public/app.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const SRC_DIR = path.join(REPO_ROOT, 'src');

function createStudioVm({ search = '', fetchImpl = null, perfNowFn = null } = {}) {
  const storage = new Map();
  const elements = new Map();
  const windowListeners = new Map();
  const fetchCalls = [];
  let syntheticNow = 1000;

  function makeEl(id, tag = 'DIV') {
    const listeners = new Map();
    const attrs = new Map();
    const classes = new Set();
    return {
      id,
      tagName: tag,
      hidden: false,
      disabled: false,
      checked: false,
      open: false,
      value: '',
      textContent: '',
      innerHTML: '',
      className: '',
      title: '',
      src: '',
      width: 900,
      height: 278,
      offsetWidth: 72,
      offsetLeft: 4,
      style: {},
      dataset: {},
      children: [],
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
        contains(c) { return classes.has(c); },
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(type, ev = {}) {
        for (const fn of listeners.get(type) || []) fn(ev);
      },
      click() {
        if (!this.disabled) this.dispatchEvent('click', { target: this, preventDefault() {} });
      },
      focus() { doc.activeElement = this; },
      contains(child) {
        return Boolean(child && child.id === 'drillPhraseBtnLabel' && id === 'drillPhraseBtn');
      },
      querySelector() { return null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      showModal() { this.open = true; },
      close() { this.open = false; },
      replaceChildren() { this.children = []; },
      getBoundingClientRect() { return { left: 0, top: 0, right: 900, bottom: 278, width: 900, height: 278 }; },
      getContext() {
        return {
          clearRect() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
          quadraticCurveTo() {}, arc() {}, ellipse() {}, closePath() {}, fill() {},
          stroke() {}, fillText() {}, setLineDash() {}, setTransform() {}, save() {},
          restore() {}, createLinearGradient() { return { addColorStop() {} }; },
        };
      },
    };
  }

  const tagMap = {
    mobileInputBridge: 'TEXTAREA',
    customTextInput: 'TEXTAREA',
    consentDialog: 'DIALOG',
    customPasteDialog: 'DIALOG',
    consentCheck: 'INPUT',
  };

  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id, tagMap[id] || 'DIV'));
    return elements.get(id);
  };

  const colorSchemeMeta = makeEl('colorSchemeMeta', 'META');
  colorSchemeMeta.setAttribute('content', 'light');
  const documentElement = { dataset: { theme: 'paper' } };
  const body = makeEl('body', 'BODY');

  const doc = {
    body,
    documentElement,
    visibilityState: 'visible',
    activeElement: body,
    getElementById: getEl,
    querySelector(sel) {
      if (sel === 'meta[name="color-scheme"]') return colorSchemeMeta;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement(tag) {
      return makeEl(`dyn_${Math.random().toString(36).slice(2, 7)}`, tag.toUpperCase());
    },
    createDocumentFragment() {
      return { children: [], appendChild(n) { this.children.push(n); } };
    },
    addEventListener() {},
  };

  const win = {
    location: { search },
    innerWidth: 1280,
    devicePixelRatio: 1,
    document: doc,
    localStorage: {
      getItem(k) { return storage.has(k) ? storage.get(k) : null; },
      setItem(k, v) { storage.set(k, String(v)); },
      removeItem(k) { storage.delete(k); },
    },
    matchMedia() { return { matches: false }; },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    dispatchEvent(type, ev = {}) {
      for (const fn of windowListeners.get(type) || []) fn(ev);
    },
    requestAnimationFrame() { return 1; },
    cancelAnimationFrame() {},
    KEYCADENCE_PASSAGES: passages,
  };

  const ctx = vm.createContext({
    window: win,
    document: doc,
    localStorage: win.localStorage,
    navigator: {},
    URLSearchParams,
    performance: {
      now: () => (typeof perfNowFn === 'function' ? perfNowFn() : syntheticNow),
    },
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    fetch: async (url, init = {}) => {
      fetchCalls.push({ url, init });
      if (typeof fetchImpl === 'function') return fetchImpl(url, init);
      return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_ui' }; } };
    },
    KEYCADENCE_PASSAGES: passages,
    console,
  });

  const appSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
  vm.runInContext(appSrc, ctx);
  return {
    win,
    doc,
    getEl,
    storage,
    colorSchemeMeta,
    documentElement,
    fetchCalls,
    setNow(ms) { syntheticNow = ms; },
    flushMicrotasks: () => new Promise((r) => setImmediate(r)),
  };
}

test('Curated passage library exposes 20 clean ASCII passages (10 prose + 10 code) with wrap-around cycling', () => {
  assert.equal(passages.prose.length, 10, 'Expected exactly 10 curated prose passages');
  assert.equal(passages.code.length, 10, 'Expected exactly 10 curated code passages');

  const ids = new Set();
  for (const item of [...passages.prose, ...passages.code]) {
    assert.ok(item.id && !ids.has(item.id), `Duplicate or missing id: ${item.id}`);
    ids.add(item.id);
    assert.ok(item.title && item.title.length >= 3);
    assert.ok(item.text && item.text.length >= 90, `Passage ${item.id} unexpectedly short`);
    assert.match(item.text, /^[\x20-\x7E\n]+$/, `Passage ${item.id} must use standard ASCII keyboard characters`);
  }

  assert.equal(passages.getNextPassageIndex('prose', 0), 1);
  assert.equal(passages.getNextPassageIndex('prose', 9), 0);
  assert.equal(passages.getNextPassageIndex('code', 9), 0);
  assert.equal(passages.getPassageByIndex('code', 10).id, passages.code[0].id);
});

test('Dual-theme toggle switches cleanly between Paper and Obsidian with ARIA, color-scheme, and localStorage persistence', () => {
  const vmEnv = createStudioVm({ search: '?preview=replay' });
  const { doc, getEl, storage, colorSchemeMeta, documentElement } = vmEnv;

  // Default theme is paper
  assert.equal(documentElement.dataset.theme, 'paper');
  assert.equal(doc.body.dataset.theme, 'paper');
  assert.equal(getEl('themePaperBtn').getAttribute('aria-pressed'), 'true');
  assert.equal(getEl('themeObsidianBtn').getAttribute('aria-pressed'), 'false');
  assert.equal(colorSchemeMeta.getAttribute('content'), 'light');

  // Toggle to Obsidian
  getEl('themeObsidianBtn').click();
  assert.equal(documentElement.dataset.theme, 'obsidian');
  assert.equal(doc.body.dataset.theme, 'obsidian');
  assert.equal(getEl('themeObsidianBtn').getAttribute('aria-pressed'), 'true');
  assert.equal(getEl('themePaperBtn').getAttribute('aria-pressed'), 'false');
  assert.equal(colorSchemeMeta.getAttribute('content'), 'dark');
  assert.equal(storage.get('keycadence-theme'), 'obsidian');

  // Toggle back to Paper
  getEl('themePaperBtn').click();
  assert.equal(documentElement.dataset.theme, 'paper');
  assert.equal(doc.body.dataset.theme, 'paper');
  assert.equal(colorSchemeMeta.getAttribute('content'), 'light');
  assert.equal(storage.get('keycadence-theme'), 'paper');
});

test('Replay cinema wiring: Play/Pause disc, 1x/2x speed, rough phrase isolation, and Attempt 1 vs 2 delta', () => {
  const vmEnv = createStudioVm({ search: '?preview=replay' });
  const { getEl } = vmEnv;

  // Replay SVG rendered and circular Play/Pause transport wired
  assert.ok(getEl('replaySvg').innerHTML.includes('<path'), 'Expected synced replay SVG paths');
  assert.equal(getEl('replayPlayLabel').textContent, 'Play');
  getEl('replayPlayBtn').click();
  assert.equal(getEl('replayPlayLabel').textContent, 'Pause');
  assert.equal(getEl('replayPlayBtn').getAttribute('aria-pressed'), 'true');
  getEl('replayPlayBtn').click();
  assert.equal(getEl('replayPlayLabel').textContent, 'Play');
  assert.equal(getEl('replayPlayBtn').getAttribute('aria-pressed'), 'false');

  // Speed toggle 1x -> 2x -> 1x
  getEl('replaySpeed2x').click();
  assert.equal(getEl('replaySpeed2x').classList.contains('is-active'), true);
  assert.equal(getEl('replaySpeed1x').classList.contains('is-active'), false);
  getEl('replaySpeed1x').click();
  assert.equal(getEl('replaySpeed1x').classList.contains('is-active'), true);

  // Rough phrase extraction on prose and multiline code
  const roughProse = extractRoughPhrase(
    passages.prose[0].text,
    [{ t: 12.2, cursor: 62 }],
    [{ start: 10.0, end: 16.5, durationSec: 6.5 }]
  );
  assert.ok(roughProse && roughProse.wordCount >= 6 && roughProse.wordCount <= 10);
  assert.equal(roughProse.reason, 'breath_hold_typo');

  const roughCode = extractRoughPhrase(
    passages.code[0].text,
    [{ t: 8.5, cursor: 80 }],
    []
  );
  assert.ok(roughCode && roughCode.isCode === true && roughCode.text.includes('stable'));

  // Attempt 1 vs Attempt 2 delta calculation when BOTH attempts have valid breath measurement
  const delta = computeAttemptDelta(
    {
      finalWpm: 62,
      finalAcc: 94.0,
      peakPulseDeltaBpm: 7.4,
      cameraUsed: true,
      breathMeasured: true,
      breathCoverageRatio: 0.95,
      holdZones: [{ start: 5, end: 12 }],
    },
    {
      finalWpm: 71,
      finalAcc: 98.5,
      peakPulseDeltaBpm: 2.1,
      cameraUsed: true,
      breathMeasured: true,
      breathCoverageRatio: 0.95,
      holdZones: [],
    }
  );
  assert.equal(delta.speed.delta, 9);
  assert.equal(delta.accuracy.delta, 4.5);
  assert.equal(delta.peakPulseDelta.delta, -5.3);
  assert.equal(delta.breathHolds.measured, true);
  assert.equal(delta.breathHolds.status, 'cleared');
  assert.equal(delta.breathHolds.delta, -1);

  // Code replay highlights exact '(' bracket typo (never f.ok) and labels drill as ROUGH CODE LINE
  assert.ok(
    getEl('replayPhrasePreview').innerHTML.includes('<span class="rp-typo">(</span>'),
    `Expected '(' bracket highlight, got: ${getEl('replayPhrasePreview').innerHTML}`
  );
  assert.equal(
    getEl('replayPhrasePreview').innerHTML.includes('<span class="rp-typo">f.ok</span>'),
    false,
    'Replay bracket typo must not highlight f.ok'
  );
  assert.equal(getEl('drillKicker').textContent, 'FOCUSED COMPOSURE DRILL · ROUGH CODE LINE');
});

test('Preview studio coherence: tension clock, preview CTA label, RAM breath-rate isolation, and aura toast copy', () => {
  const tensionVm = createStudioVm({ search: '?preview=tension' });
  assert.equal(
    tensionVm.getEl('sprintClockMeta').textContent,
    '00:17.3 · 98 / 192 chars',
    'Tension preview clock must reflect 98 chars at 68 WPM instead of 00:00.0'
  );
  assert.equal(
    tensionVm.getEl('camToggleBtn').textContent,
    'Preview Active',
    'Active preview CTA must not say Enable Camera'
  );

  // Verify buildReplayModel stores its own breathRateBpm per historical sprint instead of leaking live state
  const histModel = buildReplayModel(
    {
      mode: 'prose',
      cameraUsed: true,
      durationSec: 20,
      finalWpm: 70,
      finalAcc: 99.0,
      breathRateBpm: 12.6,
      breathTrace: [{ t: 0, value: 0.2 }, { t: 10, value: -0.2 }, { t: 20, value: 0.2 }],
    },
    { passageText: passages.prose[0].text }
  );
  assert.equal(histModel.breathRateBpm, 12.6);

  // Verify legacy toast wording is completely replaced with aura copy
  const legacyPhrase = ['rip', 'ple ', 'cleared'].join('');
  const serverSrc = fs.readFileSync(path.join(SRC_DIR, 'server.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
  assert.equal(serverSrc.includes(legacyPhrase), false);
  assert.equal(appSrc.includes(legacyPhrase), false);
  assert.ok(serverSrc.includes('aura cleared automatically'));
  assert.ok(appSrc.includes('aura cleared'));
});

test('Unmeasured breath coverage never displays Cleared, 1->0, or 0 breath-holds in replay or delta', () => {
  const fullBreath = Array.from({ length: 21 }, (_, i) => ({ t: i, value: Math.sin(i * 0.6) }));
  const attempt1 = buildReplayModel({
    mode: 'code',
    cameraUsed: true,
    durationSec: 20.0,
    restingBaseBpm: 68,
    finalWpm: 64,
    finalAcc: 95.0,
    breathTrace: fullBreath,
    holdZones: [{ start: 6.0, end: 12.5, durationSec: 6.5, clearedBy: 'live_exhale' }],
    typos: [{ t: 10.0, wpm: 60, cursor: 42 }],
  });
  assert.equal(attempt1.breathMeasured, true);

  // Synthetic Attempt 2: camera ON, 0s valid breath coverage (breathTrace empty)
  const attempt2Unmeasured = buildReplayModel({
    mode: 'code',
    cameraUsed: true,
    durationSec: 12.0,
    restingBaseBpm: 68,
    finalWpm: 72,
    finalAcc: 99.0,
    breathTrace: [],
    holdZones: [],
    typos: [],
  });
  assert.equal(attempt2Unmeasured.breathMeasured, false);
  assert.equal(hasValidBreathMeasurement(attempt2Unmeasured), false);
  assert.equal(attempt2Unmeasured.sublineText.includes('0 breath-hold'), false);
  assert.ok(attempt2Unmeasured.sublineText.toLowerCase().includes('unmeasured'));
  assert.equal(attempt2Unmeasured.insights.exhaleText.includes('no exhale reset was needed'), false);

  const deltaUnmeasured = computeAttemptDelta(attempt1, attempt2Unmeasured);
  assert.equal(deltaUnmeasured.breathHolds.measured, false);
  assert.equal(deltaUnmeasured.breathHolds.status, 'unmeasured');
  assert.equal(deltaUnmeasured.breathHolds.delta, null);
  assert.ok(deltaUnmeasured.breathHolds.reason.includes('No valid breath signal'));

  // Camera OFF attempt also stays Unmeasured
  const attempt2CamOff = buildReplayModel({
    mode: 'code',
    cameraUsed: false,
    durationSec: 11.0,
    finalWpm: 74,
    finalAcc: 100.0,
    breathTrace: [],
    holdZones: [],
    typos: [],
  });
  const deltaCamOff = computeAttemptDelta(attempt1, attempt2CamOff);
  assert.equal(deltaCamOff.breathHolds.measured, false);
  assert.equal(deltaCamOff.breathHolds.status, 'unmeasured');
  assert.equal(deltaCamOff.breathHolds.delta, null);
});

test('Esc stops active or starting camera FIRST even when Custom Paste dialog is open, then closes modal', async () => {
  const vmEnv = createStudioVm({
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_esc_custom' }; } };
      }
      if (url === '/api/camera/start') {
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, state: { cameraState: 'active', cameraActive: true, state: 'calm' } };
          },
        };
      }
      if (url === '/api/camera/stop') {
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
  await vmEnv.flushMicrotasks();

  // Start camera via Consent dialog
  vmEnv.getEl('consentCheck').checked = true;
  vmEnv.getEl('consentCheck').dispatchEvent('change');
  await vmEnv.getEl('confirmCameraBtn').click();
  await vmEnv.flushMicrotasks();
  assert.equal(vmEnv.doc.body.dataset.camera, 'on');

  // Open Custom Paste modal while camera is active
  const customDlg = vmEnv.getEl('customPasteDialog');
  customDlg.showModal();
  assert.equal(customDlg.open, true);

  // Track exact order: /api/camera/stop MUST be initiated BEFORE customPasteDialog.close()
  const order = [];
  const origClose = customDlg.close.bind(customDlg);
  customDlg.close = () => {
    order.push(`close(stopsSoFar=${vmEnv.fetchCalls.filter((c) => c.url === '/api/camera/stop').length})`);
    origClose();
  };

  vmEnv.win.dispatchEvent('keydown', { key: 'Escape', preventDefault() {} });
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  assert.equal(customDlg.open, false, 'Custom Paste dialog must close on Esc');
  assert.equal(order[0], 'close(stopsSoFar=1)', 'Camera stop request must fire BEFORE closing Custom Paste modal');
  assert.equal(vmEnv.fetchCalls.filter((c) => c.url === '/api/camera/stop').length, 1);
  assert.equal(vmEnv.doc.body.dataset.camera, 'off');

  // Also verify native dialog 'cancel' event on customPasteDialog stops an active camera
  vmEnv.getEl('consentCheck').checked = true;
  vmEnv.getEl('consentCheck').dispatchEvent('change');
  await vmEnv.getEl('confirmCameraBtn').click();
  await vmEnv.flushMicrotasks();
  assert.equal(vmEnv.doc.body.dataset.camera, 'on');
  customDlg.showModal();
  customDlg.dispatchEvent('cancel', {});
  await vmEnv.flushMicrotasks();
  assert.equal(vmEnv.fetchCalls.filter((c) => c.url === '/api/camera/stop').length, 2);
});

test('Same-span retry delta slices Attempt 1 strictly to [startChar, endChar) so other-line typos never affect delta', () => {
  const codeText = passages.code[0].text;
  const line1Text = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);';
  const startChar = codeText.indexOf(line1Text);
  const endChar = startChar + line1Text.length;

  // Build deterministic keyTimeline across all 3 lines (0.15s per char)
  const makeTimeline = (extraOtherLineErrors) => {
    const timeline = [];
    const typos = [];
    let t = 0;
    for (let i = 0; i < codeText.length; i++) {
      if (i > 0 && codeText[i - 1] === '\n' && codeText[i] === ' ') continue;
      if (i > 1 && codeText[i - 2] === '\n' && codeText[i - 1] === ' ' && codeText[i] === ' ') continue;
      const inLine1 = i >= startChar && i < endChar;
      const isTargetTypo = i === startChar + 27; // '(' inside line 1
      const isOtherLineTypo = !inLine1 && extraOtherLineErrors.includes(i);
      const wrong = isTargetTypo || isOtherLineTypo;
      timeline.push({ t: +t.toFixed(2), cursor: i, wrong });
      if (wrong) typos.push({ t: +t.toFixed(2), wpm: 62, cursor: i });
      t += 0.15;
    }
    return { timeline, typos, totalSec: +t.toFixed(2) };
  };

  const runCleanOthers = makeTimeline([]);
  const runNoisyOthers = makeTimeline([2, 5, 11, 18, 25, endChar + 5, endChar + 14, endChar + 28]);

  const modelCleanOthers = buildReplayModel(
    { mode: 'code', cameraUsed: false, durationSec: runCleanOthers.totalSec, finalWpm: 72, finalAcc: 99.4, typos: runCleanOthers.typos },
    { passageText: codeText, keyTimeline: runCleanOthers.timeline, typos: runCleanOthers.typos }
  );
  const modelNoisyOthers = buildReplayModel(
    { mode: 'code', cameraUsed: false, durationSec: runNoisyOthers.totalSec, finalWpm: 65, finalAcc: 92.0, typos: runNoisyOthers.typos },
    { passageText: codeText, keyTimeline: runNoisyOthers.timeline, typos: runNoisyOthers.typos }
  );

  // Extract rough phrase from line 1 typo
  const rough = extractRoughPhrase(codeText, [{ t: 14.0, cursor: startChar + 27 }], [], runCleanOthers.timeline);
  assert.equal(rough.text, line1Text);
  assert.equal(rough.startChar, startChar);
  assert.equal(rough.endChar, endChar);

  // Attempt 2: typing ONLY line1Text cleanly in 0.11s per char (0 typos)
  const retryTimeline = Array.from({ length: line1Text.length }, (_, i) => ({
    t: +(i * 0.11).toFixed(2),
    cursor: i,
    wrong: false,
  }));
  const attempt2 = buildReplayModel(
    { mode: 'code', cameraUsed: false, durationSec: +(line1Text.length * 0.11).toFixed(2), finalWpm: 92, finalAcc: 100, typos: [] },
    { passageText: line1Text, keyTimeline: retryTimeline, typos: [] }
  );

  const deltaClean = computeAttemptDelta(modelCleanOthers, attempt2, { span: rough });
  const deltaNoisy = computeAttemptDelta(modelNoisyOthers, attempt2, { span: rough });

  assert.ok(deltaClean && deltaNoisy);
  assert.equal(deltaClean.sameSpan, true);
  assert.equal(deltaClean.typos.from, 1);
  assert.equal(deltaClean.typos.to, 0);
  assert.equal(deltaClean.typos.delta, -1);
  assert.deepEqual(deltaNoisy, deltaClean, 'Typos on other lines MUST NOT alter same-span Attempt 1 vs Attempt 2 delta');

  // Incomplete Attempt 1 span MUST NOT produce a bogus delta
  const incompleteModel = buildReplayModel(
    { mode: 'code', cameraUsed: false, durationSec: 5.0, finalWpm: 70, finalAcc: 98, typos: [] },
    { passageText: codeText, keyTimeline: runCleanOthers.timeline.slice(0, 15) }
  );
  assert.equal(sliceAttemptToSpan(incompleteModel, rough).valid, false);
  assert.equal(computeAttemptDelta(incompleteModel, attempt2, { span: rough }), null);
});

test('Keyboard-only Sample Preview -> Try this line now -> Attempt 1 -> Retry Attempt 2 runs with 0 fetches and neutral Unmeasured breath', async () => {
  let nowMs = 10000;
  const vmEnv = createStudioVm({ search: '?preview=replay', perfNowFn: () => nowMs });
  const { win, getEl, fetchCalls } = vmEnv;

  // Sample Preview has ONE compact stat row (replaySubline hidden) and an ACTIVE Try button
  assert.equal(getEl('replaySubline').hidden, true, 'Duplicate replay subline must stay hidden');
  assert.equal(getEl('drillPhraseBtn').hidden, false);
  assert.equal(getEl('drillPhraseBtn').disabled, false, 'Sample Preview Try button must be active');
  assert.equal(getEl('drillPhraseBtnLabel').textContent, 'Try this line now (Keyboard)');

  // Click Try this line now -> clean keyboard Attempt 1 on that exact line (zero sample numbers inherited)
  getEl('drillPhraseBtn').click();
  const targetLine = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);';
  assert.equal(getEl('typingStage').hidden, false);
  assert.equal(getEl('drillBanner').hidden, false);
  assert.ok(getEl('drillBannerLabel').textContent.includes('ATTEMPT 1'));

  // Type Attempt 1 with 1 typo at index 27 ('(' -> 'x')
  for (let i = 0; i < targetLine.length; i++) {
    nowMs += 140;
    const key = i === 27 ? 'x' : targetLine[i];
    win.dispatchEvent('keydown', { key, preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  // Attempt 1 Replay: no sample metrics inherited, no delta panel yet, Breath is Unmeasured (never 0 breath-holds)
  assert.equal(getEl('replayStage').hidden, false);
  assert.equal(getEl('attemptDeltaPanel').hidden, true);
  assert.equal(getEl('replayHeroStats').innerHTML.includes('0 breath-holds'), false);
  assert.ok(getEl('replayHeroStats').innerHTML.includes('Unmeasured'));
  assert.equal(getEl('drillPhraseBtnLabel').textContent, 'Retry This Line (Attempt 2)');

  // Click Retry This Line (Attempt 2) and type cleanly faster (0 typos)
  getEl('drillPhraseBtn').click();
  assert.ok(getEl('drillBannerLabel').textContent.includes('ATTEMPT 2'));
  for (let i = 0; i < targetLine.length; i++) {
    nowMs += 100;
    win.dispatchEvent('keydown', { key: targetLine[i], preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  // Attempt 2 Replay: same-line delta panel visible with 1 -> 0 typos and neutral Unmeasured breath (NEVER Cleared)
  assert.equal(getEl('attemptDeltaPanel').hidden, false);
  const deltaHtml = getEl('attemptDeltaGrid').innerHTML;
  assert.ok(deltaHtml.includes('Line Typos'));
  assert.ok(deltaHtml.includes('1 → <strong>0</strong>'));
  assert.ok(deltaHtml.includes('Unmeasured'));
  assert.equal(deltaHtml.includes('Cleared'), false, 'Keyboard-only retry must NEVER display Cleared');
  assert.equal(fetchCalls.length, 0, 'Sample Preview keyboard try must emit ZERO server fetch calls');
});

test('Mobile soft-keyboard beforeinput/input bridge and collapsed header toggle work cleanly', () => {
  const vmEnv = createStudioVm();
  const { doc, getEl } = vmEnv;
  const bridge = getEl('mobileInputBridge');

  // Toggle mobile header controls open -> closed
  const toggleBtn = getEl('mobileControlsToggle');
  toggleBtn.click();
  assert.equal(doc.body.dataset.mobileControls, 'open');
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'true');
  toggleBtn.click();
  assert.equal(doc.body.dataset.mobileControls, 'closed');
  assert.equal(toggleBtn.getAttribute('aria-expanded'), 'false');

  // Soft keyboard beforeinput insertText advances cursor & clears bridge value
  bridge.focus();
  let prevented = false;
  bridge.dispatchEvent('beforeinput', {
    inputType: 'insertText',
    data: 'Ste',
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(bridge.value, '');
  assert.ok(getEl('sprintClockMeta').textContent.includes('3 /'));

  // Soft keyboard IME input fallback (without beforeinput) advances cursor & purges bridge value
  bridge.value = 'ady';
  bridge.dispatchEvent('input', { inputType: 'insertText' });
  assert.equal(bridge.value, '', 'Bridge textarea must be cleared immediately (rawTextStored: false)');
  assert.ok(getEl('sprintClockMeta').textContent.includes('6 /'));

  // Soft keyboard backspace via beforeinput decrements cursor
  bridge.dispatchEvent('beforeinput', {
    inputType: 'deleteContentBackward',
    preventDefault() {},
  });
  assert.ok(getEl('sprintClockMeta').textContent.includes('5 /'));
});

test('Public assets and source files contain zero forbidden internal strings, local paths, or external font CDNs', () => {
  const forbiddenPatterns = [
    new RegExp(['Contest', 'Work'].join(''), 'i'),
    new RegExp('\u20A9'),
    new RegExp(['\uB450', '\uCF69'].join('')),
    new RegExp(['Du', 'kong'].join(''), 'i'),
    new RegExp(['stage', '25'].join(''), 'i'),
    new RegExp(['\\bStage\\s+', '[0-9]'].join('')),
    new RegExp(['\\bG', '3\\b'].join('')),
    new RegExp(['\\bW', '(?:67|69)\\b'].join('')),
    new RegExp(['fonts\\.google', 'apis\\.com'].join(''), 'i'),
    new RegExp(['fonts\\.g', 'static\\.com'].join(''), 'i'),
    /[A-Z]:\\(?:Users|Contest|Autonomous)/i,
  ];

  const scanDirs = [PUBLIC_DIR, SRC_DIR];
  for (const dir of scanDirs) {
    for (const entry of fs.readdirSync(dir)) {
      if (!/\.(html|css|js|cjs|svg)$/i.test(entry)) continue;
      const fullPath = path.join(dir, entry);
      const content = fs.readFileSync(fullPath, 'utf8');
      for (const re of forbiddenPatterns) {
        assert.equal(
          re.test(content),
          false,
          `Forbidden pattern ${re} matched in ${path.relative(REPO_ROOT, fullPath)}`
        );
      }
    }
  }
});
