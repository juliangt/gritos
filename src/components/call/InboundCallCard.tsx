import { useEffect, useRef, useState } from 'react'
import { notifyIncomingCall } from '../../lib/notifications'
import { useT } from '../../i18n/index'
import { useCall } from '../../hooks/useCall'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { PhoneIcon, VideoIcon } from '../common/icons'
import { resolveCallPeerIdentity } from './callPeer'

/**
 * Issue #320 (task 4, spec §12.8) — the inbound-call consent card: the
 * ringing-in session's ONE answer surface, rendered as a sibling strip of
 * the knock-consent cards at the top of the chat area (mounted by
 * ChatLayout OUTSIDE any conversation view, so a ring is answerable from
 * every view — the knock-card discipline: validated by the engine, capped
 * by the engine's one-live-call rule, never blocking, never trapping).
 *
 * Consent rules carried over from the engine seams: the card NEVER
 * auto-accepts and NEVER requests media from the UI — `accept` is the
 * gesture that triggers the engine's getUserMedia (R8), `decline` sends the
 * typed `'declined'` reason and latches the anti-ring-spam cooldown. The
 * ring's 30 s expiry is the engine's timer; the card just disappears with
 * the session.
 *
 * A11y: the ring does not rely on sound — the card is a `role="alert"`
 * live region (a ring is an interruption: assertive, the a11y suite's
 * live-region mold), the wording carries BOTH the iconography and the text
 * (voice/video), and the ring-dot animates ONLY inside the
 * `prefers-reduced-motion: no-preference` guard (the index.css convention —
 * under `reduce` it renders as the static dot, and the text carries the
 * state either way).
 *
 * Hidden-tab notification (decision 3, the RF-09 mold): when the ring
 * arrives while the tab is hidden, the locale-following OS notification
 * fires through `notifyIncomingCall` (the SAME gate as every notification —
 * permission granted AND the settings toggle on AND document.hidden; never
 * a new permission prompt, and skipped honestly when the caller's name is
 * unresolved). It is closed programmatically when the ring resolves
 * (accept, decline, expiry — any disappearance of the ringing session);
 * with the gate closed the handle is a no-op and the notification
 * self-expires per the OS default.
 */
export function InboundCallCard() {
  const t = useT()
  const { snapshot, accept, decline } = useCall()

  // At most one ringing-in session can exist (the engine enforces ONE live
  // call locally, across swarms).
  const ringingSession = Object.values(snapshot.sessions).find(
    (session) => session.phase === 'ringing-in',
  )
  const ringingPeerId = ringingSession?.peerId
  const identity = ringingPeerId !== undefined ? resolveCallPeerIdentity(ringingPeerId) : null
  const nick = identity?.nick ?? null
  const requestedVideo = ringingSession?.requestedMedia === 'av'

  // The hidden-tab notification: armed ONCE per ring (the ref latch keeps a
  // nick/media re-read from stacking a second alert), closed when the ring
  // resolves or the card unmounts.
  const armedForRef = useRef<string | null>(null)
  const closeNotificationRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (ringingPeerId === undefined || nick === null) return
    if (armedForRef.current === ringingPeerId) return
    armedForRef.current = ringingPeerId
    closeNotificationRef.current = notifyIncomingCall({
      peerId: ringingPeerId,
      nick,
      media: requestedVideo ? 'av' : 'audio',
    })
  }, [ringingPeerId, nick, requestedVideo])
  useEffect(() => {
    if (ringingPeerId !== undefined) return
    armedForRef.current = null
    closeNotificationRef.current?.()
    closeNotificationRef.current = null
  }, [ringingPeerId])
  useEffect(
    () => () => {
      closeNotificationRef.current?.()
      closeNotificationRef.current = null
    },
    [],
  )

  const [busy, setBusy] = useState(false)

  if (ringingSession === undefined || ringingPeerId === undefined || identity === null) return null

  return (
    // role="alert" — the assertive announcement a ring deserves (the
    // a11y-suite live-region mold); the label names the caller + the kind
    // for the screen-reader announcement even before the text is read.
    <section
      role="alert"
      aria-label={t(requestedVideo ? 'call.aria.incomingVideo' : 'call.aria.incomingVoice', {
        nick: identity.nick ?? '',
      })}
      className="flex flex-col gap-2 border-b border-border bg-surface px-3 py-2"
    >
      <div className="flex items-center gap-2">
        {/* The ring state: a static dot carries the state visibly; the
            animated pulse exists ONLY inside the reduced-motion guard (the
            index.css convention — under `reduce` this renders static). */}
        <span
          aria-hidden="true"
          className="gritos-call-ring inline-flex h-2.5 w-2.5 shrink-0 rounded-full bg-accent"
        />
        <span aria-hidden="true" className="inline-flex shrink-0 text-accent">
          {requestedVideo ? <VideoIcon size={18} /> : <PhoneIcon size={18} />}
        </span>
        <p className="text-sm font-medium">
          {t(requestedVideo ? 'call.state.incomingVideo' : 'call.state.incomingVoice', {
            nick: identity.nick ?? '',
          })}
        </p>
        {identity.fingerprintDisplay !== null && (
          <span className="break-all font-mono text-xs text-muted">
            {identity.fingerprintDisplay}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void accept(ringingPeerId).finally(() => setBusy(false))
          }}
          className={buttonStyle('primary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('call.accept')}
        </button>
        <button
          type="button"
          onClick={() => decline(ringingPeerId, 'declined')}
          className={
            buttonStyle('secondary', 'px-3 py-1.5 text-sm font-medium') + ` ${ACTION_AREA}`
          }
        >
          {t('call.decline')}
        </button>
      </div>
    </section>
  )
}
