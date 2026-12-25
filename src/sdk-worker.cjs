'use strict';

const fs = require('fs');
const path = require('path');

// Unavailable SmartSpectra MetricType IDs (3..7) must NEVER be requested.
const UNAVAILABLE_METRIC_IDS = Object.freeze([3, 4, 5, 6, 7]);
// Supported packed RGB/BGR pixel formats for BMP encoding (kRGB=0, kBGR=1, kRGBA=2, kBGRA=3).
// Planar/YUV formats (kNV12=4, kNV21=5, kYUYV=6) are explicitly rejected.
const SUPPORTED_BMP_PIXEL_FORMATS = Object.freeze([0, 1, 2, 3]);
// Fatal SmartSpectraErrorCode values that terminate or invalidate a live session.
// Includes 14 = kSustainedLowFrameRate (distinct from ValidationCode 14 = kFaceTooFar).
const FATAL_SDK_ERROR_CODES = Object.freeze([2, 3, 4, 7, 8, 13, 14]);
// Default native capture profile: 640x480 @ 30fps (3x lower pixel load than 720p while keeping 30fps locked).
const DEFAULT_CAPTURE_WIDTH = 640;
const DEFAULT_CAPTURE_HEIGHT = 480;
const DEFAULT_CAPTURE_FPS = 30;
const MAX_SDK_INT32 = 2147483647;

function parseEnvFileForKey(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  const raw = fs.readFileSync(filePath, 'utf8');
  const candidates = ['PRESAGE_API_KEY', 'SMARTSPECTRA_API_KEY'];
  let fallback = '';
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (k === 'PRESAGE_API_KEY' && v) return v;
    if (!fallback && candidates.includes(k) && v) fallback = v;
  }
  return fallback;
}

/**
 * Loads PRESAGE_API_KEY strictly on the server/worker side:
 * 1) process.env.PRESAGE_API_KEY / SMARTSPECTRA_API_KEY
 * 2) repo-local .env
 * 3) optional fallback env file ONLY when local env var is unset
 */
function loadApiKey(options = {}) {
  const env = options.env || process.env;
  if (env.PRESAGE_API_KEY && env.PRESAGE_API_KEY.trim()) {
    return env.PRESAGE_API_KEY.trim();
  }
  if (env.SMARTSPECTRA_API_KEY && env.SMARTSPECTRA_API_KEY.trim()) {
    return env.SMARTSPECTRA_API_KEY.trim();
  }
  const localEnvPath = options.localEnvPath || path.join(__dirname, '..', '.env');
  const localVal = parseEnvFileForKey(localEnvPath);
  if (localVal) return localVal;

  const fallbackEnvPath =
    options.fallbackEnvPath !== undefined
      ? options.fallbackEnvPath
      : (env.SMARTSPECTRA_ENV_PATH || '');
  return parseEnvFileForKey(fallbackEnvPath);
}

function scrubSecret(input, secret) {
  if (typeof input !== 'string') return input;
  if (!secret || secret.length < 4) return input;
  return input.split(secret).join('[REDACTED_KEY]');
}

// Closed allowlist of public error codes allowed to cross worker IPC.
const PUBLIC_SDK_ERROR_CODES = Object.freeze([
  'SDK_AUTH_FAILED',
  'SDK_CAMERA_ERROR',
  'SDK_FATAL_ERROR',
  'SDK_SHUTDOWN_ERROR',
  'SDK_INTERNAL_ERROR',
]);
const PUBLIC_SDK_ERROR_CODE_SET = new Set(PUBLIC_SDK_ERROR_CODES);

// Strict allowlist of fixed public error messages so raw native SDK/OS strings
// (including arbitrary filesystem paths, raw err.code values, or dynamic numeric codes) NEVER cross IPC.
const SAFE_SDK_ERROR_MESSAGES = Object.freeze({
  0: 'No SDK error.',
  1: 'SmartSpectra SDK initialization failed.',
  2: 'SmartSpectra authentication failed. Verify PRESAGE_API_KEY.',
  3: 'Camera hardware could not be opened or is busy.',
  4: 'Camera stream stopped unexpectedly.',
  5: 'SmartSpectra frame processing encountered a recoverable error.',
  6: 'SmartSpectra session connection interrupted.',
  7: 'SmartSpectra session license or credit limit reached.',
  8: 'SmartSpectra encountered a fatal native runtime error.',
  9: 'Invalid SmartSpectra configuration.',
  10: 'Camera permission denied by operating system.',
  11: 'Requested camera device was not found.',
  12: 'Unsupported camera video format.',
  13: 'SmartSpectra session terminated due to a fatal system error.',
  14: 'Camera frame rate remained too low for reliable sensing.',
  SDK_AUTH_FAILED: 'SmartSpectra authentication failed. Verify PRESAGE_API_KEY.',
  SDK_CAMERA_ERROR: 'Camera hardware or video stream error occurred.',
  SDK_FATAL_ERROR: 'SmartSpectra encountered a fatal native runtime error.',
  SDK_SHUTDOWN_ERROR: 'Camera teardown failed; verify hardware status.',
  SDK_INTERNAL_ERROR: 'Local camera worker encountered an internal error.',
  SDK_LOAD_FAILED: 'SmartSpectra native SDK could not be loaded.',
  MISSING_API_KEY: 'PRESAGE_API_KEY is not configured in .env or environment.',
  PREVIOUS_STOP_FAILED: 'Previous camera session failed to release cleanly.',
  UNSUPPORTED_PIXEL_FORMAT: 'Unsupported camera video pixel format; corner mirror disabled for this stream.',
  METRICS_DECODE_ERROR: 'SmartSpectra metrics payload could not be decoded.',
  START_FAILED: 'Camera session could not be started.',
  STOP_FAILED: 'Camera teardown failed; verify hardware status.',
  STOP_ASYNC_FAILED: 'Camera stopAsync failed; verify hardware status.',
  DESTROY_FAILED: 'Camera destroy failed; verify hardware status.',
  CAMERA_LIST_FAILED: 'Could not enumerate local camera devices.',
  WORKER_COMMAND_ERROR: 'Camera worker command failed.',
});

