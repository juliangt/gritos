import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  emitCoreEvent,
  coreState,
  getCoreEventSink,
  getCoreStateAdapter,
  resetCoreBindingsForTests,
  setCoreEventSink,
  setCoreStateAdapter,
  type CoreEvent,
  type CoreEventSink,
  type CoreStateAdapter,
} from '../src/lib/core/contract'
import { appHost, settingsHost } from '../src/lib/core/host'
import {
  bindGritosCore,
  coreErrorMessage,
  destroyGritosCore,
} from '../src/bootstrap/bindGritosCore'
import { useAppStore } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import {
  destroy,
  NicknameError,
  RoomLimitError,
  startNetWatch,
  stopNetWatch,
  setNetWatchNavigator,
  isDirectMode,
  setDirectMode,
  getActiveRoomCount,
  type NetWatchNavigator,
} from '../src/lib/p2p/roomManager'

/**
 * Issue #431 — the binding contract between the decoupled P2P engine and
 * its host. The engine never touches the SPA's store singletons: it reads
 * through the `CoreStateAdapter` and writes typed `CoreEvent`s through the
 * `CoreEventSink` (structured codes, never pre-translated copy). These
 * tests pin BOTH halves with a recording double, the unbound-engine
 * failure mode, and the destroy() cleanup contract.
 */

/** A sink that records every event (the contract's test double). */
function recordingSink(): CoreEventSink & { events: CoreEvent[] } {
  const events: CoreEvent[] = []
  return { events, emit: (event) => void events.push(event) }
}

/** An adapter over the real stores (the SPA adapter's shape, inlined). */
const storeAdapter: CoreStateAdapter = {
  getRooms: () => useAppStore.getState().rooms,
  getDms: () => useAppStore.getState().dms,
  getManualDms: () => useAppStore.getState().manualDms,
  getSettings: () => useSettingsStore.getState().settings,
  getActiveView: () => useAppStore.getState().activeView,
  getIdentity: () => useAppStore.getState().identity,
  getRecentRooms: () => useAppStore.getState().recentRooms,
  getMutedNickname: () => null,
  muteFingerprint: () => false,
  unmuteFingerprint: () => false,
  sweepExpiredMessages: (now) => useAppStore.getState().sweepExpiredMessages(now),
}

