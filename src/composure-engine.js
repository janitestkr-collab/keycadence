'use strict';

/**
 * Plain-English validation guidance map for Presage SmartSpectra ValidationCode values.
 * Zero raw enum names (such as kOk or kFaceTooLow) ever leave this module.
 */
const VALIDATION_GUIDANCE = Object.freeze({
  0: { status: 'aligned', ringTone: 'jade', shortLabel: 'Aligned · Ready' },
  1: { status: 'warning', ringTone: 'amber', shortLabel: 'Center face in view' },
  2: { status: 'warning', ringTone: 'amber', shortLabel: 'One person in view only' },
  3: { status: 'adjust', ringTone: 'amber', shortLabel: 'Center face gently' },
  4: { status: 'adjust', ringTone: 'amber', shortLabel: 'Adjust camera distance' },
  5: { status: 'warning', ringTone: 'amber', shortLabel: 'Add softer front light' },
  6: { status: 'warning', ringTone: 'amber', shortLabel: 'Reduce bright glare' },
  7: { status: 'adjust', ringTone: 'amber', shortLabel: 'Keep shoulders in frame' },
  10: { status: 'calibrating', ringTone: 'muted', shortLabel: 'Camera settling' },
  11: { status: 'warning', ringTone: 'amber', shortLabel: 'Low frame rate' },
  12: { status: 'adjust', ringTone: 'amber', shortLabel: 'Hold steady' },
  13: { status: 'adjust', ringTone: 'amber', shortLabel: 'Move slightly back' },
  14: { status: 'adjust', ringTone: 'amber', shortLabel: 'Move slightly closer' },
  15: { status: 'adjust', ringTone: 'amber', shortLabel: 'Move slightly lower' },
  16: { status: 'adjust', ringTone: 'amber', shortLabel: 'Move slightly higher' },
  17: { status: 'adjust', ringTone: 'amber', shortLabel: 'Face forward' },
});

// Severe framing faults where biometric readings cannot be relied upon (instant zero-debounce revocation).
// Soft 'adjust' coaching cues (e.g., 7 = Keep shoulders in frame, 12 = Hold steady during normal typing)
// still surface amber framing guidance without revoking already-stable SDK metrics on transient micro-motion.
const UNUSABLE_FRAMING_CODES = Object.freeze([1, 2, 5, 6]);
// ValidationCode 11 (low frame rate) uses a sustained >=1500ms fault window before revoking stability,
// while surfacing immediate gentle FPS guidance so single-frame scheduler jitter never resets breathing lock.
const SUSTAINED_LOW_FPS_CODE = 11;
const DEFAULT_LOW_FPS_REVOKE_MS = 1500;
const ALLOWED_BREATH_HOLD_THRESHOLDS = Object.freeze([4, 6, 8]);

function mapValidationCode(code, fps = null) {
  const entry = VALIDATION_GUIDANCE[code] || {
    status: 'adjust',
    ringTone: 'amber',
    shortLabel: 'Adjust framing',
  };
  const fpsSuffix =
    entry.status === 'aligned' && typeof fps === 'number' && fps > 0
      ? ` · ${Math.round(fps)} fps`
      : '';
  return {
    code,
    status: entry.status,
    ringTone: entry.ringTone,
    label: `${entry.shortLabel}${fpsSuffix}`,
    shortLabel: entry.shortLabel,
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function decimateSeries(points, maxPoints) {
  if (!Array.isArray(points) || points.length <= maxPoints) return points || [];
  if (maxPoints <= 2) return [points[0], points[points.length - 1]];
  const out = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    out.push(points[Math.round(i * step)]);
  }
  return out;
}

function decimateSeriesWithBreaks(points, maxPoints, valueKey = 'value') {
  if (!Array.isArray(points) || points.length === 0) return [];
  // Split into contiguous valid segments separated by explicit null/gap breaks
  const segments = [];
  const breakTimes = [];
  let current = [];
  for (const pt of points) {
    if (!pt || pt.gap === true || pt[valueKey] === null || !Number.isFinite(pt[valueKey])) {
      if (current.length > 0) {
        segments.push(current);
        breakTimes.push(pt && typeof pt.t === 'number' && Number.isFinite(pt.t) ? pt.t : current[current.length - 1].t);
        current = [];
      }
    } else {
      current.push(pt);
    }
  }
  if (current.length > 0) {
    segments.push(current);
  }
  if (segments.length === 0) return [];

  const totalValid = segments.reduce((sum, seg) => sum + seg.length, 0);
  const out = [];
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    let segBudget = seg.length;
    if (totalValid > maxPoints) {
      const share = Math.round((seg.length / totalValid) * maxPoints);
      segBudget = seg.length === 1 ? 1 : Math.max(2, share);
    }
    const reduced = decimateSeries(seg, segBudget);
    for (const p of reduced) out.push(p);
    if (sIdx < breakTimes.length) {
      const bt = breakTimes[sIdx] !== undefined ? breakTimes[sIdx] : seg[seg.length - 1].t;
      out.push({ t: bt, [valueKey]: null, gap: true });
    }
  }
  return out;
}

function cloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

class ComposureEngine {
  constructor(options = {}) {
    this.pulseWarmupSec = options.pulseWarmupSec ?? 12;
    this.breathWarmupSec = options.breathWarmupSec ?? 30;
    this.pulseDeltaThresholdBpm = options.pulseDeltaThresholdBpm ?? 6.0;
    this.breathHoldThresholdSec = options.breathHoldThresholdSec ?? 6.0;
    this.flatlineWindowSec = options.flatlineWindowSec ?? 2.4;
    this.flatlineAmplitudeThreshold = options.flatlineAmplitudeThreshold ?? 0.14;
    this.exhaleMinDrop = options.exhaleMinDrop ?? 0.20;
    this.exhaleMinDurationSec = options.exhaleMinDurationSec ?? 0.5;
    this.exhaleSlopeThreshold = options.exhaleSlopeThreshold ?? -0.15;
    this.blinkGapThresholdSec = options.blinkGapThresholdSec ?? 8.0;
    this.framingDebounceMs = options.framingDebounceMs ?? 450;
    this.lowFpsRevokeMs = options.lowFpsRevokeMs ?? DEFAULT_LOW_FPS_REVOKE_MS;

    // Independent stability expiration & continuity limits
    this.pulseStaleAfterSec = options.pulseStaleAfterSec ?? 5.0;
    this.breathRateStaleAfterSec = options.breathRateStaleAfterSec ?? 8.0;
    this.breathTraceStaleAfterSec = options.breathTraceStaleAfterSec ?? 3.0;
    this.blinkStaleAfterSec = options.blinkStaleAfterSec ?? 6.0;
    this.maxTraceGapSec = options.maxTraceGapSec ?? 1.5;
    this.maxExhaleStepGapSec = options.maxExhaleStepGapSec ?? 0.65;
    this.maxBlinkSampleGapSec = options.maxBlinkSampleGapSec ?? 2.5;

    this.resetAll(options.nowMs ?? Date.now());
  }

  setBreathHoldThresholdSec(sec) {
    const num = Number(sec);
    if (!Number.isFinite(num) || !ALLOWED_BREATH_HOLD_THRESHOLDS.includes(num)) {
      return {
        ok: false,
        breathHoldThresholdSec: this.breathHoldThresholdSec,
        error: `Breath-hold threshold must be one of ${ALLOWED_BREATH_HOLD_THRESHOLDS.join(', ')} seconds.`,
      };
    }
    this.breathHoldThresholdSec = num;
    return { ok: true, breathHoldThresholdSec: this.breathHoldThresholdSec };
  }

  resetAll(nowMs = Date.now()) {
    this.cameraState = 'off'; // 'off' | 'starting' | 'active' | 'stopping' | 'error'
    this.cameraActive = false;
    this.cameraError = null;
    this.sessionStartedAtMs = nowMs;
    this._sdkOriginUs = null;
    this.state = 'calm'; // 'calibrating' | 'calm' | 'tension'

    this.pulseStable = false;
    this.breathStable = false;
    this.breathRateStable = false;
    this.blinkStable = false;
    this.lastValidPulseT = null;
    this.lastValidBreathRateT = null;
    this.lastValidBreathTraceT = null;
    this.lastValidBlinkT = null;

    this.baselineSamples = [];
    this.baselineBpm = null;
    this.currentPulseBpm = null;
    this.pulseDeltaBpm = null;
    this.pulseConfidence = null;
    this.peakPulseDeltaBpm = 0;

    this.breathRateBpm = null;
    this.breathConfidence = null;
    this.normalBreathRange = 0.8;
    this.upperTrace = [];
    // Quarantined warm-up chest motion preview (calibrating: true); never feeds holds, exhales, or exports.
    this.upperTracePreview = [];
    this.contiguousTraceSinceSec = null;
    this.lastStableTraceT = null;
    this.flatStartSec = null;
    this.nonFlatSinceSec = null;
    this.breathHoldSec = 0;
    this.rawBreathHoldSec = 0;
    this.activeHoldZone = null;
    this.activeTensionCue = null;
    this.holdZones = [];
    this.tensionCues = [];
    this.exhaleResets = [];
    this.lastExhaleEvent = null;

    this.blinkTrackingStartedSec = null;
    this.prevBlinkDetected = false;
    this.lastBlinkSec = null;
    this.lastBlinkGapAnchorSec = null;
    this.lastBlinkSampleT = null;
    this.blinks = [];
    this.blinkGaps = [];
    this.blinkObservedSegments = [];
    this._activeBlinkObsSeg = null;
    this.currentBlinkGapSec = 0;
    this.blinkRatePerMin = null;

    this.fps = null;
    this.lowFpsSinceMs = null;
    this.lowFpsSustained = false;
    this.rawFramingStatus = 'off'; // immediate un-debounced framing gate: 'off' | 'calibrating' | 'ok' | 'unusable' | 'error'
    this.currentFramingStatus = 'off'; // 'off' | 'calibrating' | 'ok' | 'unusable' | 'error'
    this.framing = {
      code: null,
      status: 'off',
      ringTone: 'muted',
      label: 'Keyboard-only mode · Camera off',
      shortLabel: 'Camera off',
    };
    this._pendingFraming = null;

    // Aggregate SDK telemetry counters (cumulative session aggregate surviving New Sprint up to Stop)
    this.sessionCameraEverUsed = false;
    this.sdkTelemetry = {
      framesSent: 0,
      framesDropped: 0,
      fpsWindowSec: null,
      sustainedFps: null,
      sustainedFpsWindowSec: null,
      pulseLockSec: null,
      breathTraceLockSec: null,
      breathRateLockSec: null,
      validationSamples: 0,
      validationAlignedSamples: 0,
      framingAlignedRatio: null,
    };

    this.pulseHistory = [];
    this.keystrokes = [];
    this.typos = [];
    this.wpmHistory = [];

    // Per-sprint replay boundaries & completion metadata
    this.sprintMode = 'prose';
    this.sprintStartedSec = null;
    this.sprintEndedSec = null;
    this.sprintFinalWpm = null;
    this.sprintFinalAcc = null;
    this.sprintDurationSec = null;
    this.sprintCameraUsed = false;
    this.lastAcc = null;
    this.clientWpmFallback = [];
    this.clientTyposFallback = [];
    this.completedSprintSummary = null;
    this.lastCompletedSprint = null;
  }

