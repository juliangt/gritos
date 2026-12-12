import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import {
  DM_RECEIPT_WINDOW_MS,
  INITIAL_APP_STATE,
  MAX_REACTIONS_PER_EMOJI,
  MESSAGE_CAP,
  applyReactionsToMessages,
  appendMessageCapped,
  appendRecoveredCapped,
  connectionStatusText,
  latencyMarkKind,
  partitionExpired,
  promoteUnconfirmedReceipts,
  toggleMessageReaction,
  useAppStore,
  type Message,
  type Room,
} from '../src/stores/useAppStore'
import { REACT_EMOJIS } from '../src/lib/p2p/protocol'
import { INVALID_ROOM_NAME_TEXT, SUGGESTED_ROOMS, roomLinkDetail } from '../src/lib/rooms'
import {
  FIFO_SEPARATOR_TEXT,
  RECOVERED_SEPARATOR_TEXT,
  expiredSeparatorText,
  formatFullDateTime,
  formatTimeHHMM,
  joinSystemLine,
  leaveSystemLine,
  newMessagesButtonText,
  shouldAutoScroll,
  typingStatusText,
} from '../src/lib/feed'

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-1',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers: [],
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    ...overrides,
  }
}

function userMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'm1',
    roomId: 'room-1',
    authorId: 'peer-1',
    authorNick: 'luna-cauta',
    text: 'hola',
    ts: Date.now(),
    encrypted: false,
    status: 'delivered',
    kind: 'user',
    ...overrides,
  }
}

describe('unread + view switching (RF-02)', () => {
  beforeEach(() => {
    // The store is module-global; start every test pristine.
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  it('increments unread in non-active rooms only for peer messages', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.appendMessage('room-1', userMessage())
    expect(useAppStore.getState().rooms['room-1']?.unread).toBe(1)

    // Own messages and system lines never count.
    useAppStore.getState().appendMessage('room-1', userMessage({ id: 'm2', authorId: 'self' }))
    useAppStore
      .getState()
      .appendMessage('room-1', userMessage({ id: 'm3', authorId: 'system', kind: 'system' }))
    expect(useAppStore.getState().rooms['room-1']?.unread).toBe(1)
  })

  it('does not increment unread for the focused room', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.setActiveView({ kind: 'room', id: 'room-1' })
    store.appendMessage('room-1', userMessage())
    expect(useAppStore.getState().rooms['room-1']?.unread).toBe(0)
  })

  it('clears unread when the room becomes the active view', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom({ unread: 3 }))
    store.setActiveView({ kind: 'room', id: 'room-1' })
    expect(useAppStore.getState().rooms['room-1']?.unread).toBe(0)
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-1' })
  })

  it('switching views never drops rooms or connections state (RF-02)', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom({ id: 'r1', name: 'lobby' }))
    store.upsertRoom(makeRoom({ id: 'r2', name: 'dev', unread: 2 }))
    store.setActiveView({ kind: 'room', id: 'r1' })
    store.setActiveView({ kind: 'room', id: 'r2' })

    const state = useAppStore.getState()
    expect(Object.keys(state.rooms)).toEqual(['r1', 'r2'])
    expect(state.rooms.r2?.unread).toBe(0)
    expect(state.rooms.r1?.unread).toBe(0)
  })
})

