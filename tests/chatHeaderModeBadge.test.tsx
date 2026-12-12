// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { useAppStore, type Peer, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Issue #386 (task 6) — the persistent room-mode badge in the chat header.
 * Every active room states its mode at the very top of the chat area (row 1,
 * immediately after the '#name'), ALWAYS: Public / Private / Sealed — the
 * same words the join popover's segments use — with the mode's honest
 * one-line tooltip as title AND accessible name, so a silent public-branch
 * downgrade (a `#room=` link) or any same-name mode confusion is visible at
 * a glance in every session. The word derives from the room record
 * (`roomModeBadge`): the three same-name rooms are DIFFERENT store records,
 * each carrying its own memory-only mode markers, so a rerender with another
 * mode flips the badge. The derivation's defensive invariant (sealed wins
 * even if `hasPassword` were somehow true — sealed rooms have NO password
 * per issue #294) is pinned through the render too.
 *
 * Issue #396 (task 3) — the badge was reported as too small to be noticed,
 * so it is enlarged (mode glyph + semibold word, same a11y contract) and a
 * persistent one-line legend renders as the header's LAST full-width row,
 * stating the mode and its honest meaning (a status line, not a banner —
 * always visible, no dismissal). The legend derives from the SAME `mode`,
 * so the precedence rule is pinned for the pair, and the no-room branch
 * renders neither.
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

// Fresh records are PUBLIC: `hasPassword: false` and no `sealed` key (the
// mode markers are optional) — each test overrides them.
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

const PUBLIC_TITLE = 'Anyone who knows or guesses the name can join.'
const PRIVATE_TITLE =
  'Messages travel encrypted under a password — only people who entered it can read them.'
const SEALED_TITLE = 'The room is findable by name; the messages stay sealed under the password.'

// Issue #396 (task 3) — the legend sentences, pinned by their en values
// (the same strings the i18nSpanish suite freezes on the es side).
const PUBLIC_LEGEND = 'This room is public: anyone who knows or guesses its name can join.'
const PRIVATE_LEGEND =
  'This room is private: messages travel encrypted under the password — only people who entered it can read them.'
const SEALED_LEGEND =
  'This room is sealed: the room is findable by name, messages stay sealed under the passphrase.'

describe('ChatHeader — room-mode badge (issue #386, task 6)', () => {
  it('a public room shows the public word with its honest tooltip, in the title row', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const badge = screen.getByText('Public')
    expect(badge).toHaveAttribute('title', PUBLIC_TITLE)
    // The badge is real information for screen readers (never aria-hidden):
    // the tooltip sentence IS its accessible name (role="img", the
    // DirectModeChip/lock-marker pattern).
    expect(screen.getByRole('img', { name: PUBLIC_TITLE })).toBe(badge)

    // Placement: row 1, immediately after the '#name' h1 — a direct child of
    // the header (so on phones it rides the B1 title row), and the h1 is its
    // previous sibling (the lock marker lives INSIDE the h1).
    const header = screen.getByRole('banner')
    const title = screen.getByRole('heading', { level: 1 })
    expect(badge.parentElement).toBe(header)
    expect(badge.previousElementSibling).toBe(title)
    // Width pressure never truncates the mode away: the badge cannot shrink
    // or wrap — the TITLE yields (`min-w-0 truncate`), not the badge.
    expect(badge).toHaveClass('shrink-0', 'whitespace-nowrap')
    expect(title).toHaveClass('min-w-0', 'truncate')
  })

  it('a password room shows the private word with its honest tooltip', () => {
    render(<ChatHeader room={room({ hasPassword: true })} onToggleSidebar={vi.fn()} />)

    const badge = screen.getByText('Private')
    expect(badge).toHaveAttribute('title', PRIVATE_TITLE)
    expect(screen.getByRole('img', { name: PRIVATE_TITLE })).toBe(badge)
    expect(screen.queryByText('Public')).not.toBeInTheDocument()
    expect(screen.queryByText('Sealed')).not.toBeInTheDocument()
  })

  it('a sealed room shows the sealed word with its honest tooltip', () => {
    render(<ChatHeader room={room({ sealed: true })} onToggleSidebar={vi.fn()} />)

    const badge = screen.getByText('Sealed')
    expect(badge).toHaveAttribute('title', SEALED_TITLE)
    expect(screen.getByRole('img', { name: SEALED_TITLE })).toBe(badge)
    expect(screen.queryByText('Public')).not.toBeInTheDocument()
    expect(screen.queryByText('Private')).not.toBeInTheDocument()
  })

  it('sealed wins even when hasPassword is somehow true (defensive invariant)', () => {
    // Sealed rooms have NO password (issue #294: the passphrase never
    // travels) — a record carrying both markers is malformed and must still
    // read as its real mode, never leak a 'private' claim.
    render(<ChatHeader room={room({ sealed: true, hasPassword: true })} onToggleSidebar={vi.fn()} />)

    expect(screen.getByText('Sealed')).toHaveAttribute('title', SEALED_TITLE)
    expect(screen.queryByText('Private')).not.toBeInTheDocument()
    expect(screen.queryByText('Public')).not.toBeInTheDocument()
  })

  it('the badge follows the room record: same name, another mode flips it', () => {
    // The three same-name rooms are different store records (different
    // derived roomIds) with their own memory-only mode markers — a
    // leave→rejoin in another mode lands on a fresh record, and the badge
    // flips with it.
    const view = render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)
    expect(screen.getByText('Public')).toBeInTheDocument()

    view.rerender(<ChatHeader room={room({ sealed: true })} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByText('Public')).not.toBeInTheDocument()
    expect(screen.getByText('Sealed')).toBeInTheDocument()

    view.rerender(<ChatHeader room={room({ hasPassword: true })} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByText('Sealed')).not.toBeInTheDocument()
    expect(screen.getByText('Private')).toBeInTheDocument()
  })

  it('with no active room the badge is gone (the gritos h1 branch)', () => {
    render(<ChatHeader room={null} onToggleSidebar={vi.fn()} />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('gritos')
    expect(screen.queryByText('Public')).not.toBeInTheDocument()
    expect(screen.queryByText('Private')).not.toBeInTheDocument()
    expect(screen.queryByText('Sealed')).not.toBeInTheDocument()
  })

  it('the badge never disturbs the lock marker: a private room shows both', () => {
    render(<ChatHeader room={room({ hasPassword: true })} onToggleSidebar={vi.fn()} />)

    // The badge (additive) and the existing in-h1 🔒 marker (whose pins
    // depend on it) coexist: the mode word rides the title row while the
    // lock keeps its aria label + tooltip inside the h1.
    expect(screen.getByText('Private')).toBeInTheDocument()
    const lock = screen.getByRole('img', { name: 'Encrypted room' })
    expect(lock).toHaveAttribute('title', 'Password-protected room')
    expect(lock.closest('h1')).toBe(screen.getByRole('heading', { level: 1 }))
  })

  it('the badge is enlarged (issue #396, task 3): a mode glyph + semibold word, guards intact', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const badge = screen.getByText('Public')
    // The word-only pill was reported as too small to be noticed: the badge
    // now leads with the mode's glyph (a decorative aria-hidden svg — the
    // accessible name stays the honest title on the span) and the word
    // renders semibold. Still a calm pill, still untruncatable: the B1
    // guards (the TITLE yields, never the badge) are untouched.
    expect(badge.querySelector('svg')).not.toBeNull()
    expect(badge).toHaveClass('font-semibold')
    expect(badge).toHaveClass('shrink-0', 'whitespace-nowrap')
    expect(screen.getByRole('img', { name: PUBLIC_TITLE })).toBe(badge)
  })
})