/**
 * Maps ANY native SDK or OS error code strictly into the closed 5-value PUBLIC_SDK_ERROR_CODES enum.
 * Raw native string error codes (e.g. paths or OS messages) are NEVER forwarded over IPC.
 */
function mapSafePublicErrorCode(code, context = 'generic', fatal = false) {
  if (typeof code === 'string' && PUBLIC_SDK_ERROR_CODE_SET.has(code)) {
    return code;
  }
  const numCode =
    typeof code === 'number'
      ? code
      : typeof code === 'string' && /^-?\d+$/.test(code.trim())
        ? Number(code.trim())
        : NaN;

  if (Number.isInteger(numCode)) {
    if (numCode === 2 || numCode === 7) return 'SDK_AUTH_FAILED';
    if (numCode === 3 || numCode === 4 || numCode === 10 || numCode === 11 || numCode === 12 || numCode === 14) {
      return 'SDK_CAMERA_ERROR';
    }
    if (numCode === 8 || numCode === 13) return 'SDK_FATAL_ERROR';
    if (numCode === 0 || numCode === 1 || numCode === 5 || numCode === 6 || numCode === 9) {
      return fatal ? 'SDK_FATAL_ERROR' : 'SDK_INTERNAL_ERROR';
    }
  }

  if (typeof code === 'string') {
    if (code === 'MISSING_API_KEY') return 'SDK_AUTH_FAILED';
    if (
      code === 'UNSUPPORTED_PIXEL_FORMAT' ||
      code === 'CAMERA_LIST_FAILED' ||
      code === 'START_FAILED'
    ) {
      return 'SDK_CAMERA_ERROR';
    }
    if (code === 'SDK_LOAD_FAILED') return 'SDK_FATAL_ERROR';
    if (
      code === 'STOP_FAILED' ||
      code === 'STOP_ASYNC_FAILED' ||
      code === 'DESTROY_FAILED' ||
      code === 'PREVIOUS_STOP_FAILED'
    ) {
      return 'SDK_SHUTDOWN_ERROR';
    }
    if (code === 'METRICS_DECODE_ERROR' || code === 'WORKER_COMMAND_ERROR') {
      return 'SDK_INTERNAL_ERROR';
    }
  }

  if (context === 'stopAsync' || context === 'destroy' || context === 'shutdown') return 'SDK_SHUTDOWN_ERROR';
  if (context === 'start' || context === 'list-cameras') return 'SDK_CAMERA_ERROR';
  if (context === 'sdk_load') return 'SDK_FATAL_ERROR';
  if (context === 'sdk_error') return fatal ? 'SDK_FATAL_ERROR' : 'SDK_INTERNAL_ERROR';
  return 'SDK_INTERNAL_ERROR';
}

/**
 * Maps ANY native SDK or OS error strictly to a fixed static public message before IPC.
 * Raw native error strings, paths, and unknown dynamic numbers are NEVER interpolated.
 */
function mapSafePublicError(code, context = 'generic') {
  if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(SAFE_SDK_ERROR_MESSAGES, code)) {
    return SAFE_SDK_ERROR_MESSAGES[code];
  }
  const numCode =
    typeof code === 'number'
      ? code
      : typeof code === 'string' && /^-?\d+$/.test(code.trim())
        ? Number(code.trim())
        : NaN;
  if (Number.isInteger(numCode) && Object.prototype.hasOwnProperty.call(SAFE_SDK_ERROR_MESSAGES, numCode)) {
    return SAFE_SDK_ERROR_MESSAGES[numCode];
  }
  if (context === 'stopAsync') return SAFE_SDK_ERROR_MESSAGES.STOP_ASYNC_FAILED;
  if (context === 'destroy') return SAFE_SDK_ERROR_MESSAGES.DESTROY_FAILED;
  if (context === 'shutdown') return SAFE_SDK_ERROR_MESSAGES.SDK_SHUTDOWN_ERROR;
  if (context === 'start') return SAFE_SDK_ERROR_MESSAGES.START_FAILED;
  if (context === 'list-cameras') return SAFE_SDK_ERROR_MESSAGES.CAMERA_LIST_FAILED;
  if (context === 'metrics') return SAFE_SDK_ERROR_MESSAGES.METRICS_DECODE_ERROR;
  if (context === 'sdk_error') return 'SmartSpectra SDK reported an internal error.';
  return SAFE_SDK_ERROR_MESSAGES.SDK_INTERNAL_ERROR;
}

