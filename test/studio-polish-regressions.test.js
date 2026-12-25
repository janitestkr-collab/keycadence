'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const passages = require('../public/passages.js');
const { extractRoughPhrase, computeAttemptDelta } = require('../public/app.js');

const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const SRC_DIR = path.join(REPO_ROOT, 'src');

function createStudioVm({ search = '' } = {}) {
  const storage = new Map();
  const elements = new Map();
  const windowListeners = new Map();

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
      focus() {},
      contains() { return false; },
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

  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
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
    performance: { now: () => 1000 },
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    fetch: async () => ({ ok: true, status: 200, async json() { return { ok: true, ownerToken: 'tok_ui' }; } }),
    KEYCADENCE_PASSAGES: passages,
    console,
  });

  const appSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'app.js'), 'utf8');
  vm.runInContext(appSrc, ctx);
  return { win, doc, getEl, storage, colorSchemeMeta, documentElement };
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

  // Attempt 1 vs Attempt 2 delta calculation
  const delta = computeAttemptDelta(
    { finalWpm: 62, finalAcc: 94.0, peakPulseDeltaBpm: 7.4, cameraUsed: true, holdZones: [{ start: 5, end: 12 }] },
    { finalWpm: 71, finalAcc: 98.5, peakPulseDeltaBpm: 2.1, cameraUsed: true, holdZones: [] }
  );
  assert.equal(delta.speed.delta, 9);
  assert.equal(delta.accuracy.delta, 4.5);
  assert.equal(delta.peakPulseDelta.delta, -5.3);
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
  const { buildReplayModel } = require('../public/app.js');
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
