// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import {
  KnockError,
  acceptKnock,
  getPendingKnocks,
  getSignalPresence,
  isSignalChannelJoined,
  isSignalSwarmNetRecovering,
  knockPeer,
  onKnock,
  rejectKnock,
  resetSignalChannelForTests,
  sendSignalDm,
  sendSignalDmDrawOp,
  sendSignalDmTyping,
  setGlobalDmEnabled,
  signalDmTransport,
  type SignalKnock,
} from '../src/lib/p2p/signalChannel'
import { getSignalDmBoardSnapshot, requestSignalDmBoardSync } from '../src/lib/p2p/signalChannel'
import type { Stroke } from '../src/lib/p2p/board'
import {
  MAX_SIGNAL_PRESENCE,
  WHOAMI_RATE_CAP,
  deriveSignalRoomId,
} from '../src/lib/p2p/signalChannelConstants'
import type { DmTransport } from '../src/lib/p2p/dmTransport'
import { deriveDmSessionKey } from '../src/lib/p2p/dmTransport'
import { createEnvelope, DM_PROTOCOL_VERSION, type Envelope } from '../src/lib/p2p/protocol'
import {
  clearDmKeyCache,
  canonicalFingerprint,
  decryptDm,
  deriveDmKeyV3,
  dmHeaderAad,
  encryptDm,
} from '../src/lib/crypto/dm'
import {
  IDENTITY_STORAGE_KEY,
  computeFingerprint,
  exportRawPublicKey,
  generateSessionKeypair,
} from '../src/lib/crypto/identity'
import { INITIAL_APP_STATE, useAppStore, type DmChannel } from '../src/stores/useAppStore'
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  useSettingsStore,
} from '../src/stores/useSettingsStore'
import { ROOMS_STORAGE_KEY } from '../src/lib/recentRooms'
import { UI_STORAGE_KEY } from '../src/stores/useUiStore'
import { TOFU_STORAGE_KEY, loadTofuPins } from '../src/lib/tofu'
import {
  FAKE_SELF_PEER_ID,
  fakePeerJoins,
  installFakeTrystero,
  makeFakeMediaStream,
  makeFakeRemotePeer,
  type FakeMediaStream,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
  type SendRecord,
} from './fakeTrystero'
import { panicWipe } from '../src/lib/panic'

/**
 * Issue #105 phase 2 (spec §12.5) — the signal-channel manager: toggle
 * lifecycle (off → NO join attempt, on → join + announce, off → teardown),
 * the presence LRU, the knock flow (typed errors, rate cap, mute gate,
 * accept/reject), the E2EE dm round-trip over the swarm (real crypto through
 * the shared v2 derivation), the room/signal DmTransport parity, TOFU
 * pinning (identity fps only) and the settings integration (persistence,
 * panic, five-key invariant).
 */

let fake: ReturnType<typeof installFakeTrystero>
let SIGNAL_ID: string

beforeEach(async () => {
  localStorage.clear()
  clearDmKeyCache()
  SIGNAL_ID = await deriveSignalRoomId()
  fake = installFakeTrystero()
})

afterEach(() => {
  resetSignalChannelForTests()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  useAppStore.setState({ ...INITIAL_APP_STATE })
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * The canonical (compact) form of a raw fingerprint: the signal channel's
 * key space is canonical everywhere (whoami/knock fps are canonicalized by
 * the payload validators; the keys-derived fps are canonicalized by the
 * manager), while `makeFakeRemotePeer` carries the spaced display form.
 */
function canon(fp: string): string {
  return canonicalFingerprint(fp)
}

/** Lets the async fingerprint/decrypt tails (and their crypto) settle. */
function flushCrypto(): Promise<void> {
  return sleep(120)
}

/** Polls `cond` with real sleeps (Web Crypto completions must land). */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (cond()) return
    await sleep(10)
  }
  throw new Error(`timeout: ${what}`)
}

/** The fake room instance of the signal swarm (the last one joined). */
function signalRoom(): FakeTrysteroRoom {
  for (let i = fake.configs.length - 1; i >= 0; i -= 1) {
    if (fake.configs[i]?.roomId === SIGNAL_ID) return fake.rooms[i] as FakeTrysteroRoom
  }
  throw new Error('signal swarm never joined')
}

/** The canonical fingerprint of the manager's (test's) own session identity. */
function ownFingerprint(): string {
  const identity = manager.getSessionIdentity()
  if (identity === null) throw new Error('no session identity')
  return canonicalFingerprint(identity.identity.fingerprint)
}

/**
 * Enables the setting (the subscription does the join) and returns the fake
 * signal room once the swarm is installed.
 */
async function enableSwarm(): Promise<FakeTrysteroRoom> {
  setGlobalDmEnabled(true)
  await until(() => isSignalChannelJoined(), 'signal swarm never joined')
  await flushCrypto()
  return signalRoom()
}

/**
 * Introduces a v2-capable remote peer into the signal swarm exactly like a
 * real build: peer join (the manager answers with its directed whoami/
 * keys/ephkeys burst) + the peer's own whoami/keys/ephkeys announces.
 */
async function signalPeerJoins(
  room: FakeTrysteroRoom,
  peer: FakeRemotePeer,
  nick = 'zorro-b',
): Promise<void> {
  room.peerJoin(peer.id)
  room.receive('whoami', { nick, fp: peer.fingerprint }, peer.id)
  room.receive('keys', peer.rawPublicKey, peer.id)
  room.receive('ephkeys', peer.ephRawKey, peer.id)
  await flushCrypto()
}

/** The manager's announced ephemeral material as the tests' B side sees it. */
async function ownEphemeral(room: FakeTrysteroRoom): Promise<{
  rawKey: Uint8Array
  fingerprint: string
}> {
  const sends = room.action('ephkeys').sends
  expect(sends.length).toBeGreaterThan(0)
  const rawKey = sends[0]?.data as Uint8Array
  return { rawKey, fingerprint: await computeFingerprint(rawKey) }
}

/** Derives the shared v3 key from B's side against the manager's announced
 * material (identity `keys` + ephemeral `ephkeys`, both read off the room). */
async function keyFromBSide(peer: FakeRemotePeer, room: FakeTrysteroRoom): Promise<CryptoKey> {
  const myIdRaw = room.action('keys').sends[0]?.data as Uint8Array
  const myEphRaw = room.action('ephkeys').sends[0]?.data as Uint8Array
  return deriveDmKeyV3(
    peer.keypair.privateKey,
    peer.ephKeypair.privateKey,
    myIdRaw,
    myEphRaw,
    peer.fingerprint,
    ownFingerprint(),
    peer.ephFingerprint,
    await computeFingerprint(myEphRaw),
  )
}

/** Seals a dm envelope from B's side with the shared v2 key, binding the
 * envelope header as AES-GCM additional data (issue #152). The optional
 * reply fields ride the header BESIDE the seal (issue #388, task 4 — the
 * AAD deliberately excludes the quote decoration). */
async function sealFromB(
  key: CryptoKey,
  text: string,
  reply?: { replyTo: string; replyExcerpt: string; replyAuthor: string },
): Promise<Envelope> {
  const envelope = createEnvelope({
    from: 'peer-b',
    nick: 'zorro-b',
    kind: 'dm',
    // Issue #142 — 0.27 peerIds are per swarm: address the signal swarm's own
    // (fake-constant) transport peerId. `manager.getSelfPeerId()` only covers
    // ROOM connections, and none is joined here.
    to: FAKE_SELF_PEER_ID,
    enc: true,
    iv: '',
    body: '',
    v: DM_PROTOCOL_VERSION,
    ...(reply !== undefined ? reply : {}),
  })
  const sealed = await encryptDm(key, text, dmHeaderAad(envelope))
  envelope.iv = sealed.iv
  envelope.body = sealed.payload
  return envelope
}

// ---------------------------------------------------------------------------
// Toggle lifecycle (the issue's acceptance criterion)
// ---------------------------------------------------------------------------

