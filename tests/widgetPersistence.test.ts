// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { GritosChatElement } from '../src/widget'
import * as manager from '../src/lib/p2p/roomManager'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'
import { PROTOCOL_VERSION, type Envelope } from '../src/lib/p2p/protocol'

/**
 * Issue #438 — the zero-trace embed default, pinned the #433 way: a FULL
 * mounted widget lifecycle (connect → join → receive → send → panic →
 * destroy) with `persistence` UNSET (the `'none'` default) performs ZERO
 * `localStorage`/`sessionStorage` writes and ZERO `indexedDB.open` calls —
 * all three surfaces spied. A contrast test proves the spies bite: the
 * very same lifecycle under `persistence="localStorage"` writes the
 * documented engine records.
 *
 * Spy mechanics (the ephemeralPersistence.test.ts conventions): jsdom
 * Storage methods live on `Storage.prototype` (both storages share it), and
 * per-instance spyOn does not intercept — so the probes patch the prototype
 * ONCE and catch writes through ANY Storage instance.
 */

let fake: ReturnType<typeof installFakeTrystero>
let setItemSpy: ReturnType<typeof vi.spyOn>
let removeItemSpy: ReturnType<typeof vi.spyOn>
let idbOpenSpy: ReturnType<typeof vi.fn>
let mounted: GritosChatElement[] = []

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  fake = installFakeTrystero()
  setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
  removeItemSpy = vi.spyOn(Storage.prototype, 'removeItem')
  idbOpenSpy = vi.fn()
  vi.stubGlobal('indexedDB', { open: idbOpenSpy })
})

afterEach(() => {
  document.body.innerHTML = ''
  for (const element of mounted) element.destroy()
  mounted = []
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

function track(element: GritosChatElement): GritosChatElement {
  mounted.push(element)
  return element
}

/** Mounts an inline element with the spies already in place. */
function mountInline(attributes: Record<string, string> = {}): GritosChatElement {
  const element = track(new GritosChatElement())
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  document.body.appendChild(element)
  return element
}

async function untilJoined(element: GritosChatElement): Promise<string> {
  await vi.waitFor(() => expect(element.joined).toBe(true), { timeout: 15_000, interval: 25 })
  return element.roomId as string
}

/** Drives a full conversation: a connected peer + one inbound message. */
async function conversation(element: GritosChatElement): Promise<void> {
  const roomId = await untilJoined(element)
  const room = fake.rooms.find((entry) => entry.selfInfo.roomId === roomId) as FakeTrysteroRoom
  const peer = await makeFakeRemotePeer('peer-1')
  await fakePeerJoins(room, peer, { nick: 'luna' })
  const envelope: Envelope = {
    v: PROTOCOL_VERSION,
    id: crypto.randomUUID(),
    ts: Date.now(),
    from: 'peer-1',
    nick: 'luna',
    kind: 'chat',
    enc: false,
    iv: null,
    body: 'from the wire',
  }
  room.receive('chat', envelope, 'peer-1')
  await vi.waitFor(
    () => expect(element.shadowRoot!.querySelector('[data-message-id]')).not.toBeNull(),
    { timeout: 10_000, interval: 25 },
  )
  const input = element.shadowRoot!.querySelector<HTMLInputElement>('.composer input') as HTMLInputElement
  input.value = 'from the widget'
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  await vi.waitFor(
    () => expect(element.shadowRoot!.querySelectorAll('[data-message-id]')).toHaveLength(2),
    { timeout: 10_000, interval: 25 },
  )
}

/** The write/open half of the acceptance: zero writes on ANY storage surface. */
function expectZeroStorageWrites(): void {
  expect(setItemSpy).not.toHaveBeenCalled()
  expect(removeItemSpy).not.toHaveBeenCalled()
  expect(idbOpenSpy).not.toHaveBeenCalled()
}

describe('persistence="none" (the embed default) is zero-trace', () => {
  it('a full mounted lifecycle performs zero storage writes and zero IndexedDB opens', async () => {
    const element = mountInline({ room: 'lobby' })
    await conversation(element)
    // The panic wipe (the widget's own quick-exit) — the strongest teardown.
    await element.panic()
    expectZeroStorageWrites()
    expect(manager.getActiveRoomCount()).toBe(0)
    // The slot is free: a fresh client is immediately creatable.
    const { createGritosClient } = await import('../src/lib/client/client')
    const probe = createGritosClient({ appId: 'probe' })
    expect(probe.getRooms()).toStrictEqual([])
    probe.destroy()
    expect(setItemSpy).not.toHaveBeenCalled()
    expect(idbOpenSpy).not.toHaveBeenCalled()
  })

  it('connect → join → receive → send → destroy leaves no trace either', async () => {
    const element = mountInline({ room: 'lobby' })
    await conversation(element)
    element.destroy()
    expectZeroStorageWrites()
    expect(manager.getActiveRoomCount()).toBe(0)
  })

  it('the launcher variant (lazy client, drawer open, badge, panic) is equally silent', async () => {
    const element = mountInline({ room: 'lobby', mode: 'launcher' })
    const fab = element.shadowRoot!.querySelector('.fab') as HTMLButtonElement
    fab.click()
    await conversation(element)
    element.destroy()
    expectZeroStorageWrites()
  })

  it('an explicit persistence="none" attribute behaves like the default', async () => {
    const element = mountInline({ room: 'lobby', persistence: 'none' })
    await conversation(element)
    element.destroy()
    expectZeroStorageWrites()
  })
})

describe('contrast: persistence="localStorage" writes (the spies bite)', () => {
  it('the same lifecycle under the opt-in mode writes the engine records', async () => {
    const element = mountInline({ room: 'lobby', persistence: 'localStorage' })
    await conversation(element)
    const callsOn = (spy: Mock): number => spy.mock.calls.length
    expect(callsOn(setItemSpy)).toBeGreaterThan(0) // the engine's own records landed
    element.destroy()
  })

  it('the widget itself never writes storage keys of its own', async () => {
    // Even in the persisted mode the WIDGET adds no sixth key: every write
    // belongs to the engine's `gritos:*` namespace (its identity/settings).
    const element = mountInline({ room: 'lobby', persistence: 'localStorage' })
    await conversation(element)
    for (const call of setItemSpy.mock.calls) {
      expect(String(call[0])).toMatch(/^gritos:/)
    }
    element.destroy()
  })
})