function mapSafePublicErrorPayload(rawCode, context = 'generic', fatal = false) {
  return {
    code: mapSafePublicErrorCode(rawCode, context, fatal),
    message: mapSafePublicError(rawCode, context),
  };
}

/**
 * Redacts both API secrets and local filesystem paths from error text.
 * Handles quoted and unquoted Windows drive, UNC, and POSIX paths (including /srv/... and multi-word spaced filenames).
 */
function redactErrorText(input, secret) {
  let out = scrubSecret(String(input || ''), secret);
  // 1. Quoted filesystem paths (Windows drive, UNC, and POSIX) including arbitrary spaces
  out = out.replace(/(["'])[A-Za-z]:[\\/][^"'\r\n]+\1/g, '$1[REDACTED_PATH]$1');
  out = out.replace(/(["'])\\\\[^"'\r\n]+\1/g, '$1[REDACTED_PATH]$1');
  out = out.replace(
    /(["'])\/(?:Users|home|var|tmp|opt|etc|mnt|private|Volumes|proc|sys|root|srv|data|app|workspace|media|run|usr|lib|bin)\/[^"'\r\n]+\1/g,
    '$1[REDACTED_PATH]$1'
  );
  // 2. Unquoted Windows backslash drive paths (multi-word spaced dirs & multi-word spaced filenames with extensions)
  out = out.replace(
    /[A-Za-z]:\\(?:[^\s"'`<>|;,)\]:\\/\r\n]+(?:(?<!\.[A-Za-z0-9]{1,8}) [^\s"'`<>|;,)\]:\\/\r\n]+)*\\)*(?:[^\s"'`<>|;,)\]:\\/\r\n]+(?:(?<!\.[A-Za-z0-9]{1,8}) [^\s"'`<>|;,)\]:\\/\r\n]+){0,6}\.[A-Za-z0-9]{1,8}|[^\s"'`<>|;,)\]:\\/\r\n]+)/g,
    '[REDACTED_PATH]'
  );
  // 3. Unquoted Windows forward-slash drive paths
  out = out.replace(
    /[A-Za-z]:\/(?:[^\s"'`<>|;,)\]:\\/\r\n]+(?:(?<!\.[A-Za-z0-9]{1,8}) [^\s"'`<>|;,)\]:\\/\r\n]+)*\/)*(?:[^\s"'`<>|;,)\]:\\/\r\n]+(?:(?<!\.[A-Za-z0-9]{1,8}) [^\s"'`<>|;,)\]:\\/\r\n]+){0,6}\.[A-Za-z0-9]{1,8}|[^\s"'`<>|;,)\]:\\/\r\n]+)/g,
    '[REDACTED_PATH]'
  );
  // 4. Unquoted Windows UNC paths (e.g. \\server\My Share\Some Folder\Project Secret Notes.txt)
  out = out.replace(
    /\\\\[^\s"'`<>|;,)\]:\\/\r\n]+\\(?:[^\s"'`<>|;,)\]:\\/\r\n]+(?:(?<!\.[A-Za-z0-9]{1,8}) [^\s"'`<>|;,)\]:\\/\r\n]+)*\\)*(?:[^\s"'`<>|;,)\]:\\/\r\n]+(?:(?<!\.[A-Za-z0-9]{1,8}) [^\s"'`<>|;,)\]:\\/\r\n]+){0,6}\.[A-Za-z0-9]{1,8}|[^\s"'`<>|;,)\]:\\/\r\n]+)/g,
    '[REDACTED_PATH]'
  );
  // 5. Unquoted POSIX absolute filesystem paths (including /srv/..., /home/..., /Users/... with multi-word spaced filenames)
  out = out.replace(
    /(?<![A-Za-z0-9._-])\/(?:Users|home|var|tmp|opt|etc|mnt|private|Volumes|proc|sys|root|srv|data|app|workspace|media|run|usr|lib|bin)\/(?:[^\s"'`<>|;,)\]:\\/\r\n]+(?:(?<!\.[A-Za-z0-9]{1,8}) [^\s"'`<>|;,)\]:\\/\r\n]+)*\/)*(?:[^\s"'`<>|;,)\]:\\/\r\n]+(?:(?<!\.[A-Za-z0-9]{1,8}) [^\s"'`<>|;,)\]:\\/\r\n]+){0,6}\.[A-Za-z0-9]{1,8}|[^\s"'`<>|;,)\]:\\/\r\n]+)/g,
    '[REDACTED_PATH]'
  );
  return out;
}

function isFatalSdkError(code, retryable) {
  if (code === 'SDK_AUTH_FAILED' || code === 'SDK_FATAL_ERROR' || code === 'SDK_SHUTDOWN_ERROR') {
    return true;
  }
  const numCode = typeof code === 'number' ? code : Number(code);
  if (Number.isFinite(numCode) && FATAL_SDK_ERROR_CODES.includes(numCode)) {
    return true;
  }
  return retryable === false;
}

/**
 * Normalizes SDK protobuf timestamps (number, bigint, or protobufjs Long) to
 * finite microseconds, or returns null when absent/invalid.
 */
function toTimestampUs(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  if (typeof val === 'bigint') {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  if (typeof val === 'object') {
    if (typeof val.toNumber === 'function') {
      const n = val.toNumber();
      return Number.isFinite(n) && n >= 0 ? n : null;
    }
    if (typeof val.toString === 'function') {
      const n = Number(val.toString());
      return Number.isFinite(n) && n >= 0 ? n : null;
    }
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

/**
 * Converts a decoded SmartSpectra Metrics protobuf object into a compact IPC payload
 * while preserving every real SDK sample timestamp (microseconds) and batch timestamp.
 * Raw warm-up breathing trace points (before breathing.stable === true) are isolated into
 * `upperTracePreview` with `calibrating: true` so they never mix with stable metrics.
 */
function compactDecodedMetrics(decoded, batchTimestampUs = null) {
  if (!decoded || typeof decoded !== 'object') return null;
  const rawUpperTrace =
    decoded.breathing && Array.isArray(decoded.breathing.upperTrace)
      ? decoded.breathing.upperTrace
      : [];
  const hasStableUpperTrace = rawUpperTrace.some((x) => x && x.stable === true);
  const upperTracePreview = !hasStableUpperTrace
    ? rawUpperTrace
        .filter(
          (x) =>
            x &&
            x.stable !== true &&
            typeof x.value === 'number' &&
            Number.isFinite(x.value)
        )
        .map((x) => ({
          value: x.value,
          calibrating: true,
          stable: false,
          timestampUs: toTimestampUs(x.timestamp),
        }))
    : [];

  return {
    batchTimestampUs: toTimestampUs(batchTimestampUs),
    cardio: decoded.cardio
      ? {
          pulseRate: (decoded.cardio.pulseRate || []).map((x) => ({
            value: x.value,
            confidence: x.confidence,
            stable: x.stable === true,
            timestampUs: toTimestampUs(x.timestamp),
          })),
        }
      : null,
    breathing: decoded.breathing
      ? {
          rate: (decoded.breathing.rate || []).map((x) => ({
            value: x.value,
            confidence: x.confidence,
            stable: x.stable === true,
            timestampUs: toTimestampUs(x.timestamp),
          })),
          upperTrace: rawUpperTrace.map((x) => ({
            value: x.value,
            stable: x.stable === true,
            timestampUs: toTimestampUs(x.timestamp),
          })),
        }
      : null,
    upperTracePreview,
    face: decoded.face
      ? {
          blinking: (decoded.face.blinking || []).map((x) => ({
            detected: x.detected === true,
            stable: x.stable === true,
            timestampUs: toTimestampUs(x.timestamp),
          })),
        }
      : null,
  };
}

/**
 * Parses SMARTSPECTRA_CAPTURE_WIDTH / HEIGHT / FPS into SDK-compatible capture options.
 * Matches @smartspectra/node-sdk@3.5.0 normalizeCameraOptions (paired width/height, integer fps, no deviceIndex).
 */
function buildCameraCaptureOptions(env = process.env) {
  const src = env && typeof env === 'object' ? env : {};
  const parseNonNegInt = (raw, fallback) => {
    if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
    const trimmed = String(raw).trim();
    if (!/^\d+$/.test(trimmed)) return fallback;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n >= 0 && n <= MAX_SDK_INT32 ? n : fallback;
  };

  let width = parseNonNegInt(src.SMARTSPECTRA_CAPTURE_WIDTH, DEFAULT_CAPTURE_WIDTH);
  let height = parseNonNegInt(src.SMARTSPECTRA_CAPTURE_HEIGHT, DEFAULT_CAPTURE_HEIGHT);
  const fps = parseNonNegInt(src.SMARTSPECTRA_CAPTURE_FPS, DEFAULT_CAPTURE_FPS);

  // SDK requires width and height to be specified together (or both 0 for SDK default).
  if (Boolean(width) !== Boolean(height)) {
    width = 0;
    height = 0;
  }

  return { width, height, fps };
}

/**
 * Configures the SDK camera input using @smartspectra/node-sdk@3.5.0:
 *   useCamera(selection: CameraSelection, options?: Omit<CameraOptions, 'deviceIndex'>)
 * Safely falls back to selection-only `useCamera(selection)` if an older/mock SDK rejects capture options.
 */
function applyCameraSelection(instance, selection, captureOptions) {
  const hasOptions =
    captureOptions &&
    typeof captureOptions === 'object' &&
    (captureOptions.width > 0 || captureOptions.height > 0 || captureOptions.fps > 0);

  if (!hasOptions) {
    instance.useCamera(selection);
    return { appliedOptions: null, fallback: false };
  }

  const normalized = {
    width: captureOptions.width,
    height: captureOptions.height,
    fps: captureOptions.fps,
  };
  try {
    instance.useCamera(selection, normalized);
    return { appliedOptions: normalized, fallback: false };
  } catch (_) {
    instance.useCamera(selection);
    return { appliedOptions: null, fallback: true };
  }
}

function shouldEncodeMirrorFrame(mirrorVisible, nowMs, lastFrameEmitMs, minIntervalMs = 200) {
  return mirrorVisible === true && nowMs - lastFrameEmitMs >= minIntervalMs;
}

/**
 * Constructs validated SmartSpectraSDK constructor options:
 * - enableTelemetry: false (hardcoded privacy guardrail)
 * - ONLY valid breathingMetrics + cardioMetrics + faceMetrics (zero unavailable IDs 3..7)
 */
function buildSdkConfig(apiKey, sdkPkg) {
  const breathing = Array.isArray(sdkPkg && sdkPkg.breathingMetrics)
    ? sdkPkg.breathingMetrics
    : [0, 1, 2];
  const cardio = Array.isArray(sdkPkg && sdkPkg.cardioMetrics)
    ? sdkPkg.cardioMetrics
    : [15, 16, 17];
  const face = Array.isArray(sdkPkg && sdkPkg.faceMetrics)
    ? sdkPkg.faceMetrics
    : [11, 12, 13, 14];

  const requestedMetrics = [...breathing, ...cardio, ...face].filter(
    (id) => !UNAVAILABLE_METRIC_IDS.includes(id)
  );

  for (const forbidden of UNAVAILABLE_METRIC_IDS) {
    if (requestedMetrics.includes(forbidden)) {
      throw new Error(`Refusing unavailable metric ID: ${forbidden}`);
    }
  }

  return {
    apiKey: apiKey || '',
    requestedMetrics,
    enableTelemetry: false,
    enableAccumulatedOutput: false,
    logLevel:
      sdkPkg && sdkPkg.SmartSpectraLogLevel
        ? sdkPkg.SmartSpectraLogLevel.kWarning
        : 2,
  };
}

/**
 * Pure-JS zero-dependency downsampler & horizontal mirror -> 24-bit BMP data URI.
 * Used to mirror videoOutput frames at ~10 fps (160x90) over local SSE with zero camera contention.
 * Strictly supports packed RGB/BGR/RGBA/BGRA (PixelFormat 0..3).
 * Explicitly rejects planar/YUV PixelFormat values 4 (kNV12), 5 (kNV21), 6 (kYUYV), or unknown codes.
 */
function encodeDownsampledMirroredBmp(
  buf,
  width,
  height,
  stride,
  pixelFormat = 0,
  targetW = 160,
  targetH = 90
) {
  if (!Buffer.isBuffer(buf) || width <= 0 || height <= 0 || targetW <= 0 || targetH <= 0) {
    return null;
  }
  if (!Number.isInteger(pixelFormat) || !SUPPORTED_BMP_PIXEL_FORMATS.includes(pixelFormat)) {
    return null;
  }

  const bytesPerPx = pixelFormat === 2 || pixelFormat === 3 ? 4 : 3;
  const effectiveStride = stride && stride >= width * bytesPerPx ? stride : width * bytesPerPx;
  const minRequiredBytes = (height - 1) * effectiveStride + width * bytesPerPx;
  if (buf.length < minRequiredBytes) {
    return null;
  }

  const rowSize = Math.ceil((targetW * 3) / 4) * 4;
  const pixelDataSize = rowSize * targetH;
  const fileSize = 54 + pixelDataSize;
  const bmp = Buffer.alloc(fileSize);

  // BITMAPFILEHEADER (14 bytes)
  bmp.write('BM', 0, 2, 'ascii');
  bmp.writeUInt32LE(fileSize, 2);
  bmp.writeUInt32LE(54, 10);

  // BITMAPINFOHEADER (40 bytes)
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(targetW, 18);
  bmp.writeInt32LE(targetH, 22); // positive = bottom-up DIB
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(0, 30); // BI_RGB
  bmp.writeUInt32LE(pixelDataSize, 34);

  const isBgr = pixelFormat === 1 || pixelFormat === 3;

  for (let dy = 0; dy < targetH; dy++) {
    const srcY = Math.min(height - 1, Math.floor(((dy + 0.5) * height) / targetH));
    // BMP rows are stored bottom-up
    const dstRowOffset = 54 + (targetH - 1 - dy) * rowSize;
    const srcRowOffset = srcY * effectiveStride;

    for (let dx = 0; dx < targetW; dx++) {
      // Horizontal mirror for natural corner PiP feel
      const mappedX = Math.min(width - 1, Math.floor(((dx + 0.5) * width) / targetW));
      const srcX = width - 1 - mappedX;
      const srcIdx = srcRowOffset + srcX * bytesPerPx;
      const dstIdx = dstRowOffset + dx * 3;

      if (srcIdx + 2 < buf.length) {
        const c0 = buf[srcIdx];
        const c1 = buf[srcIdx + 1];
        const c2 = buf[srcIdx + 2];
        // BMP expects BGR byte order
        if (isBgr) {
          bmp[dstIdx] = c0;
          bmp[dstIdx + 1] = c1;
          bmp[dstIdx + 2] = c2;
        } else {
          bmp[dstIdx] = c2;
          bmp[dstIdx + 1] = c1;
          bmp[dstIdx + 2] = c0;
        }
      }
    }
  }

  return `data:image/bmp;base64,${bmp.toString('base64')}`;
}

function computeIntervalFps(frameCount, firstMs, lastMs, minSpanSec = 0.5) {
  if (
    typeof frameCount !== 'number' ||
    frameCount < 2 ||
    typeof firstMs !== 'number' ||
    typeof lastMs !== 'number' ||
    !Number.isFinite(firstMs) ||
    !Number.isFinite(lastMs)
  ) {
    return { fps: null, windowSec: null };
  }
  const spanSec = (lastMs - firstMs) / 1000;
  if (spanSec <= minSpanSec) {
    return { fps: null, windowSec: null };
  }
  return {
    fps: +((frameCount - 1) / spanSec).toFixed(2),
    windowSec: +spanSec.toFixed(2),
  };
}

function sendIpc(msg) {
  if (typeof process.send === 'function' && process.connected) {
    process.send(msg);
  }
}

function startWorkerLoop() {
  let sdkPkg = null;
  let sdk = null;
  let activeSessionSeq = 0;
  let stopPromise = null;
  let lastFrameEmitMs = 0;
  let lastStatsEmitMs = 0;
  let frameTimestamps = [];
  let framesSentCount = 0;
  let framesDroppedCount = 0;
  let firstFrameSentMs = null;
  let lastFrameSentMs = null;
  let unsupportedFormatWarned = false;
  let mirrorVisible = true;
  let breathingStableLocked = false;
  const apiKey = loadApiKey();

  try {
    sdkPkg = require('@smartspectra/node-sdk');
  } catch (_) {
    const safeErr = mapSafePublicErrorPayload('SDK_LOAD_FAILED', 'sdk_load', true);
    sendIpc({
      type: 'error',
      code: safeErr.code,
      fatal: true,
      retryable: false,
      message: safeErr.message,
    });
    process.exitCode = 1;
    return;
  }

  const { SmartSpectraSDK, CameraSelection, decodeMetrics } = sdkPkg;

  function computeFpsStats() {
    const rolling =
      frameTimestamps.length >= 2
        ? computeIntervalFps(
            frameTimestamps.length,
            frameTimestamps[0],
            frameTimestamps[frameTimestamps.length - 1],
            0.2
          )
        : { fps: null, windowSec: null };
    const sustained = computeIntervalFps(framesSentCount, firstFrameSentMs, lastFrameSentMs, 0.5);
    return {
      fps: rolling.fps,
      fpsWindowSec: rolling.windowSec,
      sustainedFps: sustained.fps,
      sustainedFpsWindowSec: sustained.windowSec,
      framesSent: framesSentCount,
      framesDropped: framesDroppedCount,
    };
  }

  function flushFrameStats(sessionSeq, finalFlush = false) {
    if (framesSentCount > 0 || framesDroppedCount > 0) {
      const now = Date.now();
      const stats = computeFpsStats();
      sendIpc({
        type: 'frameStats',
        ...stats,
        finalFlush,
        sessionSeq,
        atMs: now,
      });
    }
  }

  async function stopAndDestroySdk(sessionSeq = activeSessionSeq) {
    if (stopPromise) {
      return stopPromise;
    }
    flushFrameStats(sessionSeq, true);
    if (!sdk) {
      sendIpc({ type: 'stopped', sessionSeq });
      return { ok: true, errors: [] };
    }

    const instance = sdk;
    sdk = null;
    const errors = [];

    stopPromise = (async () => {
      try {
        await instance.stopAsync();
      } catch (_) {
        errors.push(mapSafePublicError('STOP_ASYNC_FAILED', 'stopAsync'));
      }
      try {
        await instance.destroy();
      } catch (_) {
        errors.push(mapSafePublicError('DESTROY_FAILED', 'destroy'));
      }
      flushFrameStats(sessionSeq, true);
      stopPromise = null;

      if (errors.length > 0) {
        sendIpc({
          type: 'stop_failed',
          sessionSeq,
          code: 'SDK_SHUTDOWN_ERROR',
          errors,
          message: errors.join('; '),
        });
        return { ok: false, errors };
      }

      sendIpc({ type: 'stopped', sessionSeq });
      return { ok: true, errors: [] };
    })();

    return stopPromise;
  }

  async function startCameraSession(cameraId, sessionSeq = 1, startOptions = {}) {
    if (!apiKey) {
      const safeErr = mapSafePublicErrorPayload('MISSING_API_KEY', 'start', true);
      sendIpc({
        type: 'start_failed',
        sessionSeq,
        code: safeErr.code,
        message: safeErr.message,
      });
      return;
    }

    if (sdk) {
      const teardown = await stopAndDestroySdk(activeSessionSeq);
      if (!teardown.ok) {
        const safeErr = mapSafePublicErrorPayload('PREVIOUS_STOP_FAILED', 'shutdown', true);
        sendIpc({
          type: 'start_failed',
          sessionSeq,
          code: safeErr.code,
          message: teardown.errors.length ? teardown.errors.join('; ') : safeErr.message,
        });
        return;
      }
    }

    activeSessionSeq = sessionSeq;
    frameTimestamps = [];
    framesSentCount = 0;
    framesDroppedCount = 0;
    firstFrameSentMs = null;
    lastFrameSentMs = null;
    lastFrameEmitMs = 0;
    lastStatsEmitMs = 0;
    unsupportedFormatWarned = false;
    breathingStableLocked = false;
    if (typeof startOptions.mirrorVisible === 'boolean') {
      mirrorVisible = startOptions.mirrorVisible;
    }

    const config = buildSdkConfig(apiKey, sdkPkg);
    const instance = new SmartSpectraSDK(config);
    sdk = instance;
    const seq = sessionSeq;

    instance.on('processingStatus', (statusCode) => {
      if (seq !== activeSessionSeq) return;
      sendIpc({ type: 'processingStatus', statusCode, sessionSeq: seq, atMs: Date.now() });
      if (statusCode === 5) {
        stopAndDestroySdk(seq).catch(() => {});
      }
    });

    instance.on('validationStatus', (code, timestampUs) => {
      if (seq !== activeSessionSeq) return;
      const now = Date.now();
      const stats = computeFpsStats();
      sendIpc({
        type: 'validationStatus',
        code,
        timestampUs: toTimestampUs(timestampUs),
        fps: stats.fps,
        fpsWindowSec: stats.fpsWindowSec,
        sustainedFps: stats.sustainedFps,
        sustainedFpsWindowSec: stats.sustainedFpsWindowSec,
        framesSent: stats.framesSent,
        framesDropped: stats.framesDropped,
        sessionSeq: seq,
        atMs: now,
      });
    });

    instance.on('frameSentThrough', (sent) => {
      if (seq !== activeSessionSeq) return;
      const now = Date.now();
      if (sent) {
        framesSentCount += 1;
        if (firstFrameSentMs === null) firstFrameSentMs = now;
        lastFrameSentMs = now;
        frameTimestamps.push(now);
        while (frameTimestamps.length > 45) frameTimestamps.shift();
      } else {
        framesDroppedCount += 1;
      }
      if (!sent || now - lastStatsEmitMs >= 500) {
        lastStatsEmitMs = now;
        const stats = computeFpsStats();
        sendIpc({
          type: 'frameStats',
          ...stats,
          sessionSeq: seq,
          atMs: now,
        });
      }
    });

    instance.on('videoOutput', (buf, width, height, stride, pixelFormat) => {
      if (seq !== activeSessionSeq) return;
      // Skip 100% of BMP encoding CPU whenever the client corner mirror is hidden.
      if (!mirrorVisible) return;
      if (!Number.isInteger(pixelFormat) || !SUPPORTED_BMP_PIXEL_FORMATS.includes(pixelFormat)) {
        if (!unsupportedFormatWarned) {
          unsupportedFormatWarned = true;
          const safeErr = mapSafePublicErrorPayload('UNSUPPORTED_PIXEL_FORMAT', 'sdk_error', false);
          sendIpc({
            type: 'error',
            code: safeErr.code,
            retryable: true,
            fatal: false,
            sessionSeq: seq,
            message: safeErr.message,
          });
        }
        return;
      }
      const now = Date.now();
      if (!shouldEncodeMirrorFrame(mirrorVisible, now, lastFrameEmitMs, 200)) return; // ~5 fps cap to keep CPU free for 30fps SDK inference
      lastFrameEmitMs = now;
      const dataUrl = encodeDownsampledMirroredBmp(
        buf,
        width,
        height,
        stride,
        pixelFormat,
        160,
        90
      );
      if (dataUrl) {
        sendIpc({ type: 'frame', dataUrl, width: 160, height: 90, sessionSeq: seq, atMs: now });
      }
    });

    instance.on('metrics', (buf, batchTimestampUs) => {
      if (seq !== activeSessionSeq) return;
      try {
        const decoded = decodeMetrics(buf);
        const compact = compactDecodedMetrics(decoded, batchTimestampUs);
        if (!compact) return;
        const traceSamples =
          compact.breathing && Array.isArray(compact.breathing.upperTrace)
            ? compact.breathing.upperTrace
            : [];
        if (traceSamples.some((s) => s && s.stable === true)) {
          breathingStableLocked = true;
          compact.upperTracePreview = [];
        } else if (traceSamples.length > 0) {
          breathingStableLocked = false;
        } else if (breathingStableLocked) {
          compact.upperTracePreview = [];
        }
        sendIpc({ type: 'metrics', metrics: compact, sessionSeq: seq, atMs: Date.now() });
      } catch (_) {
        const safeErr = mapSafePublicErrorPayload('METRICS_DECODE_ERROR', 'metrics', false);
        sendIpc({
          type: 'error',
          code: safeErr.code,
          retryable: true,
          fatal: false,
          sessionSeq: seq,
          message: safeErr.message,
        });
      }
    });

    instance.on('error', (rawCode, _message, retryable) => {
      if (seq !== activeSessionSeq) return;
      const fatal = isFatalSdkError(rawCode, retryable);
      const safeErr = mapSafePublicErrorPayload(rawCode, 'sdk_error', fatal);
      sendIpc({
        type: 'error',
        code: safeErr.code,
        retryable: !fatal && Boolean(retryable),
        fatal,
        sessionSeq: seq,
        message: safeErr.message,
      });
      if (fatal) {
        stopAndDestroySdk(seq).catch(() => {});
      }
    });

    try {
      const selection = cameraId
        ? CameraSelection.byId(cameraId)
        : CameraSelection.default;
      const captureOptions = buildCameraCaptureOptions(process.env);
      const applied = applyCameraSelection(instance, selection, captureOptions);
      instance.start();
      sendIpc({
        type: 'started',
        cameraId: cameraId || 'default',
        captureOptions: applied.appliedOptions,
        sessionSeq: seq,
        atMs: Date.now(),
      });
    } catch (err) {
      const rawCode = err && err.code !== undefined ? err.code : 'START_FAILED';
      const safeErr = mapSafePublicErrorPayload(rawCode, 'start', true);
      sendIpc({
        type: 'start_failed',
        sessionSeq: seq,
        code: safeErr.code,
        message: safeErr.message,
      });
      await stopAndDestroySdk(seq);
    }
  }

  let commandQueue = Promise.resolve();
  process.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'set-mirror-visible') {
      if (typeof msg.visible === 'boolean') {
        mirrorVisible = msg.visible;
      }
      return;
    }
    commandQueue = commandQueue
      .then(async () => {
        if (msg.type === 'list-cameras') {
          try {
            const cameras = SmartSpectraSDK.availableCameras() || [];
            sendIpc({ type: 'cameras', cameras });
          } catch (_) {
            sendIpc({
              type: 'cameras',
              cameras: [],
              error: mapSafePublicError('CAMERA_LIST_FAILED', 'list-cameras'),
            });
          }
          return;
        }
        if (msg.type === 'start') {
          await startCameraSession(msg.cameraId || null, msg.sessionSeq || 1, {
            mirrorVisible: msg.mirrorVisible,
          });
          return;
        }
        if (msg.type === 'stop') {
          await stopAndDestroySdk(msg.sessionSeq ?? activeSessionSeq);
          return;
        }
        if (msg.type === 'shutdown') {
          const result = await stopAndDestroySdk(msg.sessionSeq ?? activeSessionSeq);
          if (process.connected) process.disconnect();
          if (!result.ok) {
            process.exitCode = 1;
          }
          setImmediate(() => process.exit(result.ok ? 0 : 1));
        }
      })
      .catch(() => {
        const safeErr = mapSafePublicErrorPayload('WORKER_COMMAND_ERROR', 'generic', true);
        sendIpc({
          type: 'error',
          code: safeErr.code,
          fatal: true,
          retryable: false,
          sessionSeq: activeSessionSeq,
          message: safeErr.message,
        });
      });
  });

  const gracefulExit = async () => {
    const result = await stopAndDestroySdk(activeSessionSeq);
    process.exit(result.ok ? 0 : 1);
  };

  process.on('disconnect', gracefulExit);
  process.on('SIGINT', gracefulExit);
  process.on('SIGTERM', gracefulExit);

  sendIpc({
    type: 'ready',
    sdkVersion: SmartSpectraSDK.version || '3.5.0',
    hasApiKey: Boolean(apiKey),
  });
}

module.exports = {
  UNAVAILABLE_METRIC_IDS,
  SUPPORTED_BMP_PIXEL_FORMATS,
  FATAL_SDK_ERROR_CODES,
  DEFAULT_CAPTURE_WIDTH,
  DEFAULT_CAPTURE_HEIGHT,
  DEFAULT_CAPTURE_FPS,
  PUBLIC_SDK_ERROR_CODES,
  SAFE_SDK_ERROR_MESSAGES,
  applyCameraSelection,
  buildCameraCaptureOptions,
  buildSdkConfig,
  compactDecodedMetrics,
  computeIntervalFps,
  encodeDownsampledMirroredBmp,
  isFatalSdkError,
  loadApiKey,
  mapSafePublicError,
  mapSafePublicErrorCode,
  mapSafePublicErrorPayload,
  redactErrorText,
  scrubSecret,
  shouldEncodeMirrorFrame,
  toTimestampUs,
};

if (require.main === module) {
  startWorkerLoop();
}
