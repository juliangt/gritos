// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { FeedbackToast } from '../src/components/common/FeedbackToast'
import {
  DEFAULT_TOAST_DURATION_MS,
  showToast,
  showUndoToast,
  useToastStore,
  type ToastKind,
} from '../src/components/common/toastStore'
import { MessageFeed } from '../src/components/chat/MessageFeed'
import { PeerList } from '../src/components/sidebar/PeerList'
import { resetManagerForTests, setJoinRoomFactory } from '../src/lib/p2p/roomManager'
import { useAppStore, type Message, type Peer, type Room } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Audit D2 (P1), generalized by audit H2 (P2) into the app's ONE shared
 * feedback toast system. Muting from a message row (inline button or D1
 * touch menu) or from the PeerList menu was instant with no feedback and
 * no way back except Settings → Privacy; every mute path lands on the
 * shared toast («Muted @nick — [Undo] (✕)») through the `showUndoToast`
 * wrapper, whose contract these tests pin (single slot, timer reset per
 * new toast, Undo calls the callback and closes, ✕ closes, ~5 s
 * auto-dismiss under fake timers, the UpdateToast-mirroring styling), and
 * the integration tests drive the REAL mute actions — MessageItem's row
 * button and PeerList's direct menu entry plus its DM-channel confirmation
 * — through the real settings store, asserting the Undo runs the exact
 * inverse (unmute by fingerprint).
 *
 * H2's generalization adds: the kind system (info/success/warning/danger,
 * C8 accent borders), generic one-shot actions beyond Undo, and the
 * migrated copy confirmations — PeerList's fingerprint copy (success toast,
 * bottom paragraph gone) and its previously silent clipboard denial
 * (honest warning toast). ChatHeader/DmHeader copy migrations are pinned
 * in shareButton.test.tsx / dmHeaderMobile.test.tsx.
 */

/** Resets the toast state AND cancels any pending auto-dismiss timer left
 * by a previous test (dismiss clears the module-level handle). */
function resetToast(): void {
  useToastStore.getState().dismiss()
}

describe('FeedbackToast component (audit D2, generalized by H2)', () => {
  beforeEach(resetToast)

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('renders nothing until a toast is shown', () => {
    render(<FeedbackToast />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('shows the message with a named Undo button and dismiss control', () => {
    render(<FeedbackToast />)
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo: () => {} })
    })

    // role="status" is the app's inline-status vocabulary (§10.3): an
    // implicit polite live region, so the message announces without
    // stealing focus.
    expect(screen.getByRole('status')).toHaveTextContent('Muted @luna-cauta')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()
    // The ✕ shares the network banners' dismiss wording (duplicates
    // collapsed per the i18n migration).
    expect(screen.getByRole('button', { name: 'Dismiss the notice' })).toBeInTheDocument()
  })

  it('Undo calls the callback and closes', () => {
    render(<FeedbackToast />)
    const onUndo = vi.fn()
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo })
    })

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('dismiss (✕) just closes, without calling the callback or a later re-show', () => {
    vi.useFakeTimers()
    render(<FeedbackToast />)
    const onUndo = vi.fn()
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo })
    })

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    // The auto-dismiss timer the toast armed is cancelled: advancing past
    // its deadline must not resurrect anything (nor undo anything).
    act(() => {
      vi.advanceTimersByTime(DEFAULT_TOAST_DURATION_MS + 1_000)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(onUndo).not.toHaveBeenCalled()
  })

  it('auto-dismisses after the default ~5 s without calling the callback', () => {
    vi.useFakeTimers()
    render(<FeedbackToast />)
    const onUndo = vi.fn()
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo })
    })

    act(() => {
      vi.advanceTimersByTime(DEFAULT_TOAST_DURATION_MS - 1)
    })
    expect(screen.getByRole('status')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(onUndo).not.toHaveBeenCalled()
  })

  it('a newer toast replaces the current one and restarts the timer', () => {
    vi.useFakeTimers()
    render(<FeedbackToast />)
    const firstUndo = vi.fn()
    const secondUndo = vi.fn()
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo: firstUndo })
    })
    act(() => {
      vi.advanceTimersByTime(3_000)
    })

    // Latest wins: the single slot swaps its payload…
    act(() => {
      showUndoToast({ message: 'Muted @zorro-bravo', onUndo: secondUndo })
    })
    expect(screen.getByRole('status')).toHaveTextContent('Muted @zorro-bravo')

    // …and the timer restarted: 3 s after the SECOND toast (6 s after the
    // first, past its original deadline) the toast is still up.
    act(() => {
      vi.advanceTimersByTime(3_000)
    })
    expect(screen.getByRole('status')).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(2_000)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(firstUndo).not.toHaveBeenCalled()
    expect(secondUndo).not.toHaveBeenCalled()
  })

  it('honors a custom durationMs', () => {
    vi.useFakeTimers()
    render(<FeedbackToast />)
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo: () => {}, durationMs: 1_000 })
    })

    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('holds the payload without a mounted toast and shows it on the next mount', () => {
    // The mute handlers call showUndoToast imperatively; the store keeps
    // the toast until the App-level mount renders it (App remounts and
    // StrictMode re-runs must not lose it).
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo: () => {} })
    })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    render(<FeedbackToast />)
    expect(screen.getByRole('status')).toHaveTextContent('Muted @luna-cauta')
  })
})

