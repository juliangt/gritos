// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from '../src/App'
import { MessageFeed } from '../src/components/chat/MessageFeed'
import { Sidebar } from '../src/components/sidebar/Sidebar'
import { resetManagerForTests } from '../src/lib/p2p/roomManager'
import {
  EMPTY_DM_FEED_TEXT,
  EMPTY_DM_LIST_TEXT,
  EMPTY_RECENTS_TEXT,
  EMPTY_ROOM_FEED_TEXT,
} from '../src/lib/feed'
import { t } from '../src/i18n/index'
import { SUGGESTED_ROOMS } from '../src/lib/rooms'
import { buildRoomLink } from '../src/lib/shareLinks'
import { QR_DIALOG_LABEL } from '../src/components/settings/messages'
import { useAppStore, type Identity, type Message } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { installFakeTrystero } from './fakeTrystero'
import faviconSvg from '../public/favicon.svg?raw'

beforeEach(() => {
  localStorage.clear()
  window.history.pushState({}, '', '/')
  useSettingsStore.getState().resetSettings()
  installFakeTrystero()
})

afterEach(() => {
  cleanup()
  resetManagerForTests()
  vi.useRealTimers()
})

const IDENTITY: Identity = {
  nickname: 'zorro-bravo',
  fingerprint: 'A31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

function userMessage(text: string): Message {
  return {
    id: `m-${text}`,
    roomId: 'room',
    authorId: 'peer-1',
    authorNick: 'luna-cauta',
    text,
    ts: Date.now(),
    encrypted: false,
    status: 'delivered',
    kind: 'user',
  }
}

describe('M6 empty states (discrete)', () => {
  it('MessageFeed shows the room invitation only while empty', () => {
    const { rerender } = render(
      <MessageFeed
        messages={[]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="Mensajes"
      />,
    )
    // Default: without an explicit empty text nothing extra renders.
    expect(screen.queryByText(EMPTY_ROOM_FEED_TEXT)).not.toBeInTheDocument()

    rerender(
      <MessageFeed
        messages={[]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="Mensajes"
        emptyStateText={EMPTY_ROOM_FEED_TEXT}
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent(EMPTY_ROOM_FEED_TEXT)

    rerender(
      <MessageFeed
        messages={[userMessage('hola')]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="Mensajes"
        emptyStateText={EMPTY_ROOM_FEED_TEXT}
      />,
    )
    expect(screen.queryByText(EMPTY_ROOM_FEED_TEXT)).not.toBeInTheDocument()
  })

  it('room feed shows the exact invitation text until the first message lands', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)

    // #lobby auto-joins and focuses (default settings).
    await waitFor(() => {
      expect(useAppStore.getState().activeView).not.toBeNull()
    })
    // Audit H1 — the default empty room reads as ONE calm narrative line
    // ("being first is normal"), not a bare instruction; pinned verbatim so
    // a copy change is a visible test change.
    expect(screen.getByText(EMPTY_ROOM_FEED_TEXT)).toBeInTheDocument()
    expect(screen.getByText("You're the first one here — share the room name so people can join.")).toBeInTheDocument()
    // H1 de-alarm: with the room still searching, the only status line is
    // the pinned §10.3 text — no second header line, the nuance lives in
    // the status dot (peerlessHint.test.tsx).
    expect(screen.getByText('Looking for people…')).toBeInTheDocument()
    expect(screen.queryByText('No one here yet — the room may be empty')).not.toBeInTheDocument()

    useAppStore.setState((state) => {
      const roomId = (state.activeView as { kind: 'room'; id: string }).id
      const room = state.rooms[roomId]
      return {
        rooms: {
          ...state.rooms,
          [roomId]: { ...room, messages: [userMessage('hola')] },
        },
      }
    })
    await waitFor(() => {
      expect(screen.queryByText(EMPTY_ROOM_FEED_TEXT)).not.toBeInTheDocument()
    })
  })

  it('DM feed shows its own empty line for a fresh channel', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)
    await waitFor(() => {
      expect(useAppStore.getState().activeView).not.toBeNull()
    })

    const store = useAppStore.getState()
    store.ensureDmChannel('peer-1', 'luna-cauta', 'A31F 09BC 77D2 4E5A')
    store.setDmAvailable('peer-1', true)
    store.setActiveView({ kind: 'dm', peerId: 'peer-1' })

    expect(await screen.findByText(EMPTY_DM_FEED_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(EMPTY_ROOM_FEED_TEXT)).not.toBeInTheDocument()
  })

  it('sidebar DM section keeps its header with an empty state and lists channels later', async () => {
    render(<Sidebar />)
    const section = screen.getByRole('region', { name: 'Direct messages' })
    expect(section.textContent).toContain(EMPTY_DM_LIST_TEXT)

    useAppStore.getState().ensureDmChannel('peer-1', 'luna-cauta', 'A31F 09BC 77D2 4E5A')
    useAppStore.getState().setDmAvailable('peer-1', true)
    await waitFor(() => {
      expect(screen.queryByText(EMPTY_DM_LIST_TEXT)).not.toBeInTheDocument()
    })
    expect(section.textContent).toContain('luna-cauta')
  })

  it('Recent shows an empty state with rememberRooms on and nothing remembered', async () => {
    useAppStore.getState().setRecentRooms([])
    render(<Sidebar />)
    expect(screen.getByRole('region', { name: 'Recent rooms' })).toHaveTextContent(
      EMPTY_RECENTS_TEXT,
    )

    // Off → the whole section disappears (RF-02).
    useSettingsStore.getState().setSettings({ rememberRooms: false })
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Recent rooms' })).not.toBeInTheDocument()
    })
  })
})

