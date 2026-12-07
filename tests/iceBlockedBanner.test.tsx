// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { IceBlockedBanner } from '../src/components/chat/IceBlockedBanner'
import { useAppStore, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { setLocale } from '../src/i18n/index'

/**
 * Issue #295 (task 4) — the blocked-diagnostic banner, the third sibling in
 * the slot (error > iceBlocked > peerless, R3). Modeled on the
 * DirectModeBanner suite (its own B2-style mobile block pins the `max-sm:`
 * classes the same way) plus the NetworkErrorBanner's action model:
 * Settings → Network through the banner's own modal instance, the
 * manual-connect shortcut through the caller's handler, the per-room
 * dismissal set that expires when the latch clears.
 */

const BANNER_NO_TURN_EN =
  'People are being found, but the connections keep failing — your network may block direct P2P (CGNAT or corporate firewall). Adding a TURN server usually fixes it.'
const BANNER_NO_TURN_ES =
  'Se encuentra gente, pero las conexiones siguen fallando — tu red puede estar bloqueando el P2P directo (CGNAT o un firewall corporativo). Añadir un servidor TURN suele arreglarlo.'
const BANNER_WITH_TURN_EN =
  "People are being found, but the connections keep failing — check your TURN server's URLs and credentials in Settings → Network."
const BANNER_WITH_TURN_ES =
  'Se encuentra gente, pero las conexiones siguen fallando — revisa las URLs y credenciales de tu servidor TURN en Ajustes → Red.'
const ADD_TURN_EN = 'Add a TURN server'
const ADD_TURN_ES = 'Añadir un servidor TURN'
const MANUAL_EN = 'Or connect without relays'
const MANUAL_ES = 'O conéctate sin relays'
const DISMISS = 'Dismiss the notice'

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  useAppStore.setState(useAppStore.getInitialState())
})

afterEach(() => {
  cleanup()
  setLocale('en')
})