  _appendTraceBreak(tSec) {
    if (!this.upperTrace.length) return;
    const last = this.upperTrace[this.upperTrace.length - 1];
    if (last && (last.gap === true || last.value === null)) return;
    const bt = typeof tSec === 'number' && Number.isFinite(tSec) ? +tSec.toFixed(3) : last.t;
    this.upperTrace.push({ t: Math.max(last.t, bt), value: null, stable: false, gap: true });
    if (this.upperTrace.length > 4500) this.upperTrace.shift();
  }

  _appendPulseBreak(tSec) {
    if (!this.pulseHistory.length) return;
    const last = this.pulseHistory[this.pulseHistory.length - 1];
    if (last && (last.gap === true || last.delta === null)) return;
    const bt = typeof tSec === 'number' && Number.isFinite(tSec) ? +tSec.toFixed(2) : last.t;
    this.pulseHistory.push({ t: Math.max(last.t, bt), bpm: null, delta: null, confidence: null, gap: true });
    if (this.pulseHistory.length > 1200) this.pulseHistory.shift();
  }

  _closeActiveBlinkObsSeg() {
    if (this._activeBlinkObsSeg) {
      this.blinkObservedSegments.push({ ...this._activeBlinkObsSeg });
      if (this.blinkObservedSegments.length > 400) this.blinkObservedSegments.shift();
      this._activeBlinkObsSeg = null;
    }
  }

  _getBlinkObsStats(originSec, endCapSec) {
    const segs = [...this.blinkObservedSegments];
    if (this._activeBlinkObsSeg) segs.push(this._activeBlinkObsSeg);
    let totalSec = 0;
    let maxContinuousSec = 0;
    for (const seg of segs) {
      if (seg.end < originSec || seg.start > endCapSec) continue;
      const s = Math.max(originSec, seg.start);
      const e = Number.isFinite(endCapSec) ? Math.min(endCapSec, seg.end) : seg.end;
      if (e > s) {
        const span = e - s;
        totalSec += span;
        if (span > maxContinuousSec) maxContinuousSec = span;
      }
    }
    return { totalSec, maxContinuousSec };
  }

  _sumValidBlinkObsSec(originSec, endCapSec) {
    return this._getBlinkObsStats(originSec, endCapSec).totalSec;
  }

  _resetLiveBiometricRuntime() {
    this.pulseStable = false;
    this.breathStable = false;
    this.breathRateStable = false;
    this.blinkStable = false;
    this.lastValidPulseT = null;
    this.lastValidBreathRateT = null;
    this.lastValidBreathTraceT = null;
    this.lastValidBlinkT = null;
    this.currentPulseBpm = null;
    this.pulseDeltaBpm = null;
    this.pulseConfidence = null;
    this.breathRateBpm = null;
    this.breathConfidence = null;
    this.upperTracePreview = [];
    this.contiguousTraceSinceSec = null;
    this.lastStableTraceT = null;
    this.flatStartSec = null;
    this.nonFlatSinceSec = null;
    this.breathHoldSec = 0;
    this.rawBreathHoldSec = 0;
    this.activeHoldZone = null;
    this.activeTensionCue = null;
    this.prevBlinkDetected = false;
    this.lastBlinkGapAnchorSec = null;
    this.lastBlinkSampleT = null;
    this._closeActiveBlinkObsSeg();
    this.currentBlinkGapSec = 0;
    this.blinkRatePerMin = null;
  }

  _closeOpenHoldOrCue(reason, endT) {
    const safeEnd =
      typeof endT === 'number' && Number.isFinite(endT)
        ? endT
        : this.lastStableTraceT !== null
          ? this.lastStableTraceT
          : this.activeHoldZone
            ? this.activeHoldZone.end
            : this.activeTensionCue
              ? this.activeTensionCue.end
              : 0;

    if (this.activeHoldZone) {
      const finalEnd = Math.max(this.activeHoldZone.start, +safeEnd.toFixed(1));
      const zone = {
        start: this.activeHoldZone.start,
        end: finalEnd,
        durationSec: +Math.max(0, finalEnd - this.activeHoldZone.start).toFixed(1),
        clearedBy: reason,
      };
      this.holdZones.push(zone);
      this.activeHoldZone = null;
    }

    if (this.activeTensionCue) {
      const finalEnd = Math.max(this.activeTensionCue.start, +safeEnd.toFixed(1));
      const cue = {
        start: this.activeTensionCue.start,
        end: finalEnd,
        durationSec: +Math.max(0, finalEnd - this.activeTensionCue.start).toFixed(1),
        peakPulseDeltaBpm: this.activeTensionCue.peakPulseDeltaBpm ?? null,
        clearedBy: reason,
      };
      this.tensionCues.push(cue);
      this.activeTensionCue = null;
    }
  }

  resetSprint(options = {}, nowMs = Date.now()) {
    if (options && (options.mode === 'prose' || options.mode === 'code')) {
      this.sprintMode = options.mode;
    }
    const elapsed = +this._elapsedSec(nowMs).toFixed(2);
    this.completedSprintSummary = null;
    this.sprintStartedSec = elapsed;
    this.sprintEndedSec = null;
    this.sprintFinalWpm = null;
    this.sprintFinalAcc = null;
    this.sprintDurationSec = null;
    this.sprintCameraUsed = this.cameraActive;
    this.lastAcc = null;
    this.clientWpmFallback = [];
    this.clientTyposFallback = [];

    // Isolate a fresh keyboard-only sprint from any prior camera session baseline/traces
    if (!this.cameraActive) {
      this.baselineBpm = null;
      this.baselineSamples = [];
      this.peakPulseDeltaBpm = 0;
      this.pulseHistory = [];
      this.upperTrace = [];
      this.blinks = [];
      this.blinkGaps = [];
      this.blinkObservedSegments = [];
      this._activeBlinkObsSeg = null;
      this.holdZones = [];
      this.tensionCues = [];
      this.exhaleResets = [];
      this.lastExhaleEvent = null;
      this.blinkTrackingStartedSec = null;
      this.lastBlinkSec = null;
      this.lastBlinkGapAnchorSec = null;
      this.blinkRatePerMin = null;
      this.currentBlinkGapSec = 0;
    }
    return this.getSnapshot(nowMs);
  }

  startSprint(options = {}, nowMs = Date.now()) {
    if (options && (options.mode === 'prose' || options.mode === 'code')) {
      this.sprintMode = options.mode;
    }
    const elapsed = +this._elapsedSec(nowMs).toFixed(2);
    this.completedSprintSummary = null;
    this.sprintStartedSec = elapsed;
    this.sprintEndedSec = null;
    this.sprintFinalWpm = null;
    this.sprintFinalAcc = null;
    this.sprintDurationSec = null;
    this.sprintCameraUsed = this.cameraActive;
    this.lastAcc = null;
    this.clientWpmFallback = [];
    this.clientTyposFallback = [];

    if (!this.cameraActive) {
      this.baselineBpm = null;
      this.baselineSamples = [];
      this.peakPulseDeltaBpm = 0;
      this.blinkRatePerMin = null;
      this.currentBlinkGapSec = 0;
    }
  }

  completeSprint(summary = {}, nowMs = Date.now()) {
    let latestT = this._elapsedSec(nowMs);
    const bump = (t) => {
      if (typeof t === 'number' && Number.isFinite(t) && t > latestT) latestT = t;
    };
    if (this.wpmHistory.length) bump(this.wpmHistory[this.wpmHistory.length - 1].t);
    if (this.typos.length) bump(this.typos[this.typos.length - 1].t);
    if (this.cameraActive || this.sprintCameraUsed) {
      if (this.pulseHistory.length) bump(this.pulseHistory[this.pulseHistory.length - 1].t);
      if (this.upperTrace.length) bump(this.upperTrace[this.upperTrace.length - 1].t);
      if (this.blinks.length) bump(this.blinks[this.blinks.length - 1]);
      if (this.activeHoldZone) bump(this.activeHoldZone.end);
      if (this.activeTensionCue) bump(this.activeTensionCue.end);
    }

    const endSec = +latestT.toFixed(2);
    // Expire stale observations BEFORE freezing sprint completion so silence never inflates blink gaps
    this._expireStaleSignals(endSec);
    this.sprintEndedSec = endSec;
    if (summary && (summary.mode === 'prose' || summary.mode === 'code')) {
      this.sprintMode = summary.mode;
    }
    if (typeof summary.durationSec === 'number' && Number.isFinite(summary.durationSec) && summary.durationSec >= 0) {
      this.sprintDurationSec = +summary.durationSec.toFixed(1);
      if (this.sprintStartedSec === null) {
        this.sprintStartedSec = +Math.max(0, endSec - this.sprintDurationSec).toFixed(2);
      }
    }
    if (typeof summary.finalWpm === 'number' && Number.isFinite(summary.finalWpm)) {
      this.sprintFinalWpm = Math.max(0, Math.round(summary.finalWpm));
    }
    if (typeof summary.finalAcc === 'number' && Number.isFinite(summary.finalAcc)) {
      this.sprintFinalAcc = +Math.max(0, Math.min(100, summary.finalAcc)).toFixed(1);
    }
    if (Array.isArray(summary.wpmSamples)) {
      this.clientWpmFallback = summary.wpmSamples
        .filter((s) => s && typeof s.t === 'number' && Number.isFinite(s.t) && typeof s.wpm === 'number' && Number.isFinite(s.wpm))
        .slice(-600)
        .map((s) => ({ t: +Math.max(0, s.t).toFixed(2), wpm: Math.round(s.wpm) }));
    }
    if (Array.isArray(summary.typos)) {
      // Never retain or export raw typed characters — only timing, WPM, and pre-input charIndex cursor
      this.clientTyposFallback = summary.typos
        .filter((tp) => tp && typeof tp.t === 'number' && Number.isFinite(tp.t))
        .slice(-500)
        .map((tp) => ({
          t: +Math.max(0, tp.t).toFixed(2),
          wpm: typeof tp.wpm === 'number' && Number.isFinite(tp.wpm) ? Math.round(tp.wpm) : null,
          cursor:
            typeof tp.cursor === 'number' && Number.isFinite(tp.cursor) && tp.cursor >= 0
              ? Math.floor(tp.cursor)
              : 0,
        }));
    }

    // Freeze completed sprint snapshot so subsequent SDK samples cannot mutate the replay
    this.completedSprintSummary = null;
    const frozen = this._computeReplaySummary(nowMs);
    this.completedSprintSummary = cloneJson(frozen);
    this.lastCompletedSprint = cloneJson(frozen);
    return cloneJson(this.completedSprintSummary);
  }

