// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { configureGritosCore } from '../src/lib/core/config'
import { panicGritosCore } from '../src/lib/p2p/panicCore'
import {
  IDENTITY_STORAGE_KEY,
  loadIdentity,
  persistIdentity,
} from '../src/lib/crypto/identity'
import {
  computeFingerprint,
  exportIdentityJwks,
  exportRawPublicKey,
  generateSessionKeypair,
} from '../src/lib/crypto/identity'
import { loadRecentRooms, ROOMS_STORAGE_KEY } from '../src/lib/recentRooms'
import { getTofuFingerprint, loadTofuPins, pinTofuFingerprint, TOFU_STORAGE_KEY } from '../src/lib/tofu'
import { resetKeyVaultForTests } from '../src/lib/crypto/keyVault'
import {
  createEnvelope,
  DM_PROTOCOL_VERSION,
  type Envelope,
} from '../src/lib/p2p/protocol'
import { deriveDmKeyV3, dmHeaderAad, encryptDm } from '../src/lib/crypto/dm'
import { useAppStore, INITIAL_APP_STATE } from '../src/stores/useAppStore'
import { installFakeIndexedDB } from './fakeIndexedDB'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #433 — the zero-trace ephemeral mode (`persistence: 'none'`), the
 * acceptance core: a FULL engine lifecycle (init → join → send/receive →
 * DM → leave → destroy) performs ZERO calls to `localStorage` (reads OR
 * writes), `sessionStorage`, or `indexedDB.open` — every one of the three
 * surfaces is spied. The ECDH identity keypair exists strictly in JS
 * memory; the per-session TOFU pins and recent rooms work through the
 * engine's memory adapter; destroy/panic discard everything and leave the
 * client inert. A contrast test proves the spies bite: the very same
 * lifecycle under the SPA's pinned `'localStorage'` mode writes the
 * documented records.
 *
 * Spy mechanics: jsdom Storage methods live on `Storage.prototype` (both
 * storages share it), and per-instance spyOn does not intercept — so the
 * probes patch the prototype ONCE and discriminate the calls by their
 * `this` (the two Storage instances differ), which also catches writes
 * through ANY Storage instance the code could reach.
 */

const APP_ID = 'ephemeral-433'

let fake: ReturnType<typeof installFakeTrystero>
let setItemSpy: ReturnType<typeof vi.spyOn>
let getItemSpy: ReturnType<typeof vi.spyOn>
let removeItemSpy: ReturnType<typeof vi.spyOn>
let idbOpenSpy: ReturnType<typeof vi.fn>

/** All Storage-method calls recorded by one prototype spy that ran on the
 * given Storage instance (`localStorage` vs `sessionStorage`). */
function callsOn(spy: Mock, storage: Storage): unknown[][] {
  return spy.mock.calls.filter((_, index) => (spy.mock.contexts[index] as Storage) === storage)
}

type Mock = ReturnType<typeof vi.fn>

/** Installs the zero-write probes: the DOM Storage prototype methods and a
 * probing IndexedDB stub (jsdom has none — the stub's `open` IS the spy). */
function installStorageProbes(): void {
  setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
  getItemSpy = vi.spyOn(Storage.prototype, 'getItem')
  removeItemSpy = vi.spyOn(Storage.prototype, 'removeItem')
  idbOpenSpy = vi.fn()
  vi.stubGlobal('indexedDB', { open: idbOpenSpy })
}

/**
 * The write/open half of the acceptance: zero `setItem`/`removeItem` on ANY
 * Storage instance (localStorage AND sessionStorage share the prototype) and
 * zero `indexedDB.open` calls. The test's own absence-checks read storage
 * through the same prototype spies, so the READ side is asserted with the
 * `readSnapshot` bracket instead.
 */
function expectZeroStorageWrites(): void {
  expect(setItemSpy).not.toHaveBeenCalled()
  expect(removeItemSpy).not.toHaveBeenCalled()
  expect(idbOpenSpy).not.toHaveBeenCalled()
}