describe('toggle lifecycle (spec §12.5)', () => {
  it('default off: no joinRoom call ever happens for the signal room id', async () => {
    expect(useSettingsStore.getState().settings.globalDm).toBe(false)
    expect(isSignalChannelJoined()).toBe(false)
    await flushCrypto()
    expect(fake.configs.find((entry) => entry.roomId === SIGNAL_ID)).toBeUndefined()
    // Nothing to knock through: the typed error, not a silent send.
    expect(() => knockPeer('A31F09BC77D24E5A51C0FFEE12345678')).toThrow(KnockError)
    try {
      knockPeer('A31F09BC77D24E5A51C0FFEE12345678')
    } catch (error) {
      expect((error as KnockError).reason).toBe('signal-off')
    }
  })

  it('on: joins the signal swarm and announces whoami + keys + ephkeys on peer join', async () => {
    const room = await enableSwarm()
    // The join went through the SAME injectable factory, for the derived
    // signal room id (assert the connection attempt the issue pins).
    expect(fake.configs.some((entry) => entry.roomId === SIGNAL_ID)).toBe(true)

    const peer = await makeFakeRemotePeer('peer-b')
    room.peerJoin(peer.id)
    await flushCrypto()

    const whoami = room.action('whoami').sends
    expect(whoami.length).toBeGreaterThan(0)
    expect(whoami[0]?.options).toEqual({ target: peer.id })
    expect(canon((whoami[0]?.data as { nick: string; fp: string }).fp)).toBe(ownFingerprint())

    const keys = room.action('keys').sends
    expect(keys[0]?.options).toEqual({ target: peer.id })
    expect((keys[0]?.data as Uint8Array).byteLength).toBe(manager.RAW_PUBLIC_KEY_LENGTH)

    const ephkeys = room.action('ephkeys').sends
    expect(ephkeys[0]?.options).toEqual({ target: peer.id })
    expect((ephkeys[0]?.data as Uint8Array).byteLength).toBe(manager.RAW_PUBLIC_KEY_LENGTH)
  })

  it('off again: leaves the swarm, tears every map down and disconnects signal channels', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    // An inbound knock accepted → channel open.
    room.receive(
      'knock',
      { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } },
      peer.id,
    )
    acceptKnock(peer.fingerprint)
    const key = canon(peer.fingerprint)
    expect(useAppStore.getState().dms[key]?.available).toBe(true)

    setGlobalDmEnabled(false)
    await until(() => !isSignalChannelJoined(), 'swarm never left')

    // The swarm left (fake room.leave called) and no signal state remains.
    expect(room.leave).toHaveBeenCalled()
    expect(signalDmTransport(key)).toBeNull()
    expect(() => knockPeer(key)).toThrow(KnockError)
    expect(getSignalPresence()).toEqual([])
    expect(getPendingKnocks()).toEqual([])
    // The affected channel passes to «The peer has disconnected» (RF-04):
    // unavailable, history in memory, still listed.
    const channel = useAppStore.getState().dms[key]
    expect(channel?.available).toBe(false)
    expect(channel?.global).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Presence LRU
// ---------------------------------------------------------------------------

describe('presence LRU (MAX_SIGNAL_PRESENCE, keyed by the keys-derived fp — issue #150)', () => {
  it('whoami updates the list once the keys-derived fp exists; re-announces refresh the nick', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    expect(getSignalPresence()).toEqual([{ fp: canon(peer.fingerprint), nick: 'zorro-b' }])
    // A nickname change re-announces and updates the same entry.
    room.receive('whoami', { nick: 'zorro-nuevo', fp: peer.fingerprint }, peer.id)
    expect(getSignalPresence()).toEqual([{ fp: canon(peer.fingerprint), nick: 'zorro-nuevo' }])
  })

  it('a whoami arriving BEFORE the keys announce is buffered and flushed by it (presence keyed by the derived fp)', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    // The honest join burst order: whoami first, keys after — but the hash
    // has not settled yet, so the nick must wait in the bounded buffer.
    room.receive('whoami', { nick: 'zorro-b', fp: peer.fingerprint }, peer.id)
    expect(getSignalPresence()).toEqual([])
    room.receive('keys', peer.rawPublicKey, peer.id)
    await flushCrypto()
    expect(getSignalPresence()).toEqual([{ fp: canon(peer.fingerprint), nick: 'zorro-b' }])
    // The DECLARED fp never lands: a spoofed whoami naming another fp
    // creates nothing under it.
    room.receive('whoami', { nick: 'imitador', fp: 'A31F09BC77D24E5A51C0FFEE12345678' }, peer.id)
    expect(getSignalPresence()).toEqual([{ fp: canon(peer.fingerprint), nick: 'imitador' }])
  })

  it('the 101st entry evicts the least-recently-seen one', async () => {
    const room = await enableSwarm()
    // Issue #150 — presence rows are keyed by the KEYS-DERIVED fp, so
    // filling the LRU honestly needs 101 peers each announcing a real key
    // (a declared fp alone creates nothing).
    const peers: Array<{ id: string; nick: string; rawPublicKey: Uint8Array; fingerprint: string }> =
      []
    for (let i = 0; i < MAX_SIGNAL_PRESENCE + 1; i += 1) {
      const keypair = await generateSessionKeypair()
      const rawPublicKey = await exportRawPublicKey(keypair.publicKey)
      peers.push({
        id: `peer-${i}`,
        nick: `peer-${i}`,
        rawPublicKey,
        fingerprint: await computeFingerprint(rawPublicKey),
      })
    }
    for (const peer of peers) {
      room.receive('whoami', { nick: peer.nick, fp: peer.fingerprint }, peer.id)
      room.receive('keys', peer.rawPublicKey, peer.id)
    }
    await flushCrypto()
    const presence = getSignalPresence()
    expect(presence).toHaveLength(MAX_SIGNAL_PRESENCE)
    // The oldest (index 0) is gone; the newest survived.
    expect(presence.find((entry) => entry.fp === canon(peers[0].fingerprint))).toBeUndefined()
    expect(
      presence.find((entry) => entry.fp === canon(peers[MAX_SIGNAL_PRESENCE].fingerprint)),
    ).toBeDefined()
  }, 30_000)

  it('a peer leave evicts its presence entry', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    expect(getSignalPresence()).toHaveLength(1)
    room.peerLeave(peer.id)
    expect(getSignalPresence()).toEqual([])
  })

  it('malformed whoami payloads never create entries (parseWhoami gate)', async () => {
    const room = await enableSwarm()
    room.receive('whoami', { nick: '', fp: 'A31F09BC77D24E5A51C0FFEE12345678' }, 'peer-x')
    room.receive('whoami', { nick: 'x', fp: 'nope' }, 'peer-y')
    room.receive('whoami', 'whoami', 'peer-z')
    expect(getSignalPresence()).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Issue #298 (spec §7.1/§12.1) — the capability announce over the signal
// swarm: the whoami burst carries `caps`, the per-peer compat recompute
// (`derivePeerCompat`) feeds the fp-keyed channels exactly like the room
// swarm's, under the same drop-whole discipline.
// ---------------------------------------------------------------------------

describe('capability announce and per-peer compat (issue #298, signal swarm)', () => {
  /** Opens the fp-keyed channel with `peer` through the honest consent flow
   * (keys landed → knock routes → accept opens) and returns its key. */
  function openChannelWith(room: FakeTrysteroRoom, peer: FakeRemotePeer): string {
    room.receive(
      'knock',
      { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } },
      peer.id,
    )
    acceptKnock(peer.fingerprint)
    return canon(peer.fingerprint)
  }

  /** The full join burst of a #298-capable peer: whoami (caps as given),
   * keys, ephkeys. */
  async function peerJoinsWithCaps(
    room: FakeTrysteroRoom,
    peer: FakeRemotePeer,
    caps: Record<string, unknown> | undefined,
    options: { announceEphemeral?: boolean } = {},
  ): Promise<void> {
    room.peerJoin(peer.id)
    room.receive(
      'whoami',
      { nick: 'zorro-b', fp: peer.fingerprint, ...(caps === undefined ? {} : { caps }) },
      peer.id,
    )
    room.receive('keys', peer.rawPublicKey, peer.id)
    if (options.announceEphemeral !== false) {
      room.receive('ephkeys', peer.ephRawKey, peer.id)
    }
    await flushCrypto()
  }

  it('the manager announces its own caps in the whoami join burst', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    room.peerJoin(peer.id)
    await flushCrypto()
    const sends = room.action('whoami').sends
    expect(sends.length).toBeGreaterThan(0)
    for (const send of sends) {
      expect(send.data).toMatchObject({ caps: { pv: 1, dmPv: DM_PROTOCOL_VERSION } })
    }
    expect(sends[0]?.options).toEqual({ target: peer.id })
  })

  it('a peer announcing caps {pv:1, dmPv:3} opens its channel formatIncompatible', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await peerJoinsWithCaps(room, peer, { pv: 1, dmPv: 3 })
    const key = openChannelWith(room, peer)
    const channel = useAppStore.getState().dms[key]
    expect(channel?.available).toBe(true)
    expect(channel?.compat).toBe('formatIncompatible')
  })

  it('a peer announcing caps {pv:1, dmPv:4} is compatible; a pv mismatch alone never blocks', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await peerJoinsWithCaps(room, peer, { pv: 2, dmPv: DM_PROTOCOL_VERSION })
    const key = openChannelWith(room, peer)
    expect(useAppStore.getState().dms[key]?.compat).toBe('compatible')
  })

  it('a caps-less peer with ephkeys stays compatible; without ephkeys opens legacy', async () => {
    const room = await enableSwarm()
    // The pre-#298 shape: {nick, fp} only, ephemeral announced — today's
    // world, compatible.
    const peer = await makeFakeRemotePeer('peer-b')
    await peerJoinsWithCaps(room, peer, undefined)
    const key = openChannelWith(room, peer)
    expect(useAppStore.getState().dms[key]?.compat).toBe('compatible')

    // No ephkeys either: no capability signal at all — the legacy state the
    // binary flag used to express, now via the channel-open recompute.
    const ghost = await makeFakeRemotePeer('peer-ghost')
    await peerJoinsWithCaps(room, ghost, undefined, { announceEphemeral: false })
    const ghostKey = openChannelWith(room, ghost)
    expect(useAppStore.getState().dms[ghostKey]?.compat).toBe('legacy')
  })

  it('a whoami with malformed caps loses its WHOLE payload: no presence row, no state', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    room.peerJoin(peer.id)
    // Exactly-two-keys violation (spec §7.3 drop-whole): an extra key.
    room.receive(
      'whoami',
      { nick: 'zorro-b', fp: peer.fingerprint, caps: { pv: 1, dmPv: 3, extra: 1 } },
      peer.id,
    )
    room.receive('keys', peer.rawPublicKey, peer.id)
    room.receive('ephkeys', peer.ephRawKey, peer.id)
    await flushCrypto()
    // The nick never reached presence and the foreign dmPv was never
    // tracked: the channel derives from the reactive signals only.
    expect(getSignalPresence()).toEqual([])
    const key = openChannelWith(room, peer)
    expect(useAppStore.getState().dms[key]?.compat).toBe('compatible')
  })

  it('the compat state clears when the peer leaves', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await peerJoinsWithCaps(room, peer, { pv: 1, dmPv: 3 })
    const key = openChannelWith(room, peer)
    expect(useAppStore.getState().dms[key]?.compat).toBe('formatIncompatible')

    room.peerLeave(peer.id)
    await flushCrypto()
    const channel = useAppStore.getState().dms[key]
    expect(channel?.available).toBe(false)
    // The derived state clears with the peer's signals gone — a rejoin
    // re-derives from the fresh join burst.
    expect(channel?.compat).toBe('compatible')
  })
})

// ---------------------------------------------------------------------------
// Knocking out
// ---------------------------------------------------------------------------

describe('knockPeer (knocking out)', () => {
  it('sends a directed knock to a present fingerprint', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)

    knockPeer(peer.fingerprint, 'hola')

    const knock = room.action('knock').sends[0]
    expect(knock?.options).toEqual({ target: peer.id })
    expect(knock?.data).toEqual({
      type: 'knock',
      from: { fp: ownFingerprint(), nick: manager.getSessionIdentity()?.identity.nickname },
      note: 'hola',
    })
  })

  it('throws the typed error for a fingerprint that is not present', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    expect(() => knockPeer('A31F09BC77D24E5A51C0FFEE12345678')).toThrowError(KnockError)
    try {
      knockPeer('A31F09BC77D24E5A51C0FFEE12345678')
    } catch (error) {
      expect((error as KnockError).reason).toBe('peer-not-present')
    }
    expect(room.action('knock').sends).toHaveLength(0)
  })

  it('opens the channel when the accept ack comes back, keyed by the target fp', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)

    knockPeer(peer.fingerprint)
    // No channel before consent.
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]).toBeUndefined()

    room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)
    await flushCrypto()

    const channel = useAppStore.getState().dms[canon(peer.fingerprint)]
    expect(channel?.global).toBe(true)
    expect(channel?.available).toBe(true)
    expect(channel?.peerFingerprint).toBe(canon(peer.fingerprint))
    // The TOFU pin (identity fp only) was written on channel creation.
    expect(loadTofuPins()[canon(peer.fingerprint)]?.fingerprint).toBe(canon(peer.fingerprint))
  })

  it('a rejection ack opens nothing and forgets the knock', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)

    knockPeer(peer.fingerprint)
    room.receive('knock-ack', { accept: false, fp: ownFingerprint() }, peer.id)
    await flushCrypto()

    expect(useAppStore.getState().dms[canon(peer.fingerprint)]).toBeUndefined()
    expect(loadTofuPins()[canon(peer.fingerprint)]).toBeUndefined()
  })

  it('an ack matching no pending knock (or a foreign fp) is discarded', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)

    // No knock was sent: even a well-formed ack for us opens nothing.
    room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)
    // An ack carrying ANOTHER fingerprint is not ours to match.
    knockPeer(peer.fingerprint)
    room.receive('knock-ack', { accept: true, fp: 'A31F09BC77D24E5A51C0FFEE12345678' }, peer.id)
    await flushCrypto()

    expect(useAppStore.getState().dms[canon(peer.fingerprint)]).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Knocking in: mute gate, rate cap, consent
// ---------------------------------------------------------------------------

