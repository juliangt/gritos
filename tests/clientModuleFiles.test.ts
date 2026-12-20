import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGritosClient } from '../src/lib/client/client'
import { withFileTransfer, type IncomingFileOffer } from '../src/lib/client/modules/files'
import type { GritosClient } from '../src/lib/client/types'
import * as manager from '../src/lib/p2p/roomManager'
import * as files from '../src/lib/p2p/fileTransfer'
import type { FileMeta } from '../src/lib/p2p/fileTransfer'
import { sha256Hex } from '../src/lib/crypto/hashes'
import { clearDmKeyCache } from '../src/lib/crypto/dm'
import { CoreError } from '../src/lib/core/contract'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #435 — the `withFileTransfer` capability module, driven over the
 * fake Trystero pair (the engine suites' mold). The suite pins the issue's
 * HARD requirements at the capability level: the consent callback gates
 * EVERY inbound offer BEFORE any chunk flows (a pending/absent/thrown
 * answer never grants the credit window), SHA-256 verification and object
 * URL lifecycle stay the engine's (verified end to end, teardown
 * included), and the public surface is exercisable in isolation with the
 * `fakeTrystero` transport.
 */

let fake: ReturnType<typeof installFakeTrystero>
let client: GritosClient
let A: FakeRemotePeer

// ---------------------------------------------------------------------------
// URL.createObjectURL/revokeObjectURL stubs (the fileTransfer suite's
// registry mold — the only way back from a blob: URL in Node).
// ---------------------------------------------------------------------------

const revokedUrls: string[] = []
let objectUrlCounter = 0
const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

beforeEach(async () => {
  fake = installFakeTrystero()
  clearDmKeyCache()
  client = createGritosClient({ appId: 'fake-app-id' })
  A = await makeFakeRemotePeer('peer-a')
  revokedUrls.length = 0
  objectUrlCounter = 0
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: (): string => {
      objectUrlCounter += 1
      return `blob:fake-${objectUrlCounter}`
    },
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: (url: string): void => {
      revokedUrls.push(url)
    },
  })
})

afterEach(() => {
  client.destroy()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  if (originalCreate !== undefined) Object.defineProperty(URL, 'createObjectURL', originalCreate)
  if (originalRevoke !== undefined) Object.defineProperty(URL, 'revokeObjectURL', originalRevoke)
})

function flushCrypto(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 120))
}

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (cond()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`timeout: ${what}`)
}

/** Joins a public room and introduces the fake peer (dm-capable). */
async function joinWithPeerA(name = 'lobby'): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const handle = await client.joinRoom(name)
  const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
  await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
  await flushCrypto()
  return { roomId: handle.roomId, room }
}

// -- the §12.4 wire-shape helpers (the engine suite's mold) -----------------

function fileIdOf(metaId: string): Promise<Uint8Array> {
  return crypto.subtle
    .digest('SHA-256', new TextEncoder().encode(metaId))
    .then((digest) => new Uint8Array(digest).slice(0, 8))
}

function makeFrame(fileId: Uint8Array, seq: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(12 + payload.length)
  frame.set(fileId, 0)
  new DataView(frame.buffer).setUint32(8, seq, false)
  frame.set(payload, 12)
  return frame
}

// No return annotation: the inferred Uint8Array<ArrayBuffer> is the
// BlobPart-compatible shape the File/Blob constructors demand.
function patternBytes(length: number) {
  const bytes = new Uint8Array(length)
  let state = 0x9e3779b9
  for (let i = 0; i < length; i += 1) {
    state = (state * 1664525 + 1013904223) >>> 0
    bytes[i] = state & 0xff
  }
  return bytes
}

function acksOf(room: FakeTrysteroRoom): { data: unknown }[] {
  return room.action('file-ack').sends
}

/** Offers a cleartext transfer from the fake peer and returns its facts. */
async function offerFromA(room: FakeTrysteroRoom, bytes: Uint8Array): Promise<{
  meta: FileMeta
  key: string
  fileId: Uint8Array
}> {
  const id = crypto.randomUUID()
  const meta: FileMeta = {
    id,
    name: 'notas.txt',
    size: bytes.length,
    mime: 'text/plain',
    chunks: Math.ceil(bytes.length / files.FILE_CHUNK_PAYLOAD_BYTES),
    enc: false,
    hash: await sha256Hex(bytes),
  }
  room.receive('file-meta', meta, A.id)
  await flushCrypto()
  return { meta, key: files.transferKeyOf(A.id, id), fileId: await fileIdOf(id) }
}

