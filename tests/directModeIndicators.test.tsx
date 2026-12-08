// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import * as manager from '../src/lib/p2p/roomManager'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { DirectModeBanner, DirectModeChip } from '../src/components/chat/DirectModeBanner'
import { DmHeader } from '../src/components/dm/DmHeader'
import { useAppStore, type DmChannel, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { setLocale } from '../src/i18n/index'

/**
 * Issue #291 (task 4) — the direct-mode indicators:
 *
 *  - `DirectModeChip` (R6): the display-only header pill, mounted in the
 *    ChatHeader status group (room surfaces) and next to the DmHeader
 *    connection state (DM surfaces) while the session mode parks the
 *    relays. The B1 phone layout renders the status group as its own
 *    full-width row (row 2) and inline at ≥640 px — the chip rides that
 *    ONE group element, so it shows in every arrangement exactly where the
 *    connection status shows (audit E1: the header states each fact once,
 *    so the chip is never duplicated across the two rows).
 *  - `DirectModeBanner` (R5): the calm per-room peer-lost banner, modeled
 *    on the NetworkErrorBanner suite (networkBanner.test.tsx) — its own
 *    B2-style mobile block pins the `max-sm:` classes the same way.
 *
 * Suppression (the red banner skipping latched rooms) is pinned in the red
 * banner's own suite, networkBanner.test.tsx. Locale-live behavior follows
 * the i18nComponents.test.tsx pattern.
 */

const CHIP_TEXT_EN = 'Direct'
const CHIP_ARIA_EN = 'Direct mode: relays disconnected. You only talk with your current peers.'
const CHIP_TEXT_ES = 'Directo'
const CHIP_ARIA_ES = 'Modo directo: relays desconectados. Solo hablas con tus pares actuales.'
const BANNER_EN =
  'Direct mode: relays are off and nobody is connected. Re-enable relays to find people again.'
const BANNER_ES =
  'Modo directo: los relays están apagados y nadie está conectado. Reactiva los relays para encontrar gente.'
const REENABLE_EN = 'Re-enable relays'
const REENABLE_ES = 'Reactivar relays'

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  useAppStore.setState(useAppStore.getInitialState())
})

afterEach(() => {
  cleanup()
  setLocale('en')
  // The chip/banner tests flip the store's setDirectMode action, which
  // drives the roomManager transport seam: restore its module state (and
  // the relay pool's 'auto' mode) so nothing leaks across tests.
  manager.resetManagerForTests()
  vi.useRealTimers()
})

function peer(id: string): Room['peers'][number] {
  return { id, nickname: `nick-${id}`, fingerprint: null, latencyMs: null, degraded: false }
}