function room(id: string, name: string, overrides: Partial<Room> = {}): Room {
  return {
    id,
    name,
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

function blocked(id: string, name: string, turnConfigured = false): Room {
  return room(id, name, { iceBlocked: true, iceTurnConfigured: turnConfigured })
}

function seed(rooms: Room[]) {
  act(() => {
    useAppStore.setState({
      rooms: Object.fromEntries(rooms.map((room) => [room.id, room])),
    })
  })
}

describe('IceBlockedBanner — the calm blocked diagnostic (issue #295, R3/R8)', () => {
  it('renders nothing while no room latches the verdict', () => {
    seed([
      room('r1', 'lobby', { status: 'connected' }),
      room('r2', 'dev', { peerlessHint: true }),
    ])
    const { container } = render(<IceBlockedBanner />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders from the latch with the no-TURN text and both paths forward (R5)', () => {
    seed([blocked('r1', 'lobby')])
    render(<IceBlockedBanner onOpenManualDm={vi.fn()} />)

    expect(screen.getByRole('status')).toHaveTextContent(BANNER_NO_TURN_EN)
    expect(screen.getByRole('button', { name: ADD_TURN_EN })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: MANUAL_EN })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: DISMISS })).toBeInTheDocument()
  })

  it('discriminates the text on the plumbed turnConfigured flag (R8)', () => {
    seed([blocked('r1', 'lobby', true)])
    render(<IceBlockedBanner onOpenManualDm={vi.fn()} />)

    expect(screen.getByRole('status')).toHaveTextContent(BANNER_WITH_TURN_EN)
    expect(screen.queryByRole('status')).not.toHaveTextContent(BANNER_NO_TURN_EN)
    // R5 — the two paths forward ride the banner in both variants.
    expect(screen.getByRole('button', { name: ADD_TURN_EN })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: MANUAL_EN })).toBeInTheDocument()
  })

  it('never carries the red banner vocabulary: no error dot, no danger token', () => {
    seed([blocked('r1', 'lobby')])
    const { container } = render(<IceBlockedBanner />)

    const banner = screen.getByRole('status')
    // Calm slot classes: the neutral surface row, the DirectModeBanner's
    // exact geometry — none of the red banner's color semantics.
    expect(banner).toHaveClass('border-b', 'border-border', 'bg-surface', 'text-xs')
    expect(banner.className).not.toMatch(/danger|accent|warning|success/)

    // No error StatusDot (its accessible name would be a §10.3 label) and
    // none of the red banner's sentence anywhere.
    expect(within(banner).queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByText(/network that helps people find this room/)).not.toBeInTheDocument()
    expect(container.querySelector('.bg-danger, .text-danger, .border-danger')).toBeNull()
    for (const el of container.querySelectorAll('p')) {
      expect(el.className).not.toMatch(/danger|accent|warning|success/)
    }
  })

  it('the primary action opens Settings on the Network tab', () => {
    seed([blocked('r1', 'lobby')])
    render(<IceBlockedBanner />)

    fireEvent.click(screen.getByRole('button', { name: ADD_TURN_EN }))
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(within(dialog).getByRole('tab', { name: 'Network' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  it('the secondary action fires the caller\'s manual-DM handler (the shared wizard seam)', () => {
    seed([blocked('r1', 'lobby')])
    const onOpenManualDm = vi.fn()
    render(<IceBlockedBanner onOpenManualDm={onOpenManualDm} />)

    fireEvent.click(screen.getByRole('button', { name: MANUAL_EN }))
    expect(onOpenManualDm).toHaveBeenCalledTimes(1)
  })

  it('priority (R3): an `error` room never renders this banner — the red one owns it', () => {
    seed([
      // A relay death over a latched room flips the status without clearing
      // the latch (task 2): the selector must skip it.
      room('r1', 'lobby', { status: 'error', iceBlocked: true }),
    ])
    render(<IceBlockedBanner />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // ...and a merely latched sibling still renders (per-room verdicts).
    seed([blocked('r1', 'lobby'), room('r2', 'dev', { status: 'error' })])
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_NO_TURN_EN)
  })

  it('a peerless-only room (the mutually exclusive latch) renders nothing here', () => {
    seed([room('r1', 'lobby', { peerlessHint: true })])
    const { container } = render(<IceBlockedBanner />)
    expect(container).toBeEmptyDOMElement()
  })

  it('dismiss hides the banner; the room re-latching re-announces', () => {
    seed([blocked('r1', 'lobby')])
    render(<IceBlockedBanner />)

    fireEvent.click(screen.getByRole('button', { name: DISMISS }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // The sibling dismissal semantics: the dismissal expires when the room
    // stops being latched, so a later re-latch re-announces.
    act(() => {
      useAppStore.getState().setRoomIceBlocked('r1', false)
    })
    act(() => {
      useAppStore.getState().setRoomIceBlocked('r1', true, false)
    })
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_NO_TURN_EN)
  })

  it('a dismissal covers the CURRENT latch set; a newly latched room returns the banner', () => {
    seed([blocked('r1', 'lobby'), blocked('r2', 'dev')])
    render(<IceBlockedBanner />)

    fireEvent.click(screen.getByRole('button', { name: DISMISS }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    seed([blocked('r1', 'lobby'), blocked('r2', 'dev'), blocked('r3', 'random')])
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_NO_TURN_EN)
  })

  it('a re-latch after the latch cleared re-announces with its own variant (R8)', () => {
    seed([blocked('r1', 'lobby', false)])
    render(<IceBlockedBanner />)
    fireEvent.click(screen.getByRole('button', { name: DISMISS }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // The user adds a TURN row and reconnects: the latch clears with the
    // reconnect (task 2's lifecycle) and the next failure re-latches with
    // turnConfigured true — the dismissal is pruned on the way down, so the
    // banner returns and the variant flips with it.
    act(() => {
      useAppStore.getState().setRoomIceBlocked('r1', false)
    })
    act(() => {
      useAppStore.getState().setRoomIceBlocked('r1', true, true)
    })
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_WITH_TURN_EN)
  })

  it('is locale-live: text and actions flip with the locale', () => {
    seed([blocked('r1', 'lobby', true)])
    const { rerender } = render(<IceBlockedBanner onOpenManualDm={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_WITH_TURN_EN)
    expect(screen.getByRole('button', { name: ADD_TURN_EN })).toBeInTheDocument()

    setLocale('es')
    rerender(<IceBlockedBanner onOpenManualDm={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_WITH_TURN_ES)
    expect(screen.getByRole('button', { name: ADD_TURN_ES })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: MANUAL_ES })).toBeInTheDocument()

    // The es no-TURN sentence is the variant flip of the same banner.
    seed([blocked('r2', 'dev', false)])
    rerender(<IceBlockedBanner onOpenManualDm={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_NO_TURN_ES)

    setLocale('en')
    rerender(<IceBlockedBanner onOpenManualDm={vi.fn()} />)
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_NO_TURN_EN)
  })
})

describe('IceBlockedBanner — mobile layout (the B2 model, issue #295)', () => {
  // jsdom has no viewport, so the ≤640 px branch is asserted through the
  // Tailwind classes that implement it (the DirectModeBanner's B2 block,
  // mirrored class for class): the banner stacks on phones and every new
  // class is scoped to `max-sm:` so ≥640 px keeps the single row.

  it('stacks on phones: full-width message row above the action row', () => {
    seed([blocked('r1', 'lobby')])
    render(<IceBlockedBanner onOpenManualDm={vi.fn()} />)

    const banner = screen.getByRole('status')
    expect(banner).toHaveClass('max-sm:flex-wrap')

    const text = screen.getByText(BANNER_NO_TURN_EN)
    expect(text).toHaveClass('min-w-0', 'flex-1')
    expect(text).toHaveClass('max-sm:basis-full')
    expect(text).not.toHaveClass('truncate')
    expect(text.parentElement).toBe(banner)

    // The actions are siblings in the same wrapping flex container, so on
    // phones they land on their own row below the text.
    for (const name of [ADD_TURN_EN, MANUAL_EN, DISMISS]) {
      expect(screen.getByRole('button', { name })).toHaveProperty('parentElement', banner)
    }
  })

  it('grows ≥40 px hit areas on phones: tall action buttons, square dismiss ✕', () => {
    seed([blocked('r1', 'lobby')])
    render(<IceBlockedBanner onOpenManualDm={vi.fn()} />)

    for (const name of [ADD_TURN_EN, MANUAL_EN]) {
      const button = screen.getByRole('button', { name })
      expect(button).toHaveClass('max-sm:min-h-10', 'max-sm:whitespace-normal')
    }

    const dismiss = screen.getByRole('button', { name: DISMISS })
    expect(dismiss).toHaveClass('max-sm:min-h-10', 'max-sm:min-w-10')
    expect(dismiss).toHaveClass('max-sm:inline-flex', 'max-sm:items-center', 'max-sm:justify-center')
    expect(dismiss).toHaveClass('px-1')
    expect(dismiss.querySelector('svg')).not.toBeNull()
  })

  it('desktop (≥640 px) keeps the single-row layout: no unprefixed sm: overrides', () => {
    seed([blocked('r1', 'lobby')])
    render(<IceBlockedBanner onOpenManualDm={vi.fn()} />)

    const banner = screen.getByRole('status')
    expect(banner).toHaveClass('flex', 'items-center', 'gap-2')
    expect(banner).not.toHaveClass('flex-wrap')

    const text = screen.getByText(BANNER_NO_TURN_EN)
    const addTurn = screen.getByRole('button', { name: ADD_TURN_EN })
    const manual = screen.getByRole('button', { name: MANUAL_EN })
    const dismiss = screen.getByRole('button', { name: DISMISS })
    for (const el of [banner, text, addTurn, manual, dismiss]) {
      expect([...el.classList].some((className) => className.startsWith('sm:'))).toBe(false)
    }
  })
})