/** The read-side bracket start: how many Storage reads happened so far. */
function readSnapshot(): number {
  return getItemSpy.mock.calls.length
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  resetKeyVaultForTests()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  configureGritosCore({ appId: APP_ID, persistence: 'none' })
  fake = installFakeTrystero()
  installStorageProbes()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetKeyVaultForTests()
  localStorage.clear()
  sessionStorage.clear()
})

/** Lets the async crypto tails (ECDH → HKDF → AES-GCM, fingerprint hashing)
 * settle — the same real-timer discipline the DM suites use. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 80))
}

function chatEnvelope(overrides: Partial<Envelope> = {}): Envelope {
  return {
    v: 1,
    id: crypto.randomUUID(),
    ts: Date.now(),
    from: 'peer-a',
    nick: 'zorro-bravo',
    kind: 'chat',
    enc: false,
    iv: null,
    body: 'hola',
    ...overrides,
  }
}

/** The manager's announced material (identity `keys` + ephemeral `ephkeys`)
 * as the A side needs it to seal a v3 DM against the manager. */
async function myAnnouncedMaterial(room: FakeTrysteroRoom): Promise<{
  rawPublicKey: Uint8Array
  fingerprint: string
  ephRawKey: Uint8Array
  ephFingerprint: string
}> {
  await flushMicrotasks()
  const keys = room.action('keys').sends
  const ephKeys = room.action('ephkeys').sends
  expect(keys.length).toBeGreaterThan(0)
  expect(ephKeys.length).toBeGreaterThan(0)
  const rawPublicKey = keys[0]?.data as Uint8Array
  const ephRawKey = ephKeys[0]?.data as Uint8Array
  return {
    rawPublicKey,
    fingerprint: await computeFingerprint(rawPublicKey),
    ephRawKey,
    ephFingerprint: await computeFingerprint(ephRawKey),
  }
}

/** Seals a DM from A's side against the manager's announced material — the
 * same v3 derivation the roomManagerDm suite uses (identity×ephemeral
 * terms, both fingerprint pairs in the salt). */
async function sealDmFromA(
  peer: FakeRemotePeer,
  mine: Awaited<ReturnType<typeof myAnnouncedMaterial>>,
  text: string,
): Promise<Envelope> {
  const key = await deriveDmKeyV3(
    peer.keypair.privateKey,
    peer.ephKeypair.privateKey,
    mine.rawPublicKey,
    mine.ephRawKey,
    peer.fingerprint,
    mine.fingerprint,
    peer.ephFingerprint,
    mine.ephFingerprint,
  )
  const envelope = createEnvelope({
    from: peer.id,
    nick: 'zorro-bravo',
    kind: 'dm',
    to: 'peer-a-self',
    enc: true,
    iv: '',
    body: '',
    v: DM_PROTOCOL_VERSION,
  })
  envelope.to = manager.getSelfPeerId()
  const sealed = await encryptDm(key, text, dmHeaderAad(envelope))
  envelope.iv = sealed.iv
  envelope.body = sealed.payload
  return envelope
}