/** Drives a complete receiver-side transfer through the capability. */
async function deliverFileFromA(
  room: FakeTrysteroRoom,
  bytes: Uint8Array,
): Promise<{ key: string; url: string | null; meta: FileMeta }> {
  const extended = withFileTransfer(client, {
    consent: () => true,
  })
  const doneUrls: (string | null)[] = []
  extended.files.on('done', (payload) => void doneUrls.push(payload.url))
  const { key, fileId } = await offerFromA(room, bytes)
  await until(() => extended.files.record(key)?.state === 'transferring', 'consent acceptance')
  expect(acksOf(room)[0]?.data).toEqual({ id: extended.files.record(key)?.meta.id, nextSeq: 1, grant: 8 })
  const meta = extended.files.record(key)?.meta as FileMeta
  for (let seq = 1; seq <= meta.chunks; seq += 1) {
    const plain = bytes.slice(
      (seq - 1) * files.FILE_CHUNK_PAYLOAD_BYTES,
      seq * files.FILE_CHUNK_PAYLOAD_BYTES,
    )
    room.receive('file-chunk', makeFrame(fileId, seq, plain), A.id)
  }
  await until(() => extended.files.record(key)?.state === 'done', 'transfer completion')
  const url = extended.files.record(key)?.url ?? null
  expect(url).not.toBeNull()
  expect(doneUrls).toEqual([url])
  return { key, url, meta }
}

// ---------------------------------------------------------------------------
// The attachment guardrail
// ---------------------------------------------------------------------------

