// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RoomModeMismatchBanner } from '../src/components/chat/RoomModeMismatchBanner'
import { useAppStore, type Room } from '../src/stores/useAppStore'
import { setLocale } from '../src/i18n/index'

/**
 * Issue #386 (task 3) — the room-mode convergence banner, the IceBlockedBanner
 * suite's mold: the calm slot row over the ACTIVE room's `modeMismatch` latch,
 * one sentence, one ✕. Visibility and the per-room dismissal set live in
 * ChatLayout (a dismissed id expires as soon as its room stops being latched,
 * so a re-latch after a fresh join re-announces); the Harness below mirrors
 * that exact wiring against the real store so the gate contract is pinned at
 * the component seam without mounting the whole chat shell.
 */

const BANNER_EN = 'Someone joined from an incompatible room mode. They have been blocked for your safety.'
const BANNER_ES = 'Alguien entró desde un modo de sala incompatible. Fue bloqueado por tu seguridad.'
const DISMISS_EN = 'Dismiss the incompatible-room-mode notice'
const DISMISS_ES = 'Descartar el aviso de modo de sala incompatible'

beforeEach(() => {
  localStorage.clear()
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

function seed(rooms: Room[]) {
  act(() => {
    useAppStore.setState({
      rooms: Object.fromEntries(rooms.map((room) => [room.id, room])),
    })
  })
}

/**
 * ChatLayout's exact gate (issue #386, task 3), fixed on active room 'r1':
 * latched minus dismissed, with the sibling banners' derived-state-during-
 * render prune (the primitive latched-ids snapshot decides when a dismissal
 * expires — when its room stops being latched).
 */
function Harness() {
  const rooms = useAppStore((state) => state.rooms)
  const activeRoom = rooms['r1'] ?? null
  const latchedIds = Object.values(rooms)
    .filter((room) => room.modeMismatch === true)
    .map((room) => room.id)
    .sort()
    .join(',')
  const [dismissal, setDismissal] = useState<{ lastLatched: string; dismissed: Set<string> }>(
    () => ({ lastLatched: latchedIds, dismissed: new Set() }),
  )
  if (latchedIds !== dismissal.lastLatched) {
    const latched = new Set(latchedIds === '' ? [] : latchedIds.split(','))
    setDismissal({
      lastLatched: latchedIds,
      dismissed: new Set([...dismissal.dismissed].filter((id) => latched.has(id))),
    })
  }
  if (activeRoom === null || activeRoom.modeMismatch !== true || dismissal.dismissed.has(activeRoom.id)) {
    return null
  }
  return (
    <RoomModeMismatchBanner
      onDismiss={() =>
        setDismissal((prev) => {
          if (prev.dismissed.has(activeRoom.id)) return prev
          const dismissed = new Set(prev.dismissed)
          dismissed.add(activeRoom.id)
          return { lastLatched: prev.lastLatched, dismissed }
        })
      }
    />
  )
}

describe('RoomModeMismatchBanner — the calm convergence hint (issue #386, task 3)', () => {
  it('renders nothing while no room latches the flag', () => {
    seed([room('r1', 'lobby', { status: 'connected' }), room('r2', 'dev')])
    const { container } = render(<Harness />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders from the latch with the exact i18n copy and the dismiss affordance', () => {
    seed([room('r1', 'lobby', { modeMismatch: true })])
    render(<Harness />)

    expect(screen.getByRole('status')).toHaveTextContent(BANNER_EN)
    expect(screen.getByRole('button', { name: DISMISS_EN })).toBeInTheDocument()
  })

  it('keeps the calm slot vocabulary: neutral surface, none of the red banner tokens', () => {
    seed([room('r1', 'lobby', { modeMismatch: true })])
    const { container } = render(<Harness />)

    const banner = screen.getByRole('status')
    // The IceBlockedBanner slot classes verbatim.
    expect(banner).toHaveClass('border-b', 'border-border', 'bg-surface', 'text-xs')
    expect(banner.className).not.toMatch(/danger|accent|warning|success/)
    expect(container.querySelector('.bg-danger, .text-danger, .border-danger')).toBeNull()
  })

  it('dismiss hides the banner; the latch clearing and a re-latch re-announces', () => {
    seed([room('r1', 'lobby', { modeMismatch: true })])
    render(<Harness />)

    fireEvent.click(screen.getByRole('button', { name: DISMISS_EN }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // A fresh join recreates the record without the latch — the dismissal
    // expires with it...
    act(() => {
      useAppStore.setState({ rooms: { r1: room('r1', 'lobby', { modeMismatch: false }) } })
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // ...so the next mismatch (a fresh join's re-latch) returns the banner.
    act(() => {
      useAppStore.setState({ rooms: { r1: room('r1', 'lobby', { modeMismatch: true }) } })
    })
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_EN)
  })

  it('stays dismissed while the latch stands, per room', () => {
    seed([room('r1', 'lobby', { modeMismatch: true })])
    render(<Harness />)
    fireEvent.click(screen.getByRole('button', { name: DISMISS_EN }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // Unrelated store churn (an unrelated room changing) must not resurface
    // the dismissed room's banner while its latch stands.
    act(() => {
      useAppStore.setState({
        rooms: {
          r1: room('r1', 'lobby', { modeMismatch: true }),
          r2: room('r2', 'dev', { status: 'connected' }),
        },
      })
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('the raw component reports the ✕ press through onDismiss', () => {
    const onDismiss = vi.fn()
    render(<RoomModeMismatchBanner onDismiss={onDismiss} />)
    fireEvent.click(screen.getByRole('button', { name: DISMISS_EN }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('is locale-live: copy and accessible name flip with the locale', () => {
    seed([room('r1', 'lobby', { modeMismatch: true })])
    const { rerender } = render(<Harness />)
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_EN)
    expect(screen.getByRole('button', { name: DISMISS_EN })).toBeInTheDocument()

    setLocale('es')
    rerender(<Harness />)
    expect(screen.getByRole('status')).toHaveTextContent(BANNER_ES)
    expect(screen.getByRole('button', { name: DISMISS_ES })).toBeInTheDocument()
  })
})
