// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { useAppStore, type Peer, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Audit item B1 (P0) — the chat header on a phone. jsdom has no viewport,
 * so the ≤640 px branch is asserted through the Tailwind classes that
 * implement it (the responsive.test.tsx precedent): the header wraps into
 * two rows (title + actions above, a full-width status row below), the
 * status text yields last (it wraps on phones and only truncates at ≥640
 * px), and the icon buttons grow ≥40×40 px touch targets without enlarging
 * their glyphs. Issue #396 (task 3) — the mode legend joins the same
 * full-width mechanics (`order-last basis-full`, DOM-last → rendered after
 * the status row), and the enlarged mode badge keeps its B1 guards. Issue
 * #389 (task 2) — the session topic line joins the same discipline as the
 * header's LAST full-width row, so the B1 wrap never gains a mid-row
 * element. Audit
 * E1 — the separate peer-count element is gone in EVERY
 * viewport (the §10.3 status text already carries the count) and the
 * tracker-error header shows the short label while the dot keeps the full
 * §10.3 sentence in its tooltip/accessible name.
 */

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  useAppStore.setState(useAppStore.getInitialState())
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function peer(id: string): Peer {
  return { id, nickname: `nick-${id}`, fingerprint: null, latencyMs: null, degraded: false }
}

function room(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-x',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers: [peer('a'), peer('b')],
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    ...overrides,
  }
}

