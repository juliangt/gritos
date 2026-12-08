// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearGritosStorage, PANIC_STORAGE_KEYS, panicWipe } from '../src/lib/panic'
import * as manager from '../src/lib/p2p/roomManager'
import {
  createSessionIdentity,
  exportIdentityJwks,
  IDENTITY_STORAGE_KEY,
  persistIdentity,
} from '../src/lib/crypto/identity'
import { resetKeyVaultForTests, wipeKeyVault, wrapPrivateKey } from '../src/lib/crypto/keyVault'
import { installFakeIndexedDB, type FakeIndexedDBHandle } from './fakeIndexedDB'
import { ROOMS_STORAGE_KEY } from '../src/lib/recentRooms'
import { pinTofuFingerprint, TOFU_STORAGE_KEY } from '../src/lib/tofu'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'
import { UI_STORAGE_KEY, useUiStore } from '../src/stores/useUiStore'
import { INITIAL_APP_STATE, useAppStore, type Identity, type Room } from '../src/stores/useAppStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * RF-08 — panic wipe: every WebRTC connection aborted, the FIVE documented
 * `gritos:*` keys (spec §8.2) removed (plus stray `gritos:*` defensively),
 * the IndexedDB key vault cleared (issue #24), the transport identity record
 * cleared too (issue #154), in-memory stores reset, and the app reloads —
 * only AFTER the IndexedDB clears completed (awaited under a hard deadline).
 * Keys outside the app namespace are never touched.
 */

/** The test env's appId (vite.config.ts `test.env`), the identity DB key. */
const TEST_APP_ID = 'gritos-app-v1'
/** The IndexedDB database/store the transport library persists under. */
const TRANSPORT_IDENTITY_DB = 'trystero_identity_v1'
const TRANSPORT_IDENTITY_STORE = 'identities'

/**
 * Seeds a transport identity record exactly the way the library's
 * `identity: 'local'` mode (earlier builds, issue #142) would have: one
 * record in `trystero_identity_v1` → `identities`, keyed by the appId.
 */
async function seedTransportIdentity(fakeDb: FakeIndexedDBHandle): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(TRANSPORT_IDENTITY_DB, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(TRANSPORT_IDENTITY_STORE)) {
        request.result.createObjectStore(TRANSPORT_IDENTITY_STORE)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('fake open failed'))
  })
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(TRANSPORT_IDENTITY_STORE, 'readwrite')
    const put = tx
      .objectStore(TRANSPORT_IDENTITY_STORE)
      .put({ userId: 'stable-user-id', signPubJwk: { crv: 'P-256' }, privateKey: 'secret' }, TEST_APP_ID)
    put.onsuccess = () => resolve()
    put.onerror = () => reject(put.error ?? new Error('fake put failed'))
  })
  db.close()
  expect(
    fakeDb.databases.get(TRANSPORT_IDENTITY_DB)?.get(TRANSPORT_IDENTITY_STORE)?.has(TEST_APP_ID),
  ).toBe(true)
}

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  localStorage.clear()
  resetKeyVaultForTests()
  fake = installFakeTrystero()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  resetKeyVaultForTests()
  vi.unstubAllGlobals()
  localStorage.clear()
})