describe("persistence: 'none' — the zero-trace lifecycle (issue #433)", () => {
  it('init → join → send/receive → DM → leave → destroy performs zero storage-API calls', async () => {
    // The read-side bracket: everything between here and the acceptance
    // block is the ENGINE's work — the engine must add zero Storage reads
    // (the test's own reads below run after the bracket closes).
    const readsBefore = readSnapshot()

    // INIT — the identity is generated strictly in JS memory.
    const session = await manager.ensureSessionIdentity()
    expect(session.identity.fingerprint).toMatch(/^[0-9A-F]{4}( [0-9A-F]{4}){7}$/)
    expectZeroStorageWrites()

    // JOIN — recents (rememberRooms defaults on) go to the memory adapter.
    const connection = await manager.joinRoom('lobby')
    const roomId = connection.roomId
    const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
    expect(loadRecentRooms()).toEqual(['lobby'])

    // SEND + RECEIVE — a room message each way, a TOFU pin in memory.
    const peer = await makeFakeRemotePeer('peer-a')
    await fakePeerJoins(room, peer, { nick: 'zorro-bravo' })
    await flushMicrotasks()
    expect(manager.sendChat(roomId, 'hola desde el modo efímero')).not.toBeNull()
    room.receive('chat', chatEnvelope({ body: 'respuesta efímera' }), 'peer-a')
    await flushMicrotasks()
    const stored = useAppStore.getState().rooms[roomId]
    expect(stored?.messages.some((message) => message.text === 'respuesta efímera')).toBe(true)
    // The peer's fingerprint was pinned — into the ENGINE'S MEMORY, not
    // `gritos:tofu`: zero-trace mode keeps per-session TOFU working.
    expect(getTofuFingerprint('peer-a')).toBe(peer.fingerprint)

    // DM — the channel opens and a DM travels each way.
    expect(manager.openDmChannel('peer-a')).toBe(true)
    const mine = await myAnnouncedMaterial(room)
    expect(await manager.sendDm('peer-a', 'dm efímero')).not.toBeNull()
    room.receive('dm', await sealDmFromA(peer, mine, 'dm entrante'), 'peer-a')
    await flushMicrotasks()
    const channel = useAppStore.getState().dms['peer-a']
    expect(channel?.messages.some((message) => message.text === 'dm entrante')).toBe(true)
    expectZeroStorageWrites()

    // LEAVE + DESTROY — nothing recoverable, from memory or storage.
    await manager.leaveRoom(roomId)
    manager.destroy()

    // THE ACCEPTANCE: zero writes to either storage, zero indexedDB.open,
    // and zero engine-made reads (the bracket closed).
    expectZeroStorageWrites()
    expect(readSnapshot()).toBe(readsBefore)
    // Discriminated by instance, for the record: neither storage heard a
    // single write.
    expect(callsOn(setItemSpy, localStorage)).toEqual([])
    expect(callsOn(setItemSpy, sessionStorage)).toEqual([])

    // Nothing recoverable: the memory records died with the engine.
    expect(manager.getSessionIdentity()).toBeNull()
    expect(loadIdentity()).toBeNull()
    expect(loadTofuPins()).toEqual({})
    expect(loadRecentRooms()).toEqual([])
    // The reload/closing-the-tab story is the same by construction: the
    // zero calls above mean there is nothing on disk to recover.
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(ROOMS_STORAGE_KEY)).toBeNull()
  })

  it('persistIdentity is a no-op and loadIdentity reads nothing — the vault is never opened', async () => {
    // The full §8.2 write shape: even an EXPLICIT persist call cannot leave
    // a trace in ephemeral mode (and serializeIdentity — the only IndexedDB
    // touch in the module — never runs).
    const readsBefore = readSnapshot()
    const session = await createFreshIdentity('zorro-bravo')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })
    expectZeroStorageWrites()
    expect(readSnapshot()).toBe(readsBefore)
    expect(loadIdentity()).toBeNull()
  })

  it('panicGritosCore wipes the session with zero IndexedDB operations and leaves the client inert', async () => {
    // A live session: identity, room, peer, pin.
    const readsBefore = readSnapshot()
    await manager.ensureSessionIdentity()
    await manager.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
    const peer = await makeFakeRemotePeer('peer-a')
    await fakePeerJoins(room, peer)
    await flushMicrotasks()
    pinTofuFingerprint('peer-a', peer.fingerprint)
    expect(loadTofuPins()['peer-a']).toBeDefined()

    // The panic wipe (engine half): in ephemeral mode there is nothing in
    // IndexedDB to clear — wiping would itself OPEN a database (creating
    // the file is a storage trace), so the whole IndexedDB half is skipped.
    await panicGritosCore()

    expectZeroStorageWrites()
    expect(readSnapshot()).toBe(readsBefore)
    expect(manager.getSessionIdentity()).toBeNull()
    expect(loadTofuPins()).toEqual({})
    expect(loadRecentRooms()).toEqual([])
    expect(manager.getSelfPeerId()).toBe('')
    // Inert, engine-side: the destroy-grade sweep detached every net-watch
    // listener the engine attached through its seam (the coreContract
    // destroy test's discipline) and dropped every connection. The HOST's
    // feeds are the host's panic half (the SPA store reset in panicWipe) —
    // engine panic deliberately leaves host state alone.
    const added: string[] = []
    const removed: string[] = []
    manager.setNetWatchNavigator({
      addListener: (type) => void added.push(type),
      removeListener: (type) => void removed.push(type),
      isDocumentVisible: () => true,
    })
    manager.startNetWatch()
    expect(added.sort()).toEqual(['offline', 'online', 'visibilitychange'])
    manager.destroy()
    expect(removed.sort()).toEqual(['offline', 'online', 'visibilitychange'])
    manager.setNetWatchNavigator(null)
  })

  it('a host StorageAdapter can hold the engine records instead (pluggable, still zero DOM writes)', async () => {
    const records = new Map<string, string>()
    let hostWrites = 0
    configureGritosCore({
      appId: APP_ID,
      persistence: {
        getItem: (key) => (records.has(key) ? (records.get(key) as string) : null),
        setItem: (key, value) => {
          hostWrites += 1
          records.set(key, value)
        },
        removeItem: (key) => void records.delete(key),
        clear: () => void records.clear(),
      },
    })
    await manager.ensureSessionIdentity()
    const { roomId } = await manager.joinRoom('lobby')
    await flushMicrotasks()
    // The engine's records landed in the HOST's adapter (recents here;
    // identity never persists in any mode until explicitly written).
    expect(hostWrites).toBeGreaterThan(0)
    expect(loadRecentRooms()).toEqual(['lobby'])
    expect(localStorage.getItem(ROOMS_STORAGE_KEY)).toBeNull()
    await manager.leaveRoom(roomId)
  })
})