describe('inbound knocks (mute gate, rate cap, consent)', () => {
  it('rate-caps at KNOCK_RATE_CAP per peer per minute, silently', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    const knocks: SignalKnock[] = []
    onKnock((knock) => knocks.push(knock))

    for (let i = 0; i < 6; i += 1) {
      room.receive(
        'knock',
        { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' }, note: `n${i}` },
        peer.id,
      )
    }

    // Five surface on the seam; the 6th is discarded without effect (the
    // pending entry keeps the LATEST accepted knock). Issue #150 — the card
    // is keyed by the sender's keys-derived fp, known here (the burst ran).
    expect(knocks).toHaveLength(5)
    expect(knocks[4]?.note).toBe('n4')
    expect(getPendingKnocks()).toEqual([
      { fp: canon(peer.fingerprint), identityFp: canon(peer.fingerprint), nick: 'zorro-b', note: 'n4' },
    ])
  })

  it('a muted peer’s knock is dropped before any effect (mute gate first)', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    expect(useSettingsStore.getState().muteFingerprint(peer.fingerprint, 'molesto')).toBe(true)
    const knocks: SignalKnock[] = []
    onKnock((knock) => knocks.push(knock))

    room.receive(
      'knock',
      { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } },
      peer.id,
    )

    expect(knocks).toEqual([])
    expect(getPendingKnocks()).toEqual([])
  })

  it('a knock declaring a MUTED third-party fp still surfaces (declared fps gate nothing, issue #150)', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    // The third party is muted locally, but the knock's DECLARED fp is not
    // the sender's identity: only the sender's keys-derived fp gates, and it
    // is not muted. (The old declared-fp gate only ever silenced the
    // spoofer's own knock — removed with the declared identity itself.)
    const thirdParty = 'B31F09BC77D24E5A51C0FFEE12345678'
    expect(useSettingsStore.getState().muteFingerprint(thirdParty, 'molesto')).toBe(true)
    const knocks: SignalKnock[] = []
    onKnock((knock) => knocks.push(knock))

    room.receive(
      'knock',
      { type: 'knock', from: { fp: thirdParty, nick: 'luna' } },
      peer.id,
    )

    expect(knocks).toHaveLength(1)
    expect(knocks[0]?.fp).toBe(canon(peer.fingerprint))
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([thirdParty])
  })

  it('accept: directed knock-ack(true) + signal-backed channel opened', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    room.receive(
      'knock',
      { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } },
      peer.id,
    )

    acceptKnock(peer.fingerprint)

    const ack = room.action('knock-ack').sends[0]
    expect(ack?.options).toEqual({ target: peer.id })
    expect(ack?.data).toEqual({ accept: true, fp: canon(peer.fingerprint) })
    const channel = useAppStore.getState().dms[canon(peer.fingerprint)]
    expect(channel?.global).toBe(true)
    expect(channel?.available).toBe(true)
    expect(channel?.peerNick).toBe('zorro-b')
    expect(getPendingKnocks()).toEqual([])
  })

  it('reject: directed knock-ack(false), no channel, not remembered', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    room.receive(
      'knock',
      { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } },
      peer.id,
    )

    rejectKnock(peer.fingerprint)

    const ack = room.action('knock-ack').sends[0]
    expect(ack?.data).toEqual({ accept: false, fp: canon(peer.fingerprint) })
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]).toBeUndefined()
    expect(getPendingKnocks()).toEqual([])
    expect(loadTofuPins()[canon(peer.fingerprint)]).toBeUndefined()
  })

  it('accept/reject are no-ops for an unknown fingerprint', async () => {
    await enableSwarm()
    acceptKnock('A31F09BC77D24E5A51C0FFEE12345678')
    rejectKnock('A31F09BC77D24E5A51C0FFEE12345678')
    expect(useAppStore.getState().dms).toEqual({})
  })

  it('a knock whose keys-derived fp is OUR OWN is ignored (self-knock gate on the derived fp)', async () => {
    const room = await enableSwarm()
    const identity = manager.getSessionIdentity()
    if (identity === null) throw new Error('no session identity')
    const knocks: SignalKnock[] = []
    onKnock((knock) => knocks.push(knock))
    // The sender announces OUR identity public key — its keys-derived fp IS
    // ours. (The declared from.fp is irrelevant; a spoofed own fp without
    // the matching key already drops at the route-nothing gate.)
    room.receive('keys', identity.rawPublicKey, 'peer-x')
    await flushCrypto()
    room.receive(
      'knock',
      { type: 'knock', from: { fp: ownFingerprint(), nick: 'imitador' } },
      'peer-x',
    )
    expect(knocks).toEqual([])
    expect(getPendingKnocks()).toEqual([])
  })

  it('a peer leave drops its pending inbound knock and the channel disconnects', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    room.receive(
      'knock',
      { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } },
      peer.id,
    )
    acceptKnock(peer.fingerprint)
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.available).toBe(true)

    room.peerLeave(peer.id)
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.available).toBe(false)
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.messages).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Issue #149 — the consent card's mute key is the knocker's keys-derived
// fingerprint (`SignalKnock.identityFp`): a knock declaring a third party's
// fingerprint can never cause that third party to be muted. Issue #150
// reconciled the seam by construction: the card is keyed BY that
// keys-derived fp and only exists once the keys landed, so `identityFp` is
// always non-null and equals `fp` — the #149 guarantee (a declared
// third-party fp never mutes the third party) now holds with no declared
// value surviving reception at all.
// ---------------------------------------------------------------------------

describe('knock-card mute key (issue #149, seam reconciled by #150)', () => {
  it('a knock declaring a third-party fp surfaces under the sender’s keys-derived fp — the mute key', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    // M announces honest keys first (its real fp lands in peerKeyFps)…
    await signalPeerJoins(room, peer)
    const knocks: SignalKnock[] = []
    onKnock((knock) => knocks.push(knock))

    // …but DECLARES a third party's fingerprint in the knock.
    const thirdParty = 'B31F09BC77D24E5A51C0FFEE12345678'
    room.receive('knock', { type: 'knock', from: { fp: thirdParty, nick: 'alguien mas' } }, peer.id)

    expect(knocks).toHaveLength(1)
    // Issue #150 — the card is keyed by the SENDER's keys-derived fp (the
    // declared third-party value never survives reception)…
    expect(knocks[0]?.fp).toBe(canon(peer.fingerprint))
    // …and the MUTE key is that same fingerprint, always known when a card
    // exists (issue #149's seam, reconciled by construction).
    expect(knocks[0]?.identityFp).toBe(canon(peer.fingerprint))
    expect(knocks[0]?.identityFp).toBe(knocks[0]?.fp)
    expect(getPendingKnocks()).toEqual([
      { fp: canon(peer.fingerprint), identityFp: canon(peer.fingerprint), nick: 'alguien mas' },
    ])

    // What the card's [Mute] does: mutes the keys-derived fp and NEVER the
    // declared one — the third party stays out of the persistent list.
    const muteKey = knocks[0]?.identityFp as string
    expect(useSettingsStore.getState().muteFingerprint(muteKey, 'alguien mas')).toBe(true)
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([
      canon(peer.fingerprint),
    ])
  })

  it('a knock from an unidentified sender never becomes a card (mute has nothing to key on)', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    // The transport peer sends ONLY the knock — no whoami, no keys. Issue
    // #150's route-nothing rule: without the keys-derived fp there is no
    // trustworthy sender to key a card on, so the knock drops silently and
    // NO mute can be triggered from it (the declared fp mutes nothing).
    const knocks: SignalKnock[] = []
    onKnock((knock) => knocks.push(knock))
    room.receive('knock', { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } }, peer.id)

    expect(knocks).toEqual([])
    expect(getPendingKnocks()).toEqual([])
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([])

    // The honest join burst makes the window tiny: once the keys announce
    // lands, a re-knock surfaces a card whose mute key is the derived fp.
    room.receive('keys', peer.rawPublicKey, peer.id)
    room.receive('ephkeys', peer.ephRawKey, peer.id)
    await flushCrypto()
    room.receive('knock', { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } }, peer.id)
    expect(knocks).toHaveLength(1)
    expect(knocks[0]?.identityFp).toBe(canon(peer.fingerprint))
  })
})

// ---------------------------------------------------------------------------
// Issue #150 — the keys-derived fingerprint is the ONLY identity on the
// swarm. Regression scenarios from the issue: channel takeover via a
// spoofed whoami, knock stealing via a spoofed declaration, the
// declare-before-contact variant, the TOFU key===fp invariant, the whoami
// flood, and the route-nothing-before-keys rule.
// ---------------------------------------------------------------------------