async function seedActiveSession(): Promise<void> {
  // A real post-onboarding session: the identity was persisted with its JWKs.
  const session = await createSessionIdentity('zorro-bravo')
  const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
  await persistIdentity({
    nickname: 'zorro-bravo',
    fingerprint: session.identity.fingerprint,
    createdAt: session.identity.createdAt,
    pubJwk,
    privJwk,
  })

  // Two live rooms through the manager (recents written on join).
  await manager.joinRoom('lobby')
  await manager.joinRoom('dev')
  fake.rooms[0]?.peerJoin('peer-1')
  // Issue #301 — an outage latched at wipe time: the browser fired `offline`
  // over the live session and every active room rides it out with the
  // `netRecovering` latch set (its heuristic disarmed). The wipe must leave
  // no recovering latch behind — asserted via `rooms: {}` after panicWipe.
  for (const roomId of Object.keys(useAppStore.getState().rooms)) {
    useAppStore.getState().setRoomNetRecovering(roomId, true)
  }
  for (const room of Object.values(useAppStore.getState().rooms)) {
    expect(room.netRecovering).toBe(true)
  }
  // Issue #22 — a fingerprint pinned in a previous encounter (TOFU).
  pinTofuFingerprint('peer-1', 'A31F 09BC 77D2 4E5A')
  // Issue #298 — a DM channel holding an own row already surfaced as
  // unconfirmed (the receipt-window cue's pending state): the wipe resets
  // the whole app store below, so the flagged row dies with its channel —
  // asserted via `dms: {}` / `manualDms: {}` after panicWipe.
  useAppStore.getState().ensureDmChannel('peer-1', 'luna-cauta', null)
  useAppStore.getState().appendDmMessage('peer-1', {
    id: 'dm-own',
    roomId: 'dm:peer-1',
    authorId: 'self',
    authorNick: 'zorro-bravo',
    text: 'hola',
    ts: Date.now(),
    encrypted: false,
    status: 'sent',
    kind: 'user',
    receiptUnconfirmed: true,
  })
  // Issue #97 (spec §12.2) — a manual peer pin rides the SAME flat
  // gritos:tofu map under the reserved `manual:` prefix; no sixth key.
  pinTofuFingerprint('manual:A31F09BC77D24E5A51C0FFEE12345678', 'A31F 09BC 77D2 4E5A')

  // A changed setting and a collapsed sidebar. Issue #102 — the
  // history-gossip consent rides `gritos:settings`, so the panic wipes it
  // with the rest of the record.
  useSettingsStore.getState().setSettings({ theme: 'dark', maxActiveRooms: 6, shareHistory: true })
  useUiStore.getState().setSidebarCollapsed(true)

  // Every documented key exists at this point.
  for (const key of PANIC_STORAGE_KEYS) {
    expect(localStorage.getItem(key)).not.toBeNull()
  }
  // Plus a stray key inside the namespace and one outside it.
  localStorage.setItem('gritos:legacy-future-key', '{"x":1}')
  localStorage.setItem('other-app:data', 'keep-me')
}

