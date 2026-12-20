// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountGritosWidget } from '../src/widget'
import {
  DEFAULT_WIDGET_APP_ID,
  GritosChatElement,
  defineGritosElement,
  GRITOS_CHAT_EVENTS,
} from '../src/widget'
import { createGritosClient } from '../src/lib/client/client'
import type { GritosClient } from '../src/lib/client/types'
import * as manager from '../src/lib/p2p/roomManager'
import { runtimeGritosConfig } from '../src/lib/core/config'
import { deriveRoomId, deriveSealedRoomId } from '../src/lib/crypto/hashes'
import {
  PROTOCOL_VERSION,
  type Envelope,
} from '../src/lib/p2p/protocol'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #438 — `<gritos-chat>`: registration (the plain-HTML upgrade path),
 * the attribute surface, both render modes, the imperative API, the DOM
 * events, the accessibility surface (Esc, focus trap, ARIA labels), the
 * panic quick-exit and the private/sealed passphrase gate — driven against
 * the SAME fake transport the engine suites use, so every protocol fact
 * (room derivation, wire sends, receipts) is the real engine's.
 */

let fake: ReturnType<typeof installFakeTrystero>
let mounted: GritosChatElement[] = []

beforeEach(() => {
  fake = installFakeTrystero()
})

afterEach(() => {
  // Removal tears the session down through disconnectedCallback; an
  // explicit destroy() covers elements never appended.
  document.body.innerHTML = ''
  for (const element of mounted) element.destroy()
  mounted = []
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
})

/** Tracks an element for suite-wide teardown. */
function track(element: GritosChatElement): GritosChatElement {
  mounted.push(element)
  return element
}

/** Mounts an inline element with the given attributes into the document. */
function mountInline(attributes: Record<string, string> = {}): GritosChatElement {
  const element = track(new GritosChatElement())
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  document.body.appendChild(element)
  return element
}

/** Mounts a launcher element (lazy: no client until the drawer opens). */
function mountLauncher(attributes: Record<string, string> = {}): GritosChatElement {
  return mountInline({ mode: 'launcher', ...attributes })
}

/** Waits for the element's join to settle (identity crypto runs on real timers). */
async function untilJoined(element: GritosChatElement): Promise<string> {
  await vi.waitFor(() => expect(element.joined).toBe(true), { timeout: 15_000, interval: 25 })
  return element.roomId as string
}

/** The fake swarm room for an element's current join. */
function roomOf(element: GritosChatElement): FakeTrysteroRoom {
  const room = fake.rooms.find((entry) => entry.selfInfo.roomId === element.roomId)
  expect(room, 'fake swarm room for the joined element').toBeDefined()
  return room as FakeTrysteroRoom
}

/** The launcher drawer of a launcher-mode element. */
function drawerOf(element: GritosChatElement): HTMLElement {
  return element.shadowRoot!.querySelector('.drawer') as HTMLElement
}

/** Introduces a full v2-capable fake peer (join + presence + keys + ephkeys). */
async function connectedPeer(roomId: string, peerId = 'peer-1', nick = 'luna') {
  const peer = await makeFakeRemotePeer(peerId)
  const room = fake.rooms.find((entry) => entry.selfInfo.roomId === roomId) as FakeTrysteroRoom
  await fakePeerJoins(room, peer, { nick })
  return { peer, room }
}

/** A valid plaintext chat envelope "from the wire". */
function chatEnvelope(overrides: Partial<Envelope> = {}): Envelope {
  return {
    v: PROTOCOL_VERSION,
    id: crypto.randomUUID(),
    ts: Date.now(),
    from: 'peer-1',
    nick: 'luna',
    kind: 'chat',
    enc: false,
    iv: null,
    body: 'hola',
    ...overrides,
  }
}

/** One recorded CustomEvent of the given widget event name. */
function record(element: GritosChatElement, name: string): { events: unknown[]; unsub: () => void } {
  const events: unknown[] = []
  const listener = (event: Event): void => {
    events.push((event as CustomEvent).detail)
  }
  element.addEventListener(name, listener)
  return { events, unsub: () => element.removeEventListener(name, listener) }
}

/** The shadow-DOM composer input. */
function composerInputOf(element: GritosChatElement): HTMLInputElement {
  return element.shadowRoot!.querySelector<HTMLInputElement>('.composer input') as HTMLInputElement
}