describe('issue #150 — the swarm identity is the keys-derived fingerprint', () => {
  /** Seals a dm envelope from `sender`'s side with the shared v3 key, the
   * header bound as additional data (issue #152). */
  async function sealFrom(
    key: CryptoKey,
    sender: FakeRemotePeer,
    text: string,
  ): Promise<Envelope> {
    const envelope = createEnvelope({
      from: sender.id,
      nick: 'mallory',
      kind: 'dm',
      to: FAKE_SELF_PEER_ID,
      enc: true,
      iv: '',
      body: '',
      v: DM_PROTOCOL_VERSION,
    })
    const sealed = await encryptDm(key, text, dmHeaderAad(envelope))
    envelope.iv = sealed.iv
    envelope.body = sealed.payload
    return envelope
  }

  it('channel takeover: a spoofed whoami + sealed DM from an honest-keyed attacker lands in its OWN channel, never the contact’s', async () => {
    const room = await enableSwarm()
    const contact = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, contact)
    knockPeer(contact.fingerprint)
    room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, contact.id)
    await flushCrypto()
    const fpContact = canon(contact.fingerprint)
    expect(useAppStore.getState().dms[fpContact]?.available).toBe(true)

    // The contact leaves; the attacker M joins with HONEST keys (→ fpM)…
    room.peerLeave(contact.id)
    const mallory = await makeFakeRemotePeer('peer-m')
    const fpMallory = canon(mallory.fingerprint)
    room.peerJoin(mallory.id)
    // …and DECLARES the contact's fingerprint and nick in its whoami.
    room.receive('whoami', { nick: 'zorro-b', fp: contact.fingerprint }, mallory.id)
    room.receive('keys', mallory.rawPublicKey, mallory.id)
    room.receive('ephkeys', mallory.ephRawKey, mallory.id)
    await flushCrypto()

    // M seals a DM with the key ITS OWN keys derive (issue #138: it can).
    const malloryKey = await keyFromBSide(mallory, room)
    room.receive('dm', await sealFrom(malloryKey, mallory, 'hola soy C'), mallory.id)
    await flushCrypto()

    // The message landed in dms[fpM] — M's OWN contact — and NEVER in the
    // victim's dms[fpC], which stays unavailable and unappended.
    const takeover = useAppStore
      .getState()
      .dms[fpMallory]?.messages.find((message) => message.text === 'hola soy C')
    expect(takeover?.authorId).toBe(fpMallory)
    expect(useAppStore.getState().dms[fpContact]?.messages).toEqual([])
    expect(useAppStore.getState().dms[fpContact]?.available).toBe(false)
    // No pin under fpC carrying fpM: every pin under fp key K carries K.
    const pins = loadTofuPins()
    expect(pins[fpContact]?.fingerprint).toBe(fpContact)
    expect(pins[fpMallory]?.fingerprint).toBe(fpMallory)

    // M knocks DECLARING the contact's fp: no card keyed fpC — the card
    // (if any) is keyed by M's own keys-derived fp.
    room.receive(
      'knock',
      { type: 'knock', from: { fp: fpContact, nick: 'zorro-b' } },
      mallory.id,
    )
    expect(getPendingKnocks()).toEqual([
      { fp: fpMallory, identityFp: fpMallory, nick: 'zorro-b' },
    ])
    // Accepting the SPOOFED fp is a no-op: the contact's channel state and
    // history are untouched (still RF-04 disconnected).
    acceptKnock(fpContact)
    expect(getPendingKnocks()).toHaveLength(1)
    expect(useAppStore.getState().dms[fpContact]?.available).toBe(false)
  })

  it('victim initiates: a spoofed whoami cannot steal knockPeer targeting; alone, the target is simply absent', async () => {
    const room = await enableSwarm()
    const contact = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, contact)
    const mallory = await makeFakeRemotePeer('peer-m')
    await signalPeerJoins(room, mallory, 'mallory')

    // M declares the contact's fingerprint AFTER the contact is present.
    room.receive('whoami', { nick: 'zorro-b', fp: contact.fingerprint }, mallory.id)

    // knockPeer(fpC) still targets the contact's transport peerId — the
    // presence row under fpC is keyed by the DERIVED fp, which only the
    // contact's announced key produces. M gets nothing.
    knockPeer(contact.fingerprint)
    const knocks = room.action('knock').sends
    expect(knocks).toHaveLength(1)
    expect(knocks[0]?.options).toEqual({ target: contact.id })

    // With the contact gone, the fingerprint is simply not present: the
    // typed error, and no knock toward the still-connected M.
    room.peerLeave(contact.id)
    expect(() => knockPeer(contact.fingerprint)).toThrowError(KnockError)
    try {
      knockPeer(contact.fingerprint)
    } catch (error) {
      expect((error as KnockError).reason).toBe('peer-not-present')
    }
    expect(room.action('knock').sends).toHaveLength(1)
  })

  it('attacker declares first: no channel, no pin under the declared fp; the honest contact opens it cleanly later', async () => {
    const room = await enableSwarm()
    const contact = await makeFakeRemotePeer('peer-b')
    const fpContact = canon(contact.fingerprint)
    const mallory = await makeFakeRemotePeer('peer-m')

    // M joins FIRST and declares the contact's (future) fingerprint.
    room.peerJoin(mallory.id)
    room.receive('whoami', { nick: 'mallory', fp: contact.fingerprint }, mallory.id)
    room.receive('keys', mallory.rawPublicKey, mallory.id)
    room.receive('ephkeys', mallory.ephRawKey, mallory.id)
    await flushCrypto()

    // M sends a DM: the channel is created under ITS OWN derived fp, never
    // under the declared fpC, and the pin is never fpC → fpM.
    const malloryKey = await keyFromBSide(mallory, room)
    room.receive('dm', await sealFrom(malloryKey, mallory, 'soy C de verdad'), mallory.id)
    await flushCrypto()
    expect(useAppStore.getState().dms[fpContact]).toBeUndefined()
    expect(loadTofuPins()[fpContact]).toBeUndefined()

    // The honest contact arrives; its knock surfaces keyed by its own fp
    // and the accept opens the channel with the CONTACT's fingerprint, no
    // keyChanged flag (the pin matches the live key by construction).
    await signalPeerJoins(room, contact)
    room.receive(
      'knock',
      { type: 'knock', from: { fp: fpContact, nick: 'zorro-b' } },
      contact.id,
    )
    acceptKnock(fpContact)
    const channel = useAppStore.getState().dms[fpContact]
    expect(channel?.global).toBe(true)
    expect(channel?.available).toBe(true)
    expect(channel?.peerFingerprint).toBe(fpContact)
    expect(channel?.keyChanged).toBe(false)
    expect(loadTofuPins()[fpContact]?.fingerprint).toBe(fpContact)
  })

  it('TOFU invariant: every pin under a fingerprint key carries exactly that fingerprint', async () => {
    const room = await enableSwarm()
    // The two pin paths: the knock-ACCEPT opening a channel, and a cold
    // DM RECEIVE creating one.
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    knockPeer(peer.fingerprint)
    room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)

    const cold = await makeFakeRemotePeer('peer-cold')
    room.peerJoin(cold.id)
    room.receive('whoami', { nick: 'frio', fp: cold.fingerprint }, cold.id)
    room.receive('keys', cold.rawPublicKey, cold.id)
    room.receive('ephkeys', cold.ephRawKey, cold.id)
    await flushCrypto()
    const coldKey = await keyFromBSide(cold, room)
    room.receive('dm', await sealFrom(coldKey, cold, 'primer contacto'), cold.id)
    await flushCrypto()

    const pins = loadTofuPins()
    expect(Object.keys(pins)).toEqual([
      canon(peer.fingerprint),
      canon(cold.fingerprint),
    ])
    // THE acceptance invariant (issue #150): an entry under fingerprint key
    // K is only ever written with fingerprint K — never an attacker's key.
    for (const [key, value] of Object.entries(pins)) {
      expect(value.fingerprint).toBe(key)
    }
  })

  it('whoami flood: one peer cannot evict unrelated presence entries (rate cap)', async () => {
    const room = await enableSwarm()
    const peerA = await makeFakeRemotePeer('peer-b')
    const peerC = await makeFakeRemotePeer('peer-c')
    await signalPeerJoins(room, peerA)
    await signalPeerJoins(room, peerC, 'luna-c')
    const flooder = await makeFakeRemotePeer('peer-m')
    await signalPeerJoins(room, flooder, 'mallory')

    // 50 whoamis with distinct valid fingerprints from ONE transport peer —
    // the LRU-flush attack. WHOAMI_RATE_CAP (30/min) drops the excess; and
    // since presence is keyed by the peer's DERIVED fp, even the accepted
    // ones only ever refresh the flooder's own row.
    const fakeFp = (index: number): string =>
      `B31F09BC77D24E5A51C0FFEE${index.toString(16).padStart(8, '0').toUpperCase()}`
    for (let i = 0; i < WHOAMI_RATE_CAP + 20; i += 1) {
      room.receive('whoami', { nick: `ghost-${i}`, fp: fakeFp(i) }, flooder.id)
    }

    const presence = getSignalPresence()
    expect(presence.find((entry) => entry.fp === canon(peerA.fingerprint))?.nick).toBe('zorro-b')
    expect(presence.find((entry) => entry.fp === canon(peerC.fingerprint))?.nick).toBe('luna-c')
    for (let i = 0; i < WHOAMI_RATE_CAP + 20; i += 1) {
      expect(presence.find((entry) => entry.fp === fakeFp(i))).toBeUndefined()
    }
    // The flooder's own row survived (refreshed by its accepted announces —
    // one row keyed by its derived fp, whatever nick the last accepted
    // announce carried).
    expect(
      presence.find((entry) => entry.fp === canon(flooder.fingerprint))?.nick,
    ).toMatch(/^ghost-/)
    // A subsequent honest knock still resolves to the right transport peer.
    knockPeer(peerA.fingerprint)
    expect(room.action('knock').sends[0]?.options).toEqual({ target: peerA.id })
  })

  it('a knock from a peer whose keys have not landed is dropped silently (route-nothing rule)', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    const knocks: SignalKnock[] = []
    onKnock((knock) => knocks.push(knock))

    // Only the knock — no keys announce: no identity to key the card on.
    room.receive('knock', { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } }, peer.id)
    expect(knocks).toEqual([])
    expect(getPendingKnocks()).toEqual([])

    // The keys land (same honest join burst) and the re-knock surfaces.
    room.receive('keys', peer.rawPublicKey, peer.id)
    room.receive('ephkeys', peer.ephRawKey, peer.id)
    await flushCrypto()
    room.receive('knock', { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } }, peer.id)
    expect(knocks).toHaveLength(1)
    expect(knocks[0]).toEqual({
      fp: canon(peer.fingerprint),
      identityFp: canon(peer.fingerprint),
      nick: 'zorro-b',
    })
  })
})

// ---------------------------------------------------------------------------
// DM over the signal swarm (real crypto, both directions)
// ---------------------------------------------------------------------------

