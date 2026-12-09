import { useEffect, useMemo, useState } from 'react'
import { useT } from '../../i18n/index'
import { formatCallDuration, useCall } from '../../hooks/useCall'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useAppStore } from '../../stores/useAppStore'
import { useUiStore } from '../../stores/useUiStore'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { PhoneIcon } from '../common/icons'
import { liveCallVisibleInView } from './callInView'
import { resolveCallPeerIdentity } from './callPeer'

/**
 * Issue #327 (task 2) — the return-to-call chip: the ONE global affordance
 * that keeps a live call's controls reachable from any view. A live call
 * keeps running no matter where the user navigates, but its CallBar renders
 * only in the call's own conversation; from any other view this chip shows
 * the peer's nick and the live duration, and its ONE activation navigates
 * BACK to the control surface.
 *
 * One control surface (the issue's rule): the chip itself has NO hang-up,
 * no mute, no controls — it is the way BACK to the CallBar (or the expanded
 * overlay when the DM cannot be opened), never a second call surface.
 *
 * Visibility contract: the chip renders only when
 * `livePeerId !== null && !liveCallVisibleInView(...)` (task 1's pure
 * derivation) — so the call's own view never shows it and the strip's
 * CallBar is never duplicated. Ringing-in is excluded too: an unanswered
 * ring's everywhere-visible surface already exists (the InboundCallCard,
 * mounted in the same strip slot), and the DM strip's bar renders nothing
 * for that phase — a chip would point back to controls that do not exist
 * yet. This mirrors the CallBar's own phase gating (`ringing-in` returns
 * null there); `ended` is not a live phase, so the chip dies with the call.
 *
 * The activation seam — how "open the DM" vs "open the overlay" is decided:
 * `useRoomManager().openDm` IS the exact call the peer-row entry makes, and
 * its boolean contract (roomManager's `openDmChannel`, RF-04) is the honest
 * distinction — it returns false, with no side effects, when the peer
 * shares no active room (which is also every signal-swarm call: those DMs
 * are contact-flow-opened and fingerprint-keyed, unreachable by transport
 * peerId). A false return therefore opens the expanded overlay instead, so
 * the affordance never dead-ends.
 *
 * Ticker discipline (the CallBar's exact mold): the ONLY timer here is the
 * 1 s duration interval, armed strictly while the chip is visible AND the
 * session is active, cleared on phase change and on unmount — hidden means
 * no timer. Before the first tick the render may show the previous sample
 * for under a second (the clock lives in the effect; no Date.now()
 * mid-render, no synchronous setState — the CallBar's accepted trade).
 *
 * A11y: a plain `<button>` (Enter/Space natively), the i18n'd aria label
 * names the peer ({nick} or the honest unknown-nick fallback — no invented
 * name), and the visible content is shape + text (icon, nick, duration) —
 * never color alone; the pill clears the ACTION_AREA 40 px floor.
 */
export function ReturnToCallChip({
  activeCallTarget,
  activeRoomPeerIds,
}: {
  /** The DM strip's call target in the CURRENT dm view (ChatLayout's derivation). */
  activeCallTarget: string | null
  /** The current room view's peer ids, null when the view is not a room (ChatLayout's derivation). */
  activeRoomPeerIds: string[] | null
}) {
  const t = useT()
  const { snapshot } = useCall()
  const { openDm } = useRoomManager()
  const openOverlay = useUiStore((state) => state.openCallOverlay)
  const activeView = useAppStore((state) => state.activeView)

  const livePeerId = snapshot.livePeerId
  const identity = useMemo(
    () => (livePeerId !== null ? resolveCallPeerIdentity(livePeerId) : null),
    [livePeerId],
  )

  const session = livePeerId !== null ? snapshot.sessions[livePeerId] : undefined

  // The visibility contract (see the doc comment): a live call whose
  // controls this view does NOT already show. A null activeView (the
  // no-view empty state) is never the call's conversation, so the chip
  // shows there too — `liveCallVisibleInView` only ever answers from a
  // concrete dm/room view.
  const callVisibleInView =
    activeView !== null &&
    livePeerId !== null &&
    liveCallVisibleInView({
      livePeerId,
      activeView,
      activeCallTarget,
      activeRoomPeerIds,
    })
  const chipVisible =
    livePeerId !== null && session?.phase !== 'ringing-in' && !callVisibleInView

  // The 1 s duration ticker — armed ONLY while this chip renders an active
  // call (visible AND active); hidden or ended, there is no timer. The
  // interval is the only writer (no Date.now() mid-render).
  const [elapsedMs, setElapsedMs] = useState(0)
  const active = session?.phase === 'active'
  const activeAt = session?.activeAt ?? null
  useEffect(() => {
    if (!chipVisible || !active || activeAt === null) return
    const id = setInterval(() => setElapsedMs(Math.max(0, Date.now() - activeAt)), 1_000)
    return () => clearInterval(id)
  }, [chipVisible, active, activeAt])

  if (!chipVisible || livePeerId === null || session === undefined) return null

  const nick = identity?.nick ?? null
  const activate = () => {
    // ONE activation, the peer-row entry's exact call; `openDm`'s boolean
    // (false = the peer shares no active room — signal calls included) is
    // the honest seam for the overlay fallback, so the chip never
    // dead-ends (see the doc comment).
    if (!openDm(livePeerId)) openOverlay()
  }

  return (
    <div className="border-b border-border bg-surface px-3 py-1.5">
      <button
        type="button"
        aria-label={
          nick !== null
            ? t('call.aria.returnToCall', { nick })
            : t('call.aria.returnToCallUnknown')
        }
        onClick={activate}
        className={
          buttonStyle('secondary', 'gap-1.5 rounded-full px-3 text-xs shadow-elevated-sm') +
          ` ${ACTION_AREA}`
        }
      >
        <span aria-hidden="true" className="inline-flex shrink-0 text-accent">
          <PhoneIcon size={14} />
        </span>
        <span className="font-medium">{nick ?? t('call.aria.returnToCallUnknown')}</span>
        {active && activeAt !== null && (
          <>
            <span aria-hidden="true" className="text-muted">
              ·
            </span>
            <span className="text-muted tabular-nums">{formatCallDuration(elapsedMs)}</span>
          </>
        )}
      </button>
    </div>
  )
}
