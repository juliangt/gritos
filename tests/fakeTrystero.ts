import { vi } from 'vitest'
import type { SelfInfo } from '@trystero-p2p/nostr'
import * as manager from '../src/lib/p2p/roomManager'
import {
  computeFingerprint,
  exportRawPublicKey,
  generateSessionKeypair,
} from '../src/lib/crypto/identity'

/**
 * Fake Trystero layer for tests: captures the joinRoom config/roomId,
 * exposes the room instance with its registered actions, and lets tests
 * drive peer join/leave and inbound action messages. Injected through the
 * roomManager's `setJoinRoomFactory` seam — the real @trystero-p2p/nostr
 * module is never contacted (only its TYPES are imported, compile-time
 * alone).
 *
 * Issue #142 — models the 0.27 listener API: `getSelf()` resolves a fixed
 * endpoint identity (constant peerId so existing `manager.getSelfPeerId()`
 * call sites stay valid), and every listener is SUBSCRIBE-style —
 * `action.onMessage(handler)` / `room.onPeerJoin(handler)` return the
 * unsubscribe function, exactly like the real `MessageAction`/`Room`
 * handles (the 0.26 null-assignable properties are gone).
 */

/** The endpoint peerId every fake room reports through `getSelf()`. */
export const FAKE_SELF_PEER_ID = 'fake-self-peer-id'

/** The stable `userId` behind the fake rooms' `identity: 'local'` pin. */
export const FAKE_USER_ID = 'fake-user-id'

/** MessageContext-shaped delivery context the fake hands to handlers. */
export interface FakeMessageContext {
  peerId: string
  userId: string
  roles: string[]
}

/** PeerJoinContext-shaped context the fake hands to peer-join handlers. */
export interface FakePeerJoinContext {
  peerId: string
  userId: string
  roles: string[]
}

/** PeerLeaveContext-shaped context the fake hands to peer-leave handlers. */
export interface FakePeerLeaveContext {
  peerId: string
  userId: string
}

export interface SendRecord {
  data: unknown
  options?: { target?: string | string[] | null }
}

export interface FakeAction {
  name: string
  sends: SendRecord[]
  send: (data: unknown, options?: SendRecord['options']) => Promise<void>
  /**
   * 0.27 subscribe-style API: registers the receive handler and returns the
   * unsubscribe function. The fake keeps one handler per action (the last
   * registration wins), matching how the manager wires each action once.
   */
  onMessage: (handler: (data: unknown, context: FakeMessageContext) => unknown) => () => void
  /** The currently registered handler (null after an unsubscribe). */
  messageHandler: ((data: unknown, context: FakeMessageContext) => unknown) | null
}

export class FakeTrysteroRoom {
  readonly actions = new Map<string, FakeAction>()
  readonly selfInfo: SelfInfo
  readonly leave = vi.fn(async () => {})
  private readonly peerJoinHandlers = new Set<(context: FakePeerJoinContext) => unknown>()
  private readonly peerLeaveHandlers = new Set<(context: FakePeerLeaveContext) => unknown>()
  /**
   * Test-only hook (issue #45): when true, every send still records its
   * attempt but rejects, simulating a data channel that closed mid-flight.
   */
  failSends = false

  constructor(roomId: string) {
    this.selfInfo = {
      peerId: FAKE_SELF_PEER_ID,
      userId: FAKE_USER_ID,
      identityPersistence: 'none',
      roomId,
      baseRoomId: roomId,
      isAdmin: false,
      roles: [],
    }
  }

  /** 0.27 endpoint identity — local crypto/IndexedDB only, so never rejects. */
  getSelf(): Promise<SelfInfo> {
    return Promise.resolve(this.selfInfo)
  }

  makeAction(name: string): FakeAction {
    if (this.actions.has(name)) throw new Error(`action re-registered: ${name}`)
    const action: FakeAction = {
      name,
      sends: [],
      send: async (data, options) => {
        action.sends.push({ data, options })
        if (this.failSends) throw new Error(`fake channel closed: ${name}`)
      },
      onMessage: (handler) => {
        action.messageHandler = handler
        return () => {
          if (action.messageHandler === handler) action.messageHandler = null
        }
      },
      messageHandler: null,
    }
    this.actions.set(name, action)
    return action
  }

  action(name: string): FakeAction {
    const action = this.actions.get(name)
    if (action === undefined) throw new Error(`action not registered: ${name}`)
    return action
  }

