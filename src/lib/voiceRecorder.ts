/**
 * Voice-note recording mechanics (issue #391, task 1): the framework-free
 * recorder behind the composer's mic button — no React, no i18n (every
 * user-facing string is task 2's UI's), no persistence (the clip is one
 * in-memory Blob; nothing touches storage). The caller owns the user
 * gesture and the mic button's visibility (it gates on
 * `voiceRecordingSupport()`); this module owns the capture mechanics: the
 * probe, `getUserMedia`, the `MediaRecorder` lifecycle, the hard duration
 * cap and the teardown discipline.
 *
 * API:
 *
 * - `voiceRecordingSupport()` — the mime probe: `MediaRecorder.isTypeSupported`
 *   walked down ONE preference table whose mime and file extension travel
 *   together (single source of truth — the extension can never drift from
 *   the mime that produced it). Unsupported environments get
 *   `{ supported: false, mime: null, extension: 'webm' }`: the extension is
 *   dead weight there (the UI hides the mic button and no clip is ever
 *   named), kept only so the shape is total and callers never branch on
 *   `undefined`.
 * - `startVoiceRecording()` — gesture-time capture (the caller's click IS
 *   the gesture; the module does the mechanics): `getUserMedia({ audio: true })`
 *   whose rejection propagates HONESTLY and UNWRAPPED (denied/absent mic is
 *   the caller's error state to phrase), then `new MediaRecorder(stream, {
 *   mimeType })` recording in timeslices. Returns the minimal controller
 *   below.
 * - `voiceNoteFilename(now, extension)` — the issue's
 *   `gritos-voice-<YYYYMMDD-HHmmss>.<ext>` scheme, pure and testable (LOCAL
 *   time: the timestamp the user recognizes, not UTC).
 *
 * The controller, kept minimal by decision:
 *
 * - `stop()` resolves `{ blob, mime, durationMs }` — the `dataavailable`
 *   chunks assembled into ONE blob with the probed mime, the duration
 *   measured start→stop by wall clock.
 * - `cancel()` is void and discards everything (no blob path exists — a
 *   `stop()` after a cancel rejects; it never resolves a zombie clip).
 * - `state` (`'recording' | 'stopped' | 'cancelled'`) is the guard surface:
 *   `stop()` is idempotent while stopped (the same clip promise, however
 *   many times the UI calls it), and `cancel()` after a stop is a no-op
 *   (the clip already exists; a late cancel cannot resurrect it away).
 * - NO live `durationMs` getter — task 2's UI owns the running timer from
 *   its own clock; the duration appears exactly once, inside the resolved
 *   clip.
 *
 * Documented decisions (the issue left these open):
 *
 * - Cap delivery — ONE mechanism: the clip's only channel is `stop()`, and
 *   it is safe to call at ANY time. The controller arms
 *   `VOICE_NOTE_MAX_DURATION_MS` at start; when the timer fires, the
 *   controller itself halts the recorder — the SAME completion path as an
 *   explicit stop — and then fires the `onAutoStop` callback the caller
 *   assigned. `onAutoStop` is a pure observation hook (the UI reflects the
 *   cap and switches to preview): a `stop()` awaited across the cap is
 *   impossible by construction (an explicit stop disarms the timer), and a
 *   `stop()` called after the auto-stop resolves the same already-assembled
 *   clip. The module never delivers the blob on a second channel, so
 *   nothing can be silently swallowed (the cap always completes the
 *   session) or double-delivered.
 * - Clock — the module reads `Date.now()` directly, no injected seam:
 *   vitest's fake timers replace the global `Date`, so the suites pin
 *   `durationMs` and the cap to exact injected deltas without widening the
 *   API for tests.
 *
 * Cleanup discipline (the house teardown rule): EVERY exit path — the stop
 * event, `cancel()`, a recorder `error`, a failed `MediaRecorder`
 * construction or `start()` — stops every track of the captured stream
 * (zero live tracks; a wedged `track.stop()` never breaks the close path)
 * and clears the cap timer. A denied `getUserMedia` leaves nothing behind:
 * the controller, and its timer, never exist.
 *
 * Error contract: `startVoiceRecording()` rejects before any capture when
 * the probe says unsupported (mirroring `voiceRecordingSupport()`, so a
 * race with the UI gate still fails honestly); the `getUserMedia`
 * rejection is never wrapped or re-phrased; a recorder `error` rejects the
 * pending `stop()` with the recorder's own error (an unobserved rejection
 * is pre-marked handled so it cannot surface as an unhandled rejection —
 * awaiters still receive it). Nothing else throws.
 *
 * Testability: the module touches only the standard `MediaRecorder` /
 * `getUserMedia` / `Blob` surface, so the suites drive it through fully
 * structural fakes — zero real capture anywhere.
 */