// ---------------------------------------------------------------------------
// Registration — the plain-HTML consumer proof
// ---------------------------------------------------------------------------

describe('registration (the 5-line-script consumer path)', () => {
  it('importing the module defines <gritos-chat> and a plain HTML tag upgrades', async () => {
    expect(defineGritosElement()).toBe(GritosChatElement)
    expect(customElements.get('gritos-chat')).toBe(GritosChatElement)
    // The consumer flow: a bare tag in static HTML, zero JS configuration.
    const ready = new Promise<CustomEvent>((resolve) => {
      document.body.addEventListener(GRITOS_CHAT_EVENTS.ready, (event) => {
        resolve(event as CustomEvent)
      }, { once: true })
    })
    document.body.innerHTML = '<gritos-chat room="class-101" mode="launcher"></gritos-chat>'
    const element = document.querySelector('gritos-chat') as GritosChatElement
    track(element)
    expect(element.shadowRoot).not.toBeNull()
    const detail = (await ready).detail
    expect(detail).toEqual({ appId: DEFAULT_WIDGET_APP_ID, room: 'class-101', mode: 'launcher' })
    expect(element.appId).toBe(DEFAULT_WIDGET_APP_ID)
    // Launcher mode creates NO client until opened: the engine slot is free.
    const probe: GritosClient = createGritosClient({ appId: 'probe' })
    expect(probe.getRooms()).toEqual([])
    probe.destroy()
  })

  it('defineGritosElement is idempotent (double <script> tags are safe)', () => {
    expect(() => defineGritosElement()).not.toThrow()
    expect(() => defineGritosElement()).not.toThrow()
    expect(customElements.get('gritos-chat')).toBe(GritosChatElement)
  })
})

// ---------------------------------------------------------------------------
// Inline mode: join, feed, send, presence, events
// ---------------------------------------------------------------------------