/**
 * Audit D11 (P2) — the empty room had no call to action: the H1 line told
 * the user to share the room name but made them walk to the header for it.
 * The empty state is now a small centered block — H1's narrative line
 * (byte-identical), ONE discovery sentence (serverless: the link IS the
 * room) and two CTAs («Share link», «Show QR») wired to the SAME
 * `useRoomShare` seam the header buttons drive (ChatLayout passes the one
 * instance down to both).
 */
describe('Audit D11 — empty room call to action', () => {
  const DISCOVERY_SENTENCE = t('feed.emptyRoomDiscovery')
  const SHARE_CTA = t('feed.emptyRoomShareCta')
  const QR_CTA = t('feed.emptyRoomQrCta')

  function renderFeedWithActions(emptyActions?: { onShare: () => void; onShowQr: () => void }) {
    return render(
      <MessageFeed
        messages={[]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="Messages"
        emptyStateText={EMPTY_ROOM_FEED_TEXT}
        emptyActions={emptyActions}
      />,
    )
  }

  it('renders the discovery sentence and both labeled CTAs firing the shared seam', () => {
    const onShare = vi.fn()
    const onShowQr = vi.fn()
    renderFeedWithActions({ onShare, onShowQr })

    // H1's calm line stays pinned and first; the ONE new sentence follows.
    expect(screen.getByRole('status')).toHaveTextContent(EMPTY_ROOM_FEED_TEXT)
    expect(screen.getByText(DISCOVERY_SENTENCE)).toBeInTheDocument()

    // Both CTAs render with accessible names from their labels and call the
    // seam's handlers (the same objects the header buttons use).
    const shareCta = screen.getByRole('button', { name: SHARE_CTA })
    const qrCta = screen.getByRole('button', { name: QR_CTA })
    expect(shareCta).toBeInTheDocument()
    expect(qrCta).toBeInTheDocument()
    fireEvent.click(shareCta)
    expect(onShare).toHaveBeenCalledTimes(1)
    expect(onShowQr).not.toHaveBeenCalled()
    fireEvent.click(qrCta)
    expect(onShowQr).toHaveBeenCalledTimes(1)
    expect(onShare).toHaveBeenCalledTimes(1)
  })

  it('keeps the plain single line (no CTAs) when the caller passes no actions', () => {
    renderFeedWithActions(undefined)
    expect(screen.getByRole('status')).toHaveTextContent(EMPTY_ROOM_FEED_TEXT)
    expect(screen.queryByText(DISCOVERY_SENTENCE)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: SHARE_CTA })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: QR_CTA })).not.toBeInTheDocument()
  })

  it('the whole block disappears on the first message (existing condition)', () => {
    const onShare = vi.fn()
    const onShowQr = vi.fn()
    const { rerender } = renderFeedWithActions({ onShare, onShowQr })

    rerender(
      <MessageFeed
        messages={[userMessage('hola')]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="Messages"
        emptyStateText={EMPTY_ROOM_FEED_TEXT}
        emptyActions={{ onShare, onShowQr }}
      />,
    )
    expect(screen.queryByText(EMPTY_ROOM_FEED_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByText(DISCOVERY_SENTENCE)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: SHARE_CTA })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: QR_CTA })).not.toBeInTheDocument()
  })

  it('the app room view drives the header-owned seam: Show QR opens the header QR popover, Share link fires navigator.share', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window.navigator, 'share', { value: share, configurable: true })
    // jsdom has no 2D context; stub it to null so paintQr no-ops quietly
    // (the popover's link fallback stays the usable surface).
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(null)

    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)
    // #lobby auto-joins and focuses (default settings).
    await waitFor(() => {
      expect(useAppStore.getState().activeView).not.toBeNull()
    })

    expect(screen.getByText(DISCOVERY_SENTENCE)).toBeInTheDocument()
    const shareCta = screen.getByRole('button', { name: SHARE_CTA })
    const qrCta = screen.getByRole('button', { name: QR_CTA })

    // «Show QR» opens the SAME popover the header's QR button owns
    // (ChatLayout's single useRoomShare instance; ChatHeader renders it).
    fireEvent.click(qrCta)
    expect(screen.getByRole('dialog', { name: QR_DIALOG_LABEL })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: QR_DIALOG_LABEL })).not.toBeInTheDocument()

    // «Share link» takes the navigator.share path with the exact payload
    // the header button produces (buildRoomLink — never a password).
    fireEvent.click(shareCta)
    await waitFor(() => {
      expect(share).toHaveBeenCalledTimes(1)
    })
    expect(share).toHaveBeenCalledWith({
      title: 'Room #lobby on gritos',
      url: buildRoomLink('lobby'),
    })

    getContext.mockRestore()
  })

  it('the DM empty state keeps its single line — no share CTAs', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)
    await waitFor(() => {
      expect(useAppStore.getState().activeView).not.toBeNull()
    })
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-1', 'luna-cauta', 'A31F 09BC 77D2 4E5A')
    store.setDmAvailable('peer-1', true)
    store.setActiveView({ kind: 'dm', peerId: 'peer-1' })

    expect(await screen.findByText(EMPTY_DM_FEED_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(DISCOVERY_SENTENCE)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: SHARE_CTA })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: QR_CTA })).not.toBeInTheDocument()
  })
})