// ---------------------------------------------------------------------------
// The mime probe — one table, mime + extension together (one source of truth)
// ---------------------------------------------------------------------------

/** A voice mime and the file extension the pipeline names clips with. */
interface VoiceMimeEntry {
  mime: string
  extension: string
}

/**
 * The preference table, best first: opus-in-webm is the smallest and the
 * most universally muxable (Chrome/Firefox/Edge), plain webm covers
 * implementations that reject the codecs hint, `audio/mp4` is Safari's
 * voice container, and opus-in-ogg covers the remaining Gecko variants.
 * The walk STOPS at the first supported entry.
 */
const VOICE_MIME_TABLE: readonly VoiceMimeEntry[] = [
  { mime: 'audio/webm;codecs=opus', extension: 'webm' },
  { mime: 'audio/webm', extension: 'webm' },
  { mime: 'audio/mp4', extension: 'mp4' },
  { mime: 'audio/ogg;codecs=opus', extension: 'ogg' },
]

/** The shape returned when nothing is recordable (see the module docblock). */
function unsupportedSupport(): { supported: false; mime: null; extension: string } {
  // 'webm' is dead weight here — unused whenever `supported` is false.
  return { supported: false, mime: null, extension: 'webm' }
}

/** What `voiceRecordingSupport()` reports to the UI's mic-button gate. */
export interface VoiceRecordingSupport {
  /** A recordable voice mime was found (MediaRecorder present + a table hit). */
  supported: boolean
  /** The probed mime to record with — null when unsupported. */
  mime: string | null
  /** The file extension for the chosen mime ('webm' fallback; see docblock). */
  extension: string
}

/**
 * Probes the environment for a recordable voice mime, walking
 * `VOICE_MIME_TABLE` through `MediaRecorder.isTypeSupported` and stopping at
 * the first hit. No `MediaRecorder` global, an implementation without
 * `isTypeSupported` (nothing to agree on with the pipeline), or a table with
 * zero hits → the unsupported shape. A single entry's probe throwing reads
 * as "this entry is not supported" — a broken implementation must not kill
 * the whole walk.
 */
export function voiceRecordingSupport(): VoiceRecordingSupport {
  if (typeof MediaRecorder !== 'function') return unsupportedSupport()
  if (typeof MediaRecorder.isTypeSupported !== 'function') return unsupportedSupport()
  for (const entry of VOICE_MIME_TABLE) {
    let supported = false
    try {
      supported = MediaRecorder.isTypeSupported(entry.mime)
    } catch {
      supported = false
    }
    if (supported) return { supported: true, mime: entry.mime, extension: entry.extension }
  }
  return unsupportedSupport()
}

// ---------------------------------------------------------------------------
// startVoiceRecording — the capture session and its controller
// ---------------------------------------------------------------------------

/**
 * Issue #391's hard cap: the controller auto-stops the recording at this
 * age (5 minutes — comfortably inside the pipeline's 20 MiB gate for voice
 * codecs) and fires `onAutoStop` so the UI can reflect it.
 */
export const VOICE_NOTE_MAX_DURATION_MS = 5 * 60_000

/**
 * The timeslice `recorder.start()` is called with: long recordings emit
 * periodic `dataavailable` chunks instead of buffering the whole take
 * inside the recorder. The controller assembles them into one blob at the
 * stop event either way.
 */
const VOICE_NOTE_TIMESLICE_MS = 1_000

/** The controller's lifecycle, guarded on by the UI and by `stop()`. */
export type VoiceRecordingState = 'recording' | 'stopped' | 'cancelled'

/** The finished clip `stop()` resolves with. */
export interface VoiceRecordingClip {
  /** The assembled audio (every `dataavailable` chunk, one blob). */
  blob: Blob
  /** The mime the clip was recorded (and the blob is typed) with. */
  mime: string
  /** Wall-clock start→stop duration (see the module docblock's clock note). */
  durationMs: number
}

