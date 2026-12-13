// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ChatLayout } from '../src/components/chat/ChatLayout'
import * as manager from '../src/lib/p2p/roomManager'
import {
  isSignalChannelJoined,
  resetSignalChannelForTests,
  setGlobalDmEnabled,
} from '../src/lib/p2p/signalChannel'
import { deriveSignalRoomId } from '../src/lib/p2p/signalChannelConstants'
import { createExpirySweepEngine } from '../src/hooks/useExpirySweep'
import { computeFingerprint } from '../src/lib/crypto/identity'
import {
  clearDmKeyCache,
  deriveDmKeyV3,
  dmHeaderAad,
  encryptDm,
} from '../src/lib/crypto/dm'
import {
  buildPresenceCaps,
  createEnvelope,
  DM_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  type Envelope,
} from '../src/lib/p2p/protocol'
import {
  DM_RECEIPT_WINDOW_MS,
  INITIAL_APP_STATE,
  useAppStore,
  type DmChannel,
} from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { en } from '../src/i18n/en'
import {
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #298, task 6 (spec §7.1/§12.1) — the CROSS-CUTTING mixed-build
 * matrix. Tasks 2–3 pinned the pieces in isolation (the protocol tables in
 * tests/protocol.test.ts and the per-path compat matrices in
 * tests/roomManagerDm.test.ts / tests/signalChannelManager.test.ts); this
 * suite runs the matrix END TO END at the highest level the test infra
 * allows: fakeTrystero two-peer scenarios driving the REAL handlers through
 * the roomManager (and once through the signal swarm) into the store and
 * the real ChatLayout, so the acceptance proof covers both the state
 * (`DmChannel.compat`) and the visible UI (composer block + exact copy).
 *
 * The four §12.1 matrix cells, per scenario:
 *   1. OLD BUILD, no announce — a caps-less peer with `ephkeys` (the
 *      pre-#298 world, compatible) and one without (pre-#93, legacy).
 *   2. FOREIGN FORMAT — a peer announcing `dmPv: 3` (#138-era) and one
 *      announcing `dmPv: 5` (the future #137 build): both
 *      `formatIncompatible`, the outdated-app copy renders, and the future
 *      one needs NO new warning code (F2/F4).
 *   3. LYING PEER — a valid announce never steers crypto: an
 *      over-announcement cannot smuggle a foreign-`v` envelope past the
 *      `parseEnvelope` gate, and an under-announcement cannot block an
 *      envelope the gate would open (F1/F6).
 *   4. OLD BUILD IGNORES THE FIELD — our announce serializes with `caps`
 *      as an EXTRA key; a pre-#298 reader picking only the known keys sees
 *      a byte-identical `{nick, fp}` and cannot tell the difference.
 *   5. STUCK-AT-SENT INTERPLAY — a DM into a format-incompatible channel
 *      never receipts: the task-5 sweep surfaces "not confirmed" past the
 *      window and a late receipt still flips the row delivered (F3).
 */

let fake: ReturnType<typeof installFakeTrystero>
let A: FakeRemotePeer

beforeEach(async () => {
  localStorage.clear()
  clearDmKeyCache()
  fake = installFakeTrystero()
  A = await makeFakeRemotePeer('peer-a')
})

afterEach(() => {
  cleanup()
  resetSignalChannelForTests()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  localStorage.clear()
})

/** Real timers throughout: the E2EE receive path chains several Web Crypto
 * threadpool roundtrips (ECDH → HKDF → AES-GCM) that fake timers do not
 * pump; the debounced receipt waits real milliseconds (the
 * tests/roomManagerDm.test.ts precedent). */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 60))
}

function waitForReceiptDebounce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, manager.RECEIPT_DEBOUNCE_MS + 100))
}

