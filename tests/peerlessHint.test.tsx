// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { PEERLESS_ROOM_HINT_TEXT } from '../src/lib/rooms'
import { en } from '../src/i18n/en'
import { useAppStore, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Issue #125 + audit H1 — a genuinely empty room over healthy trackers
 * stays `searching`: the latched `peerlessHint` nuance ("the room may be
 * empty") NO LONGER stacks as a second status line in the header (H1
 * de-alarm). It moved INTO the status dot: the dot's accessible name states
 * the composed state (`chat.statusSearchingPeerless`) and its tooltip
 * carries the pinned issue-#125 sentence, byte-identical. The pinned §10.3
 * status texts render untouched as the single visible status line.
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

function room(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-x',
    name: 'lobby',
    hasPassword: false,
    status: 'searching',
    peers: [],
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

describe('ChatHeader — peerless hint (issue #125, audit H1)', () => {
  it('renders no hint for a room without the peerlessHint flag: plain dot, one status line', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    expect(screen.queryByText(PEERLESS_ROOM_HINT_TEXT)).not.toBeInTheDocument()
    // The pinned §10.3 status text is the only status line and the dot
    // keeps its plain pinned label (its tooltip carries the relay detail —
    // audit H4).
    expect(screen.getByText('Looking for people…')).toBeInTheDocument()
    // Scoped by name: since issue #386 (task 6) the header also mounts the
    // persistent mode badge — a second role="img" — so the bare role query
    // would be ambiguous (the badge's own suites cover it).
    expect(screen.getByRole('img', { name: 'looking for people' })).toHaveAttribute(
      'title',
      'Looking for people on the Nostr relays…',
    )
  })

  it('moves the hint into the status dot when the room latched peerlessHint', () => {
    render(<ChatHeader room={room({ peerlessHint: true })} onToggleSidebar={vi.fn()} />)

    // No second header line: the pinned hint sentence renders nowhere as
    // text (it lives in the dot's title attribute, not the DOM text).
    expect(screen.queryByText(PEERLESS_ROOM_HINT_TEXT)).not.toBeInTheDocument()
    // ONE visible status line — the §10.3 searching text, unchanged.
    expect(screen.getByText('Looking for people…')).toBeInTheDocument()

    // The dot carries the state: the composed accessible name…
    const dot = screen.getByRole('img', { name: 'looking for people — the room may be empty' })
    // …and the tooltip keeps the pinned issue-#125 sentence, byte-identical
    // (moved location: header line → dot title).
    expect(dot).toHaveAttribute('title', PEERLESS_ROOM_HINT_TEXT)
    // Audit A8 — the searching shape is the spinner ring inside the
    // role="img" wrapper: the spin stays behind motion-safe (audit A9).
    expect(dot.firstElementChild).toHaveClass(
      'motion-safe:animate-spin',
      'border-warning',
      'border-t-transparent',
    )
  })

  it('keeps the pinned strings byte-identical in the dictionary', () => {
    // The exact-text contracts survive the H1 move untouched (audit H4
    // humanized their wording; the composition stayed intact).
    expect(en['chat.peerlessHint']).toBe('No one here yet — the room may be empty')
    expect(en['chat.statusSearching']).toBe('looking for people')
  })
})