describe('inline mode', () => {
  it('connects, joins the room, and renders the header with room + status', async () => {
    const element = mountInline({ room: 'lobby' })
    expect(element.shadowRoot!.querySelector('[role="region"]')).not.toBeNull()
    const roomId = await untilJoined(element)
    expect(element.roomId).toBe(await deriveRoomId('lobby'))
    expect(element.shadowRoot!.querySelector('.header-room')?.textContent).toBe('lobby')
    await connectedPeer(roomId)
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('.status-dot')?.className).toContain('connected'),
      { timeout: 5_000, interval: 25 },
    )
    expect(element.shadowRoot!.textContent).toContain('1 in the room')
  })

  it('sends the composer text on Enter and renders the own bubble + event', async () => {
    const element = mountInline({ room: 'lobby' })
    const messages = record(element, GRITOS_CHAT_EVENTS.message)
    const roomId = await untilJoined(element)
    const input = composerInputOf(element)
    input.value = 'hello, world'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(messages.events).toHaveLength(1), { timeout: 5_000, interval: 25 })
    expect(messages.events[0]).toMatchObject({
      roomId,
      direction: 'outgoing',
      message: { text: 'hello, world', own: true },
    })
    const row = element.shadowRoot!.querySelector('[data-message-id]')
    expect(row?.classList.contains('own')).toBe(true)
    expect(row?.querySelector('.bubble')?.textContent).toBe('hello, world')
    // The wire carries the chat (flushed on the peer join).
    const room = roomOf(element)
    await connectedPeer(roomId)
    expect(room.action('chat').sends.map((send) => (send.data as Envelope).body)).toContain('hello, world')
  })

  it('renders a peer message with safe markdown, nickname and the incoming event', async () => {
    const element = mountInline({ room: 'lobby', features: 'replies' })
    const messages = record(element, GRITOS_CHAT_EVENTS.message)
    const roomId = await untilJoined(element)
    const room = roomOf(element)
    await connectedPeer(roomId)
    room.receive('chat', chatEnvelope({ body: '**bold** and [site](https://ok.example)' }), 'peer-1')
    await vi.waitFor(() => expect(messages.events).toHaveLength(1), { timeout: 5_000, interval: 25 })
    expect(messages.events[0]).toMatchObject({
      roomId,
      direction: 'incoming',
      message: { text: '**bold** and [site](https://ok.example)', authorNick: 'luna' },
    })
    const row = element.shadowRoot!.querySelector('[data-message-id]')
    expect(row?.querySelector('strong')?.textContent).toBe('bold')
    const link = row?.querySelector('a')
    expect(link?.getAttribute('href')).toBe('https://ok.example')
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(row?.querySelector('.row-author')?.textContent).toBe('luna')
    // The replies feature gives every incoming row its reply affordance.
    expect(row?.querySelector('[aria-label="Reply"]')).not.toBeNull()
  })

  it('fires gritos:peer-change on peer join/leave with the live count', async () => {
    const element = mountInline({ room: 'lobby' })
    const peerEvents = record(element, GRITOS_CHAT_EVENTS.peerChange)
    const roomId = await untilJoined(element)
    await connectedPeer(roomId, 'peer-7', 'sage')
    await vi.waitFor(() => expect(peerEvents.events.length).toBeGreaterThan(0), { timeout: 5_000, interval: 25 })
    // The join event carries the transport placeholder; presence refines it.
    expect(peerEvents.events[0]).toMatchObject({
      roomId,
      kind: 'joined',
      peerId: 'peer-7',
      nickname: 'peer-7',
      peerCount: 1,
    })
    await vi.waitFor(
      () => expect(peerEvents.events).toContainEqual(
        expect.objectContaining({ roomId, kind: 'updated', peerId: 'peer-7', nickname: 'sage' }),
      ),
      { timeout: 5_000, interval: 25 },
    )
    const room = roomOf(element)
    room.peerLeave('peer-7')
    await vi.waitFor(
      () => expect(peerEvents.events.at(-1)).toMatchObject({ kind: 'left', peerId: 'peer-7', peerCount: 0 }),
      { timeout: 5_000, interval: 25 },
    )
  })

  it('no room attribute renders the documented no-room state + error event', async () => {
    // The error fires synchronously inside connectedCallback — record first.
    const element = track(new GritosChatElement())
    const errors = record(element, GRITOS_CHAT_EVENTS.error)
    document.body.appendChild(element)
    await vi.waitFor(() => expect(errors.events).toHaveLength(1), { timeout: 5_000, interval: 25 })
    expect(errors.events[0]).toMatchObject({ code: 'widget:no-room' })
    expect(element.shadowRoot!.textContent).toContain('No chat room configured')
    expect(element.joined).toBe(false)
  })

  it('invalid relays surface the structured invalid_relay error (config error state)', async () => {
    const element = track(new GritosChatElement())
    element.setAttribute('room', 'lobby')
    element.setAttribute('relays', 'not-a-url')
    const errors = record(element, GRITOS_CHAT_EVENTS.error)
    document.body.appendChild(element)
    await vi.waitFor(() => expect(errors.events).toHaveLength(1), { timeout: 5_000, interval: 25 })
    expect(errors.events[0]).toMatchObject({ code: 'invalid_relay' })
    expect(element.joined).toBe(false)
  })

  it('works with custom relays and app-id (the acceptance pair)', async () => {
    const element = mountInline({
      room: 'lobby',
      'app-id': 'journalist-desk',
      relays: 'wss://relay1.example,wss://relay2.example',
    })
    await untilJoined(element)
    expect(element.appId).toBe('journalist-desk')
    expect(runtimeGritosConfig().appId).toBe('journalist-desk')
    expect(runtimeGritosConfig().relays).toEqual(['wss://relay1.example', 'wss://relay2.example'])
  })

  it('accepts the JSON-array relays spelling', async () => {
    const element = mountInline({ room: 'lobby', relays: '["wss://a.example","wss://b.example"]' })
    await untilJoined(element)
    expect(runtimeGritosConfig().relays).toEqual(['wss://a.example', 'wss://b.example'])
  })

  it('persistence defaults to none; the attribute opts into localStorage', async () => {
    const element = mountInline({ room: 'lobby' })
    await untilJoined(element)
    expect(runtimeGritosConfig().persistence).toBe('none')
    element.destroy()
    const persisted = mountInline({ room: 'lobby', persistence: 'localStorage' })
    await untilJoined(persisted)
    expect(runtimeGritosConfig().persistence).toBe('localStorage')
  })

  it('a second widget while one client is alive renders the structured limit error', async () => {
    const first = mountInline({ room: 'lobby' })
    await untilJoined(first)
    const second = track(new GritosChatElement())
    second.setAttribute('room', 'other')
    const errors = record(second, GRITOS_CHAT_EVENTS.error)
    document.body.appendChild(second)
    await vi.waitFor(() => expect(errors.events).toHaveLength(1), { timeout: 5_000, interval: 25 })
    expect(errors.events[0]).toMatchObject({ code: 'already_initialized' })
    expect(second.joined).toBe(false)
  })

  it('the nickname attribute presets the identity; live changes take effect', async () => {
    const element = mountInline({ room: 'lobby' })
    const roomId = await untilJoined(element)
    await connectedPeer(roomId)
    // The preset rides the session identity: the echo's author is 'nova'.
    element.setAttribute('nickname', 'nova')
    const input = composerInputOf(element)
    input.value = 'first'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(
      () => {
        const rows = element.shadowRoot!.querySelectorAll('[data-message-id]')
        expect(rows.length).toBe(1)
        expect(rows[0]?.querySelector('.row-author')?.textContent).toBe('nova')
      },
      { timeout: 5_000, interval: 25 },
    )
    // A live attribute change re-announces under the new nick.
    element.setAttribute('nickname', 'sekela')
    input.value = 'second'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(
      () => {
        const rows = element.shadowRoot!.querySelectorAll('[data-message-id]')
        expect(rows.length).toBe(2)
        expect(rows[1]?.querySelector('.row-author')?.textContent).toBe('sekela')
      },
      { timeout: 5_000, interval: 25 },
    )
  })
})

