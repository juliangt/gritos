// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { QrVerifyModal } from '../src/components/dm/QrVerifyModal'
import { buildContactLink } from '../src/lib/shareLinks'
import { buildQrMatrix, type QrMatrix } from '../src/lib/qr'
import { qrOnscreenCssSize, qrOnscreenModulePx, qrPixelSize } from '../src/lib/qrCanvas'
import { TOFU_STORAGE_KEY, pinTofuFingerprint } from '../src/lib/tofu'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { pt } from '../src/i18n/pt'

/**
 * Issue #392 (task 2) — the two-pane QR verify modal. The `qrScan` module is
 * mocked with controllable stubs (task 1 proved vi.mock intercepts even the
 * module's DYNAMIC jsqr import, and the same seam stands for the component
 * tests): `startCamera`/`stopCamera`/`scanFrame` are the recording fakes
 * every camera assertion reads, while `parseContactFingerprint` stays REAL —
 * the payloads below are genuine contact links, so the modal's canonical
 * comparison runs against the true parser. No real camera, no real decode.
 *
 * Focus-trap/dialog assertions follow the Modal-contract mold
 * (tests/settingsModal.test.tsx: role="dialog" + aria-modal through the
 * shared `Modal`, Esc through the trap, focus returned to the opener); the
 * fake-timer mold for the poll interval is tests/contactFlow.test.tsx's
 * waiting ticker (vi.useFakeTimers → act(advanceTimersByTime) → real timers
 * in finally).
 */

const { startCamera, stopCamera, scanFrame } = vi.hoisted(() => ({
  startCamera: vi.fn(),
  stopCamera: vi.fn(),
  scanFrame: vi.fn(),
}))

vi.mock('../src/lib/qrScan', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/qrScan')>()
  return {
    ...actual,
    startCamera,
    stopCamera,
    scanFrame,
  }
})

// --- Fixtures -------------------------------------------------------------

/** The local identity's canonical fingerprint (the QR's `#contact=` value). */
const FP_SELF = 'A31F09BC77D24E5A51C0FFEE12345678'
/** The channel's pinned peer fingerprint — the TOFU target (spaced-stored spelling). */
const FP_PEER = 'B22E1ADC88E35F6B62D1AFFE23456789'
/** A different valid fingerprint — the mismatch payload. */
const FP_OTHER = 'C33F2BED99F46A7C73E2BFFE3456789A'

// The spaced 8×4 display forms the modal must render (issue #23).
const FP_SELF_SPACED = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'
const FP_PEER_SPACED = 'B22E 1ADC 88E3 5F6B 62D1 AFFE 2345 6789'
const FP_OTHER_SPACED = 'C33F 2BED 99F4 6A7C 73E2 BFFE 3456 789A'

// --- The en copy, pinned locally (the exact-text contract) ----------------

const DIALOG_LABEL = 'Verify zorro-b with a QR code'
const CLOSE_ARIA = 'Close the verification dialog'
const SHOW_HEADING = 'This is you'
const SHOW_NOTE =
  'Any camera app can read this code — the fingerprint below spells out the same identity.'
const SCAN_HEADING = 'Scan your contact'
const START_BUTTON = 'Start camera'
const VIDEO_LABEL = 'Camera preview — point it at your contact’s QR code'
const STARTING_NOTE = 'Starting the camera…'
const SCANNING_NOW = 'Looking for a gritos contact code…'
const FOREIGN_NOTICE =
  'This QR is not a gritos contact code — point the camera at your contact’s code.'
const TRUST_NOTE = 'The camera runs locally — frames are decoded on this device and never sent.'
const MATCH_TITLE = 'Verified — the fingerprint matches'
const MATCH_NOTE = 'The fingerprint you scanned matches the one pinned for this conversation.'
const MISMATCH_TITLE = 'The scanned fingerprint does not match'
const MISMATCH_EXPLAIN =
  'This can be a different identity — or an interception attempt. Nothing was changed: the fingerprint pinned for this conversation stays as it was.'