describe('attachment guardrail', () => {
  it('double attach and post-destroy attach throw the structured codes', () => {
    const first = withFileTransfer(client)
    expect(() => withFileTransfer(client)).toThrowError(CoreError)
    try {
      withFileTransfer(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('module_already_attached')
      expect((error as CoreError).params).toMatchObject({ module: 'files' })
    }
    first.destroy()
    expect(() => withFileTransfer(client)).toThrowError(CoreError)
    try {
      withFileTransfer(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('client_destroyed')
    }
  })
})

// ---------------------------------------------------------------------------
// THE consent gate — no byte flows before an explicit answer
// ---------------------------------------------------------------------------

describe('the consent-first gate (the issue’s hard requirement)', () => {
  it('a PENDING consent answer grants nothing: no ack, no chunk window', async () => {
    const { room } = await joinWithPeerA()
    // The holder property defeats the closure-assignment narrowing (the
    // resolve lands only when the engine invokes the consent callback).
    const pending: { resolve: ((granted: boolean) => void) | null } = { resolve: null }
    const offers: IncomingFileOffer[] = []
    const extended = withFileTransfer(client, {
      consent: (offer) => {
        offers.push(offer)
        return new Promise<boolean>((resolve) => {
          pending.resolve = resolve
        })
      },
    })
    const bytes = patternBytes(1000)
    const { meta, key } = await offerFromA(room, bytes)
    await until(() => offers.length === 1, 'consent callback')
    expect(offers[0]).toMatchObject({ roomId: room.selfInfo.roomId, peerId: A.id, meta })
    // Nothing flows while the answer is pending: no acceptance ack exists,
    // and the record still sits at 'offer'.
    await flushCrypto()
    expect(acksOf(room)).toHaveLength(0)
    expect(extended.files.record(key)?.state).toBe('offer')
    expect(extended.files.record(key)?.transferred).toBe(0)
    // The explicit grant (the callback's resolution) starts the flow.
    pending.resolve?.(true)
    await until(() => extended.files.record(key)?.state === 'transferring', 'acceptance')
    expect(acksOf(room)[0]?.data).toEqual({ id: meta.id, nextSeq: 1, grant: files.FILE_CREDIT_WINDOW })
  })

  it('a consent refusal declines explicitly: file-abort on the wire, offer rejected', async () => {
    const { room } = await joinWithPeerA()
    const extended = withFileTransfer(client, { consent: () => false })
    const aborted: string[] = []
    extended.files.on('abort', (payload) => void aborted.push(payload.id))
    const bytes = patternBytes(500)
    const { meta, key } = await offerFromA(room, bytes)
    await until(() => extended.files.record(key)?.state === 'rejected', 'explicit decline')
    expect(aborted).toEqual([meta.id])
    const abort = room.action('file-abort').sends.at(-1)
    expect(abort?.options?.target).toBe(A.id)
    expect(abort?.data).toEqual({ id: meta.id })
  })

  it('a THROWING consent answer declines too (fail closed, never auto-download)', async () => {
    const { room } = await joinWithPeerA()
    const extended = withFileTransfer(client, {
      consent: () => {
        throw new Error('broken consumer')
      },
    })
    const bytes = patternBytes(300)
    const { key } = await offerFromA(room, bytes)
    await until(() => extended.files.record(key)?.state === 'rejected', 'fail-closed decline')
    expect(acksOf(room)).toHaveLength(0)
  })

  it('without the consent option, offers wait for the explicit accept()/decline()', async () => {
    const { room } = await joinWithPeerA()
    const extended = withFileTransfer(client)
    const offered: string[] = []
    extended.files.on('offer', (payload) => void offered.push(payload.key))
    const bytes = patternBytes(700)
    const { key, fileId, meta } = await offerFromA(room, bytes)
    await until(() => offered.length === 1, 'offer event')
    expect(extended.files.record(key)?.state).toBe('offer')
    expect(acksOf(room)).toHaveLength(0)
    // The explicit consent call IS the first byte's permission.
    await expect(extended.files.accept(key)).resolves.toBe(true)
    expect(acksOf(room)[0]?.data).toEqual({ id: meta.id, nextSeq: 1, grant: 8 })
    // Chunks only flow past this point; decline afterwards is a cancel.
    room.receive('file-chunk', makeFrame(fileId, 1, bytes.slice(0, 700)), A.id)
    await until(() => extended.files.record(key)?.state === 'done', 'completion')
    // A second offer declined by hand never grants a window.
    const second = await offerFromA(room, patternBytes(64))
    expect(extended.files.decline(second.key)).toBe(true)
    expect(extended.files.record(second.key)?.state).toBe('rejected')
  })
})

// ---------------------------------------------------------------------------
// The full receiver path — SHA-256 verification and the URL lifecycle
// ---------------------------------------------------------------------------

describe('receiver completion (hash verification, URL lifecycle)', () => {
  it('completes with hashVerified, fires progress/done and dismiss() revokes the URL', async () => {
    const { room } = await joinWithPeerA()
    const bytes = patternBytes(files.FILE_CHUNK_PAYLOAD_BYTES + 100)
    const progress: number[] = []
    const extended = withFileTransfer(client, { consent: () => true })
    extended.files.on('progress', (payload) => void progress.push(payload.transferred))
    const { key } = await offerFromA(room, bytes)
    const meta = extended.files.record(key)?.meta as FileMeta
    const fileId = await fileIdOf(meta.id)
    await until(() => extended.files.record(key)?.state === 'transferring', 'acceptance')
    for (let seq = 1; seq <= meta.chunks; seq += 1) {
      room.receive(
        'file-chunk',
        makeFrame(fileId, seq, bytes.slice((seq - 1) * files.FILE_CHUNK_PAYLOAD_BYTES, seq * files.FILE_CHUNK_PAYLOAD_BYTES)),
        A.id,
      )
    }
    await until(() => extended.files.record(key)?.state === 'done', 'completion')
    const record = extended.files.record(key)
    expect(record?.hashVerified).toBe(true) // the announced SHA-256 matched
    expect(record?.url).not.toBeNull()
    expect(record?.transferred).toBe(meta.chunks)
    expect(progress).toEqual(expect.arrayContaining([meta.chunks]))
    expect(acksOf(room).some((send) => (send.data as { grant: number }).grant === 0)).toBe(true)
    // The dismissal revokes the object URL and drops the record.
    const url = record?.url as string
    extended.files.dismiss(key)
    expect(revokedUrls).toEqual([url])
    expect(extended.files.record(key)).toBeUndefined()
  })

  it('a checksum mismatch fails the transfer with NO URL ever minted', async () => {
    const { room } = await joinWithPeerA()
    const bytes = patternBytes(150)
    const extended = withFileTransfer(client, { consent: () => true })
    const failures: string[] = []
    extended.files.on('failed', (payload) => void failures.push(payload.reason))
    const { key } = await offerFromA(room, bytes)
    const meta = extended.files.record(key)?.meta as FileMeta
    const fileId = await fileIdOf(meta.id)
    await until(() => extended.files.record(key)?.state === 'transferring', 'acceptance')
    const tampered = patternBytes(150)
    tampered[0] = (tampered[0] ?? 0) ^ 0xff
    room.receive('file-chunk', makeFrame(fileId, 1, tampered), A.id)
    await until(() => extended.files.record(key)?.state === 'failed', 'checksum failure')
    expect(failures).toEqual(['checksum-mismatch'])
    expect(extended.files.record(key)?.url).toBeNull()
    expect(revokedUrls).toHaveLength(0) // nothing was ever minted
  })
})

// ---------------------------------------------------------------------------
// The send paths
// ---------------------------------------------------------------------------

describe('sends (room mode + DM mode)', () => {
  it('sendRoomFile offers with the honest mode: public room → enc false', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withFileTransfer(client)
    const file = new File([patternBytes(100)], 'apuntes.txt', { type: 'text/plain' })
    const outcome = await extended.files.sendRoomFile(roomId, A.id, file)
    expect(outcome.ok).toBe(true)
    const meta = room.action('file-meta').sends.at(-1)?.data as FileMeta
    expect(meta.enc).toBe(false)
    expect(meta.size).toBe(100)
    expect(meta.hash).toMatch(/^[0-9a-f]{64}$/)
    const key = files.transferKeyOf(A.id, (outcome as { id: string }).id)
    expect(extended.files.record(key)?.direction).toBe('send')
    expect(extended.files.record(key)?.state).toBe('offer')
    // The local cancel aborts with a directed file-abort.
    expect(extended.files.cancel(key)).toBe(true)
    expect(extended.files.record(key)?.state).toBe('aborted')
  })

  it('sendDmFile refuses without a channel, then seals with the DM key (never cleartext)', async () => {
    const { room } = await joinWithPeerA()
    const extended = withFileTransfer(client)
    const file = new File([patternBytes(100)], 'secreto.txt', { type: 'text/plain' })
    // No open DM channel → the §12.4 fail-closed refusal.
    const refused = await extended.files.sendDmFile(A.id, file)
    expect(refused).toEqual({ ok: false, reason: 'dm-key-unavailable' })
    // The SPA's flow opens the channel first (the engine's own seam).
    manager.openDmChannel(A.id)
    await flushCrypto()
    const outcome = await extended.files.sendDmFile(A.id, file)
    expect(outcome.ok).toBe(true)
    const meta = room.action('file-meta').sends.at(-1)?.data as FileMeta
    expect(meta.enc).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Teardown — the URL lifecycle rides the client's destroy
// ---------------------------------------------------------------------------

describe('teardown wiring', () => {
  it('client.destroy() revokes every completed transfer’s object URL (engine sweep)', async () => {
    const { room } = await joinWithPeerA()
    const bytes = patternBytes(80)
    const { url } = await deliverFileFromA(room, bytes)
    expect(url).not.toBeNull()
    expect(revokedUrls).toHaveLength(0)
    client.destroy()
    expect(revokedUrls).toEqual([url])
  })

  it('the wrapper’s own subscriptions die with the destroy (no capability events after)', async () => {
    const { room } = await joinWithPeerA()
    const events: string[] = []
    const extended = withFileTransfer(client, { consent: () => true })
    extended.files.on('offer', () => void events.push('offer'))
    extended.destroy()
    room.receive('file-meta', {
      id: crypto.randomUUID(),
      name: 'after-destroy.txt',
      size: 10,
      mime: 'text/plain',
      chunks: 1,
      enc: false,
    }, A.id)
    await flushCrypto()
    expect(events).toEqual([])
  })
})