// ---------------------------------------------------------------------------
// Launcher mode: lazy join, drawer semantics, unread badge, focus trap
// ---------------------------------------------------------------------------

describe('launcher mode', () => {
  it('creates no client and joins nothing until the drawer opens', async () => {
    const element = mountLauncher({ room: 'lobby' })
    expect(element.shadowRoot!.querySelector('.fab')).not.toBeNull()
    expect(element.shadowRoot!.querySelector('.drawer')?.hasAttribute('hidden')).toBe(true)
    expect(element.joined).toBe(false)
    const probe: GritosClient = createGritosClient({ appId: 'probe' })
    probe.destroy() // proves the widget holds no client (the slot was free)
  })

  it('opens the drawer (lazy join), traps Esc, and restores focus to the opener', async () => {
    const element = mountLauncher({ room: 'lobby' })
    const closed = record(element, GRITOS_CHAT_EVENTS.closed)
    const fab = element.shadowRoot!.querySelector<HTMLButtonElement>('.fab') as HTMLButtonElement
    expect(fab.getAttribute('aria-haspopup')).toBe('dialog')
    expect(fab.getAttribute('aria-expanded')).toBe('false')
    // jsdom cannot apply focus INSIDE a shadow tree (activeElement reports
    // the host), but focus() CALLS are recorded — the assertions below pin
    // the mechanism: focus moves into the drawer on open, and the opener
    // captured before open receives a focus() call on close.
    const close = drawerOf(element).querySelector('[aria-label="Close chat"]') as HTMLElement
    const closeFocus = vi.spyOn(close, 'focus')
    const restoreFocus = vi.spyOn(document.body, 'focus')
    fab.click()
    const drawer = drawerOf(element)
    expect(drawer.hasAttribute('hidden')).toBe(false)
    expect(fab.getAttribute('aria-expanded')).toBe('true')
    expect(closeFocus).toHaveBeenCalled() // focus moved into the drawer
    await untilJoined(element)
    // Esc closes and hands focus back to the captured opener.
    drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    expect(drawer.hasAttribute('hidden')).toBe(true)
    expect(closed.events).toEqual([{ reason: 'user' }])
    expect(restoreFocus).toHaveBeenCalled() // the capture target got focus() back
    // Reopening reuses the live session (no second join flow).
    fab.click()
    expect(element.joined).toBe(true)
  })

  it('shows the localized launcher label; launcher-label overrides it; lang="es" translates', () => {
    const element = mountLauncher({ room: 'lobby' })
    const fabText = (): string => {
      const fab = element.shadowRoot!.querySelector('.fab') as HTMLElement
      return fab.textContent ?? ''
    }
    expect(fabText()).toContain('Chat with us')
    // A language switch re-labels the localized default…
    element.setAttribute('lang', 'es')
    expect(fabText()).toContain('Habla con nosotros')
    // …and an explicit launcher-label wins over any locale default.
    element.launcherLabel = 'Talk to someone now'
    expect(fabText()).toContain('Talk to someone now')
    expect(fabText()).not.toContain('Habla')
  })

  it('accumulates an unread badge while closed and clears it on open', async () => {
    const element = mountLauncher({ room: 'lobby' })
    const fab = element.shadowRoot!.querySelector('.fab') as HTMLButtonElement
    const badge = element.shadowRoot!.querySelector('.badge') as HTMLElement
    // Open → join → close: the closed drawer accumulates unread messages.
    fab.click()
    const roomId = await untilJoined(element)
    const room = roomOf(element)
    await connectedPeer(roomId)
    drawerOf(element).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('.drawer')?.hasAttribute('hidden')).toBe(true),
      { timeout: 5_000, interval: 25 },
    )
    room.receive('chat', chatEnvelope({ body: 'psst' }), 'peer-1')
    await vi.waitFor(() => expect(badge.hidden).toBe(false), { timeout: 5_000, interval: 25 })
    expect(badge.textContent).toBe('1')
    expect(fab.getAttribute('aria-label')).toContain('1 unread')
    fab.click()
    expect(badge.hidden).toBe(true)
    expect(fab.getAttribute('aria-label')).not.toContain('unread')
  })

  it('traps Tab inside the drawer (wraps forward and backward)', async () => {
    const element = mountLauncher({ room: 'lobby' })
    const drawer = element.shadowRoot!.querySelector('.drawer') as HTMLElement
    const fab = element.shadowRoot!.querySelector('.fab') as HTMLButtonElement
    fab.click()
    await untilJoined(element)
    const close = drawer.querySelector('[aria-label="Close chat"]') as HTMLElement
    const send = drawer.querySelector('[aria-label="Send message"]') as HTMLElement
    const closeFocus = vi.spyOn(close, 'focus')
    const sendFocus = vi.spyOn(send, 'focus')
    // Backward from the first focusable wraps to the last.
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    expect(sendFocus).toHaveBeenCalled()
    // Forward from the last focusable wraps to the first.
    send.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(closeFocus).toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Private / sealed rooms: the passphrase gate and the programmatic secret
// ---------------------------------------------------------------------------

describe('room modes and the passphrase gate', () => {
  it('private rooms defer the join behind a password gate; submit joins the derived swarm', async () => {
    const element = mountInline({ room: 'lobby', 'room-mode': 'private' })
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('input[type="password"]')).not.toBeNull(),
      { timeout: 5_000, interval: 25 },
    )
    expect(element.joined).toBe(false)
    const gate = element.shadowRoot!.querySelector('input[type="password"]') as HTMLInputElement
    gate.value = 'pw'
    const form = element.shadowRoot!.querySelector('form.gate') as HTMLFormElement
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    const roomId = await untilJoined(element)
    expect(roomId).toBe(await deriveRoomId('lobby', 'pw'))
  })

  it('sealed rooms gate on the passphrase and join the public-discovery sealed swarm', async () => {
    const element = mountInline({ room: 'lobby', 'room-mode': 'sealed' })
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('input[type="password"]')).not.toBeNull(),
      { timeout: 5_000, interval: 25 },
    )
    const gate = element.shadowRoot!.querySelector('input[type="password"]') as HTMLInputElement
    gate.value = 'shh'
    const form = element.shadowRoot!.querySelector('form.gate') as HTMLFormElement
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    const roomId = await untilJoined(element)
    expect(roomId).toBe(await deriveSealedRoomId('lobby'))
  })

  it('join() rejects with widget:passphrase-required and shows the gate', async () => {
    const element = mountInline({ room: 'lobby', 'room-mode': 'private' })
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('form.gate')).not.toBeNull(),
      { timeout: 5_000, interval: 25 },
    )
    await expect(element.join()).rejects.toMatchObject({ code: 'widget:passphrase-required' })
    expect(element.joined).toBe(false)
    expect(element.shadowRoot!.querySelector('form.gate')).not.toBeNull()
  })

  it('the secret property joins a private room WITHOUT the gate (mount API)', async () => {
    const handle = mountGritosWidget(document.body, {
      room: 'lobby',
      roomMode: 'private',
      password: 'pw',
    })
    track(handle.element)
    expect(handle.element.secret).toEqual({ password: 'pw' })
    const roomId = await untilJoined(handle.element)
    expect(roomId).toBe(await deriveRoomId('lobby', 'pw'))
    expect(handle.element.shadowRoot!.querySelector('form.gate')).toBeNull()
    handle.destroy()
    expect(handle.element.isConnected).toBe(false)
  })

  it('room / room-mode attribute changes rejoin (leave + fresh join)', async () => {
    const element = mountInline({ room: 'lobby' })
    const firstRoom = await untilJoined(element)
    element.setAttribute('room', 'general')
    await vi.waitFor(() => expect(element.joined).toBe(true), { timeout: 15_000, interval: 25 })
    expect(element.roomId).toBe(await deriveRoomId('general'))
    expect(element.roomId).not.toBe(firstRoom)
    // The old swarm was left (its fake room was left behind).
    expect(manager.getActiveRoomCount()).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Opt-in features: reactions, replies, typing, ttl, files attach
// ---------------------------------------------------------------------------

describe('opt-in features', () => {
  it('reactions: chips render, the optimistic toggle flips the chip and hits the wire', async () => {
    const element = mountInline({ room: 'lobby', features: 'reactions' })
    const roomId = await untilJoined(element)
    const room = roomOf(element)
    await connectedPeer(roomId)
    room.receive('chat', chatEnvelope({ body: 'react to me' }), 'peer-1')
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('[data-message-id]')).not.toBeNull(),
      { timeout: 5_000, interval: 25 },
    )
    const chip = element.shadowRoot!.querySelector<HTMLButtonElement>(
      '[data-message-id] .reaction-chip[data-emoji="👍"]',
    ) as HTMLButtonElement
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    chip.click()
    await vi.waitFor(() => expect(room.action('react').sends.length).toBeGreaterThan(0), {
      timeout: 5_000,
      interval: 25,
    })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(chip.textContent).toBe('👍 1')
  })

  it('replies: the reply affordance correlates the next send (wire reply fields)', async () => {
    const element = mountInline({ room: 'lobby', features: 'replies' })
    const roomId = await untilJoined(element)
    const room = roomOf(element)
    await connectedPeer(roomId)
    const envelope = chatEnvelope({ body: 'question' })
    room.receive('chat', envelope, 'peer-1')
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('[data-message-id]')).not.toBeNull(),
      { timeout: 5_000, interval: 25 },
    )
    const replyButton = element.shadowRoot!.querySelector<HTMLButtonElement>('[aria-label="Reply"]')
    ;(replyButton as HTMLButtonElement).click()
    const context = element.shadowRoot!.querySelector('.reply-context') as HTMLElement
    expect(context.hidden).toBe(false)
    expect(context.textContent).toContain('luna')
    const input = composerInputOf(element)
    input.value = 'answer'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await connectedPeer(roomId)
    await vi.waitFor(() => expect(room.action('chat').sends.length).toBeGreaterThan(0), {
      timeout: 5_000,
      interval: 25,
    })
    const wire = room.action('chat').sends.at(-1)?.data as Envelope
    expect(wire.body).toBe('answer')
    expect(wire.replyTo).toBe(envelope.id)
    expect(wire.replyAuthor).toBe('luna')
  })

  it('typing: composer input signals on the wire and the idle timer clears it', async () => {
    const element = mountInline({ room: 'lobby', features: 'typing' })
    const roomId = await untilJoined(element)
    const room = roomOf(element)
    await connectedPeer(roomId)
    const input = composerInputOf(element)
    input.value = 'x'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(
      () => expect(room.action('typing').sends.at(-1)?.data).toEqual({ on: true }),
      { timeout: 5_000, interval: 25 },
    )
    // The 3 s idle timer clears the signal.
    await vi.waitFor(
      () => expect(room.action('typing').sends.at(-1)?.data).toEqual({ on: false }),
      { timeout: 8_000, interval: 100 },
    )
  })

  it('incoming typing shows the indicator; the clear signal hides it', async () => {
    const element = mountInline({ room: 'lobby' })
    const roomId = await untilJoined(element)
    const room = roomOf(element)
    await connectedPeer(roomId)
    room.receive('typing', { on: true }, 'peer-1')
    await vi.waitFor(
      () => expect(element.shadowRoot!.textContent).toContain('luna is typing'),
      { timeout: 5_000, interval: 25 },
    )
    room.receive('typing', { on: false }, 'peer-1')
    await vi.waitFor(
      () => expect((element.shadowRoot!.querySelector('.line') as HTMLElement).hidden).toBe(true),
      { timeout: 5_000, interval: 25 },
    )
  })

  it('ttl: the picker rides the wire ttl and the countdown badge ticks', async () => {
    const element = mountInline({ room: 'lobby', features: 'ttl' })
    const roomId = await untilJoined(element)
    const room = roomOf(element)
    await connectedPeer(roomId)
    const select = element.shadowRoot!.querySelector('select') as HTMLSelectElement
    expect(select.getAttribute('aria-label')).toBe('Message expiry')
    select.value = '60'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    const input = composerInputOf(element)
    input.value = 'ephemeral'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(
      () => expect(room.action('chat').sends.length).toBeGreaterThan(0),
      { timeout: 5_000, interval: 25 },
    )
    const wire = room.action('chat').sends.at(-1)?.data as Envelope
    expect(wire.ttl).toBe(60)
    // The 1 s countdown tick renders the badge on the own row.
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('.expiry')?.textContent).toMatch(/^\d+s$/),
      { timeout: 6_000, interval: 200 },
    )
  })

  it('files: the capability attaches without breaking the chat (receive path armed)', async () => {
    const element = mountInline({ room: 'lobby', features: 'files' })
    const roomId = await untilJoined(element)
    await connectedPeer(roomId)
    const input = composerInputOf(element)
    input.value = 'still works'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(
      () => expect(element.shadowRoot!.textContent).toContain('still works'),
      { timeout: 5_000, interval: 25 },
    )
  })
})

