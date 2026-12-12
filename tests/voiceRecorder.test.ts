// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  VOICE_NOTE_MAX_DURATION_MS,
  startVoiceRecording,
  voiceNoteFilename,
  voiceRecordingSupport,
  type VoiceRecordingController,
} from '../src/lib/voiceRecorder'

/**
 * Issue #391 (task 1) — the voice recorder module, driven entirely through
 * structural fakes in the `qrScan` mold: a fake `MediaRecorder` class (the
 * static `isTypeSupported` the probe walks, `start`/`stop`/`state`, and the
 * event registry `ondataavailable`/`onstop`/`onerror` — the TESTS fire the
 * events a real recorder would: chunks first, then the stop event), a fake
 * `getUserMedia` returning a stream whose tracks record their `stop()`
 * calls, and vitest fake timers — which replace the global `Date`, so
 * `durationMs` and the 5-minute cap pin to exact injected deltas with no
 * injected-clock seam in the module. No real MediaRecorder, no real
 * microphone, no real clock (the module under test is the project's ONLY
 * MediaRecorder usage, so the real one is never even available here).
 */

/** The table's preferred entry — what a healthy Chrome-family env probes to. */
const PREFERRED_MIME = 'audio/webm;codecs=opus'
/** The module's documented timeslice (internal; pinned here literally). */
const TIMESLICE_MS = 1_000

// ---------------------------------------------------------------------------
// The structural MediaRecorder: the exact surface the module touches, plus
// the test-side triggers that play the browser's role (fire chunks, fire the
// stop event, fire an error).
// ---------------------------------------------------------------------------

interface FakeBlobEvent {
  data: Blob
}

interface FakeErrorEvent {
  error: unknown
}

class FakeMediaRecorder {
  static isTypeSupported: Mock<(mime: string) => boolean> = vi.fn(() => false)
  static instances: FakeMediaRecorder[] = []

  readonly stream: unknown
  readonly options: MediaRecorderOptions | undefined
  state: 'inactive' | 'recording' = 'inactive'
  ondataavailable: ((event: FakeBlobEvent) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((event: FakeErrorEvent) => void) | null = null
  readonly startCalls: Array<number | undefined> = []
  stopCalls = 0

  constructor(stream: unknown, options?: MediaRecorderOptions) {
    this.stream = stream
    this.options = options
    FakeMediaRecorder.instances.push(this)
  }

  start(timeslice?: number): void {
    this.startCalls.push(timeslice)
    this.state = 'recording'
  }

  stop(): void {
    this.stopCalls += 1
    this.state = 'inactive'
  }

  // --- test-side triggers: what a real browser does around stop()/errors ---

  /** One `dataavailable`: a chunk typed with the mime the recorder was built with. */
  emitChunk(text: string): void {
    this.ondataavailable?.({ data: new Blob([text], { type: this.options?.mimeType }) })
  }

  /** The terminal `stop` event (after the final chunk, like a real recorder). */
  emitStop(): void {
    this.onstop?.()
  }

  /** A mid-recording recorder error. */
  emitError(error: unknown): void {
    this.onerror?.({ error })
  }
}

/** Configures the fake probe's supported set (empty = nothing recordable). */
function installSupportedMimes(supported: string[]): void {
  FakeMediaRecorder.isTypeSupported.mockImplementation((mime: string) => supported.includes(mime))
}

// ---------------------------------------------------------------------------
// The structural stream + getUserMedia: tracks that record their stop() calls.
// ---------------------------------------------------------------------------

interface FakeTrack {
  kind: string
  stop: Mock
}

class FakeMediaStream {
  readonly tracks: FakeTrack[]

  constructor(trackCount = 1) {
    this.tracks = Array.from({ length: trackCount }, (_, index) => ({
      kind: `audio-track-${index}`,
      stop: vi.fn(),
    }))
  }

  getTracks(): FakeTrack[] {
    return this.tracks
  }
}

/** Installs a structural `navigator.mediaDevices` (jsdom ships none). */
function installMediaDevices(getUserMedia: Mock): void {
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia },
    configurable: true,
  })
}

