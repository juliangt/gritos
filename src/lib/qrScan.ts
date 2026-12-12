/**
 * QR scanning for peer fingerprint verification (issue #392, task 1): the
 * decode counterpart of `lib/qr.ts`/`lib/qrCanvas.ts`. One `scanFrame(video)`
 * call decodes the video's CURRENT frame into its payload text (or null, for
 * the caller's poll loop); `parseContactFingerprint` then reduces a scanned
 * payload to the canonical fingerprint the verifier compares against our own
 * (the issue #23 128-bit fingerprint, canonicalized via
 * `canonicalFingerprint`). Task 2's modal owns the camera-permission
 * gesture, the poll loop and every user-facing string — this module is the
 * framework-free mechanics (no React, no i18n, no strings to translate).
 *
 * Decode routing — two engines, exclusive per frame:
 *  - `BarcodeDetector` (the Shape Detection API; Chrome/Edge/Android — it
 *    does not exist on Safari or Firefox) when present: native detection
 *    straight over the `<video>` element, no pixels copied through a canvas,
 *    no extra bundle bytes. When it reports no barcode the frame is done —
 *    the jsqr fallback does NOT also run (double-decoding every polled frame
 *    buys nothing: the platform detector is the authoritative scanner where
 *    it exists).
 *  - otherwise `jsqr` (cozmo/jsQR, npm `jsqr` — Apache-2.0; the issue text
 *    called it MIT, but the shipped LICENSE is Apache-2.0), decoding a
 *    canvas grab of the frame. It loads through a DYNAMIC import: a ~250 KB
 *    decoder must never ride the initial bundle, and the BarcodeDetector
 *    browsers never download it at all (Vite code-splits dynamic imports,
 *    so the fallback is a separate chunk by construction). jsqr is pure JS
 *    with no WASM dependency, so the fallback runs wherever the app runs.
 *
 * Honest support contract (`isBarcodeScanSupported`): the function is
 * SYNCHRONOUS and reports only whether the native path exists — it does not
 * gate the fallback. Since the jsqr fallback needs nothing but JS, "scanning
 * unavailable" is not knowable up front: absence of BarcodeDetector means
 * "scanFrame will use the jsqr path", never "cannot scan". The one genuinely
 * unavailable state — the lazy jsqr chunk failing to load (a broken bundle)
 * — surfaces asynchronously as a `scanFrame` rejection, which is the honest
 * place for it.
 *
 * Error contract: `scanFrame` returns null for every "nothing decoded this
 * frame" outcome — no barcode, a zero-size video (stream still attaching),
 * or a missing 2D context (the same degrade-quietly contract as `paintQr`,
 * jsdom included). It throws only for genuinely broken states: the lazy
 * jsqr import rejecting, or the native `detect` call rejecting.
 * `startCamera` propagates the `getUserMedia` rejection (denied/absent
 * camera is the caller's to phrase); `stopCamera` never throws.
 */

import { canonicalFingerprint } from './crypto/dm'

// ---------------------------------------------------------------------------
// BarcodeDetector — minimal structural types (the Shape Detection API is not
// in TypeScript's DOM lib; we declare exactly the surface this module uses
// instead of reaching for a `@types` package for one interface).
// ---------------------------------------------------------------------------

/** The bit of the detector this module consumes. */
interface BarcodeDetectorLike {
  /** Detects barcodes in a live frame source (the video element here). */
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike
}

/**
 * The global constructor, read structurally so the type declaration stays
 * module-local (no global augmentation to keep in sync with lib updates).
 */
function barcodeDetectorConstructor(): BarcodeDetectorConstructor | null {
  const ctor = (globalThis as Record<string, unknown>)['BarcodeDetector']
  return typeof ctor === 'function' ? (ctor as BarcodeDetectorConstructor) : null
}

/**
 * True when the platform ships `BarcodeDetector` (Chrome/Edge/Android path).
 * See the module docblock for the honest contract: false means "the jsqr
 * fallback will be used", NOT "scanning is unavailable" — the fallback
 * itself is pure JS and always attempted.
 */
export function isBarcodeScanSupported(): boolean {
  return barcodeDetectorConstructor() !== null
}

/**
 * The native detector instance, created on first use and cached PER GLOBAL
 * constructor value: production never swaps the global, and tests stubbing
 * `BarcodeDetector` with a fresh class (vi.stubGlobal) get a fresh instance
 * instead of a stale cache. Construction prefers the `qr_code` format hint
 * (contact codes are always QR — the hint skips every other format's
 * passes); a constructor that rejects the hint is retried bare, and a
 * constructor that fails outright reads as "no native path" for this
 * session shape.
 */
