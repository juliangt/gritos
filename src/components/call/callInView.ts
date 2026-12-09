import type { ActiveView } from '../../stores/useAppStore'

/**
 * Issue #327 (task 1) — the pure "is the live call visible in the current
 * view?" derivation. A live call keeps running no matter where the user
 * navigates, but its controls (the CallBar) only render in one view; this
 * function answers, from explicit inputs alone, whether the CURRENT view is
 * the one whose control surface shows the call. Tasks 2 and 3 build on it:
 * the return-to-call chip renders only when this says false (issue #327's
 * acceptance criterion — "The chip never renders duplicates alongside the
 * conversation's own CallBar (same view ⇒ no chip)"), and the room view
 * counts as visible from this task on because task 3 mounts the same
 * CallBar in that room's strip slot (the CONTRACT tasks 2/3 implement
 * against; between task 2 and task 3 a room view containing the live peer
 * shows neither chip nor bar — an accepted intermediate state inside this
 * branch's PR, not a shipped state).
 *
 * Purity: no store reads, no engine reads — every input is an explicit
 * argument, so tests can pin all branches without a transport.
 *
 * Semantics:
 *  - `livePeerId === null` → false. No live call, nothing is "in view".
 *  - DM view → true iff `activeCallTarget === livePeerId`. The DM strip's
 *    CallBar keyed to the call's TRANSPORT peerId IS the single control
 *    surface there; a null target (a manual channel has no call surface)
 *    can never match.
 *  - Room view → true iff `activeRoomPeerIds` includes `livePeerId`.
 */
export function liveCallVisibleInView(args: {
  /** The engine's one live call (getCallSnapshot().livePeerId); null when idle. */
  livePeerId: string | null
  /** The app's current view (useAppStore activeView). */
  activeView: ActiveView
  /** The DM strip's call target in the CURRENT dm view: callTargetForChannel(activeDm); null when the dm has no call surface (manual channels) or the view is a room. */
  activeCallTarget: string | null
  /** The current room view's peer ids (room.peers keys); null when the view is not a room. */
  activeRoomPeerIds: string[] | null
}): boolean {
  const { livePeerId, activeView, activeCallTarget, activeRoomPeerIds } = args

  // No live call: no view shows its controls.
  if (livePeerId === null) return false

  if (activeView.kind === 'dm') {
    // The DM strip's CallBar is the single control surface; a null call
    // target (manual channel) never matches the transport peerId.
    return activeCallTarget === livePeerId
  }

  // Room view: the room's strip slot (task 3) mounts the same CallBar, so
  // the view counts as "the call's controls are visible" when the live
  // peer is in the room.
  return activeRoomPeerIds?.includes(livePeerId) ?? false
}