  /** 0.27 subscribe-style peer-join listener; returns the unsubscribe fn. */
  onPeerJoin(handler: (context: FakePeerJoinContext) => unknown): () => void {
    this.peerJoinHandlers.add(handler)
    return () => {
      this.peerJoinHandlers.delete(handler)
    }
  }

  /** 0.27 subscribe-style peer-leave listener; returns the unsubscribe fn. */
  onPeerLeave(handler: (context: FakePeerLeaveContext) => unknown): () => void {
    this.peerLeaveHandlers.add(handler)
    return () => {
      this.peerLeaveHandlers.delete(handler)
    }
  }

  peerJoin(peerId: string): void {
    for (const handler of [...this.peerJoinHandlers]) {
      handler({ peerId, userId: FAKE_USER_ID, roles: [] })
    }
  }

  peerLeave(peerId: string): void {
    for (const handler of [...this.peerLeaveHandlers]) {
      handler({ peerId, userId: FAKE_USER_ID })
    }
  }

  receive(name: string, data: unknown, peerId: string): void {
    const handler = this.action(name).messageHandler
    if (handler === null) throw new Error(`no onMessage registered for ${name}`)
    handler(data, { peerId, userId: FAKE_USER_ID, roles: [] })
  }

  lastSend(name: string): SendRecord {
    const sends = this.action(name).sends
    if (sends.length === 0) throw new Error(`no sends recorded for ${name}`)
    return sends[sends.length - 1]
  }
}

export function createFakeTrystero() {
  const rooms: FakeTrysteroRoom[] = []
  const configs: { config: unknown; roomId: string }[] = []
  const joinRoomFn = vi.fn((config: unknown, roomId: string) => {
    const room = new FakeTrysteroRoom(roomId)
    configs.push({ config, roomId })
    rooms.push(room)
    return room
  })
  return { joinRoomFn, rooms, configs }
}

/** Creates the fake and installs it as the manager's joinRoom factory. */
export function installFakeTrystero(): ReturnType<typeof createFakeTrystero> {
  const fake = createFakeTrystero()
  manager.setJoinRoomFactory(fake.joinRoomFn as unknown as manager.TrysteroJoinRoom)
  return fake
}

// ---------------------------------------------------------------------------
// Issue #93 (spec §12.1) — v2-capable fake remote peers
// ---------------------------------------------------------------------------

/**
 * A fake remote peer's cryptographic material: the long-lived identity
 * keypair (announced via `keys`) plus a session-ephemeral one (announced
 * via `ephkeys`), each with its raw public key and fingerprint — exactly
 * what a v2-capable build announces when joining.
 */
export interface FakeRemotePeer {
  id: string
  keypair: CryptoKeyPair
  rawPublicKey: Uint8Array
  fingerprint: string
  ephKeypair: CryptoKeyPair
  ephRawKey: Uint8Array
  ephFingerprint: string
}

/** Generates a full v2-capable remote peer under a fixed Trystero peerId. */
export async function makeFakeRemotePeer(id: string): Promise<FakeRemotePeer> {
  const keypair = await generateSessionKeypair()
  const rawPublicKey = await exportRawPublicKey(keypair.publicKey)
  const ephKeypair = await generateSessionKeypair()
  const ephRawKey = await exportRawPublicKey(ephKeypair.publicKey)
  return {
    id,
    keypair,
    rawPublicKey,
    fingerprint: await computeFingerprint(rawPublicKey),
    ephKeypair,
    ephRawKey,
    ephFingerprint: await computeFingerprint(ephRawKey),
  }
}

/**
 * Introduces `peer` into `room` the way a v2-capable build does (issue #93,
 * spec §12.1): peer join + presence + identity `keys` + session-ephemeral
 * `ephkeys` (65 bytes) announces. With `announceEphemeral: false` the peer
 * models a legacy (v1) build that never announces `ephkeys` — the explicit
 * mixed-version state the manager must surface instead of hiding.
 */
export async function fakePeerJoins(
  room: FakeTrysteroRoom,
  peer: FakeRemotePeer,
  options: { nick?: string; announceEphemeral?: boolean } = {},
): Promise<void> {
  room.peerJoin(peer.id)
  room.receive('presence', { nick: options.nick ?? 'peer', fp: peer.fingerprint }, peer.id)
  room.receive('keys', peer.rawPublicKey, peer.id)
  if (options.announceEphemeral !== false) {
    room.receive('ephkeys', peer.ephRawKey, peer.id)
  }
}
