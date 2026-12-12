import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore } from '../src/stores/useAppStore'
import { deriveRoomId, deriveSealedRoomId } from '../src/lib/crypto/hashes'
import {
  decryptRoomMessage,
  deriveRoomKey,
  deriveSealedRoomKey,
  encryptRoomMessage,
} from '../src/lib/crypto/roomKey'
import { createEnvelope, type Envelope } from '../src/lib/p2p/protocol'
import { ENCRYPTED_MESSAGE_PLACEHOLDER } from '../src/lib/rooms'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #294 (task 4) — the sealed-room join mode over the fake Trystero
 * mesh (the roomManagerPassword recipe: fake mesh + REAL PBKDF2/AES-GCM).
 * The manager under test plays peer B; the tests play peer A, sealing real
 * envelopes with `deriveSealedRoomKey` — the same §9.3 recipe, the
 * domain-separated sealed salt. Pins:
 *
 * - the sealed join derives the sealed-prefix swarm id and caches the
 *   sealed key on the SAME `connection.roomKey` slot as the password room,
 *   so chat seal/open, recovered history and the receive-path hardening all
 *   work for the sealed mode unchanged;
 * - cross-mode isolation: public, password and sealed joins of one name
 *   land in three disjoint swarms (an old build's bare-name join never
 *   meets the sealed swarm);
 * - the wrong-passphrase peer joins the same (public-discovery) swarm and
 *   sees placeholders + receipts but ZERO readable rows (acceptance
 *   criterion 2 end-to-end, exercising the task-2 hardening);
 * - `reconnectAll` re-derives the sealed key from the held passphrase;
 * - the pending-join dedupe key includes the mode;
 * - sealed joins purge the name from recents (the #31 discipline) and land
 *   no persistence.
 */

const PASSPHRASE = 'frase-fuera-de-banda'
const WRONG_PASSPHRASE = 'frase-equivocada'
const ROOM = 'sellada'

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  // Real timers: the seal/open paths chain Web Crypto (PBKDF2 600k + AES-GCM)
  // roundtrips that vitest fake timers do not pump; the debounced receipt
  // below waits real milliseconds (the roomManagerPassword recipe).
  fake = installFakeTrystero()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
})

function waitForReceiptDebounce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, manager.RECEIPT_DEBOUNCE_MS + 150))
}

function storedRoom(roomId: string) {
  const room = useAppStore.getState().rooms[roomId]
  if (room === undefined) throw new Error(`room ${roomId} not in store`)
  return room
}

/** Joins the manager (peer B) into `ROOM` in sealed mode. */
async function joinSealedB(passphrase: string = PASSPHRASE): Promise<{
  roomId: string
  room: ReturnType<typeof installFakeTrystero>['rooms'][number]
}> {
  const connection = await manager.joinRoom(ROOM, { mode: 'sealed', passphrase })
  return { roomId: connection.roomId, room: fake.rooms[fake.rooms.length - 1] }
}

/** Seals a chat envelope as remote peer A would (same name+passphrase). */
async function sealFromA(text: string, passphrase: string = PASSPHRASE): Promise<Envelope> {
  const key = await deriveSealedRoomKey(passphrase, ROOM)
  const sealed = await encryptRoomMessage(key, text)
  return createEnvelope({
    from: 'peer-a',
    nick: 'zorro-bravo',
    kind: 'chat',
    enc: true,
    iv: sealed.iv,
    body: sealed.payload,
  })
}

