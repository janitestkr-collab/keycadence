/* ==========================================================================
   KeyCadence — Bio-Adaptive Composure Typing Studio (Client Application)
   Warm Paper Studio (default) + Obsidian Studio (1-click toggle)
   Local SSE to src/server.js · Honest calibration · Explicit camera consent
   Zero raw video/text stored · Zero external CDN dependencies
   ========================================================================== */

(() => {
  'use strict';

  /* ========================================================================
     Pure Replay Series, Rough-Phrase & Attempt-Delta Helpers
     (Shared between browser UI and Node unit tests — ZERO fixture references)
     ======================================================================== */
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sampleSeriesAt(samples, t, valueKey, maxGapSec = null) {
    if (!Array.isArray(samples) || samples.length === 0) return null;
    const isNum = (pt) => pt && typeof pt[valueKey] === 'number' && Number.isFinite(pt[valueKey]);
    if (samples.length === 1) {
      if (!isNum(samples[0])) return null;
      return Math.abs(t - samples[0].t) <= 1e-6 ? samples[0][valueKey] : null;
    }
    if (t <= samples[0].t) {
      if (!isNum(samples[0])) return null;
      if (Math.abs(t - samples[0].t) <= 1e-6) return samples[0][valueKey];
      if (maxGapSec !== null) return null;
      return samples[0][valueKey];
    }
    const last = samples[samples.length - 1];
    if (t >= last.t) {
      if (!isNum(last)) return null;
      if (Math.abs(t - last.t) <= 1e-6) return last[valueKey];
      if (maxGapSec !== null) return null;
      return last[valueKey];
    }

    let lo = 0;
    let hi = samples.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].t <= t) lo = mid;
      else hi = mid;
    }
    const a = samples[lo];
    const b = samples[hi];
    if (Math.abs(t - a.t) < 1e-6) return isNum(a) ? a[valueKey] : null;
    if (Math.abs(t - b.t) < 1e-6) return isNum(b) ? b[valueKey] : null;
    if (!isNum(a) || !isNum(b)) return null;
    if (maxGapSec !== null && b.t - a.t > maxGapSec) return null;
    const span = Math.max(1e-6, b.t - a.t);
    const frac = Math.max(0, Math.min(1, (t - a.t) / span));
    return a[valueKey] + (b[valueKey] - a[valueKey]) * frac;
  }

  function formatSignedBpm(val) {
    return `${val >= 0 ? '+' : ''}${val.toFixed(1)}`;
  }

  function formatClockSec(sec) {
    const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
    const mins = Math.floor(safe / 60);
    const rem = safe - mins * 60;
    const whole = Math.floor(rem);
    const tenths = Math.floor((rem - whole) * 10);
    return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenths}`;
  }

  function normalizeTimedSeries(arr, valueKeys, outKey, preserveBreaks = false) {
    if (!Array.isArray(arr)) return [];
    const keys = Array.isArray(valueKeys) ? valueKeys : [valueKeys];
    const raw = [];
    for (const item of arr) {
      if (!item || typeof item.t !== 'number' || !Number.isFinite(item.t)) continue;
      let val = null;
      let sawNullBreak = item.gap === true || item.break === true;
      for (const k of keys) {
        if (typeof item[k] === 'number' && Number.isFinite(item[k])) {
          val = item[k];
          break;
        }
        if (item[k] === null) {
          sawNullBreak = true;
        }
      }
      if (val === null) {
        if (preserveBreaks && sawNullBreak) {
          raw.push({ t: Math.max(0, item.t), [outKey]: null, break: true });
        }
        continue;
      }
      raw.push({ t: Math.max(0, item.t), [outKey]: val });
    }
    raw.sort((a, b) => a.t - b.t);
    if (!preserveBreaks) return raw;

    const out = [];
    for (const pt of raw) {
      if (pt[outKey] === null) {
        if (out.length > 0 && out[out.length - 1][outKey] !== null) {
          out.push(pt);
        }
      } else {
        out.push(pt);
      }
    }
    return out;
  }

  function computeValidBreathCoverage(breathTrace, startSec = null, endSec = null) {
    if (!Array.isArray(breathTrace) || breathTrace.length === 0) {
      return { validCoverageSec: 0, validCount: 0 };
    }
    const hasBounds =
      typeof startSec === 'number' &&
      Number.isFinite(startSec) &&
      typeof endSec === 'number' &&
      Number.isFinite(endSec) &&
      endSec > startSec;

    let validCoverageSec = 0;
    let validCount = 0;
    let segStartT = null;
    let prevValidT = null;

    const flushSegment = () => {
      if (segStartT === null || prevValidT === null) return;
      if (hasBounds) {
        const s = Math.max(segStartT, startSec);
        const e = Math.min(prevValidT, endSec);
        if (e > s) validCoverageSec += e - s;
      } else {
        validCoverageSec += Math.max(0, prevValidT - segStartT);
      }
      segStartT = null;
      prevValidT = null;
    };

    for (const pt of breathTrace) {
      if (!pt || typeof pt.t !== 'number' || !Number.isFinite(pt.t)) continue;
      const isBreak =
        pt.break === true ||
        pt.gap === true ||
        (pt.norm === null && pt.value === null) ||
        (pt.norm !== undefined ? pt.norm === null || !Number.isFinite(pt.norm) : pt.value === null || !Number.isFinite(pt.value));
      if (isBreak) {
        flushSegment();
        continue;
      }
      if (!hasBounds || (pt.t >= startSec - 0.75 && pt.t <= endSec + 0.75)) {
        validCount += 1;
      }
      if (prevValidT !== null && pt.t - prevValidT > 1.5) {
        flushSegment();
        segStartT = pt.t;
      } else if (segStartT === null) {
        segStartT = pt.t;
      }
      prevValidT = pt.t;
    }
    flushSegment();
    return { validCoverageSec, validCount };
  }

  function hasValidBreathMeasurement(attempt) {
    if (!attempt || !attempt.cameraUsed) return false;
    if (typeof attempt.breathMeasured === 'boolean') return attempt.breathMeasured;
    const ratio =
      typeof attempt.breathCoverageRatio === 'number' && Number.isFinite(attempt.breathCoverageRatio)
        ? attempt.breathCoverageRatio
        : null;
    const covSec =
      typeof attempt.breathValidCoverageSec === 'number' && Number.isFinite(attempt.breathValidCoverageSec)
        ? attempt.breathValidCoverageSec
        : null;
    const dur =
      typeof attempt.actualDurationSec === 'number' &&
      Number.isFinite(attempt.actualDurationSec) &&
      attempt.actualDurationSec > 0
        ? attempt.actualDurationSec
        : typeof attempt.durationSec === 'number' &&
            Number.isFinite(attempt.durationSec) &&
            attempt.durationSec > 0
          ? attempt.durationSec
          : 0;
    if (ratio === null || ratio < 0.5) return false;
    const minSec = dur > 0 ? Math.min(3.0, dur * 0.5) : 3.0;
    if (covSec !== null) return covSec >= minSec;
    if (dur > 0) return ratio * dur >= minSec;
    return true;
  }

  function extractRoughPhrase(passageText, typos = [], holdZones = [], keyTimeline = []) {
    const rawText = String(passageText || '');
    if (!rawText.trim()) return null;
    const typoList = Array.isArray(typos) ? typos : [];
    const holdList = Array.isArray(holdZones) ? holdZones : [];
    const timeline = Array.isArray(keyTimeline) ? keyTimeline : [];

    if (typoList.length === 0 && holdList.length === 0) return null;

    let targetCursor = null;
    let anchorSec = null;
    let reason = 'typo_cluster';

    // 1. Prefer first typo occurring inside a breath-hold zone
    for (const z of holdList) {
      const hit = typoList.find((tp) => tp.t >= z.start && tp.t <= z.end);
      if (hit) {
        targetCursor = typeof hit.cursor === 'number' ? hit.cursor : null;
        anchorSec = hit.t;
        reason = 'breath_hold_typo';
        break;
      }
    }

    // 2. Next prefer the roughest line (multiline code) or densest typo cluster (prose)
    if (targetCursor === null && typoList.length > 0) {
      let bestTypo = typoList[0];
      let bestDensity = 0;
      if (rawText.includes('\n')) {
        const lineEndOffsets = [];
        let off = 0;
        for (const ln of rawText.split('\n')) {
          lineEndOffsets.push(off + ln.length);
          off += ln.length + 1;
        }
        const lineOfCursor = (c) => {
          const clamped = Math.max(0, Math.min(rawText.length - 1, c || 0));
          for (let i = 0; i < lineEndOffsets.length; i++) {
            if (clamped <= lineEndOffsets[i]) return i;
          }
          return lineEndOffsets.length - 1;
        };
        const lineCounts = new Map();
        for (const tp of typoList) {
          const li = lineOfCursor(tp.cursor);
          lineCounts.set(li, (lineCounts.get(li) || 0) + 1);
        }
        let bestLineCount = 0;
        for (const tp of typoList) {
          const lc = lineCounts.get(lineOfCursor(tp.cursor)) || 0;
          const nearby = typoList.filter((other) => Math.abs(other.t - tp.t) <= 3.5).length;
          if (lc > bestLineCount || (lc === bestLineCount && nearby > bestDensity)) {
            bestLineCount = lc;
            bestDensity = nearby;
            bestTypo = tp;
          }
        }
        bestDensity = Math.max(bestDensity, bestLineCount);
      } else {
        for (const tp of typoList) {
          const nearby = typoList.filter((other) => Math.abs(other.t - tp.t) <= 3.5).length;
          if (nearby > bestDensity) {
            bestDensity = nearby;
            bestTypo = tp;
          }
        }
      }
      targetCursor = typeof bestTypo.cursor === 'number' ? bestTypo.cursor : 0;
      anchorSec = bestTypo.t;
      reason = bestDensity > 1 ? 'typo_cluster' : 'typo_recovery';
    }

    // 3. Fall back to longest breath-hold mapped onto keyTimeline
    if (targetCursor === null && holdList.length > 0) {
      const longest = holdList.reduce((best, cur) =>
        (cur.durationSec || cur.end - cur.start) > (best.durationSec || best.end - best.start) ? cur : best
      );
      anchorSec = longest.start;
      reason = 'breath_hold';
      if (timeline.length > 0) {
        let closest = timeline[0];
        let bestDist = Infinity;
        for (const ev of timeline) {
          const dist = Math.abs(ev.t - longest.start);
          if (dist < bestDist) {
            bestDist = dist;
            closest = ev;
          }
        }
        targetCursor = closest.cursor;
      } else {
        targetCursor = Math.floor(rawText.length * 0.45);
      }
    }

    const clampedCursor = Math.max(0, Math.min(rawText.length - 1, targetCursor || 0));

    // Multiline code: extract the exact rough line with exact character boundaries [startChar, endChar)
    if (rawText.includes('\n')) {
      const rawLines = rawText.split('\n');
      const lineSpans = [];
      let offset = 0;
      for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i];
        const leadWs = line.length - line.trimStart().length;
        const trailWs = line.length - line.trimEnd().length;
        const trimmed = line.trim();
        lineSpans.push({
          rawStart: offset,
          rawEnd: offset + line.length,
          trimStart: offset + leadWs,
          trimEnd: Math.max(offset + leadWs, offset + line.length - trailWs),
          trimmed,
        });
        offset += line.length + 1;
      }

      let targetLineIdx = 0;
      for (let i = 0; i < lineSpans.length; i++) {
        if (clampedCursor <= lineSpans[i].rawEnd || i === lineSpans.length - 1) {
          targetLineIdx = i;
          break;
        }
      }

      let startLineIdx = targetLineIdx;
      let endLineIdx = targetLineIdx;
      if (lineSpans[targetLineIdx].trimmed.length < 18 && targetLineIdx + 1 < lineSpans.length) {
        endLineIdx = targetLineIdx + 1;
      } else if (lineSpans[targetLineIdx].trimmed.length < 18 && targetLineIdx > 0) {
        startLineIdx = targetLineIdx - 1;
      }

      const picked = lineSpans
        .slice(startLineIdx, endLineIdx + 1)
        .map((l) => l.trimmed)
        .join('\n');
      const startChar = lineSpans[startLineIdx].trimStart;
      const endChar = lineSpans[endLineIdx].trimEnd;
      const words = picked.split(/\s+/).filter(Boolean);
      return {
        text: picked,
        startChar,
        endChar,
        startLine: startLineIdx + 1,
        endLine: endLineIdx + 1,
        lineCount: endLineIdx - startLineIdx + 1,
        charLength: picked.length,
        wordCount: words.length,
        reason,
        anchorSec,
        isCode: true,
      };
    }

    // Prose / single-line: extract a clean 6-10 word window with exact boundaries [startChar, endChar)
    const wordTokens = [];
    const re = /\S+/g;
    let m;
    while ((m = re.exec(rawText)) !== null) {
      wordTokens.push({ word: m[0], start: m.index, end: m.index + m[0].length });
    }
    if (wordTokens.length === 0) return null;

    let hitIdx = 0;
    for (let i = 0; i < wordTokens.length; i++) {
      if (clampedCursor >= wordTokens[i].start && clampedCursor <= wordTokens[i].end + 1) {
        hitIdx = i;
        break;
      }
      if (wordTokens[i].start > clampedCursor) {
        hitIdx = Math.max(0, i - 1);
        break;
      }
      hitIdx = i;
    }

    const targetLen = Math.min(wordTokens.length, Math.max(6, Math.min(10, wordTokens.length)));
    let startIdx = Math.max(0, hitIdx - Math.floor(targetLen * 0.4));
    let endIdx = Math.min(wordTokens.length, startIdx + targetLen);
    if (endIdx - startIdx < targetLen) {
      startIdx = Math.max(0, endIdx - targetLen);
    }

    const startChar = wordTokens[startIdx].start;
    const endChar = wordTokens[endIdx - 1].end;
    const sliceText = rawText.slice(startChar, endChar).trim();
    return {
      text: sliceText,
      startChar,
      endChar,
      startLine: 1,
      endLine: 1,
      lineCount: 1,
      charLength: sliceText.length,
      wordCount: endIdx - startIdx,
      reason,
      anchorSec,
      isCode: false,
    };
  }

  function getRequiredSpanCharIndices(passageText, startChar, endChar, fallbackLen = 0) {
    if (typeof passageText !== 'string' || !passageText.length) {
      const len = Math.max(0, fallbackLen || endChar - startChar);
      const fallback = [];
      for (let i = 0; i < len; i++) fallback.push(startChar + i);
      return fallback;
    }
    const safeStart = Math.max(0, Math.min(passageText.length, startChar));
    const safeEnd = Math.max(safeStart, Math.min(passageText.length, endChar));
    const required = [];
    let inAutoIndent = false;
    if (safeStart === 0) {
      inAutoIndent = passageText[0] === ' ' || passageText[0] === '\t';
    } else {
      let back = safeStart - 1;
      while (back >= 0 && (passageText[back] === ' ' || passageText[back] === '\t')) back -= 1;
      if (back < 0 || passageText[back] === '\n') {
        inAutoIndent = true;
      }
    }
    for (let i = safeStart; i < safeEnd; i++) {
      const ch = passageText[i];
      if (inAutoIndent) {
        if (ch === ' ' || ch === '\t') continue;
        inAutoIndent = false;
      }
      required.push(i);
      if (ch === '\n') {
        inAutoIndent = true;
      }
    }
    return required;
  }

  function countNonIndentSpanChars(passageText, startChar, endChar, fallbackLen = 0) {
    return getRequiredSpanCharIndices(passageText, startChar, endChar, fallbackLen).length;
  }

  function sliceAttemptToSpan(attemptModel, span) {
    if (!attemptModel || attemptModel.isPreview || !span) {
      return { valid: false, reason: 'no_baseline_span', completedChars: 0, expectedChars: 0 };
    }
    const startChar = Number(span.startChar);
    const endChar = Number(span.endChar);
    if (!Number.isFinite(startChar) || !Number.isFinite(endChar) || endChar <= startChar) {
      return { valid: false, reason: 'invalid_span_range', completedChars: 0, expectedChars: 0 };
    }

    const timeline = Array.isArray(attemptModel.keyTimeline) ? attemptModel.keyTimeline : [];
    const spanEvents = timeline
      .filter(
        (ev) =>
          ev &&
          typeof ev.t === 'number' &&
          Number.isFinite(ev.t) &&
          typeof ev.cursor === 'number' &&
          Number.isFinite(ev.cursor) &&
          ev.cursor >= startChar &&
          ev.cursor < endChar
      )
      .sort((a, b) => a.t - b.t);

    const requiredIndices = getRequiredSpanCharIndices(
      attemptModel.passageText,
      startChar,
      endChar,
      typeof span.text === 'string' ? span.text.length : endChar - startChar
    );
    const expectedChars = requiredIndices.length;
    const typedSet = new Set(spanEvents.map((ev) => ev.cursor));
    let completedChars = 0;
    if (typeof attemptModel.passageText === 'string' && attemptModel.passageText.length > 0) {
      for (const reqIdx of requiredIndices) {
        if (typedSet.has(reqIdx)) completedChars += 1;
      }
    } else {
      completedChars = Math.min(expectedChars, typedSet.size);
    }

    // Require 100% full-span completion (excluding auto-indent) — NEVER accept partial spans
    if (expectedChars < 1 || spanEvents.length < expectedChars || completedChars < expectedChars) {
      return {
        valid: false,
        reason: 'incomplete_span',
        startChar,
        endChar,
        startLine: typeof span.startLine === 'number' ? span.startLine : null,
        endLine: typeof span.endLine === 'number' ? span.endLine : null,
        lineCount: typeof span.lineCount === 'number' ? span.lineCount : 1,
        completedChars,
        expectedChars,
        charLength: expectedChars,
      };
    }

    const spanStartSec = spanEvents[0].t;
    const spanEndSec = spanEvents[spanEvents.length - 1].t;
    const durationSec = +Math.max(0.1, spanEndSec - spanStartSec).toFixed(2);

    const allTypos = Array.isArray(attemptModel.typos) ? attemptModel.typos : [];
    const hasTypoCursors = allTypos.some((tp) => tp && typeof tp.cursor === 'number' && Number.isFinite(tp.cursor));
    const spanTypos = hasTypoCursors
      ? allTypos.filter(
          (tp) => tp && typeof tp.cursor === 'number' && tp.cursor >= startChar && tp.cursor < endChar
        )
      : spanEvents
          .filter((ev) => ev.wrong)
          .map((ev) => ({ t: ev.t, wpm: null, cursor: ev.cursor }));

    const typoCount = spanTypos.length;
    const totalKeystrokes = Math.max(1, spanEvents.length);
    const finalAcc = +Math.max(0, ((totalKeystrokes - typoCount) / totalKeystrokes) * 100).toFixed(1);
    const finalWpm = Math.round((expectedChars / 5) / Math.max(0.01, durationSec / 60));

    let hasImpossibleTimestampBurst = false;
    if (spanEvents.length >= 4) {
      for (let i = 0; i <= spanEvents.length - 4; i++) {
        if (spanEvents[i + 3].t - spanEvents[i].t <= 0.02) {
          hasImpossibleTimestampBurst = true;
          break;
        }
      }
    }
    const hasMultiCharEvents =
      Boolean(attemptModel.hasMultiCharBurst) || spanEvents.some((ev) => Boolean(ev && ev.multiChar));
    const speedWithheld = Boolean(
      hasMultiCharEvents || hasImpossibleTimestampBurst || (expectedChars >= 6 && finalWpm > 250)
    );
    const speedWithheldReason = speedWithheld
      ? hasMultiCharEvents
        ? 'Multi-char input detected — speed/time comparison withheld'
        : 'Impossible input burst detected — speed/time comparison withheld'
      : null;

    const holdZones = Array.isArray(attemptModel.holdZones)
      ? attemptModel.holdZones.filter(
          (z) =>
            z &&
            typeof z.start === 'number' &&
            typeof z.end === 'number' &&
            z.end >= spanStartSec &&
            z.start <= spanEndSec
        )
      : [];

    const cameraUsed = Boolean(attemptModel.cameraUsed);
    let breathValidCoverageSec = 0;
    let breathCoverageRatio = 0;
    let breathMeasured = false;

    if (cameraUsed) {
      const cov = computeValidBreathCoverage(attemptModel.breathTrace || [], spanStartSec, spanEndSec);
      breathValidCoverageSec = +cov.validCoverageSec.toFixed(2);
      breathCoverageRatio = durationSec > 0 ? +Math.min(1, cov.validCoverageSec / durationSec).toFixed(3) : 0;
      const minSec = Math.min(2.0, durationSec * 0.5);
      breathMeasured = Boolean(
        cov.validCount >= 2 && durationSec > 0 && breathCoverageRatio >= 0.5 && cov.validCoverageSec >= minSec
      );
    }

    let peakPulseDeltaBpm = null;
    if (cameraUsed && Array.isArray(attemptModel.pulseDeltaSamples)) {
      const spanPulse = attemptModel.pulseDeltaSamples.filter(
        (s) =>
          s &&
          typeof s.t === 'number' &&
          s.t >= spanStartSec &&
          s.t <= spanEndSec &&
          typeof s.deltaBpm === 'number' &&
          Number.isFinite(s.deltaBpm)
      );
      if (spanPulse.length > 0) {
        peakPulseDeltaBpm = +Math.max(...spanPulse.map((s) => s.deltaBpm)).toFixed(1);
      }
    }

    const spanWrongSet = new Set();
    for (const tp of spanTypos) {
      if (tp && typeof tp.cursor === 'number' && Number.isInteger(tp.cursor)) {
        spanWrongSet.add(tp.cursor);
      }
    }
    const syntaxCategories = {};
    for (const key of SYNTAX_CATEGORY_KEYS) {
      syntaxCategories[key] = { opportunities: 0, typos: 0 };
    }
    if (typeof attemptModel.passageText === 'string' && attemptModel.passageText.length > 0) {
      for (const reqIdx of requiredIndices) {
        const cat = classifySyntaxChar(attemptModel.passageText, reqIdx);
        if (!cat) continue;
        syntaxCategories[cat].opportunities += 1;
        if (spanWrongSet.has(reqIdx)) {
          syntaxCategories[cat].typos += 1;
        }
      }
    }

    return {
      valid: true,
      startChar,
      endChar,
      startLine: typeof span.startLine === 'number' ? span.startLine : null,
      endLine: typeof span.endLine === 'number' ? span.endLine : null,
      lineCount: typeof span.lineCount === 'number' ? span.lineCount : 1,
      spanStartSec,
      spanEndSec,
      durationSec,
      actualDurationSec: durationSec,
      completedChars,
      expectedChars,
      charLength: expectedChars,
      typoCount,
      typos: spanTypos,
      syntaxCategories,
      finalWpm,
      finalAcc,
      speedWithheld,
      speedWithheldReason,
      cameraUsed,
      holdZones,
      breathValidCoverageSec,
      breathCoverageRatio,
      breathMeasured,
      peakPulseDeltaBpm,
    };
  }

  function computeAttemptDelta(attempt1, attempt2, options = {}) {
    if (!attempt1 || !attempt2) return null;

    const span = options && options.span ? options.span : attempt2.drillSpan || null;
    let base1 = attempt1;
    let base2 = attempt2;
    let sameSpan = false;
    let spanRange = null;

    if (
      span &&
      typeof span.startChar === 'number' &&
      typeof span.endChar === 'number' &&
      span.endChar > span.startChar
    ) {
      const sliced1 = sliceAttemptToSpan(attempt1, span);
      const a2Text = typeof attempt2.passageText === 'string' ? attempt2.passageText : '';
      const a2SpanEnd =
        a2Text.length > 0
          ? a2Text.length
          : sliced1.expectedChars || countNonIndentSpanChars(attempt1.passageText, span.startChar, span.endChar);
      const sliced2 = sliceAttemptToSpan(attempt2, {
        startChar: 0,
        endChar: a2SpanEnd,
        text: a2Text,
        startLine: span.startLine,
        endLine: span.endLine,
        lineCount: span.lineCount,
      });

      const expectedSpanChars =
        sliced1.expectedChars ||
        sliced2.expectedChars ||
        countNonIndentSpanChars(attempt1.passageText, span.startChar, span.endChar);
      spanRange = {
        startChar: span.startChar,
        endChar: span.endChar,
        charLength: expectedSpanChars,
        startLine: typeof span.startLine === 'number' ? span.startLine : null,
        endLine: typeof span.endLine === 'number' ? span.endLine : null,
        lineCount: typeof span.lineCount === 'number' ? span.lineCount : 1,
      };
      sameSpan = true;

      // Require BOTH Attempt 1 and Attempt 2 to complete 100% of target span before comparing
      if (!sliced1.valid || !sliced2.valid) {
        return {
          comparable: false,
          status: 'incomplete_span',
          reason: 'Incomplete span',
          sameSpan: true,
          spanRange,
          attempt1: {
            valid: Boolean(sliced1.valid),
            completedChars: sliced1.completedChars || 0,
            expectedChars: sliced1.expectedChars || expectedSpanChars,
          },
          attempt2: {
            valid: Boolean(sliced2.valid),
            completedChars: sliced2.completedChars || 0,
            expectedChars: sliced2.expectedChars || expectedSpanChars,
          },
          duration: null,
          typos: null,
          speed: null,
          accuracy: null,
          peakPulseDelta: null,
          breathHolds: null,
        };
      }

      base1 = sliced1;
      base2 = sliced2;
    }

    const dur1 =
      typeof base1.actualDurationSec === 'number' && Number.isFinite(base1.actualDurationSec)
        ? +base1.actualDurationSec.toFixed(2)
        : typeof base1.durationSec === 'number' && Number.isFinite(base1.durationSec)
          ? +base1.durationSec.toFixed(2)
          : null;
    const dur2 =
      typeof base2.actualDurationSec === 'number' && Number.isFinite(base2.actualDurationSec)
        ? +base2.actualDurationSec.toFixed(2)
        : typeof base2.durationSec === 'number' && Number.isFinite(base2.durationSec)
          ? +base2.durationSec.toFixed(2)
          : null;

    const typos1 =
      typeof base1.typoCount === 'number'
        ? base1.typoCount
        : Array.isArray(base1.typos)
          ? base1.typos.length
          : 0;
    const typos2 =
      typeof base2.typoCount === 'number'
        ? base2.typoCount
        : Array.isArray(base2.typos)
          ? base2.typos.length
          : 0;

    const wpm1 = Math.round(base1.finalWpm || 0);
    const wpm2 = Math.round(base2.finalWpm || 0);
    const acc1 = +(base1.finalAcc ?? 100).toFixed(1);
    const acc2 = +(base2.finalAcc ?? 100).toFixed(1);

    const hasPulse =
      Boolean(base1.cameraUsed && base2.cameraUsed) &&
      typeof base1.peakPulseDeltaBpm === 'number' &&
      Number.isFinite(base1.peakPulseDeltaBpm) &&
      typeof base2.peakPulseDeltaBpm === 'number' &&
      Number.isFinite(base2.peakPulseDeltaBpm);

    const breath1Measured = hasValidBreathMeasurement(base1);
    const breath2Measured = hasValidBreathMeasurement(base2);
    const bothBreathMeasured = breath1Measured && breath2Measured;
    const holds1 = Array.isArray(base1.holdZones) ? base1.holdZones.length : 0;
    const holds2 = Array.isArray(base2.holdZones) ? base2.holdZones.length : 0;

    const speedWithheld = Boolean(
      base1.speedWithheld ||
        base2.speedWithheld ||
        base1.hasMultiCharBurst ||
        base2.hasMultiCharBurst
    );
    const speedWithheldReason = speedWithheld
      ? base1.speedWithheldReason ||
        base2.speedWithheldReason ||
        'Multi-char input detected — speed/time comparison withheld'
      : null;

    let syntaxCategories = null;
    if (base1.syntaxCategories && base2.syntaxCategories) {
      syntaxCategories = {};
      for (const key of SYNTAX_CATEGORY_KEYS) {
        const c1 = base1.syntaxCategories[key] || { opportunities: 0, typos: 0 };
        const c2 = base2.syntaxCategories[key] || { opportunities: 0, typos: 0 };
        const opps = Math.max(c1.opportunities, c2.opportunities);
        syntaxCategories[key] = {
          opportunities: opps,
          from: c1.typos,
          to: c2.typos,
          delta: c2.typos - c1.typos,
        };
      }
    }

    return {
      comparable: true,
      status: 'complete',
      sameSpan,
      spanRange,
      speedWithheld,
      speedWithheldReason,
      duration:
        !speedWithheld && dur1 !== null && dur2 !== null
          ? { from: dur1, to: dur2, delta: +(dur2 - dur1).toFixed(2) }
          : null,
      typos: { from: typos1, to: typos2, delta: typos2 - typos1 },
      syntaxCategories,
      speed: !speedWithheld ? { from: wpm1, to: wpm2, delta: wpm2 - wpm1 } : null,
      accuracy: { from: acc1, to: acc2, delta: +(acc2 - acc1).toFixed(1) },
      peakPulseDelta: hasPulse
        ? {
            measured: true,
            from: +base1.peakPulseDeltaBpm.toFixed(1),
            to: +base2.peakPulseDeltaBpm.toFixed(1),
            delta: +(base2.peakPulseDeltaBpm - base1.peakPulseDeltaBpm).toFixed(1),
          }
        : null,
      breathHolds: bothBreathMeasured
        ? {
            measured: true,
            status:
              holds2 === 0 && holds1 > 0
                ? 'cleared'
                : holds2 < holds1
                  ? 'improved'
                  : holds2 === holds1
                    ? 'unchanged'
                    : 'increased',
            from: holds1,
            to: holds2,
            delta: holds2 - holds1,
          }
        : {
            measured: false,
            status: 'unmeasured',
            reason:
              !base1.cameraUsed || !base2.cameraUsed
                ? 'No valid breath signal (camera off)'
                : 'No valid breath signal',
            from: null,
            to: null,
            delta: null,
          },
    };
  }

  function buildReplayModel(exportData, typingData = {}) {
    const exp = exportData && typeof exportData === 'object' ? exportData : {};
    const typ = typingData && typeof typingData === 'object' ? typingData : {};
    const isFallback = Boolean(typ.typingOnlyFallback);

    const mode = exp.mode === 'code' || typ.mode === 'code' ? 'code' : 'prose';
    const modeLabel = mode === 'code' ? 'Code' : 'Prose';

    const expWpm = normalizeTimedSeries(exp.wpmSamples || exp.wpmHistory, 'wpm', 'wpm', false);
    const typWpm = normalizeTimedSeries(typ.wpmSamples, 'wpm', 'wpm', false);
    const wpmSamples = expWpm.length >= typWpm.length ? expWpm : typWpm;

    const pulseDeltaSamples = normalizeTimedSeries(
      exp.pulseDeltaSamples || exp.pulseHistory,
      ['deltaBpm', 'delta'],
      'deltaBpm',
      true
    );
    const validPulseSamples = pulseDeltaSamples.filter(
      (p) => typeof p.deltaBpm === 'number' && Number.isFinite(p.deltaBpm)
    );

    const rawBreath = normalizeTimedSeries(exp.breathTrace || exp.upperTrace, 'value', 'value', true);
    let breathMin = Infinity;
    let breathMax = -Infinity;
    let validBreathCount = 0;
    for (const p of rawBreath) {
      if (typeof p.value === 'number' && Number.isFinite(p.value)) {
        validBreathCount += 1;
        if (p.value < breathMin) breathMin = p.value;
        if (p.value > breathMax) breathMax = p.value;
      }
    }
    const breathSpan = validBreathCount >= 2 ? Math.max(0.25, breathMax - breathMin) : 1;
    const breathMid = validBreathCount >= 2 ? (breathMax + breathMin) / 2 : 0;
    const breathTrace = rawBreath.map((p) =>
      p.value === null
        ? { t: p.t, value: null, norm: null, break: true }
        : {
            t: p.t,
            value: p.value,
            norm: ((p.value - breathMid) / (breathSpan * 0.5)) * 0.88,
          }
    );

    const holdZones = Array.isArray(exp.holdZones)
      ? exp.holdZones
          .filter((z) => z && typeof z.start === 'number' && typeof z.end === 'number')
          .map((z) => {
            const start = +Math.max(0, z.start).toFixed(1);
            const end = +Math.max(start, z.end).toFixed(1);
            const durationSec =
              typeof z.durationSec === 'number' && Number.isFinite(z.durationSec)
                ? +Math.max(0, z.durationSec).toFixed(1)
                : +Math.max(0, end - start).toFixed(1);
            return {
              start,
              end,
              durationSec,
              clearedBy: z.clearedBy ?? null,
              settleSec:
                typeof z.settleSec === 'number' && Number.isFinite(z.settleSec)
                  ? +z.settleSec.toFixed(1)
                  : null,
              label: `Breath-hold ${durationSec.toFixed(1)}s`,
            };
          })
          .sort((a, b) => a.start - b.start)
      : [];

    const tensionCues = Array.isArray(exp.tensionCues)
      ? exp.tensionCues
          .filter((c) => c && typeof c.start === 'number' && typeof c.end === 'number')
          .map((c) => {
            const start = +Math.max(0, c.start).toFixed(1);
            const end = +Math.max(start, c.end).toFixed(1);
            const durationSec =
              typeof c.durationSec === 'number' && Number.isFinite(c.durationSec)
                ? +Math.max(0, c.durationSec).toFixed(1)
                : +Math.max(0, end - start).toFixed(1);
            return {
              start,
              end,
              durationSec,
              peakPulseDeltaBpm:
                typeof c.peakPulseDeltaBpm === 'number' && Number.isFinite(c.peakPulseDeltaBpm)
                  ? +c.peakPulseDeltaBpm.toFixed(1)
                  : null,
              clearedBy: c.clearedBy ?? null,
            };
          })
          .sort((a, b) => a.start - b.start)
      : [];

    const exhaleResets = Array.isArray(exp.exhaleResets)
      ? exp.exhaleResets
          .filter((e) => e && typeof e.t === 'number' && Number.isFinite(e.t))
          .map((e) => ({ t: +Math.max(0, e.t).toFixed(2), reason: e.reason || 'live_exhale' }))
          .sort((a, b) => a.t - b.t)
      : [];

    const normalizeTypos = (list) =>
      Array.isArray(list)
        ? list
            .filter((tp) => tp && typeof tp.t === 'number' && Number.isFinite(tp.t))
            .map((tp) => ({
              t: +Math.max(0, tp.t).toFixed(2),
              wpm: typeof tp.wpm === 'number' && Number.isFinite(tp.wpm) ? Math.round(tp.wpm) : null,
              cursor: typeof tp.cursor === 'number' ? tp.cursor : 0,
            }))
            .sort((a, b) => a.t - b.t)
        : [];
    const expTypos = normalizeTypos(exp.typos);
    const typTypos = normalizeTypos(typ.typos);
    const typos = expTypos.length >= typTypos.length ? expTypos : typTypos;

    const blinks = Array.isArray(exp.blinks)
      ? exp.blinks
          .filter((bt) => typeof bt === 'number' && Number.isFinite(bt))
          .map((bt) => +Math.max(0, bt).toFixed(2))
          .sort((a, b) => a - b)
      : [];

    const blinkGaps = Array.isArray(exp.blinkGaps)
      ? exp.blinkGaps
          .filter((g) => g && typeof g.start === 'number' && typeof g.end === 'number')
          .map((g) => {
            const start = +Math.max(0, g.start).toFixed(2);
            const end = +Math.max(start, g.end).toFixed(2);
            const durationSec =
              typeof g.durationSec === 'number' && Number.isFinite(g.durationSec)
                ? +Math.max(0, g.durationSec).toFixed(1)
                : +Math.max(0, end - start).toFixed(1);
            return {
              start,
              end,
              durationSec,
              label: `${durationSec.toFixed(1)}s blink gap`,
            };
          })
          .sort((a, b) => a.start - b.start)
      : [];

    const restingBaseBpm =
      typeof exp.restingBaseBpm === 'number' && Number.isFinite(exp.restingBaseBpm)
        ? +exp.restingBaseBpm.toFixed(1)
        : null;

    const cameraUsed = Boolean(
      !isFallback &&
        (exp.cameraUsed ||
          typ.cameraUsed ||
          restingBaseBpm !== null ||
          validPulseSamples.length > 0 ||
          validBreathCount > 0 ||
          blinks.length > 0 ||
          holdZones.length > 0 ||
          tensionCues.length > 0)
    );

    let maxT = 0;
    const bumpT = (v) => {
      if (typeof v === 'number' && Number.isFinite(v) && v > maxT) maxT = v;
    };
    if (wpmSamples.length) bumpT(wpmSamples[wpmSamples.length - 1].t);
    if (validPulseSamples.length) bumpT(validPulseSamples[validPulseSamples.length - 1].t);
    if (breathTrace.length) bumpT(breathTrace[breathTrace.length - 1].t);
    if (typos.length) bumpT(typos[typos.length - 1].t);
    if (blinks.length) bumpT(blinks[blinks.length - 1]);
    for (const z of holdZones) bumpT(z.end);
    for (const c of tensionCues) bumpT(c.end);
    for (const g of blinkGaps) bumpT(g.end);

    const reportedDur =
      typeof exp.durationSec === 'number' && Number.isFinite(exp.durationSec) && exp.durationSec > 0
        ? exp.durationSec
        : typeof typ.durationSec === 'number' && Number.isFinite(typ.durationSec) && typ.durationSec > 0
          ? typ.durationSec
          : maxT;
    const actualDurationSec = +Math.max(maxT, reportedDur || 0).toFixed(1);
    const durationSec = Math.max(1, actualDurationSec);

    const finalWpm =
      typeof exp.finalWpm === 'number' && Number.isFinite(exp.finalWpm)
        ? Math.round(exp.finalWpm)
        : typeof typ.finalWpm === 'number' && Number.isFinite(typ.finalWpm)
          ? Math.round(typ.finalWpm)
          : wpmSamples.length > 0
            ? Math.round(wpmSamples[wpmSamples.length - 1].wpm)
            : 0;

    const finalAcc =
      typeof exp.finalAcc === 'number' && Number.isFinite(exp.finalAcc)
        ? +Math.max(0, Math.min(100, exp.finalAcc)).toFixed(1)
        : typeof typ.finalAcc === 'number' && Number.isFinite(typ.finalAcc)
          ? +Math.max(0, Math.min(100, typ.finalAcc)).toFixed(1)
          : 100.0;

    let peakPulseDeltaBpm = null;
    if (validPulseSamples.length > 0) {
      peakPulseDeltaBpm = validPulseSamples[0].deltaBpm;
      for (const s of validPulseSamples) {
        if (s.deltaBpm > peakPulseDeltaBpm) peakPulseDeltaBpm = s.deltaBpm;
      }
      peakPulseDeltaBpm = +peakPulseDeltaBpm.toFixed(1);
    } else if (
      cameraUsed &&
      typeof exp.peakPulseDeltaBpm === 'number' &&
      Number.isFinite(exp.peakPulseDeltaBpm) &&
      restingBaseBpm !== null
    ) {
      peakPulseDeltaBpm = +exp.peakPulseDeltaBpm.toFixed(1);
    }

    const validBlinkObsSec =
      typeof exp.validBlinkObsSec === 'number' && Number.isFinite(exp.validBlinkObsSec)
        ? Math.max(0, exp.validBlinkObsSec)
        : null;
    const maxContinuousBlinkObsSec =
      typeof exp.maxContinuousBlinkObsSec === 'number' && Number.isFinite(exp.maxContinuousBlinkObsSec)
        ? Math.max(0, exp.maxContinuousBlinkObsSec)
        : validBlinkObsSec;
    let blinkRatePerMin = null;
    if (cameraUsed) {
      if (typeof exp.blinkRatePerMin === 'number' && Number.isFinite(exp.blinkRatePerMin)) {
        blinkRatePerMin = +exp.blinkRatePerMin.toFixed(1);
      } else if (
        exp.blinkRatePerMin === undefined &&
        blinks.length > 0 &&
        validBlinkObsSec !== null &&
        validBlinkObsSec >= 8.0 &&
        maxContinuousBlinkObsSec !== null &&
        maxContinuousBlinkObsSec >= 8.0
      ) {
        blinkRatePerMin = +((blinks.length / validBlinkObsSec) * 60).toFixed(1);
      }
    }

    // Strict [z.start, z.end] typo matching
    const leadTimes = [];
    let primaryHold = null;
    let primaryFirstTypo = null;
    let typosDuringHolds = 0;

    for (const tp of typos) {
      if (holdZones.some((z) => tp.t >= z.start && tp.t <= z.end)) {
        typosDuringHolds += 1;
      }
    }

    for (const z of holdZones) {
      const firstTypo = typos.find((tp) => tp.t >= z.start && tp.t <= z.end);
      if (firstTypo) {
        const lead = +Math.max(0, firstTypo.t - z.start).toFixed(1);
        leadTimes.push(lead);
        if (!primaryHold) {
          primaryHold = z;
          primaryFirstTypo = firstTypo;
        }
      }
    }
    if (!primaryHold && holdZones.length > 0) {
      primaryHold = holdZones.reduce((best, cur) =>
        cur.durationSec > best.durationSec ? cur : best
      );
    }

    const typosInPrimaryHold = primaryHold
      ? typos.filter((tp) => tp.t >= primaryHold.start && tp.t <= primaryHold.end)
      : [];

    let primaryPeakPulse = null;
    if (primaryHold && validPulseSamples.length > 0) {
      for (const s of validPulseSamples) {
        if (s.t >= primaryHold.start && s.t <= primaryHold.end) {
          if (!primaryPeakPulse || s.deltaBpm > primaryPeakPulse.deltaBpm) {
            primaryPeakPulse = s;
          }
        }
      }
    }

    const clearedHold =
      (primaryHold && primaryHold.clearedBy ? primaryHold : null) ||
      holdZones.find((z) => z.clearedBy) ||
      null;
    const liveExhaleHold =
      (primaryHold && primaryHold.clearedBy === 'live_exhale' ? primaryHold : null) ||
      holdZones.find((z) => z.clearedBy === 'live_exhale') ||
      null;

    let settledDeltaBpm = null;
    let postExhaleWpm = null;
    if (clearedHold) {
      const settleT =
        clearedHold.settleSec !== null ? clearedHold.end + clearedHold.settleSec : clearedHold.end + 4.0;
      if (validPulseSamples.length > 0) {
        const postPulse = validPulseSamples.filter(
          (s) => s.t >= clearedHold.end && s.t <= settleT
        );
        if (postPulse.length > 0) {
          settledDeltaBpm = +Math.min(...postPulse.map((s) => s.deltaBpm)).toFixed(1);
        }
      }
      if (wpmSamples.length > 0) {
        const postWpm = wpmSamples.filter(
          (s) => s.t >= clearedHold.end + 1.0 && s.t <= clearedHold.end + 10.0
        );
        if (postWpm.length > 0) {
          postExhaleWpm = Math.round(Math.max(...postWpm.map((s) => s.wpm)));
        }
      }
    }

    const breathHoldThresholdSec =
      typeof exp.breathHoldThresholdSec === 'number' && Number.isFinite(exp.breathHoldThresholdSec)
        ? exp.breathHoldThresholdSec
        : typeof typ.breathHoldThresholdSec === 'number' && Number.isFinite(typ.breathHoldThresholdSec)
          ? typ.breathHoldThresholdSec
          : 6.0;
    const holdThreshLabel = breathHoldThresholdSec.toFixed(1);

    const leadTimeSec = leadTimes.length > 0 ? leadTimes[0] : null;
    const minLeadSec = leadTimes.length > 0 ? Math.min(...leadTimes) : null;
    const maxLeadSec = leadTimes.length > 0 ? Math.max(...leadTimes) : null;
    const primaryClearanceTag =
      clearedHold && clearedHold.clearedBy === 'live_exhale'
        ? 'Exhale auto-clear'
        : clearedHold && clearedHold.clearedBy === 'keyboard_fallback'
          ? 'Manual clear'
          : null;

    const timingSequence = {
      leadTimeSec,
      minLeadSec,
      maxLeadSec,
      matchedHolds: leadTimes.length,
      totalHolds: holdZones.length,
      totalTypos: typos.length,
      typosDuringHolds,
      primaryHoldStartSec: primaryHold ? primaryHold.start : null,
      primaryFirstTypoSec: primaryFirstTypo ? primaryFirstTypo.t : null,
      primaryPulsePeakSec: primaryPeakPulse ? primaryPeakPulse.t : null,
      primaryPulsePeakDeltaBpm: primaryPeakPulse ? +primaryPeakPulse.deltaBpm.toFixed(1) : null,
      primaryExhaleSec: liveExhaleHold ? liveExhaleHold.end : null,
      primaryClearanceTag,
      primarySettleSec:
        liveExhaleHold
          ? liveExhaleHold.settleSec
          : clearedHold && clearedHold.clearedBy === 'keyboard_fallback'
            ? clearedHold.settleSec
            : null,
    };

    const breathCov = computeValidBreathCoverage(breathTrace);
    const breathValidCoverageSec = breathCov.validCoverageSec;
    const breathCoverageRatio =
      actualDurationSec > 0 ? Math.min(1, breathValidCoverageSec / actualDurationSec) : 0;
    const minMeasuredBreathSec = actualDurationSec > 0 ? Math.min(3.0, actualDurationSec * 0.5) : 3.0;
    const breathMeasured = Boolean(
      cameraUsed &&
        validBreathCount >= 3 &&
        actualDurationSec > 0 &&
        breathCoverageRatio >= 0.5 &&
        breathValidCoverageSec >= minMeasuredBreathSec
    );
    const hasFullBreathCoverage =
      validBreathCount >= 3 && actualDurationSec > 0 && breathCoverageRatio >= 0.85;
    const coveragePct = Math.round(breathCoverageRatio * 100);
    const validCovSecStr = breathValidCoverageSec.toFixed(1);
    const totalDurStr = actualDurationSec.toFixed(1);

    const keyTimeline = Array.isArray(typ.keyTimeline) ? typ.keyTimeline : [];
    let hasImpossibleTimestampBurst = false;
    if (keyTimeline.length >= 4) {
      for (let i = 0; i <= keyTimeline.length - 4; i++) {
        if (
          typeof keyTimeline[i + 3]?.t === 'number' &&
          typeof keyTimeline[i]?.t === 'number' &&
          keyTimeline[i + 3].t - keyTimeline[i].t <= 0.02
        ) {
          hasImpossibleTimestampBurst = true;
          break;
        }
      }
    }
    const hasMultiCharBurst = Boolean(
      typ.hasMultiCharBurst || keyTimeline.some((ev) => Boolean(ev && ev.multiChar))
    );
    const speedWithheld = Boolean(
      hasMultiCharBurst || hasImpossibleTimestampBurst || Boolean(typ.speedWithheld)
    );
    const speedWithheldReason = speedWithheld
      ? hasMultiCharBurst
        ? 'Multi-char input detected — speed withheld'
        : 'Impossible input burst detected — speed withheld'
      : null;

    let headlineHtml;
    let headlineText;
    if (isFallback) {
      headlineHtml = speedWithheld
        ? `Typing-only fallback summary — <em>Speed: Withheld</em> at ${finalAcc.toFixed(1)}% accuracy (server replay sync failed).`
        : `Typing-only fallback summary — <em>${finalWpm} wpm</em> at ${finalAcc.toFixed(1)}% accuracy (server replay sync failed).`;
      headlineText = speedWithheld
        ? `Typing-only fallback summary — Speed: Withheld at ${finalAcc.toFixed(1)}% accuracy (server replay sync failed).`
        : `Typing-only fallback summary — ${finalWpm} wpm at ${finalAcc.toFixed(1)}% accuracy (server replay sync failed).`;
    } else if (!cameraUsed) {
      if (typos.length === 0) {
        headlineHtml = speedWithheld
          ? `Clean keyboard-only sprint — <em>Speed: Withheld</em> at ${finalAcc.toFixed(1)}% accuracy.`
          : `Clean keyboard-only sprint — <em>${finalWpm} wpm</em> at ${finalAcc.toFixed(1)}% accuracy.`;
        headlineText = speedWithheld
          ? `Clean keyboard-only sprint — Speed: Withheld at ${finalAcc.toFixed(1)}% accuracy.`
          : `Clean keyboard-only sprint — ${finalWpm} wpm at ${finalAcc.toFixed(1)}% accuracy.`;
      } else {
        headlineHtml = speedWithheld
          ? `Keyboard-only sprint finished — <em>Speed: Withheld</em> with ${finalAcc.toFixed(1)}% accuracy.`
          : `Keyboard-only sprint finished at <em>${finalWpm} wpm</em> with ${finalAcc.toFixed(1)}% accuracy.`;
        headlineText = speedWithheld
          ? `Keyboard-only sprint finished — Speed: Withheld with ${finalAcc.toFixed(1)}% accuracy.`
          : `Keyboard-only sprint finished at ${finalWpm} wpm with ${finalAcc.toFixed(1)}% accuracy.`;
      }
    } else if (holdZones.length === 0 && tensionCues.length > 0) {
      const cue = tensionCues[0];
      const cWord = tensionCues.length === 1 ? 'short tension cue' : 'short tension cues';
      headlineHtml = `${tensionCues.length} ${cWord} (<em>${cue.durationSec.toFixed(1)}s</em>) cleared before reaching a ${holdThreshLabel}s hold.`;
      headlineText = `${tensionCues.length} ${cWord} (${cue.durationSec.toFixed(1)}s) cleared before reaching a ${holdThreshLabel}s hold.`;
    } else if (holdZones.length === 0) {
      if (hasFullBreathCoverage) {
        headlineHtml = `Steady breath across the full sprint (${coveragePct}% valid coverage, ${validCovSecStr}/${totalDurStr}s) — <em>0 breath-hold zones</em> recorded.`;
        headlineText = `Steady breath across the full sprint (${coveragePct}% valid coverage, ${validCovSecStr}/${totalDurStr}s) — 0 breath-hold zones recorded.`;
      } else if (breathMeasured) {
        headlineHtml = speedWithheld
          ? `Sprint complete (<em>Speed: Withheld</em>) — ${coveragePct}% valid breath coverage (${validCovSecStr}/${totalDurStr}s); 0 holds recorded in measured span.`
          : `Sprint complete at <em>${finalWpm} wpm</em> — ${coveragePct}% valid breath coverage (${validCovSecStr}/${totalDurStr}s); 0 holds recorded in measured span.`;
        headlineText = speedWithheld
          ? `Sprint complete (Speed: Withheld) — ${coveragePct}% valid breath coverage (${validCovSecStr}/${totalDurStr}s); 0 holds recorded in measured span.`
          : `Sprint complete at ${finalWpm} wpm — ${coveragePct}% valid breath coverage (${validCovSecStr}/${totalDurStr}s); 0 holds recorded in measured span.`;
      } else if (validBreathCount > 0 && breathCoverageRatio > 0) {
        headlineHtml = speedWithheld
          ? `Sprint complete (<em>Speed: Withheld</em>) — breath unmeasured (${coveragePct}% valid signal, ${validCovSecStr}/${totalDurStr}s).`
          : `Sprint complete at <em>${finalWpm} wpm</em> — breath unmeasured (${coveragePct}% valid signal, ${validCovSecStr}/${totalDurStr}s).`;
        headlineText = speedWithheld
          ? `Sprint complete (Speed: Withheld) — breath unmeasured (${coveragePct}% valid signal, ${validCovSecStr}/${totalDurStr}s).`
          : `Sprint complete at ${finalWpm} wpm — breath unmeasured (${coveragePct}% valid signal, ${validCovSecStr}/${totalDurStr}s).`;
      } else {
        headlineHtml = speedWithheld
          ? `Sprint complete (<em>Speed: Withheld</em>) — breath unmeasured (no valid breath signal).`
          : `Sprint complete at <em>${finalWpm} wpm</em> — breath unmeasured (no valid breath signal).`;
        headlineText = speedWithheld
          ? `Sprint complete (Speed: Withheld) — breath unmeasured (no valid breath signal).`
          : `Sprint complete at ${finalWpm} wpm — breath unmeasured (no valid breath signal).`;
      }
    } else if (leadTimeSec !== null && leadTimeSec > 0) {
      const noun = typosInPrimaryHold.length > 1 ? 'the typo cluster' : 'the typo';
      headlineHtml = `You held your breath <em>${leadTimeSec.toFixed(1)} seconds before</em> ${noun}.`;
      headlineText = `You held your breath ${leadTimeSec.toFixed(1)} seconds before ${noun}.`;
    } else if (leadTimeSec === 0) {
      const zNoun = holdZones.length === 1 ? 'zone' : 'zones';
      headlineHtml = `Breath flattened right as the typo occurred — <em>${holdZones.length} breath-hold ${zNoun}</em>.`;
      headlineText = `Breath flattened right as the typo occurred — ${holdZones.length} breath-hold ${zNoun}.`;
    } else {
      headlineHtml = `You held your breath for <em>${primaryHold.durationSec.toFixed(1)} seconds</em> with zero typos during the hold.`;
      headlineText = `You held your breath for ${primaryHold.durationSec.toFixed(1)} seconds with zero typos during the hold.`;
    }

    const durLabel = `${Math.round(actualDurationSec)}s`;
    const subPartsHtml = [
      `${durLabel} ${escapeHtml(modeLabel)} Sprint`,
      speedWithheld ? '<strong>Speed: Withheld</strong>' : `<strong>${finalWpm} wpm</strong>`,
      `<strong>${finalAcc.toFixed(1)}% acc</strong>`,
    ];
    const subPartsText = [
      `${durLabel} ${modeLabel} Sprint`,
      speedWithheld ? 'Speed: Withheld' : `${finalWpm} wpm`,
      `${finalAcc.toFixed(1)}% acc`,
    ];

    if (isFallback) {
      subPartsHtml.push('Typing-only fallback (server sync failed)');
      subPartsText.push('Typing-only fallback (server sync failed)');
    } else if (cameraUsed) {
      if (peakPulseDeltaBpm !== null && restingBaseBpm !== null) {
        const pStr = formatSignedBpm(peakPulseDeltaBpm);
        subPartsHtml.push(`Peak <strong>${pStr} bpm</strong> vs your ${Math.round(restingBaseBpm)} bpm resting base`);
        subPartsText.push(`Peak ${pStr} bpm vs your ${Math.round(restingBaseBpm)} bpm resting base`);
      } else if (peakPulseDeltaBpm !== null) {
        const pStr = formatSignedBpm(peakPulseDeltaBpm);
        subPartsHtml.push(`Peak <strong>${pStr} bpm</strong>`);
        subPartsText.push(`Peak ${pStr} bpm`);
      }
      if (holdZones.length > 0) {
        const zWord = holdZones.length === 1 ? 'breath-hold zone' : 'breath-hold zones';
        subPartsHtml.push(`${holdZones.length} ${zWord}`);
        subPartsText.push(`${holdZones.length} ${zWord}`);
      } else if (breathMeasured) {
        subPartsHtml.push('0 breath-hold zones');
        subPartsText.push('0 breath-hold zones');
      } else {
        subPartsHtml.push('Breath: Unmeasured (no valid breath signal)');
        subPartsText.push('Breath: Unmeasured (no valid breath signal)');
      }
    } else {
      subPartsHtml.push('Camera off (keyboard-only)');
      subPartsText.push('Camera off (keyboard-only)');
    }
    const sublineHtml = subPartsHtml.join(' · ');
    const sublineText = subPartsText.join(' · ');

    // Insight 1: Timing Sequence
    let timingHtml;
    let timingText;
    if (!cameraUsed) {
      if (typos.length === 0) {
        timingHtml =
          'Zero typos recorded across this keyboard-only sprint. Enable local camera capture on your next sprint to align breath cadence against typing speed.';
        timingText = timingHtml;
      } else {
        const tWord = typos.length === 1 ? 'typo' : 'typos';
        timingHtml = `<strong>${typos.length} ${tWord}</strong> recorded in keyboard-only mode. Enable local camera capture next sprint to check whether breath-holding precedes typos.`;
        timingText = `${typos.length} ${tWord} recorded in keyboard-only mode. Enable local camera capture next sprint to check whether breath-holding precedes typos.`;
      }
    } else if (holdZones.length === 0 && tensionCues.length > 0) {
      const cue = tensionCues[0];
      const pulseClause =
        cue.peakPulseDeltaBpm !== null ? ` with pulse at ${formatSignedBpm(cue.peakPulseDeltaBpm)} bpm` : '';
      timingHtml = `<strong>${tensionCues.length} short tension ${tensionCues.length === 1 ? 'cue' : 'cues'}</strong> (${cue.durationSec.toFixed(1)}s${pulseClause}) occurred without crossing the full ${holdThreshLabel}s breath-hold threshold.`;
      timingText = `${tensionCues.length} short tension ${tensionCues.length === 1 ? 'cue' : 'cues'} (${cue.durationSec.toFixed(1)}s${pulseClause}) occurred without crossing the full ${holdThreshLabel}s breath-hold threshold.`;
    } else if (holdZones.length === 0) {
      if (!breathMeasured) {
        timingHtml =
          validBreathCount > 0 && breathCoverageRatio > 0
            ? `Breath signal was unmeasured across most of the sprint (<strong>${coveragePct}% valid signal</strong>, ${validCovSecStr}/${totalDurStr}s), so breath-hold timing could not be evaluated.`
            : 'No valid breath signal locked during this sprint (unmeasured). Stay seated through the 30s chest warm-up on the next sprint to track breath-hold timing.';
        timingText =
          validBreathCount > 0 && breathCoverageRatio > 0
            ? `Breath signal was unmeasured across most of the sprint (${coveragePct}% valid signal, ${validCovSecStr}/${totalDurStr}s), so breath-hold timing could not be evaluated.`
            : 'No valid breath signal locked during this sprint (unmeasured). Stay seated through the 30s chest warm-up on the next sprint to track breath-hold timing.';
      } else if (!hasFullBreathCoverage) {
        timingHtml = `Valid breath trace covered <strong>${coveragePct}% of the sprint</strong> (${validCovSecStr}/${totalDurStr}s) with zero breath-hold zones detected in that span.`;
        timingText = `Valid breath trace covered ${coveragePct}% of the sprint (${validCovSecStr}/${totalDurStr}s) with zero breath-hold zones detected in that span.`;
      } else if (typos.length === 0) {
        timingHtml =
          'Zero breath-hold zones and zero typos — breathing trace stayed smooth from start to finish.';
        timingText = timingHtml;
      } else {
        const tWord = typos.length === 1 ? 'typo' : 'typos';
        timingHtml = `Zero breath-hold zones detected; <strong>${typos.length} isolated ${tWord}</strong> occurred while breathing trace stayed steady.`;
        timingText = `Zero breath-hold zones detected; ${typos.length} isolated ${tWord} occurred while breathing trace stayed steady.`;
      }
    } else if (timingSequence.matchedHolds > 0) {
      const leadRange =
        minLeadSec === maxLeadSec
          ? `${minLeadSec.toFixed(1)}s`
          : `${minLeadSec.toFixed(1)}–${maxLeadSec.toFixed(1)}s`;
      const subj = timingSequence.matchedHolds > 1 ? 'Typo clusters' : typosInPrimaryHold.length > 1 ? 'The typo cluster' : 'The typo';
      const pulseClause = primaryPeakPulse
        ? ` — pulse peaked at ${formatSignedBpm(primaryPeakPulse.deltaBpm)} bpm at ${primaryPeakPulse.t.toFixed(1)}s`
        : '';
      timingHtml = `${subj} began <strong>${leadRange} after</strong> breathing trace flattened${pulseClause}.`;
      timingText = `${subj} began ${leadRange} after breathing trace flattened${pulseClause}.`;
    } else {
      const zWord = holdZones.length === 1 ? 'breath-hold zone' : 'breath-hold zones';
      const outsideNote =
        typos.length > 0
          ? `; ${typos.length} ${typos.length === 1 ? 'typo' : 'typos'} occurred outside hold windows`
          : '';
      timingHtml = `<strong>${holdZones.length} ${zWord}</strong> (longest ${primaryHold.durationSec.toFixed(1)}s) occurred with zero typos during the hold${outsideNote}.`;
      timingText = `${holdZones.length} ${zWord} (longest ${primaryHold.durationSec.toFixed(1)}s) occurred with zero typos during the hold${outsideNote}.`;
    }

    // Insight 2: Exhale Reset
    let exhaleHtml;
    let exhaleText;
    if (!cameraUsed) {
      exhaleHtml =
        'Camera was off for this sprint, so chest breathing and exhale resets were not tracked. Click Enable Camera anytime to calibrate your personal resting baseline.';
      exhaleText = exhaleHtml;
    } else if (holdZones.length === 0 && tensionCues.length > 0) {
      const cue = tensionCues[0];
      const clearLabel =
        cue.clearedBy === 'live_exhale'
          ? 'Exhale auto-clear'
          : cue.clearedBy === 'keyboard_fallback'
            ? 'Manual clear (Shift+Space)'
            : cue.clearedBy === 'breath_resumed'
              ? 'resumed breathing'
              : 'session end';
      exhaleHtml = `Short tension cue (${cue.durationSec.toFixed(1)}s, below the ${holdThreshLabel}s hold threshold) cleared at <strong>${cue.end.toFixed(1)}s</strong> via ${escapeHtml(clearLabel)}.`;
      exhaleText = `Short tension cue (${cue.durationSec.toFixed(1)}s, below the ${holdThreshLabel}s hold threshold) cleared at ${cue.end.toFixed(1)}s via ${clearLabel}.`;
    } else if (holdZones.length === 0) {
      if (!breathMeasured) {
        exhaleHtml =
          'Breath was unmeasured during this sprint (Keyboard-only · Breath Unmeasured fallback), so breath-holds and exhale resets could not be evaluated.';
        exhaleText = exhaleHtml;
      } else if (exhaleResets.length > 0) {
        const lastReset = exhaleResets[exhaleResets.length - 1];
        const tag = lastReset.reason === 'keyboard_fallback' ? 'Manual clear' : 'Exhale auto-clear';
        exhaleHtml = `An exhale reset (${tag}) occurred at <strong>${lastReset.t.toFixed(1)}s</strong> before any hold crossed the ${holdThreshLabel}s threshold.`;
        exhaleText = `An exhale reset (${tag}) occurred at ${lastReset.t.toFixed(1)}s before any hold crossed the ${holdThreshLabel}s threshold.`;
      } else if (peakPulseDeltaBpm !== null && restingBaseBpm !== null) {
        const pStr = formatSignedBpm(peakPulseDeltaBpm);
        exhaleHtml = `No breath-hold crossed the ${holdThreshLabel}s threshold, so no exhale reset was needed. Peak pulse stayed at <strong>${pStr} bpm</strong> vs your ${Math.round(restingBaseBpm)} bpm resting base.`;
        exhaleText = `No breath-hold crossed the ${holdThreshLabel}s threshold, so no exhale reset was needed. Peak pulse stayed at ${pStr} bpm vs your ${Math.round(restingBaseBpm)} bpm resting base.`;
      } else {
        exhaleHtml =
          `No breath-hold crossed the ${holdThreshLabel}s threshold during this sprint, so no exhale reset was needed.`;
        exhaleText = exhaleHtml;
      }
    } else if (clearedHold && clearedHold.clearedBy === 'live_exhale') {
      const wpmNote = !speedWithheld && postExhaleWpm !== null ? `; subsequent typing pace reached ${postExhaleWpm} wpm` : '';
      if (
        clearedHold.settleSec !== null &&
        primaryPeakPulse &&
        settledDeltaBpm !== null &&
        primaryPeakPulse.deltaBpm > settledDeltaBpm
      ) {
        const fromStr = formatSignedBpm(primaryPeakPulse.deltaBpm);
        const toStr = formatSignedBpm(settledDeltaBpm);
        exhaleHtml = `Exhale auto-clear detected at <strong>${clearedHold.end.toFixed(1)}s</strong>; pulse moved from <strong>${fromStr}</strong> to <strong>${toStr} bpm</strong> over the next ${clearedHold.settleSec.toFixed(1)}s${wpmNote}.`;
        exhaleText = `Exhale auto-clear detected at ${clearedHold.end.toFixed(1)}s; pulse moved from ${fromStr} to ${toStr} bpm over the next ${clearedHold.settleSec.toFixed(1)}s${wpmNote}.`;
      } else {
        exhaleHtml = `Exhale auto-clear detected at <strong>${clearedHold.end.toFixed(1)}s</strong>, clearing the ${clearedHold.durationSec.toFixed(1)}s breath-hold automatically${wpmNote}.`;
        exhaleText = `Exhale auto-clear detected at ${clearedHold.end.toFixed(1)}s, clearing the ${clearedHold.durationSec.toFixed(1)}s breath-hold automatically${wpmNote}.`;
      }
    } else if (clearedHold && clearedHold.clearedBy === 'keyboard_fallback') {
      const settleNote =
        clearedHold.settleSec !== null ? ` (pulse settled in ${clearedHold.settleSec.toFixed(1)}s)` : '';
      exhaleHtml = `Manual clear (<code>Shift+Space</code>) cleared the ${clearedHold.durationSec.toFixed(1)}s breath-hold at <strong>${clearedHold.end.toFixed(1)}s</strong>${settleNote}.`;
      exhaleText = `Manual clear (Shift+Space) cleared the ${clearedHold.durationSec.toFixed(1)}s breath-hold at ${clearedHold.end.toFixed(1)}s${settleNote}.`;
    } else if (clearedHold && clearedHold.clearedBy === 'breath_resumed') {
      exhaleHtml = `Breathing oscillation resumed at <strong>${clearedHold.end.toFixed(1)}s</strong> after a ${clearedHold.durationSec.toFixed(1)}s flat trace (without a distinct steep exhale).`;
      exhaleText = `Breathing oscillation resumed at ${clearedHold.end.toFixed(1)}s after a ${clearedHold.durationSec.toFixed(1)}s flat trace (without a distinct steep exhale).`;
    } else if (clearedHold && clearedHold.clearedBy === 'camera_stopped') {
      exhaleHtml = `Camera was stopped at <strong>${clearedHold.end.toFixed(1)}s</strong> during a ${clearedHold.durationSec.toFixed(1)}s breath-hold.`;
      exhaleText = `Camera was stopped at ${clearedHold.end.toFixed(1)}s during a ${clearedHold.durationSec.toFixed(1)}s breath-hold.`;
    } else if (
      clearedHold &&
      (clearedHold.clearedBy === 'signal_lost' ||
        clearedHold.clearedBy === 'signal_gap' ||
        clearedHold.clearedBy === 'framing_lost')
    ) {
      exhaleHtml = `Hold ended at <strong>${clearedHold.end.toFixed(1)}s</strong> when chest signal tracking paused (${clearedHold.durationSec.toFixed(1)}s recorded).`;
      exhaleText = `Hold ended at ${clearedHold.end.toFixed(1)}s when chest signal tracking paused (${clearedHold.durationSec.toFixed(1)}s recorded).`;
    } else {
      exhaleHtml = `Breath stayed flat through sprint end (${primaryHold.durationSec.toFixed(1)}s). Take one unhurried exhale before starting the next sprint.`;
      exhaleText = exhaleHtml;
    }

    // Insight 3: Visual Comfort
    let blinkHtml;
    let blinkText;
    if (!cameraUsed) {
      blinkHtml =
        'Blink cadence is tracked only when local camera capture is active. Take a brief look-away pause if your eyes feel dry before the next sprint.';
      blinkText = blinkHtml;
    } else if (blinkRatePerMin === null) {
      if (blinks.length === 0) {
        blinkHtml =
          'No blink events were captured during this sprint. Keep soft front lighting on your face for steady blink tracking.';
        blinkText = blinkHtml;
      } else {
        const bWord = blinks.length === 1 ? 'blink' : 'blinks';
        blinkHtml = `<strong>${blinks.length} ${bWord}</strong> recorded, but continuous blink observation was too brief (&lt; 8s) to compute a reliable sprint blink rate.`;
        blinkText = `${blinks.length} ${bWord} recorded, but continuous blink observation was too brief (< 8s) to compute a reliable sprint blink rate.`;
      }
    } else {
      const ratePartHtml = `Average <strong>${blinkRatePerMin.toFixed(1)} blinks/min</strong>`;
      const ratePartText = `Average ${blinkRatePerMin.toFixed(1)} blinks/min`;
      if (blinkGaps.length === 0) {
        blinkHtml = `${ratePartHtml} with zero blink gaps over 8s — comfortable visual cadence across the sprint.`;
        blinkText = `${ratePartText} with zero blink gaps over 8s — comfortable visual cadence across the sprint.`;
      } else {
        const longestGap = blinkGaps.reduce((best, cur) =>
          cur.durationSec > best.durationSec ? cur : best
        );
        const gapCountLabel = blinkGaps.length === 1 ? 'one' : String(blinkGaps.length);
        const gapWord = blinkGaps.length === 1 ? 'stare gap' : 'stare gaps';
        blinkHtml = `${ratePartHtml} with ${gapCountLabel} ${gapWord} (longest <strong>${longestGap.durationSec.toFixed(1)}s</strong>). Consider a brief look-away pause before the next sprint.`;
        blinkText = `${ratePartText} with ${gapCountLabel} ${gapWord} (longest ${longestGap.durationSec.toFixed(1)}s). Consider a brief look-away pause before the next sprint.`;
      }
    }

    let callout = null;
    if (cameraUsed && primaryHold) {
      const rows = [
        {
          t: `${primaryHold.start.toFixed(1)}s`,
          text: `breathing trace flattens (${primaryHold.durationSec.toFixed(1)}s)`,
          color: '#af751b',
        },
      ];
      if (typosInPrimaryHold.length > 0) {
        const firstT = typosInPrimaryHold[0].t;
        const preWpm = sampleSeriesAt(wpmSamples, Math.max(0, primaryHold.start - 1.0), 'wpm');
        const holdWpmValues = wpmSamples
          .filter((s) => s.t >= primaryHold.start && s.t <= primaryHold.end)
          .map((s) => s.wpm);
        const minHoldWpm = holdWpmValues.length ? Math.min(...holdWpmValues) : typosInPrimaryHold[0].wpm;
        const wpmDrop =
          preWpm !== null && minHoldWpm !== null && Math.round(preWpm) > Math.round(minHoldWpm) + 3
            ? ` · WPM ${Math.round(preWpm)} → ${Math.round(minHoldWpm)}`
            : '';
        rows.push({
          t: `${firstT.toFixed(1)}s`,
          text: `${typosInPrimaryHold.length} ${typosInPrimaryHold.length === 1 ? 'typo' : 'typos'}${wpmDrop}`,
          color: '#e33a22',
        });
      } else {
        rows.push({
          t: `${primaryHold.end.toFixed(1)}s`,
          text: '0 typos during hold',
          color: '#838280',
        });
      }
      if (primaryPeakPulse) {
        rows.push({
          t: `${primaryPeakPulse.t.toFixed(1)}s`,
          text: `Pulse peak ${formatSignedBpm(primaryPeakPulse.deltaBpm)} bpm`,
          color: '#1c1b1a',
        });
      }
      if (primaryHold.clearedBy === 'live_exhale') {
        rows.push({
          t: `${primaryHold.end.toFixed(1)}s`,
          text:
            primaryHold.settleSec !== null
              ? `Exhale → settles ${primaryHold.settleSec.toFixed(1)}s`
              : 'Exhale cleared hold',
          color: '#224228',
        });
      } else if (primaryHold.clearedBy === 'keyboard_fallback') {
        rows.push({
          t: `${primaryHold.end.toFixed(1)}s`,
          text: 'Shift+Space cleared hold',
          color: '#224228',
        });
      } else if (primaryHold.clearedBy === 'breath_resumed') {
        rows.push({
          t: `${primaryHold.end.toFixed(1)}s`,
          text: 'Breathing resumed',
          color: '#838280',
        });
      } else if (primaryHold.clearedBy === 'camera_stopped') {
        rows.push({
          t: `${primaryHold.end.toFixed(1)}s`,
          text: 'Stopped during hold',
          color: '#838280',
        });
      } else {
        rows.push({
          t: `${primaryHold.end.toFixed(1)}s`,
          text: 'Hold active at sprint end',
          color: '#af751b',
        });
      }
      callout = {
        anchorTimeSec: primaryHold.start,
        rows,
      };
    }

    const initialScrubTimeSec = primaryFirstTypo
      ? primaryFirstTypo.t
      : primaryHold
        ? primaryHold.start
        : typos.length > 0
          ? typos[0].t
          : +(durationSec * 0.5).toFixed(1);

    const evalWpm = (t) => sampleSeriesAt(wpmSamples, t, 'wpm', 15.0);
    const evalPulseDelta = (t) => sampleSeriesAt(pulseDeltaSamples, t, 'deltaBpm', 6.0);
    const evalBreath = (t) => sampleSeriesAt(breathTrace, t, 'norm', 1.5);
    const findHoldZone = (t) => holdZones.find((z) => t >= z.start && t <= z.end) || null;
    const isInHoldZone = (t) => Boolean(findHoldZone(t));

    const breathRateBpm =
      cameraUsed && typeof exp.breathRateBpm === 'number' && Number.isFinite(exp.breathRateBpm)
        ? +exp.breathRateBpm.toFixed(1)
        : cameraUsed && typeof typ.breathRateBpm === 'number' && Number.isFinite(typ.breathRateBpm)
          ? +typ.breathRateBpm.toFixed(1)
          : null;

    return {
      isPreview: false,
      isFallback,
      mode,
      modeLabel,
      langLabel: typ.langLabel || modeLabel,
      passageText: typeof typ.passageText === 'string' ? typ.passageText : '',
      keyTimeline,
      hasMultiCharBurst,
      speedWithheld,
      speedWithheldReason,
      cameraUsed,
      fps: typeof exp.sdkTelemetry?.sustainedFps === 'number'
        ? Math.round(exp.sdkTelemetry.sustainedFps)
        : typeof typ.fps === 'number'
          ? Math.round(typ.fps)
          : null,
      durationSec,
      actualDurationSec,
      breathValidCoverageSec: +breathValidCoverageSec.toFixed(1),
      breathCoverageRatio: +breathCoverageRatio.toFixed(3),
      breathMeasured,
      breathHoldThresholdSec,
      breathRateBpm,
      restingBaseBpm,
      peakPulseDeltaBpm,
      finalWpm,
      finalAcc,
      blinkRatePerMin,
      wpmSamples,
      pulseDeltaSamples,
      breathTrace,
      holdZones,
      tensionCues,
      exhaleResets,
      typos,
      blinks,
      blinkGaps,
      timingSequence,
      headlineHtml,
      headlineText,
      sublineHtml,
      sublineText,
      callout,
      insights: {
        timingHtml,
        timingText,
        exhaleHtml,
        exhaleText,
        blinkHtml,
        blinkText,
      },
      initialScrubTimeSec: Math.max(0, Math.min(durationSec, initialScrubTimeSec)),
      evalWpm,
      evalPulseDelta,
      evalBreath,
      findHoldZone,
      isInHoldZone,
    };
  }

  /* ========================================================================
     Custom Code & git diff Parser + Tab/Indent Normalizer (RAM only)
     ======================================================================== */
  const CUSTOM_CODE_EXAMPLES = Object.freeze({
    typescript: [
      'diff --git a/src/cadence.ts b/src/cadence.ts',
      'index 4a1b9c2..9e7f3a1 100644',
      '--- a/src/cadence.ts',
      '+++ b/src/cadence.ts',
      '@@ -40,6 +40,8 @@ export function scoreWindow(frames: Frame[]): number {',
      '-  const ok = frames.filter(f => f.valid);',
      '+  const stable = frames.filter((f) => f.ok && f.deltaMs <= 42);',
      '+\tif (stable.length === 0) return 0;',
      '+\treturn Math.round(stable.reduce((sum, f) => sum + f.wpm, 0) / stable.length);',
      ' }',
    ].join('\n'),
    python: [
      'def normalize_spans(rows: list[tuple[int, float]]) -> dict[str, float]:',
      '\tif not rows:',
      '\t\treturn {"count": 0.0, "avg": 0.0}',
      '\ttotal = sum(val for _, val in rows if val >= 0.0)',
      '\treturn {"count": float(len(rows)), "avg": round(total / len(rows), 2)}',
    ].join('\n'),
    rust: [
      'fn summarize_rates(samples: &[f64], limit: f64) -> Option<f64> {',
      '\tlet valid: Vec<f64> = samples.iter().copied().filter(|&v| v >= 0.0 && v <= limit).collect();',
      '\tif valid.is_empty() { return None; }',
      '\tSome(valid.iter().sum::<f64>() / valid.len() as f64)',
      '}',
    ].join('\n'),
    sql: [
      'WITH clean_runs AS (',
      '\tSELECT sprint_id, wpm::numeric AS rate, tags[1] AS primary_tag',
      '\tFROM cadence_runs',
      "\tWHERE typos <= 2 AND mode IN ('code', 'custom')",
      ')',
      'SELECT primary_tag, ROUND(AVG(rate), 1) AS avg_rate FROM clean_runs GROUP BY primary_tag;',
    ].join('\n'),
  });

  function normalizeCodeLine(rawLine, tabWidth = 2) {
    const raw = String(rawLine ?? '').replace(/\r/g, '');
    const spaces = ' '.repeat(Math.max(1, Math.min(8, Math.floor(tabWidth) || 2)));
    let text = '';
    const origColMap = [];
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (ch === '\t') {
        for (let k = 0; k < spaces.length; k++) {
          text += ' ';
          origColMap.push(i + 1);
        }
      } else {
        text += ch;
        origColMap.push(i + 1);
      }
    }
    text = text.replace(/[ \t]+$/, '');
    origColMap.length = text.length;
    let leadingSpaces = 0;
    while (leadingSpaces < text.length && text[leadingSpaces] === ' ') {
      leadingSpaces += 1;
    }
    return {
      rawText: raw,
      text,
      origColMap,
      leadingSpaces,
    };
  }

  function isGitDiffHeaderLine(line) {
    return (
      /^diff --git\s/.test(line) ||
      /^index\s+[0-9a-f]+\.\.[0-9a-f]+/i.test(line) ||
      /^---\s/.test(line) ||
      /^\+\+\+\s/.test(line) ||
      /^(old mode|new mode|deleted file mode|new file mode|rename from|rename to|similarity index|dissimilarity index|Binary files)\b/.test(line) ||
      /^\\\s+No newline at end of file/.test(line)
    );
  }

  function parsePastedCodeOrDiff(rawInput, tabWidth = 2) {
    const normalizedRaw = String(rawInput ?? '').replace(/\r\n?/g, '\n');
    const rawLines = normalizedRaw.split('\n');
    const hasDiffGit = rawLines.some((l) => /^diff --git\s/.test(l));
    const hasHunk = rawLines.some((l) => /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/.test(l));
    const hasUnifiedHeaders = rawLines.some((l) => /^---\s/.test(l)) && rawLines.some((l) => /^\+\+\+\s/.test(l));
    const isGitDiff = Boolean(hasDiffGit || hasHunk || hasUnifiedHeaders);

    const parsedLines = [];
    let strippedHeaderCount = 0;
    let strippedDeletedCount = 0;

    if (isGitDiff) {
      let inHunk = false;
      let oldRemaining = 0;
      let newRemaining = 0;
      let newLineNo = 1;
      for (const line of rawLines) {
        if (/^diff --git\s/.test(line)) {
          inHunk = false;
          oldRemaining = 0;
          newRemaining = 0;
          strippedHeaderCount += 1;
          continue;
        }
        if (/^\\\s+No newline at end of file/.test(line)) {
          strippedHeaderCount += 1;
          continue;
        }
        const hunkMatch = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
        if (hunkMatch) {
          inHunk = true;
          oldRemaining = hunkMatch[2] !== undefined ? parseInt(hunkMatch[2], 10) : 1;
          newRemaining = hunkMatch[4] !== undefined ? parseInt(hunkMatch[4], 10) : 1;
          newLineNo = Math.max(1, parseInt(hunkMatch[3], 10) || 1);
          strippedHeaderCount += 1;
          continue;
        }
        const hunkDone = inHunk && oldRemaining <= 0 && newRemaining <= 0;
        if ((!inHunk || hunkDone) && isGitDiffHeaderLine(line)) {
          inHunk = false;
          oldRemaining = 0;
          newRemaining = 0;
          strippedHeaderCount += 1;
          continue;
        }
        if (inHunk) {
          if (line.startsWith('-')) {
            strippedDeletedCount += 1;
            if (oldRemaining > 0) oldRemaining -= 1;
            continue;
          }
          if (line.startsWith('+')) {
            const contentRaw = line.slice(1);
            const norm = normalizeCodeLine(contentRaw, tabWidth);
            if (norm.text.trim().length > 0) {
              parsedLines.push({
                index: parsedLines.length,
                lineNumber: newLineNo,
                sourceType: 'added',
                ...norm,
              });
            }
            newLineNo += 1;
            if (newRemaining > 0) newRemaining -= 1;
            continue;
          }
          if (line.startsWith(' ')) {
            const contentRaw = line.slice(1);
            const norm = normalizeCodeLine(contentRaw, tabWidth);
            if (norm.text.trim().length > 0) {
              parsedLines.push({
                index: parsedLines.length,
                lineNumber: newLineNo,
                sourceType: 'context',
                ...norm,
              });
            }
            newLineNo += 1;
            if (oldRemaining > 0) oldRemaining -= 1;
            if (newRemaining > 0) newRemaining -= 1;
            continue;
          }
          continue;
        }
        if (line.startsWith('-') && !/^---\s/.test(line)) {
          strippedDeletedCount += 1;
          continue;
        }
        if (line.startsWith('+') && !/^\+\+\+\s/.test(line)) {
          const contentRaw = line.slice(1);
          const norm = normalizeCodeLine(contentRaw, tabWidth);
          if (norm.text.trim().length > 0) {
            parsedLines.push({
              index: parsedLines.length,
              lineNumber: newLineNo,
              sourceType: 'added',
              ...norm,
            });
          }
          newLineNo += 1;
        }
      }
      const addedIndices = parsedLines.filter((l) => l.sourceType === 'added').map((l) => l.index);
      const preferred = addedIndices.length > 0 ? addedIndices : parsedLines.map((l) => l.index);
      const defaultSelectedIndices = preferred.slice(0, Math.min(3, preferred.length));
      return {
        isGitDiff: true,
        lines: parsedLines,
        addedCount: addedIndices.length,
        strippedHeaderCount,
        strippedDeletedCount,
        defaultSelectedIndices,
      };
    }

    for (let i = 0; i < rawLines.length; i++) {
      const norm = normalizeCodeLine(rawLines[i], tabWidth);
      if (norm.text.trim().length === 0) continue;
      parsedLines.push({
        index: parsedLines.length,
        lineNumber: i + 1,
        sourceType: 'code',
        ...norm,
      });
    }
    const defaultSelectedIndices = parsedLines.map((l) => l.index);
    return {
      isGitDiff: false,
      lines: parsedLines,
      addedCount: 0,
      strippedHeaderCount: 0,
      strippedDeletedCount: 0,
      defaultSelectedIndices,
    };
  }

  function buildSelectedCustomCodeText(parsed, selectedIndices = null) {
    if (!parsed || !Array.isArray(parsed.lines) || parsed.lines.length === 0) {
      return { text: '', lines: [], lineNumbers: [] };
    }
    const chosenSet =
      Array.isArray(selectedIndices) && selectedIndices.length > 0
        ? new Set(selectedIndices)
        : new Set(parsed.defaultSelectedIndices || parsed.lines.map((l) => l.index));
    const chosen = parsed.lines.filter((l) => chosenSet.has(l.index));
    const finalLines = chosen.length > 0 ? chosen : parsed.lines.slice(0, Math.min(3, parsed.lines.length));
    return {
      text: finalLines.map((l) => l.text).join('\n').slice(0, 1200),
      lines: finalLines,
      lineNumbers: finalLines.map((l) => l.lineNumber),
    };
  }

  /* ========================================================================
     Personal Syntax-Weakness Analysis, Multi-Language Drills & Strict Pattern JSON
     (Strictly privacy-safe: schemaVersion + integer counts + optional integer progression)
     ======================================================================== */
  const SYNTAX_CATEGORY_KEYS = Object.freeze([
    'parentheses',
    'braces',
    'brackets',
    'arrows_ops',
    'colons_semicolons',
    'quotes',
  ]);
  const SYNTAX_CATEGORY_SET = new Set(SYNTAX_CATEGORY_KEYS);
  const PATTERN_LANGUAGES = Object.freeze(['typescript', 'python', 'rust', 'sql']);
  const PATTERN_LANGUAGE_SET = new Set(PATTERN_LANGUAGES);
  const PATTERN_LANGUAGE_LABELS = Object.freeze({
    typescript: 'TypeScript',
    python: 'Python',
    rust: 'Rust',
    sql: 'SQL',
  });
  const PATTERN_DEPTHS = Object.freeze(['standard', 'deep']);
  const PATTERN_DEPTH_SET = new Set(PATTERN_DEPTHS);
  const PATTERN_SCHEMA_VERSION = 1;
  const MAX_PROGRESSION_RUNS = 8;
  const MAX_WITHHELD_PROMPT_KEYS = 192;
  const MIN_RECOMMEND_OPPORTUNITIES = 3;
  const MIN_RECOMMEND_TYPOS = 2;

  const SYNTAX_CATEGORY_META = Object.freeze({
    parentheses: Object.freeze({ label: 'Parentheses', shortLabel: 'Parens', symbols: '()' }),
    braces: Object.freeze({ label: 'Braces', shortLabel: 'Braces', symbols: '{}' }),
    brackets: Object.freeze({ label: 'Brackets', shortLabel: 'Brackets', symbols: '[]' }),
    arrows_ops: Object.freeze({ label: 'Arrows & Ops', shortLabel: 'Arrows & Ops', symbols: '=> -> <= >=' }),
    colons_semicolons: Object.freeze({ label: 'Colons & Semicolons', shortLabel: 'Colons & Semis', symbols: ': ;' }),
    quotes: Object.freeze({ label: 'Quotes', shortLabel: 'Quotes', symbols: '"" \'\' ``' }),
  });

  const MULTI_LANG_DRILL_BANK = Object.freeze({
    parentheses: Object.freeze({
      typescript: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'const score = clamp(Math.round((raw + bias) * scale(rate)), 0, 100);',
            'return formatRow(parseKey(line.trim()), (idx + 1), getLabel(mode));',
            'const avg = sum(values.map((v) => Math.max(0, (v - min)))) / len;',
            'if (isReady(state) && (hasToken(user) || isLocal(host))) run(job);',
            'emit(buildEvent(now(), (step + 1), normalize(input.slice(0, 8))));',
            'const pair = zip(keys.filter((k) => ok(k)), vals.map((v) => fix(v)));',
          ]),
          unseen: Object.freeze([
            'const delta = round(Math.abs((nextVal - prevVal) / Math.max(1, base)));',
            'return checkSpan(sliceRun(log, (start + 1)), verify(total(items)));',
            'const peak = Math.max(0, calcRate(count(hits), Math.max(1, span)));',
            'const gap = Math.min(cap, computeLead(parseTime(a), (endSec - startSec)));',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'const norm = clamp(scale(Math.round((raw(x) + offset(y)) / Math.max(1, span(z)))), 0, 100);',
            'return mapRow(filterSpan(rows.map((r) => parseItem(r.trim())), (item) => ok(item)));',
            'const pace = Math.round(avg(ticks.filter((t) => valid(t)).map((t) => rate(t, base(t)))));',
            'if (verify(checkWindow(start(a), end(b))) && (canRun(cfg) || hasScope(mode(user)))) go();',
            'emit(wrap(buildTrace(now(), slice(items, (lo + 1), Math.min(hi, len(items))))));',
            'const out = reduce(zip(left.map((v) => clean(v)), right.map((v) => clamp(v, 0, 9))));',
          ]),
          unseen: Object.freeze([
            'const drift = round(Math.abs(mean(vals.map((v) => (v - base(v)))) / Math.max(1, count(vals))));',
            'return scoreLine(extract(slice(buf, (start + 1), end(buf))), verify(sum(hits)));',
            'const peak = Math.max(0, round(ratio(count(ok(runs)), Math.max(1, total(runs)))));',
            'const lead = Math.min(maxSec, calcGap(first(holds), Math.max(0, typoTime(last(err)))));',
          ]),
        }),
      }),
      python: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'score = clamp(round((raw + bias) * scale(rate)), 0, 100)',
            'return format_row(parse_key(line.strip()), (idx + 1), get_label(mode))',
            'avg = sum(max(0, (val - low)) for val in values) / max(1, len(values))',
            'if is_ready(state) and (has_token(user) or is_local(host)): run(job)',
            'emit(build_event(now(), (step + 1), normalize(text.strip())))',
            'pairs = list(zip(filter(is_ok, keys), map(clean_val, vals)))',
          ]),
          unseen: Object.freeze([
            'delta = round(abs((next_val - prev_val) / max(1, base)), 2)',
            'return check_span(slice_run(log, (start + 1)), verify(total(items)))',
            'peak = max(0, calc_rate(count(hits), max(1, len(span))))',
            'gap = min(cap, compute_lead(parse_sec(a), (end_sec - start_sec)))',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'norm = clamp(round((raw(x) + offset(y)) / max(1, span(z))), 0, 100)',
            'return map_row(list(filter(ok, map(parse_item, clean_rows(rows)))))',
            'pace = round(mean(list(map(lambda t: rate(t, base(t)), valid(ticks)))))',
            'if verify(check_win(start(a), end(b))) and (can_run(cfg) or has_scope(user)): go()',
            'emit(wrap(build_trace(now(), slice_items(items, (lo + 1), min(hi, len(items))))))',
            'out = list(zip(map(clean, left(rows)), map(lambda v: clamp(v, 0, 9), right(rows))))',
          ]),
          unseen: Object.freeze([
            'drift = round(abs(mean(list(map(delta, vals))) / max(1, count(vals))), 2)',
            'return score_line(extract(slice_buf(buf, (start + 1))), verify(sum(hits)))',
            'peak = max(0, round(ratio(count(ok(runs)), max(1, total(runs))), 1))',
            'lead = min(max_sec, calc_gap(first(holds), max(0, typo_time(last(err)))))',
          ]),
        }),
      }),
      rust: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'let score = clamp(((raw + bias) * scale(rate)).round(), (0.0, 100.0));',
            'return format_row(parse_key(line.trim()), (idx + 1), label(mode));',
            'let avg = sum(values.iter().map(|v| (v - low).max(0.0))) / len.max(1);',
            'if is_ready(state) && (has_token(user) || is_local(host)) { run(job); }',
            'emit(build_event(now(), (step + 1), normalize(input.trim())));',
            'let pairs = zip(filter_ok(keys), map_clean(vals)).collect();',
          ]),
          unseen: Object.freeze([
            'let delta = round_to(((next_val - prev_val).abs() / base.max(1.0)), 2);',
            'return check_span(slice_run(log, (start + 1)), verify(total(items)));',
            'let peak = calc_rate(count(hits), span.max(1)).max(0.0);',
            'let gap = compute_lead(parse_sec(a), (end_sec - start_sec)).min(cap);',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'let norm = clamp(scale(((raw(x) + offset(y)) / span(z).max(1.0)).round()), (0.0, 100.0));',
            'return map_row(filter_span(parse_all(rows.iter().map(|r| clean(r))), ok));',
            'let pace = mean(ticks.iter().filter(|t| valid(t)).map(|t| rate(t, base(t)))).round();',
            'if verify(check_win(start(a), end(b))) && (can_run(cfg) || has_scope(mode(u))) { go(); }',
            'emit(wrap(build_trace(now(), slice(items, (lo + 1), hi.min(len(items))))));',
            'let out = fold_pairs(zip(clean_all(left), clamp_all(right, (0, 9))));',
          ]),
          unseen: Object.freeze([
            'let drift = round_to((mean(deltas(vals)).abs() / count(vals).max(1) as f64), 2);',
            'return score_line(extract(slice_buf(buf, (start + 1))), verify(sum(hits)));',
            'let peak = ratio(count(ok(runs)), total(runs).max(1)).round().max(0.0);',
            'let lead = calc_gap(first(holds), typo_time(last(err)).max(0.0)).min(max_sec);',
          ]),
        }),
      }),
      sql: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'SELECT ROUND(AVG((wpm + bias) * COALESCE(scale, 1)), 1) FROM runs WHERE (typos <= 2);',
            'SELECT COALESCE(NULLIF(TRIM(tag), \'\'), LOWER(mode)) FROM sessions WHERE (ok = 1);',
            'SELECT MAX(0, ROUND(SUM(hits) / GREATEST(1, COUNT(id)), 2)) FROM check_runs;',
            'SELECT sprint_id FROM cadence WHERE (wpm >= 60 AND (typos = 0 OR acc >= 98));',
            'SELECT LEAST(100, GREATEST(0, ROUND((ok_cnt * 100.0) / GREATEST(1, total)))) FROM stats;',
            'SELECT CONCAT(UPPER(lang), \'-\', CAST(COUNT(DISTINCT(run_id)) AS TEXT)) FROM drills;',
          ]),
          unseen: Object.freeze([
            'SELECT ROUND(ABS((next_rate - prev_rate) / GREATEST(1, base_cnt)), 2) FROM checks;',
            'SELECT COALESCE(MIN(ROUND(lead_sec, 1)), 0) FROM holds WHERE (dur >= GREATEST(4, cap));',
            'SELECT GREATEST(0, ROUND(COUNT(hits) / GREATEST(1, SUM(span_len)), 2)) FROM logs;',
            'SELECT LEAST(cap, ABS(EXTRACT(EPOCH FROM (end_at - start_at)))) FROM sprints;',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'SELECT ROUND(GREATEST(0, LEAST(100, AVG((wpm + COALESCE(bias, 0)) / GREATEST(1, div)))), 1) FROM runs;',
            'SELECT COALESCE(LOWER(TRIM(NULLIF(tag, \'\'))), UPPER(SUBSTR(mode, 1, 4))) FROM sessions;',
            'SELECT sprint_id FROM runs WHERE (ok = 1 AND (ROUND(acc, 1) >= 97 OR (typos <= 1 AND wpm >= 65)));',
            'SELECT ROUND(SUM(GREATEST(0, (ok_cnt - err_cnt))) / GREATEST(1, COUNT(DISTINCT(run_id))), 2) FROM stats;',
            'SELECT CONCAT(LOWER(lang), \':\', CAST(ROUND(AVG(COALESCE(wpm, 0)), 1) AS TEXT)) FROM drills;',
            'SELECT MAX(COALESCE(ROUND(ABS(end_sec - start_sec), 1), 0)) FROM holds WHERE (dur >= LEAST(6, cap));',
          ]),
          unseen: Object.freeze([
            'SELECT ROUND(ABS(AVG(next_val - prev_val)) / GREATEST(1, COUNT(DISTINCT(id))), 2) FROM checks;',
            'SELECT COALESCE(ROUND(MIN(GREATEST(0, (typo_sec - hold_sec))), 1), 0) FROM overlaps;',
            'SELECT GREATEST(0, ROUND(SUM(CASE WHEN (err = 0) THEN 1 ELSE 0 END) / GREATEST(1, COUNT(id)), 2)) FROM runs;',
            'SELECT LEAST(max_sec, ROUND(ABS(COALESCE(end_sec, 0) - COALESCE(start_sec, 0)), 1)) FROM spans;',
          ]),
        }),
      }),
    }),
    braces: Object.freeze({
      typescript: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'const cfg = { mode: { strict: true }, retry: { max: 3, gap: 1 } };',
            'const { host, meta: { env, tag } } = { host: 1, meta: { env: 2, tag: 3 } };',
            'function pick({ id, range: { lo, hi } }) { return { id, span: { lo, hi } }; }',
            'const patch = { user: { role: 1 }, flags: { dry: true }, next: {} };',
            'for (const { key, val } of list) { out[key] = { raw: val, ok: true }; }',
            'const tree = { root: { left: { n: 1 }, right: { n: 2 } }, depth: 2 };',
          ]),
          unseen: Object.freeze([
            'const snap = { stats: { wpm: 72, acc: 98 }, drill: { step: 4 } };',
            'function wrap({ a, b }) { return { first: { a }, second: { b } }; }',
            'const plan = { phase: { id: 1 }, limits: { min: 2, max: 6 } };',
            'const state = { cam: { ok: true }, breath: { hold: 6, clear: 1 } };',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'const cfg = { io: { net: { local: true }, cam: { fps: 30 } }, ui: { theme: { id: 1 } } };',
            'function merge({ a: { x, y }, b: { z } }) { return { out: { pair: { x, y }, z } }; }',
            'const map = { root: { left: { leaf: { v: 1 } }, right: { leaf: { v: 2 } } } };',
            'const { run: { id, meta: { mode, cap } } } = { run: { id: 1, meta: { mode: 2, cap: 6 } } };',
            'for (const { id, info: { rate } } of rows) { acc[id] = { data: { rate, ok: true } }; }',
            'const diff = { before: { span: { s: 0, e: 6 } }, after: { span: { s: 0, e: 6 } } };',
          ]),
          unseen: Object.freeze([
            'const snap = { run: { stats: { wpm: 74, acc: 99 }, cue: { sec: 6 } }, ok: true };',
            'function pack({ k, v: { lo, hi } }) { return { item: { k, box: { lo, hi } } }; }',
            'const tree = { top: { mid: { low: { cnt: 4 } }, alt: { cnt: 1 } } };',
            'const opts = { bio: { pulse: { base: 64 }, breath: { thresh: 4 } }, ram: {} };',
          ]),
        }),
      }),
      python: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'cfg = {"mode": {"strict": True}, "retry": {"max": 3, "gap": 1}}',
            'node = {"id": 1, "meta": {"env": "local", "tag": "ram"}}',
            'patch = {"user": {"role": 1}, "flags": {"dry": True}, "next": {}}',
            'out = {k: {"raw": v, "ok": True} for k, v in items}',
            'tree = {"root": {"left": {"n": 1}, "right": {"n": 2}}, "depth": 2}',
            'msg = f"wpm={stats[\'wpm\']} acc={stats[\'acc\']} hold={cue[\'sec\']}"',
          ]),
          unseen: Object.freeze([
            'snap = {"stats": {"wpm": 72, "acc": 98}, "drill": {"step": 4}}',
            'plan = {"phase": {"id": 1}, "limits": {"min": 2, "max": 6}}',
            'state = {"cam": {"ok": True}, "breath": {"hold": 6, "clear": 1}}',
            'row = {"first": {"a": 1}, "second": {"b": 2}, "meta": {"ok": True}}',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'cfg = {"io": {"net": {"local": True}, "cam": {"fps": 30}}, "ui": {"id": 1}}',
            'tree = {"root": {"left": {"leaf": {"v": 1}}, "right": {"leaf": {"v": 2}}}}',
            'out = {k: {"data": {"rate": v, "meta": {"ok": True}}} for k, v in rows}',
            'diff = {"before": {"span": {"s": 0, "e": 6}}, "after": {"span": {"s": 0, "e": 6}}}',
            'fmt = f"{run[\'id\']}:{run[\'wpm\']}:{meta[\'lang\']}:{meta[\'depth\']}"',
            'box = {"a": {"b": {"c": 1}}, "d": {"e": {"f": 2}}}',
          ]),
          unseen: Object.freeze([
            'snap = {"run": {"stats": {"wpm": 74, "acc": 99}, "cue": {"sec": 6}}, "ok": True}',
            'pack = {"item": {"k": 1, "box": {"lo": 0, "hi": 8}}, "tag": {"v": 1}}',
            'opts = {"bio": {"pulse": {"base": 64}, "breath": {"thresh": 4}}, "ram": {}}',
            'graph = {"top": {"mid": {"low": {"cnt": 4}}, "alt": {"cnt": 1}}}',
          ]),
        }),
      }),
      rust: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'let cfg = Config { mode: Mode { strict: true }, retry: Retry { max: 3 } };',
            'fn pick(Span { lo, hi }: Span) -> BoxSpan { BoxSpan { lo, hi } }',
            'match state { State::Calm { wpm } => { emit(wpm); } State::Hold { sec } => { cue(sec); } }',
            'if ok { let row = Row { id: 1, meta: Meta { tag: 2 } }; push(row); }',
            'for Item { key, val } in list { map.insert(key, Entry { val, ok: true }); }',
            'let msg = format!("wpm={} acc={} hold={}", wpm, acc, sec);',
          ]),
          unseen: Object.freeze([
            'let snap = Snap { stats: Stats { wpm: 72, acc: 98 }, drill: Drill { step: 4 } };',
            'fn wrap(Pair { a, b }: Pair) -> Out { Out { first: a, second: b } }',
            'let plan = Plan { phase: Phase { id: 1 }, limits: Limits { min: 2, max: 6 } };',
            'if ready { let cue = Cue { hold: 6, clear: 1 }; apply(cue); }',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'let cfg = Root { io: Io { cam: Cam { fps: 30 } }, ui: Ui { theme: Theme { id: 1 } } };',
            'match ev { Ev::Key { idx } => { if idx > 0 { log(Key { idx }); } } Ev::End {} => {} }',
            'fn pack(In { a: Sub { x }, b: Sub { x: y } }: In) -> Out { Out { sub: Sub { x: x + y } } }',
            'let out = format!("{}:{}:{}:{}", run.id, run.wpm, meta.lang, meta.depth);',
            'for Row { id, data: Data { rate } } in rows { store(Rec { id, data: Data { rate } }); }',
            'let diff = Diff { before: Span { s: 0, e: 6 }, after: Span { s: 0, e: 6 } };',
          ]),
          unseen: Object.freeze([
            'let snap = Top { run: Run { stats: Stats { wpm: 74 }, cue: Cue { sec: 6 } } };',
            'fn box_span(Arg { k, lo, hi }: Arg) -> Item { Item { k, span: Span { lo, hi } } }',
            'let opts = Opts { bio: Bio { pulse: Base { bpm: 64 }, breath: Thresh { sec: 4 } } };',
            'match res { Ok(Val { n }) => { emit(Out { n }); } Err(Fail { code }) => { warn(code); } }',
          ]),
        }),
      }),
      sql: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'SELECT \'{"mode": {"strict": true}, "retry": {"max": 3}}\'::jsonb AS cfg;',
            'SELECT \'{"stats": {"wpm": 72}, "meta": {"tag": "ram"}}\'::jsonb AS snap;',
            'SELECT jsonb_set(\'{"a": {"b": 1}}\'::jsonb, \'{a,b}\', \'2\') AS next_cfg;',
            'SELECT ARRAY[\'{1,2}\', \'{3,4}\']::text[] AS pairs, \'{0,1}\'::int[] AS mask;',
            'SELECT \'{"user": {"role": 1}, "flags": {"dry": true}}\'::jsonb AS patch;',
            'SELECT \'{"root": {"left": 1, "right": 2}}\'::jsonb -> \'root\' AS tree;',
          ]),
          unseen: Object.freeze([
            'SELECT \'{"stats": {"wpm": 72, "acc": 98}, "drill": {"step": 4}}\'::jsonb AS snap;',
            'SELECT \'{"phase": {"id": 1}, "limits": {"min": 2, "max": 6}}\'::jsonb AS plan;',
            'SELECT \'{"cam": {"ok": true}, "breath": {"hold": 6}}\'::jsonb AS state;',
            'SELECT jsonb_set(\'{"first": {"a": 1}, "second": {"b": 2}}\'::jsonb, \'{first,a}\', \'3\');',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'SELECT \'{"io": {"net": {"local": true}, "cam": {"fps": 30}}, "ui": {"id": 1}}\'::jsonb;',
            'SELECT \'{"root": {"left": {"v": 1}, "right": {"v": 2}}}\'::jsonb AS tree;',
            'SELECT jsonb_set(\'{"run": {"meta": {"cap": 6}}}\'::jsonb, \'{run,meta,cap}\', \'8\');',
            'SELECT \'{"before": {"span": {"s": 0, "e": 6}}, "after": {"span": {"s": 0, "e": 6}}}\'::jsonb;',
            'SELECT \'{"a": {"b": {"c": 1}}, "d": {"e": {"f": 2}}}\'::jsonb AS nested;',
            'SELECT \'{{"1","2"},{"3","4"}}\'::text[][] AS grid, \'{0,1}\'::int[] AS idx;',
          ]),
          unseen: Object.freeze([
            'SELECT \'{"run": {"stats": {"wpm": 74}, "cue": {"sec": 6}}, "ok": true}\'::jsonb;',
            'SELECT \'{"item": {"k": 1, "box": {"lo": 0, "hi": 8}}, "tag": {"v": 1}}\'::jsonb;',
            'SELECT \'{"bio": {"pulse": {"base": 64}, "breath": {"thresh": 4}}}\'::jsonb;',
            'SELECT \'{"top": {"mid": {"low": {"cnt": 4}}, "alt": {"cnt": 1}}}\'::jsonb;',
          ]),
        }),
      }),
    }),
    brackets: Object.freeze({
      typescript: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'const grid = [[1, 2], [3, 4], [5, 6]]; const cell = grid[1][0];',
            'const [head, [mid, tail]] = [rows[0], [rows[1], rows[2]]];',
            'out[idx] = [matrix[row][col], bounds[0], bounds[1]];',
            'const pairs = [[a[0], b[0]], [a[1], b[1]], [a[2], b[2]]];',
            'let [x, y] = [pts[0][0], pts[0][1]]; stack[top] = [x, y];',
            'const view = [buf[lo], buf[mid], buf[hi]]; cache[slot] = view[0];',
          ]),
          unseen: Object.freeze([
            'const [first, last] = [spans[0][0], spans[len - 1][1]];',
            'buckets[key] = [scores[0], scores[1], [minIdx[0], maxIdx[0]]];',
            'const mat = [[0, 1], [2, 3]]; result[0] = mat[1][1];',
            'const slice = [rows[lo][0], rows[hi][1]]; out[0] = slice[1];',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'const cube = [[[1, 2], [3, 4]], [[5, 6], [7, 8]]]; const val = cube[1][0][1];',
            'const [[a0, a1], [b0, b1]] = [[rows[0][0], rows[0][1]], [rows[1][0], rows[1][1]]];',
            'table[row][col] = [grid[row][0], grid[row][1], [bounds[0], bounds[1]]];',
            'const hops = [[src[0][1], dst[0][1]], [src[1][0], dst[1][0]]];',
            'cache[slot][idx] = [buf[0][lo], buf[1][hi], meta[key][0]];',
            'let [p, [q, [r]]] = [arr[0], [arr[1], [arr[2]]]]; out[0] = r;',
          ]),
          unseen: Object.freeze([
            'const [[s0, e0], [s1, e1]] = [[spans[0][0], spans[0][1]], [spans[1][0], spans[1][1]]];',
            'buckets[cat][0] = [runs[0][0], runs[1][0], [lo[0], hi[0]]];',
            'const mat = [[[0, 1], [2, 3]], [[4, 5], [6, 7]]]; out[0][1] = mat[1][0][1];',
            'const pick = [grid[r][c], [vals[0][0], vals[1][1]]]; slot[0] = pick[0];',
          ]),
        }),
      }),
      python: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'grid = [[1, 2], [3, 4], [5, 6]]; cell = grid[1][0]',
            'rows: list[list[int]] = [[vals[0], vals[1]], [vals[2], vals[3]]]',
            'out[idx] = [matrix[row][col], bounds[0], bounds[1]]',
            'pairs = [[a[0], b[0]], [a[1], b[1]], [a[2], b[2]]]',
            'view = [buf[lo], buf[mid], buf[hi]]; cache[slot] = view[0]',
            'spans: list[int] = [pts[0][0], pts[0][1], pts[1][0]]',
          ]),
          unseen: Object.freeze([
            'bounds = [spans[0][0], spans[-1][1], rows[0][1]]',
            'buckets[key] = [scores[0], scores[1], [min_idx[0], max_idx[0]]]',
            'mat = [[0, 1], [2, 3]]; result[0] = mat[1][1]',
            'picked: list[int] = [grid[lo][0], grid[hi][1]]; out[0] = picked[1]',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'cube = [[[1, 2], [3, 4]], [[5, 6], [7, 8]]]; val = cube[1][0][1]',
            'table[row][col] = [grid[row][0], grid[row][1], [bounds[0], bounds[1]]]',
            'typed: dict[str, list[list[int]]] = {"a": [[rows[0][0], rows[0][1]]]}',
            'hops = [[src[0][1], dst[0][1]], [src[1][0], dst[1][0]]]',
            'cache[slot][idx] = [buf[0][lo], buf[1][hi], meta[key][0]]',
            'nested = [arr[0][0], [arr[1][0], [arr[2][0]]]]; out[0] = nested[0]',
          ]),
          unseen: Object.freeze([
            'pairs = [[spans[0][0], spans[0][1]], [spans[1][0], spans[1][1]]]',
            'buckets[cat][0] = [runs[0][0], runs[1][0], [lo[0], hi[0]]]',
            'mat = [[[0, 1], [2, 3]], [[4, 5], [6, 7]]]; out[0][1] = mat[1][0][1]',
            'pick: list[list[int]] = [[grid[r][c]], [vals[0][0], vals[1][1]]]',
          ]),
        }),
      }),
      rust: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'let grid: [[i32; 2]; 3] = [[1, 2], [3, 4], [5, 6]]; let cell = grid[1][0];',
            'let [head, mid, tail] = [rows[0], rows[1], rows[2]];',
            'out[idx] = [matrix[row][col], bounds[0], bounds[1]];',
            'let pairs = [[a[0], b[0]], [a[1], b[1]], [a[2], b[2]]];',
            'let view = [buf[lo], buf[mid], buf[hi]]; cache[slot] = view[0];',
            'let slice: &[i32] = &nums[lo..hi]; totals[0] = slice[0];',
          ]),
          unseen: Object.freeze([
            'let [first, last] = [spans[0][0], spans[len - 1][1]];',
            'buckets[key] = [scores[0], scores[1], min_idx[0], max_idx[0]];',
            'let mat = [[0, 1], [2, 3]]; result[0] = mat[1][1];',
            'let pick = [rows[lo][0], rows[hi][1]]; out[0] = pick[1];',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'let cube: [[[i32; 2]; 2]; 2] = [[[1, 2], [3, 4]], [[5, 6], [7, 8]]]; let v = cube[1][0][1];',
            'let [[a0, a1], [b0, b1]] = [[rows[0][0], rows[0][1]], [rows[1][0], rows[1][1]]];',
            'table[row][col] = [grid[row][0], grid[row][1], bounds[0], bounds[1]];',
            'let hops = [[src[0][1], dst[0][1]], [src[1][0], dst[1][0]]];',
            'cache[slot][idx] = [buf[0][lo], buf[1][hi], meta[key][0]];',
            'let segs = [&arr[0..2], &arr[2..4]]; out[0] = segs[1][0];',
          ]),
          unseen: Object.freeze([
            'let [[s0, e0], [s1, e1]] = [[spans[0][0], spans[0][1]], [spans[1][0], spans[1][1]]];',
            'buckets[cat][0] = [runs[0][0], runs[1][0], lo[0], hi[0]];',
            'let mat = [[[0, 1], [2, 3]], [[4, 5], [6, 7]]]; out[0][1] = mat[1][0][1];',
            'let pick = [[grid[r][c], vals[0][0]], [vals[1][0], vals[1][1]]];',
          ]),
        }),
      }),
      sql: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'SELECT tags[1], tags[2], scores[1][2] FROM runs WHERE flags[1] = 1;',
            'SELECT ARRAY[wpm[1], wpm[2]], bounds[1:2] FROM metrics;',
            'SELECT matrix[1][1], matrix[2][2], slots[idx] FROM grid_rows;',
            'SELECT ARRAY[a[1], b[1]], ARRAY[a[2], b[2]] FROM pairs;',
            'SELECT buf[lo], buf[mid], buf[hi] FROM trace_windows WHERE ok[1];',
            'SELECT spans[1][1], spans[1][2], hits[1] FROM drill_logs;',
          ]),
          unseen: Object.freeze([
            'SELECT spans[1][1], spans[2][2], tags[1] FROM check_runs;',
            'SELECT ARRAY[scores[1], scores[2]], bounds[1], bounds[2] FROM stats;',
            'SELECT mat[1][2], mat[2][1], result[1] FROM cadence_grid;',
            'SELECT rows[lo][1], rows[hi][2], out[1] FROM sprint_slices;',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'SELECT ARRAY[ARRAY[1, 2], ARRAY[3, 4]], cube[1][2][1] FROM grid;',
            'SELECT rows[1][1], rows[1][2], rows[2][1], rows[2][2] FROM spans;',
            'SELECT ARRAY[grid[r][1], grid[r][2]], bounds[1:2][1:2] FROM table_a;',
            'SELECT src[1][2], dst[1][2], src[2][1], dst[2][1] FROM hops;',
            'SELECT buf[1][lo], buf[2][hi], meta[key][1], out[1][1] FROM cache;',
            'SELECT ARRAY[segs[1][1], segs[2][2]], masks[1][2] FROM slices;',
          ]),
          unseen: Object.freeze([
            'SELECT spans[1][1], spans[1][2], spans[2][1], spans[2][2] FROM checks;',
            'SELECT ARRAY[runs[1][1], runs[2][1]], bounds[1][1], bounds[2][2] FROM stats;',
            'SELECT mat[1][1][2], mat[2][1][1], out[1][2] FROM deep_grid;',
            'SELECT ARRAY[grid[r][c], vals[1][1]], vals[2][2] FROM matrix_runs;',
          ]),
        }),
      }),
    }),
    arrows_ops: Object.freeze({
      typescript: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'const ok = (a, b) => a >= 0 && b <= 10 && a != b ? a + b : a - b;',
            'const step = (x) => x > 1 && x < 9 ? x * 2 + 1 : x / 2 - 1;',
            'const norm = (v: number) => v >= 0 && v <= 5 ? v + 1 : v - 1;',
            'const gate = (n, m) => n != 0 && (m >= n || m <= 4) ? n * m : 0;',
            'const rate = (ok, err) => ok + err > 0 ? err * 100 / (ok + err) : 0;',
            'const pick = (a, b) => a <= b && b != 0 ? a + 1 : b - 1;',
          ]),
          unseen: Object.freeze([
            'const cmp = (p, q) => p >= q && q != 0 ? p - q : q - p;',
            'const bound = (x, hi) => x < 0 || x > hi ? hi / 2 : x + 1;',
            'const scale = (n: number) => n >= 1 && n <= 9 ? n * 2 : n / 2;',
            'const drift = (a, b) => a != b && a + b >= 10 ? a - b : b - a;',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'const fold = (a) => (b) => a >= b && b != 0 ? (a - b) * 2 / b : (b - a) + 1;',
            'const clamp = (v, lo, hi) => v <= lo ? lo : v >= hi ? hi : v + (hi - lo) % 3;',
            'const pipe = (x) => (y) => x > 0 && y < 10 || x == y ? x * y + 1 : x - y;',
            'const score = (ok, err) => ok >= err && ok != 0 ? (ok - err) * 100 / (ok + err) : 0;',
            'const guard = (a, b, c) => a <= b && b <= c || a != c ? a + b - c : c / 2;',
            'const blend = (p) => (q) => p >= 1 && q <= 9 ? p * 3 + q / 2 : p - q;',
          ]),
          unseen: Object.freeze([
            'const diff = (a) => (b) => a >= b && b != 0 ? (a - b) * 100 / b : (b - a) + 1;',
            'const limit = (x, lo, hi) => x < lo ? lo + 1 : x > hi ? hi - 1 : x * 2 / 3;',
            'const check = (p, q, r) => p <= q && q <= r || p != r ? p + q - r : r % 2;',
            'const calc = (ok) => (err) => ok > 0 && err <= ok ? err * 100 / (ok + err) : 100;',
          ]),
        }),
      }),
      python: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'def ok(a: int, b: int) -> int: return a + b if a >= 0 and b <= 10 and a != b else a - b',
            'def step(x: float) -> float: return x * 2 + 1 if x > 1 and x < 9 else x / 2 - 1',
            'def norm(v: int) -> int: return v + 1 if v >= 0 and v <= 5 else v - 1',
            'def gate(n: int, m: int) -> int: return n * m if n != 0 and m >= n else m - n',
            'def rate(ok: int, err: int) -> float: return err * 100 / (ok + err) if ok + err > 0 else 0.0',
            'def pick(a: int, b: int) -> int: return a + 1 if a <= b and b != 0 else b - 1',
          ]),
          unseen: Object.freeze([
            'def cmp(p: int, q: int) -> int: return p - q if p >= q and q != 0 else q - p',
            'def bound(x: int, hi: int) -> float: return hi / 2 if x < 0 or x > hi else x + 1',
            'def scale(n: float) -> float: return n * 2.0 if n >= 1.0 and n <= 9.0 else n / 2.0',
            'def drift(a: int, b: int) -> int: return a - b if a != b and a + b >= 10 else b - a',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'def fold(a: int, b: int) -> float: return (a - b) * 2 / b if a >= b and b != 0 else (b - a) + 1',
            'def clamp(v: int, lo: int, hi: int) -> int: return lo if v <= lo else (hi if v >= hi else v + (hi - lo) % 3)',
            'def score(ok: int, err: int) -> float: return (ok - err) * 100 / (ok + err) if ok >= err and ok != 0 else 0.0',
            'def guard(a: int, b: int, c: int) -> float: return a + b - c if a <= b and b <= c else c / 2',
            'def blend(p: float, q: float) -> float: return p * 3 + q / 2 if p >= 1 and q <= 9 else p - q',
            'def ratio(x: int, y: int) -> int: return x * y + 1 if x > 0 and y < 10 and x != y else x - y',
          ]),
          unseen: Object.freeze([
            'def diff(a: float, b: float) -> float: return (a - b) * 100 / b if a >= b and b != 0 else (b - a) + 1',
            'def limit(x: int, lo: int, hi: int) -> float: return lo + 1 if x < lo else (hi - 1 if x > hi else x * 2 / 3)',
            'def check(p: int, q: int, r: int) -> int: return p + q - r if p <= q and q <= r else r % 2',
            'def calc(ok: int, err: int) -> float: return err * 100 / (ok + err) if ok > 0 and err <= ok else 100.0',
          ]),
        }),
      }),
      rust: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'fn ok(a: i32, b: i32) -> i32 { if a >= 0 && b <= 10 && a != b { a + b } else { a - b } }',
            'fn step(x: f64) -> f64 { if x > 1.0 && x < 9.0 { x * 2.0 + 1.0 } else { x / 2.0 - 1.0 } }',
            'fn norm(v: i32) -> i32 { if v >= 0 && v <= 5 { v + 1 } else { v - 1 } }',
            'fn gate(n: i32, m: i32) -> i32 { if n != 0 && (m >= n || m <= 4) { n * m } else { 0 } }',
            'fn rate(ok: f64, err: f64) -> f64 { if ok + err > 0.0 { err * 100.0 / (ok + err) } else { 0.0 } }',
            'fn pick(a: i32, b: i32) -> i32 { if a <= b && b != 0 { a + 1 } else { b - 1 } }',
          ]),
          unseen: Object.freeze([
            'fn cmp(p: i32, q: i32) -> i32 { if p >= q && q != 0 { p - q } else { q - p } }',
            'fn bound(x: f64, hi: f64) -> f64 { if x < 0.0 || x > hi { hi / 2.0 } else { x + 1.0 } }',
            'fn scale(n: f64) -> f64 { if n >= 1.0 && n <= 9.0 { n * 2.0 } else { n / 2.0 } }',
            'fn drift(a: i32, b: i32) -> i32 { if a != b && a + b >= 10 { a - b } else { b - a } }',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'fn fold(a: f64, b: f64) -> f64 { if a >= b && b != 0.0 { (a - b) * 2.0 / b } else { (b - a) + 1.0 } }',
            'fn clamp(v: i32, lo: i32, hi: i32) -> i32 { if v <= lo { lo } else if v >= hi { hi } else { v + (hi - lo) % 3 } }',
            'fn score(ok: f64, err: f64) -> f64 { if ok >= err && ok != 0.0 { (ok - err) * 100.0 / (ok + err) } else { 0.0 } }',
            'fn guard(a: i32, b: i32, c: i32) -> i32 { if a <= b && b <= c || a != c { a + b - c } else { c / 2 } }',
            'fn blend(p: f64, q: f64) -> f64 { if p >= 1.0 && q <= 9.0 { p * 3.0 + q / 2.0 } else { p - q } }',
            'fn ratio(x: i32, y: i32) -> i32 { if x > 0 && y < 10 || x == y { x * y + 1 } else { x - y } }',
          ]),
          unseen: Object.freeze([
            'fn diff(a: f64, b: f64) -> f64 { if a >= b && b != 0.0 { (a - b) * 100.0 / b } else { (b - a) + 1.0 } }',
            'fn limit(x: f64, lo: f64, hi: f64) -> f64 { if x < lo { lo + 1.0 } else if x > hi { hi - 1.0 } else { x * 2.0 / 3.0 } }',
            'fn check(p: i32, q: i32, r: i32) -> i32 { if p <= q && q <= r || p != r { p + q - r } else { r % 2 } }',
            'fn calc(ok: f64, err: f64) -> f64 { if ok > 0.0 && err <= ok { err * 100.0 / (ok + err) } else { 100.0 } }',
          ]),
        }),
      }),
      sql: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'SELECT payload->\'meta\'->>\'tag\', wpm + 1 FROM runs WHERE wpm >= 60 AND err <= 2 AND id != 0;',
            'SELECT (ok_cnt * 100 / total) AS pct FROM stats WHERE total > 0 AND err <= ok_cnt;',
            'SELECT data->\'bio\'->>\'state\', bpm - base FROM metrics WHERE bpm >= base + 4;',
            'SELECT a + b - c AS net FROM calc WHERE a >= 0 AND b <= 10 AND a != b;',
            'SELECT cfg->\'cam\'->>\'fps\' FROM runs WHERE fps >= 24 AND fps <= 30 AND dropped != 1;',
            'SELECT (end_sec - start_sec) * 2 AS span FROM holds WHERE dur >= 4 AND dur <= 12;',
          ]),
          unseen: Object.freeze([
            'SELECT payload->\'check\'->>\'rate\', next_v - prev_v FROM runs WHERE next_v <= prev_v AND id != 0;',
            'SELECT (err * 100 / (ok + err)) AS pct FROM checks WHERE ok >= 1 AND err <= 8 AND ok != err;',
            'SELECT meta->\'bio\'->>\'hold\', bpm - base FROM sprints WHERE dur >= 4 AND bpm <= base + 12;',
            'SELECT a * 2 + b / 2 AS score FROM rows WHERE a >= b AND b != 0 AND a <= 90;',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'SELECT doc->\'run\'->\'stats\'->>\'wpm\', (a - b) * 100 / b FROM runs WHERE a >= b AND b != 0;',
            'SELECT (ok - err) * 100 / (ok + err) FROM checks WHERE ok >= err AND ok != 0 AND err <= 5;',
            'SELECT meta->\'bio\'->\'breath\'->>\'cue\', dur + 1 FROM holds WHERE dur >= 4 AND dur <= 8 AND ok != 0;',
            'SELECT x * 2 + y / 3 - z % 2 FROM ticks WHERE x > 0 AND y < 10 AND x != y;',
            'SELECT cfg->\'io\'->\'cam\'->>\'fps\', sent - drop_cnt FROM logs WHERE sent >= 100 AND drop_cnt <= 5;',
            'SELECT (hi - lo) / 2 + lo FROM spans WHERE lo >= 0 AND hi <= 60 AND hi != lo;',
          ]),
          unseen: Object.freeze([
            'SELECT doc->\'check\'->\'last\'->>\'pct\', (a - b) * 100 / b FROM runs WHERE a >= b AND b != 0;',
            'SELECT (err * 100 / (ok + err)) AS pct, ok - err FROM checks WHERE ok > 0 AND err <= ok AND id != 0;',
            'SELECT meta->\'bio\'->\'pulse\'->>\'base\', bpm - base FROM logs WHERE bpm >= base + 2 AND bpm <= base + 12;',
            'SELECT p + q - r * 2 / 3 FROM rows WHERE p <= q AND q <= r AND p != r;',
          ]),
        }),
      }),
    }),
    colons_semicolons: Object.freeze({
      typescript: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'const cfg: { host: string; port: number; tls: boolean } = init();',
            'let a: number = 1; let b: number = 2; let c: number = 3;',
            'type Row = { id: number; key: string; rate: number; ok: boolean };',
            'const map: Record<string, number> = { min: 1, max: 9 }; return map;',
            'let lo: number = 0; let hi: number = 8; const step: number = 2;',
            'interface Span { start: number; end: number; lines: number; };',
          ]),
          unseen: Object.freeze([
            'type Stat = { opp: number; err: number; pct: number; tag: string };',
            'let x: number = 4; let y: number = 6; const sum: number = x + y;',
            'const opts: { dry: boolean; mode: string; cap: number } = cfg;',
            'interface Cue { sec: number; kind: string; cleared: boolean; };',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'type Meta = { cam: { fps: number; cap: number }; bio: { base: number; hold: number } };',
            'let lo: number = 0; let mid: number = 4; let hi: number = 8; return hi - lo;',
            'interface Run { id: number; mode: string; stats: { wpm: number; acc: number }; };',
            'const spec: { io: { host: string; port: number }; ui: { theme: string } } = cfg;',
            'let a: string = "ts"; let b: string = "py"; let c: string = "rs"; return a;',
            'type Check = { cat: string; opp: number; err: number; pct: number; idx: number };',
          ]),
          unseen: Object.freeze([
            'type Proof = { same: number; check: number; runs: number; cursor: number };',
            'let s: number = 1; let e: number = 9; let d: number = e - s; return d;',
            'interface Hold { start: number; end: number; dur: number; clear: string; };',
            'const plan: { lang: string; depth: string; step: number; cap: number } = cfg;',
          ]),
        }),
      }),
      python: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'def step(vals: list[int], lo: int, hi: int) -> list[int]: return vals[lo:hi]',
            'cfg: dict[str, int] = {"min": 1, "max": 9, "cap": 6, "step": 2}',
            'def pick(row: dict[str, str], key: str) -> str: return row[key]',
            'lo: int = 0; hi: int = 8; step: int = 2; out: list[int] = nums[lo:hi:step]',
            'def rate(ok: int, err: int, base: int) -> dict[str, int]: return {"ok": ok, "err": err}',
            'meta: dict[str, str] = {"lang": "py", "mode": "code", "state": "calm"}',
          ]),
          unseen: Object.freeze([
            'stat: dict[str, int] = {"opp": 8, "err": 1, "pct": 12, "run": 2}',
            'x: int = 4; y: int = 6; total: int = x + y; out: dict[str, int] = {"sum": total}',
            'def check(lo: int, hi: int, vals: list[int]) -> list[int]: return vals[lo:hi]',
            'cue: dict[str, int] = {"sec": 6, "fps": 30, "cap": 300, "warm": 30}',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'def slice_run(rows: list[int], lo: int, hi: int, step: int) -> dict[str, list[int]]: return {"s": rows[lo:hi:step]}',
            'meta: dict[str, dict[str, int]] = {"cam": {"fps": 30, "cap": 300}, "bio": {"hold": 6}}',
            'a: int = 1; b: int = 2; c: int = 3; res: dict[str, int] = {"a": a, "b": b, "c": c}',
            'def score(ok: int, err: int, cap: int) -> dict[str, int]: return {"ok": ok, "err": err, "cap": cap}',
            'spec: dict[str, str] = {"lang": "py", "depth": "deep", "mode": "code", "tag": "ram"}',
            'lo: int = 0; mid: int = 4; hi: int = 8; seg: list[int] = buf[lo:mid] + buf[mid:hi]',
          ]),
          unseen: Object.freeze([
            'proof: dict[str, int] = {"same": 0, "check": 1, "runs": 3, "cursor": 2}',
            's: int = 1; e: int = 9; d: int = e - s; span: dict[str, int] = {"s": s, "e": e, "d": d}',
            'def hold(start: int, end: int, cap: int) -> dict[str, int]: return {"s": start, "e": end, "c": cap}',
            'plan: dict[str, str] = {"lang": "py", "depth": "deep", "cat": "colons", "ok": "yes"}',
          ]),
        }),
      }),
      rust: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'let lo: usize = 0; let hi: usize = 8; let step: usize = 2;',
            'struct Row { id: u32, key: &str, rate: f64, ok: bool }',
            'let a: i32 = 1; let b: i32 = 2; let c: i32 = 3; return a + b + c;',
            'fn span(start: f64, end: f64, cap: f64) -> f64 { end - start }',
            'let cfg = Cfg { host: "local", port: 4317, tls: false }; return cfg;',
            'let out: Vec<u32> = Vec::with_capacity(8); let n: usize = out.len();',
          ]),
          unseen: Object.freeze([
            'struct Stat { opp: u32, err: u32, pct: f64, run: u32 }',
            'let x: i32 = 4; let y: i32 = 6; let sum: i32 = x + y;',
            'let cue = Cue { sec: 6, fps: 30, cap: 300, ok: true }; return cue;',
            'fn check(lo: usize, hi: usize, cap: usize) -> usize { let d: usize = hi - lo; d.min(cap) }',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'let lo: usize = 0; let mid: usize = 4; let hi: usize = 8; let d: usize = hi - lo;',
            'struct Meta { fps: u32, cap: u32, base: f64, hold: f64 }',
            'let map: std::collections::BTreeMap<u32, u32> = std::collections::BTreeMap::new();',
            'let rec = Run { id: 1, wpm: 72, acc: 98, err: 0 }; let n: u32 = rec.id;',
            'let a: u8 = 1; let b: u8 = 2; let c: u8 = 3; let s: u8 = a + b + c;',
            'fn pack(lang: &str, depth: &str, step: u32, cap: u32) -> u32 { step }',
          ]),
          unseen: Object.freeze([
            'struct Proof { same: u32, check: u32, runs: u32, cursor: u32 }',
            'let s: i32 = 1; let e: i32 = 9; let d: i32 = e - s; return d;',
            'let out: Option<u32> = Option::Some(4); let fallback: u32 = 0;',
            'let hold = Hold { start: 20, end: 26, dur: 6, clear: "exhale" };',
          ]),
        }),
      }),
      sql: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'SELECT wpm::int, acc::numeric, dur::float FROM runs; SELECT 1::int;',
            'SET work_mem = \'8MB\'; SELECT id::text, rate::numeric FROM stats;',
            'SELECT now()::date, start_sec::numeric, end_sec::numeric FROM holds;',
            'SELECT typos::int, opps::int FROM checks; SELECT count(*)::int FROM runs;',
            'SELECT mode::text, lang::text, depth::text FROM drills; SELECT 0::int;',
            'SELECT base_bpm::numeric, peak_bpm::numeric FROM bio; SELECT 6::int;',
          ]),
          unseen: Object.freeze([
            'SELECT opp::int, err::int, pct::numeric FROM checks; SELECT 1::int;',
            'SELECT x::int, y::int, (x + y)::int FROM pairs; SELECT 0::int;',
            'SELECT sec::int, fps::numeric, cap::int FROM cam; SELECT 30::int;',
            'SELECT start_sec::numeric, end_sec::numeric FROM holds; SELECT dur::int;',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'SELECT id::int, wpm::numeric, acc::numeric, err::int FROM runs; SELECT 1::int;',
            'SET lock_timeout = \'2s\'; SET statement_timeout = \'5s\'; SELECT now()::date;',
            'SELECT lo::int, mid::int, hi::int, (hi - lo)::int FROM spans; SELECT 0::int;',
            'SELECT cat::text, opp::int, err::int, pct::numeric FROM stats; SELECT 4::int;',
            'SELECT base::numeric, peak::numeric, hold::int FROM bio; SELECT 6::int;',
            'SELECT lang::text, depth::text, step::int, cap::int FROM drills;',
          ]),
          unseen: Object.freeze([
            'SELECT same::int, check_err::int, runs::int, cursor::int FROM proof;',
            'SELECT s::int, e::int, (e - s)::int FROM spans; SELECT d::numeric FROM logs;',
            'SELECT start_sec::numeric, end_sec::numeric, dur::int FROM holds; SELECT 1::int;',
            'SELECT lang::text, depth::text, cat::text, ok::boolean FROM checks;',
          ]),
        }),
      }),
    }),
    quotes: Object.freeze({
      typescript: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'const msg = "ok"; const tag = \'code\'; const out = `${tag}:${msg}`;',
            'const keys = ["alpha", "beta", \'gamma\', \'delta\'];',
            'const sql = "SELECT \'id\', \'rate\' FROM \'runs\'"; const sep = ",";',
            'const map = { "a": \'one\', "b": \'two\', "c": \'three\' };',
            'const note = `mode=\'${m}\' state="${s}"`; const end = "done";',
            'const env = [\'dev\', \'qa\', "prod"]; const lbl = "ready";',
          ]),
          unseen: Object.freeze([
            'const log = ["start", \'mid\', "end"]; const fmt = `${log[0]}:${log[2]}`;',
            'const cfg = { \'host\': "local", \'mode\': "offline" };',
            'const pair = [\'open\', "close", \'check\']; const ok = "yes";',
            'const row = { "lang": \'ts\', "depth": \'std\', "tag": `v1` };',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'const msg = `lang="${lang}" mode=\'${mode}\' tag="${tag}"`; const ok = \'yes\';',
            'const list = ["ts", \'py\', "rs", \'sql\', `diff`, "ram"];',
            'const rec = { "a": \'1\', "b": \'2\', "c": `3`, \'d\': "4" };',
            'const q = "WHERE mode=\'code\' AND tag=\'ram\'"; const alt = `id="${id}"`;',
            'const labels = [\'calm\', "hold", \'exhale\', "clear", `done`];',
            'const hdr = `key="${k}" val=\'${v}\'`; const sep = ":"; const end = \'ok\';',
          ]),
          unseen: Object.freeze([
            'const snap = { "state": \'calm\', "cue": \'exhale\', "src": `local` };',
            'const cols = [\'same\', "check", \'multi\', "ram", `v1`];',
            'const line = `mode="${m}" lang=\'${l}\'`; const status = "ready";',
            'const map = { \'ts\': "code", \'py\': "code", \'sql\': "query" };',
          ]),
        }),
      }),
      python: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'msg = "ok"; tag = \'code\'; out = f"{tag}:{msg}"',
            'keys = ["alpha", "beta", \'gamma\', \'delta\']',
            'query = "SELECT \'id\', \'rate\' FROM runs"; sep = ","',
            'mapping = {"a": \'one\', "b": \'two\', "c": \'three\'}',
            'note = f"mode=\'{m}\' state=\'{s}\'"; end = "done"',
            'envs = [\'dev\', \'qa\', "prod"]; label = "ready"',
          ]),
          unseen: Object.freeze([
            'log = ["start", \'mid\', "end"]; fmt = f"{log[0]}:{log[2]}"',
            'cfg = {\'host\': "local", \'mode\': "offline"}',
            'pair = [\'open\', "close", \'check\']; ok = "yes"',
            'row = {"lang": \'py\', "depth": \'std\', "tag": "v1"}',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'tags = ["ts", \'py\', "rs", \'sql\', "diff", \'ram\']',
            'rec = {"a": \'1\', "b": \'2\', "c": "3", \'d\': "4"}',
            'labels = [\'calm\', "hold", \'exhale\', "clear", "done"]',
            'q = "WHERE mode=\'code\' AND tag=\'ram\'"; alt = \'id="1"\'',
            'hdr = f"key=\'{k}\' val=\'{v}\'"; sep = ":"; end = \'ok\'',
            'cfg = {"io": \'local\', "cam": "off", "ram": \'only\'}',
          ]),
          unseen: Object.freeze([
            'snap = {"state": \'calm\', "cue": \'exhale\', "src": "local"}',
            'cols = [\'same\', "check", \'multi\', "ram", \'v1\']',
            'line = f"mode=\'{m}\' lang=\'{l}\'"; status = "ready"',
            'langs = {\'ts\': "code", \'py\': "code", \'sql\': "query"}',
          ]),
        }),
      }),
      rust: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'let msg = "ok"; let tag = "code"; let ch = \'a\'; let sep = \':\';',
            'let keys = ["alpha", "beta", "gamma", "delta"];',
            'let pair = ("open", "close"); let l = \'(\'; let r = \')\';',
            'let env = ["dev", "qa", "prod"]; let lbl = "ready";',
            'let marks = [\'a\', \'b\', \'c\', \'d\']; let end = "done";',
            'let row = ("local", "offline", "ram", "ok");',
          ]),
          unseen: Object.freeze([
            'let log = ["start", "mid", "end"]; let sep = \':\';',
            'let cfg = ("host", "local", "mode", "offline");',
            'let pair = ["open", "close", "check"]; let ok = "yes";',
            'let row = ("rust", "std", \'r\', "v1");',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'let tags = ["ts", "py", "rs", "sql", "diff", "ram"];',
            'let chars = [\'(\', \')\', \'{\', \'}\', \'[\', \']\'];',
            'let labels = ["calm", "hold", "exhale", "clear", "done"];',
            'let rec = (("a", "1"), ("b", "2"), ("c", "3"));',
            'let hdr = ("key", "val", \':\', \';\', "ok");',
            'let cfg = ("io", "local", "cam", "off", "ram");',
          ]),
          unseen: Object.freeze([
            'let snap = ("state", "calm", "cue", "exhale", "local");',
            'let cols = ["same", "check", "multi", "ram", "v1"];',
            'let line = ("mode", "code", \'=\', "ready");',
            'let langs = [("ts", "code"), ("py", "code"), ("sql", "query")];',
          ]),
        }),
      }),
      sql: Object.freeze({
        standard: Object.freeze({
          drill: Object.freeze([
            'SELECT \'ok\' AS msg, "tag", \'code\' AS mode FROM "runs";',
            'SELECT * FROM "sprints" WHERE mode IN (\'alpha\', \'beta\', \'gamma\');',
            'SELECT \'id\', \'rate\', \'pct\' FROM "checks" WHERE tag = \'ram\';',
            'SELECT "a", \'one\', "b", \'two\' FROM "pairs";',
            'SELECT \'dev\', \'qa\', \'prod\' AS env, "lbl" FROM "cfg";',
            'SELECT "host", \'local\', "mode", \'offline\' FROM "studio";',
          ]),
          unseen: Object.freeze([
            'SELECT \'start\', \'mid\', \'end\' FROM "logs" WHERE ok = \'yes\';',
            'SELECT "host", \'local\', "mode", \'offline\' FROM "cfg";',
            'SELECT \'open\', \'close\', \'check\' FROM "spans" WHERE tag = \'ok\';',
            'SELECT "lang", \'sql\', "depth", \'std\' FROM "drills";',
          ]),
        }),
        deep: Object.freeze({
          drill: Object.freeze([
            'SELECT \'ts\', \'py\', \'rs\', \'sql\', \'diff\' FROM "langs" WHERE "ok" = \'y\';',
            'SELECT "a", \'1\', "b", \'2\', "c", \'3\' FROM "records";',
            'SELECT \'calm\', \'hold\', \'exhale\', \'clear\' FROM "cues" WHERE "src" = \'cam\';',
            'SELECT "key", \'val\', "tag", \'ram\' FROM "meta" WHERE "mode" = \'code\';',
            'SELECT \'same\', \'check\', \'multi\', \'ram\' FROM "proof" WHERE "v" = \'1\';',
            'SELECT "io", \'local\', "cam", \'off\', "ram", \'only\' FROM "opts";',
          ]),
          unseen: Object.freeze([
            'SELECT "state", \'calm\', "cue", \'exhale\', "src", \'local\' FROM "snap";',
            'SELECT \'same\', \'check\', \'multi\', \'ram\', \'v1\' FROM "cols";',
            'SELECT "mode", \'code\', "lang", \'sql\', "status", \'ready\' FROM "runs";',
            'SELECT \'ts\', \'code\', \'py\', \'code\', \'sql\', \'query\' FROM "map";',
          ]),
        }),
      }),
    }),
  });

  function createEmptyProgression() {
    return { checkRuns: {}, nextCheckIndex: {}, withheldPromptKeys: [] };
  }

  function isValidWithheldPromptKey(tuple) {
    if (!Array.isArray(tuple) || tuple.length !== 4) return false;
    const [langIdx, depthIdx, catIdx, promptIdx] = tuple;
    if (
      typeof langIdx !== 'number' ||
      !Number.isSafeInteger(langIdx) ||
      langIdx < 0 ||
      langIdx >= PATTERN_LANGUAGES.length ||
      typeof depthIdx !== 'number' ||
      !Number.isSafeInteger(depthIdx) ||
      depthIdx < 0 ||
      depthIdx >= PATTERN_DEPTHS.length ||
      typeof catIdx !== 'number' ||
      !Number.isSafeInteger(catIdx) ||
      catIdx < 0 ||
      catIdx >= SYNTAX_CATEGORY_KEYS.length ||
      typeof promptIdx !== 'number' ||
      !Number.isSafeInteger(promptIdx) ||
      promptIdx < 0
    ) {
      return false;
    }
    const bank =
      MULTI_LANG_DRILL_BANK[SYNTAX_CATEGORY_KEYS[catIdx]][PATTERN_LANGUAGES[langIdx]][
        PATTERN_DEPTHS[depthIdx]
      ];
    const maxPrompts = bank && Array.isArray(bank.unseen) ? bank.unseen.length : 0;
    return promptIdx < maxPrompts;
  }

  function normalizeWithheldPromptKeys(list) {
    if (!Array.isArray(list) || list.length === 0) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (!isValidWithheldPromptKey(item)) continue;
      const sig = `${item[0]}:${item[1]}:${item[2]}:${item[3]}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push([item[0], item[1], item[2], item[3]]);
      if (out.length >= MAX_WITHHELD_PROMPT_KEYS) break;
    }
    return out;
  }

  function hasWithheldPromptKey(list, langIdx, depthIdx, catIdx, promptIdx) {
    if (!Array.isArray(list) || list.length === 0) return false;
    return list.some(
      (k) =>
        Array.isArray(k) &&
        k.length === 4 &&
        k[0] === langIdx &&
        k[1] === depthIdx &&
        k[2] === catIdx &&
        k[3] === promptIdx
    );
  }

  function addWithheldPromptKey(list, langIdx, depthIdx, catIdx, promptIdx) {
    const tuple = [langIdx, depthIdx, catIdx, promptIdx];
    if (!isValidWithheldPromptKey(tuple)) return normalizeWithheldPromptKeys(list);
    return normalizeWithheldPromptKeys([...(Array.isArray(list) ? list : []), tuple]);
  }

  function getDrillSlotKey(category, language = 'typescript', depth = 'standard') {
    const cat = SYNTAX_CATEGORY_SET.has(category) ? category : 'parentheses';
    const lang = PATTERN_LANGUAGE_SET.has(language) ? language : 'typescript';
    const dep = PATTERN_DEPTH_SET.has(depth) ? depth : 'standard';
    return `${cat}:${lang}:${dep}`;
  }

  function isAllowedProgressionCursorKey(key) {
    if (typeof key !== 'string' || !key) return false;
    if (SYNTAX_CATEGORY_SET.has(key)) return true;
    const parts = key.split(':');
    if (parts.length === 2) {
      return SYNTAX_CATEGORY_SET.has(parts[0]) && PATTERN_LANGUAGE_SET.has(parts[1]);
    }
    if (parts.length === 3) {
      return (
        SYNTAX_CATEGORY_SET.has(parts[0]) &&
        PATTERN_LANGUAGE_SET.has(parts[1]) &&
        PATTERN_DEPTH_SET.has(parts[2])
      );
    }
    return false;
  }

  function computeRunErrorRatePct(missed, opportunities) {
    if (!Number.isFinite(opportunities) || opportunities <= 0) return 0;
    const clamped = Math.max(0, Math.min(opportunities, Number(missed) || 0));
    return +((clamped / opportunities) * 100).toFixed(1);
  }

  function getRunMissedCount(run) {
    if (!run || typeof run !== 'object') return 0;
    if (Number.isSafeInteger(run.missed) && run.missed >= 0) return run.missed;
    if (Number.isSafeInteger(run.typos) && run.typos >= 0) return run.typos;
    return 0;
  }

  function isFullPromptMetaRun(run) {
    if (!run || typeof run !== 'object') return false;
    const catOk =
      Number.isSafeInteger(run.catIdx) &&
      run.catIdx >= 0 &&
      run.catIdx < SYNTAX_CATEGORY_KEYS.length;
    const langOk =
      Number.isSafeInteger(run.langIdx) &&
      run.langIdx >= 0 &&
      run.langIdx < PATTERN_LANGUAGES.length;
    const depthOk =
      Number.isSafeInteger(run.depthIdx) &&
      run.depthIdx >= 0 &&
      run.depthIdx < PATTERN_DEPTHS.length;
    if (!catOk || !langOk || !depthOk) return false;
    const bank =
      MULTI_LANG_DRILL_BANK[SYNTAX_CATEGORY_KEYS[run.catIdx]][PATTERN_LANGUAGES[run.langIdx]][
        PATTERN_DEPTHS[run.depthIdx]
      ];
    const maxPrompts = bank && Array.isArray(bank.unseen) ? bank.unseen.length : 0;
    return Boolean(
      Number.isSafeInteger(run.promptIdx) &&
        run.promptIdx >= 0 &&
        run.promptIdx < maxPrompts &&
        Number.isSafeInteger(run.missed) &&
        run.missed >= 0 &&
        Number.isSafeInteger(run.opportunities) &&
        run.opportunities >= 1 &&
        run.missed <= run.opportunities &&
        Number.isSafeInteger(run.baselineMissed) &&
        run.baselineMissed >= 0 &&
        Number.isSafeInteger(run.baselineOpportunities) &&
        run.baselineOpportunities >= 1 &&
        run.baselineMissed <= run.baselineOpportunities &&
        (run.isReview === 0 || run.isReview === 1) &&
        (run.postWithheldRetry === 0 || run.postWithheldRetry === 1)
    );
  }

  function summarizeCheckProgression(runs) {
    const list = Array.isArray(runs) ? runs : [];
    const totalRuns = list.length;
    const uniqueImprovedKeys = new Set();
    const uniquePromptKeys = new Set();
    let reviewRuns = 0;
    let postWithheldRuns = 0;
    let hasLegacyRunsWithoutPromptMeta = false;

    for (const run of list) {
      if (!run || typeof run !== 'object') continue;
      if (!isFullPromptMetaRun(run)) {
        hasLegacyRunsWithoutPromptMeta = true;
        continue;
      }
      const key = `${run.langIdx}:${run.depthIdx}:${run.catIdx}:${run.promptIdx}`;
      uniquePromptKeys.add(key);
      if (run.isReview === 1) reviewRuns += 1;
      if (run.postWithheldRetry === 1) postWithheldRuns += 1;
      const improved =
        run.missed * run.baselineOpportunities < run.baselineMissed * run.opportunities;
      if (run.isReview === 0 && run.postWithheldRetry === 0 && improved) {
        uniqueImprovedKeys.add(key);
      }
    }

    return {
      totalRuns,
      independentImprovedCount: uniqueImprovedKeys.size,
      uniquePromptCount: uniquePromptKeys.size,
      reviewRuns,
      postWithheldRuns,
      hasLegacyRunsWithoutPromptMeta,
      canClaimIndependentChecks: totalRuns > 0 && !hasLegacyRunsWithoutPromptMeta,
    };
  }

  function pickPrimarySameLineCategory(syntaxCategories) {
    if (!syntaxCategories || typeof syntaxCategories !== 'object') return null;
    const candidates = [];
    for (const key of SYNTAX_CATEGORY_KEYS) {
      const entry = syntaxCategories[key];
      if (!entry || typeof entry.opportunities !== 'number' || entry.opportunities <= 0) continue;
      const from = Number(entry.from) || 0;
      const to = Number(entry.to) || 0;
      candidates.push({
        key,
        shortLabel: (SYNTAX_CATEGORY_META[key] && SYNTAX_CATEGORY_META[key].shortLabel) || key,
        opportunities: entry.opportunities,
        from,
        to,
        activity: from + to,
      });
    }
    if (candidates.length === 0) return null;
    const withMisses = candidates.filter((c) => c.activity > 0);
    if (withMisses.length > 0) {
      withMisses.sort((a, b) => {
        if (b.from !== a.from) return b.from - a.from;
        if (b.activity !== a.activity) return b.activity - a.activity;
        return SYNTAX_CATEGORY_KEYS.indexOf(a.key) - SYNTAX_CATEGORY_KEYS.indexOf(b.key);
      });
      return withMisses[0];
    }
    const parens = candidates.find((c) => c.key === 'parentheses');
    if (parens) return parens;
    candidates.sort((a, b) => {
      if (b.opportunities !== a.opportunities) return b.opportunities - a.opportunities;
      return SYNTAX_CATEGORY_KEYS.indexOf(a.key) - SYNTAX_CATEGORY_KEYS.indexOf(b.key);
    });
    return candidates[0];
  }

  function cloneProgression(progression, extraWithheldKeys = null) {
    const out = createEmptyProgression();
    if (!progression || typeof progression !== 'object') {
      if (Array.isArray(extraWithheldKeys)) {
        out.withheldPromptKeys = normalizeWithheldPromptKeys(extraWithheldKeys);
      }
      return out;
    }
    if (progression.checkRuns && typeof progression.checkRuns === 'object') {
      for (const key of SYNTAX_CATEGORY_KEYS) {
        const list = progression.checkRuns[key];
        if (!Array.isArray(list) || list.length === 0) continue;
        const cleanList = [];
        for (const item of list.slice(-MAX_PROGRESSION_RUNS)) {
          if (!item || typeof item !== 'object') continue;
          if (isFullPromptMetaRun(item) && SYNTAX_CATEGORY_KEYS[item.catIdx] === key) {
            cleanList.push({
              langIdx: item.langIdx,
              depthIdx: item.depthIdx,
              catIdx: item.catIdx,
              promptIdx: item.promptIdx,
              missed: item.missed,
              opportunities: item.opportunities,
              baselineMissed: item.baselineMissed,
              baselineOpportunities: item.baselineOpportunities,
              isReview: item.isReview,
              postWithheldRetry: item.postWithheldRetry,
            });
            continue;
          }
          const opp = Number.isSafeInteger(item.opportunities) && item.opportunities >= 1 ? item.opportunities : 0;
          if (opp < 1) continue;
          const rawMissed = Number.isSafeInteger(item.missed)
            ? item.missed
            : Number.isSafeInteger(item.typos)
              ? item.typos
              : 0;
          const missed = rawMissed >= 0 ? Math.min(opp, rawMissed) : 0;
          cleanList.push({
            missed,
            opportunities: opp,
          });
        }
        if (cleanList.length > 0) out.checkRuns[key] = cleanList;
      }
    }
    if (progression.nextCheckIndex && typeof progression.nextCheckIndex === 'object') {
      for (const [k, v] of Object.entries(progression.nextCheckIndex)) {
        if (!isAllowedProgressionCursorKey(k)) continue;
        if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 999) {
          out.nextCheckIndex[k] = v;
        }
      }
    }
    const mergedWithheld = [];
    if (Array.isArray(progression.withheldPromptKeys)) {
      mergedWithheld.push(...progression.withheldPromptKeys);
    }
    if (Array.isArray(extraWithheldKeys)) {
      mergedWithheld.push(...extraWithheldKeys);
    }
    out.withheldPromptKeys = normalizeWithheldPromptKeys(mergedWithheld);
    return out;
  }

  function hasAnyProgression(progression) {
    if (!progression || typeof progression !== 'object') return false;
    const hasRuns = Boolean(
      progression.checkRuns &&
        Object.values(progression.checkRuns).some((arr) => Array.isArray(arr) && arr.length > 0)
    );
    const hasCursors = Boolean(
      progression.nextCheckIndex &&
        Object.values(progression.nextCheckIndex).some((v) => typeof v === 'number' && v > 0)
    );
    const hasWithheld = Boolean(
      Array.isArray(progression.withheldPromptKeys) && progression.withheldPromptKeys.length > 0
    );
    return hasRuns || hasCursors || hasWithheld;
  }

  function formatPatternShortfall(evalRes) {
    if (!evalRes || !Array.isArray(evalRes.categories)) {
      return `Need >=${MIN_RECOMMEND_OPPORTUNITIES} opportunities & >=${MIN_RECOMMEND_TYPOS} typos in a category to unlock drills`;
    }
    const nonZero = evalRes.categories
      .filter((c) => c.opportunities > 0 || c.typos > 0)
      .sort((a, b) => {
        if (b.typos !== a.typos) return b.typos - a.typos;
        return b.opportunities - a.opportunities;
      });
    if (nonZero.length === 0) {
      return `Need >=${MIN_RECOMMEND_OPPORTUNITIES} opportunities & >=${MIN_RECOMMEND_TYPOS} typos in a category to unlock drills`;
    }
    const best = nonZero[0];
    const needOpps = Math.max(0, MIN_RECOMMEND_OPPORTUNITIES - best.opportunities);
    const needTypos = Math.max(0, MIN_RECOMMEND_TYPOS - best.typos);
    if (needOpps > 0 && needTypos > 0) {
      return `Need +${needOpps} more ${needOpps === 1 ? 'opportunity' : 'opportunities'} & +${needTypos} more ${needTypos === 1 ? 'typo' : 'typos'} in a category to unlock drills`;
    }
    if (needOpps > 0) {
      return `Need +${needOpps} more ${needOpps === 1 ? 'opportunity' : 'opportunities'} in a category to unlock drills`;
    }
    return `Need +${needTypos} more ${needTypos === 1 ? 'typo' : 'typos'} in a category to unlock drills`;
  }

  function createEmptyPatternProfile() {
    const categories = {};
    for (const key of SYNTAX_CATEGORY_KEYS) {
      categories[key] = { opportunities: 0, typos: 0 };
    }
    return { schemaVersion: PATTERN_SCHEMA_VERSION, categories };
  }

  function clonePatternProfile(profile) {
    const out = createEmptyPatternProfile();
    if (!profile || typeof profile !== 'object' || !profile.categories) return out;
    for (const key of SYNTAX_CATEGORY_KEYS) {
      const entry = profile.categories[key];
      if (entry && typeof entry === 'object') {
        const opp = Number.isSafeInteger(entry.opportunities) && entry.opportunities >= 0 ? entry.opportunities : 0;
        const typ = Number.isSafeInteger(entry.typos) && entry.typos >= 0 ? Math.min(opp, entry.typos) : 0;
        out.categories[key] = { opportunities: opp, typos: typ };
      }
    }
    return out;
  }

  function hasAnyWeaknessStats(profile) {
    if (!profile || !profile.categories) return false;
    return SYNTAX_CATEGORY_KEYS.some((k) => {
      const c = profile.categories[k];
      return Boolean(c && (c.opportunities > 0 || c.typos > 0));
    });
  }

  function classifySyntaxChar(text, idx) {
    if (typeof text !== 'string' || idx < 0 || idx >= text.length) return null;
    const ch = text[idx];
    if (ch === '(' || ch === ')') return 'parentheses';
    if (ch === '{' || ch === '}') return 'braces';
    if (ch === '[' || ch === ']') return 'brackets';
    if (ch === ':' || ch === ';') return 'colons_semicolons';
    if (ch === '"' || ch === "'" || ch === '`') return 'quotes';
    if (
      ch === '=' ||
      ch === '>' ||
      ch === '<' ||
      ch === '!' ||
      ch === '&' ||
      ch === '|' ||
      ch === '+' ||
      ch === '*' ||
      ch === '/' ||
      ch === '%' ||
      ch === '?'
    ) {
      return 'arrows_ops';
    }
    if (ch === '-') {
      const prev = idx > 0 ? text[idx - 1] : '';
      const next = idx + 1 < text.length ? text[idx + 1] : '';
      if (next === '>' || next === '=' || prev === ' ' || next === ' ') {
        return 'arrows_ops';
      }
    }
    return null;
  }

  function analyzeRunSyntaxStats(passageText, keyTimeline = [], typos = []) {
    const profile = createEmptyPatternProfile();
    if (typeof passageText !== 'string' || !passageText.length) return profile;

    const timeline = Array.isArray(keyTimeline) ? keyTimeline : [];
    const typoList = Array.isArray(typos) ? typos : [];
    const reachedPositions = new Set();
    const wrongPositions = new Set();

    if (timeline.length > 0) {
      for (const ev of timeline) {
        if (!ev || typeof ev.cursor !== 'number' || !Number.isInteger(ev.cursor)) continue;
        if (ev.cursor < 0 || ev.cursor >= passageText.length) continue;
        reachedPositions.add(ev.cursor);
        if (ev.wrong) wrongPositions.add(ev.cursor);
      }
      for (const tp of typoList) {
        if (!tp || typeof tp.cursor !== 'number' || !Number.isInteger(tp.cursor)) continue;
        if (tp.cursor < 0 || tp.cursor >= passageText.length) continue;
        reachedPositions.add(tp.cursor);
        wrongPositions.add(tp.cursor);
      }
    } else {
      const req = getRequiredSpanCharIndices(passageText, 0, passageText.length);
      for (const idx of req) reachedPositions.add(idx);
      for (const tp of typoList) {
        if (!tp || typeof tp.cursor !== 'number' || !Number.isInteger(tp.cursor)) continue;
        if (tp.cursor < 0 || tp.cursor >= passageText.length) continue;
        reachedPositions.add(tp.cursor);
        wrongPositions.add(tp.cursor);
      }
    }

    for (const idx of reachedPositions) {
      const cat = classifySyntaxChar(passageText, idx);
      if (!cat) continue;
      profile.categories[cat].opportunities += 1;
      if (wrongPositions.has(idx)) {
        profile.categories[cat].typos += 1;
      }
    }
    return profile;
  }

  function mergePatternProfiles(baseProfile, deltaProfile) {
    const merged = clonePatternProfile(baseProfile);
    const delta = clonePatternProfile(deltaProfile);
    for (const key of SYNTAX_CATEGORY_KEYS) {
      merged.categories[key].opportunities += delta.categories[key].opportunities;
      merged.categories[key].typos += delta.categories[key].typos;
    }
    return merged;
  }

  function evaluateSyntaxWeaknesses(profile) {
    const clean = clonePatternProfile(profile);
    const rows = SYNTAX_CATEGORY_KEYS.map((key) => {
      const entry = clean.categories[key];
      const meta = SYNTAX_CATEGORY_META[key];
      const opportunities = entry.opportunities;
      const typos = entry.typos;
      const errorRate = opportunities > 0 ? +(typos / opportunities).toFixed(4) : 0;
      const errorRatePct = opportunities > 0 ? +((typos / opportunities) * 100).toFixed(1) : 0;
      const eligible = opportunities >= MIN_RECOMMEND_OPPORTUNITIES && typos >= MIN_RECOMMEND_TYPOS;
      let insufficientReason = null;
      if (!eligible) {
        if (opportunities === 0) insufficientReason = 'No samples yet';
        else if (opportunities < MIN_RECOMMEND_OPPORTUNITIES) {
          insufficientReason = `Need >=${MIN_RECOMMEND_OPPORTUNITIES} opps (${opportunities}/${MIN_RECOMMEND_OPPORTUNITIES})`;
        } else {
          insufficientReason = `Need >=${MIN_RECOMMEND_TYPOS} typos (${typos}/${MIN_RECOMMEND_TYPOS})`;
        }
      }
      return {
        key,
        label: meta.label,
        symbols: meta.symbols,
        opportunities,
        typos,
        errorRate,
        errorRatePct,
        eligible,
        insufficientReason,
      };
    });

    const eligibleRows = rows
      .filter((r) => r.eligible)
      .sort((a, b) => {
        if (b.errorRate !== a.errorRate) return b.errorRate - a.errorRate;
        if (b.typos !== a.typos) return b.typos - a.typos;
        if (b.opportunities !== a.opportunities) return b.opportunities - a.opportunities;
        return SYNTAX_CATEGORY_KEYS.indexOf(a.key) - SYNTAX_CATEGORY_KEYS.indexOf(b.key);
      });

    const recommended = eligibleRows.length > 0 ? eligibleRows[0] : null;
    return {
      categories: rows,
      recommendedCategory: recommended ? recommended.key : null,
      recommendedEntry: recommended,
      withheld: !recommended,
      withheldReason: recommended
        ? null
        : `Insufficient sample to recommend a weakness drill (requires >=${MIN_RECOMMEND_OPPORTUNITIES} opportunities and >=${MIN_RECOMMEND_TYPOS} typos in a category).`,
    };
  }

  function generateSyntaxDrillPack(category, options = {}) {
    if (!SYNTAX_CATEGORY_SET.has(category)) return null;
    const language =
      options && typeof options.language === 'string' && PATTERN_LANGUAGE_SET.has(options.language)
        ? options.language
        : 'typescript';
    const depth =
      options && typeof options.depth === 'string' && PATTERN_DEPTH_SET.has(options.depth)
        ? options.depth
        : 'standard';
    const langBank = MULTI_LANG_DRILL_BANK[category][language];
    const bank = langBank[depth];
    const meta = SYNTAX_CATEGORY_META[category];
    const rawExcludes = options && options.excludeTexts ? options.excludeTexts : [];
    const excludeSet = new Set();
    for (const item of rawExcludes) {
      if (typeof item === 'string' && item.trim()) excludeSet.add(item.trim());
    }
    const seed =
      typeof options.seed === 'number' && Number.isFinite(options.seed)
        ? Math.abs(Math.floor(options.seed))
        : 0;
    const explicitCheckIndex =
      typeof options.checkIndex === 'number' && Number.isFinite(options.checkIndex) && options.checkIndex >= 0
        ? Math.floor(options.checkIndex)
        : null;

    const drillList = Array.from(bank.drill);
    const unseenList = Array.from(bank.unseen);

    const rotate = (list, startOffset) => {
      if (!list.length) return [];
      const offset = ((startOffset % list.length) + list.length) % list.length;
      return [...list.slice(offset), ...list.slice(0, offset)];
    };

    const drillOffset = explicitCheckIndex !== null ? explicitCheckIndex * 3 : seed;
    const rotatedDrills = rotate(drillList, drillOffset);
    const drillCandidates = rotatedDrills.filter((line) => !excludeSet.has(line.trim()));
    const drillLines = (drillCandidates.length >= 3 ? drillCandidates : rotatedDrills).slice(0, 3);
    const drillSet = new Set(drillLines.map((l) => l.trim()));

    const checkOffset = explicitCheckIndex !== null ? explicitCheckIndex : seed;
    const rotatedUnseen = rotate(unseenList, checkOffset);
    const unseenCandidates = rotatedUnseen.filter(
      (line) => !excludeSet.has(line.trim()) && !drillSet.has(line.trim())
    );
    const verificationLine =
      unseenCandidates[0] ||
      rotatedUnseen.find((l) => !drillSet.has(l.trim())) ||
      unseenList[checkOffset % unseenList.length];
    const verificationOpportunities = analyzeRunSyntaxStats(verificationLine).categories[category].opportunities;
    const promptIdx = Math.max(0, unseenList.indexOf(verificationLine));

    return {
      category,
      catIdx: SYNTAX_CATEGORY_KEYS.indexOf(category),
      language,
      langIdx: PATTERN_LANGUAGES.indexOf(language),
      languageLabel: PATTERN_LANGUAGE_LABELS[language],
      depth,
      depthIdx: PATTERN_DEPTHS.indexOf(depth),
      label: meta.label,
      symbols: meta.symbols,
      drillLines,
      verificationLine,
      verificationOpportunities,
      promptIdx,
      unseenBankSize: unseenList.length,
      checkIndexUsed: checkOffset,
    };
  }

  function compareVerificationAgainstBaseline(category, baselineCategoryStats, verificationRunStats, completionInfo = null) {
    if (!SYNTAX_CATEGORY_SET.has(category)) return null;
    const meta = SYNTAX_CATEGORY_META[category];

    const baseOpp = Math.max(0, Number(baselineCategoryStats && baselineCategoryStats.opportunities) || 0);
    const baseTyp = Math.max(0, Math.min(baseOpp, Number(baselineCategoryStats && baselineCategoryStats.typos) || 0));
    const verOpp = Math.max(0, Number(verificationRunStats && verificationRunStats.opportunities) || 0);
    const verTyp = Math.max(0, Math.min(verOpp, Number(verificationRunStats && verificationRunStats.typos) || 0));

    if (
      completionInfo &&
      (completionInfo.speedWithheld === true || completionInfo.multiCharDetected === true)
    ) {
      return {
        comparable: false,
        status: 'multi_char_withheld',
        category,
        label: meta.label,
        outcome: 'withheld',
        outcomeLabel: 'Check withheld',
        speedWithheld: true,
        baseline: {
          opportunities: baseOpp,
          typos: baseTyp,
          errorRatePct: baseOpp > 0 ? +((baseTyp / baseOpp) * 100).toFixed(1) : 0,
        },
        verification: {
          opportunities: verOpp,
          typos: verTyp,
          errorRatePct: verOpp > 0 ? +((verTyp / verOpp) * 100).toFixed(1) : 0,
        },
        deltaPct: null,
        summaryText: 'Check withheld: multi-char input detected — type single keystrokes to verify',
      };
    }

    if (completionInfo && completionInfo.valid === false) {
      return {
        comparable: false,
        status: 'incomplete_span',
        category,
        label: meta.label,
        outcome: 'incomplete',
        outcomeLabel: 'Incomplete span',
        completedChars: completionInfo.completedChars || 0,
        expectedChars: completionInfo.expectedChars || 0,
        baseline: null,
        verification: null,
        deltaPct: null,
        summaryText: `Incomplete separate check line (${completionInfo.completedChars || 0}/${completionInfo.expectedChars || 0} chars) — finish the full line to compare against baseline.`,
      };
    }

    if (completionInfo && completionInfo.repeatedLine === true) {
      return {
        comparable: false,
        status: 'repeated_line',
        category,
        label: meta.label,
        outcome: 'withheld',
        outcomeLabel: 'Repeated line',
        baseline: {
          opportunities: baseOpp,
          typos: baseTyp,
          errorRatePct: baseOpp > 0 ? +((baseTyp / baseOpp) * 100).toFixed(1) : 0,
        },
        verification: {
          opportunities: verOpp,
          typos: verTyp,
          errorRatePct: verOpp > 0 ? +((verTyp / verOpp) * 100).toFixed(1) : 0,
        },
        deltaPct: null,
        summaryText: 'Check withheld: repeated line — run a fresh separate check line to compare.',
      };
    }

    if (
      baseOpp < MIN_RECOMMEND_OPPORTUNITIES ||
      baseTyp < MIN_RECOMMEND_TYPOS ||
      verOpp < MIN_RECOMMEND_OPPORTUNITIES
    ) {
      return {
        comparable: false,
        status: 'insufficient_sample',
        category,
        label: meta.label,
        outcome: 'unmeasured',
        outcomeLabel: 'Insufficient sample',
        baseline: {
          opportunities: baseOpp,
          typos: baseTyp,
          errorRatePct: baseOpp > 0 ? +((baseTyp / baseOpp) * 100).toFixed(1) : 0,
        },
        verification: {
          opportunities: verOpp,
          typos: verTyp,
          errorRatePct: verOpp > 0 ? +((verTyp / verOpp) * 100).toFixed(1) : 0,
        },
        deltaPct: null,
        summaryText: `${meta.label} comparison withheld — requires baseline >=${MIN_RECOMMEND_OPPORTUNITIES} opps & >=${MIN_RECOMMEND_TYPOS} typos and check line >=${MIN_RECOMMEND_OPPORTUNITIES} opps.`,
      };
    }

    const basePct = +((baseTyp / baseOpp) * 100).toFixed(1);
    const verPct = +((verTyp / verOpp) * 100).toFixed(1);
    const deltaPct = +(verPct - basePct).toFixed(1);
    const outcome = deltaPct < 0 ? 'improved' : deltaPct === 0 ? 'unchanged' : 'worse';
    const outcomeLabel = outcome === 'improved' ? 'Improved' : outcome === 'unchanged' ? 'Unchanged' : 'Worse';
    const deltaSign = deltaPct > 0 ? '+' : '';

    return {
      comparable: true,
      status: 'complete',
      category,
      label: meta.label,
      outcome,
      outcomeLabel,
      baseline: {
        opportunities: baseOpp,
        typos: baseTyp,
        errorRatePct: basePct,
      },
      verification: {
        opportunities: verOpp,
        typos: verTyp,
        errorRatePct: verPct,
      },
      deltaPct,
      summaryText: `This check line (${meta.label}): ${verTyp}/${verOpp} (${verPct.toFixed(1)}%) vs Baseline ${baseTyp}/${baseOpp} (${basePct.toFixed(1)}%) · ${deltaSign}${deltaPct.toFixed(1)} pts · ${outcomeLabel}`,
    };
  }

  function buildPatternExportPayload(profile, progression = null, options = {}) {
    const clean = clonePatternProfile(profile);
    const categories = {};
    for (const key of SYNTAX_CATEGORY_KEYS) {
      const opp = clean.categories[key].opportunities;
      const typ = Math.min(opp, clean.categories[key].typos);
      categories[key] = { opportunities: opp, typos: typ };
    }
    const payload = {
      schemaVersion: PATTERN_SCHEMA_VERSION,
      categories,
    };
    if (options && options.countsOnly === true) {
      return payload;
    }
    const extraWithheld =
      options && Array.isArray(options.withheldPromptKeys) ? options.withheldPromptKeys : null;
    const cleanProg =
      progression || extraWithheld ? cloneProgression(progression, extraWithheld) : null;
    if (cleanProg && hasAnyProgression(cleanProg)) {
      const exportProg = {
        checkRuns: cleanProg.checkRuns,
        nextCheckIndex: cleanProg.nextCheckIndex,
      };
      if (cleanProg.withheldPromptKeys.length > 0) {
        exportProg.withheldPromptKeys = cleanProg.withheldPromptKeys;
      }
      payload.progression = exportProg;
    }
    return payload;
  }

  function isPlainObject(val) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
    const proto = Object.getPrototypeOf(val);
    return proto === Object.prototype || proto === null;
  }

  function validatePatternProfileJson(input) {
    let parsed = input;
    if (typeof input === 'string') {
      const trimmed = input.trim();
      if (!trimmed) {
        return { ok: false, error: 'Pattern JSON file is empty.' };
      }
      try {
        parsed = JSON.parse(trimmed);
      } catch (_) {
        return { ok: false, error: 'Invalid JSON syntax in pattern file.' };
      }
    }

    if (!isPlainObject(parsed)) {
      return { ok: false, error: 'Pattern JSON root must be a plain object.' };
    }

    const topKeys = Object.keys(parsed);
    const allowedTop = new Set(['schemaVersion', 'categories', 'progression']);
    for (const k of topKeys) {
      if (!allowedTop.has(k)) {
        return { ok: false, error: `Rejected unknown top-level field "${k}". Only schemaVersion, categories, and optional progression are allowed.` };
      }
    }
    if (!Object.prototype.hasOwnProperty.call(parsed, 'schemaVersion') || !Object.prototype.hasOwnProperty.call(parsed, 'categories')) {
      return { ok: false, error: 'Pattern JSON must contain both "schemaVersion" and "categories".' };
    }
    if (typeof parsed.schemaVersion !== 'number' || !Number.isInteger(parsed.schemaVersion) || parsed.schemaVersion !== PATTERN_SCHEMA_VERSION) {
      return { ok: false, error: `Unsupported schemaVersion "${String(parsed.schemaVersion)}" (expected integer ${PATTERN_SCHEMA_VERSION}).` };
    }

    if (!isPlainObject(parsed.categories)) {
      return { ok: false, error: '"categories" must be a plain object.' };
    }

    const catKeys = Object.keys(parsed.categories);
    if (catKeys.length === 0) {
      return { ok: false, error: '"categories" must include at least one allowed syntax category.' };
    }

    const normalized = createEmptyPatternProfile();
    const allowedInner = new Set(['opportunities', 'typos']);

    for (const catKey of catKeys) {
      if (!SYNTAX_CATEGORY_SET.has(catKey)) {
        return { ok: false, error: `Rejected unknown syntax category "${catKey}".` };
      }
      const entry = parsed.categories[catKey];
      if (!isPlainObject(entry)) {
        return { ok: false, error: `Category "${catKey}" must be an object with integer opportunities and typos.` };
      }
      const innerKeys = Object.keys(entry);
      for (const ik of innerKeys) {
        if (!allowedInner.has(ik)) {
          return { ok: false, error: `Rejected unknown field "${ik}" inside category "${catKey}".` };
        }
      }
      if (!Object.prototype.hasOwnProperty.call(entry, 'opportunities') || !Object.prototype.hasOwnProperty.call(entry, 'typos')) {
        return { ok: false, error: `Category "${catKey}" must specify both "opportunities" and "typos".` };
      }
      const opp = entry.opportunities;
      const typ = entry.typos;
      if (typeof opp !== 'number' || !Number.isSafeInteger(opp) || opp < 0) {
        return { ok: false, error: `Category "${catKey}" opportunities must be a non-negative integer.` };
      }
      if (typeof typ !== 'number' || !Number.isSafeInteger(typ) || typ < 0) {
        return { ok: false, error: `Category "${catKey}" typos must be a non-negative integer.` };
      }
      if (typ > opp) {
        return { ok: false, error: `Category "${catKey}" typos (${typ}) cannot exceed opportunities (${opp}).` };
      }
      normalized.categories[catKey] = { opportunities: opp, typos: typ };
    }

    // Optional additive integer-only progression (reads v1.1-v1.7; exports strict integers only)
    const normalizedProgression = createEmptyProgression();
    if (Object.prototype.hasOwnProperty.call(parsed, 'progression')) {
      const prog = parsed.progression;
      if (!isPlainObject(prog)) {
        return { ok: false, error: '"progression" must be a plain object.' };
      }
      const allowedProgKeys = new Set(['checkRuns', 'nextCheckIndex', 'withheldPromptKeys']);
      for (const pk of Object.keys(prog)) {
        if (!allowedProgKeys.has(pk)) {
          return { ok: false, error: `Rejected unknown field "${pk}" inside progression.` };
        }
      }
      if (Object.prototype.hasOwnProperty.call(prog, 'checkRuns')) {
        if (!isPlainObject(prog.checkRuns)) {
          return { ok: false, error: '"progression.checkRuns" must be a plain object.' };
        }
        const v15MetaKeys = [
          'langIdx',
          'depthIdx',
          'catIdx',
          'promptIdx',
          'missed',
          'opportunities',
          'baselineMissed',
          'baselineOpportunities',
          'isReview',
          'postWithheldRetry',
        ];
        const v15MetaKeySet = new Set(v15MetaKeys);
        const legacyKeySet = new Set(['typos', 'missed', 'opportunities', 'errorRatePct']);
        for (const [ck, list] of Object.entries(prog.checkRuns)) {
          if (!SYNTAX_CATEGORY_SET.has(ck)) {
            return { ok: false, error: `Rejected unknown category "${ck}" inside progression.checkRuns.` };
          }
          if (!Array.isArray(list) || list.length > MAX_PROGRESSION_RUNS) {
            return { ok: false, error: `progression.checkRuns.${ck} must be an array of at most ${MAX_PROGRESSION_RUNS} runs.` };
          }
          const cleanRuns = [];
          for (const run of list) {
            if (!isPlainObject(run)) {
              return { ok: false, error: `Each entry in progression.checkRuns.${ck} must be a plain object.` };
            }
            const runKeys = Object.keys(run);
            const hasAnyV15Meta = runKeys.some((rk) =>
              rk === 'langIdx' ||
              rk === 'depthIdx' ||
              rk === 'catIdx' ||
              rk === 'promptIdx' ||
              rk === 'baselineMissed' ||
              rk === 'baselineOpportunities' ||
              rk === 'isReview' ||
              rk === 'postWithheldRetry'
            );
            if (hasAnyV15Meta) {
              for (const rk of runKeys) {
                if (!v15MetaKeySet.has(rk)) {
                  return { ok: false, error: `Rejected unknown field "${rk}" inside progression.checkRuns.${ck}.` };
                }
              }
              for (const reqKey of v15MetaKeys) {
                if (!Object.prototype.hasOwnProperty.call(run, reqKey)) {
                  return { ok: false, error: `progression.checkRuns.${ck} is missing required integer field "${reqKey}".` };
                }
                if (typeof run[reqKey] !== 'number' || !Number.isSafeInteger(run[reqKey])) {
                  return { ok: false, error: `progression.checkRuns.${ck}.${reqKey} must be a strict integer.` };
                }
              }
              if (run.catIdx < 0 || run.catIdx >= SYNTAX_CATEGORY_KEYS.length || SYNTAX_CATEGORY_KEYS[run.catIdx] !== ck) {
                return { ok: false, error: `progression.checkRuns.${ck}.catIdx does not match category "${ck}".` };
              }
              if (run.langIdx < 0 || run.langIdx >= PATTERN_LANGUAGES.length) {
                return { ok: false, error: `progression.checkRuns.${ck}.langIdx out of bounds.` };
              }
              if (run.depthIdx < 0 || run.depthIdx >= PATTERN_DEPTHS.length) {
                return { ok: false, error: `progression.checkRuns.${ck}.depthIdx out of bounds.` };
              }
              const bank = MULTI_LANG_DRILL_BANK[ck][PATTERN_LANGUAGES[run.langIdx]][PATTERN_DEPTHS[run.depthIdx]];
              if (run.promptIdx < 0 || run.promptIdx >= bank.unseen.length) {
                return { ok: false, error: `progression.checkRuns.${ck}.promptIdx out of bounds.` };
              }
              if (run.opportunities < 1 || run.missed < 0 || run.missed > run.opportunities) {
                return { ok: false, error: `progression.checkRuns.${ck} missed/opportunities out of bounds.` };
              }
              if (run.baselineOpportunities < 1 || run.baselineMissed < 0 || run.baselineMissed > run.baselineOpportunities) {
                return { ok: false, error: `progression.checkRuns.${ck} baselineMissed/baselineOpportunities out of bounds.` };
              }
              if ((run.isReview !== 0 && run.isReview !== 1) || (run.postWithheldRetry !== 0 && run.postWithheldRetry !== 1)) {
                return { ok: false, error: `progression.checkRuns.${ck} flags must be integer 0 or 1.` };
              }
              cleanRuns.push({
                langIdx: run.langIdx,
                depthIdx: run.depthIdx,
                catIdx: run.catIdx,
                promptIdx: run.promptIdx,
                missed: run.missed,
                opportunities: run.opportunities,
                baselineMissed: run.baselineMissed,
                baselineOpportunities: run.baselineOpportunities,
                isReview: run.isReview,
                postWithheldRetry: run.postWithheldRetry,
              });
              continue;
            }

            // Legacy v1.4 or minimal count-only progression entry (normalized to strict integer-only on load)
            for (const rk of runKeys) {
              if (!legacyKeySet.has(rk)) {
                return { ok: false, error: `Rejected unknown field "${rk}" inside progression.checkRuns.${ck}.` };
              }
            }
            if (
              typeof run.opportunities !== 'number' ||
              !Number.isSafeInteger(run.opportunities) ||
              run.opportunities < 1
            ) {
              return { ok: false, error: `progression.checkRuns.${ck} opportunities must be a positive integer.` };
            }
            const hasMissed = Object.prototype.hasOwnProperty.call(run, 'missed');
            const hasTypos = Object.prototype.hasOwnProperty.call(run, 'typos');
            if (!hasMissed && !hasTypos) {
              return { ok: false, error: `progression.checkRuns.${ck} must specify integer missed or typos.` };
            }
            const rawMissed = hasMissed ? run.missed : run.typos;
            if (
              typeof rawMissed !== 'number' ||
              !Number.isSafeInteger(rawMissed) ||
              rawMissed < 0 ||
              rawMissed > run.opportunities
            ) {
              return { ok: false, error: `progression.checkRuns.${ck} missed/typos must be an integer between 0 and opportunities.` };
            }
            if (
              Object.prototype.hasOwnProperty.call(run, 'errorRatePct') &&
              (typeof run.errorRatePct !== 'number' ||
                !Number.isFinite(run.errorRatePct) ||
                run.errorRatePct < 0 ||
                run.errorRatePct > 100)
            ) {
              return { ok: false, error: `progression.checkRuns.${ck} errorRatePct must be a number between 0 and 100.` };
            }
            cleanRuns.push({
              missed: rawMissed,
              opportunities: run.opportunities,
            });
          }
          if (cleanRuns.length > 0) normalizedProgression.checkRuns[ck] = cleanRuns;
        }
      }
      if (Object.prototype.hasOwnProperty.call(prog, 'nextCheckIndex')) {
        if (!isPlainObject(prog.nextCheckIndex)) {
          return { ok: false, error: '"progression.nextCheckIndex" must be a plain object.' };
        }
        for (const [nk, nv] of Object.entries(prog.nextCheckIndex)) {
          if (!isAllowedProgressionCursorKey(nk)) {
            return { ok: false, error: `Rejected unknown cursor key "${nk}" inside progression.nextCheckIndex.` };
          }
          if (typeof nv !== 'number' || !Number.isSafeInteger(nv) || nv < 0 || nv > 999) {
            return { ok: false, error: `progression.nextCheckIndex.${nk} must be an integer between 0 and 999.` };
          }
          normalizedProgression.nextCheckIndex[nk] = nv;
        }
      }
      if (Object.prototype.hasOwnProperty.call(prog, 'withheldPromptKeys')) {
        if (
          !Array.isArray(prog.withheldPromptKeys) ||
          prog.withheldPromptKeys.length > MAX_WITHHELD_PROMPT_KEYS
        ) {
          return {
            ok: false,
            error: `progression.withheldPromptKeys must be an array of at most ${MAX_WITHHELD_PROMPT_KEYS} integer tuples.`,
          };
        }
        for (const tuple of prog.withheldPromptKeys) {
          if (!Array.isArray(tuple) || tuple.length !== 4) {
            return {
              ok: false,
              error: 'Each entry in progression.withheldPromptKeys must be a 4-integer [langIdx, depthIdx, catIdx, promptIdx] tuple.',
            };
          }
          for (const v of tuple) {
            if (typeof v !== 'number' || !Number.isSafeInteger(v)) {
              return {
                ok: false,
                error: 'Every value in progression.withheldPromptKeys must be a strict integer.',
              };
            }
          }
          if (!isValidWithheldPromptKey(tuple)) {
            return {
              ok: false,
              error: 'progression.withheldPromptKeys contains an out-of-bounds prompt key.',
            };
          }
        }
        normalizedProgression.withheldPromptKeys = normalizeWithheldPromptKeys(prog.withheldPromptKeys);
      }
    }

    return { ok: true, profile: normalized, progression: normalizedProgression };
  }

  const REPLAY_FIXTURE = {
    durationSec: 45,
    restingBaseBpm: 64,
    passageText:
      'function coalesceFrames<T>(batch: ReadonlyArray<Frame<T>>): Window {\n  const stable = batch.filter((f) => f.ok && f.deltaMs <= 42);\n  return reduceCadence(stable, { holdThresholdMs: 6000 });\n}',
    holdZones: [
      { start: 20.6, end: 26.8, label: 'Hold · 6.2s' },
    ],
    exhaleResets: [
      { t: 29.4, reason: 'live_exhale' },
    ],
    blinkGaps: [],
    typos: [
      { t: 24.8, cursor: 98, note: "typo '(' · 24.8s" },
    ],
    blinks: [2.0, 5.1, 8.6, 12.4, 15.8, 19.6, 29.4, 32.3, 35.4, 39.2, 42.6],
  };

  function evalReplayWpm(t) {
    let v = 74 + 2.8 * Math.sin(t * 0.22);
    v -= 14 * Math.exp(-Math.pow((t - 24.8) / 2.9, 2));
    v += 4 * Math.exp(-Math.pow((t - 35.0) / 5.5, 2));
    return Math.max(54, Math.min(86, v));
  }

  function evalReplayPulseDelta(t) {
    const baselineWave = 0.9 + 0.2 * Math.cos((t - 26.2) * 0.22);
    const peakLift = 2.7 * Math.exp(-Math.pow((t - 26.2) / 5.0, 2));
    return Math.max(0.2, Math.min(4.8, baselineWave + peakLift));
  }

  function evalReplayBreath(t) {
    const wave = 0.82 * Math.cos(((t - 26.8) * Math.PI) / 2.6);
    let holdMask = 0;
    if (t > 19.6 && t < 27.8) {
      const rampIn = Math.min(1, Math.max(0, (t - 19.6) / 1.0));
      const rampOut = Math.min(1, Math.max(0, (27.8 - t) / 1.0));
      holdMask = Math.min(rampIn, rampOut);
    }
    const exhaleDip = -0.18 * Math.exp(-Math.pow((t - 29.4) / 0.85, 2));
    return Math.max(-1.05, Math.min(1.05, wave * (1 - holdMask) + 0.34 * holdMask + exhaleDip));
  }

  function buildPreviewReplayModel() {
    const dur = REPLAY_FIXTURE.durationSec;
    const stepCount = Math.round(dur * 10);
    const wpmSamples = [];
    const pulseDeltaSamples = [];
    const breathTrace = [];
    for (let i = 0; i <= stepCount; i++) {
      const t = +(i / 10).toFixed(1);
      wpmSamples.push({ t, wpm: +evalReplayWpm(t).toFixed(2) });
      pulseDeltaSamples.push({ t, deltaBpm: +evalReplayPulseDelta(t).toFixed(3) });
      const bVal = +evalReplayBreath(t).toFixed(4);
      breathTrace.push({ t, value: bVal, norm: bVal });
    }

    const txtLen = REPLAY_FIXTURE.passageText.length;
    const primaryFixtureTypo = REPLAY_FIXTURE.typos[0];
    const anchorCursor = primaryFixtureTypo.cursor;
    const anchorTimeSec = primaryFixtureTypo.t;
    const keyTimeline = [];
    for (let i = 0; i < txtLen; i++) {
      const t =
        i <= anchorCursor
          ? (i / Math.max(1, anchorCursor)) * anchorTimeSec
          : anchorTimeSec + ((i - anchorCursor) / Math.max(1, txtLen - 1 - anchorCursor)) * (dur - anchorTimeSec);
      keyTimeline.push({ t: +t.toFixed(2), cursor: i });
    }

    const typos = REPLAY_FIXTURE.typos.map((tp) => {
      const matchedKey = keyTimeline.find((ev) => ev.cursor === tp.cursor);
      const tExact = matchedKey ? matchedKey.t : tp.t;
      return {
        ...tp,
        t: tExact,
        wpm: Math.round(evalReplayWpm(tExact)),
      };
    });

    const primaryHoldRaw = REPLAY_FIXTURE.holdZones[0];
    const holdDurationSec = +(primaryHoldRaw.end - primaryHoldRaw.start).toFixed(1);
    const primaryTypo = typos[0];
    const leadTimeSec = +(primaryTypo.t - primaryHoldRaw.start).toFixed(1);

    let peakPulseSample = pulseDeltaSamples[0];
    for (const s of pulseDeltaSamples) {
      if (s.deltaBpm > peakPulseSample.deltaBpm) peakPulseSample = s;
    }
    const peakPulseDeltaBpm = +peakPulseSample.deltaBpm.toFixed(1);
    const primaryPulsePeakSec = +peakPulseSample.t.toFixed(1);

    let exhaleTrough = null;
    for (const s of breathTrace) {
      if (s.t >= primaryHoldRaw.end && s.t <= primaryHoldRaw.end + 4.5) {
        if (!exhaleTrough || s.norm < exhaleTrough.norm) exhaleTrough = s;
      }
    }
    const primaryExhaleSec = exhaleTrough ? +exhaleTrough.t.toFixed(1) : REPLAY_FIXTURE.exhaleResets[0].t;
    const settleSec = +(primaryExhaleSec - primaryHoldRaw.end).toFixed(1);

    const finalWpm = Math.round(
      wpmSamples.reduce((sum, s) => sum + s.wpm, 0) / Math.max(1, wpmSamples.length)
    );
    const finalAcc = +(((txtLen - typos.length) / Math.max(1, txtLen)) * 100).toFixed(1);
    const blinkRatePerMin = +((REPLAY_FIXTURE.blinks.length / dur) * 60).toFixed(1);
    const baseBpm = REPLAY_FIXTURE.restingBaseBpm;
    const peakDeltaStr = formatSignedBpm(peakPulseDeltaBpm);

    const holdZones = REPLAY_FIXTURE.holdZones.map((z) => {
      const zDur = +(z.end - z.start).toFixed(1);
      return {
        ...z,
        label: `Hold · ${zDur.toFixed(1)}s`,
        durationSec: zDur,
        clearedBy: 'live_exhale',
        settleSec,
      };
    });
    const exhaleResets = [{ t: primaryExhaleSec, reason: 'live_exhale' }];

    return {
      isPreview: true,
      speedWithheld: false,
      speedWithheldReason: null,
      mode: 'code',
      modeLabel: 'Code',
      langLabel: 'TypeScript',
      passageText: REPLAY_FIXTURE.passageText,
      keyTimeline,
      cameraUsed: true,
      fps: 29,
      durationSec: dur,
      actualDurationSec: dur,
      breathValidCoverageSec: dur,
      breathCoverageRatio: 1,
      breathMeasured: true,
      breathHoldThresholdSec: 6.0,
      breathRateBpm: null,
      restingBaseBpm: baseBpm,
      peakPulseDeltaBpm,
      finalWpm,
      finalAcc,
      blinkRatePerMin,
      wpmSamples,
      pulseDeltaSamples,
      breathTrace,
      holdZones,
      exhaleResets,
      typos,
      blinks: REPLAY_FIXTURE.blinks,
      blinkGaps: REPLAY_FIXTURE.blinkGaps,
      timingSequence: {
        leadTimeSec,
        matchedHolds: 1,
        primaryHoldStartSec: primaryHoldRaw.start,
        primaryFirstTypoSec: primaryTypo.t,
        primaryPulsePeakSec,
        primaryPulsePeakDeltaBpm: peakPulseDeltaBpm,
        primaryExhaleSec,
        primaryClearanceTag: 'Exhale auto-clear',
        primarySettleSec: settleSec,
      },
      headlineHtml: `Breath held <em>${leadTimeSec.toFixed(1)}s before</em> the bracket typo — cleared cleanly on exhale.`,
      headlineText: `Breath held ${leadTimeSec.toFixed(1)}s before the bracket typo — cleared cleanly on exhale.`,
      sublineHtml: `${dur}s TypeScript Sample Preview · <strong>${finalWpm} wpm</strong> · <strong>${finalAcc.toFixed(1)}% acc</strong> · Peak <strong>${peakDeltaStr} bpm</strong> vs ${baseBpm} bpm base · 1 hold (${holdDurationSec.toFixed(1)}s) · Exhale reset ${primaryExhaleSec.toFixed(1)}s`,
      sublineText: `${dur}s TypeScript Sample Preview · ${finalWpm} wpm · ${finalAcc.toFixed(1)}% acc · Peak ${peakDeltaStr} bpm vs ${baseBpm} bpm base · 1 hold (${holdDurationSec.toFixed(1)}s) · Exhale reset ${primaryExhaleSec.toFixed(1)}s`,
      callout: null,
      insights: {
        timingHtml: `The bracket typo began <strong>${leadTimeSec.toFixed(1)}s after</strong> chest motion flattened — pulse peaked at ${peakDeltaStr} bpm at ${primaryPulsePeakSec.toFixed(1)}s.`,
        timingText: `The bracket typo began ${leadTimeSec.toFixed(1)}s after chest motion flattened — pulse peaked at ${peakDeltaStr} bpm at ${primaryPulsePeakSec.toFixed(1)}s.`,
        exhaleHtml: `Exhale auto-clear detected at <strong>${primaryExhaleSec.toFixed(1)}s</strong>; pulse settled toward resting base over the next ${settleSec.toFixed(1)}s.`,
        exhaleText: `Exhale auto-clear detected at ${primaryExhaleSec.toFixed(1)}s; pulse settled toward resting base over the next ${settleSec.toFixed(1)}s.`,
        blinkHtml: `<strong>${REPLAY_FIXTURE.blinks.length} blinks recorded</strong> across this offline preview.`,
        blinkText: `${REPLAY_FIXTURE.blinks.length} blinks recorded across this offline preview.`,
      },
      initialScrubTimeSec: primaryTypo.t,
      evalWpm: evalReplayWpm,
      evalPulseDelta: evalReplayPulseDelta,
      evalBreath: evalReplayBreath,
      findHoldZone: (t) => holdZones.find((z) => t >= z.start && t <= z.end) || null,
      isInHoldZone: (t) => holdZones.some((z) => t >= z.start && t <= z.end),
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      buildReplayModel,
      buildPreviewReplayModel,
      sampleSeriesAt,
      extractRoughPhrase,
      getRequiredSpanCharIndices,
      sliceAttemptToSpan,
      computeAttemptDelta,
      hasValidBreathMeasurement,
      SYNTAX_CATEGORY_KEYS,
      SYNTAX_CATEGORY_META,
      PATTERN_LANGUAGES,
      PATTERN_DEPTHS,
      MULTI_LANG_DRILL_BANK,
      CUSTOM_CODE_EXAMPLES,
      normalizeCodeLine,
      parsePastedCodeOrDiff,
      buildSelectedCustomCodeText,
      createEmptyProgression,
      cloneProgression,
      hasAnyProgression,
      isValidWithheldPromptKey,
      normalizeWithheldPromptKeys,
      hasWithheldPromptKey,
      addWithheldPromptKey,
      computeRunErrorRatePct,
      isFullPromptMetaRun,
      summarizeCheckProgression,
      pickPrimarySameLineCategory,
      getDrillSlotKey,
      formatPatternShortfall,
      classifySyntaxChar,
      createEmptyPatternProfile,
      analyzeRunSyntaxStats,
      mergePatternProfiles,
      evaluateSyntaxWeaknesses,
      generateSyntaxDrillPack,
      compareVerificationAgainstBaseline,
      buildPatternExportPayload,
      validatePatternProfileJson,
    };
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }

  /* ========================================================================
     Curated Passage Accessor (with VM-harness fallback when passages.js omitted)
     ======================================================================== */
  const FALLBACK_PASSAGES = {
    prose: [
      {
        id: 'prose-fallback-01',
        title: 'Quiet Rhythm',
        lang: 'Prose',
        text:
          'steady typing depends less on raw speed than on noticing the quiet pause around a missed key, easing your shoulders, and letting the next line fall back into rhythm',
      },
    ],
    code: [
      {
        id: 'code-fallback-01',
        title: 'Frame Coalescer',
        lang: 'TypeScript',
        text:
          'const settle = (trace: number[]) => trace.slice(-12).reduce((a, b) => a + b, 0) / 12; if (pulseDelta <= 6 && breathSteady) streak += 0.2;',
      },
    ],
  };

  function getLibrary() {
    if (window.KEYCADENCE_PASSAGES && Array.isArray(window.KEYCADENCE_PASSAGES.prose)) {
      return window.KEYCADENCE_PASSAGES;
    }
    return FALLBACK_PASSAGES;
  }

  /* ========================================================================
     Offline Preview Fixtures (Strictly gated behind explicit ?preview=...)
     ======================================================================== */
  const PREVIEW_FIXTURES = {
    calibrating: {
      state: 'calibrating',
      cameraOn: true,
      proseCursor: 46,
      codeCursor: 32,
      wrongIndices: [],
      elapsedSec: 7.6,
      wpm: 72,
      acc: 98.6,
      fps: 29,
      pulseWarmupElapsedSec: 8,
      breathWarmupElapsedSec: 17,
      framing: {
        status: 'aligned',
        ringTone: 'jade',
        label: 'Aligned · Ready · 29 fps',
        shortLabel: '29 fps · Aligned',
      },
    },
    tension: {
      state: 'tension',
      cameraOn: true,
      mode: 'code',
      proseCursor: 118,
      codeCursor: 98,
      proseWrongIndices: [108],
      codeWrongIndices: [],
      elapsedSec: 17.3,
      wpm: 68,
      acc: 97.4,
      fps: 29,
      streakWords: 0,
      multiplier: 1.0,
      baselineBpm: 64,
      pulseDelta: 2.4,
      breathRate: 14.2,
      breathHoldSec: 6.2,
      blinkRate: 11,
      framing: {
        status: 'aligned',
        ringTone: 'jade',
        label: 'Aligned · Ready · 29 fps',
        shortLabel: '29 fps · Aligned',
      },
    },
  };

  /* ========================================================================
     Tactile Web Audio Synthesizer (Zero External Audio Files · Gesture-Safe)
     ======================================================================== */
  class TactileAudioEngine {
    constructor() {
      this.ctx = null;
      this.enabled = true;
      this.scale = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33];
    }

    ensureContext() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          try {
            this.ctx = new AudioCtx();
          } catch (_) {
            return null;
          }
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    playKeyHit(streakIndex = 0) {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(184 + (streakIndex % 4) * 8, now);
      osc.frequency.exponentialRampToValueAtTime(68, now + 0.028);
      gain.gain.setValueAtTime(0.048, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.034);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.036);

      if (streakIndex > 0 && streakIndex % 6 === 0) {
        const freq = this.scale[Math.floor(streakIndex / 6) % this.scale.length];
        const tone = ctx.createOscillator();
        const tGain = ctx.createGain();
        tone.type = 'sine';
        tone.frequency.setValueAtTime(freq, now);
        tGain.gain.setValueAtTime(0.018, now);
        tGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
        tone.connect(tGain).connect(ctx.destination);
        tone.start(now);
        tone.stop(now + 0.23);
      }
    }

    playTypo() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(138, now);
      osc.frequency.exponentialRampToValueAtTime(84, now + 0.085);
      gain.gain.setValueAtTime(0.055, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.1);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.11);
    }

    playBreathLockPing() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(329.63, now);
      osc.frequency.exponentialRampToValueAtTime(293.66, now + 0.35);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.028, now + 0.06);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.44);
    }

    playBaselineLocked() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      [392.0, 523.25].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.09);
        gain.gain.setValueAtTime(0.0001, now + i * 0.09);
        gain.gain.linearRampToValueAtTime(0.028, now + i * 0.09 + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.45);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + i * 0.09);
        osc.stop(now + i * 0.09 + 0.48);
      });
    }

    playExhaleResolve() {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      [293.66, 440.0, 554.37, 659.25].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + i * 0.055);
        gain.gain.setValueAtTime(0.0001, now + i * 0.055);
        gain.gain.linearRampToValueAtTime(0.026, now + i * 0.055 + 0.07);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.055 + 0.8);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + i * 0.055);
        osc.stop(now + i * 0.055 + 0.84);
      });
    }
  }

  /* ========================================================================
     Theme Palette Helper (Canvas + SVG Dual-Theme Tokens)
     ======================================================================== */
  function getThemePalette(theme) {
    if (theme === 'obsidian') {
      return {
        isDark: true,
        canvas: '#15171b',
        ink: '#f7f8f8',
        stone: '#d2d7e0',
        ash: '#9ca3af',
        hairline: 'rgba(255, 255, 255, 0.10)',
        calm: '#2fb852',
        calmSoft: 'rgba(47, 184, 82, 0.14)',
        hold: '#e5a13e',
        holdBand: 'rgba(229, 161, 62, 0.14)',
        holdCap: 'rgba(229, 161, 62, 0.68)',
        holdText: '#f4c171',
        pulseVeil: 'rgba(229, 161, 62, 0.48)',
        error: '#f87171',
        primary: '#2560cf',
        tick: 'rgba(156, 163, 175, 0.48)',
        tickHold: 'rgba(229, 161, 62, 0.54)',
        blink: '#9ca3af',
        placeholderBg: '#1b1e24',
        placeholderSilhouette: 'rgba(247, 248, 248, 0.16)',
      };
    }
    return {
      isDark: false,
      canvas: '#fffdf8',
      ink: '#1c1b1a',
      stone: '#4a4741',
      ash: '#57534d',
      hairline: 'rgba(28, 27, 26, 0.10)',
      calm: '#4d6850',
      calmSoft: 'rgba(77, 104, 80, 0.13)',
      hold: '#a66914',
      holdBand: 'rgba(188, 146, 76, 0.16)',
      holdCap: 'rgba(166, 105, 20, 0.62)',
      holdText: '#684d07',
      pulseVeil: 'rgba(107, 68, 61, 0.38)',
      error: '#c72916',
      primary: '#215ec4',
      tick: 'rgba(87, 83, 77, 0.36)',
      tickHold: 'rgba(166, 105, 20, 0.46)',
      blink: '#57534d',
      placeholderBg: '#ece5d9',
      placeholderSilhouette: 'rgba(28, 27, 26, 0.14)',
    };
  }

  /* ========================================================================
     Studio Application State & DOM Handles
     ======================================================================== */
  const params = new URLSearchParams(window.location.search);
  const VALID_PREVIEW_MODES = new Set(['consent', 'calibrating', 'tension', 'replay']);
  const hasPreviewParam = params.has('preview');
  const rawPreviewValue = hasPreviewParam ? (params.get('preview') || '').trim().toLowerCase() : null;
  const previewMode = hasPreviewParam
    ? VALID_PREVIEW_MODES.has(rawPreviewValue)
      ? rawPreviewValue
      : 'invalid'
    : null;
  const isStaticCapture = params.get('static') === '1' || Boolean(previewMode);

  function readInitialTheme() {
    if (document.documentElement && document.documentElement.dataset && document.documentElement.dataset.theme === 'obsidian') {
      return 'obsidian';
    }
    try {
      if (typeof localStorage !== 'undefined' && localStorage.getItem('keycadence-theme') === 'obsidian') {
        return 'obsidian';
      }
    } catch (_) {}
    return 'paper';
  }

  const app = {
    theme: readInitialTheme(),
    state: 'calm', // 'calibrating' | 'calm' | 'tension' | 'replay'
    prevState: 'calm',
    passageMode: 'prose', // 'prose' | 'code' | 'custom'
    sprintMode: 'passage', // 'passage' | '45s' | '60s' | 'zen'
    proseIndex: 0,
    codeIndex: 0,
    customText: '',
    customFormat: 'prose',
    customParsed: null,
    customSelectedLineIndices: [],
    customLineMeta: [],
    activePassageText: '',
    activePassageTitle: 'Quiet Rhythm',
    activePassageLang: 'Prose',
    autoIndentSet: new Set(),

    // Drill Rough Phrase closed loop
    drillActive: false,
    drillText: '',
    drillIsCode: false,
    drillAttemptNumber: 0,
    drillSpan: null,
    drillBaselineAttempt: null,
    lastAttemptDelta: null,
    latestSameLineRetry: null,
    samplePreviewActive: Boolean(previewMode),
    localInteractiveSession: false,
    clearEpoch: 0,
    sprintMultiCharInput: false,
    rafRunning: false,
    mobileControlsOpen: false,
    lastBeforeInputAt: 0,
    pasteHintText: '',

    // Personal Syntax Weakness Profile, Multi-Language Drills & Progression (RAM only)
    weaknessProfile: createEmptyPatternProfile(),
    sessionBaselineProfile: createEmptyPatternProfile(),
    drillPracticeProfile: createEmptyPatternProfile(),
    importedPatternBaseline: null,
    patternProgression: createEmptyProgression(),
    withheldPromptKeys: [],
    patternLanguage: 'typescript',
    patternDepth: 'standard',
    selectedPatternCategory: null,
    seenPassageTexts: new Set(),
    weaknessDrillSession: null,
    verificationResult: null,
    patternErrorMsg: '',
    patternImportStatus: '',
    patternSeed: 0,

    // Adaptive Breath-Hold Cue Sensitivity (RAM only · 0 disk write)
    breathHoldThresholdSec: 6,

    // In-memory 5-sprint RAM history rail (never persisted to disk)
    ramHistory: [],
    activeHistoryIdx: -1,
    sprintCounter: 0,

    // Camera lifecycle
    cameraState: 'off', // 'off' | 'starting' | 'active' | 'stopping' | 'error'
    cameraOn: false,
    cameraBusy: false,
    pendingStartInFlight: false,
    pendingStartCount: 0,
    cameraError: null,
    startAttemptId: 0,
    ownerToken: null,
    ownerConflict: false,
    heartbeatTimer: null,
    sseConnected: false,
    sseReadyPromise: null,
    lastPulseUpdatePerfMs: null,
    lastBreathTraceUpdatePerfMs: null,
    lastBreathRateUpdatePerfMs: null,
    lastBlinkUpdatePerfMs: null,
    pipVisible: true,
    hasLiveVideoFrame: false,
    calibrationSkipped: false,
    baselineLockChimePlayed: false,
    cameraBudgetMs: null,
    cameraBudgetRemainingMs: null,
    fps: null,

    // Typing sprint state
    cursor: 0,
    wrongSet: new Set(),
    liveTypedCount: 0,
    liveErrors: 0,
    sprintStartMs: null,
    previewElapsedSec: null,
    wpm: 0,
    acc: 100.0,
    streakWords: 0,
    multiplier: 1.0,

    // Honest vitals: null until SDK emits stable: true
    baselineBpm: null,
    pulseDelta: null,
    breathRate: null,
    breathHoldSec: 0,
    blinkRate: null,
    calibration: {
      isCalibrating: false,
      pulseStable: false,
      breathStable: false,
      breathRateStable: false,
      blinkStable: false,
      pulseWarmupTargetSec: 12,
      breathWarmupTargetSec: 30,
      pulseWarmupElapsedSec: 0,
      breathWarmupElapsedSec: 0,
    },
    framing: {
      status: 'off',
      ringTone: 'muted',
      label: 'Keyboard-only mode · Camera off',
      shortLabel: 'Camera off',
    },
    liveUpperTrace: [],
    calibratingPreviewTrace: [],
    livePulseHistory: [],
    liveBlinks: [],
    liveKeystrokes: [],
    activeHoldStartSec: null,
    sessionClockOriginMs: null,
    sprintWpmSamples: [],
    sprintTypos: [],
    sprintKeyTimeline: [],
    sprintCompleting: false,
    sprintFirstKeySent: false,

    // Interactive Session Replay state
    replayModel: null,
    replayRenderedModel: null,
    scrubTimeSec: 0,
    replayPlaying: false,
    replaySpeed: 1,
    activeRoughPhrase: null,

    caretPos: { x: 0, y: 0 },
    animPhase: 0,
    audio: new TactileAudioEngine(),
    keyEvents: [],
    eventSource: null,
  };

  function prefersReducedMotion() {
    return Boolean(
      typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  const dom = {
    body: document.body,
    brandReplayTag: document.getElementById('brandReplayTag'),
    typingStage: document.getElementById('typingStage'),
    replayStage: document.getElementById('replayStage'),
    typingRunway: document.getElementById('typingRunway'),
    mobileInputBridge: document.getElementById('mobileInputBridge'),
    runwayText: document.getElementById('runwayText'),
    smoothCaret: document.getElementById('smoothCaret'),
    caretHalo: document.getElementById('caretHalo'),
    progressFill: document.getElementById('progressFill'),

    wpmCluster: document.getElementById('wpmCluster'),
    zenModeTag: document.getElementById('zenModeTag'),
    liveWpm: document.getElementById('liveWpm'),
    liveWpmUnit: document.getElementById('liveWpmUnit'),
    liveAcc: document.getElementById('liveAcc'),
    flowBadge: document.getElementById('flowBadge'),
    flowBadgeText: document.getElementById('flowBadgeText'),
    pulseDeltaVal: document.getElementById('pulseDeltaVal'),
    breathStateVal: document.getElementById('breathStateVal'),
    breathStateUnit: document.getElementById('breathStateUnit'),
    blinkRateVal: document.getElementById('blinkRateVal'),
    signalBreath: document.getElementById('signalBreath'),
    signalBlink: document.getElementById('signalBlink'),

    sightlineDot: document.getElementById('sightlineDot'),
    sightlineText: document.getElementById('sightlineText'),
    passageCaption: document.getElementById('passageCaption'),
    sprintClockMeta: document.getElementById('sprintClockMeta'),
    camStatusText: document.getElementById('camStatusText'),
    camToggleBtn: document.getElementById('camToggleBtn'),
    camToggleLabel: document.getElementById('camToggleLabel'),
    topNewSprintBtn: document.getElementById('topNewSprintBtn'),

    themePaperBtn: document.getElementById('themePaperBtn'),
    themeObsidianBtn: document.getElementById('themeObsidianBtn'),
    mobileControlsToggle: document.getElementById('mobileControlsToggle'),
    mobileControlsLabel: document.getElementById('mobileControlsLabel'),

    preflightStrip: document.getElementById('preflightStrip'),
    preflightLens: document.getElementById('preflightLens'),
    preflightMirrorImg: document.getElementById('preflightMirrorImg'),
    preflightPlaceholder: document.getElementById('preflightPlaceholder'),
    preflightFpsTag: document.getElementById('preflightFpsTag'),
    preflightTitle: document.getElementById('preflightTitle'),
    preflightFramingHint: document.getElementById('preflightFramingHint'),
    pulseWarmupBar: document.getElementById('pulseWarmupBar'),
    breathWarmupBar: document.getElementById('breathWarmupBar'),
    pulseLockNote: document.getElementById('pulseLockNote'),
    breathLockNote: document.getElementById('breathLockNote'),
    skipCalibrationBtn: document.getElementById('skipCalibrationBtn'),
    sessionBudgetNote: document.getElementById('sessionBudgetNote'),

    drillBanner: document.getElementById('drillBanner'),
    drillBannerLabel: document.getElementById('drillBannerLabel'),
    exitDrillBtn: document.getElementById('exitDrillBtn'),

    mirrorPip: document.getElementById('mirrorPip'),
    mirrorPipFrame: document.getElementById('mirrorPipFrame'),
    mirrorPipImg: document.getElementById('mirrorPipImg'),
    mirrorPipPlaceholder: document.getElementById('mirrorPipPlaceholder'),
    pipStatusDot: document.getElementById('pipStatusDot'),
    pipStatusText: document.getElementById('pipStatusText'),
    pipCloseBtn: document.getElementById('pipCloseBtn'),
    pipToggleBtn: document.getElementById('pipToggleBtn'),
    pipToggleLabel: document.getElementById('pipToggleLabel'),

    subcueText: document.getElementById('subcueText'),
    warmupPills: document.getElementById('warmupPills'),
    pulseWarmupPill: document.getElementById('pulseWarmupPill'),
    breathWarmupPill: document.getElementById('breathWarmupPill'),
    keyboardExhaleBtn: document.getElementById('keyboardExhaleBtn'),
    nextPassageBtn: document.getElementById('nextPassageBtn'),
    restartSprintBtn: document.getElementById('restartSprintBtn'),
    horizonDetail: document.getElementById('horizonDetail'),
    horizonHoldLegendText: document.getElementById('horizonHoldLegendText'),

    breathCanvas: document.getElementById('breathHorizonCanvas'),
    replayCanvas: document.getElementById('replayCanvas'),
    replayCanvasWrap: document.getElementById('replayCanvasWrap'),
    replaySvg: document.getElementById('replaySvg'),
    replayScrubberLine: document.getElementById('replayScrubberLine'),
    replayScrubberDot: document.getElementById('replayScrubberDot'),
    replayScrubReadout: document.getElementById('replayScrubReadout'),
    replayEyebrow: document.getElementById('replayEyebrow'),
    replayHeroWpm: document.getElementById('replayHeroWpm'),
    replayHeroStats: document.getElementById('replayHeroStats'),
    replayHeadline: document.getElementById('replayHeadline'),
    replaySubline: document.getElementById('replaySubline'),
    replayPlayBtn: document.getElementById('replayPlayBtn'),
    replayPlayIcon: document.getElementById('replayPlayIcon'),
    replayPlayLabel: document.getElementById('replayPlayLabel'),
    replaySpeed1x: document.getElementById('replaySpeed1x'),
    replaySpeed2x: document.getElementById('replaySpeed2x'),
    replayClock: document.getElementById('replayClock'),
    replayPhrasePreview: document.getElementById('replayPhrasePreview'),

    drillKicker: document.getElementById('drillKicker'),
    drillPhraseQuote: document.getElementById('drillPhraseQuote'),
    drillPhraseBtn: document.getElementById('drillPhraseBtn'),
    drillPhraseBtnLabel: document.getElementById('drillPhraseBtnLabel'),
    jumpOverlapBtn: document.getElementById('jumpOverlapBtn'),
    jumpOverlapBtnLabel: document.getElementById('jumpOverlapBtnLabel'),
    attemptDeltaPanel: document.getElementById('attemptDeltaPanel'),
    attemptDeltaKicker: document.getElementById('attemptDeltaKicker'),
    attemptDeltaScopeNote: document.getElementById('attemptDeltaScopeNote'),
    attemptDeltaGrid: document.getElementById('attemptDeltaGrid'),
    proofPanel: document.getElementById('proofPanel'),
    proofSameLineVal: document.getElementById('proofSameLineVal'),
    proofSameLineCat: document.getElementById('proofSameLineCat'),
    proofSameLineMeta: document.getElementById('proofSameLineMeta'),
    proofViewRetryBtn: document.getElementById('proofViewRetryBtn'),
    proofCheckLineVal: document.getElementById('proofCheckLineVal'),
    proofCheckLineMeta: document.getElementById('proofCheckLineMeta'),
    proofRetryCheckBtn: document.getElementById('proofRetryCheckBtn'),
    proofMultiSessionVal: document.getElementById('proofMultiSessionVal'),
    proofMultiSessionMeta: document.getElementById('proofMultiSessionMeta'),
    ramHistoryRail: document.getElementById('ramHistoryRail'),
    ramHistoryCount: document.getElementById('ramHistoryCount'),
    ramHistoryChips: document.getElementById('ramHistoryChips'),

    insightTiming: document.getElementById('insightTiming'),
    insightExhale: document.getElementById('insightExhale'),
    insightBlink: document.getElementById('insightBlink'),

    audioToggleBtn: document.getElementById('audioToggleBtn'),
    audioLabel: document.getElementById('audioLabel'),
    audioIconOn: document.getElementById('audioIconOn'),
    audioIconOff: document.getElementById('audioIconOff'),
    modeButtons: document.querySelectorAll('[data-passage-mode]'),
    sprintModeButtons: document.querySelectorAll('button[data-sprint-mode]'),

    consentDialog: document.getElementById('consentDialog'),
    consentCheck: document.getElementById('consentCheck'),
    openConsentBtn: document.getElementById('openConsentBtn'),
    openPatternsBtn: document.getElementById('openPatternsBtn'),
    footerPatternsBtn: document.getElementById('footerPatternsBtn'),
    patternsNavDot: document.getElementById('patternsNavDot'),
    closeConsentBtn: document.getElementById('closeConsentBtn'),
    confirmCameraBtn: document.getElementById('confirmCameraBtn'),
    confirmCameraLabel: document.getElementById('confirmCameraLabel'),
    modalStopCameraBtn: document.getElementById('modalStopCameraBtn'),
    keyboardOnlyBtn: document.getElementById('keyboardOnlyBtn'),
    previewBadge: document.getElementById('previewBadge'),
    consentPreviewBadge: document.getElementById('consentPreviewBadge'),
    breathThresh4Btn: document.getElementById('breathThresh4Btn'),
    breathThresh6Btn: document.getElementById('breathThresh6Btn'),
    breathThresh8Btn: document.getElementById('breathThresh8Btn'),
    liveReadinessDot: document.getElementById('liveReadinessDot'),
    liveReadinessSpec: document.getElementById('liveReadinessSpec'),
    liveReadinessStatus: document.getElementById('liveReadinessStatus'),

    weaknessCard: document.getElementById('weaknessCard'),
    weaknessKicker: document.getElementById('weaknessKicker'),
    weaknessRecommendation: document.getElementById('weaknessRecommendation'),
    weaknessStatusPill: document.getElementById('weaknessStatusPill'),
    weaknessVerdictBox: document.getElementById('weaknessVerdictBox'),
    replayTrendSparkline: document.getElementById('replayTrendSparkline'),
    replayPatternImportStatus: document.getElementById('replayPatternImportStatus'),
    replayPatternError: document.getElementById('replayPatternError'),
    replayPatternErrorText: document.getElementById('replayPatternErrorText'),
    weaknessCategoryGrid: document.getElementById('weaknessCategoryGrid'),
    replayStartPatternDrillBtn: document.getElementById('replayStartPatternDrillBtn'),
    replayStartPatternDrillLabel: document.getElementById('replayStartPatternDrillLabel'),
    replayExportPatternBtn: document.getElementById('replayExportPatternBtn'),
    replayExportPatternV1Btn: document.getElementById('replayExportPatternV1Btn'),
    replayImportPatternBtn: document.getElementById('replayImportPatternBtn'),

    patternDialog: document.getElementById('patternDialog'),
    closePatternBtn: document.getElementById('closePatternBtn'),
    dialogPatternStatusPill: document.getElementById('dialogPatternStatusPill'),
    patLangTsBtn: document.getElementById('patLangTsBtn'),
    patLangPyBtn: document.getElementById('patLangPyBtn'),
    patLangRsBtn: document.getElementById('patLangRsBtn'),
    patLangSqlBtn: document.getElementById('patLangSqlBtn'),
    patDepthStdBtn: document.getElementById('patDepthStdBtn'),
    patDepthDeepBtn: document.getElementById('patDepthDeepBtn'),
    patternErrorBanner: document.getElementById('patternErrorBanner'),
    patternErrorBannerText: document.getElementById('patternErrorBannerText'),
    patternImportStatus: document.getElementById('patternImportStatus'),
    dialogVerificationBox: document.getElementById('dialogVerificationBox'),
    dialogTrendSparkline: document.getElementById('dialogTrendSparkline'),
    dialogCategoryGrid: document.getElementById('dialogCategoryGrid'),
    dialogRecommendationReason: document.getElementById('dialogRecommendationReason'),
    resetPatternFocusBtn: document.getElementById('resetPatternFocusBtn'),
    dialogRecommendationText: document.getElementById('dialogRecommendationText'),
    dialogDrillPreview: document.getElementById('dialogDrillPreview'),
    startPatternDrillBtn: document.getElementById('startPatternDrillBtn'),
    startPatternDrillLabel: document.getElementById('startPatternDrillLabel'),
    exportPatternJsonBtn: document.getElementById('exportPatternJsonBtn'),
    exportPatternV1Btn: document.getElementById('exportPatternV1Btn'),
    importPatternJsonBtn: document.getElementById('importPatternJsonBtn'),
    patternFileInput: document.getElementById('patternFileInput'),

    customPasteDialog: document.getElementById('customPasteDialog'),
    closeCustomBtn: document.getElementById('closeCustomBtn'),
    cancelCustomBtn: document.getElementById('cancelCustomBtn'),
    customTextInput: document.getElementById('customTextInput'),
    customCharCount: document.getElementById('customCharCount'),
    customFmtProse: document.getElementById('customFmtProse'),
    customFmtCode: document.getElementById('customFmtCode'),
    customExTsBtn: document.getElementById('customExTsBtn'),
    customExPyBtn: document.getElementById('customExPyBtn'),
    customExRsBtn: document.getElementById('customExRsBtn'),
    customExSqlBtn: document.getElementById('customExSqlBtn'),
    customLinePicker: document.getElementById('customLinePicker'),
    customPickerSummary: document.getElementById('customPickerSummary'),
    customSelectAllLinesBtn: document.getElementById('customSelectAllLinesBtn'),
    customLineList: document.getElementById('customLineList'),
    applyCustomBtn: document.getElementById('applyCustomBtn'),

    replayNewSprintBtn: document.getElementById('replayNewSprintBtn'),
    exportJsonBtn: document.getElementById('exportJsonBtn'),
    clearSessionBtn: document.getElementById('clearSessionBtn'),
    footerExportBtn: document.getElementById('footerExportBtn'),
    footerClearBtn: document.getElementById('footerClearBtn'),
    replayCameraError: document.getElementById('replayCameraError'),
    replayCameraErrorText: document.getElementById('replayCameraErrorText'),
    replayRetryStopBtn: document.getElementById('replayRetryStopBtn'),
    consentCameraError: document.getElementById('consentCameraError'),
    consentCameraErrorText: document.getElementById('consentCameraErrorText'),
    studioToast: document.getElementById('studioToast'),
  };

  let toastTimer = null;
  function showToast(msg) {
    if (!dom.studioToast) return;
    dom.studioToast.textContent = msg;
    dom.studioToast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.studioToast.hidden = true;
    }, 2800);
  }

  /* ========================================================================
     Theme Toggle (Warm Paper default <-> Obsidian) & Segmented Pill Thumb
     ======================================================================== */
  function setBtnLabel(btn, labelEl, text) {
    if (!btn) return;
    if (labelEl && typeof btn.contains === 'function' && btn.contains(labelEl)) {
      labelEl.textContent = text;
    } else {
      btn.textContent = text;
    }
  }

  function syncSegmentedThumbs() {
    if (typeof document.querySelectorAll !== 'function') return;
    const groups = document.querySelectorAll('.seg-pill-group');
    if (!groups || typeof groups.forEach !== 'function') return;
    groups.forEach((group) => {
      if (!group || typeof group.querySelector !== 'function') return;
      const thumb = group.querySelector('.seg-thumb');
      const active = group.querySelector('.is-active');
      if (!thumb || !active || !active.offsetWidth) {
        if (group.dataset) delete group.dataset.segReady;
        return;
      }
      thumb.style.width = `${active.offsetWidth}px`;
      thumb.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;
      if (group.dataset) group.dataset.segReady = 'true';
    });
  }

  function applyTheme(nextTheme, persist = true) {
    const theme = nextTheme === 'obsidian' ? 'obsidian' : 'paper';
    app.theme = theme;
    if (document.documentElement && document.documentElement.dataset) {
      document.documentElement.dataset.theme = theme;
    }
    if (dom.body && dom.body.dataset) {
      dom.body.dataset.theme = theme;
    }
    if (typeof document.querySelector === 'function') {
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.setAttribute('content', theme === 'obsidian' ? 'dark' : 'light');
    }
    if (dom.themePaperBtn) {
      dom.themePaperBtn.classList.toggle('is-active', theme === 'paper');
      dom.themePaperBtn.setAttribute('aria-pressed', String(theme === 'paper'));
    }
    if (dom.themeObsidianBtn) {
      dom.themeObsidianBtn.classList.toggle('is-active', theme === 'obsidian');
      dom.themeObsidianBtn.setAttribute('aria-pressed', String(theme === 'obsidian'));
    }
    syncSegmentedThumbs();
    if (persist) {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('keycadence-theme', theme);
        }
      } catch (_) {}
    }
    drawPipPlaceholder(dom.mirrorPipPlaceholder);
    drawPipPlaceholder(dom.preflightPlaceholder);
    if (app.state === 'replay') {
      drawReplayCanvas(false);
    } else {
      drawBreathHorizon();
    }
  }

  /* ========================================================================
     Passage Loading & Timed-Mode Seamless Extension
     ======================================================================== */
  function loadActivePassage() {
    if (app.drillActive && app.drillText) {
      app.activePassageText = app.drillText;
      app.activePassageTitle = 'Rough Phrase Drill';
      app.activePassageLang = app.drillIsCode ? 'Code Drill' : 'Composure Drill';
      dom.body.dataset.mode = app.drillIsCode ? 'code' : 'prose';
      return;
    }

    if (app.passageMode === 'custom' && app.customText) {
      app.activePassageText = app.customText;
      app.activePassageTitle = 'Custom RAM Text';
      app.activePassageLang = app.customFormat === 'code' ? 'Custom Code' : 'Custom Prose';
      dom.body.dataset.mode = app.customFormat === 'code' ? 'code' : 'prose';
      return;
    }

    const lib = getLibrary();
    const list = app.passageMode === 'code' ? lib.code : lib.prose;
    const idx = app.passageMode === 'code' ? app.codeIndex : app.proseIndex;
    const item = list[((idx % list.length) + list.length) % list.length];
    app.activePassageText = item.text;
    app.activePassageTitle = item.title;
    app.activePassageLang = item.lang;
    dom.body.dataset.mode = app.passageMode === 'code' ? 'code' : 'prose';
  }

  function getActiveText() {
    if (!app.activePassageText) loadActivePassage();
    return app.activePassageText;
  }

  function getApiPassageMode() {
    if (app.drillActive) return app.drillIsCode ? 'code' : 'prose';
    if (app.passageMode === 'custom') return app.customFormat === 'code' ? 'code' : 'prose';
    return app.passageMode === 'code' ? 'code' : 'prose';
  }

  function getTimedLimitSec() {
    if (app.drillActive) return null;
    if (app.sprintMode === '45s') return 45;
    if (app.sprintMode === '60s') return 60;
    return null;
  }

  function maybeExtendTimedPassage() {
    if (!getTimedLimitSec() || app.drillActive || app.passageMode === 'custom') return;
    if (app.activePassageText.length - app.cursor > 65) return;
    const lib = getLibrary();
    const list = app.passageMode === 'code' ? lib.code : lib.prose;
    if (list.length <= 1) return;
    if (app.passageMode === 'code') {
      app.codeIndex = (app.codeIndex + 1) % list.length;
      app.activePassageText += '\n' + list[app.codeIndex].text;
    } else {
      app.proseIndex = (app.proseIndex + 1) % list.length;
      app.activePassageText += ' ' + list[app.proseIndex].text;
    }
  }

  function syncPreviewBadges() {
    const showBadge = Boolean(previewMode && app.samplePreviewActive);
    if (dom.previewBadge) dom.previewBadge.hidden = !showBadge;
    if (dom.consentPreviewBadge) dom.consentPreviewBadge.hidden = !showBadge;
  }

  function exitSamplePreviewMode() {
    if (!previewMode || !app.samplePreviewActive) return;
    app.samplePreviewActive = false;
    app.localInteractiveSession = true;
    app.previewElapsedSec = null;
    app.cameraState = 'off';
    app.cameraOn = false;
    app.baselineBpm = null;
    app.pulseDelta = null;
    app.breathRate = null;
    app.breathHoldSec = 0;
    app.blinkRate = null;
    app.calibration.isCalibrating = false;
    app.calibration.pulseStable = false;
    app.calibration.breathStable = false;
    app.calibration.breathRateStable = false;
    app.calibration.blinkStable = false;
    app.framing = {
      status: 'off',
      ringTone: 'muted',
      label: 'Keyboard-only mode · Camera off',
      shortLabel: 'Camera off',
    };
    if (app.replayModel && app.replayModel.isPreview) {
      app.replayModel = null;
    }
    syncPreviewBadges();
    startAnimationLoopIfNeeded();
  }

  function recomputeWeaknessProfile() {
    app.weaknessProfile = mergePatternProfiles(
      app.importedPatternBaseline,
      app.sessionBaselineProfile
    );
  }

  function advanceToNextPassage() {
    exitSamplePreviewMode();
    app.drillActive = false;
    app.drillText = '';
    const lib = getLibrary();
    if (app.passageMode === 'code') {
      app.codeIndex = (app.codeIndex + 1) % lib.code.length;
    } else {
      if (app.passageMode === 'custom') app.passageMode = 'prose';
      app.proseIndex = (app.proseIndex + 1) % lib.prose.length;
    }
    syncModeTabUI();
    resetFreshSprint();
    showToast(`Next passage · ${app.activePassageTitle}`);
  }

  function syncMobileControlsLabel() {
    if (!dom.mobileControlsLabel) return;
    const modeTitle =
      app.passageMode === 'code'
        ? 'Code'
        : app.passageMode === 'custom'
          ? 'Custom'
          : 'Prose';
    const paceTitle =
      app.sprintMode === '45s'
        ? '45s'
        : app.sprintMode === '60s'
          ? '60s'
          : app.sprintMode === 'zen'
            ? 'Zen'
            : '';
    dom.mobileControlsLabel.textContent = paceTitle ? `${modeTitle} · ${paceTitle}` : modeTitle;
  }

  function setMobileControlsOpen(open) {
    app.mobileControlsOpen = Boolean(open);
    if (dom.body && dom.body.dataset) {
      dom.body.dataset.mobileControls = app.mobileControlsOpen ? 'open' : 'closed';
    }
    if (dom.mobileControlsToggle) {
      dom.mobileControlsToggle.setAttribute('aria-expanded', String(app.mobileControlsOpen));
    }
    if (app.mobileControlsOpen) {
      requestAnimationFrame(() => syncSegmentedThumbs());
    }
  }

  function syncModeTabUI() {
    if (dom.modeButtons && typeof dom.modeButtons.forEach === 'function') {
      dom.modeButtons.forEach((b) => {
        const active = b.dataset.passageMode === app.passageMode;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    }
    if (dom.sprintModeButtons && typeof dom.sprintModeButtons.forEach === 'function') {
      dom.sprintModeButtons.forEach((b) => {
        const active = b.dataset.sprintMode === app.sprintMode;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', String(active));
      });
    }
    if (dom.body && dom.body.dataset) {
      dom.body.dataset.sprintMode = app.sprintMode;
    }
    syncMobileControlsLabel();
    syncSegmentedThumbs();
  }

  /* ========================================================================
     Circular Alignment Ring / Mirror Placeholder + Server Mirror CPU Gate
     ======================================================================== */
  function drawPipPlaceholder(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') return;
    const ctx = canvas.getContext('2d');
    const pal = getThemePalette(app.theme);
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = pal.placeholderBg;
    ctx.fillRect(0, 0, w, h);

    // Subtle monochrome head & shoulder silhouette centered inside optical circle
    ctx.fillStyle = pal.placeholderSilhouette;
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.42, w * 0.145, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(w * 0.5, h * 0.88, w * 0.30, h * 0.22, 0, Math.PI, Math.PI * 2);
    ctx.fill();
  }

  function syncServerMirrorVisibility(visible) {
    if (previewMode || !app.ownerToken) return;
    if (app.cameraState !== 'active' && app.cameraState !== 'starting') return;
    fetch('/api/camera/mirror', {
      method: 'POST',
      headers: ownerJsonHeaders(),
      body: JSON.stringify({ visible: Boolean(visible) }),
    }).catch(() => {});
  }

  function isPreflightVisible() {
    if (app.state === 'replay') return false;
    if (app.cameraState === 'starting') return true;
    return Boolean(app.cameraOn && app.state === 'calibrating' && !app.calibrationSkipped);
  }

  function updatePreflightAndMirrorUI() {
    const showPreflight = isPreflightVisible();
    if (dom.preflightStrip) {
      dom.preflightStrip.hidden = !showPreflight;
      dom.preflightStrip.dataset.aligned = String(app.framing.status === 'aligned');
    }
    if (dom.preflightLens) {
      dom.preflightLens.dataset.ring = app.framing.ringTone || 'muted';
    }
    if (dom.preflightFpsTag) {
      dom.preflightFpsTag.textContent = app.fps ? `${Math.round(app.fps)} fps` : '-- fps';
    }
    if (dom.preflightTitle) {
      dom.preflightTitle.textContent =
        app.cameraState === 'starting'
          ? 'Starting local SmartSpectra camera…'
          : 'Pre-flight alignment & baseline lock';
    }
    if (dom.preflightFramingHint) {
      dom.preflightFramingHint.textContent =
        app.cameraState === 'starting'
          ? 'Waiting for local worker confirmation'
          : app.framing.label || 'Hold steady in soft front light';
    }

    const pulseElapsed = Math.round(app.calibration.pulseWarmupElapsedSec || 0);
    const pulseTarget = Math.max(1, app.calibration.pulseWarmupTargetSec || 12);
    const breathElapsed = Math.round(app.calibration.breathWarmupElapsedSec || 0);
    const breathTarget = Math.max(1, app.calibration.breathWarmupTargetSec || 30);

    if (dom.pulseWarmupPill) {
      dom.pulseWarmupPill.textContent = app.calibration.pulseStable
        ? 'Pulse locked'
        : `Pulse ${pulseElapsed}s / ${pulseTarget}s`;
      dom.pulseWarmupPill.classList.toggle('is-locked', Boolean(app.calibration.pulseStable));
    }
    if (dom.pulseLockNote) {
      dom.pulseLockNote.textContent =
        app.calibration.pulseStable && app.baselineBpm
          ? `${Math.round(app.baselineBpm)} bpm base`
          : 'Resting base';
    }
    if (dom.pulseWarmupBar) {
      const pFrac = app.calibration.pulseStable ? 1 : Math.min(1, pulseElapsed / pulseTarget);
      dom.pulseWarmupBar.style.transform = `scaleX(${pFrac.toFixed(3)})`;
    }

    if (dom.breathWarmupPill) {
      dom.breathWarmupPill.textContent = app.calibration.breathStable
        ? 'Breath locked'
        : `Breath ${breathElapsed}s / ${breathTarget}s`;
      dom.breathWarmupPill.classList.toggle('is-locked', Boolean(app.calibration.breathStable));
    }
    if (dom.breathLockNote) {
      dom.breathLockNote.textContent = app.calibration.breathStable ? 'Trace active' : 'Chest trace';
    }
    if (dom.breathWarmupBar) {
      const bFrac = app.calibration.breathStable ? 1 : Math.min(1, breathElapsed / breathTarget);
      dom.breathWarmupBar.style.transform = `scaleX(${bFrac.toFixed(3)})`;
    }

    if (dom.sessionBudgetNote) {
      if (typeof app.cameraBudgetRemainingMs === 'number' && typeof app.cameraBudgetMs === 'number' && app.cameraBudgetMs > 0) {
        const usedSec = Math.max(0, (app.cameraBudgetMs - app.cameraBudgetRemainingMs) / 1000);
        const capSec = app.cameraBudgetMs / 1000;
        dom.sessionBudgetNote.textContent = `Session ${formatClockSec(usedSec).slice(0, 5)} / ${formatClockSec(capSec).slice(0, 5)}`;
      } else {
        dom.sessionBudgetNote.textContent = 'Zero estimates shown before lock';
      }
    }

    if (showPreflight && !app.hasLiveVideoFrame) {
      if (dom.preflightMirrorImg) dom.preflightMirrorImg.hidden = true;
      if (dom.preflightPlaceholder) {
        dom.preflightPlaceholder.hidden = false;
        drawPipPlaceholder(dom.preflightPlaceholder);
      }
    }

    // Upper-right compact circular alignment ring (hidden while Pre-Flight expanded to avoid duplicate mirrors)
    const shouldShowCornerPip = app.cameraOn && app.pipVisible && !showPreflight && app.state !== 'replay';
    if (dom.mirrorPip) dom.mirrorPip.hidden = !shouldShowCornerPip;
    if (dom.pipToggleBtn) {
      dom.pipToggleBtn.hidden = !app.cameraOn || app.pipVisible || showPreflight || app.state === 'replay';
      dom.pipToggleBtn.setAttribute('aria-pressed', String(app.pipVisible));
    }
    if (dom.pipToggleLabel) {
      dom.pipToggleLabel.textContent = app.pipVisible ? 'Mirror' : 'Show Mirror';
    }
    if (dom.mirrorPipFrame) {
      dom.mirrorPipFrame.dataset.ring = app.framing.ringTone || 'muted';
    }
    if (dom.pipStatusText) {
      const fpsStr = app.fps ? `${Math.round(app.fps)} fps` : null;
      const short =
        app.cameraState === 'error'
          ? 'Camera error'
          : app.cameraState === 'stopping'
            ? 'Stopping…'
            : app.cameraState === 'starting'
              ? 'Starting…'
              : app.framing.shortLabel || 'Hold steady';
      dom.pipStatusText.textContent =
        fpsStr && !short.includes('fps') && app.cameraOn ? `${fpsStr} · ${short}` : short;
    }

    if (shouldShowCornerPip && !app.hasLiveVideoFrame) {
      if (dom.mirrorPipImg) dom.mirrorPipImg.hidden = true;
      if (dom.mirrorPipPlaceholder) {
        dom.mirrorPipPlaceholder.hidden = false;
        drawPipPlaceholder(dom.mirrorPipPlaceholder);
      }
    }
  }

  /* ========================================================================
     Typing Runway Rendering & 60fps GPU Caret Tracking
     ======================================================================== */
  function renderRunway() {
    const text = getActiveText();
    const frag = document.createDocumentFragment();
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const span = document.createElement('span');
      span.className = 'ch';
      if (ch === '\n') {
        span.textContent = '↵\n';
        span.classList.add('is-newline-glyph');
      } else {
        span.textContent = ch;
      }
      if (i < app.cursor) {
        if (app.autoIndentSet.has(i)) {
          span.classList.add('is-auto-indent');
        } else {
          span.classList.add(app.wrongSet.has(i) ? 'is-wrong' : 'is-correct');
        }
      } else if (i === app.cursor) {
        span.classList.add('is-active');
      }
      frag.appendChild(span);
    }
    dom.runwayText.replaceChildren(frag);
    updateCaretPosition();
    updateProgress();
    updatePassageMeta();
  }

  function updateCaretPosition() {
    if (!dom.runwayText || !dom.typingRunway || !dom.smoothCaret || !dom.caretHalo) return;
    const spans = dom.runwayText.children;
    if (!spans.length) return;
    const runwayRect = dom.typingRunway.getBoundingClientRect();
    const targetSpan = spans[Math.min(app.cursor, spans.length - 1)];
    if (!targetSpan) return;
    const rect = targetSpan.getBoundingClientRect();

    let x = rect.left - runwayRect.left;
    if (app.cursor >= spans.length) {
      x = rect.right - runwayRect.left;
    }
    const y = rect.top - runwayRect.top + 3;
    const h = Math.max(24, rect.height - 6);
    const haloY = y + h * 0.5;
    app.caretPos = { x, y: haloY };

    dom.smoothCaret.style.height = `${h}px`;
    dom.smoothCaret.style.transform = `translate3d(${x - 1}px, ${y}px, 0)`;
    dom.caretHalo.style.transform = `translate3d(${x}px, ${haloY}px, 0)`;
  }

  function updateProgress() {
    if (!dom.progressFill) return;
    const limitSec = getTimedLimitSec();
    let ratio = 0;
    if (limitSec && app.sprintStartMs) {
      const elapsed = Math.max(0, (performance.now() - app.sprintStartMs) / 1000);
      ratio = Math.max(0, Math.min(1, elapsed / limitSec));
    } else {
      ratio = Math.max(0, Math.min(1, app.cursor / Math.max(1, getActiveText().length)));
    }
    dom.progressFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
  }

  function updatePassageMeta() {
    const text = getActiveText();
    if (dom.passageCaption) {
      if (app.drillActive) {
        dom.passageCaption.textContent = `Composure Drill · ${text.length} chars`;
      } else if (app.passageMode === 'custom') {
        dom.passageCaption.textContent = `${app.activePassageLang} · RAM only`;
      } else {
        const lib = getLibrary();
        const list = app.passageMode === 'code' ? lib.code : lib.prose;
        const idx = (app.passageMode === 'code' ? app.codeIndex : app.proseIndex) % list.length;
        dom.passageCaption.textContent = `${app.activePassageLang} · ${app.activePassageTitle} (${idx + 1}/${list.length})`;
      }
    }
    if (dom.drillBanner) {
      dom.drillBanner.hidden = !app.drillActive;
    }
    if (dom.drillBannerLabel && app.drillActive) {
      if (app.weaknessDrillSession) {
        const ws = app.weaknessDrillSession;
        if (ws.stepIndex >= 3) {
          dom.drillBannerLabel.textContent =
            `SEPARATE CHECK LINE · ${ws.label.toUpperCase()} (${ws.symbols}) — Separate check line compared against baseline`;
        } else {
          dom.drillBannerLabel.textContent =
            `SYNTAX DRILL · ${ws.label.toUpperCase()} (${ws.symbols}) · LINE ${ws.stepIndex + 1}/3 — Targeted syntax practice`;
        }
      } else if (app.drillAttemptNumber === 1 || !app.drillBaselineAttempt) {
        const lineDesc =
          app.drillSpan && app.drillSpan.lineCount > 1
            ? `Lines ${app.drillSpan.startLine}–${app.drillSpan.endLine}`
            : 'this exact line';
        dom.drillBannerLabel.textContent =
          `KEYBOARD LINE PRACTICE · ATTEMPT 1 — Type ${lineDesc} completely to set your clean baseline (zero sample metrics inherited)`;
      } else {
        const lineDesc =
          app.drillSpan && app.drillSpan.lineCount > 1
            ? `Lines ${app.drillSpan.startLine}–${app.drillSpan.endLine}`
            : 'this exact line';
        dom.drillBannerLabel.textContent =
          `SAME-SPAN RETRY · ATTEMPT 2 — Complete ${lineDesc} to compare time, WPM, and typos`;
      }
    }
    updateSprintClockMeta();
  }

  function updateSprintClockMeta() {
    if (!dom.sprintClockMeta) return;
    const text = getActiveText();
    const limitSec = getTimedLimitSec();
    const elapsedSec =
      previewMode && app.samplePreviewActive && typeof app.previewElapsedSec === 'number'
        ? app.previewElapsedSec
        : app.sprintStartMs
          ? Math.max(0, (performance.now() - app.sprintStartMs) / 1000)
          : 0;
    if (limitSec) {
      const rem = Math.max(0, limitSec - elapsedSec);
      dom.sprintClockMeta.textContent = `${formatClockSec(rem)} left · ${app.cursor} chars`;
    } else if (app.sprintMode === 'zen') {
      dom.sprintClockMeta.textContent = `Zen · ${app.cursor} / ${text.length} chars`;
    } else {
      dom.sprintClockMeta.textContent = `${formatClockSec(elapsedSec)} · ${app.cursor} / ${text.length} chars`;
    }
  }

  /* ========================================================================
     Owner Auth & Camera Lifecycle Error Surfaces
     ======================================================================== */
  function ownerHeaders() {
    const h = {};
    if (app.ownerToken) h['X-KeyCadence-Owner'] = app.ownerToken;
    return h;
  }

  function ownerJsonHeaders() {
    return {
      'Content-Type': 'application/json',
      ...ownerHeaders(),
    };
  }

  function getPersistentCameraErrorGuidance() {
    const detail =
      app.cameraError && app.cameraError.message
        ? app.cameraError.message
        : 'Camera teardown unconfirmed';
    return `Camera error: ${detail} — click Retry Stop (Esc) or close the local server to release camera hardware.`;
  }

  function updateCameraErrorSurfaces() {
    const isError = app.cameraState === 'error';
    const isStopping = app.cameraState === 'stopping';
    const showSurface = isError || isStopping;
    const detail =
      app.cameraError && app.cameraError.message
        ? app.cameraError.message
        : 'hardware release unconfirmed';
    const msg = isStopping
      ? `Stopping camera — waiting for confirmed hardware release (${detail}; close the local server if release fails).`
      : isError
        ? getPersistentCameraErrorGuidance()
        : '';

    if (dom.replayCameraError) {
      dom.replayCameraError.hidden = !showSurface;
      if (dom.replayCameraErrorText) dom.replayCameraErrorText.textContent = msg;
    }
    if (dom.replayRetryStopBtn) {
      dom.replayRetryStopBtn.disabled = isStopping;
      dom.replayRetryStopBtn.innerHTML = isStopping ? 'Stopping…' : 'Retry Stop <kbd>Esc</kbd>';
    }
    if (dom.consentCameraError) {
      dom.consentCameraError.hidden = !showSurface;
      if (dom.consentCameraErrorText) dom.consentCameraErrorText.textContent = msg;
    }
  }

  function updateModalControls() {
    if (!dom.confirmCameraBtn) return;
    const isCameraBusyOrActive =
      app.cameraState === 'active' || app.cameraState === 'starting' || app.cameraState === 'stopping';
    const showStop =
      !previewMode &&
      (app.cameraState === 'active' ||
        app.cameraState === 'starting' ||
        app.cameraState === 'stopping' ||
        app.cameraState === 'error');

    if (dom.modalStopCameraBtn) {
      dom.modalStopCameraBtn.hidden = !showStop;
      dom.modalStopCameraBtn.disabled = app.cameraState === 'stopping';
      dom.modalStopCameraBtn.innerHTML =
        app.cameraState === 'stopping'
          ? 'Stopping…'
          : app.cameraState === 'error'
            ? 'Retry Stop <kbd>Esc</kbd>'
            : 'Stop Camera <kbd>Esc</kbd>';
    }

    updateCameraErrorSurfaces();

    if (dom.consentPreviewBadge) {
      dom.consentPreviewBadge.hidden = !(previewMode && app.samplePreviewActive);
    }

    if (previewMode) {
      dom.consentCheck.disabled = true;
      dom.confirmCameraBtn.disabled = true;
      dom.confirmCameraBtn.className = 'btn-secondary-studio';
      setBtnLabel(dom.confirmCameraBtn, dom.confirmCameraLabel, 'Camera Disabled (Preview)');
      if (dom.keyboardOnlyBtn) {
        dom.keyboardOnlyBtn.className = 'btn-primary-studio';
      }
      return;
    }

    dom.confirmCameraBtn.className = 'btn-primary-studio';
    if (dom.keyboardOnlyBtn) {
      dom.keyboardOnlyBtn.className = 'btn-secondary-studio';
    }

    dom.consentCheck.disabled = isCameraBusyOrActive || app.ownerConflict;
    if (app.ownerConflict) {
      dom.confirmCameraBtn.disabled = true;
      setBtnLabel(dom.confirmCameraBtn, dom.confirmCameraLabel, 'Owned by Another Tab');
    } else if (app.cameraState === 'starting') {
      dom.confirmCameraBtn.disabled = true;
      setBtnLabel(dom.confirmCameraBtn, dom.confirmCameraLabel, 'Starting Camera…');
    } else if (app.cameraState === 'stopping') {
      dom.confirmCameraBtn.disabled = true;
      setBtnLabel(dom.confirmCameraBtn, dom.confirmCameraLabel, 'Stopping Camera…');
    } else if (app.cameraState === 'active') {
      dom.confirmCameraBtn.disabled = true;
      setBtnLabel(dom.confirmCameraBtn, dom.confirmCameraLabel, 'Camera Active');
    } else {
      setBtnLabel(dom.confirmCameraBtn, dom.confirmCameraLabel, 'Start Camera Session');
      dom.confirmCameraBtn.disabled = !dom.consentCheck.checked;
    }
  }

  function hasImpossibleTimestampBurst(timeline) {
    if (!Array.isArray(timeline) || timeline.length < 4) return false;
    for (let i = 0; i <= timeline.length - 4; i++) {
      if (
        typeof timeline[i + 3]?.t === 'number' &&
        typeof timeline[i]?.t === 'number' &&
        timeline[i + 3].t - timeline[i].t <= 0.02
      ) {
        return true;
      }
    }
    return false;
  }

  function isLiveSpeedWithheld() {
    return Boolean(app.sprintMultiCharInput || hasImpossibleTimestampBurst(app.sprintKeyTimeline));
  }

  function closeOtherDialogs(exceptDlg) {
    for (const dlg of [dom.consentDialog, dom.customPasteDialog, dom.patternDialog]) {
      if (dlg && dlg !== exceptDlg && dlg.open && typeof dlg.close === 'function') {
        dlg.close();
      }
    }
  }

  function syncBreathThresholdUI() {
    const btns = [
      [4, dom.breathThresh4Btn],
      [6, dom.breathThresh6Btn],
      [8, dom.breathThresh8Btn],
    ];
    for (const [val, btn] of btns) {
      if (!btn) continue;
      const active = app.breathHoldThresholdSec === val;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    updateLiveReadinessUI();
  }

  function updateLiveReadinessUI() {
    if (dom.liveReadinessDot) {
      dom.liveReadinessDot.dataset.tone = app.cameraOn
        ? app.calibration.breathStable
          ? 'jade'
          : app.framing.ringTone || 'amber'
        : app.cameraState === 'error'
          ? 'amber'
          : '';
    }
    if (dom.liveReadinessStatus) {
      const thresh = app.breathHoldThresholdSec;
      if (app.cameraOn) {
        const fpsPart = app.fps ? `${Math.round(app.fps)} fps` : 'FPS warming up';
        const framePart = app.framing.shortLabel || 'Checking framing';
        const breathPart = app.calibration.breathStable
          ? `Breath locked · ${thresh}s cue (Exhale auto-clear vs Manual Shift+Space)`
          : 'Breath warming up (30s) · Keyboard-only fallback if signal absent';
        dom.liveReadinessStatus.textContent = `${fpsPart} · ${framePart} · ${breathPart}`;
      } else if (app.cameraState === 'starting') {
        dom.liveReadinessStatus.textContent = `Starting camera · ${thresh}s hold threshold · awaiting worker confirmation`;
      } else if (app.cameraState === 'error') {
        dom.liveReadinessStatus.textContent = 'Camera error · Keyboard-only · Breath Unmeasured fallback active';
      } else {
        dom.liveReadinessStatus.textContent =
          `Keyboard-only · Breath Unmeasured · Cue threshold ${thresh}s (Exhale auto-clear vs Manual clear)`;
      }
    }
  }

  async function setBreathHoldThreshold(sec) {
    const num = Number(sec);
    if (num !== 4 && num !== 6 && num !== 8) return false;
    app.breathHoldThresholdSec = num;
    syncBreathThresholdUI();
    if (!previewMode && app.ownerToken) {
      try {
        await fetch('/api/session/settings', {
          method: 'POST',
          headers: ownerJsonHeaders(),
          body: JSON.stringify({ breathHoldThresholdSec: num }),
        });
      } catch (_) {}
    }
    showToast(`Breath-hold cue threshold set to ${num}s (RAM only)`);
    return true;
  }

  /* ========================================================================
     Telemetry UI Sync (Zero Faked Physiology)
     ======================================================================== */
  function updateTelemetryUI() {
    app.cameraOn = app.cameraState === 'active';
    dom.body.dataset.state = app.state;
    dom.body.dataset.camera = app.cameraState === 'active' ? 'on' : app.cameraState;
    if (dom.brandReplayTag) dom.brandReplayTag.hidden = app.state !== 'replay';
    if (dom.topNewSprintBtn) {
      dom.topNewSprintBtn.hidden = !(app.state === 'replay' && app.cameraState === 'off');
    }

    // Zen mode hides WPM speed pressure cleanly
    const isZen = app.sprintMode === 'zen' && !app.drillActive;
    if (dom.wpmCluster) dom.wpmCluster.hidden = isZen;
    if (dom.zenModeTag) dom.zenModeTag.hidden = !isZen;

    const liveWithheld = isLiveSpeedWithheld();
    if (liveWithheld) {
      dom.liveWpm.textContent = 'Withheld';
      if (dom.liveWpmUnit) dom.liveWpmUnit.hidden = true;
    } else {
      dom.liveWpm.textContent = String(Math.round(app.wpm));
      if (dom.liveWpmUnit) dom.liveWpmUnit.hidden = false;
    }
    dom.liveAcc.textContent = `${app.acc.toFixed(1)}%`;
    updateLiveReadinessUI();

    if (previewMode) {
      dom.camStatusText.textContent = app.cameraOn ? 'Camera On' : 'Camera Off';
      setBtnLabel(dom.camToggleBtn, dom.camToggleLabel, app.cameraOn ? 'Preview Active' : 'Preview Only');
      dom.camToggleBtn.disabled = true;
      dom.camToggleBtn.hidden = app.state === 'replay';
      dom.camToggleBtn.title = 'Camera controls are disabled in offline sample previews';
    } else if (app.cameraState === 'starting') {
      dom.camStatusText.textContent = 'Starting…';
      setBtnLabel(dom.camToggleBtn, dom.camToggleLabel, 'Stop Camera (Esc)');
      dom.camToggleBtn.disabled = false;
      dom.camToggleBtn.hidden = false;
      dom.camToggleBtn.title = 'Cancel camera startup (Esc)';
    } else if (app.cameraState === 'stopping') {
      dom.camStatusText.textContent = 'Stopping…';
      setBtnLabel(dom.camToggleBtn, dom.camToggleLabel, 'Stopping…');
      dom.camToggleBtn.disabled = true;
      dom.camToggleBtn.hidden = false;
      dom.camToggleBtn.title = 'Waiting for confirmed camera hardware release';
    } else if (app.cameraState === 'error') {
      dom.camStatusText.textContent = 'Camera Error';
      setBtnLabel(dom.camToggleBtn, dom.camToggleLabel, 'Retry Stop (Esc)');
      dom.camToggleBtn.disabled = false;
      dom.camToggleBtn.hidden = false;
      dom.camToggleBtn.title = app.cameraError?.message || 'Camera error — retry stop or close server';
    } else if (app.cameraState === 'active') {
      dom.camStatusText.textContent = 'Camera On';
      setBtnLabel(dom.camToggleBtn, dom.camToggleLabel, 'Stop Camera (Esc)');
      dom.camToggleBtn.disabled = false;
      dom.camToggleBtn.hidden = false;
      dom.camToggleBtn.title = 'Stop camera immediately (Esc)';
    } else {
      dom.camStatusText.textContent = app.ownerConflict ? 'Session Owned Elsewhere' : 'Camera Off';
      setBtnLabel(dom.camToggleBtn, dom.camToggleLabel, 'Enable Camera');
      dom.camToggleBtn.disabled = app.ownerConflict;
      dom.camToggleBtn.hidden = false;
      dom.camToggleBtn.title = app.ownerConflict
        ? 'Another KeyCadence tab owns this local session'
        : 'Enable local camera with consent';
    }

    updateModalControls();

    const sightlineLabel = app.cameraOn
      ? app.framing.label
      : app.cameraState === 'starting'
        ? 'Starting local camera…'
        : app.cameraState === 'stopping'
          ? 'Stopping camera — waiting for release…'
          : app.cameraState === 'error'
            ? 'Camera error'
            : app.framing.label;
    dom.sightlineText.textContent = sightlineLabel;
    dom.sightlineDot.dataset.tone = app.cameraOn
      ? app.framing.ringTone
      : app.cameraState === 'error'
        ? 'amber'
        : '';

    const showBreathMetric = Boolean(
      app.cameraOn &&
        app.state !== 'calibrating' &&
        ((app.state === 'tension' && app.calibration.breathStable) ||
          (app.calibration.breathRateStable && app.breathRate !== null))
    );
    const showBlinkMetric = Boolean(
      app.cameraOn && app.calibration.blinkStable && app.blinkRate !== null
    );
    if (dom.signalBreath) dom.signalBreath.hidden = !showBreathMetric;
    if (dom.signalBlink) dom.signalBlink.hidden = !showBlinkMetric;

    if (dom.horizonHoldLegendText) {
      dom.horizonHoldLegendText.textContent =
        app.state === 'tension' && app.breathHoldSec > 0
          ? `Hold ${app.breathHoldSec.toFixed(1)}s`
          : 'Hold';
    }

    // Play a subtle one-shot harmonic ping when entering tension state
    if (app.prevState !== 'tension' && app.state === 'tension' && !previewMode) {
      app.audio.playBreathLockPing();
    }
    app.prevState = app.state;

    // Honest vitals rendering — NEVER show fake estimates when off/starting/stopping/error/calibrating
    if (!app.cameraOn) {
      dom.flowBadgeText.textContent =
        app.cameraState === 'starting'
          ? 'Starting local camera…'
          : app.cameraState === 'stopping'
            ? 'Releasing camera hardware…'
            : app.cameraState === 'error'
              ? 'Teardown unconfirmed — retry Stop (Esc)'
              : app.streakWords > 0
                ? `${app.multiplier.toFixed(1)}× flow · ${app.streakWords} words`
                : 'Keyboard-only · ready';
      dom.pulseDeltaVal.textContent = '--';
      dom.breathStateVal.textContent = '--';
      dom.breathStateUnit.textContent = 'br/m';
      dom.blinkRateVal.textContent = '--';
      if (dom.warmupPills) dom.warmupPills.hidden = true;
      dom.keyboardExhaleBtn.hidden = true;
      const errDetail =
        app.cameraError && app.cameraError.message
          ? app.cameraError.message
          : 'Camera teardown unconfirmed';
      const typingStarted = app.cursor > 0 || app.sprintStartMs !== null;
      const idleOrActiveCue = app.pasteHintText
        ? escapeHtml(app.pasteHintText)
        : typingStarted
          ? app.weaknessDrillSession
            ? app.weaknessDrillSession.stepIndex >= 3
              ? 'Separate check line in progress — finish the full line to compare against baseline'
              : 'Targeted syntax drill in progress — finish the full line for clean rhythm'
            : app.drillActive
              ? 'Complete the full span for an exact before/after comparison · Alt+R to restart'
              : app.liveTypedCount >= 20 && !getTimedLimitSec()
                ? 'Steady cadence active · Press Enter to finish early or Alt+R to restart'
                : 'Steady cadence active · Enable Camera anytime for live breath &amp; pulse'
          : 'Type to begin · Enable Camera anytime for live breath &amp; pulse cadence';
      dom.subcueText.innerHTML =
        app.cameraState === 'error'
          ? `Camera error: <strong>${escapeHtml(errDetail)}</strong> — click <strong>Retry Stop</strong> (<kbd>Esc</kbd>) or close server`
          : app.cameraState === 'starting'
            ? 'Waiting for local SmartSpectra worker confirmation…'
            : app.cameraState === 'stopping'
              ? 'Waiting for confirmed camera hardware release…'
              : idleOrActiveCue;
      dom.horizonDetail.textContent =
        app.cameraState === 'error'
          ? 'Camera error · teardown unconfirmed — retry Stop or close server'
          : app.cameraState === 'starting'
            ? 'Starting camera · waiting for local worker confirmation'
            : app.cameraState === 'stopping'
              ? 'Stopping camera · waiting for confirmed hardware release'
              : 'Camera off · enable local camera with consent to stream live chest cadence';
      if (app.state === 'replay' && app.replayModel) {
        renderReplayHeaderAndInsights(app.replayModel);
        drawReplayCanvas(false);
      }
      updatePreflightAndMirrorUI();
      return;
    }

    if (app.state === 'calibrating') {
      dom.flowBadgeText.textContent = 'Calibrating resting baseline';
      dom.pulseDeltaVal.textContent = '--';
      dom.breathStateVal.textContent = '--';
      dom.breathStateUnit.textContent = 'br/m';
      dom.blinkRateVal.textContent = app.blinkRate !== null ? String(app.blinkRate) : '--';
      if (dom.warmupPills) dom.warmupPills.hidden = false;
      dom.keyboardExhaleBtn.hidden = true;
      dom.subcueText.innerHTML =
        'Calibrating personal resting baseline — signals appear only once <strong>stable</strong> (12s pulse · 30s breath)';
      dom.horizonDetail.textContent =
        'Calibrating · waiting for stable chest signal (no estimates shown before lock)';
      updatePreflightAndMirrorUI();
      return;
    }

    if (dom.warmupPills) dom.warmupPills.hidden = true;

    if (app.state === 'tension') {
      dom.flowBadgeText.textContent = `Breath paused ${app.breathHoldSec.toFixed(1)}s — smooth exhale clears`;
      dom.pulseDeltaVal.textContent =
        app.pulseDelta !== null ? formatSignedBpm(app.pulseDelta) : '--';
      dom.breathStateVal.textContent =
        app.breathRate !== null ? app.breathRate.toFixed(1) : `${app.breathHoldSec.toFixed(1)}s`;
      dom.breathStateUnit.textContent = app.breathRate !== null ? 'br/m' : 'hold';
      dom.blinkRateVal.textContent = app.blinkRate !== null ? String(app.blinkRate) : '--';
      dom.subcueText.textContent = 'Warm halo eases automatically on your next unhurried exhale';
      dom.keyboardExhaleBtn.hidden = false;
      const baseNote = app.baselineBpm ? `${Math.round(app.baselineBpm)} bpm base` : 'resting base';
      const pulseNote =
        app.pulseDelta !== null ? ` · pulse ${formatSignedBpm(app.pulseDelta)} bpm vs ${baseNote}` : '';
      dom.horizonDetail.textContent = `Breath hold ${app.breathHoldSec.toFixed(1)}s${pulseNote} · exhale clears automatically`;
      updatePreflightAndMirrorUI();
      return;
    }

    // Calm Flow with active camera
    dom.flowBadgeText.textContent =
      app.streakWords > 0
        ? `${app.multiplier.toFixed(1)}× steady flow · ${app.streakWords} words`
        : 'Baseline locked · steady cadence';
    dom.pulseDeltaVal.textContent =
      app.pulseDelta !== null ? formatSignedBpm(app.pulseDelta) : '--';
    dom.breathStateVal.textContent = app.breathRate !== null ? app.breathRate.toFixed(1) : '--';
    dom.breathStateUnit.textContent = 'br/m';
    dom.blinkRateVal.textContent = app.blinkRate !== null ? String(app.blinkRate) : '--';
    dom.keyboardExhaleBtn.hidden = true;
    dom.subcueText.innerHTML =
      'Steady rhythm within resting baseline — type naturally or press <kbd>Alt+N</kbd> for next passage';
    const baseText = app.baselineBpm ? `resting base ${Math.round(app.baselineBpm)} bpm` : 'baseline calibrating';
    dom.horizonDetail.textContent = app.calibration.breathStable
      ? `Live chest cadence · ${baseText} · stable`
      : `Pulse locked (${baseText}) · waiting for stable chest breath trace`;
    updatePreflightAndMirrorUI();
  }

  /* ========================================================================
     State Transitions & Server Snapshot Application
     ======================================================================== */
  function stopReplayPlayback() {
    app.replayPlaying = false;
    updateReplayTransportUI();
  }

  function showView(nextState) {
    if (nextState !== 'replay') {
      stopReplayPlayback();
    }
    app.state = nextState;
    dom.body.dataset.state = nextState;

    if (nextState === 'replay') {
      dom.typingStage.hidden = true;
      dom.replayStage.hidden = false;
      app.replayRenderedModel = null;
      const model = getActiveReplayModel();
      renderReplayHeaderAndInsights(model);
      renderDrillAndDeltaSection(model);
      renderWeaknessUI();
      renderRamHistoryRail();
      syncSessionControlButtons();
      updateReplayTransportUI();
      updateTelemetryUI();
      requestAnimationFrame(() => {
        drawReplayCanvas(true);
      });
      return;
    }

    dom.replayStage.hidden = true;
    dom.typingStage.hidden = false;
    loadActivePassage();
    renderRunway();
    syncSessionControlButtons();
    updateTelemetryUI();
    requestAnimationFrame(() => {
      updateCaretPosition();
      drawBreathHorizon();
    });
  }

  function applyServerSnapshot(snap) {
    if (!snap || typeof snap !== 'object' || previewMode) return;
    const incomingState =
      typeof snap.cameraState === 'string'
        ? snap.cameraState
        : snap.cameraActive
          ? 'active'
          : 'off';

    if (app.pendingStartInFlight && app.cameraState === 'starting' && incomingState === 'off') {
      app.cameraState = 'starting';
    } else {
      app.cameraState = incomingState;
    }
    app.cameraOn = app.cameraState === 'active';
    app.cameraError = snap.cameraError || null;
    if (typeof snap.fps === 'number' && Number.isFinite(snap.fps)) {
      app.fps = snap.fps;
    }
    if (
      typeof snap.breathHoldThresholdSec === 'number' &&
      (snap.breathHoldThresholdSec === 4 || snap.breathHoldThresholdSec === 6 || snap.breathHoldThresholdSec === 8)
    ) {
      app.breathHoldThresholdSec = snap.breathHoldThresholdSec;
      syncBreathThresholdUI();
    }
    if (typeof snap.sessionLimitMs === 'number' && Number.isFinite(snap.sessionLimitMs)) {
      app.cameraBudgetMs = snap.sessionLimitMs;
    } else if (typeof snap.cameraBudgetMs === 'number' && Number.isFinite(snap.cameraBudgetMs)) {
      app.cameraBudgetMs = snap.cameraBudgetMs;
    }
    if (typeof snap.sessionElapsedMs === 'number' && Number.isFinite(snap.sessionElapsedMs) && app.cameraBudgetMs) {
      app.cameraBudgetRemainingMs = Math.max(0, app.cameraBudgetMs - snap.sessionElapsedMs);
    } else if (typeof snap.cameraBudgetRemainingMs === 'number' && Number.isFinite(snap.cameraBudgetRemainingMs)) {
      app.cameraBudgetRemainingMs = snap.cameraBudgetRemainingMs;
    }
    if (typeof snap.mirrorVisible === 'boolean' && app.cameraOn) {
      app.pipVisible = snap.mirrorVisible;
    }

    if (!app.cameraOn) {
      app.hasLiveVideoFrame = false;
      app.calibratingPreviewTrace = [];
      app.calibrationSkipped = false;
      app.baselineLockChimePlayed = false;
      if (dom.mirrorPipImg) {
        dom.mirrorPipImg.removeAttribute('src');
        dom.mirrorPipImg.hidden = true;
      }
      if (dom.preflightMirrorImg) {
        dom.preflightMirrorImg.removeAttribute('src');
        dom.preflightMirrorImg.hidden = true;
      }
    }

    const nowPerf = performance.now();
    if (typeof snap.elapsedSec === 'number' && Number.isFinite(snap.elapsedSec)) {
      app.sessionClockOriginMs = nowPerf - snap.elapsedSec * 1000;
    }
    if (snap.framing) app.framing = snap.framing;

    const wasBothLocked = Boolean(app.calibration.pulseStable && app.calibration.breathStable);
    if (snap.calibration) {
      app.calibration = snap.calibration;
      if (snap.calibration.pulseStable) app.lastPulseUpdatePerfMs = nowPerf;
      else app.lastPulseUpdatePerfMs = null;
      if (snap.calibration.breathStable) app.lastBreathTraceUpdatePerfMs = nowPerf;
      else app.lastBreathTraceUpdatePerfMs = null;
      if (snap.calibration.breathRateStable) app.lastBreathRateUpdatePerfMs = nowPerf;
      else app.lastBreathRateUpdatePerfMs = null;
      if (snap.calibration.blinkStable) app.lastBlinkUpdatePerfMs = nowPerf;
      else app.lastBlinkUpdatePerfMs = null;
    }

    const nowBothLocked = Boolean(app.calibration.pulseStable && app.calibration.breathStable);
    if (app.cameraOn && nowBothLocked && !wasBothLocked && !app.baselineLockChimePlayed) {
      app.baselineLockChimePlayed = true;
      app.audio.playBaselineLocked();
      showToast('Pulse & breath baseline locked — studio ready');
      if (app.state !== 'replay' && dom.typingRunway && typeof dom.typingRunway.focus === 'function') {
        dom.typingRunway.focus();
      }
    }

    if (snap.vitals) {
      app.baselineBpm = snap.vitals.baselineBpm;
      app.pulseDelta = snap.vitals.pulseDeltaBpm;
      app.breathRate = snap.vitals.breathRateBpm;
      app.breathHoldSec = snap.vitals.breathHoldSec || 0;
      app.blinkRate = snap.vitals.blinkRatePerMin;
    }
    app.activeHoldStartSec =
      typeof snap.activeHoldStartSec === 'number' && Number.isFinite(snap.activeHoldStartSec)
        ? snap.activeHoldStartSec
        : null;
    if (Array.isArray(snap.upperTrace)) {
      app.liveUpperTrace = snap.upperTrace;
    }

    // Optional uncalibrated warm-up motion preview (strictly quarantined from stable metrics)
    const rawCalibPreview =
      snap.calibratingPreview && Array.isArray(snap.calibratingPreview.upperTracePreview)
        ? snap.calibratingPreview.upperTracePreview
        : Array.isArray(snap.upperTracePreview)
          ? snap.upperTracePreview
          : Array.isArray(snap.calibratingPreview)
            ? snap.calibratingPreview
            : snap.calibratingPreview && Array.isArray(snap.calibratingPreview.upperTrace)
              ? snap.calibratingPreview.upperTrace
              : null;
    if (rawCalibPreview && !app.calibration.breathStable) {
      app.calibratingPreviewTrace = rawCalibPreview;
    } else if (app.calibration.breathStable) {
      app.calibratingPreviewTrace = [];
    }

    if (Array.isArray(snap.recentPulse)) app.livePulseHistory = snap.recentPulse;
    if (Array.isArray(snap.recentBlinks)) app.liveBlinks = snap.recentBlinks;
    if (Array.isArray(snap.recentKeystrokes)) app.liveKeystrokes = snap.recentKeystrokes;

    if (app.state !== 'replay') {
      app.state = snap.state || 'calm';
    }
    updateTelemetryUI();
    if (app.state !== 'replay') {
      requestAnimationFrame(() => {
        updateCaretPosition();
        drawBreathHorizon();
      });
    }
  }

  function resetFreshSprint(options = {}) {
    stopReplayPlayback();
    app.pasteHintText = '';
    if (!options.keepDrill) {
      app.drillActive = false;
      app.drillText = '';
      app.drillAttemptNumber = 0;
      app.drillSpan = null;
    }
    if (!options.keepWeaknessDrill) {
      app.weaknessDrillSession = null;
    }
    app.cursor = 0;
    app.wrongSet.clear();
    app.autoIndentSet.clear();
    app.liveTypedCount = 0;
    app.liveErrors = 0;
    app.sprintStartMs = null;
    app.sprintWpmSamples = [];
    app.sprintTypos = [];
    app.sprintKeyTimeline = [];
    app.sprintCompleting = false;
    app.sprintFirstKeySent = false;
    app.sprintMultiCharInput = false;
    app.replayModel = null;
    app.streakWords = 0;
    app.multiplier = 1.0;
    app.wpm = 0;
    app.acc = 100.0;
    if (dom.mobileInputBridge) dom.mobileInputBridge.value = '';
    if (!app.cameraOn) {
      app.baselineBpm = null;
      app.pulseDelta = null;
      app.breathRate = null;
      app.breathHoldSec = 0;
      app.blinkRate = null;
      app.liveUpperTrace = [];
      app.calibratingPreviewTrace = [];
      app.livePulseHistory = [];
      app.liveBlinks = [];
      app.liveKeystrokes = [];
      app.activeHoldStartSec = null;
    }
    loadActivePassage();
    if (getApiPassageMode() === 'code') {
      advanceAutoIndentAfterNewline(getActiveText());
    }
    if (!previewMode && app.ownerToken) {
      fetch('/api/session/sprint/reset', {
        method: 'POST',
        headers: ownerJsonHeaders(),
        body: JSON.stringify({ mode: getApiPassageMode() }),
      }).catch(() => {});
    }
    if (app.state === 'replay') {
      showView(app.cameraOn && app.calibration.isCalibrating ? 'calibrating' : 'calm');
    } else {
      renderRunway();
      updateTelemetryUI();
    }
    if (dom.typingRunway && typeof dom.typingRunway.focus === 'function') {
      dom.typingRunway.focus();
    }
  }

  async function finishLiveSprint() {
    if (app.sprintCompleting) return;
    app.sprintCompleting = true;
    const sprintEpoch = app.clearEpoch;
    const sprintHadMultiChar = Boolean(app.sprintMultiCharInput);
    const wasDrill = app.drillActive;
    const completedDrillAttemptNum = app.drillAttemptNumber;
    const completedDrillSpan = app.drillSpan ? { ...app.drillSpan } : null;
    const activeWeaknessDrill = app.weaknessDrillSession ? { ...app.weaknessDrillSession } : null;
    const completedPassage = getActiveText();
    const actualDurationSec = app.sprintStartMs
      ? +Math.max(0.2, (performance.now() - app.sprintStartMs) / 1000).toFixed(2)
      : 0;
    const apiMode = getApiPassageMode();

    const typingData = {
      mode: apiMode,
      durationSec: actualDurationSec,
      finalWpm: Math.round(app.wpm),
      finalAcc: +app.acc.toFixed(1),
      wpmSamples: [...app.sprintWpmSamples],
      typos: [...app.sprintTypos],
      cameraUsed: Boolean(
        app.cameraOn ||
          app.baselineBpm !== null ||
          app.liveUpperTrace.length > 0 ||
          app.livePulseHistory.length > 0 ||
          app.liveBlinks.length > 0
      ),
    };

    let exportData = null;
    let usedTypingFallback = false;
    let syncErrorMessage = null;
    if (!previewMode && app.ownerToken) {
      try {
        const compRes = await fetch('/api/session/sprint/complete', {
          method: 'POST',
          headers: ownerJsonHeaders(),
          body: JSON.stringify(typingData),
        });
        if (compRes.ok) {
          const compJson = await compRes.json();
          if (compJson && compJson.summary) exportData = compJson.summary;
        } else {
          const errJson = await compRes.json().catch(() => ({}));
          syncErrorMessage = errJson.error || `Sprint sync failed (HTTP ${compRes.status})`;
        }
      } catch (_) {
        syncErrorMessage = 'Local server unreachable during sprint completion';
      }
      if (sprintEpoch !== app.clearEpoch) {
        return;
      }
      if (!exportData) {
        try {
          const res = await fetch('/api/session/export', { headers: ownerHeaders() });
          if (res.ok) {
            const expJson = await res.json();
            const candidateSprint = expJson && typeof expJson === 'object' ? expJson.sprint : null;
            const matchesCompletedSprint = Boolean(
              candidateSprint &&
                typeof candidateSprint === 'object' &&
                candidateSprint.mode === typingData.mode &&
                candidateSprint.finalWpm === typingData.finalWpm &&
                typeof candidateSprint.durationSec === 'number' &&
                Math.abs(candidateSprint.durationSec - typingData.durationSec) <= 2.0
            );
            if (matchesCompletedSprint) {
              exportData = candidateSprint;
            } else {
              syncErrorMessage =
                syncErrorMessage || 'Server replay export returned no matching completed sprint';
            }
          } else {
            const errJson = await res.json().catch(() => ({}));
            syncErrorMessage = errJson.error || syncErrorMessage || `Export fallback failed (HTTP ${res.status})`;
          }
        } catch (_) {
          syncErrorMessage = syncErrorMessage || 'Local server unreachable during replay export';
        }
      }
      if (!exportData) {
        usedTypingFallback = true;
      }
    }

    // Discard delayed async completion if Clear Session Data ran while awaiting server response
    if (sprintEpoch !== app.clearEpoch) {
      return;
    }

    const replayInputTyping = {
      ...typingData,
      ...(usedTypingFallback ? { cameraUsed: false, typingOnlyFallback: true } : {}),
      langLabel: app.activePassageLang,
      passageText: completedPassage,
      keyTimeline: [...app.sprintKeyTimeline],
      hasMultiCharBurst: sprintHadMultiChar,
      speedWithheld: Boolean(sprintHadMultiChar || hasImpossibleTimestampBurst(app.sprintKeyTimeline)),
      breathHoldThresholdSec: app.breathHoldThresholdSec,
      fps: app.fps,
      breathRateBpm:
        !usedTypingFallback && app.calibration.breathRateStable && typeof app.breathRate === 'number'
          ? app.breathRate
          : null,
    };
    const model = buildReplayModel(exportData, replayInputTyping);
    model.isDrillRetry = wasDrill && !activeWeaknessDrill && Boolean(app.drillBaselineAttempt);
    model.isLinePracticeAttempt1 = wasDrill && !activeWeaknessDrill && !app.drillBaselineAttempt;
    model.drillSpan = completedDrillSpan;

    if (completedPassage && completedPassage.trim()) {
      app.seenPassageTexts.add(completedPassage.trim());
    }

    const runSyntaxProfile = analyzeRunSyntaxStats(completedPassage, model.keyTimeline, model.typos);
    let verificationOutcomeToast = null;

    if (activeWeaknessDrill) {
      model.isWeaknessDrill = true;
      model.weaknessDrillStep = activeWeaknessDrill.stepIndex;
      model.weaknessCategory = activeWeaknessDrill.category;
      const lineCompletion = sliceAttemptToSpan(model, {
        startChar: 0,
        endChar: completedPassage.length,
        text: completedPassage,
      });

      if (activeWeaknessDrill.stepIndex >= 3) {
        const checkCompletion = {
          ...lineCompletion,
          speedWithheld: Boolean(
            model.speedWithheld || lineCompletion.speedWithheld || sprintHadMultiChar
          ),
          multiCharDetected: Boolean(
            sprintHadMultiChar || model.hasMultiCharBurst || lineCompletion.speedWithheld
          ),
        };
        const verRes = compareVerificationAgainstBaseline(
          activeWeaknessDrill.category,
          activeWeaknessDrill.baselineStats,
          runSyntaxProfile.categories[activeWeaknessDrill.category],
          checkCompletion
        );
        app.verificationResult = verRes;
        model.verificationResult = verRes;
        if (verRes && verRes.comparable === true && lineCompletion.valid) {
          // Keep drill & separate check attempts strictly isolated from exported baseline counts
          app.drillPracticeProfile = mergePatternProfiles(app.drillPracticeProfile, runSyntaxProfile);
          const catKey = activeWeaknessDrill.category;
          const langKey = activeWeaknessDrill.language || app.patternLanguage;
          const depthKey = activeWeaknessDrill.depth || app.patternDepth;
          const catIdx = Math.max(0, SYNTAX_CATEGORY_KEYS.indexOf(catKey));
          const langIdx = Math.max(0, PATTERN_LANGUAGES.indexOf(langKey));
          const depthIdx = Math.max(0, PATTERN_DEPTHS.indexOf(depthKey));
          const bankUnseen =
            MULTI_LANG_DRILL_BANK[catKey][langKey][depthKey].unseen || [];
          const unseenBankSize = Math.max(1, bankUnseen.length);
          const slotKey = getDrillSlotKey(catKey, langKey, depthKey);
          const curIdx = Number.isSafeInteger(app.patternProgression.nextCheckIndex[slotKey])
            ? app.patternProgression.nextCheckIndex[slotKey]
            : activeWeaknessDrill.pack && typeof activeWeaknessDrill.pack.checkIndexUsed === 'number'
              ? activeWeaknessDrill.pack.checkIndexUsed
              : 0;
          const promptIdx =
            activeWeaknessDrill.pack && Number.isSafeInteger(activeWeaknessDrill.pack.promptIdx)
              ? activeWeaknessDrill.pack.promptIdx
              : curIdx % unseenBankSize;
          const prevRuns = Array.isArray(app.patternProgression.checkRuns[catKey])
            ? app.patternProgression.checkRuns[catKey]
            : [];
          const alreadyInRuns = prevRuns.some(
            (r) =>
              isFullPromptMetaRun(r) &&
              r.langIdx === langIdx &&
              r.depthIdx === depthIdx &&
              r.catIdx === catIdx &&
              r.promptIdx === promptIdx
          );
          const isReview = alreadyInRuns || curIdx >= unseenBankSize;
          const wasWithheldPreviously =
            hasWithheldPromptKey(app.withheldPromptKeys, langIdx, depthIdx, catIdx, promptIdx) ||
            hasWithheldPromptKey(
              app.patternProgression && app.patternProgression.withheldPromptKeys,
              langIdx,
              depthIdx,
              catIdx,
              promptIdx
            );
          const postWithheldRetry = Boolean(
            activeWeaknessDrill.hadWithheldOnCheckPrompt || wasWithheldPreviously
          );

          verRes.langIdx = langIdx;
          verRes.depthIdx = depthIdx;
          verRes.catIdx = catIdx;
          verRes.promptIdx = promptIdx;
          verRes.isReview = isReview;
          verRes.postWithheldRetry = postWithheldRetry;

          app.patternProgression.checkRuns[catKey] = [
            ...prevRuns,
            {
              langIdx,
              depthIdx,
              catIdx,
              promptIdx,
              missed: verRes.verification.typos,
              opportunities: verRes.verification.opportunities,
              baselineMissed: verRes.baseline.typos,
              baselineOpportunities: verRes.baseline.opportunities,
              isReview: isReview ? 1 : 0,
              postWithheldRetry: postWithheldRetry ? 1 : 0,
            },
          ].slice(-MAX_PROGRESSION_RUNS);
          app.patternProgression.nextCheckIndex[slotKey] = (curIdx + 1) % 1000;
          app.weaknessDrillSession = null;
          verificationOutcomeToast = isReview
            ? `Review Check Line (already seen): ${verRes.outcomeLabel}`
            : postWithheldRetry
              ? `Repeat Check Line (after withheld): ${verRes.outcomeLabel}`
              : `Separate Check Line: ${verRes.outcomeLabel}`;
        } else if (verRes && verRes.status === 'multi_char_withheld') {
          // Multi-char input NEVER earns Improved and NEVER updates baseline/trend/cursor;
          // record strictly integer-only prompt key so retrying across sessions stays non-first-sight
          const catKey = activeWeaknessDrill.category;
          const langKey = activeWeaknessDrill.language || app.patternLanguage;
          const depthKey = activeWeaknessDrill.depth || app.patternDepth;
          const catIdx = Math.max(0, SYNTAX_CATEGORY_KEYS.indexOf(catKey));
          const langIdx = Math.max(0, PATTERN_LANGUAGES.indexOf(langKey));
          const depthIdx = Math.max(0, PATTERN_DEPTHS.indexOf(depthKey));
          const bankUnseen =
            (MULTI_LANG_DRILL_BANK[catKey] &&
              MULTI_LANG_DRILL_BANK[catKey][langKey] &&
              MULTI_LANG_DRILL_BANK[catKey][langKey][depthKey] &&
              MULTI_LANG_DRILL_BANK[catKey][langKey][depthKey].unseen) ||
            [];
          const unseenBankSize = Math.max(1, bankUnseen.length);
          const slotKey = getDrillSlotKey(catKey, langKey, depthKey);
          const curIdx = Number.isSafeInteger(app.patternProgression.nextCheckIndex[slotKey])
            ? app.patternProgression.nextCheckIndex[slotKey]
            : activeWeaknessDrill.pack && typeof activeWeaknessDrill.pack.checkIndexUsed === 'number'
              ? activeWeaknessDrill.pack.checkIndexUsed
              : 0;
          const promptIdx =
            activeWeaknessDrill.pack && Number.isSafeInteger(activeWeaknessDrill.pack.promptIdx)
              ? activeWeaknessDrill.pack.promptIdx
              : curIdx % unseenBankSize;

          app.withheldPromptKeys = addWithheldPromptKey(
            app.withheldPromptKeys,
            langIdx,
            depthIdx,
            catIdx,
            promptIdx
          );
          app.patternProgression.withheldPromptKeys = app.withheldPromptKeys.map((k) => [...k]);

          app.weaknessDrillSession = {
            ...activeWeaknessDrill,
            stepIndex: 3,
            hadWithheldOnCheckPrompt: true,
          };
          verificationOutcomeToast = verRes.summaryText;
        } else if (verRes && verRes.status === 'insufficient_sample' && lineCompletion.valid) {
          // Manual practice check line completed cleanly with <3 baseline opps or <2 baseline typos
          app.drillPracticeProfile = mergePatternProfiles(app.drillPracticeProfile, runSyntaxProfile);
          const slotKey = getDrillSlotKey(
            activeWeaknessDrill.category,
            activeWeaknessDrill.language || app.patternLanguage,
            activeWeaknessDrill.depth || app.patternDepth
          );
          const curIdx = Number.isSafeInteger(app.patternProgression.nextCheckIndex[slotKey])
            ? app.patternProgression.nextCheckIndex[slotKey]
            : 0;
          app.patternProgression.nextCheckIndex[slotKey] = (curIdx + 1) % 1000;
          app.weaknessDrillSession = null;
          verificationOutcomeToast = 'Practice check line complete (baseline below comparison threshold)';
        } else {
          // Keep Step 4 ready so user can retry the separate check line to 100% completion
          app.weaknessDrillSession = { ...activeWeaknessDrill, stepIndex: 3 };
          verificationOutcomeToast = 'Incomplete separate check line — finish 100% to compare against baseline';
        }
      } else {
        if (lineCompletion.valid) {
          // Drill practice lines NEVER pollute baseline pattern export totals
          app.drillPracticeProfile = mergePatternProfiles(app.drillPracticeProfile, runSyntaxProfile);
          app.weaknessDrillSession = {
            ...activeWeaknessDrill,
            stepIndex: activeWeaknessDrill.stepIndex + 1,
          };
          verificationOutcomeToast =
            activeWeaknessDrill.stepIndex === 2
              ? 'Drill line 3/3 complete — ready for Separate Check Line'
              : `Drill line ${activeWeaknessDrill.stepIndex + 1}/3 complete — continue to line ${activeWeaknessDrill.stepIndex + 2}/3`;
        } else {
          app.weaknessDrillSession = { ...activeWeaknessDrill };
          verificationOutcomeToast = `Drill line ${activeWeaknessDrill.stepIndex + 1}/3 incomplete — retry full line`;
        }
      }
      app.lastAttemptDelta = null;
      app.drillBaselineAttempt = null;
    } else {
      // Accumulate syntax opportunities & typos ONLY from normal single-keystroke sprints
      if (!model.speedWithheld) {
        app.sessionBaselineProfile = mergePatternProfiles(app.sessionBaselineProfile, runSyntaxProfile);
        app.patternImportStatus = '';
        recomputeWeaknessProfile();
      }

      if (wasDrill && app.drillBaselineAttempt) {
        const computedDelta = computeAttemptDelta(app.drillBaselineAttempt, model, {
          span: completedDrillSpan,
        });
        app.lastAttemptDelta = computedDelta;
        model.attemptDelta = computedDelta;
        if (!computedDelta) {
          model.isDrillRetry = false;
          model.isLinePracticeAttempt1 = true;
        } else if (computedDelta.comparable === false) {
          model.preservedDrillBaseline = app.drillBaselineAttempt;
          model.preservedDrillSpan = completedDrillSpan;
          model.isDrillRetry = true;
        }
      } else {
        app.lastAttemptDelta = null;
        app.drillBaselineAttempt = null;
      }
    }

    app.drillActive = false;
    app.drillText = '';
    app.drillAttemptNumber = 0;
    app.drillSpan = null;

    // Append to 5-sprint transient RAM history rail (never written to disk)
    app.sprintCounter += 1;
    model.sprintNumber = app.sprintCounter;
    if (model.attemptDelta && model.attemptDelta.comparable === true) {
      app.latestSameLineRetry = {
        sprintId: model.sprintNumber,
        model,
        delta: model.attemptDelta,
        sourceLabel: `Replay #${model.sprintNumber}`,
      };
    }
    app.ramHistory.push({
      id: app.sprintCounter,
      model,
    });
    if (app.ramHistory.length > 5) {
      app.ramHistory.shift();
    }
    app.activeHistoryIdx = app.ramHistory.length - 1;

    app.replayModel = model;
    app.scrubTimeSec = model.initialScrubTimeSec;
    app.sprintCompleting = false;
    showView('replay');
    if (usedTypingFallback) {
      showToast(
        syncErrorMessage
          ? `${syncErrorMessage} — showing typing-only summary`
          : 'Could not sync replay with local server — showing typing-only summary'
      );
    } else if (verificationOutcomeToast) {
      showToast(verificationOutcomeToast);
    } else if (model.attemptDelta && model.attemptDelta.comparable === false) {
      showToast('Incomplete span — complete the full span to compare Attempt 1 vs Attempt 2');
    } else if (model.attemptDelta) {
      showToast('Attempt 2 complete — same-span Attempt 1 vs Attempt 2 comparison ready');
    } else if (model.isLinePracticeAttempt1 || completedDrillAttemptNum === 1) {
      showToast('Attempt 1 baseline recorded — click Retry This Line (Attempt 2) to compare');
    } else {
      showToast('Sprint complete — Session Replay ready');
    }
  }

  /* ========================================================================
     Session Owner Claim, Heartbeat, Camera Start & Stop
     ======================================================================== */
  function isWindowVisible() {
    return typeof document.visibilityState === 'string'
      ? document.visibilityState === 'visible'
      : true;
  }

  async function claimSessionOwner() {
    if (previewMode) return false;
    if (app.ownerToken) return true;
    try {
      const res = await fetch('/api/session/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visible: isWindowVisible() }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) {
        app.ownerConflict = true;
        updateTelemetryUI();
        showToast(data.error || 'Another KeyCadence tab owns this local session');
        return false;
      }
      if (!res.ok || !data.ok || !data.ownerToken) {
        showToast(data.error || 'Could not claim local studio session');
        return false;
      }
      app.ownerToken = data.ownerToken;
      app.ownerConflict = false;
      startHeartbeatLoop();
      connectSse();
      updateTelemetryUI();
      return true;
    } catch (_) {
      return false;
    }
  }

  function invalidatePendingStartAttempt() {
    app.startAttemptId += 1;
  }

  function shouldSendCameraStop() {
    return Boolean(
      app.cameraOn ||
        app.cameraState === 'active' ||
        app.cameraState === 'starting' ||
        app.cameraState === 'error' ||
        app.pendingStartInFlight
    );
  }

  function sendVisibilityHeartbeat(visible) {
    if (!app.ownerToken || previewMode) return;
    if (!visible) invalidatePendingStartAttempt();
    fetch('/api/session/heartbeat', {
      method: 'POST',
      headers: ownerJsonHeaders(),
      body: JSON.stringify({ visible: Boolean(visible) }),
    })
      .then((res) => res.json().catch(() => null))
      .then((data) => {
        if (data && data.revoked && app.cameraState !== 'off') {
          invalidatePendingStartAttempt();
          app.cameraState = data.cameraState || 'off';
          app.cameraOn = app.cameraState === 'active';
          updateTelemetryUI();
        }
      })
      .catch(() => {});
  }

  function startHeartbeatLoop() {
    if (previewMode || app.heartbeatTimer) return;
    app.heartbeatTimer = setInterval(() => {
      if (!app.ownerToken || previewMode) return;
      sendVisibilityHeartbeat(isWindowVisible());
    }, 4000);
  }

  async function waitForSseReady(timeoutMs = 1500) {
    if (app.sseConnected || !app.sseReadyPromise) return app.sseConnected;
    await Promise.race([
      app.sseReadyPromise,
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
    return app.sseConnected;
  }

  async function requestCameraStart() {
    if (previewMode) {
      showToast('Sample preview (offline) — camera controls are disabled');
      return false;
    }
    if (
      app.cameraBusy ||
      app.pendingStartInFlight ||
      app.cameraState === 'starting' ||
      app.cameraState === 'stopping' ||
      app.cameraState === 'active'
    ) {
      return false;
    }
    if (app.ownerConflict) {
      showToast('Another KeyCadence tab already owns this local session');
      return false;
    }

    const attemptId = ++app.startAttemptId;
    app.pendingStartCount += 1;
    app.pendingStartInFlight = true;
    app.cameraBusy = true;
    app.cameraState = 'starting';
    app.cameraError = null;
    app.calibrationSkipped = false;
    app.baselineLockChimePlayed = false;
    updateTelemetryUI();

    try {
      const claimed = await claimSessionOwner();
      if (attemptId !== app.startAttemptId) return false;
      if (!claimed) {
        app.cameraState = 'off';
        updateTelemetryUI();
        return false;
      }
      if (!app.eventSource && typeof EventSource !== 'undefined') {
        connectSse();
      }
      await waitForSseReady(1500);
      if (attemptId !== app.startAttemptId || app.cameraState !== 'starting') {
        return false;
      }

      const res = await fetch('/api/camera/start', {
        method: 'POST',
        headers: ownerJsonHeaders(),
        body: JSON.stringify({
          consented: true,
          visible: isWindowVisible(),
          breathHoldThresholdSec: app.breathHoldThresholdSec,
        }),
      });
      if (attemptId !== app.startAttemptId) return false;
      const data = await res.json().catch(() => ({}));
      if (attemptId !== app.startAttemptId) return false;

      if (!res.ok || !data.ok) {
        const errMsg = data.error || 'Could not start local camera';
        if (data.state) {
          applyServerSnapshot(data.state);
        } else {
          app.cameraState = res.status === 409 ? 'off' : 'error';
          app.cameraError = { code: 'START_FAILED', message: errMsg };
          updateTelemetryUI();
        }
        showToast(errMsg);
        return false;
      }
      app.pipVisible = true;
      app.hasLiveVideoFrame = false;
      if (data.state) {
        applyServerSnapshot(data.state);
      } else {
        app.cameraState = 'active';
        updateTelemetryUI();
      }
      syncServerMirrorVisibility(true);
      showToast('Local camera active · Pre-flight baseline lock started');
      return true;
    } catch (_) {
      if (attemptId !== app.startAttemptId) return false;
      app.cameraState = 'error';
      app.cameraError = { code: 'NETWORK_ERROR', message: 'Local studio server unreachable' };
      updateTelemetryUI();
      showToast('Local studio server unreachable — staying in Keyboard-Only mode');
      return false;
    } finally {
      app.pendingStartCount = Math.max(0, app.pendingStartCount - 1);
      app.pendingStartInFlight = app.pendingStartCount > 0;
      if (attemptId === app.startAttemptId) {
        app.cameraBusy = false;
        updateTelemetryUI();
      }
    }
  }

  async function requestCameraStop(silent = false) {
    if (previewMode) {
      showToast('Sample preview (offline) — camera controls are disabled');
      return false;
    }
    const hadPendingStart = app.pendingStartInFlight;
    invalidatePendingStartAttempt();
    if (app.cameraState === 'stopping') return false;

    const prevState = app.cameraState;
    app.cameraBusy = true;
    app.cameraState = 'stopping';
    updateTelemetryUI();

    try {
      const res = await fetch('/api/camera/stop', {
        method: 'POST',
        headers: ownerJsonHeaders(),
        body: JSON.stringify({ ownerToken: app.ownerToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const errMsg = data.error || 'Camera stop failed — retry Stop or close the server to release hardware';
        if (data.state) {
          applyServerSnapshot(data.state);
        } else {
          app.cameraState = 'error';
          app.cameraError = { code: 'STOP_FAILED', message: errMsg };
          updateTelemetryUI();
        }
        showToast(errMsg);
        return false;
      }

      app.hasLiveVideoFrame = false;
      app.calibratingPreviewTrace = [];
      if (dom.mirrorPipImg) {
        dom.mirrorPipImg.removeAttribute('src');
        dom.mirrorPipImg.hidden = true;
      }
      if (dom.preflightMirrorImg) {
        dom.preflightMirrorImg.removeAttribute('src');
        dom.preflightMirrorImg.hidden = true;
      }
      if (data.state) {
        applyServerSnapshot(data.state);
      } else {
        app.cameraState = 'off';
        app.cameraError = null;
        app.framing = {
          status: 'off',
          ringTone: 'muted',
          label: 'Keyboard-only mode · Camera off',
          shortLabel: 'Camera off',
        };
        if (app.state === 'calibrating' || app.state === 'tension') {
          app.state = 'calm';
        }
        updateTelemetryUI();
      }
      if (!silent && (prevState !== 'off' || hadPendingStart)) {
        showToast('Camera stopped — hardware released');
      }
      return true;
    } catch (_) {
      app.cameraState = 'error';
      app.cameraError = {
        code: 'STOP_NETWORK_ERROR',
        message: 'Could not reach local server to confirm camera stop — retry Stop or close the server',
      };
      updateTelemetryUI();
      showToast('Camera stop failed — server unreachable; retry Stop or close the server');
      return false;
    } finally {
      app.cameraBusy = false;
      updateTelemetryUI();
    }
  }

  async function triggerKeyboardExhaleFallback() {
    if (previewMode) {
      showToast('Sample preview (offline) — mutations disabled');
      return;
    }
    app.audio.playExhaleResolve();
    app.state = 'calm';
    app.breathHoldSec = 0;
    app.multiplier = Math.max(app.multiplier, 1.4);
    app.streakWords = Math.max(app.streakWords, 6);
    if (app.ownerToken) {
      try {
        await fetch('/api/session/exhale-fallback', {
          method: 'POST',
          headers: ownerJsonHeaders(),
          body: '{}',
        });
      } catch (_) {}
    }
    updateTelemetryUI();
    requestAnimationFrame(() => {
      updateCaretPosition();
      drawBreathHorizon();
    });
    showToast('Keyboard fallback triggered — aura cleared');
  }

  function hasLocalRamData() {
    return Boolean(
      app.ramHistory.length > 0 ||
        Boolean(app.customText) ||
        hasAnyWeaknessStats(app.weaknessProfile) ||
        hasAnyWeaknessStats(app.drillPracticeProfile) ||
        hasAnyProgression(app.patternProgression) ||
        app.withheldPromptKeys.length > 0 ||
        app.importedPatternBaseline !== null ||
        app.drillBaselineAttempt !== null ||
        app.weaknessDrillSession !== null ||
        app.verificationResult !== null ||
        app.sprintKeyTimeline.length > 0 ||
        app.sprintTypos.length > 0 ||
        Boolean(app.replayModel && !app.replayModel.isPreview)
    );
  }

  function syncSessionControlButtons() {
    const hasRam = hasLocalRamData();
    const isReplay = app.state === 'replay';

    if (previewMode) {
      if (dom.exportJsonBtn) {
        dom.exportJsonBtn.disabled = true;
        dom.exportJsonBtn.hidden = true;
      }
      if (dom.footerExportBtn) {
        dom.footerExportBtn.disabled = true;
        dom.footerExportBtn.hidden = true;
      }
      if (dom.clearSessionBtn) {
        dom.clearSessionBtn.disabled = !hasRam;
        dom.clearSessionBtn.hidden = !hasRam;
      }
      if (dom.footerClearBtn) {
        dom.footerClearBtn.disabled = !hasRam;
        dom.footerClearBtn.hidden = isReplay || !hasRam;
      }
    } else {
      if (dom.exportJsonBtn) {
        dom.exportJsonBtn.disabled = false;
        dom.exportJsonBtn.hidden = false;
      }
      if (dom.footerExportBtn) {
        dom.footerExportBtn.disabled = false;
        dom.footerExportBtn.hidden = isReplay;
      }
      if (dom.clearSessionBtn) {
        dom.clearSessionBtn.disabled = false;
        dom.clearSessionBtn.hidden = false;
      }
      if (dom.footerClearBtn) {
        dom.footerClearBtn.disabled = false;
        dom.footerClearBtn.hidden = isReplay;
      }
    }

    if (dom.patternsNavDot) {
      const evalRes = evaluateSyntaxWeaknesses(app.weaknessProfile);
      dom.patternsNavDot.hidden = !Boolean(
        evalRes.recommendedCategory || app.weaknessDrillSession || app.verificationResult
      );
    }
  }

  function purgeClientSessionBuffersAndDom() {
    app.clearEpoch += 1;
    stopReplayPlayback();
    app.liveUpperTrace = [];
    app.calibratingPreviewTrace = [];
    app.livePulseHistory = [];
    app.liveBlinks = [];
    app.liveKeystrokes = [];
    app.activeHoldStartSec = null;
    app.keyEvents = [];
    app.activePassageText = '';
    app.cursor = 0;
    app.wrongSet.clear();
    app.autoIndentSet.clear();
    app.liveTypedCount = 0;
    app.liveErrors = 0;
    app.sprintStartMs = null;
    app.sprintWpmSamples = [];
    app.sprintTypos = [];
    app.sprintKeyTimeline = [];
    app.sprintCompleting = false;
    app.sprintFirstKeySent = false;
    app.sprintMultiCharInput = false;
    app.streakWords = 0;
    app.multiplier = 1.0;
    app.wpm = 0;
    app.acc = 100.0;
    app.replayModel = null;
    app.replayRenderedModel = null;
    app.ramHistory = [];
    app.activeHistoryIdx = -1;
    app.sprintCounter = 0;
    app.drillActive = false;
    app.drillText = '';
    app.drillAttemptNumber = 0;
    app.drillSpan = null;
    app.drillBaselineAttempt = null;
    app.lastAttemptDelta = null;
    app.latestSameLineRetry = null;
    app.activeRoughPhrase = null;
    app.customText = '';
    app.customParsed = null;
    app.customSelectedLineIndices = [];
    app.customLineMeta = [];
    app.pasteHintText = '';
    app.weaknessProfile = createEmptyPatternProfile();
    app.sessionBaselineProfile = createEmptyPatternProfile();
    app.drillPracticeProfile = createEmptyPatternProfile();
    app.importedPatternBaseline = null;
    app.patternProgression = createEmptyProgression();
    app.withheldPromptKeys = [];
    app.selectedPatternCategory = null;
    app.seenPassageTexts = new Set();
    app.weaknessDrillSession = null;
    app.verificationResult = null;
    app.patternErrorMsg = '';
    app.patternImportStatus = '';
    if (app.passageMode === 'custom') {
      app.passageMode = 'prose';
      syncModeTabUI();
    }
    app.baselineBpm = null;
    app.pulseDelta = null;
    app.breathRate = null;
    app.breathHoldSec = 0;
    app.blinkRate = null;
    app.hasLiveVideoFrame = false;

    if (dom.runwayText) dom.runwayText.innerHTML = '';
    if (dom.mobileInputBridge) dom.mobileInputBridge.value = '';
    if (dom.mirrorPipImg) {
      dom.mirrorPipImg.removeAttribute('src');
      dom.mirrorPipImg.hidden = true;
    }
    if (dom.preflightMirrorImg) {
      dom.preflightMirrorImg.removeAttribute('src');
      dom.preflightMirrorImg.hidden = true;
    }
    if (dom.mirrorPipPlaceholder) {
      const pCtx = dom.mirrorPipPlaceholder.getContext('2d');
      if (pCtx) pCtx.clearRect(0, 0, dom.mirrorPipPlaceholder.width, dom.mirrorPipPlaceholder.height);
    }
    if (dom.preflightPlaceholder) {
      const fCtx = dom.preflightPlaceholder.getContext('2d');
      if (fCtx) fCtx.clearRect(0, 0, dom.preflightPlaceholder.width, dom.preflightPlaceholder.height);
    }
    if (dom.replayCanvas) {
      const rCtx = dom.replayCanvas.getContext('2d');
      if (rCtx) rCtx.clearRect(0, 0, dom.replayCanvas.width, dom.replayCanvas.height);
    }
    if (dom.replaySvg) dom.replaySvg.innerHTML = '';
    if (dom.replayHeroWpm) dom.replayHeroWpm.textContent = '0 WPM';
    if (dom.replayHeroStats) {
      dom.replayHeroStats.innerHTML =
        '<span>100.0% acc</span><span class="stat-pipe" aria-hidden="true"></span><span>0 typos</span><span class="stat-pipe" aria-hidden="true"></span><span class="is-neutral">Breath: Unmeasured</span>';
    }
    if (dom.replayHeadline) dom.replayHeadline.textContent = 'Sprint Composure Replay';
    if (dom.replaySubline) {
      dom.replaySubline.hidden = true;
      dom.replaySubline.textContent = 'Complete a sprint to view recorded typing cadence and breath alignment.';
    }
    if (dom.replayPhrasePreview) dom.replayPhrasePreview.textContent = '';
    if (dom.drillKicker) dom.drillKicker.textContent = 'FOCUSED COMPOSURE DRILL';
    if (dom.drillPhraseQuote) {
      dom.drillPhraseQuote.textContent =
        'Complete a sprint with typos or breath-holds to isolate a rough phrase.';
    }
    if (dom.attemptDeltaPanel) dom.attemptDeltaPanel.hidden = true;
    if (dom.attemptDeltaGrid) dom.attemptDeltaGrid.innerHTML = '';
    if (dom.attemptDeltaScopeNote) dom.attemptDeltaScopeNote.textContent = '';
    if (dom.jumpOverlapBtn) dom.jumpOverlapBtn.hidden = true;
    if (dom.proofPanel) dom.proofPanel.hidden = true;
    if (dom.proofSameLineCat) {
      dom.proofSameLineCat.hidden = true;
      dom.proofSameLineCat.textContent = '';
    }
    if (dom.proofViewRetryBtn) dom.proofViewRetryBtn.hidden = true;
    if (dom.proofRetryCheckBtn) dom.proofRetryCheckBtn.hidden = true;
    if (dom.weaknessCard) dom.weaknessCard.hidden = true;
    if (dom.weaknessVerdictBox) {
      dom.weaknessVerdictBox.hidden = true;
      dom.weaknessVerdictBox.innerHTML = '';
    }
    if (dom.replayTrendSparkline) {
      dom.replayTrendSparkline.hidden = true;
      dom.replayTrendSparkline.innerHTML = '';
    }
    if (dom.dialogVerificationBox) {
      dom.dialogVerificationBox.hidden = true;
      dom.dialogVerificationBox.innerHTML = '';
    }
    if (dom.dialogTrendSparkline) {
      dom.dialogTrendSparkline.hidden = true;
      dom.dialogTrendSparkline.innerHTML = '';
    }
    if (dom.dialogDrillPreview) {
      dom.dialogDrillPreview.hidden = true;
      dom.dialogDrillPreview.innerHTML = '';
    }
    if (dom.customLinePicker) dom.customLinePicker.hidden = true;
    if (dom.customLineList) dom.customLineList.innerHTML = '';
    if (dom.patternErrorBanner) dom.patternErrorBanner.hidden = true;
    if (dom.replayPatternError) dom.replayPatternError.hidden = true;
    if (dom.patternImportStatus) {
      dom.patternImportStatus.hidden = true;
      dom.patternImportStatus.textContent = '';
    }
    if (dom.replayPatternImportStatus) {
      dom.replayPatternImportStatus.hidden = true;
      dom.replayPatternImportStatus.textContent = '';
    }
    if (dom.ramHistoryRail) dom.ramHistoryRail.hidden = true;
    if (dom.ramHistoryChips) dom.ramHistoryChips.innerHTML = '';
    if (dom.insightTiming) dom.insightTiming.textContent = 'Timing alignment appears once a sprint completes.';
    if (dom.insightExhale) dom.insightExhale.textContent = 'Exhale recovery summary appears when local camera capture is active.';
    if (dom.insightBlink) dom.insightBlink.textContent = 'Blink cadence summary appears when local camera capture is active.';
    if (dom.replayScrubReadout) {
      dom.replayScrubReadout.innerHTML =
        '<span class="scrub-time">0.0s</span><span class="whisper-sep" aria-hidden="true">·</span><span>-- wpm</span><span class="whisper-sep" aria-hidden="true">·</span><span>-- bpm</span><span class="whisper-sep" aria-hidden="true">·</span><span>--</span>';
    }
    if (dom.customTextInput) dom.customTextInput.value = '';
    if (dom.customCharCount) dom.customCharCount.textContent = '0 / 1200 chars';
    if (dom.applyCustomBtn) dom.applyCustomBtn.disabled = true;
    if (dom.patternFileInput) dom.patternFileInput.value = '';
  }

  async function clearSessionData() {
    if (previewMode) {
      if (!hasLocalRamData()) {
        showToast('Sample preview (offline) — no local RAM runs or custom text to clear');
        return false;
      }
      purgeClientSessionBuffersAndDom();
      app.localInteractiveSession = false;
      app.samplePreviewActive = true;
      syncPreviewBadges();
      if (previewMode === 'replay') {
        app.replayModel = buildPreviewReplayModel();
        app.scrubTimeSec = app.replayModel.initialScrubTimeSec;
        showView('replay');
      } else {
        resetFreshSprint();
      }
      renderWeaknessUI();
      syncSessionControlButtons();
      showToast('Local RAM cleared (custom text, runs, and pattern stats wiped)');
      return true;
    }
    try {
      const res = await fetch('/api/session/clear', {
        method: 'POST',
        headers: ownerJsonHeaders(),
        body: '{}',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        showToast(data.error || 'Failed to clear server session data — retry or stop the local server');
        return false;
      }
      purgeClientSessionBuffersAndDom();
      resetFreshSprint();
      if (data.state) applyServerSnapshot(data.state);
      renderWeaknessUI();
      syncSessionControlButtons();
      showToast('Session RAM cleared — custom text, runs & patterns wiped (downloaded JSON files remain on disk)');
      return true;
    } catch (_) {
      showToast('Failed to clear session data — local server unreachable');
      return false;
    }
  }

  async function exportSessionJson() {
    if (previewMode) {
      showToast('Sample preview (offline) — export disabled');
      return false;
    }
    try {
      const res = await fetch('/api/session/export', { headers: ownerHeaders() });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        showToast(data.error || `Export failed (HTTP ${res.status})`);
        return false;
      }
      const payload = await res.json();
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'keycadence-session-summary.json';
      a.click();
      URL.revokeObjectURL(url);
      showToast('Exported local session JSON (zero video frames, zero typed text)');
      return true;
    } catch (_) {
      showToast('Export failed — local studio server unreachable');
      return false;
    }
  }

  /* ========================================================================
     Live Keyboard & Soft-Keyboard Typing Interaction (WCAG Non-Trapping)
     ======================================================================== */
  function isInteractiveControlFocused() {
    const active = document.activeElement;
    if (
      !active ||
      active === document.body ||
      active === dom.typingRunway ||
      active === dom.mobileInputBridge
    ) {
      return false;
    }
    const tag = active.tagName;
    return tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
  }

  function advanceAutoIndentAfterNewline(text) {
    while (app.cursor < text.length && (text[app.cursor] === ' ' || text[app.cursor] === '\t')) {
      app.autoIndentSet.add(app.cursor);
      app.cursor += 1;
    }
  }

  function stopCameraOnEscapeFirst() {
    const mustStop = shouldSendCameraStop();
    invalidatePendingStartAttempt();
    if (!previewMode && mustStop) {
      requestCameraStop();
    }
    return mustStop;
  }

  function handleBackspaceAction() {
    if (app.state === 'replay' || app.sprintCompleting) return;
    const text = getActiveText();
    let minCursor = 0;
    while (minCursor < text.length && app.autoIndentSet.has(minCursor)) {
      minCursor += 1;
    }
    if (app.cursor > minCursor) {
      app.cursor -= 1;
      while (app.cursor > minCursor && app.autoIndentSet.has(app.cursor)) {
        app.autoIndentSet.delete(app.cursor);
        app.cursor -= 1;
      }
      app.wrongSet.delete(app.cursor);
      renderRunway();
    }
  }

  function handleEnterAction() {
    if (app.state === 'replay' || app.sprintCompleting) return false;
    const text = getActiveText();
    const expected = text[app.cursor];
    if (expected === '\n') {
      recordCharacterInput('\n', true);
      return true;
    }
    if (app.liveTypedCount >= 20) {
      finishLiveSprint();
      return true;
    }
    return false;
  }

  function handleSoftInputText(rawText) {
    if (app.state === 'replay' || app.sprintCompleting || typeof rawText !== 'string' || !rawText.length) {
      return;
    }
    const normalized = rawText.replace(/\r\n?/g, '\n');
    const isMultiChar = normalized.length > 1;
    if (isMultiChar) {
      app.sprintMultiCharInput = true;
    }
    for (const ch of normalized) {
      if (app.state === 'replay' || app.sprintCompleting) break;
      if (ch === '\n') {
        handleEnterAction();
        continue;
      }
      const expected = getActiveText()[app.cursor];
      if (expected === '\n' && ch === ' ') {
        recordCharacterInput('\n', true, { multiChar: isMultiChar });
      } else {
        recordCharacterInput(ch, false, { multiChar: isMultiChar });
      }
    }
  }

  function isAnyModalOpen() {
    return Boolean(
      (dom.consentDialog && dom.consentDialog.open) ||
        (dom.customPasteDialog && dom.customPasteDialog.open) ||
        (dom.patternDialog && dom.patternDialog.open)
    );
  }

  function isPasteLikeInput(inputType, text) {
    if (
      inputType === 'insertFromPaste' ||
      inputType === 'insertFromPasteAsQuotation' ||
      inputType === 'insertFromDrop' ||
      inputType === 'insertFromYank'
    ) {
      return true;
    }
    if (typeof text === 'string' && text.length > 0) {
      const normalized = text.replace(/\r\n?/g, '\n');
      if (normalized.length > 16) return true;
      if (normalized.length > 1 && normalized.includes('\n')) return true;
    }
    return false;
  }

  function rejectAnswerPaste(e) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (dom.mobileInputBridge) dom.mobileInputBridge.value = '';
    app.pasteHintText = 'Paste is disabled while typing — open Custom to paste your own passage.';
    updateTelemetryUI();
    showToast(app.pasteHintText);
  }

  function handleMobileBeforeInput(e) {
    if (app.state === 'replay') return;
    if (isAnyModalOpen()) {
      return;
    }
    const type = e && typeof e.inputType === 'string' ? e.inputType : '';
    const data = e && typeof e.data === 'string' ? e.data : '';
    if (isPasteLikeInput(type, data)) {
      app.lastBeforeInputAt = performance.now();
      rejectAnswerPaste(e);
      return;
    }
    if (type === 'deleteContentBackward') {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      app.lastBeforeInputAt = performance.now();
      handleBackspaceAction();
      if (dom.mobileInputBridge) dom.mobileInputBridge.value = '';
      return;
    }
    if (type === 'insertLineBreak' || type === 'insertParagraph') {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      app.lastBeforeInputAt = performance.now();
      handleEnterAction();
      if (dom.mobileInputBridge) dom.mobileInputBridge.value = '';
      return;
    }
    if (
      (type === 'insertText' || type === 'insertReplacementText') &&
      data.length > 0
    ) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      app.lastBeforeInputAt = performance.now();
      handleSoftInputText(data);
      if (dom.mobileInputBridge) dom.mobileInputBridge.value = '';
    }
  }

  function handleMobileInput(e) {
    if (!dom.mobileInputBridge) return;
    if (app.state === 'replay') {
      dom.mobileInputBridge.value = '';
      return;
    }
    if (isAnyModalOpen()) {
      dom.mobileInputBridge.value = '';
      return;
    }
    const type = e && typeof e.inputType === 'string' ? e.inputType : '';
    const val = dom.mobileInputBridge.value || '';
    dom.mobileInputBridge.value = '';
    if (isPasteLikeInput(type, val)) {
      rejectAnswerPaste(e);
      return;
    }
    if (val.length > 0) {
      handleSoftInputText(val);
      return;
    }
    if (type === 'deleteContentBackward' && performance.now() - app.lastBeforeInputAt > 40) {
      handleBackspaceAction();
    } else if (
      (type === 'insertLineBreak' || type === 'insertParagraph') &&
      performance.now() - app.lastBeforeInputAt > 40
    ) {
      handleEnterAction();
    }
  }

  function handleTypingKey(e) {
    // One-click camera stop switch (Esc) MUST stop/cancel any active camera/SDK capture FIRST
    // even when Custom Paste, Patterns, or Consent modal is open, then close any open modal.
    if (e.key === 'Escape') {
      stopCameraOnEscapeFirst();
      if (dom.patternDialog && dom.patternDialog.open) {
        dom.patternDialog.close();
      }
      if (dom.customPasteDialog && dom.customPasteDialog.open) {
        dom.customPasteDialog.close();
      }
      if (dom.consentDialog && dom.consentDialog.open) {
        dom.consentDialog.close();
      }
      return;
    }

    if (isAnyModalOpen()) {
      return;
    }

    // Shift+Space explicit keyboard fallback during Tension
    if (e.shiftKey && e.code === 'Space' && app.state === 'tension') {
      e.preventDefault();
      triggerKeyboardExhaleFallback();
      return;
    }

    if (app.state === 'replay') {
      // Space toggles Replay Play / Pause when not focused on a button
      if (e.code === 'Space' && !isInteractiveControlFocused()) {
        e.preventDefault();
        toggleReplayPlayback();
        return;
      }
      if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') &&
        !isInteractiveControlFocused()
      ) {
        e.preventDefault();
        stopReplayPlayback();
        const model = getActiveReplayModel();
        const dur = Math.max(1, model.durationSec);
        const step = e.shiftKey ? 5.0 : 1.0;
        if (e.key === 'ArrowLeft') app.scrubTimeSec = +Math.max(0, app.scrubTimeSec - step).toFixed(1);
        else if (e.key === 'ArrowRight') app.scrubTimeSec = +Math.min(dur, app.scrubTimeSec + step).toFixed(1);
        else if (e.key === 'Home') app.scrubTimeSec = 0;
        else if (e.key === 'End') app.scrubTimeSec = +dur.toFixed(1);
        updateReplayScrubberPosition(model);
      }
      return;
    }

    // NEVER intercept native Tab / Shift+Tab keyboard focus traversal (WCAG 2.1.2 No Keyboard Trap).
    // Natural DOM tab order places Next Passage right after the runway so Tab -> Enter rotates cleanly!
    if (e.key === 'Tab') {
      return;
    }

    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      exitSamplePreviewMode();
      resetFreshSprint();
      showToast('Fresh sprint ready');
      return;
    }

    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'n' || e.key === 'N')) {
      e.preventDefault();
      advanceToNextPassage();
      return;
    }

    if (isInteractiveControlFocused()) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // Ignore mobile IME composition placeholders so beforeinput/input handles them cleanly
    if (e.key === 'Unidentified' || e.key === 'Process' || e.isComposing) return;

    const text = getActiveText();
    const expected = text[app.cursor];

    // In multiline Code mode, pressing Enter at a newline advances naturally & skips leading indent spaces
    if (e.key === 'Enter' && expected === '\n') {
      e.preventDefault();
      handleEnterAction();
      return;
    }

    if (e.key === 'Enter' && app.liveTypedCount >= 20) {
      e.preventDefault();
      handleEnterAction();
      return;
    }

    if (e.key === 'Backspace') {
      e.preventDefault();
      handleBackspaceAction();
      return;
    }

    if (typeof e.key === 'string' && e.key.length === 1) {
      e.preventDefault();
      // Also allow Space to comfortably advance across newline in code snippets if desired
      if (expected === '\n' && e.key === ' ') {
        recordCharacterInput('\n', true);
        return;
      }
      recordCharacterInput(e.key, false);
    }
  }

  function recordCharacterInput(typedChar, isNewlineAccept, inputMeta = null) {
    if (app.sprintCompleting) return;
    if (previewMode && app.samplePreviewActive) {
      exitSamplePreviewMode();
    }
    const text = getActiveText();
    const expected = text[app.cursor];
    if (expected === undefined) return;
    app.pasteHintText = '';
    const isMultiCharEvent = Boolean(inputMeta && inputMeta.multiChar);
    if (isMultiCharEvent) {
      app.sprintMultiCharInput = true;
    }

    const nowPerf = performance.now();
    const isSprintStart = !app.sprintStartMs;
    if (isSprintStart) {
      app.sprintStartMs = nowPerf;
      if (app.mobileControlsOpen) {
        setMobileControlsOpen(false);
      }
      // Typing immediately auto-folds Pre-Flight strip into the compact corner ring
      if (app.cameraOn && app.state === 'calibrating' && !app.calibrationSkipped) {
        app.calibrationSkipped = true;
      }
    }

    const elapsedSec = Math.max(0, (nowPerf - app.sprintStartMs) / 1000);
    const sessionT =
      app.sessionClockOriginMs !== null
        ? Math.max(0, (nowPerf - app.sessionClockOriginMs) / 1000)
        : app.liveUpperTrace.length > 0
          ? app.liveUpperTrace[app.liveUpperTrace.length - 1].t
          : elapsedSec;

    const isWrong = isNewlineAccept ? false : typedChar !== expected;
    const charIndex = app.cursor;

    if (isWrong) {
      app.wrongSet.add(charIndex);
      app.liveErrors += 1;
      app.audio.playTypo();
      app.keyEvents.push({ t: +sessionT.toFixed(2), wrong: true });
    } else {
      app.audio.playKeyHit(charIndex);
      if (expected === ' ' || expected === '\n') {
        app.streakWords += 1;
        app.multiplier = Math.min(2.4, +(1.0 + app.streakWords * 0.05).toFixed(1));
      }
      app.keyEvents.push({ t: +sessionT.toFixed(2), wrong: false });
    }

    app.cursor += 1;
    if (expected === '\n') {
      advanceAutoIndentAfterNewline(text);
    }
    app.liveTypedCount += 1;

    app.sprintKeyTimeline.push({
      t: +elapsedSec.toFixed(2),
      cursor: charIndex,
      wrong: isWrong,
      ...(isMultiCharEvent ? { multiChar: true } : {}),
    });

    const liveWithheld = isLiveSpeedWithheld();
    const elapsedMin = Math.max(0.05, elapsedSec / 60);
    if (!liveWithheld && app.liveTypedCount >= 3) {
      const instantWpm = app.liveTypedCount / 5 / elapsedMin;
      app.wpm = app.wpm === 0 ? instantWpm : Math.max(20, Math.min(180, app.wpm * 0.65 + instantWpm * 0.35));
    }
    const totalChecked = Math.max(1, app.liveTypedCount);
    app.acc = Math.max(0, ((totalChecked - app.wrongSet.size) / totalChecked) * 100);

    if (!liveWithheld && app.wpm > 0) {
      app.sprintWpmSamples.push({ t: +elapsedSec.toFixed(2), wpm: Math.round(app.wpm) });
    }
    if (isWrong) {
      app.sprintTypos.push({
        t: +elapsedSec.toFixed(2),
        wpm: !liveWithheld && app.wpm > 0 ? Math.round(app.wpm) : null,
        cursor: charIndex,
      });
    }

    if (app.keyEvents.length > 200) app.keyEvents.shift();

    // Sync passive timing metrics to local server (ZERO raw typed text transmitted or stored;
    // always transmit pre-input charIndex so client & server cursor boundaries match 1:1)
    if (!previewMode && app.ownerToken) {
      const markStart = !app.sprintFirstKeySent;
      app.sprintFirstKeySent = true;
      fetch('/api/session/keystroke', {
        method: 'POST',
        headers: ownerJsonHeaders(),
        body: JSON.stringify({
          wpm: !liveWithheld && app.wpm > 0 ? app.wpm : null,
          isWrong,
          cursor: charIndex,
          acc: +app.acc.toFixed(1),
          sprintStart: markStart,
          mode: getApiPassageMode(),
        }),
      }).catch(() => {});
    }

    // Extend passage seamlessly in 45s/60s timed sprint modes
    maybeExtendTimedPassage();

    const limitSec = getTimedLimitSec();
    if ((limitSec && elapsedSec >= limitSec) || (!limitSec && app.cursor >= getActiveText().length)) {
      renderRunway();
      updateTelemetryUI();
      finishLiveSprint();
      return;
    }

    renderRunway();
    updateTelemetryUI();
  }

  /* ========================================================================
     Canvas 1: Borderless Breath & Cadence Horizon (Theme-Aware C1 Smooth)
     ======================================================================== */
  function prepCanvas(canvas) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(280, Math.round(rect.width));
    const h = Math.max(84, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function strokeSmoothCurve(ctx, pts) {
    if (pts.length < 2) return;
    const hasQuad = typeof ctx.quadraticCurveTo === 'function';
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    if (hasQuad) {
      for (let i = 1; i < pts.length - 1; i++) {
        const xc = (pts[i].x + pts[i + 1].x) * 0.5;
        const yc = (pts[i].y + pts[i + 1].y) * 0.5;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, xc, yc);
      }
    } else {
      for (let i = 1; i < pts.length - 1; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  }

  function drawCalibratingPreviewTrace(ctx, trace, padL, liveX, midY, amp, pal) {
    const valid = trace.filter((p) => p && typeof p.value === 'number' && Number.isFinite(p.value));
    if (valid.length < 2) return false;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of valid) {
      if (p.value < minV) minV = p.value;
      if (p.value > maxV) maxV = p.value;
    }
    const span = Math.max(0.25, maxV - minV);
    const midV = (maxV + minV) * 0.5;
    const t0 = valid[0].t;
    const tSpan = Math.max(0.5, valid[valid.length - 1].t - t0);
    const pts = valid.map((p) => ({
      x: padL + ((p.t - t0) / tSpan) * (liveX - padL),
      y: midY - (((p.value - midV) / (span * 0.5)) * 0.72) * amp,
    }));

    ctx.save();
    ctx.strokeStyle = pal.ash;
    ctx.globalAlpha = 0.52;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([3, 5]);
    strokeSmoothCurve(ctx, pts);
    ctx.setLineDash([]);
    ctx.globalAlpha = 0.85;
    ctx.font = '400 10.5px "Cascadia Mono", Consolas, monospace';
    ctx.fillStyle = pal.ash;
    ctx.fillText('Warm-up motion preview (calibrating)', padL + 2, 14);
    ctx.restore();
    return true;
  }

  function drawBreathHorizon() {
    if (app.state === 'replay' || !dom.breathCanvas) return;
    const { ctx, w, h } = prepCanvas(dom.breathCanvas);
    const pal = getThemePalette(app.theme);
    ctx.clearRect(0, 0, w, h);

    const padL = 4;
    const padR = 4;
    const plotW = w - padL - padR;
    const baseY = h - 18;
    const midY = h * 0.48;
    const amp = h * 0.24;
    const phase = isStaticCapture ? 1.85 : app.animPhase;

    // Quiet baseline hairline across bottom of horizon
    ctx.save();
    ctx.strokeStyle = pal.hairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, baseY);
    ctx.lineTo(w - padR, baseY);
    ctx.stroke();
    ctx.restore();

    // Honest Off / Calibrating / Error / Starting / Stopping states — NEVER fabricate live physiology
    if (!app.cameraOn || app.state === 'calibrating') {
      ctx.save();
      if (app.cameraOn && app.state === 'calibrating') {
        const drewWarmup =
          !previewMode &&
          Array.isArray(app.calibratingPreviewTrace) &&
          app.calibratingPreviewTrace.length >= 2 &&
          drawCalibratingPreviewTrace(ctx, app.calibratingPreviewTrace, padL, w - padR - 24, midY, amp, pal);

        if (!drewWarmup) {
          const pulseFrac = Math.min(
            1,
            app.calibration.pulseWarmupElapsedSec / Math.max(1, app.calibration.pulseWarmupTargetSec)
          );
          const breathFrac = Math.min(
            1,
            app.calibration.breathWarmupElapsedSec / Math.max(1, app.calibration.breathWarmupTargetSec)
          );
          const headX = padL + plotW * (0.14 + breathFrac * 0.72);

          ctx.strokeStyle = pal.ash;
          ctx.globalAlpha = 0.55;
          ctx.lineWidth = 1.4;
          ctx.setLineDash([4, 5]);
          ctx.beginPath();
          for (let i = 0; i <= 90; i++) {
            const f = i / 90;
            const x = padL + (headX - padL) * f;
            const y = midY + Math.sin(f * 9 - phase) * 2.0;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;

          ctx.fillStyle = pal.calm;
          ctx.beginPath();
          ctx.arc(headX, midY, 3, 0, Math.PI * 2);
          ctx.fill();

          ctx.font = '400 10.5px "Cascadia Mono", Consolas, monospace';
          ctx.fillStyle = pal.ash;
          ctx.fillText(
            `Warm-up calibrating · Pulse ${Math.round(pulseFrac * 100)}% · Breath ${Math.round(breathFrac * 100)}%`,
            padL + 2,
            14
          );
        }
      } else if (app.cameraState === 'error') {
        ctx.strokeStyle = pal.error;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(padL, midY);
        ctx.lineTo(w - padR, midY);
        ctx.stroke();
        ctx.setLineDash([]);

        const errMsg =
          app.cameraError && app.cameraError.message ? app.cameraError.message : 'hardware release unconfirmed';
        ctx.font = '600 11px "SF Pro Text", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = pal.error;
        ctx.fillText(`Camera error · ${errMsg}`, padL + 2, midY - 12);
        ctx.font = '400 10.5px "SF Pro Text", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = pal.ash;
        ctx.fillText('Click Retry Stop (Esc) or close the local server to release hardware', padL + 2, midY + 16);
      } else if (app.cameraState === 'starting') {
        ctx.strokeStyle = pal.hold;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.moveTo(padL, midY);
        ctx.lineTo(w - padR, midY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '400 11px "SF Pro Text", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = pal.ash;
        ctx.fillText('Starting local camera · waiting for worker confirmation…', padL + 2, midY - 12);
      } else if (app.cameraState === 'stopping') {
        ctx.strokeStyle = pal.hold;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 5]);
        ctx.beginPath();
        ctx.moveTo(padL, midY);
        ctx.lineTo(w - padR, midY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '400 11px "SF Pro Text", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = pal.ash;
        ctx.fillText('Stopping camera · waiting for confirmed hardware release…', padL + 2, midY - 12);
      } else {
        // Keyboard-only confirmed off: show real keystroke rhythm ticks honestly along baseline (zero fake breath!)
        if (app.keyEvents.length > 0) {
          const latestT = app.keyEvents[app.keyEvents.length - 1].t;
          const startT = Math.max(0, latestT - 12);
          const span = Math.max(4, latestT - startT);
          for (const ev of app.keyEvents) {
            if (ev.t < startT) continue;
            const x = padL + ((ev.t - startT) / span) * (plotW - 12);
            if (ev.wrong) {
              ctx.strokeStyle = pal.error;
              ctx.lineWidth = 1.5;
              ctx.beginPath();
              ctx.moveTo(x, baseY);
              ctx.lineTo(x, baseY - 22);
              ctx.stroke();
              ctx.fillStyle = pal.error;
              ctx.beginPath();
              ctx.arc(x, baseY - 24, 2.8, 0, Math.PI * 2);
              ctx.fill();
            } else {
              ctx.strokeStyle = pal.tick;
              ctx.lineWidth = 1.2;
              ctx.beginPath();
              ctx.moveTo(x, baseY);
              ctx.lineTo(x, baseY - 11);
              ctx.stroke();
            }
          }
        }
        ctx.font = '400 11px "SF Pro Text", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = pal.ash;
        ctx.fillText(
          w < 420
            ? 'Camera off · enable camera for live breath & pulse'
            : 'Camera off · enable camera anytime for live chest breath & pulse cadence',
          padL + 2,
          midY - 10
        );
      }
      ctx.restore();
      return;
    }

    const isTension = app.state === 'tension';
    const liveX = padL + plotW * (isTension ? 0.84 : 0.94);

    // LIVE MODE (!previewMode): 100% authentic SDK upperTrace + real live overlays
    if (!previewMode) {
      const trace = app.liveUpperTrace;
      if (!app.calibration.breathStable || !Array.isArray(trace) || trace.length < 2) {
        const drewWarmup =
          Array.isArray(app.calibratingPreviewTrace) &&
          app.calibratingPreviewTrace.length >= 2 &&
          drawCalibratingPreviewTrace(ctx, app.calibratingPreviewTrace, padL, liveX, midY, amp, pal);
        if (!drewWarmup) {
          ctx.save();
          ctx.strokeStyle = pal.hairline;
          ctx.lineWidth = 1.25;
          ctx.setLineDash([4, 5]);
          ctx.beginPath();
          ctx.moveTo(padL, midY);
          ctx.lineTo(w - padR, midY);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = '400 11px "SF Pro Text", "Segoe UI", system-ui, sans-serif';
          ctx.fillStyle = pal.ash;
          ctx.fillText('Pulse locked · waiting for stable chest breath trace', padL + 2, midY - 12);
          ctx.restore();
        }
        return;
      }

      const winEndT = trace[trace.length - 1].t;
      const traceSpan = Math.max(0.5, winEndT - trace[0].t);
      const winSpanSec = Math.max(8, Math.min(15, Math.max(traceSpan, app.breathHoldSec + 2)));
      const winStartT = winEndT - winSpanSec;
      const xOfLive = (t) => padL + ((t - winStartT) / winSpanSec) * (liveX - padL);

      const holdStartT = isTension
        ? app.activeHoldStartSec !== null
          ? app.activeHoldStartSec
          : winEndT - app.breathHoldSec
        : null;
      const holdStartX =
        holdStartT !== null ? Math.max(padL, Math.min(liveX - 16, xOfLive(holdStartT))) : liveX;

      if (isTension) {
        ctx.save();
        const grad = ctx.createLinearGradient(holdStartX, 20, holdStartX, baseY);
        grad.addColorStop(0, pal.holdBand);
        grad.addColorStop(1, 'rgba(188, 146, 76, 0.02)');
        ctx.fillStyle = grad;
        ctx.fillRect(holdStartX, 20, Math.max(0, liveX - holdStartX), baseY - 20);
        ctx.font = '500 10.5px "SF Pro Text", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = pal.holdText;
        ctx.fillText(
          `Breath hold · ${app.breathHoldSec.toFixed(1)}s`,
          Math.max(padL, Math.min(liveX - 110, holdStartX + 4)),
          14
        );
        ctx.restore();
      }

      let minV = Infinity;
      let maxV = -Infinity;
      let validCount = 0;
      for (const p of trace) {
        if (!p || p.gap === true || typeof p.value !== 'number' || !Number.isFinite(p.value)) continue;
        validCount += 1;
        if (p.value < minV) minV = p.value;
        if (p.value > maxV) maxV = p.value;
      }
      if (validCount < 2) return;
      const span = Math.max(0.25, maxV - minV);
      const midV = (maxV + minV) * 0.5;

      // Split contiguous valid trace segments (never bridge breaks or >1.5s gaps)
      const segments = [];
      let curSeg = [];
      for (const p of trace) {
        if (!p || p.t < winStartT - 0.1) continue;
        if (p.gap === true || typeof p.value !== 'number' || !Number.isFinite(p.value)) {
          if (curSeg.length >= 2) segments.push(curSeg);
          curSeg = [];
          continue;
        }
        if (curSeg.length > 0 && p.t - curSeg[curSeg.length - 1].t > 1.5) {
          if (curSeg.length >= 2) segments.push(curSeg);
          curSeg = [];
        }
        const x = Math.max(padL, Math.min(liveX, xOfLive(p.t)));
        const yNorm = ((p.value - midV) / (span * 0.5)) * 0.84;
        const inHold = Boolean(isTension && holdStartT !== null && p.t >= holdStartT);
        curSeg.push({ t: p.t, x, y: midY - yNorm * amp, inHold });
      }
      if (curSeg.length >= 2) segments.push(curSeg);
      if (!segments.length) return;

      // Subtle dashed pulse-delta tension veil
      const pulsePts = app.livePulseHistory.filter(
        (p) => p && typeof p.t === 'number' && p.t >= winStartT && p.t <= winEndT + 0.5
      );
      const validPulse = pulsePts.filter((p) => !p.gap && typeof p.delta === 'number' && Number.isFinite(p.delta));
      if (validPulse.length >= 1) {
        const yPulseH = (d) => {
          const clamped = Math.max(-2, Math.min(14, d));
          return baseY - 12 - ((clamped + 2) / 16) * (amp * 1.9);
        };
        ctx.save();
        ctx.strokeStyle = pal.pulseVeil;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 4]);
        let prev = null;
        for (const p of pulsePts) {
          if (p.gap || typeof p.delta !== 'number' || !Number.isFinite(p.delta)) {
            prev = null;
            continue;
          }
          if (prev && p.t - prev.t <= 6.0) {
            ctx.beginPath();
            ctx.moveTo(Math.max(padL, Math.min(liveX, xOfLive(prev.t))), yPulseH(prev.delta));
            ctx.lineTo(Math.max(padL, Math.min(liveX, xOfLive(p.t))), yPulseH(p.delta));
            ctx.stroke();
          }
          prev = p;
        }
        ctx.setLineDash([]);
        ctx.restore();
      }

      // Draw fine vertical keystroke rhythm ticks + crimson typo pin along baseline
      const activeKeyEvents = app.keyEvents.length > 0 ? app.keyEvents : app.liveKeystrokes;
      if (activeKeyEvents.length > 0) {
        ctx.save();
        for (const ev of activeKeyEvents) {
          if (!ev || typeof ev.t !== 'number' || ev.t < winStartT || ev.t > winEndT + 0.3) continue;
          const x = Math.max(padL + 2, Math.min(liveX, xOfLive(ev.t)));
          if (ev.wrong) {
            ctx.strokeStyle = pal.error;
            ctx.lineWidth = 1.75;
            ctx.beginPath();
            ctx.moveTo(x, baseY);
            ctx.lineTo(x, baseY - 24);
            ctx.stroke();
            ctx.fillStyle = pal.error;
            ctx.beginPath();
            ctx.arc(x, baseY - 26, 3.0, 0, Math.PI * 2);
            ctx.fill();
          } else {
            const inHoldTick = Boolean(isTension && holdStartT !== null && ev.t >= holdStartT);
            ctx.strokeStyle = inHoldTick ? pal.tickHold : pal.tick;
            ctx.lineWidth = 1.15;
            const tickH = 8 + ((Math.round(ev.t * 10) % 3) * 3);
            ctx.beginPath();
            ctx.moveTo(x, baseY);
            ctx.lineTo(x, baseY - tickH);
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Smooth C1 breath wave (olive -> ochre on hold)
      ctx.save();
      ctx.lineWidth = 2.0;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const seg of segments) {
        const calmPart = seg.filter((p) => !p.inHold);
        const holdPart = seg.filter((p) => p.inHold);
        if (calmPart.length >= 2) {
          ctx.strokeStyle = pal.calm;
          strokeSmoothCurve(ctx, calmPart);
        }
        if (holdPart.length >= 2) {
          const bridged = calmPart.length ? [calmPart[calmPart.length - 1], ...holdPart] : holdPart;
          ctx.strokeStyle = pal.hold;
          strokeSmoothCurve(ctx, bridged);
        }
      }
      ctx.restore();

      // Hollow circle blink dots beneath baseline rail
      if (app.liveBlinks.length > 0) {
        ctx.save();
        ctx.strokeStyle = pal.blink;
        ctx.lineWidth = 1.25;
        for (const bt of app.liveBlinks) {
          if (typeof bt !== 'number' || bt < winStartT || bt > winEndT + 0.3) continue;
          const bx = Math.max(padL + 3, Math.min(liveX, xOfLive(bt)));
          ctx.beginPath();
          ctx.arc(bx, baseY + 9, 2.6, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Live playhead dot + 'now' whisper
      const lastSeg = segments[segments.length - 1];
      const head = lastSeg[lastSeg.length - 1];
      ctx.save();
      ctx.fillStyle = isTension ? pal.holdBand : pal.calmSoft;
      ctx.beginPath();
      ctx.arc(head.x, head.y, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = isTension ? pal.hold : pal.calm;
      ctx.beginPath();
      ctx.arc(head.x, head.y, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '400 10.5px "Cascadia Mono", Consolas, monospace';
      ctx.fillStyle = pal.ash;
      ctx.fillText('now', Math.min(w - 28, head.x + 11), head.y + 3.5);
      ctx.restore();
      return;
    }

    // OFFLINE PREVIEW ONLY (?preview=tension) — synthetic calm-to-hold demonstration
    const holdStartX = padL + plotW * 0.56;
    const pts = [];
    const steps = 160;
    for (let i = 0; i <= steps; i++) {
      const frac = i / steps;
      const x = padL + (liveX - padL) * frac;
      let yNorm = Math.sin(frac * Math.PI * 4.15 - 0.25) * 0.85;
      let holdWeight = 0;
      if (isTension && x > holdStartX - 36) {
        holdWeight = Math.min(1, Math.max(0, (x - (holdStartX - 36)) / 54));
        holdWeight = holdWeight * holdWeight * (3 - 2 * holdWeight);
        yNorm = yNorm * (1 - holdWeight) + 0.44 * holdWeight;
      }
      pts.push({ x, y: midY - yNorm * amp, inHold: x >= holdStartX - 8 });
    }

    if (isTension) {
      ctx.save();
      const grad = ctx.createLinearGradient(holdStartX, midY - amp * 0.5, holdStartX, baseY);
      grad.addColorStop(0, pal.holdBand);
      grad.addColorStop(1, 'rgba(188, 146, 76, 0.02)');
      ctx.fillStyle = grad;
      ctx.fillRect(holdStartX, midY - amp * 0.44, liveX - holdStartX, baseY - (midY - amp * 0.44));
      ctx.font = '500 10.5px "SF Pro Text", "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = pal.holdText;
      ctx.fillText(`Breath hold · ${app.breathHoldSec.toFixed(1)}s`, holdStartX + 4, 14);
      ctx.restore();
    }

    // Subtle dashed pulse-delta tension veil
    ctx.save();
    ctx.strokeStyle = pal.pulseVeil;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, midY + 14);
    if (typeof ctx.quadraticCurveTo === 'function') {
      ctx.quadraticCurveTo(holdStartX, midY + 8, liveX, midY - amp * 0.42);
    } else {
      ctx.lineTo(holdStartX, midY + 8);
      ctx.lineTo(liveX, midY - amp * 0.42);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    // Keystroke rhythm ticks + single crimson typo pin
    ctx.save();
    for (let i = 1; i <= 38; i++) {
      const tx = padL + ((liveX - padL) * i) / 39;
      if (i === 34) {
        ctx.strokeStyle = pal.error;
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(tx, baseY);
        ctx.lineTo(tx, baseY - 22);
        ctx.stroke();
        ctx.fillStyle = pal.error;
        ctx.beginPath();
        ctx.arc(tx, baseY - 24, 3.0, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.strokeStyle = tx >= holdStartX ? pal.tickHold : pal.tick;
        ctx.lineWidth = 1.1;
        const hTick = 9 + ((i * 7) % 6);
        ctx.beginPath();
        ctx.moveTo(tx, baseY);
        ctx.lineTo(tx, baseY - hTick);
        ctx.stroke();
      }
    }
    ctx.restore();

    // Calm olive wave + hold ochre plateau
    const calmPts = pts.filter((p) => !p.inHold);
    const holdPts = pts.filter((p) => p.inHold);
    ctx.save();
    ctx.lineWidth = 2.0;
    ctx.lineCap = 'round';
    ctx.strokeStyle = pal.calm;
    strokeSmoothCurve(ctx, calmPts);
    if (holdPts.length >= 2) {
      ctx.strokeStyle = pal.hold;
      strokeSmoothCurve(ctx, calmPts.length ? [calmPts[calmPts.length - 1], ...holdPts] : holdPts);
    }
    ctx.restore();

    // Hollow circle blink marks below baseline
    ctx.save();
    ctx.strokeStyle = pal.blink;
    ctx.lineWidth = 1.25;
    [0.12, 0.28, 0.44, 0.59].forEach((bf) => {
      const bx = padL + (liveX - padL) * bf;
      ctx.beginPath();
      ctx.arc(bx, baseY + 9, 2.5, 0, Math.PI * 2);
      ctx.stroke();
    });
    ctx.restore();

    // Live head dot + 'now'
    const last = pts[pts.length - 1];
    ctx.save();
    ctx.fillStyle = pal.holdBand;
    ctx.beginPath();
    ctx.arc(last.x, last.y, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = pal.hold;
    ctx.beginPath();
    ctx.arc(last.x, last.y, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '400 10.5px "Cascadia Mono", Consolas, monospace';
    ctx.fillStyle = pal.ash;
    ctx.fillText('now', last.x + 11, last.y + 3.5);
    ctx.restore();
  }

  /* ========================================================================
     Interactive Session Replay (3-Lane Synced SVG + Playhead + Drill + RAM Rail)
     ======================================================================== */
  function getActiveReplayModel() {
    if (previewMode === 'replay' && app.samplePreviewActive) {
      if (!app.replayModel || !app.replayModel.isPreview) {
        app.replayModel = buildPreviewReplayModel();
        app.scrubTimeSec = app.replayModel.initialScrubTimeSec;
      }
      return app.replayModel;
    }
    if (!app.replayModel) {
      app.replayModel = buildReplayModel(null, {
        mode: getApiPassageMode(),
        langLabel: app.activePassageLang,
        passageText: getActiveText(),
        keyTimeline: [...app.sprintKeyTimeline],
        durationSec: app.sprintStartMs ? (performance.now() - app.sprintStartMs) / 1000 : 0,
        finalWpm: Math.round(app.wpm),
        finalAcc: +app.acc.toFixed(1),
        wpmSamples: [...app.sprintWpmSamples],
        typos: [...app.sprintTypos],
        cameraUsed: app.cameraOn,
      });
      app.scrubTimeSec = app.replayModel.initialScrubTimeSec;
    }
    return app.replayModel;
  }

  function renderReplayHeaderAndInsights(model) {
    if (!model) return;
    if (dom.replayEyebrow) {
      const numPart = model.sprintNumber ? `SPRINT #${model.sprintNumber} REPLAY` : 'SPRINT REPLAY';
      const langPart = (model.langLabel || model.modeLabel || 'PROSE').toUpperCase();
      const durPart = `${model.actualDurationSec.toFixed(1)}S`;
      const sourcePart = model.isPreview
        ? 'SAMPLE PREVIEW (OFFLINE)'
        : model.cameraUsed
          ? model.fps
            ? `LIVE LOCAL CAPTURE · ${model.fps} FPS`
            : 'LIVE LOCAL CAPTURE'
          : 'KEYBOARD-ONLY';
      dom.replayEyebrow.textContent = `${numPart} · ${langPart} · ${durPart} ${sourcePart}`;
    }

    if (dom.replayHeroWpm) {
      dom.replayHeroWpm.textContent = model.speedWithheld
        ? 'Speed: Withheld'
        : `${model.finalWpm} WPM`;
    }
    if (dom.replayHeroStats) {
      const holdsCount = Array.isArray(model.holdZones) ? model.holdZones.length : 0;
      const typosCount = Array.isArray(model.typos) ? model.typos.length : 0;
      const parts = [
        `<span>${model.finalAcc.toFixed(1)}% acc</span>`,
        `<span>${typosCount} ${typosCount === 1 ? 'typo' : 'typos'}</span>`,
      ];
      if (model.cameraUsed && model.peakPulseDeltaBpm !== null) {
        const baseNote =
          model.restingBaseBpm !== null ? ` (${Math.round(model.restingBaseBpm)} base)` : '';
        parts.push(
          `<span class="is-amber">Pulse Δ ${formatSignedBpm(model.peakPulseDeltaBpm)} bpm${baseNote}</span>`
        );
      }
      if (!model.cameraUsed) {
        parts.push('<span class="is-neutral">Breath: Unmeasured (camera off)</span>');
      } else if (holdsCount > 0) {
        const holdSummary = `${holdsCount} ${holdsCount === 1 ? 'hold' : 'holds'} (${model.holdZones[0].durationSec.toFixed(1)}s)`;
        parts.push(`<span class="is-amber">${holdSummary}</span>`);
      } else if (hasValidBreathMeasurement(model)) {
        parts.push('<span class="is-calm">0 breath-holds</span>');
      } else {
        parts.push('<span class="is-neutral">Breath: Unmeasured (no valid breath signal)</span>');
      }
      if (model.cameraUsed && model.timingSequence && model.timingSequence.primaryExhaleSec !== null) {
        parts.push(`<span class="is-calm">Exhale ${model.timingSequence.primaryExhaleSec.toFixed(1)}s</span>`);
      }
      dom.replayHeroStats.innerHTML = parts.join('<span class="stat-pipe" aria-hidden="true"></span>');
    }

    if (dom.replayHeadline) dom.replayHeadline.innerHTML = model.headlineHtml;
    if (dom.replaySubline) {
      // Single compact stat row in Replay header: keep secondary subline hidden unless surfacing
      // a non-duplicate fallback or camera lifecycle notice.
      let noticeText = '';
      if (model.isFallback) {
        noticeText = 'Typing-only fallback — server replay sync failed.';
      } else if (app.cameraState === 'error') {
        noticeText = 'Camera error — hardware teardown unconfirmed. Press Esc or Retry Stop.';
      } else if (app.cameraState === 'stopping') {
        noticeText = 'Stopping camera — waiting for confirmed hardware release.';
      } else if (app.cameraState === 'starting') {
        noticeText = 'Starting local camera — waiting for worker confirmation.';
      }
      dom.replaySubline.hidden = !noticeText;
      dom.replaySubline.textContent = noticeText;
    }
    if (dom.insightTiming) dom.insightTiming.innerHTML = model.insights.timingHtml;
    if (dom.insightExhale) {
      dom.insightExhale.innerHTML =
        app.cameraState === 'error'
          ? model.insights.exhaleHtml.replace(/Camera was off/gi, 'Camera teardown is unconfirmed')
          : app.cameraState === 'stopping'
            ? model.insights.exhaleHtml.replace(/Camera was off/gi, 'Camera release is still pending')
            : app.cameraState === 'starting'
              ? model.insights.exhaleHtml.replace(/Camera was off/gi, 'Camera startup is in progress')
              : app.cameraState === 'active'
                ? model.insights.exhaleHtml.replace(/Camera was off/gi, 'Camera capture was not linked')
                : model.insights.exhaleHtml;
    }
    if (dom.insightBlink) dom.insightBlink.innerHTML = model.insights.blinkHtml;
  }

  function formatSpanRangeLabel(spanRange) {
    if (!spanRange) return '';
    const linePrefix =
      spanRange.lineCount && spanRange.lineCount > 1 && spanRange.startLine && spanRange.endLine
        ? `Lines ${spanRange.startLine}–${spanRange.endLine} · `
        : '';
    return `${linePrefix}Exact chars ${spanRange.startChar}..${spanRange.endChar} (${spanRange.charLength} chars)`;
  }

  function renderDrillAndDeltaSection(model) {
    if (!model) return;
    let rough = extractRoughPhrase(model.passageText, model.typos, model.holdZones, model.keyTimeline);
    if (!rough && (model.isLinePracticeAttempt1 || model.isDrillRetry) && model.passageText) {
      const trimmedLine = model.passageText.trim();
      const preserved = model.preservedDrillSpan || model.drillSpan || null;
      rough = {
        text: trimmedLine,
        startChar: 0,
        endChar: trimmedLine.length,
        startLine: preserved && preserved.startLine ? preserved.startLine : 1,
        endLine: preserved && preserved.endLine ? preserved.endLine : 1,
        lineCount: preserved && preserved.lineCount ? preserved.lineCount : 1,
        charLength: trimmedLine.length,
        wordCount: trimmedLine.split(/\s+/).filter(Boolean).length,
        reason: 'same_line_retry',
        anchorSec: 0,
        isCode: model.mode === 'code',
      };
    }
    app.activeRoughPhrase = rough;

    if (dom.drillKicker && dom.drillPhraseQuote && dom.drillPhraseBtn) {
      const treatAsCode = Boolean(rough && (rough.isCode || model.mode === 'code'));
      const codeSpanNoun =
        rough && treatAsCode
          ? rough.lineCount > 1 && rough.startLine && rough.endLine
            ? `ROUGH CODE LINES ${rough.startLine}–${rough.endLine}`
            : 'ROUGH CODE LINE'
          : rough
            ? `${rough.wordCount}-WORD ROUGH WINDOW`
            : '';

      if (rough && model.isPreview) {
        dom.drillKicker.textContent = `FOCUSED COMPOSURE DRILL · ${codeSpanNoun}`;
        dom.drillPhraseQuote.textContent = rough.text;
        dom.drillPhraseBtn.hidden = false;
        dom.drillPhraseBtn.disabled = false;
        dom.drillPhraseBtn.className = 'btn-primary-studio';
        setBtnLabel(dom.drillPhraseBtn, dom.drillPhraseBtnLabel, 'Try this line now (Keyboard)');
        if (dom.replayNewSprintBtn) {
          dom.replayNewSprintBtn.className = 'btn-secondary-studio';
        }
      } else if (rough && model.isLinePracticeAttempt1) {
        dom.drillKicker.textContent =
          rough.lineCount > 1
            ? `SAME-SPAN BASELINE READY · LINES ${rough.startLine}–${rough.endLine}`
            : 'SAME-LINE BASELINE READY · ATTEMPT 1';
        dom.drillPhraseQuote.textContent = rough.text;
        dom.drillPhraseBtn.hidden = false;
        dom.drillPhraseBtn.disabled = false;
        dom.drillPhraseBtn.className = 'btn-primary-studio';
        setBtnLabel(dom.drillPhraseBtn, dom.drillPhraseBtnLabel, 'Retry This Line (Attempt 2)');
        if (dom.replayNewSprintBtn) {
          dom.replayNewSprintBtn.className = 'btn-secondary-studio';
        }
      } else if (rough) {
        dom.drillKicker.textContent = `FOCUSED COMPOSURE DRILL · ${codeSpanNoun}`;
        dom.drillPhraseQuote.textContent = rough.text;
        dom.drillPhraseBtn.hidden = false;
        dom.drillPhraseBtn.disabled = false;
        dom.drillPhraseBtn.className = 'btn-primary-studio';
        setBtnLabel(
          dom.drillPhraseBtn,
          dom.drillPhraseBtnLabel,
          model.attemptDelta && model.attemptDelta.comparable === false
            ? 'Retry Full Span (Attempt 2)'
            : model.isDrillRetry
              ? 'Retry This Line Again'
              : 'Drill Rough Phrase'
        );
        if (dom.replayNewSprintBtn) {
          dom.replayNewSprintBtn.className = 'btn-secondary-studio';
        }
      } else {
        const breathMeasured = hasValidBreathMeasurement(model);
        if (!model.cameraUsed) {
          dom.drillKicker.textContent = 'CLEAN KEYBOARD SPRINT';
          dom.drillPhraseQuote.textContent =
            'Zero typos recorded in this keyboard-only sprint (breath unmeasured). Start a fresh passage whenever ready.';
        } else if (breathMeasured) {
          dom.drillKicker.textContent = 'CLEAN COMPOSURE SPRINT';
          dom.drillPhraseQuote.textContent =
            'Zero typos and zero breath-hold clusters detected across the measured trace. Start a fresh passage whenever ready.';
        } else {
          dom.drillKicker.textContent = 'ZERO-TYPO SPRINT · BREATH UNMEASURED';
          dom.drillPhraseQuote.textContent =
            'Zero typos recorded; breath was unmeasured during this sprint (no continuous valid chest trace). Start a fresh passage whenever ready.';
        }
        dom.drillPhraseBtn.hidden = true;
        if (dom.replayNewSprintBtn) {
          dom.replayNewSprintBtn.className = 'btn-primary-studio';
        }
      }
    }

    const delta = model.attemptDelta || null;
    if (dom.attemptDeltaPanel && dom.attemptDeltaGrid) {
      if (delta && delta.comparable === false) {
        dom.attemptDeltaPanel.hidden = false;
        const multiLineTag =
          delta.spanRange && delta.spanRange.lineCount > 1
            ? `LINES ${delta.spanRange.startLine}–${delta.spanRange.endLine}`
            : 'INCOMPLETE SPAN';
        if (dom.attemptDeltaKicker) {
          dom.attemptDeltaKicker.textContent = `ATTEMPT 1 VS ATTEMPT 2 · ${multiLineTag}`;
        }
        if (dom.attemptDeltaScopeNote) {
          dom.attemptDeltaScopeNote.textContent = formatSpanRangeLabel(delta.spanRange);
        }
        const a1 = delta.attempt1 || { valid: false, completedChars: 0, expectedChars: 0 };
        const a2 = delta.attempt2 || { valid: false, completedChars: 0, expectedChars: 0 };
        const detailMsg = !a2.valid
          ? `Attempt 2 reached ${a2.completedChars} / ${a2.expectedChars} chars — finish the full span to compare time, WPM, and typos.`
          : `Attempt 1 reached ${a1.completedChars} / ${a1.expectedChars} chars — finish the full span to compare time, WPM, and typos.`;
        dom.attemptDeltaGrid.innerHTML = `
          <div class="delta-cell delta-cell-wide">
            <span class="delta-label">Same-Span Comparison</span>
            <div class="delta-values is-neutral">Incomplete span</div>
            <div class="delta-diff is-neutral">${escapeHtml(detailMsg)}</div>
          </div>
        `;
      } else if (delta) {
        dom.attemptDeltaPanel.hidden = false;
        if (dom.attemptDeltaKicker) {
          if (delta.sameSpan && delta.spanRange && delta.spanRange.lineCount > 1) {
            dom.attemptDeltaKicker.textContent = `ATTEMPT 1 VS ATTEMPT 2 · LINES ${delta.spanRange.startLine}–${delta.spanRange.endLine}`;
          } else {
            dom.attemptDeltaKicker.textContent = delta.sameSpan
              ? 'ATTEMPT 1 VS ATTEMPT 2 · SAME LINE'
              : 'ATTEMPT 1 VS ATTEMPT 2 DELTA';
          }
        }
        if (dom.attemptDeltaScopeNote) {
          dom.attemptDeltaScopeNote.textContent =
            delta.sameSpan && delta.spanRange ? formatSpanRangeLabel(delta.spanRange) : '';
        }

        const accSign = delta.accuracy.delta >= 0 ? '+' : '';
        const durCellHtml = delta.duration
          ? `<div class="delta-cell">
              <span class="delta-label">Line Time</span>
              <div class="delta-values">${Number(delta.duration.from).toFixed(1)}s → <strong>${Number(delta.duration.to).toFixed(1)}s</strong></div>
              <div class="delta-diff ${delta.duration.delta <= 0 ? 'is-good' : 'is-warn'}">${delta.duration.delta > 0 ? '+' : ''}${Number(delta.duration.delta).toFixed(1)}s</div>
            </div>`
          : '';
        const speedCellHtml =
          delta.speedWithheld || !delta.speed
            ? `<div class="delta-cell">
                <span class="delta-label">Speed &amp; Time</span>
                <div class="delta-values is-neutral">Withheld</div>
                <div class="delta-diff is-neutral">${escapeHtml(
                  delta.speedWithheldReason || 'Multi-char input detected — speed/time comparison withheld'
                )}</div>
              </div>`
            : `<div class="delta-cell">
                <span class="delta-label">Speed &amp; Acc</span>
                <div class="delta-values">${delta.speed.from} → <strong>${delta.speed.to}</strong> WPM</div>
                <div class="delta-diff ${delta.speed.delta >= 0 && delta.accuracy.delta >= 0 ? 'is-good' : 'is-warn'}">${delta.speed.delta >= 0 ? '+' : ''}${delta.speed.delta} WPM · ${accSign}${delta.accuracy.delta}% acc</div>
              </div>`;
        const typoDelta = delta.typos ? delta.typos.delta : 0;
        const typoCellHtml = delta.typos
          ? `<div class="delta-cell">
              <span class="delta-label">Line Typos</span>
              <div class="delta-values">${delta.typos.from} → <strong>${delta.typos.to}</strong></div>
              <div class="delta-diff ${typoDelta <= 0 ? 'is-good' : 'is-warn'}">${typoDelta === 0 ? 'Unchanged' : `${typoDelta > 0 ? '+' : ''}${typoDelta}`}</div>
            </div>`
          : '';

        const pulseCellHtml =
          delta.peakPulseDelta && delta.peakPulseDelta.measured
            ? `<div class="delta-cell">
                <span class="delta-label">Peak Pulse Δ</span>
                <div class="delta-values">${formatSignedBpm(delta.peakPulseDelta.from)} → <strong>${formatSignedBpm(delta.peakPulseDelta.to)}</strong></div>
                <div class="delta-diff ${delta.peakPulseDelta.delta <= 0 ? 'is-good' : 'is-warn'}">${formatSignedBpm(delta.peakPulseDelta.delta)} bpm</div>
              </div>`
            : '';

        const holdsMeasured = Boolean(delta.breathHolds && delta.breathHolds.measured);
        const holdsValHtml = holdsMeasured
          ? `<div class="delta-values">${delta.breathHolds.from} → <strong>${delta.breathHolds.to}</strong></div>
             <div class="delta-diff ${delta.breathHolds.to <= delta.breathHolds.from ? 'is-good' : 'is-warn'}">${
               delta.breathHolds.status === 'cleared'
                 ? 'Cleared'
                 : `${delta.breathHolds.delta >= 0 ? '+' : ''}${delta.breathHolds.delta}`
             }</div>`
          : `<div class="delta-values is-neutral">Unmeasured</div>
             <div class="delta-diff is-neutral">${escapeHtml(
               (delta.breathHolds && delta.breathHolds.reason) || 'No valid breath signal'
             )}</div>`;

        dom.attemptDeltaGrid.innerHTML = `
          ${durCellHtml}
          ${typoCellHtml}
          ${speedCellHtml}
          ${pulseCellHtml}
          <div class="delta-cell">
            <span class="delta-label">Breath Holds</span>
            ${holdsValHtml}
          </div>
        `;
      } else {
        dom.attemptDeltaPanel.hidden = true;
      }
    }

    if (dom.jumpOverlapBtn) {
      const hasOverlap = Boolean(
        model.cameraUsed &&
          model.timingSequence &&
          model.timingSequence.matchedHolds > 0 &&
          typeof model.timingSequence.primaryFirstTypoSec === 'number'
      );
      dom.jumpOverlapBtn.hidden = !hasOverlap;
      if (hasOverlap) {
        const tag = model.timingSequence.primaryClearanceTag
          ? ` · ${model.timingSequence.primaryClearanceTag}`
          : '';
        setBtnLabel(
          dom.jumpOverlapBtn,
          dom.jumpOverlapBtnLabel,
          `Jump to Overlap (${model.timingSequence.primaryFirstTypoSec.toFixed(1)}s${tag})`
        );
      }
    }

    renderProofPanel(model);
  }

  function jumpToPinnedSameLineRetry() {
    const pinned = app.latestSameLineRetry;
    if (!pinned || !pinned.model) return;
    stopReplayPlayback();
    const histIdx = app.ramHistory.findIndex((entry) => entry && entry.id === pinned.sprintId);
    const targetModel = histIdx >= 0 ? app.ramHistory[histIdx].model : pinned.model;
    app.activeHistoryIdx = histIdx;
    app.replayModel = targetModel;
    app.scrubTimeSec = targetModel.initialScrubTimeSec;
    renderReplayHeaderAndInsights(targetModel);
    renderDrillAndDeltaSection(targetModel);
    renderRamHistoryRail();
    drawReplayCanvas(false);
    showToast(`Viewing Same-Line Retry (${pinned.sourceLabel})`);
  }

  function renderProofPanel(model) {
    if (!dom.proofPanel) return;
    const hasStats = hasAnyWeaknessStats(app.weaknessProfile);
    const hasProg = hasAnyProgression(app.patternProgression);
    const showProof = Boolean(
      model &&
        !(previewMode && app.samplePreviewActive && !hasStats && !hasProg && !app.verificationResult) &&
        (model.attemptDelta ||
          app.latestSameLineRetry ||
          model.isLinePracticeAttempt1 ||
          model.isWeaknessDrill ||
          app.verificationResult ||
          hasStats ||
          hasProg ||
          app.ramHistory.length > 0)
    );
    dom.proofPanel.hidden = !showProof;
    if (!showProof) return;

    // Column 1: Same-Line Retry (total typos & category-specific misses strictly separated; pinned across Replay views)
    const ownDelta = model && model.attemptDelta ? model.attemptDelta : null;
    const pinned = app.latestSameLineRetry || null;
    const usePinnedFromOtherView = Boolean(
      !ownDelta &&
        pinned &&
        pinned.delta &&
        (!model ||
          !model.isLinePracticeAttempt1 ||
          (typeof model.sprintNumber === 'number' && model.sprintNumber < pinned.sprintId))
    );
    const activeDelta = ownDelta || (usePinnedFromOtherView ? pinned.delta : null);
    const activeSprintId = ownDelta
      ? (model && model.sprintNumber) || null
      : usePinnedFromOtherView
        ? pinned.sprintId
        : null;

    if (dom.proofSameLineVal && dom.proofSameLineMeta) {
      if (activeDelta && activeDelta.comparable === false) {
        const a2 = activeDelta.attempt2 || { completedChars: 0, expectedChars: 0 };
        dom.proofSameLineVal.textContent = `Incomplete (${a2.completedChars}/${a2.expectedChars} chars)`;
        if (dom.proofSameLineCat) {
          dom.proofSameLineCat.hidden = true;
          dom.proofSameLineCat.textContent = '';
        }
        dom.proofSameLineMeta.textContent = 'Finish 100% of the identical span to compare';
        if (dom.proofViewRetryBtn) {
          if (pinned && (!model || model.sprintNumber !== pinned.sprintId)) {
            dom.proofViewRetryBtn.hidden = false;
            dom.proofViewRetryBtn.textContent = `View Retry (#${pinned.sprintId})`;
          } else {
            dom.proofViewRetryBtn.hidden = true;
          }
        }
      } else if (activeDelta && activeDelta.typos) {
        const spanChars = activeDelta.spanRange ? activeDelta.spanRange.charLength : 0;
        dom.proofSameLineVal.textContent = `Total Typos: ${activeDelta.typos.from} → ${activeDelta.typos.to}${spanChars ? ` · ${spanChars} chars` : ''}`;
        const primaryCat = pickPrimarySameLineCategory(activeDelta.syntaxCategories);
        if (dom.proofSameLineCat) {
          if (primaryCat) {
            dom.proofSameLineCat.hidden = false;
            dom.proofSameLineCat.textContent = `${primaryCat.shortLabel}: ${primaryCat.from}/${primaryCat.opportunities} → ${primaryCat.to}/${primaryCat.opportunities}`;
          } else {
            dom.proofSameLineCat.hidden = true;
            dom.proofSameLineCat.textContent = '';
          }
        }
        const sourcePrefix = usePinnedFromOtherView
          ? `Pinned from Replay #${activeSprintId} · `
          : activeSprintId
            ? `Replay #${activeSprintId} · `
            : '';
        const withheldLabel =
          activeDelta.speedWithheldReason &&
          activeDelta.speedWithheldReason.toLowerCase().includes('multi-char')
            ? 'Speed withheld (multi-char input)'
            : 'Speed withheld (burst input)';
        dom.proofSameLineMeta.textContent = activeDelta.speedWithheld
          ? `${sourcePrefix}${withheldLabel}`
          : `${sourcePrefix}Identical span memory check`;
        if (dom.proofViewRetryBtn) {
          if (usePinnedFromOtherView && pinned) {
            dom.proofViewRetryBtn.hidden = false;
            dom.proofViewRetryBtn.textContent = `View Retry (#${pinned.sprintId})`;
          } else {
            dom.proofViewRetryBtn.hidden = true;
          }
        }
      } else if (model && model.isLinePracticeAttempt1) {
        const lineStats = analyzeRunSyntaxStats(model.passageText, model.keyTimeline, model.typos);
        const catMap = {};
        for (const k of SYNTAX_CATEGORY_KEYS) {
          catMap[k] = {
            opportunities: lineStats.categories[k].opportunities,
            from: lineStats.categories[k].typos,
            to: 0,
          };
        }
        const primaryCat = pickPrimarySameLineCategory(catMap);
        const spanLen = typeof model.passageText === 'string' ? model.passageText.length : 0;
        dom.proofSameLineVal.textContent = `Attempt 1 · Total Typos: ${model.typos.length}${spanLen ? ` · ${spanLen} chars` : ''}`;
        if (dom.proofSameLineCat) {
          if (primaryCat) {
            dom.proofSameLineCat.hidden = false;
            dom.proofSameLineCat.textContent = `${primaryCat.shortLabel}: ${primaryCat.from}/${primaryCat.opportunities}`;
          } else {
            dom.proofSameLineCat.hidden = true;
            dom.proofSameLineCat.textContent = '';
          }
        }
        dom.proofSameLineMeta.textContent = 'Run Attempt 2 on this exact span to verify';
        if (dom.proofViewRetryBtn) {
          if (pinned) {
            dom.proofViewRetryBtn.hidden = false;
            dom.proofViewRetryBtn.textContent = `View Retry (#${pinned.sprintId})`;
          } else {
            dom.proofViewRetryBtn.hidden = true;
          }
        }
      } else {
        dom.proofSameLineVal.textContent = 'Not run yet';
        if (dom.proofSameLineCat) {
          dom.proofSameLineCat.hidden = true;
          dom.proofSameLineCat.textContent = '';
        }
        dom.proofSameLineMeta.textContent = 'Click Drill Rough Phrase for an identical-span retry';
        if (dom.proofViewRetryBtn) dom.proofViewRetryBtn.hidden = true;
      }
    }

    // Column 2: Unseen Check Line (unique prompt-ID tracked; strictly separated from same-line memory)
    const ver = app.verificationResult;
    if (dom.proofCheckLineVal && dom.proofCheckLineMeta) {
      if (ver && ver.comparable === true) {
        const titleNote = ver.isReview ? ' (Review)' : '';
        dom.proofCheckLineVal.textContent = `This check line${titleNote}: ${ver.verification.typos}/${ver.verification.opportunities} (${ver.verification.errorRatePct.toFixed(1)}%) vs Baseline ${ver.baseline.typos}/${ver.baseline.opportunities} (${ver.baseline.errorRatePct.toFixed(1)}%)`;
        const catRuns = Array.isArray(app.patternProgression.checkRuns[ver.category])
          ? app.patternProgression.checkRuns[ver.category]
          : [];
        const progSummary = summarizeCheckProgression(catRuns);
        const caveats = [];
        if (ver.isReview) caveats.push('Review run (already seen)');
        if (ver.postWithheldRetry) caveats.push('Repeat after withheld — not first-sight');
        const caveatPrefix = caveats.length > 0 ? `${caveats.join(' · ')} · ` : '';

        if (progSummary.hasLegacyRunsWithoutPromptMeta) {
          dom.proofCheckLineMeta.textContent = `${caveatPrefix}${progSummary.totalRuns} check ${progSummary.totalRuns === 1 ? 'run' : 'runs'} logged (${ver.verification.errorRatePct.toFixed(1)}% latest) · imported history lacks prompt IDs`;
        } else if (caveats.length > 0) {
          dom.proofCheckLineMeta.textContent = `${caveatPrefix}${progSummary.independentImprovedCount} independent check ${progSummary.independentImprovedCount === 1 ? 'line' : 'lines'} improved vs baseline`;
        } else if (progSummary.independentImprovedCount >= 2) {
          dom.proofCheckLineMeta.textContent = `${progSummary.independentImprovedCount} independent check lines improved vs baseline`;
        } else if (progSummary.uniquePromptCount >= 2) {
          dom.proofCheckLineMeta.textContent = `${progSummary.uniquePromptCount} different lines run (${progSummary.independentImprovedCount} improved vs baseline)`;
        } else {
          dom.proofCheckLineMeta.textContent =
            'Single check line only — pass >=2 independent check lines before claiming durable transfer';
        }
        if (dom.proofRetryCheckBtn) dom.proofRetryCheckBtn.hidden = true;
      } else if (ver && ver.status === 'multi_char_withheld') {
        dom.proofCheckLineVal.textContent = 'Check withheld (multi-char input)';
        dom.proofCheckLineMeta.textContent = 'Type single keystrokes to verify — baseline & trend untouched';
        if (dom.proofRetryCheckBtn) dom.proofRetryCheckBtn.hidden = false;
      } else if (ver && ver.status === 'incomplete_span') {
        dom.proofCheckLineVal.textContent = `Incomplete (${ver.completedChars || 0}/${ver.expectedChars || 0} chars)`;
        dom.proofCheckLineMeta.textContent = 'Finish 100% of the separate check line to compare';
        if (dom.proofRetryCheckBtn) dom.proofRetryCheckBtn.hidden = false;
      } else {
        dom.proofCheckLineVal.textContent = 'Pending check line';
        dom.proofCheckLineMeta.textContent = 'Run 3 targeted drills + 1 Separate Check Line in Patterns';
        if (dom.proofRetryCheckBtn) dom.proofRetryCheckBtn.hidden = true;
      }
    }

    // Column 3: Multi-Session Return (cross-session progression count, unique prompt IDs & non-repeating cursor)
    if (dom.proofMultiSessionVal && dom.proofMultiSessionMeta) {
      const evalRes = getActiveWeaknessEval();
      const focusCat =
        (ver && ver.category) ||
        app.selectedPatternCategory ||
        evalRes.recommendedCategory ||
        'parentheses';
      const allRuns = Object.values(app.patternProgression.checkRuns || {}).flatMap((arr) =>
        Array.isArray(arr) ? arr : []
      );
      const totalRuns = allRuns.length;
      const focusRuns = Array.isArray(app.patternProgression.checkRuns[focusCat])
        ? app.patternProgression.checkRuns[focusCat]
        : [];
      const focusSummary = summarizeCheckProgression(focusRuns);
      const allSummary = summarizeCheckProgression(allRuns);
      const nextCursor = getNextCheckIndexFor(focusCat, app.patternLanguage, app.patternDepth);
      const langLabel = PATTERN_LANGUAGE_LABELS[app.patternLanguage] || 'TypeScript';
      const bankSize =
        (MULTI_LANG_DRILL_BANK[focusCat] &&
          MULTI_LANG_DRILL_BANK[focusCat][app.patternLanguage] &&
          MULTI_LANG_DRILL_BANK[focusCat][app.patternLanguage][app.patternDepth] &&
          MULTI_LANG_DRILL_BANK[focusCat][app.patternLanguage][app.patternDepth].unseen.length) ||
        4;
      const nextTag = nextCursor >= bankSize ? `${langLabel} · Review` : langLabel;

      if (allSummary.hasLegacyRunsWithoutPromptMeta) {
        const latestRun = focusRuns[focusRuns.length - 1] || allRuns[allRuns.length - 1] || null;
        const latestPct = latestRun
          ? computeRunErrorRatePct(getRunMissedCount(latestRun), latestRun.opportunities)
          : null;
        const rateSuffix = latestPct !== null ? ` (${latestPct.toFixed(1)}% latest)` : '';
        dom.proofMultiSessionVal.textContent = `${totalRuns} check ${totalRuns === 1 ? 'run' : 'runs'}${rateSuffix} · Next #${nextCursor + 1} (${nextTag})`;
        dom.proofMultiSessionMeta.textContent =
          'Imported history lacks prompt IDs — run count & rate only (distinct checks unverified)';
      } else {
        const countSummary = focusRuns.length > 0 ? focusSummary : allSummary;
        const shownRunCount = focusRuns.length > 0 ? focusRuns.length : totalRuns;
        const distinctSuffix =
          countSummary.uniquePromptCount > 0
            ? ` (${countSummary.uniquePromptCount} different ${countSummary.uniquePromptCount === 1 ? 'line' : 'lines'} · ${countSummary.independentImprovedCount} improved)`
            : '';
        dom.proofMultiSessionVal.textContent = `${shownRunCount} check ${shownRunCount === 1 ? 'run' : 'runs'}${distinctSuffix} · Next #${nextCursor + 1} (${nextTag})`;
        dom.proofMultiSessionMeta.textContent =
          app.importedPatternBaseline !== null
            ? 'Imported baseline active · Export integer-only Pattern JSON to carry cursor'
            : 'Integer counts & prompt IDs only · 0 floats, 0 code, 0 timestamps';
      }
    }
  }

  function renderRamHistoryRail() {
    if (!dom.ramHistoryRail || !dom.ramHistoryChips || !dom.ramHistoryCount) return;
    if ((previewMode && app.samplePreviewActive) || app.ramHistory.length === 0) {
      dom.ramHistoryRail.hidden = true;
      return;
    }
    dom.ramHistoryRail.hidden = false;
    dom.ramHistoryCount.textContent = `RAM HISTORY · ${app.ramHistory.length}/5`;
    const frag = document.createDocumentFragment();
    app.ramHistory.forEach((entry, idx) => {
      const m = entry.model;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `ram-chip${idx === app.activeHistoryIdx ? ' is-active' : ''}`;
      const hasHold = Array.isArray(m.holdZones) && m.holdZones.length > 0;
      const pulseStr = m.peakPulseDeltaBpm !== null ? ` · ${formatSignedBpm(m.peakPulseDeltaBpm)}` : '';
      const speedLabel = m.speedWithheld ? 'Speed: Withheld' : `${m.finalWpm} WPM`;
      btn.innerHTML = `<span class="ram-chip-dot${hasHold ? ' is-hold' : ''}" aria-hidden="true"></span>#${entry.id} · ${speedLabel}${pulseStr}`;
      btn.addEventListener('click', () => {
        stopReplayPlayback();
        app.activeHistoryIdx = idx;
        app.replayModel = m;
        app.scrubTimeSec = m.initialScrubTimeSec;
        renderReplayHeaderAndInsights(m);
        renderDrillAndDeltaSection(m);
        renderRamHistoryRail();
        drawReplayCanvas(false);
      });
      frag.appendChild(btn);
    });
    dom.ramHistoryChips.replaceChildren(frag);
  }

  function startRoughPhraseDrill() {
    if (!app.activeRoughPhrase) return;
    const currentModel = getActiveReplayModel();
    const rough = app.activeRoughPhrase;

    // Starting from Sample Preview: NEVER inherit sample numbers — start a clean keyboard Attempt 1!
    if (currentModel.isPreview) {
      exitSamplePreviewMode();
      app.drillBaselineAttempt = null;
      app.drillActive = true;
      app.drillText = rough.text;
      app.drillIsCode = Boolean(rough.isCode);
      app.drillAttemptNumber = 1;
      app.drillSpan = {
        text: rough.text,
        startChar: 0,
        endChar: rough.text.length,
        isCode: Boolean(rough.isCode),
      };
      resetFreshSprint({ keepDrill: true });
      showToast('Clean keyboard Attempt 1 ready — zero sample metrics inherited');
      return;
    }

    // If Attempt 2 ended incomplete, retry against the preserved valid Attempt 1 baseline
    if (currentModel.preservedDrillBaseline && currentModel.preservedDrillSpan) {
      app.drillBaselineAttempt = currentModel.preservedDrillBaseline;
      app.drillActive = true;
      app.drillText = currentModel.preservedDrillSpan.text || rough.text;
      app.drillIsCode = Boolean(currentModel.preservedDrillSpan.isCode);
      app.drillAttemptNumber = 2;
      app.drillSpan = { ...currentModel.preservedDrillSpan };
      resetFreshSprint({ keepDrill: true });
      showToast('Same-span Retry Attempt 2 ready — complete the full span to compare');
      return;
    }

    // If Attempt 1 was already a single-line practice or retry, verify 100% completion before setting baseline
    if (currentModel.isLinePracticeAttempt1 || currentModel.isDrillRetry) {
      const exactLine = currentModel.passageText || rough.text;
      const exactSpan = {
        text: exactLine,
        startChar: 0,
        endChar: exactLine.length,
        startLine: rough.startLine || 1,
        endLine: rough.endLine || 1,
        lineCount: rough.lineCount || 1,
        isCode: currentModel.mode === 'code',
      };
      if (sliceAttemptToSpan(currentModel, exactSpan).valid) {
        app.drillBaselineAttempt = currentModel;
        app.drillActive = true;
        app.drillText = exactLine;
        app.drillIsCode = currentModel.mode === 'code';
        app.drillAttemptNumber = 2;
        app.drillSpan = exactSpan;
        resetFreshSprint({ keepDrill: true });
        showToast('Same-line Retry Attempt 2 ready — complete the full span to compare');
      } else {
        app.drillBaselineAttempt = null;
        app.drillActive = true;
        app.drillText = exactLine;
        app.drillIsCode = currentModel.mode === 'code';
        app.drillAttemptNumber = 1;
        app.drillSpan = exactSpan;
        resetFreshSprint({ keepDrill: true });
        showToast('Attempt 1 was incomplete — finish the full span as Attempt 1 first');
      }
      return;
    }

    // Full-passage Attempt 1 -> verify exact [startChar, endChar) 100% completion before allowing Attempt 2 delta
    const sliced = sliceAttemptToSpan(currentModel, rough);
    if (sliced.valid) {
      app.drillBaselineAttempt = currentModel;
      app.drillActive = true;
      app.drillText = rough.text;
      app.drillIsCode = Boolean(rough.isCode);
      app.drillAttemptNumber = 2;
      app.drillSpan = {
        text: rough.text,
        startChar: rough.startChar,
        endChar: rough.endChar,
        startLine: rough.startLine || 1,
        endLine: rough.endLine || 1,
        lineCount: rough.lineCount || 1,
        isCode: Boolean(rough.isCode),
      };
      resetFreshSprint({ keepDrill: true });
      showToast('Same-span Retry Attempt 2 ready — comparing strictly against that exact span');
    } else {
      // Incomplete span in Attempt 1 -> run clean Attempt 1 -> Attempt 2 on this exact span
      app.drillBaselineAttempt = null;
      app.drillActive = true;
      app.drillText = rough.text;
      app.drillIsCode = Boolean(rough.isCode);
      app.drillAttemptNumber = 1;
      app.drillSpan = {
        text: rough.text,
        startChar: 0,
        endChar: rough.text.length,
        startLine: rough.startLine || 1,
        endLine: rough.endLine || 1,
        lineCount: rough.lineCount || 1,
        isCode: Boolean(rough.isCode),
      };
      resetFreshSprint({ keepDrill: true });
      showToast('Attempt 1 span incomplete — typing this exact span fresh as Attempt 1');
    }
  }

  /* ========================================================================
     Personal Syntax-Weakness UI, 3-Line Targeted Drill + Unseen Verification,
     & Strict Pattern-Only JSON Export / Import
     ======================================================================== */
  function getActiveWeaknessEval() {
    return evaluateSyntaxWeaknesses(app.weaknessProfile);
  }

  function getNextCheckIndexFor(category, language = app.patternLanguage, depth = app.patternDepth) {
    const slotKey = getDrillSlotKey(category, language, depth);
    const cursors = (app.patternProgression && app.patternProgression.nextCheckIndex) || {};
    if (Number.isSafeInteger(cursors[slotKey])) return cursors[slotKey];
    const langKey = `${category}:${language}`;
    if (Number.isSafeInteger(cursors[langKey])) return cursors[langKey];
    if (Number.isSafeInteger(cursors[category])) return cursors[category];
    return 0;
  }

  function syncPatternControlButtons() {
    const langBtns = [
      ['typescript', dom.patLangTsBtn],
      ['python', dom.patLangPyBtn],
      ['rust', dom.patLangRsBtn],
      ['sql', dom.patLangSqlBtn],
    ];
    for (const [lang, btn] of langBtns) {
      if (!btn) continue;
      const active = app.patternLanguage === lang;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    const depthBtns = [
      ['standard', dom.patDepthStdBtn],
      ['deep', dom.patDepthDeepBtn],
    ];
    for (const [dep, btn] of depthBtns) {
      if (!btn) continue;
      const active = app.patternDepth === dep;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  function renderPatternTrendSparkline(catKey, containerEl) {
    if (!containerEl) return;
    const runs =
      catKey && app.patternProgression && Array.isArray(app.patternProgression.checkRuns[catKey])
        ? app.patternProgression.checkRuns[catKey]
        : [];
    if (runs.length < 2) {
      containerEl.hidden = true;
      containerEl.innerHTML = '';
      return;
    }
    const meta = SYNTAX_CATEGORY_META[catKey] || { label: catKey };
    const computedRuns = runs.map((r) => {
      const missed = getRunMissedCount(r);
      const pct = computeRunErrorRatePct(missed, r.opportunities);
      return {
        missed,
        opportunities: r.opportunities,
        pct,
        isReview: r.isReview === 1,
        postWithheldRetry: r.postWithheldRetry === 1,
      };
    });
    const first = computedRuns[0];
    const last = computedRuns[computedRuns.length - 1];
    const improving = last.pct < first.pct;
    const worse = last.pct > first.pct;
    const strokeCol = improving ? 'var(--olive)' : worse ? 'var(--gold)' : 'var(--ash)';
    const w = 220;
    const h = 34;
    const padX = 8;
    const padY = 6;
    const maxRate = Math.max(25, ...computedRuns.map((r) => r.pct));
    const pts = computedRuns.map((r, i) => {
      const x = padX + (i / Math.max(1, computedRuns.length - 1)) * (w - padX * 2);
      const y = h - padY - (r.pct / maxRate) * (h - padY * 2);
      return { x, y, r };
    });
    const pathD = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(' ');
    const dots = pts
      .map((p) => {
        const tag = p.r.isReview ? ' · Review' : p.r.postWithheldRetry ? ' · Repeat' : '';
        return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.8" fill="${strokeCol}"><title>${p.r.missed}/${p.r.opportunities} (${p.r.pct.toFixed(1)}%${tag})</title></circle>`;
      })
      .join('');
    const displayStartIdx = Math.max(0, computedRuns.length - 5);
    const labelItems = computedRuns.slice(displayStartIdx).map((r, idx) => {
      const runNum = displayStartIdx + idx + 1;
      const tag = r.isReview ? ' (Review)' : r.postWithheldRetry ? ' (Repeat)' : '';
      return `#${runNum}${tag}: ${r.missed}/${r.opportunities} (${r.pct.toFixed(1)}%)`;
    });
    const labels = (displayStartIdx > 0 ? '… → ' : '') + labelItems.join(' → ');
    containerEl.hidden = false;
    containerEl.innerHTML = `
      <div class="trend-meta">
        <span class="trend-kicker">MULTI-SESSION CHECK TREND · ${escapeHtml(meta.label.toUpperCase())}</span>
        <span class="trend-summary">${escapeHtml(labels)}</span>
      </div>
      <svg class="trend-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Check line error rate trend across ${runs.length} runs">
        <line x1="${padX}" y1="${h - padY}" x2="${w - padX}" y2="${h - padY}" stroke="var(--hairline)" stroke-width="1" />
        <path d="${pathD}" fill="none" stroke="${strokeCol}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
        ${dots}
      </svg>
    `;
  }

  function renderCategoryGridHtml(evalRes) {
    const selectedCat = app.selectedPatternCategory;
    return evalRes.categories
      .map((cat) => {
        const isRec = evalRes.recommendedCategory === cat.key;
        const isSelected = selectedCat === cat.key;
        const isActiveFocus = isSelected || (!selectedCat && isRec);
        const ratePart =
          cat.opportunities > 0 ? ` · <strong>${cat.errorRatePct.toFixed(1)}%</strong>` : '';
        const note = isSelected
          ? isRec
            ? 'Selected (recommended)'
            : 'Selected focus'
          : isRec
            ? 'Recommended focus'
            : cat.eligible
              ? 'Eligible · click to focus'
              : `${cat.insufficientReason} · click to practice`;
        return `
          <button type="button" class="weakness-cat-cell${isActiveFocus ? ' is-recommended' : ''}${isSelected ? ' is-manual' : ''}" data-category="${cat.key}" data-select-category="${cat.key}" aria-pressed="${String(isActiveFocus)}">
            <div class="weakness-cat-top">
              <span class="weakness-cat-name">${escapeHtml(cat.label)}</span>
              <span class="weakness-cat-sym">${escapeHtml(cat.symbols)}</span>
            </div>
            <div class="weakness-cat-stats"><strong>${cat.typos}</strong> / ${cat.opportunities} typos${ratePart}</div>
            <span class="weakness-cat-note">${escapeHtml(note)}</span>
          </button>
        `;
      })
      .join('');
  }

  function renderVerificationVerdictHtml(ver) {
    if (!ver) return '';
    if (ver.comparable === false) {
      const retryBtnHtml =
        ver.status === 'multi_char_withheld' || ver.status === 'incomplete_span' || ver.status === 'repeated_line'
          ? '<div class="weakness-verdict-actions"><button type="button" class="btn-secondary-studio verdict-retry-btn" data-action="retry-check-line">Run Check Line Again</button></div>'
          : '';
      return `
        <div class="weakness-verdict-head">
          <span class="weakness-verdict-title"><span class="verdict-dot is-warn" aria-hidden="true"></span>Separate Check Line · ${escapeHtml(ver.label)}</span>
          <span class="weakness-verdict-badge">${escapeHtml(ver.outcomeLabel || 'Incomplete span')}</span>
        </div>
        <div class="weakness-verdict-detail">${escapeHtml(ver.summaryText)}</div>
        ${retryBtnHtml}
      `;
    }
    const badgeCls =
      ver.outcome === 'improved' ? 'is-improved' : ver.outcome === 'worse' ? 'is-worse' : '';
    const dotCls =
      ver.outcome === 'improved' ? 'is-good' : ver.outcome === 'worse' ? 'is-worse' : '';
    const sign = ver.deltaPct > 0 ? '+' : '';
    const titlePrefix = ver.isReview ? 'Separate Check Line (Review)' : 'Separate Check Line vs Baseline';
    const caveats = [];
    if (ver.isReview) caveats.push('Review run (already seen)');
    if (ver.postWithheldRetry) caveats.push('Repeat after withheld — not first-sight');
    const caveatHtml =
      caveats.length > 0 ? ` · <strong>${escapeHtml(caveats.join(' · '))}</strong>` : '';
    return `
      <div class="weakness-verdict-head">
        <span class="weakness-verdict-title"><span class="verdict-dot ${dotCls}" aria-hidden="true"></span>${escapeHtml(titlePrefix)} · ${escapeHtml(ver.label)}</span>
        <span class="weakness-verdict-badge ${badgeCls}">${escapeHtml(ver.outcomeLabel)} (${sign}${ver.deltaPct.toFixed(1)} pts)</span>
      </div>
      <div class="weakness-verdict-detail">
        This check line: <strong>${ver.verification.errorRatePct.toFixed(1)}% (${ver.verification.typos}/${ver.verification.opportunities})</strong> vs
        Baseline: ${ver.baseline.errorRatePct.toFixed(1)}% (${ver.baseline.typos}/${ver.baseline.opportunities})${caveatHtml}
      </div>
    `;
  }

  function syncPatternErrorBanners() {
    const hasErr = Boolean(app.patternErrorMsg);
    if (dom.patternErrorBanner) {
      dom.patternErrorBanner.hidden = !hasErr;
      if (dom.patternErrorBannerText) dom.patternErrorBannerText.textContent = app.patternErrorMsg;
    }
    if (dom.replayPatternError) {
      dom.replayPatternError.hidden = !hasErr;
      if (dom.replayPatternErrorText) dom.replayPatternErrorText.textContent = app.patternErrorMsg;
    }
  }

  function renderWeaknessUI() {
    syncPatternControlButtons();
    const evalRes = getActiveWeaknessEval();
    const hasStats = hasAnyWeaknessStats(app.weaknessProfile);
    const activeSession = app.weaknessDrillSession;
    const ver = app.verificationResult;
    const catHtml = renderCategoryGridHtml(evalRes);

    const manualCatKey =
      app.selectedPatternCategory && SYNTAX_CATEGORY_SET.has(app.selectedPatternCategory)
        ? app.selectedPatternCategory
        : null;
    const manualCatEntry = manualCatKey
      ? evalRes.categories.find((c) => c.key === manualCatKey) || null
      : null;
    const activeFocusEntry = manualCatEntry || evalRes.recommendedEntry;
    const langLabel = PATTERN_LANGUAGE_LABELS[app.patternLanguage] || 'TypeScript';
    const depthLabel = app.patternDepth === 'deep' ? 'Deep' : 'Standard';

    if (dom.dialogRecommendationReason) {
      if (manualCatEntry) {
        const recNote = evalRes.recommendedEntry
          ? ` (overriding recommended ${evalRes.recommendedEntry.label})`
          : ' (manual practice — baseline below comparison gate)';
        dom.dialogRecommendationReason.textContent = `Selected: ${manualCatEntry.label}${recNote}`;
      } else if (evalRes.recommendedEntry) {
        dom.dialogRecommendationReason.textContent =
          `Highest error rate (${evalRes.recommendedEntry.errorRatePct.toFixed(1)}%) with >=${MIN_RECOMMEND_OPPORTUNITIES} opportunities`;
      } else {
        dom.dialogRecommendationReason.textContent =
          `Recommendation gate: >=${MIN_RECOMMEND_OPPORTUNITIES} opportunities & >=${MIN_RECOMMEND_TYPOS} typos (or click any category to practice)`;
      }
    }
    if (dom.resetPatternFocusBtn) {
      dom.resetPatternFocusBtn.hidden = !Boolean(manualCatEntry);
    }

    const recSummaryHtml = activeSession
      ? activeSession.stepIndex >= 3
        ? `Drill complete (3/3) for <strong>${escapeHtml(activeSession.label)} (${escapeHtml(activeSession.symbols)})</strong> · ${escapeHtml(activeSession.languageLabel || langLabel)} — run the Separate Check Line to compare against baseline.`
        : `Active <strong>${escapeHtml(activeSession.label)} (${escapeHtml(activeSession.symbols)})</strong> drill (${escapeHtml(activeSession.languageLabel || langLabel)}) — Line ${activeSession.stepIndex}/3 complete. Continue to Line ${activeSession.stepIndex + 1}/3.`
      : manualCatEntry
        ? `Selected focus: <strong>${escapeHtml(manualCatEntry.label)} (${escapeHtml(manualCatEntry.symbols)})</strong> · ${escapeHtml(langLabel)} (${escapeHtml(depthLabel)}). ${
            manualCatEntry.eligible
              ? `Baseline ${manualCatEntry.typos}/${manualCatEntry.opportunities} (${manualCatEntry.errorRatePct.toFixed(1)}%). Ready for 3 targeted drill lines + 1 Separate Check Line.`
              : `Practice mode (${manualCatEntry.typos}/${manualCatEntry.opportunities} in baseline — comparison stays withheld until baseline has >=${MIN_RECOMMEND_OPPORTUNITIES} opps & >=${MIN_RECOMMEND_TYPOS} typos).`
          }`
        : evalRes.recommendedEntry
          ? `Top weakness: <strong>${escapeHtml(evalRes.recommendedEntry.label)} (${escapeHtml(evalRes.recommendedEntry.symbols)})</strong> at ${evalRes.recommendedEntry.typos}/${evalRes.recommendedEntry.opportunities} (${evalRes.recommendedEntry.errorRatePct.toFixed(1)}%) · ${escapeHtml(langLabel)} (${escapeHtml(depthLabel)}). Ready for 3 targeted drill lines + 1 Separate Check Line.`
          : escapeHtml(evalRes.withheldReason);

    const statusText = activeSession
      ? activeSession.stepIndex >= 3
        ? 'Step 4/4 · Separate Check Line'
        : `Step ${activeSession.stepIndex + 1}/4 · Drill`
      : ver && ver.comparable
        ? `Check Line: ${ver.outcomeLabel}`
        : ver && ver.status === 'multi_char_withheld'
          ? 'Check withheld'
          : activeFocusEntry
            ? `Focus: ${activeFocusEntry.label}`
            : 'Sample withheld';

    const statusToneClass =
      ver && ver.comparable
        ? ver.outcome === 'improved'
          ? 'is-good'
          : ver.outcome === 'worse'
            ? 'is-warn'
            : ''
        : ver && ver.status === 'multi_char_withheld'
          ? 'is-warn'
          : activeFocusEntry || activeSession
            ? 'is-ready'
            : '';

    const drillBtnLabel = activeSession
      ? activeSession.stepIndex >= 3
        ? 'Start Separate Check Line (4/4)'
        : `Continue Drill (${activeSession.stepIndex + 1}/3)`
      : activeFocusEntry
        ? manualCatEntry && !manualCatEntry.eligible
          ? `Practice ${manualCatEntry.label} (3 + Check Line)`
          : `Drill ${activeFocusEntry.label} (3 + Check Line)`
        : 'Need >=3 opps & >=2 typos';
    const canStartDrill = Boolean(activeSession || activeFocusEntry);

    // 1. Replay Weakness Card (hidden on pure untouched offline preview)
    const showReplayCard = Boolean(
      !(previewMode && app.samplePreviewActive && !hasStats && !app.importedPatternBaseline && !ver && !app.patternErrorMsg) &&
        (hasStats || app.importedPatternBaseline || activeSession || ver || app.ramHistory.length > 0 || app.patternErrorMsg)
    );
    if (dom.weaknessCard) {
      dom.weaknessCard.hidden = !showReplayCard;
    }
    if (dom.weaknessCategoryGrid) dom.weaknessCategoryGrid.innerHTML = catHtml;
    if (dom.weaknessRecommendation) dom.weaknessRecommendation.innerHTML = recSummaryHtml;
    if (dom.weaknessStatusPill) {
      dom.weaknessStatusPill.textContent = statusText;
      dom.weaknessStatusPill.className = `weakness-status-pill ${statusToneClass}`.trim();
    }
    if (dom.weaknessVerdictBox) {
      if (ver) {
        dom.weaknessVerdictBox.hidden = false;
        dom.weaknessVerdictBox.className = `weakness-verdict-box is-${ver.outcome || 'neutral'}`;
        dom.weaknessVerdictBox.innerHTML = renderVerificationVerdictHtml(ver);
      } else {
        dom.weaknessVerdictBox.hidden = true;
      }
    }
    if (dom.replayStartPatternDrillBtn) {
      dom.replayStartPatternDrillBtn.disabled = !canStartDrill;
      setBtnLabel(dom.replayStartPatternDrillBtn, dom.replayStartPatternDrillLabel, drillBtnLabel);
    }

    // 2. Pattern Dialog (always available even in empty Day-2 sessions)
    if (dom.dialogCategoryGrid) dom.dialogCategoryGrid.innerHTML = catHtml;
    if (dom.dialogRecommendationText) dom.dialogRecommendationText.innerHTML = recSummaryHtml;
    if (dom.dialogPatternStatusPill) {
      dom.dialogPatternStatusPill.textContent = statusText;
      dom.dialogPatternStatusPill.className = `weakness-status-pill ${statusToneClass}`.trim();
    }
    if (dom.dialogVerificationBox) {
      if (ver) {
        dom.dialogVerificationBox.hidden = false;
        dom.dialogVerificationBox.className = `weakness-verdict-box is-${ver.outcome || 'neutral'}`;
        dom.dialogVerificationBox.innerHTML = renderVerificationVerdictHtml(ver);
      } else {
        dom.dialogVerificationBox.hidden = true;
      }
    }

    const trendTargetCat =
      (ver && ver.category) ||
      (activeSession && activeSession.category) ||
      (activeFocusEntry && activeFocusEntry.key) ||
      SYNTAX_CATEGORY_KEYS.find(
        (k) => Array.isArray(app.patternProgression.checkRuns[k]) && app.patternProgression.checkRuns[k].length >= 2
      ) ||
      null;
    renderPatternTrendSparkline(trendTargetCat, dom.replayTrendSparkline);
    renderPatternTrendSparkline(trendTargetCat, dom.dialogTrendSparkline);

    if (dom.dialogDrillPreview) {
      const targetCat = activeSession
        ? activeSession.category
        : activeFocusEntry
          ? activeFocusEntry.key
          : null;
      if (targetCat) {
        const nextCheckIdx = getNextCheckIndexFor(targetCat, app.patternLanguage, app.patternDepth);
        const previewPack =
          activeSession && activeSession.pack
            ? activeSession.pack
            : generateSyntaxDrillPack(targetCat, {
                language: app.patternLanguage,
                depth: app.patternDepth,
                checkIndex: nextCheckIdx,
                excludeTexts: app.seenPassageTexts,
                seed: app.patternSeed,
              });
        if (previewPack) {
          const isNextReview = nextCheckIdx >= (previewPack.unseenBankSize || 4);
          const checkLineLabel = isNextReview
            ? `Review Check Line #${nextCheckIdx + 1} (already seen) · ${previewPack.languageLabel} (${previewPack.depth}) — revealed at Step 4`
            : `Separate Check Line #${nextCheckIdx + 1} · ${previewPack.languageLabel} (${previewPack.depth}) — revealed at Step 4`;
          dom.dialogDrillPreview.hidden = false;
          dom.dialogDrillPreview.innerHTML = [
            ...previewPack.drillLines.map((line) => `<li>${escapeHtml(line)}</li>`),
            `<li class="is-unseen-mask">${escapeHtml(checkLineLabel)}</li>`,
          ].join('');
        } else {
          dom.dialogDrillPreview.hidden = true;
        }
      } else {
        dom.dialogDrillPreview.hidden = true;
        dom.dialogDrillPreview.innerHTML = '';
      }
    }
    if (dom.startPatternDrillBtn) {
      dom.startPatternDrillBtn.disabled = !canStartDrill;
      setBtnLabel(dom.startPatternDrillBtn, dom.startPatternDrillLabel, drillBtnLabel);
    }

    const hasImportStatus = Boolean(app.patternImportStatus);
    if (dom.patternImportStatus) {
      dom.patternImportStatus.hidden = !hasImportStatus;
      dom.patternImportStatus.textContent = app.patternImportStatus || '';
    }
    if (dom.replayPatternImportStatus) {
      dom.replayPatternImportStatus.hidden = !hasImportStatus;
      dom.replayPatternImportStatus.textContent = app.patternImportStatus || '';
    }

    syncPatternErrorBanners();
    if (app.state === 'replay' && app.replayModel) {
      renderProofPanel(app.replayModel);
    }
    syncSessionControlButtons();
  }

  function launchWeaknessDrillStep(session) {
    if (!session || !session.pack) return;
    const isUnseen = session.stepIndex >= 3;
    const lineText = isUnseen
      ? session.pack.verificationLine
      : session.pack.drillLines[session.stepIndex];
    if (!lineText) return;

    if (previewMode) {
      exitSamplePreviewMode();
    }

    app.weaknessDrillSession = session;
    app.drillBaselineAttempt = null;
    app.drillActive = true;
    app.drillText = lineText;
    app.drillIsCode = true;
    app.drillAttemptNumber = session.stepIndex + 1;
    app.drillSpan = {
      text: lineText,
      startChar: 0,
      endChar: lineText.length,
      startLine: 1,
      endLine: 1,
      lineCount: 1,
      isCode: true,
    };

    if (dom.patternDialog && dom.patternDialog.open) {
      dom.patternDialog.close();
    }

    resetFreshSprint({ keepDrill: true, keepWeaknessDrill: true });
    showToast(
      isUnseen
        ? `Separate Check Line (${session.label} · ${session.languageLabel || 'TypeScript'}) ready — type single keystrokes to compare`
        : `${session.label} targeted drill line ${session.stepIndex + 1}/3 ready`
    );
  }

  function startOrContinueWeaknessDrill() {
    if (app.weaknessDrillSession) {
      launchWeaknessDrillStep(app.weaknessDrillSession);
      return;
    }
    const evalRes = getActiveWeaknessEval();
    const manualCatKey =
      app.selectedPatternCategory && SYNTAX_CATEGORY_SET.has(app.selectedPatternCategory)
        ? app.selectedPatternCategory
        : null;
    const targetEntry = manualCatKey
      ? evalRes.categories.find((c) => c.key === manualCatKey)
      : evalRes.recommendedEntry;
    if (!targetEntry) {
      showToast(evalRes.withheldReason);
      return;
    }
    const cat = targetEntry.key;
    const checkIndex = getNextCheckIndexFor(cat, app.patternLanguage, app.patternDepth);
    const pack = generateSyntaxDrillPack(cat, {
      language: app.patternLanguage,
      depth: app.patternDepth,
      checkIndex,
      excludeTexts: app.seenPassageTexts,
      seed: app.patternSeed,
    });
    if (!pack) return;
    app.patternSeed += 1;

    const baselineStats = {
      opportunities: targetEntry.opportunities,
      typos: targetEntry.typos,
    };

    app.verificationResult = null;
    const session = {
      category: cat,
      language: pack.language,
      languageLabel: pack.languageLabel,
      depth: pack.depth,
      label: pack.label,
      symbols: pack.symbols,
      baselineStats,
      baselineSource: app.importedPatternBaseline
        ? hasAnyWeaknessStats(app.sessionBaselineProfile)
          ? 'imported_and_session'
          : 'imported'
        : 'session',
      pack,
      stepIndex: 0,
    };
    launchWeaknessDrillStep(session);
  }

  function retryVerificationCheckLine() {
    if (app.weaknessDrillSession && app.weaknessDrillSession.pack) {
      launchWeaknessDrillStep({ ...app.weaknessDrillSession, stepIndex: 3 });
      return;
    }
    startOrContinueWeaknessDrill();
  }

  function exportPatternProfileJson(options = {}) {
    const countsOnly = Boolean(options && options.countsOnly === true);
    const payload = buildPatternExportPayload(
      app.weaknessProfile,
      countsOnly ? null : app.patternProgression,
      countsOnly ? { countsOnly: true } : { countsOnly: false, withheldPromptKeys: app.withheldPromptKeys }
    );
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = countsOnly
      ? 'keycadence-syntax-patterns-v1.json'
      : 'keycadence-syntax-patterns.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast(
      countsOnly
        ? 'Exported Schema v1 counts-only JSON (compatible with strict v1.1–v1.3 validators)'
        : 'Exported integer-only Pattern JSON (counts & prompt IDs only — 0 floats, code, or biometrics)'
    );
    return true;
  }

  function importPatternProfileFromText(rawText) {
    const res = validatePatternProfileJson(rawText);
    if (!res.ok) {
      app.patternErrorMsg = res.error;
      syncPatternErrorBanners();
      showToast(`Pattern import rejected: ${res.error}`);
      return false;
    }
    const hadActiveBaseline =
      hasAnyWeaknessStats(app.sessionBaselineProfile) || app.importedPatternBaseline !== null;
    app.patternErrorMsg = '';
    // Replace active baseline cleanly (clear same-session counts so re-importing an export never doubles counts)
    app.sessionBaselineProfile = createEmptyPatternProfile();
    app.importedPatternBaseline = clonePatternProfile(res.profile);
    app.patternProgression = cloneProgression(res.progression);
    app.withheldPromptKeys = normalizeWithheldPromptKeys(app.patternProgression.withheldPromptKeys);
    app.selectedPatternCategory = null;
    recomputeWeaknessProfile();
    app.weaknessDrillSession = null;
    app.verificationResult = null;

    const evalRes = getActiveWeaknessEval();
    if (evalRes.recommendedEntry) {
      app.patternImportStatus = hadActiveBaseline
        ? 'Replaced current baseline with imported pattern counts — ready for 3 targeted drill lines + Separate Check Line'
        : 'Imported baseline from pattern JSON — ready for 3 targeted drill lines + Separate Check Line';
    } else {
      const shortfall = formatPatternShortfall(evalRes);
      app.patternImportStatus = hadActiveBaseline
        ? `Replaced current baseline · ${shortfall}`
        : `Imported baseline · ${shortfall}`;
    }

    renderWeaknessUI();
    showToast(app.patternImportStatus);
    return true;
  }

  function openPatternDialog() {
    if (!dom.patternDialog) return;
    closeOtherDialogs(dom.patternDialog);
    renderWeaknessUI();
    if (!dom.patternDialog.open && typeof dom.patternDialog.showModal === 'function') {
      dom.patternDialog.showModal();
    }
  }

  /* ========================================================================
     3-Lane Borderless Synced SVG Timeline + Interactive Playhead & Phrase Sync
     ======================================================================== */
  function getReplayViewportMetrics() {
    const rect = dom.replayCanvasWrap ? dom.replayCanvasWrap.getBoundingClientRect() : null;
    const viewW = Math.max(320, Math.round((rect && rect.width) || 1120));
    const viewH = Math.max(220, Math.round((rect && rect.height) || 278));
    const compact = viewW < 620;
    const padL = compact ? 12 : 168;
    const padR = 16;
    const plotW = Math.max(120, viewW - padL - padR);
    return {
      viewW,
      viewH,
      compact,
      padL,
      padR,
      plotW,
      lane1Top: 14,
      lane1Bot: Math.round(viewH * 0.30),
      lane2Top: Math.round(viewH * 0.36),
      lane2Bot: Math.round(viewH * 0.64),
      lane3Top: Math.round(viewH * 0.70),
      lane3Bot: viewH - 34,
      axisY: viewH - 10,
    };
  }

  function computeReplayScales(model) {
    const m = getReplayViewportMetrics();
    const dur = Math.max(1, model.durationSec);

    let wpmMin = 40;
    let wpmMax = 100;
    if (model.wpmSamples.length > 0) {
      const vals = model.wpmSamples.map((s) => s.wpm);
      wpmMin = Math.max(0, Math.floor((Math.min(...vals) - 10) / 10) * 10);
      wpmMax = Math.max(wpmMin + 24, Math.ceil((Math.max(...vals) + 10) / 10) * 10);
    }

    let pulseMin = -1.5;
    let pulseMax = 12.0;
    const validPulse = model.pulseDeltaSamples
      .filter((s) => typeof s.deltaBpm === 'number' && Number.isFinite(s.deltaBpm))
      .map((s) => s.deltaBpm);
    if (validPulse.length > 0) {
      pulseMin = Math.min(-1.0, Math.floor(Math.min(...validPulse) - 1));
      pulseMax = Math.max(5.5, Math.ceil(Math.max(...validPulse) + 2));
    }

    const xOf = (t) => m.padL + (Math.max(0, Math.min(dur, t)) / dur) * m.plotW;
    const yWpm = (v) =>
      m.lane1Bot -
      ((Math.max(wpmMin, Math.min(wpmMax, v)) - wpmMin) / Math.max(1, wpmMax - wpmMin)) *
        (m.lane1Bot - m.lane1Top);
    const yBreath = (b) =>
      (m.lane2Top + m.lane2Bot) * 0.5 -
      Math.max(-1.1, Math.min(1.1, b)) * ((m.lane2Bot - m.lane2Top) * 0.42);
    const yPulse = (d) =>
      m.lane3Bot -
      ((Math.max(pulseMin, Math.min(pulseMax, d)) - pulseMin) / Math.max(1, pulseMax - pulseMin)) *
        (m.lane3Bot - m.lane3Top);

    return { ...m, dur, wpmMin, wpmMax, xOf, yWpm, yBreath, yPulse };
  }

  function buildSmoothSvgPath(points) {
    if (points.length < 2) return '';
    let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
    for (let i = 1; i < points.length - 1; i++) {
      const xc = (points[i].x + points[i + 1].x) * 0.5;
      const yc = (points[i].y + points[i + 1].y) * 0.5;
      d += ` Q ${points[i].x.toFixed(1)} ${points[i].y.toFixed(1)} ${xc.toFixed(1)} ${yc.toFixed(1)}`;
    }
    const last = points[points.length - 1];
    d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
    return d;
  }

  function clipSegmentToRange(seg, startT, endT) {
    const out = [];
    for (let i = 0; i < seg.length; i++) {
      const cur = seg[i];
      const prev = i > 0 ? seg[i - 1] : null;
      if (prev && prev.t < startT && cur.t > endT) {
        const span = Math.max(1e-6, cur.t - prev.t);
        const f1 = (startT - prev.t) / span;
        const f2 = (endT - prev.t) / span;
        out.push({ t: startT, x: prev.x + (cur.x - prev.x) * f1, y: prev.y + (cur.y - prev.y) * f1 });
        out.push({ t: endT, x: prev.x + (cur.x - prev.x) * f2, y: prev.y + (cur.y - prev.y) * f2 });
        continue;
      }
      if (prev && prev.t < startT && cur.t > startT && cur.t <= endT) {
        const f = (startT - prev.t) / Math.max(1e-6, cur.t - prev.t);
        out.push({ t: startT, x: prev.x + (cur.x - prev.x) * f, y: prev.y + (cur.y - prev.y) * f });
      }
      if (cur.t >= startT && cur.t <= endT) {
        out.push(cur);
      } else if (prev && prev.t >= startT && prev.t <= endT && cur.t > endT) {
        const f = (endT - prev.t) / Math.max(1e-6, cur.t - prev.t);
        out.push({ t: endT, x: prev.x + (cur.x - prev.x) * f, y: prev.y + (cur.y - prev.y) * f });
      }
    }
    return out;
  }

  function updateReplayPhraseHighlight(t, model) {
    if (!dom.replayPhrasePreview) return;
    const text = model && model.passageText ? model.passageText : '';
    if (!text) {
      dom.replayPhrasePreview.textContent = '';
      return;
    }

    // Check if a typo sits near current playhead; snap to its recorded cursor
    const nearTypo = Array.isArray(model.typos)
      ? model.typos.find((tp) => Math.abs(tp.t - t) <= 0.85)
      : null;

    // Resolve cursor at playhead timestamp from typo snap, keyTimeline, or proportional fallback
    let activeCursor = Math.round((t / Math.max(1, model.durationSec)) * Math.max(0, text.length - 1));
    if (nearTypo && typeof nearTypo.cursor === 'number' && Number.isFinite(nearTypo.cursor)) {
      activeCursor = nearTypo.cursor;
    } else if (Array.isArray(model.keyTimeline) && model.keyTimeline.length > 0) {
      let best = model.keyTimeline[0];
      for (const ev of model.keyTimeline) {
        if (ev.t <= t + 0.05) best = ev;
        else break;
      }
      activeCursor = best.cursor;
    }

    // Collapse whitespace while preserving exact raw-index -> collapsed-index mapping
    let flat = '';
    const rawToFlat = new Array(text.length);
    let inWs = true;
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) {
        if (!inWs) {
          flat += ' ';
          inWs = true;
        }
        rawToFlat[i] = Math.max(0, flat.length - 1);
      } else {
        inWs = false;
        rawToFlat[i] = flat.length;
        flat += text[i];
      }
    }
    flat = flat.trimEnd();
    if (!flat) {
      dom.replayPhrasePreview.textContent = '';
      return;
    }

    const clampedRaw = Math.max(0, Math.min(text.length - 1, activeCursor));
    const scaledIdx = Math.max(0, Math.min(flat.length - 1, rawToFlat[clampedRaw] ?? 0));
    let winStart = Math.max(0, scaledIdx - 22);
    if (winStart < flat.length && flat[winStart] === ' ') winStart += 1;
    let winEnd = Math.min(flat.length, winStart + 54);
    if (winStart > 0 && flat[winStart - 1] !== ' ' && flat[winStart] !== ' ') {
      const nextSp = flat.indexOf(' ', winStart);
      if (nextSp !== -1 && nextSp < scaledIdx) winStart = nextSp + 1;
    }
    if (winEnd < flat.length && flat[winEnd] !== ' ' && flat[winEnd - 1] !== ' ') {
      const prevSp = flat.lastIndexOf(' ', winEnd);
      if (prevSp > scaledIdx) winEnd = prevSp;
    }
    const snippet = flat.slice(winStart, winEnd);
    const relCursor = Math.max(0, Math.min(snippet.length - 1, scaledIdx - winStart));

    let hStart = relCursor;
    let hEnd = relCursor + 1;
    if (nearTypo && !/[A-Za-z0-9_]/.test(snippet[relCursor])) {
      // Exact punctuation/bracket typo highlight (e.g. '(' matching "the bracket typo")
      hStart = relCursor;
      hEnd = relCursor + 1;
    } else {
      while (hStart > 0 && snippet[hStart - 1] !== ' ') hStart -= 1;
      hEnd = relCursor;
      while (hEnd < snippet.length && snippet[hEnd] !== ' ') hEnd += 1;
      hEnd = Math.max(hStart + 1, hEnd);
    }

    const before = escapeHtml(snippet.slice(0, hStart));
    const activeToken = escapeHtml(snippet.slice(hStart, hEnd));
    const after = escapeHtml(snippet.slice(hEnd));
    const cls = nearTypo ? 'rp-typo' : 'rp-active';
    dom.replayPhrasePreview.innerHTML = `${before}<span class="${cls}">${activeToken}</span>${after}`;
  }

  function updateReplayTransportUI() {
    if (dom.replayPlayBtn) {
      dom.replayPlayBtn.setAttribute('aria-pressed', String(app.replayPlaying));
      dom.replayPlayBtn.setAttribute(
        'aria-label',
        app.replayPlaying ? 'Pause replay (Space)' : 'Play replay (Space)'
      );
    }
    if (dom.replayPlayLabel) {
      dom.replayPlayLabel.textContent = app.replayPlaying ? 'Pause' : 'Play';
    }
    if (dom.replayPlayIcon) {
      dom.replayPlayIcon.innerHTML = app.replayPlaying
        ? '<rect x="2.2" y="2" width="2.6" height="8" rx="0.6" /><rect x="7.2" y="2" width="2.6" height="8" rx="0.6" />'
        : '<path d="M2.5 1.8L10.2 6L2.5 10.2V1.8Z" />';
    }
    if (dom.replaySpeed1x) dom.replaySpeed1x.classList.toggle('is-active', app.replaySpeed === 1);
    if (dom.replaySpeed2x) dom.replaySpeed2x.classList.toggle('is-active', app.replaySpeed === 2);
  }

  function toggleReplayPlayback() {
    if (app.state !== 'replay') return;
    const model = getActiveReplayModel();
    if (!app.replayPlaying && app.scrubTimeSec >= model.durationSec - 0.1) {
      app.scrubTimeSec = 0;
    }
    app.replayPlaying = !app.replayPlaying;
    updateReplayTransportUI();
  }

  function updateReplayScrubberPosition(model) {
    const m = model || getActiveReplayModel();
    const scales = computeReplayScales(m);
    const clampedScrub = Math.max(0, Math.min(scales.dur, app.scrubTimeSec));
    app.scrubTimeSec = clampedScrub;

    if (dom.replayCanvasWrap) {
      dom.replayCanvasWrap.setAttribute('aria-valuemax', String(Math.round(scales.dur)));
      dom.replayCanvasWrap.setAttribute('aria-valuenow', clampedScrub.toFixed(1));
    }

    if (dom.replayScrubberLine) {
      const pxX = scales.xOf(clampedScrub);
      dom.replayScrubberLine.style.transform = `translateX(${pxX.toFixed(1)}px)`;
    }
    if (dom.replayScrubberDot) {
      dom.replayScrubberDot.hidden = false;
    }
    if (dom.replayClock) {
      dom.replayClock.textContent = `${formatClockSec(clampedScrub)} / ${formatClockSec(scales.dur)}`;
    }
    updateScrubReadout(clampedScrub, m);
    updateReplayPhraseHighlight(clampedScrub, m);
  }

  function drawReplayCanvas(animateReveal = false) {
    if (app.state !== 'replay') return;
    const model = getActiveReplayModel();
    const scales = computeReplayScales(model);
    const pal = getThemePalette(app.theme);
    const {
      viewW,
      viewH,
      compact,
      padL,
      padR,
      lane1Top,
      lane1Bot,
      lane2Top,
      lane2Bot,
      lane3Top,
      lane3Bot,
      axisY,
      dur,
      wpmMin,
      wpmMax,
      xOf,
      yWpm,
      yBreath,
      yPulse,
    } = scales;

    if (dom.replaySvg) {
      dom.replaySvg.setAttribute('viewBox', `0 0 ${viewW} ${viewH}`);
      const shouldAnimate = Boolean(animateReveal && !prefersReducedMotion() && !isStaticCapture);
      const parts = [];

      // Lane separator hairlines
      const div12 = Math.round((lane1Bot + lane2Top) * 0.5);
      const div23 = Math.round((lane2Bot + lane3Top) * 0.5);
      const baseAxisLine = lane3Bot + 8;
      parts.push(
        `<line x1="0" y1="${div12}" x2="${viewW}" y2="${div12}" stroke="${pal.hairline}" stroke-width="1" />`,
        `<line x1="0" y1="${div23}" x2="${viewW}" y2="${div23}" stroke="${pal.hairline}" stroke-width="1" />`,
        `<line x1="${padL}" y1="${baseAxisLine}" x2="${viewW - padR}" y2="${baseAxisLine}" stroke="${pal.hairline}" stroke-width="1" />`
      );

      // Left gutter lane labels on desktop
      if (!compact) {
        const typosLabel = `${model.typos.length} ${model.typos.length === 1 ? 'typo' : 'typos'}`;
        const breathMeasured = hasValidBreathMeasurement(model);
        const holdSub =
          model.holdZones.length > 0
            ? `Hold ${model.holdZones[0].start.toFixed(1)}s–${model.holdZones[0].end.toFixed(1)}s`
            : !model.cameraUsed
              ? 'Camera off'
              : breathMeasured
                ? 'Steady breath'
                : 'Breath unmeasured';
        const breathMetric =
          model.cameraUsed && breathMeasured
            ? typeof model.breathRateBpm === 'number' && Number.isFinite(model.breathRateBpm)
              ? `${model.breathRateBpm.toFixed(1)} br/m`
              : `${Math.round((model.breathCoverageRatio ?? 1) * 100)}% trace`
            : model.cameraUsed && (model.breathCoverageRatio || 0) > 0
              ? `${Math.round((model.breathCoverageRatio || 0) * 100)}% trace`
              : '--';
        const pulseMetric =
          model.cameraUsed && model.peakPulseDeltaBpm !== null
            ? `${formatSignedBpm(model.peakPulseDeltaBpm)} bpm`
            : '--';
        const blinkSub = model.cameraUsed
          ? `${model.blinks.length} ${model.blinks.length === 1 ? 'blink' : 'blinks'}`
          : 'Keyboard-only';

        const cadenceMetric = model.speedWithheld ? 'Speed: Withheld' : `${model.finalWpm} WPM`;

        parts.push(
          `<text class="replay-lane-kicker" x="0" y="${lane1Top + 14}">CADENCE</text>`,
          `<text class="replay-lane-metric" x="0" y="${lane1Top + 34}">${escapeHtml(cadenceMetric)}</text>`,
          `<text class="replay-lane-sub" x="0" y="${lane1Top + 50}">${escapeHtml(typosLabel)}</text>`,

          `<text class="replay-lane-kicker" x="0" y="${lane2Top + 14}">BREATH WAVE</text>`,
          `<text class="replay-lane-metric" x="0" y="${lane2Top + 34}">${escapeHtml(breathMetric)}</text>`,
          `<text class="replay-lane-sub ${model.holdZones.length > 0 ? 'replay-lane-sub-hold' : ''}" x="0" y="${lane2Top + 50}">${escapeHtml(holdSub)}</text>`,

          `<text class="replay-lane-kicker" x="0" y="${lane3Top + 14}">PULSE Δ &amp; BLINKS</text>`,
          `<text class="replay-lane-metric" x="0" y="${lane3Top + 34}">${escapeHtml(pulseMetric)}</text>`,
          `<text class="replay-lane-sub" x="0" y="${lane3Top + 50}">${escapeHtml(blinkSub)}</text>`
        );
      }

      // 1. Breath-hold vertical translucent bands across all lanes (clickable!)
      model.holdZones.forEach((zone) => {
        const zx1 = xOf(zone.start);
        const zx2 = Math.max(zx1 + 8, xOf(zone.end));
        const zw = zx2 - zx1;
        parts.push(
          `<rect class="replay-clickable" data-jump-time="${zone.start.toFixed(1)}" x="${zx1.toFixed(1)}" y="${lane1Top}" width="${zw.toFixed(1)}" height="${baseAxisLine - lane1Top}" fill="${pal.holdBand}" />`,
          `<rect x="${zx1.toFixed(1)}" y="${lane2Top}" width="${zw.toFixed(1)}" height="2" fill="${pal.holdCap}" />`,
          `<text class="replay-callout-label" x="${Math.min(viewW - padR - 64, zx1 + 6).toFixed(1)}" y="${lane2Top + 14}">Hold · ${zone.durationSec.toFixed(1)}s</text>`
        );
      });

      // 2. Lane 1: Cadence (WPM) curve + clickable crimson typo markers
      if (model.speedWithheld) {
        parts.push(
          `<text class="replay-empty-label" x="${padL + 6}" y="${((lane1Top + lane1Bot) * 0.5 + 4).toFixed(1)}">Speed: Withheld (multi-char input detected)</text>`
        );
      } else if (model.wpmSamples.length >= 2) {
        const wpmPts = model.wpmSamples.map((pt) => ({ x: xOf(pt.t), y: yWpm(pt.wpm) }));
        parts.push(
          `<path d="${buildSmoothSvgPath(wpmPts)}" fill="none" stroke="${pal.ink}" stroke-width="1.8" stroke-linecap="round" />`
        );
      } else if (model.wpmSamples.length === 1) {
        const pt = model.wpmSamples[0];
        parts.push(`<circle cx="${xOf(pt.t).toFixed(1)}" cy="${yWpm(pt.wpm).toFixed(1)}" r="3.5" fill="${pal.ink}" />`);
      } else {
        parts.push(
          `<text class="replay-empty-label" x="${padL + 6}" y="${((lane1Top + lane1Bot) * 0.5 + 4).toFixed(1)}">No WPM samples recorded</text>`
        );
      }

      model.typos.forEach((tp, idx) => {
        const tx = xOf(tp.t);
        const wpmAtT = model.speedWithheld ? null : model.evalWpm(tp.t);
        const wpmVal = model.speedWithheld
          ? (wpmMin + wpmMax) * 0.5
          : wpmAtT !== null
            ? wpmAtT
            : tp.wpm !== null
              ? tp.wpm
              : (wpmMin + wpmMax) * 0.5;
        const ty = yWpm(wpmVal);
        parts.push(
          `<circle class="replay-clickable" data-jump-time="${tp.t.toFixed(2)}" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="4.8" fill="${pal.error}" stroke="${pal.canvas}" stroke-width="1.5"><title>Jump to typo at ${tp.t.toFixed(1)}s</title></circle>`
        );
        if (idx === 0) {
          parts.push(
            `<text class="replay-typo-label" x="${Math.min(viewW - padR - 72, tx + 8).toFixed(1)}" y="${Math.min(lane1Bot - 2, ty + 14).toFixed(1)}">typo · ${tp.t.toFixed(1)}s</text>`
          );
        }
      });

      // 3. Lane 2: Breath Wave (preserves explicit breaks & >1.5s gaps) + Exhale Reset diamond
      const breathSegments = [];
      let curBreathSeg = [];
      for (const b of model.breathTrace) {
        if (!b || b.norm === null || typeof b.norm !== 'number' || !Number.isFinite(b.norm)) {
          if (curBreathSeg.length >= 2) breathSegments.push(curBreathSeg);
          curBreathSeg = [];
          continue;
        }
        if (curBreathSeg.length > 0 && !model.isPreview && b.t - curBreathSeg[curBreathSeg.length - 1].t > 1.5) {
          if (curBreathSeg.length >= 2) breathSegments.push(curBreathSeg);
          curBreathSeg = [{ t: b.t, x: xOf(b.t), y: yBreath(b.norm) }];
        } else {
          curBreathSeg.push({ t: b.t, x: xOf(b.t), y: yBreath(b.norm) });
        }
      }
      if (curBreathSeg.length >= 2) breathSegments.push(curBreathSeg);

      if (breathSegments.length > 0) {
        breathSegments.forEach((seg) => {
          parts.push(
            `<path d="${buildSmoothSvgPath(seg)}" fill="none" stroke="${pal.calm}" stroke-width="1.9" stroke-linecap="round" />`
          );
        });
        model.holdZones.forEach((zone) => {
          breathSegments.forEach((seg) => {
            const holdPts = clipSegmentToRange(seg, zone.start, zone.end);
            if (holdPts.length >= 2) {
              parts.push(
                `<path d="${buildSmoothSvgPath(holdPts)}" fill="none" stroke="${pal.hold}" stroke-width="2.2" stroke-linecap="round" />`
              );
            }
          });
        });
        model.exhaleResets.forEach((ex) => {
          const exX = xOf(ex.t);
          const bVal = model.evalBreath(ex.t);
          const exY = yBreath(bVal !== null ? bVal : -0.4);
          const exhaleLbl = compact
            ? `Exhale · ${ex.t.toFixed(1)}s`
            : `Exhale reset · ${ex.t.toFixed(1)}s`;
          const exhalePad = compact ? 96 : 138;
          parts.push(
            `<polygon class="replay-clickable" data-jump-time="${ex.t.toFixed(1)}" points="${exX.toFixed(1)},${(exY - 5).toFixed(1)} ${(exX + 5).toFixed(1)},${exY.toFixed(1)} ${exX.toFixed(1)},${(exY + 5).toFixed(1)} ${(exX - 5).toFixed(1)},${exY.toFixed(1)}" fill="${pal.calm}" />`,
            `<text class="replay-exhale-label" x="${Math.max(padL + 4, Math.min(viewW - padR - exhalePad, exX + 9)).toFixed(1)}" y="${(exY + 3).toFixed(1)}">${exhaleLbl}</text>`
          );
        });
      } else {
        const msg =
          app.cameraState === 'error'
            ? 'Camera error — retry Stop (Esc) or close the local server'
            : model.cameraUsed
              ? 'Breath unmeasured — no continuous valid chest trace captured'
              : 'Camera off — keyboard-only cadence replay';
        parts.push(
          `<text class="replay-empty-label" x="${padL + 6}" y="${((lane2Top + lane2Bot) * 0.5 + 4).toFixed(1)}">${escapeHtml(msg)}</text>`
        );
      }

      // 4. Lane 3: Pulse Δ curve + baseline blink ticks
      const pulseSegments = [];
      let curPulseSeg = [];
      for (const p of model.pulseDeltaSamples) {
        if (!p || p.deltaBpm === null || typeof p.deltaBpm !== 'number' || !Number.isFinite(p.deltaBpm)) {
          if (curPulseSeg.length >= 2) pulseSegments.push(curPulseSeg);
          curPulseSeg = [];
          continue;
        }
        if (curPulseSeg.length > 0 && !model.isPreview && p.t - curPulseSeg[curPulseSeg.length - 1].t > 6.0) {
          if (curPulseSeg.length >= 2) pulseSegments.push(curPulseSeg);
          curPulseSeg = [{ t: p.t, x: xOf(p.t), y: yPulse(p.deltaBpm) }];
        } else {
          curPulseSeg.push({ t: p.t, x: xOf(p.t), y: yPulse(p.deltaBpm) });
        }
      }
      if (curPulseSeg.length >= 2) pulseSegments.push(curPulseSeg);

      if (model.cameraUsed && pulseSegments.length > 0) {
        pulseSegments.forEach((seg) => {
          parts.push(
            `<path d="${buildSmoothSvgPath(seg)}" fill="none" stroke="${pal.hold}" stroke-width="1.65" stroke-linecap="round" opacity="0.88" />`
          );
        });
      } else if (!model.cameraUsed) {
        parts.push(
          `<text class="replay-empty-label" x="${padL + 6}" y="${((lane3Top + lane3Bot) * 0.5 + 3).toFixed(1)}">Enable Camera next sprint to inspect live pulse delta &amp; blink rhythm</text>`
        );
      }

      model.blinks.forEach((bt) => {
        const bx = xOf(bt);
        parts.push(
          `<line x1="${bx.toFixed(1)}" y1="${baseAxisLine - 5}" x2="${bx.toFixed(1)}" y2="${baseAxisLine + 4}" stroke="${pal.blink}" stroke-width="1.25" />`
        );
      });
      model.blinkGaps.forEach((gap) => {
        parts.push(
          `<line x1="${xOf(gap.start).toFixed(1)}" y1="${baseAxisLine}" x2="${xOf(gap.end).toFixed(1)}" y2="${baseAxisLine}" stroke="${pal.hold}" stroke-width="2" stroke-dasharray="3 3" />`
        );
      });

      // 5. Time axis ticks
      const step = compact ? (dur <= 30 ? 10 : 15) : dur <= 20 ? 5 : dur <= 70 ? 10 : 15;
      for (let s = 0; s <= Math.floor(dur); s += step) {
        const tx = xOf(s);
        const anchor = s === 0 ? 'start' : s === Math.floor(dur) ? 'end' : 'middle';
        parts.push(`<text class="replay-axis-text" x="${tx.toFixed(1)}" y="${axisY}" text-anchor="${anchor}">${s}s</text>`);
      }
      if (Math.floor(dur) % step >= step * 0.45) {
        parts.push(`<text class="replay-axis-text" x="${xOf(dur).toFixed(1)}" y="${axisY}" text-anchor="end">${Math.round(dur)}s</text>`);
      }

      dom.replaySvg.classList.remove('is-revealed');
      dom.replaySvg.innerHTML = parts.join('');
      app.replayRenderedModel = model;

      if (shouldAnimate) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (dom.replaySvg) dom.replaySvg.classList.add('is-revealed');
          });
        });
      } else {
        dom.replaySvg.classList.add('is-revealed');
      }
    }

    updateReplayScrubberPosition(model);
  }

  function updateScrubReadout(t, model) {
    const m = model || getActiveReplayModel();
    const wpmVal = m.evalWpm(t);
    const pulseVal = m.evalPulseDelta(t);
    const activeZone = m.findHoldZone(t);

    const wpmText = m.speedWithheld
      ? 'Speed: Withheld'
      : wpmVal !== null
        ? `${Math.round(wpmVal)} wpm`
        : '-- wpm';
    let pulseText;
    let pulseClass = '';
    if (pulseVal !== null) {
      pulseText = `${formatSignedBpm(pulseVal)} bpm`;
      pulseClass = pulseVal > 5.5 ? 'is-amber' : 'is-jade';
    } else {
      pulseText = !m.cameraUsed && app.cameraState === 'off' ? 'Camera off' : '-- bpm';
    }

    let breathLabel;
    let breathClass = '';
    const breathVal = m.evalBreath(t);
    const breathMeasured = hasValidBreathMeasurement(m);
    if (!m.cameraUsed) {
      breathLabel = 'Keyboard-only';
    } else if (activeZone) {
      breathLabel = `Hold ${(t - activeZone.start).toFixed(1)}s`;
      breathClass = 'is-amber';
    } else if (breathVal !== null && breathMeasured) {
      breathLabel = 'Smooth breath';
      breathClass = 'is-jade';
    } else if (!breathMeasured) {
      breathLabel = 'Breath unmeasured';
    } else if (m.breathTrace.some((p) => p && p.norm !== null)) {
      breathLabel = 'No breath sample';
    } else {
      breathLabel = 'Breath unmeasured';
    }

    if (dom.replayScrubReadout) {
      dom.replayScrubReadout.innerHTML = `
        <span class="scrub-time">${t.toFixed(1)}s</span>
        <span class="whisper-sep" aria-hidden="true">·</span>
        <span>${wpmText}</span>
        <span class="whisper-sep" aria-hidden="true">·</span>
        <span class="${pulseClass}">${pulseText}</span>
        <span class="whisper-sep" aria-hidden="true">·</span>
        <span class="${breathClass}">${breathLabel}</span>
      `;
    }
  }

  /* ========================================================================
     Local SSE Stream
     ======================================================================== */
  function connectSse() {
    if (previewMode || !app.ownerToken || typeof EventSource === 'undefined') return;
    if (app.eventSource) {
      try { app.eventSource.close(); } catch (_) {}
      app.eventSource = null;
    }
    app.sseConnected = false;
    let resolveReady = null;
    app.sseReadyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });
    const es = new EventSource(`/api/events?token=${encodeURIComponent(app.ownerToken)}`);
    app.eventSource = es;

    es.addEventListener('open', () => {
      app.sseConnected = true;
      if (resolveReady) {
        resolveReady(true);
        resolveReady = null;
      }
    });

    es.addEventListener('state', (ev) => {
      app.sseConnected = true;
      if (resolveReady) {
        resolveReady(true);
        resolveReady = null;
      }
      try {
        applyServerSnapshot(JSON.parse(ev.data));
      } catch (_) {}
    });

    es.addEventListener('framing', (ev) => {
      try {
        app.framing = JSON.parse(ev.data);
        updateTelemetryUI();
      } catch (_) {}
    });

    es.addEventListener('frame', (ev) => {
      try {
        const frame = JSON.parse(ev.data);
        if (frame && frame.dataUrl && app.cameraState === 'active') {
          app.hasLiveVideoFrame = true;
          if (dom.mirrorPipPlaceholder) dom.mirrorPipPlaceholder.hidden = true;
          if (dom.mirrorPipImg) {
            dom.mirrorPipImg.hidden = false;
            dom.mirrorPipImg.src = frame.dataUrl;
          }
          if (dom.preflightPlaceholder) dom.preflightPlaceholder.hidden = true;
          if (dom.preflightMirrorImg) {
            dom.preflightMirrorImg.hidden = false;
            dom.preflightMirrorImg.src = frame.dataUrl;
          }
        }
      } catch (_) {}
    });

    es.addEventListener('toast', (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        if (payload && payload.reason === 'live_exhale') {
          app.audio.playExhaleResolve();
        }
        if (payload && payload.message) showToast(payload.message);
      } catch (_) {}
    });

    es.addEventListener('error', (ev) => {
      if (ev && ev.data) {
        try {
          const payload = JSON.parse(ev.data);
          if (payload && payload.fatal) {
            app.cameraState = 'error';
            app.cameraError = {
              code: payload.code || 'SDK_ERROR',
              message: payload.message || 'Camera error',
            };
            updateTelemetryUI();
          }
          if (payload && payload.message) showToast(payload.message);
        } catch (_) {}
      }
    });
  }

  /* ========================================================================
     Client Staleness Expiry + 60fps Animation & Timed Countdown / Replay Loop
     ======================================================================== */
  function expireClientStaleSignals(nowPerf) {
    if (previewMode || !app.cameraOn) return;
    let changed = false;
    if (app.calibration.breathStable && app.lastBreathTraceUpdatePerfMs !== null && nowPerf - app.lastBreathTraceUpdatePerfMs > 3500) {
      app.calibration.breathStable = false;
      app.liveUpperTrace = [];
      app.breathHoldSec = 0;
      app.activeHoldStartSec = null;
      app.lastBreathTraceUpdatePerfMs = null;
      if (app.state === 'tension') app.state = 'calm';
      changed = true;
    }
    if (app.calibration.pulseStable && app.lastPulseUpdatePerfMs !== null && nowPerf - app.lastPulseUpdatePerfMs > 5500) {
      app.calibration.pulseStable = false;
      app.pulseDelta = null;
      app.baselineBpm = null;
      app.livePulseHistory = [];
      app.lastPulseUpdatePerfMs = null;
      changed = true;
    }
    if (app.calibration.blinkStable && app.lastBlinkUpdatePerfMs !== null && nowPerf - app.lastBlinkUpdatePerfMs > 6500) {
      app.calibration.blinkStable = false;
      app.blinkRate = null;
      app.liveBlinks = [];
      app.lastBlinkUpdatePerfMs = null;
      changed = true;
    }
    if (app.calibration.breathRateStable && app.lastBreathRateUpdatePerfMs !== null && nowPerf - app.lastBreathRateUpdatePerfMs > 8500) {
      app.calibration.breathRateStable = false;
      app.breathRate = null;
      app.lastBreathRateUpdatePerfMs = null;
      changed = true;
    }
    if (changed) {
      if (!app.calibration.pulseStable && !app.calibration.breathStable && app.state !== 'replay') {
        app.state = 'calibrating';
        app.calibration.isCalibrating = true;
      }
      updateTelemetryUI();
    }
  }

  let lastFrameMs = performance.now();
  function startAnimationLoopIfNeeded() {
    if (app.rafRunning || params.get('static') === '1') return;
    app.rafRunning = true;
    lastFrameMs = performance.now();
    requestAnimationFrame(animate);
  }

  function animate(now) {
    const dt = Math.min(0.05, (now - lastFrameMs) / 1000);
    lastFrameMs = now;

    if (!isStaticCapture || app.localInteractiveSession) {
      if (app.state === 'replay') {
        if (app.replayPlaying) {
          const model = getActiveReplayModel();
          app.scrubTimeSec += dt * app.replaySpeed;
          if (app.scrubTimeSec >= model.durationSec) {
            app.scrubTimeSec = model.durationSec;
            app.replayPlaying = false;
            updateReplayTransportUI();
          }
          updateReplayScrubberPosition(model);
        }
      } else {
        expireClientStaleSignals(now);
        const reduced = prefersReducedMotion();
        if (!reduced) {
          app.animPhase += dt * 1.42;
        }
        drawBreathHorizon();

        if (app.sprintStartMs && !app.sprintCompleting) {
          updateSprintClockMeta();
          updateProgress();
          const limitSec = getTimedLimitSec();
          if (limitSec && (now - app.sprintStartMs) / 1000 >= limitSec) {
            finishLiveSprint();
          }
        }

        // Smooth 60fps GPU ochre breath-hold aura pulse (strictly transform + opacity)
        if (dom.caretHalo && app.state === 'tension' && !reduced) {
          const wave = 0.5 + 0.5 * Math.sin(app.animPhase * 1.55);
          const scale = (1 + 0.22 * wave).toFixed(4);
          const opacity = (0.68 + 0.30 * wave).toFixed(3);
          dom.caretHalo.style.transform = `translate3d(${app.caretPos.x}px, ${app.caretPos.y}px, 0) scale(${scale})`;
          dom.caretHalo.style.opacity = opacity;
        } else if (dom.caretHalo && dom.caretHalo.style.opacity) {
          dom.caretHalo.style.opacity = '';
        }
      }

      requestAnimationFrame(animate);
    } else {
      app.rafRunning = false;
    }
  }

  /* ========================================================================
     Custom Paste & git diff Line Picker Dialog (RAM-only)
     ======================================================================== */
  function setCustomFormatMode(fmt) {
    app.customFormat = fmt === 'code' ? 'code' : 'prose';
    if (dom.customFmtProse) dom.customFmtProse.classList.toggle('is-active', app.customFormat === 'prose');
    if (dom.customFmtCode) dom.customFmtCode.classList.toggle('is-active', app.customFormat === 'code');
    updateCustomPasteCounter();
  }

  function renderCustomLinePicker() {
    if (!dom.customLinePicker || !dom.customLineList) return;
    const parsed = app.customParsed;
    const showPicker = Boolean(
      parsed &&
        parsed.lines.length > 0 &&
        (parsed.isGitDiff || (app.customFormat === 'code' && parsed.lines.length >= 2))
    );
    dom.customLinePicker.hidden = !showPicker;
    if (!showPicker) {
      dom.customLineList.innerHTML = '';
      return;
    }

    const selSet = new Set(app.customSelectedLineIndices);
    if (dom.customPickerSummary) {
      if (parsed.isGitDiff) {
        dom.customPickerSummary.textContent =
          `git diff parsed · ${parsed.addedCount} added (${parsed.strippedHeaderCount} headers, ${parsed.strippedDeletedCount} deleted stripped) · ${selSet.size} selected`;
      } else {
        dom.customPickerSummary.textContent =
          `${parsed.lines.length} code lines (tabs normalized) · ${selSet.size} selected`;
      }
    }
    if (dom.customSelectAllLinesBtn) {
      const allSelected = selSet.size === parsed.lines.length;
      dom.customSelectAllLinesBtn.textContent = allSelected ? 'Pick first 3' : 'Use all lines';
    }

    dom.customLineList.innerHTML = parsed.lines
      .map((line) => {
        const active = selSet.has(line.index);
        const tag = line.sourceType === 'added' ? '+' : ' ';
        return `
          <button type="button" class="custom-line-row${active ? ' is-selected' : ''}" data-line-index="${line.index}" aria-pressed="${String(active)}">
            <span class="custom-line-num">L${line.lineNumber}</span>
            <span class="custom-line-tag${line.sourceType === 'added' ? ' is-added' : ''}">${tag}</span>
            <span class="custom-line-code">${escapeHtml(line.text)}</span>
          </button>
        `;
      })
      .join('');
  }

  function openCustomPasteModal() {
    if (!dom.customPasteDialog) return;
    closeOtherDialogs(dom.customPasteDialog);
    if (dom.customTextInput) {
      dom.customTextInput.value = app.customText || '';
      updateCustomPasteCounter();
    }
    if (!dom.customPasteDialog.open && typeof dom.customPasteDialog.showModal === 'function') {
      dom.customPasteDialog.showModal();
      if (dom.customTextInput) dom.customTextInput.focus();
    }
  }

  function updateCustomPasteCounter() {
    if (!dom.customTextInput) return;
    const rawVal = dom.customTextInput.value || '';
    const parsed = parsePastedCodeOrDiff(rawVal);
    if (parsed.isGitDiff && app.customFormat !== 'code') {
      app.customFormat = 'code';
      if (dom.customFmtProse) dom.customFmtProse.classList.remove('is-active');
      if (dom.customFmtCode) dom.customFmtCode.classList.add('is-active');
    }
    app.customParsed = parsed;
    app.customSelectedLineIndices = [...parsed.defaultSelectedIndices];
    renderCustomLinePicker();

    let effectiveLen = rawVal.trim().length;
    if (app.customFormat === 'code' && parsed.lines.length > 0) {
      effectiveLen = buildSelectedCustomCodeText(parsed, app.customSelectedLineIndices).text.length;
    }
    if (dom.customCharCount) dom.customCharCount.textContent = `${effectiveLen} / 1200 chars`;
    if (dom.applyCustomBtn) dom.applyCustomBtn.disabled = effectiveLen < 8;
  }

  function loadCustomExample(langKey) {
    const sample = CUSTOM_CODE_EXAMPLES[langKey];
    if (!sample || !dom.customTextInput) return;
    app.customFormat = 'code';
    if (dom.customFmtProse) dom.customFmtProse.classList.remove('is-active');
    if (dom.customFmtCode) dom.customFmtCode.classList.add('is-active');
    dom.customTextInput.value = sample;
    updateCustomPasteCounter();
    showToast(`Loaded ${PATTERN_LANGUAGE_LABELS[langKey] || langKey} example in RAM`);
  }

  function applyCustomPaste() {
    if (!dom.customTextInput) return;
    let raw = dom.customTextInput.value.replace(/\r\n?/g, '\n').trim();
    if (raw.length < 8) return;
    const parsed = app.customParsed || parsePastedCodeOrDiff(dom.customTextInput.value);
    if (parsed.isGitDiff && app.customFormat !== 'code') {
      app.customFormat = 'code';
    }
    let finalText = raw;
    let lineMeta = [];
    if (app.customFormat === 'prose') {
      finalText = raw.replace(/\s+/g, ' ').slice(0, 1200);
    } else {
      const built = buildSelectedCustomCodeText(parsed, app.customSelectedLineIndices);
      finalText = built.text;
      lineMeta = built.lines.map((l) => ({
        lineNumber: l.lineNumber,
        leadingSpaces: l.leadingSpaces,
        origColMap: l.origColMap,
      }));
    }
    if (finalText.trim().length < 8) return;
    exitSamplePreviewMode();
    app.customText = finalText;
    app.customLineMeta = lineMeta;
    app.passageMode = 'custom';
    app.drillActive = false;
    app.weaknessDrillSession = null;
    syncModeTabUI();
    if (dom.customPasteDialog && dom.customPasteDialog.open) {
      dom.customPasteDialog.close();
    }
    resetFreshSprint();
    syncSessionControlButtons();
    showToast(
      parsed.isGitDiff
        ? `Loaded ${lineMeta.length} diff ${lineMeta.length === 1 ? 'line' : 'lines'} in RAM — 0 false indent typos`
        : 'Custom text loaded in RAM — start typing'
    );
  }

  /* ========================================================================
     Event Wiring & Clean Hardware Release
     ======================================================================== */
  window.addEventListener('keydown', handleTypingKey);

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (previewMode || !app.ownerToken) return;
      sendVisibilityHeartbeat(isWindowVisible());
    });
  }

  window.addEventListener('beforeunload', () => {
    if (previewMode) return;
    const mustStop = shouldSendCameraStop();
    invalidatePendingStartAttempt();
    if (app.heartbeatTimer) {
      clearInterval(app.heartbeatTimer);
      app.heartbeatTimer = null;
    }
    if (app.ownerToken && navigator.sendBeacon) {
      const payload = new Blob([JSON.stringify({ ownerToken: app.ownerToken })], {
        type: 'application/json',
      });
      if (mustStop) {
        navigator.sendBeacon('/api/camera/stop', payload);
      }
      navigator.sendBeacon('/api/session/release', payload);
    }
  });

  function focusTypingTarget(preferBridge = false) {
    const isNarrow = typeof window.innerWidth === 'number' && window.innerWidth <= 680;
    const isCoarse =
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    if ((preferBridge || isNarrow || isCoarse) && dom.mobileInputBridge && typeof dom.mobileInputBridge.focus === 'function') {
      dom.mobileInputBridge.focus({ preventScroll: true });
      return;
    }
    if (dom.typingRunway && typeof dom.typingRunway.focus === 'function') {
      dom.typingRunway.focus();
    }
  }

  dom.typingRunway.addEventListener('click', (e) => {
    focusTypingTarget(Boolean(e && e.pointerType === 'touch'));
  });
  dom.typingRunway.addEventListener('beforeinput', (e) => {
    if (dom.mobileInputBridge && e && e.target === dom.mobileInputBridge) return;
    handleMobileBeforeInput(e);
  });
  dom.typingRunway.addEventListener('paste', rejectAnswerPaste);
  dom.typingRunway.addEventListener('drop', rejectAnswerPaste);

  if (dom.mobileInputBridge) {
    dom.mobileInputBridge.addEventListener('beforeinput', (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      handleMobileBeforeInput(e);
    });
    dom.mobileInputBridge.addEventListener('input', handleMobileInput);
    dom.mobileInputBridge.addEventListener('paste', rejectAnswerPaste);
    dom.mobileInputBridge.addEventListener('drop', rejectAnswerPaste);
    dom.mobileInputBridge.addEventListener('focus', () => {
      if (dom.typingRunway && dom.typingRunway.classList) {
        dom.typingRunway.classList.add('is-bridge-focused');
      }
    });
    dom.mobileInputBridge.addEventListener('blur', () => {
      if (dom.typingRunway && dom.typingRunway.classList) {
        dom.typingRunway.classList.remove('is-bridge-focused');
      }
    });
  }

  window.addEventListener('paste', (e) => {
    if (app.state === 'replay' || isAnyModalOpen()) return;
    if (e && e.target && (e.target === dom.customTextInput || e.target.id === 'customTextInput')) return;
    rejectAnswerPaste(e);
  });

  if (dom.mobileControlsToggle) {
    dom.mobileControlsToggle.addEventListener('click', () => {
      setMobileControlsOpen(!app.mobileControlsOpen);
    });
  }

  if (dom.modeButtons && typeof dom.modeButtons.forEach === 'function') {
    dom.modeButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.passageMode;
        if (app.mobileControlsOpen) setMobileControlsOpen(false);
        if (nextMode === 'custom') {
          openCustomPasteModal();
          return;
        }
        exitSamplePreviewMode();
        app.passageMode = nextMode;
        app.drillActive = false;
        syncModeTabUI();
        resetFreshSprint();
      });
    });
  }

  if (dom.sprintModeButtons && typeof dom.sprintModeButtons.forEach === 'function') {
    dom.sprintModeButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        exitSamplePreviewMode();
        app.sprintMode = btn.dataset.sprintMode || 'passage';
        if (app.mobileControlsOpen) setMobileControlsOpen(false);
        syncModeTabUI();
        resetFreshSprint();
        const label =
          app.sprintMode === 'zen'
            ? 'Zen untimed mode — WPM hidden, gentle tracking relief active'
            : app.sprintMode === 'passage'
              ? 'Passage sprint mode'
              : `${app.sprintMode} timed sprint ready`;
        showToast(label);
      });
    });
  }

  if (dom.themePaperBtn) {
    dom.themePaperBtn.addEventListener('click', () => applyTheme('paper', true));
  }
  if (dom.themeObsidianBtn) {
    dom.themeObsidianBtn.addEventListener('click', () => applyTheme('obsidian', true));
  }

  if (dom.audioToggleBtn) {
    dom.audioToggleBtn.addEventListener('click', () => {
      app.audio.enabled = !app.audio.enabled;
      dom.audioToggleBtn.setAttribute('aria-pressed', String(app.audio.enabled));
      if (dom.audioLabel) dom.audioLabel.textContent = app.audio.enabled ? 'Sound' : 'Muted';
      if (dom.audioIconOn) dom.audioIconOn.hidden = !app.audio.enabled;
      if (dom.audioIconOff) dom.audioIconOff.hidden = app.audio.enabled;
      if (app.audio.enabled) app.audio.playKeyHit(6);
    });
  }

  if (dom.pipToggleBtn) {
    dom.pipToggleBtn.addEventListener('click', () => {
      app.pipVisible = !app.pipVisible;
      updatePreflightAndMirrorUI();
      syncServerMirrorVisibility(app.pipVisible);
    });
  }

  if (dom.pipCloseBtn) {
    dom.pipCloseBtn.addEventListener('click', () => {
      app.pipVisible = false;
      updatePreflightAndMirrorUI();
      syncServerMirrorVisibility(false);
    });
  }

  if (dom.skipCalibrationBtn) {
    dom.skipCalibrationBtn.addEventListener('click', () => {
      app.calibrationSkipped = true;
      updatePreflightAndMirrorUI();
      if (dom.typingRunway && typeof dom.typingRunway.focus === 'function') {
        dom.typingRunway.focus();
      }
      showToast('Typing immediately — calibration continues quietly in the background');
    });
  }

  if (dom.nextPassageBtn) {
    dom.nextPassageBtn.addEventListener('click', advanceToNextPassage);
  }

  if (dom.exitDrillBtn) {
    dom.exitDrillBtn.addEventListener('click', () => {
      app.drillActive = false;
      app.drillText = '';
      resetFreshSprint();
    });
  }

  if (dom.drillPhraseBtn) {
    dom.drillPhraseBtn.addEventListener('click', startRoughPhraseDrill);
  }

  if (dom.jumpOverlapBtn) {
    dom.jumpOverlapBtn.addEventListener('click', () => {
      if (app.state !== 'replay') return;
      const model = getActiveReplayModel();
      const t = model && model.timingSequence ? model.timingSequence.primaryFirstTypoSec : null;
      if (typeof t === 'number' && Number.isFinite(t)) {
        stopReplayPlayback();
        app.scrubTimeSec = Math.max(0, t);
        updateReplayScrubberPosition(model);
        if (dom.replayCanvasWrap && typeof dom.replayCanvasWrap.focus === 'function') {
          dom.replayCanvasWrap.focus();
        }
        const tag = model.timingSequence.primaryClearanceTag || 'Hold active';
        showToast(`Jumped to breath-hold overlap at ${t.toFixed(1)}s (${tag})`);
      }
    });
  }

  if (dom.proofViewRetryBtn) {
    dom.proofViewRetryBtn.addEventListener('click', jumpToPinnedSameLineRetry);
  }

  if (dom.proofRetryCheckBtn) {
    dom.proofRetryCheckBtn.addEventListener('click', retryVerificationCheckLine);
  }

  const wireVerdictRetryDelegation = (boxEl) => {
    if (!boxEl) return;
    boxEl.addEventListener('click', (e) => {
      const btn =
        e && e.target && typeof e.target.closest === 'function'
          ? e.target.closest('[data-action="retry-check-line"]')
          : e && e.target && typeof e.target.getAttribute === 'function' && e.target.getAttribute('data-action') === 'retry-check-line'
            ? e.target
            : null;
      if (btn) retryVerificationCheckLine();
    });
  };
  wireVerdictRetryDelegation(dom.weaknessVerdictBox);
  wireVerdictRetryDelegation(dom.dialogVerificationBox);

  const wireCategorySelectDelegation = (gridEl) => {
    if (!gridEl) return;
    gridEl.addEventListener('click', (e) => {
      const cell =
        e && e.target && typeof e.target.closest === 'function'
          ? e.target.closest('[data-select-category]')
          : e && e.target && typeof e.target.getAttribute === 'function' && e.target.getAttribute('data-select-category')
            ? e.target
            : null;
      if (!cell) return;
      const catKey =
        (cell.dataset && cell.dataset.selectCategory) ||
        (typeof cell.getAttribute === 'function' ? cell.getAttribute('data-select-category') : null);
      if (catKey && SYNTAX_CATEGORY_SET.has(catKey)) {
        app.selectedPatternCategory = catKey;
        app.weaknessDrillSession = null;
        renderWeaknessUI();
      }
    });
  };
  wireCategorySelectDelegation(dom.dialogCategoryGrid);
  wireCategorySelectDelegation(dom.weaknessCategoryGrid);

  for (const [lang, btn] of [
    ['typescript', dom.patLangTsBtn],
    ['python', dom.patLangPyBtn],
    ['rust', dom.patLangRsBtn],
    ['sql', dom.patLangSqlBtn],
  ]) {
    if (btn) {
      btn.addEventListener('click', () => {
        app.patternLanguage = lang;
        app.weaknessDrillSession = null;
        renderWeaknessUI();
      });
    }
  }
  for (const [dep, btn] of [
    ['standard', dom.patDepthStdBtn],
    ['deep', dom.patDepthDeepBtn],
  ]) {
    if (btn) {
      btn.addEventListener('click', () => {
        app.patternDepth = dep;
        app.weaknessDrillSession = null;
        renderWeaknessUI();
      });
    }
  }
  if (dom.resetPatternFocusBtn) {
    dom.resetPatternFocusBtn.addEventListener('click', () => {
      app.selectedPatternCategory = null;
      app.weaknessDrillSession = null;
      renderWeaknessUI();
    });
  }

  for (const [sec, btn] of [
    [4, dom.breathThresh4Btn],
    [6, dom.breathThresh6Btn],
    [8, dom.breathThresh8Btn],
  ]) {
    if (btn) {
      btn.addEventListener('click', () => {
        setBreathHoldThreshold(sec);
      });
    }
  }

  if (dom.topNewSprintBtn) {
    dom.topNewSprintBtn.addEventListener('click', () => {
      advanceToNextPassage();
    });
  }

  if (dom.replayPlayBtn) {
    dom.replayPlayBtn.addEventListener('click', toggleReplayPlayback);
  }
  if (dom.replaySpeed1x) {
    dom.replaySpeed1x.addEventListener('click', () => {
      app.replaySpeed = 1;
      updateReplayTransportUI();
    });
  }
  if (dom.replaySpeed2x) {
    dom.replaySpeed2x.addEventListener('click', () => {
      app.replaySpeed = 2;
      updateReplayTransportUI();
    });
  }

  // Custom Paste & git diff Line Picker handlers
  if (dom.customTextInput) {
    dom.customTextInput.addEventListener('input', updateCustomPasteCounter);
  }
  if (dom.customFmtProse && dom.customFmtCode) {
    dom.customFmtProse.addEventListener('click', () => setCustomFormatMode('prose'));
    dom.customFmtCode.addEventListener('click', () => setCustomFormatMode('code'));
  }
  for (const [langKey, btn] of [
    ['typescript', dom.customExTsBtn],
    ['python', dom.customExPyBtn],
    ['rust', dom.customExRsBtn],
    ['sql', dom.customExSqlBtn],
  ]) {
    if (btn) btn.addEventListener('click', () => loadCustomExample(langKey));
  }
  if (dom.customSelectAllLinesBtn) {
    dom.customSelectAllLinesBtn.addEventListener('click', () => {
      if (!app.customParsed || !app.customParsed.lines.length) return;
      const allCount = app.customParsed.lines.length;
      if (app.customSelectedLineIndices.length === allCount) {
        app.customSelectedLineIndices = app.customParsed.lines.slice(0, Math.min(3, allCount)).map((l) => l.index);
      } else {
        app.customSelectedLineIndices = app.customParsed.lines.map((l) => l.index);
      }
      renderCustomLinePicker();
      const built = buildSelectedCustomCodeText(app.customParsed, app.customSelectedLineIndices);
      if (dom.customCharCount) dom.customCharCount.textContent = `${built.text.length} / 1200 chars`;
      if (dom.applyCustomBtn) dom.applyCustomBtn.disabled = built.text.trim().length < 8;
    });
  }
  if (dom.customLineList) {
    dom.customLineList.addEventListener('click', (e) => {
      const row =
        e && e.target && typeof e.target.closest === 'function'
          ? e.target.closest('[data-line-index]')
          : e && e.target && typeof e.target.getAttribute === 'function' && e.target.getAttribute('data-line-index') !== null
            ? e.target
            : null;
      if (!row || !app.customParsed) return;
      const rawIdx = (row.dataset && row.dataset.lineIndex) || row.getAttribute('data-line-index');
      const idx = parseInt(rawIdx, 10);
      if (!Number.isInteger(idx)) return;
      const sel = new Set(app.customSelectedLineIndices);
      if (sel.has(idx)) {
        if (sel.size > 1) sel.delete(idx);
      } else {
        if (sel.size >= 3 && app.customParsed.isGitDiff) {
          const oldest = app.customSelectedLineIndices[0];
          sel.delete(oldest);
        }
        sel.add(idx);
      }
      app.customSelectedLineIndices = [...sel].sort((a, b) => a - b);
      renderCustomLinePicker();
      const built = buildSelectedCustomCodeText(app.customParsed, app.customSelectedLineIndices);
      if (dom.customCharCount) dom.customCharCount.textContent = `${built.text.length} / 1200 chars`;
      if (dom.applyCustomBtn) dom.applyCustomBtn.disabled = built.text.trim().length < 8;
    });
  }
  if (dom.applyCustomBtn) dom.applyCustomBtn.addEventListener('click', applyCustomPaste);
  if (dom.closeCustomBtn) dom.closeCustomBtn.addEventListener('click', () => dom.customPasteDialog.close());
  if (dom.cancelCustomBtn) dom.cancelCustomBtn.addEventListener('click', () => dom.customPasteDialog.close());
  if (dom.customPasteDialog) {
    dom.customPasteDialog.addEventListener('cancel', () => {
      stopCameraOnEscapeFirst();
    });
  }

  // Feature-detected light-dismiss fallback for browsers without native dialog[closedby]
  if (typeof HTMLDialogElement !== 'undefined' && !('closedBy' in HTMLDialogElement.prototype)) {
    const wireLightDismiss = (dlg) => {
      if (!dlg) return;
      const isOutside = (e) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      dlg.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e);
      });
      dlg.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e)) dlg.close();
      });
    };
    wireLightDismiss(dom.customPasteDialog);
    wireLightDismiss(dom.patternDialog);
  }

  function openConsentModal() {
    closeOtherDialogs(dom.consentDialog);
    dom.consentCheck.checked = false;
    syncBreathThresholdUI();
    updateModalControls();
    if (!dom.consentDialog.open) {
      dom.consentDialog.showModal();
      if (!dom.consentCheck.disabled) {
        dom.consentCheck.focus({ preventScroll: true });
      }
    }
  }

  dom.consentDialog.addEventListener('cancel', () => {
    stopCameraOnEscapeFirst();
  });

  dom.consentCheck.addEventListener('change', () => {
    updateModalControls();
  });

  dom.camToggleBtn.addEventListener('click', () => {
    if (previewMode) {
      showToast('Sample preview (offline) — camera controls are disabled');
      return;
    }
    if (shouldSendCameraStop()) {
      requestCameraStop();
    } else if (app.cameraState === 'off') {
      openConsentModal();
    }
  });

  if (dom.openPatternsBtn) dom.openPatternsBtn.addEventListener('click', openPatternDialog);
  if (dom.footerPatternsBtn) dom.footerPatternsBtn.addEventListener('click', openPatternDialog);
  if (dom.closePatternBtn) {
    dom.closePatternBtn.addEventListener('click', () => {
      if (dom.patternDialog && dom.patternDialog.open) dom.patternDialog.close();
    });
  }
  if (dom.patternDialog) {
    dom.patternDialog.addEventListener('cancel', () => {
      stopCameraOnEscapeFirst();
    });
  }
  if (dom.startPatternDrillBtn) {
    dom.startPatternDrillBtn.addEventListener('click', startOrContinueWeaknessDrill);
  }
  if (dom.replayStartPatternDrillBtn) {
    dom.replayStartPatternDrillBtn.addEventListener('click', startOrContinueWeaknessDrill);
  }
  if (dom.exportPatternJsonBtn) {
    dom.exportPatternJsonBtn.addEventListener('click', () => exportPatternProfileJson());
  }
  if (dom.exportPatternV1Btn) {
    dom.exportPatternV1Btn.addEventListener('click', () => exportPatternProfileJson({ countsOnly: true }));
  }
  if (dom.replayExportPatternBtn) {
    dom.replayExportPatternBtn.addEventListener('click', () => exportPatternProfileJson());
  }
  if (dom.replayExportPatternV1Btn) {
    dom.replayExportPatternV1Btn.addEventListener('click', () => exportPatternProfileJson({ countsOnly: true }));
  }
  const triggerPatternFileImport = () => {
    if (dom.patternFileInput) {
      dom.patternFileInput.value = '';
      if (typeof dom.patternFileInput.click === 'function') dom.patternFileInput.click();
    }
  };
  if (dom.importPatternJsonBtn) {
    dom.importPatternJsonBtn.addEventListener('click', triggerPatternFileImport);
  }
  if (dom.replayImportPatternBtn) {
    dom.replayImportPatternBtn.addEventListener('click', triggerPatternFileImport);
  }
  if (dom.patternFileInput) {
    dom.patternFileInput.addEventListener('change', async () => {
      const files = dom.patternFileInput.files;
      const file = files && files[0];
      if (!file) return;
      const importEpoch = app.clearEpoch;
      try {
        const text =
          typeof file.text === 'function'
            ? await file.text()
            : typeof file.content === 'string'
              ? file.content
              : '';
        if (importEpoch !== app.clearEpoch) {
          dom.patternFileInput.value = '';
          return;
        }
        importPatternProfileFromText(text);
      } catch (_) {
        if (importEpoch !== app.clearEpoch) {
          dom.patternFileInput.value = '';
          return;
        }
        app.patternErrorMsg = 'Could not read pattern JSON file.';
        syncPatternErrorBanners();
        showToast(app.patternErrorMsg);
      }
      dom.patternFileInput.value = '';
    });
  }

  dom.openConsentBtn.addEventListener('click', openConsentModal);
  dom.closeConsentBtn.addEventListener('click', () => dom.consentDialog.close());

  if (dom.modalStopCameraBtn) {
    dom.modalStopCameraBtn.addEventListener('click', async () => {
      if (previewMode) return;
      const stopped = await requestCameraStop();
      if (stopped && dom.consentDialog.open) dom.consentDialog.close();
    });
  }

  if (dom.replayRetryStopBtn) {
    dom.replayRetryStopBtn.addEventListener('click', async () => {
      if (previewMode) return;
      await requestCameraStop();
    });
  }

  dom.confirmCameraBtn.addEventListener('click', async () => {
    if (previewMode) {
      showToast('Sample preview (offline) — camera controls are disabled');
      return;
    }
    if (!dom.consentCheck.checked) return;
    dom.consentDialog.close();
    await requestCameraStart();
  });

  dom.keyboardOnlyBtn.addEventListener('click', async () => {
    const mustStop = shouldSendCameraStop();
    invalidatePendingStartAttempt();
    dom.consentDialog.close();
    if (previewMode) {
      showToast('Sample preview (offline)');
      return;
    }
    if (mustStop) {
      const stopped = await requestCameraStop(true);
      if (!stopped) return;
    }
    showToast('Continuing without camera (Keyboard-Only mode)');
  });

  dom.keyboardExhaleBtn.addEventListener('click', triggerKeyboardExhaleFallback);
  dom.restartSprintBtn.addEventListener('click', () => {
    exitSamplePreviewMode();
    resetFreshSprint();
  });
  dom.replayNewSprintBtn.addEventListener('click', () => {
    exitSamplePreviewMode();
    const lib = getLibrary();
    if (app.passageMode === 'code') app.codeIndex = (app.codeIndex + 1) % lib.code.length;
    else if (app.passageMode === 'prose') app.proseIndex = (app.proseIndex + 1) % lib.prose.length;
    resetFreshSprint();
  });
  dom.exportJsonBtn.addEventListener('click', exportSessionJson);
  dom.footerExportBtn.addEventListener('click', exportSessionJson);
  dom.clearSessionBtn.addEventListener('click', clearSessionData);
  dom.footerClearBtn.addEventListener('click', clearSessionData);

  // Interactive Replay Timeline: click any typo dot / hold band to jump, or scrub anywhere
  let isScrubDragging = false;
  function scrubFromPointer(e, forceClick = false) {
    if (app.state !== 'replay' || !dom.replayCanvasWrap) return;
    // Direct jump when user clicks a crimson typo circle, amber hold band, or exhale diamond
    if (forceClick && e && e.target && typeof e.target.getAttribute === 'function') {
      const jumpAttr = e.target.getAttribute('data-jump-time');
      if (jumpAttr !== null) {
        const jumpSec = Number(jumpAttr);
        if (Number.isFinite(jumpSec)) {
          stopReplayPlayback();
          app.scrubTimeSec = Math.max(0, jumpSec);
          updateReplayScrubberPosition(getActiveReplayModel());
          return;
        }
      }
    }
    const model = getActiveReplayModel();
    const rect = dom.replayCanvasWrap.getBoundingClientRect();
    const m = getReplayViewportMetrics();
    const relX = e.clientX - rect.left - m.padL;
    const frac = Math.max(0, Math.min(1, relX / m.plotW));
    app.scrubTimeSec = +(frac * Math.max(1, model.durationSec)).toFixed(1);
    updateReplayScrubberPosition(model);
  }

  dom.replayCanvasWrap.addEventListener('pointerdown', (e) => {
    isScrubDragging = true;
    stopReplayPlayback();
    scrubFromPointer(e, true);
  });
  dom.replayCanvasWrap.addEventListener('pointermove', (e) => {
    if (isScrubDragging) scrubFromPointer(e, false);
  });
  window.addEventListener('pointerup', () => {
    isScrubDragging = false;
  });
  dom.replayCanvasWrap.addEventListener('click', (e) => scrubFromPointer(e, true));

  window.addEventListener('resize', () => {
    syncSegmentedThumbs();
    if (app.state === 'replay') {
      drawReplayCanvas(false);
    } else {
      updateCaretPosition();
      drawBreathHorizon();
    }
  });

  /* ========================================================================
     Bootstrap (Camera ALWAYS OFF on launch unless explicit offline ?preview=...)
     ======================================================================== */
  function bootstrap() {
    applyTheme(app.theme, false);
    syncModeTabUI();
    syncBreathThresholdUI();

    if (previewMode) {
      app.samplePreviewActive = true;
      syncPreviewBadges();
    }
    syncSessionControlButtons();

    if (previewMode === 'calibrating') {
      const fx = PREVIEW_FIXTURES.calibrating;
      app.cameraState = 'active';
      app.cameraOn = true;
      app.pipVisible = true;
      app.fps = fx.fps;
      app.cursor = fx.proseCursor;
      app.previewElapsedSec = fx.elapsedSec;
      app.wpm = fx.wpm;
      app.acc = fx.acc;
      app.framing = fx.framing;
      app.calibration.isCalibrating = true;
      app.calibration.pulseWarmupElapsedSec = fx.pulseWarmupElapsedSec;
      app.calibration.breathWarmupElapsedSec = fx.breathWarmupElapsedSec;
      showView('calibrating');
    } else if (previewMode === 'tension') {
      const fx = PREVIEW_FIXTURES.tension;
      const requestedMode = (params.get('mode') || '').trim().toLowerCase();
      const targetMode = requestedMode === 'prose' || requestedMode === 'code' ? requestedMode : fx.mode || 'code';
      app.cameraState = 'active';
      app.cameraOn = true;
      app.pipVisible = true;
      app.fps = fx.fps;
      app.passageMode = targetMode;
      syncModeTabUI();
      loadActivePassage();
      const targetCursor = targetMode === 'prose' ? fx.proseCursor : fx.codeCursor;
      const targetWrongs = targetMode === 'prose' ? fx.proseWrongIndices : fx.codeWrongIndices;
      app.cursor = Math.min(app.activePassageText.length - 1, targetCursor);
      app.wrongSet = new Set(targetWrongs);
      app.previewElapsedSec = fx.elapsedSec;
      app.wpm = fx.wpm;
      app.acc = fx.acc;
      app.baselineBpm = fx.baselineBpm;
      app.pulseDelta = fx.pulseDelta;
      app.breathRate = fx.breathRate;
      app.breathHoldSec = fx.breathHoldSec;
      app.blinkRate = fx.blinkRate;
      app.framing = fx.framing;
      app.calibration.pulseStable = true;
      app.calibration.breathStable = true;
      app.calibration.breathRateStable = true;
      app.calibration.blinkStable = true;
      showView('tension');
    } else if (previewMode === 'replay') {
      app.cameraState = 'off';
      app.cameraOn = false;
      app.replayModel = buildPreviewReplayModel();
      app.passageMode = app.replayModel.mode || 'code';
      syncModeTabUI();
      app.scrubTimeSec = app.replayModel.initialScrubTimeSec;
      app.framing = {
        status: 'off',
        ringTone: 'muted',
        label: 'Camera off',
        shortLabel: 'Camera off',
      };
      showView('replay');
    } else {
      // Production default: camera OFF, ready for immediate typing or explicit Consent Gate
      app.cameraState = 'off';
      app.cameraOn = false;
      app.cursor = 0;
      loadActivePassage();
      showView('calm');
      if (previewMode === 'consent') {
        openConsentModal();
      } else if (previewMode) {
        showToast('Sample preview (offline) — camera controls disabled');
      } else {
        claimSessionOwner();
      }
    }

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        syncSegmentedThumbs();
        updateCaretPosition();
        drawBreathHorizon();
        drawReplayCanvas();
      });
    }
    syncSegmentedThumbs();

    if (!isStaticCapture) {
      startAnimationLoopIfNeeded();
    }
  }

  bootstrap();
})();