const SCANNED_LABEL = 'Scanned'
const PINNED_LABEL = 'Pinned'
const ERROR_DENIED =
  'Camera access was denied. You can allow it in your browser’s site settings and try again.'
const ERROR_NO_CAMERA =
  'No camera was found on this device. You can still verify by comparing the fingerprints by eye.'
const ERROR_UNAVAILABLE =
  'Scanning is unavailable on this device: the QR decoder is not working. You can still verify by comparing the fingerprints by eye.'
const ERROR_CAMERA_FAILED =
  'The camera could not be started. Close other apps that may be using it and try again.'

// --- Camera/scan fakes ----------------------------------------------------

/** A structural MediaStream whose single track records its stop() call. */
function makeFakeStream(): MediaStream {
  return { getTracks: () => [{ kind: 'video', stop: vi.fn() }] } as unknown as MediaStream
}

/** The default per-test stubs: the camera attaches (mimicking the real
 * startCamera contract) and every polled frame decodes to nothing. */
function stubHappyCamera(): void {
  startCamera.mockImplementation(async (video: HTMLVideoElement) => {
    const stream = makeFakeStream()
    video.srcObject = stream
    return stream
  })
  stopCamera.mockImplementation((stream: MediaStream | null, video: HTMLVideoElement | null) => {
    for (const track of stream?.getTracks() ?? []) (track as { stop: () => void }).stop()
    if (video !== null) video.srcObject = null
  })
  scanFrame.mockResolvedValue(null)
}

// --- Rendering helpers ----------------------------------------------------

function baseProps(overrides: Partial<Parameters<typeof QrVerifyModal>[0]> = {}) {
  return {
    open: true,
    peerNick: 'zorro-b',
    peerId: 'peer-a',
    peerFingerprint: FP_PEER,
    myFingerprint: FP_SELF,
    onVerified: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  }
}

/** Harness wiring the parent seam for real: `onClose` flips `open`, so the
 * close paths (✕ / Esc / backdrop) actually unmount the dialog. */
function VerifyHarness(props: { peerFingerprint?: string | null } = {}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open verify
      </button>
      <QrVerifyModal
        {...baseProps({ open, onClose: () => setOpen(false) })}
        peerFingerprint={props.peerFingerprint ?? FP_PEER}
      />
    </>
  )
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
  stubHappyCamera()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

// --- Both panes on open ---------------------------------------------------

describe('QrVerifyModal — the two panes on open (issue #392, task 2)', () => {
  it('renders the named dialog with both panes, the painted self QR and the spaced fingerprint', () => {
    render(<QrVerifyModal {...baseProps()} />)

    // The shared Modal contract: role="dialog" + aria-modal, named after
    // the peer, focus moved inside by the trap.
    const dialog = screen.getByRole('dialog', { name: DIALOG_LABEL })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(document.activeElement).not.toBe(document.body)
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Pane 1 ("this is you"): the QR surface + the analog fallback. (The
    // module-exact paint assertion lives in the canvas test below — jsdom
    // needs the getContext stub for geometry.)
    expect(screen.getByRole('heading', { name: SHOW_HEADING })).toBeInTheDocument()
    expect(
      screen.getByRole('img', { name: 'QR code with your contact link' }),
    ).toBeInTheDocument()
    expect(screen.getByText(FP_SELF_SPACED)).toBeInTheDocument()
    expect(screen.getByText(SHOW_NOTE)).toBeInTheDocument()

    // Pane 2 ("scan theirs"): the gesture state — and NO live camera yet.
    expect(screen.getByRole('heading', { name: SCAN_HEADING })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: START_BUTTON })).toBeInTheDocument()
    expect(screen.queryByText(SCANNING_NOW)).not.toBeInTheDocument()
    expect(document.querySelector('video')).toBeNull()
    expect(startCamera).not.toHaveBeenCalled()
  })

  it('the self QR is painted module-exact over buildContactLink(myFingerprint)', () => {
    // The RecordingContext mold of tests/contactFlow.test.tsx: jsdom ships
    // no canvas, so the painter's exact fillRect calls are the assertion.
    const contexts = new WeakMap<HTMLCanvasElement, { rects: Array<unknown> }>()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      let context = contexts.get(this)
      if (context === undefined) {
        context = { rects: [] }
        contexts.set(this, context)
      }
      return {
        set fillStyle(_value: string) {},
        fillRect(..._args: unknown[]) {
          context!.rects.push({})
        },
      } as unknown as CanvasRenderingContext2D
    })
    render(<QrVerifyModal {...baseProps()} />)

    const link = buildContactLink(FP_SELF)
    const matrix: QrMatrix = buildQrMatrix(link)
    let dark = 0
    for (let row = 0; row < matrix.moduleCount; row++) {
      for (let col = 0; col < matrix.moduleCount; col++) if (matrix.isDark(row, col)) dark++
    }
    const canvas = screen.getByRole('img', {
      name: 'QR code with your contact link',
    }) as HTMLCanvasElement
    // The G5 integer scaling of the QrSharePopover discipline: the backing
    // store at the whole px/module (DPR clamped to 1 in jsdom) and the CSS
    // box an exact multiple of the module grid — no level resamples.
    const modulePx = qrOnscreenModulePx(matrix.moduleCount)
    expect(canvas.width).toBe(qrPixelSize(matrix.moduleCount, modulePx))
    expect(canvas.height).toBe(canvas.width)
    expect(canvas.style.width).toBe(`${qrOnscreenCssSize(matrix.moduleCount)}px`)
    const context = contexts.get(canvas)
    // One white quiet-zone fill + one rect per dark module.
    expect(context?.rects).toHaveLength(1 + dark)
  })
})