  clearSessionData(nowMs = Date.now()) {
    // Never allow Clear to erase an active startup, stopping, or error camera lifecycle state
    if (this.cameraState === 'starting' || this.cameraState === 'stopping' || this.cameraState === 'error') {
      return { ok: false, blocked: true, cameraState: this.cameraState };
    }
    const keepCamera = this.cameraActive;
    const keepCameraState = this.cameraState;
    const keepFraming = { ...this.framing };
    const keepRawFramingStatus = this.rawFramingStatus;
    const keepFramingStatus = this.currentFramingStatus;
    this.resetAll(nowMs);
    if (keepCamera) {
      this.cameraState = keepCameraState;
      this.cameraActive = true;
      this.sprintCameraUsed = true;
      this.sessionCameraEverUsed = true;
      this.state = 'calibrating';
      this.sessionStartedAtMs = nowMs;
      this.framing = keepFraming;
      this.rawFramingStatus = keepRawFramingStatus;
      this.currentFramingStatus = keepFramingStatus;
    }
    return { ok: true, blocked: false, cameraState: this.cameraState };
  }

  beginCameraStart(nowMs = Date.now()) {
    this.resetAll(nowMs);
    this.cameraState = 'starting';
    this.cameraActive = false;
    this.cameraError = null;
    this.sessionStartedAtMs = nowMs;
    this.state = 'calibrating';
    this.rawFramingStatus = 'calibrating';
    this.currentFramingStatus = 'calibrating';
    this.framing = {
      code: 10,
      status: 'calibrating',
      ringTone: 'muted',
      label: 'Starting local camera…',
      shortLabel: 'Starting camera',
    };
    return this.getSnapshot(nowMs);
  }

  confirmCameraStarted(nowMs = Date.now()) {
    this.cameraState = 'active';
    this.cameraActive = true;
    this.cameraError = null;
    this.sprintCameraUsed = true;
    this.sessionCameraEverUsed = true;
    this.sessionStartedAtMs = nowMs;
    this._sdkOriginUs = null;
    this.state = 'calibrating';
    this.rawFramingStatus = 'ok';
    this.currentFramingStatus = 'ok';
    this.framing = {
      code: 10,
      status: 'calibrating',
      ringTone: 'muted',
      label: 'Calibrating · Hold steady',
      shortLabel: 'Hold steady',
    };
    return this.getSnapshot(nowMs);
  }

  startCameraSession(nowMs = Date.now()) {
    this.beginCameraStart(nowMs);
    return this.confirmCameraStarted(nowMs);
  }

  beginCameraStop(nowMs = Date.now()) {
    if (this.cameraState !== 'off') {
      this.cameraState = 'stopping';
    }
    return this.getSnapshot(nowMs);
  }

  confirmCameraStopped(nowMs = Date.now()) {
    const stopT = this.lastStableTraceT !== null ? this.lastStableTraceT : this._elapsedSec(nowMs);
    this._closeOpenHoldOrCue('camera_stopped', stopT);

    this.cameraState = 'off';
    this.cameraActive = false;
    this.cameraError = null;
    this.state = 'calm';
    this.lowFpsSinceMs = null;
    this.lowFpsSustained = false;
    this.rawFramingStatus = 'off';
    this.currentFramingStatus = 'off';
    this._resetLiveBiometricRuntime();
    this.framing = {
      code: null,
      status: 'off',
      ringTone: 'muted',
      label: 'Keyboard-only mode · Camera off',
      shortLabel: 'Camera off',
    };
    this._pendingFraming = null;
    return this.getSnapshot(nowMs);
  }

  stopCameraSession(nowMs = Date.now()) {
    return this.confirmCameraStopped(nowMs);
  }

  failCameraState(message, code = 'CAMERA_ERROR', nowMs = Date.now()) {
    const failT = this.lastStableTraceT !== null ? this.lastStableTraceT : this._elapsedSec(nowMs);
    this._closeOpenHoldOrCue('camera_error', failT);

    this.cameraState = 'error';
    this.cameraActive = false;
    this.lowFpsSinceMs = null;
    this.lowFpsSustained = false;
    this.rawFramingStatus = 'error';
    this.currentFramingStatus = 'error';
    this.cameraError = {
      code,
      message: String(message || 'Camera error'),
    };
    this.state = 'calm';
    this._resetLiveBiometricRuntime();
    this.framing = {
      code: null,
      status: 'error',
      ringTone: 'amber',
      label: 'Camera error — click Stop or retry',
      shortLabel: 'Camera error',
    };
    this._pendingFraming = null;
    return this.getSnapshot(nowMs);
  }

  _elapsedSec(nowMs) {
    return Math.max(0, (nowMs - this.sessionStartedAtMs) / 1000);
  }

  ingestFrameStats({ framesSent, framesDropped, fps, fpsWindowSec, sustainedFps, sustainedFpsWindowSec } = {}) {
    if (typeof framesSent === 'number' && Number.isFinite(framesSent) && framesSent >= 0) {
      this.sdkTelemetry.framesSent = Math.max(this.sdkTelemetry.framesSent, framesSent);
      if (framesSent > 0) this.sessionCameraEverUsed = true;
    }
    if (typeof framesDropped === 'number' && Number.isFinite(framesDropped) && framesDropped >= 0) {
      this.sdkTelemetry.framesDropped = Math.max(this.sdkTelemetry.framesDropped, framesDropped);
      if (framesDropped > 0) this.sessionCameraEverUsed = true;
    }
    if (typeof fps === 'number' && Number.isFinite(fps) && fps > 0) {
      this.fps = fps;
    }
    if (typeof fpsWindowSec === 'number' && Number.isFinite(fpsWindowSec) && fpsWindowSec > 0) {
      this.sdkTelemetry.fpsWindowSec = +fpsWindowSec.toFixed(2);
    }
    if (typeof sustainedFps === 'number' && Number.isFinite(sustainedFps) && sustainedFps > 0) {
      this.sdkTelemetry.sustainedFps = +sustainedFps.toFixed(2);
    }
    if (
      typeof sustainedFpsWindowSec === 'number' &&
      Number.isFinite(sustainedFpsWindowSec) &&
      sustainedFpsWindowSec > 0
    ) {
      this.sdkTelemetry.sustainedFpsWindowSec = +sustainedFpsWindowSec.toFixed(2);
    }
  }

  _revokeAllLiveSignals(reason, tSec) {
    this._closeOpenHoldOrCue(reason, tSec);
    this._appendTraceBreak(tSec);
    this._appendPulseBreak(tSec);
    this._closeActiveBlinkObsSeg();
    this.pulseStable = false;
    this.breathStable = false;
    this.breathRateStable = false;
    this.blinkStable = false;
    this.currentPulseBpm = null;
    this.pulseDeltaBpm = null;
    this.pulseConfidence = null;
    this.breathRateBpm = null;
    this.breathConfidence = null;
    this.upperTracePreview = [];
    this.flatStartSec = null;
    this.nonFlatSinceSec = null;
    this.breathHoldSec = 0;
    this.rawBreathHoldSec = 0;
    this.contiguousTraceSinceSec = null;
    this.lastStableTraceT = null;
    this.prevBlinkDetected = false;
    this.lastBlinkGapAnchorSec = null;
    this.lastBlinkSampleT = null;
    this.currentBlinkGapSec = 0;
    if (this.cameraActive) {
      this.state = 'calibrating';
    }
  }

  _formatLowFpsFraming(sustained) {
    const fpsSuffix =
      typeof this.fps === 'number' && Number.isFinite(this.fps) && this.fps > 0
        ? ` · ${Math.round(this.fps)} fps`
        : '';
    if (sustained) {
      return {
        code: SUSTAINED_LOW_FPS_CODE,
        status: 'warning',
        ringTone: 'amber',
        label: `Low frame rate${fpsSuffix} — brighten room or close heavy apps`,
        shortLabel: 'Low frame rate',
        fpsWarning: true,
        sustained: true,
      };
    }
    return {
      code: SUSTAINED_LOW_FPS_CODE,
      status: 'adjust',
      ringTone: 'amber',
      label: `Frame rate dipped${fpsSuffix} — hold steady`,
      shortLabel: 'Frame rate dipped',
      fpsWarning: true,
      sustained: false,
    };
  }

  _checkSustainedLowFps(nowMs) {
    if (!this.cameraActive || this.lowFpsSinceMs === null) return false;
    const elapsedMs = Math.max(0, nowMs - this.lowFpsSinceMs);
    if (elapsedMs >= this.lowFpsRevokeMs) {
      if (!this.lowFpsSustained) {
        this.lowFpsSustained = true;
        this.rawFramingStatus = 'unusable';
        this.currentFramingStatus = 'unusable';
        this.framing = this._formatLowFpsFraming(true);
        this._pendingFraming = null;
        this._revokeAllLiveSignals('framing_lost', this._elapsedSec(nowMs));
      } else {
        this.rawFramingStatus = 'unusable';
        this.currentFramingStatus = 'unusable';
        this.framing = this._formatLowFpsFraming(true);
      }
      return true;
    }
    return false;
  }

  _recordUpperTracePreview(sampleT, value) {
    if (
      !this.cameraActive ||
      this.breathStable ||
      this.rawFramingStatus !== 'ok' ||
      typeof value !== 'number' ||
      !Number.isFinite(value)
    ) {
      return;
    }
    const tRounded = +Math.max(0, sampleT).toFixed(3);
    const last = this.upperTracePreview.length
      ? this.upperTracePreview[this.upperTracePreview.length - 1]
      : null;
    if (last && last.t === tRounded && last.value === value) return;
    if (last && tRounded < last.t - 0.001) return;
    this.upperTracePreview.push({ t: tRounded, value, calibrating: true });
    const cutoff = Math.max(0, tRounded - 15.0);
    while (this.upperTracePreview.length > 0 && this.upperTracePreview[0].t < cutoff) {
      this.upperTracePreview.shift();
    }
    if (this.upperTracePreview.length > 240) {
      this.upperTracePreview.shift();
    }
  }

