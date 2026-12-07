// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { NetworkErrorBanner } from '../src/components/chat/NetworkErrorBanner'
import { useAppStore, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  useAppStore.setState(useAppStore.getInitialState())
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function room(id: string, name: string, overrides: Partial<Room> = {}): Room {
  return {
    id,
    name,
    hasPassword: false,
    status: 'connected',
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

function seed(rooms: Room[]) {
  act(() => {
    useAppStore.setState({
      rooms: Object.fromEntries(rooms.map((room) => [room.id, room])),
    })
  })
}

describe('Network error banner (RNF-07)', () => {
  it('renders nothing while every room is connected or searching', () => {
    seed([room('r1', 'lobby'), room('r2', 'dev', { status: 'searching' })])
    const { container } = render(<NetworkErrorBanner />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the exact §10.3 text with the settings shortcut when a room errors', () => {
    seed([room('r1', 'lobby', { status: 'error' })])
    render(<NetworkErrorBanner />)

    expect(screen.getByRole('status')).toHaveTextContent(
      "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
    )
    expect(screen.getByRole('button', { name: 'Open settings' })).toBeInTheDocument()
  })

  it('"Open settings" opens Ajustes on the Red tab (RF-07)', () => {
    seed([room('r1', 'lobby', { status: 'error' })])
    render(<NetworkErrorBanner />)

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(within(dialog).getByRole('tab', { name: 'Network' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('dismiss hides the banner and it returns when ANOTHER room errors', () => {
    seed([room('r1', 'lobby', { status: 'error' })])
    render(<NetworkErrorBanner />)

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // A different room entering the error state re-shows the banner.
    seed([room('r1', 'lobby', { status: 'error' }), room('r2', 'dev', { status: 'error' })])
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('a dismissed room re-triggers the banner after recovering and erroring again', () => {
    seed([room('r1', 'lobby', { status: 'error' })])
    render(<NetworkErrorBanner />)

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // Recovery prunes the dismissal…
    seed([room('r1', 'lobby', { status: 'connected' })])
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // …so a later error of the SAME room is announced again.
    seed([room('r1', 'lobby', { status: 'error' })])
    expect(screen.getByRole('status')).toBeInTheDocument()
  })
})

describe('direct-mode suppression (issue #291, R5)', () => {
  // R5 — a disconnection the user chose (direct mode parked the relays and
  // the room latched `directPeerLost`) never renders as a network error.
  // The fine selector skips exactly (and only) the latched rooms: an `error`
  // from any non-direct cause still renders red — including one predating
  // the toggle, which is why the filter keys on the latch, not on the mode.

  it('a latched room never renders the red banner, even while its status would render one', () => {
    seed([room('r1', 'lobby', { status: 'error', directPeerLost: true })])
    const { container } = render(<NetworkErrorBanner />)
    expect(container).toBeEmptyDOMElement()
  })

  it('an error without the latch still renders red as today', () => {
    seed([room('r1', 'lobby', { status: 'error' })])
    render(<NetworkErrorBanner />)

    expect(screen.getByRole('status')).toHaveTextContent(
      "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
    )
  })

  it('only the latched rooms are skipped: an errored sibling still renders red', () => {
    seed([
      room('r1', 'lobby', { status: 'error', directPeerLost: true }),
      room('r2', 'dev', { status: 'error' }),
    ])
    render(<NetworkErrorBanner />)

    // One banner for the one non-latched erroring room — the direct banner
    // (DirectModeBanner suite) owns the latched one.
    const statuses = screen.getAllByRole('status')
    expect(statuses).toHaveLength(1)
    expect(statuses[0]).toHaveTextContent(
      "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
    )
  })

  it('clearing the latch lets the red banner return for the still-errored room', () => {
    seed([room('r1', 'lobby', { status: 'error', directPeerLost: true })])
    const { rerender } = render(<NetworkErrorBanner />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // Re-enable clears the latch (task 2's pass); if the room still sits in
    // `error` (a fresh non-direct window wrote it), the red banner is back.
    seed([room('r1', 'lobby', { status: 'error' })])
    rerender(<NetworkErrorBanner />)
    expect(screen.getByRole('status')).toBeInTheDocument()
  })
})

describe('Network error banner — mobile layout (audit B2)', () => {
  // jsdom has no viewport, so the ≤640 px branch is asserted through the
  // Tailwind classes that implement it (the chatHeaderMobile.test.tsx
  // precedent): the audit measured the single non-wrapping row squeezing
  // the pinned §10.3 text into a 17 px column between the `shrink-0`
  // buttons on a 375 px phone. The fix stacks the banner on phones while
  // every new class is scoped to `max-sm:` so ≥640 px keeps the exact
  // pre-B2 single row.

  it('stacks on phones: full-width message row above a separate action row', () => {
    seed([room('r1', 'lobby', { status: 'error' })])
    render(<NetworkErrorBanner onOpenManualDm={vi.fn()} />)

    const banner = screen.getByRole('status')
    expect(banner).toHaveClass('max-sm:flex-wrap')

    // Row 1: the message group (dot + §10.3 text) spans the whole banner
    // width on phones.
    const text = screen.getByText(
      "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
    )
    const messageGroup = text.closest('div')
    expect(messageGroup).not.toBeNull()
    expect(messageGroup?.parentElement).toBe(banner)
    expect(messageGroup).toHaveClass('min-w-0', 'flex-1')
    expect(messageGroup).toHaveClass('max-sm:basis-full')

    // Row 2: the action buttons are siblings in the same wrapping flex
    // container, so under 640 px they land on their own row below the
    // text (the ✕ dismiss stays the trailing element).
    const openSettings = screen.getByRole('button', { name: 'Open settings' })
    const manualDm = screen.getByRole('button', { name: 'Or connect without relays' })
    const dismiss = screen.getByRole('button', { name: 'Dismiss the notice' })
    for (const button of [openSettings, manualDm, dismiss]) {
      expect(button.parentElement).toBe(banner)
    }
  })

  it('the pinned text is never squeezed: no truncate, the message row owns the width', () => {
    seed([room('r1', 'lobby', { status: 'error' })])
    render(<NetworkErrorBanner />)

    const text = screen.getByText(
      "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
    )
    // The text keeps the grow-and-shrink pair: on its own full-width row it
    // renders at banner width instead of surviving next to the buttons.
    expect(text).toHaveClass('min-w-0', 'flex-1')
    expect(text).not.toHaveClass('truncate')
  })

  it('grows ≥40 px hit areas on phones: square dismiss ✕, tall action buttons', () => {
    seed([room('r1', 'lobby', { status: 'error' })])
    render(<NetworkErrorBanner onOpenManualDm={vi.fn()} />)

    const dismiss = screen.getByRole('button', { name: 'Dismiss the notice' })
    // min-h-10/min-w-10 = 40 px, phones only (max-sm:), flex-centered
    // around the icon; desktop keeps the compact px-1 control. Audit C1 —
    // the ✕ glyph is the shared CloseIcon now (assert the svg, not the
    // old text).
    expect(dismiss).toHaveClass('max-sm:min-h-10', 'max-sm:min-w-10')
    expect(dismiss).toHaveClass('max-sm:inline-flex', 'max-sm:items-center', 'max-sm:justify-center')
    expect(dismiss).toHaveClass('px-1')
    expect(dismiss.querySelector('svg')).not.toBeNull()

    // The two text actions grow tall enough to tap, and a long secondary
    // label may wrap inside the button — layout only, the strings are
    // pinned and untouched.
    for (const name of ['Open settings', 'Or connect without relays']) {
      const button = screen.getByRole('button', { name })
      expect(button).toHaveClass('max-sm:min-h-10', 'max-sm:whitespace-normal')
    }
  })

  it('the insecure-context notice dismiss keeps the same phone hit area', () => {
    Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true })
    try {
      render(<NetworkErrorBanner />)

      const dismiss = screen.getByRole('button', { name: 'Dismiss the notice' })
      expect(dismiss).toHaveClass('max-sm:min-h-10', 'max-sm:min-w-10')
    } finally {
      // dom-setup defaults to the browser-realistic `true`; restore it so
      // the insecure-context banner stays out of the other suites.
      Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
    }
  })

  it('desktop (≥640 px) keeps the single-row layout: no unprefixed sm: overrides', () => {
    seed([room('r1', 'lobby', { status: 'error' })])
    render(<NetworkErrorBanner onOpenManualDm={vi.fn()} />)

    // The base classes ARE the desktop layout: `flex items-center gap-2`
    // (no bare `flex-wrap`) with the message as a plain `flex-1` child.
    const banner = screen.getByRole('status')
    expect(banner).toHaveClass('flex', 'items-center', 'gap-2')
    expect(banner).not.toHaveClass('flex-wrap')

    const messageGroup = screen
      .getByText("Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.")
      .closest('div')
    expect(messageGroup).toHaveClass('flex-1')

    // Every B2 class is `max-sm:`-scoped: no element carries an unprefixed
    // `sm:` variant, so ≥640 px renders the exact pre-B2 class list.
    for (const el of [
      banner,
      messageGroup as HTMLElement,
      screen.getByRole('button', { name: 'Open settings' }),
      screen.getByRole('button', { name: 'Or connect without relays' }),
      screen.getByRole('button', { name: 'Dismiss the notice' }),
    ]) {
      expect([...el.classList].some((className) => className.startsWith('sm:'))).toBe(false)
    }
  })
})