// --- The gesture gate -----------------------------------------------------

describe('QrVerifyModal — the camera gesture gate', () => {
  it('starts the camera only on the explicit Start click and binds the stream to the preview', async () => {
    render(<QrVerifyModal {...baseProps()} />)
    expect(startCamera).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))

    await waitFor(() => expect(startCamera).toHaveBeenCalledTimes(1))
    // The camera NEVER auto-started on open — the gesture is the only entry.
    expect(startCamera).toHaveBeenCalledWith(expect.any(HTMLVideoElement))

    // The preview binds the stream the scanner returned.
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull())
    const video = document.querySelector('video') as HTMLVideoElement
    expect(video.getAttribute('aria-label')).toBe(VIDEO_LABEL)
    expect(video.srcObject).not.toBeNull()
    expect(screen.getByText(SCANNING_NOW)).toBeInTheDocument()
    // Trust copy rides every scan-pane state.
    expect(screen.getByText(TRUST_NOTE)).toBeInTheDocument()
    expect(screen.queryByText(STARTING_NOTE)).not.toBeInTheDocument()
  })

  it('shows the honest starting state while the permission prompt is up', async () => {
    // A camera that answers slowly: the starting note is the visible state.
    const deferred: { resolve?: (stream: MediaStream) => void } = {}
    startCamera.mockImplementation(
      (video: HTMLVideoElement) =>
        new Promise<MediaStream>((resolve) => {
          deferred.resolve = (stream) => {
            video.srcObject = stream
            resolve(stream)
          }
        }),
    )
    render(<QrVerifyModal {...baseProps()} />)
    fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))

    expect(screen.getByText(STARTING_NOTE)).toBeInTheDocument()
    expect(document.querySelector('video')).not.toBeNull()

    await act(async () => {
      deferred.resolve?.(makeFakeStream())
    })
    expect(screen.getByText(SCANNING_NOW)).toBeInTheDocument()
    expect(screen.queryByText(STARTING_NOTE)).not.toBeInTheDocument()
  })
})

// --- Match / mismatch / foreign -------------------------------------------

