// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { useAppStore, type Peer, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Issue #389 (task 2) — the session topic line in the room header. The line
 * renders ONLY in rooms while the record carries a non-empty `topic`
 * (the task-1 store fold normalizes wire topics; `null`/`undefined` = no
 * topic → no row at all), as ONE truncated full-width header row following
 * the #396 legend's placement discipline (`order-last basis-full`, DOM-last
 * → rendered after the legend), never breaking the B1 sub-640px wrap.
 * Nothing is lost to truncation: the full topic text rides the value span's
 * `title` AND its accessible name (role="img", the DirectModeChip/lock-
 * marker pattern). The topic is read straight from the room record (the
 * header has no local state), so a set/change/clear re-renders the line —
 * pinned here through the props rerender that ChatLayout's fresh
 * `rooms[activeView.id]` derivation produces on every store fold.
 *
 * jsdom has no viewport, so truncation and placement are asserted through
 * the Tailwind classes that implement them (the chatHeaderMobile precedent).
 */

const TOPIC = 'Release planning — freeze Friday 18:00'
// TOPIC_MAX_LENGTH (protocol.ts, issue #389) — the longest topic the wire
// can carry after task 1's normalization.
const LONG_TOPIC = 'x'.repeat(200)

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

describe('ChatHeader — session topic line (issue #389, task 2)', () => {
  it('a room with a topic renders the truncated line; the full text rides title AND accessible name', () => {
    render(<ChatHeader room={room({ topic: TOPIC })} onToggleSidebar={vi.fn()} />)

    // The visible value span renders the topic verbatim (peer content, never
    // localized) with the localized `chat.topicLabel` prefix in front of it.
    const value = screen.getByText(TOPIC)
    expect(screen.getByText('Topic:')).toBeInTheDocument()

    // Nothing lost to truncation: the FULL text is both the tooltip and the
    // accessible name (role="img" — the honest label pattern the header's
    // badge/lock marker already speak).
    expect(value).toHaveAttribute('title', TOPIC)
    expect(screen.getByRole('img', { name: TOPIC })).toBe(value)

    // Single line that yields under width pressure: `min-w-0 truncate` on
    // the value span, while the localized prefix never shrinks or wraps.
    expect(value).toHaveClass('min-w-0', 'truncate')
    expect(screen.getByText('Topic:')).toHaveClass('shrink-0', 'whitespace-nowrap')
  })

  it('a cleared topic (null) renders no row at all — no empty shell', () => {
    render(<ChatHeader room={room({ topic: null })} onToggleSidebar={vi.fn()} />)

    expect(screen.queryByText('Topic:')).not.toBeInTheDocument()
    expect(screen.queryByText(TOPIC)).not.toBeInTheDocument()
  })

  it('an absent topic (undefined) renders no row either', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    expect(screen.queryByText('Topic:')).not.toBeInTheDocument()
  })

  it('an empty-string topic reads as no topic too (defensive: the wire never stores it)', () => {
    // Task 1's fold never stores '' (the validator rejects strings that trim
    // to empty), but the header re-checks anyway — an empty row must not
    // exist even if a malformed record slips through.
    render(<ChatHeader room={room({ topic: '' })} onToggleSidebar={vi.fn()} />)

    expect(screen.queryByText('Topic:')).not.toBeInTheDocument()
  })

  it('with no active room the topic line is gone (the gritos h1 branch)', () => {
    render(<ChatHeader room={null} onToggleSidebar={vi.fn()} />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('gritos')
    expect(screen.queryByText('Topic:')).not.toBeInTheDocument()
  })

  it('the line follows the room record live: set → change → clear, no local state', () => {
    // ChatLayout derives the header's room from `rooms[activeView.id]` on
    // every render and the task-1 fold replaces the record, so the line must
    // track exactly what the record says — the rerender below is that flow.
    const view = render(<ChatHeader room={room({ topic: TOPIC })} onToggleSidebar={vi.fn()} />)
    expect(screen.getByText(TOPIC)).toBeInTheDocument()

    view.rerender(<ChatHeader room={room({ topic: 'New topic after a peer update' })} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByText(TOPIC)).not.toBeInTheDocument()
    expect(screen.getByText('New topic after a peer update')).toBeInTheDocument()

    view.rerender(<ChatHeader room={room({ topic: null })} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByText('New topic after a peer update')).not.toBeInTheDocument()
    expect(screen.queryByText('Topic:')).not.toBeInTheDocument()
  })

  it('a 200-char topic truncates in the line but the full text stays accessible', () => {
    render(<ChatHeader room={room({ topic: LONG_TOPIC })} onToggleSidebar={vi.fn()} />)

    // jsdom keeps the whole text node; the CSS classes decide the visual
    // truncation — the value span carries the single-line truncate pair.
    const value = screen.getByText(LONG_TOPIC)
    expect(value).toHaveClass('min-w-0', 'truncate')

    // The truncated VISUAL must not be the whole story: the full 200 chars
    // survive in the tooltip AND the accessible name.
    expect(value).toHaveAttribute('title', LONG_TOPIC)
    expect(screen.getByRole('img', { name: LONG_TOPIC })).toBe(value)
  })

  it('the topic coexists with the #386 interactive badge and renders inside the info popover', () => {
    render(<ChatHeader room={room({ topic: TOPIC })} onToggleSidebar={vi.fn()} />)

    // The badge keeps its honest contract…
    const badge = screen.getByRole('button', { name: 'Anyone who knows or guesses the name can join.' })
    expect(badge).toHaveTextContent('Public')
    expect(badge).toHaveAttribute('title', 'Anyone who knows or guesses the name can join.')

    // …and the topic row is the header's LAST full-width child after the
    // status group (no always-visible legend row in the header).
    const header = screen.getByRole('banner')
    const topicRow = screen.getByText('Topic:').closest('p')
    expect(topicRow).not.toBeNull()
    expect(topicRow?.parentElement).toBe(header)
    expect(topicRow).toHaveClass('order-last', 'basis-full')
    const children = Array.from(header.children)
    expect(children.indexOf(topicRow as Element)).toBeGreaterThan(
      children.indexOf(screen.getByText('Connected · 2 people with you').closest('div') as Element),
    )

    // Opening the mode/info popover displays both the legend and the full topic.
    fireEvent.click(badge)
    const dialog = screen.getByRole('dialog', { name: 'Public' })
    expect(dialog).toHaveTextContent(
      'This room is public: anyone who knows or guesses its name can join.',
    )
    expect(dialog).toHaveTextContent(TOPIC)
  })
})
