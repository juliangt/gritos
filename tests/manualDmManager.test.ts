// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  connectPair,
  createFakePeerPair,
  dropPair,
  installFakePeerConnectionFactory,
  type FakePeerPair,
  type FakeRTCPeerConnection,
} from './fakeManualPeer'
import {
  ManualPeerEngine,
  setPeerConnectionFactory,
  type ManualPeerState,
} from '../src/lib/p2p/manualPeer'
import type { Stroke } from '../src/lib/p2p/board'
import {
  cancelManualDm,
  getManualDmBoardSnapshot,
  manualDmKey,
  pasteManualAnswer,
  pasteManualInvite,
  requestManualDmBoardSync,
  resetManualDmForTests,
  sendManualDm,
  sendManualDmDrawOp,
  sendManualDmTyping,
  startManualDmAnswer,
  startManualDmInvite,
} from '../src/lib/p2p/manualDmManager'
import { resetManagerForTests, regenerateSessionIdentity } from '../src/lib/p2p/roomManager'
import { createSessionIdentity, type SessionIdentity } from '../src/lib/crypto/identity'
import { generateEphemeralSession, type EphemeralSession } from '../src/lib/crypto/sessionEphemeral'
import { canonicalFingerprint, clearDmKeyCache } from '../src/lib/crypto/dm'
import type { Envelope } from '../src/lib/p2p/protocol'
import { INITIAL_APP_STATE, useAppStore } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { TOFU_STORAGE_KEY } from '../src/lib/tofu'
import { panicWipe } from '../src/lib/panic'

/**
 * Phase 3 store/manager wiring of issue #97 (spec §12.2): the
 * manualDmManager feeding the `manualDms` slice, the fingerprint-keyed TOFU
 * pins under `manual:` and the connected-channel surface (dm/typing/
 * receipts/disconnect/cancel). jsdom for localStorage — the pins are the
 * one persisted trace of the feature. The transport is the fake PC pair
 * (fakeManualPeer): the manager side runs the REAL engine through the
 * wizard seam; the peer side is a raw engine driven by the test.
 */

const FP_FOREIGN = 'DEAD BEEF CAFE 0000 1111 2222 3333 4444'

let sessionB: SessionIdentity
let ephB: EphemeralSession

beforeEach(async () => {
  localStorage.clear()
  clearDmKeyCache()
  sessionB = await createSessionIdentity('zorro-b')
  ephB = await generateEphemeralSession()
})

afterEach(() => {
  resetManualDmForTests()
  resetManagerForTests()
  setPeerConnectionFactory(null)
  useAppStore.setState({ ...INITIAL_APP_STATE })
  localStorage.clear()
  vi.useRealTimers()
})

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Lets the async decrypt/receipt tails (and their crypto) settle. */
function flushCrypto(): Promise<void> {
  return sleep(120)
}

/** One event-loop turn via MessageChannel (manualPeer.test pattern). */
function tick(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => {
      channel.port1.close()
      resolve()
    }
    channel.port2.postMessage(null)
  })
}

/**
 * One real event-loop turn that fake timers never intercept (none are used
 * here, but the pump mirrors manualPeer.test) and that lets starved Web
 * Crypto completions interleave — MessageChannel ticks alone burn thousands
 * of iterations in microseconds without the hash landing.
 */