describe('FeedbackToast styling pins (audits C2/C3/C6, B10 placement)', () => {
  beforeEach(resetToast)

  afterEach(cleanup)

  it('floats on the elevation token with the surface radius and fades in under the C6 guard', () => {
    render(<FeedbackToast />)
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo: () => {} })
    })

    const toast = screen.getByRole('status')
    // C2 — the floating surface carries the sm elevation token (never a
    // Tailwind default), like the UpdateToast; C6 — the entrance is the
    // gritos-fade-in class, defined only under
    // prefers-reduced-motion: no-preference (index.css), so under `reduce`
    // the toast renders statically.
    expect(toast).toHaveClass('fixed', 'shadow-elevated-sm', 'rounded-lg', 'gritos-fade-in')
    // C4/A5 — the controls ride the shared variants and hit areas.
    const undo = screen.getByRole('button', { name: 'Undo' })
    expect(undo).toHaveClass('rounded-md', 'min-h-10', 'inline-flex', 'items-center')
    const dismiss = screen.getByRole('button', { name: 'Dismiss the notice' })
    expect(dismiss).toHaveClass('min-h-10', 'min-w-10')
  })

  it('mirrors the UpdateToast placement: desktop corner, top-center on compact shells', () => {
    render(<FeedbackToast />)
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo: () => {} })
    })

    // Same className contract the updateToast suite pins (jsdom has no
    // viewport): the desktop corner offsets, and the compact-shell branch
    // that clears them, centers the box and moves it below the header —
    // clear of the composer's Send button (B10's rationale verbatim).
    const toast = screen.getByRole('status')
    expect(toast).toHaveClass('bottom-4', 'right-4')
    expect(toast).toHaveClass(
      'compact-shell:top-safe-24',
      'compact-shell:bottom-auto',
      'compact-shell:left-1/2',
      'compact-shell:right-auto',
      'compact-shell:w-fit',
      'compact-shell:-translate-x-1/2',
    )
  })
})

// ---------------------------------------------------------------------------
// Integration — the REAL mute actions land on the toast, and Undo runs the
// exact inverse store action (unmute by fingerprint).
// ---------------------------------------------------------------------------

const PEER_FP = 'A31F 09BC 77D2 4E5A 0F1E 2D3C 4B5A 6978'
const CANONICAL_FP = 'A31F09BC77D24E5A0F1E2D3C4B5A6978'

function mutedFingerprints(): string[] {
  return useSettingsStore.getState().settings.mutedFingerprints
}