/** The minimal surface task 2's UI drives. See the module docblock. */
export interface VoiceRecordingController {
  /**
   * Finalizes the recording and resolves the clip. Safe at any time:
   * while recording it halts the recorder and awaits the completion
   * events; after a stop (explicit or the cap) it resolves the SAME clip
   * again; after a cancel it rejects (no blob path exists).
   */
  stop(): Promise<VoiceRecordingClip>
  /** Discards everything — void, idempotent, zero tracks left live. */
  cancel(): void
  /** The guard state (see `VoiceRecordingState`). */
  get state(): VoiceRecordingState
  /**
   * The auto-stop observation hook, assigned by the caller. Fired once
   * when the cap halts the recording (never for an explicit stop — that
   * disarms the timer). The clip itself still arrives through `stop()`.
   */
  onAutoStop: (() => void) | null
}

/** Never-throws track release: every track stopped, wedged ones included. */
function stopEveryTrackOf(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop()
    } catch {
      // A wedged track must never break the close path.
    }
  }
}

/**
 * The live session behind `VoiceRecordingController` (the interface is the
 * surface; this class is module-private). The completion machinery is
 * armed in the constructor: the recorder's events land here, the settled
 * promise is THE clip (however it is taken), and the cap timer rides the
 * same halt path as an explicit stop.
 */
class VoiceRecordingSession implements VoiceRecordingController {
  onAutoStop: (() => void) | null = null

  private readonly stream: MediaStream
  private readonly recorder: MediaRecorder
  private readonly mime: string
  private readonly startedAtMs: number
  private readonly chunks: Blob[] = []
  private readonly settled: Promise<VoiceRecordingClip>
  private resolveSettled: (clip: VoiceRecordingClip) => void = () => {}
  private rejectSettled: (reason: unknown) => void = () => {}
  private capTimer: ReturnType<typeof setTimeout> | null = null
  private stateValue: VoiceRecordingState = 'recording'

  constructor(stream: MediaStream, recorder: MediaRecorder, mime: string) {
    this.stream = stream
    this.recorder = recorder
    this.mime = mime
    this.startedAtMs = Date.now()
    this.settled = new Promise<VoiceRecordingClip>((resolve, reject) => {
      this.resolveSettled = resolve
      this.rejectSettled = reject
    })
    // An error/cancel that nobody observes (the UI never called stop())
    // must not surface as an unhandled rejection; awaiters of the SAME
    // promise still receive the rejection normally.
    this.settled.catch(() => {})

    recorder.ondataavailable = (event) => {
      this.chunks.push(event.data)
    }
    recorder.onstop = () => this.completeRecording()
    recorder.onerror = (event) => {
      // After a cancel the handlers are detached and this never runs; a
      // late error after a resolved stop is absorbed by the settled
      // promise. The session ends 'stopped' with a REJECTED settled
      // promise — stop() is how the rejection reaches the caller.
      if (this.stateValue === 'cancelled') return
      this.stateValue = 'stopped'
      this.teardown()
      this.rejectSettled(event.error ?? new Error('MediaRecorder error'))
    }

    this.capTimer = setTimeout(() => this.hitCap(), VOICE_NOTE_MAX_DURATION_MS)
  }

  get state(): VoiceRecordingState {
    return this.stateValue
  }

  stop(): Promise<VoiceRecordingClip> {
    if (this.stateValue === 'cancelled') {
      return Promise.reject(new Error('voice recording was cancelled — there is no clip'))
    }
    if (this.stateValue === 'recording') this.beginHalt()
    // 'stopped': idempotent — the same settled promise whether the halt
    // came from this call, a previous stop(), or the cap.
    return this.settled
  }

  cancel(): void {
    if (this.stateValue !== 'recording') return
    this.stateValue = 'cancelled'
    this.clearCapTimer()
    // Detach first: the recorder's final events after stop() must land
    // nowhere — a cancelled session has no blob path, not even a partial one.
    this.recorder.ondataavailable = null
    this.recorder.onstop = null
    this.recorder.onerror = null
    try {
      this.recorder.stop()
    } catch {
      // A wedged recorder must never break the close path; the tracks
      // below are the actual release.
    }
    stopEveryTrackOf(this.stream)
  }