describe('panicWipe (RF-08)', () => {
  it('aborts connections, resets the stores and empties gritos:* storage', async () => {
    await seedActiveSession()
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    await panicWipe()

    // No live rooms left and the app state is pristine.
    expect(manager.getActiveRoomCount()).toBe(0)
    expect(fake.rooms[0]?.leave).toHaveBeenCalled()
    expect(fake.rooms[1]?.leave).toHaveBeenCalled()
    expect(useAppStore.getState()).toEqual(
      expect.objectContaining({
        identity: null,
        rooms: {},
        dms: {},
        // Issue #97 — manual channels are memory-only: the panic leaves none.
        manualDms: {},
        recentRooms: [],
        activeView: null,
      }),
    )
    expect(useSettingsStore.getState().settings).toEqual(
      expect.objectContaining({
        theme: 'system',
        maxActiveRooms: 4,
        notifications: false,
        // Issue #102 — the consent flag is back to silence after the wipe.
        shareHistory: false,
      }),
    )
    expect(useUiStore.getState().sidebarCollapsed).toBe(false)

    // localStorage: ONLY the foreign key survives.
    const remaining = Object.keys(localStorage)
    expect(remaining).toEqual(['other-app:data'])

    // The app reloads into the clean onboarding.
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('the reload lands the app in the first-visit state (no identity anywhere)', async () => {
    await seedActiveSession()
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    await panicWipe()

    expect(reload).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().identity).toBeNull()
    expect(manager.getSessionIdentity()).toBeNull()
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(ROOMS_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(UI_STORAGE_KEY)).toBeNull()
    // Issue #22 — the TOFU pins die with the rest of the session (the
    // issue #97 `manual:` pins ride inside the same map: same wipe).
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBeNull()
  })

  it('can skip the reload (tests drive the wipe without navigation)', async () => {
    await seedActiveSession()
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    await panicWipe({ reload: false })

    expect(reload).not.toHaveBeenCalled()
    expect(Object.keys(localStorage)).toEqual(['other-app:data'])
  })

  it('the wipe clears the persisted mute list riding in gritos:settings (issue #95)', async () => {
    await seedActiveSession()
    const store = useSettingsStore.getState()
    expect(store.muteFingerprint('A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678', 'molesto')).toBe(true)
    expect(store.muteFingerprint('BBBB CCCC DDDD EEEE FFFF 0000 1111 2222', 'troll')).toBe(true)
    // No sixth key: the mute list rides inside the settings record.
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string)).toMatchObject({
      mutedFingerprints: ['A31F09BC77D24E5A51C0FFEE12345678', 'BBBBCCCCDDDDEEEEFFFF000011112222'],
    })

    const reload = vi.fn()
    vi.stubGlobal('location', { reload })
    await panicWipe({ reload: false })

    // Back to the documented defaults, in memory and on disk.
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([])
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()
  })

  it('wipes seeded room and DM drawing boards to null and creates no extra gritos:* storage key (issue #300)', async () => {
    await seedActiveSession()
    const keysBeforeDraw = Object.keys(localStorage).sort()
    const roomId = Object.keys(useAppStore.getState().rooms)[0] as string
    const peerId = 'peer-dm-board'
    const stroke = {
      id: 'stroke-panic-1',
      seq: 1,
      tool: 'pen' as const,
      color: 0,
      size: 4 as const,
      pts: [100, 100, 200, 200],
      done: true,
    }
    expect(manager.sendDrawOp(roomId, { kind: 'draw', stroke })).toBe(true)
    expect(manager.sendDmDrawOp(peerId, { kind: 'draw', stroke })).toBe(true)
    expect(manager.getBoardSnapshot(roomId)?.strokes).toHaveLength(1)
    expect(manager.getDmBoardSnapshot(peerId)?.strokes).toHaveLength(1)

    // Memory-only: drawing never adds a new gritos:* storage key.
    expect(Object.keys(localStorage).sort()).toEqual(keysBeforeDraw)

    await panicWipe({ reload: false })

    expect(manager.getBoardSnapshot(roomId)).toBeNull()
    expect(manager.getDmBoardSnapshot(peerId)).toBeNull()
    expect(Object.keys(localStorage)).toEqual(['other-app:data'])
  })

  it('never touches keys outside the gritos: namespace', () => {
    localStorage.setItem('other-app:data', 'keep-me')
    localStorage.setItem('gritos:identity', '{"nickname":"zorro-bravo"}')
    localStorage.setItem('gritos:settings', '{"theme":"dark"}')

    clearGritosStorage()

    expect(localStorage.getItem('other-app:data')).toBe('keep-me')
    expect(localStorage.getItem('gritos:identity')).toBeNull()
    expect(localStorage.getItem('gritos:settings')).toBeNull()
  })
})

describe('IndexedDB key vault wipe (RF-08, issue #24)', () => {
  it('never throws where IndexedDB does not exist (plain jsdom)', async () => {
    // jsdom ships no indexedDB: the vault wipe is a silent no-op and the
    // panic flow (which awaits it under the deadline) keeps working — the
    // panicWipe suites above run in exactly this environment.
    await expect(wipeKeyVault()).resolves.toBeUndefined()
  })

  it('panicWipe clears the wrapping key along with the localStorage keys', async () => {
    const fakeDb = installFakeIndexedDB()
    // Seed a wrapping key + envelope through the vault itself.
    await wrapPrivateKey('{"kty":"EC","d":"secret"}')
    expect(fakeDb.databases.get('gritos')?.get('keys')?.has('identity-wrap')).toBe(true)
    await seedActiveSession()
    vi.stubGlobal('location', { reload: vi.fn() })

    await panicWipe()

    // Awaited since issue #154: no async tail to wait for.
    expect(fakeDb.databases.get('gritos')?.get('keys')?.size ?? 0).toBe(0)
    expect(Object.keys(localStorage)).toEqual(['other-app:data'])
  })

  it('wipeKeyVault clears the vault without a full panic', async () => {
    const fakeDb = installFakeIndexedDB()
    await wrapPrivateKey('{"kty":"EC","d":"secret"}')
    expect(fakeDb.databases.get('gritos')?.get('keys')?.size).toBe(1)

    await wipeKeyVault()

    expect(fakeDb.databases.get('gritos')?.get('keys')?.size).toBe(0)
  })
})