let cachedNativeDetector: {
  ctor: BarcodeDetectorConstructor
  detector: BarcodeDetectorLike | null
} | null = null

function resolveNativeDetector(): BarcodeDetectorLike | null {
  const ctor = barcodeDetectorConstructor()
  if (ctor === null) return null
  if (cachedNativeDetector !== null && cachedNativeDetector.ctor === ctor) {
    return cachedNativeDetector.detector
  }
  let detector: BarcodeDetectorLike | null = null
  try {
    detector = new ctor({ formats: ['qr_code'] })
  } catch {
    try {
      detector = new ctor()
    } catch {
      detector = null
    }
  }
  cachedNativeDetector = { ctor, detector }
  return detector
}

// ---------------------------------------------------------------------------
// The jsqr fallback — loaded lazily, once, on the first frame that needs it.
// ---------------------------------------------------------------------------

/** The decoder's type, read from the package so no local duplicate drifts. */
type JsqrDecode = typeof import('jsqr')['default']

let jsqrDecoder: JsqrDecode | null = null

/**
 * Dynamic import of the jsqr decoder (the ONLY place the package is ever
 * referenced — see the module docblock). The module registry caches the
 * import itself; the held reference just keeps the second and later polled
 * frames off the import machinery entirely. A rejection propagates: a
 * missing chunk is a broken bundle, the one throw-class of the fallback.
 */
async function loadJsqr(): Promise<JsqrDecode> {
  if (jsqrDecoder !== null) return jsqrDecoder
  const module = await import('jsqr')
  jsqrDecoder = module.default
  return jsqrDecoder
}

// ---------------------------------------------------------------------------
// scanFrame — one decode attempt over the video's current frame.
// ---------------------------------------------------------------------------

/** Which engine read a frame — part of `QrScanResult` for diagnostics (the
 * QA matrix can tell the native and fallback paths apart). */
export type QrScanSource = 'barcode-detector' | 'jsqr'

/** One decoded frame: the payload text verbatim plus the engine that read it. */
export interface QrScanResult {
  /** The decoded payload, exactly as the engine reported it. */
  text: string
  /** The engine that decoded this frame. */
  source: QrScanSource
}

/**
 * The canvas grab's long-edge cap for the jsqr path (issue #392, task 1):
 * jsQR's cost grows with pixel count and a poll loop decodes every frame,
 * so the video frame is drawn into the offscreen canvas at a WORKING
 * resolution — never more than this many pixels on the long edge, aspect
 * preserved. 640 px keeps version-sized QR codes comfortably above the
 * ~2 px-per-module decoder floor while bounding each poll's work.
 */
export const QR_SCAN_LONG_EDGE_PX = 640

/**
 * The working resolution for the jsqr canvas grab: the video's dimensions
 * scaled down (never up — a small frame is decoded at its own size) so the
 * long edge is `QR_SCAN_LONG_EDGE_PX` at most, aspect preserved, dimensions
 * rounded to whole pixels and never below 1.
 */
export function scanWorkingSize(
  videoWidth: number,
  videoHeight: number,
): { width: number; height: number } {
  const longEdge = Math.max(videoWidth, videoHeight)
  const scale = Math.min(1, QR_SCAN_LONG_EDGE_PX / longEdge)
  return {
    width: Math.max(1, Math.round(videoWidth * scale)),
    height: Math.max(1, Math.round(videoHeight * scale)),
  }
}

/**
 * One decode attempt over `video`'s current frame — the poll-loop step
 * (issue #392, task 1; the modal owns the loop). Resolves null when nothing
 * usable came out of THIS frame (no barcode, zero-size video, no 2D
 * context); rejects only for genuinely broken states (see the module
 * docblock's error contract). Never throws for "no barcode".
 */
export async function scanFrame(video: HTMLVideoElement): Promise<QrScanResult | null> {
  // The stream is still attaching (or has no frame yet): nothing to decode,
  // and the native detector would reject the empty source anyway.
  if (video.videoWidth === 0 || video.videoHeight === 0) return null

  const detector = resolveNativeDetector()
  if (detector !== null) {
    const barcodes = await detector.detect(video)
    const first = barcodes[0]
    return first === undefined ? null : { text: first.rawValue, source: 'barcode-detector' }
  }

  // Fallback: canvas grab → jsQR. The grab degrades quietly without a 2D
  // context (jsdom, or a browser with canvas disabled) — the same contract
  // as `paintQr`: the poll continues, no throw.
  const { width, height } = scanWorkingSize(video.videoWidth, video.videoHeight)
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (context === null) return null
  canvas.width = width
  canvas.height = height
  context.drawImage(video, 0, 0, width, height)
  const frame = context.getImageData(0, 0, width, height)
  const decode = await loadJsqr()
  // attemptBoth: our codes are always painted dark-on-light, but camera
  // exposure of a screen can invert the symbol — one extra decode pass is
  // cheap at the capped working resolution.
  const code = decode(frame.data, width, height, { inversionAttempts: 'attemptBoth' })
  return code === null ? null : { text: code.data, source: 'jsqr' }
}