describe('DM over the signal swarm (E2EE v2 round trip)', () => {
  interface Connected {
    room: FakeTrysteroRoom
    peer: FakeRemotePeer
    key: CryptoKey
    myEph: { rawKey: Uint8Array; fingerprint: string }
  }

  /** Full happy path: enable → introduce B → knock out → accepted. */
  async function connectPair(): Promise<Connected> {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    knockPeer(peer.fingerprint)
    room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)
    await flushCrypto()
    const myEph = await ownEphemeral(room)
    const key = await keyFromBSide(peer, room)
    return { room, peer, key, myEph }
  }

  it('sendSignalDm seals v3, delivers directed and echoes into the fp-keyed channel', async () => {
    const { room, peer, key } = await connectPair()

    expect(await sendSignalDm(peer.fingerprint, 'hello signal')).toBe(true)

    const own = useAppStore.getState().dms[canon(peer.fingerprint)]?.messages[0]
    expect(own?.text).toBe('hello signal')
    expect(own?.authorId).toBe('self')
    expect(own?.status).toBe('sent')

    // B opens the directed envelope with the SAME shared v2 key (the v4
    // header authentication included — issue #152).
    const sent = room.action('dm').sends[0]
    expect(sent?.options).toEqual({ target: peer.id })
    const envelope = sent?.data as Envelope
    expect(envelope.kind).toBe('dm')
    expect(envelope.v).toBe(DM_PROTOCOL_VERSION)
    expect(envelope.to).toBe(peer.id)
    const opened = await decryptDm(
      key,
      { iv: envelope.iv ?? '', payload: envelope.body },
      dmHeaderAad(envelope),
    )
    expect(opened).toBe('hello signal')
  })

  it('a received dm lands on the channel and answers with the debounced receipt', async () => {
    const { room, peer, key } = await connectPair()

    const reply = await sealFromB(key, 'hola de vuelta')
    room.receive('dm', reply, peer.id)
    await flushCrypto()

    const messages = useAppStore.getState().dms[canon(peer.fingerprint)]?.messages ?? []
    const landed = messages.find((message) => message.text === 'hola de vuelta')
    expect(landed?.authorId).toBe(canon(peer.fingerprint))
    expect(landed?.authorNick).toBe('zorro-b')
    expect(landed?.status).toBe('delivered')
    // The channel focused nobody: an unfocused receive badges unread.
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.unread).toBe(1)

    // §7.1 — the debounced directed receipt goes back to B.
    await sleep(manager.RECEIPT_DEBOUNCE_MS + 100)
    const receipt = room.action('receipt').sends[0]
    expect(receipt?.options).toEqual({ target: peer.id })
    expect((receipt?.data as { ids: string[] }).ids).toContain(reply.id)
  }, 15_000)

  it('sendSignalDm takes the reply opts: the wire envelope and the echo row carry them (issue #388, task 4)', async () => {
    const { room, peer } = await connectPair()

    expect(
      await sendSignalDm(peer.fingerprint, 'con cita', undefined, {
        replyTo: 'id-original',
        replyExcerpt: 'el texto original',
        replyAuthor: 'luna-cauta',
      }),
    ).toBe(true)

    const wire = room.action('dm').sends[0]?.data as Envelope
    expect(wire.replyTo).toBe('id-original')
    expect(wire.replyExcerpt).toBe('el texto original')
    expect(wire.replyAuthor).toBe('luna-cauta')
    const echo = useAppStore.getState().dms[canon(peer.fingerprint)]?.messages[0]
    expect(echo?.replyTo).toBe('id-original')
    expect(echo?.replyExcerpt).toBe('el texto original')
    expect(echo?.replyAuthor).toBe('luna-cauta')
  }, 15_000)

  it('a received dm carrying the reply fields mirrors them onto the channel row (issue #388, task 4)', async () => {
    const { room, peer, key } = await connectPair()

    const reply = await sealFromB(key, 'con cita', {
      replyTo: 'id-original',
      replyExcerpt: 'el texto original',
      replyAuthor: 'luna-cauta',
    })
    room.receive('dm', reply, peer.id)
    await flushCrypto()

    const row = useAppStore
      .getState()
      .dms[canon(peer.fingerprint)]?.messages.find((message) => message.text === 'con cita')
    expect(row?.replyTo).toBe('id-original')
    expect(row?.replyExcerpt).toBe('el texto original')
    expect(row?.replyAuthor).toBe('luna-cauta')
  }, 15_000)

  it('typing flows both ways and expires like the room path', async () => {
    const { room, peer } = await connectPair()

    sendSignalDmTyping(peer.fingerprint, true)
    const typing = room.action('typing').sends[0]
    expect(typing?.options).toEqual({ target: peer.id })
    expect(typing?.data).toEqual({ on: true, dm: true })

    room.receive('typing', { on: true, dm: true }, peer.id)
    expect(
      Object.keys(useAppStore.getState().dms[canon(peer.fingerprint)]?.typing ?? {}),
    ).toHaveLength(1)

    room.receive('typing', { on: false, dm: true }, peer.id)
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.typing).toEqual({})
  })

  it('an incoming receipt flips own messages to delivered (✓✓)', async () => {
    const { room, peer } = await connectPair()
    expect(await sendSignalDm(peer.fingerprint, 'confirm me')).toBe(true)
    const id = useAppStore.getState().dms[canon(peer.fingerprint)]?.messages[0]?.id as string

    room.receive('receipt', { ids: [id] }, peer.id)
    await flushCrypto()

    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.messages[0]?.status).toBe(
      'delivered',
    )
  })

  it('sends are refused for unknown fps or when the channel is gone', async () => {
    await enableSwarm()
    expect(await sendSignalDm('A31F09BC77D24E5A51C0FFEE12345678', 'x')).toBe(false)
  })

  it('a sealed DM claiming another name never renames the channel; the announced whoami nick does (issue #153)', async () => {
    const { room, peer, key } = await connectPair()
    const channelKey = canon(peer.fingerprint)
    // The channel was opened by the accepted knock with the ANNOUNCED whoami
    // nick (presence), not any envelope field.
    expect(useAppStore.getState().dms[channelKey]?.peerNick).toBe('zorro-b')

    // A CORRECTLY sealed DM whose envelope nick claims `alice` (the issue's
    // spoof: the header is authenticated, but the nick is display-only).
    const spoofed = createEnvelope({
      from: peer.id,
      nick: 'alice',
      kind: 'dm',
      to: FAKE_SELF_PEER_ID,
      enc: true,
      iv: '',
      body: '',
      v: DM_PROTOCOL_VERSION,
    })
    const sealed = await encryptDm(key, 'hola', dmHeaderAad(spoofed))
    spoofed.iv = sealed.iv
    spoofed.body = sealed.payload
    room.receive('dm', spoofed, peer.id)
    await flushCrypto()

    expect(useAppStore.getState().dms[channelKey]?.messages).toHaveLength(1)
    expect(useAppStore.getState().dms[channelKey]?.messages[0]?.authorNick).toBe('alice')
    expect(useAppStore.getState().dms[channelKey]?.peerNick).toBe('zorro-b')

    // A rename announced via whoami DOES refresh the label (the announced
    // source is the display authority, also on the signal swarm).
    room.receive('whoami', { nick: 'zorro-b-renamed', fp: peer.fingerprint }, peer.id)
    expect(useAppStore.getState().dms[channelKey]?.peerNick).toBe('zorro-b-renamed')
  }, 15_000)

  it('TOFU pins stay identity-fp-only (never an ephemeral fingerprint)', async () => {
    const { room, peer, myEph } = await connectPair()
    expect(await sendSignalDm(peer.fingerprint, 'pin check')).toBe(true)
    room.receive('dm', await sealFromB(await keyFromBSide(peer, room), 'y'), peer.id)
    await flushCrypto()

    const pins = loadTofuPins()
    expect(Object.keys(pins)).toContain(canon(peer.fingerprint))
    const ephemeralFps = new Set([canon(peer.ephFingerprint), canon(myEph.fingerprint)])
    for (const [key, value] of Object.entries(pins)) {
      // Every pin key and value is a 32-hex identity fingerprint; nothing
      // ephemeral was ever written under `gritos:tofu` (spec §12.1 guard).
      expect(key).toMatch(/^[0-9A-F]{32}$/)
      expect(value.fingerprint).toMatch(/^[0-9A-F]{32}$/)
      expect(ephemeralFps.has(key)).toBe(false)
      expect(ephemeralFps.has(value.fingerprint)).toBe(false)
    }
  })

  it('refreshDmAvailability never clobbers a signal channel (room churn)', async () => {
    const { peer } = await connectPair()
    // Room churn (peer join/leave recomputes dms availability) must leave
    // signal-backed channels alone — they are keyed by fingerprint and
    // owned by the signal manager.
    const connection = await manager.joinRoom('lobby')
    const lobby = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
    lobby.peerJoin('peer-roomly')
    lobby.peerLeave('peer-roomly')
    await flushCrypto()
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.available).toBe(true)
    await manager.leaveRoom(connection.roomId)
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.available).toBe(true)
  })

  it('identity regeneration re-announces the FINAL new material to the swarm', async () => {
    const { room, peer } = await connectPair()
    const keysBefore = room.action('keys').sends.length
    const firstKey = room.action('keys').sends[0]?.data as Uint8Array

    await manager.regenerateSessionIdentity()
    await flushCrypto()

    // The rebroadcast seam fires after the fresh ephemeral keypair exists:
    // whoami + keys + ephkeys directed at every present peer, with NEW bytes.
    const whoamiSends = room.action('whoami').sends
    expect(canon((whoamiSends[whoamiSends.length - 1]?.data as { fp: string }).fp)).toBe(
      ownFingerprint(),
    )
    const keysSends = room.action('keys').sends
    expect(keysSends.length).toBeGreaterThan(keysBefore)
    const lastKey = keysSends[keysSends.length - 1]?.data as Uint8Array
    expect(lastKey).not.toEqual(firstKey)
    expect(lastKey.byteLength).toBe(manager.RAW_PUBLIC_KEY_LENGTH)
    const ephSends = room.action('ephkeys').sends
    expect(ephSends[ephSends.length - 1]?.options).toEqual({ target: peer.id })
    // The channel keeps working (keys re-announced, not invalidated).
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.available).toBe(true)
  })

  // Issue #405 (task 4) — the local-only `Message.sealed` badge: the
  // signal-swarm half. Every signal DM row (received or echoed) was opened
  // from / sealed into the v3 ciphertext, so both stamp the flag at append;
  // the swarm room variants live in roomManagerSealed/Password.
  it('signal DM rows arrive sealed: the sent echo and the received row alike (issue #405, task 4)', async () => {
    const { room, peer, key } = await connectPair()

    expect(await sendSignalDm(peer.fingerprint, 'hello signal')).toBe(true)
    const own = useAppStore.getState().dms[canon(peer.fingerprint)]?.messages[0]
    expect(own?.authorId).toBe('self')
    expect(own?.sealed).toBe(true)
    expect(own?.encrypted).toBe(false)

    room.receive('dm', await sealFromB(key, 'hola de vuelta'), peer.id)
    await flushCrypto()
    const landed = useAppStore
      .getState()
      .dms[canon(peer.fingerprint)]
      ?.messages.find((message) => message.text === 'hola de vuelta')
    expect(landed?.sealed).toBe(true)
    expect(landed?.encrypted).toBe(false)
  }, 15_000)
})

// ---------------------------------------------------------------------------
// Issue #405 (task 2) — the contacts-only DM acceptance gate: the signal
// swarm's seams. The gate lives in the room receive path only, so (1) a
// cold DM over the swarm behaves exactly as today whatever the policy says
// (the swarm is opt-in, the knock consent is its own gate), and (2) a peer
// knock-accepted THIS SESSION counts as a contact for the room-backed gate:
// the accept flow opens the fp-keyed channel the gate reads, so the peer's
// room transport identity passes through the keys-derived fingerprint. The
// room-path unit matrix lives in roomManagerDm.test.ts.
// ---------------------------------------------------------------------------

describe("issue #405 (task 2) — the contacts-only gate leaves the swarm untouched and reads knock consent", () => {
  afterEach(() => {
    // Scoped: the policy is a persisted setting — keep it out of the other
    // describes (this file's afterEach clears storage but not the store).
    useSettingsStore.getState().resetSettings()
  })

  it("policy 'contacts': a cold DM over the signal swarm from a non-contact still lands, exactly as today", async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    // NO knock, NO channel, NO pin: a stranger on the opt-in swarm.

    room.receive('dm', await sealFromB(await keyFromBSide(peer, room), 'frio por el enjambre'), peer.id)
    await flushCrypto()

    // Today's behavior, unchanged by the policy: the receive path opens the
    // fp-keyed channel itself and lands the message as delivered.
    const channel = useAppStore.getState().dms[canon(peer.fingerprint)]
    const landed = channel?.messages.find((message) => message.text === 'frio por el enjambre')
    expect(landed?.authorId).toBe(canon(peer.fingerprint))
    expect(landed?.status).toBe('delivered')
    expect(channel?.available).toBe(true)
    expect(channel?.unread).toBe(1)
  })

  it("policy 'contacts': the knock consent flow opens the channel untouched, and the knock-accepted peer's room-backed DM passes", async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    const swarm = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(swarm, peer)

    // The full consent flow (the consent cards' own machinery): knock out,
    // accept ack back, the fp-keyed channel opens on both sides. Nothing
    // here consults the room gate — the cards work with the policy on.
    knockPeer(peer.fingerprint)
    swarm.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)
    await flushCrypto()
    const acceptChannel = useAppStore.getState().dms[canon(peer.fingerprint)]
    expect(acceptChannel?.global).toBe(true)
    expect(acceptChannel?.available).toBe(true)

    // The same peer now shares a ROOM and cold-sends a room-backed DM keyed
    // by its room transport peerId (no room channel, no verified room pin):
    // it passes because the accept flow's channel makes it a session
    // contact — matched through the keys-derived fingerprint.
    await manager.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
    await fakePeerJoins(room, peer, { nick: 'zorro-b' })
    await flushCrypto()
    const myIdRaw = room.action('keys').sends[0]?.data as Uint8Array
    const myEphRaw = room.action('ephkeys').sends[0]?.data as Uint8Array
    const roomKey = await deriveDmKeyV3(
      peer.keypair.privateKey,
      peer.ephKeypair.privateKey,
      myIdRaw,
      myEphRaw,
      peer.fingerprint,
      ownFingerprint(),
      peer.ephFingerprint,
      await computeFingerprint(myEphRaw),
    )
    const envelope = createEnvelope({
      from: peer.id,
      nick: 'zorro-b',
      kind: 'dm',
      to: manager.getSelfPeerId(),
      enc: true,
      iv: '',
      body: '',
      v: DM_PROTOCOL_VERSION,
    })
    const sealed = await encryptDm(roomKey, 'del enjambre al cuarto', dmHeaderAad(envelope))
    envelope.iv = sealed.iv
    envelope.body = sealed.payload
    room.receive('dm', envelope, peer.id)
    await flushCrypto()

    const landed = useAppStore
      .getState()
      .dms[peer.id]?.messages.find((message) => message.text === 'del enjambre al cuarto')
    expect(landed?.authorId).toBe(peer.id)
    expect(landed?.status).toBe('delivered')
    // The accept channel that carried the contact status is untouched.
    expect(useAppStore.getState().dms[canon(peer.fingerprint)]?.available).toBe(true)
  }, 15_000)
})

// ---------------------------------------------------------------------------
// DmTransport parity: room-backed vs signal-backed, same expectations.
// Issue #320 (task 3): the call flows are part of the parity contract — the
// second test per row drives the six directed call-* actions over BOTH
// transports against the ONE shared engine (same session folds, same caps,
// same mute gate), and the cross-swarm describe below proves the
// one-live-call rule holds ACROSS swarms.
// ---------------------------------------------------------------------------

/**
 * The injected media factory the call-flow tests use (the callEngine.test.ts
 * mold): a structural fake stream per capture — audio always, video only
 * when the ask was 'av'. Disposed by afterEach's resetManagerForTests (the
 * engine reset clears the factory seam).
 */
const producedStreams: FakeMediaStream[] = []
function installCallMediaFactory(): void {
  producedStreams.length = 0
  const factory = async (constraints: { audio: boolean; video: boolean }): Promise<unknown> => {
    const kinds: ('audio' | 'video')[] = []
    if (constraints.audio) kinds.push('audio')
    if (constraints.video) kinds.push('video')
    const stream = makeFakeMediaStream(kinds)
    producedStreams.push(stream)
    return stream
  }
  manager.setCallMediaStreamFactory(factory as unknown as manager.CallMediaStreamFactory)
}