describe('transport identity wipe (RF-08 × issue #154)', () => {
  it('clearTransportIdentity deletes the persisted record for the appId', async () => {
    const fakeDb = installFakeIndexedDB()
    await seedTransportIdentity(fakeDb)

    await manager.clearTransportIdentity()

    expect(
      fakeDb.databases.get(TRANSPORT_IDENTITY_DB)?.get(TRANSPORT_IDENTITY_STORE)?.has(TEST_APP_ID),
    ).toBe(false)
  })

  it('never throws where IndexedDB does not exist (plain jsdom)', async () => {
    await expect(manager.clearTransportIdentity()).resolves.toBeUndefined()
  })

  it('panicWipe leaves no trystero_identity_v1 record, and the clears complete before the reload', async () => {
    const fakeDb = installFakeIndexedDB()
    // A vault record AND a persisted transport identity: both must be gone
    // by the time the document goes away.
    await wrapPrivateKey('{"kty":"EC","d":"secret"}')
    await seedTransportIdentity(fakeDb)
    await seedActiveSession()

    const events: string[] = []
    const stateAtReload: { vaultRecords: number; identityRecord: unknown } = {
      vaultRecords: -1,
      identityRecord: null,
    }
    vi.stubGlobal('location', {
      reload: vi.fn(() => {
        events.push('reload')
        stateAtReload.vaultRecords = fakeDb.databases.get('gritos')?.get('keys')?.size ?? -1
        stateAtReload.identityRecord = fakeDb.databases
          .get(TRANSPORT_IDENTITY_DB)
          ?.get(TRANSPORT_IDENTITY_STORE)?.get(TEST_APP_ID)
      }),
    })

    await panicWipe()
    events.push('after-panicWipe-returned')

    // The old fire-and-forget order was ["reload",
    // "after-panicWipe-returned"] with the records still on disk — the wipe
    // now completes the clears BEFORE the reload fires.
    expect(events).toEqual(['reload', 'after-panicWipe-returned'])
    expect(stateAtReload.vaultRecords).toBe(0)
    expect(stateAtReload.identityRecord).toBeUndefined()
    expect(
      fakeDb.databases.get(TRANSPORT_IDENTITY_DB)?.get(TRANSPORT_IDENTITY_STORE)?.has(TEST_APP_ID),
    ).toBe(false)
    expect(Object.keys(localStorage)).toEqual(['other-app:data'])
  })

  it('the wipe still reloads when the IndexedDB clears hang (deadline path)', async () => {
    // An IndexedDB whose `open` request NEVER settles: both clears would
    // hang forever without the hard deadline.
    const neverSettling = (): IDBRequest<IDBDatabase> => {
      const request = {
        result: undefined as unknown as IDBDatabase,
        error: null,
        onsuccess: null,
        onerror: null,
        onupgradeneeded: null,
        onblocked: null,
      }
      return request as unknown as IDBRequest<IDBDatabase>
    }
    vi.stubGlobal('indexedDB', { open: () => neverSettling() })
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    await panicWipe({ wipeDeadlineMs: 20 })

    expect(reload).toHaveBeenCalledTimes(1)
  })
})

describe('post-wipe bootstrap shape (spec §8.1 store fields)', () => {
  it('the reset store equals INITIAL_APP_STATE key for key', async () => {
    await seedActiveSession()
    vi.stubGlobal('location', { reload: vi.fn() })

    const room: Room = {
      id: 'r1',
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
    }
    const identity: Identity = { nickname: 'x', fingerprint: 'fp', createdAt: 1 }
    useAppStore.setState({ rooms: { r1: room }, identity, activeView: { kind: 'room', id: 'r1' } })

    await panicWipe()

    expect(useAppStore.getState()).toMatchObject(INITIAL_APP_STATE)
  })
})