// ---------------------------------------------------------------------------
// Panic, destroy, receipts, theme, hash helper
// ---------------------------------------------------------------------------

describe('panic and teardown', () => {
  it('panic tears the mesh down, wipes the feed and dispatches gritos:closed (reason panic)', async () => {
    const element = mountInline({ room: 'lobby', features: 'panic' })
    const roomId = await untilJoined(element)
    await connectedPeer(roomId)
    const input = composerInputOf(element)
    input.value = 'soon gone'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('[data-message-id]')).not.toBeNull(),
      { timeout: 5_000, interval: 25 },
    )
    expect(manager.getActiveRoomCount()).toBe(1)
    const closed = record(element, GRITOS_CHAT_EVENTS.closed)
    const panicButton = element.shadowRoot!.querySelector<HTMLButtonElement>('[aria-label="Quick exit"]')
    expect(panicButton).not.toBeNull()
    panicButton?.click()
    await vi.waitFor(() => expect(closed.events).toEqual([{ reason: 'panic' }]), {
      timeout: 10_000,
      interval: 25,
    })
    expect(element.shadowRoot!.querySelector('[data-message-id]')).toBeNull()
    expect(element.shadowRoot!.textContent).toContain('Session ended')
    // Connections are gone AND the engine slot is free immediately.
    expect(manager.getActiveRoomCount()).toBe(0)
    const probe: GritosClient = createGritosClient({ appId: 'probe' })
    expect(probe.getRooms()).toStrictEqual([])
    probe.destroy()
  })

  it('launcher panic closes the drawer without the user-close event', async () => {
    const element = mountLauncher({ room: 'lobby', features: 'panic' })
    const closed = record(element, GRITOS_CHAT_EVENTS.closed)
    const fab = element.shadowRoot!.querySelector('.fab') as HTMLButtonElement
    fab.click()
    await untilJoined(element)
    await element.panic()
    expect(closed.events).toEqual([{ reason: 'panic' }])
    expect((element.shadowRoot!.querySelector('.drawer') as HTMLElement).hidden).toBe(true)
    expect(manager.getActiveRoomCount()).toBe(0)
  })

  it('destroy() removes the element, frees the client slot and is idempotent', async () => {
    const element = mountInline({ room: 'lobby' })
    await untilJoined(element)
    expect(manager.getActiveRoomCount()).toBe(1)
    element.destroy()
    expect(element.isConnected).toBe(false)
    expect(manager.getActiveRoomCount()).toBe(0)
    expect(() => element.destroy()).not.toThrow()
    const probe: GritosClient = createGritosClient({ appId: 'probe' })
    expect(probe.getRooms()).toEqual([])
    probe.destroy()
  })

  it('disconnection (removing the node) tears the session down too', async () => {
    const element = mountInline({ room: 'lobby' })
    await untilJoined(element)
    expect(manager.getActiveRoomCount()).toBe(1)
    element.remove()
    expect(manager.getActiveRoomCount()).toBe(0)
    const probe: GritosClient = createGritosClient({ appId: 'probe' })
    probe.destroy()
  })

  it('leave() leaves the swarm and returns the widget to its join state', async () => {
    const element = mountInline({ room: 'lobby' })
    await untilJoined(element)
    const input = composerInputOf(element)
    input.value = 'kept until leave'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('[data-message-id]')).not.toBeNull(),
      { timeout: 5_000, interval: 25 },
    )
    await element.leave()
    expect(element.joined).toBe(false)
    expect(element.shadowRoot!.querySelector('[data-message-id]')).toBeNull()
    expect(manager.getActiveRoomCount()).toBe(0)
  })
})

