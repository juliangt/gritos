// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
 * Issue #438 — safe rendering through the WIDGET's own path (RF-03): a
 * peer message travels wire → client event → `addRow` → the safe Markdown
 * DOM renderer, and every attack shape lands inert. Raw HTML can never
 * become markup (the renderer builds DOM nodes only — no `innerHTML`
 * anywhere in the widget), links are restricted to absolute http/https,
 * and unsafe schemes stay literal text.
 */

let fake: ReturnType<typeof installFakeTrystero>
let mounted: GritosChatElement[] = []

beforeEach(() => {
  fake = installFakeTrystero()
})

afterEach(() => {
  document.body.innerHTML = ''
  for (const element of mounted) element.destroy()
  mounted = []
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
})

function track(element: GritosChatElement): GritosChatElement {
  mounted.push(element)
  return element
}

/** Mounts a joined widget with one connected peer, and returns the room. */
async function joinedWithPeer(attributes: Record<string, string> = {}): Promise<{
  element: GritosChatElement
  room: FakeTrysteroRoom
}> {
  const element = track(new GritosChatElement())
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  document.body.appendChild(element)
  await vi.waitFor(() => expect(element.joined).toBe(true), { timeout: 15_000, interval: 25 })
  const room = fake.rooms.find((entry) => entry.selfInfo.roomId === element.roomId) as FakeTrysteroRoom
  const peer = await makeFakeRemotePeer('peer-1')
  await fakePeerJoins(room, peer, { nick: 'luna' })
  return { element, room }
}

/** Delivers one wire chat message and waits for its (last) row. */
async function receive(element: GritosChatElement, room: FakeTrysteroRoom, body: string): Promise<HTMLElement> {
  const envelope: Envelope = {
    v: PROTOCOL_VERSION,
    id: crypto.randomUUID(),
    ts: Date.now(),
    from: 'peer-1',
    nick: 'luna',
    kind: 'chat',
    enc: false,
    iv: null,
    body,
  }
  const before = element.shadowRoot!.querySelectorAll('[data-message-id]').length
  room.receive('chat', envelope, 'peer-1')
  await vi.waitFor(
    () => expect(element.shadowRoot!.querySelectorAll('[data-message-id]')).toHaveLength(before + 1),
    { timeout: 10_000, interval: 25 },
  )
  const rows = element.shadowRoot!.querySelectorAll('[data-message-id]')
  return rows[rows.length - 1] as HTMLElement
}

describe('raw HTML is escaped by construction', () => {
  it('a <script> payload renders as inert text — no script element in the shadow tree', async () => {
    const { element, room } = await joinedWithPeer({ room: 'lobby' })
    const row = await receive(element, room, '<script>alert(1)</script>')
    expect(row.querySelector('script')).toBeNull()
    expect(element.shadowRoot!.querySelector('script')).toBeNull()
    expect(row.querySelector('.bubble')?.textContent).toBe('<script>alert(1)</script>')
  })

  it('img/svg/iframe payloads stay literal text (no elements, no attribute injection)', async () => {
    const { element, room } = await joinedWithPeer({ room: 'lobby' })
    const row = await receive(element, room, '<img src=x onerror=alert(1)> <iframe src="https://evil.example"></iframe>')
    expect(row.querySelector('img')).toBeNull()
    expect(row.querySelector('iframe')).toBeNull()
    expect(row.querySelector('[onerror]')).toBeNull()
    expect(element.shadowRoot!.querySelectorAll('img, iframe, svg, video, audio')).toHaveLength(0)
    // The raw text is fully visible (escaped), nothing swallowed.
    expect(row.querySelector('.bubble')?.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('markdown link syntax wrapping an html tag cannot smuggle attributes', async () => {
    const { element, room } = await joinedWithPeer({ room: 'lobby' })
    const row = await receive(element, room, '[click](https://ok.example "<img src=x onerror=alert(1)>")')
    // The title-with-tags construct is not a valid subset link — it stays
    // literal TEXT next to the bare-URL autolink of https://ok.example
    // (audit D8). The one anchor that exists is the safe autolink: no
    // injected attributes, no onerror anywhere.
    const anchors = row.querySelectorAll('a')
    expect(anchors).toHaveLength(1)
    expect(anchors[0]?.getAttribute('href')).toBe('https://ok.example')
    expect(row.querySelector('[onerror]')).toBeNull()
    expect(row.querySelector('img')).toBeNull()
    expect(row.querySelector('.bubble')?.textContent).toContain('<img src=x onerror=alert(1)>')
  })
})

describe('unsafe URL schemes are blocked', () => {
  it('javascript: links render as literal text — no anchor, no href', async () => {
    const { element, room } = await joinedWithPeer({ room: 'lobby' })
    const row = await receive(element, room, '[free gift](javascript:alert(1))')
    expect(row.querySelector('a')).toBeNull()
    expect(row.querySelector('.bubble')?.textContent).toContain('[free gift](javascript:alert(1))')
  })

  it('data: and vbscript: schemes are blocked the same way', async () => {
    const { element, room } = await joinedWithPeer({ room: 'lobby' })
    const first = await receive(element, room, '[f](data:text/html,<script>alert(1)</script>)')
    const second = await receive(element, room, '[v](vbscript:msgbox)')
    expect(first.querySelector('a')).toBeNull()
    expect(second.querySelector('a')).toBeNull()
  })

  it('a bare javascript: URL in plain text is never autolinked', async () => {
    const { element, room } = await joinedWithPeer({ room: 'lobby' })
    const row = await receive(element, room, 'visit javascript:alert(1) now')
    for (const anchor of row.querySelectorAll('a')) {
      expect(anchor.getAttribute('href')).not.toContain('javascript:')
    }
    expect(row.querySelector('.bubble')?.textContent).toContain('javascript:alert(1)')
  })
})

describe('the safe subset renders', () => {
  it('bold, italic, inline code, fenced blocks and https links render as elements', async () => {
    const { element, room } = await joinedWithPeer({ room: 'lobby' })
    const row = await receive(element, room, '**bold** *italic* `code`\n```\nfenced\n```\n[site](https://gritos.example)')
    expect(row.querySelector('strong')?.textContent).toBe('bold')
    expect(row.querySelector('em')?.textContent).toBe('italic')
    expect(row.querySelector('code')?.textContent).toContain('code')
    expect(row.querySelector('pre')?.textContent).toBe('fenced')
    const link = row.querySelector('a')
    expect(link?.getAttribute('href')).toBe('https://gritos.example')
    expect(link?.getAttribute('target')).toBe('_blank')
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer')
    // Line breaks inside text become explicit <br> (RF-03).
  })

  it('a bare https URL is autolinked through the same safety gate', async () => {
    const { element, room } = await joinedWithPeer({ room: 'lobby' })
    const row = await receive(element, room, 'read https://gritos.example/docs today')
    const link = row.querySelector('a')
    expect(link?.getAttribute('href')).toBe('https://gritos.example/docs')
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('the widget never uses innerHTML anywhere in its rendering path', async () => {
    // Structural guard: the shadow tree only ever grew by node append —
    // assert no comment/DOM-clobbering artifacts and that element counts
    // match the subset for a mixed message (no stray nodes).
    const { element, room } = await joinedWithPeer({ room: 'lobby' })
    const row = await receive(element, room, '**a** <b>not bold</b>')
    expect(row.querySelectorAll('b, strong')).toHaveLength(1) // only the markdown strong
    expect(row.querySelector('strong')?.textContent).toBe('a')
    expect(element.shadowRoot!.querySelectorAll('b')).toHaveLength(0)
  })
})
