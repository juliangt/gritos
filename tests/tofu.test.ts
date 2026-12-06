// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { panicWipe } from '../src/lib/panic'
import {
  TOFU_STORAGE_KEY,
  getTofuFingerprint,
  isTofuVerified,
  loadTofuPins,
  pinMatchesFingerprint,
  pinTofuFingerprint,
  saveTofuPins,
  setTofuVerified,
} from '../src/lib/tofu'
import { INITIAL_APP_STATE, useAppStore, type DmChannel } from '../src/stores/useAppStore'
import {
  computeFingerprint,
  exportRawPublicKey,
  generateSessionKeypair,
} from '../src/lib/crypto/identity'
import { installFakeTrystero, type FakeTrysteroRoom } from './fakeTrystero'

/**
 * Issue #22 — TOFU enforcement: the first fingerprint seen per peer is
 * pinned under `gritos:tofu` (null-safe, corruption-safe, wiped by panic);
 * a later, different `keys` message keeps the pinned fingerprint as the
 * displayed identity and flags the DM channel `keyChanged` instead of
 * silently rotating it.
 */

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  vi.unstubAllGlobals()
  localStorage.clear()
})

/** Lets the keys handler's async computeFingerprint tail settle. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 60))
}

function dmChannel(peerId: string): DmChannel {
  const channel = useAppStore.getState().dms[peerId]
  if (channel === undefined) throw new Error(`dm channel ${peerId} not in store`)
  return channel
}

interface RemotePeer {
  id: string
  rawPublicKey: Uint8Array
  fingerprint: string
}

/** A keypair + fingerprint under a fixed Trystero peerId. */
async function makePeer(id: string): Promise<RemotePeer> {
  const keypair = await generateSessionKeypair()
  const rawPublicKey = await exportRawPublicKey(keypair.publicKey)
  return { id, rawPublicKey, fingerprint: await computeFingerprint(rawPublicKey) }
}