describe('DmTransport parity (room vs signal)', () => {
  interface TransportRow {
    readonly name: string
    readonly kind: 'room' | 'signal'
    readonly setup: () => Promise<{
      transport: DmTransport
      room: FakeTrysteroRoom
      peerId: string
      peer: FakeRemotePeer
      expire: () => Promise<void>
    }>
  }

  const rows: TransportRow[] = [
    {
      name: 'room-backed',
      kind: 'room',
      setup: async () => {
        const connection = await manager.joinRoom('lobby')
        const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
        const peer = await makeFakeRemotePeer('peer-a')
        await fakePeerJoins(room, peer, { nick: 'zorro-a' })
        // Lets the keys-derived fingerprint tail land (the transport reads it).
        await flushCrypto()
        expect(manager.openDmChannel(peer.id)).toBe(true)
        const transport = manager.roomDmTransport(peer.id)
        if (transport === null) throw new Error('no room transport')
        return {
          transport,
          room,
          peerId: peer.id,
          peer,
          expire: async () => {
            await manager.leaveRoom(connection.roomId)
          },
        }
      },
    },
    {
      name: 'signal-backed',
      kind: 'signal',
      setup: async () => {
        const room = await enableSwarm()
        const peer = await makeFakeRemotePeer('peer-b')
        await signalPeerJoins(room, peer)
        knockPeer(peer.fingerprint)
        room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)
        await flushCrypto()
        const transport = signalDmTransport(peer.fingerprint)
        if (transport === null) throw new Error('no signal transport')
        return {
          transport,
          room,
          peerId: peer.id,
          peer,
          expire: async () => {
            setGlobalDmEnabled(false)
            await until(() => !isSignalChannelJoined(), 'swarm never left')
          },
        }
      },
    },
  ]

  for (const row of rows) {
    it(`exposes identical behavior [${row.name}]`, async () => {
      const { transport, room, peerId, peer, expire } = await row.setup()

      expect(transport.kind).toBe(row.kind)
      expect(transport.available()).toBe(true)
      // Keys-derived identity fingerprint — the TOFU anchor, never the
      // self-declared presence value.
      expect(transport.peerIdentityFingerprint()).toBe(canon(peer.fingerprint))
      const eph = transport.peerEphemeralKey()
      expect(eph?.rawKey.byteLength).toBe(manager.RAW_PUBLIC_KEY_LENGTH)
      expect(eph?.fingerprint).toBe(canon(peer.ephFingerprint))

      // §7.1 typing, directed and flagged dm.
      transport.sendTyping(true)
      expect(room.lastSend('typing')).toEqual({
        data: { on: true, dm: true },
        options: { target: peerId },
      })
      // §7.1 receipts, directed.
      transport.sendReceipts(['id-1', 'id-2'])
      expect(room.lastSend('receipt')).toEqual({
        data: { ids: ['id-1', 'id-2'] },
        options: { target: peerId },
      })
      // Sealed dm envelopes ride the transport, directed.
      const envelope = createEnvelope({
        from: 'someone-else',
        nick: 'n',
        kind: 'dm',
        to: peerId,
        enc: true,
        iv: 'aXY=',
        body: 'Ym9keQ==',
        v: DM_PROTOCOL_VERSION,
      })
      transport.sendDmEnvelope(envelope)
      expect(room.lastSend('dm').data).toEqual(envelope)
      expect(room.lastSend('dm').options?.target).toBe(peerId)

      // The shared v3 key resolution works through BOTH backings (issue
      // #138: it needs this session's identity private key in the mix).
      const session = manager.getSessionIdentity()
      if (session === null) throw new Error('no session identity')
      const key = await deriveDmSessionKey(ownFingerprint(), session.keypair.privateKey, transport)
      expect(key).not.toBeNull()

      // After the backing dies (room left / swarm left): unavailable.
      await expire()
      expect(transport.available()).toBe(false)
      expect(transport.peerIdentityFingerprint()).toBe(canon(peer.fingerprint))
    })

    // Issue #320 (task 3) — the call flows are parity-table rows too: the
    // six directed actions, the shared engine's folds and the gates behave
    // identically over BOTH transports (the exit: the table covers both
    // transports for every call action).
    it(`call flows behave identically for every call action [${row.name}]`, async () => {
      installCallMediaFactory()
      const { room, peerId, peer, expire } = await row.setup()
      void peer
      // A second peer on the same transport (the busy answer's target).
      const peerB = await makeFakeRemotePeer(`${row.kind}-peer-b`)
      if (row.kind === 'room') {
        await fakePeerJoins(room, peerB, { nick: 'zorro-b2' })
        await flushCrypto()
      } else {
        await signalPeerJoins(room, peerB)
      }
      const snapshot = manager.getCallSnapshot
      expect(snapshot().livePeerId).toBeNull()

      // call-invite: directed at the peer, the ask payload, ringing-out folded.
      await expect(manager.placeCall(peerId, 'av')).resolves.toEqual({ ok: true })
      expect(room.lastSend('call-invite')).toMatchObject({
        data: { media: 'av' },
        options: { target: peerId },
      })
      const callId = (room.lastSend('call-invite').data as { callId: string }).callId
      expect(snapshot().sessions[peerId]).toMatchObject({ phase: 'ringing-out', callId })
      expect(snapshot().livePeerId).toBe(peerId)

      // busy: an invite from another peer during the live ring answers busy
      // directed at THAT peer and folds no card.
      room.receive('call-invite', { callId: 'call-busy', media: 'audio' }, peerB.id)
      expect(room.lastSend('call-decline')).toEqual({
        data: { callId: 'call-busy', reason: 'busy' },
        options: { target: peerB.id },
      })
      expect(snapshot().sessions[peerB.id]).toBeUndefined()

      // call-accept: the local stream attaches targeted with the call
      // metadata (media only ever after the accept, R6).
      room.receive('call-accept', { callId, media: 'av' }, peerId)
      expect(room.streamAdds).toHaveLength(1)
      expect(room.streamAdds[0]?.options).toEqual({
        target: peerId,
        metadata: { callId, kind: 'call' },
      })
      expect(snapshot().sessions[peerId]?.phase).toBe('connecting')
      // R7: a remote stream whose callId matches nothing is never rendered.
      room.peerStream(makeFakeMediaStream(['audio', 'video']), peerId, {
        callId: 'other',
        kind: 'call',
      })
      expect(snapshot().sessions[peerId]?.phase).toBe('connecting')
      // The matching remote leg activates the call.
      const remote = makeFakeMediaStream(['audio', 'video'])
      room.peerStream(remote, peerId, { callId, kind: 'call' })
      expect(snapshot().sessions[peerId]).toMatchObject({ phase: 'active', grantedMedia: 'av' })

      // call-q: the peer's nudge lands as a sending-tier ceiling.
      room.receive('call-q', { callId, tier: 'low' }, peerId)
      expect(snapshot().quality[peerId]).toMatchObject({ tier: 'low', nudged: true })

      // call-hangup: directed terminator, stream detached, every track stopped.
      expect(manager.hangupCall(peerId)).toBe(true)
      expect(room.lastSend('call-hangup')).toEqual({ data: { callId }, options: { target: peerId } })
      expect(room.streamRemoves).toHaveLength(1)
      const localStream = producedStreams[0]
      if (localStream === undefined) throw new Error('no captured stream')
      for (const track of [...localStream.tracks, ...remote.tracks]) {
        expect(track.stop).toHaveBeenCalled()
      }
      expect(snapshot().sessions[peerId]).toMatchObject({ phase: 'ended', endReason: 'hung-up' })
      expect(snapshot().livePeerId).toBeNull()

      // call-cancel: a matched cancel dismisses the ringing card, leaving
      // NO session behind.
      room.receive('call-invite', { callId: 'call-cancel-1', media: 'audio' }, peerId)
      expect(snapshot().sessions[peerId]?.phase).toBe('ringing-in')
      room.receive('call-cancel', { callId: 'call-cancel-1' }, peerId)
      expect(snapshot().sessions[peerId]).toBeUndefined()
      expect(snapshot().livePeerId).toBeNull()

      // call-decline (callee side): the refusal rides directed and MY
      // decline-sent latches the re-invite cooldown for that peer.
      room.receive('call-invite', { callId: 'call-in', media: 'audio' }, peerId)
      expect(snapshot().sessions[peerId]?.phase).toBe('ringing-in')
      expect(manager.declineCall(peerId, 'declined')).toBe(true)
      expect(room.lastSend('call-decline')).toEqual({
        data: { callId: 'call-in', reason: 'declined' },
        options: { target: peerId },
      })
      expect(snapshot().sessions[peerId]).toBeUndefined()
      await expect(manager.placeCall(peerId, 'audio')).resolves.toEqual({
        ok: false,
        reason: 'cooldown',
      })

      // Mute gate: a muted peer's call traffic drops BEFORE any parse — no
      // card, no busy answer (the declines so far: busy × 1 + declined × 1).
      expect(useSettingsStore.getState().muteFingerprint(peerB.fingerprint, 'zorro-b2')).toBe(true)
      room.receive('call-invite', { callId: 'call-muted', media: 'audio' }, peerB.id)
      expect(snapshot().sessions[peerB.id]).toBeUndefined()
      expect(room.action('call-decline').sends).toHaveLength(2)

      // After the backing dies the peer is unreachable for calls: 'no-peer'.
      await expire()
      await expect(manager.placeCall(peerId, 'audio')).resolves.toEqual({
        ok: false,
        reason: 'no-peer',
      })
    })
  }
})

// ---------------------------------------------------------------------------
// Call parity across swarms (issue #320, task 3): ONE live call locally
// across BOTH swarms behind the SAME engine state, the registered signal
// host, and the sweeps (panic, toggle-off) ending a signal-swarm call with
// zero live tracks left.
// ---------------------------------------------------------------------------

