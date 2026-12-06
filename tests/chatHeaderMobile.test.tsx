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
 * px), the duplicate peer count is mobile-hidden, and the icon buttons grow
 * ≥40×40 px touch targets without enlarging their glyphs. The pinned §10.3
 * status texts render untouched.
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
    const statusGroup = screen.getByText('P2P channel established · 2 peers').closest('div')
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

    // The audit measured the error wording collapsing to 'No tracker …':
    // no bare `truncate` under 640 px — the pinned §10.3 wording wraps to
    // multiple lines instead.
    const status = screen.getByText(
      'No tracker access — check your connection or configure alternative trackers',
    )
    expect(status).not.toHaveClass('truncate')
    expect(status).toHaveClass('sm:truncate')

    // Audit H1 — the peerless hint is not a stacked line anymore: it rides
    // the status dot's title/accessible name, so the error wording stays
    // the only status text in the header.
    expect(screen.queryByText('Still waiting for peers — the room may be empty')).not.toBeInTheDocument()

    // The title keeps the min-w-0 + truncate pair: on phones it never
    // competes with the status row, so it only yields under real width
    // pressure (readable-length priority).
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('min-w-0', 'truncate')
  })

  it('drops the duplicate peer count on phones (it already rides the status text)', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const count = screen.getByText('2 peers')
    expect(count).toHaveClass('hidden')
    expect(count).toHaveClass('sm:inline')
    // The §10.3 status text is the mobile source of the count, exactly as
    // pinned in the spec table.
    expect(screen.getByText('P2P channel established · 2 peers')).toBeInTheDocument()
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
})