  ingestValidation(code, nowMs = Date.now(), fps = this.fps, stats = null) {
    if (typeof fps === 'number' && Number.isFinite(fps) && fps > 0) {
      this.fps = fps;
    }
    if (stats && typeof stats === 'object') {
      this.ingestFrameStats(stats);
    }

    if (!this.cameraActive) {
      return this.framing;
    }

    // Track aggregate framing alignment ratio for live session telemetry
    this.sdkTelemetry.validationSamples += 1;
    if (code === 0) {
      this.sdkTelemetry.validationAlignedSamples += 1;
    }
    this.sdkTelemetry.framingAlignedRatio = +(
      this.sdkTelemetry.validationAlignedSamples / this.sdkTelemetry.validationSamples
    ).toFixed(3);

    // Gate metric ingestion IMMEDIATELY on severe faults (1, 2, 5, 6).
    // Route code 11 (low frame rate) through a sustained >=1500ms window with immediate gentle FPS guidance.
    if (UNUSABLE_FRAMING_CODES.includes(code)) {
      this.lowFpsSinceMs = null;
      this.lowFpsSustained = false;
      this.rawFramingStatus = 'unusable';
      this.currentFramingStatus = 'unusable';
      this._revokeAllLiveSignals('framing_lost', this._elapsedSec(nowMs));
    } else if (code === SUSTAINED_LOW_FPS_CODE) {
      if (this.lowFpsSinceMs === null) {
        this.lowFpsSinceMs = nowMs;
      }
      if (this._checkSustainedLowFps(nowMs)) {
        return this.framing;
      }
      this.rawFramingStatus = 'ok';
      this.currentFramingStatus = 'ok';
      this.framing = this._formatLowFpsFraming(false);
      this._pendingFraming = null;
      return this.framing;
    } else if (code === 10) {
      this.lowFpsSinceMs = null;
      this.lowFpsSustained = false;
      this.rawFramingStatus = 'calibrating';
      this.currentFramingStatus = 'calibrating';
    } else {
      const recoveringFromTransientLowFps =
        this.lowFpsSinceMs !== null && !this.lowFpsSustained && code === 0;
      this.lowFpsSinceMs = null;
      this.lowFpsSustained = false;
      this.rawFramingStatus = 'ok';
      this.currentFramingStatus = 'ok';
      if (recoveringFromTransientLowFps) {
        this.framing = mapValidationCode(code, this.fps);
        this._pendingFraming = null;
        return this.framing;
      }
    }

    const mapped = mapValidationCode(code, this.fps);
    const applyDisplayFraming = (next) => {
      this.framing = next;
    };

    // Immediate UI display transition from calibrating/initial state
    if (this.framing.code === null || this.framing.status === 'calibrating') {
      applyDisplayFraming(mapped);
      this._pendingFraming = null;
      return this.framing;
    }

    if (mapped.code === this.framing.code) {
      this.framing = mapped; // refresh FPS label
      this._pendingFraming = null;
      return this.framing;
    }

    // Debounce ONLY the UI display label for transient framing/motion blips
    if (!this._pendingFraming || this._pendingFraming.code !== mapped.code) {
      this._pendingFraming = { code: mapped.code, sinceMs: nowMs, mapped };
      return this.framing;
    }

    const elapsed = nowMs - this._pendingFraming.sinceMs;
    if (elapsed >= this.framingDebounceMs) {
      applyDisplayFraming(mapped);
      this._pendingFraming = null;
    }
    return this.framing;
  }

  _anchorSdkClock(decodedMetrics, nowMs) {
    if (this._sdkOriginUs !== null) return;
    const candidates = [];
    const addTs = (v) => {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) candidates.push(v);
    };
    addTs(decodedMetrics.batchTimestampUs);
    if (decodedMetrics.cardio && Array.isArray(decodedMetrics.cardio.pulseRate)) {
      for (const s of decodedMetrics.cardio.pulseRate) addTs(s && (s.timestampUs ?? s.timestamp));
    }
    if (decodedMetrics.breathing) {
      if (Array.isArray(decodedMetrics.breathing.rate)) {
        for (const s of decodedMetrics.breathing.rate) addTs(s && (s.timestampUs ?? s.timestamp));
      }
      if (Array.isArray(decodedMetrics.breathing.upperTrace)) {
        for (const s of decodedMetrics.breathing.upperTrace) addTs(s && (s.timestampUs ?? s.timestamp));
      }
    }
    if (Array.isArray(decodedMetrics.upperTracePreview)) {
      for (const s of decodedMetrics.upperTracePreview) addTs(s && (s.timestampUs ?? s.timestamp));
    }
    if (decodedMetrics.face && Array.isArray(decodedMetrics.face.blinking)) {
      for (const s of decodedMetrics.face.blinking) addTs(s && (s.timestampUs ?? s.timestamp));
    }