describe('receipts, theme and the URL room helper', () => {
  it('own rows flip to the delivered ✓✓ on a peer receipt', async () => {
    const element = mountInline({ room: 'lobby' })
    const roomId = await untilJoined(element)
    const room = roomOf(element)
    await connectedPeer(roomId)
    const input = composerInputOf(element)
    input.value = 'receipt please'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await vi.waitFor(
      () => expect(element.shadowRoot!.querySelector('.receipt')?.getAttribute('data-receipt')).toBe('sent'),
      { timeout: 5_000, interval: 25 },
    )
    const receiptRow = element.shadowRoot!.querySelector('[data-message-id]') as HTMLElement
    const sent = room.action('chat').sends.at(-1)?.data as Envelope
    room.receive('receipt', { ids: [sent.id] }, 'peer-1')
    await vi.waitFor(
      () => expect(receiptRow.querySelector('.receipt')?.textContent).toBe('✓✓'),
      { timeout: 5_000, interval: 25 },
    )
  })

  it('the theme attribute lands on the host for the CSS selectors (light/dark/auto)', () => {
    const element = mountInline({ room: 'lobby', theme: 'dark' })
    expect(element.getAttribute('theme')).toBe('dark')
    expect(element.shadowRoot!.querySelector('style')?.textContent).toContain('--gritos-bg')
    element.theme = 'light'
    expect(element.getAttribute('theme')).toBe('light')
    element.theme = 'auto'
    expect(element.getAttribute('theme')).toBe('auto')
    expect(() => {
      element.setAttribute('theme', 'midnight')
    }).not.toThrow() // unknown value warned, CSS selectors simply don't match
  })

  it('room-from="hash" resolves the room from the URL and rejoins on hashchange', async () => {
    window.location.hash = '#class-101'
    const element = mountInline({ 'room-from': 'hash' })
    const firstRoom = await untilJoined(element)
    expect(firstRoom).toBe(await deriveRoomId('class-101'))
    window.location.hash = '#seminar-7'
    await vi.waitFor(
      () => {
        expect(element.joined).toBe(true)
        expect(element.roomId).not.toBe(firstRoom)
      },
      { timeout: 15_000, interval: 25 },
    )
    expect(element.roomId).toBe(await deriveRoomId('seminar-7'))
  })
})