function yieldRealTurn(): Promise<void> {
  // Off globalThis: the DOM lib does not declare setImmediate.
  const immediate = (globalThis as { setImmediate?: (callback: () => void) => void }).setImmediate
  if (typeof immediate === 'function') {
    return new Promise((resolve) => immediate(resolve))
  }
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** Pumps turns until the fake PC is parked in its gather wait. */
async function untilParked(getPc: () => FakeRTCPeerConnection): Promise<void> {
  // Cheap turns first (crypto usually lands within a few event-loop turns),
  // then real-turn yields bounded by a 5 s wall-clock deadline: under the
  // full parallel suite the Web Crypto threadpool is starved across workers
  // and short tick loops give up before the hash lands.
  for (let i = 0; i < 20; i += 1) {
    await tick()
    if (getPc().localDescription !== null) return
  }
  const deadline = Date.now() + 5_000
  for (;;) {
    await yieldRealTurn()
    if (getPc().localDescription !== null) return
    if (Date.now() >= deadline) {
      throw new Error('fake pc never reached setLocalDescription')
    }
  }
}

/** Polls `cond` with real sleeps (Web Crypto completions must land). */
async function until(cond: () => boolean, what: string): Promise<void> {
  // 5 s bound: enough for starved-crypto full-suite runs, far above the
  // normal few-ms happy path.
  for (let i = 0; i < 500; i += 1) {
    if (cond()) return
    await sleep(10)
  }
  throw new Error(`timeout: ${what}`)
}

interface PeerSide {
  engine: ManualPeerEngine
  received: Array<{ envelope: Envelope; text: string }>
  typingEvents: boolean[]
  receiptIds: string[]
  states: ManualPeerState[]
  drawOps: unknown[]
}

/** The remote peer: a raw engine over the second PC of the pair. */
function makePeerSide(
  pair: FakePeerPair,
  inviteBlob: string,
): {
  side: PeerSide
  answer: Promise<string>
} {
  const side: PeerSide = {
    engine: null as unknown as ManualPeerEngine,
    received: [],
    typingEvents: [],
    receiptIds: [],
    states: [],
    drawOps: [],
  }
  const engine = new ManualPeerEngine({
    role: 'answer',
    session: sessionB,
    ephemeral: ephB,
    callbacks: {
      onStateChange: (state) => {
        side.states.push(state)
      },
      onDmMessage: (envelope, text) => {
        side.received.push({ envelope, text })
      },
      onTyping: (on) => {
        side.typingEvents.push(on)
      },
      onReceipt: (ids) => {
        side.receiptIds.push(...ids)
      },
      // Issue #300 — the manager's draw frames reach the peer engine's own
      // dispatch (the board tests assert the wire shape through here).
      onDrawOp: (op) => {
        side.drawOps.push(op)
      },
    },
  })
  side.engine = engine
  const answer = engine.acceptInvite(inviteBlob)
  // The engine parks in ITS gather wait on the second PC of the pair.
  const parked = untilParked(() => pair.pcB).then(() => {
    pair.pcB.completeGathering()
  })
  return { side, answer: Promise.all([answer, parked]).then(([blob]) => blob) }
}

/** Full handshake through the manager (role A) against the raw peer side. */
async function connectThroughManager() {
  const pair = createFakePeerPair()
  installFakePeerConnectionFactory([pair.pcA, pair.pcB])
  const states: ManualPeerState[] = []
  const inviting = startManualDmInvite((_state) => {
    states.push(_state)
  })
  await untilParked(() => pair.pcA)
  pair.pcA.completeGathering()
  const inviteBlob = await inviting
  const { side, answer } = makePeerSide(pair, inviteBlob)
  const answerBlob = await answer
  await pasteManualAnswer(answerBlob)
  connectPair(pair)
  const key = manualDmKey(canonicalFingerprint(sessionB.identity.fingerprint))
  await until(
    () => useAppStore.getState().manualDms[key]?.available === true,
    'manager channel never connected',
  )
  return { pair, side, states, key, inviteBlob, answerBlob }
}

describe('manualDmManager (issue #97, spec §12.2)', () => {
  it('pins the first fingerprint under manual:<canonical-fp> on connect and opens the channel', async () => {
    const { key } = await connectThroughManager()

    const state = useAppStore.getState()
    const channel = state.manualDms[key]
    expect(channel).toBeDefined()
    expect(channel?.available).toBe(true)
    expect(channel?.manual).toBe(true)
    expect(channel?.peerNick).toBe('zorro-b')
    expect(channel?.peerFingerprint).toBe(sessionB.identity.fingerprint)
    expect(channel?.keyChanged).toBe(false)
    // The manager lands the user in the standard DM view (§12.2 contract).
    expect(state.activeView).toEqual({ kind: 'dm', peerId: key })

    // The only persisted trace: the fingerprint-keyed TOFU pin (first write
    // wins, same flat gritos:tofu map — §12.2; audit G2 record shape).
    const pins = JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) ?? '{}') as Record<
      string,
      { fingerprint: string }
    >
    expect(pins[key]?.fingerprint).toBe(sessionB.identity.fingerprint)
  })

  it('flags keyChanged and keeps the pinned fingerprint on divergence', async () => {
    // Pre-pin a DIFFERENT fingerprint for this identity (a rotated key).
    const key = manualDmKey(canonicalFingerprint(sessionB.identity.fingerprint))
    localStorage.setItem(TOFU_STORAGE_KEY, JSON.stringify({ [key]: FP_FOREIGN }))

    const { key: connectedKey } = await connectThroughManager()

    const channel = useAppStore.getState().manualDms[connectedKey]
    expect(channel?.keyChanged).toBe(true)
    // The pinned first-seen fingerprint stays the displayed identity.
    expect(channel?.peerFingerprint).toBe(FP_FOREIGN)
    // First-write-wins: the pin was NOT overwritten by the live fingerprint.
    const pins = JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) ?? '{}') as Record<
      string,
      string
    >
    expect(pins[connectedKey]).toBe(FP_FOREIGN)
  })

  it('enforces the expected fingerprint on the answer paste (issue #152)', async () => {
    const pair = createFakePeerPair()
    installFakePeerConnectionFactory([pair.pcA, pair.pcB])
    const inviting = startManualDmInvite(() => {})
    await untilParked(() => pair.pcA)
    pair.pcA.completeGathering()
    const inviteBlob = await inviting
    const { side, answer } = makePeerSide(pair, inviteBlob)
    const answerBlob = await answer

    // A MISMATCHING expectation refuses the paste with the explicit error:
    // the channel is never opened, the PC untouched, the flow retryable.
    await expect(
      pasteManualAnswer(answerBlob, { expectedPeerFingerprint: FP_FOREIGN }),
    ).rejects.toMatchObject({ code: 'fingerprint-mismatch' })
    expect(pair.pcA.remoteDescription).toBeNull()
    expect(useAppStore.getState().manualDms).toEqual({})

    // The same answer against the peer's OWN fingerprint opens the channel.
    await pasteManualAnswer(answerBlob, {
      expectedPeerFingerprint: sessionB.identity.fingerprint,
    })
    connectPair(pair)
    const key = manualDmKey(canonicalFingerprint(sessionB.identity.fingerprint))
    await until(
      () => useAppStore.getState().manualDms[key]?.available === true,
      'manager channel never connected',
    )
    await until(() => side.states.includes('connected'), 'peer side never connected')
  })

  it('enforces the expected fingerprint on the invite paste (issue #152)', async () => {
    const pair = createFakePeerPair()
    installFakePeerConnectionFactory([pair.pcA, pair.pcB])
    await startManualDmAnswer(() => {})

    const sessionA = await createSessionIdentity('zorro-a')
    const ephA = await generateEphemeralSession()
    const engineA = new ManualPeerEngine({ role: 'invite', session: sessionA, ephemeral: ephA })
    const inviting = engineA.createInvite()
    await untilParked(() => pair.pcA)
    pair.pcA.completeGathering()
    const inviteBlob = await inviting

    // Mismatch: no answer blob, no PC, retryable.
    await expect(
      pasteManualInvite(inviteBlob, { expectedPeerFingerprint: FP_FOREIGN }),
    ).rejects.toMatchObject({ code: 'fingerprint-mismatch' })
    expect(pair.pcB.remoteDescription).toBeNull()

    // The honest expectation produces the answer (the manager's PC is the
    // second in queue: paste first, THEN pump its gather wait).
    const answering = (async () => {
      const pending = pasteManualInvite(inviteBlob, {
        expectedPeerFingerprint: sessionA.identity.fingerprint,
      })
      await untilParked(() => pair.pcB)
      pair.pcB.completeGathering()
      return pending
    })()
    const answerBlob = await answering
    expect(answerBlob.length).toBeGreaterThan(0)
  })

  it('delivers dm, typing and receipts both ways over the manual channel', async () => {
    const { key, side } = await connectThroughManager()

    // Own send: echoed into the store and delivered to the peer, whose
    // auto-receipt flips the message to ✓✓ (same §7.1 discipline).
    const sent = await sendManualDm(key, 'hola manual')
    expect(sent).toBe(true)
    const ownMessage = useAppStore.getState().manualDms[key]?.messages[0]
    expect(ownMessage?.text).toBe('hola manual')
    expect(ownMessage?.authorId).toBe('self')
    await until(() => side.received.length > 0, 'peer never received the dm')
    expect(side.received[0]?.text).toBe('hola manual')
    await until(
      () => useAppStore.getState().manualDms[key]?.messages[0]?.status === 'delivered',
      'receipt never landed',
    )

    // The reverse direction: B's dm lands on the channel and A's auto-
    // receipt reaches B's onReceipt callback (✓✓ round trip).
    const reply = await side.engine.sendDm('hola de vuelta')
    await until(
      () =>
        (useAppStore.getState().manualDms[key]?.messages ?? []).some(
          (message) => message.text === 'hola de vuelta' && message.authorId === key,
        ),
      'reply never landed on the channel',
    )
    await until(() => side.receiptIds.includes(reply.id), 'peer never received its receipt')
    // The connect focused the channel, so the reply never counts as unread.
    expect(useAppStore.getState().manualDms[key]?.unread).toBe(0)

    // Composer typing → the peer sees the flag; peer typing → the channel.
    sendManualDmTyping(key, true)
    await until(() => side.typingEvents.includes(true), 'peer never saw the typing flag')
    side.engine.sendTyping(true)
    await until(
      () => Object.keys(useAppStore.getState().manualDms[key]?.typing ?? {}).length > 0,
      'typing never landed on the channel',
    )
    side.engine.sendTyping(false)
    await until(
      () => Object.keys(useAppStore.getState().manualDms[key]?.typing ?? {}).length === 0,
      'typing stop never cleared the channel',
    )

    // An unsendable channel reports false instead of throwing (room parity).
    expect(await sendManualDm('manual:nope', 'x')).toBe(false)
  })

  it('a drop after connect mirrors the room disconnected state, history intact', async () => {
    const { key, pair } = await connectThroughManager()
    await sendManualDm(key, 'before the drop')
    await flushCrypto()

    dropPair(pair)
    await until(
      () => useAppStore.getState().manualDms[key]?.available === false,
      'drop never flipped available',
    )
    const channel = useAppStore.getState().manualDms[key]
    expect(channel?.messages).toHaveLength(1)
    // A dropped channel refuses sends (single-use engine, §12.2).
    expect(await sendManualDm(key, 'after the drop')).toBe(false)
  })

  it('cancel disposes the pending engine and leaves no store trace', async () => {
    const pair = createFakePeerPair()
    installFakePeerConnectionFactory([pair.pcA, pair.pcB])
    const inviting = startManualDmInvite(vi.fn())
    await untilParked(() => pair.pcA)
    pair.pcA.completeGathering()
    await inviting

    cancelManualDm()

    // §12.2: cancel closes the transport (dispose assertions watch `closed`)
    // and, pre-connect, leaves zero channel state behind.
    expect(pair.pcA.closed).toBe(true)
    expect(useAppStore.getState().manualDms).toEqual({})
    expect(useAppStore.getState().activeView).toBeNull()
  })

  it('startManualDmAnswer creates a cancellable flow that produces the answer blob', async () => {
    const pair = createFakePeerPair()
    installFakePeerConnectionFactory([pair.pcA, pair.pcB])
    await startManualDmAnswer(vi.fn())

    // The peer side (role A) is the raw engine here.
    const sessionA = await createSessionIdentity('zorro-a')
    const ephA = await generateEphemeralSession()
    const engineA = new ManualPeerEngine({ role: 'invite', session: sessionA, ephemeral: ephA })
    const inviting = engineA.createInvite()
    await untilParked(() => pair.pcA)
    pair.pcA.completeGathering()
    const inviteBlob = await inviting

    // The wizard (role B) pastes the invite; ITS pc is the second in queue.
    const answering = (async () => {
      const pending = pasteManualInvite(inviteBlob)
      await untilParked(() => pair.pcB)
      pair.pcB.completeGathering()
      return pending
    })()
    const answerBlob = await answering
    expect(answerBlob.length).toBeGreaterThan(0)
    await engineA.acceptAnswer(answerBlob)
    connectPair(pair)

    const key = manualDmKey(canonicalFingerprint(sessionA.identity.fingerprint))
    await until(
      () => useAppStore.getState().manualDms[key]?.available === true,
      'manager channel never connected (role B)',
    )
    cancelManualDm()
    // Post-connect cancel is a no-op: the channel is real now.
    expect(useAppStore.getState().manualDms[key]?.available).toBe(true)
  })

  // -- RF-07 × #97 (spec §12.2): identity regeneration invalidates everything --

  it('identity regeneration cancels the pending wizard flow (ephemeral state only)', async () => {
    const pair = createFakePeerPair()
    installFakePeerConnectionFactory([pair.pcA, pair.pcB])
    const states: ManualPeerState[] = []
    const inviting = startManualDmInvite((state) => {
      states.push(state)
    })
    await untilParked(() => pair.pcA)
    pair.pcA.completeGathering()
    await inviting

    // The seam: the manager listens on onSessionIdentityRegenerated — no
    // explicit call from the room path.
    await regenerateSessionIdentity()

    // The pending engine is disposed (transport closed) and the wizard is
    // told, so it lands on the failure screen instead of waiting forever.
    expect(pair.pcA.closed).toBe(true)
    expect(states[states.length - 1]).toBe('failed')
    // No store trace was ever created (channels exist only on connect) and
    // a late paste finds no flow: nothing resurrects.
    expect(useAppStore.getState().manualDms).toEqual({})
    await expect(pasteManualAnswer('AAAA')).rejects.toThrow()
  })

  it('identity regeneration kills the live manual channel, pin kept', async () => {
    const { key, pair } = await connectThroughManager()
    await sendManualDm(key, 'antes de regenerar')
    await flushCrypto()
    const pinsBefore = JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) ?? '{}') as Record<
      string,
      { fingerprint: string }
    >
    expect(pinsBefore[key]?.fingerprint).toBe(sessionB.identity.fingerprint)

    await regenerateSessionIdentity()

    // The channel dies with its keys: RF-04 disconnected state ("The peer
    // has disconnected"), history in memory, sends refused. The remote pin
    // (a public value) survives the regeneration, like the room pins.
    expect(pair.pcA.closed).toBe(true)
    const channel = useAppStore.getState().manualDms[key]
    expect(channel?.available).toBe(false)
    expect(channel?.messages).toHaveLength(1)
    expect(await sendManualDm(key, 'tras regenerar')).toBe(false)
    const pinsAfter = JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) ?? '{}') as Record<
      string,
      { fingerprint: string }
    >
    expect(pinsAfter[key]?.fingerprint).toBe(sessionB.identity.fingerprint)
  })

  it('panicWipe aborts the live manual transport (RF-08 × #97)', async () => {
    const { key, pair } = await connectThroughManager()
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    await panicWipe({ reload: false })

    // The engine transport is really closed — the store reset alone would
    // not prove abortAllManualDms ran.
    expect(pair.pcA.closed).toBe(true)
    expect(useAppStore.getState().manualDms).toEqual({})
    expect(useAppStore.getState().activeView).toBeNull()
    expect(await sendManualDm(key, 'after the panic')).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Issue #300 (spec §12.7) — the manual DM board: engine-side state keyed by
// the `manual:<canonical-fp>` store key, the SAME pure reducer, one `draw`
// frame family over the §12.2 channel. No mute gate exists on this path
// (manual peers are explicit accepts — the documented deviation): the
// per-action rolling caps and the drop-whole parser are the whole policy.
// R4's author-scoping is structural: a 1:1 authenticated channel has exactly
// one possible sender per direction.
// ---------------------------------------------------------------------------

describe('manual DM board (issue #300, task 3)', () => {
  /** A valid wire stroke with a fresh id (the board-suite mold). */
  function stroke(overrides: Partial<Stroke> = {}): Stroke {
    return {
      id: crypto.randomUUID(),
      seq: 1,
      tool: 'pen',
      color: 2,
      size: 2,
      pts: [500, 500, 5500, 4500],
      done: true,
      ...overrides,
    }
  }

  it('the local send folds under the own canonical fp and reaches the peer as a draw frame', async () => {
    const { key, side } = await connectThroughManager()

    expect(sendManualDmDrawOp(key, { kind: 'draw', stroke: stroke({ id: 'mb-local' }) })).toBe(
      true,
    )
    await flushCrypto()

    // The manager's board holds it authored by the OWN canonical fp.
    const board = getManualDmBoardSnapshot(key)
    expect(board?.strokes).toHaveLength(1)
    expect(board?.strokes[0]?.id).toBe('mb-local')
    expect(board?.strokes[0]?.author).toBe(canonicalFingerprint(useAppStore.getState().identity?.fingerprint ?? ''))

    // The peer's engine dispatched the validated op.
    const kinds = side.drawOps.map((op) => (op as { kind: string }).kind)
    expect(kinds).toContain('draw')
  })

  it('the peer stroke authors under the peer fp; undo and clear are structurally author-scoped', async () => {
    const { key, side } = await connectThroughManager()
    sendManualDmDrawOp(key, { kind: 'draw', stroke: stroke({ id: 'mb-own' }) })
    side.engine.sendDrawOp({ kind: 'draw', stroke: stroke({ id: 'mb-peer' }) })
    await flushCrypto()
    expect(getManualDmBoardSnapshot(key)?.strokes.map((s) => s.id)).toEqual(['mb-own', 'mb-peer'])

    // The peer undoes BOTH ids but can only ever drop its own stroke.
    side.engine.sendDrawOp({ kind: 'draw-undo', ids: ['mb-peer', 'mb-own'] })
    await flushCrypto()
    expect(getManualDmBoardSnapshot(key)?.strokes.map((s) => s.id)).toEqual(['mb-own'])

    // The peer's clear drops only the peer-authored strokes.
    side.engine.sendDrawOp({ kind: 'draw', stroke: stroke({ id: 'mb-peer-2' }) })
    await flushCrypto()
    side.engine.sendDrawOp({ kind: 'draw-clear' })
    await flushCrypto()
    expect(getManualDmBoardSnapshot(key)?.strokes.map((s) => s.id)).toEqual(['mb-own'])
  })

  it('the catch-up ask rides the draw-req frame and the answer applies from the peer', async () => {
    const { key, side } = await connectThroughManager()
    sendManualDmDrawOp(key, { kind: 'draw', stroke: stroke({ id: 'mb-held' }) })

    expect(requestManualDmBoardSync(key)).toBe(true)
    await flushCrypto()
    expect(side.drawOps.map((op) => (op as { kind: string }).kind)).toContain('draw-req')

    // The peer answers with its own batch; it lands on the manager's board.
    side.engine.sendDrawLogBatches([[stroke({ id: 'mb-from-peer' })]])
    await flushCrypto()
    expect(getManualDmBoardSnapshot(key)?.strokes.map((s) => s.id)).toEqual([
      'mb-held',
      'mb-from-peer',
    ])
  })

  it('a link drop keeps the board in memory; the panic wipe clears every board', async () => {
    const { key, pair, side } = await connectThroughManager()
    sendManualDmDrawOp(key, { kind: 'draw', stroke: stroke({ id: 'mb-keep' }) })
    side.engine.sendDrawOp({ kind: 'draw', stroke: stroke({ id: 'mb-keep-peer' }) })
    await flushCrypto()
    expect(getManualDmBoardSnapshot(key)?.strokes).toHaveLength(2)

    // The «desconectado» channel keeps its history — the board too.
    dropPair(pair)
    await flushCrypto()
    expect(getManualDmBoardSnapshot(key)?.strokes).toHaveLength(2)

    // The panic wipe (RF-08) clears the manual boards with everything else.
    panicWipe()
    expect(getManualDmBoardSnapshot(key)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Issue #388 (task 4) — the separate manual seam takes the SAME three-field
// reply opts as the room sendDm (extended identically): the engine stamps
// the v4 header, the echo mirrors the fields, and the receive mirror lands
// the peer's fields on the channel row.
// ---------------------------------------------------------------------------

describe('manual reply fields (issue #388, task 4)', () => {
  it('sendManualDm stamps the fields on the wire envelope and mirrors the echo row', async () => {
    const { key, side } = await connectThroughManager()

    expect(
      await sendManualDm(key, 'con cita', undefined, {
        replyTo: 'id-original',
        replyExcerpt: 'el texto original',
        replyAuthor: 'luna-cauta',
      }),
    ).toBe(true)

    const echo = useAppStore.getState().manualDms[key]?.messages[0]
    expect(echo).toMatchObject({ authorId: 'self', text: 'con cita' })
    expect(echo?.replyTo).toBe('id-original')
    expect(echo?.replyExcerpt).toBe('el texto original')
    expect(echo?.replyAuthor).toBe('luna-cauta')

    await until(() => side.received.length > 0, 'peer never received the dm')
    expect(side.received[0]?.envelope.replyTo).toBe('id-original')
    expect(side.received[0]?.envelope.replyExcerpt).toBe('el texto original')
    expect(side.received[0]?.envelope.replyAuthor).toBe('luna-cauta')
  })

  it('a peer dm carrying the reply fields lands them on the channel row (receive mirror)', async () => {
    const { key, side } = await connectThroughManager()

    const reply = await side.engine.sendDm('de vuelta', undefined, {
      replyTo: 'id-original',
      replyExcerpt: 'el texto original',
      replyAuthor: 'zorro-b',
    })
    expect(reply.replyTo).toBe('id-original')
    await until(
      () =>
        (useAppStore.getState().manualDms[key]?.messages ?? []).some(
          (message) => message.text === 'de vuelta' && message.authorId === key,
        ),
      'reply never landed on the channel',
    )

    const row = useAppStore
      .getState()
      .manualDms[key]?.messages.find((message) => message.text === 'de vuelta')
    expect(row?.replyTo).toBe('id-original')
    expect(row?.replyExcerpt).toBe('el texto original')
    expect(row?.replyAuthor).toBe('zorro-b')
  })
})

// ---------------------------------------------------------------------------
// Issue #405 (task 2) — the contacts-only DM acceptance gate never reaches
// the manual path: the gate lives in the ROOM receive path (roomManager's
// handleDmEnvelope), and manual DMs are consented by construction (the SDP
// blobs were exchanged out-of-band). This pins the whole flow — connect,
// both-ways delivery — under the strictest policy.
// ---------------------------------------------------------------------------

describe("issue #405 (task 2) — policy 'contacts' leaves the manual path untouched", () => {
  afterEach(() => {
    // Scoped: the policy is a persisted setting — keep it out of the other
    // describes (this file's afterEach clears storage but not the store).
    useSettingsStore.getState().resetSettings()
  })

  it("policy 'contacts': a manual DM still connects and delivers both ways", async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    const { key, side } = await connectThroughManager()

    // Own send: echoed into the store and delivered to the peer.
    expect(await sendManualDm(key, 'hola manual')).toBe(true)
    expect(useAppStore.getState().manualDms[key]?.messages[0]).toMatchObject({
      text: 'hola manual',
      authorId: 'self',
    })
    await until(() => side.received.length > 0, 'peer never received the dm')
    await until(
      () => useAppStore.getState().manualDms[key]?.messages[0]?.status === 'delivered',
      'receipt never landed',
    )

    // The reverse direction: the peer's dm lands on the channel as always.
    await side.engine.sendDm('hola de vuelta')
    await until(
      () =>
        (useAppStore.getState().manualDms[key]?.messages ?? []).some(
          (message) => message.text === 'hola de vuelta' && message.authorId === key,
        ),
      'reply never landed on the channel',
    )
  })
})

// ---------------------------------------------------------------------------
// Issue #405 (task 4) — the local-only `Message.sealed` badge: the manual
// channel half. A manual channel's payloads are sealed under the ephemeral
// session (§12.2), so both the sent echo and the received row stamp
// `sealed: true` at append — the same all-DMs rule as the room-backed and
// signal backings.
// ---------------------------------------------------------------------------

describe('issue #405 (task 4) — manual DM rows arrive sealed', () => {
  it('the sent echo and the received row both carry sealed: true', async () => {
    const { key, side } = await connectThroughManager()

    // Own send: the echo stamps the flag (additive — `encrypted` untouched).
    expect(await sendManualDm(key, 'hola manual')).toBe(true)
    const own = useAppStore.getState().manualDms[key]?.messages[0]
    expect(own?.authorId).toBe('self')
    expect(own?.sealed).toBe(true)
    expect(own?.encrypted).toBe(false)

    // The reverse direction: the peer's dm lands flagged too.
    await side.engine.sendDm('hola de vuelta')
    await until(
      () =>
        (useAppStore.getState().manualDms[key]?.messages ?? []).some(
          (message) => message.text === 'hola de vuelta' && message.authorId === key,
        ),
      'reply never landed on the channel',
    )
    const landed = useAppStore
      .getState()
      .manualDms[key]
      ?.messages.find((message) => message.text === 'hola de vuelta')
    expect(landed?.sealed).toBe(true)
    expect(landed?.encrypted).toBe(false)
  })
})