/** Everything a started recording hands back to its test. */
interface StartedRecording {
  controller: VoiceRecordingController
  recorder: FakeMediaRecorder
  stream: FakeMediaStream
  getUserMedia: Mock
}

/** Starts a healthy recording against the fakes (probe → preferred mime). */
async function startFakeRecording(trackCount = 1): Promise<StartedRecording> {
  const stream = new FakeMediaStream(trackCount)
  const getUserMedia = vi.fn(async () => stream as unknown as MediaStream)
  installMediaDevices(getUserMedia)
  installSupportedMimes([PREFERRED_MIME])
  const controller = await startVoiceRecording()
  const recorder = FakeMediaRecorder.instances[0]
  if (recorder === undefined) throw new Error('no recorder was constructed')
  return { controller, recorder, stream, getUserMedia }
}

beforeEach(() => {
  // vitest's fake timers replace Date by default — the module's Date.now()
  // reads and the cap timer advance together, deterministically.
  vi.useFakeTimers()
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
  FakeMediaRecorder.instances = []
  installSupportedMimes([])
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'mediaDevices')
  vi.useRealTimers()
})

describe('voiceRecordingSupport — the probe table (issue #391, task 1)', () => {
  it('chooses the preferred mime when supported — and stops the walk there', () => {
    installSupportedMimes([PREFERRED_MIME])
    expect(voiceRecordingSupport()).toEqual({
      supported: true,
      mime: PREFERRED_MIME,
      extension: 'webm',
    })
    expect(FakeMediaRecorder.isTypeSupported).toHaveBeenCalledTimes(1)
    expect(FakeMediaRecorder.isTypeSupported).toHaveBeenCalledWith(PREFERRED_MIME)
  })

  it('falls back to plain audio/webm (extension map consulted: still webm)', () => {
    installSupportedMimes(['audio/webm'])
    expect(voiceRecordingSupport()).toEqual({
      supported: true,
      mime: 'audio/webm',
      extension: 'webm',
    })
    // Walked: preferred (miss) → plain webm (hit).
    expect(FakeMediaRecorder.isTypeSupported.mock.calls).toEqual([
      [PREFERRED_MIME],
      ['audio/webm'],
    ])
  })

  it('falls back to audio/mp4 (Safari) → mp4', () => {
    installSupportedMimes(['audio/mp4'])
    expect(voiceRecordingSupport()).toEqual({ supported: true, mime: 'audio/mp4', extension: 'mp4' })
    expect(FakeMediaRecorder.isTypeSupported.mock.calls).toEqual([
      [PREFERRED_MIME],
      ['audio/webm'],
      ['audio/mp4'],
    ])
  })

  it('falls back to audio/ogg;codecs=opus → ogg — the table\'s last entry', () => {
    installSupportedMimes(['audio/ogg;codecs=opus'])
    expect(voiceRecordingSupport()).toEqual({
      supported: true,
      mime: 'audio/ogg;codecs=opus',
      extension: 'ogg',
    })
    expect(FakeMediaRecorder.isTypeSupported.mock.calls).toEqual([
      [PREFERRED_MIME],
      ['audio/webm'],
      ['audio/mp4'],
      ['audio/ogg;codecs=opus'],
    ])
  })

  it('reports the unsupported shape when nothing in the table is supported', () => {
    installSupportedMimes([])
    expect(voiceRecordingSupport()).toEqual({ supported: false, mime: null, extension: 'webm' })
    // The whole table was walked before giving up.
    expect(FakeMediaRecorder.isTypeSupported).toHaveBeenCalledTimes(4)
  })

  it('reports the unsupported shape without consulting the table when MediaRecorder is absent', () => {
    // jsdom (and Node) ship no MediaRecorder — the honest baseline; the
    // guard against leaked stubs keeps this true even after a bad refactor.
    vi.unstubAllGlobals()
    expect('MediaRecorder' in globalThis).toBe(false)
    expect(voiceRecordingSupport()).toEqual({ supported: false, mime: null, extension: 'webm' })
    expect(FakeMediaRecorder.isTypeSupported).not.toHaveBeenCalled()
  })

  it('survives an isTypeSupported that throws — the entry reads as unsupported', () => {
    FakeMediaRecorder.isTypeSupported.mockImplementation((mime: string) => {
      if (mime === PREFERRED_MIME) throw new Error('broken probe implementation')
      return mime === 'audio/mp4'
    })
    expect(voiceRecordingSupport()).toEqual({ supported: true, mime: 'audio/mp4', extension: 'mp4' })
  })
})