describe('Call parity across swarms (issue #320, task 3)', () => {
  /** Enables the swarm, joins a peer and drives a signal call to active. */
  async function establishActiveSignalCall(): Promise<{
    room: FakeTrysteroRoom
    peer: FakeRemotePeer
    local: FakeMediaStream
    remote: FakeMediaStream
  }> {
    installCallMediaFactory()
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    await expect(manager.placeCall(peer.id, 'av')).resolves.toEqual({ ok: true })
    const callId = (room.lastSend('call-invite').data as { callId: string }).callId
    room.receive('call-accept', { callId, media: 'av' }, peer.id)
    const remote = makeFakeMediaStream(['audio', 'video'])
    room.peerStream(remote, peer.id, { callId, kind: 'call' })
    expect(manager.getCallSnapshot().sessions[peer.id]?.phase).toBe('active')
    const local = manager.getCallSnapshot().media[peer.id]?.local as unknown as FakeMediaStream
    return { room, peer, local, remote }
  }

  it('a signal invite during a live room call answers busy; once it ends the signal invite cards', async () => {
    const connection = await manager.joinRoom('lobby')
    const lobby = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
    const roomPeer = await makeFakeRemotePeer('room-peer')
    await fakePeerJoins(lobby, roomPeer, { nick: 'room-peer' })
    await flushCrypto()
    installCallMediaFactory()
    await expect(manager.placeCall(roomPeer.id, 'audio')).resolves.toEqual({ ok: true })
    expect(manager.getCallSnapshot().livePeerId).toBe(roomPeer.id)

    const room = await enableSwarm()
    const signalPeer = await makeFakeRemotePeer('signal-peer')
    await signalPeerJoins(room, signalPeer)
    // The one-live-call rule holds ACROSS swarms: the signal invite during
    // the room ring auto-declines busy, directed on the signal swarm.
    room.receive('call-invite', { callId: 'sig-1', media: 'audio' }, signalPeer.id)
    expect(room.lastSend('call-decline')).toEqual({
      data: { callId: 'sig-1', reason: 'busy' },
      options: { target: signalPeer.id },
    })
    expect(manager.getCallSnapshot().sessions[signalPeer.id]).toBeUndefined()
    expect(manager.getCallSnapshot().livePeerId).toBe(roomPeer.id)

    // The room call ends → the next signal invite surfaces the consent card.
    expect(manager.hangupCall(roomPeer.id)).toBe(true)
    room.receive('call-invite', { callId: 'sig-2', media: 'audio' }, signalPeer.id)
    expect(manager.getCallSnapshot().sessions[signalPeer.id]).toMatchObject({
      phase: 'ringing-in',
    })
    expect(manager.getCallSnapshot().livePeerId).toBe(signalPeer.id)
    await manager.leaveRoom(connection.roomId)
  })

  it('panic (abortAllRooms then abortSignalChannel) leaves zero tracks for a signal-swarm call', async () => {
    const { room, peer, local, remote } = await establishActiveSignalCall()
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    panicWipe({ reload: false })
    expect(manager.getCallSnapshot().sessions).toEqual({})
    expect(manager.getCallSnapshot().media).toEqual({})
    for (const track of [...local.tracks, ...remote.tracks]) {
      expect(track.stop).toHaveBeenCalled()
    }
    expect(isSignalChannelJoined()).toBe(false)
    expect(room.leave).toHaveBeenCalled()
    // The host is unregistered: the peer no longer resolves for calls.
    await expect(manager.placeCall(peer.id, 'audio')).resolves.toEqual({
      ok: false,
      reason: 'no-peer',
    })
  })

  it('setGlobalDmEnabled(false) ends a live signal call with zero tracks and unregisters the host', async () => {
    const { peer, local, remote } = await establishActiveSignalCall()
    setGlobalDmEnabled(false)
    await until(() => !isSignalChannelJoined(), 'swarm never left')
    expect(manager.getCallSnapshot().sessions[peer.id]).toMatchObject({
      phase: 'ended',
      endReason: 'failed',
    })
    for (const track of [...local.tracks, ...remote.tracks]) {
      expect(track.stop).toHaveBeenCalled()
    }
    expect(manager.getCallSnapshot().media[peer.id]).toBeUndefined()
    expect(manager.getCallSnapshot().livePeerId).toBeNull()
    await expect(manager.placeCall(peer.id, 'audio')).resolves.toEqual({
      ok: false,
      reason: 'no-peer',
    })
  })

  it('signal caps: the 5th invite in a rolling minute drops; the mute gate drops before parse', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    const other = await makeFakeRemotePeer('peer-c')
    await signalPeerJoins(room, peer)
    await signalPeerJoins(room, other)
    installCallMediaFactory()
    // A live ring to `peer`: `other`'s invites meet the busy answer.
    await expect(manager.placeCall(peer.id, 'audio')).resolves.toEqual({ ok: true })
    // Mute gate FIRST: a muted sender drops before any parse — no busy
    // answer, no card, no budget burned.
    expect(useSettingsStore.getState().muteFingerprint(other.fingerprint, 'peer-c')).toBe(true)
    room.receive('call-invite', { callId: 'muted-1', media: 'audio' }, other.id)
    expect(room.action('call-decline').sends).toHaveLength(0)
    expect(manager.getCallSnapshot().sessions[other.id]).toBeUndefined()
    // Unmuted, the same invite answers busy (the gate was the only difference).
    expect(useSettingsStore.getState().unmuteFingerprint(other.fingerprint)).toBe(true)
    room.receive('call-invite', { callId: 'unmuted-2', media: 'audio' }, other.id)
    expect(room.action('call-decline').sends).toHaveLength(1)
    // The cap: three more invites pass (busy × 3 in total), the 5th of the
    // rolling minute drops whole, silently.
    room.receive('call-invite', { callId: 'cap-3', media: 'audio' }, other.id)
    room.receive('call-invite', { callId: 'cap-4', media: 'audio' }, other.id)
    room.receive('call-invite', { callId: 'cap-5', media: 'audio' }, other.id)
    expect(room.action('call-decline').sends).toHaveLength(4)
    room.receive('call-invite', { callId: 'cap-6', media: 'audio' }, other.id)
    expect(room.action('call-decline').sends).toHaveLength(4)
    expect(manager.getCallSnapshot().sessions[other.id]).toBeUndefined()
  })

  it('knock → accepted contact → placeCall: the directed invite rides the swarm', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    knockPeer(peer.fingerprint)
    room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)
    await flushCrypto()
    installCallMediaFactory()
    await expect(manager.placeCall(peer.id, 'audio')).resolves.toEqual({ ok: true })
    expect(room.lastSend('call-invite')).toMatchObject({
      data: { media: 'audio' },
      options: { target: peer.id },
    })
    expect(manager.getCallSnapshot().sessions[peer.id]).toMatchObject({ phase: 'ringing-out' })
    expect(manager.getCallSnapshot().livePeerId).toBe(peer.id)
  })

  it('registers the six call-* actions on the signal swarm (handlers armed)', async () => {
    const room = await enableSwarm()
    for (const name of [
      'call-invite',
      'call-accept',
      'call-decline',
      'call-cancel',
      'call-hangup',
      'call-q',
    ]) {
      expect(room.action(name).messageHandler).not.toBeNull()
    }
  })
})

// ---------------------------------------------------------------------------
// Settings integration: persistence, panic, five-key invariant
// ---------------------------------------------------------------------------