describe('undo toast on the MessageItem mute path (audit D2)', () => {
  const authorPeer = (): Peer[] => [
    { id: 'peer-1', nickname: 'luna-cauta', fingerprint: PEER_FP, latencyMs: 42, degraded: false },
  ]

  function userMessage(): Message {
    return {
      id: 'm1',
      roomId: 'room-1',
      authorId: 'peer-1',
      authorNick: 'luna-cauta',
      text: 'hola',
      ts: 1_760_000_000_000,
      encrypted: false,
      status: 'delivered',
      kind: 'user',
    }
  }

  function renderRowAndToast(): void {
    render(
      <>
        <MessageFeed
          messages={[userMessage()]}
          peers={authorPeer()}
          fifoTrimmed={false}
          expiredCount={0}
          recoveredCount={0}
          ariaLabel="feed"
        />
        <FeedbackToast />
      </>,
    )
  }

  beforeEach(() => {
    // Real timers: the row effect and the manager seam need none of the
    // timing the fake timers would swallow; the toast simply outlives the
    // test (the suite's resetToast below clears it).
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    resetToast()
  })

  afterEach(cleanup)

  it('muting from the row shows «Muted @nick»; Undo unmutes by fingerprint', () => {
    renderRowAndToast()

    // The D1 inline affordance: same handler the touch-menu entry calls.
    fireEvent.click(screen.getByRole('button', { name: 'Mute @luna-cauta' }))

    expect(mutedFingerprints()).toEqual([CANONICAL_FP])
    // The toast names the author the way the row does, and names Undo.
    expect(screen.getByRole('status')).toHaveTextContent('Muted @luna-cauta')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()

    // Undo runs the exact inverse: the canonical fingerprint leaves the
    // list (the same unmute the Privacy tab's mute list performs).
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(mutedFingerprints()).toEqual([])
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('dismissing the toast keeps the mute in place', () => {
    renderRowAndToast()
    fireEvent.click(screen.getByRole('button', { name: 'Mute @luna-cauta' }))
    expect(mutedFingerprints()).toEqual([CANONICAL_FP])

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(mutedFingerprints()).toEqual([CANONICAL_FP])
  })
})

describe('undo toast on the PeerList mute paths (audit D2)', () => {
  beforeEach(() => {
    // Real timers (the sidebar suite's rule: fake timers swallow Node's
    // webcrypto under jsdom, and Sidebar mounts useRoomManager).
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    resetToast()
    // The trystero stub, same as the sidebar suite: the Sidebar under test
    // reaches the room-manager seams through useRoomManager.
    installFakeTrystero()
  })

  afterEach(() => {
    cleanup()
    resetManagerForTests()
    setJoinRoomFactory(null)
    vi.useRealTimers()
  })

  function peer(id: string, nickname: string): Peer {
    return { id, nickname, fingerprint: null, latencyMs: 42, degraded: false }
  }

  function room(overrides: Partial<Room> = {}): Room {
    return {
      id: 'room-lobby',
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

  function seedMutePeer(): Room {
    const store = useAppStore.getState()
    // Focus first: the mute system line lands on the active room's feed.
    store.setActiveView({ kind: 'room', id: 'room-lobby' })
    const active = room({
      peers: [{ ...peer('peer-aaaa3f1', 'luna-cauta'), fingerprint: PEER_FP }],
    })
    store.upsertRoom(active)
    return active
  }

  function openPeerMenu(): void {
    const pares = within(screen.getByRole('region', { name: 'Peers' }))
    fireEvent.click(pares.getByText('luna-cauta').closest('button') as HTMLElement)
  }

  it('the direct menu mute shows the toast; Undo unmutes by fingerprint', () => {
    const active = seedMutePeer()
    render(
      <>
        <PeerList room={active} />
        <FeedbackToast />
      </>,
    )
    openPeerMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mute' }))

    expect(mutedFingerprints()).toEqual([CANONICAL_FP])
    expect(screen.getByRole('status')).toHaveTextContent('Muted @luna-cauta')

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(mutedFingerprints()).toEqual([])
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('confirming the DM-channel dialog ALSO shows the toast (same feedback)', () => {
    const active = seedMutePeer()
    // The open DM channel is what arms the confirmation dialog.
    useAppStore.getState().ensureDmChannel('peer-aaaa3f1', 'luna-cauta', PEER_FP)
    render(
      <>
        <PeerList room={active} />
        <FeedbackToast />
      </>,
    )
    openPeerMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mute' }))
    // The dialog is unchanged — it discloses the DM loss first.
    expect(screen.getByRole('dialog', { name: 'Mute peer' })).toBeInTheDocument()
    expect(mutedFingerprints()).toEqual([])
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // Confirming IS a mute like any other: it lands on the same toast.
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))
    expect(mutedFingerprints()).toEqual([CANONICAL_FP])
    expect(screen.getByRole('status')).toHaveTextContent('Muted @luna-cauta')

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(mutedFingerprints()).toEqual([])
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Audit H2 — the generalized API: kinds, generic one-shot actions, and the
// `showUndoToast` wrapper contract that keeps D2's call sites unchanged.
// ---------------------------------------------------------------------------

const COPY_FAILED = 'Copy failed — the browser blocked clipboard access.'

describe('FeedbackToast kinds and generic actions (audit H2)', () => {
  beforeEach(resetToast)

  afterEach(cleanup)

  it('renders the C8 accent border per kind (data-kind carries the kind too)', () => {
    render(<FeedbackToast />)

    const accents: Record<ToastKind, string> = {
      info: 'border-l-accent',
      success: 'border-l-success',
      warning: 'border-l-warning',
      danger: 'border-l-danger',
    }
    for (const kind of Object.keys(accents) as ToastKind[]) {
      act(() => {
        showToast({ kind, message: `${kind} feedback` })
      })
      const toast = screen.getByRole('status')
      expect(toast).toHaveAttribute('data-kind', kind)
      expect(toast).toHaveClass('border-l-4', accents[kind])
      expect(toast).toHaveTextContent(`${kind} feedback`)
      // Latest wins: the next kind replaces the previous payload.
      act(() => {
        resetToast()
      })
    }
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('renders a generic one-shot action: its label names it, it runs and closes', () => {
    render(<FeedbackToast />)
    const onAction = vi.fn()
    act(() => {
      showToast({
        kind: 'success',
        message: 'Link copied',
        action: { label: 'Open link', onAction },
      })
    })

    expect(screen.getByRole('status')).toHaveTextContent('Link copied')
    expect(screen.getByRole('button', { name: 'Open link' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open link' }))
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('plain feedback renders no action button, only the message and the dismiss ✕', () => {
    render(<FeedbackToast />)
    act(() => {
      showToast({ kind: 'warning', message: COPY_FAILED })
    })

    expect(screen.getByRole('status')).toHaveTextContent(COPY_FAILED)
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dismiss the notice' })).toBeInTheDocument()
  })

  it('showUndoToast stays the D2 contract: info kind, the shared Undo label', () => {
    render(<FeedbackToast />)
    const onUndo = vi.fn()
    act(() => {
      showUndoToast({ message: 'Muted @luna-cauta', onUndo })
    })

    const toast = screen.getByRole('status')
    expect(toast).toHaveAttribute('data-kind', 'info')
    expect(toast).toHaveClass('border-l-accent')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(onUndo).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// Audit H2 — the migrated PeerList fingerprint copy: success lands on the
// toast (the old bottom paragraph is gone) and a denied clipboard —
// previously swallowed — shows the honest warning toast.
// ---------------------------------------------------------------------------

describe('PeerList fingerprint copy on the shared toast (audit H2)', () => {
  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    resetToast()
    installFakeTrystero()
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window.navigator, 'clipboard')
    resetManagerForTests()
    setJoinRoomFactory(null)
    vi.useRealTimers()
  })

  function copyablePeerRoom(): Room {
    return {
      id: 'room-lobby',
      name: 'lobby',
      hasPassword: false,
      status: 'connected',
      peers: [{ id: 'peer-aaaa3f1', nickname: 'luna-cauta', fingerprint: PEER_FP, latencyMs: 42, degraded: false }],
      messages: [],
      typing: {},
      unread: 0,
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      historyAskDismissed: false,
    }
  }

  function renderPeerListAndToast(): void {
    const active = copyablePeerRoom()
    useAppStore.getState().setActiveView({ kind: 'room', id: 'room-lobby' })
    useAppStore.getState().upsertRoom(active)
    render(
      <>
        <PeerList room={active} />
        <FeedbackToast />
      </>,
    )
  }

  function copyFromPeerMenu(): void {
    const pares = within(screen.getByRole('region', { name: 'Peers' }))
    fireEvent.click(pares.getByText('luna-cauta').closest('button') as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy fingerprint' }))
  }

  it('a successful copy shows the success toast (no bottom paragraph exists anymore)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    renderPeerListAndToast()

    copyFromPeerMenu()

    // The toast carries the pinned dm.fingerprintCopied wording, success
    // accent — NOT the mute toast's info accent.
    const toast = await screen.findByText('Fingerprint copied.')
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'success')
    expect(toast.closest('[data-kind]')).toHaveClass('border-l-success')
    expect(writeText).toHaveBeenCalledTimes(1)
    // The old feedback lived in a paragraph at the bottom of the section:
    // the Peers region contains no copy feedback at all now — the toast is
    // the app-level surface (outside the sidebar).
    expect(
      within(screen.getByRole('region', { name: 'Peers' })).queryByText('Fingerprint copied.'),
    ).not.toBeInTheDocument()
  })

  it('a denied clipboard shows the honest warning toast instead of staying silent', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    renderPeerListAndToast()

    copyFromPeerMenu()

    const toast = await screen.findByText(COPY_FAILED)
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'warning')
    expect(toast.closest('[data-kind]')).toHaveClass('border-l-warning')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Fingerprint copied.')).not.toBeInTheDocument()
  })
})