describe('TOFU store (gritos:tofu)', () => {
  it('roundtrips pins through localStorage as {peerId: {fingerprint}}', () => {
    pinTofuFingerprint('peer-a', 'A31F 09BC 77D2 4E5A')
    pinTofuFingerprint('peer-b', 'B31F 09BC 77D2 4E5A')

    expect(getTofuFingerprint('peer-a')).toBe('A31F 09BC 77D2 4E5A')
    expect(getTofuFingerprint('peer-b')).toBe('B31F 09BC 77D2 4E5A')
    expect(getTofuFingerprint('peer-c')).toBeNull()
    expect(loadTofuPins()).toEqual({
      'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A' },
      'peer-b': { fingerprint: 'B31F 09BC 77D2 4E5A' },
    })
    // Raw JSON shape: a flat map, no wrapper object.
    expect(JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) as string)).toEqual({
      'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A' },
      'peer-b': { fingerprint: 'B31F 09BC 77D2 4E5A' },
    })
  })

  it('first write wins: an existing pin is never overwritten', () => {
    pinTofuFingerprint('peer-a', 'A31F 09BC 77D2 4E5A')
    pinTofuFingerprint('peer-a', 'DEAD BEEF DEAD BEEF')
    pinTofuFingerprint('peer-a', 'CAFE BABE CAFE BABE')

    expect(getTofuFingerprint('peer-a')).toBe('A31F 09BC 77D2 4E5A')
  })

  it('ignores empty peer ids and fingerprints', () => {
    pinTofuFingerprint('', 'A31F 09BC 77D2 4E5A')
    pinTofuFingerprint('peer-a', '')

    expect(loadTofuPins()).toEqual({})
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBeNull()
  })

  it('survives corruption: invalid JSON, arrays and bad entries read as empty/filtered', () => {
    localStorage.setItem(TOFU_STORAGE_KEY, 'esto no es json')
    expect(loadTofuPins()).toEqual({})
    expect(() => getTofuFingerprint('peer-a')).not.toThrow()

    localStorage.setItem(TOFU_STORAGE_KEY, '["not", "an", "object"]')
    expect(loadTofuPins()).toEqual({})

    localStorage.setItem(TOFU_STORAGE_KEY, 'null')
    expect(loadTofuPins()).toEqual({})

    localStorage.setItem(
      TOFU_STORAGE_KEY,
      JSON.stringify({ 'peer-a': 'A31F 09BC 77D2 4E5A', 'peer-b': 42, '': 'x', 'peer-c': null }),
    )
    expect(loadTofuPins()).toEqual({ 'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A' } })

    // Audit G2 — the object record shape drops malformed entries too: the
    // fingerprint is the load-bearing field, a bogus one invalidates the
    // record while a missing `verified` simply means "not verified".
    localStorage.setItem(
      TOFU_STORAGE_KEY,
      JSON.stringify({
        'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A', verified: true },
        'peer-b': { fingerprint: 42 },
        'peer-c': { verified: true },
        'peer-d': { fingerprint: 'B31F 09BC 77D2 4E5A', verified: 'yes' },
      }),
    )
    expect(loadTofuPins()).toEqual({
      'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A', verified: true },
      // A non-true mark is simply absent (absent = false).
      'peer-d': { fingerprint: 'B31F 09BC 77D2 4E5A' },
    })
  })

  it('reads records written by pre-G2 builds (bare-string values) with no migration', () => {
    localStorage.setItem(
      TOFU_STORAGE_KEY,
      JSON.stringify({ 'peer-a': 'A31F 09BC 77D2 4E5A', 'peer-b': 'B31F 09BC 77D2 4E5A' }),
    )
    expect(getTofuFingerprint('peer-a')).toBe('A31F 09BC 77D2 4E5A')
    expect(loadTofuPins()).toEqual({
      'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A' },
      'peer-b': { fingerprint: 'B31F 09BC 77D2 4E5A' },
    })
    // A missing mark is the unverified default.
    expect(isTofuVerified('peer-a')).toBe(false)
  })

  it('is null-safe when localStorage is unavailable (private mode)', () => {
    vi.stubGlobal('localStorage', undefined)

    expect(() => saveTofuPins({ 'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A' } })).not.toThrow()
    expect(loadTofuPins()).toEqual({})
    expect(getTofuFingerprint('peer-a')).toBeNull()
    expect(() => pinTofuFingerprint('peer-a', 'A31F 09BC 77D2 4E5A')).not.toThrow()
    expect(() => isTofuVerified('peer-a')).not.toThrow()
    expect(() => setTofuVerified('peer-a', true)).not.toThrow()
  })

  it('the panic wipe clears the pin store (RF-08)', async () => {
    pinTofuFingerprint('peer-a', 'A31F 09BC 77D2 4E5A')
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).not.toBeNull()

    vi.stubGlobal('location', { reload: vi.fn() })
    await panicWipe({ reload: false })

    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBeNull()
    expect(getTofuFingerprint('peer-a')).toBeNull()
  })
})

describe('verified mark (audit G2, issue #267)', () => {
  it('stores verified INSIDE the existing peer record — no new storage key', () => {
    pinTofuFingerprint('peer-a', 'A31F 09BC 77D2 4E5A')
    pinTofuFingerprint('peer-b', 'B31F 09BC 77D2 4E5A')

    setTofuVerified('peer-a', true)

    // Same single key, same flat record per peer; only peer-a grew the mark.
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).not.toBeNull()
    expect(JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) as string)).toEqual({
      'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A', verified: true },
      'peer-b': { fingerprint: 'B31F 09BC 77D2 4E5A' },
    })
    expect(isTofuVerified('peer-a')).toBe(true)
    expect(isTofuVerified('peer-b')).toBe(false)
    // The pinned fingerprint is untouched by the mark.
    expect(getTofuFingerprint('peer-a')).toBe('A31F 09BC 77D2 4E5A')
  })

  it('marks a legacy bare-string record, upgrading only that entry', () => {
    localStorage.setItem(TOFU_STORAGE_KEY, JSON.stringify({ 'peer-a': 'A31F 09BC 77D2 4E5A' }))

    setTofuVerified('peer-a', true)

    expect(JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) as string)).toEqual({
      'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A', verified: true },
    })
    expect(isTofuVerified('peer-a')).toBe(true)
  })

  it('is a no-op without a pin (nothing unpinned to verify) or unchanged mark', () => {
    setTofuVerified('ghost-peer', true)
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBeNull()

    pinTofuFingerprint('peer-a', 'A31F 09BC 77D2 4E5A')
    setTofuVerified('peer-a', true)
    const raw = localStorage.getItem(TOFU_STORAGE_KEY)
    setTofuVerified('peer-a', true)
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBe(raw)

    // Revoking writes the mark back off, in the same record.
    setTofuVerified('peer-a', false)
    expect(isTofuVerified('peer-a')).toBe(false)
    expect(JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) as string)).toEqual({
      'peer-a': { fingerprint: 'A31F 09BC 77D2 4E5A', verified: false },
    })
  })

  it('first write wins keeps the mark: re-pinning a verified peer never clears it', () => {
    pinTofuFingerprint('peer-a', 'A31F 09BC 77D2 4E5A')
    setTofuVerified('peer-a', true)
    pinTofuFingerprint('peer-a', 'DEAD BEEF DEAD BEEF')

    expect(getTofuFingerprint('peer-a')).toBe('A31F 09BC 77D2 4E5A')
    expect(isTofuVerified('peer-a')).toBe(true)
  })
})

