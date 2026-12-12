import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '../common/Modal'
import { HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'
import { canonicalFingerprint } from '../../lib/crypto/dm'
import { displayFingerprint } from '../../lib/crypto/identity'
import { buildQrMatrix } from '../../lib/qr'
import {
  paintQr,
  qrDevicePixelRatio,
  qrOnscreenCssSize,
  qrOnscreenModulePx,
} from '../../lib/qrCanvas'
import {
  parseContactFingerprint,
  scanFrame,
  startCamera,
  stopCamera,
} from '../../lib/qrScan'
import { buildContactLink } from '../../lib/shareLinks'
import { useT, type TranslationKey } from '../../i18n/index'

/**
 * Issue #392 (task 2) — the two-pane QR verify modal behind the DM header's
 * verification affordance: the out-of-band fingerprint check (issue #23,
 * audit G2) where BOTH sides of a DM show their own code and scan the
 * other's, so the match — not a hand-copied string — marks the pin verified.
 *
 * Prop contract (Task 3 renders this from DmHeader):
 *  - `open` / `onClose` — the modal visibility seam; every close path
 *    (✕, Esc, backdrop) funnels through one handler that releases the
 *    camera BEFORE the parent flips `open`.
 *  - `peerNick` — the channel peer's display nickname; the dialog's visible
 *    title and accessible name name them (`dm.qrVerify.dialogLabel`).
 *  - `peerId` — the channel's TOFU key (DmChannel.peerId). Carried as part
 *    of the channel facts for the parent's wiring; the modal NEVER writes
 *    storage, so no behavior keys on it (see `onVerified`).
 *  - `peerFingerprint` — the channel's pinned fingerprint (the TOFU target,
 *    `DmChannel.peerFingerprint` in either stored spelling). The scanned
 *    payload is compared against its CANONICAL form. The scan pane renders
 *    only when it is non-null — without a pin there is nothing to verify.
 *  - `myFingerprint` — the local identity's display fingerprint, exactly
 *    `useAppStore.identity.fingerprint` (the same value ContactFlow's "My
 *    contact" pane shares; the QR encodes `buildContactLink` of it and the
 *    spaced text renders through `displayFingerprint` — no new derivation).
 *  - `onVerified()` — the parent's mark-verified seam, called ONCE per scan
 *    on a canonical match. The modal NEVER writes TOFU itself (no
 *    `gritos:tofu` touch anywhere here): it reports the match and the
 *    parent lights the existing ✓ through its own store seam.
 *  - `onClose()` — the parent's close seam.
 *
 * Panes:
 *  - "This is you": a QR canvas of `buildContactLink(myFingerprint)` with
 *    the QrSharePopover rendering discipline (integer module scaling, DPR
 *    clamped backing store, fixed dark-on-light palette — scannability
 *    trumps theme, `lib/qrCanvas.ts`), plus the spaced 8×4 fingerprint as
 *    the analog fallback and a note that any camera app can read the code.
 *  - "Scan your contact": an explicit Start-camera GESTURE button — the
 *    camera never auto-starts on open — then the live preview via
 *    `startCamera` and a poll loop (a `QR_VERIFY_POLL_INTERVAL_MS`
 *    `setInterval`, chosen over rAF for determinism under fake timers and
 *    because scanFrame cost is bounded by the jsqr working cap) calling
 *    `scanFrame`. On a decode: `stopCamera` immediately, then
 *    `parseContactFingerprint` and the canonical comparison —
 *     · match → success state + `onVerified()` once; the state stays
 *       visible until dismissed (auto-dismissal is the parent's business),
 *     · mismatch → the key-changed guidance tone: both fingerprints in the
 *       spaced display form, the honest "different identity or interception
 *       attempt" statement, and that NOTHING was changed — no write, no
 *       verify,
 *     · parse failure (a foreign QR) → a calm notice while the camera keeps
 *       running: the user just points at another QR.
 *
 * Honest error states (each a visible scan-pane state, never a silent
 * failure or a browser alert): camera denied, no camera found, scanning
 * unavailable (a `scanFrame` rejection — the one genuinely broken decode
 * state, see the qrScan docblock) and a generic camera start failure. After
 * a start failure the gesture button returns, so a denied permission can be
 * retried from the same dialog.
 *
 * Lifecycle: the camera is released on EVERY close path and on unmount —
 * one `releaseCamera` (stops every track, clears the interval, bumps a
 * generation counter that retires in-flight `getUserMedia`/`scanFrame`
 * results so no setState lands after close/unmount) — and reopening lands
 * back on the gesture state. A close while the permission prompt is still
 * up stops the freshly granted stream the moment it arrives.
 *
 * a11y: the shared `Modal` primitive carries role="dialog" + aria-modal,
 * the Tab/Esc focus trap and the focus return to the opener; outcome states
 * are live regions (role="status" for the calm ones, role="alert" for the
 * security-relevant ones, the DmHeader key-changed pattern).
 */

/**
 * The scan-pane poll cadence, in milliseconds. An interval (not rAF): the
 * loop must also run while the tab is partially obscured, stay cheap on
 * slow devices and be deterministic to drive under fake timers in tests;
 * 150 ms decodes ~7 frames/second, far past what a hand-held camera needs
 * to land on a QR, while `scanFrame`'s jsqr working cap bounds each step.
 */
const QR_VERIFY_POLL_INTERVAL_MS = 150

/**
 * The scan-pane phases. `idle` is the gesture state; `starting`/`scanning`
 * mount the live preview; `match`/`mismatch` are terminal for the session
 * (the way out is close/reopen); the four error states return to the
 * gesture button so a retry needs no close.
 */
type ScanPhase =
  | 'idle'
  | 'starting'
  | 'scanning'
  | 'match'
  | 'mismatch'
  | 'denied'
  | 'no-camera'
  | 'camera-failed'
  | 'unavailable'

/** The error phases: each renders its honest line AND the gesture button. */
type ErrorPhase = 'denied' | 'no-camera' | 'camera-failed' | 'unavailable'

const ERROR_PHASES: ReadonlySet<ErrorPhase> = new Set([
  'denied',
  'no-camera',
  'camera-failed',
  'unavailable',
])

/** The i18n key of each error phase (the honest per-failure wording). */
const ERROR_PHASE_KEYS: Record<ErrorPhase, TranslationKey> = {
  denied: 'dm.qrVerify.errorDenied',
  'no-camera': 'dm.qrVerify.errorNoCamera',
  'camera-failed': 'dm.qrVerify.errorCameraFailed',
  unavailable: 'dm.qrVerify.errorUnavailable',
}

/**
 * Maps a `startCamera` rejection to its honest phase. Classified
 * structurally (the error's `name`), so the typed DOMExceptions and the
 * plain-Error stubs of the tests both land: permission refusals read as
 * `denied`, an absent device as `no-camera`, and everything else — a busy
 * camera, an insecure context, the unexpected — as the generic start
 * failure. Never swallowed: every branch is a visible state.
 */
function classifyCameraStartError(error: unknown): ScanPhase {
  const name =
    typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied'
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return 'no-camera'
  }
  return 'camera-failed'
}