/** Polls `cond` with real sleeps (Web Crypto completions must land). */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (cond()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timeout: ${what}`)
}

function dmChannelOf(peerId: string): DmChannel {
  const channel = useAppStore.getState().dms[peerId]
  if (channel === undefined) throw new Error(`dm channel ${peerId} not in store`)
  return channel
}

const textarea = () => screen.getByLabelText('Write a message') as HTMLTextAreaElement
const sendButton = () => screen.getByRole('button', { name: 'Send' })

/** The blocked-state copy (en snapshots; dom-setup pins the locale). */
const LEGACY_COPY = en['dm.legacyPeer']
const OUTDATED_COPY = en['dm.incompatiblePeer']
const DISCONNECTED_COPY = en['dm.peerDisconnected']
const NOT_CONFIRMED_COPY = en['chat.receiptUnconfirmed']
const NOT_CONFIRMED_ARIA = en['chat.receiptUnconfirmedAria']

/** Joins the manager (identity ensured, so the announces carry our caps)
 * into a room and hands back the fake swarm it landed on. */
async function joinRoom(name = 'lobby'): Promise<FakeTrysteroRoom> {
  await manager.ensureSessionIdentity()
  await manager.joinRoom(name)
  return fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
}

/** Introduces `peer` with an EXACT presence payload (the tests drive the
 * raw announce: caps included or not), then the identity `keys` and —
 * unless disabled — the session-ephemeral `ephkeys` announce. */
async function introduce(
  room: FakeTrysteroRoom,
  peer: FakeRemotePeer,
  presence: Record<string, unknown>,
  options: { announceEphemeral?: boolean } = {},
): Promise<void> {
  room.peerJoin(peer.id)
  room.receive('presence', presence, peer.id)
  room.receive('keys', peer.rawPublicKey, peer.id)
  if (options.announceEphemeral !== false) {
    room.receive('ephkeys', peer.ephRawKey, peer.id)
  }
  await flush()
}

/** A caps-less (pre-#298) announce: the exact two-key wire form. */
function legacyPresence(peer: FakeRemotePeer, nick = 'zorro-bravo'): Record<string, unknown> {
  return { nick, fp: peer.fingerprint }
}

/** A #298 announce with the given coarse integers. */
function capsPresence(
  peer: FakeRemotePeer,
  caps: { pv: number; dmPv: number },
  nick = 'zorro-bravo',
): Record<string, unknown> {
  return { nick, fp: peer.fingerprint, caps }
}

/** The manager's announced material as the tests' B side: identity pair
 * (`keys`) plus session-ephemeral pair (`ephkeys`), key + fingerprint. */
async function myAnnouncedMaterial(room: FakeTrysteroRoom): Promise<{
  rawPublicKey: Uint8Array
  fingerprint: string
  ephRawKey: Uint8Array
  ephFingerprint: string
}> {
  await flush()
  const keys = room.action('keys').sends
  expect(keys.length).toBeGreaterThan(0)
  const ephKeys = room.action('ephkeys').sends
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

/** Seals a DM from A's side against the manager's announced material —
 * the v3 derivation over the identity×ephemeral terms (spec §9.2) with
 * the v4 header seal (issue #152). The result carries
 * `v: DM_PROTOCOL_VERSION`; a mixed-build scenario overwrites `v` on the
 * COPY it puts on the wire, exactly what a foreign build produces. */
async function sealFromA(
  text: string,
  toPeerId: string,
  mine: Awaited<ReturnType<typeof myAnnouncedMaterial>>,
): Promise<Envelope> {
  const key = await deriveDmKeyV3(
    A.keypair.privateKey,
    A.ephKeypair.privateKey,
    mine.rawPublicKey,
    mine.ephRawKey,
    A.fingerprint,
    mine.fingerprint,
    A.ephFingerprint,
    mine.ephFingerprint,
  )
  const envelope = createEnvelope({
    from: A.id,
    nick: 'zorro-bravo',
    kind: 'dm',
    to: toPeerId,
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

/**
 * The pre-#298 receive gate, verbatim in spirit: the handler's first lines
 * read `payload?.nick` and `payload?.fp` as strings and nothing else — an
 * old build has NO idea the `caps` key exists, so its whole view of the
 * payload is the known-keys projection below (spec §12.1 matrix cell iv:
 * "an OLD build that does not know the field ignores it on receive").
 */
function oldBuildReader(
  payload: unknown,
): { nick: string; fp: string } | null {
  if (typeof (payload as { nick?: unknown } | null)?.nick !== 'string') return null
  if (typeof (payload as { fp?: unknown } | null)?.fp !== 'string') return null
  const wire = payload as { nick: string; fp: string }
  return { nick: wire.nick, fp: wire.fp }
}

// ---------------------------------------------------------------------------
// Matrix cell 1 — OLD BUILD, no announce (spec §12.1 (i): "a peer WITHOUT
// the announce ... is exactly today's world")
// ---------------------------------------------------------------------------

describe('old build: a peer without the caps announce (spec §12.1 matrix i)', () => {
  it("a caps-less peer with ephkeys: channel compatible, composer enabled — today's world preserved", async () => {
    const room = await joinRoom()
    await introduce(room, A, legacyPresence(A))
    expect(manager.openDmChannel(A.id)).toBe(true)

    const channel = dmChannelOf(A.id)
    expect(channel.available).toBe(true)
    expect(channel.compat).toBe('compatible')

    // Visible UI: nothing blocks, neither hint renders. (The Send button's
    // disabled state on an empty field is the ordinary counter gate, not a
    // compat one — so the composer's openness is proven with real text.)
    render(<ChatLayout />)
    expect(textarea()).toBeEnabled()
    fireEvent.change(textarea(), { target: { value: 'hola' } })
    expect(sendButton()).toBeEnabled()
    expect(screen.queryByText(LEGACY_COPY)).not.toBeInTheDocument()
    expect(screen.queryByText(OUTDATED_COPY)).not.toBeInTheDocument()
  })

  it('a caps-less peer without ephkeys: legacy, composer blocked with the legacy copy (issue #93 unchanged)', async () => {
    const room = await joinRoom()
    await introduce(room, A, legacyPresence(A), { announceEphemeral: false })
    expect(manager.openDmChannel(A.id)).toBe(true)

    const channel = dmChannelOf(A.id)
    expect(channel.available).toBe(true)
    expect(channel.compat).toBe('legacy')

    // Visible UI: the composer hard-blocks with the pre-#93 wording — and
    // ONLY that one (the outdated-app line belongs to the announce states).
    render(<ChatLayout />)
    expect(textarea()).toBeDisabled()
    expect(sendButton()).toBeDisabled()
    expect(screen.getByText(LEGACY_COPY)).toBeInTheDocument()
    expect(screen.queryByText(OUTDATED_COPY)).not.toBeInTheDocument()
    // The peer IS connected: no disconnected chrome either.
    expect(screen.queryByText(DISCONNECTED_COPY)).not.toBeInTheDocument()
  })

  it('our own announce still carries the caps pair toward a caps-less peer (additive send side)', async () => {
    const room = await joinRoom()
    await introduce(room, A, legacyPresence(A))
    for (const send of room.action('presence').sends) {
      expect(send.data).toMatchObject({
        caps: { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION },
      })
    }
  })
})

// ---------------------------------------------------------------------------
// Matrix cell 2 — FOREIGN FORMAT (spec §12.1 (ii): the announce's dmPv is
// foreign to ours → formatIncompatible; F2's window closes visibly and F4's
// future version needs no new warning code)
// ---------------------------------------------------------------------------

describe('foreign format: a peer announcing a foreign dmPv (spec §12.1 matrix ii, F2/F4)', () => {
  it('a #138-era peer announcing {pv:1, dmPv:3}: formatIncompatible, composer blocked with the outdated copy', async () => {
    const room = await joinRoom()
    await introduce(room, A, capsPresence(A, { pv: 1, dmPv: 3 }))
    expect(manager.openDmChannel(A.id)).toBe(true)

    const channel = dmChannelOf(A.id)
    expect(channel.available).toBe(true)
    expect(channel.compat).toBe('formatIncompatible')

    // Visible UI, before anything is typed: the actionable outdated-app
    // guidance — NOT the legacy wording, NOT the disconnected state.
    render(<ChatLayout />)
    expect(textarea()).toBeDisabled()
    expect(sendButton()).toBeDisabled()
    expect(screen.getByText(OUTDATED_COPY)).toBeInTheDocument()
    expect(screen.queryByText(LEGACY_COPY)).not.toBeInTheDocument()
    expect(screen.queryByText(DISCONNECTED_COPY)).not.toBeInTheDocument()
  })

  it('a future #137 peer announcing {pv:1, dmPv:5}: formatIncompatible too — shipping v:5 needs no new warning code (F4)', async () => {
    const room = await joinRoom()
    // The whole warning path is the announced-dmPv ≠ DM_PROTOCOL_VERSION
    // comparison: a version that does not exist yet lands in the SAME state
    // with the SAME copy, with zero new code — this test is that proof.
    await introduce(room, A, capsPresence(A, { pv: 1, dmPv: 5 }))
    expect(manager.openDmChannel(A.id)).toBe(true)

    expect(dmChannelOf(A.id).compat).toBe('formatIncompatible')

    render(<ChatLayout />)
    expect(textarea()).toBeDisabled()
    expect(screen.getByText(OUTDATED_COPY)).toBeInTheDocument()
    expect(screen.queryByText(LEGACY_COPY)).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Matrix cell 3 — LYING PEER (spec §12.1 (iii): "an announcement claiming
// compatibility admits no envelope past the gate, and one claiming
// incompatibility rejects no envelope the gate would open" — the announce
// is a UX hint, never a crypto input, F1/F6)
// ---------------------------------------------------------------------------

describe('lying peer: the announce never steers crypto (spec §12.1 matrix iii, F1/F6)', () => {
  it('an over-announcing peer (valid {pv:1, dmPv:4}) sending a v:3 DM: the envelope dies at the v gate — no row, no receipt', async () => {
    const room = await joinRoom()
    // The announce is VALID and claims compatibility: if anything steered
    // crypto from it, this is where a smuggled envelope would pass.
    await introduce(room, A, capsPresence(A, { pv: 1, dmPv: DM_PROTOCOL_VERSION }))
    manager.openDmChannel(A.id)
    expect(dmChannelOf(A.id).compat).toBe('compatible')

    const mine = await myAnnouncedMaterial(room)
    const envelope = await sealFromA('hola desde una build mentirosa', manager.getSelfPeerId(), mine)
    // What a #138-era (or hostile) build puts on the wire: a v:3 dm. The
    // announcement said v:4 — per-envelope truth wins (§7.3).
    room.receive('dm', { ...envelope, v: 3 }, A.id)
    await flush()

    // No message row appears — and no debounced receipt either (§7.3
    // silence): the announcement never admitted it past the gate. (The
    // channel itself exists — it was opened and flagged compatible by the
    // announce — but the dropped envelope left ZERO rows on it.)
    expect(dmChannelOf(A.id).messages).toHaveLength(0)
    await waitForReceiptDebounce()
    expect(room.action('receipt').sends).toHaveLength(0)
  })

  it('an under-announcing peer ({pv:1, dmPv:3}) sending a well-sealed v:4 DM: it lands anyway — full delivery semantics intact', async () => {
    const room = await joinRoom()
    // The announce claims incompatibility: the channel state (and the
    // composer) say formatIncompatible — the UX hint does its job...
    await introduce(room, A, capsPresence(A, { pv: 1, dmPv: 3 }))
    manager.openDmChannel(A.id)
    expect(dmChannelOf(A.id).compat).toBe('formatIncompatible')

    // ...but the envelope is judged by its OWN v: a correctly sealed v4 dm
    // from that same peer opens, lands and is receipted exactly as if no
    // announce had ever been read.
    const mine = await myAnnouncedMaterial(room)
    const envelope = await sealFromA('la verdad del sobre', manager.getSelfPeerId(), mine)
    expect(envelope.v).toBe(DM_PROTOCOL_VERSION)
    room.receive('dm', envelope, A.id)
    await flush()

    const channel = dmChannelOf(A.id)
    expect(channel.messages).toHaveLength(1)
    expect(channel.messages[0]).toMatchObject({
      id: envelope.id,
      authorId: A.id,
      text: 'la verdad del sobre',
      status: 'delivered',
    })
    // The UX hint stands untouched by the delivery: the channel keeps the
    // announced state — the announce never flipped because a message opened.
    expect(channel.compat).toBe('formatIncompatible')
    // And the receiver answers a receipt, full delivery semantics (§7.1).
    await waitForReceiptDebounce()
    const receipt = room.lastSend('receipt')
    expect(receipt.data).toEqual({ ids: [envelope.id] })
    expect(receipt.options).toEqual({ target: A.id })
  })
})

// ---------------------------------------------------------------------------
// Matrix cell 4 — OLD BUILD IGNORES THE FIELD (spec §12.1 (iv): "an OLD
// build that does not know the field ignores it on receive and omits it on
// send — byte-identical behavior, the additive case")
// ---------------------------------------------------------------------------

describe('old build ignores the field: additive-field safety (spec §12.1 matrix iv)', () => {
  it('our presence announce serializes with caps and rm as EXTRA keys; a pre-#386 reader sees the byte-identical {nick, fp}', async () => {
    const room = await joinRoom()
    // The directed join burst is a real presence send: introduce the peer
    // (a pre-#298 receiver, no less) and capture what THIS build announced.
    await introduce(room, A, legacyPresence(A))

    // The payload THIS build actually put on the wire...
    const wire = JSON.parse(JSON.stringify(room.lastSend('presence').data)) as Record<
      string,
      unknown
    >
    // ...serializes with the known keys intact and the additive extras
    // after them: caps (#298) and the per-swarm mode marker rm (#386).
    expect(Object.keys(wire)).toEqual(['nick', 'fp', 'caps', 'rm'])
    expect(wire.caps).toEqual(buildPresenceCaps())
    expect(wire.rm).toBe('public')

    // The old build's whole view of it: the known-keys projection. It
    // parses, it equals our honest nick/fp, and it is INDISTINGUISHABLE
    // from the pre-#298 two-key announce — the old build cannot tell the
    // difference, so its behavior is unaffected by construction.
    const seenByOldBuild = oldBuildReader(wire)
    expect(seenByOldBuild).toEqual({
      nick: useAppStore.getState().identity?.nickname,
      fp: useAppStore.getState().identity?.fingerprint,
    })
    const { nick, fp, ...rest } = wire
    void nick
    void fp
    expect(rest).toEqual({ caps: wire.caps, rm: wire.rm }) // the ONLY difference: the extra keys
    expect(oldBuildReader({ nick: wire.nick, fp: wire.fp })).toEqual(seenByOldBuild)
    // No crash on the extras' values themselves, whatever they hold: the
    // reader never touches them.
    expect(oldBuildReader({ nick: wire.nick, fp: wire.fp, caps: 'garbage', rm: 'garbage' })).toEqual(
      seenByOldBuild,
    )
  })

  it('the signal-swarm whoami announce round-trips the same way (the §12.5 announce carries the field too)', async () => {
    await manager.ensureSessionIdentity()
    const signalRoomId = await deriveSignalRoomId()
    setGlobalDmEnabled(true)
    await until(() => isSignalChannelJoined(), 'signal swarm joined')
    // The fake room of the swarm, matched through the recorded join configs
    // (the room's own id field is private — the contactFlow precedent).
    let swarm: FakeTrysteroRoom | undefined
    for (let i = fake.configs.length - 1; i >= 0; i -= 1) {
      if (fake.configs[i]?.roomId === signalRoomId) {
        swarm = fake.rooms[i] as FakeTrysteroRoom
        break
      }
    }
    if (swarm === undefined) throw new Error('signal swarm room not found')

    // The directed join burst is the swarm's presence send (§12.5): a
    // pre-#298 swarm peer joins and this build announces to it.
    swarm.peerJoin(A.id)
    await flush()

    // The announce this build put on the swarm...
    const announce = swarm.lastSend('whoami').data
    expect(announce).toMatchObject({
      caps: { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION },
    })
    const wire = JSON.parse(JSON.stringify(announce)) as Record<string, unknown>

    // ...is additive for the pre-#298 swarm peers exactly like the room
    // presence: known keys intact, one extra key, identical old-build view.
    expect(Object.keys(wire)).toEqual(['nick', 'fp', 'caps'])
    expect(oldBuildReader(wire)).toEqual({
      nick: useAppStore.getState().identity?.nickname,
      fp: useAppStore.getState().identity?.fingerprint,
    })
    // The declared fp is the honest canonical one (issue #150 keeps it on
    // the wire for older builds) — the old build's only identity source.
    expect(typeof wire.fp).toBe('string')
    expect((wire.fp as string).length).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// Matrix cell 5 — STUCK-AT-SENT INTERPLAY (F3 × task 5): a DM into a
// format-incompatible channel never receives a receipt, the single sweep
// tick stops it looking in-flight past DM_RECEIPT_WINDOW_MS, and a late
// receipt still flips it delivered (the cue cannot latch).
// ---------------------------------------------------------------------------

describe('stuck-at-sent interplay with a format-incompatible peer (F3, task 5 sweep)', () => {
  it('the DM never receipts, the sweep surfaces "not confirmed", and a late receipt still flips it delivered', async () => {
    const room = await joinRoom()
    // The #138-era counterpart: the channel is visibly formatIncompatible
    // (cell 2) — yet the send itself is a manager-level act that never
    // consults the announce: the envelope goes to the wire with OUR v4.
    await introduce(room, A, capsPresence(A, { pv: 1, dmPv: 3 }))
    manager.openDmChannel(A.id)
    expect(dmChannelOf(A.id).compat).toBe('formatIncompatible')

    const envelope = await manager.sendDm(A.id, 'hacia el vacío')
    expect(envelope).not.toBeNull()
    expect(envelope?.v).toBe(DM_PROTOCOL_VERSION)
    expect(room.lastSend('dm').options).toEqual({ target: A.id })
    const row = dmChannelOf(A.id).messages[0]
    expect(row).toMatchObject({ id: envelope?.id, authorId: 'self', status: 'sent' })
    const sentAt = row?.ts as number

    // No receipt ever comes: past the window, the task-5 pass through the
    // session sweep flags the row — it stops looking in-flight.
    let now = sentAt + DM_RECEIPT_WINDOW_MS - 1
    const engine = createExpirySweepEngine({ now: () => now })
    engine.tick()
    expect(dmChannelOf(A.id).messages[0]?.receiptUnconfirmed).toBeUndefined()
    now = sentAt + DM_RECEIPT_WINDOW_MS
    engine.tick()
    expect(dmChannelOf(A.id).messages[0]?.receiptUnconfirmed).toBe(true)

    // Visible UI: the muted fragment next to the surviving ✓ — "sent, never
    // confirmed" (the aria speaks the full honest sentence).
    render(<ChatLayout />)
    expect(screen.getByText(NOT_CONFIRMED_COPY)).toBeInTheDocument()
    expect(screen.getByLabelText(NOT_CONFIRMED_ARIA)).toBeInTheDocument()

    // The peer (a repaired build, a relay duplication, an honest ack after
    // all) receipts LATE: the row flips delivered and the cue is gone —
    // "delivered always wins over a stale flag".
    room.receive('receipt', { ids: [envelope?.id as string] }, A.id)
    expect(dmChannelOf(A.id).messages[0]).toMatchObject({ status: 'delivered' })

    cleanup()
    render(<ChatLayout />)
    expect(screen.queryByText(NOT_CONFIRMED_COPY)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(NOT_CONFIRMED_ARIA)).not.toBeInTheDocument()
  })
})