describe('pinMatchesFingerprint (issue #23: 64 → 128-bit widening)', () => {
  const wide = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'

  it('accepts a stale 64-bit pin: it is the prefix of the same key 128-bit string', () => {
    expect(pinMatchesFingerprint('A31F 09BC 77D2 4E5A', wide)).toBe(true)
  })

  it('accepts the exact modern pin regardless of whitespace/case', () => {
    expect(pinMatchesFingerprint(wide.toLowerCase(), wide)).toBe(true)
    expect(pinMatchesFingerprint(wide, wide)).toBe(true)
  })

  it('rejects a pin from a different key', () => {
    expect(pinMatchesFingerprint('DEAD BEEF DEAD BEEF', wide)).toBe(false)
    expect(pinMatchesFingerprint('DEAD BEEF DEAD BEEF CAFE BABE FEED FACE', wide)).toBe(false)
  })
})

describe('keys handler TOFU enforcement (issue #22)', () => {
  let fake: ReturnType<typeof installFakeTrystero>
  let A: RemotePeer
  let rotated: RemotePeer

  beforeEach(async () => {
    fake = installFakeTrystero()
    A = await makePeer('peer-a')
    // Same Trystero peerId, DIFFERENT keypair: a rotated/impersonated key.
    rotated = await makePeer('peer-a')
    expect(rotated.fingerprint).not.toBe(A.fingerprint)
  })

  /** Joins the manager into a room and delivers A's `keys` message. */
  async function joinAndReceiveKeys(peer: RemotePeer = A): Promise<string> {
    const connection = await manager.joinRoom('lobby')
    const room: FakeTrysteroRoom = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
    room.peerJoin(A.id)
    room.receive('keys', peer.rawPublicKey, A.id)
    await flushMicrotasks()
    return connection.roomId
  }

  it('first contact pins the fingerprint without flagging anything', async () => {
    await joinAndReceiveKeys()

    expect(getTofuFingerprint(A.id)).toBe(A.fingerprint)
    const { rooms } = useAppStore.getState()
    const peerEntry = Object.values(rooms)[0]?.peers[0]
    expect(peerEntry?.fingerprint).toBe(A.fingerprint)
  })

  it('a rotated key updates the live key but keeps the pinned fingerprint displayed and flags the channel', async () => {
    const roomId = await joinAndReceiveKeys()
    expect(manager.openDmChannel(A.id)).toBe(true)
    expect(dmChannel(A.id).keyChanged).toBe(false)
    expect(dmChannel(A.id).peerFingerprint).toBe(A.fingerprint)

    // The same peer announces a different key.
    ;(fake.rooms[0] as FakeTrysteroRoom).receive('keys', rotated.rawPublicKey, A.id)
    await flushMicrotasks()

    // The pin survives: the pinned value stays authoritative for display.
    expect(getTofuFingerprint(A.id)).toBe(A.fingerprint)
    expect(dmChannel(A.id).keyChanged).toBe(true)
    expect(dmChannel(A.id).peerFingerprint).toBe(A.fingerprint)

    // The room peer list also keeps showing the pinned fingerprint.
    const peerEntry = Object.values(useAppStore.getState().rooms)[0]?.peers[0]
    expect(peerEntry?.fingerprint).toBe(A.fingerprint)

    // ...while the live key DID rotate (DM crypto keeps working with it).
    expect(manager.getPeerRawKey(roomId, A.id)).toEqual(rotated.rawPublicKey)
  })

  it('flags a channel opened AFTER the rotation with the pinned fingerprint', async () => {
    await joinAndReceiveKeys()
    await joinAndReceiveKeys(rotated)
    // No DM channel existed during the rotation: opening one now must not
    // resurrect the rotated fingerprint as the verified identity.
    expect(manager.openDmChannel(A.id)).toBe(true)

    expect(dmChannel(A.id).keyChanged).toBe(true)
    expect(dmChannel(A.id).peerFingerprint).toBe(A.fingerprint)
  })

  it('receiving the same key twice keeps the channel clean', async () => {
    await joinAndReceiveKeys()
    expect(manager.openDmChannel(A.id)).toBe(true)

    const room = fake.rooms[0] as FakeTrysteroRoom
    room.receive('keys', A.rawPublicKey, A.id)
    await flushMicrotasks()

    expect(dmChannel(A.id).keyChanged).toBe(false)
    expect(dmChannel(A.id).peerFingerprint).toBe(A.fingerprint)
  })

  it('a second session re-pins consistently and never flags the original key', async () => {
    await joinAndReceiveKeys()
    // Simulate a reload: manager state is gone, the pin store persists.
    manager.resetManagerForTests()
    fake = installFakeTrystero()
    await joinAndReceiveKeys()

    expect(getTofuFingerprint(A.id)).toBe(A.fingerprint)
    const peerEntry = Object.values(useAppStore.getState().rooms)[0]?.peers[0]
    expect(peerEntry?.fingerprint).toBe(A.fingerprint)
  })

  it('a pin persisted by the previous 64-bit format stays valid after the widening (issue #23)', async () => {
    // The pre-widening build pinned the first 4 groups (16 hex) of the same
    // digest: a different STRING for the same KEY. It must not trip the
    // `keyChanged` advisory nor keep the truncated value on display.
    const staleFormatPin = A.fingerprint.slice(0, 19) // 'XXXX XXXX XXXX XXXX'
    expect(staleFormatPin).toMatch(/^[0-9A-F]{4}( [0-9A-F]{4}){3}$/)
    pinTofuFingerprint(A.id, staleFormatPin)

    await joinAndReceiveKeys()
    expect(manager.openDmChannel(A.id)).toBe(true)
    await flushMicrotasks()

    expect(getTofuFingerprint(A.id)).toBe(staleFormatPin) // first write wins
    expect(dmChannel(A.id).keyChanged).toBe(false)
    expect(dmChannel(A.id).peerFingerprint).toBe(A.fingerprint)
    const peerEntry = Object.values(useAppStore.getState().rooms)[0]?.peers[0]
    expect(peerEntry?.fingerprint).toBe(A.fingerprint)
  })

  it('mirrors the verified mark into the channel on every reconciliation (audit G2)', async () => {
    await joinAndReceiveKeys()
    expect(manager.openDmChannel(A.id)).toBe(true)
    // Unverified by default: the mark is off until the user sets it.
    expect(dmChannel(A.id).verified).toBe(false)

    setTofuVerified(A.id, true)
    // A reload + rejoin: the manager reconciles from the pin store and the
    // channel mirror comes back verified with the rest of the TOFU state.
    manager.resetManagerForTests()
    fake = installFakeTrystero()
    await joinAndReceiveKeys()
    expect(manager.openDmChannel(A.id)).toBe(true)

    expect(isTofuVerified(A.id)).toBe(true)
    expect(dmChannel(A.id).verified).toBe(true)
    expect(dmChannel(A.id).keyChanged).toBe(false)

    // A rotated key flags the channel as always — the mark survives in the
    // record, and the UI keeps the warning outranking it (header-tested).
    ;(fake.rooms[0] as FakeTrysteroRoom).receive('keys', rotated.rawPublicKey, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).keyChanged).toBe(true)
    expect(dmChannel(A.id).verified).toBe(true)
  })
})
