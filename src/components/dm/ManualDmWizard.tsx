import { useCallback, useEffect, useRef, useState } from 'react'
import { Modal } from '../common/Modal'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { Spinner } from '../common/Spinner'
import { ManualBlobError, ManualPeerError, type ManualPeerState } from '../../lib/p2p/manualPeer'
import { useT, t, type TranslationKey } from '../../i18n/index'
import { manualBlobErrorText, manualPeerErrorText } from '../settings/messages'
import { useRoomManager } from '../../hooks/useRoomManager'

/**
 * Trackerless manual DM wizard (spec §12.2, issue #97 phase 3): role pick →
 * copyable invite blob (A) or pasted invite → answer blob (B) → «P2P channel
 * established» → the manager lands the user in the standard DM view.
 *
 * - The exact §12.2 warning «The invitation may contain information about
 *   your network» accompanies EVERY blob shown for copying.
 * - Every state is cancellable («Cancel», Esc, backdrop): the pending
 *   engine is disposed and the wizard closes with no store trace (channels
 *   are only created on connect).
 * - A rejected paste shows the inline error and keeps the wizard open — the
 *   engine semantics make the paste retryable (state untouched on rejection).
 * - Issue #152: an OPTIONAL «expected fingerprint» field accompanies every
 *   paste. When filled, the pasted blob's identity fingerprint must match —
 *   a mismatch is refused with an explicit error and NEVER opens a channel
 *   (the engine rejects before any transport touch; the blobs themselves are
 *   also signature-bound to their identity key, so a substituted SDP cannot
 *   hide behind a matching fingerprint).
 * - Machine-guard failures (`failed`) and post-connect drops surface the
 *   visible error + «Start over» (RNF-07): a new exchange always needs
 *   a fresh engine and fresh blobs (§12.2 reconnection).
 * - Audit G3 (issue #268) — the flow reads as a wizard: a visible title
 *   (mirroring the dialog's accessible name, `wizard.label`) sits above
 *   every screen; each screen labels its exchange with a «Step N of 2»
 *   badge + heading (the two blob exchanges, exactly what the code does —
 *   the roles are parallel modes, each walking the same two steps); a
 *   numbered list per step tells the user what to do with the blob and
 *   what happens next; the paste/fingerprint fields carry visible labels
 *   (placeholders stay short format hints); the role actions render as
 *   `primary` buttons and Cancel goes quiet (`ghost`); every text keeps
 *   the A10 ≥12px floor (`text-xs` and up only) and the copyable blob
 *   textarea selects all on focus.
 * - a11y: the Modal carries the focus trap (useFocusTrap), every control has
 *   an accessible name and the progress line is a polite live region.
 * - Audit H5 — the two handshake-wait status lines carry the shared G4
 *   Spinner next to the text (the genuinely long waits); the blob-generation
 *   wait stays text-only (local crypto, settles fast).
 */

/** How long the «P2P channel established» confirmation stays before closing. */
const CONNECTED_FEEDBACK_MS = 800

/** How long the 'Copied' feedback stays visible (ChatHeader pattern). */
const COPIED_FEEDBACK_MS = 2_000

type Screen =
  | 'pick' // role buttons
  | 'inviteReady' // role A: blob shown (empty while generating) + paste answer
  | 'answerPaste' // role B: paste the invite
  | 'answerReady' // role B: answer blob shown, handshake running
  | 'connecting' // role A: answer accepted, handshake running
  | 'connected' // brief confirmation, then the wizard closes itself
  | 'failed' // guard fired or link dropped: visible error + retry

/** Maps an engine/blob rejection to its inline message (locale-live: the
 * lookup functions resolve through `t()` at call time). */
function errorTextFor(error: unknown): string {
  if (error instanceof ManualBlobError) return manualBlobErrorText(error.reason)
  if (error instanceof ManualPeerError) return manualPeerErrorText(error.code) ?? error.message
  return error instanceof Error && error.message !== '' ? error.message : t('errors.unknown')
}

/** Total steps of the flow: the two copy/paste blob exchanges (§12.2). */
const STEP_TOTAL = 2

/** Audit G3 — the numbered instructions of each step, in display order.
 * Keys (not strings), so the list renders locale-live. */
const CREATE_BLOB_STEPS: readonly TranslationKey[] = ['wizard.createStep1', 'wizard.createStep2']
const CREATE_PASTE_STEPS: readonly TranslationKey[] = ['wizard.createStep3', 'wizard.createStep4']
const ANSWER_PASTE_STEPS: readonly TranslationKey[] = [
  'wizard.answerPasteStep1',
  'wizard.answerPasteStep2',
]
const ANSWER_BLOB_STEPS: readonly TranslationKey[] = [
  'wizard.answerReadyStep1',
  'wizard.answerReadyStep2',
]