/**
 * Audit E9 (P2) — the no-active-room state had no action: a bare hint that
 * pointed at the sidebar and referenced Ctrl/Cmd+B, a shortcut a touch
 * device will never press. The state is now a small centered block — one
 * muted line, a «Join a room» primary CTA opening an INLINE JoinRoomPopover
 * (self-contained, so it cannot fight the sidebar's instance and works
 * whatever the sidebar is doing — collapsed or drawer closed) and the
 * sidebar's suggested rooms as secondary buttons that join directly through
 * the same `joinRoomFocused` seam RoomList's suggestion rows fire. Audit
 * C9 adds the decorative BrandMark (40 px, favicon-faithful) above the
 * hint — the brand's surface when nothing is focused yet.
 */
describe('Audit E9 — actionable no-active-room state', () => {
  const HINT = t('chat.noActiveRoomHint')
  const JOIN_CTA = t('chat.noActiveRoomJoinCta')
  const JOIN_FORM_LABEL = t('sidebar.joinByNameLabel')

  beforeEach(() => {
    // This block runs after the auto-join suites above: start from NO rooms
    // and no focused view (the module-level store has no reset helper).
    useAppStore.setState({ activeView: null, rooms: {}, dms: {}, manualDms: {} })
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    useAppStore.getState().setIdentity(IDENTITY)
  })

  it('renders the muted hint, the join CTA and the suggested rooms, with no keyboard references', () => {
    render(<App />)
    // Queries scope to the empty-state main: the desktop sidebar (rendered
    // alongside) lists the same suggested rooms.
    const empty = within(screen.getByRole('main'))

    // The hint is pinned verbatim so a copy change is a visible test change.
    expect(empty.getByText(HINT)).toBeInTheDocument()
    expect(empty.getByRole('button', { name: JOIN_CTA })).toBeInTheDocument()
    // The SUGGESTED_ROOMS constant — none active yet, so every one renders.
    for (const name of SUGGESTED_ROOMS) {
      expect(empty.getByRole('button', { name: `#${name}` })).toBeInTheDocument()
    }

    // Touch-appropriate copy: the empty-state main must not mention any
    // keyboard shortcut (the old hint's Ctrl/Cmd+B).
    expect(screen.getByRole('main').textContent).not.toMatch(/Ctrl|Cmd|⌘/)
  })

  it('carries the decorative brand mark above the hint, byte-faithful to the favicon (audit C9)', () => {
    render(<App />)
    // The empty state's only svg is the BrandMark (the popover is closed);
    // it sits inside the main, before the hint.
    const empty = screen.getByRole('main')
    const mark = empty.querySelector('svg')
    expect(mark).not.toBeNull()
    expect(empty.firstElementChild).toBe(mark)
    expect(mark).toHaveAttribute('viewBox', '0 0 32 32')
    expect(mark).toHaveAttribute('width', '40')
    expect(mark).toHaveAttribute('height', '40')
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    // The artwork must stay byte-faithful to the shipped favicon (the G1
    // onboarding pin's rule): the bubble path — the first `d` attribute in
    // the source file — matches it exactly (the raw import reads the file
    // verbatim).
    const faviconBubble = /d="([^"]+)"/.exec(faviconSvg)?.[1] ?? ''
    expect(faviconBubble).not.toBe('')
    expect(mark?.querySelector('path')?.getAttribute('d')).toBe(faviconBubble)
  })

  it('the «Join a room» CTA opens the inline join affordance', () => {
    render(<App />)
    const empty = within(screen.getByRole('main'))
    expect(empty.queryByRole('form', { name: JOIN_FORM_LABEL })).not.toBeInTheDocument()

    fireEvent.click(empty.getByRole('button', { name: JOIN_CTA }))
    // The popover mounts INLINE — independent of the sidebar instance (the
    // sidebar's own popover stays closed).
    expect(empty.getByRole('form', { name: JOIN_FORM_LABEL })).toBeInTheDocument()
    expect(screen.getAllByRole('form', { name: JOIN_FORM_LABEL })).toHaveLength(1)
  })

  it('a suggested-room button joins AND focuses the room (the sidebar row action)', async () => {
    render(<App />)
    const empty = within(screen.getByRole('main'))
    fireEvent.click(empty.getByRole('button', { name: '#lobby' }))

    await waitFor(() => {
      const state = useAppStore.getState()
      expect(
        state.activeView?.kind === 'room' && state.rooms[state.activeView.id]?.name === 'lobby',
      ).toBe(true)
    })
    // The whole block is gone once a room is active.
    expect(screen.queryByRole('main')).not.toBeInTheDocument()
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: JOIN_CTA })).not.toBeInTheDocument()
  })
})