describe('FIFO cap + separator flag (RF-03)', () => {
  beforeEach(() => {
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  it('appendMessageCapped keeps the last 500 in order', () => {
    const messages = Array.from({ length: 505 }, (_, i) => userMessage({ id: `m${i}` }))
    let acc: Message[] = []
    for (const message of messages) acc = appendMessageCapped(acc, message)
    expect(acc).toHaveLength(500)
    expect(acc[0]?.id).toBe('m5')
  })

  it('flags fifoTrimmed on the room once the cap trims', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.setActiveView({ kind: 'room', id: 'room-1' })
    for (let i = 0; i < 500; i += 1) {
      store.appendMessage('room-1', userMessage({ id: `m${i}` }))
    }
    expect(useAppStore.getState().rooms['room-1']?.fifoTrimmed).toBe(false)

    store.appendMessage('room-1', userMessage({ id: 'm500' }))
    const room = useAppStore.getState().rooms['room-1']
    expect(room?.messages).toHaveLength(500)
    expect(room?.fifoTrimmed).toBe(true)
    expect(FIFO_SEPARATOR_TEXT).toBe('— earlier messages discarded —')
  })
})

describe('TTL expiry sweep (issue #96)', () => {
  // A fixed receiver clock: every expiresAt below is expressed against T0.
  const T0 = 1_760_000_000_000

  beforeEach(() => {
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  it('sweeps only messages whose expiresAt is due, across room and DM feeds in one pass', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.ensureDmChannel('peer-1', 'luna-cauta', null)
    store.setActiveView({ kind: 'room', id: 'room-1' })
    store.appendMessage('room-1', userMessage({ id: 'expired-room', expiresAt: T0 }))
    store.appendMessage('room-1', userMessage({ id: 'fresh', expiresAt: T0 + 1_000 }))
    store.appendMessage('room-1', userMessage({ id: 'session-lived' }))
    store.appendDmMessage(
      'peer-1',
      userMessage({ id: 'expired-dm', roomId: 'dm:peer-1', authorId: 'peer-1', expiresAt: T0 }),
    )

    const removed = useAppStore.getState().sweepExpiredMessages(T0)
    expect(removed).toEqual(['expired-room', 'expired-dm'])
    const room = useAppStore.getState().rooms['room-1']
    expect(room?.messages.map((message) => message.id)).toEqual(['fresh', 'session-lived'])
    expect(room?.expiredCount).toBe(1)
    const channel = useAppStore.getState().dms['peer-1']
    expect(channel?.messages).toHaveLength(0)
    expect(channel?.expiredCount).toBe(1)
  })

  it('treats expiry as inclusive (expiresAt == now is due) and keeps feed order', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.appendMessage('room-1', userMessage({ id: 'a', expiresAt: T0 }))
    store.appendMessage('room-1', userMessage({ id: 'b', expiresAt: T0 + 1 }))
    expect(useAppStore.getState().sweepExpiredMessages(T0)).toEqual(['a'])
    expect(useAppStore.getState().rooms['room-1']?.messages.map((m) => m.id)).toEqual(['b'])
  })

  it('accumulates expiredCount across sweeps for the feed lifetime (FIFO-flag semantics)', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.appendMessage('room-1', userMessage({ id: 'a', expiresAt: T0 }))
    useAppStore.getState().sweepExpiredMessages(T0)
    store.appendMessage('room-1', userMessage({ id: 'b', expiresAt: T0 }))
    store.appendMessage('room-1', userMessage({ id: 'c', expiresAt: T0 }))
    useAppStore.getState().sweepExpiredMessages(T0)
    // Never resets while the feed lives — the separator count only grows.
    expect(useAppStore.getState().rooms['room-1']?.expiredCount).toBe(3)
  })

  it('is a guarded write: a sweep with nothing due leaves the state untouched', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom({ unread: 2 }))
    store.appendMessage('room-1', userMessage({ id: 'session-lived' }))
    const before = useAppStore.getState().rooms['room-1']

    expect(useAppStore.getState().sweepExpiredMessages(T0)).toEqual([])
    expect(useAppStore.getState().rooms['room-1']).toBe(before)
  })

  it('frees FIFO slots before the 500 cap matters (no double-trim weirdness)', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.appendMessage('room-1', userMessage({ id: 'doomed', expiresAt: T0 }))
    expect(useAppStore.getState().sweepExpiredMessages(T0)).toEqual(['doomed'])

    // Refill from the swept feed: the cap trims exactly when it should.
    for (let i = 0; i < 500; i += 1) {
      store.appendMessage('room-1', userMessage({ id: `m${i}` }))
    }
    let room = useAppStore.getState().rooms['room-1']
    expect(room?.messages).toHaveLength(500)
    expect(room?.fifoTrimmed).toBe(false)

    store.appendMessage('room-1', userMessage({ id: 'm500' }))
    room = useAppStore.getState().rooms['room-1']
    expect(room?.messages).toHaveLength(500)
    expect(room?.messages[0]?.id).toBe('m1')
    expect(room?.fifoTrimmed).toBe(true)
  })

  it('keeps fifoTrimmed latched after expiry shrinks a trimmed feed', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    for (let i = 0; i < 501; i += 1) {
      store.appendMessage('room-1', userMessage({ id: `m${i}` }))
    }
    // The two TTL appends ride a full feed: each trims one session-lived row.
    store.appendMessage('room-1', userMessage({ id: 'x1', expiresAt: T0 }))
    store.appendMessage('room-1', userMessage({ id: 'x2', expiresAt: T0 }))

    expect(useAppStore.getState().sweepExpiredMessages(T0)).toEqual(['x1', 'x2'])
    const room = useAppStore.getState().rooms['room-1']
    expect(room?.messages).toHaveLength(498)
    // The trim flag never un-latches: history was already lost once.
    expect(room?.fifoTrimmed).toBe(true)

    store.appendMessage('room-1', userMessage({ id: 'tail' }))
    expect(useAppStore.getState().rooms['room-1']?.messages.at(-1)?.id).toBe('tail')
  })

  it('never revokes delivered receipts: removal is feed-state only', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.setActiveView({ kind: 'room', id: 'room-1' })
    store.appendMessage(
      'room-1',
      userMessage({ id: 'mine', authorId: 'self', status: 'delivered' }),
    )
    store.appendMessage('room-1', userMessage({ id: 'theirs', expiresAt: T0 }))

    useAppStore.getState().sweepExpiredMessages(T0)
    const own = useAppStore.getState().rooms['room-1']?.messages[0]
    expect(own?.id).toBe('mine')
    expect(own?.status).toBe('delivered')

    // A receipt for an id the sweep already removed: no crash, no change.
    expect(() => useAppStore.getState().markMessagesDelivered('room-1', ['theirs'])).not.toThrow()
    expect(useAppStore.getState().rooms['room-1']?.messages[0]?.status).toBe('delivered')
  })

  it('does not retro-decrement unread (same no-retro rule as mention notifications)', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom({ unread: 1 }))
    store.appendMessage('room-1', userMessage({ id: 'theirs', expiresAt: T0 }))

    useAppStore.getState().sweepExpiredMessages(T0)
    // The badge counts arrivals, not current rows: expiry is not a read.
    expect(useAppStore.getState().rooms['room-1']?.unread).toBe(2)
  })

  it('partitionExpired is inclusive at the boundary and keeps the kept-prefix order', () => {
    const messages = [
      userMessage({ id: 'a' }),
      userMessage({ id: 'b', expiresAt: T0 + 5 }),
      userMessage({ id: 'c' }),
      userMessage({ id: 'd', expiresAt: T0 }),
    ]
    // now == expiresAt is due; session-lived rows ('a', 'c') are never swept.
    const { kept, expired } = partitionExpired(messages, T0 + 5)
    expect(kept.map((message) => message.id)).toEqual(['a', 'c'])
    expect(expired.map((message) => message.id)).toEqual(['b', 'd'])
  })
})

// ---------------------------------------------------------------------------
// Issue #298 (spec RF-04) — sender-side honesty for DMs stuck at `sent`
// (finding F3): one guarded sweep pass marks own DM rows still 'sent' past
// DM_RECEIPT_WINDOW_MS with the memory-only `receiptUnconfirmed` flag (the
// renderer's "not confirmed" cue). The two-state status machine is
// untouched, rooms are structurally out of reach, and a receipt arriving
// after surfacing still flips the row to 'delivered' — the cue can never
// latch. The flag rides the session's single expiry tick (see
// tests/useExpirySweep.test.ts); these tests drive the store pass directly.
// ---------------------------------------------------------------------------