// ---------------------------------------------------------------------------
// Camera lifecycle mechanics (the modal owns the gesture gate).
// ---------------------------------------------------------------------------

/**
 * Opens the rear camera and attaches it to `video`: the app's FIRST
 * non-call `getUserMedia`, requested with the environment-facing,
 * audio-free constraints below. Resolves with the stream the caller must
 * later hand to `stopCamera`; rejects when the camera is denied, absent or
 * the context is insecure — the rejection is the caller's to phrase (task
 * 2's modal). Attaching `srcObject` here is mechanics, not playback: the
 * caller drives `video.play()` when its UI is ready.
 */
export async function startCamera(video: HTMLVideoElement): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'environment' },
    audio: false,
  })
  video.srcObject = stream
  return stream
}

/**
 * Closes a camera session: stops every track of `stream` and clears
 * `video`'s source. Idempotent and total — null/undefined-ish inputs and
 * repeated calls (a stopped track's `stop()` is a spec no-op) never throw,
 * even if a wedged track's `stop` or the `srcObject` write throws. The one
 * close path of the scanner: call it on every exit, error or not.
 */
export function stopCamera(stream: MediaStream | null, video: HTMLVideoElement | null): void {
  try {
    for (const track of stream?.getTracks() ?? []) track.stop()
  } catch {
    // A wedged stream must never break the close path.
  }
  if (video !== null) {
    try {
      video.srcObject = null
    } catch {
      // Same never-throws contract.
    }
  }
}

// ---------------------------------------------------------------------------
// Payload parsing — scanned text in, canonical fingerprint (or null) out.
// ---------------------------------------------------------------------------

/** The hash parameter of a contact deep link (shareLinks.ts §12.5). */
const CONTACT_MARKER = 'contact='

/** A canonical fingerprint's exact shape: 32 hex chars, nothing else. */
const CANONICAL_FINGERPRINT_SHAPE = /^[0-9A-F]{32}$/

/**
 * Extracts the identity fingerprint from a scanned QR payload (issue #392,
 * task 1) — the scanned-text sibling of `shareLinks.parseContactHash`: the
 * same validation gate (canonicalize, then exactly 32 hex chars), a looser
 * carrier acceptance, because a camera sees dirtier text than a location
 * hash. Accepted carriers, all reduced to the CANONICAL (compact,
 * uppercase) fingerprint:
 *  - the app's own contact link in any spelling — the bare hash
 *    (`#contact=<fp>`), the full URL form (`https://host/path#contact=<fp>`,
 *    extra `&`-params tolerated after the value), with or without the
 *    leading `#`, and percent-encoded at any of those levels;
 *  - a bare fingerprint, spaced 8×4 display form (issue #23) or compact,
 *    either hex case.
 * Anything else — foreign payloads (WiFi configs, vCards), junk, values
 * that do not canonicalize to exactly 32 hex chars — returns null: a
 * foreign QR must never verify anything.
 */
export function parseContactFingerprint(text: string): string | null {
  let candidate = text.trim()
  if (candidate === '') return null
  // Percent-decoding is tolerated the way `parseContactHash` tolerates it:
  // decode once, fall back to the raw text when the payload carries
  // malformed escaping (which then simply fails the shape gate below).
  try {
    candidate = decodeURIComponent(candidate)
  } catch {
    // Keep the raw text — hex payloads carry no escapes to lose.
  }
  // The marker search rides the DECODED text, takes the LAST `contact=`
  // occurrence (a URL may mention the word before the hash) and stops the
  // value at the next `&` (extra link params).
  const markerAt = candidate.lastIndexOf(CONTACT_MARKER)
  let value = markerAt >= 0 ? candidate.slice(markerAt + CONTACT_MARKER.length) : candidate
  const ampersand = value.indexOf('&')
  if (ampersand >= 0) value = value.slice(0, ampersand)
  const canonical = canonicalFingerprint(value)
  return CANONICAL_FINGERPRINT_SHAPE.test(canonical) ? canonical : null
}
