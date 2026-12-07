// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { FeedbackToast } from '../src/components/common/FeedbackToast'
import { useToastStore } from '../src/components/common/toastStore'
import { buildRoomLink } from '../src/lib/shareLinks'
import type { Room } from '../src/stores/useAppStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #41 — the room-header share affordance: navigator.share when
 * available, clipboard fallback otherwise. Audit H2 — the fallback's
 * «Link copied» feedback moved OFF the header (the transient span also
 * shifted the header rows) onto the shared feedback toast, rendered here by
 * the same App-level `<FeedbackToast />` mount; a denied clipboard —
 * previously swallowed silently — shows the honest warning toast. The
 * produced URL always comes from buildRoomLink (only the room name rides
 * along; the password never does). Issue #294 (task 6) — a sealed room's
 * share adds the `s=1` mode marker to that same URL, never a passphrase.
 */

const COPY_FAILED = 'Copy failed — the browser blocked clipboard access.'

beforeEach(() => {
  localStorage.clear()
  useToastStore.getState().dismiss()
  installFakeTrystero()
})

afterEach(() => {
  cleanup()
  useToastStore.getState().dismiss()
  Reflect.deleteProperty(window.navigator, 'share')
  Reflect.deleteProperty(window.navigator, 'clipboard')
  vi.useRealTimers()
})

function room(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-x',
    name: 'lobby',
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

function stubNavigatorProperty(name: 'share' | 'clipboard', value: unknown): void {
  Object.defineProperty(window.navigator, name, { value, configurable: true })
}

function renderHeaderAndToast(props: { room: Room | null; onToggleSidebar?: () => void }): void {
  render(<ChatHeader {...props} onToggleSidebar={props.onToggleSidebar ?? vi.fn()} />)
  render(<FeedbackToast />)
}

describe('ChatHeader — Share room (issue #41)', () => {
  it('uses navigator.share with the built room link when available', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    stubNavigatorProperty('share', share)
    renderHeaderAndToast({ room: room({ name: 'lobby' }) })

    fireEvent.click(screen.getByRole('button', { name: 'Share room' }))

    await waitFor(() => {
      expect(share).toHaveBeenCalledTimes(1)
    })
    expect(share).toHaveBeenCalledWith({
      title: 'Room #lobby on gritos',
      url: buildRoomLink('lobby'),
    })
    // The share sheet needs no clipboard feedback.
    expect(screen.queryByText('Link copied')).not.toBeInTheDocument()
  })

  it('prefers navigator.share even when the clipboard exists', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubNavigatorProperty('share', share)
    stubNavigatorProperty('clipboard', { writeText })
    renderHeaderAndToast({ room: room({ name: 'dev' }) })

    fireEvent.click(screen.getByRole('button', { name: 'Share room' }))

    await waitFor(() => {
      expect(share).toHaveBeenCalledTimes(1)
    })
    expect(writeText).not.toHaveBeenCalled()
  })

  it('falls back to the clipboard and confirms on the shared toast (no header span)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubNavigatorProperty('clipboard', { writeText })
    renderHeaderAndToast({ room: room({ name: 'mi-sala' }) })

    fireEvent.click(screen.getByRole('button', { name: 'Share room' }))

    const toast = await screen.findByText('Link copied')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(buildRoomLink('mi-sala'))
    // Audit H2 — the feedback lives on the app-level toast (success kind),
    // NOT in a transient span inside the header: the header no longer
    // carries any live region, so sharing cannot shift its rows.
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'success')
    expect(document.querySelector('header [aria-live]')).toBeNull()
  })

  it('never leaks a room password through the shared URL', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubNavigatorProperty('clipboard', { writeText })
    renderHeaderAndToast({ room: room({ name: 'secreta', hasPassword: true }) })

    fireEvent.click(screen.getByRole('button', { name: 'Share room' }))

    await screen.findByText('Link copied')
    const url = writeText.mock.calls[0]?.[0] as string
    expect(url).toContain('#room=secreta')
    expect(url).not.toContain('password')
  })

  it('a sealed room shares the FLAGGED link — the s=1 mode marker, never a passphrase (issue #294 task 6)', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    stubNavigatorProperty('share', share)
    renderHeaderAndToast({ room: room({ name: 'sellada', sealed: true }) })

    fireEvent.click(screen.getByRole('button', { name: 'Share room' }))

    await waitFor(() => {
      expect(share).toHaveBeenCalledTimes(1)
    })
    const expected = buildRoomLink('sellada', { sealed: true })
    expect(expected).toContain('#room=sellada&s=1')
    expect(share).toHaveBeenCalledWith({
      title: 'Room #sellada on gritos',
      url: expected,
    })
  })

  it('the sealed-room clipboard fallback copies the same flagged link (issue #294 task 6)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubNavigatorProperty('clipboard', { writeText })
    renderHeaderAndToast({ room: room({ name: 'sellada', sealed: true }) })

    fireEvent.click(screen.getByRole('button', { name: 'Share room' }))

    await screen.findByText('Link copied')
    // Byte-identical to the QR popover's string: public link plus '&s=1',
    // and nothing else — the passphrase has no channel (RF-05).
    const url = writeText.mock.calls[0]?.[0] as string
    expect(url).toBe(`${buildRoomLink('sellada')}&s=1`)
    expect(url).not.toContain('password')
  })

  it('offers no share affordance without an active room', () => {
    renderHeaderAndToast({ room: null })
    expect(screen.queryByRole('button', { name: 'Share room' })).not.toBeInTheDocument()
  })

  it('a denied clipboard shows the honest warning toast (no crash, no success)', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    stubNavigatorProperty('clipboard', { writeText })
    renderHeaderAndToast({ room: room({ name: 'lobby' }) })

    fireEvent.click(screen.getByRole('button', { name: 'Share room' }))

    const toast = await screen.findByText(COPY_FAILED)
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'warning')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Link copied')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()
  })
})
