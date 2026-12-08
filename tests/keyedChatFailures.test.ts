import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore } from '../src/stores/useAppStore'
import {
  decryptRoomMessage,
  deriveRoomKey,
  deriveSealedRoomKey,
  encryptRoomMessage,
} from '../src/lib/crypto/roomKey'
import { createEnvelope, type Envelope } from '../src/lib/p2p/protocol'
import { ENCRYPTED_MESSAGE_PLACEHOLDER } from '../src/lib/rooms'
import { installFakeTrystero, type FakeTrysteroRoom } from './fakeTrystero'

/**
 * Issue #303 (task 2) — no silent-failure path remains in the keyed
 * send/receive/history chain. Exercises all five keyed paths in roomManager:
 *
 * - join-time roomKey derivation failure;
 * - live keyed sendChat sealing failure (and non-poisoned sendChain recovery);
 * - keyed sendHistory re-seal failure;
 * - live keyed decryptChatEnvelope (key unavailable vs unexpected crypto error
 *   vs expected wrong-key / malformed-payload errors);
 * - recovered history acceptRecoveredEnvelopes (key unavailable vs unexpected
 *   crypto error vs expected wrong-key errors).
 *
 * Every logged error must also avoid leaking passwords, passphrases, room
 * names, or message plaintext.
 */

const ROOM = 'secret-room-303'
const PASSWORD = 'super-secret-password'
const PASSPHRASE = 'out-of-band-passphrase'
const WRONG_PASSPHRASE = 'wrong-passphrase'

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  // Real timers: PBKDF2 / AES-GCM tails and debounced receipts need real ticks.
  fake = installFakeTrystero()
})

afterEach(() => {
  vi.restoreAllMocks()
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

async function joinPasswordRoom(): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const connection = await manager.joinRoom(ROOM, PASSWORD)
  return { roomId: connection.roomId, room: fake.rooms[fake.rooms.length - 1] }
}

async function joinSealedRoom(
  passphrase: string = PASSPHRASE,
): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const connection = await manager.joinRoom(ROOM, { mode: 'sealed', passphrase })
  return { roomId: connection.roomId, room: fake.rooms[fake.rooms.length - 1] }
}

async function sealPasswordEnvelope(text: string): Promise<Envelope> {
  const key = await deriveRoomKey(PASSWORD, ROOM)
  const sealed = await encryptRoomMessage(key, text)
  return createEnvelope({
    from: 'peer-a',
    nick: 'peer-alpha',
    kind: 'chat',
    enc: true,
    iv: sealed.iv,
    body: sealed.payload,
  })
}

async function sealSealedEnvelope(
  text: string,
  passphrase: string = PASSPHRASE,
): Promise<Envelope> {
  const key = await deriveSealedRoomKey(passphrase, ROOM)
  const sealed = await encryptRoomMessage(key, text)
  return createEnvelope({
    from: 'peer-a',
    nick: 'peer-alpha',
    kind: 'chat',
    enc: true,
    iv: sealed.iv,
    body: sealed.payload,
  })
}

function formatErrorCalls(spy: ReturnType<typeof vi.spyOn>): string {
  return spy.mock.calls
    .flat()
    .map((arg: unknown) => (arg instanceof Error ? `${arg.name}: ${arg.message}` : String(arg)))
    .join(' | ')
}