export function QrVerifyModal(props: {
  open: boolean
  /** The channel peer's display nickname (names the dialog). */
  peerNick: string
  /** The channel's TOFU key — carried with the channel facts, never written. */
  peerId: string
  /** The channel's pinned fingerprint (the TOFU target); null renders no scan pane. */
  peerFingerprint: string | null
  /** The local identity's display fingerprint (`useAppStore.identity.fingerprint`). */
  myFingerprint: string | null
  /** The parent's mark-verified seam — called once per successful scan; the modal never writes TOFU. */
  onVerified: () => void
  /** The parent's close seam. */
  onClose: () => void
}) {
  const t = useT()
  const { open, peerNick, peerFingerprint, myFingerprint, onVerified, onClose } = props

  // The scan state machine (see `ScanPhase`). `mismatchScanned` holds the
  // canonical scanned fingerprint of a mismatch for the side-by-side
  // display; `foreignNotice` is the calm non-Gritos-QR notice, cleared as
  // soon as a terminal outcome replaces it.
  const [phase, setPhase] = useState<ScanPhase>('idle')
  const [mismatchScanned, setMismatchScanned] = useState<string | null>(null)
  const [foreignNotice, setForeignNotice] = useState(false)

  // Camera lifecycle refs. `generationRef` retires every async tail spawned
  // by an earlier session: any resolve/reject that lands after a release is
  // dropped (or its fresh stream stopped) instead of touching closed state.
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const pollTimerRef = useRef<number | null>(null)
  const generationRef = useRef(0)
  // The once-per-scan guard of the `onVerified` report.
  const reportedRef = useRef(false)
  // The parent's seam, kept fresh through a ref: the poll effect captures a
  // stable handler, so a parent re-render mid-scan never fires a stale closure.
  const onVerifiedRef = useRef(onVerified)
  useEffect(() => {
    onVerifiedRef.current = onVerified
  }, [onVerified])

  /**
   * THE one camera close: stops every track, cancels the poll timer and
   * invalidates every in-flight tail. Idempotent — every close path and the
   * unmount cleanup call it, and repeated calls are no-ops (the stopCamera
   * never-throws contract).
   */
  const releaseCamera = useCallback(() => {
    generationRef.current += 1
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
    stopCamera(streamRef.current, videoRef.current)
    streamRef.current = null
  }, [])

  // Issue #392 (task 2) — lifecycle discipline: released on every close
  // path AND on unmount. When the parent flips `open` false while this
  // component stays mounted (the QrSharePopover mold), the modal panel
  // unmounts but this instance's effects keep running — so the imperative
  // release below is what stops the tracks and the poll timer even for a
  // close the modal did not originate (✕/Esc/backdrop release earlier, in
  // `closeFromDialog`). No setState here: the STATE reset is the
  // React-endorsed prop-change adjustment during the next render (below),
  // which covers every close path and keeps reopening on the gesture phase.
  useEffect(() => {
    if (open) return
    releaseCamera()
  }, [open, releaseCamera])
  useEffect(() => releaseCamera, [releaseCamera])

  // The state-machine reset on a closed period, as the "adjust state when a
  // prop changes" render-time pattern (React's You-Might-Not-Need-an-Effect
  // recommendation): whatever closed the dialog — the modal's own handler or
  // the parent flipping `open` — the next open lands back on the gesture
  // state, never mid-scan with a released camera. (`reportedRef` needs no
  // reset here: the once-per-scan guard re-arms on every `startScan`.)
  const [openAtLastRender, setOpenAtLastRender] = useState(open)
  if (openAtLastRender !== open) {
    setOpenAtLastRender(open)
    if (!open) {
      setPhase('idle')
      setMismatchScanned(null)
      setForeignNotice(false)
    }
  }

  const closeFromDialog = useCallback(() => {
    // ✕, Esc and backdrop all land here (the ✕ directly, the other two
    // through Modal's onClose): release BEFORE the parent flips `open`, so
    // the tracks are stopped on the very close click.
    releaseCamera()
    onClose()
  }, [releaseCamera, onClose])

  /** The gesture: an explicit user click is the ONLY path into `starting`. */
  const startScan = useCallback(() => {
    reportedRef.current = false
    setForeignNotice(false)
    setMismatchScanned(null)
    setPhase('starting')
  }, [])

  // The gesture's async tail: `startCamera` needs the mounted `<video>` to
  // attach to, so it runs from the `starting` commit (the video element
  // renders in exactly the `starting`/`scanning` phases).
  useEffect(() => {
    if (phase !== 'starting') return
    const generation = generationRef.current
    const video = videoRef.current
    if (video === null) return
    let live = true
    startCamera(video)
      .then((stream) => {
        if (!live || generationRef.current !== generation) {
          // Closed (or restarted) while the permission prompt was up: stop
          // the freshly granted stream the moment it arrives.
          stopCamera(stream, video)
          return
        }
        streamRef.current = stream
        setPhase('scanning')
      })
      .catch((error: unknown) => {
        if (!live || generationRef.current !== generation) return
        setPhase(classifyCameraStartError(error))
      })
    return () => {
      live = false
    }
  }, [phase])

  // The canonical TOFU target: the channel may store the spaced display
  // string (room/manual paths) or the canonical one (signal path) —
  // comparison runs on the canonical form both sides reduce to.
  const pinnedCanonical = useMemo(
    () => (peerFingerprint === null ? null : canonicalFingerprint(peerFingerprint)),
    [peerFingerprint],
  )

  /**
   * One decoded payload, reduced and compared canonically. A foreign QR
   * only raises the calm notice — the camera keeps running. A real
   * fingerprint is terminal: the camera releases FIRST (synchronously,
   * before any state change), then the outcome lands.
   */
  const handleScannedText = useCallback(
    (text: string) => {
      const scanned = parseContactFingerprint(text)
      if (scanned === null) {
        setForeignNotice(true)
        return
      }
      releaseCamera()
      setForeignNotice(false)
      if (pinnedCanonical !== null && scanned === pinnedCanonical) {
        if (!reportedRef.current) {
          reportedRef.current = true
          onVerifiedRef.current()
        }
        setPhase('match')
      } else {
        setMismatchScanned(scanned)
        setPhase('mismatch')
      }
    },
    [pinnedCanonical, releaseCamera],
  )

  // The poll loop: one `scanFrame` decode attempt per tick, never
  // overlapping (a step slower than the interval skips ahead) and always
  // generation-guarded, so a release mid-decode retires the result. A
  // rejection is the one genuinely broken decode state (the qrScan error
  // contract): the camera releases and the honest "unavailable" state
  // replaces the preview.
  useEffect(() => {
    if (phase !== 'scanning') return
    const generation = generationRef.current
    const video = videoRef.current
    if (video === null) return
    let stepBusy = false
    pollTimerRef.current = window.setInterval(() => {
      if (stepBusy) return
      stepBusy = true
      void (async () => {
        try {
          const result = await scanFrame(video)
          if (generationRef.current !== generation) return
          if (result !== null) handleScannedText(result.text)
        } catch {
          if (generationRef.current !== generation) return
          releaseCamera()
          setPhase('unavailable')
        } finally {
          stepBusy = false
        }
      })()
    }, QR_VERIFY_POLL_INTERVAL_MS)
    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current)
        pollTimerRef.current = null
      }
    }
  }, [phase, handleScannedText, releaseCamera])

  // --- The show pane's QR surface (the QrSharePopover discipline) ---
  // Exactly the string the contact flow shares: the canonical fp travels,
  // the spaced display form never does.
  const link = useMemo(
    () => (myFingerprint === null ? '' : buildContactLink(myFingerprint)),
    [myFingerprint],
  )
  const matrix = useMemo(() => (link === '' ? null : buildQrMatrix(link)), [link])
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  // The G5 integer scaling: the CSS side an exact multiple of the module
  // grid (≥ 224 px), the backing store at that times the clamped DPR —
  // no level ever resamples the symbol. Fixed per matrix, never responsive.
  const cssSize = matrix !== null ? qrOnscreenCssSize(matrix.moduleCount) : 0
  const deviceModulePx =
    matrix !== null
      ? qrOnscreenModulePx(matrix.moduleCount) * qrDevicePixelRatio(window.devicePixelRatio)
      : 0
  // Paint once the pane is mounted (the canvas only exists while open).
  // Without a 2D context (jsdom) paintQr no-ops and the spaced text below
  // stays the usable surface.
  useEffect(() => {
    if (!open || matrix === null) return
    const canvas = canvasRef.current
    if (canvas === null) return
    paintQr(canvas, matrix, deviceModulePx)
  }, [open, matrix, deviceModulePx])

  const title = t('dm.qrVerify.dialogLabel', { nick: peerNick })

  return (
    // The two-pane panel needs more width than the default max-w-sm (two
    // ≥224 px QR/preview columns + gap): the QrSharePopover className
    // pattern — the default panel look replicated verbatim, widened to
    // max-w-lg, with the same scroll gutter.
    <Modal
      open={open}
      onClose={closeFromDialog}
      label={title}
      className="w-full max-w-lg rounded-lg border border-border-strong bg-surface p-4 outline-none [scrollbar-gutter:stable]"
    >
      <div className="flex flex-col gap-3">
        {/* The Settings header row: visible title mirroring the accessible
            name + the ghost ✕ with the A5 40×40 hit area (Esc is
            unreachable on a phone's scanner flow). */}
        <div className="flex items-center justify-between self-stretch">
          <h2 className="text-base font-semibold leading-tight">{title}</h2>
          <button
            type="button"
            aria-label={t('dm.qrVerify.closeAria')}
            onClick={closeFromDialog}
            className={buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
          >
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {/* --- Pane 1: "this is me" — my code, to be scanned by the peer --- */}
          <div className="flex flex-col items-center gap-2">
            <h3 className="self-start text-sm font-semibold">{t('dm.qrVerify.showHeading')}</h3>
            {myFingerprint === null ? (
              // No identity in the session: the honest note instead of a
              // blank pane (the contact flow's own wording).
              <p role="note" className="text-xs text-accent">
                {t('contact.noIdentity')}
              </p>
            ) : (
              <>
                <canvas
                  ref={canvasRef}
                  role="img"
                  aria-label={t('contact.qrCanvasLabel')}
                  style={cssSize > 0 ? { width: cssSize, height: cssSize } : undefined}
                  className="rounded-lg border border-border bg-surface"
                />
                {/* The analog fallback: the same identity in the spaced
                    8×4 form, selectable for a hand comparison. */}
                <p className="select-all break-words text-center font-mono text-xs">
                  {displayFingerprint(myFingerprint)}
                </p>
                <p className="text-center text-xs text-muted">{t('dm.qrVerify.showNote')}</p>
              </>
            )}
          </div>
          {/* --- Pane 2: "scan theirs" — the peer's code against the pin ---
              Without a pinned fingerprint there is nothing to verify: the
              parent never opens the modal for an unfingerprinted channel,
              and the defensive render keeps it that way. */}
          {peerFingerprint !== null && (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">{t('dm.qrVerify.scanHeading')}</h3>
              <p className="text-xs text-muted">{t('dm.qrVerify.scanHint')}</p>
              {(phase === 'starting' || phase === 'scanning') && (
                // The live preview. autoPlay + muted + playsInline drive
                // real browsers (the CallOverlay discipline — no manual
                // play() call); jsdom never attaches a stream.
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  aria-label={t('dm.qrVerify.videoLabel')}
                  className="aspect-video w-full rounded-md border border-border bg-black object-cover"
                />
              )}
              {phase === 'starting' && (
                <p role="status" className="text-xs text-muted">
                  {t('dm.qrVerify.startingNote')}
                </p>
              )}
              {phase === 'scanning' && (
                <p role="status" className="text-xs text-muted">
                  {t('dm.qrVerify.scanningNow')}
                </p>
              )}
              {phase === 'scanning' && foreignNotice && (
                // A foreign QR: calm, polite, non-terminal — the camera
                // keeps running so the user just points at another QR.
                <p role="status" className="text-xs text-accent">
                  {t('dm.qrVerify.foreignNotice')}
                </p>
              )}
              {(phase === 'idle' || ERROR_PHASES.has(phase as ErrorPhase)) && (
                // THE gesture gate: the camera never starts on open — only
                // this explicit click does. Also the retry entry after an
                // error state.
                <button
                  type="button"
                  onClick={startScan}
                  className={buttonStyle('primary', 'self-start px-3 py-1.5 text-xs') + ` ${HIT_AREA}`}
                >
                  {t('dm.qrVerify.startButton')}
                </button>
              )}
              {ERROR_PHASES.has(phase as ErrorPhase) && (
                <p role="alert" className="text-xs text-accent">
                  {t(ERROR_PHASE_KEYS[phase as ErrorPhase])}
                </p>
              )}
              {phase === 'match' && (
                // Success: stays visible until dismissed — auto-dismissal
                // is the parent's business. The ✓ mark itself lights in the
                // DM header through the parent's `onVerified` seam.
                <div role="status" className="flex flex-col gap-1">
                  <p className="text-sm font-semibold text-accent">{t('dm.qrVerify.matchTitle')}</p>
                  <p className="text-xs text-muted">{t('dm.qrVerify.matchNote')}</p>
                </div>
              )}
              {phase === 'mismatch' && (
                // The key-changed guidance tone (the DmHeader rotation
                // pattern): the alarm is an alert, the facts are the two
                // spaced fingerprints, the promise is that nothing changed.
                <div role="alert" className="flex flex-col gap-2">
                  <p className="text-sm font-semibold text-accent">
                    {t('dm.qrVerify.mismatchTitle')}
                  </p>
                  <p className="text-xs">{t('dm.qrVerify.mismatchExplain')}</p>
                  <div className="flex flex-col gap-1.5 rounded-md border border-border bg-bg p-2">
                    <div>
                      <p className="text-xs text-muted">{t('dm.qrVerify.scannedLabel')}</p>
                      <p className="break-words font-mono text-xs">
                        {displayFingerprint(mismatchScanned ?? '')}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-muted">{t('dm.qrVerify.pinnedLabel')}</p>
                      <p className="break-words font-mono text-xs">
                        {displayFingerprint(peerFingerprint)}
                      </p>
                    </div>
                  </div>
                </div>
              )}
              {/* Trust copy: always present in the scan pane — the camera
                  is a local instrument, said in every state. */}
              <p className="text-xs text-muted">{t('dm.qrVerify.localProcessingNote')}</p>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