// ---------------------------------------------------------------------------
// The contrast that proves the spies bite: the SPA's pinned 'localStorage'
// mode runs the same lifecycle and DOES write the documented records.
// ---------------------------------------------------------------------------

describe("persistence: 'localStorage' — the same lifecycle writes (spy control)", () => {
  it('the SPA mode persists the identity record through the very same spies', async () => {
    // Reset the probe set for this mode: the vault needs a WORKING IndexedDB
    // stub (its open is then spied like the probe's).
    vi.unstubAllGlobals()
    installFakeIndexedDB()
    const vaultOpenSpy = vi.spyOn(indexedDB, 'open')
    configureGritosCore({ appId: APP_ID, persistence: 'localStorage' })

    const session = await createFreshIdentity('zorro-bravo')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })

    // The DOM storage holds the §8.2 record — and the spy caught the write
    // on the localStorage instance specifically, with the vault open behind
    // it (the AES wrap). The probes bite: a zero-trace regression here
    // would fail the tests above, and a persistence leak in ephemeral mode
    // would fail them the same way.
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).not.toBeNull()
    const identityWrites = callsOn(setItemSpy, localStorage).filter(
      ([key]) => key === IDENTITY_STORAGE_KEY,
    )
    expect(identityWrites).toHaveLength(1)
    expect(String(identityWrites[0]?.[1])).toContain('"zorro-bravo"')
    expect(vaultOpenSpy).toHaveBeenCalledTimes(1)
    expect(loadIdentity()?.nickname).toBe('zorro-bravo')
  })
})

/** A fresh identity through the module's own creation path (memory-only in
 * ephemeral mode; the contrast test reuses it under the persisted mode). */
async function createFreshIdentity(nickname: string) {
  const keypair = await generateSessionKeypair()
  const rawPublicKey = await exportRawPublicKey(keypair.publicKey)
  return {
    identity: {
      nickname,
      fingerprint: await computeFingerprint(rawPublicKey),
      createdAt: Date.now(),
    },
    keypair,
    rawPublicKey,
  }
}