describe('sealed join mode (issue #294, task 4)', () => {
  it('derives the sealed-prefix swarm id and flags the store room sealed with hasPassword false', async () => {
    const { roomId } = await joinSealedB()
    expect(roomId).toBe(await deriveSealedRoomId(ROOM))
    // The manager dialed the sealed swarm: the fake saw exactly that hash.
    expect(fake.configs.map((entry) => entry.roomId)).toEqual([roomId])

    const storeRoom = storedRoom(roomId)
    expect(storeRoom.sealed).toBe(true)
    // hasPassword stays the §9.3/§9.4 password fact: false for sealed rooms
    // (the mode marker is `sealed`, never the password chrome).
    expect(storeRoom.hasPassword).toBe(false)
    expect(manager.getRoomConnection(roomId)?.hasPassword).toBe(false)
    expect(storeRoom.name).toBe(ROOM)
  })

  it('keeps public and password store rooms unflagged (sealed absent)', async () => {
    const publicJoin = await manager.joinRoom(ROOM)
    const passwordJoin = await manager.joinRoom(ROOM, PASSPHRASE)
    expect(storedRoom(publicJoin.roomId).sealed).toBeUndefined()
    expect(storedRoom(passwordJoin.roomId).sealed).toBeUndefined()
    expect(storedRoom(passwordJoin.roomId).hasPassword).toBe(true)
  })

  it('cross-mode isolation: public, password and sealed joins of one name land in three disjoint swarms', async () => {
    const publicJoin = await manager.joinRoom(ROOM)
    const passwordJoin = await manager.joinRoom(ROOM, PASSPHRASE)
    const sealedJoin = await joinSealedB()

    const ids = new Set([publicJoin.roomId, passwordJoin.roomId, sealedJoin.roomId])
    expect(ids.size).toBe(3)
    // Each join dialed EXACTLY its own branch's derivation: the bare-name
    // join (what an old build does with a sealed link's name) lands in the
    // empty public-branch swarm, never the sealed one.
    expect(fake.configs.map((entry) => entry.roomId)).toEqual([
      await deriveRoomId(ROOM),
      await deriveRoomId(ROOM, PASSPHRASE),
      await deriveSealedRoomId(ROOM),
    ])
    expect(sealedJoin.roomId).not.toBe(await deriveRoomId(ROOM))
    expect(sealedJoin.roomId).not.toBe(await deriveRoomId(ROOM, PASSPHRASE))
  })
})

describe('end-to-end sealed chat (fake mesh, real PBKDF2/AES-GCM)', () => {
  it('two sealed peers find each other: peer A seals, the manager opens, stores plaintext and receipts', async () => {
    const { roomId, room } = await joinSealedB()
    room.peerJoin('peer-a')
    const envelope = await sealFromA('mensaje sellado de a')
    room.receive('chat', envelope, 'peer-a')
    // The receive tail awaits the connection's key promise + AES-GCM; poll
    // instead of a fixed sleep so parallel PBKDF2 load cannot flake it.
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(1))

    expect(storedRoom(roomId).messages[0]).toMatchObject({
      id: envelope.id,
      authorId: 'peer-a',
      authorNick: 'zorro-bravo',
      text: 'mensaje sellado de a',
      encrypted: false,
      status: 'delivered',
      kind: 'user',
    })

    await waitForReceiptDebounce()
    const receipt = room.lastSend('receipt')
    expect(receipt.data).toEqual({ ids: [envelope.id] })
    expect(receipt.options).toEqual({ target: 'peer-a' })
  })

  it('the manager seals outgoing chat through the SAME roomKey slot (the wire opens with deriveSealedRoomKey)', async () => {
    const { roomId, room } = await joinSealedB()
    room.peerJoin('peer-a')
    const envelope = manager.sendChat(roomId, 'hola en sellada')
    // The first seal waits for the PBKDF2 derivation (~150 ms wall).
    await vi.waitFor(() => expect(room.action('chat').sends).toHaveLength(1))

    const wire = room.lastSend('chat').data as Envelope
    expect(wire.enc).toBe(true)
    expect(wire.id).toBe(envelope?.id)
    expect(wire.body).not.toBe('hola en sellada')
    // ONLY the sealed-key derivation opens it: the §9.3 password key of the
    // same (secret, name) pair can never (cross-mode key separation).
    const sealedKey = await deriveSealedRoomKey(PASSPHRASE, ROOM)
    await expect(
      decryptRoomMessage(sealedKey, { iv: wire.iv ?? '', payload: wire.body }),
    ).resolves.toBe('hola en sellada')
    const passwordKey = await deriveRoomKey(PASSPHRASE, ROOM)
    await expect(
      decryptRoomMessage(passwordKey, { iv: wire.iv ?? '', payload: wire.body }),
    ).rejects.toThrow()
  })

  it('recovered history rides the same key slot: sealed gossip opens into readable recovered rows', async () => {
    const { roomId, room } = await joinSealedB()
    room.peerJoin('peer-a')

    const first = await sealFromA('recuperado-uno')
    const second = await sealFromA('recuperado-dos')
    room.receive('hist', { batch: [first, second] }, 'peer-a')
    // The recovered append is an async tail over the real key derivation.
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(2))

    const messages = storedRoom(roomId).messages
    expect(messages.map((message) => message.text)).toEqual(['recuperado-uno', 'recuperado-dos'])
    expect(messages.every((message) => message.recovered && !message.encrypted)).toBe(true)
    // Replay-path silence: no receipts (✓✓ means LIVE delivery).
    expect(room.action('receipt').sends).toHaveLength(0)
  })
})