  /**
   * The ONE transition from 'recording' to 'stopped': disarm the cap
   * timer, then ask the recorder to stop — its stop event completes the
   * clip on the same path for an explicit stop and for the cap alike. A
   * recorder that refuses stop() would never fire that event, so the
   * refusal fails the settled promise instead of hanging it.
   */
  private beginHalt(): void {
    this.clearCapTimer()
    this.stateValue = 'stopped'
    try {
      this.recorder.stop()
    } catch (error) {
      this.teardown()
      this.rejectSettled(error)
    }
  }

  /** The cap timer's callback: halt like a stop, then observe. */
  private hitCap(): void {
    this.capTimer = null
    if (this.stateValue !== 'recording') return
    this.beginHalt()
    // Fired AFTER the halt is underway: a handler that synchronously calls
    // stop() must land on the settled promise, not a second recorder.stop()
    // (a real recorder throws InvalidStateError on the second one). Fires
    // even when the halt refused — the UI must always leave the recording
    // state.
    this.onAutoStop?.()
  }

  /** The stop event: all chunks are in, the take is over. */
  private completeRecording(): void {
    if (this.stateValue === 'cancelled') return
    this.teardown()
    const durationMs = Math.max(0, Date.now() - this.startedAtMs)
    const blob = new Blob(this.chunks, { type: this.mime })
    this.resolveSettled({ blob, mime: this.mime, durationMs })
  }

  /** Timer + tracks: the teardown EVERY terminal path runs (idempotent). */
  private teardown(): void {
    this.clearCapTimer()
    stopEveryTrackOf(this.stream)
  }

  private clearCapTimer(): void {
    if (this.capTimer !== null) {
      clearTimeout(this.capTimer)
      this.capTimer = null
    }
  }
}

/**
 * Starts a voice recording (issue #391, task 1). Call it FROM the user
 * gesture — the module does the rest:
 *
 * 1. the support guard rejects (before any capture) when the environment
 *    has no recordable voice mime — the honest twin of the UI's
 *    `voiceRecordingSupport()` gate;
 * 2. `getUserMedia({ audio: true })` — its rejection (permission denied,
 *    no mic, insecure context) propagates raw: the caller phrases it;
 * 3. `new MediaRecorder(stream, { mimeType })` with the probed mime and a
 *    timeslice `start()` — a recorder that lies about `isTypeSupported`
 *    (or refuses to start) is torn down with the stream released and the
 *    error rethrown;
 * 4. the controller comes back with the cap timer armed.
 */
export async function startVoiceRecording(): Promise<VoiceRecordingController> {
  const support = voiceRecordingSupport()
  if (!support.supported || support.mime === null) {
    throw new Error('voice recording is not supported in this browser')
  }
  const mime = support.mime

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })

  let recorder: MediaRecorder
  try {
    recorder = new MediaRecorder(stream, { mimeType: mime })
  } catch (error) {
    // Zero-leak: a captured stream never outlives a failed construction.
    stopEveryTrackOf(stream)
    throw error
  }

  const session = new VoiceRecordingSession(stream, recorder, mime)
  try {
    recorder.start(VOICE_NOTE_TIMESLICE_MS)
  } catch (error) {
    // The full never-throws teardown: timer, detached handlers, tracks.
    session.cancel()
    throw error
  }
  return session
}

// ---------------------------------------------------------------------------
// voiceNoteFilename — the issue's clip naming scheme (pure, testable)
// ---------------------------------------------------------------------------

/**
 * Names a voice clip `gritos-voice-<YYYYMMDD-HHmmss>.<ext>` (issue #391):
 * zero-padded LOCAL time (the timestamp the user recognizes) and the
 * extension verbatim — callers pass the probe's `extension`, so the name
 * always matches the mime the clip was recorded with.
 */
export function voiceNoteFilename(now: Date, extension: string): string {
  const yyyy = String(now.getFullYear()).padStart(4, '0')
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  const hh = String(now.getHours()).padStart(2, '0')
  const min = String(now.getMinutes()).padStart(2, '0')
  const ss = String(now.getSeconds()).padStart(2, '0')
  return `gritos-voice-${yyyy}${mm}${dd}-${hh}${min}${ss}.${extension}`
}