describe('keyed chat send failures (issue #303, task 2)', () => {
  it('surfaces encrypt failure via console.error, sends nothing on wire, and does not poison sendChain', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await joinPasswordRoom()
    room.peerJoin('peer-a')

    const blinkError = new TypeError('AeadParams: additionalData: Not a BufferSource')
    const encryptSpy = vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValueOnce(blinkError)

    const failedPlaintext = 'sensitive-first-message'
    manager.sendChat(roomId, failedPlaintext)
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledTimes(1))

    expect(errorSpy).toHaveBeenCalledWith(
      '[gritos] keyed chat seal failed; message not sent:',
      blinkError,
    )
    // Never log passwords, room names, or plaintext.
    const logged = formatErrorCalls(errorSpy)
    expect(logged).not.toContain(PASSWORD)
    expect(logged).not.toContain(ROOM)
    expect(logged).not.toContain(failedPlaintext)

    // Nothing left on the wire for the failed message.
    expect(room.action('chat').sends).toHaveLength(0)

    // Restoring encrypt lets subsequent sends seal and deliver normally.
    encryptSpy.mockRestore()
    const recoveredPlaintext = 'second-message-after-recovery'
    const second = manager.sendChat(roomId, recoveredPlaintext)
    await vi.waitFor(() => expect(room.action('chat').sends).toHaveLength(1))

    const wire = room.lastSend('chat').data as Envelope
    expect(wire.enc).toBe(true)
    expect(wire.id).toBe(second?.id)
    const key = await deriveRoomKey(PASSWORD, ROOM)
    await expect(
      decryptRoomMessage(key, { iv: wire.iv ?? '', payload: wire.body }),
    ).resolves.toBe(recoveredPlaintext)
    expect(errorSpy).toHaveBeenCalledTimes(1)
  })

  it('surfaces encrypt failure in a sealed room too and recovers on the next send', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await joinSealedRoom()
    room.peerJoin('peer-a')

    const blinkError = new TypeError('AeadParams: additionalData: Not a BufferSource')
    const encryptSpy = vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValueOnce(blinkError)

    manager.sendChat(roomId, 'sealed-secret-body')
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledTimes(1))

    expect(errorSpy).toHaveBeenCalledWith(
      '[gritos] keyed chat seal failed; message not sent:',
      blinkError,
    )
    const logged = formatErrorCalls(errorSpy)
    expect(logged).not.toContain(PASSPHRASE)
    expect(logged).not.toContain(ROOM)
    expect(logged).not.toContain('sealed-secret-body')
    expect(room.action('chat').sends).toHaveLength(0)

    encryptSpy.mockRestore()
    manager.sendChat(roomId, 'sealed-next-message')
    await vi.waitFor(() => expect(room.action('chat').sends).toHaveLength(1))
    const wire = room.lastSend('chat').data as Envelope
    const key = await deriveSealedRoomKey(PASSPHRASE, ROOM)
    await expect(
      decryptRoomMessage(key, { iv: wire.iv ?? '', payload: wire.body }),
    ).resolves.toBe('sealed-next-message')
  })
})

describe('key derivation failures at join time (issue #303, task 2)', () => {
  it('surfaces deriveKey rejection on join and on subsequent send, receive, and history paths', async () => {
    // Pre-seal envelopes before mocking deriveKey so peer A has real wire payloads.
    const incomingLive = await sealSealedEnvelope('live-from-peer-a')
    const incomingRecovered = await sealSealedEnvelope('recovered-from-peer-a')

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Deliberately reject with OperationError to prove decrypt paths treat a
    // failed roomKey promise as a key-unavailable error rather than an expected
    // wrong-key decrypt failure.
    const deriveError = new DOMException('PBKDF2 derivation failed', 'OperationError')
    vi.spyOn(crypto.subtle, 'deriveKey').mockRejectedValue(deriveError)

    const { roomId, room } = await joinSealedRoom()
    room.peerJoin('peer-a')

    // 1. Join-time derivation rejection surfaces immediately.
    await vi.waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith('[gritos] room key derivation failed:', deriveError),
    )
    const joinLogged = formatErrorCalls(errorSpy)
    expect(joinLogged).not.toContain(PASSPHRASE)
    expect(joinLogged).not.toContain(ROOM)

    // 2. Subsequent sendChat surfaces failure and sends nothing on the wire.
    errorSpy.mockClear()
    manager.sendChat(roomId, 'blocked-by-broken-key')
    await vi.waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith(
        '[gritos] keyed chat seal failed; message not sent:',
        deriveError,
      ),
    )
    expect(room.action('chat').sends).toHaveLength(0)

    // 3. Subsequent live encrypted receive surfaces key unavailability, renders
    //    the placeholder, and still emits a receipt.
    errorSpy.mockClear()
    room.receive('chat', incomingLive, 'peer-a')
    await vi.waitFor(() =>
      expect(
        storedRoom(roomId).messages.some((message) => message.id === incomingLive.id),
      ).toBe(true),
    )
    expect(errorSpy).toHaveBeenCalledWith(
      '[gritos] keyed chat decrypt failed: room key unavailable:',
      deriveError,
    )
    expect(
      storedRoom(roomId).messages.find((message) => message.id === incomingLive.id),
    ).toMatchObject({
      text: ENCRYPTED_MESSAGE_PLACEHOLDER,
      encrypted: true,
    })
    await waitForReceiptDebounce()
    expect(room.lastSend('receipt').data).toEqual({ ids: [incomingLive.id] })

    // 4. Subsequent recovered history surfaces key unavailability and renders
    //    the placeholder row.
    errorSpy.mockClear()
    room.receive('hist', { batch: [incomingRecovered] }, 'peer-a')
    await vi.waitFor(() =>
      expect(
        storedRoom(roomId).messages.some((message) => message.id === incomingRecovered.id),
      ).toBe(true),
    )
    expect(errorSpy).toHaveBeenCalledWith(
      '[gritos] recovered history decrypt failed: room key unavailable:',
      deriveError,
    )
    expect(
      storedRoom(roomId).messages.find((message) => message.id === incomingRecovered.id),
    ).toMatchObject({
      text: ENCRYPTED_MESSAGE_PLACEHOLDER,
      encrypted: true,
      recovered: true,
    })

    // 5. Subsequent sendHistory surfaces failure and returns 0.
    errorSpy.mockClear()
    const historyEnvelope = createEnvelope({
      from: 'self',
      nick: 'local-peer',
      kind: 'chat',
      enc: false,
      body: 'history-body',
    })
    expect(await manager.sendHistory(roomId, [historyEnvelope])).toBe(0)
    expect(errorSpy).toHaveBeenCalledWith('[gritos] keyed history re-seal failed:', deriveError)
    expect(room.action('hist').sends).toHaveLength(0)
  })
})