/** The «Step N of 2» badge anchoring the exchange the user is in. */
function StepBadge(props: { step: 1 | 2 }) {
  const t = useT()
  return (
    <p className="text-xs font-semibold uppercase tracking-wide text-accent">
      {t('wizard.stepOf', { step: props.step, total: STEP_TOTAL })}
    </p>
  )
}

/** The numbered «what to do now» list of one step (12px, quiet). */
function StepInstructions(props: { keys: readonly TranslationKey[] }) {
  const t = useT()
  return (
    <ol className="list-decimal space-y-1 pl-5 text-xs leading-snug text-muted">
      {props.keys.map((key) => (
        <li key={key}>{t(key)}</li>
      ))}
    </ol>
  )
}

export function ManualDmWizard(props: { open: boolean; onClose: () => void }) {
  const t = useT()
  const { open, onClose } = props
  const {
    startManualDmInvite,
    startManualDmAnswer,
    pasteManualInvite,
    pasteManualAnswer,
    cancelManualDm,
  } = useRoomManager()

  const [screen, setScreen] = useState<Screen>('pick')
  /** The blob shown for copying (invite or answer, per role). */
  const [blob, setBlob] = useState('')
  /** Draft of the textarea the user pastes into. */
  const [pasted, setPasted] = useState('')
  /**
   * Issue #152 — optional out-of-band comparison anchor: the fingerprint
   * the pasted blob MUST carry. Empty = no expectation (the field is an
   * opt-in hardening, never a requirement).
   */
  const [expectedFingerprint, setExpectedFingerprint] = useState('')
  const [errorText, setErrorText] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const closeTimerRef = useRef<number | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  // Engine events arrive from the manager after awaits; the open flag rides
  // a ref so the (stable) callback never reacts for a closed wizard.
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  }, [open])

  const clearTimers = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = null
    }
  }, [])

  /**
   * Closed → pristine wizard (no traces of the previous flow). Run in the
   * two close paths this wizard owns — the cancel controls and the
   * connected auto-close — never from an effect (setState there would
   * cascade renders); the layout only ever closes it through `onClose`.
   */
  const resetFlow = useCallback(() => {
    clearTimers()
    setScreen('pick')
    setBlob('')
    setPasted('')
    setExpectedFingerprint('')
    setErrorText(null)
    setCopied(false)
  }, [clearTimers])

  useEffect(() => clearTimers, [clearTimers])

  /** Manager-forwarded engine events: progress, connect, guards and drops. */
  const handleEvent = useCallback(
    (state: ManualPeerState, error?: ManualPeerError) => {
      if (!openRef.current) return
      if (state === 'connected') {
        setErrorText(null)
        setScreen('connected')
        closeTimerRef.current = window.setTimeout(() => {
          closeTimerRef.current = null
          resetFlow()
          onClose()
        }, CONNECTED_FEEDBACK_MS)
      } else if (state === 'failed') {
        setScreen('failed')
        setErrorText(errorTextFor(error))
      } else if (state === 'disconnected') {
        setScreen('failed')
        setErrorText(t('dm.peerDisconnected'))
      }
    },
    [onClose, resetFlow, t],
  )

  /** Cancel/Esc/backdrop: dispose the pending engine, close, no traces. */
  const handleCancel = useCallback(() => {
    resetFlow()
    cancelManualDm()
    onClose()
  }, [cancelManualDm, onClose, resetFlow])

  const handleCreateInvite = () => {
    setErrorText(null)
    setBlob('')
    setScreen('inviteReady')
    startManualDmInvite(handleEvent).then(
      (inviteBlob) => {
        if (!openRef.current) return
        setBlob(inviteBlob)
      },
      (error: unknown) => {
        if (!openRef.current) return
        setScreen('failed')
        setErrorText(errorTextFor(error))
      },
    )
  }

  const handleStartAnswer = () => {
    setErrorText(null)
    setBlob('')
    setPasted('')
    setExpectedFingerprint('')
    setScreen('answerPaste')
    startManualDmAnswer(handleEvent).then(
      () => {},
      (error: unknown) => {
        if (!openRef.current) return
        setScreen('failed')
        setErrorText(errorTextFor(error))
      },
    )
  }

  const handleGenerateAnswer = () => {
    setErrorText(null)
    const expected = expectedFingerprint.trim()
    pasteManualInvite(
      pasted,
      expected === '' ? undefined : { expectedPeerFingerprint: expected },
    ).then(
      (answerBlob) => {
        if (!openRef.current) return
        setBlob(answerBlob)
        setPasted('')
        setScreen('answerReady')
      },
      (error: unknown) => {
        // Retryable: the engine rejected the paste and stayed in `idle`.
        if (!openRef.current) return
        setErrorText(errorTextFor(error))
      },
    )
  }

  const handleConnect = () => {
    setErrorText(null)
    const expected = expectedFingerprint.trim()
    pasteManualAnswer(
      pasted,
      expected === '' ? undefined : { expectedPeerFingerprint: expected },
    ).then(
      () => {
        if (!openRef.current) return
        setPasted('')
        setScreen('connecting')
      },
      (error: unknown) => {
        // Retryable: the engine rejected the paste and stayed `invite-ready`.
        if (!openRef.current) return
        setErrorText(errorTextFor(error))
      },
    )
  }

  const handleRetry = () => {
    cancelManualDm()
    setScreen('pick')
    setBlob('')
    setPasted('')
    setExpectedFingerprint('')
    setErrorText(null)
  }

  const handleCopy = () => {
    void navigator.clipboard
      ?.writeText(blob)
      .then(() => {
        setCopied(true)
        if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null
          setCopied(false)
        }, COPIED_FEEDBACK_MS)
      })
      .catch(() => {
        // Clipboard denied — the readonly textarea is the manual fallback.
      })
  }

  return (
    <Modal open={props.open} onClose={handleCancel} label={t('wizard.label')}>
      <div className="flex flex-col gap-3">
        {/* Audit G3 — visible title, mirroring the dialog's accessible name. */}
        <h2 className="text-base font-semibold leading-tight">{t('wizard.label')}</h2>

        {screen === 'pick' && (
          <>
            <p className="text-xs text-muted">{t('wizard.intro')}</p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={handleCreateInvite}
                className={buttonStyle('primary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
              >
                {t('wizard.roleInviteButton')}
              </button>
              <button
                type="button"
                onClick={handleStartAnswer}
                className={buttonStyle('primary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
              >
                {t('wizard.roleAnswerButton')}
              </button>
            </div>
          </>
        )}

        {/* The blob section shared by both roles: role A shows the invite
         * (step 1), role B the answer (step 2). `connecting` is role A's
         * post-paste wait, still showing the invite. */}
        {(screen === 'inviteReady' || screen === 'answerReady' || screen === 'connecting') && (
          <section className="flex flex-col gap-2">
            <StepBadge step={screen === 'answerReady' ? 2 : 1} />
            <h3 className="text-sm font-semibold">
              {t(screen === 'answerReady' ? 'wizard.stepAnswerTitle' : 'wizard.stepInviteTitle')}
            </h3>
            {blob !== '' ? (
              <>
                <p className="text-xs text-accent" role="note">
                  {t('wizard.networkWarning')}
                </p>
                <textarea
                  aria-label={t('wizard.inviteBlobLabel')}
                  readOnly
                  value={blob}
                  rows={8}
                  onFocus={(event) => event.currentTarget.select()}
                  className="w-full resize-none break-all rounded-md border border-border-strong bg-bg p-2 font-mono text-xs leading-snug focus:border-accent"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className={buttonStyle('secondary', 'px-2 py-1 text-xs font-medium') + ` ${ACTION_AREA}`}
                  >
                    {t('common.copy')}
                  </button>
                  {copied && (
                    <span aria-live="polite" className="text-xs text-muted">
                      {t('common.copied')}
                    </span>
                  )}
                </div>
                {/* What to do with the blob, in order. During `connecting`
                 * the exchanges are done: progress text only. */}
                {screen === 'inviteReady' && <StepInstructions keys={CREATE_BLOB_STEPS} />}
                {screen === 'answerReady' && <StepInstructions keys={ANSWER_BLOB_STEPS} />}
              </>
            ) : (
              <p role="status" className="text-xs text-muted">
                {t('wizard.progressGenerating')}
              </p>
            )}
          </section>
        )}

        {screen === 'inviteReady' && (
          <section className="flex flex-col gap-2">
            <StepBadge step={2} />
            <h3 className="text-sm font-semibold">{t('wizard.stepPasteAnswerTitle')}</h3>
            <StepInstructions keys={CREATE_PASTE_STEPS} />
            <label htmlFor="manual-dm-paste-answer" className="text-xs font-medium">
              {t('wizard.pasteAnswerLabel')}
            </label>
            <textarea
              id="manual-dm-paste-answer"
              value={pasted}
              onChange={(event) => setPasted(event.target.value)}
              rows={4}
              placeholder={t('wizard.pasteAnswerPlaceholder')}
              className="w-full resize-none break-all rounded-md border border-border-strong bg-bg p-2 font-mono text-xs leading-snug focus:border-accent"
            />
            {/* Issue #152 — optional out-of-band anchor: a filled field makes
             * the connect refuse any answer carrying another fingerprint. */}
            <label htmlFor="manual-dm-expected-fingerprint-answer" className="text-xs font-medium">
              {t('wizard.expectedFingerprintLabel')}
            </label>
            <input
              id="manual-dm-expected-fingerprint-answer"
              type="text"
              value={expectedFingerprint}
              onChange={(event) => setExpectedFingerprint(event.target.value)}
              placeholder={t('wizard.expectedFingerprintPlaceholder')}
              spellCheck={false}
              autoComplete="off"
              className="w-full break-all rounded-md border border-border-strong bg-bg p-2 font-mono text-xs focus:border-accent"
            />
            <button
              type="button"
              onClick={handleConnect}
              disabled={pasted.trim() === ''}
              className={buttonStyle('primary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
            >
              {t('wizard.connectButton')}
            </button>
          </section>
        )}

        {/* Audit H5 — the handshake waits are the wizard's genuinely long
            operations (the manual WebRTC connect runs until both fake/real
            peers converge), so the status lines carry the shared G4 Spinner
            next to the text (the G4 ContactFlow waiting-line idiom; the text
            carries the state, the spinner is aria-hidden). The blob
            generation wait above stays text-only: it is local crypto and
            settles fast. */}
        {screen === 'connecting' && (
          <p role="status" className="flex items-center gap-1.5 text-xs text-muted">
            <Spinner className="h-3 w-3 shrink-0 border-current" />
            {t('wizard.progressEstablishing')}
          </p>
        )}

        {screen === 'answerReady' && (
          <p role="status" className="flex items-center gap-1.5 text-xs text-muted">
            <Spinner className="h-3 w-3 shrink-0 border-current" />
            {t('wizard.progressEstablishing')}
          </p>
        )}

        {screen === 'answerPaste' && (
          <section className="flex flex-col gap-2">
            <StepBadge step={1} />
            <h3 className="text-sm font-semibold">{t('wizard.stepPasteInviteTitle')}</h3>
            <StepInstructions keys={ANSWER_PASTE_STEPS} />
            <label htmlFor="manual-dm-paste-invite" className="text-xs font-medium">
              {t('wizard.pasteInviteLabel')}
            </label>
            <textarea
              id="manual-dm-paste-invite"
              value={pasted}
              onChange={(event) => setPasted(event.target.value)}
              rows={6}
              placeholder={t('wizard.pasteInvitePlaceholder')}
              className="w-full resize-none break-all rounded-md border border-border-strong bg-bg p-2 font-mono text-xs leading-snug focus:border-accent"
            />
            {/* Issue #152 — optional out-of-band anchor for the invite too:
             * a filled field makes the answer refuse a foreign fingerprint. */}
            <label htmlFor="manual-dm-expected-fingerprint-invite" className="text-xs font-medium">
              {t('wizard.expectedFingerprintLabel')}
            </label>
            <input
              id="manual-dm-expected-fingerprint-invite"
              type="text"
              value={expectedFingerprint}
              onChange={(event) => setExpectedFingerprint(event.target.value)}
              placeholder={t('wizard.expectedFingerprintPlaceholder')}
              spellCheck={false}
              autoComplete="off"
              className="w-full break-all rounded-md border border-border-strong bg-bg p-2 font-mono text-xs focus:border-accent"
            />
            <button
              type="button"
              onClick={handleGenerateAnswer}
              disabled={pasted.trim() === ''}
              className={buttonStyle('primary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
            >
              {t('wizard.generateAnswerButton')}
            </button>
          </section>
        )}

        {screen === 'connected' && (
          <p role="status" className="text-sm font-semibold">
            {t('wizard.progressConnected')}
          </p>
        )}

        {screen === 'failed' && (
          <>
            <p role="alert" className="text-xs text-accent">
              {errorText ?? manualPeerErrorText('illegal-transition')}
            </p>
            <button
              type="button"
              onClick={handleRetry}
              className={buttonStyle('secondary', 'px-2 py-1.5 text-sm font-medium') + ` ${ACTION_AREA}`}
            >
              {t('wizard.retryButton')}
            </button>
          </>
        )}

        {errorText !== null && screen !== 'failed' && (
          <p role="alert" className="text-xs text-accent">
            {errorText}
          </p>
        )}

        {/* Audit G3 — Cancel goes quiet: the step's action is the primary
         * control, cancelling is the escape hatch (ghost + muted text). */}
        <button
          type="button"
          onClick={handleCancel}
          className={buttonStyle('ghost', 'px-2 py-1.5 text-sm font-medium text-muted') + ` ${ACTION_AREA}`}
        >
          {t('common.cancel')}
        </button>
      </div>
    </Modal>
  )
}
