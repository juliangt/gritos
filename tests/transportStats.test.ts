import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PeerInfo } from '@trystero-p2p/nostr'
import * as manager from '../src/lib/p2p/roomManager'
import { installFakeTrystero, type FakeTrysteroRoom } from './fakeTrystero'
import {
  classifyLink,
  summarizeLink,
  type LinkPath,
  type LinkSummary,
  type StatsLike,
  type StatsReportLike,
} from '../src/lib/p2p/transportStats'

// ---------------------------------------------------------------------------
// Pure classifier fixtures (issue #295, task 1) — plain getStats() reports
// ---------------------------------------------------------------------------

/** A candidate entry as the standard report emits it (local or remote leg). */
function candidate(kind: 'local-candidate' | 'remote-candidate', candidateType: string, extras: StatsLike = {}): StatsLike {
  return { type: kind, candidateType, address: '10.0.0.1', port: 50000, ...extras }
}

/**
 * A one-pair report: the pair references `local`/`remote` candidate ids and
 * overrides shape the selection state (`selected`, `state`, RTT, ...).
 */
function pairReport(localType: string, remoteType: string, pairOverrides: StatsLike = {}): StatsReportLike {
  return {
    'pair-1': {
      type: 'candidate-pair',
      state: 'succeeded',
      selected: true,
      currentRoundTripTime: 0.04,
      localCandidateId: 'local-cand',
      remoteCandidateId: 'remote-cand',
      ...pairOverrides,
    },
    'local-cand': candidate('local-candidate', localType),
    'remote-cand': candidate('remote-candidate', remoteType),
  }
}

/** mDNS-obfuscated host candidates (Chrome LAN peers) — `*.local` addresses. */
const MDNS_REPORT: StatsReportLike = {
  'pair-1': {
    type: 'candidate-pair',
    state: 'succeeded',
    selected: true,
    currentRoundTripTime: 0.008,
    localCandidateId: 'local-cand',
    remoteCandidateId: 'remote-cand',
  },
  'local-cand': candidate('local-candidate', 'host', {
    address: '1c7e2c8a-9f4b-4c1d.local',
    port: 51123,
    url: 'host/1c7e2c8a-9f4b-4c1d.local',
  }),
  'remote-cand': candidate('remote-candidate', 'host', {
    address: 'e83f1a2b-77cd-4b0e.local',
    port: 51444,
    url: 'host/e83f1a2b-77cd-4b0e.local',
  }),
}