describe('keyed decrypt error classification (issue #303, task 2)', () => {
  it('surfaces unexpected TypeError in decryptChatEnvelope while keeping placeholder and receipt', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await joinPasswordRoom()
    room.peerJoin('peer-a')

    const envelope = await sealPasswordEnvelope('plaintext-never-logged')
    const blinkError = new TypeError('AeadParams: additionalData: Not a BufferSource')
    vi.spyOn(crypto.subtle, 'decrypt').mockRejectedValueOnce(blinkError)

    room.receive('chat', envelope, 'peer-a')
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(1))

    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(errorSpy).toHaveBeenCalledWith(
      '[gritos] unexpected keyed chat decrypt failure:',
      blinkError,
    )
    const logged = formatErrorCalls(errorSpy)
    expect(logged).not.toContain(PASSWORD)
    expect(logged).not.toContain(ROOM)
    expect(logged).not.toContain('plaintext-never-logged')

    expect(storedRoom(roomId).messages[0]).toMatchObject({
      id: envelope.id,
      text: ENCRYPTED_MESSAGE_PLACEHOLDER,
      encrypted: true,
    })
    await waitForReceiptDebounce()
    expect(room.lastSend('receipt').data).toEqual({ ids: [envelope.id] })
  })

  it('surfaces unexpected DOMException (e.g. NotSupportedError) in decryptChatEnvelope', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await joinSealedRoom()
    room.peerJoin('peer-a')

    const envelope = await sealSealedEnvelope('sealed-payload')
    const unsupportedError = new DOMException('Algorithm not supported', 'NotSupportedError')
    vi.spyOn(crypto.subtle, 'decrypt').mockRejectedValueOnce(unsupportedError)

    room.receive('chat', envelope, 'peer-a')
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(1))

    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(errorSpy).toHaveBeenCalledWith(
      '[gritos] unexpected keyed chat decrypt failure:',
      unsupportedError,
    )
    expect(storedRoom(roomId).messages[0]).toMatchObject({
      id: envelope.id,
      text: ENCRYPTED_MESSAGE_PLACEHOLDER,
      encrypted: true,
    })
  })

  it('does NOT log console.error on ordinary wrong-key OperationError in a sealed room', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await joinSealedRoom(WRONG_PASSPHRASE)
    room.peerJoin('peer-a')

    const envelope = await sealSealedEnvelope('only-for-right-passphrase', PASSPHRASE)
    room.receive('chat', envelope, 'peer-a')
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(1))

    expect(storedRoom(roomId).messages[0]).toMatchObject({
      id: envelope.id,
      text: ENCRYPTED_MESSAGE_PLACEHOLDER,
      encrypted: true,
    })
    await waitForReceiptDebounce()
    expect(room.lastSend('receipt').data).toEqual({ ids: [envelope.id] })
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('does NOT log console.error on malformed payloads (RangeError and InvalidCharacterError)', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await joinPasswordRoom()
    room.peerJoin('peer-a')

    // Too-short base64 triggers RangeError in decryptDm.
    const shortPayload = createEnvelope({
      from: 'peer-a',
      nick: 'peer-alpha',
      kind: 'chat',
      enc: true,
      iv: 'AAAA',
      body: 'AAAA',
    })
    // Invalid base64 triggers DOMException('InvalidCharacterError') in atob.
    const invalidBase64 = createEnvelope({
      from: 'peer-a',
      nick: 'peer-alpha',
      kind: 'chat',
      enc: true,
      iv: 'AAAA',
      body: 'not-valid-base64!',
    })

    room.receive('chat', shortPayload, 'peer-a')
    room.receive('chat', invalidBase64, 'peer-a')
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(2))

    expect(
      storedRoom(roomId).messages.every(
        (message) => message.encrypted && message.text === ENCRYPTED_MESSAGE_PLACEHOLDER,
      ),
    ).toBe(true)
    expect(errorSpy).not.toHaveBeenCalled()
  })
})

