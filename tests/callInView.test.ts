import { describe, expect, it } from 'vitest'
import { liveCallVisibleInView } from '../src/components/call/callInView'
import type { ActiveView } from '../src/stores/useAppStore'

/**
 * Issue #327 (task 4) — the branch coverage of task 1's pure
 * `liveCallVisibleInView` derivation, the seam the return-to-call chip
 * (task 2) and the room CallBar mount (task 3) both gate on. Purity means
 * every branch pins from explicit inputs alone — no store, no engine, no
 * transport (the function's own contract).
 *
 * The criterion under test is the issue's one-control-surface rule: `true`
 * marks the view whose strip slot already renders the call's controls
 * ("same view ⇒ no chip"), `false` marks every other view (the chip is the
 * way back). The DM branch answers from the strip's TRANSPORT call target
 * (null for a manual channel — no call surface, never a match); the room
 * branch answers from the room's transport peer ids (task 3's parity
 * clause), `null` when the view is not a room.
 */

const LIVE = 'peer-9'

const dmView = (peerId: string): ActiveView => ({ kind: 'dm', peerId })
const roomView = (id: string): ActiveView => ({ kind: 'room', id })

describe('liveCallVisibleInView (issue #327, task 4)', () => {
  it('answers false for both view kinds when no call is live', () => {
    // No live call: nothing is "in view", whichever concrete view is open.
    for (const activeView of [dmView(LIVE), roomView('room-lobby')]) {
      expect(
        liveCallVisibleInView({
          livePeerId: null,
          activeView,
          activeCallTarget: LIVE,
          activeRoomPeerIds: [LIVE],
        }),
      ).toBe(false)
    }
  })

  it('answers true for the DM view whose call target is the live peer (same view ⇒ no chip)', () => {
    expect(
      liveCallVisibleInView({
        livePeerId: LIVE,
        activeView: dmView(LIVE),
        activeCallTarget: LIVE,
        activeRoomPeerIds: null, // not a room view: the room input stays null
      }),
    ).toBe(true)
  })

  it('answers false for a DM view pointed at a different peer', () => {
    expect(
      liveCallVisibleInView({
        livePeerId: LIVE,
        activeView: dmView('peer-8'),
        activeCallTarget: 'peer-8',
        activeRoomPeerIds: null,
      }),
    ).toBe(false)
  })

  it('answers false for a DM view without a call target (a manual channel has no call surface)', () => {
    expect(
      liveCallVisibleInView({
        livePeerId: LIVE,
        activeView: dmView('manual-peer'),
        activeCallTarget: null, // callTargetForChannel(manual) — never matches
        activeRoomPeerIds: null,
      }),
    ).toBe(false)
  })

  it('answers true for a room view containing the live peer (the task-3 parity clause)', () => {
    expect(
      liveCallVisibleInView({
        livePeerId: LIVE,
        activeView: roomView('room-lobby'),
        activeCallTarget: null, // the room branch has no activeCallTarget
        activeRoomPeerIds: ['peer-1', LIVE, 'peer-3'],
      }),
    ).toBe(true)
  })

  it('answers false for a room view without the live peer', () => {
    expect(
      liveCallVisibleInView({
        livePeerId: LIVE,
        activeView: roomView('room-lobby'),
        activeCallTarget: null,
        activeRoomPeerIds: ['peer-1', 'peer-3'],
      }),
    ).toBe(false)
  })

  it('answers false for a room view with null or empty peer ids', () => {
    // null = the view is not a room (ChatLayout's derivation); empty = a
    // room with nobody in it. Neither contains the live peer.
    expect(
      liveCallVisibleInView({
        livePeerId: LIVE,
        activeView: roomView('room-lobby'),
        activeCallTarget: null,
        activeRoomPeerIds: null,
      }),
    ).toBe(false)
    expect(
      liveCallVisibleInView({
        livePeerId: LIVE,
        activeView: roomView('room-lobby'),
        activeCallTarget: null,
        activeRoomPeerIds: [],
      }),
    ).toBe(false)
  })
})