describe('Settings.globalDm integration (spec §8.2/§12.5)', () => {
  it('persists inside gritos:settings (no sixth key) and defaults back on reset', () => {
    expect(DEFAULT_SETTINGS.globalDm).toBe(false)
    setGlobalDmEnabled(true)
    const stored = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as Record<
      string,
      unknown
    >
    expect(stored.globalDm).toBe(true)
    useSettingsStore.getState().resetSettings()
    expect(useSettingsStore.getState().settings.globalDm).toBe(false)
  })

  it('a full signal session stays within the five documented gritos:* keys', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    knockPeer(peer.fingerprint)
    room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)
    expect(await sendSignalDm(peer.fingerprint, 'invariant check')).toBe(true)
    await flushCrypto()

    const documented = [
      SETTINGS_STORAGE_KEY,
      IDENTITY_STORAGE_KEY,
      ROOMS_STORAGE_KEY,
      UI_STORAGE_KEY,
      TOFU_STORAGE_KEY,
    ]
    const gritosKeys = Object.keys(localStorage).filter((key) => key.startsWith('gritos:'))
    for (const key of gritosKeys) {
      expect(documented).toContain(key)
    }
    // The signal session's only persisted traces: the settings record (the
    // opt-in flag) and the contact's TOFU pin. No message content anywhere.
    expect(gritosKeys).toContain(SETTINGS_STORAGE_KEY)
    expect(gritosKeys).toContain(TOFU_STORAGE_KEY)
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).not.toContain('invariant check')
  })

  it('panicWipe leaves the swarm, its state and every gritos:* key behind', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    knockPeer(peer.fingerprint)
    room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    panicWipe({ reload: false })

    // The swarm REALLY left (abortSignalChannel ran — the store reset alone
    // would not prove it) and the settings flag is back to off.
    expect(isSignalChannelJoined()).toBe(false)
    expect(room.leave).toHaveBeenCalled()
    expect(useSettingsStore.getState().settings.globalDm).toBe(false)
    expect(useAppStore.getState().dms).toEqual({})
    expect(Object.keys(localStorage).filter((key) => key.startsWith('gritos:'))).toEqual([])
    expect(reload).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Swarm net-recovery latch (issue #301, task 2)
// ---------------------------------------------------------------------------

/**
 * Minimal navigator double wired through the roomManager seam (issue #301):
 * the watcher's session-wide listeners re-attach to this seam, and `fire`
 * drives the transitions the browser would (R1's injectable seam).
 */
function installNetWatchNav(): { fire(type: 'online' | 'offline' | 'visibilitychange'): void } {
  const listeners = new Map<string, Set<() => void>>()
  manager.setNetWatchNavigator({
    addListener: (type, handler) => {
      const set = listeners.get(type) ?? new Set<() => void>()
      set.add(handler)
      listeners.set(type, set)
    },
    removeListener: (type, handler) => {
      listeners.get(type)?.delete(handler)
    },
    isDocumentVisible: () => true,
  })
  return {
    fire: (type) => {
      for (const handler of [...(listeners.get(type) ?? [])]) handler()
    },
  }
}

describe('swarm net-recovery latch (issue #301, task 2)', () => {
  it('offline latches the joined swarm; online clears it', async () => {
    await enableSwarm()
    const nav = installNetWatchNav()
    expect(isSignalSwarmNetRecovering()).toBe(false)

    nav.fire('offline')
    expect(isSignalSwarmNetRecovering()).toBe(true)
    nav.fire('online')
    expect(isSignalSwarmNetRecovering()).toBe(false)
  })

  it('the toggle-off teardown clears the latch (the leaveSignalSwarm pass)', async () => {
    await enableSwarm()
    const nav = installNetWatchNav()
    nav.fire('offline')
    expect(isSignalSwarmNetRecovering()).toBe(true)

    setGlobalDmEnabled(false)
    await until(() => !isSignalChannelJoined(), 'swarm never left')
    expect(isSignalSwarmNetRecovering()).toBe(false)
  })

  it('the identity-regeneration sweep clears the latch (RF-07, the rebroadcast pass)', async () => {
    await enableSwarm()
    const nav = installNetWatchNav()
    nav.fire('offline')
    expect(isSignalSwarmNetRecovering()).toBe(true)

    await manager.regenerateSessionIdentity()
    expect(isSignalSwarmNetRecovering()).toBe(false)
  })

  it('the panic wipe clears the latch (RF-08, abortSignalChannel)', async () => {
    await enableSwarm()
    const nav = installNetWatchNav()
    nav.fire('offline')
    expect(isSignalSwarmNetRecovering()).toBe(true)

    panicWipe({ reload: false })
    expect(isSignalSwarmNetRecovering()).toBe(false)
  })

  it('direct mode parked refuses the transitions (R6 — nothing latches)', async () => {
    await enableSwarm()
    const nav = installNetWatchNav()
    manager.setDirectMode(true)

    nav.fire('offline')
    expect(isSignalSwarmNetRecovering()).toBe(false)
    nav.fire('online')
    expect(isSignalSwarmNetRecovering()).toBe(false)
    manager.setDirectMode(false)
  })
})

// ---------------------------------------------------------------------------
// Bounded resend engine — the signal-swarm scope (issue #301, task 3): the
// room DM matrix's swarm parity. Unacked tracking on the directed send,
// receipt-driven removal (R5), the availability-flip trigger (c) with the
// queued echo of the resolved decision (a), the latch-clear trigger (b)
// through the registered swarm surface, and the teardown clear (R7). The
// room-chat matrix (bounds, burst cap, freshness margin) lives in
// tests/resend.test.ts — the engines share the same pure helpers.
// ---------------------------------------------------------------------------

describe('bounded resend engine (issue #301, task 3 — signal swarm)', () => {
  /** Open channel + sendable peer: enable → introduce B → knock-accept. */
  async function connectResendPair(): Promise<{ room: FakeTrysteroRoom; peer: FakeRemotePeer }> {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    knockPeer(peer.fingerprint)
    room.receive('knock-ack', { accept: true, fp: ownFingerprint() }, peer.id)
    await flushCrypto()
    return { room, peer }
  }

  function channelOf(peer: FakeRemotePeer): DmChannel {
    const channel = useAppStore.getState().dms[canon(peer.fingerprint)]
    if (channel === undefined) throw new Error('signal channel not in store')
    return channel
  }

  function dmSends(room: FakeTrysteroRoom): SendRecord[] {
    return room.action('dm').sends
  }

  /** A leave+announce-rejoin of B: the micro-outage shape the flip trigger
   * (c) serves (leave drops the key maps; the announces land them again). */
  async function flip(room: FakeTrysteroRoom, peer: FakeRemotePeer): Promise<void> {
    room.peerLeave(peer.id)
    await flushCrypto()
    await signalPeerJoins(room, peer)
    await flushCrypto()
  }

  it('a sent signal DM is tracked; the covering receipt removes it; a flip resends nothing', async () => {
    const { room, peer } = await connectResendPair()

    expect(await sendSignalDm(peer.fingerprint, 'señal enviada')).toBe(true)
    expect(dmSends(room)).toHaveLength(1)

    room.receive('receipt', { ids: [(dmSends(room)[0]?.data as Envelope).id] }, peer.id)
    expect(channelOf(peer).messages[0]?.status).toBe('delivered')

    await flip(room, peer)
    expect(dmSends(room)).toHaveLength(1) // receipted: nothing to resend
  })

  it('a queued signal DM (unavailable peer) echoes queued, goes out directed on the flip, marker clears, receipt ✓✓ (decision a)', async () => {
    const { room, peer } = await connectResendPair()

    // The first DM goes out and is receipted (so the flip later carries
    // ONLY the queued one).
    expect(await sendSignalDm(peer.fingerprint, 'primero')).toBe(true)
    const firstId = (dmSends(room)[0]?.data as Envelope).id
    room.receive('receipt', { ids: [firstId] }, peer.id)

    // B leaves: the channel goes unavailable and the send is QUEUED — the
    // echo appends NOW with the existing queued marker, no wire send.
    room.peerLeave(peer.id)
    await flushCrypto()
    expect(channelOf(peer).available).toBe(false)
    expect(await sendSignalDm(peer.fingerprint, 'cuando vuelvas')).toBe(false)
    const messages = channelOf(peer).messages
    const queuedRow = messages[messages.length - 1]
    expect(queuedRow).toMatchObject({
      authorId: 'self',
      text: 'cuando vuelvas',
      status: 'sent',
      queued: true,
    })
    expect(dmSends(room)).toHaveLength(1)

    // B comes back: the availability flip seals and sends the queued DM —
    // DIRECTED, over the PRE-GENERATED echo id.
    await signalPeerJoins(room, peer)
    await until(() => dmSends(room).length === 2, 'queued dm never flushed')
    const sent = dmSends(room)[1]
    expect(sent?.options).toEqual({ target: peer.id })
    expect((sent?.data as Envelope).id).toBe(queuedRow?.id)

    // The queued marker cleared to the ordinary 'sent' ✓ on dispatch…
    const sentRow = channelOf(peer).messages.find((m) => m.id === queuedRow?.id)
    expect(sentRow).toMatchObject({ queued: false, status: 'sent' })
    // …and the peer's receipt flips it to ✓✓.
    room.receive('receipt', { ids: [queuedRow?.id] }, peer.id)
    expect(channelOf(peer).messages.find((m) => m.id === queuedRow?.id)?.status).toBe('delivered')
  }, 15_000)

  it('a sent-but-unacked signal DM is resent on the flip — verbatim, ≤ 3 attempts, then silent', async () => {
    const { room, peer } = await connectResendPair()

    const envelope = (dmSends(room)[0]?.data ?? null) as Envelope | null
    expect(await sendSignalDm(peer.fingerprint, 'importante')).toBe(true)
    const sent = (dmSends(room)[dmSends(room).length - 1]?.data ?? null) as Envelope | null
    expect(sent).not.toBeNull()
    expect(envelope).toBeNull() // the connect flow itself sends no dm

    await flip(room, peer)
    expect(dmSends(room)).toHaveLength(2)
    // Same envelope OBJECT (same id — R4), still DIRECTED at the peer.
    expect(dmSends(room)[1]?.data).toBe(sent)
    expect(dmSends(room)[1]?.options).toEqual({ target: peer.id })

    await flip(room, peer)
    expect(dmSends(room)).toHaveLength(3) // attempt 3

    await flip(room, peer)
    await flip(room, peer)
    expect(dmSends(room)).toHaveLength(3) // exhausted: no further resends
    expect(channelOf(peer).messages.find((m) => m.id === sent?.id)?.status).toBe('sent')
  }, 20_000)

  it('the swarm latch clearing on online resends the unacked once per clear (trigger b, the surface)', async () => {
    manager.setRelaySocketsProvider(() => ({ 'wss://tracker.example': { readyState: 1 } }))
    const { room, peer } = await connectResendPair()
    const nav = installNetWatchNav()

    expect(await sendSignalDm(peer.fingerprint, 'hola')).toBe(true)
    expect(dmSends(room)).toHaveLength(1)

    nav.fire('offline')
    expect(isSignalSwarmNetRecovering()).toBe(true)
    nav.fire('online') // latch cleared: the swarm's one more directed shot
    expect(isSignalSwarmNetRecovering()).toBe(false)
    expect(dmSends(room)).toHaveLength(2)
    expect(dmSends(room)[1]?.data).toBe(dmSends(room)[0]?.data)

    nav.fire('online') // no latch to clear: no second shot
    expect(dmSends(room)).toHaveLength(2)

    nav.fire('offline')
    nav.fire('online') // attempt 3
    expect(dmSends(room)).toHaveLength(3)
    nav.fire('offline')
    nav.fire('online') // exhausted
    expect(dmSends(room)).toHaveLength(3)
  }, 15_000)

  it('the swarm teardown clears the unacked map (nothing resends after a re-enable)', async () => {
    const { room, peer } = await connectResendPair()
    expect(await sendSignalDm(peer.fingerprint, 'antes del apagado')).toBe(true)
    expect(dmSends(room)).toHaveLength(1)

    setGlobalDmEnabled(false)
    await until(() => !isSignalChannelJoined(), 'swarm never left')

    setGlobalDmEnabled(true)
    const freshRoom = await enableSwarm()
    await signalPeerJoins(freshRoom, peer)
    await flushCrypto()
    expect(channelOf(peer).available).toBe(true)
    expect(dmSends(freshRoom)).toHaveLength(0) // the map died with the swarm
  }, 15_000)
})

// ---------------------------------------------------------------------------
// Issue #300 (spec §12.7) — the signal-swarm DM board: the five board
// actions exist on the global swarm too, keyed by the keys-derived fp (the
// route-nothing discipline: no keys announce → no board to key), the SAME
// pure reducer, directed catch-up answers, the mute gate before any parse.
// ---------------------------------------------------------------------------

describe('signal-swarm DM board (issue #300, task 3)', () => {
  /** A valid wire stroke with a fresh id (the board-suite mold). */
  function stroke(overrides: Partial<Stroke> = {}): Stroke {
    return {
      id: crypto.randomUUID(),
      seq: 1,
      tool: 'pen',
      color: 3,
      size: 8,
      pts: [10, 10, 9000, 6000],
      done: true,
      ...overrides,
    }
  }

  /** Opens the fp-keyed channel through the honest consent flow (the #298
   * suite's mold): keys landed → knock routes → accept opens. */
  function openChannelWith(room: FakeTrysteroRoom, peer: FakeRemotePeer): string {
    room.receive('knock', { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } }, peer.id)
    acceptKnock(peer.fingerprint)
    return canon(peer.fingerprint)
  }

  it('a peer draw lands on the peer fp-keyed board; the mute gate drops a muted sender', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    const key = openChannelWith(room, peer)

    room.receive('draw', { stroke: stroke({ id: 'sw-1' }) }, peer.id)
    const board = getSignalDmBoardSnapshot(key)
    expect(board?.strokes).toHaveLength(1)
    expect(board?.strokes[0]?.id).toBe('sw-1')
    expect(board?.strokes[0]?.author).toBe(peer.id)

    // The mute gate runs BEFORE the parse (the board handler's own gate).
    useSettingsStore.getState().muteFingerprint(peer.fingerprint, 'zorro-b')
    room.receive('draw', { stroke: stroke({ id: 'sw-muted' }) }, peer.id)
    expect(getSignalDmBoardSnapshot(key)?.strokes).toHaveLength(1)
    useSettingsStore.getState().unmuteFingerprint(peer.fingerprint)

    // Route-nothing (issue #150): a peer whose keys never landed has no fp
    // to key a board from — the stroke drops silently (the known board is
    // the only one, and it is unchanged).
    room.receive('draw', { stroke: stroke({ id: 'sw-ghost' }) }, 'peer-ghost')
    expect(getSignalDmBoardSnapshot(key)?.strokes.map((s) => s.id)).toEqual(['sw-1'])
  })

  it('the local user sends DIRECTED with the marker-free swarm shape and folds under its own id', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    const key = openChannelWith(room, peer)

    expect(sendSignalDmDrawOp(key, { kind: 'draw', stroke: stroke({ id: 'sw-local' }) })).toBe(
      true,
    )
    const send = room.action('draw').sends[room.action('draw').sends.length - 1]
    expect((send.data as { stroke?: Stroke }).stroke?.id).toBe('sw-local')
    expect(send.options).toEqual({ target: peer.id })
    const board = getSignalDmBoardSnapshot(key)
    expect(board?.strokes).toHaveLength(1)
    // The local user authors under the swarm's OWN transport peer id (the
    // FAKE_SELF_PEER_ID space — the R4 key for this side's undo/clear).
    expect(board?.strokes[0]?.author).toBe(FAKE_SELF_PEER_ID)
  })

  it('catch-up: the ask is directed; the answer batch applies and replays fall', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    const key = openChannelWith(room, peer)
    sendSignalDmDrawOp(key, { kind: 'draw', stroke: stroke({ id: 'sw-held' }) })

    expect(requestSignalDmBoardSync(key)).toBe(true)
    const req = room.action('draw-req').sends[room.action('draw-req').sends.length - 1]
    expect(req.options).toEqual({ target: peer.id })
    // The politeness budget: a second ask inside the window refuses.
    expect(requestSignalDmBoardSync(key)).toBe(false)

    // The peer answers with its own stroke: applied, authored by the peer.
    room.receive('draw-log', { batch: [stroke({ id: 'sw-from-b' })] }, peer.id)
    const board = getSignalDmBoardSnapshot(key)
    expect(board?.strokes.map((s) => s.id)).toEqual(['sw-held', 'sw-from-b'])
    expect(board?.strokes[1]?.author).toBe(peer.id)

    // A replay falls on the seen-set.
    const before = getSignalDmBoardSnapshot(key)
    room.receive('draw-log', { batch: [stroke({ id: 'sw-from-b' })] }, peer.id)
    expect(getSignalDmBoardSnapshot(key)).toBe(before)
  })

  it('undo and clear are author-scoped across identities; teardown clears the boards', async () => {
    const room = await enableSwarm()
    const peer = await makeFakeRemotePeer('peer-b')
    await signalPeerJoins(room, peer)
    const key = openChannelWith(room, peer)
    room.receive('draw', { stroke: stroke({ id: 'sw-peer' }) }, peer.id)
    sendSignalDmDrawOp(key, { kind: 'draw', stroke: stroke({ id: 'sw-own' }) })
    expect(getSignalDmBoardSnapshot(key)?.strokes.map((s) => s.id)).toEqual(['sw-peer', 'sw-own'])

    // The peer's forged undo of the local user's stroke is a no-op; its own
    // stroke drops.
    room.receive('draw-undo', { ids: ['sw-peer', 'sw-own'] }, peer.id)
    expect(getSignalDmBoardSnapshot(key)?.strokes.map((s) => s.id)).toEqual(['sw-own'])

    // Leaving the swarm (the toggle) kills every swarm board — memory-only.
    setGlobalDmEnabled(false)
    await until(() => !isSignalChannelJoined(), 'swarm never left')
    expect(getSignalDmBoardSnapshot(key)).toBeNull()
  })
})