const classifyCases: { name: string; report: StatsReportLike; expected: LinkPath }[] = [
  {
    name: 'selected pair with a relay LOCAL candidate → relay',
    report: pairReport('relay', 'host'),
    expected: 'relay',
  },
  {
    name: 'selected pair with a relay REMOTE candidate → relay',
    report: pairReport('host', 'relay'),
    expected: 'relay',
  },
  {
    name: 'selected srflx/srflx pair → direct',
    report: pairReport('srflx', 'srflx'),
    expected: 'direct',
  },
  {
    name: 'selected host/prflx pair → direct',
    report: pairReport('host', 'prflx'),
    expected: 'direct',
  },
  {
    name: 'mDNS-obfuscated host pair → direct (classification is by candidateType, never by address)',
    report: MDNS_REPORT,
    expected: 'direct',
  },
  {
    name: 'selected relay pair wins even when an ambiguous fallback also exists',
    report: {
      ...pairReport('relay', 'host'),
      'pair-2': {
        type: 'candidate-pair',
        state: 'succeeded',
        currentRoundTripTime: 0.9,
        localCandidateId: 'local-cand',
        remoteCandidateId: 'remote-cand',
      },
    },
    expected: 'relay',
  },
  {
    name: 'fallback: no selected pair, unique succeeded pair with RTT → direct',
    report: pairReport('host', 'host', { selected: false }),
    expected: 'direct',
  },
  {
    name: 'fallback: unique succeeded pair with RTT through TURN → relay',
    report: pairReport('relay', 'srflx', { selected: false }),
    expected: 'relay',
  },
  {
    name: 'ambiguous fallback: two succeeded pairs with RTT, none selected → unknown',
    report: {
      ...pairReport('host', 'host', { selected: false }),
      'pair-2': {
        type: 'candidate-pair',
        state: 'succeeded',
        currentRoundTripTime: 0.9,
        localCandidateId: 'local-cand',
        remoteCandidateId: 'remote-cand',
      },
    },
    expected: 'unknown',
  },
  {
    name: 'fallback needs RTT: unique succeeded pair without currentRoundTripTime → unknown',
    report: pairReport('host', 'host', { selected: false, currentRoundTripTime: undefined }),
    expected: 'unknown',
  },
  {
    name: 'fallback needs success: failed pair with RTT is not evidence → unknown',
    report: pairReport('host', 'host', { state: 'failed', selected: undefined }),
    expected: 'unknown',
  },
  {
    name: 'missing candidate stats: selected pair whose ids do not resolve → unknown',
    report: {
      'pair-1': {
        type: 'candidate-pair',
        state: 'succeeded',
        selected: true,
        currentRoundTripTime: 0.03,
        localCandidateId: 'ghost-local',
        remoteCandidateId: 'ghost-remote',
      },
    },
    expected: 'unknown',
  },
  {
    name: 'half-missing candidate stats: only one leg resolves → unknown',
    report: {
      'pair-1': {
        type: 'candidate-pair',
        state: 'succeeded',
        selected: true,
        currentRoundTripTime: 0.03,
        localCandidateId: 'local-cand',
        remoteCandidateId: 'ghost-remote',
      },
      'local-cand': candidate('local-candidate', 'host'),
    },
    expected: 'unknown',
  },
  {
    name: 'no succeeded pairs yet (connect/frozen) → unknown',
    report: pairReport('host', 'host', { state: 'frozen', selected: undefined, currentRoundTripTime: undefined }),
    expected: 'unknown',
  },
  {
    name: 'empty report → unknown',
    report: {},
    expected: 'unknown',
  },
]

describe('classifyLink (issue #295 task 1: selected-pair transport classifier)', () => {
  it.each(classifyCases)('$name', ({ report, expected }) => {
    expect(classifyLink(report)).toBe(expected)
  })
})

// ---------------------------------------------------------------------------
// summarizeLink — the room aggregate over per-peer paths
// ---------------------------------------------------------------------------

describe('summarizeLink (issue #295: aggregate over the determinable subset)', () => {
  it.each<[LinkPath[], LinkSummary]>([
    [[], 'unknown'],
    [['unknown'], 'unknown'],
    [['unknown', 'unknown', 'unknown'], 'unknown'],
    [['direct'], 'direct'],
    [['relay'], 'relay'],
    [['direct', 'direct'], 'direct'],
    [['relay', 'relay'], 'relay'],
    [['direct', 'relay'], 'mixed'],
    [['relay', 'direct', 'relay'], 'mixed'],
    [['direct', 'unknown'], 'direct'],
    [['relay', 'unknown', 'unknown'], 'relay'],
    [['direct', 'relay', 'unknown'], 'mixed'],
  ])('%j → %s', (paths, expected) => {
    expect(summarizeLink(paths)).toBe(expected)
  })
})

// ---------------------------------------------------------------------------
// getRoomTransport — the roomManager seam guards (null/throw/missing → unknown)
// ---------------------------------------------------------------------------

/** Builds a PeerInfo as the typed library surface hands it over. */
function fakePeer(connection: RTCPeerConnection | null): PeerInfo {
  return { userId: 'user-a', connection, direct: true, hops: 1, roles: [] }
}

/** A minimal RTCStatsReport stand-in: the id → entry forEach the parser uses. */
function fakeReport(entries: [string, StatsLike][]): RTCStatsReport {
  return {
    forEach: (callback: (value: StatsLike, key: string) => void) => {
      for (const [key, value] of entries) callback(value, key)
    },
  } as unknown as RTCStatsReport
}

/** A TURN-relayed selected pair, as a real report would carry it. */
const RELAY_STATS: [string, StatsLike][] = Object.entries(pairReport('relay', 'host'))