function room(id: string, name: string, overrides: Partial<Room> = {}): Room {
  return {
    id,
    name,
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

function channel(overrides: Partial<DmChannel> = {}): DmChannel {
  return {
    peerId: 'peer-a',
    peerNick: 'zorro-b',
    peerFingerprint: 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678',
    messages: [],
    unread: 0,
    expiredCount: 0,
    available: true,
    typing: {},
    keyChanged: false,
    verified: false,
    compat: 'compatible',
    ...overrides,
  }
}

function seed(rooms: Room[]) {
  act(() => {
    useAppStore.setState({
      rooms: Object.fromEntries(rooms.map((room) => [room.id, room])),
    })
  })
}

function turnDirectMode(on: boolean) {
  act(() => {
    useAppStore.getState().setDirectMode(on)
  })
}

describe('DirectModeChip — room header status group (issue #291, R6)', () => {
  it('renders while the mode is on, inside the status group that owns both arrangements', () => {
    seed([room('r1', 'lobby')])
    turnDirectMode(true)
    render(<ChatHeader room={useAppStore.getState().rooms['r1']} onToggleSidebar={vi.fn()} />)

    const chip = screen.getByRole('img', { name: CHIP_ARIA_EN })
    expect(chip).toHaveTextContent(CHIP_TEXT_EN)
    // The honest sentence rides the tooltip too (same string as the
    // accessible name, the lock-marker pattern).
    expect(chip).toHaveAttribute('title', CHIP_ARIA_EN)

    // The chip sits IN the status group — the single element that renders
    // as B1's full-width phone row (row 2) AND as the inline §10.1 desktop
    // segment: it shows wherever the connection status shows, in every
    // arrangement, never duplicated (audit E1).
    const statusGroup = screen.getByText('Connected · 2 people with you').closest('div')
    expect(statusGroup).not.toBeNull()
    expect(chip.parentElement).toBe(statusGroup)
    expect(statusGroup).toHaveClass('order-last', 'basis-full')
    expect(statusGroup).toHaveClass('sm:order-none', 'sm:basis-auto')
    // The connection status itself is untouched next to the new chip.
    expect(
      within(statusGroup as HTMLElement).getByRole('img', { name: 'connected' }),
    ).toBeInTheDocument()
  })

  it('is absent while the mode is off', () => {
    seed([room('r1', 'lobby')])
    render(<ChatHeader room={useAppStore.getState().rooms['r1']} onToggleSidebar={vi.fn()} />)

    expect(screen.queryByRole('img', { name: CHIP_ARIA_EN })).not.toBeInTheDocument()
    expect(screen.queryByText(CHIP_TEXT_EN)).not.toBeInTheDocument()
  })

  it('follows the mode live: appears on toggle-on, disappears on toggle-off', () => {
    seed([room('r1', 'lobby')])
    render(<ChatHeader room={useAppStore.getState().rooms['r1']} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByRole('img', { name: CHIP_ARIA_EN })).not.toBeInTheDocument()

    // The chip subscribes to the store flag itself, so the toggle re-renders
    // the mounted header with no prop change.
    turnDirectMode(true)
    expect(screen.getByRole('img', { name: CHIP_ARIA_EN })).toBeInTheDocument()

    turnDirectMode(false)
    expect(screen.queryByRole('img', { name: CHIP_ARIA_EN })).not.toBeInTheDocument()
  })

  it('is calm and shape-coded: muted pill, never a status-token color', () => {
    seed([room('r1', 'lobby')])
    turnDirectMode(true)
    render(<DirectModeChip />)

    const chip = screen.getByRole('img', { name: CHIP_ARIA_EN })
    // Shape + text carry the state (WCAG 1.4.1): a bordered pill with the
    // visible label, in the muted voice — no accent/danger/warning/success
    // token anywhere on it.
    expect(chip).toHaveClass('rounded-full', 'border', 'border-border', 'text-muted', 'text-xs')
    expect(chip.className).not.toMatch(/danger|accent|warning|success/)
  })

  it('is locale-live: the label and accessible name flip with the locale', () => {
    seed([room('r1', 'lobby')])
    turnDirectMode(true)
    const { rerender } = render(
      <ChatHeader room={useAppStore.getState().rooms['r1']} onToggleSidebar={vi.fn()} />,
    )
    expect(screen.getByRole('img', { name: CHIP_ARIA_EN })).toHaveTextContent(CHIP_TEXT_EN)

    setLocale('es')
    rerender(<ChatHeader room={useAppStore.getState().rooms['r1']} onToggleSidebar={vi.fn()} />)
    expect(screen.getByRole('img', { name: CHIP_ARIA_ES })).toHaveTextContent(CHIP_TEXT_ES)

    setLocale('en')
    rerender(<ChatHeader room={useAppStore.getState().rooms['r1']} onToggleSidebar={vi.fn()} />)
    expect(screen.getByRole('img', { name: CHIP_ARIA_EN })).toBeInTheDocument()
  })
})

describe('DirectModeChip — DM surface (issue #291, R6)', () => {
  it('renders next to the connection state while the mode is on, absent when off', () => {
    render(<DmHeader channel={channel()} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByRole('img', { name: CHIP_ARIA_EN })).not.toBeInTheDocument()

    // The chip subscribes to the store flag itself, so the toggle re-renders
    // the mounted header with no prop change.
    turnDirectMode(true)

    const chip = screen.getByRole('img', { name: CHIP_ARIA_EN })
    // Next to the connection status: the same row that carries the peer
    // count / disconnected wording.
    const countRow = screen.getByText('1 peer').closest('div')
    expect(countRow).not.toBeNull()
    expect(chip.parentElement).toBe(countRow)
  })
})

describe('DirectModeBanner — calm peer-lost banner (issue #291, R5)', () => {
  it('renders nothing while no room is latched', () => {
    seed([room('r1', 'lobby'), room('r2', 'dev', { status: 'searching' })])
    const { container } = render(<DirectModeBanner />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders from the latch with the pinned text and the two actions', () => {
    seed([room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true })])
    render(<DirectModeBanner />)

    expect(screen.getByRole('status')).toHaveTextContent(BANNER_EN)
    expect(screen.getByRole('button', { name: REENABLE_EN })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dismiss the notice' })).toBeInTheDocument()
  })

  it('never carries the red banner vocabulary: no error dot, no danger token', () => {
    seed([room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true })])
    const { container } = render(<DirectModeBanner />)

    const banner = screen.getByRole('status')
    // Calm slot classes: the neutral surface row, same geometry as the red
    // banner but none of its color semantics.
    expect(banner).toHaveClass('border-b', 'border-border', 'bg-surface', 'text-xs')
    expect(banner.className).not.toMatch(/danger|accent|warning|success/)

    // No error StatusDot (its accessible name would be the §10.3 label)…
    expect(within(banner).queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByText(/network that helps people find this room/)).not.toBeInTheDocument()
    // …and no danger/warning/success token anywhere. The one status-token
    // color in the banner is the re-enable button's shared primary fill
    // (accent — the app's standard CTA, Join/Send's own), never `danger`.
    expect(
      container.querySelector(
        '.bg-danger, .text-danger, .border-danger, .text-warning, .border-warning, .bg-success',
      ),
    ).toBeNull()
    for (const el of container.querySelectorAll('p')) {
      expect(el.className).not.toMatch(/danger|accent|warning|success/)
    }
  })

  it('the primary action turns the mode off through the store — one truth with the seam', () => {
    seed([room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true })])
    turnDirectMode(true)
    render(<DirectModeBanner />)

    fireEvent.click(screen.getByRole('button', { name: REENABLE_EN }))

    // The single UI entry: the store flag AND the roomManager transport
    // seam (task 1) flip together, and the re-enable pass clears the latch,
    // which unmounts the banner.
    expect(useAppStore.getState().directMode).toBe(false)
    expect(manager.isDirectMode()).toBe(false)
    expect(useAppStore.getState().rooms['r1']?.directPeerLost).toBe(false)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('dismiss hides the banner; the room re-latching re-announces', () => {
    seed([room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true })])
    render(<DirectModeBanner />)

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // The NetworkErrorBanner dismissal semantics: the dismissal expires
    // when the room stops being latched, so a later re-latch re-announces.
    act(() => {
      useAppStore.getState().setRoomDirectPeerLost('r1', false)
    })
    act(() => {
      useAppStore.getState().setRoomDirectPeerLost('r1', true)
    })
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_EN)
  })

  it('a dismissal covers the CURRENT latch set; a newly latched room returns the banner', () => {
    seed([
      room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true }),
      room('r2', 'dev', { status: 'searching', peers: [], directPeerLost: true }),
    ])
    render(<DirectModeBanner />)

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    seed([
      room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true }),
      room('r2', 'dev', { status: 'searching', peers: [], directPeerLost: true }),
      room('r3', 'random', { status: 'searching', peers: [], directPeerLost: true }),
    ])
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_EN)
  })

  it('is locale-live: text and action flip with the locale', () => {
    seed([room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true })])
    const { rerender } = render(<DirectModeBanner />)
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_EN)

    setLocale('es')
    rerender(<DirectModeBanner />)
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_ES)
    expect(screen.getByRole('button', { name: REENABLE_ES })).toBeInTheDocument()

    setLocale('en')
    rerender(<DirectModeBanner />)
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_EN)
  })
})