describe('ChatHeader — mobile layout (audit B1)', () => {
  it('splits into two rows on phones: title row above, full-width status row below', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const header = screen.getByRole('banner')
    expect(header).toHaveClass('flex-wrap')

    // Row 1: the title stays a direct child of the header, next to ☰ and
    // the action buttons.
    const title = screen.getByRole('heading', { level: 1 })
    expect(title).toHaveTextContent('#lobby')
    expect(title.parentElement).toBe(header)

    // Row 2: the status group drops below the action row (`order-last`) and
    // spans the whole header width (`basis-full`); ≥640 px restores the
    // single §10.1 row in the original DOM order (`sm:order-none`/
    // `sm:basis-auto`).
    const statusGroup = screen.getByText('Connected · 2 people with you').closest('div')
    expect(statusGroup).not.toBeNull()
    expect(statusGroup?.parentElement).toBe(header)
    expect(statusGroup).toHaveClass('order-last', 'basis-full')
    expect(statusGroup).toHaveClass('sm:order-none', 'sm:basis-auto')
    expect(
      within(statusGroup as HTMLElement).getByRole('img', { name: 'connected' }),
    ).toBeInTheDocument()
  })

  it('the status text yields last: it wraps on phones and only truncates at ≥640 px', () => {
    render(
      <ChatHeader room={room({ status: 'error', peerlessHint: true })} onToggleSidebar={vi.fn()} />,
    )

    // Audit E1 — the error header shows the SHORT label (the banner owns
    // the §10.3 sentence); the B1 wrap contract is unchanged: no bare
    // `truncate` under 640 px, the status span only truncates at ≥640 px.
    const status = screen.getByText('Connection problem')
    expect(status).not.toHaveClass('truncate')
    expect(status).toHaveClass('sm:truncate')

    // Audit E1 — the banner's sentence renders nowhere in the header; the
    // status dot keeps it in its tooltip/accessible name instead, so the
    // detail survives (even with the banner dismissed).
    expect(
      screen.queryByText(
        "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
      ),
    ).not.toBeInTheDocument()
    const dot = screen.getByRole('img', {
      name: "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
    })
    expect(dot).toHaveAttribute(
      'title',
      "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
    )

    // Audit H1 — the peerless hint is not a stacked line anymore: it rides
    // the status dot's title/accessible name, so the short error label stays
    // the only status text in the header.
    expect(screen.queryByText('No one here yet — the room may be empty')).not.toBeInTheDocument()

    // The title keeps the min-w-0 + truncate pair: on phones it never
    // competes with the status row, so it only yields under real width
    // pressure (readable-length priority).
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('min-w-0', 'truncate')
  })

  it('renders no separate peer-count element in any viewport (audit E1)', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    // The old desktop-only span (B1's `hidden sm:inline`) is gone entirely:
    // the §10.3 status text is the single source of the count, exactly as
    // pinned in the spec table. (The status span's full text does not match
    // a bare getByText('2 people'), so this asserts the duplicate's absence.)
    expect(screen.queryByText('2 people')).not.toBeInTheDocument()
    expect(screen.getByText('Connected · 2 people with you')).toBeInTheDocument()

    // Audit E1 — the share button inherited the span's `ml-auto` (sm: only,
    // so the B1 phone rows stay left-packed): the trailing action cluster
    // keeps hugging the right edge at ≥640 px.
    expect(screen.getByRole('button', { name: 'Share room' })).toHaveClass('sm:ml-auto')
  })

  it('grows ≥40×40 px hit areas on phones without enlarging the glyphs', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const toggle = screen.getByRole('button', { name: 'Show or hide the sidebar' })
    const share = screen.getByRole('button', { name: 'Share room' })
    const qr = screen.getByRole('button', { name: 'Room QR code' })
    const settings = screen.getByRole('button', { name: 'Settings' })

    for (const button of [toggle, share, qr, settings]) {
      // min-h-10/min-w-10 = 40 px, phones only (max-sm:).
      expect(button).toHaveClass('max-sm:min-h-10', 'max-sm:min-w-10')
      // Flex centering keeps the small icon centered inside the target.
      expect(button).toHaveClass('max-sm:inline-flex', 'max-sm:items-center')
    }
    // Audit C1 — the ☰/⤴/⚙ glyphs are fixed-size SVG icons now (20×20 px
    // viewBox; the QR entry stays a text label at its compact size), so the
    // target grows around artwork that no longer carries a font size.
    expect(qr).toHaveClass('text-xs')
    expect(share.querySelector('svg')).not.toBeNull()
    expect(settings.querySelector('svg')).not.toBeNull()
    expect(toggle.querySelector('svg')).not.toBeNull()
  })

  it('keeps the same hit-area treatment with no active room', () => {
    render(<ChatHeader room={null} onToggleSidebar={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'Show or hide the sidebar' })).toHaveClass(
      'max-sm:min-h-10',
      'max-sm:min-w-10',
    )
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveClass(
      'max-sm:min-h-10',
      'max-sm:min-w-10',
    )
  })

  it('carries the mode legend as a full-width row after the status row; the enlarged badge stays intact (issue #396, task 3)', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    // Row 3 — the legend rides the SAME full-width mechanics as the B1
    // status row (`order-last basis-full`): with the shared order value the
    // DOM order decides the tie, and the legend is the header's last child,
    // so on phones it lands AFTER the status row and never breaks the B1
    // two-row wrap.
    const header = screen.getByRole('banner')
    const statusGroup = screen.getByText('Connected · 2 people with you').closest('div')
    expect(statusGroup).not.toBeNull()
    const legend = screen.getByText(
      'This room is public: anyone who knows or guesses its name can join.',
    )
    expect(legend.parentElement).toBe(header)
    expect(legend).toHaveClass('order-last', 'basis-full')
    const children = Array.from(header.children)
    expect(children.indexOf(legend)).toBeGreaterThan(children.indexOf(statusGroup as Element))

    // The enlarged badge stays in the B1 title row, intact: glyph +
    // semibold word, still untruncatable (the title yields, never the
    // badge), still carrying the honest contract as its accessible name.
    const badge = screen.getByText('Public')
    expect(badge.querySelector('svg')).not.toBeNull()
    expect(badge).toHaveClass('font-semibold', 'shrink-0', 'whitespace-nowrap')
    expect(badge).toHaveAttribute('title', 'Anyone who knows or guesses the name can join.')
    expect(screen.getByRole('img', { name: 'Anyone who knows or guesses the name can join.' })).toBe(
      badge,
    )
  })

  it('carries the topic line as the LAST full-width row — the B1 two-row wrap stays intact (issue #389, task 2)', () => {
    render(<ChatHeader room={room({ topic: 'Session topic' })} onToggleSidebar={vi.fn()} />)

    // Row 4 — the topic rides the SAME full-width mechanics as the B1 status
    // row and the #396 legend (`order-last basis-full`): a topic grafted
    // directly under the title would join the B1 phone title row (title +
    // badge + four action buttons already compete there) and squeeze the
    // room name under 640 px. With the shared order value the DOM order
    // decides the tie, and the topic row is the header's LAST child, so the
    // visual order is title → status → legend → topic at both viewport
    // bands and the sub-640px wrap never gains a mid-row element.
    const header = screen.getByRole('banner')
    const statusGroup = screen.getByText('Connected · 2 people with you').closest('div')
    const legend = screen.getByText(
      'This room is public: anyone who knows or guesses its name can join.',
    )
    const topicRow = screen.getByText('Topic:').closest('p')
    expect(topicRow).not.toBeNull()
    expect(topicRow?.parentElement).toBe(header)
    expect(topicRow).toHaveClass('order-last', 'basis-full')
    const children = Array.from(header.children)
    expect(children.indexOf(topicRow as Element)).toBeGreaterThan(children.indexOf(legend))
    expect(children.indexOf(legend)).toBeGreaterThan(children.indexOf(statusGroup as Element))

    // Truncation stays on the topic VALUE (single line, `min-w-0 truncate`),
    // and the B1 guards around it are untouched: the status text still wraps
    // on phones (no bare `truncate`), the title still yields first.
    const value = screen.getByText('Session topic')
    expect(value).toHaveClass('min-w-0', 'truncate')
    expect(screen.getByText('Connected · 2 people with you')).not.toHaveClass('truncate')
    expect(screen.getByText('Connected · 2 people with you')).toHaveClass('sm:truncate')
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('min-w-0', 'truncate')
  })
})