describe('accessibility surface', () => {
  it('exposes the region/log/composer ARIA labels in inline mode', () => {
    const element = mountInline({ room: 'lobby' })
    const root = element.shadowRoot!
    expect(root.querySelector('[role="region"]')?.getAttribute('aria-label')).toBe('Chat')
    const log = root.querySelector('[role="log"]')
    expect(log?.getAttribute('aria-live')).toBe('polite')
    expect(log?.getAttribute('aria-label')).toBe('Messages')
    expect(root.querySelector('.composer input')?.getAttribute('aria-label')).toBe('Write a message…')
    expect(root.querySelector('[aria-label="Send message"]')).not.toBeNull()
  })

  it('the launcher exposes haspopup/expanded/dialog semantics', async () => {
    const element = mountLauncher({ room: 'lobby' })
    const root = element.shadowRoot!
    const fab = root.querySelector('.fab') as HTMLButtonElement
    const drawer = root.querySelector('[role="dialog"]')
    expect(fab.getAttribute('aria-controls')).toBe(drawer?.id)
    expect(drawer?.getAttribute('aria-modal')).toBe('true')
    fab.click()
    expect(fab.getAttribute('aria-expanded')).toBe('true')
    expect(root.querySelector('[aria-label="Close chat"]')).not.toBeNull()
  })
})