describe('core binding contract (issue #431)', () => {
  let sink: ReturnType<typeof recordingSink>

  beforeEach(() => {
    sink = recordingSink()
    setCoreEventSink(sink)
    setCoreStateAdapter(storeAdapter)
  })

  afterEach(() => {
    resetCoreBindingsForTests()
  })

  it('the engine is unusable while unbound: coreState and emitCoreEvent throw', () => {
    resetCoreBindingsForTests()
    expect(getCoreEventSink()).toBeNull()
    expect(getCoreStateAdapter()).toBeNull()
    expect(() => coreState()).toThrow(/bound state adapter/)
    expect(() => emitCoreEvent({ type: 'room:removed', roomId: 'x' })).toThrow(/bound event sink/)
  })

  it('the host facade emits structured events for every room write it forwards', () => {
    appHost.setRoomStatus('room-1', 'error')
    appHost.setTyping('room-1', 'peer-1', 123)
    appHost.setTyping('room-1', 'peer-1', null)
    appHost.addPeer('room-1', {
      id: 'peer-1',
      nickname: 'n',
      fingerprint: null,
      latencyMs: null,
      degraded: false,
    })
    appHost.updatePeer('room-1', 'peer-1', { degraded: true })
    appHost.removePeer('room-1', 'peer-1')
    appHost.upsertRoom({
      id: 'room-1',
      name: 'room-1',
      hasPassword: false,
      status: 'searching',
      peers: [],
      messages: [],
      typing: {},
      unread: 0,
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      historyAskDismissed: false,
    })
    appHost.removeRoom('room-1')
    appHost.markMessagesDelivered('room-1', ['m1', 'm2'])
    appHost.markQueuedSent('room-1', ['m3'])
    appHost.applyMessageReactions('room-1', ['m1'], '👍', 'peer-1', true)
    appHost.setRoomPeerlessHint('room-1', true)
    appHost.setRoomDirectPeerLost('room-1', true)
    appHost.setRoomIceBlocked('room-1', true, true)
    appHost.setRoomNetRecovering('room-1', true)
    appHost.setRoomModeMismatch('room-1', true)
    appHost.bumpRoomHandshakeFailures('room-1')
    appHost.setRoomTopic('room-1', 'topic')
    appHost.offerHistoryShare('room-1', 'peer-1', 5)
    appHost.clearHistoryShareAsk('room-1')

    expect(sink.events.map((event) => event.type)).toEqual([
      'room:status',
      'room:typing',
      'room:typing',
      'room:peer_added',
      'room:peer_updated',
      'room:peer_removed',
      'room:upserted',
      'room:removed',
      'message:delivered',
      'message:queued_sent',
      'message:reactions_applied',
      'room:peerless_hint',
      'room:direct_peer_lost',
      'room:ice_blocked',
      'room:net_recovering',
      'room:mode_mismatch',
      'room:handshake_failure',
      'room:topic',
      'room:history_share_offer',
      'room:history_share_ask_clear',
    ])
    // The payloads carry structured domain data — not localized copy.
    expect(sink.events[0]).toMatchObject({ roomId: 'room-1', status: 'error' })
    expect(sink.events[2]).toMatchObject({ roomId: 'room-1', peerId: 'peer-1', at: null })
    expect(sink.events[12]).toMatchObject({ roomId: 'room-1', lost: true })
    expect(sink.events[13]).toMatchObject({ roomId: 'room-1', blocked: true, turnConfigured: true })
  })

  it('the identity, DM and settings writes emit their event shapes', () => {
    appHost.setIdentity({ nickname: 'n', fingerprint: 'A'.repeat(32), createdAt: 1 })
    appHost.setRecentRooms(['a', 'b'])
    appHost.setActiveView({ kind: 'room', id: 'a' })
    appHost.setActiveView(null)
    appHost.ensureDmChannel('peer-1', 'nick', 'FP')
    appHost.ensureGlobalDmChannel('FP', 'nick', 'FP')
    appHost.ensureManualDmChannel('manual:FP', 'nick', 'FP')
    appHost.appendDmMessage('peer-1', {
      id: 'm1',
      roomId: 'dm:peer-1',
      authorId: 'peer-1',
      authorNick: 'n',
      text: 'hi',
      ts: 1,
      encrypted: false,
      status: 'delivered',
    })
    appHost.markDmMessagesDelivered('peer-1', ['m1'])
    appHost.markDmQueuedSent('peer-1', ['m2'])
    appHost.setDmTyping('peer-1', 5)
    appHost.setDmAvailable('peer-1', true)
    appHost.setDmCompat('peer-1', 'compatible')
    appHost.setDmKeyChanged('peer-1', true)
    appHost.setDmVerified('peer-1', true)
    appHost.setDmGate('peer-1', true)
    appHost.setManualDmTyping('manual:FP', null)
    appHost.setManualDmAvailable('manual:FP', false)
    appHost.markManualDmMessagesDelivered('manual:FP', ['m9'])
    appHost.setManualDmKeyChanged('manual:FP', false)
    appHost.setManualDmVerified('manual:FP', false)
    settingsHost.setSettings({ globalDm: true })

    expect(sink.events.map((event) => event.type)).toEqual([
      'identity:set',
      'recent_rooms:set',
      'active_view:set',
      'active_view:set',
      'dm:channel_ensured',
      'dm:channel_ensured',
      'manual_dm:channel_ensured',
      'dm:message_appended',
      'dm:messages_delivered',
      'dm:queued_sent',
      'dm:typing',
      'dm:available',
      'dm:compat',
      'dm:key_changed',
      'dm:verified',
      'dm:gate',
      'manual_dm:typing',
      'manual_dm:available',
      'manual_dm:messages_delivered',
      'manual_dm:key_changed',
      'manual_dm:verified',
      'settings:global_dm',
    ])
    // The DM channel ensures carry the slice scope (room-backed vs global
    // swarm), so the host applies the right store action.
    expect(sink.events[4]).toMatchObject({ channelKey: 'peer-1', scope: 'room' })
    expect(sink.events[5]).toMatchObject({ channelKey: 'FP', scope: 'global' })
    expect(sink.events[21]).toEqual({ type: 'settings:global_dm', on: true })
  })

  it('system lines travel as codes and payload rows, never localized copy', () => {
    emitCoreEvent({
      type: 'system:line',
      roomId: 'room-1',
      line: { code: 'join', params: { nickname: 'luna' } },
      message: {
        id: 's1',
        roomId: 'room-1',
        authorId: 'system',
        authorNick: '',
        text: 'join',
        ts: 1,
        encrypted: false,
        status: 'delivered',
        kind: 'system',
      },
    })
    expect(sink.events).toHaveLength(1)
    const event = sink.events[0]
    if (event.type !== 'system:line') throw new Error('wrong event')
    expect(event.line).toEqual({ code: 'join', params: { nickname: 'luna' } })
    expect(event.message.text).toBe('join') // the locale-free fallback code
  })

  it('the facade reads go through the adapter live (no caching)', () => {
    useAppStore.setState({ identity: { nickname: 'a', fingerprint: 'F'.repeat(32), createdAt: 0 } })
    expect(appHost.identity?.nickname).toBe('a')
    useAppStore.setState({ identity: { nickname: 'b', fingerprint: 'F'.repeat(32), createdAt: 0 } })
    // A fresh adapter read per access — the getState() semantics the engine
    // relied on before the decoupling.
    expect(appHost.identity?.nickname).toBe('b')
    useAppStore.setState({ recentRooms: ['x'] })
    expect(appHost.recentRooms).toEqual(['x'])
    useSettingsStore.getState().setSettings({ maxActiveRooms: 6 })
    expect(settingsHost.settings.maxActiveRooms).toBe(6)
  })

  it('commands with a result flow through the adapter', () => {
    const sweep = vi.spyOn(useAppStore.getState(), 'sweepExpiredMessages')
    appHost.sweepExpiredMessages(123)
    expect(sweep).toHaveBeenCalledWith(123)
    sweep.mockRestore()
    expect(settingsHost.unmuteFingerprint('zz')).toBe(false) // malformed fp refused
  })

  it('destroy() tears down connections, timers, registries and the watcher', () => {
    // A recording net-watch seam: destroy() must detach every handler it
    // attached through the seam (no leaked window listeners).
    const added: string[] = []
    const removed: string[] = []
    const seam: NetWatchNavigator = {
      addListener: (type) => void added.push(type),
      removeListener: (type) => void removed.push(type),
      isDocumentVisible: () => true,
    }
    setNetWatchNavigator(seam) // re-attaches while running
    startNetWatch()
    expect(added.sort()).toEqual(['offline', 'online', 'visibilitychange'])

    // A live connection record so destroy() has teardown work to do.
    useAppStore.setState({
      rooms: {
        'room-1': {
          id: 'room-1',
          name: 'room-1',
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
        },
      },
    })

    destroy()

    // Every listener the watcher attached through the seam came off: no
    // leaked window listener survives the destroy.
    expect(removed.sort()).toEqual(['offline', 'online', 'visibilitychange'])
    // Session module state is back to its pristine defaults.
    expect(getActiveRoomCount()).toBe(0)
    expect(isDirectMode()).toBe(false)
    // The lifecycle is restartable: start → stop leaves the seam clean.
    added.length = 0
    startNetWatch()
    expect(added.sort()).toEqual(['offline', 'online', 'visibilitychange'])
    stopNetWatch()
    expect(removed.length).toBe(6)
  })
})