describe('DM receipt-window sweep (issue #298)', () => {
  const T0 = 1_760_000_000_000
  const MANUAL_KEY = 'manual:A31F09BC77D24E5A51C0FFEE12345678'

  function ownDm(overrides: Partial<Message> = {}): Message {
    return {
      id: 'dm-own',
      roomId: 'dm:peer-1',
      authorId: 'self',
      authorNick: 'yo-propio',
      text: 'hola',
      ts: T0,
      encrypted: false,
      status: 'sent',
      kind: 'user',
      ...overrides,
    }
  }

  beforeEach(() => {
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  it('leaves a DM inside the window untouched and surfaces it once the window elapses', () => {
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-1', 'luna-cauta', null)
    store.appendDmMessage('peer-1', ownDm())

    store.sweepUnconfirmedDmReceipts(T0 + DM_RECEIPT_WINDOW_MS - 1)
    let row = useAppStore.getState().dms['peer-1']?.messages[0]
    expect(row?.receiptUnconfirmed).toBeUndefined()
    expect(row?.status).toBe('sent')

    store.sweepUnconfirmedDmReceipts(T0 + DM_RECEIPT_WINDOW_MS)
    row = useAppStore.getState().dms['peer-1']?.messages[0]
    expect(row?.receiptUnconfirmed).toBe(true)
    // Surfacing is additive: the status itself stays 'sent'.
    expect(row?.status).toBe('sent')
  })

  it('a receipt inside the window marks the row delivered and it never surfaces', () => {
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-1', 'luna-cauta', null)
    store.appendDmMessage('peer-1', ownDm())
    useAppStore.getState().markDmMessagesDelivered('peer-1', ['dm-own'])

    // Way past the window: a delivered row is never eligible.
    useAppStore.getState().sweepUnconfirmedDmReceipts(T0 + DM_RECEIPT_WINDOW_MS * 5)
    const row = useAppStore.getState().dms['peer-1']?.messages[0]
    expect(row?.status).toBe('delivered')
    expect(row?.receiptUnconfirmed).toBeUndefined()
  })

  it('a receipt arriving AFTER surfacing still flips the row to delivered (never latches)', () => {
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-1', 'luna-cauta', null)
    store.appendDmMessage('peer-1', ownDm())
    store.sweepUnconfirmedDmReceipts(T0 + DM_RECEIPT_WINDOW_MS)
    expect(useAppStore.getState().dms['peer-1']?.messages[0]?.receiptUnconfirmed).toBe(true)

    // The ordinary (late) receipt write — untouched by this feature.
    useAppStore.getState().markDmMessagesDelivered('peer-1', ['dm-own'])
    const row = useAppStore.getState().dms['peer-1']?.messages[0]
    expect(row?.status).toBe('delivered')

    // Later sweeps never resurrect or demote a delivered row; the stale
    // flag may remain memory-only on the row but the renderer ignores it
    // (delivered wins over the flag — the `queued` discipline).
    useAppStore.getState().sweepUnconfirmedDmReceipts(T0 + DM_RECEIPT_WINDOW_MS * 10)
    const after = useAppStore.getState().dms['peer-1']?.messages[0]
    expect(after?.status).toBe('delivered')
    expect(after?.receiptUnconfirmed).toBe(true)
  })

  it('room-chat messages never surface, even far past any window', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.appendMessage('room-1', ownDm({ id: 'room-own', roomId: 'room-1' }))
    const before = useAppStore.getState().rooms['room-1']

    useAppStore.getState().sweepUnconfirmedDmReceipts(T0 + DM_RECEIPT_WINDOW_MS * 10)
    const state = useAppStore.getState()
    expect(state.rooms['room-1']?.messages[0]?.receiptUnconfirmed).toBeUndefined()
    // The rooms slice is not even rewritten by the pass.
    expect(state.rooms['room-1']).toBe(before)
  })

  it('the manual DM flavor surfaces through the same pass', () => {
    const store = useAppStore.getState()
    store.ensureManualDmChannel(MANUAL_KEY, 'zorro-bravo', null)
    store.appendManualDmMessage(MANUAL_KEY, ownDm({ roomId: `dm:${MANUAL_KEY}` }))

    useAppStore.getState().sweepUnconfirmedDmReceipts(T0 + DM_RECEIPT_WINDOW_MS)
    expect(
      useAppStore.getState().manualDms[MANUAL_KEY]?.messages[0]?.receiptUnconfirmed,
    ).toBe(true)
  })

  it('the signal global DM flavor surfaces too (same dms slice, fingerprint key)', () => {
    const store = useAppStore.getState()
    const key = 'A31F 09BC 77D2 4E5A'
    store.ensureGlobalDmChannel(key, 'luna-cauta', null)
    store.appendDmMessage(key, ownDm({ roomId: `dm:${key}` }))

    useAppStore.getState().sweepUnconfirmedDmReceipts(T0 + DM_RECEIPT_WINDOW_MS)
    expect(useAppStore.getState().dms[key]?.messages[0]?.receiptUnconfirmed).toBe(true)
  })

  it('is a guarded write: a sweep with nothing eligible leaves the channels untouched', () => {
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-1', 'luna-cauta', null)
    store.ensureManualDmChannel(MANUAL_KEY, 'zorro-bravo', null)
    store.appendDmMessage('peer-1', ownDm())
    const beforeDm = useAppStore.getState().dms['peer-1']
    const beforeManual = useAppStore.getState().manualDms[MANUAL_KEY]

    useAppStore.getState().sweepUnconfirmedDmReceipts(T0)
    expect(useAppStore.getState().dms['peer-1']).toBe(beforeDm)
    expect(useAppStore.getState().manualDms[MANUAL_KEY]).toBe(beforeManual)
  })

  it('promoteUnconfirmedReceipts (pure) surfaces only eligible own sent rows', () => {
    const messages = [
      ownDm({ id: 'a', ts: T0 - DM_RECEIPT_WINDOW_MS }), // elapsed == window: eligible
      ownDm({ id: 'b', ts: T0 - DM_RECEIPT_WINDOW_MS + 1 }), // still inside the window
      ownDm({ id: 'c', status: 'delivered' }), // receipted
      ownDm({ id: 'd', authorId: 'peer-1' }), // the peer's row
      ownDm({ id: 'e', receiptUnconfirmed: true }), // already surfaced
    ]
    const next = promoteUnconfirmedReceipts(messages, T0)
    expect(next.map((message) => message.receiptUnconfirmed)).toEqual([
      true,
      undefined,
      undefined,
      undefined,
      true,
    ])
    // Same reference when nothing changed (the guarded write's no-op).
    const recent = [ownDm({ id: 'r1', ts: T0 - 1 }), ownDm({ id: 'r2', status: 'delivered' })]
    expect(promoteUnconfirmedReceipts(recent, T0)).toBe(recent)
  })
})

describe('reaction state (issue #98 phase 2)', () => {
  beforeEach(() => {
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  it('toggleMessageReaction adds, is idempotent, removes and cleans empty state', () => {
    const base = userMessage({ id: 'm1' })
    const added = toggleMessageReaction(base, '👍', 'peer-1', true)
    expect(added.reactions).toEqual({ '👍': ['peer-1'] })

    // Re-adding (a broadcast echo, a full-mesh duplicate) must not double-add.
    expect(toggleMessageReaction(added, '👍', 'peer-1', true)).toBe(added)

    const removed = toggleMessageReaction(added, '👍', 'peer-1', false)
    expect(removed.reactions).toBeUndefined() // empty map → no ghost state

    // Removing an absent reactor is a no-op (same object, guarded write).
    expect(toggleMessageReaction(removed, '👍', 'peer-1', false)).toBe(removed)
    // ...and removal from a message without any reactions at all.
    expect(toggleMessageReaction(base, '👍', 'peer-1', false)).toBe(base)
  })

  it('keeps several emojis per message and removes only the toggled one', () => {
    let message = userMessage({ id: 'm1' })
    for (const emo of ['👍', '🎉']) {
      message = toggleMessageReaction(message, emo, 'peer-1', true)
    }
    expect(message.reactions).toEqual({ '👍': ['peer-1'], '🎉': ['peer-1'] })
    const removed = toggleMessageReaction(message, '👍', 'peer-1', false)
    expect(removed.reactions).toEqual({ '🎉': ['peer-1'] })
  })

  it('refuses non-whitelist emoji (the whitelist is the single emoji gate)', () => {
    const base = userMessage({ id: 'm1' })
    expect(toggleMessageReaction(base, '🚀', 'peer-1', true)).toBe(base)
  })

  it('refuses the 51st peerId on one emoji (cap, never evict)', () => {
    let message = userMessage({ id: 'm1' })
    for (let i = 0; i < MAX_REACTIONS_PER_EMOJI; i += 1) {
      message = toggleMessageReaction(message, '👍', `peer-${i}`, true)
    }
    const full = message
    expect(full.reactions?.['👍']).toHaveLength(MAX_REACTIONS_PER_EMOJI)
    expect(toggleMessageReaction(full, '👍', 'one-too-many', true)).toBe(full)
    // An existing reactor can still toggle off at the cap.
    expect(toggleMessageReaction(full, '👍', 'peer-0', false).reactions?.['👍']).toHaveLength(
      MAX_REACTIONS_PER_EMOJI - 1,
    )
  })

  it('refuses a new emoji key once the whole whitelist is in use', () => {
    // The wire cannot produce this state (parseReact only admits the same
    // REACT_EMOJIS the cap counts): it models hand-made or legacy seeds with
    // a non-whitelist key occupying a slot, so the reactions map is built
    // directly.
    const seededKeys = ['🚀', ...REACT_EMOJIS.slice(0, REACT_EMOJIS.length - 1)]
    const message = userMessage({
      id: 'm1',
      reactions: Object.fromEntries(seededKeys.map((emo) => [emo, ['peer-1']])),
    })
    expect(Object.keys(message.reactions ?? {})).toHaveLength(REACT_EMOJIS.length)
    const lastWhitelistEmoji = REACT_EMOJIS[REACT_EMOJIS.length - 1]
    expect(toggleMessageReaction(message, lastWhitelistEmoji, 'peer-2', true)).toBe(message)
    // An emoji already keyed stays toggleable at the full whitelist.
    expect(
      toggleMessageReaction(message, REACT_EMOJIS[0], 'peer-2', true).reactions?.[REACT_EMOJIS[0]],
    ).toEqual(['peer-1', 'peer-2'])
  })

  it('applyReactionsToMessages applies the known ids of a batch and drops unknown ones', () => {
    const messages = [userMessage({ id: 'm1' }), userMessage({ id: 'm2' })]
    const next = applyReactionsToMessages(messages, ['m1', 'ghost'], '👍', 'peer-1', true)
    expect(next?.[0]?.reactions).toEqual({ '👍': ['peer-1'] })
    expect(next?.[1]?.reactions).toBeUndefined()
  })

  it('applyReactionsToMessages returns null when nothing matched (guarded write)', () => {
    const messages = [userMessage({ id: 'm1' })]
    expect(applyReactionsToMessages(messages, ['ghost'], '👍', 'peer-1', true)).toBeNull()
    expect(applyReactionsToMessages(messages, [], '👍', 'peer-1', true)).toBeNull()
    // Idempotent re-apply: no change, null, same array object preserved.
    const applied = applyReactionsToMessages(messages, ['m1'], '👍', 'peer-1', true)
    expect(applyReactionsToMessages(applied ?? messages, ['m1'], '👍', 'peer-1', true)).toBeNull()
    expect((applied ?? messages)[0]?.reactions).toEqual({ '👍': ['peer-1'] })
  })

  it('store actions mutate only their slice and never touch unread or status', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom({ unread: 2 }))
    store.ensureDmChannel('peer-1', 'luna-cauta', null)
    store.appendMessage('room-1', userMessage({ id: 'room-msg' }))
    store.appendDmMessage(
      'peer-1',
      userMessage({ id: 'dm-msg', roomId: 'dm:peer-1', authorId: 'peer-1' }),
    )
    // An own 'sent' row must keep its status through every reaction write.
    store.appendMessage('room-1', userMessage({ id: 'own', authorId: 'self', status: 'sent' }))

    useAppStore
      .getState()
      .applyMessageReactions('room-1', ['room-msg', 'dm-msg'], '👍', 'peer-1', true)
    useAppStore
      .getState()
      .applyDmMessageReactions('peer-1', ['dm-msg', 'room-msg'], '❤️', 'peer-1', true)

    const room = useAppStore.getState().rooms['room-1']
    expect(room?.messages.find((m) => m.id === 'room-msg')?.reactions).toEqual({
      '👍': ['peer-1'],
    })
    expect(room?.messages.find((m) => m.id === 'own')?.status).toBe('sent')
    // unread: 2 seeded + 1 peer arrival; the reaction adds nothing.
    expect(room?.unread).toBe(3)
    const channel = useAppStore.getState().dms['peer-1']
    expect(channel?.messages.find((m) => m.id === 'dm-msg')?.reactions).toEqual({
      '❤️': ['peer-1'],
    })
    // The room batch's 'dm-msg' id must NOT have leaked into the dm slice.
    expect(channel?.messages.find((m) => m.id === 'dm-msg')?.reactions?.['👍']).toBeUndefined()
    // The peer's DM kept its arrival unread badge: reactions never touch it.
    expect(channel?.unread).toBe(1)
  })
})

describe('arrival order + 2 s ts-window (spec §7.3)', () => {
  const T0 = 1_760_000_000_000

  it('orders received messages by ts inside the 2 s window', () => {
    const a = userMessage({ id: 'a', ts: T0 })
    const b = userMessage({ id: 'b', ts: T0 + 1_500 })
    let acc = appendMessageCapped([], a)
    acc = appendMessageCapped(acc, b) // arrival order while no inversion
    expect(acc.map((message) => message.id)).toEqual(['a', 'b'])

    // A straggler authored between them but arriving last lands by ts.
    acc = appendMessageCapped(acc, userMessage({ id: 'late', ts: T0 + 200 }))
    expect(acc.map((message) => message.id)).toEqual(['a', 'late', 'b'])
  })

  it('keeps pure arrival order beyond the 2 s window', () => {
    let acc = appendMessageCapped([], userMessage({ id: 'a', ts: T0 }))
    acc = appendMessageCapped(acc, userMessage({ id: 'late', ts: T0 - 2_500 }))
    expect(acc.map((message) => message.id)).toEqual(['a', 'late'])
  })

  it('own echoes and system lines stay at the tail (barriers)', () => {
    let acc = appendMessageCapped([], userMessage({ id: 'a', ts: T0 + 1_000 }))
    acc = appendMessageCapped(acc, userMessage({ id: 'own', authorId: 'self', ts: T0 + 1_100 }))
    // Older than everything, but it must not cross the own message.
    acc = appendMessageCapped(acc, userMessage({ id: 'late', ts: T0 }))
    expect(acc.map((message) => message.id)).toEqual(['a', 'own', 'late'])

    const system = userMessage({ id: 'sys', authorId: 'system', kind: 'system', ts: T0 + 1_200 })
    acc = appendMessageCapped(acc, system)
    acc = appendMessageCapped(acc, userMessage({ id: 'late2', ts: T0 + 100 }))
    expect(acc.map((message) => message.id)).toEqual(['a', 'own', 'late', 'sys', 'late2'])
  })
})

describe('connection status texts (spec §10.3 exact)', () => {
  it('uses the exact spec strings', () => {
    expect(connectionStatusText('searching', 0)).toBe('Looking for people…')
    expect(connectionStatusText('searching', 3)).toBe('Found 3 people — connecting…')
    expect(connectionStatusText('connected', 5)).toBe('Connected · 5 people with you')
    expect(connectionStatusText('error', 0)).toBe(
      "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
    )
  })
})

describe('roomLinkDetail (issue #295 — the dot\'s per-peer transport detail)', () => {
  it('counts only the determinable paths, composing from the chat.link* keys', () => {
    expect(
      roomLinkDetail({ linkPaths: { a: 'direct', b: 'direct', c: 'relay', d: 'unknown' } }),
    ).toBe('2 direct P2P · 1 via TURN')
    expect(roomLinkDetail({ linkPaths: { a: 'relay', b: 'relay' } })).toBe('2 via TURN')
    expect(roomLinkDetail({ linkPaths: { a: 'direct' } })).toBe('1 direct P2P')
    // Nothing determinable (absent sample, empty map, all unknown) → null:
    // the dot keeps its plain label — honesty over completeness.
    expect(roomLinkDetail({})).toBeNull()
    expect(roomLinkDetail({ linkPaths: {} })).toBeNull()
    expect(roomLinkDetail({ linkPaths: { a: 'unknown', b: 'unknown' } })).toBeNull()
  })
})

describe('setRoomLinkSample (issue #295 — the guarded transport-sample write)', () => {
  beforeEach(() => {
    // The store is module-global; start every test pristine.
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  function seedRoom() {
    useAppStore.setState({ rooms: { 'room-1': makeRoom({ status: 'connected' }) } })
  }

  it('stores the sample and its summarizeLink aggregate', () => {
    seedRoom()
    useAppStore.getState().setRoomLinkSample('room-1', { a: 'direct', b: 'relay', c: 'unknown' })
    let room = useAppStore.getState().rooms['room-1']
    expect(room?.linkPaths).toEqual({ a: 'direct', b: 'relay', c: 'unknown' })
    // 'unknown' entries are ignored by the aggregate: a mix of determinable
    // paths is 'mixed'.
    expect(room?.linkSummary).toBe('mixed')

    useAppStore.getState().setRoomLinkSample('room-1', { a: 'unknown' })
    room = useAppStore.getState().rooms['room-1']
    expect(room?.linkSummary).toBe('unknown')
    expect(room?.linkPaths).toEqual({ a: 'unknown' })
  })

  it('an identical re-sample leaves the state reference untouched (no cadence churn)', () => {
    seedRoom()
    useAppStore.getState().setRoomLinkSample('room-1', { a: 'direct', b: 'relay' })
    const before = useAppStore.getState().rooms['room-1']
    // A fresh object with the same content — the 10 s poll rebuilds it.
    useAppStore.getState().setRoomLinkSample('room-1', { a: 'direct', b: 'relay' })
    expect(useAppStore.getState().rooms['room-1']).toBe(before)

    useAppStore.getState().setRoomLinkSample('room-1', { a: 'relay', b: 'relay' })
    expect(useAppStore.getState().rooms['room-1']).not.toBe(before)
    expect(useAppStore.getState().rooms['room-1']?.linkSummary).toBe('relay')
  })

  it('unknown roomId no-ops', () => {
    useAppStore.getState().setRoomLinkSample('ghost', { a: 'direct' })
    expect(useAppStore.getState().rooms).toEqual({})
  })
})

describe('setRoomTopic (issue #389 — the guarded session-only topic write)', () => {
  beforeEach(() => {
    // The store is module-global; start every test pristine.
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  it('sets and clears the topic on the right room id, others untouched', () => {
    useAppStore.setState({
      rooms: { 'room-1': makeRoom(), 'room-2': makeRoom({ id: 'room-2', name: 'dev' }) },
    })
    useAppStore.getState().setRoomTopic('room-1', 'movie night')
    expect(useAppStore.getState().rooms['room-1']?.topic).toBe('movie night')
    expect(useAppStore.getState().rooms['room-2']?.topic).toBeUndefined()

    // `null` is the explicit CLEAR.
    useAppStore.getState().setRoomTopic('room-1', null)
    expect(useAppStore.getState().rooms['room-1']?.topic).toBeNull()
  })

  it('an identical value leaves the state reference untouched (no render churn)', () => {
    useAppStore.setState({ rooms: { 'room-1': makeRoom() } })
    useAppStore.getState().setRoomTopic('room-1', 'movie night')
    const before = useAppStore.getState().rooms['room-1']

    useAppStore.getState().setRoomTopic('room-1', 'movie night')
    expect(useAppStore.getState().rooms['room-1']).toBe(before)

    // A DIFFERENT value always overwrites: last write wins.
    useAppStore.getState().setRoomTopic('room-1', 'off-topic')
    expect(useAppStore.getState().rooms['room-1']?.topic).toBe('off-topic')
  })

  it('treats undefined and null as the same "no topic" (clearing an unset room is inert)', () => {
    useAppStore.setState({ rooms: { 'room-1': makeRoom() } })
    const before = useAppStore.getState().rooms['room-1']

    useAppStore.getState().setRoomTopic('room-1', null)
    expect(useAppStore.getState().rooms['room-1']).toBe(before)
    expect(useAppStore.getState().rooms['room-1']?.topic).toBeUndefined()
  })

  it('unknown roomId no-ops', () => {
    useAppStore.getState().setRoomTopic('ghost', 'movie night')
    expect(useAppStore.getState().rooms).toEqual({})
  })

  it('is memory-only: the topic dies with the room record (no persistence, no rejoin carry-over)', () => {
    // The app store keeps NO rooms in localStorage at all (spec §8.2 — the
    // store is memory-only for rooms), so memory-only here means the field
    // lives and dies with its room record: a leave/rejoin — removeRoom +
    // fresh upsert — starts without a topic.
    useAppStore.setState({ rooms: { 'room-1': makeRoom() } })
    useAppStore.getState().setRoomTopic('room-1', 'movie night')
    expect(useAppStore.getState().rooms['room-1']?.topic).toBe('movie night')

    useAppStore.getState().removeRoom('room-1')
    useAppStore.getState().upsertRoom(makeRoom()) // the rejoin's fresh record
    expect(useAppStore.getState().rooms['room-1']?.topic).toBeUndefined()
  })
})

describe('latency mark kind (RF-06, audit A8)', () => {
  it('maps all four bands deterministically (good/mid/poor/none)', () => {
    expect(latencyMarkKind(null, false)).toBe('none')
    expect(latencyMarkKind(200, true)).toBe('none')
    expect(latencyMarkKind(0, false)).toBe('good')
    expect(latencyMarkKind(20, false)).toBe('good')
    expect(latencyMarkKind(5_000, false)).toBe('poor')
  })

  it('keeps the exact emoji-scale thresholds at every boundary', () => {
    // The 🟢🟡🔴⚪ thresholds survive verbatim: <150 good, 150–400 mid,
    // >400 poor — same mapping, shape-coded rendering instead of emoji.
    expect(latencyMarkKind(149, false)).toBe('good')
    expect(latencyMarkKind(150, false)).toBe('mid')
    expect(latencyMarkKind(400, false)).toBe('mid')
    expect(latencyMarkKind(401, false)).toBe('poor')
  })
})

describe('room-name normalization (RF-02)', () => {
  it('normalizes names per the manager rules', async () => {
    const { normalizeRoomName } = await import('../src/lib/p2p/roomManager')
    expect(normalizeRoomName('  Mi Sala  ')).toBe('mi-sala')
    expect(normalizeRoomName('UPPER')).toBe('upper')
    expect(normalizeRoomName('a_b-c9')).toBe('a_b-c9')
    expect(normalizeRoomName('')).toBeNull()
    expect(normalizeRoomName('con espacios dobles')).toBe('con-espacios-dobles')
    expect(normalizeRoomName('mal nombre!')).toBeNull()
    expect(normalizeRoomName('ñ')).toBeNull() // outside [a-z0-9_-]
    expect(normalizeRoomName('a'.repeat(32))).toBe('a'.repeat(32))
    expect(normalizeRoomName('a'.repeat(33))).toBeNull()
    expect(INVALID_ROOM_NAME_TEXT).toBe(
      'Only lowercase letters, numbers, hyphens and underscores (1–32 characters)',
    )
    expect(SUGGESTED_ROOMS).toEqual(['lobby', 'general', 'dev', 'random'])
  })
})

describe('feed presentation helpers', () => {
  it('decides smart scroll at ≤150 px (RF-03)', () => {
    expect(shouldAutoScroll(0)).toBe(true)
    expect(shouldAutoScroll(150)).toBe(true)
    expect(shouldAutoScroll(151)).toBe(false)
    expect(shouldAutoScroll(4000)).toBe(false)
  })

  it('formats HH:MM in local time', () => {
    // Local-date constructor → deterministic against local formatting.
    expect(formatTimeHHMM(new Date(2026, 0, 1, 9, 5).getTime())).toBe('09:05')
    expect(formatTimeHHMM(new Date(2026, 5, 15, 23, 59).getTime())).toBe('23:59')
  })

  it('formats the full local date-time deterministically (audit A11)', () => {
    // Local-date constructor → deterministic against local formatting; the
    // zero-padded ISO-ordered 'YYYY-MM-DD HH:MM' never routes through Intl
    // (the i18n runtime's no-locale-format rule).
    expect(formatFullDateTime(new Date(2026, 0, 1, 9, 5).getTime())).toBe('2026-01-01 09:05')
    expect(formatFullDateTime(new Date(2026, 11, 6, 14, 32).getTime())).toBe('2026-12-06 14:32')
    // Year kept at fixed width (a sub-1000 year zero-pads; the two-digit
    // Date-constructor form maps to 19xx, so a full year is used here);
    // clock digits identical to the visible HH:MM.
    expect(formatFullDateTime(new Date(999, 0, 2, 3, 4).getTime())).toBe('0999-01-02 03:04')
    const ts = new Date(2026, 5, 15, 23, 59).getTime()
    expect(formatFullDateTime(ts).slice(-5)).toBe(formatTimeHHMM(ts))
  })

  it('builds the system lines (RF-06)', () => {
    expect(joinSystemLine('luna-cauta')).toBe('— luna-cauta joined —')
    expect(leaveSystemLine('luna-cauta')).toBe('— luna-cauta left —')
  })

  it('builds the typing line (RF-03)', () => {
    expect(typingStatusText([])).toBeNull()
    expect(typingStatusText(['luna-cauta'])).toBe('luna-cauta is typing…')
    expect(typingStatusText(['a', 'b'])).toBe('2 people are typing…')
    expect(typingStatusText(['a', 'b', 'c'])).toBe('3 people are typing…')
  })

  it('builds the new-messages button label (RF-03)', () => {
    expect(newMessagesButtonText(1)).toBe('↓ 1 new message')
    expect(newMessagesButtonText(7)).toBe('↓ 7 new messages')
  })

  it('builds the expiry separator line (issue #96, FIFO-separator wording)', () => {
    expect(expiredSeparatorText(1)).toBe('— 1 expired message —')
    expect(expiredSeparatorText(3)).toBe('— 3 expired messages —')
  })
})

// ---------------------------------------------------------------------------
// Issue #102 phase 3 — recovered append + the per-join history-ask
// dismissal. The recovered append mirrors the live FIFO discipline but is
// arrival-silent (no unread) and latches the `recoveredCount` separator
// counter; the §7.3 2 s ts-window deliberately does not apply to replayed
// rows.
// ---------------------------------------------------------------------------

describe('recovered append + history-ask dismissal (issue #102 phase 3)', () => {
  const T0 = 1_760_000_000_000

  beforeEach(() => {
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  it('appendRecoveredCapped appends in strict batch order (no 2 s ts-window)', () => {
    const a = userMessage({ id: 'a', ts: T0 })
    const b = userMessage({ id: 'b', ts: T0 + 1_500 })
    let acc = appendRecoveredCapped([], a)
    acc = appendRecoveredCapped(acc, b)

    // A replayed row authored BEFORE both arrives: it stays at the tail —
    // unlike appendMessageCapped, which would walk it back by ts.
    acc = appendRecoveredCapped(acc, userMessage({ id: 'recovered-old', ts: T0 - 9_000 }))
    expect(acc.map((message) => message.id)).toEqual(['a', 'b', 'recovered-old'])

    // The live-path contrast, pinned: same order walks the straggler back.
    const live = appendMessageCapped(appendMessageCapped([], a), b)
    expect(
      appendMessageCapped(live, userMessage({ id: 'straggler', ts: T0 + 200 })).map((m) => m.id),
    ).toEqual(['a', 'straggler', 'b'])
  })

  it('appendRecoveredCapped enforces the same 500-row FIFO cap', () => {
    let acc: Message[] = []
    for (let i = 0; i < MESSAGE_CAP + 3; i += 1) {
      acc = appendRecoveredCapped(acc, userMessage({ id: `m${i}` }))
    }
    expect(acc).toHaveLength(MESSAGE_CAP)
    expect(acc[0]?.id).toBe('m3')
  })

  it('appendRecoveredMessage latches recoveredCount and never badges unread', () => {
    const store = useAppStore.getState()
    // NOT the active view: the strongest unread condition, still silent.
    store.upsertRoom(makeRoom({ unread: 2 }))
    store.appendRecoveredMessage(
      'room-1',
      userMessage({ id: 'rec-1', recovered: true, ts: T0 - 9_000 }),
    )
    store.appendRecoveredMessage(
      'room-1',
      userMessage({ id: 'rec-2', recovered: true, ts: T0 - 8_000 }),
    )

    const room = useAppStore.getState().rooms['room-1']
    expect(room?.messages.map((message) => message.id)).toEqual(['rec-1', 'rec-2'])
    expect(room?.unread).toBe(2) // untouched: recovery is not an arrival
    expect(room?.recoveredCount).toBe(2)
  })

  it('appendRecoveredMessage latches fifoTrimmed when the cap trims', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    for (let i = 0; i < MESSAGE_CAP; i += 1) {
      store.appendMessage('room-1', userMessage({ id: `m${i}` }))
    }
    store.appendRecoveredMessage('room-1', userMessage({ id: 'rec-over', recovered: true }))

    const room = useAppStore.getState().rooms['room-1']
    expect(room?.messages).toHaveLength(MESSAGE_CAP)
    expect(room?.messages[0]?.id).toBe('m1')
    expect(room?.fifoTrimmed).toBe(true)
    expect(room?.recoveredCount).toBe(1)
  })

  it('appendRecoveredMessage no-ops for an unknown room', () => {
    expect(() =>
      useAppStore.getState().appendRecoveredMessage('nope', userMessage({ id: 'x' })),
    ).not.toThrow()
    expect(useAppStore.getState().rooms['nope']).toBeUndefined()
  })

  it('dismissHistoryAsk is per-join Room state: a fresh join resets it', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    expect(useAppStore.getState().rooms['room-1']?.historyAskDismissed).toBe(false)

    useAppStore.getState().dismissHistoryAsk('room-1')
    expect(useAppStore.getState().rooms['room-1']?.historyAskDismissed).toBe(true)

    // Idempotent and unknown-room safe.
    useAppStore.getState().dismissHistoryAsk('room-1')
    expect(() => useAppStore.getState().dismissHistoryAsk('nope')).not.toThrow()

    // A leave/rejoin recreates the Room row: the offer may return there
    // (the manager's ask budget rate-limits the actual sends).
    useAppStore.getState().upsertRoom(makeRoom())
    expect(useAppStore.getState().rooms['room-1']?.historyAskDismissed).toBe(false)
  })

  it('builds the recovered separator line (issue #102, exact string)', () => {
    expect(RECOVERED_SEPARATOR_TEXT).toBe('— messages recovered from peers —')
  })
})

// ---------------------------------------------------------------------------
// Issue #291 (R3/R5) — session-only direct-mode flag and the per-room
// `directPeerLost` latch, both driven through the store's `setDirectMode`
// action (the single UI entry, which delegates to the roomManager seam).
// Persistence is asserted in localStorageInvariant.test.ts (the app store is
// memory-only by construction — there is no `gritos:*` write to chase here).
// ---------------------------------------------------------------------------

describe('direct mode session state (issue #291, task 2)', () => {
  beforeEach(() => {
    // The store is module-global; start every test pristine.
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  afterEach(() => {
    // The action drives the roomManager seam: restore its module state (and
    // the relay pool's 'auto' mode) so nothing leaks across tests.
    manager.resetManagerForTests()
  })

  it('defaults off and toggles in lockstep with the transport seam (one truth)', () => {
    expect(useAppStore.getState().directMode).toBe(false)
    expect(manager.isDirectMode()).toBe(false)

    useAppStore.getState().setDirectMode(true)
    expect(useAppStore.getState().directMode).toBe(true)
    expect(manager.isDirectMode()).toBe(true)

    useAppStore.getState().setDirectMode(false)
    expect(useAppStore.getState().directMode).toBe(false)
    expect(manager.isDirectMode()).toBe(false)
  })

  it('the toggle-on snapshot latches exactly the peerless-searching rooms', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom({ id: 'r-empty', name: 'lobby', status: 'searching' }))
    store.upsertRoom(
      makeRoom({
        id: 'r-talking',
        name: 'dev',
        peers: [
          { id: 'peer-1', nickname: 'peer-1', fingerprint: null, latencyMs: null, degraded: false },
        ],
      }),
    )
    store.upsertRoom(
      makeRoom({
        id: 'r-midhandshake',
        name: 'random',
        status: 'searching',
        peers: [
          { id: 'peer-2', nickname: 'peer-2', fingerprint: null, latencyMs: null, degraded: false },
        ],
      }),
    )

    useAppStore.getState().setDirectMode(true)
    // Hunting with zero peers: peer-lost the moment the relays park — no
    // 15 s wait for the heuristic to re-confirm it.
    expect(useAppStore.getState().rooms['r-empty']?.directPeerLost).toBe(true)
    // Connected and mid-handshake rooms keep working (R2): not latched.
    expect(useAppStore.getState().rooms['r-talking']?.directPeerLost).toBeUndefined()
    expect(useAppStore.getState().rooms['r-midhandshake']?.directPeerLost).toBeUndefined()
  })

  it('toggling off clears every latch, latched or not', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom({ id: 'r-empty', name: 'lobby', status: 'searching' }))
    store.upsertRoom(
      makeRoom({
        id: 'r-talking',
        name: 'dev',
        directPeerLost: true,
      }),
    )

    useAppStore.getState().setDirectMode(true)
    expect(useAppStore.getState().rooms['r-empty']?.directPeerLost).toBe(true)

    useAppStore.getState().setDirectMode(false)
    expect(useAppStore.getState().rooms['r-empty']?.directPeerLost).toBe(false)
    expect(useAppStore.getState().rooms['r-talking']?.directPeerLost).toBe(false)
  })

  it('setRoomDirectPeerLost is guarded per-room Room state, unknown rooms no-op', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    expect(useAppStore.getState().rooms['room-1']?.directPeerLost).toBeUndefined()

    useAppStore.getState().setRoomDirectPeerLost('room-1', true)
    expect(useAppStore.getState().rooms['room-1']?.directPeerLost).toBe(true)

    // Same-value writes and unknown rooms leave the state untouched.
    useAppStore.getState().setRoomDirectPeerLost('room-1', true)
    expect(() => useAppStore.getState().setRoomDirectPeerLost('nope', true)).not.toThrow()
    expect(useAppStore.getState().rooms['nope']).toBeUndefined()

    useAppStore.getState().setRoomDirectPeerLost('room-1', false)
    expect(useAppStore.getState().rooms['room-1']?.directPeerLost).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Issue #295 (R3/R8) — the iceBlocked latch fields and their guarded
// setters: memory-only Room state (persistence asserted in
// localStorageInvariant.test.ts), mutually exclusive with the #125
// peerlessHint, plus the handshake-failure tally that counts without
// latching.
// ---------------------------------------------------------------------------

describe('iceBlocked latch and handshake tally (issue #295, task 2)', () => {
  beforeEach(() => {
    // The store is module-global; start every test pristine.
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  it('setRoomIceBlocked latches with the recorded turnConfigured and clears the peerless hint', () => {
    useAppStore.getState().upsertRoom(makeRoom({ peerlessHint: true }))

    useAppStore.getState().setRoomIceBlocked('room-1', true, true)
    expect(useAppStore.getState().rooms['room-1']?.iceBlocked).toBe(true)
    expect(useAppStore.getState().rooms['room-1']?.iceTurnConfigured).toBe(true)
    // R3/R4 — the blocked verdict and the empty-room hint cannot coexist.
    expect(useAppStore.getState().rooms['room-1']?.peerlessHint).toBe(false)
  })

  it('latching defaults turnConfigured to false when the error omits it', () => {
    useAppStore.getState().upsertRoom(makeRoom())

    useAppStore.getState().setRoomIceBlocked('room-1', true)
    expect(useAppStore.getState().rooms['room-1']?.iceBlocked).toBe(true)
    expect(useAppStore.getState().rooms['room-1']?.iceTurnConfigured).toBe(false)
  })

  it('clearing resets the flag with the latch it belongs to', () => {
    useAppStore.getState().upsertRoom(makeRoom())
    useAppStore.getState().setRoomIceBlocked('room-1', true, true)

    useAppStore.getState().setRoomIceBlocked('room-1', false)
    expect(useAppStore.getState().rooms['room-1']?.iceBlocked).toBe(false)
    expect(useAppStore.getState().rooms['room-1']?.iceTurnConfigured).toBe(false)
  })

  it('the hint direction: latching peerlessHint clears a latched iceBlocked', () => {
    useAppStore.getState().upsertRoom(makeRoom())
    useAppStore.getState().setRoomIceBlocked('room-1', true, true)

    useAppStore.getState().setRoomPeerlessHint('room-1', true)
    expect(useAppStore.getState().rooms['room-1']?.peerlessHint).toBe(true)
    expect(useAppStore.getState().rooms['room-1']?.iceBlocked).toBe(false)
    expect(useAppStore.getState().rooms['room-1']?.iceTurnConfigured).toBe(false)
  })

  it('clearing the hint leaves a latched iceBlocked alone (only latching flips)', () => {
    useAppStore.getState().upsertRoom(makeRoom())
    useAppStore.getState().setRoomIceBlocked('room-1', true, true)

    // Clearing the hint (the peer-join path writes false) is not a hint
    // latch: the blocked verdict must survive it — the mutual exclusion is
    // between the two LATCHES, not between any writes.
    useAppStore.getState().setRoomPeerlessHint('room-1', false)
    expect(useAppStore.getState().rooms['room-1']?.peerlessHint).toBe(false)
    expect(useAppStore.getState().rooms['room-1']?.iceBlocked).toBe(true)
    expect(useAppStore.getState().rooms['room-1']?.iceTurnConfigured).toBe(true)
  })

  it('is guarded: same-value writes keep the state identity, unknown rooms no-op', () => {
    useAppStore.getState().upsertRoom(makeRoom())

    useAppStore.getState().setRoomIceBlocked('room-1', true, false)
    const latched = useAppStore.getState().rooms['room-1']
    expect(latched?.iceBlocked).toBe(true)

    // Same-value write returns the identical state object.
    useAppStore.getState().setRoomIceBlocked('room-1', true, false)
    expect(useAppStore.getState().rooms['room-1']).toBe(latched)

    // Unknown rooms never appear.
    expect(() => useAppStore.getState().setRoomIceBlocked('nope', true)).not.toThrow()
    expect(useAppStore.getState().rooms['nope']).toBeUndefined()

    useAppStore.getState().setRoomIceBlocked('room-1', false)
    expect(useAppStore.getState().rooms['room-1']?.iceBlocked).toBe(false)
  })

  it('bumpRoomHandshakeFailures counts from zero without latching, unknown rooms no-op', () => {
    useAppStore.getState().upsertRoom(makeRoom())

    useAppStore.getState().bumpRoomHandshakeFailures('room-1')
    useAppStore.getState().bumpRoomHandshakeFailures('room-1')
    useAppStore.getState().bumpRoomHandshakeFailures('room-1')
    expect(useAppStore.getState().rooms['room-1']?.handshakeFailures).toBe(3)
    expect(useAppStore.getState().rooms['room-1']?.iceBlocked).toBeUndefined()
    expect(useAppStore.getState().rooms['room-1']?.status).toBe('connected')

    expect(() => useAppStore.getState().bumpRoomHandshakeFailures('nope')).not.toThrow()
    expect(useAppStore.getState().rooms['nope']).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Issue #405 (task 4) — `Message.sealed` is a LOCAL-ONLY feed field (the
// `isAction` mold): the store never synthesizes or strips it — the append
// actions persist whatever the callers stamped, verbatim, memory-only. The
// store-level write contract the manager suites above/below lean on.
// ---------------------------------------------------------------------------

describe('Message.sealed store passthrough (issue #405, task 4)', () => {
  beforeEach(() => {
    useAppStore.setState({ ...INITIAL_APP_STATE })
  })

  function dmRow(overrides: Partial<Message> = {}): Message {
    return {
      id: 'dm-sealed',
      roomId: 'dm:peer-1',
      authorId: 'peer-1',
      authorNick: 'luna-cauta',
      text: 'en secreto',
      ts: Date.now(),
      encrypted: false,
      status: 'delivered',
      kind: 'user',
      ...overrides,
    }
  }

  it('appendMessage keeps the flag verbatim: present stays, absent stays absent', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.appendMessage('room-1', userMessage({ sealed: true }))
    store.appendMessage('room-1', userMessage({ id: 'm2' }))

    const messages = useAppStore.getState().rooms['room-1']?.messages ?? []
    expect(messages[0]?.sealed).toBe(true)
    expect('sealed' in (messages[1] ?? {})).toBe(false)
  })

  it('appendDmMessage and appendManualDmMessage keep the flag verbatim', () => {
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-1', 'luna-cauta', null)
    store.appendDmMessage('peer-1', dmRow({ sealed: true }))
    store.ensureManualDmChannel('manual:A31F09BC77D24E5A', 'zorro-b', null)
    store.appendManualDmMessage(
      'manual:A31F09BC77D24E5A',
      dmRow({ id: 'manual-sealed', sealed: true }),
    )

    expect(useAppStore.getState().dms['peer-1']?.messages[0]?.sealed).toBe(true)
    expect(
      useAppStore.getState().manualDms['manual:A31F09BC77D24E5A']?.messages[0]?.sealed,
    ).toBe(true)
  })

  it('no store write synthesizes the flag on a row that never carried it', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom())
    store.appendMessage('room-1', userMessage({ authorId: 'self', status: 'sent' }))

    // The receipt flip and the TTL sweep must not invent a flag.
    useAppStore.getState().markMessagesDelivered('room-1', ['m1'])
    useAppStore.getState().sweepExpiredMessages(Date.now() + 60_000)
    const row = useAppStore.getState().rooms['room-1']?.messages[0]
    expect(row?.status).toBe('delivered')
    expect('sealed' in (row ?? {})).toBe(false)
  })
})