describe('startVoiceRecording → stop (issue #391, task 1)', () => {
  it('captures the mic at gesture time and starts the recorder with the probed mime', async () => {
    const { controller, recorder, stream, getUserMedia } = await startFakeRecording(2)

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
    expect(recorder.stream).toBe(stream as unknown as MediaStream)
    expect(recorder.options).toEqual({ mimeType: PREFERRED_MIME })
    expect(recorder.startCalls).toEqual([TIMESLICE_MS])
    expect(controller.state).toBe('recording')
    expect(controller.onAutoStop).toBeNull()
    // Nothing torn down yet: a recording session keeps its tracks alive.
    for (const track of stream.tracks) expect(track.stop).not.toHaveBeenCalled()
  })

  it('assembles ONE blob from multiple chunks with the chosen mime; durationMs is the injected delta; tracks stop', async () => {
    const { controller, recorder, stream } = await startFakeRecording(2)

    vi.advanceTimersByTime(5_000)
    const done = controller.stop()
    expect(controller.state).toBe('stopped')
    // The browser's completion order: final chunks, then the stop event.
    recorder.emitChunk('aaa')
    recorder.emitChunk('bb')
    recorder.emitStop()

    const clip = await done
    expect(clip.blob).toBeInstanceOf(Blob)
    expect(clip.blob.size).toBe(5)
    expect(clip.blob.type).toBe(PREFERRED_MIME)
    expect(clip.mime).toBe(PREFERRED_MIME)
    expect(clip.durationMs).toBe(5_000)

    // Zero live tracks: every track of the captured stream stopped, once.
    for (const track of stream.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
    // The cap timer went down with the session.
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop() is idempotent — one recorder.stop(), and every call resolves the SAME clip', async () => {
    const { controller, recorder } = await startFakeRecording(1)

    const pendingA = controller.stop()
    const pendingB = controller.stop()
    expect(recorder.stopCalls).toBe(1)

    recorder.emitChunk('clip')
    recorder.emitStop()
    const clipA = await pendingA
    const clipB = await pendingB
    const clipC = await controller.stop()
    expect(clipA).toBe(clipB)
    expect(clipC).toBe(clipA)
    expect(clipA.blob.size).toBe(4)
    expect(recorder.stopCalls).toBe(1)
  })

  it('durationMs measures start→stop by wall clock, not call time', async () => {
    const { controller, recorder } = await startFakeRecording(1)
    const pending = controller.stop()
    // The take ran for 30 fake seconds before the recorder's stop event
    // arrived — the clip's duration is the EVENT-time delta.
    vi.advanceTimersByTime(30_000)
    recorder.emitChunk('take')
    recorder.emitStop()
    expect((await pending).durationMs).toBe(30_000)
  })

  it('handles a take with zero chunks — an empty, correctly-typed blob still resolves', async () => {
    const { controller, recorder } = await startFakeRecording(1)
    const pending = controller.stop()
    recorder.emitStop()
    const clip = await pending
    expect(clip.blob.size).toBe(0)
    expect(clip.blob.type).toBe(PREFERRED_MIME)
    expect(clip.mime).toBe(PREFERRED_MIME)
  })
})

describe('cancel (issue #391, task 1)', () => {
  it('discards everything: void return, recorder stopped, tracks stopped, timer cleared', async () => {
    const { controller, recorder, stream } = await startFakeRecording(2)
    expect(controller.cancel()).toBeUndefined()
    expect(controller.state).toBe('cancelled')
    expect(recorder.stopCalls).toBe(1)
    expect(recorder.state).toBe('inactive')
    for (const track of stream.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is idempotent — a repeated cancel never re-stops anything', async () => {
    const { controller, recorder, stream } = await startFakeRecording(2)
    controller.cancel()
    expect(() => controller.cancel()).not.toThrow()
    expect(() => controller.cancel()).not.toThrow()
    expect(recorder.stopCalls).toBe(1)
    for (const track of stream.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
  })

  it('leaves NO blob path: late recorder events land nowhere and stop() rejects', async () => {
    const { controller, recorder } = await startFakeRecording(1)
    controller.cancel()
    // A cancelled session detached its handlers — the ghost events a real
    // recorder could still deliver must be absorbed, not assembled.
    recorder.emitChunk('ghost')
    recorder.emitStop()
    await expect(controller.stop()).rejects.toThrow('voice recording was cancelled')
    // Even past the cap nothing stirs: the timer died with the cancel.
    vi.advanceTimersByTime(VOICE_NOTE_MAX_DURATION_MS + 60_000)
    expect(recorder.stopCalls).toBe(1)
    expect(controller.state).toBe('cancelled')
  })

  it('cancel() after stop() is a no-op — the clip already exists and survives', async () => {
    const { controller, recorder, stream } = await startFakeRecording(1)
    const pending = controller.stop()
    expect(controller.state).toBe('stopped')
    controller.cancel()
    recorder.emitChunk('kept')
    recorder.emitStop()
    const clip = await pending
    expect(clip.blob.size).toBe(4)
    expect(clip.blob.type).toBe(PREFERRED_MIME)
    expect(recorder.stopCalls).toBe(1)
    expect(stream.tracks[0]?.stop).toHaveBeenCalledTimes(1)
  })
})

describe('the 5-minute cap (issue #391, task 1)', () => {
  it('auto-stops by itself at the cap: recorder halted, onAutoStop fired, the clip resolves via stop(), tracks stopped', async () => {
    const { controller, recorder, stream } = await startFakeRecording(2)
    const onAutoStop = vi.fn()
    controller.onAutoStop = onAutoStop

    vi.advanceTimersByTime(VOICE_NOTE_MAX_DURATION_MS - 1)
    expect(recorder.stopCalls).toBe(0)
    expect(onAutoStop).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onAutoStop).toHaveBeenCalledTimes(1)
    expect(recorder.stopCalls).toBe(1)
    expect(recorder.state).toBe('inactive')

    // The UI's contract on auto-stop: take the clip through stop() — safe
    // after the fact. The recorder completes like a real one: chunk, stop.
    recorder.emitChunk('cap')
    recorder.emitStop()
    const clip = await controller.stop()
    expect(clip.blob.size).toBe(3)
    expect(clip.blob.type).toBe(PREFERRED_MIME)
    expect(clip.mime).toBe(PREFERRED_MIME)
    expect(clip.durationMs).toBe(VOICE_NOTE_MAX_DURATION_MS)
    for (const track of stream.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an explicit stop() disarms the cap — no stray auto-stop on an ending session', async () => {
    const { controller, recorder } = await startFakeRecording(1)
    const onAutoStop = vi.fn()
    controller.onAutoStop = onAutoStop

    const pending = controller.stop()
    vi.advanceTimersByTime(VOICE_NOTE_MAX_DURATION_MS * 2)
    expect(onAutoStop).not.toHaveBeenCalled()
    expect(recorder.stopCalls).toBe(1)

    recorder.emitChunk('tail')
    recorder.emitStop()
    const clip = await pending
    // Duration is the stop-EVENT delta: the take "ran" for two caps of fake
    // time before the recorder finished.
    expect(clip.durationMs).toBe(VOICE_NOTE_MAX_DURATION_MS * 2)
  })
})

describe('recorder errors (issue #391, task 1)', () => {
  it('fails honestly: the pending stop() rejects with the recorder\'s error and the teardown runs', async () => {
    const { controller, recorder, stream } = await startFakeRecording(2)
    const pending = controller.stop()
    recorder.emitError(new Error('recorder blew up mid-take'))
    await expect(pending).rejects.toThrow('recorder blew up mid-take')
    expect(controller.state).toBe('stopped')
    for (const track of stream.tracks) expect(track.stop).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    // The same rejection resurfaces through later stop() calls — no dangling
    // promise, no zombie clip.
    await expect(controller.stop()).rejects.toThrow('recorder blew up mid-take')
  })

  it('an unobserved recorder error never becomes an unhandled rejection', async () => {
    const { recorder } = await startFakeRecording(1)
    recorder.emitError(new Error('nobody was listening'))
    // The session's settled promise is rejected internally but marked
    // handled; drain the microtask queue — vitest fails the run on an
    // unhandled rejection, so silence here IS the assertion.
    await Promise.resolve()
    await Promise.resolve()
  })
})

describe('honest degradation (issue #391, task 1)', () => {
  it('rejects before any getUserMedia when MediaRecorder is undefined — no recorder, no timers', async () => {
    vi.unstubAllGlobals()
    expect('MediaRecorder' in globalThis).toBe(false)
    const getUserMedia = vi.fn()
    installMediaDevices(getUserMedia)

    await expect(startVoiceRecording()).rejects.toThrow('not supported')
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(FakeMediaRecorder.instances).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects before any getUserMedia when the probe table supports nothing', async () => {
    installSupportedMimes([])
    const getUserMedia = vi.fn()
    installMediaDevices(getUserMedia)

    await expect(startVoiceRecording()).rejects.toThrow('not supported')
    expect(getUserMedia).not.toHaveBeenCalled()
    expect(FakeMediaRecorder.instances).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects when there is no mediaDevices at all — nothing constructed, no timers armed', async () => {
    installSupportedMimes([PREFERRED_MIME])
    // No navigator.mediaDevices installed: the jsdom baseline.

    await expect(startVoiceRecording()).rejects.toThrow()
    expect(FakeMediaRecorder.instances).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a permission-denied getUserMedia propagates UNWRAPPED and leaves NOTHING behind (the getDisplayMedia-style leak check)', async () => {
    const getUserMedia = vi.fn(async () => {
      throw new Error('NotAllowedError: Permission denied')
    })
    installMediaDevices(getUserMedia)
    installSupportedMimes([PREFERRED_MIME])

    await expect(startVoiceRecording()).rejects.toThrow('Permission denied')
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    // The controller never exists — and with it, no cap timer.
    expect(FakeMediaRecorder.instances).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a recorder that lies about isTypeSupported (construction throws) leaks no stream', async () => {
    const stream = new FakeMediaStream(1)
    const getUserMedia = vi.fn(async () => stream as unknown as MediaStream)
    installMediaDevices(getUserMedia)
    installSupportedMimes([PREFERRED_MIME])
    class MimeRejectingRecorder extends FakeMediaRecorder {
      constructor(streamArg: unknown, options?: MediaRecorderOptions) {
        super(streamArg, options)
        throw new Error('NotSupportedError: the probe lied')
      }
    }
    vi.stubGlobal('MediaRecorder', MimeRejectingRecorder)

    await expect(startVoiceRecording()).rejects.toThrow('the probe lied')
    expect(stream.tracks[0]?.stop).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a start() that throws tears the whole session down — tracks stopped, timer cleared', async () => {
    const stream = new FakeMediaStream(1)
    const getUserMedia = vi.fn(async () => stream as unknown as MediaStream)
    installMediaDevices(getUserMedia)
    installSupportedMimes([PREFERRED_MIME])
    class StartFailingRecorder extends FakeMediaRecorder {
      start(): void {
        throw new Error('start refused')
      }
    }
    vi.stubGlobal('MediaRecorder', StartFailingRecorder)

    await expect(startVoiceRecording()).rejects.toThrow('start refused')
    expect(stream.tracks[0]?.stop).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('voiceNoteFilename (issue #391, task 1)', () => {
  it('renders the exact gritos-voice-<YYYYMMDD-HHmmss>.<ext> scheme', () => {
    expect(voiceNoteFilename(new Date(2026, 11, 31, 14, 5, 9), 'webm')).toBe(
      'gritos-voice-20261231-140509.webm',
    )
  })

  it('zero-pads every field and passes the extension through verbatim', () => {
    expect(voiceNoteFilename(new Date(2027, 0, 2, 3, 4, 5), 'mp4')).toBe(
      'gritos-voice-20270102-030405.mp4',
    )
    expect(voiceNoteFilename(new Date(2000, 5, 15, 23, 59, 59), 'ogg')).toBe(
      'gritos-voice-20000615-235959.ogg',
    )
  })
})