describe('SPA bootstrap binding (issue #431)', () => {
  afterEach(() => {
    bindGritosCore()
  })

  it('bindGritosCore installs the SPA adapter and coreErrorMessage renders codes', () => {
    bindGritosCore() // re-bind is idempotent
    expect(getCoreEventSink()).not.toBeNull()
    expect(getCoreStateAdapter()).not.toBeNull()

    // The error-code → i18n mapping renders the exact templates the engine
    // used to localize at throw time (tests pin the en dictionary).
    expect(coreErrorMessage(new RoomLimitError(4))).toBe('Active room limit reached (4)')
    expect(coreErrorMessage(new NicknameError('bob'))).toBe('Invalid nickname: "bob"')
    expect(coreErrorMessage(new Error('plain'))).toBe('plain')
  })

  it('the bound sink applies events onto the stores synchronously', () => {
    bindGritosCore()
    // Unknown room: the guarded store action no-ops, exactly as before the
    // decoupling.
    emitCoreEvent({ type: 'room:status', roomId: 'nope', status: 'searching' })
    emitCoreEvent({ type: 'recent_rooms:set', rooms: ['lob', 'dev'] })
    expect(useAppStore.getState().recentRooms).toEqual(['lob', 'dev'])
  })

  it('destroyGritosCore tears the engines down and unbinds the contract', () => {
    bindGritosCore()
    const sinkBefore = getCoreEventSink()
    expect(sinkBefore).not.toBeNull()
    setDirectMode(true)
    expect(isDirectMode()).toBe(true)

    destroyGritosCore()

    expect(getActiveRoomCount()).toBe(0)
    // Direct mode (session-only module state) is back off — the parked
    // relay pool returned to 'auto'.
    expect(isDirectMode()).toBe(false)
    // The binding is gone: the engine is unusable until the next bind.
    expect(getCoreEventSink()).toBeNull()
    expect(getCoreStateAdapter()).toBeNull()
  })
})