describe('wrong-passphrase swarm (acceptance criterion 2, end-to-end)', () => {
  it('a wrong-passphrase join lands in the SAME sealed swarm (discovery carries no secret)', async () => {
    const wrong = await manager.joinRoom(ROOM, { mode: 'sealed', passphrase: WRONG_PASSPHRASE })
    expect(wrong.roomId).toBe(await deriveSealedRoomId(ROOM))
    expect(wrong.hasPassword).toBe(false)
    expect(storedRoom(wrong.roomId).sealed).toBe(true)
  })

  it('a wrong-passphrase peer sees placeholders + receipts and ZERO readable rows', async () => {
    const { roomId, room } = await joinSealedB(WRONG_PASSPHRASE)
    room.peerJoin('peer-a')

    // Peer A (a correct-passphrase holder) seals two honest messages...
    const honest = [await sealFromA('honesto-uno'), await sealFromA('honesto-dos')]
    for (const envelope of honest) room.receive('chat', envelope, 'peer-a')
    // ...and a link-only stranger injects one PLAINTEXT row. The task-2
    // hardening (keyed rooms discard enc:false) does the binding: through
    // the sealed join, readable injection dies under §7.3 silence.
    const injected = createEnvelope({
      from: 'peer-a',
      nick: 'invasor',
      kind: 'chat',
      enc: false,
      body: 'texto plano inyectado',
    })
    room.receive('chat', injected, 'peer-a')
    // One honest message fails to open under the wrong key → one placeholder
    // per honest message (well inside PLACEHOLDER_RATE_CAP); nothing else.
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(2))

    const messages = storedRoom(roomId).messages
    // ZERO readable rows: every row is the placeholder, and neither the
    // honest plaintext nor the injected one exists anywhere in the store.
    expect(messages.every((m) => m.encrypted && m.text === ENCRYPTED_MESSAGE_PLACEHOLDER)).toBe(
      true,
    )
    const dumped = JSON.stringify(useAppStore.getState())
    expect(dumped).not.toContain('honesto-uno')
    expect(dumped).not.toContain('honesto-dos')
    expect(dumped).not.toContain('texto plano inyectado')

    // Transport honesty: the two failing seals are receipted (delivery, not
    // readability); the enc:false discard is silent — no receipt for it.
    await waitForReceiptDebounce()
    const receiptedIds = room
      .action('receipt')
      .sends.flatMap((send) => (send.data as { ids: string[] }).ids)
    expect(new Set(receiptedIds)).toEqual(new Set(honest.map((envelope) => envelope.id)))
  })
})