/** Advances one poll tick (the 150 ms interval) and flushes the decode. */
async function pollTick(ms = 150): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('QrVerifyModal — match (issue #392, task 2)', () => {
  it('a scanned fingerprint equal to the pin verifies: success state, one report, camera released', async () => {
    pinTofuFingerprint('peer-a', FP_PEER) // pre-seeded pin — the modal must not touch it
    const onVerified = vi.fn()
    scanFrame.mockResolvedValue({ text: `#contact=${FP_PEER}`, source: 'jsqr' })
    render(<QrVerifyModal {...baseProps({ onVerified })} />)

    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
      await act(async () => {})
      await pollTick()

      // The success state stays visible (auto-dismissal is the parent's).
      expect(screen.getByText(MATCH_TITLE)).toBeInTheDocument()
      expect(screen.getByText(MATCH_NOTE)).toBeInTheDocument()
      expect(onVerified).toHaveBeenCalledTimes(1)
      // The camera released at the match: tracks stopped, preview gone.
      expect(stopCamera).toHaveBeenCalledTimes(1)
      expect(stopCamera).toHaveBeenCalledWith(expect.anything(), expect.anything())
      expect(document.querySelector('video')).toBeNull()
      // The poll loop is cancelled: further ticks never decode again.
      await pollTick(600)
      expect(scanFrame).toHaveBeenCalledTimes(1)
      expect(onVerified).toHaveBeenCalledTimes(1)
      // No gesture button after the match — the state holds until dismissed.
      expect(screen.queryByRole('button', { name: START_BUTTON })).not.toBeInTheDocument()
      // The modal itself NEVER writes TOFU — the parent's seam is the only write.
      expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBe(
        JSON.stringify({ 'peer-a': { fingerprint: FP_PEER } }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('compares canonically: a spaced stored pin matches the canonical scanned payload', async () => {
    const onVerified = vi.fn()
    // The channel stores the SPACED display string (the room/manual path
    // spelling, DmChannel.peerFingerprint) — the canonical comparison must
    // still match the scanned canonical fingerprint.
    scanFrame.mockResolvedValue({ text: FP_PEER, source: 'barcode-detector' })
    render(
      <QrVerifyModal {...baseProps({ onVerified, peerFingerprint: FP_PEER_SPACED })} />,
    )

    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
      await act(async () => {})
      await pollTick()
      expect(screen.getByText(MATCH_TITLE)).toBeInTheDocument()
      expect(onVerified).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('QrVerifyModal — mismatch (issue #392, task 2)', () => {
  it('a different fingerprint fails honestly: both spaced fingerprints, no verify, no write', async () => {
    pinTofuFingerprint('peer-a', FP_PEER)
    const onVerified = vi.fn()
    scanFrame.mockResolvedValue({ text: `#contact=${FP_OTHER}`, source: 'jsqr' })
    render(<QrVerifyModal {...baseProps({ onVerified })} />)

    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
      await act(async () => {})
      await pollTick()

      // The alarm is an alert; the facts are BOTH fingerprints, spaced.
      const alert = screen.getByRole('alert')
      expect(alert).toHaveTextContent(MISMATCH_TITLE)
      expect(alert).toHaveTextContent(MISMATCH_EXPLAIN)
      expect(alert).toHaveTextContent(SCANNED_LABEL)
      expect(alert).toHaveTextContent(FP_OTHER_SPACED)
      expect(alert).toHaveTextContent(PINNED_LABEL)
      expect(alert).toHaveTextContent(FP_PEER_SPACED)
      // No verify, no storage write of any kind: nothing was changed.
      expect(onVerified).not.toHaveBeenCalled()
      expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBe(
        JSON.stringify({ 'peer-a': { fingerprint: FP_PEER } }),
      )
      // Camera released; the state is terminal for the session.
      expect(stopCamera).toHaveBeenCalledTimes(1)
      expect(document.querySelector('video')).toBeNull()
      expect(screen.queryByRole('button', { name: START_BUTTON })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('QrVerifyModal — foreign QR (issue #392, task 2)', () => {
  it('a non-Gritos payload shows the calm notice and the camera keeps running', async () => {
    scanFrame
      .mockResolvedValueOnce({ text: 'WIFI:T:WPA;S:cafe-net;P:secret;;', source: 'jsqr' })
      .mockResolvedValue(null)
    render(<QrVerifyModal {...baseProps()} />)

    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
      await act(async () => {})
      await pollTick()

      expect(screen.getByText(FOREIGN_NOTICE)).toBeInTheDocument()
      // The camera keeps running: the preview stays mounted and the loop
      // keeps polling for the next frame.
      expect(document.querySelector('video')).not.toBeNull()
      expect(stopCamera).not.toHaveBeenCalled()
      await pollTick()
      expect(scanFrame.mock.calls.length).toBeGreaterThanOrEqual(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

// --- Close paths and lifecycle ---------------------------------------------

describe('QrVerifyModal — close paths release the camera (issue #392, task 2)', () => {
  async function openAndStartScanning(): Promise<HTMLVideoElement> {
    render(<VerifyHarness />)
    fireEvent.click(screen.getByRole('button', { name: 'Open verify' }))
    expect(screen.getByRole('dialog', { name: DIALOG_LABEL })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
    await waitFor(() => expect(startCamera).toHaveBeenCalledTimes(1))
    return document.querySelector('video') as HTMLVideoElement
  }

  it('the ✕ stops the stream, unmounts cleanly, and reopening shows the gesture state', async () => {
    const video = await openAndStartScanning()
    const stream = video.srcObject as MediaStream

    fireEvent.click(screen.getByRole('button', { name: CLOSE_ARIA }))

    expect(stopCamera).toHaveBeenCalledWith(stream, video)
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: DIALOG_LABEL })).not.toBeInTheDocument(),
    )
    expect(video.srcObject).toBeNull()

    // Reopening resets to the gesture state — no auto camera.
    fireEvent.click(screen.getByRole('button', { name: 'Open verify' }))
    expect(screen.getByRole('dialog', { name: DIALOG_LABEL })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: START_BUTTON })).toBeInTheDocument()
    expect(document.querySelector('video')).toBeNull()
    expect(startCamera).toHaveBeenCalledTimes(1)
  })

  it('Esc through the focus trap stops the stream and returns focus to the opener', async () => {
    render(<VerifyHarness />)
    // The drawerFocusTrap mold: a keyboard user focuses the opener before
    // opening, so the trap has an opener to return focus to.
    const opener = screen.getByRole('button', { name: 'Open verify' })
    opener.focus()
    fireEvent.click(opener)
    expect(screen.getByRole('dialog', { name: DIALOG_LABEL })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
    await waitFor(() => expect(startCamera).toHaveBeenCalledTimes(1))
    const video = document.querySelector('video') as HTMLVideoElement
    const stream = video.srcObject as MediaStream

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(stopCamera).toHaveBeenCalledWith(stream, video)
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: DIALOG_LABEL })).not.toBeInTheDocument(),
    )
    expect(document.activeElement).toBe(opener)
  })

  it('a backdrop close releases the camera the same way', async () => {
    const video = await openAndStartScanning()
    const stream = video.srcObject as MediaStream
    const overlay = screen.getByRole('dialog', { name: DIALOG_LABEL })
      .parentElement as HTMLElement

    fireEvent.mouseDown(overlay)

    expect(stopCamera).toHaveBeenCalledWith(stream, video)
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: DIALOG_LABEL })).not.toBeInTheDocument(),
    )
  })

  it('unmount releases the camera even without a close click (no leaked tracks)', async () => {
    const onVerified = vi.fn()
    const { unmount } = render(<QrVerifyModal {...baseProps({ onVerified })} />)
    fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
    await waitFor(() => expect(startCamera).toHaveBeenCalledTimes(1))

    unmount()

    // The stream's tracks are stopped on the way out. The video element is
    // already detached at cleanup time (React nulls refs before passive
    // cleanups run), so the second arg is null — the stopCamera total-null
    // contract; the TRACKS are what hold the camera.
    expect(stopCamera).toHaveBeenCalledTimes(1)
    const [releasedStream, releasedVideo] = stopCamera.mock.calls[0] as unknown[]
    expect(releasedStream).not.toBeNull()
    expect(releasedVideo).toBeNull()
  })
})

// --- Honest error states ----------------------------------------------------

describe('QrVerifyModal — honest error states (issue #392, task 2)', () => {
  it('a denied permission renders its alert and keeps the gesture available', async () => {
    startCamera.mockRejectedValue(new DOMException('denied', 'NotAllowedError'))
    render(<QrVerifyModal {...baseProps()} />)
    fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(ERROR_DENIED))
    // The preview never mounted; the retry entry stays.
    expect(document.querySelector('video')).toBeNull()
    expect(screen.getByRole('button', { name: START_BUTTON })).toBeInTheDocument()
  })

  it('an absent camera renders the no-camera alert', async () => {
    startCamera.mockRejectedValue(new DOMException('no device', 'NotFoundError'))
    render(<QrVerifyModal {...baseProps()} />)
    fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(ERROR_NO_CAMERA))
    expect(screen.queryByRole('alert')).not.toHaveTextContent(ERROR_DENIED)
  })

  it('any other start failure renders the generic camera-failed alert', async () => {
    startCamera.mockRejectedValue(new DOMException('in use', 'NotReadableError'))
    render(<QrVerifyModal {...baseProps()} />)
    fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(ERROR_CAMERA_FAILED))
  })

  it('a scanFrame rejection (the broken-decode state) renders the honest unavailable alert', async () => {
    render(<QrVerifyModal {...baseProps()} />)

    // Fake timers BEFORE the gesture (the contactFlow mold): the poll
    // interval must be created under them to advance deterministically.
    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: START_BUTTON }))
      await act(async () => {}) // flush the startCamera promise → scanning
      expect(screen.getByText(SCANNING_NOW)).toBeInTheDocument()

      scanFrame.mockRejectedValue(new Error('chunk failed to load'))
      await pollTick()

      expect(screen.getByRole('alert')).toHaveTextContent(ERROR_UNAVAILABLE)
      // The broken session released its camera.
      expect(stopCamera).toHaveBeenCalledTimes(1)
      expect(document.querySelector('video')).toBeNull()
      // The gesture is available again for a fresh attempt.
      expect(screen.getByRole('button', { name: START_BUTTON })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

// --- Trust copy (pinned verbatim in all three locales) ----------------------

describe('QrVerifyModal — trust copy pins (issue #392, task 2)', () => {
  it('pins the local-processing trust line verbatim in en, es and pt', () => {
    expect(en['dm.qrVerify.localProcessingNote']).toBe(TRUST_NOTE)
    expect(es['dm.qrVerify.localProcessingNote']).toBe(
      'La cámara funciona en local — los fotogramas se decodifican en este dispositivo y nunca se envían.',
    )
    expect(pt['dm.qrVerify.localProcessingNote']).toBe(
      'A câmera funciona localmente — os quadros são decodificados neste dispositivo e nunca são enviados.',
    )
  })

  it('pins the nothing-was-changed mismatch disclosure verbatim in en, es and pt', () => {
    expect(en['dm.qrVerify.mismatchExplain']).toBe(MISMATCH_EXPLAIN)
    expect(es['dm.qrVerify.mismatchExplain']).toBe(
      'Puede ser otra identidad o un intento de interceptación. No se cambió nada: la huella fijada para esta conversación sigue como estaba.',
    )
    expect(pt['dm.qrVerify.mismatchExplain']).toBe(
      'Pode ser outra identidade ou uma tentativa de interceptação. Nada foi alterado: a impressão digital fixada para esta conversa continua como estava.',
    )
  })

  it('every dm.qrVerify key exists in all three dictionaries (compile parity is not enough for the pin)', () => {
    const qrKeys = Object.keys(en).filter((key) => key.startsWith('dm.qrVerify.'))
    expect(qrKeys.length).toBeGreaterThan(15)
    for (const key of qrKeys) {
      expect(es[key as keyof typeof es], `${key} in es`).toBeTruthy()
      expect(pt[key as keyof typeof pt], `${key} in pt`).toBeTruthy()
    }
  })
})
