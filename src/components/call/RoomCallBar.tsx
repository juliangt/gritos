import { useCall } from '../../hooks/useCall'
import { CallBar } from './CallBar'

/**
 * Issue #327 (task 3) — the room view's call strip: the parity mount that
 * closes the v1 skip (ChatLayout's issue #320 note deliberately left the
 * room view without a bar because calls were DM-shaped). A live call to one
 * of the CURRENT room's peers renders the SAME CallBar the DM strip renders
 * — same component, same engine snapshot, keyed to the same TRANSPORT
 * peerId (room peers ARE transport peerIds, so no engine change) — in the
 * room's transfer-strip slot, so a call accepted while sitting in the room
 * view keeps its controls in place.
 *
 * One control surface (the issue's rule): this is never a second
 * simultaneous bar for the same call. The DM branch and the room branch of
 * ChatLayout are mutually exclusive views, so exactly one strip slot is
 * ever mounted; and when the user sits in a room view that contains the
 * live peer, task 2's return-to-call chip auto-hides because
 * `liveCallVisibleInView`'s room clause counts THIS mount as "the call's
 * controls are visible" (same view ⇒ no chip).
 *
 * The gate needs no `activeCallTarget` — the room branch does not know it
 * and does not need it: the engine's `livePeerId` is global and keyed by
 * transport peerId, so pairing it with ChatLayout-derived
 * `activeRoomPeerIds` is the whole condition
 * (`livePeerId !== null && activeRoomPeerIds?.includes(livePeerId) ===
 * true`). CallBar's own session gating is inherited unchanged: it renders
 * null without an engine session row for the peer, and a `ringing-in`
 * session renders null there (the InboundCallCard — the global card
 * mounted in the same layout strip — owns rings).
 */
export function RoomCallBar({ activeRoomPeerIds }: { activeRoomPeerIds: string[] | null }) {
  const { snapshot } = useCall()
  const livePeerId = snapshot.livePeerId

  // The mount condition (see the doc comment): a live call whose peer is
  // one of the current room's peers. Anything else — no live call, a call
  // to a peer outside this room, a non-room view's null — renders nothing.
  if (livePeerId === null || activeRoomPeerIds?.includes(livePeerId) !== true) return null

  return <CallBar peerId={livePeerId} />
}