describe('ChatHeader — room-mode legend (issue #396, task 3)', () => {
  it('a public room renders the public legend sentence under the header', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const legend = screen.getByText(PUBLIC_LEGEND)
    expect(legend).toBeInTheDocument()
    expect(screen.queryByText(PRIVATE_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByText(SEALED_LEGEND)).not.toBeInTheDocument()
  })

  it('a password room renders the private legend sentence', () => {
    render(<ChatHeader room={room({ hasPassword: true })} onToggleSidebar={vi.fn()} />)

    expect(screen.getByText(PRIVATE_LEGEND)).toBeInTheDocument()
    expect(screen.queryByText(PUBLIC_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByText(SEALED_LEGEND)).not.toBeInTheDocument()
  })

  it('a sealed room renders the sealed legend sentence', () => {
    render(<ChatHeader room={room({ sealed: true })} onToggleSidebar={vi.fn()} />)

    expect(screen.getByText(SEALED_LEGEND)).toBeInTheDocument()
    expect(screen.queryByText(PUBLIC_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByText(PRIVATE_LEGEND)).not.toBeInTheDocument()
  })

  it('the legend follows the roomModeBadge precedence: malformed sealed+password reads sealed, never private', () => {
    // Same defensive invariant as the badge (issue #294: sealed rooms have
    // NO password) — the legend derives from the SAME `mode` value, so the
    // precedence falls out automatically and the two can never disagree.
    render(<ChatHeader room={room({ sealed: true, hasPassword: true })} onToggleSidebar={vi.fn()} />)

    expect(screen.getByText(SEALED_LEGEND)).toBeInTheDocument()
    expect(screen.queryByText(PRIVATE_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByText(PUBLIC_LEGEND)).not.toBeInTheDocument()
    expect(screen.getByText('Sealed')).toBeInTheDocument()
  })

  it('the legend is a full-width header row AFTER the status group, calm status-line styling', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const header = screen.getByRole('banner')
    const legend = screen.getByText(PUBLIC_LEGEND)
    // A direct child of the header, on its own full-width flex line
    // (`basis-full`), sharing the status group's `order-last`: with the
    // shared order value the DOM order decides the tie, and the legend is
    // the header's LAST child — so it renders AFTER the B1 status row on
    // phones and after the single §10.1 row at ≥640 px.
    expect(legend.parentElement).toBe(header)
    expect(legend).toHaveClass('order-last', 'basis-full')
    const statusGroup = screen.getByText('Connected · 2 people with you').closest('div')
    expect(statusGroup).not.toBeNull()
    const children = Array.from(header.children)
    expect(children.indexOf(legend)).toBeGreaterThan(children.indexOf(statusGroup as Element))

    // STATUS LINE, not banner: the header status' calm muted text, no
    // dismissal control, no alert vocabulary in the styling.
    expect(legend).toHaveClass('text-xs', 'text-muted')
    expect(legend.className).not.toMatch(/danger|warning|success|accent/)
  })

  it('with no active room the legend is gone too (the gritos h1 branch)', () => {
    render(<ChatHeader room={null} onToggleSidebar={vi.fn()} />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('gritos')
    expect(screen.queryByText(PUBLIC_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByText(PRIVATE_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByText(SEALED_LEGEND)).not.toBeInTheDocument()
  })
})