    if (!candidates.length) return;
    const maxTsUs = Math.max(...candidates);
    // If timestamp is Linux epoch microseconds aligned with JS wall clock (within 10s), align directly to sessionStartedAtMs
    if (maxTsUs > 1e12 && Math.abs(maxTsUs / 1000 - nowMs) < 10000) {
      this._sdkOriginUs = this.sessionStartedAtMs * 1000;
    } else {
      const elapsedUs = Math.max(0, (nowMs - this.sessionStartedAtMs) * 1000);
      this._sdkOriginUs = maxTsUs - elapsedUs;
    }
  }

  _resolveSampleTimeSec(sample, batchTimestampUs, fallbackSec) {
    if (sample && typeof sample.tSec === 'number' && Number.isFinite(sample.tSec)) {
      return Math.max(0, sample.tSec);
    }
    const rawTs = sample ? (sample.timestampUs ?? sample.timestamp) : null;
    if (typeof rawTs === 'number' && Number.isFinite(rawTs) && this._sdkOriginUs !== null) {
      return Math.max(0, (rawTs - this._sdkOriginUs) / 1e6);
    }
    if (typeof batchTimestampUs === 'number' && Number.isFinite(batchTimestampUs) && this._sdkOriginUs !== null) {
      return Math.max(0, (batchTimestampUs - this._sdkOriginUs) / 1e6);
    }
    return Math.max(0, fallbackSec);
  }

  _expireStaleSignals(refT) {
    if (!this.cameraActive || typeof refT !== 'number' || !Number.isFinite(refT)) return;

    if (this.pulseStable && this.lastValidPulseT !== null && refT - this.lastValidPulseT > this.pulseStaleAfterSec) {
      this._appendPulseBreak(this.lastValidPulseT + 0.01);
      this.pulseStable = false;
      this.currentPulseBpm = null;
      this.pulseDeltaBpm = null;
      this.pulseConfidence = null;
    }

    if (
      this.breathRateStable &&
      this.lastValidBreathRateT !== null &&
      refT - this.lastValidBreathRateT > this.breathRateStaleAfterSec
    ) {
      this.breathRateStable = false;
      this.breathRateBpm = null;
      this.breathConfidence = null;
    }

    if (
      this.breathStable &&
      this.lastValidBreathTraceT !== null &&
      refT - this.lastValidBreathTraceT > this.breathTraceStaleAfterSec
    ) {
      this._appendTraceBreak(this.lastValidBreathTraceT + 0.01);
      this.breathStable = false;
      this._closeOpenHoldOrCue('signal_lost', this.lastValidBreathTraceT);
      this.flatStartSec = null;
      this.nonFlatSinceSec = null;
      this.breathHoldSec = 0;
      this.rawBreathHoldSec = 0;
      this.contiguousTraceSinceSec = null;
      this.lastStableTraceT = null;
      if (this.state === 'tension') {
        this.state = 'calm';
      }
    }

    if (this.blinkStable && this.lastValidBlinkT !== null && refT - this.lastValidBlinkT > this.blinkStaleAfterSec) {
      this._closeActiveBlinkObsSeg();
      this.blinkStable = false;
      this.prevBlinkDetected = false;
      this.lastBlinkGapAnchorSec = null;
      this.lastBlinkSampleT = null;
      this.currentBlinkGapSec = 0;
    }

    if (this.upperTracePreview.length > 0) {
      const latestPreviewT = this.upperTracePreview[this.upperTracePreview.length - 1].t;
      if (this.breathStable || refT - latestPreviewT > this.breathTraceStaleAfterSec) {
        this.upperTracePreview = [];
      } else {
        const previewCutoff = Math.max(0, refT - 15.0);
        while (this.upperTracePreview.length > 0 && this.upperTracePreview[0].t < previewCutoff) {
          this.upperTracePreview.shift();
        }
      }
    }

    if (!this.pulseStable && !this.breathStable) {
      this.state = 'calibrating';
    }
  }

  ingestMetrics(decodedMetrics, nowMs = Date.now()) {
    if (!this.cameraActive || !decodedMetrics || typeof decodedMetrics !== 'object') {
      return this.getSnapshot(nowMs);
    }

    this._checkSustainedLowFps(nowMs);

    // Gate ALL metric ingestion IMMEDIATELY whenever rawFramingStatus !== 'ok' (zero debounce delay)
    if (this.rawFramingStatus !== 'ok') {
      this._revokeAllLiveSignals('framing_lost', this._elapsedSec(nowMs));
      return this.getSnapshot(nowMs);
    }

    this.sprintCameraUsed = true;
    this.sessionCameraEverUsed = true;
    this._anchorSdkClock(decodedMetrics, nowMs);
    const receiptSec = this._elapsedSec(nowMs);
    const batchTsUs = decodedMetrics.batchTimestampUs ?? null;
    let latestClockSec = receiptSec;

    // 1. Cardio: pulseRate (independent stability latch & revocation)
    const cardio = decodedMetrics.cardio;
    if (cardio && Array.isArray(cardio.pulseRate)) {
      for (const sample of cardio.pulseRate) {
        if (!sample || typeof sample.value !== 'number' || !Number.isFinite(sample.value)) continue;
        const sampleT = this._resolveSampleTimeSec(sample, batchTsUs, receiptSec);
        if (sampleT > latestClockSec) latestClockSec = sampleT;
        const conf = typeof sample.confidence === 'number' ? sample.confidence : 100;

        if (sample.stable === true && conf >= 40) {
          if (this.sdkTelemetry.pulseLockSec === null) {
            this.sdkTelemetry.pulseLockSec = +sampleT.toFixed(2);
          }
          if (this.lastValidPulseT !== null && sampleT - this.lastValidPulseT > this.pulseStaleAfterSec) {
            this._appendPulseBreak(this.lastValidPulseT + 0.01);
          }
          this.pulseStable = true;
          this.lastValidPulseT = sampleT;
          this.currentPulseBpm = +sample.value.toFixed(1);
          this.pulseConfidence = Math.round(conf);

          if (
            this.baselineSamples.length < 8 &&
            this.state !== 'tension' &&
            this.rawBreathHoldSec < 1.0 &&
            (this.baselineBpm === null || Math.abs(sample.value - this.baselineBpm) < this.pulseDeltaThresholdBpm)
          ) {
            this.baselineSamples.push(sample.value);
            this.baselineBpm = +median(this.baselineSamples).toFixed(1);
          } else if (this.baselineBpm === null) {
            this.baselineBpm = this.currentPulseBpm;
          }

          this.pulseDeltaBpm = +(this.currentPulseBpm - this.baselineBpm).toFixed(1);
          if (this.pulseDeltaBpm > this.peakPulseDeltaBpm) {
            this.peakPulseDeltaBpm = this.pulseDeltaBpm;
          }
          this.pulseHistory.push({
            t: +sampleT.toFixed(2),
            bpm: this.currentPulseBpm,
            delta: this.pulseDeltaBpm,
            confidence: this.pulseConfidence,
          });
          if (this.pulseHistory.length > 1200) this.pulseHistory.shift();
        } else {
          // Immediately revoke pulse stability & record explicit segment break on rejected/unstable sample
          this._appendPulseBreak(sampleT);
          this.pulseStable = false;
          this.currentPulseBpm = null;
          this.pulseDeltaBpm = null;
          this.pulseConfidence = null;
        }
      }
    }

    // 2. Breathing: rate + upperTrace (strictly exclude unstable samples from decisions & replay)
    const breathing = decodedMetrics.breathing;
    if (breathing) {
      if (Array.isArray(breathing.rate)) {
        for (const sample of breathing.rate) {
          if (!sample || typeof sample.value !== 'number' || !Number.isFinite(sample.value)) continue;
          const sampleT = this._resolveSampleTimeSec(sample, batchTsUs, receiptSec);
          if (sampleT > latestClockSec) latestClockSec = sampleT;
          const conf = typeof sample.confidence === 'number' ? sample.confidence : 100;

          if (sample.stable === true && conf >= 45) {
            if (this.sdkTelemetry.breathRateLockSec === null) {
              this.sdkTelemetry.breathRateLockSec = +sampleT.toFixed(2);
            }
            this.breathRateStable = true;
            this.lastValidBreathRateT = sampleT;
            this.breathRateBpm = +sample.value.toFixed(1);
            this.breathConfidence = Math.round(conf);
          } else {
            this.breathRateStable = false;
            this.breathRateBpm = null;
            this.breathConfidence = null;
          }
        }
      }

      if (Array.isArray(breathing.upperTrace)) {
        for (const sample of breathing.upperTrace) {
          if (!sample || typeof sample.value !== 'number' || !Number.isFinite(sample.value)) continue;
          const sampleT = this._resolveSampleTimeSec(sample, batchTsUs, receiptSec);
          if (sampleT > latestClockSec) latestClockSec = sampleT;

          if (sample.stable !== true) {
            // Revoke breath stability & record explicit segment break; never feed unstable points into decisions
            if (this.breathStable || this.activeHoldZone || this.activeTensionCue) {
              this._closeOpenHoldOrCue('signal_lost', this.lastStableTraceT ?? sampleT);
            }
            this._appendTraceBreak(sampleT);
            this.breathStable = false;
            this.flatStartSec = null;
            this.nonFlatSinceSec = null;
            this.breathHoldSec = 0;
            this.rawBreathHoldSec = 0;
            this.contiguousTraceSinceSec = null;
            this.lastStableTraceT = null;
            if (this.state === 'tension') {
              this.state = 'calm';
            }
            // Quarantine raw warm-up motion strictly for preview rendering (never affects holds/exhales/exports)
            this._recordUpperTracePreview(sampleT, sample.value);
            continue;
          }

          // Reject out-of-order / backward trace timestamps
          if (this.lastStableTraceT !== null && sampleT < this.lastStableTraceT - 0.001) {
            continue;
          }

          // Enforce contiguous coverage: break hold/descent continuity across gaps > maxTraceGapSec
          if (this.lastStableTraceT !== null && sampleT - this.lastStableTraceT > this.maxTraceGapSec) {
            this._closeOpenHoldOrCue('signal_gap', this.lastStableTraceT);
            this._appendTraceBreak(this.lastStableTraceT + 0.001);
            this.flatStartSec = null;
            this.nonFlatSinceSec = null;
            this.breathHoldSec = 0;
            this.rawBreathHoldSec = 0;
            this.contiguousTraceSinceSec = sampleT;
            if (this.state === 'tension') {
              this.state = 'calm';
            }
          }

          if (this.sdkTelemetry.breathTraceLockSec === null) {
            this.sdkTelemetry.breathTraceLockSec = +sampleT.toFixed(2);
          }
          this.breathStable = true;
          this.upperTracePreview = [];
          this.lastValidBreathTraceT = sampleT;
          if (this.contiguousTraceSinceSec === null) {
            this.contiguousTraceSinceSec = sampleT;
          }
          this.lastStableTraceT = sampleT;

          this.upperTrace.push({
            t: +sampleT.toFixed(3),
            value: sample.value,
            stable: true,
          });
          if (this.upperTrace.length > 4500) this.upperTrace.shift();

          this._evaluateBreathTrace(sampleT, nowMs);
        }
      }
    }

    // 2b. Optional quarantined warm-up preview stream (calibrating: true).
    // Strictly ignored once breathStable === true and never feeds breathHold, exhaleReset, or session exports.
    if (!this.breathStable && Array.isArray(decodedMetrics.upperTracePreview)) {
      for (const sample of decodedMetrics.upperTracePreview) {
        if (!sample || typeof sample.value !== 'number' || !Number.isFinite(sample.value)) continue;
        const sampleT = this._resolveSampleTimeSec(sample, batchTsUs, receiptSec);
        if (sampleT > latestClockSec) latestClockSec = sampleT;
        this._recordUpperTracePreview(sampleT, sample.value);
      }
    }

    // 3. Face: blinking (strictly require stable: true, real timestamps, continuity gap reset, false->true rising edge)
    const face = decodedMetrics.face;
    if (face && Array.isArray(face.blinking) && face.blinking.length > 0) {
      let latestStableBlinkT = null;
      for (const sample of face.blinking) {
        if (!sample) continue;
        const sampleT = this._resolveSampleTimeSec(sample, batchTsUs, receiptSec);
        if (sampleT > latestClockSec) latestClockSec = sampleT;

        if (sample.stable !== true) {
          this._closeActiveBlinkObsSeg();
          this.blinkStable = false;
          this.prevBlinkDetected = false;
          this.lastBlinkGapAnchorSec = null;
          this.lastBlinkSampleT = null;
          continue;
        }

        // Ignore out-of-order blink samples
        if (this.lastBlinkSampleT !== null && sampleT < this.lastBlinkSampleT - 0.001) {
          continue;
        }

        // Break blink continuity across missing-signal gaps > maxBlinkSampleGapSec
        if (
          this.lastBlinkSampleT !== null &&
          sampleT - this.lastBlinkSampleT > this.maxBlinkSampleGapSec
        ) {
          this._closeActiveBlinkObsSeg();
          this.prevBlinkDetected = false;
          this.lastBlinkGapAnchorSec = sampleT;
        }

        if (!this._activeBlinkObsSeg) {
          this._activeBlinkObsSeg = { start: sampleT, end: sampleT };
        } else {
          this._activeBlinkObsSeg.end = Math.max(this._activeBlinkObsSeg.end, sampleT);
        }

        this.blinkStable = true;
        this.lastValidBlinkT = sampleT;
        if (this.blinkTrackingStartedSec === null) {
          this.blinkTrackingStartedSec = sampleT;
        }
        if (this.lastBlinkGapAnchorSec === null) {
          this.lastBlinkGapAnchorSec = sampleT;
        }
        latestStableBlinkT = sampleT;

        const detected = sample.detected === true;
        if (detected && !this.prevBlinkDetected) {
          if (this.lastBlinkGapAnchorSec !== null && sampleT > this.lastBlinkGapAnchorSec) {
            const gap = +(sampleT - this.lastBlinkGapAnchorSec).toFixed(2);
            if (gap >= this.blinkGapThresholdSec) {
              this.blinkGaps.push({
                start: +this.lastBlinkGapAnchorSec.toFixed(2),
                end: +sampleT.toFixed(2),
                durationSec: gap,
              });
            }
          }
          const recordedT = +sampleT.toFixed(2);
          if (!this.blinks.length || recordedT > this.blinks[this.blinks.length - 1] || sampleT > (this.lastBlinkSec ?? -1)) {
            this.blinks.push(recordedT);
            if (this.blinks.length > 600) this.blinks.shift();
          }
          this.lastBlinkSec = sampleT;
          this.lastBlinkGapAnchorSec = sampleT;
        }
        this.prevBlinkDetected = detected;
        this.lastBlinkSampleT = sampleT;
      }

      if (this.blinkStable && latestStableBlinkT !== null) {
        if (this.lastBlinkGapAnchorSec !== null) {
          this.currentBlinkGapSec = +Math.max(0, latestStableBlinkT - this.lastBlinkGapAnchorSec).toFixed(1);
        }
        const cutoff = Math.max(0, latestStableBlinkT - 60);
        const rollingObs = this._getBlinkObsStats(cutoff, latestStableBlinkT);
        if (rollingObs.maxContinuousSec >= 8.0 && rollingObs.totalSec >= 8.0) {
          const recentCount = this.blinks.filter((bt) => bt >= cutoff && bt <= latestStableBlinkT).length;
          this.blinkRatePerMin = Math.round((recentCount / rollingObs.totalSec) * 60);
        } else {
          this.blinkRatePerMin = null;
        }
      } else if (!this.blinkStable) {
        this.currentBlinkGapSec = 0;
      }
    }

    // Expire any other signal streams that have gone stale relative to latestClockSec
    this._expireStaleSignals(latestClockSec);

    // 4. Overall State Resolution (Honest Calibration Gate)
    if (!this.pulseStable && !this.breathStable) {
      this.state = 'calibrating';
    } else if (this.state === 'calibrating') {
      this.state = 'calm';
    }

    if (this.state !== 'calibrating') {
      const pulseElevated =
        this.pulseStable &&
        this.pulseDeltaBpm !== null &&
        this.pulseDeltaBpm >= this.pulseDeltaThresholdBpm;
      const breathHeldFull = this.breathStable && this.rawBreathHoldSec >= this.breathHoldThresholdSec;
      const breathHeldEarly =
        this.breathStable && this.rawBreathHoldSec >= Math.min(3.0, this.breathHoldThresholdSec * 0.5);

      if (breathHeldFull) {
        this.state = 'tension';
      } else if (pulseElevated && breathHeldEarly) {
        this.state = 'tension';
        if (!this.activeHoldZone && this.flatStartSec !== null && this.lastStableTraceT !== null) {
          if (!this.activeTensionCue) {
            this.activeTensionCue = {
              start: +this.flatStartSec.toFixed(1),
              end: +this.lastStableTraceT.toFixed(1),
              durationSec: +this.rawBreathHoldSec.toFixed(1),
              peakPulseDeltaBpm: this.pulseDeltaBpm,
            };
          } else {
            this.activeTensionCue.end = +this.lastStableTraceT.toFixed(1);
            this.activeTensionCue.durationSec = +this.rawBreathHoldSec.toFixed(1);
            if (
              this.pulseDeltaBpm !== null &&
              (this.activeTensionCue.peakPulseDeltaBpm === null ||
                this.pulseDeltaBpm > this.activeTensionCue.peakPulseDeltaBpm)
            ) {
              this.activeTensionCue.peakPulseDeltaBpm = this.pulseDeltaBpm;
            }
          }
        }
      }
    }

    return this.getSnapshot(nowMs);
  }

  _evaluateBreathTrace(latestT, nowMs) {
    if (!this.breathStable || this.contiguousTraceSinceSec === null || this.upperTrace.length < 4) return;

    const contiguous = this.upperTrace.filter(
      (p) => p.stable === true && p.value !== null && !p.gap && p.t >= this.contiguousTraceSinceSec - 1e-6
    );
    if (contiguous.length < 4) return;

    const winStart = latestT - this.flatlineWindowSec;
    const recent = contiguous.filter((p) => p.t >= winStart - 1e-6);
    if (recent.length < 4) return;
    if (recent[recent.length - 1].t - recent[0].t < this.flatlineWindowSec * 0.5) return;

    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of recent) {
      if (p.value < minV) minV = p.value;
      if (p.value > maxV) maxV = p.value;
    }
    const range = maxV - minV;

    // Learn natural breathing amplitude when actively oscillating
    if (range > this.flatlineAmplitudeThreshold * 2.2) {
      this.normalBreathRange = this.normalBreathRange * 0.92 + range * 0.08;
    }

    const flatLimit = Math.max(
      this.flatlineAmplitudeThreshold,
      this.normalBreathRange * 0.2
    );

    // Check for sustained smooth exhale descent when currently holding or in tension
    if (this.state === 'tension' || this.rawBreathHoldSec >= 2.0) {
      const exhaleCleared = this._detectLiveExhaleDescent(latestT, contiguous);
      if (exhaleCleared) {
        this._clearTension('live_exhale', latestT, nowMs);
        return;
      }
    }

    if (range <= flatLimit) {
      this.nonFlatSinceSec = null;
      if (this.flatStartSec === null) {
        this.flatStartSec = recent[0].t;
      }
      // Compare UNROUNDED duration against 6.0s threshold
      const rawHoldSec = Math.max(0, latestT - this.flatStartSec);
      this.rawBreathHoldSec = rawHoldSec;
      this.breathHoldSec = +rawHoldSec.toFixed(1);

      if (rawHoldSec >= this.breathHoldThresholdSec) {
        this.state = 'tension';
        // Promote any early tension cue into a full >=6s breath-hold zone
        if (this.activeTensionCue) {
          this.activeTensionCue = null;
        }
        if (!this.activeHoldZone) {
          this.activeHoldZone = {
            start: +this.flatStartSec.toFixed(1),
            end: +latestT.toFixed(1),
            durationSec: this.breathHoldSec,
          };
        } else {
          this.activeHoldZone.end = +latestT.toFixed(1);
          this.activeHoldZone.durationSec = this.breathHoldSec;
        }
      } else if (this.activeTensionCue) {
        this.activeTensionCue.end = +latestT.toFixed(1);
        this.activeTensionCue.durationSec = this.breathHoldSec;
      }
    } else {
      // Trace is no longer flat: close active tension cleanly without fabricating live_exhale
      if (this.state === 'tension') {
        if (this.nonFlatSinceSec === null) {
          this.nonFlatSinceSec = latestT;
        }
        const nonFlatElapsed = latestT - this.nonFlatSinceSec;
        if (nonFlatElapsed >= 1.2) {
          this._closeTensionWithoutExhale('breath_resumed', latestT);
        }
      } else {
        this.flatStartSec = null;
        this.nonFlatSinceSec = null;
        this.breathHoldSec = 0;
        this.rawBreathHoldSec = 0;
        this.activeTensionCue = null;
      }
    }
  }

  _detectLiveExhaleDescent(latestT, contiguousPoints) {
    const source = Array.isArray(contiguousPoints) ? contiguousPoints : this.upperTrace;
    const winStart = latestT - 2.4;
    const rawPts = source.filter(
      (p) => p && p.stable === true && !p.gap && typeof p.value === 'number' && Number.isFinite(p.value) && p.t >= winStart - 1e-6
    );
    if (rawPts.length < 3) return false;

    // Keep only the trailing segment with no internal step gaps > maxExhaleStepGapSec
    let segStart = 0;
    for (let i = rawPts.length - 1; i > 0; i--) {
      if (rawPts[i].t - rawPts[i - 1].t > this.maxExhaleStepGapSec) {
        segStart = i;
        break;
      }
    }
    const pts = rawPts.slice(segStart);
    if (pts.length < 3) return false;

    const minDur = Math.max(0.5, this.exhaleMinDurationSec);
    const requiredDrop = Math.max(0.20, this.exhaleMinDrop, this.normalBreathRange * 0.22);
    const last = pts[pts.length - 1];

    // Scan candidate trailing onset windows [onsetIdx .. end] so jittered flat plateaus
    // preceding a genuine smooth descent never mask the onset, while sample-rate-invariant
    // elapsed-time checks accept 4-step and 36-step smooth drops identically and reject single-point step jumps.
    for (let onsetIdx = 0; onsetIdx <= pts.length - 3; onsetIdx++) {
      const descent = pts.slice(onsetIdx);
      const first = descent[0];
      const dt = last.t - first.t;
      if (dt < minDur) break;

      const drop = first.value - last.value;
      if (drop < requiredDrop) continue;
      const slope = (last.value - first.value) / dt;
      if (slope > this.exhaleSlopeThreshold) continue;

      let upwardSteps = 0;
      let totalUpwardRebound = 0;
      let maxSingleStepDrop = 0;
      let minValInDescent = first.value;
      let gapExceeded = false;

      for (let i = 1; i < descent.length; i++) {
        const stepDt = descent[i].t - descent[i - 1].t;
        if (stepDt > this.maxExhaleStepGapSec) {
          gapExceeded = true;
          break;
        }
        const stepDelta = descent[i].value - descent[i - 1].value;
        if (stepDelta > 0.04) upwardSteps += 1;
        if (stepDelta > 0) totalUpwardRebound += stepDelta;
        const stepDrop = -stepDelta;
        if (stepDrop > maxSingleStepDrop) maxSingleStepDrop = stepDrop;
        if (descent[i].value < minValInDescent) minValInDescent = descent[i].value;
      }

      if (gapExceeded) continue;
      if (upwardSteps > 1) continue;
      if (totalUpwardRebound > drop * 0.22) continue;
      // Reject single-point step jumps (e.g. flat 0.30 -> single point -0.55)
      if (maxSingleStepDrop > drop * 0.55) continue;
      // Latest point must stay near bottom of descent (not rebounding strongly)
      if (last.value - minValInDescent > 0.045) continue;

      // Elapsed-time progression check: descent must progress across BOTH halves of [first.t, last.t]
      const interpAt = (targetT) => {
        for (let i = 1; i < descent.length; i++) {
          if (descent[i].t >= targetT) {
            const a = descent[i - 1];
            const b = descent[i];
            const span = Math.max(1e-6, b.t - a.t);
            const frac = Math.max(0, Math.min(1, (targetT - a.t) / span));
            return a.value + (b.value - a.value) * frac;
          }
        }
        return last.value;
      };
      const midVal = interpAt(first.t + dt * 0.5);
      const firstHalfDrop = first.value - midVal;
      const secondHalfDrop = midVal - last.value;
      if (firstHalfDrop < drop * 0.15 || secondHalfDrop < drop * 0.15) continue;

      // Active 10% -> 90% descent elapsed span must be >= 0.35s (blocks flat plateau + abrupt cliff jump)
      let t10 = null;
      let t90 = null;
      for (let i = 0; i < descent.length; i++) {
        const cumDrop = first.value - descent[i].value;
        if (t10 === null && cumDrop >= drop * 0.10) t10 = descent[i].t;
        if (t90 === null && cumDrop >= drop * 0.90) t90 = descent[i].t;
      }
      if (t10 === null || t90 === null || t90 - t10 < 0.35) continue;

      return true;
    }

    return false;
  }

  _closeTensionWithoutExhale(reason, tSec) {
    this._closeOpenHoldOrCue(reason, tSec);
    this.state = this.pulseStable || this.breathStable ? 'calm' : 'calibrating';
    this.flatStartSec = null;
    this.nonFlatSinceSec = null;
    this.breathHoldSec = 0;
    this.rawBreathHoldSec = 0;
  }

  _clearTension(reason, tSec, nowMs) {
    this._closeOpenHoldOrCue(reason, tSec);
    this.state = 'calm';
    this.flatStartSec = null;
    this.nonFlatSinceSec = null;
    this.breathHoldSec = 0;
    this.rawBreathHoldSec = 0;
    const evt = {
      t: +tSec.toFixed(1),
      reason,
      atMs: nowMs,
    };
    this.exhaleResets.push(evt);
    this.lastExhaleEvent = evt;
  }

  triggerKeyboardExhaleFallback(nowMs = Date.now()) {
    const tSec = this._elapsedSec(nowMs);
    this._clearTension('keyboard_fallback', tSec, nowMs);
    return this.getSnapshot(nowMs);
  }

  recordKeystroke(
    { wpm = null, isWrong = false, cursor = 0, acc = null, sprintStart = false, mode = null } = {},
    nowMs = Date.now()
  ) {
    if (sprintStart === true) {
      this.startSprint({ mode }, nowMs);
    } else if (mode === 'prose' || mode === 'code') {
      this.sprintMode = mode;
    }

    // Privacy: NEVER store raw typed characters — record timing, pre-input charIndex cursor, and error boolean only
    const tSec = +this._elapsedSec(nowMs).toFixed(2);
    const safeCursor =
      typeof cursor === 'number' && Number.isFinite(cursor) && cursor >= 0
        ? Math.floor(cursor)
        : 0;
    this.keystrokes.push({ t: tSec, wrong: !!isWrong, cursor: safeCursor });
    if (this.keystrokes.length > 2000) this.keystrokes.shift();

    if (typeof acc === 'number' && Number.isFinite(acc)) {
      this.lastAcc = +Math.max(0, Math.min(100, acc)).toFixed(1);
    }

    if (typeof wpm === 'number' && Number.isFinite(wpm) && wpm > 0) {
      this.wpmHistory.push({ t: tSec, wpm: Math.round(wpm) });
      if (this.wpmHistory.length > 2000) this.wpmHistory.shift();
    }

    if (isWrong) {
      this.typos.push({
        t: tSec,
        wpm: typeof wpm === 'number' && Number.isFinite(wpm) && wpm > 0 ? Math.round(wpm) : null,
        cursor: safeCursor,
      });
      if (this.typos.length > 500) this.typos.shift();
    }
  }

  _computeSettleSec(zoneStart, zoneEnd, pulseDeltaSamples) {
    const validPulse = pulseDeltaSamples.filter(
      (s) => s && typeof s.deltaBpm === 'number' && Number.isFinite(s.deltaBpm)
    );
    if (!validPulse.length) return null;
    let peakDuringHold = null;
    for (const s of validPulse) {
      if (s.t >= Math.max(0, zoneStart - 1.0) && s.t <= zoneEnd + 1.5) {
        if (peakDuringHold === null || s.deltaBpm > peakDuringHold) {
          peakDuringHold = s.deltaBpm;
        }
      }
    }
    if (peakDuringHold === null || peakDuringHold <= 2.5) return null;

    const postSamples = validPulse.filter((s) => s.t > zoneEnd && s.t <= zoneEnd + 12.0);
    if (!postSamples.length) return null;

    const settleTarget = Math.min(3.0, peakDuringHold * 0.45);
    const settled = postSamples.find((s) => s.deltaBpm <= settleTarget);
    if (settled) {
      return +Math.max(0.1, settled.t - zoneEnd).toFixed(1);
    }

    let lowest = postSamples[0];
    for (const s of postSamples) {
      if (s.deltaBpm < lowest.deltaBpm) lowest = s;
    }
    if (peakDuringHold - lowest.deltaBpm >= 1.5) {
      return +Math.max(0.1, lowest.t - zoneEnd).toFixed(1);
    }
    return null;
  }

  buildReplaySummary(nowMs = null) {
    const base = this.completedSprintSummary
      ? cloneJson(this.completedSprintSummary)
      : this._computeReplaySummary(nowMs);
    const immutableSprint = this.completedSprintSummary
      ? cloneJson(this.completedSprintSummary)
      : this.lastCompletedSprint
        ? cloneJson(this.lastCompletedSprint)
        : null;
    return {
      ...base,
      sprint: immutableSprint,
      sessionTelemetry: this.sessionCameraEverUsed ? { ...this.sdkTelemetry } : null,
    };
  }

  _computeReplaySummary(nowMs = null) {
    const originSec = this.sprintStartedSec !== null ? this.sprintStartedSec : 0;
    const endCapSec = this.sprintEndedSec !== null ? this.sprintEndedSec + 0.001 : Infinity;
    const rebase = (t) => +Math.max(0, t - originSec).toFixed(2);
    const inWindow = (t) => t >= originSec - 0.05 && t <= endCapSec;

    let wpmSamples = this.wpmHistory
      .filter((p) => inWindow(p.t))
      .map((p) => ({ t: rebase(p.t), wpm: p.wpm }));
    if (this.clientWpmFallback.length > wpmSamples.length) {
      wpmSamples = this.clientWpmFallback.map((p) => ({ t: p.t, wpm: p.wpm }));
    }

    // Preserve explicit null segment breaks (including terminal breaks at sprint end) in pulse history & delta series
    const rawPulseSlice = this.pulseHistory.filter((p) => inWindow(p.t));
    const rebasedPulseHistory = [];
    for (const p of rawPulseSlice) {
      if (p.gap === true || p.delta === null || !Number.isFinite(p.delta)) {
        if (rebasedPulseHistory.length > 0 && rebasedPulseHistory[rebasedPulseHistory.length - 1].delta !== null) {
          rebasedPulseHistory.push({ t: rebase(p.t), bpm: null, delta: null, confidence: null, gap: true });
        }
      } else {
        rebasedPulseHistory.push({
          t: rebase(p.t),
          bpm: p.bpm,
          delta: p.delta,
          confidence: p.confidence,
        });
      }
    }
    const pulseDeltaSamples = rebasedPulseHistory.map((p) => ({
      t: p.t,
      deltaBpm: p.delta,
      ...(p.delta === null ? { gap: true } : {}),
    }));
    const validPulseSamples = pulseDeltaSamples.filter(
      (p) => typeof p.deltaBpm === 'number' && Number.isFinite(p.deltaBpm)
    );

    // Strictly stable upperTrace points while preserving explicit null segment breaks through decimation
    const rawBreathSlice = this.upperTrace.filter((p) => inWindow(p.t) && (p.stable === true || p.gap === true || p.value === null));
    const breathTrace = decimateSeriesWithBreaks(rawBreathSlice, 320, 'value').map((p) => ({
      t: rebase(p.t),
      value: p.value === null || p.gap === true ? null : +p.value.toFixed(4),
    }));
    const validBreathPoints = breathTrace.filter((p) => typeof p.value === 'number' && Number.isFinite(p.value));

    // Privacy: zero raw typed characters in exported typos
    let typos = this.typos
      .filter((tp) => inWindow(tp.t))
      .map((tp) => ({
        t: rebase(tp.t),
        wpm: tp.wpm,
        cursor: tp.cursor ?? 0,
      }));
    if (this.clientTyposFallback.length > typos.length) {
      typos = this.clientTyposFallback.map((tp) => ({
        t: tp.t,
        wpm: tp.wpm ?? null,
        cursor: tp.cursor ?? 0,
      }));
    }

    const blinks = this.blinks.filter((bt) => inWindow(bt)).map((bt) => rebase(bt));

    const blinkGaps = [];
    for (const g of this.blinkGaps) {
      if (g.end < originSec || g.start > endCapSec) continue;
      const gStart = Math.max(originSec, g.start);
      const gEnd = this.sprintEndedSec !== null ? Math.min(this.sprintEndedSec, g.end) : g.end;
      const dur = +Math.max(0, gEnd - gStart).toFixed(2);
      if (dur >= this.blinkGapThresholdSec) {
        blinkGaps.push({
          start: rebase(gStart),
          end: rebase(gEnd),
          durationSec: dur,
        });
      }
    }

    const allRawHolds = [...this.holdZones];
    if (this.activeHoldZone) {
      allRawHolds.push({ ...this.activeHoldZone, clearedBy: null });
    }
    const holdZones = [];
    for (const hold of allRawHolds) {
      if (hold.end < originSec || hold.start > endCapSec) continue;
      const hStart = Math.max(originSec, hold.start);
      const hEnd = this.sprintEndedSec !== null ? Math.min(this.sprintEndedSec, hold.end) : hold.end;
      const start = +Math.max(0, hStart - originSec).toFixed(1);
      const end = +Math.max(start, hEnd - originSec).toFixed(1);
      const durationSec = +Math.max(0, end - start).toFixed(1);
      const clearedBy = hold.clearedBy ?? null;
      const settleSec = clearedBy ? this._computeSettleSec(start, end, validPulseSamples) : null;
      holdZones.push({ start, end, durationSec, clearedBy, settleSec });
    }

    const allRawCues = [...this.tensionCues];
    if (this.activeTensionCue) {
      allRawCues.push({ ...this.activeTensionCue, clearedBy: null });
    }
    const tensionCues = [];
    for (const cue of allRawCues) {
      if (cue.end < originSec || cue.start > endCapSec) continue;
      const cStart = Math.max(originSec, cue.start);
      const cEnd = this.sprintEndedSec !== null ? Math.min(this.sprintEndedSec, cue.end) : cue.end;
      const start = +Math.max(0, cStart - originSec).toFixed(1);
      const end = +Math.max(start, cEnd - originSec).toFixed(1);
      const durationSec = +Math.max(0, end - start).toFixed(1);
      tensionCues.push({
        start,
        end,
        durationSec,
        peakPulseDeltaBpm: cue.peakPulseDeltaBpm ?? null,
        clearedBy: cue.clearedBy ?? null,
      });
    }

    const exhaleResets = this.exhaleResets
      .filter((e) => inWindow(e.t))
      .map((e) => ({ t: rebase(e.t), reason: e.reason, atMs: e.atMs }));

    let maxSampleT = 0;
    const trackMax = (val) => {
      if (typeof val === 'number' && Number.isFinite(val) && val > maxSampleT) maxSampleT = val;
    };
    if (wpmSamples.length) trackMax(wpmSamples[wpmSamples.length - 1].t);
    if (validPulseSamples.length) trackMax(validPulseSamples[validPulseSamples.length - 1].t);
    if (validBreathPoints.length) trackMax(validBreathPoints[validBreathPoints.length - 1].t);
    if (typos.length) trackMax(typos[typos.length - 1].t);
    if (blinks.length) trackMax(blinks[blinks.length - 1]);
    for (const h of holdZones) trackMax(h.end);
    for (const c of tensionCues) trackMax(c.end);
    for (const g of blinkGaps) trackMax(g.end);

    let durationSec = 0;
    if (this.sprintDurationSec !== null) {
      durationSec = this.sprintDurationSec;
    } else if (this.sprintEndedSec !== null) {
      durationSec = +Math.max(maxSampleT, this.sprintEndedSec - originSec).toFixed(1);
    } else if (maxSampleT > 0) {
      durationSec = +maxSampleT.toFixed(1);
    } else if (nowMs !== null) {
      durationSec = +Math.max(0, this._elapsedSec(nowMs) - originSec).toFixed(1);
    }

    // Bound open blink gaps strictly to continuous valid observation (never extend into SDK silence)
    const refEndAbsolute =
      this.sprintEndedSec !== null
        ? this.sprintEndedSec
        : nowMs !== null
          ? this._elapsedSec(nowMs)
          : originSec + durationSec;
    const blinkStillFresh =
      this.blinkStable &&
      this.lastValidBlinkT !== null &&
      refEndAbsolute - this.lastValidBlinkT <= this.blinkStaleAfterSec;

    if (blinkStillFresh && this.lastBlinkGapAnchorSec !== null && this.lastValidBlinkT !== null) {
      const gapOrigin = Math.max(originSec, this.lastBlinkGapAnchorSec);
      const boundedEndAbs = Math.min(endCapSec, this.lastValidBlinkT);
      const gapStartRel = rebase(gapOrigin);
      const gapEndRel = rebase(boundedEndAbs);
      const openDur = +Math.max(0, gapEndRel - gapStartRel).toFixed(2);
      if (
        openDur >= this.blinkGapThresholdSec &&
        !blinkGaps.some((g) => Math.abs(g.start - gapStartRel) < 0.5)
      ) {
        blinkGaps.push({
          start: gapStartRel,
          end: gapEndRel,
          durationSec: openDur,
        });
      }
    }

    let peakPulseDeltaBpm = null;
    if (validPulseSamples.length > 0) {
      peakPulseDeltaBpm = validPulseSamples[0].deltaBpm;
      for (const s of validPulseSamples) {
        if (s.deltaBpm > peakPulseDeltaBpm) peakPulseDeltaBpm = s.deltaBpm;
      }
      peakPulseDeltaBpm = +peakPulseDeltaBpm.toFixed(1);
    }

    const keystrokesInWindow = this.keystrokes.filter((k) => inWindow(k.t));
    const finalWpm =
      this.sprintFinalWpm !== null
        ? this.sprintFinalWpm
        : wpmSamples.length > 0
          ? wpmSamples[wpmSamples.length - 1].wpm
          : null;

    let finalAcc = this.sprintFinalAcc;
    if (finalAcc === null) {
      if (this.lastAcc !== null) {
        finalAcc = this.lastAcc;
      } else if (keystrokesInWindow.length > 0) {
        const wrongCount = keystrokesInWindow.filter((k) => k.wrong).length;
        finalAcc = +Math.max(0, ((keystrokesInWindow.length - wrongCount) / keystrokesInWindow.length) * 100).toFixed(1);
      }
    }

    // Strictly isolate cameraUsed to the current sprint window (never inherit from a prior closed session)
    const cameraUsed = Boolean(
      this.sprintCameraUsed ||
        this.cameraActive ||
        validPulseSamples.length > 0 ||
        validBreathPoints.length > 0 ||
        blinks.length > 0 ||
        holdZones.length > 0 ||
        tensionCues.length > 0
    );

    const restingBaseBpm = cameraUsed ? this.baselineBpm : null;

    // Gate sprint blinkRatePerMin strictly BEFORE rounding (exact float < 8.0 -> null)
    // AND require at least one uninterrupted valid observation span >= 8.0s (disjoint 4s+4s -> null; zero rolling fallback).
    const blinkObsStats = this._getBlinkObsStats(originSec, endCapSec);
    const rawValidBlinkObsSec = blinkObsStats.totalSec;
    const rawMaxContinuousBlinkObsSec = blinkObsStats.maxContinuousSec;
    const validBlinkObsSec = +rawValidBlinkObsSec.toFixed(3);
    const maxContinuousBlinkObsSec = +rawMaxContinuousBlinkObsSec.toFixed(3);
    let blinkRatePerMin = null;
    if (cameraUsed && blinks.length > 0 && rawMaxContinuousBlinkObsSec >= 8.0 && rawValidBlinkObsSec >= 8.0) {
      blinkRatePerMin = +((blinks.length / rawValidBlinkObsSec) * 60).toFixed(1);
    }

    // Compute contiguous valid breath coverage duration across the sprint
    let breathValidCoverageSec = 0;
    let segStartT = null;
    let prevValidT = null;
    for (const pt of breathTrace) {
      if (pt.value === null) {
        if (segStartT !== null && prevValidT !== null) {
          breathValidCoverageSec += Math.max(0, prevValidT - segStartT);
        }
        segStartT = null;
        prevValidT = null;
      } else {
        if (prevValidT !== null && pt.t - prevValidT > this.maxTraceGapSec) {
          breathValidCoverageSec += Math.max(0, prevValidT - segStartT);
          segStartT = pt.t;
        } else if (segStartT === null) {
          segStartT = pt.t;
        }
        prevValidT = pt.t;
      }
    }
    if (segStartT !== null && prevValidT !== null) {
      breathValidCoverageSec += Math.max(0, prevValidT - segStartT);
    }
    breathValidCoverageSec = +breathValidCoverageSec.toFixed(2);
    const breathValidCoverageRatio =
      durationSec > 0 ? +Math.min(1, breathValidCoverageSec / durationSec).toFixed(3) : 0;

    // Timing-sequence lead-time stats across breath-hold zones and typos
    const leadTimes = [];
    let primaryHold = null;
    let primaryFirstTypo = null;
    let typosDuringHolds = 0;

    for (const tp of typos) {
      if (holdZones.some((h) => tp.t >= h.start && tp.t <= h.end)) {
        typosDuringHolds += 1;
      }
    }

    for (const hold of holdZones) {
      const firstTypoInHold = typos.find(
        (tp) => tp.t >= hold.start && tp.t <= hold.end
      );
      if (firstTypoInHold) {
        const lead = +Math.max(0, firstTypoInHold.t - hold.start).toFixed(1);
        leadTimes.push(lead);
        if (!primaryHold) {
          primaryHold = hold;
          primaryFirstTypo = firstTypoInHold;
        }
      }
    }
    if (!primaryHold && holdZones.length > 0) {
      primaryHold = holdZones.reduce((best, cur) =>
        cur.durationSec > best.durationSec ? cur : best
      );
    }

    let primaryPulsePeakSec = null;
    let primaryPulsePeakDeltaBpm = null;
    if (primaryHold && validPulseSamples.length > 0) {
      for (const s of validPulseSamples) {
        if (s.t >= primaryHold.start && s.t <= primaryHold.end) {
          if (primaryPulsePeakDeltaBpm === null || s.deltaBpm > primaryPulsePeakDeltaBpm) {
            primaryPulsePeakDeltaBpm = s.deltaBpm;
            primaryPulsePeakSec = s.t;
          }
        }
      }
    }

    const leadTimeSec = leadTimes.length > 0 ? leadTimes[0] : null;
    const timingSequence = {
      leadTimeSec,
      minLeadSec: leadTimes.length > 0 ? Math.min(...leadTimes) : null,
      maxLeadSec: leadTimes.length > 0 ? Math.max(...leadTimes) : null,
      matchedHolds: leadTimes.length,
      totalHolds: holdZones.length,
      totalTensionCues: tensionCues.length,
      totalTypos: typos.length,
      typosDuringHolds,
      primaryHoldStartSec: primaryHold ? primaryHold.start : null,
      primaryFirstTypoSec: primaryFirstTypo ? primaryFirstTypo.t : null,
      primaryPulsePeakSec,
      primaryPulsePeakDeltaBpm:
        primaryPulsePeakDeltaBpm !== null ? +primaryPulsePeakDeltaBpm.toFixed(1) : null,
      // Populate primaryExhaleSec ONLY from a live_exhale clearance (never from camera_stopped/signal_lost)
      primaryExhaleSec: primaryHold && primaryHold.clearedBy === 'live_exhale' ? primaryHold.end : null,
      primarySettleSec:
        primaryHold && (primaryHold.clearedBy === 'live_exhale' || primaryHold.clearedBy === 'keyboard_fallback')
          ? primaryHold.settleSec
          : null,
    };

    return {
      app: 'KeyCadence',
      mode: this.sprintMode || 'prose',
      cameraUsed,
      telemetryEnabled: false,
      rawVideoStored: false,
      rawTextStored: false,
      durationSec,
      restingBaseBpm,
      peakPulseDeltaBpm: cameraUsed ? peakPulseDeltaBpm : null,
      finalWpm,
      finalAcc,
      errorCount: typos.length,
      blinkRatePerMin,
      validBlinkObsSec,
      maxContinuousBlinkObsSec,
      breathValidCoverageSec,
      breathValidCoverageRatio,
      breathHoldThresholdSec: this.breathHoldThresholdSec,
      timingSequenceLeadSec: leadTimeSec,
      timingSequence,
      sdkTelemetry: cameraUsed ? { ...this.sdkTelemetry } : null,
      wpmSamples,
      pulseDeltaSamples,
      breathTrace,
      holdZones,
      tensionCues,
      exhaleResets,
      typos,
      blinks,
      blinkGaps,
      pulseHistory: rebasedPulseHistory,
      wpmHistory: wpmSamples,
      upperTrace: breathTrace,
    };
  }

  getSnapshot(nowMs = Date.now()) {
    const elapsedSec = this._elapsedSec(nowMs);
    this._checkSustainedLowFps(nowMs);
    this._expireStaleSignals(elapsedSec);

    const pulseWarmupSecElapsed = this.cameraActive
      ? Math.min(this.pulseWarmupSec, +elapsedSec.toFixed(1))
      : 0;
    const breathWarmupSecElapsed = this.cameraActive
      ? Math.min(this.breathWarmupSec, +elapsedSec.toFixed(1))
      : 0;

    const latestTraceT = this.upperTrace.length
      ? this.upperTrace[this.upperTrace.length - 1].t
      : elapsedSec;
    const horizonCutoff = Math.max(0, latestTraceT - 15.0);
    const recentUpperTrace = this.breathStable
      ? decimateSeriesWithBreaks(
          this.upperTrace.filter((p) => p.t >= horizonCutoff && (p.stable === true || p.gap === true || p.value === null)),
          180,
          'value'
        ).map((p) => ({
          t: p.t,
          value: p.value === null || p.gap === true ? null : p.value,
          ...(p.value === null || p.gap === true ? { gap: true } : { stable: true }),
        }))
      : [];
    const latestPreviewT = this.upperTracePreview.length
      ? this.upperTracePreview[this.upperTracePreview.length - 1].t
      : elapsedSec;
    const previewCutoff = Math.max(0, latestPreviewT - 15.0);
    const recentUpperTracePreview =
      this.cameraActive && !this.breathStable && this.rawFramingStatus === 'ok' && this.upperTracePreview.length > 0
        ? decimateSeries(
            this.upperTracePreview.filter((p) => p.t >= previewCutoff),
            120
          ).map((p) => ({
            t: p.t,
            value: p.value,
            calibrating: true,
          }))
        : [];
    const recentPulse = this.pulseStable
      ? this.pulseHistory
          .filter((p) => p.t >= Math.max(0, elapsedSec - 18.0))
          .map((p) => ({
            t: p.t,
            delta: p.delta === null || p.gap === true ? null : p.delta,
            ...(p.delta === null || p.gap === true ? { gap: true } : {}),
          }))
      : [];
    const recentBlinks = this.blinkStable
      ? this.blinks.filter((bt) => bt >= Math.max(0, elapsedSec - 18.0))
      : [];
    const recentKeystrokes = this.keystrokes
      .filter((k) => k.t >= Math.max(0, elapsedSec - 18.0))
      .map((k) => ({ t: k.t, wrong: k.wrong }));

    return {
      cameraState: this.cameraState,
      cameraActive: this.cameraActive,
      cameraError: this.cameraError ? { ...this.cameraError } : null,
      state: this.state,
      elapsedSec: +elapsedSec.toFixed(2),
      activeHoldStartSec: this.activeHoldZone
        ? this.activeHoldZone.start
        : this.activeTensionCue
          ? this.activeTensionCue.start
          : this.flatStartSec !== null
            ? +this.flatStartSec.toFixed(2)
            : null,
      framing: { ...this.framing },
      fps: this.fps ? Math.round(this.fps) : null,
      breathHoldThresholdSec: this.breathHoldThresholdSec,
      calibration: {
        isCalibrating: this.cameraActive && this.state === 'calibrating',
        pulseStable: this.pulseStable,
        breathStable: this.breathStable,
        breathRateStable: this.breathRateStable,
        blinkStable: this.blinkStable,
        pulseWarmupTargetSec: this.pulseWarmupSec,
        breathWarmupTargetSec: this.breathWarmupSec,
        pulseWarmupElapsedSec: pulseWarmupSecElapsed,
        breathWarmupElapsedSec: breathWarmupSecElapsed,
      },
      vitals: {
        baselineBpm: this.pulseStable ? this.baselineBpm : null,
        currentPulseBpm: this.pulseStable ? this.currentPulseBpm : null,
        pulseDeltaBpm: this.pulseStable ? this.pulseDeltaBpm : null,
        pulseConfidence: this.pulseStable ? this.pulseConfidence : null,
        pulseElevated:
          this.pulseStable &&
          this.pulseDeltaBpm !== null &&
          this.pulseDeltaBpm >= this.pulseDeltaThresholdBpm,
        breathRateBpm: this.breathRateStable ? this.breathRateBpm : null,
        breathHoldSec: this.breathStable ? this.breathHoldSec : 0,
        blinkRatePerMin: this.blinkStable ? this.blinkRatePerMin : null,
        currentBlinkGapSec: this.blinkStable ? this.currentBlinkGapSec : 0,
      },
      sdkTelemetry: { ...this.sdkTelemetry },
      upperTrace: recentUpperTrace,
      upperTracePreview: recentUpperTracePreview,
      calibratingPreview: {
        active: recentUpperTracePreview.length > 0,
        calibrating: true,
        upperTracePreview: recentUpperTracePreview,
      },
      recentPulse,
      recentBlinks,
      recentKeystrokes,
      lastExhaleEvent: this.lastExhaleEvent,
      telemetryEnabled: false,
    };
  }
}

module.exports = {
  ComposureEngine,
  VALIDATION_GUIDANCE,
  UNUSABLE_FRAMING_CODES,
  SUSTAINED_LOW_FPS_CODE,
  DEFAULT_LOW_FPS_REVOKE_MS,
  ALLOWED_BREATH_HOLD_THRESHOLDS,
  mapValidationCode,
};
