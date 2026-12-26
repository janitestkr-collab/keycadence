'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const passages = require('../public/passages.js');
const { ComposureEngine } = require('../src/composure-engine');
const { createAppServer } = require('../src/server');
const {
  buildReplayModel,
  buildPreviewReplayModel,
  extractRoughPhrase,
  getRequiredSpanCharIndices,
  sliceAttemptToSpan,
  computeAttemptDelta,
  hasValidBreathMeasurement,
  SYNTAX_CATEGORY_KEYS,
  PATTERN_LANGUAGES,
  PATTERN_DEPTHS,
  MULTI_LANG_DRILL_BANK,
  CUSTOM_CODE_EXAMPLES,
  normalizeCodeLine,
  parsePastedCodeOrDiff,
  buildSelectedCustomCodeText,
  createEmptyProgression,
  computeRunErrorRatePct,
  isFullPromptMetaRun,
  summarizeCheckProgression,
  pickPrimarySameLineCategory,
  getDrillSlotKey,
  classifySyntaxChar,
  createEmptyPatternProfile,
  analyzeRunSyntaxStats,
  mergePatternProfiles,
  evaluateSyntaxWeaknesses,
  generateSyntaxDrillPack,
  compareVerificationAgainstBaseline,
  buildPatternExportPayload,
  validatePatternProfileJson,
} = require('../public/app.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const SRC_DIR = path.join(REPO_ROOT, 'src');

function createStudioVm({ search = '', fetchImpl = null, perfNowFn = null } = {}) {
  const storage = new Map();
  const elements = new Map();
  const windowListeners = new Map();
  const fetchCalls = [];
  const createdDownloads = [];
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
        return Boolean(
          child &&
            ((child.id === 'drillPhraseBtnLabel' && id === 'drillPhraseBtn') ||
              (child.id === 'jumpOverlapBtnLabel' && id === 'jumpOverlapBtn') ||
              (child.id === 'confirmCameraLabel' && id === 'confirmCameraBtn') ||
              (child.id === 'startPatternDrillLabel' && id === 'startPatternDrillBtn') ||
              (child.id === 'replayStartPatternDrillLabel' && id === 'replayStartPatternDrillBtn'))
        );
      },
      querySelector() { return null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      showModal() { this.open = true; },
      close() { this.open = false; },
      replaceChildren(...nodes) {
        this.children = [];
        for (const n of nodes) {
          if (n && Array.isArray(n.children)) this.children.push(...n.children);
          else if (n) this.children.push(n);
        }
      },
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
    patternDialog: 'DIALOG',
    consentCheck: 'INPUT',
    patternFileInput: 'INPUT',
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
      const el = makeEl(`dyn_${Math.random().toString(36).slice(2, 7)}`, tag.toUpperCase());
      if (tag.toLowerCase() === 'a') {
        el.click = () => {
          createdDownloads.push({ download: el.download || '', href: el.href || '' });
        };
      }
      return el;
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

  const blobStore = new Map();
  let blobSeq = 0;

  const ctx = vm.createContext({
    window: win,
    document: doc,
    localStorage: win.localStorage,
    navigator: {},
    URLSearchParams,
    Blob: class FakeBlob {
      constructor(parts, opts = {}) {
        this.parts = parts;
        this.type = opts.type || '';
      }
      text() {
        return Promise.resolve(this.parts.join(''));
      }
    },
    URL: {
      createObjectURL(blob) {
        const u = `blob:test-${++blobSeq}`;
        blobStore.set(u, blob.parts ? blob.parts.join('') : '');
        return u;
      },
      revokeObjectURL() {},
    },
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
    createdDownloads,
    blobStore,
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

  // Incomplete Attempt 1 span MUST NOT produce a numeric delta — returns neutral incomplete_span
  const incompleteModel = buildReplayModel(
    { mode: 'code', cameraUsed: false, durationSec: 5.0, finalWpm: 70, finalAcc: 98, typos: [] },
    { passageText: codeText, keyTimeline: runCleanOthers.timeline.slice(0, 15) }
  );
  assert.equal(sliceAttemptToSpan(incompleteModel, rough).valid, false);
  const incompleteDelta = computeAttemptDelta(incompleteModel, attempt2, { span: rough });
  assert.ok(incompleteDelta && incompleteDelta.comparable === false);
  assert.equal(incompleteDelta.status, 'incomplete_span');
  assert.equal(incompleteDelta.duration, null);
  assert.equal(incompleteDelta.typos, null);
  assert.equal(incompleteDelta.speed, null);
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

test('Pre-input charIndex round-trip parity with ComposureEngine at boundary indices 5 and 65 for span [6, 66)', async () => {
  const customCode = [
    'let a',
    'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);',
    'return stable;',
  ].join('\n');
  // Index 5 is '\n' right before target line; target line spans [6, 66), last target char ';' is index 65.
  assert.equal(customCode[5], '\n');
  assert.equal(customCode.slice(6, 66), 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);');
  assert.equal(customCode[65], ';');

  async function runWithEngineTypoAt(typoIndex) {
    let nowMs = 50000;
    const engine = new ComposureEngine({ nowMs });
    const sentKeystrokes = [];

    const vmEnv = createStudioVm({
      perfNowFn: () => nowMs,
      fetchImpl: async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : {};
        if (url === '/api/session/claim') {
          return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_parity' }; } };
        }
        if (url === '/api/session/sprint/reset') {
          engine.resetSprint({ mode: body.mode }, nowMs);
          return { ok: true, status: 200, async json() { return { ok: true }; } };
        }
        if (url === '/api/session/keystroke') {
          sentKeystrokes.push(body);
          engine.recordKeystroke(body, nowMs);
          return { ok: true, status: 200, async json() { return { ok: true }; } };
        }
        if (url === '/api/session/sprint/complete') {
          const summary = engine.completeSprint(body, nowMs);
          return { ok: true, status: 200, async json() { return { ok: true, summary }; } };
        }
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      },
    });
    await vmEnv.flushMicrotasks();

    // Load Custom Code (Preserve code lines)
    vmEnv.getEl('customFmtCode').click();
    vmEnv.getEl('customTextInput').value = customCode;
    vmEnv.getEl('customTextInput').dispatchEvent('input');
    vmEnv.getEl('applyCustomBtn').click();
    await vmEnv.flushMicrotasks();

    // Type every character of customCode with exactly ONE typo at typoIndex
    for (let i = 0; i < customCode.length; i++) {
      nowMs += 130;
      const expected = customCode[i];
      if (i === typoIndex) {
        vmEnv.win.dispatchEvent('keydown', { key: 'Z', preventDefault() {} });
      } else if (expected === '\n') {
        vmEnv.win.dispatchEvent('keydown', { key: 'Enter', preventDefault() {} });
      } else {
        vmEnv.win.dispatchEvent('keydown', { key: expected, preventDefault() {} });
      }
    }
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    const summary = engine.buildReplaySummary(nowMs);
    const wrongPayload = sentKeystrokes.find((k) => k.isWrong);
    assert.ok(wrongPayload, 'Expected wrong keystroke payload');
    assert.equal(wrongPayload.cursor, typoIndex, `Client must send pre-input charIndex ${typoIndex}`);
    assert.equal(summary.typos.length, 1);
    assert.equal(summary.typos[0].cursor, typoIndex, `ComposureEngine must preserve pre-input charIndex ${typoIndex}`);

    const model = buildReplayModel(summary, {
      passageText: customCode,
      keyTimeline: customCode.split('').map((_, idx) => ({
        t: +(idx * 0.13).toFixed(2),
        cursor: idx,
        wrong: idx === typoIndex,
      })),
    });
    return sliceAttemptToSpan(model, {
      startChar: 6,
      endChar: 66,
      text: customCode.slice(6, 66),
    });
  }

  // Typo at preceding newline index 5 MUST NOT bleed into target span [6, 66)
  const spanFromIdx5 = await runWithEngineTypoAt(5);
  assert.equal(spanFromIdx5.valid, true);
  assert.equal(spanFromIdx5.typoCount, 0, 'Typo at preceding newline index 5 must yield 0 typos in [6, 66)');

  // Typo at last target char index 65 MUST stay inside target span [6, 66)
  const spanFromIdx65 = await runWithEngineTypoAt(65);
  assert.equal(spanFromIdx65.valid, true);
  assert.equal(spanFromIdx65.typoCount, 1, 'Typo at last target char index 65 must yield 1 typo in [6, 66)');
});

test('Full-span 100% completion required for Attempt 1->2 delta (20/60 & 45/60 show neutral Incomplete span) + multi-line range display', async () => {
  let nowMs = 10000;
  const vmEnv = createStudioVm({ search: '?preview=replay', perfNowFn: () => nowMs });
  const { win, getEl } = vmEnv;
  const targetLine = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);';
  assert.equal(targetLine.length, 60);

  // Start clean Attempt 1 and complete all 60 chars with 1 typo at index 27
  getEl('drillPhraseBtn').click();
  for (let i = 0; i < targetLine.length; i++) {
    nowMs += 140;
    win.dispatchEvent('keydown', { key: i === 27 ? 'x' : targetLine[i], preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();
  assert.equal(getEl('drillPhraseBtnLabel').textContent, 'Retry This Line (Attempt 2)');

  // Attempt 2 cut short at 20/60 chars via Enter -> MUST show neutral Incomplete span (NEVER 8.3s->2.8s or 1->0)
  getEl('drillPhraseBtn').click();
  for (let i = 0; i < 20; i++) {
    nowMs += 140;
    win.dispatchEvent('keydown', { key: targetLine[i], preventDefault() {} });
  }
  win.dispatchEvent('keydown', { key: 'Enter', preventDefault() {} });
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  assert.equal(getEl('attemptDeltaPanel').hidden, false);
  const html20 = getEl('attemptDeltaGrid').innerHTML;
  assert.ok(html20.includes('Incomplete span'), `20/60 retry must show Incomplete span, got: ${html20}`);
  assert.ok(html20.includes('20 / 60 chars'));
  assert.equal(html20.includes('1 → <strong>0</strong>'), false, 'Partial 20/60 retry must never claim 1->0 typos');
  assert.equal(html20.includes('Line Time'), false, 'Partial 20/60 retry must never show time speedup');

  // Attempt 2 cut short at 45/60 chars at same pace -> STILL neutral Incomplete span (NEVER inflated 117 WPM)
  getEl('drillPhraseBtn').click();
  for (let i = 0; i < 45; i++) {
    nowMs += 140;
    win.dispatchEvent('keydown', { key: targetLine[i], preventDefault() {} });
  }
  win.dispatchEvent('keydown', { key: 'Enter', preventDefault() {} });
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  const html45 = getEl('attemptDeltaGrid').innerHTML;
  assert.ok(html45.includes('Incomplete span'), `45/60 retry must show Incomplete span, got: ${html45}`);
  assert.ok(html45.includes('45 / 60 chars'));
  assert.equal(html45.includes('Speed &amp; Acc'), false, 'Partial 45/60 retry must never render Speed & Acc cell');
  assert.equal(html45.includes('→'), false, 'Partial 45/60 retry must never render before->after numeric comparison');

  // Full 60/60 completion after preserved baseline NOW renders valid comparison
  getEl('drillPhraseBtn').click();
  for (let i = 0; i < targetLine.length; i++) {
    nowMs += 110;
    win.dispatchEvent('keydown', { key: targetLine[i], preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  const html60 = getEl('attemptDeltaGrid').innerHTML;
  assert.equal(html60.includes('Incomplete span'), false);
  assert.ok(html60.includes('Line Time'));
  assert.ok(html60.includes('1 → <strong>0</strong>'));

  // Multi-line merge range display when short code line (<18 chars) merges neighbor
  const pyCode = passages.code[3].text; // Line 2: '    if not samples:' (15 chars) merges Line 3: '        return []'
  const line2Cursor = pyCode.indexOf('if not samples:');
  const merged = extractRoughPhrase(pyCode, [{ t: 4.0, cursor: line2Cursor + 3 }], []);
  assert.equal(merged.startLine, 2);
  assert.equal(merged.endLine, 3);
  assert.equal(merged.lineCount, 2);
  assert.ok(merged.text.includes('if not samples:') && merged.text.includes('return []'));
  assert.equal(getRequiredSpanCharIndices(pyCode, merged.startChar, merged.endChar).length, merged.text.length);
});

test('Paste exploit (insertFromPaste, paste event, multi-char burst) is rejected on answer inputs while Custom Paste still works', () => {
  const vmEnv = createStudioVm();
  const { win, getEl } = vmEnv;
  const bridge = getEl('mobileInputBridge');
  const runway = getEl('typingRunway');
  const pastedLine = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);';

  // 1. insertFromPaste on mobileInputBridge must be rejected with calm inline hint
  let prevented1 = false;
  bridge.dispatchEvent('beforeinput', {
    inputType: 'insertFromPaste',
    data: pastedLine,
    preventDefault() { prevented1 = true; },
  });
  assert.equal(prevented1, true);
  assert.equal(bridge.value, '');
  assert.ok(getEl('sprintClockMeta').textContent.includes('0 / '), 'insertFromPaste must advance 0 chars');
  assert.equal(getEl('replayStage').hidden, true, 'Pasting a line must never complete a sprint');
  assert.ok(getEl('subcueText').innerHTML.toLowerCase().includes('custom'));

  // 2. Fallback input event with insertFromPaste or >16 char burst must also be rejected
  bridge.value = pastedLine;
  bridge.dispatchEvent('input', { inputType: 'insertFromPaste' });
  assert.equal(bridge.value, '');
  assert.ok(getEl('sprintClockMeta').textContent.includes('0 / '));

  bridge.value = pastedLine;
  bridge.dispatchEvent('input', { inputType: 'insertText' });
  assert.equal(bridge.value, '');
  assert.ok(getEl('sprintClockMeta').textContent.includes('0 / '));

  // 3. Direct paste event on typingRunway and window rejected
  let preventedPaste = false;
  runway.dispatchEvent('paste', { preventDefault() { preventedPaste = true; } });
  assert.equal(preventedPaste, true);
  let preventedWinPaste = false;
  win.dispatchEvent('paste', { target: runway, preventDefault() { preventedWinPaste = true; } });
  assert.equal(preventedWinPaste, true);

  // 4. Custom Paste dialog remains 100% functional for loading user passages
  getEl('customFmtCode').click();
  getEl('customTextInput').value = pastedLine;
  getEl('customTextInput').dispatchEvent('input');
  assert.equal(getEl('applyCustomBtn').disabled, false);
  getEl('applyCustomBtn').click();
  assert.ok(getEl('sprintClockMeta').textContent.includes(`/ ${pastedLine.length} chars`));
});

test('Desktop breath graph and zero-typo caption gate on hasValidBreathMeasurement (empty, single, and broken waveforms never say Steady breath)', async () => {
  const cases = [
    { name: 'empty 0s trace', trace: [] },
    { name: 'single sample', trace: [{ t: 4.0, value: 0.25 }] },
    {
      name: 'broken 3-sample disjoint trace',
      trace: [
        { t: 1.0, value: 0.1 },
        { t: 5.0, value: 0.2 },
        { t: 10.0, value: 0.3 },
      ],
    },
  ];

  for (const tc of cases) {
    let nowMs = 20000;
    const targetText = 'steady breath test line without errors';
    const vmEnv = createStudioVm({
      perfNowFn: () => nowMs,
      fetchImpl: async (url) => {
        if (url === '/api/session/claim') {
          return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_unm' }; } };
        }
        if (url === '/api/session/sprint/complete') {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                ok: true,
                summary: {
                  mode: 'prose',
                  cameraUsed: true,
                  durationSec: 12.0,
                  restingBaseBpm: 68,
                  finalWpm: 70,
                  finalAcc: 100.0,
                  breathTrace: tc.trace,
                  holdZones: [],
                  typos: [],
                  blinks: [],
                  wpmSamples: [{ t: 2, wpm: 70 }, { t: 12, wpm: 70 }],
                },
              };
            },
          };
        }
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      },
    });
    await vmEnv.flushMicrotasks();

    vmEnv.getEl('customTextInput').value = targetText;
    vmEnv.getEl('customTextInput').dispatchEvent('input');
    vmEnv.getEl('applyCustomBtn').click();
    await vmEnv.flushMicrotasks();

    for (let i = 0; i < targetText.length; i++) {
      nowMs += 150;
      vmEnv.win.dispatchEvent('keydown', { key: targetText[i], preventDefault() {} });
    }
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    // Force replay canvas render in desktop width (1280px)
    const svgHtml = vmEnv.getEl('replaySvg').innerHTML;
    assert.equal(svgHtml.includes('Steady breath'), false, `${tc.name}: desktop SVG must NEVER render Steady breath`);
    assert.ok(svgHtml.includes('Breath unmeasured'), `${tc.name}: desktop SVG must render Breath unmeasured`);

    const statsHtml = vmEnv.getEl('replayHeroStats').innerHTML;
    assert.equal(statsHtml.includes('0 breath-holds'), false, `${tc.name}: hero stats must never claim 0 breath-holds`);
    assert.ok(statsHtml.includes('Unmeasured'), `${tc.name}: hero stats must display Unmeasured`);

    assert.ok(
      vmEnv.getEl('drillKicker').textContent.includes('BREATH UNMEASURED'),
      `${tc.name}: zero-typo caption must note BREATH UNMEASURED`
    );
    assert.ok(
      vmEnv.getEl('drillPhraseQuote').textContent.toLowerCase().includes('breath was unmeasured'),
      `${tc.name}: zero-typo description must state breath was unmeasured`
    );
  }
});

test('Honest Clear wipes Custom text + preview RAM runs (0 fetches), hides duplicate replay footer, hides Type to begin once typing starts, and highlights Continue Without Camera in preview', async () => {
  // 1. Consent preview highlights Continue Without Camera as primary blue CTA
  const consentVm = createStudioVm({ search: '?preview=consent' });
  assert.equal(consentVm.getEl('keyboardOnlyBtn').className, 'btn-primary-studio');
  assert.equal(consentVm.getEl('confirmCameraBtn').className, 'btn-secondary-studio');
  assert.equal(consentVm.getEl('confirmCameraBtn').disabled, true);

  const indexHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('Esc requests camera stop'), 'Consent must clarify Esc requests camera stop');
  assert.equal(indexHtml.includes('Esc stops'), false, 'index.html must never overstate Esc stops');
  assert.equal(indexHtml.includes('Bounded release + RAM clear'), false, 'Consent must not conflate Esc with RAM clear');

  // 2. Preview Replay hides duplicate footer buttons, enables Clear after local run/custom, and wipes both cleanly with 0 fetches
  let nowMs = 10000;
  const replayVm = createStudioVm({ search: '?preview=replay', perfNowFn: () => nowMs });
  assert.equal(replayVm.getEl('footerExportBtn').hidden, true);
  assert.equal(replayVm.getEl('footerClearBtn').hidden, true);
  assert.equal(replayVm.getEl('clearSessionBtn').disabled, true, 'Untouched preview has nothing in RAM yet');

  // Run a clean local keyboard attempt from Sample Preview
  replayVm.getEl('drillPhraseBtn').click();
  const targetLine = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);';
  // Typing started -> Type to begin must disappear immediately
  replayVm.win.dispatchEvent('keydown', { key: targetLine[0], preventDefault() {} });
  assert.equal(
    replayVm.getEl('subcueText').innerHTML.includes('Type to begin'),
    false,
    'Type to begin must hide once typing has started'
  );
  for (let i = 1; i < targetLine.length; i++) {
    nowMs += 120;
    replayVm.win.dispatchEvent('keydown', { key: targetLine[i], preventDefault() {} });
  }
  await replayVm.flushMicrotasks();
  await replayVm.flushMicrotasks();

  assert.equal(replayVm.getEl('clearSessionBtn').disabled, false, 'Clear Session Data MUST enable once preview has local RAM runs');
  assert.equal(replayVm.getEl('ramHistoryRail').hidden, false);

  // Load Custom text in RAM too
  replayVm.getEl('customTextInput').value = 'const customSnippet = (a, b) => a + b;';
  replayVm.getEl('customTextInput').dispatchEvent('input');
  replayVm.getEl('applyCustomBtn').click();
  assert.equal(replayVm.getEl('footerClearBtn').disabled, false, 'Footer Clear MUST enable once Custom text is in RAM');

  // Click Clear Session Data -> wipes Custom text, RAM runs, and emits 0 server fetches
  await replayVm.getEl('footerClearBtn').click();
  await replayVm.flushMicrotasks();
  assert.equal(replayVm.getEl('customTextInput').value, '');
  assert.equal(replayVm.getEl('ramHistoryRail').hidden, true);
  assert.equal(replayVm.getEl('footerClearBtn').disabled, true);
  assert.equal(replayVm.fetchCalls.length, 0, 'Preview local RAM clear must emit 0 server fetch calls');
});

test('Syntax weakness analyzer distinguishes parentheses vs punctuation custom code, displays typos/opportunities, withholds insufficient samples, and generates 3 fresh drill lines + separate unseen line', () => {
  // Insufficient sample: <3 opportunities -> withheld
  const tooFewOpps = createEmptyPatternProfile();
  tooFewOpps.categories.parentheses = { opportunities: 2, typos: 2 };
  const evalFewOpps = evaluateSyntaxWeaknesses(tooFewOpps);
  assert.equal(evalFewOpps.withheld, true);
  assert.equal(evalFewOpps.recommendedCategory, null);

  // Insufficient sample: >=3 opportunities but <2 typos -> withheld
  const tooFewTypos = createEmptyPatternProfile();
  tooFewTypos.categories.parentheses = { opportunities: 8, typos: 1 };
  const evalFewTypos = evaluateSyntaxWeaknesses(tooFewTypos);
  assert.equal(evalFewTypos.withheld, true);
  assert.equal(evalFewTypos.recommendedCategory, null);

  // Custom Code A: repeated parentheses errors
  const codeParens = 'const res = calc((a + b), (c * d), (e - f));';
  const parenIndices = [];
  for (let i = 0; i < codeParens.length; i++) {
    if (classifySyntaxChar(codeParens, i) === 'parentheses') parenIndices.push(i);
  }
  assert.ok(parenIndices.length >= 6);
  const runParens = analyzeRunSyntaxStats(
    codeParens,
    codeParens.split('').map((_, i) => ({ t: i * 0.1, cursor: i, wrong: parenIndices.slice(0, 3).includes(i) }))
  );
  const evalParens = evaluateSyntaxWeaknesses(runParens);
  assert.equal(evalParens.withheld, false);
  assert.equal(evalParens.recommendedCategory, 'parentheses');
  assert.equal(evalParens.recommendedEntry.typos, 3);
  assert.equal(evalParens.recommendedEntry.opportunities, parenIndices.length);

  // Custom Code B: repeated colon/semicolon punctuation errors
  const codePunct = 'let a: number = 1; let b: number = 2; let c: number = 3;';
  const punctIndices = [];
  for (let i = 0; i < codePunct.length; i++) {
    if (classifySyntaxChar(codePunct, i) === 'colons_semicolons') punctIndices.push(i);
  }
  assert.ok(punctIndices.length >= 6);
  const runPunct = analyzeRunSyntaxStats(
    codePunct,
    codePunct.split('').map((_, i) => ({ t: i * 0.1, cursor: i, wrong: punctIndices.slice(0, 4).includes(i) }))
  );
  const evalPunct = evaluateSyntaxWeaknesses(runPunct);
  assert.equal(evalPunct.withheld, false);
  assert.equal(evalPunct.recommendedCategory, 'colons_semicolons');
  assert.notEqual(evalParens.recommendedCategory, evalPunct.recommendedCategory);

  // Generate 3 fresh targeted drill lines + 1 separate unseen verification line for each
  for (const [cat, customSrc] of [['parentheses', codeParens], ['colons_semicolons', codePunct]]) {
    const pack = generateSyntaxDrillPack(cat, { excludeTexts: [customSrc] });
    assert.equal(pack.drillLines.length, 3);
    assert.equal(new Set(pack.drillLines).size, 3, 'All 3 drill lines must be distinct');
    assert.equal(pack.drillLines.includes(customSrc), false, 'Drill lines must be fresh, not Custom source');
    assert.equal(pack.drillLines.includes(pack.verificationLine), false, 'Unseen verification line must be separate from drill lines');
    assert.notEqual(pack.verificationLine, customSrc);
    assert.ok(pack.verificationOpportunities >= 4, 'Verification line must contain >=4 target opportunities');
  }
});

test('Strict Pattern-Only JSON (schemaVersion: 1) exports zero private fields and rejects invalid imports while preserving existing RAM state', async () => {
  // 1. Export schema strictness
  const profile = createEmptyPatternProfile();
  profile.categories.parentheses = { opportunities: 10, typos: 4 };
  profile.categories.colons_semicolons = { opportunities: 6, typos: 1 };
  const payload = buildPatternExportPayload(profile);
  const rawJson = JSON.stringify(payload);
  const parsed = JSON.parse(rawJson);

  assert.deepEqual(Object.keys(parsed).sort(), ['categories', 'schemaVersion']);
  assert.equal(parsed.schemaVersion, 1);
  assert.deepEqual(Object.keys(parsed.categories).sort(), [...SYNTAX_CATEGORY_KEYS].sort());
  for (const key of SYNTAX_CATEGORY_KEYS) {
    assert.deepEqual(Object.keys(parsed.categories[key]).sort(), ['opportunities', 'typos']);
    assert.ok(Number.isInteger(parsed.categories[key].opportunities) && parsed.categories[key].opportunities >= 0);
    assert.ok(Number.isInteger(parsed.categories[key].typos) && parsed.categories[key].typos >= 0);
    assert.ok(parsed.categories[key].typos <= parsed.categories[key].opportunities);
  }
  assert.equal(validatePatternProfileJson(rawJson).ok, true);

  // 2. Strict validator rejects every invalid / leaky / impossible payload
  const badPayloads = [
    '{not json',
    '[]',
    JSON.stringify({ schemaVersion: 2, categories: { parentheses: { opportunities: 4, typos: 2 } } }),
    JSON.stringify({ schemaVersion: '1', categories: { parentheses: { opportunities: 4, typos: 2 } } }),
    JSON.stringify({ schemaVersion: 1, categories: { parentheses: { opportunities: 4, typos: 2 } }, sourceCode: 'secret()' }),
    JSON.stringify({ schemaVersion: 1, categories: { parentheses: { opportunities: 4, typos: 2 } }, timestamp: 1700000000 }),
    JSON.stringify({ schemaVersion: 1, categories: { parentheses: { opportunities: 4, typos: 2 } }, pulseBpm: 72 }),
    JSON.stringify({ schemaVersion: 1, categories: { parentheses: { opportunities: 4, typos: 2 } }, sessionId: 'abc' }),
    JSON.stringify({ schemaVersion: 1, categories: {} }),
    JSON.stringify({ schemaVersion: 1, categories: { unknown_cat: { opportunities: 4, typos: 2 } } }),
    JSON.stringify({ schemaVersion: 1, categories: { parentheses: { opportunities: 4, typos: 2, positions: [1, 2] } } }),
    JSON.stringify({ schemaVersion: 1, categories: { parentheses: { opportunities: 4.5, typos: 2 } } }),
    JSON.stringify({ schemaVersion: 1, categories: { parentheses: { opportunities: 4, typos: -1 } } }),
    JSON.stringify({ schemaVersion: 1, categories: { parentheses: { opportunities: 4, typos: 5 } } }),
  ];
  for (const bad of badPayloads) {
    assert.equal(validatePatternProfileJson(bad).ok, false, `Expected rejection for payload: ${bad}`);
  }

  // 3. UI import rejection preserves existing in-memory session state completely untouched
  let nowMs = 15000;
  const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
  await vmEnv.flushMicrotasks();

  // First record a real custom run with 3 parentheses typos so RAM has valid state
  const customCode = 'const out = calc((a + b), (c + d), (e + f));';
  vmEnv.getEl('customFmtCode').click();
  vmEnv.getEl('customTextInput').value = customCode;
  vmEnv.getEl('customTextInput').dispatchEvent('input');
  vmEnv.getEl('applyCustomBtn').click();
  await vmEnv.flushMicrotasks();

  let parenHits = 0;
  for (let i = 0; i < customCode.length; i++) {
    nowMs += 110;
    const isParen = customCode[i] === '(' || customCode[i] === ')';
    const key = isParen && parenHits++ < 3 ? 'z' : customCode[i];
    vmEnv.win.dispatchEvent('keydown', { key, preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  const beforeGrid = vmEnv.getEl('weaknessCategoryGrid').innerHTML;
  assert.ok(beforeGrid.includes('<strong>3</strong> / 8 typos'));

  // Attempt invalid JSON import via patternFileInput
  const fileInput = vmEnv.getEl('patternFileInput');
  fileInput.files = [{ text: async () => JSON.stringify({ schemaVersion: 1, categories: { parentheses: { opportunities: 3, typos: 9 } } }) }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  assert.equal(vmEnv.getEl('replayPatternError').hidden, false, 'Rejected import must show error alert');
  assert.equal(vmEnv.getEl('weaknessCategoryGrid').innerHTML, beforeGrid, 'Rejected import must preserve existing RAM stats untouched');
  assert.equal(vmEnv.getEl('ramHistoryRail').hidden, false, 'Rejected import must preserve RAM history');
});

test('Return-tomorrow empty session: import pattern JSON -> 3 fresh drill lines -> separate unseen verification line renders Improved, Unchanged, Worse, and Incomplete honestly', async () => {
  // 1. Direct unit check of honest Improved / Unchanged / Worse / Incomplete comparison
  const base = { opportunities: 8, typos: 4 }; // 50.0%
  const imp = compareVerificationAgainstBaseline('parentheses', base, { opportunities: 8, typos: 1 });
  assert.equal(imp.outcome, 'improved');
  assert.equal(imp.outcomeLabel, 'Improved');
  assert.equal(imp.deltaPct, -37.5);

  const tie = compareVerificationAgainstBaseline('parentheses', base, { opportunities: 8, typos: 4 });
  assert.equal(tie.outcome, 'unchanged');
  assert.equal(tie.outcomeLabel, 'Unchanged');
  assert.equal(tie.deltaPct, 0);

  const worse = compareVerificationAgainstBaseline('parentheses', base, { opportunities: 8, typos: 6 });
  assert.equal(worse.outcome, 'worse');
  assert.equal(worse.outcomeLabel, 'Worse');
  assert.equal(worse.deltaPct, 25);

  const inc = compareVerificationAgainstBaseline('parentheses', base, { opportunities: 2, typos: 0 }, { valid: false, completedChars: 20, expectedChars: 70 });
  assert.equal(inc.comparable, false);
  assert.equal(inc.status, 'incomplete_span');

  // 2. End-to-end Day-2 empty session flow in VM for Improved, Unchanged, AND Worse
  async function runTomorrowFlow(unseenTargetTypos) {
    let nowMs = 30000;
    const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
    await vmEnv.flushMicrotasks();

    // Empty session opens Patterns dialog and imports yesterday's strict Pattern JSON (parentheses 4/8 = 50.0%)
    vmEnv.getEl('openPatternsBtn').click();
    assert.equal(vmEnv.getEl('patternDialog').open, true);
    assert.equal(vmEnv.getEl('startPatternDrillBtn').disabled, true, 'Empty session starts withheld');

    const yesterdayJson = JSON.stringify({
      schemaVersion: 1,
      categories: {
        parentheses: { opportunities: 8, typos: 4 },
        braces: { opportunities: 2, typos: 0 },
        brackets: { opportunities: 0, typos: 0 },
        arrows_ops: { opportunities: 4, typos: 0 },
        colons_semicolons: { opportunities: 4, typos: 0 },
        quotes: { opportunities: 0, typos: 0 },
      },
    });
    const fileInput = vmEnv.getEl('patternFileInput');
    fileInput.files = [{ text: async () => yesterdayJson }];
    fileInput.dispatchEvent('change');
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    assert.equal(vmEnv.getEl('startPatternDrillBtn').disabled, false);
    assert.ok(vmEnv.getEl('dialogDrillPreview').innerHTML.includes('Separate Check Line'));

    // Start 3 fresh drill lines + 1 separate unseen verification line
    const typedLines = [];
    vmEnv.getEl('startPatternDrillBtn').click();

    for (let step = 0; step < 4; step++) {
      // Extract the exact line currently loaded in drillBanner/runway by reading runwayText via replay after or inspecting pack
      const expectedLine = generateSyntaxDrillPack('parentheses', { seed: 0 })[step < 3 ? 'drillLines' : 'verificationLine'];
      const lineStr = step < 3 ? expectedLine[step] : expectedLine;
      typedLines.push(lineStr);

      let parenSeen = 0;
      for (let i = 0; i < lineStr.length; i++) {
        nowMs += 110;
        const ch = lineStr[i];
        const isParen = ch === '(' || ch === ')';
        const makeTypo = step === 3 && isParen && parenSeen++ < unseenTargetTypos;
        vmEnv.win.dispatchEvent('keydown', { key: makeTypo ? 'Z' : ch, preventDefault() {} });
      }
      await vmEnv.flushMicrotasks();
      await vmEnv.flushMicrotasks();

      if (step < 3) {
        assert.equal(vmEnv.getEl('replayStartPatternDrillBtn').disabled, false);
        vmEnv.getEl('replayStartPatternDrillBtn').click();
      }
    }

    assert.equal(new Set(typedLines).size, 4, '3 drill lines + 1 unseen verification line must all be distinct');
    assert.equal(vmEnv.getEl('weaknessVerdictBox').hidden, false);
    return vmEnv.getEl('weaknessVerdictBox').innerHTML;
  }

  // Baseline = 4/8 (50.0%). Unseen line 1 has 8 parentheses:
  const htmlImproved = await runTomorrowFlow(1); // 1/8 = 12.5% -> Improved
  assert.ok(htmlImproved.includes('Improved'), `Expected Improved verdict, got: ${htmlImproved}`);

  const htmlUnchanged = await runTomorrowFlow(4); // 4/8 = 50.0% -> Unchanged
  assert.ok(htmlUnchanged.includes('Unchanged'), `Expected Unchanged verdict, got: ${htmlUnchanged}`);

  const htmlWorse = await runTomorrowFlow(6); // 6/8 = 75.0% -> Worse
  assert.ok(htmlWorse.includes('Worse'), `Expected Worse verdict, got: ${htmlWorse}`);
});

test('Esc stops active camera FIRST when Pattern dialog is open, then closes modal', async () => {
  const vmEnv = createStudioVm({
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_esc_pat' }; } };
      }
      if (url === '/api/camera/start') {
        return { ok: true, status: 200, async json() { return { ok: true, state: { cameraState: 'active', cameraActive: true, state: 'calm' } }; } };
      }
      if (url === '/api/camera/stop') {
        return { ok: true, status: 200, async json() { return { ok: true, state: { cameraState: 'off', cameraActive: false, state: 'calm' } }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  await vmEnv.flushMicrotasks();

  vmEnv.getEl('consentCheck').checked = true;
  vmEnv.getEl('consentCheck').dispatchEvent('change');
  await vmEnv.getEl('confirmCameraBtn').click();
  await vmEnv.flushMicrotasks();
  assert.equal(vmEnv.doc.body.dataset.camera, 'on');

  vmEnv.getEl('openPatternsBtn').click();
  const patDlg = vmEnv.getEl('patternDialog');
  assert.equal(patDlg.open, true);

  const order = [];
  const origClose = patDlg.close.bind(patDlg);
  patDlg.close = () => {
    order.push(`close(stopsSoFar=${vmEnv.fetchCalls.filter((c) => c.url === '/api/camera/stop').length})`);
    origClose();
  };

  vmEnv.win.dispatchEvent('keydown', { key: 'Escape', preventDefault() {} });
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  assert.equal(patDlg.open, false);
  assert.equal(order[0], 'close(stopsSoFar=1)');
  assert.equal(vmEnv.doc.body.dataset.camera, 'off');
});

test('Clear Session Data wipes activePassageText, timing/typo arrays, hidden #drillPhraseQuote on both preview & live paths, and clearEpoch discards delayed sprint completion', async () => {
  // 1. Delayed async sprint/complete after Clear on LIVE path MUST NOT restore history 0->1 or old Custom text
  let nowMs = 40000;
  let resolveSlowComplete = null;
  const customSecret = 'const privateCheck = (x, y) => (x + y) * 2;';
  const liveVm = createStudioVm({
    perfNowFn: () => nowMs,
    fetchImpl: async (url) => {
      if (url === '/api/session/claim') {
        return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_epoch' }; } };
      }
      if (url === '/api/session/sprint/complete') {
        return new Promise((resolve) => {
          resolveSlowComplete = () =>
            resolve({
              ok: true,
              status: 200,
              async json() {
                return {
                  ok: true,
                  summary: {
                    mode: 'code',
                    cameraUsed: false,
                    durationSec: 5.0,
                    finalWpm: 95,
                    finalAcc: 93.0,
                    typos: [{ t: 2.0, cursor: 21 }],
                    wpmSamples: [{ t: 2.0, wpm: 95 }],
                  },
                };
              },
            });
        });
      }
      if (url === '/api/session/clear') {
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true }; } };
    },
  });
  await liveVm.flushMicrotasks();

  // Load Custom code and finish typing it (triggers slow /api/session/sprint/complete in flight)
  liveVm.getEl('customFmtCode').click();
  liveVm.getEl('customTextInput').value = customSecret;
  liveVm.getEl('customTextInput').dispatchEvent('input');
  liveVm.getEl('applyCustomBtn').click();
  await liveVm.flushMicrotasks();

  for (let i = 0; i < customSecret.length; i++) {
    nowMs += 110;
    const ch = i === 21 ? 'Z' : customSecret[i];
    liveVm.win.dispatchEvent('keydown', { key: ch, preventDefault() {} });
  }
  await liveVm.flushMicrotasks();
  assert.equal(typeof resolveSlowComplete, 'function', 'Slow sprint/complete request must be in flight');

  // User clicks Clear Session Data BEFORE delayed sprint/complete resolves
  await liveVm.getEl('footerClearBtn').click();
  await liveVm.flushMicrotasks();
  await liveVm.flushMicrotasks();

  // Now the delayed sprint/complete response arrives AFTER Clear succeeded
  resolveSlowComplete();
  await liveVm.flushMicrotasks();
  await liveVm.flushMicrotasks();
  await liveVm.flushMicrotasks();

  assert.equal(liveVm.getEl('ramHistoryRail').hidden, true, 'Delayed response after Clear must NEVER restore history 0->1');
  assert.equal(liveVm.getEl('replayStage').hidden, true, 'Delayed response after Clear must NEVER reopen Replay');
  assert.equal(liveVm.getEl('customTextInput').value, '');
  assert.equal(
    liveVm.getEl('drillPhraseQuote').textContent.includes('privateCheck'),
    false,
    'Hidden #drillPhraseQuote must NEVER retain old Custom text after Clear'
  );

  // 2. Live path after normal completion -> Clear MUST wipe hidden #drillPhraseQuote too
  let now2 = 50000;
  const liveVm2 = createStudioVm({ perfNowFn: () => now2 });
  await liveVm2.flushMicrotasks();
  liveVm2.getEl('customFmtCode').click();
  liveVm2.getEl('customTextInput').value = customSecret;
  liveVm2.getEl('customTextInput').dispatchEvent('input');
  liveVm2.getEl('applyCustomBtn').click();
  for (let i = 0; i < customSecret.length; i++) {
    now2 += 100;
    liveVm2.win.dispatchEvent('keydown', { key: i === 21 ? 'Z' : customSecret[i], preventDefault() {} });
  }
  await liveVm2.flushMicrotasks();
  await liveVm2.flushMicrotasks();
  assert.ok(liveVm2.getEl('drillPhraseQuote').textContent.includes('privateCheck'));

  await liveVm2.getEl('clearSessionBtn').click();
  await liveVm2.flushMicrotasks();
  assert.equal(
    liveVm2.getEl('drillPhraseQuote').textContent.includes('privateCheck'),
    false,
    'Live Clear MUST wipe hidden #drillPhraseQuote DOM text'
  );

  // 3. ?preview=replay path: Custom code -> complete -> Clear wipes activePassageText, timing/typo arrays, and Custom text
  let now3 = 60000;
  const prevVm = createStudioVm({ search: '?preview=replay', perfNowFn: () => now3 });
  prevVm.getEl('customFmtCode').click();
  prevVm.getEl('customTextInput').value = customSecret;
  prevVm.getEl('customTextInput').dispatchEvent('input');
  prevVm.getEl('applyCustomBtn').click();
  for (let i = 0; i < customSecret.length; i++) {
    now3 += 110;
    prevVm.win.dispatchEvent('keydown', { key: i === 21 || i === 24 || i === 31 ? 'Z' : customSecret[i], preventDefault() {} });
  }
  await prevVm.flushMicrotasks();
  await prevVm.flushMicrotasks();
  assert.ok(prevVm.getEl('drillPhraseQuote').textContent.includes('privateCheck'));

  await prevVm.getEl('clearSessionBtn').click();
  await prevVm.flushMicrotasks();
  assert.equal(prevVm.getEl('ramHistoryRail').hidden, true);
  assert.equal(prevVm.getEl('customTextInput').value, '');
  assert.equal(prevVm.getEl('drillPhraseQuote').textContent.includes('privateCheck'), false);
  // Clicking Start Next Sprint after Clear must load curated passage, NEVER old Custom text
  prevVm.getEl('replayNewSprintBtn').click();
  assert.equal(prevVm.getEl('sprintClockMeta').textContent.includes(`/ ${customSecret.length} chars`), false);
  assert.equal(prevVm.fetchCalls.length, 0);
});

test('Applying Custom code directly from ?preview=replay exits Sample Preview cleanly and shows real user replay stats + Unmeasured breath', async () => {
  let nowMs = 70000;
  const vmEnv = createStudioVm({ search: '?preview=replay', perfNowFn: () => nowMs });
  assert.equal(vmEnv.getEl('previewBadge').hidden, false, 'Initial ?preview=replay shows Sample Preview badge');

  // Skip Try button entirely — apply Custom code directly from ?preview=replay
  const customLine = 'const directRun = (a, b) => (a * b) + (a - b);';
  vmEnv.getEl('customFmtCode').click();
  vmEnv.getEl('customTextInput').value = customLine;
  vmEnv.getEl('customTextInput').dispatchEvent('input');
  vmEnv.getEl('applyCustomBtn').click();

  assert.equal(vmEnv.getEl('previewBadge').hidden, true, 'Applying Custom from ?preview=replay MUST hide Sample Preview badge');

  // Type full line with 3 intentional typos
  for (let i = 0; i < customLine.length; i++) {
    nowMs += 115;
    const ch = i === 18 || i === 28 || i === 38 ? 'Z' : customLine[i];
    vmEnv.win.dispatchEvent('keydown', { key: ch, preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  assert.equal(vmEnv.getEl('previewBadge').hidden, true);
  assert.equal(vmEnv.getEl('replayStage').hidden, false);
  const eyebrow = vmEnv.getEl('replayEyebrow').textContent;
  const statsHtml = vmEnv.getEl('replayHeroStats').innerHTML;
  assert.equal(eyebrow.includes('SAMPLE PREVIEW'), false, `Replay eyebrow must not stay Sample Preview, got: ${eyebrow}`);
  assert.equal(eyebrow.includes('45.0S'), false, `Replay eyebrow must not show sample 45.0S, got: ${eyebrow}`);
  assert.ok(eyebrow.includes('KEYBOARD-ONLY'), `Replay eyebrow must reflect real keyboard-only run, got: ${eyebrow}`);
  assert.ok(statsHtml.includes('3 typos'), `Replay stats must show user's 3 typos (not sample 1 typo), got: ${statsHtml}`);
  assert.ok(statsHtml.includes('Breath: Unmeasured'), `Replay stats must show Unmeasured breath (not sample 6.2s hold), got: ${statsHtml}`);
  assert.equal(statsHtml.includes('6.2s'), false, 'User replay must never show sample 6.2s breath hold');
  assert.equal(vmEnv.fetchCalls.length, 0);
});

test('Pattern JSON import replaces imported baseline (no 1/2+1/2=2/4 doubling), enforces same minimum-sample gate on comparison, and excludes drill practice from baseline export', async () => {
  // 1. compareVerificationAgainstBaseline enforces the EXACT same minimum-sample gate as recommendation
  const lowBaseOpp = compareVerificationAgainstBaseline('parentheses', { opportunities: 2, typos: 2 }, { opportunities: 8, typos: 0 });
  assert.equal(lowBaseOpp.comparable, false);
  assert.equal(lowBaseOpp.status, 'insufficient_sample');

  const lowBaseTyp = compareVerificationAgainstBaseline('parentheses', { opportunities: 8, typos: 1 }, { opportunities: 8, typos: 0 });
  assert.equal(lowBaseTyp.comparable, false);
  assert.equal(lowBaseTyp.status, 'insufficient_sample');

  const lowVerOpp = compareVerificationAgainstBaseline('parentheses', { opportunities: 8, typos: 4 }, { opportunities: 2, typos: 0 });
  assert.equal(lowVerOpp.comparable, false);
  assert.equal(lowVerOpp.status, 'insufficient_sample');

  // 2. Repeated import of 1/2 MUST replace (stay 1/2, withheld — NEVER double to 2/4)
  let nowMs = 80000;
  const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
  await vmEnv.flushMicrotasks();

  const smallPatternJson = JSON.stringify({
    schemaVersion: 1,
    categories: {
      parentheses: { opportunities: 2, typos: 1 },
      braces: { opportunities: 0, typos: 0 },
      brackets: { opportunities: 0, typos: 0 },
      arrows_ops: { opportunities: 0, typos: 0 },
      colons_semicolons: { opportunities: 0, typos: 0 },
      quotes: { opportunities: 0, typos: 0 },
    },
  });

  const fileInput = vmEnv.getEl('patternFileInput');
  fileInput.files = [{ text: async () => smallPatternJson }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();
  assert.equal(vmEnv.getEl('startPatternDrillBtn').disabled, true, '1/2 sample must stay withheld');
  assert.ok(vmEnv.getEl('dialogCategoryGrid').innerHTML.includes('<strong>1</strong> / 2 typos'));

  // Import the exact same 1/2 file a SECOND time
  fileInput.files = [{ text: async () => smallPatternJson }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();
  assert.equal(vmEnv.getEl('startPatternDrillBtn').disabled, true, 'Double import of 1/2 MUST NOT unlock at 2/4');
  assert.ok(vmEnv.getEl('dialogCategoryGrid').innerHTML.includes('<strong>1</strong> / 2 typos'));
  assert.equal(vmEnv.getEl('dialogCategoryGrid').innerHTML.includes('<strong>2</strong> / 4 typos'), false);

  // 3. Import 4/8 -> run 3 drill lines + Separate Check Line -> Export Pattern JSON MUST still export 4/8 (drill excluded!)
  const validPatternJson = JSON.stringify({
    schemaVersion: 1,
    categories: {
      parentheses: { opportunities: 8, typos: 4 },
      braces: { opportunities: 0, typos: 0 },
      brackets: { opportunities: 0, typos: 0 },
      arrows_ops: { opportunities: 0, typos: 0 },
      colons_semicolons: { opportunities: 0, typos: 0 },
      quotes: { opportunities: 0, typos: 0 },
    },
  });
  fileInput.files = [{ text: async () => validPatternJson }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();
  assert.equal(vmEnv.getEl('startPatternDrillBtn').disabled, false);

  vmEnv.getEl('startPatternDrillBtn').click();
  const pack = generateSyntaxDrillPack('parentheses', { seed: 0 });
  const allSteps = [...pack.drillLines, pack.verificationLine];
  for (let step = 0; step < 4; step++) {
    const line = allSteps[step];
    for (let i = 0; i < line.length; i++) {
      nowMs += 100;
      vmEnv.win.dispatchEvent('keydown', { key: line[i], preventDefault() {} });
    }
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();
    if (step < 3) vmEnv.getEl('replayStartPatternDrillBtn').click();
  }

  // Verify verdict uses honest "Separate Check Line" label (never over-claiming cross-session unseen guarantee)
  const verdictHtml = vmEnv.getEl('weaknessVerdictBox').innerHTML;
  assert.ok(verdictHtml.includes('Separate Check Line'), `Expected Separate Check Line label, got: ${verdictHtml}`);
  assert.equal(verdictHtml.toLowerCase().includes('unseen'), false);

  // Export Pattern JSON after completing 3 drill lines + Separate Check Line -> MUST remain 4/8 (drill excluded!)
  vmEnv.getEl('replayExportPatternBtn').click();
  assert.ok(vmEnv.createdDownloads.length >= 1);
  const lastDownload = vmEnv.createdDownloads[vmEnv.createdDownloads.length - 1];
  const exportedObj = JSON.parse(vmEnv.blobStore.get(lastDownload.href));
  assert.deepEqual(exportedObj.categories.parentheses, { opportunities: 8, typos: 4 });
});

test('Synthetic multi-char insertText and insertReplacementText bursts withhold speed/WPM delta comparison instead of reporting 1,200 WPM', async () => {
  for (const syntheticType of ['insertText', 'insertReplacementText']) {
    let nowMs = 90000;
    const vmEnv = createStudioVm({ search: '?preview=replay', perfNowFn: () => nowMs });
    const targetLine = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);';
    assert.equal(targetLine.length, 60);

    // Attempt 1: normal single-key typing with 1 typo at index 27
    vmEnv.getEl('drillPhraseBtn').click();
    for (let i = 0; i < targetLine.length; i++) {
      nowMs += 130;
      vmEnv.win.dispatchEvent('keydown', { key: i === 27 ? 'Z' : targetLine[i], preventDefault() {} });
    }
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    // Attempt 2: 4 synthetic 15-char bursts at the SAME timestamp via beforeinput
    vmEnv.getEl('drillPhraseBtn').click();
    const bridge = vmEnv.getEl('mobileInputBridge');
    for (let offset = 0; offset < 60; offset += 15) {
      bridge.dispatchEvent('beforeinput', {
        inputType: syntheticType,
        data: targetLine.slice(offset, offset + 15),
        preventDefault() {},
      });
    }
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    assert.equal(vmEnv.getEl('attemptDeltaPanel').hidden, false);
    const deltaHtml = vmEnv.getEl('attemptDeltaGrid').innerHTML;
    assert.ok(deltaHtml.includes('Withheld'), `${syntheticType}: speed delta must be Withheld, got: ${deltaHtml}`);
    assert.equal(deltaHtml.includes('1200'), false, `${syntheticType}: must NEVER emit 1200 WPM`);
    assert.equal(deltaHtml.includes('1,200'), false, `${syntheticType}: must NEVER emit 1,200 WPM`);
    assert.equal(deltaHtml.includes('7200'), false, `${syntheticType}: must NEVER emit 7200 WPM`);
    assert.equal(deltaHtml.includes('Line Time'), false, `${syntheticType}: must withhold Line Time on multi-char burst`);
    assert.ok(deltaHtml.includes('1 → <strong>0</strong>'), `${syntheticType}: typo comparison still shown cleanly`);

    // Suppress 180 WPM EVERYWHERE on speedWithheld: Replay headline, top stat strip, SVG gutter, scrub readout, AND RAM history chips
    const heroWpm = vmEnv.getEl('replayHeroWpm').textContent;
    const headlineHtml = vmEnv.getEl('replayHeadline').innerHTML;
    const replaySvgHtml = vmEnv.getEl('replaySvg').innerHTML;
    const scrubHtml = vmEnv.getEl('replayScrubReadout').innerHTML;
    const chipsHtml = vmEnv.getEl('ramHistoryChips').children.map((c) => c.innerHTML).join(' | ');

    assert.equal(heroWpm, 'Speed: Withheld', `${syntheticType}: top stat strip must show Speed: Withheld, got: ${heroWpm}`);
    assert.ok(headlineHtml.includes('Speed: Withheld'), `${syntheticType}: headline must show Speed: Withheld, got: ${headlineHtml}`);
    assert.ok(replaySvgHtml.includes('Speed: Withheld'), `${syntheticType}: SVG cadence lane must show Speed: Withheld`);
    assert.ok(scrubHtml.includes('Speed: Withheld'), `${syntheticType}: scrub readout must show Speed: Withheld, got: ${scrubHtml}`);
    assert.ok(chipsHtml.includes('#2 · Speed: Withheld'), `${syntheticType}: RAM history chip #2 must show Speed: Withheld, got: ${chipsHtml}`);
    for (const [label, str] of [
      ['heroWpm', heroWpm],
      ['headline', headlineHtml],
      ['svg', replaySvgHtml],
      ['scrub', scrubHtml],
      ['ramHistory', chipsHtml],
    ]) {
      assert.equal(/180\s*wpm/i.test(str), false, `${syntheticType}: ${label} must NEVER show 180 WPM, got: ${str}`);
    }
  }
});

test('Async pattern file.text() respects clearEpoch so delayed read cannot resurrect 4/8 after Clear Session Data', async () => {
  let resolveSlowFile;
  let rejectSlowFile;
  const vmEnv = createStudioVm({
    fetchImpl: async (url) => {
      if (url === '/api/session/clear') {
        return { ok: true, status: 200, async json() { return { ok: true, state: { cameraState: 'off' } }; } };
      }
      return { ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_epoch' }; } };
    },
  });
  await vmEnv.flushMicrotasks();

  const pattern4of8 = JSON.stringify({
    schemaVersion: 1,
    categories: {
      parentheses: { opportunities: 8, typos: 4 },
      braces: { opportunities: 0, typos: 0 },
      brackets: { opportunities: 0, typos: 0 },
      arrows_ops: { opportunities: 0, typos: 0 },
      colons_semicolons: { opportunities: 0, typos: 0 },
      quotes: { opportunities: 0, typos: 0 },
    },
  });

  // 1. Start slow async file.text(), run Clear Session Data BEFORE it resolves, then resolve it
  const fileInput = vmEnv.getEl('patternFileInput');
  fileInput.files = [{ text: () => new Promise((resolve) => { resolveSlowFile = resolve; }) }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();

  vmEnv.getEl('footerClearBtn').click();
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  resolveSlowFile(pattern4of8);
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  assert.equal(vmEnv.getEl('startPatternDrillBtn').disabled, true, 'Delayed file.text() after Clear must stay withheld');
  assert.ok(
    vmEnv.getEl('dialogCategoryGrid').innerHTML.includes('<strong>0</strong> / 0 typos'),
    `Delayed file.text() must NOT resurrect 4/8, got: ${vmEnv.getEl('dialogCategoryGrid').innerHTML}`
  );
  assert.equal(vmEnv.getEl('dialogCategoryGrid').innerHTML.includes('<strong>4</strong> / 8 typos'), false);

  // 2. Also ensure delayed file.text() rejection after Clear does NOT surface a stale error banner
  fileInput.files = [{ text: () => new Promise((_, reject) => { rejectSlowFile = reject; }) }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();

  vmEnv.getEl('footerClearBtn').click();
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  rejectSlowFile(new Error('late read failure'));
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  assert.equal(vmEnv.getEl('patternErrorBanner').hidden, true, 'Delayed file.text() rejection after Clear must not show stale error');
});

test('Same-session Pattern JSON import replaces active sessionBaselineProfile cleanly (export 1/2 -> re-import stays 1/2, never 2/4)', async () => {
  let nowMs = 95000;
  const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
  await vmEnv.flushMicrotasks();

  // Apply Custom code with exactly 2 parentheses opportunities and type 1 typo on '('
  const customLine = 'const x = fn(a) + 1234567890;';
  vmEnv.getEl('customTextInput').value = customLine;
  vmEnv.getEl('customTextInput').dispatchEvent('input');
  vmEnv.getEl('customFmtCode').click();
  vmEnv.getEl('applyCustomBtn').click();

  const parenIdx = customLine.indexOf('(');
  assert.ok(parenIdx > 0);
  for (let i = 0; i < customLine.length; i++) {
    nowMs += 110;
    vmEnv.win.dispatchEvent('keydown', { key: i === parenIdx ? 'Z' : customLine[i], preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  assert.equal(vmEnv.getEl('startPatternDrillBtn').disabled, true, '1/2 from Custom run must stay withheld');
  assert.ok(vmEnv.getEl('dialogCategoryGrid').innerHTML.includes('<strong>1</strong> / 2 typos'));

  // Export 1/2 Pattern JSON and immediately re-import it in the SAME session
  vmEnv.getEl('exportPatternJsonBtn').click();
  const dl = vmEnv.createdDownloads[vmEnv.createdDownloads.length - 1];
  const exportedRaw = vmEnv.blobStore.get(dl.href);
  const exportedObj = JSON.parse(exportedRaw);
  assert.deepEqual(exportedObj.categories.parentheses, { opportunities: 2, typos: 1 });

  const fileInput = vmEnv.getEl('patternFileInput');
  fileInput.files = [{ text: async () => exportedRaw }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  // MUST stay 1/2 (NEVER 2/4), recommendation MUST stay withheld, and locked shortfall notice MUST appear (zero "ready for 3 targeted drill lines")
  assert.equal(vmEnv.getEl('startPatternDrillBtn').disabled, true, 'Re-importing own 1/2 export must NOT unlock at 2/4');
  assert.ok(vmEnv.getEl('dialogCategoryGrid').innerHTML.includes('<strong>1</strong> / 2 typos'));
  assert.equal(vmEnv.getEl('dialogCategoryGrid').innerHTML.includes('<strong>2</strong> / 4 typos'), false);
  assert.equal(vmEnv.getEl('patternImportStatus').hidden, false);
  const patStatus = vmEnv.getEl('patternImportStatus').textContent;
  const repStatus = vmEnv.getEl('replayPatternImportStatus').textContent;
  const toastStatus = vmEnv.getEl('studioToast').textContent;
  assert.ok(patStatus.startsWith('Replaced current baseline · Need +1 more opportunity'), `Expected locked shortfall notice, got: ${patStatus}`);
  assert.equal(repStatus, patStatus);
  assert.equal(toastStatus.toLowerCase().includes('ready for 3 targeted drill lines'), false, `1/2 import toast must NEVER say ready for drills: ${toastStatus}`);
  assert.equal(patStatus.toLowerCase().includes('ready for 3 targeted drill lines'), false);
});

test('Synthetic offline Sample Preview internal clock parity matches displayed timestamps and pulse peak within 0.05s / 0.1 bpm', () => {
  const model = buildPreviewReplayModel();

  // 1. Bracket '(' keystroke at cursor 98 matches 24.8s exactly (<= 0.05s)
  assert.equal(model.passageText[98], '(', 'Cursor 98 must be the opening bracket "(" in batch.filter((f)');
  const keyAt98 = model.keyTimeline.find((ev) => ev.cursor === 98);
  assert.ok(keyAt98, 'keyTimeline must contain cursor 98');
  assert.ok(Math.abs(keyAt98.t - 24.8) <= 0.05, `Expected cursor 98 at 24.8s (±0.05s), got ${keyAt98.t}`);
  assert.ok(Math.abs(model.typos[0].t - 24.8) <= 0.05, `Expected typo at 24.8s, got ${model.typos[0].t}`);
  assert.equal(model.typos[0].cursor, 98);

  // 2. Pulse peak in sampled waveform matches +3.8 bpm at 26.2s (<= 0.05s / 0.1 bpm)
  let maxPulse = model.pulseDeltaSamples[0];
  for (const s of model.pulseDeltaSamples) {
    if (s.deltaBpm > maxPulse.deltaBpm) maxPulse = s;
  }
  assert.ok(Math.abs(maxPulse.t - 26.2) <= 0.05, `Expected pulse peak at 26.2s (±0.05s), got ${maxPulse.t}`);
  assert.ok(Math.abs(maxPulse.deltaBpm - 3.8) <= 0.1, `Expected pulse peak +3.8 bpm (±0.1), got ${maxPulse.deltaBpm}`);
  assert.equal(model.peakPulseDeltaBpm, 3.8);
  assert.equal(model.timingSequence.primaryPulsePeakSec, 26.2);

  // 3. Hold [20.6s, 26.8s] (4.2s lead, 6.2s total) is flat in breathTrace and exhale trough lands at 29.4s
  const hold = model.holdZones[0];
  assert.equal(hold.start, 20.6);
  assert.equal(hold.end, 26.8);
  assert.equal(hold.durationSec, 6.2);
  assert.equal(model.timingSequence.leadTimeSec, 4.2);

  const holdSamples = model.breathTrace.filter((s) => s.t >= 20.6 && s.t <= 26.8);
  assert.ok(holdSamples.length >= 60);
  const holdMin = Math.min(...holdSamples.map((s) => s.norm));
  const holdMax = Math.max(...holdSamples.map((s) => s.norm));
  assert.ok(holdMax - holdMin <= 0.005, `Hold plateau must stay flat, got range ${(holdMax - holdMin).toFixed(4)}`);

  const postHoldSamples = model.breathTrace.filter((s) => s.t >= 26.8 && s.t <= 31.5);
  let exhaleMin = postHoldSamples[0];
  for (const s of postHoldSamples) {
    if (s.norm < exhaleMin.norm) exhaleMin = s;
  }
  assert.ok(Math.abs(exhaleMin.t - 29.4) <= 0.05, `Expected exhale trough at 29.4s (±0.05s), got ${exhaleMin.t}`);
  assert.equal(model.exhaleResets[0].t, 29.4);
  assert.equal(model.timingSequence.primaryExhaleSec, 29.4);

  // 4. Displayed headline/insights/subline all agree with computed waveform & event metrics
  assert.ok(model.headlineText.includes('4.2s before'));
  assert.ok(model.insights.timingText.includes('4.2s after'));
  assert.ok(model.insights.timingText.includes('+3.8 bpm at 26.2s'));
  assert.ok(model.insights.exhaleText.includes('29.4s'));
  assert.ok(model.insights.exhaleText.includes('2.6s'));
  assert.ok(model.sublineText.includes('6.2s'));
  assert.ok(model.sublineText.includes('+3.8 bpm'));
  assert.ok(model.sublineText.includes('29.4s'));

  // 5. Verify ?preview=replay VM renders the exact same aligned numbers AND zero "zero stare gaps over 8s" overclaim
  assert.equal(model.insights.blinkText.toLowerCase().includes('zero stare gaps'), false, 'Synthetic preview must not claim zero stare gaps over 8s (19.6->29.4 is 9.8s)');
  assert.ok(model.insights.blinkText.includes('11 blinks recorded'));
  const vmEnv = createStudioVm({ search: '?preview=replay' });
  assert.ok(vmEnv.getEl('replayHeadline').innerHTML.includes('4.2s before'));
  assert.ok(vmEnv.getEl('insightTiming').innerHTML.includes('+3.8 bpm at 26.2s'));
  assert.ok(vmEnv.getEl('insightExhale').innerHTML.includes('29.4s'));
  assert.ok(vmEnv.getEl('insightBlink').innerHTML.includes('11 blinks recorded'));
  assert.equal(vmEnv.getEl('insightBlink').innerHTML.toLowerCase().includes('zero stare gaps'), false);
  assert.ok(vmEnv.getEl('replayHeroStats').innerHTML.includes('+3.8 bpm'));
  assert.ok(vmEnv.getEl('replayHeroStats').innerHTML.includes('6.2s'));
  assert.ok(vmEnv.getEl('replayHeroStats').innerHTML.includes('Exhale 29.4s'));
});

test('v1.4 P1-A: Multi-char insertReplacementText on Separate Check Line withholds check & liveWpm mid-line, blocks Improved, offers retry, while single-keystroke control passes 4/8 -> 1/8', async () => {
  // 1. Mid-line liveWpm suppression on 70-char Custom line after 4x15-char multi-char bursts
  let nowMid = 100000;
  const midVm = createStudioVm({ perfNowFn: () => nowMid });
  await midVm.flushMicrotasks();
  const long70 = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42 && f.id > 0);';
  assert.ok(long70.length >= 70);
  midVm.getEl('customFmtCode').click();
  midVm.getEl('customTextInput').value = long70;
  midVm.getEl('customTextInput').dispatchEvent('input');
  midVm.getEl('applyCustomBtn').click();

  const midBridge = midVm.getEl('mobileInputBridge');
  for (let offset = 0; offset < 60; offset += 15) {
    midBridge.dispatchEvent('beforeinput', {
      inputType: 'insertReplacementText',
      data: long70.slice(offset, offset + 15),
      preventDefault() {},
    });
  }
  assert.equal(midVm.getEl('replayStage').hidden, true, 'Still mid-line at 60/72 chars');
  assert.equal(midVm.getEl('liveWpm').textContent, 'Withheld', 'liveWpm MUST suppress 180 WPM mid-line immediately on multi-char burst');
  assert.equal(midVm.getEl('liveWpmUnit').hidden, true, 'WPM unit hides when live speed is Withheld');

  // 2. Separate Check Line with multi-char burst -> comparable=false, Improved suppressed, Run Check Line Again offered, then single-keystroke retry passes 4/8 -> 1/8 without mutating baseline 4/8
  let nowMs = 110000;
  const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
  await vmEnv.flushMicrotasks();

  const pattern4of8 = JSON.stringify({
    schemaVersion: 1,
    categories: {
      parentheses: { opportunities: 8, typos: 4 },
      braces: { opportunities: 0, typos: 0 },
      brackets: { opportunities: 0, typos: 0 },
      arrows_ops: { opportunities: 0, typos: 0 },
      colons_semicolons: { opportunities: 0, typos: 0 },
      quotes: { opportunities: 0, typos: 0 },
    },
  });
  const fileInput = vmEnv.getEl('patternFileInput');
  fileInput.files = [{ text: async () => pattern4of8 }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  vmEnv.getEl('startPatternDrillBtn').click();
  const pack = generateSyntaxDrillPack('parentheses', { language: 'typescript', depth: 'standard', checkIndex: 0 });

  // Complete 3 drill lines with normal single keystrokes
  for (let step = 0; step < 3; step++) {
    const line = pack.drillLines[step];
    for (let i = 0; i < line.length; i++) {
      nowMs += 110;
      vmEnv.win.dispatchEvent('keydown', { key: line[i], preventDefault() {} });
    }
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();
    vmEnv.getEl('replayStartPatternDrillBtn').click();
  }

  // Step 4 (Separate Check Line): fill via 12-char insertReplacementText bursts at SAME timestamp!
  const checkLine = pack.verificationLine;
  const bridge = vmEnv.getEl('mobileInputBridge');
  for (let offset = 0; offset < checkLine.length; offset += 12) {
    bridge.dispatchEvent('beforeinput', {
      inputType: 'insertReplacementText',
      data: checkLine.slice(offset, offset + 12),
      preventDefault() {},
    });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  const withheldHtml = vmEnv.getEl('weaknessVerdictBox').innerHTML;
  assert.equal(withheldHtml.includes('Improved'), false, `Multi-char check line MUST NEVER show Improved: ${withheldHtml}`);
  assert.ok(withheldHtml.includes('Check withheld: multi-char input detected'), `Expected explicit multi-char withheld reason: ${withheldHtml}`);
  assert.ok(withheldHtml.includes('Run Check Line Again'), 'Expected direct Run Check Line Again button in verdict box');
  assert.equal(vmEnv.getEl('proofRetryCheckBtn').hidden, false, '3-column proof panel must expose Run Check Line Again button');
  assert.equal(vmEnv.getEl('proofMultiSessionVal').textContent.includes('0 check runs'), true, 'Withheld check must NOT advance progression check runs');

  // Click Run Check Line Again and complete with normal single keystrokes (1 typo on first paren -> 1/8 = 12.5% vs 4/8 = 50.0% -> -37.5 pts Improved!)
  vmEnv.getEl('proofRetryCheckBtn').click();
  let madeParenTypo = false;
  for (let i = 0; i < checkLine.length; i++) {
    nowMs += 120;
    const ch = checkLine[i];
    const isParen = ch === '(' || ch === ')';
    const key = isParen && !madeParenTypo ? ((madeParenTypo = true), 'Z') : ch;
    vmEnv.win.dispatchEvent('keydown', { key, preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  const cleanVerdictHtml = vmEnv.getEl('weaknessVerdictBox').innerHTML;
  assert.ok(cleanVerdictHtml.includes('Improved (-37.5 pts)'), `Single-keystroke control must pass 4/8 -> 1/8 (-37.5 pts), got: ${cleanVerdictHtml}`);
  assert.ok(cleanVerdictHtml.includes('This check line:'), `Expected "This check line:" framing, got: ${cleanVerdictHtml}`);
  assert.ok(cleanVerdictHtml.includes('Repeat after withheld — not first-sight'), `Retry after withheld must tag not first-sight, got: ${cleanVerdictHtml}`);
  assert.ok(vmEnv.getEl('proofCheckLineMeta').textContent.includes('Repeat after withheld — not first-sight'));
  assert.equal(vmEnv.getEl('proofRetryCheckBtn').hidden, true);

  // Verify exported Pattern JSON preserves exact 4/8 baseline counts (zero mutation) with strictly integer-only progression metadata
  vmEnv.getEl('replayExportPatternBtn').click();
  const dl = vmEnv.createdDownloads[vmEnv.createdDownloads.length - 1];
  const exported = JSON.parse(vmEnv.blobStore.get(dl.href));
  assert.deepEqual(exported.categories.parentheses, { opportunities: 8, typos: 4 });
  assert.equal(exported.progression.checkRuns.parentheses.length, 1);
  assert.deepEqual(exported.progression.checkRuns.parentheses[0], {
    langIdx: 0,
    depthIdx: 0,
    catIdx: 0,
    promptIdx: 0,
    missed: 1,
    opportunities: 8,
    baselineMissed: 4,
    baselineOpportunities: 8,
    isReview: 0,
    postWithheldRetry: 1,
  });
  assert.equal(exported.progression.nextCheckIndex['parentheses:typescript:standard'], 1);
});

test('v1.4 Breakthrough #1: git diff parser strips headers/- lines, selects 1-3 lines, auto-advances Tab/Space indent with 0 false typos across TS/Python/Rust/SQL, keeps Tab non-trapping, and Clear purges 100%', async () => {
  // 1. Direct parser checks on real git diff with tabs
  const parsedDiff = parsePastedCodeOrDiff(CUSTOM_CODE_EXAMPLES.typescript);
  assert.equal(parsedDiff.isGitDiff, true);
  assert.equal(parsedDiff.addedCount, 3);
  assert.ok(parsedDiff.strippedHeaderCount >= 5);
  assert.equal(parsedDiff.strippedDeletedCount, 1);
  assert.deepEqual(parsedDiff.defaultSelectedIndices, [0, 1, 2]);
  assert.equal(parsedDiff.lines[0].lineNumber, 40);
  assert.equal(parsedDiff.lines[1].lineNumber, 41);
  assert.equal(parsedDiff.lines[0].text.startsWith('+'), false, 'Leading + must be stripped');
  assert.equal(parsedDiff.lines[1].text.includes('\t'), false, 'Literal tabs must be normalized to spaces');
  assert.ok(parsedDiff.lines[1].origColMap.length === parsedDiff.lines[1].text.length, 'Column map must align 1:1');

  const builtDiff = buildSelectedCustomCodeText(parsedDiff, [0, 1]);
  assert.equal(builtDiff.lines.length, 2);
  assert.equal(builtDiff.text.includes('diff --git'), false);
  assert.equal(builtDiff.text.includes('f => f.valid'), false, 'Deleted - line must be stripped');

  // 2. End-to-end zero indentation false typos across ALL 4 languages (TS git diff, Python, Rust, SQL) + WCAG Tab non-trapping + Clear purge
  const examples = [
    ['typescript', 'customExTsBtn'],
    ['python', 'customExPyBtn'],
    ['rust', 'customExRsBtn'],
    ['sql', 'customExSqlBtn'],
  ];

  for (const [lang, btnId] of examples) {
    let nowMs = 120000;
    const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
    await vmEnv.flushMicrotasks();

    vmEnv.getEl(btnId).click();
    assert.equal(vmEnv.getEl('customLinePicker').hidden, false, `${lang}: line picker must be visible`);
    vmEnv.getEl('applyCustomBtn').click();

    // Verify native Tab never calls preventDefault (WCAG 2.1.2 No Keyboard Trap)
    let tabPrevented = false;
    vmEnv.win.dispatchEvent('keydown', { key: 'Tab', preventDefault() { tabPrevented = true; } });
    assert.equal(tabPrevented, false, `${lang}: Tab must NEVER be trapped`);

    // Determine exact loaded code lines (stripping leading indentation when typing, pressing Enter between lines!)
    const parsed = parsePastedCodeOrDiff(CUSTOM_CODE_EXAMPLES[lang]);
    const loaded = buildSelectedCustomCodeText(parsed, parsed.defaultSelectedIndices).text;
    const lines = loaded.split('\n');
    for (let li = 0; li < lines.length; li++) {
      const trimmedLine = lines[li].trimStart();
      for (let ci = 0; ci < trimmedLine.length; ci++) {
        nowMs += 110;
        vmEnv.win.dispatchEvent('keydown', { key: trimmedLine[ci], preventDefault() {} });
      }
      if (li < lines.length - 1) {
        nowMs += 110;
        vmEnv.win.dispatchEvent('keydown', { key: 'Enter', preventDefault() {} });
      }
    }
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    assert.equal(vmEnv.getEl('replayStage').hidden, false, `${lang}: sprint must complete cleanly`);
    const statsHtml = vmEnv.getEl('replayHeroStats').innerHTML;
    assert.ok(statsHtml.includes('0 typos'), `${lang}: multi-line indented code must have 0 false indentation typos, got: ${statsHtml}`);
    assert.ok(statsHtml.includes('100.0% acc'), `${lang}: expected 100.0% accuracy, got: ${statsHtml}`);

    // Clear Session Data -> 0 pasted source retained anywhere in DOM or RAM
    await vmEnv.getEl('clearSessionBtn').click();
    await vmEnv.flushMicrotasks();
    assert.equal(vmEnv.getEl('customTextInput').value, '');
    assert.equal(vmEnv.getEl('customLineList').innerHTML, '');
    assert.equal(vmEnv.getEl('customLinePicker').hidden, true);
    const probeToken = lines[0].trim().slice(0, 12);
    assert.equal(vmEnv.getEl('drillPhraseQuote').textContent.includes(probeToken), false, `${lang}: Clear must wipe drillPhraseQuote`);
    assert.equal(vmEnv.getEl('replayPhrasePreview').textContent.includes(probeToken), false, `${lang}: Clear must wipe replayPhrasePreview`);
  }
});

test('v1.4 Breakthrough #2: Multi-language deep drill bank, 3 consecutive fresh sessions serve 3 distinct unseen check lines, v1 backwards-compatibility, manual category/lang/depth switch, and multi-session sparkline', async () => {
  // 1. Validate entire 6 categories x 4 languages x 2 depths bank integrity (0 duplicates, ASCII, >=4 opps per check line)
  for (const cat of SYNTAX_CATEGORY_KEYS) {
    for (const lang of PATTERN_LANGUAGES) {
      const allDrills = new Set();
      const allChecks = new Set();
      for (const depth of PATTERN_DEPTHS) {
        const entry = MULTI_LANG_DRILL_BANK[cat][lang][depth];
        assert.ok(entry.drill.length >= 6, `${cat}/${lang}/${depth}: expected >=6 drill lines`);
        assert.ok(entry.unseen.length >= 4, `${cat}/${lang}/${depth}: expected >=4 unseen check lines`);
        for (const line of [...entry.drill, ...entry.unseen]) {
          assert.match(line, /^[\x20-\x7E]+$/, `${cat}/${lang}/${depth}: non-ASCII line: ${line}`);
        }
        for (const d of entry.drill) allDrills.add(d);
        for (const u of entry.unseen) {
          allChecks.add(u);
          const opps = analyzeRunSyntaxStats(u).categories[cat].opportunities;
          assert.ok(opps >= 4, `${cat}/${lang}/${depth} check line must have >=4 target opps (got ${opps}): ${u}`);
        }
      }
      assert.ok(allDrills.size >= 12, `${cat}/${lang}: expected >=12 distinct drill lines across depths`);
      assert.ok(allChecks.size >= 8, `${cat}/${lang}: expected >=8 distinct unseen check lines across depths`);
    }
  }

  // 2. Strict progression validator rejects private fields while accepting v1 & v1+progression
  const baseV1 = {
    schemaVersion: 1,
    categories: {
      parentheses: { opportunities: 8, typos: 4 },
      braces: { opportunities: 0, typos: 0 },
      brackets: { opportunities: 0, typos: 0 },
      arrows_ops: { opportunities: 0, typos: 0 },
      colons_semicolons: { opportunities: 0, typos: 0 },
      quotes: { opportunities: 0, typos: 0 },
    },
  };
  assert.equal(validatePatternProfileJson(JSON.stringify(baseV1)).ok, true);
  assert.equal(
    validatePatternProfileJson(
      JSON.stringify({ ...baseV1, progression: { checkRuns: { parentheses: [{ typos: 1, opportunities: 8, timestamp: 123 }] } } })
    ).ok,
    false,
    'Progression must reject timestamps'
  );
  assert.equal(
    validatePatternProfileJson(
      JSON.stringify({ ...baseV1, progression: { nextCheckIndex: { 'bad:key': 1 } } })
    ).ok,
    false,
    'Progression must reject unknown cursor keys'
  );

  // 3. 3 consecutive fresh VM sessions importing carried Pattern JSON serve 3 DISTINCT unseen check lines + render sparkline at >=2 runs
  let carriedJson = JSON.stringify(baseV1);
  const seenCheckLines = [];

  for (let day = 0; day < 3; day++) {
    let nowMs = 150000 + day * 10000;
    const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
    await vmEnv.flushMicrotasks();

    // Switch to Python + Deep in Day 1..3? Test default TS standard first so carry-over cursor advances 0 -> 1 -> 2!
    const fileInput = vmEnv.getEl('patternFileInput');
    fileInput.files = [{ text: async () => carriedJson }];
    fileInput.dispatchEvent('change');
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    assert.ok(
      vmEnv.getEl('dialogRecommendationReason').textContent.includes('Highest error rate'),
      'Transparent recommendation reason must be displayed'
    );

    const expectedPack = generateSyntaxDrillPack('parentheses', {
      language: 'typescript',
      depth: 'standard',
      checkIndex: day,
    });
    vmEnv.getEl('startPatternDrillBtn').click();

    const steps = [...expectedPack.drillLines, expectedPack.verificationLine];
    seenCheckLines.push(expectedPack.verificationLine);

    for (let step = 0; step < 4; step++) {
      const line = steps[step];
      let parenHits = 0;
      const targetTypos = step === 3 ? Math.max(0, 3 - day) : 0; // Day 1: 3/8, Day 2: 2/8, Day 3: 1/8
      for (let i = 0; i < line.length; i++) {
        nowMs += 110;
        const ch = line[i];
        const isParen = ch === '(' || ch === ')';
        const key = isParen && parenHits++ < targetTypos ? 'Z' : ch;
        vmEnv.win.dispatchEvent('keydown', { key, preventDefault() {} });
      }
      await vmEnv.flushMicrotasks();
      await vmEnv.flushMicrotasks();
      if (step < 3) vmEnv.getEl('replayStartPatternDrillBtn').click();
    }

    // Verify sparkline stays hidden on Day 1 (1 run) and renders cleanly on Day 2 & Day 3 (>=2 runs)
    if (day === 0) {
      assert.equal(vmEnv.getEl('replayTrendSparkline').hidden, true, 'Sparkline stays hidden until >=2 runs');
    } else {
      assert.equal(vmEnv.getEl('replayTrendSparkline').hidden, false, `Day ${day + 1}: sparkline must render at ${day + 1} check runs`);
      assert.ok(vmEnv.getEl('replayTrendSparkline').innerHTML.includes('<svg'));
    }

    // Verify 3-column Proof Panel reflects exact check count & next cursor
    assert.equal(vmEnv.getEl('proofPanel').hidden, false);
    assert.ok(vmEnv.getEl('proofCheckLineVal').textContent.includes('This check line:'));
    assert.ok(vmEnv.getEl('proofMultiSessionVal').textContent.includes(`${day + 1} check`));
    assert.ok(vmEnv.getEl('proofMultiSessionVal').textContent.includes(`Next #${day + 2}`));

    // Export updated Pattern JSON for next day's fresh session
    vmEnv.getEl('replayExportPatternBtn').click();
    const dl = vmEnv.createdDownloads[vmEnv.createdDownloads.length - 1];
    carriedJson = vmEnv.blobStore.get(dl.href);
    const parsedOut = JSON.parse(carriedJson);
    assert.deepEqual(parsedOut.categories.parentheses, { opportunities: 8, typos: 4 }, 'Baseline counts never mutated');
    assert.equal(parsedOut.progression.nextCheckIndex['parentheses:typescript:standard'], day + 1);
  }

  assert.equal(new Set(seenCheckLines).size, 3, `3 consecutive sessions MUST serve 3 distinct unseen check lines, got: ${JSON.stringify(seenCheckLines)}`);

  // 4. Verify language (Python/Rust/SQL), nesting depth (Deep), and manual category picking inside Patterns dialog
  const switchVm = createStudioVm();
  await switchVm.flushMicrotasks();
  switchVm.getEl('patLangRsBtn').click();
  switchVm.getEl('patDepthDeepBtn').click();
  assert.equal(switchVm.getEl('patLangRsBtn').getAttribute('aria-pressed'), 'true');
  assert.equal(switchVm.getEl('patDepthDeepBtn').getAttribute('aria-pressed'), 'true');
  // Click Braces category directly via delegated click
  switchVm.getEl('dialogCategoryGrid').dispatchEvent('click', {
    target: { getAttribute: (k) => (k === 'data-select-category' ? 'braces' : null), dataset: { selectCategory: 'braces' } },
  });
  assert.equal(switchVm.getEl('startPatternDrillBtn').disabled, false, 'Picking any category enables focused practice');
  assert.ok(switchVm.getEl('dialogDrillPreview').innerHTML.includes('Rust (deep)'));
  assert.equal(switchVm.getEl('resetPatternFocusBtn').hidden, false);
});

test('v1.4 Breakthrough #3: 3-column Proof Panel separates Same-Line Retry (1/4 -> 0/4) vs Unseen Check Line vs Multi-Session Return', async () => {
  let nowMs = 190000;
  const vmEnv = createStudioVm({ search: '?preview=replay', perfNowFn: () => nowMs });
  const targetLine = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);';

  // Same-Line Attempt 1 (typo at col 27 = first '(' of filter((f))
  vmEnv.getEl('drillPhraseBtn').click();
  for (let i = 0; i < targetLine.length; i++) {
    nowMs += 130;
    vmEnv.win.dispatchEvent('keydown', { key: i === 27 ? 'Z' : targetLine[i], preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();
  assert.equal(vmEnv.getEl('proofPanel').hidden, false);
  assert.ok(vmEnv.getEl('proofSameLineVal').textContent.includes('Total Typos: 1'), `Attempt 1 should show Total Typos: 1, got: ${vmEnv.getEl('proofSameLineVal').textContent}`);
  assert.equal(vmEnv.getEl('proofSameLineCat').textContent, 'Parens: 1/4', `Attempt 1 should show Parens: 1/4, got: ${vmEnv.getEl('proofSameLineCat').textContent}`);

  // Same-Line Attempt 2 (0/4 typos)
  vmEnv.getEl('drillPhraseBtn').click();
  for (let i = 0; i < targetLine.length; i++) {
    nowMs += 105;
    vmEnv.win.dispatchEvent('keydown', { key: targetLine[i], preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();
  assert.ok(vmEnv.getEl('proofSameLineVal').textContent.includes('Total Typos: 1 → 0'), `Attempt 2 should show Total Typos: 1 -> 0, got: ${vmEnv.getEl('proofSameLineVal').textContent}`);
  assert.equal(vmEnv.getEl('proofSameLineCat').textContent, 'Parens: 1/4 → 0/4', `Attempt 2 should show Parens: 1/4 -> 0/4, got: ${vmEnv.getEl('proofSameLineCat').textContent}`);
  assert.equal(vmEnv.getEl('proofCheckLineVal').textContent, 'Pending check line');
});

test('v1.4 Breakthrough #4: Adaptive breath-hold threshold (4s/6s/8s) wired to ComposureEngine & /api/session/settings + Exhale auto-clear vs Manual clear + Jump-to-Overlap', async () => {
  // 1. ComposureEngine threshold behavior: 4s triggers at 4.5s hold, 8s does NOT trigger at 6.5s hold and DOES at 8.5s
  const t0 = 300000;
  const eng4 = new ComposureEngine({ nowMs: t0 });
  assert.equal(eng4.setBreathHoldThresholdSec(4).ok, true);
  assert.equal(eng4.setBreathHoldThresholdSec(99).ok, false);
  eng4.startCameraSession(t0);
  eng4.ingestMetrics({ cardio: { pulseRate: [{ value: 66, confidence: 90, stable: true }] } }, t0 + 1000);
  for (let s = 1; s <= 6; s += 0.5) {
    eng4.ingestMetrics({ breathing: { upperTrace: [{ value: Math.sin(s * 1.4), stable: true, tSec: s }] } }, t0 + s * 1000);
  }
  for (let s = 7; s <= 11.5; s += 0.5) {
    eng4.ingestMetrics({ breathing: { upperTrace: [{ value: 0.25, stable: true, tSec: s }] } }, t0 + s * 1000);
  }
  assert.equal(eng4.getSnapshot(t0 + 11500).state, 'tension', '4s sensitivity must trigger tension on 4.5s hold');
  assert.equal(eng4.getSnapshot(t0 + 11500).breathHoldThresholdSec, 4);

  const eng8 = new ComposureEngine({ nowMs: t0 });
  assert.equal(eng8.setBreathHoldThresholdSec(8).ok, true);
  eng8.startCameraSession(t0);
  eng8.ingestMetrics({ cardio: { pulseRate: [{ value: 66, confidence: 90, stable: true }] } }, t0 + 1000);
  for (let s = 1; s <= 6; s += 0.5) {
    eng8.ingestMetrics({ breathing: { upperTrace: [{ value: Math.sin(s * 1.4), stable: true, tSec: s }] } }, t0 + s * 1000);
  }
  for (let s = 7; s <= 13.5; s += 0.5) {
    eng8.ingestMetrics({ breathing: { upperTrace: [{ value: 0.25, stable: true, tSec: s }] } }, t0 + s * 1000);
  }
  assert.equal(eng8.getSnapshot(t0 + 13500).state, 'calm', '8s Deep Focus must NOT trigger on 6.5s hold');
  for (let s = 14; s <= 15.5; s += 0.5) {
    eng8.ingestMetrics({ breathing: { upperTrace: [{ value: 0.25, stable: true, tSec: s }] } }, t0 + s * 1000);
  }
  assert.equal(eng8.getSnapshot(t0 + 15500).state, 'tension', '8s Deep Focus must trigger at 8.5s hold');

  // 2. Server /api/session/settings endpoint validation & state propagation
  const appServer = createAppServer({ port: 0, offlineMode: true });
  const { url } = await appServer.start();
  try {
    const claimRes = await fetch(`${url}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ visible: true }),
    });
    const { ownerToken } = await claimRes.json();
    const headers = { 'Content-Type': 'application/json', 'X-KeyCadence-Owner': ownerToken };

    const ok4 = await fetch(`${url}/api/session/settings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ breathHoldThresholdSec: 4 }),
    });
    assert.equal(ok4.status, 200);
    const ok4Json = await ok4.json();
    assert.equal(ok4Json.breathHoldThresholdSec, 4);
    assert.equal(ok4Json.state.breathHoldThresholdSec, 4);

    const bad = await fetch(`${url}/api/session/settings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ breathHoldThresholdSec: 12 }),
    });
    assert.equal(bad.status, 400);
  } finally {
    await appServer.close();
  }

  // 3. Replay explicitly tags Exhale auto-clear vs Manual clear + Jump-to-Overlap button + Keyboard-only Breath Unmeasured fallback
  const baseLive = {
    mode: 'code',
    cameraUsed: true,
    durationSec: 30.0,
    restingBaseBpm: 66,
    breathHoldThresholdSec: 4.0,
    finalWpm: 72,
    finalAcc: 97.0,
    breathTrace: Array.from({ length: 31 }, (_, i) => ({ t: i, value: Math.sin(i * 0.8) })),
    typos: [{ t: 14.5, wpm: 64, cursor: 20 }],
  };
  const autoClearModel = buildReplayModel({
    ...baseLive,
    holdZones: [{ start: 10.0, end: 16.0, durationSec: 6.0, clearedBy: 'live_exhale' }],
    exhaleResets: [{ t: 16.0, reason: 'live_exhale' }],
  });
  assert.equal(autoClearModel.timingSequence.primaryClearanceTag, 'Exhale auto-clear');
  assert.ok(autoClearModel.insights.exhaleText.includes('Exhale auto-clear'));

  const manualClearModel = buildReplayModel({
    ...baseLive,
    holdZones: [{ start: 10.0, end: 16.0, durationSec: 6.0, clearedBy: 'keyboard_fallback' }],
    exhaleResets: [{ t: 16.0, reason: 'keyboard_fallback' }],
  });
  assert.equal(manualClearModel.timingSequence.primaryClearanceTag, 'Manual clear');
  assert.ok(manualClearModel.insights.exhaleText.includes('Manual clear'));

  // Preview Replay exposes Jump to Overlap button (24.8s · Exhale auto-clear) & Readiness defaults to Keyboard-only · Breath Unmeasured
  const prevVm = createStudioVm({ search: '?preview=replay' });
  assert.equal(prevVm.getEl('jumpOverlapBtn').hidden, false);
  assert.ok(prevVm.getEl('jumpOverlapBtnLabel').textContent.includes('24.8s'));
  assert.ok(prevVm.getEl('jumpOverlapBtnLabel').textContent.includes('Exhale auto-clear'));
  assert.ok(prevVm.getEl('liveReadinessStatus').textContent.includes('Keyboard-only · Breath Unmeasured'));

  // Clicking 4s / 8s breath threshold buttons updates ARIA & sends /api/session/settings in live mode
  const liveVm = createStudioVm();
  await liveVm.flushMicrotasks();
  liveVm.getEl('breathThresh4Btn').click();
  await liveVm.flushMicrotasks();
  assert.equal(liveVm.getEl('breathThresh4Btn').getAttribute('aria-pressed'), 'true');
  assert.equal(liveVm.getEl('breathThresh6Btn').getAttribute('aria-pressed'), 'false');
  assert.ok(liveVm.getEl('liveReadinessStatus').textContent.includes('4s'));
  assert.ok(
    liveVm.fetchCalls.some((c) => c.url === '/api/session/settings' && c.init.body.includes('"breathHoldThresholdSec":4')),
    'Breath sensitivity click must sync /api/session/settings in live mode'
  );
});

test('Standalone synthetic multi-char burst suppresses 180 WPM in Replay headline, top stat strip, SVG, scrub, and RAM history', async () => {
  let nowMs = 98000;
  const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
  await vmEnv.flushMicrotasks();

  const customLine = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);';
  vmEnv.getEl('customTextInput').value = customLine;
  vmEnv.getEl('customTextInput').dispatchEvent('input');
  vmEnv.getEl('customFmtCode').click();
  vmEnv.getEl('applyCustomBtn').click();

  const bridge = vmEnv.getEl('mobileInputBridge');
  for (let offset = 0; offset < 60; offset += 15) {
    bridge.dispatchEvent('beforeinput', {
      inputType: 'insertReplacementText',
      data: customLine.slice(offset, offset + 15),
      preventDefault() {},
    });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  assert.equal(vmEnv.getEl('replayHeroWpm').textContent, 'Speed: Withheld');
  assert.ok(vmEnv.getEl('replayHeadline').innerHTML.includes('Speed: Withheld'));
  assert.ok(vmEnv.getEl('replaySvg').innerHTML.includes('Speed: Withheld'));
  assert.ok(vmEnv.getEl('replayScrubReadout').innerHTML.includes('Speed: Withheld'));
  const chipHtml = vmEnv.getEl('ramHistoryChips').children.map((c) => c.innerHTML).join(' ');
  assert.ok(chipHtml.includes('#1 · Speed: Withheld'), `Expected #1 · Speed: Withheld, got: ${chipHtml}`);
  assert.equal(/180\s*wpm/i.test(vmEnv.getEl('replayHeadline').innerHTML + vmEnv.getEl('replayHeroWpm').textContent + chipHtml), false);
});

test('v1.5 P1-1: Non-syntax typo ("o" at index 1) shows Total Typos 1->0 & Parens 0/4->0/4 (export 0/8) and pins latest Same-Line Retry across Replay #3-#6 with working View Retry button', async () => {
  let nowMs = 310000;
  const vmEnv = createStudioVm({ search: '?preview=replay', perfNowFn: () => nowMs });
  const targetLine = 'const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);';
  assert.equal(targetLine.length, 60);
  assert.equal(targetLine[1], 'o');

  // Sprint #1: Attempt 1 misses ONLY regular letter 'o' at index 1 (NOT a parenthesis!)
  vmEnv.getEl('drillPhraseBtn').click();
  for (let i = 0; i < targetLine.length; i++) {
    nowMs += 130;
    vmEnv.win.dispatchEvent('keydown', { key: i === 1 ? 'Z' : targetLine[i], preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();
  assert.ok(vmEnv.getEl('proofSameLineVal').textContent.includes('Total Typos: 1'), vmEnv.getEl('proofSameLineVal').textContent);
  assert.equal(vmEnv.getEl('proofSameLineCat').hidden, false);
  assert.equal(vmEnv.getEl('proofSameLineCat').textContent, 'Parens: 0/4');

  // Sprint #2: Attempt 2 completes cleanly (0 typos)
  vmEnv.getEl('drillPhraseBtn').click();
  for (let i = 0; i < targetLine.length; i++) {
    nowMs += 105;
    vmEnv.win.dispatchEvent('keydown', { key: targetLine[i], preventDefault() {} });
  }
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  // Column #1 MUST separate Total Typos (1 -> 0) from Parens (0/4 -> 0/4) — NEVER conflating to 1/4 -> 0/4!
  assert.ok(vmEnv.getEl('proofSameLineVal').textContent.includes('Total Typos: 1 → 0'));
  assert.equal(vmEnv.getEl('proofSameLineVal').textContent.includes('1/4'), false, 'Total typos must NEVER divide by paren count');
  assert.equal(vmEnv.getEl('proofSameLineCat').textContent, 'Parens: 0/4 → 0/4');
  assert.equal(vmEnv.getEl('proofViewRetryBtn').hidden, true, 'View Retry stays hidden when already viewing Replay #2');

  // Exported Pattern JSON MUST agree: 0/8 parentheses missed across Attempt 1 + Attempt 2
  vmEnv.getEl('replayExportPatternBtn').click();
  const dlBeforeImport = vmEnv.createdDownloads[vmEnv.createdDownloads.length - 1];
  const exported0of8 = JSON.parse(vmEnv.blobStore.get(dlBeforeImport.href));
  assert.deepEqual(exported0of8.categories.parentheses, { opportunities: 8, typos: 0 });

  // Now import a 4/8 baseline and run Sprint #3, #4, #5 (3 drill lines) + Sprint #6 (Separate Check Line)
  const baseline4of8 = JSON.stringify({
    schemaVersion: 1,
    categories: {
      parentheses: { opportunities: 8, typos: 4 },
      braces: { opportunities: 0, typos: 0 },
      brackets: { opportunities: 0, typos: 0 },
      arrows_ops: { opportunities: 0, typos: 0 },
      colons_semicolons: { opportunities: 0, typos: 0 },
      quotes: { opportunities: 0, typos: 0 },
    },
  });
  const fileInput = vmEnv.getEl('patternFileInput');
  fileInput.files = [{ text: async () => baseline4of8 }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  const pack = generateSyntaxDrillPack('parentheses', { language: 'typescript', depth: 'standard', checkIndex: 0 });
  vmEnv.getEl('startPatternDrillBtn').click();
  const steps = [...pack.drillLines, pack.verificationLine];
  for (let step = 0; step < 4; step++) {
    const line = steps[step];
    for (let i = 0; i < line.length; i++) {
      nowMs += 105;
      vmEnv.win.dispatchEvent('keydown', { key: line[i], preventDefault() {} });
    }
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    // Across ALL Replay views (#3, #4, #5, #6), Column #1 MUST stay pinned to Replay #2 (NEVER "Not run yet"!)
    assert.notEqual(vmEnv.getEl('proofSameLineVal').textContent, 'Not run yet', `Replay #${step + 3} must NEVER revert Column #1 to Not run yet`);
    assert.ok(vmEnv.getEl('proofSameLineVal').textContent.includes('Total Typos: 1 → 0'));
    assert.equal(vmEnv.getEl('proofSameLineCat').textContent, 'Parens: 0/4 → 0/4');
    assert.ok(vmEnv.getEl('proofSameLineMeta').textContent.includes('Pinned from Replay #2'));
    assert.equal(vmEnv.getEl('proofViewRetryBtn').hidden, false, `Replay #${step + 3} must expose View Retry button`);
    assert.ok(vmEnv.getEl('proofViewRetryBtn').textContent.includes('View Retry (#2)'));

    if (step < 3) vmEnv.getEl('replayStartPatternDrillBtn').click();
  }

  // Clicking View Retry (#2) from Replay #6 jumps directly to Replay #2 in RAM History
  assert.equal(vmEnv.getEl('attemptDeltaPanel').hidden, true, 'Replay #6 itself has no same-line attemptDeltaPanel');
  vmEnv.getEl('proofViewRetryBtn').click();
  assert.equal(vmEnv.getEl('attemptDeltaPanel').hidden, false, 'Jumping via View Retry must restore Replay #2 attemptDeltaPanel');
  assert.equal(vmEnv.getEl('proofViewRetryBtn').hidden, true, 'View Retry hides once viewing Replay #2');
  assert.ok(vmEnv.getEl('proofSameLineMeta').textContent.includes('Replay #2'));

  // Clear Session Data wipes pinned retry cleanly
  await vmEnv.getEl('clearSessionBtn').click();
  await vmEnv.flushMicrotasks();
  assert.equal(vmEnv.getEl('proofViewRetryBtn').hidden, true);
  assert.equal(vmEnv.getEl('proofSameLineCat').hidden, true);
});

test('v1.5 P1-2: 5 consecutive fresh sessions count 4 unique independent checks and tag Run #5 as Review run (already seen); legacy files without promptIdx never claim independent checks', async () => {
  const baseV1 = {
    schemaVersion: 1,
    categories: {
      parentheses: { opportunities: 8, typos: 4 },
      braces: { opportunities: 0, typos: 0 },
      brackets: { opportunities: 0, typos: 0 },
      arrows_ops: { opportunities: 0, typos: 0 },
      colons_semicolons: { opportunities: 0, typos: 0 },
      quotes: { opportunities: 0, typos: 0 },
    },
  };

  let carriedJson = JSON.stringify(baseV1);
  const checkLinesSeen = [];

  for (let runIdx = 0; runIdx < 5; runIdx++) {
    let nowMs = 350000 + runIdx * 10000;
    const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
    await vmEnv.flushMicrotasks();

    const fileInput = vmEnv.getEl('patternFileInput');
    fileInput.files = [{ text: async () => carriedJson }];
    fileInput.dispatchEvent('change');
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    // Before Run #5 starts, Patterns dialog preview must already warn it is a Review check line
    if (runIdx === 4) {
      assert.ok(
        vmEnv.getEl('dialogDrillPreview').innerHTML.includes('Review Check Line #5 (already seen)'),
        `Expected Review preview label before Run #5, got: ${vmEnv.getEl('dialogDrillPreview').innerHTML}`
      );
    }

    const expectedPack = generateSyntaxDrillPack('parentheses', {
      language: 'typescript',
      depth: 'standard',
      checkIndex: runIdx,
    });
    assert.equal(expectedPack.promptIdx, runIdx % 4);
    checkLinesSeen.push(expectedPack.verificationLine);

    vmEnv.getEl('startPatternDrillBtn').click();
    const steps = [...expectedPack.drillLines, expectedPack.verificationLine];
    for (let step = 0; step < 4; step++) {
      const line = steps[step];
      let madeParenTypo = false;
      for (let i = 0; i < line.length; i++) {
        nowMs += 105;
        const ch = line[i];
        const isParen = ch === '(' || ch === ')';
        const key = step === 3 && isParen && !madeParenTypo ? ((madeParenTypo = true), 'Z') : ch;
        vmEnv.win.dispatchEvent('keydown', { key, preventDefault() {} });
      }
      await vmEnv.flushMicrotasks();
      await vmEnv.flushMicrotasks();
      if (step < 3) vmEnv.getEl('replayStartPatternDrillBtn').click();
    }

    // Export for next fresh session
    vmEnv.getEl('replayExportPatternBtn').click();
    const dl = vmEnv.createdDownloads[vmEnv.createdDownloads.length - 1];
    carriedJson = vmEnv.blobStore.get(dl.href);
    const parsedOut = JSON.parse(carriedJson);
    const runs = parsedOut.progression.checkRuns.parentheses;
    const summary = summarizeCheckProgression(runs);

    if (runIdx < 4) {
      assert.equal(runs[runIdx].isReview, 0, `Run ${runIdx + 1} must NOT be marked review`);
      assert.equal(runs[runIdx].promptIdx, runIdx);
      assert.equal(summary.independentImprovedCount, runIdx + 1);
      if (runIdx >= 1) {
        assert.ok(
          vmEnv.getEl('proofCheckLineMeta').textContent.includes(`${runIdx + 1} independent check lines improved`),
          `Run ${runIdx + 1} meta mismatch: ${vmEnv.getEl('proofCheckLineMeta').textContent}`
        );
      }
    } else {
      // Run #5 cycled back to prompt #1!
      assert.equal(checkLinesSeen[4], checkLinesSeen[0], 'Run #5 cycles back to prompt #1');
      assert.equal(runs[4].promptIdx, 0);
      assert.equal(runs[4].isReview, 1, 'Run #5 MUST be tagged isReview: 1');
      assert.equal(summary.independentImprovedCount, 4, 'Run #5 MUST keep independentImprovedCount === 4 (NEVER 5)');
      const meta5 = vmEnv.getEl('proofCheckLineMeta').textContent;
      assert.ok(meta5.includes('Review run (already seen)'), `Run #5 meta must tag Review run (already seen), got: ${meta5}`);
      assert.ok(meta5.includes('4 independent check lines improved'), `Run #5 must report 4 independent check lines, got: ${meta5}`);
      assert.equal(meta5.includes('5 independent'), false, `Run #5 must NEVER claim 5 independent check lines, got: ${meta5}`);
      assert.ok(vmEnv.getEl('weaknessVerdictBox').innerHTML.includes('Review run (already seen)'));
      assert.ok(vmEnv.getEl('proofMultiSessionVal').textContent.includes('4 different lines · 4 improved'));
    }
  }

  // Legacy v1.4 import without promptIdx metadata displays run count & rate ONLY (never claims distinct independent checks)
  const legacyV14Json = JSON.stringify({
    schemaVersion: 1,
    categories: baseV1.categories,
    progression: {
      checkRuns: {
        parentheses: [
          { typos: 2, opportunities: 8, errorRatePct: 25.0 },
          { typos: 1, opportunities: 8, errorRatePct: 12.5 },
        ],
      },
      nextCheckIndex: { 'parentheses:typescript:standard': 2 },
    },
  });
  const validatedLegacy = validatePatternProfileJson(legacyV14Json);
  assert.equal(validatedLegacy.ok, true, 'v1.5 must seamlessly read legacy v1.4 Pattern JSON');
  assert.equal(
    Object.prototype.hasOwnProperty.call(validatedLegacy.progression.checkRuns.parentheses[0], 'errorRatePct'),
    false,
    'Legacy errorRatePct float must be stripped on load'
  );
  const legacySummary = summarizeCheckProgression(validatedLegacy.progression.checkRuns.parentheses);
  assert.equal(legacySummary.hasLegacyRunsWithoutPromptMeta, true);
  assert.equal(legacySummary.canClaimIndependentChecks, false);

  let nowLeg = 420000;
  const legacyVm = createStudioVm({ perfNowFn: () => nowLeg });
  await legacyVm.flushMicrotasks();
  const legInput = legacyVm.getEl('patternFileInput');
  legInput.files = [{ text: async () => legacyV14Json }];
  legInput.dispatchEvent('change');
  await legacyVm.flushMicrotasks();
  await legacyVm.flushMicrotasks();

  const legPack = generateSyntaxDrillPack('parentheses', { language: 'typescript', depth: 'standard', checkIndex: 2 });
  legacyVm.getEl('startPatternDrillBtn').click();
  for (let step = 0; step < 4; step++) {
    const line = step < 3 ? legPack.drillLines[step] : legPack.verificationLine;
    for (let i = 0; i < line.length; i++) {
      nowLeg += 105;
      legacyVm.win.dispatchEvent('keydown', { key: line[i], preventDefault() {} });
    }
    await legacyVm.flushMicrotasks();
    await legacyVm.flushMicrotasks();
    if (step < 3) legacyVm.getEl('replayStartPatternDrillBtn').click();
  }
  const legMeta = legacyVm.getEl('proofCheckLineMeta').textContent;
  assert.equal(legMeta.includes('independent check'), false, `Legacy import without promptIdx must NOT claim independent checks, got: ${legMeta}`);
  assert.ok(legMeta.includes('3 check runs logged'), `Legacy import must show run count & rate, got: ${legMeta}`);
  assert.ok(legacyVm.getEl('proofMultiSessionMeta').textContent.includes('run count & rate only'));
});

test('v1.5 P2-3: git diff hunk parser preserves +++count; increment operator as ++count; and handles multi-file headers cleanly', () => {
  // Exact R6 repro hunk
  const incHunk = '@@ -0,0 +1,2 @@\n+++count;\n+return count;';
  const parsed = parsePastedCodeOrDiff(incHunk);
  assert.equal(parsed.isGitDiff, true);
  assert.equal(parsed.lines.length, 2, 'Zero lines should be dropped in +++count; hunk');
  assert.equal(parsed.lines[0].text, '++count;');
  assert.equal(parsed.lines[0].lineNumber, 1);
  assert.equal(parsed.lines[0].sourceType, 'added');
  assert.equal(parsed.lines[1].text, 'return count;');
  assert.equal(parsed.lines[1].lineNumber, 2);
  assert.equal(parsed.lines[1].sourceType, 'added');

  // Full unified diff with ---/+++ file headers AND +++count; / --- sql comment inside hunks across 2 files
  const multiFileDiff = [
    'diff --git a/counter.ts b/counter.ts',
    'index 1111111..2222222 100644',
    '--- a/counter.ts',
    '+++ b/counter.ts',
    '@@ -0,0 +1,2 @@',
    '+++count;',
    '+return count;',
    '--- a/query.sql',
    '+++ b/query.sql',
    '@@ -1,1 +1,2 @@',
    '--- old comment',
    '+++ total;',
    '+SELECT count FROM runs;',
  ].join('\n');
  const multiParsed = parsePastedCodeOrDiff(multiFileDiff);
  assert.equal(multiParsed.isGitDiff, true);
  assert.deepEqual(
    multiParsed.lines.map((l) => l.text),
    ['++count;', 'return count;', '++ total;', 'SELECT count FROM runs;']
  );
  assert.equal(multiParsed.strippedDeletedCount, 1);
});

test('v1.5 P2-4: Exported Pattern JSON is recursively strict integer-only (0 floats, 0 errorRatePct), Export Schema v1 (Counts Only) omits progression, and Consent tile states Esc requests camera stop', async () => {
  function assertStrictIntegersOnly(node, keyPath = 'root') {
    if (typeof node === 'number') {
      assert.equal(Number.isInteger(node), true, `Non-integer number ${node} at ${keyPath}`);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => assertStrictIntegersOnly(item, `${keyPath}[${idx}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        assert.notEqual(k, 'errorRatePct', `Floating-point key errorRatePct must NEVER be exported (${keyPath}.${k})`);
        assertStrictIntegersOnly(v, `${keyPath}.${k}`);
      }
    }
  }

  // Build progression with normal, review, AND post-withheld runs
  const profile = createEmptyPatternProfile();
  profile.categories.parentheses = { opportunities: 8, typos: 4 };
  const prog = createEmptyProgression();
  prog.checkRuns.parentheses = [
    { langIdx: 0, depthIdx: 0, catIdx: 0, promptIdx: 0, missed: 1, opportunities: 8, baselineMissed: 4, baselineOpportunities: 8, isReview: 0, postWithheldRetry: 0 },
    { langIdx: 0, depthIdx: 0, catIdx: 0, promptIdx: 0, missed: 1, opportunities: 8, baselineMissed: 4, baselineOpportunities: 8, isReview: 1, postWithheldRetry: 1 },
  ];
  prog.nextCheckIndex['parentheses:typescript:standard'] = 5;

  const fullPayload = buildPatternExportPayload(profile, prog);
  const fullJson = JSON.stringify(fullPayload);
  const fullParsed = JSON.parse(fullJson);
  assertStrictIntegersOnly(fullParsed);
  assert.equal(fullJson.includes('errorRatePct'), false);
  assert.equal(fullJson.includes('12.5'), false);
  assert.equal(validatePatternProfileJson(fullJson).ok, true);

  // Strict validator rejects non-integer fields in v1.5 progression metadata
  assert.equal(
    validatePatternProfileJson(
      JSON.stringify({
        ...fullParsed,
        progression: {
          ...fullParsed.progression,
          checkRuns: {
            parentheses: [{ ...fullParsed.progression.checkRuns.parentheses[0], missed: 1.5 }],
          },
        },
      })
    ).ok,
    false,
    'Validator must reject float missed count'
  );
  assert.equal(
    validatePatternProfileJson(
      JSON.stringify({
        ...fullParsed,
        progression: {
          ...fullParsed.progression,
          checkRuns: {
            parentheses: [{ ...fullParsed.progression.checkRuns.parentheses[0], errorRatePct: 12.5 }],
          },
        },
      })
    ).ok,
    false,
    'Validator must reject errorRatePct on v1.5 full-meta runs'
  );

  // Export Schema v1 (Counts Only) via both API and UI button omits progression completely for strict v1.3 validators
  const v1OnlyPayload = buildPatternExportPayload(profile, prog, { countsOnly: true });
  assert.deepEqual(Object.keys(v1OnlyPayload).sort(), ['categories', 'schemaVersion']);
  assertStrictIntegersOnly(v1OnlyPayload);
  assert.equal(validatePatternProfileJson(JSON.stringify(v1OnlyPayload)).ok, true);

  const vmEnv = createStudioVm();
  await vmEnv.flushMicrotasks();
  const fileInput = vmEnv.getEl('patternFileInput');
  fileInput.files = [{ text: async () => fullJson }];
  fileInput.dispatchEvent('change');
  await vmEnv.flushMicrotasks();
  await vmEnv.flushMicrotasks();

  // Default export includes strict integer-only progression
  vmEnv.getEl('exportPatternJsonBtn').click();
  const fullDl = vmEnv.createdDownloads[vmEnv.createdDownloads.length - 1];
  assert.equal(fullDl.download, 'keycadence-syntax-patterns.json');
  const fullExported = JSON.parse(vmEnv.blobStore.get(fullDl.href));
  assertStrictIntegersOnly(fullExported);
  assert.ok(fullExported.progression && fullExported.progression.checkRuns.parentheses.length === 2);

  // Secondary Schema v1 (Counts Only) export omits progression completely
  vmEnv.getEl('exportPatternV1Btn').click();
  const v1Dl = vmEnv.createdDownloads[vmEnv.createdDownloads.length - 1];
  assert.equal(v1Dl.download, 'keycadence-syntax-patterns-v1.json');
  const v1Exported = JSON.parse(vmEnv.blobStore.get(v1Dl.href));
  assert.deepEqual(Object.keys(v1Exported).sort(), ['categories', 'schemaVersion']);
  assertStrictIntegersOnly(v1Exported);

  // Consent modal 4th tile copy check (zero hardware release overclaim)
  const indexHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('Esc requests camera stop · Clear wipes RAM.'), 'Consent 4th tile must accurately state Esc requests camera stop · Clear wipes RAM.');
  assert.equal(indexHtml.includes('Hardware release anytime'), false, 'Consent 4th tile must not overclaim Hardware release anytime');
  assert.equal(indexHtml.includes('Esc stops'), false, 'index.html must use Esc requests camera stop everywhere');
  assert.ok(indexHtml.includes('no personal identifiers'), 'Pattern scope must clarify no personal identifiers');
});

test('v1.6 P1-1: Withheld prompt keys persist across sessions (both insertText & insertReplacementText), tag retry as Repeat after withheld (0 independent improved), increment to 1 on next unseen prompt, keep Counts Only v1.3-clean, and emit strict integers only', async () => {
  function assertStrictIntegersOnly(node, keyPath = 'root') {
    if (typeof node === 'number') {
      assert.equal(Number.isInteger(node), true, `Non-integer number ${node} at ${keyPath}`);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => assertStrictIntegersOnly(item, `${keyPath}[${idx}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        assert.notEqual(k, 'errorRatePct', `Floating-point key errorRatePct must NEVER be exported (${keyPath}.${k})`);
        assertStrictIntegersOnly(v, `${keyPath}.${k}`);
      }
    }
  }

  const base4of8 = JSON.stringify({
    schemaVersion: 1,
    categories: {
      parentheses: { opportunities: 8, typos: 4 },
      braces: { opportunities: 0, typos: 0 },
      brackets: { opportunities: 0, typos: 0 },
      arrows_ops: { opportunities: 0, typos: 0 },
      colons_semicolons: { opportunities: 0, typos: 0 },
      quotes: { opportunities: 0, typos: 0 },
    },
  });

  // Validate withheldPromptKeys rejection on malformed inputs
  assert.equal(
    validatePatternProfileJson(
      JSON.stringify({
        ...JSON.parse(base4of8),
        progression: { checkRuns: {}, nextCheckIndex: {}, withheldPromptKeys: [[0, 0, 0, 99]] },
      })
    ).ok,
    false,
    'Validator must reject out-of-bounds withheldPromptKeys'
  );
  assert.equal(
    validatePatternProfileJson(
      JSON.stringify({
        ...JSON.parse(base4of8),
        progression: { checkRuns: {}, nextCheckIndex: {}, withheldPromptKeys: [[0, 0, 0, 0.5]] },
      })
    ).ok,
    false,
    'Validator must reject non-integer withheldPromptKeys'
  );

  for (const inputType of ['insertText', 'insertReplacementText']) {
    // VM 1: Import 4/8 -> run 3 drill lines -> multi-char burst on Check Line #1 -> IMMEDIATELY export standard + Counts Only JSON
    let now1 = 500000;
    const vm1 = createStudioVm({ perfNowFn: () => now1 });
    await vm1.flushMicrotasks();

    const fi1 = vm1.getEl('patternFileInput');
    fi1.files = [{ text: async () => base4of8 }];
    fi1.dispatchEvent('change');
    await vm1.flushMicrotasks();
    await vm1.flushMicrotasks();

    const pack0 = generateSyntaxDrillPack('parentheses', { language: 'typescript', depth: 'standard', checkIndex: 0 });
    vm1.getEl('startPatternDrillBtn').click();
    for (let step = 0; step < 3; step++) {
      const line = pack0.drillLines[step];
      for (let i = 0; i < line.length; i++) {
        now1 += 105;
        vm1.win.dispatchEvent('keydown', { key: line[i], preventDefault() {} });
      }
      await vm1.flushMicrotasks();
      await vm1.flushMicrotasks();
      vm1.getEl('replayStartPatternDrillBtn').click();
    }

    // Trigger multi_char_withheld on Check Line #1 (9-char bursts)
    const bridge1 = vm1.getEl('mobileInputBridge');
    for (let offset = 0; offset < pack0.verificationLine.length; offset += 9) {
      bridge1.dispatchEvent('beforeinput', {
        inputType,
        data: pack0.verificationLine.slice(offset, offset + 9),
        preventDefault() {},
      });
    }
    await vm1.flushMicrotasks();
    await vm1.flushMicrotasks();
    assert.ok(vm1.getEl('weaknessVerdictBox').innerHTML.includes('Check withheld'));

    // Standard export MUST include progression.withheldPromptKeys: [[0,0,0,0]] even with empty checkRuns
    vm1.getEl('replayExportPatternBtn').click();
    const stdDl1 = vm1.createdDownloads[vm1.createdDownloads.length - 1];
    const stdJson1 = vm1.blobStore.get(stdDl1.href);
    const stdObj1 = JSON.parse(stdJson1);
    assertStrictIntegersOnly(stdObj1);
    assert.deepEqual(stdObj1.categories.parentheses, { opportunities: 8, typos: 4 });
    assert.deepEqual(stdObj1.progression.checkRuns, {});
    assert.deepEqual(stdObj1.progression.nextCheckIndex, {});
    assert.deepEqual(stdObj1.progression.withheldPromptKeys, [[0, 0, 0, 0]]);
    assert.equal(validatePatternProfileJson(stdJson1).ok, true);

    // Counts Only export MUST omit progression & withheldPromptKeys completely (strict v1.3 compatibility!)
    vm1.getEl('replayExportPatternV1Btn').click();
    const v1Dl1 = vm1.createdDownloads[vm1.createdDownloads.length - 1];
    const v1Obj1 = JSON.parse(vm1.blobStore.get(v1Dl1.href));
    assert.deepEqual(Object.keys(v1Obj1).sort(), ['categories', 'schemaVersion']);
    assertStrictIntegersOnly(v1Obj1);

    // VM 2 (Fresh VM): Import stdJson1 -> run prompt #0 cleanly with single keystrokes (1/8)
    let now2 = 520000;
    const vm2 = createStudioVm({ perfNowFn: () => now2 });
    await vm2.flushMicrotasks();
    const fi2 = vm2.getEl('patternFileInput');
    fi2.files = [{ text: async () => stdJson1 }];
    fi2.dispatchEvent('change');
    await vm2.flushMicrotasks();
    await vm2.flushMicrotasks();

    vm2.getEl('startPatternDrillBtn').click();
    const steps2 = [...pack0.drillLines, pack0.verificationLine];
    for (let step = 0; step < 4; step++) {
      const line = steps2[step];
      let madeTypo = false;
      for (let i = 0; i < line.length; i++) {
        now2 += 110;
        const ch = line[i];
        const isParen = ch === '(' || ch === ')';
        const key = step === 3 && isParen && !madeTypo ? ((madeTypo = true), 'Z') : ch;
        vm2.win.dispatchEvent('keydown', { key, preventDefault() {} });
      }
      await vm2.flushMicrotasks();
      await vm2.flushMicrotasks();
      if (step < 3) vm2.getEl('replayStartPatternDrillBtn').click();
    }

    // MUST tag Repeat after withheld — not first-sight, postWithheldRetry: 1, independentImprovedCount === 0!
    assert.ok(
      vm2.getEl('weaknessVerdictBox').innerHTML.includes('Repeat after withheld — not first-sight'),
      `${inputType}: VM2 verdict must tag Repeat after withheld, got: ${vm2.getEl('weaknessVerdictBox').innerHTML}`
    );
    assert.ok(
      vm2.getEl('proofCheckLineMeta').textContent.includes('Repeat after withheld — not first-sight'),
      `${inputType}: VM2 Col2 must tag Repeat after withheld, got: ${vm2.getEl('proofCheckLineMeta').textContent}`
    );
    assert.ok(
      vm2.getEl('proofCheckLineMeta').textContent.includes('0 independent check lines improved'),
      `${inputType}: VM2 Col2 must show 0 independent improved, got: ${vm2.getEl('proofCheckLineMeta').textContent}`
    );
    assert.ok(
      vm2.getEl('proofMultiSessionVal').textContent.includes('1 check run (1 different line · 0 improved)'),
      `${inputType}: VM2 Col3 mismatch: ${vm2.getEl('proofMultiSessionVal').textContent}`
    );

    vm2.getEl('replayExportPatternBtn').click();
    const stdDl2 = vm2.createdDownloads[vm2.createdDownloads.length - 1];
    const stdJson2 = vm2.blobStore.get(stdDl2.href);
    const stdObj2 = JSON.parse(stdJson2);
    assertStrictIntegersOnly(stdObj2);
    assert.equal(stdObj2.progression.checkRuns.parentheses.length, 1);
    assert.equal(stdObj2.progression.checkRuns.parentheses[0].postWithheldRetry, 1);
    assert.equal(summarizeCheckProgression(stdObj2.progression.checkRuns.parentheses).independentImprovedCount, 0);
    assert.equal(summarizeCheckProgression(stdObj2.progression.checkRuns.parentheses).uniquePromptCount, 1);

    // VM 3 (Fresh VM): Import stdJson2 -> run NEXT unseen prompt #1 cleanly with single keystrokes (0/10)
    let now3 = 540000;
    const vm3 = createStudioVm({ perfNowFn: () => now3 });
    await vm3.flushMicrotasks();
    const fi3 = vm3.getEl('patternFileInput');
    fi3.files = [{ text: async () => stdJson2 }];
    fi3.dispatchEvent('change');
    await vm3.flushMicrotasks();
    await vm3.flushMicrotasks();

    const pack1 = generateSyntaxDrillPack('parentheses', { language: 'typescript', depth: 'standard', checkIndex: 1 });
    assert.equal(pack1.verificationOpportunities, 10, 'Second TS Standard parentheses check prompt has 10 opportunities');
    vm3.getEl('startPatternDrillBtn').click();
    const steps3 = [...pack1.drillLines, pack1.verificationLine];
    for (let step = 0; step < 4; step++) {
      const line = steps3[step];
      for (let i = 0; i < line.length; i++) {
        now3 += 110;
        vm3.win.dispatchEvent('keydown', { key: line[i], preventDefault() {} });
      }
      await vm3.flushMicrotasks();
      await vm3.flushMicrotasks();
      if (step < 3) vm3.getEl('replayStartPatternDrillBtn').click();
    }

    vm3.getEl('replayExportPatternBtn').click();
    const stdDl3 = vm3.createdDownloads[vm3.createdDownloads.length - 1];
    const stdJson3 = vm3.blobStore.get(stdDl3.href);
    const stdObj3 = JSON.parse(stdJson3);
    assertStrictIntegersOnly(stdObj3);
    const sum3 = summarizeCheckProgression(stdObj3.progression.checkRuns.parentheses);
    assert.equal(sum3.uniquePromptCount, 2, `${inputType}: VM3 uniquePromptCount must be 2`);
    assert.equal(sum3.independentImprovedCount, 1, `${inputType}: VM3 independentImprovedCount must be 1 (NEVER 2)`);
    assert.equal(stdObj3.progression.checkRuns.parentheses[1].postWithheldRetry, 0);
    assert.equal(vm3.getEl('proofCheckLineMeta').textContent.includes('2 independent'), false);
    assert.equal(vm3.getEl('proofCheckLineMeta').textContent.includes('Single check line only'), false);
    assert.equal(
      vm3.getEl('proofCheckLineMeta').textContent,
      '2 different lines run (1 improved vs baseline)'
    );
    assert.ok(
      vm3.getEl('proofMultiSessionVal').textContent.includes('2 check runs (2 different lines · 1 improved)'),
      `${inputType}: VM3 Col3 mismatch: ${vm3.getEl('proofMultiSessionVal').textContent}`
    );
  }
});

test('v1.6 P1-2: Separate uniquePromptCount vs independentImprovedCount across 3 fresh VMs (5/8 -> 4/10 -> 1/8 vs 4/8 baseline) without ever showing Single check line only at >=2 distinct lines', async () => {
  let carriedJson = JSON.stringify({
    schemaVersion: 1,
    categories: {
      parentheses: { opportunities: 8, typos: 4 },
      braces: { opportunities: 0, typos: 0 },
      brackets: { opportunities: 0, typos: 0 },
      arrows_ops: { opportunities: 0, typos: 0 },
      colons_semicolons: { opportunities: 0, typos: 0 },
      quotes: { opportunities: 0, typos: 0 },
    },
  });

  // Target typos across 3 fresh VMs against 4/8 (50.0%) baseline:
  // Run 1: prompt #0 (8 opps) -> 5/8 (62.5%, Worse): unique=1, improved=0
  // Run 2: prompt #1 (10 opps) -> 4/10 (40.0%, Improved): unique=2, improved=1
  // Run 3: prompt #2 (8 opps) -> 1/8 (12.5%, Improved): unique=3, improved=2
  const plan = [
    { targetTypos: 5, expectedOpps: 8, expectedUnique: 1, expectedImproved: 0 },
    { targetTypos: 4, expectedOpps: 10, expectedUnique: 2, expectedImproved: 1 },
    { targetTypos: 1, expectedOpps: 8, expectedUnique: 3, expectedImproved: 2 },
  ];

  for (let runIdx = 0; runIdx < plan.length; runIdx++) {
    const spec = plan[runIdx];
    let nowMs = 600000 + runIdx * 15000;
    const vmEnv = createStudioVm({ perfNowFn: () => nowMs });
    await vmEnv.flushMicrotasks();

    const fi = vmEnv.getEl('patternFileInput');
    fi.files = [{ text: async () => carriedJson }];
    fi.dispatchEvent('change');
    await vmEnv.flushMicrotasks();
    await vmEnv.flushMicrotasks();

    const pack = generateSyntaxDrillPack('parentheses', {
      language: 'typescript',
      depth: 'standard',
      checkIndex: runIdx,
    });
    assert.equal(pack.verificationOpportunities, spec.expectedOpps);

    vmEnv.getEl('startPatternDrillBtn').click();
    const steps = [...pack.drillLines, pack.verificationLine];
    for (let step = 0; step < 4; step++) {
      const line = steps[step];
      let parenHits = 0;
      for (let i = 0; i < line.length; i++) {
        nowMs += 110;
        const ch = line[i];
        const isParen = ch === '(' || ch === ')';
        const key = step === 3 && isParen && parenHits++ < spec.targetTypos ? 'Z' : ch;
        vmEnv.win.dispatchEvent('keydown', { key, preventDefault() {} });
      }
      await vmEnv.flushMicrotasks();
      await vmEnv.flushMicrotasks();
      if (step < 3) vmEnv.getEl('replayStartPatternDrillBtn').click();
    }

    vmEnv.getEl('replayExportPatternBtn').click();
    const dl = vmEnv.createdDownloads[vmEnv.createdDownloads.length - 1];
    carriedJson = vmEnv.blobStore.get(dl.href);
    const parsed = JSON.parse(carriedJson);
    const summary = summarizeCheckProgression(parsed.progression.checkRuns.parentheses);

    assert.equal(summary.uniquePromptCount, spec.expectedUnique);
    assert.equal(summary.independentImprovedCount, spec.expectedImproved);

    const col2Meta = vmEnv.getEl('proofCheckLineMeta').textContent;
    const col3Val = vmEnv.getEl('proofMultiSessionVal').textContent;

    if (runIdx === 0) {
      assert.ok(col2Meta.includes('Single check line only'), `Run 1 Col2 should mention Single check line only: ${col2Meta}`);
      assert.ok(col3Val.includes('1 check run (1 different line · 0 improved)'), `Run 1 Col3 mismatch: ${col3Val}`);
      assert.equal(col3Val.includes('unique'), false, `Col3 must never show independentImprovedCount as unique: ${col3Val}`);
    } else if (runIdx === 1) {
      assert.equal(col2Meta.includes('Single check line only'), false, `Run 2 Col2 must NEVER say Single check line only: ${col2Meta}`);
      assert.equal(col2Meta, '2 different lines run (1 improved vs baseline)');
      assert.ok(col3Val.includes('2 check runs (2 different lines · 1 improved)'), `Run 2 Col3 mismatch: ${col3Val}`);
      assert.equal(col3Val.includes('unique'), false);
    } else {
      assert.equal(col2Meta.includes('Single check line only'), false, `Run 3 Col2 must NEVER say Single check line only: ${col2Meta}`);
      assert.equal(col2Meta, '2 independent check lines improved vs baseline');
      assert.ok(col3Val.includes('3 check runs (3 different lines · 2 improved)'), `Run 3 Col3 mismatch: ${col3Val}`);
      assert.equal(col3Val.includes('unique'), false);
    }
  }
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
