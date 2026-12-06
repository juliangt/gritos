// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import App from '../src/App'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore, type Identity } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { deriveRoomId } from '../src/lib/crypto/hashes'
import { installFakeTrystero, type FakeTrysteroRoom } from './fakeTrystero'

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  localStorage.clear()
  // Some routing tests flip settings in the module-global store (e.g.
  // autoJoinLobby: false); start every test from the defaults again.
  useSettingsStore.getState().resetSettings()
  window.history.pushState({}, '', '/')
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  manager.resetManagerForTests()
  vi.useRealTimers()
})

const IDENTITY: Identity = {
  nickname: 'zorro-bravo',
  fingerprint: 'A31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

describe('App routing (M2: onboarding | chat shell)', () => {
  it('shows the onboarding screen on a first visit (RF-01)', () => {
    render(<App />)
    expect(screen.getByRole('heading', { level: 1, name: 'gritos' })).toBeInTheDocument()
    expect(screen.getByLabelText('Your nickname')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Surprise me' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enter →' })).toBeInTheDocument()
    // The spec one-liner, exactly as in §10.2.
    expect(
      screen.getByText(
        'No server, no accounts: your messages travel directly between browsers and disappear on reload.',
      ),
    ).toBeInTheDocument()
    // No chat shell yet.
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument()
  })

  it('skips onboarding when the store already holds an identity', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)

    expect(screen.queryByLabelText('Your nickname')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()

    // RF-01/RF-07 — auto-join #lobby with autoJoinLobby on (default).
    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[lobbyRoomId]).toBeDefined()
    })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: lobbyRoomId })
    expect(useAppStore.getState().rooms[lobbyRoomId]?.name).toBe('lobby')
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
  })

  it('restores the persisted identity profile from gritos:identity (§8.2)', async () => {
    localStorage.setItem('gritos:identity', JSON.stringify(IDENTITY))
    render(<App />)

    // Onboarding skipped; the chat shell shows up directly.
    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    expect(screen.queryByLabelText('Your nickname')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()
    // Drain the auto-join started by this mount BEFORE the next test
    // reinstalls the fake: a pending doJoinRoom continuation would
    // otherwise land in the following test's joinRoomFn (race flake).
    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalled()
    })
  })

  it('does not auto-join when autoJoinLobby is off (RF-01 acceptance)', async () => {
    const { useSettingsStore } = await import('../src/stores/useSettingsStore')
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)

    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeView).toBeNull()
  })

  it('shows the M1 debug panel only behind the ?debug flag', async () => {
    useAppStore.getState().setIdentity(IDENTITY)

    const { unmount } = render(<App />)
    expect(screen.queryByRole('form', { name: 'join a room' })).not.toBeInTheDocument()
    unmount()

    window.history.pushState({}, '', '/?debug')
    render(<App />)
    expect(screen.getByRole('form', { name: 'join a room' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Join' })).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Issue #102 phase 3 — the inline history-request card over the real chat
// shell: it is offered exactly while the active room's feed holds no chat
// rows (join lines don't count), at least one peer is connected (audit D10:
// "Ask the room for the latest messages?" is pointless where nobody can
// answer it) and not dismissed this join; [Ask] dispatches one broadcast
// hist-req {n: 50} through the manager and either button dismisses
// (per-join, memory-only). Nothing is ever asked automatically. The
// manager's parked-`hist-req` path (a request accepted while the room is
// still searching, flushed by the first peer join) keeps its transport
// semantics — pinned in roomManager.test.ts; with the card hidden at 0
// peers it is no longer reachable through this UI.
// ---------------------------------------------------------------------------

const ASK_TEXT = 'Ask the room for the latest messages?'

describe('Issue #102 phase 3 — history request card (integration)', () => {
  async function renderLobby(): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)
    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[lobbyRoomId]).toBeDefined()
    })
    // Auto-join continuations from earlier mounts can land in this test's
    // fake (the documented drain race): the LIVE lobby connection is bound
    // to the LAST fake room created for that roomId, never rooms[0] blindly.
    const index = fake.configs.map((entry) => entry.roomId).lastIndexOf(lobbyRoomId)
    const room = fake.rooms[index]
    expect(room).toBeDefined()
    return { roomId: lobbyRoomId, room }
  }

  it('hides the card in a 0-peer empty room and offers it when the first peer joins (audit D10)', async () => {
    const { room } = await renderLobby()
    expect(useAppStore.getState().activeView?.kind).toBe('room')

    // Audit D10 — empty feed but nobody there to answer: no card renders.
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument()

    // The first peer join of the still-empty feed (re)offers the card: the
    // peers gate is a derived value over the store's peer list, so the
    // 0→n transition re-evaluates it without losing the one-off latch.
    act(() => {
      room.peerJoin('peer-1')
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ask' })).toBeInTheDocument()

    // The gate is live in both directions: back to 0 peers, the card hides
    // again (never dismissed — the latch stays untouched).
    act(() => {
      room.peerLeave('peer-1')
    })
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
  })

  it('offers the ask on an empty feed with a peer present; [Ask] sends hist-req {n: 50} once and dismisses', async () => {
    const { roomId, room } = await renderLobby()

    // Audit D10 — the card only exists once someone can answer, so the tap
    // always happens over a connected room (§10.3): the ask dispatches
    // straight away, never parked.
    act(() => {
      room.peerJoin('peer-1')
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))

    await waitFor(() => {
      expect(room.action('hist-req').sends).toHaveLength(1)
    })
    expect(room.action('hist-req').sends[0]?.data).toEqual({ n: 50 })
    expect(room.action('hist-req').sends[0]?.options).toBeUndefined() // broadcast

    // One tap, one ask: the card is gone for this join and nothing else is
    // sent automatically.
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
    expect(useAppStore.getState().rooms[roomId]?.historyAskDismissed).toBe(true)
  })

  it('[Decline] dismisses per room: a fresh empty room offers again, the dismissed one stays quiet', async () => {
    const { roomId: lobbyRoomId, room: lobby } = await renderLobby()
    act(() => {
      lobby.peerJoin('peer-1')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()

    // Another empty room joined later gets its own offer (per-room state)
    // — also only once a peer is there.
    const dev = await manager.joinRoom('dev')
    act(() => {
      useAppStore.getState().setActiveView({ kind: 'room', id: dev.roomId })
    })
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
    // The LIVE dev connection is bound to the LAST fake room created for
    // that roomId (the documented renderLobby race, applied to 'dev').
    const devRoom = fake.rooms[fake.configs.map((entry) => entry.roomId).lastIndexOf(dev.roomId)]
    act(() => {
      devRoom.peerJoin('peer-1')
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()

    // Back to the lobby: still dismissed for this join session.
    act(() => {
      useAppStore.getState().setActiveView({ kind: 'room', id: lobbyRoomId })
    })
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
  })

  it('never offers once the feed holds a chat message', async () => {
    const { roomId: lobbyRoomId, room } = await renderLobby()
    // Audit D10 — seed a peer so the peers gate is satisfied and this test
    // exercises the feed-empty condition alone.
    act(() => {
      room.peerJoin('peer-1')
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()
    act(() => {
      useAppStore.getState().appendMessage(lobbyRoomId, {
        id: 'live-1',
        roomId: lobbyRoomId,
        authorId: 'peer-1',
        authorNick: 'luna-cauta',
        text: 'hola desde el Live',
        ts: Date.now(),
        encrypted: false,
        status: 'delivered',
        kind: 'user',
      })
    })
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument()
  })
})
