/* ==========================================================================
   KeyCadence — Curated Prose & Real-World Developer Code Passage Library
   10 calm editorial prose essays + 10 TypeScript / Python / Rust / SQL snippets
   Pure local library · zero external fetches · standard ASCII keyboard chars
   ========================================================================== */

(function initKeyCadencePassages(globalScope) {
  'use strict';

  const PROSE_PASSAGES = Object.freeze([
    {
      id: 'prose-01',
      title: 'Quiet Rhythm',
      lang: 'Prose',
      text:
        'Steady typing depends less on raw speed than on noticing the quiet pause around a missed key, easing your shoulders, and letting the next line fall back into rhythm without forcing the pace.',
    },
    {
      id: 'prose-02',
      title: 'Paper & Grain',
      lang: 'Prose',
      text:
        'A fine sheet of cotton paper slows the hand just enough to keep each stroke legible. Digital craft works best when the screen borrows that same quiet restraint instead of competing for attention.',
    },
    {
      id: 'prose-03',
      title: 'Acoustic Space',
      lang: 'Prose',
      text:
        'Musicians listen to the silence between notes as closely as the tone itself. When hands rush through a complex passage, an unhurried exhale restores spacing before small slips multiply into haste.',
    },
    {
      id: 'prose-04',
      title: 'Watchmaker Bench',
      lang: 'Prose',
      text:
        'Precision tools never shout from the bench. Their balance comes from clean tolerances, honest feedback, and the patience to inspect a single motion until it feels effortless under the fingertips.',
    },
    {
      id: 'prose-05',
      title: 'Optical Margin',
      lang: 'Prose',
      text:
        'Generous margins are not wasted space; they give the eye a calm frame of reference. When clutter recedes to the edges, small shifts in cadence and posture become unmistakable without a single alarm.',
    },
    {
      id: 'prose-06',
      title: 'Warm Desk Light',
      lang: 'Prose',
      text:
        'Morning light across a wooden desk reveals how little noise good work actually requires. One clear prompt, a steady breath at the turn of each sentence, and room enough to recover when focus drifts.',
    },
    {
      id: 'prose-07',
      title: 'The Second Pass',
      lang: 'Prose',
      text:
        'First drafts often tighten around the hardest phrase, where thought outruns the fingers by half a beat. Returning to that exact line with steady breathing turns a rough corner into muscle memory.',
    },
    {
      id: 'prose-08',
      title: 'Measured Cadence',
      lang: 'Prose',
      text:
        'Speed earned through tension collapses the moment an unfamiliar symbol appears. Cadence built on loose wrists and smooth breathing holds steady across long paragraphs, dense punctuation, and late hours.',
    },
    {
      id: 'prose-09',
      title: 'Typography & Sightline',
      lang: 'Prose',
      text:
        'Good monospace type aligns every glyph on a dependable grid so the eye tracks forward instead of hunting sideways. Keeping text near eye level eases the neck and lets peripheral rhythm stay clear.',
    },
    {
      id: 'prose-10',
      title: 'Unfinished Drafts',
      lang: 'Prose',
      text:
        'Every craftsman keeps a notebook of small corrections rather than chasing flawless first takes. Noticing when your breath flattens before a mistake is already halfway to typing cleanly through it.',
    },
  ]);

  const CODE_PASSAGES = Object.freeze([
    {
      id: 'code-01',
      title: 'Frame Coalescer',
      lang: 'TypeScript',
      text: [
        'function coalesceFrames<T>(batch: ReadonlyArray<Frame<T>>): Window {',
        '  const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);',
        '  return reduceCadence(stable, { holdThresholdMs: 6000 });',
        '}',
      ].join('\n'),
    },
    {
      id: 'code-02',
      title: 'Sliding Median Window',
      lang: 'TypeScript',
      text: [
        'export function slidingMedian(values: number[], size = 5): number[] {',
        '  return values.map((_, idx) => {',
        '    const slice = values.slice(Math.max(0, idx - size + 1), idx + 1).sort((a, b) => a - b);',
        '    return slice[Math.floor(slice.length / 2)];',
        '  });',
        '}',
      ].join('\n'),
    },
    {
      id: 'code-03',
      title: 'Merge Hold Spans',
      lang: 'TypeScript',
      text: [
        'function mergeSpans(spans: Span[], gapSec = 0.8): Span[] {',
        '  return spans.reduce<Span[]>((acc, cur) => {',
        '    const prev = acc[acc.length - 1];',
        '    if (prev && cur.start - prev.end <= gapSec) prev.end = Math.max(prev.end, cur.end);',
        '    else acc.push({ ...cur });',
        '    return acc;',
        '  }, []);',
        '}',
      ].join('\n'),
    },
    {
      id: 'code-04',
      title: 'Exponential Smoother',
      lang: 'Python',
      text: [
        'def smooth_trace(samples: list[float], alpha: float = 0.25) -> list[float]:',
        '    if not samples:',
        '        return []',
        '    out = [samples[0]]',
        '    for value in samples[1:]:',
        '        out.append(round(alpha * value + (1.0 - alpha) * out[-1], 4))',
        '    return out',
      ].join('\n'),
    },
    {
      id: 'code-05',
      title: 'Plateau Span Detector',
      lang: 'Python',
      text: [
        'def find_plateaus(points: list[tuple[float, float]], limit: float = 0.14) -> list[tuple[float, float]]:',
        '    spans, start = [], None',
        '    for t, amp in points:',
        '        if amp <= limit and start is None:',
        '            start = t',
        '        elif amp > limit and start is not None:',
        '            spans.append((start, t)); start = None',
        '    return spans',
      ].join('\n'),
    },
    {
      id: 'code-06',
      title: 'Session Bucket Rollup',
      lang: 'Python',
      text: [
        'def bucket_cadence(events: list[dict], width: float = 2.0) -> dict[int, int]:',
        '    counts: dict[int, int] = {}',
        '    for ev in events:',
        '        slot = int(ev["t"] // width)',
        '        counts[slot] = counts.get(slot, 0) + (0 if ev.get("wrong") else 1)',
        '    return counts',
      ].join('\n'),
    },
    {
      id: 'code-07',
      title: 'Bounded Window Fold',
      lang: 'Rust',
      text: [
        'fn clamp_delta(samples: &[f64], base: f64) -> Vec<f64> {',
        '    samples',
        '        .iter()',
        '        .map(|v| (v - base).clamp(-4.0, 18.0))',
        '        .collect()',
        '}',
      ].join('\n'),
    },
    {
      id: 'code-08',
      title: 'Interval Overlap Check',
      lang: 'Rust',
      text: [
        'pub fn within_hold(t_sec: f64, holds: &[(f64, f64)]) -> bool {',
        '    holds',
        '        .iter()',
        '        .any(|&(start, end)| t_sec >= start && t_sec <= end)',
        '}',
      ].join('\n'),
    },
    {
      id: 'code-09',
      title: 'Sprint Cadence Summary',
      lang: 'SQL',
      text: [
        'SELECT sprint_id, ROUND(AVG(wpm), 1) AS avg_wpm, SUM(is_typo) AS typos',
        'FROM cadence_ticks',
        'WHERE elapsed_sec BETWEEN 0 AND 45',
        'GROUP BY sprint_id',
        'ORDER BY avg_wpm DESC;',
      ].join('\n'),
    },
    {
      id: 'code-10',
      title: 'Hold Lead-Time Window',
      lang: 'SQL',
      text: [
        'WITH hold_hits AS (',
        '  SELECT h.sprint_id, MIN(t.sec - h.start_sec) AS lead_sec',
        '  FROM breath_holds h JOIN typos t ON t.sec BETWEEN h.start_sec AND h.end_sec',
        '  GROUP BY h.sprint_id',
        ')',
        'SELECT sprint_id, ROUND(lead_sec, 1) AS lead_sec FROM hold_hits;',
      ].join('\n'),
    },
  ]);

  function getPassageList(mode) {
    return mode === 'code' ? CODE_PASSAGES : PROSE_PASSAGES;
  }

  function getPassageByIndex(mode, index) {
    const list = getPassageList(mode);
    const safeIdx = ((index % list.length) + list.length) % list.length;
    return list[safeIdx];
  }

  function getNextPassageIndex(mode, currentIndex) {
    const list = getPassageList(mode);
    if (list.length <= 1) return 0;
    return (Math.max(0, currentIndex) + 1) % list.length;
  }

  const api = Object.freeze({
    prose: PROSE_PASSAGES,
    code: CODE_PASSAGES,
    getPassageList,
    getPassageByIndex,
    getNextPassageIndex,
  });

  if (globalScope && typeof globalScope === 'object') {
    globalScope.KEYCADENCE_PASSAGES = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);