describe('reconnectAll and teardown (RF-05/RF-07, the password custody pattern)', () => {
  it('reconnectAll re-derives the sealed key from the held passphrase: leave/rejoin keeps the room sealed and readable', async () => {
    const first = await joinSealedB()
    first.room.peerJoin('peer-a')

    // Network settings change, then the RF-07 "Reconnect all" path.
    const { useSettingsStore } = await import('../src/stores/useSettingsStore')
    useSettingsStore.getState().setSettings({ trackers: ['wss://nuevo.example'] })
    await manager.reconnectAll()

    // The room was left and re-joined through a fresh Trystero room with the
    // new config, into the SAME sealed swarm.
    expect(first.room.leave).toHaveBeenCalledTimes(1)
    const rejoined = fake.rooms[fake.rooms.length - 1]
    expect(fake.configs[fake.configs.length - 1]?.roomId).toBe(first.roomId)
    expect(manager.getRoomConnection(first.roomId)?.hasPassword).toBe(false)
    expect(storedRoom(first.roomId).sealed).toBe(true)

    // The held passphrase survived the reconnect: outgoing chat is still
    // sealed with the key derived from the SAME passphrase.
    rejoined.peerJoin('peer-a')
    manager.sendChat(first.roomId, 'tras reconectar')
    await vi.waitFor(() => expect(rejoined.action('chat').sends).toHaveLength(1))
    const wire = rejoined.lastSend('chat').data as Envelope
    expect(wire.enc).toBe(true)
    const sealedKey = await deriveSealedRoomKey(PASSPHRASE, ROOM)
    await expect(
      decryptRoomMessage(sealedKey, { iv: wire.iv ?? '', payload: wire.body }),
    ).resolves.toBe('tras reconectar')

    // ...and inbound honest traffic still opens (receive direction too).
    const inbound = await sealFromA('entrada tras reconectar')
    rejoined.receive('chat', inbound, 'peer-a')
    await vi.waitFor(() =>
      expect(
        storedRoom(first.roomId).messages.some(
          (message) => message.text === 'entrada tras reconectar',
        ),
      ).toBe(true),
    )
  })

  it('leaveRoom discards the key and the room record; rejoining re-derives from the passphrase', async () => {
    const first = await joinSealedB()
    await manager.leaveRoom(first.roomId)
    expect(manager.getRoomConnection(first.roomId)).toBeUndefined()
    expect(useAppStore.getState().rooms[first.roomId]).toBeUndefined()

    const second = await manager.joinRoom(ROOM, { mode: 'sealed', passphrase: PASSPHRASE })
    expect(second.roomId).toBe(first.roomId)
    const room = fake.rooms[fake.rooms.length - 1]
    room.peerJoin('peer-a')
    manager.sendChat(second.roomId, 'tras volver a entrar')
    await vi.waitFor(() => expect(room.action('chat').sends).toHaveLength(1))
    const wire = room.lastSend('chat').data as Envelope
    expect(wire.enc).toBe(true)
    const sealedKey = await deriveSealedRoomKey(PASSPHRASE, ROOM)
    await expect(
      decryptRoomMessage(sealedKey, { iv: wire.iv ?? '', payload: wire.body }),
    ).resolves.toBe('tras volver a entrar')
  })
})

describe('pending-join dedupe (the key includes the mode)', () => {
  it('a sealed and a public join of the same name in flight are DISTINCT joins', async () => {
    // Called back-to-back synchronously: both land in pendingJoins before
    // either settles, so the distinct promise objects prove the dedupe
    // decision (and each join dialed its own swarm).
    const publicJoin = manager.joinRoom(ROOM)
    const sealedJoin = manager.joinRoom(ROOM, { mode: 'sealed', passphrase: PASSPHRASE })
    expect(publicJoin).not.toBe(sealedJoin)
    const [publicConnection, sealedConnection] = await Promise.all([publicJoin, sealedJoin])
    expect(publicConnection.roomId).toBe(await deriveRoomId(ROOM))
    expect(sealedConnection.roomId).toBe(await deriveSealedRoomId(ROOM))
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(2)
  })

  it('concurrent identical sealed joins share one, as do two public ones', () => {
    const sealedFirst = manager.joinRoom(ROOM, { mode: 'sealed', passphrase: PASSPHRASE })
    const sealedSecond = manager.joinRoom(ROOM, { mode: 'sealed', passphrase: PASSPHRASE })
    expect(sealedFirst).toBe(sealedSecond)
    const publicFirst = manager.joinRoom('otra')
    const publicSecond = manager.joinRoom('otra')
    expect(publicFirst).toBe(publicSecond)
    // A different passphrase is a different in-flight sealed join.
    const otherSealed = manager.joinRoom(ROOM, { mode: 'sealed', passphrase: 'otra-frase' })
    expect(otherSealed).not.toBe(sealedFirst)
    return Promise.all([sealedFirst, publicFirst, otherSealed])
  })
})