describe('DirectModeBanner — mobile layout (the B2 model, issue #291)', () => {
  // jsdom has no viewport, so the ≤640 px branch is asserted through the
  // Tailwind classes that implement it (the networkBanner.test.tsx B2
  // block, mirrored class for class): the banner stacks on phones and
  // every new class is scoped to `max-sm:` so ≥640 px keeps the single row.

  it('stacks on phones: full-width message row above the action row', () => {
    seed([room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true })])
    render(<DirectModeBanner />)

    const banner = screen.getByRole('status')
    expect(banner).toHaveClass('max-sm:flex-wrap')

    const text = screen.getByText(BANNER_EN)
    expect(text).toHaveClass('min-w-0', 'flex-1')
    expect(text).toHaveClass('max-sm:basis-full')
    expect(text).not.toHaveClass('truncate')
    expect(text.parentElement).toBe(banner)

    // The actions are siblings in the same wrapping flex container, so on
    // phones they land on their own row below the text.
    expect(screen.getByRole('button', { name: REENABLE_EN }).parentElement).toBe(banner)
    expect(screen.getByRole('button', { name: 'Dismiss the notice' }).parentElement).toBe(banner)
  })

  it('grows ≥40 px hit areas on phones: tall action button, square dismiss ✕', () => {
    seed([room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true })])
    render(<DirectModeBanner />)

    const reenable = screen.getByRole('button', { name: REENABLE_EN })
    expect(reenable).toHaveClass('max-sm:min-h-10', 'max-sm:whitespace-normal')

    const dismiss = screen.getByRole('button', { name: 'Dismiss the notice' })
    expect(dismiss).toHaveClass('max-sm:min-h-10', 'max-sm:min-w-10')
    expect(dismiss).toHaveClass(
      'max-sm:inline-flex',
      'max-sm:items-center',
      'max-sm:justify-center',
    )
    expect(dismiss).toHaveClass('px-1')
    expect(dismiss.querySelector('svg')).not.toBeNull()
  })

  it('desktop (≥640 px) keeps the single-row layout: no unprefixed sm: overrides', () => {
    seed([room('r1', 'lobby', { status: 'searching', peers: [], directPeerLost: true })])
    render(<DirectModeBanner />)

    const banner = screen.getByRole('status')
    expect(banner).toHaveClass('flex', 'items-center', 'gap-2')
    expect(banner).not.toHaveClass('flex-wrap')

    const text = screen.getByText(BANNER_EN)
    const reenable = screen.getByRole('button', { name: REENABLE_EN })
    const dismiss = screen.getByRole('button', { name: 'Dismiss the notice' })
    for (const el of [banner, text, reenable, dismiss]) {
      expect([...el.classList].some((className) => className.startsWith('sm:'))).toBe(false)
    }
  })
})
