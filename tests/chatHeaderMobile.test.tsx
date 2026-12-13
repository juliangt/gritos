// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

    // Audit E1 + issue #425 — the trailing action cluster carries `sm:ml-auto`
    // so the cluster stays pinned to the right edge at ≥640 px while the B1
    // phone rows keep their left-packed order.
    const share = screen.getByRole('button', { name: 'Share room' })
    expect(share.parentElement).toHaveClass('flex', 'items-center', 'gap-0.5', 'sm:ml-auto')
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
    // All header actions share uniform monochrome SVG icon weight (QR uses
    // QrCodeIcon instead of raw text).
    expect(qr.querySelector('svg')).not.toBeNull()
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

  it('keeps the mode badge interactive with mobile hit-area floor and no permanent legend row (issue #425, task 2)', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const header = screen.getByRole('banner')
    expect(header).toHaveClass('bg-surface-glass')
    expect(
      screen.queryByText(
        'This room is public: anyone who knows or guesses its name can join.',
      ),
    ).not.toBeInTheDocument()

    const badge = screen.getByRole('button', {
      name: 'Anyone who knows or guesses the name can join.',
    })
    expect(badge.querySelector('svg')).not.toBeNull()
    expect(badge).toHaveClass(
      'font-semibold',
      'shrink-0',
      'whitespace-nowrap',
      'max-sm:min-h-10',
    )
  })

  it('omits the settings button when hideSettings is true (open desktop sidebar)', () => {
    const { rerender } = render(
      <ChatHeader room={room()} onToggleSidebar={vi.fn()} hideSettings />,
    )
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Share room' })).toBeInTheDocument()

    rerender(<ChatHeader room={room()} onToggleSidebar={vi.fn()} hideSettings={false} />)
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()
  })

  it('renders the Participants toggle before Share when onToggleParticipants is provided (issue #425, task 5)', () => {
    const onToggle = vi.fn()
    const { rerender } = render(
      <ChatHeader
        room={room()}
        onToggleSidebar={vi.fn()}
        participantsOpen={false}
        onToggleParticipants={onToggle}
      />,
    )

    const toggle = screen.getByRole('button', { name: 'Participants (2)' })
    expect(toggle).toHaveAttribute('title', 'Participants (2)')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle.querySelector('svg')).not.toBeNull()
    expect(toggle).toHaveTextContent('2')
    // E1 invariant: never '2 people' inside the toggle button.
    expect(screen.queryByText('2 people')).not.toBeInTheDocument()
    expect(toggle).toHaveClass('rounded-full', 'max-sm:min-h-10', 'max-sm:min-w-10')
    expect(toggle).not.toHaveClass('bg-surface')

    const share = screen.getByRole('button', { name: 'Share room' })
    const cluster = share.parentElement as HTMLElement
    expect(toggle.parentElement).toBe(cluster)
    const buttons = Array.from(cluster.children)
    expect(buttons.indexOf(toggle)).toBeLessThan(buttons.indexOf(share))

    fireEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)

    rerender(
      <ChatHeader
        room={room()}
        onToggleSidebar={vi.fn()}
        participantsOpen={true}
        onToggleParticipants={onToggle}
      />,
    )
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveClass('border', 'bg-surface')

    // Omitted when room is null or callback is absent.
    rerender(
      <ChatHeader
        room={null}
        onToggleSidebar={vi.fn()}
        participantsOpen={false}
        onToggleParticipants={onToggle}
      />,
    )
    expect(screen.queryByRole('button', { name: /^Participants/ })).not.toBeInTheDocument()
  })

  it('carries the topic line as the LAST full-width row — the B1 two-row wrap stays intact (issue #389, task 2)', () => {
    render(<ChatHeader room={room({ topic: 'Session topic' })} onToggleSidebar={vi.fn()} />)

    const header = screen.getByRole('banner')
    const statusGroup = screen.getByText('Connected · 2 people with you').closest('div')
    const topicRow = screen.getByText('Topic:').closest('p')
    expect(topicRow).not.toBeNull()
    expect(topicRow?.parentElement).toBe(header)
    expect(topicRow).toHaveClass('order-last', 'basis-full')
    const children = Array.from(header.children)
    expect(children.indexOf(topicRow as Element)).toBeGreaterThan(
      children.indexOf(statusGroup as Element),
    )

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