describe('recents (issue #31, inherited verbatim)', () => {
  it('a sealed join records nothing and purges a recents entry recorded earlier with the same name', async () => {
    useAppStore.getState().setRecentRooms([ROOM, 'lobby'])
    const { roomId } = await joinSealedB()
    expect(useAppStore.getState().recentRooms).toEqual(['lobby'])
    // The room itself stays active in the store (sidebar "Active").
    expect(storedRoom(roomId)).toMatchObject({ name: ROOM, sealed: true })
  })

  it('the room record never exposes the passphrase through the store state', async () => {
    await joinSealedB()
    const dumped = JSON.stringify(useAppStore.getState())
    expect(dumped).not.toContain(PASSPHRASE)
    expect(dumped).toContain('"sealed":true')
  })
})

describe('empty passphrase (manager-level decision, pinned)', () => {
  it('an empty passphrase joins honestly: the sealed swarm, keyed, distinct from the public swarm', async () => {
    // The password path accepts the empty password as a weak-but-real
    // secret; the sealed path mirrors it: the join succeeds into the sealed
    // swarm with a key derived from ''. Task 5's UI prevents the empty
    // passphrase BEFORE joining; the manager itself stays honest.
    const empty = await manager.joinRoom(ROOM, { mode: 'sealed', passphrase: '' })
    expect(empty.roomId).toBe(await deriveSealedRoomId(ROOM))
    expect(storedRoom(empty.roomId).sealed).toBe(true)

    const room = fake.rooms[fake.rooms.length - 1]
    room.peerJoin('peer-a')
    manager.sendChat(empty.roomId, 'con frase vacía')
    await vi.waitFor(() => expect(room.action('chat').sends).toHaveLength(1))
    const wire = room.lastSend('chat').data as Envelope
    expect(wire.enc).toBe(true)
    // Sealed with the ''-derived sealed key — and a same-name PUBLIC join
    // still cannot read it (different swarm) nor could it decrypt: the
    // public room never holds any key at all.
    const emptyKey = await deriveSealedRoomKey('', ROOM)
    await expect(
      decryptRoomMessage(emptyKey, { iv: wire.iv ?? '', payload: wire.body }),
    ).resolves.toBe('con frase vacía')

    // The public swarm of the same name remains a DIFFERENT room.
    const publicJoin = await manager.joinRoom(ROOM)
    expect(publicJoin.roomId).not.toBe(empty.roomId)
    expect(storedRoom(publicJoin.roomId).sealed).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Issue #405 (task 4) — the local-only `Message.sealed` badge: the
// sealed-room half. The sealed join's mode branch decides at append time,
// so every opened row (received, own echo) rides `sealed: true` exactly
// like the password room's; the placeholder rule is shared with the
// password suite (tests/roomManagerPassword.test.ts covers it).
// ---------------------------------------------------------------------------

describe('issue #405 (task 4) — sealed-room rows arrive sealed', () => {
  it('a received chat opened with the sealed key is sealed: true', async () => {
    const { roomId, room } = await joinSealedB()
    room.peerJoin('peer-a')

    room.receive('chat', await sealFromA('sellado de a'), 'peer-a')
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(1))

    const row = storedRoom(roomId).messages[0]
    expect(row?.sealed).toBe(true)
    expect(row?.encrypted).toBe(false)
  })

  it('the own echo of a sealed send is sealed: true', async () => {
    const { roomId, room } = await joinSealedB()
    room.peerJoin('peer-a')

    const envelope = manager.sendChat(roomId, 'sellado propio')
    const own = storedRoom(roomId).messages.find((message) => message.authorId === 'self')
    expect(own?.id).toBe(envelope?.id)
    expect(own?.sealed).toBe(true)
    expect(own?.encrypted).toBe(false)
  })
})