describe('getRoomTransport (roomManager seam, issue #295 task 1)', () => {
  let fake: ReturnType<typeof installFakeTrystero>

  beforeEach(() => {
    vi.useFakeTimers()
    fake = installFakeTrystero()
  })

  afterEach(() => {
    manager.resetManagerForTests()
    manager.setJoinRoomFactory(null)
    manager.setRelaySocketsProvider(null)
    vi.useRealTimers()
  })

  async function join(): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
    const connection = await manager.joinRoom('lobby')
    return { roomId: connection.roomId, room: fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom }
  }

  /** The FakeTrysteroRoom has no getPeers — tests graft exactly the peers they model. */
  function installPeers(room: FakeTrysteroRoom, peers: Record<string, PeerInfo>): void {
    ;(room as unknown as { getPeers?: () => Record<string, PeerInfo> }).getPeers = () => peers
  }

  it('returns {} for an unknown or not-joined roomId', async () => {
    await expect(manager.getRoomTransport('never-joined')).resolves.toEqual({})
  })

  it('returns {} when the room handle has no usable getPeers (fake/foreign stand-in)', async () => {
    const { roomId } = await join()
    // No getPeers grafted: the typed surface is absent at runtime → guard.
    await expect(manager.getRoomTransport(roomId)).resolves.toEqual({})
  })

  it('returns {} when getPeers itself throws', async () => {
    const { roomId, room } = await join()
    installPeers(room, {})
    ;(room as unknown as { getPeers: () => Record<string, PeerInfo> }).getPeers = () => {
      throw new Error('room handle unusable')
    }
    await expect(manager.getRoomTransport(roomId)).resolves.toEqual({})
  })

  it('maps a null connection (mesh-routed peer) to unknown', async () => {
    const { roomId, room } = await join()
    installPeers(room, { 'peer-a': fakePeer(null) })
    await expect(manager.getRoomTransport(roomId)).resolves.toEqual({ 'peer-a': 'unknown' })
  })

  it('maps a connection without getStats to unknown', async () => {
    const { roomId, room } = await join()
    installPeers(room, { 'peer-a': fakePeer({} as unknown as RTCPeerConnection) })
    await expect(manager.getRoomTransport(roomId)).resolves.toEqual({ 'peer-a': 'unknown' })
  })

  it('maps a throwing getStats to unknown and keeps sampling the other peers', async () => {
    const { roomId, room } = await join()
    const throwing: RTCPeerConnection = {
      getStats: () => Promise.reject(new Error('stats unavailable')),
    } as unknown as RTCPeerConnection
    const ok: RTCPeerConnection = {
      getStats: () => Promise.resolve(fakeReport(RELAY_STATS)),
    } as unknown as RTCPeerConnection
    installPeers(room, { 'peer-bad': fakePeer(throwing), 'peer-ok': fakePeer(ok) })
    await expect(manager.getRoomTransport(roomId)).resolves.toEqual({
      'peer-bad': 'unknown',
      'peer-ok': 'relay',
    })
  })

  it('classifies a live report end-to-end (relay pair → relay)', async () => {
    const { roomId, room } = await join()
    const connection: RTCPeerConnection = {
      getStats: () => Promise.resolve(fakeReport(RELAY_STATS)),
    } as unknown as RTCPeerConnection
    installPeers(room, { 'peer-a': fakePeer(connection) })
    await expect(manager.getRoomTransport(roomId)).resolves.toEqual({ 'peer-a': 'relay' })
  })

  it('classifies mDNS host pairs end-to-end (→ direct)', async () => {
    const { roomId, room } = await join()
    const connection: RTCPeerConnection = {
      getStats: () => Promise.resolve(fakeReport(Object.entries(MDNS_REPORT))),
    } as unknown as RTCPeerConnection
    installPeers(room, { 'peer-a': fakePeer(connection) })
    await expect(manager.getRoomTransport(roomId)).resolves.toEqual({ 'peer-a': 'direct' })
  })
})