describe('keyed history re-seal and recovery failures (issue #303, task 2)', () => {
  it('surfaces re-seal error in sendHistory and returns 0 without transmitting', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await joinPasswordRoom()
    room.peerJoin('peer-a')

    const blinkError = new TypeError('AeadParams: additionalData: Not a BufferSource')
    vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValueOnce(blinkError)

    const envelope = createEnvelope({
      from: 'peer-a',
      nick: 'peer-alpha',
      kind: 'chat',
      enc: false,
      body: 'secret-history-plaintext',
    })
    const batches = await manager.sendHistory(roomId, [envelope])

    expect(batches).toBe(0)
    expect(room.action('hist').sends).toHaveLength(0)
    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(errorSpy).toHaveBeenCalledWith('[gritos] keyed history re-seal failed:', blinkError)
    const logged = formatErrorCalls(errorSpy)
    expect(logged).not.toContain(PASSWORD)
    expect(logged).not.toContain(ROOM)
    expect(logged).not.toContain('secret-history-plaintext')
  })

  it('surfaces unexpected decrypt error in recovered history while keeping wrong-key quiet', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await joinSealedRoom(WRONG_PASSPHRASE)
    room.peerJoin('peer-a')

    // 1. Expected wrong-key OperationError: placeholder renders, no console.error.
    const wrongKeyEnvelope = await sealSealedEnvelope('wrong-key-history', PASSPHRASE)
    room.receive('hist', { batch: [wrongKeyEnvelope] }, 'peer-a')
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(1))
    expect(storedRoom(roomId).messages[0]).toMatchObject({
      id: wrongKeyEnvelope.id,
      text: ENCRYPTED_MESSAGE_PLACEHOLDER,
      encrypted: true,
      recovered: true,
    })
    expect(errorSpy).not.toHaveBeenCalled()

    // 2. Unexpected TypeError from crypto.subtle.decrypt: console.error fires
    //    and placeholder still renders.
    const unexpectedEnvelope = await sealSealedEnvelope('unexpected-history', WRONG_PASSPHRASE)
    const blinkError = new TypeError('AeadParams: additionalData: Not a BufferSource')
    vi.spyOn(crypto.subtle, 'decrypt').mockRejectedValueOnce(blinkError)

    room.receive('hist', { batch: [unexpectedEnvelope] }, 'peer-a')
    await vi.waitFor(() => expect(storedRoom(roomId).messages).toHaveLength(2))
    expect(errorSpy).toHaveBeenCalledTimes(1)
    expect(errorSpy).toHaveBeenCalledWith(
      '[gritos] unexpected recovered history decrypt failure:',
      blinkError,
    )
    expect(storedRoom(roomId).messages[1]).toMatchObject({
      id: unexpectedEnvelope.id,
      text: ENCRYPTED_MESSAGE_PLACEHOLDER,
      encrypted: true,
      recovered: true,
    })
  })

  it('surfaces unexpected recoveredChain failures via console.error without poisoning later batches', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await joinSealedRoom()
    room.peerJoin('peer-a')

    const first = await sealSealedEnvelope('first-batch')
    const second = await sealSealedEnvelope('second-batch')

    const chainError = new Error('unexpected store failure')
    vi.spyOn(useAppStore.getState(), 'appendRecoveredMessage').mockImplementationOnce(() => {
      throw chainError
    })

    room.receive('hist', { batch: [first] }, 'peer-a')
    await vi.waitFor(() => expect(errorSpy).toHaveBeenCalledTimes(1))
    expect(errorSpy).toHaveBeenCalledWith('[gritos] recovered history chain failed:', chainError)

    // Subsequent batches still execute because recoveredChain stays resolved.
    room.receive('hist', { batch: [second] }, 'peer-a')
    await vi.waitFor(() =>
      expect(storedRoom(roomId).messages.some((message) => message.id === second.id)).toBe(true),
    )
    expect(
      storedRoom(roomId).messages.find((message) => message.id === second.id),
    ).toMatchObject({
      text: 'second-batch',
      encrypted: false,
      recovered: true,
    })
  })
})
