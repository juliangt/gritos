// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { useAppStore, type Peer, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Issue #386 (task 6) + issue #425 (task 2) — the interactive room-mode badge
 * and anchored mode/info popover in the chat header. Every active room states
 * its mode at the very top of the chat area (row 1, immediately after the
 * '#name'), ALWAYS: Public / Private / Sealed — with the mode's honest one-line
 * tooltip as title AND accessible name on the pill button. Clicking the badge
 * opens an anchored popover showing the mode icon + label + honest legend,
 * optional topic, and optional transport link detail, replacing the permanent
 * full-width legend row that previously added an extra vertical row to every
 * room header.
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

describe('ChatHeader — room-mode badge (issue #386, task 6; interactive pill in #425)', () => {
  it('a public room shows the public pill button with its honest tooltip, in the title row', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const badge = screen.getByRole('button', { name: PUBLIC_TITLE })
    expect(badge).toHaveTextContent('Public')
    expect(badge).toHaveAttribute('title', PUBLIC_TITLE)
    expect(badge).toHaveAttribute('aria-expanded', 'false')
    expect(badge).toHaveAttribute('aria-haspopup', 'dialog')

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

  it('a password room shows the private pill button with its honest tooltip', () => {
    render(<ChatHeader room={room({ hasPassword: true })} onToggleSidebar={vi.fn()} />)

    const badge = screen.getByRole('button', { name: PRIVATE_TITLE })
    expect(badge).toHaveTextContent('Private')
    expect(badge).toHaveAttribute('title', PRIVATE_TITLE)
    expect(screen.queryByText('Public')).not.toBeInTheDocument()
    expect(screen.queryByText('Sealed')).not.toBeInTheDocument()
  })

  it('a sealed room shows the sealed pill button with its honest tooltip', () => {
    render(<ChatHeader room={room({ sealed: true })} onToggleSidebar={vi.fn()} />)

    const badge = screen.getByRole('button', { name: SEALED_TITLE })
    expect(badge).toHaveTextContent('Sealed')
    expect(badge).toHaveAttribute('title', SEALED_TITLE)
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

  it('the badge has a mode glyph + semibold word, pill styling, and guards intact', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const badge = screen.getByRole('button', { name: PUBLIC_TITLE })
    expect(badge.querySelector('svg')).not.toBeNull()
    expect(badge).toHaveClass('font-semibold', 'rounded-full', 'shrink-0', 'whitespace-nowrap')
  })
})

describe('ChatHeader — interactive mode/info popover (issue #425, task 2)', () => {
  it('does not render the mode legend permanently in the header; opens it on click in an anchored popover', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    expect(screen.queryByText(PUBLIC_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const badge = screen.getByRole('button', { name: PUBLIC_TITLE })
    fireEvent.click(badge)

    expect(badge).toHaveAttribute('aria-expanded', 'true')
    const dialog = screen.getByRole('dialog', { name: 'Public' })
    expect(dialog).toHaveClass('gritos-popover-in', 'rounded-xl', 'border-border-strong', 'bg-surface')
    expect(within(dialog).getByText('Public')).toBeInTheDocument()
    expect(within(dialog).getByText(PUBLIC_LEGEND)).toBeInTheDocument()
    expect(dialog.querySelector('svg')).not.toBeNull()
  })

  it('a password room shows the private legend sentence inside the popover', () => {
    render(<ChatHeader room={room({ hasPassword: true })} onToggleSidebar={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: PRIVATE_TITLE }))
    const dialog = screen.getByRole('dialog', { name: 'Private' })
    expect(within(dialog).getByText(PRIVATE_LEGEND)).toBeInTheDocument()
    expect(within(dialog).queryByText(PUBLIC_LEGEND)).not.toBeInTheDocument()
    expect(within(dialog).queryByText(SEALED_LEGEND)).not.toBeInTheDocument()
  })

  it('a sealed room shows the sealed legend sentence inside the popover', () => {
    render(<ChatHeader room={room({ sealed: true })} onToggleSidebar={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: SEALED_TITLE }))
    const dialog = screen.getByRole('dialog', { name: 'Sealed' })
    expect(within(dialog).getByText(SEALED_LEGEND)).toBeInTheDocument()
    expect(within(dialog).queryByText(PUBLIC_LEGEND)).not.toBeInTheDocument()
    expect(within(dialog).queryByText(PRIVATE_LEGEND)).not.toBeInTheDocument()
  })

  it('follows roomModeBadge precedence inside the popover: malformed sealed+password reads sealed', () => {
    render(<ChatHeader room={room({ sealed: true, hasPassword: true })} onToggleSidebar={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: SEALED_TITLE }))
    const dialog = screen.getByRole('dialog', { name: 'Sealed' })
    expect(within(dialog).getByText(SEALED_LEGEND)).toBeInTheDocument()
    expect(within(dialog).queryByText(PRIVATE_LEGEND)).not.toBeInTheDocument()
    expect(within(dialog).queryByText(PUBLIC_LEGEND)).not.toBeInTheDocument()
  })

  it('displays the full topic and transport link detail inside the popover when present', () => {
    render(
      <ChatHeader
        room={room({
          topic: 'Release freeze on Friday',
          linkPaths: { a: 'direct', b: 'direct', c: 'relay' },
        })}
        onToggleSidebar={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: PUBLIC_TITLE }))
    const dialog = screen.getByRole('dialog', { name: 'Public' })
    expect(within(dialog).getByText('Topic:')).toBeInTheDocument()
    expect(within(dialog).getByText('Release freeze on Friday')).toBeInTheDocument()
    expect(within(dialog).getByText('2 direct P2P · 1 via TURN')).toBeInTheDocument()
  })

  it('closes on Esc (returning focus to the badge) and on outside click', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const badge = screen.getByRole('button', { name: PUBLIC_TITLE })
    fireEvent.click(badge)
    expect(screen.getByRole('dialog', { name: 'Public' })).toBeInTheDocument()

    // Esc closes and returns focus to the badge trigger.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Public' })).not.toBeInTheDocument()
    expect(badge).toHaveAttribute('aria-expanded', 'false')
    expect(document.activeElement).toBe(badge)

    // Reopen, then outside pointer-down closes.
    fireEvent.click(badge)
    expect(screen.getByRole('dialog', { name: 'Public' })).toBeInTheDocument()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog', { name: 'Public' })).not.toBeInTheDocument()
  })

  it('with no active room neither badge nor legend popover renders (the gritos h1 branch)', () => {
    render(<ChatHeader room={null} onToggleSidebar={vi.fn()} />)

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('gritos')
    expect(screen.queryByText(PUBLIC_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByText(PRIVATE_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByText(SEALED_LEGEND)).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
