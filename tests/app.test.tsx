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
    // Issue #313 — the spec one-liner (§10.2 tagline) is gone.
    expect(screen.queryByText(/No server, no accounts/)).not.toBeInTheDocument()
    // No chat shell yet.
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument()
  })

  it('skips onboarding when the store already holds an identity', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)

    expect(screen.queryByLabelText('Your nickname')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Account and settings' })).toBeInTheDocument()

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
    expect(screen.getByRole('button', { name: 'Account and settings' })).toBeInTheDocument()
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
// rows (join lines don't count), at least one peer can actually answer
// (audit D10: "Ask the room for the latest messages?" is pointless where
// nobody can answer it) and not dismissed this join; [Ask] dispatches one
// broadcast hist-req {n: 50} through the manager and either button dismisses
// (per-join, memory-only). Nothing is ever asked automatically.
// Issue #347 (D10 tightened to liveness): "can answer" means at least one
// NON-degraded peer — the RF-06 loop marks a peer degraded after 3 missed
// pings (~15 s, the stale window before leave detection fires), so a peer
// who closed their window stops counting as "here" while an idle-but-live
// peer keeps answering pings and keeps the card offered. The manager's
// parked-`hist-req` path (a request accepted while the room is still
// searching, flushed by the first peer join) keeps its transport semantics
// — pinned in roomManager.test.ts; with the card hidden when no live peer
// is present it is no longer reachable through this UI.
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

  it('ignores a degraded-only room: no card when the only peer stopped answering pings (issue #347, audit D10)', async () => {
    const { roomId, room } = await renderLobby()

    // Seed the peer exactly as the RF-06 sink leaves it after 3 missed
    // pings (~15 s after they closed their window — leave detection has not
    // fired yet, but to a human nobody is here to answer).
    act(() => {
      room.peerJoin('peer-1')
      useAppStore.getState().updatePeer(roomId, 'peer-1', { latencyMs: null, degraded: true })
    })
    expect(useAppStore.getState().rooms[roomId]?.peers).toHaveLength(1)
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument()

    // `some((peer) => !peer.degraded)` semantics: a second, live peer makes
    // the room answerable again even with the stale one still listed.
    act(() => {
      room.peerJoin('peer-2')
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()
  })

  it('hides the card live when the last live peer degrades — no reload, latch untouched (issue #347)', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()

    // The peer goes silent while the card is up: the degraded flip is a
    // store write the gate already subscribes to, so the card disappears
    // live (no reload, no dismissal) exactly like a 0→n join transition.
    act(() => {
      useAppStore.getState().updatePeer(roomId, 'peer-1', { latencyMs: null, degraded: true })
    })
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument()
    // Still the same session: the room stays open and the offer was never
    // consumed — a recovered peer re-offers it.
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: roomId })
    expect(useAppStore.getState().rooms[roomId]?.historyAskDismissed).toBe(false)
  })

  it('re-offers when a degraded peer answers pings again (degraded flipped back, issue #347)', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
      useAppStore.getState().updatePeer(roomId, 'peer-1', { latencyMs: null, degraded: true })
    })
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()

    // The next pong recovers the peer (RF-06): latencyMs + degraded: false,
    // the exact sink write of recordRtt — the empty feed's offer comes back.
    act(() => {
      useAppStore.getState().updatePeer(roomId, 'peer-1', { latencyMs: 42, degraded: false })
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ask' })).toBeInTheDocument()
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

// ---------------------------------------------------------------------------
// Issue #347 (task 2) — the RECEIVER-side per-ask consent card over the real
// chat shell: a validated `hist-req` delivered while `shareHistory` is off
// (the default) records a pending per-room ask the active room's feed
// renders as the request card's sibling («nick asks for the recent
// messages» + Share once / Always share / Ignore). [Share once] answers
// exactly that request through the ordinary sendHistory path WITHOUT
// touching the setting; [Always share] flips the Privacy tab's toggle AND
// answers; [Ignore] answers nothing — nothing ever shares automatically.
// With the toggle already ON the pinned phase-2 contract stays green:
// immediate silent answer, no prompt, no record. Prompts never stack
// (replace-in-place), and the asker's leave / the room's teardown retire
// the pending ask.
// ---------------------------------------------------------------------------

const SHARE_ASK_REGION = 'Incoming request for recent messages'

describe('Issue #347 task 2 — receiver-side history-share consent card (integration)', () => {
  async function renderLobby(): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)
    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[lobbyRoomId]).toBeDefined()
    })
    // The LIVE lobby connection rides the LAST fake room created for that
    // roomId (the documented drain race in the phase-3 helper above).
    const index = fake.configs.map((entry) => entry.roomId).lastIndexOf(lobbyRoomId)
    const room = fake.rooms[index]
    expect(room).toBeDefined()
    return { roomId: lobbyRoomId, room }
  }

  /** The room's pending receiver-side ask, straight from the store. */
  function pendingAsk(roomId: string): { peerId: string; n: number } | undefined {
    return useAppStore.getState().rooms[roomId]?.historyShareAsk
  }

  it('renders the prompt for a delivered ask with the toggle off, naming the asker', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
      room.receive('presence', { nick: 'luna-rica', fp: 'FAKE-FP' }, 'peer-1')
    })
    expect(useSettingsStore.getState().settings.shareHistory).toBe(false)
    expect(screen.queryByRole('region', { name: SHARE_ASK_REGION })).not.toBeInTheDocument()

    // The ask rides the real validated receive path (mute gate → parseHistReq
    // → 1/min budget → onHistRequest → consent wiring → store record).
    act(() => {
      room.receive('hist-req', { n: 10 }, 'peer-1')
    })
    expect(screen.getByRole('region', { name: SHARE_ASK_REGION })).toBeInTheDocument()
    expect(screen.getByText('luna-rica asks for the recent messages')).toBeInTheDocument()
    expect(pendingAsk(roomId)).toEqual({ peerId: 'peer-1', n: 10 })
    // The prompt never pre-answers: silence until a button is tapped.
    expect(room.action('hist').sends).toHaveLength(0)
  })

  it('falls back to the truncated peer id when the asker has no nickname yet', async () => {
    const { roomId, room } = await renderLobby()
    // No presence announce: the peer entry keeps its join-time default
    // (peerId.slice(0, 8)) and the card shows that truncation.
    act(() => {
      room.peerJoin('deadbeef-4f2a-9c1')
      room.receive('hist-req', { n: 5 }, 'deadbeef-4f2a-9c1')
    })
    expect(screen.getByText('deadbeef asks for the recent messages')).toBeInTheDocument()
    expect(pendingAsk(roomId)).toEqual({ peerId: 'deadbeef-4f2a-9c1', n: 5 })
  })

  it('[Share once] answers exactly this request once; the setting stays off', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
      manager.sendChat(roomId, 'primero')
      manager.sendChat(roomId, 'segundo')
      room.receive('hist-req', { n: 1 }, 'peer-1')
    })
    expect(screen.getByRole('region', { name: SHARE_ASK_REGION })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Share once' }))
    await waitFor(() => {
      expect(room.action('hist').sends).toHaveLength(1)
    })
    // Exactly the requester's bound (the last 1 chat row), broadcast
    // room-wide — the ordinary share path, nothing new on the wire.
    const batch = room.action('hist').sends[0]?.data as { batch: { body: string }[] }
    expect(batch.batch.map((envelope) => envelope.body)).toEqual(['segundo'])
    expect(room.action('hist').sends[0]?.options).toBeUndefined()
    // One-off answer: the standing consent was never flipped and the card is
    // consumed — nothing answers again by itself.
    expect(useSettingsStore.getState().settings.shareHistory).toBe(false)
    expect(pendingAsk(roomId)).toBeUndefined()
    expect(screen.queryByRole('region', { name: SHARE_ASK_REGION })).not.toBeInTheDocument()
  })

  it('[Always share] flips the standing toggle on AND answers this request', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
      manager.sendChat(roomId, 'hola')
      room.receive('hist-req', { n: 3 }, 'peer-1')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Always share' }))
    await waitFor(() => {
      expect(room.action('hist').sends).toHaveLength(1)
    })
    expect(useSettingsStore.getState().settings.shareHistory).toBe(true)
    expect(pendingAsk(roomId)).toBeUndefined()
    expect(screen.queryByRole('region', { name: SHARE_ASK_REGION })).not.toBeInTheDocument()
  })

  it('[Ignore] answers nothing and clears the card', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
      manager.sendChat(roomId, 'privado')
      room.receive('hist-req', { n: 3 }, 'peer-1')
    })
    expect(screen.getByRole('region', { name: SHARE_ASK_REGION })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Ignore' }))
    expect(room.action('hist').sends).toHaveLength(0)
    expect(useSettingsStore.getState().settings.shareHistory).toBe(false)
    expect(pendingAsk(roomId)).toBeUndefined()
    expect(screen.queryByRole('region', { name: SHARE_ASK_REGION })).not.toBeInTheDocument()
  })

  it('toggle ON: no prompt, no record — the same ask is answered silently', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
      manager.sendChat(roomId, 'visible')
      useSettingsStore.getState().setSettings({ shareHistory: true })
      room.receive('hist-req', { n: 2 }, 'peer-1')
    })
    await waitFor(() => {
      expect(room.action('hist').sends).toHaveLength(1)
    })
    expect(screen.queryByRole('region', { name: SHARE_ASK_REGION })).not.toBeInTheDocument()
    expect(pendingAsk(roomId)).toBeUndefined()
  })

  it('a second ask replaces the standing one (prompts never stack)', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
      room.peerJoin('peer-2')
      room.receive('presence', { nick: 'zorro-fino', fp: 'FAKE-FP' }, 'peer-2')
      room.receive('hist-req', { n: 3 }, 'peer-1')
    })
    expect(pendingAsk(roomId)).toEqual({ peerId: 'peer-1', n: 3 })
    // A fresh validated ask from another peer overwrites the record (the
    // per-peer 1/min budget already bounds how often this can happen).
    act(() => {
      room.receive('hist-req', { n: 7 }, 'peer-2')
    })
    expect(pendingAsk(roomId)).toEqual({ peerId: 'peer-2', n: 7 })
    // Still exactly one card, now naming the newest asker and bound.
    expect(screen.getAllByRole('region', { name: SHARE_ASK_REGION })).toHaveLength(1)
    expect(screen.getByText('zorro-fino asks for the recent messages')).toBeInTheDocument()
  })

  it('the asker leaving retires the pending ask', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
      room.receive('hist-req', { n: 3 }, 'peer-1')
    })
    expect(pendingAsk(roomId)).toBeDefined()
    expect(screen.getByRole('region', { name: SHARE_ASK_REGION })).toBeInTheDocument()

    act(() => {
      room.peerLeave('peer-1')
    })
    expect(pendingAsk(roomId)).toBeUndefined()
    expect(screen.queryByRole('region', { name: SHARE_ASK_REGION })).not.toBeInTheDocument()
  })

  it('leaving the room tears the pending ask down with the room record', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
      room.receive('hist-req', { n: 3 }, 'peer-1')
    })
    expect(pendingAsk(roomId)).toBeDefined()

    await act(async () => {
      await manager.leaveRoom(roomId)
    })
    expect(useAppStore.getState().rooms[roomId]).toBeUndefined()
    expect(screen.queryByRole('region', { name: SHARE_ASK_REGION })).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Issue #347 (task 3) — the ASKER's feedback for the ask outcome over the
// real chat shell: an accepted [Ask] (the manager's requestHistory boolean
// contract — the 1/min budget untouched) arms a transient system-styled
// line in the dismissed card's slot («Asking the room for recent
// messages…»). Resolution is purely local, no protocol change: a recovered
// `hist` delivery drops the record in the same store write that lands the
// rows and bumps the recovered-separator counter (no residue), while 10 s
// of silence swaps it for the honest outcome («Nobody shared recent
// messages»), which clears itself after the shared toast linger. A leave
// tears the line and its timers down — no stray updates.
// ---------------------------------------------------------------------------

const ASKING_LINE = 'Asking the room for recent messages…'
const NOBODY_LINE = 'Nobody shared recent messages'
const RECOVERED_SEPARATOR = '— messages recovered from peers —'

describe('Issue #347 task 3 — asker feedback for the ask outcome (integration)', () => {
  async function renderLobby(): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)
    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[lobbyRoomId]).toBeDefined()
    })
    // The LIVE lobby connection rides the LAST fake room created for that
    // roomId (the documented drain race in the phase-3 helper above).
    const index = fake.configs.map((entry) => entry.roomId).lastIndexOf(lobbyRoomId)
    const room = fake.rooms[index]
    expect(room).toBeDefined()
    return { roomId: lobbyRoomId, room }
  }

  /**
   * Arms one accepted ask over the connected lobby: the peer join satisfies
   * the card's live-peer gate, the tap dispatches one broadcast hist-req and
   * arms the asking line. Runs under whichever timer mode the caller needs
   * (everything here is synchronous).
   */
  function armAsk(room: FakeTrysteroRoom): void {
    act(() => {
      room.peerJoin('peer-1')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(room.action('hist-req').sends).toHaveLength(1)
  }

  /** One wire-valid replayed chat envelope (the phase-1 shape gate). */
  function recoveredEnvelope(overrides: { id?: string; body?: string } = {}): Record<string, unknown> {
    return {
      v: 1,
      id: overrides.id ?? `recovered-${crypto.randomUUID()}`,
      ts: Date.now(),
      from: 'peer-1',
      nick: 'luna-cauta',
      kind: 'chat',
      enc: false,
      iv: null,
      body: overrides.body ?? 'hola recuperada',
    }
  }

  it('[Ask] arms the transient asking line in the dismissed card’s slot', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => {
      expect(room.action('hist-req').sends).toHaveLength(1)
    })
    // The card is consumed and the muted asking line stands in its slot,
    // politely announcing the in-flight ask (the role="status" contract).
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
    expect(useAppStore.getState().rooms[roomId]?.historyAskDismissed).toBe(true)
    expect(screen.getByText(ASKING_LINE)).toBeInTheDocument()
    expect(screen.getByText(ASKING_LINE)).toHaveAttribute('role', 'status')
    // No honest outcome yet: the ask is still in flight.
    expect(screen.queryByText(NOBODY_LINE)).not.toBeInTheDocument()
    expect(useAppStore.getState().rooms[roomId]?.recoveredCount).toBe(0)
  })

  it('a recovered delivery collapses the asking line into the recovered-separator flow (no residue)', async () => {
    const { room } = await renderLobby()
    armAsk(room)
    expect(screen.getByText(ASKING_LINE)).toBeInTheDocument()
    expect(screen.queryByText(RECOVERED_SEPARATOR)).not.toBeInTheDocument()

    // One peer answers through the real validated receive path (shape gate
    // → per-peer budget → dedup → recovered seam → store counter).
    act(() => {
      room.receive('hist', { batch: [recoveredEnvelope()] }, 'peer-1')
    })
    // The normal flow renders: the separator and the recovered row itself.
    await waitFor(() => {
      expect(screen.getByText(RECOVERED_SEPARATOR)).toBeInTheDocument()
    })
    expect(screen.getByText('hola recuperada')).toBeInTheDocument()
    // No residue: the asking line is gone, the outcome never showed.
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()
    expect(screen.queryByText(NOBODY_LINE)).not.toBeInTheDocument()
  })

  it('a late delivery resolves even the honest-outcome phase into the separator flow', async () => {
    const { roomId, room } = await renderLobby()
    // Fake timers must already run when the ask arms (the phase timer
    // schedules on window.setTimeout).
    vi.useFakeTimers()
    armAsk(room)
    // 10 s of silence → the honest outcome; the room record stays put.
    act(() => {
      vi.advanceTimersByTime(10_000)
    })
    expect(screen.getByText(NOBODY_LINE)).toBeInTheDocument()
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()

    // The sharer was merely slow: the batch lands past the deadline and the
    // line still collapses into the normal flow — no contradictory pair.
    act(() => {
      room.receive('hist', { batch: [recoveredEnvelope()] }, 'peer-1')
    })
    // The recovered-append chain settles in microtasks (a plaintext batch
    // in a keyless room does no crypto): one fake-clock microtask flush
    // (the roomManager suite's flushMicrotasks discipline) lands it.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText(RECOVERED_SEPARATOR)).toBeInTheDocument()
    expect(screen.queryByText(NOBODY_LINE)).not.toBeInTheDocument()
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()
    expect(useAppStore.getState().rooms[roomId]?.recoveredCount).toBe(1)
  })

  it('10 s without a delivery swaps the line for the honest outcome', async () => {
    const { room } = await renderLobby()
    // Fake timers must already be running when the ask arms (the phase
    // timer schedules on window.setTimeout) — the window edge is exact.
    vi.useFakeTimers()
    armAsk(room)
    expect(screen.getByText(ASKING_LINE)).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(9_999)
    })
    expect(screen.getByText(ASKING_LINE)).toBeInTheDocument()
    expect(screen.queryByText(NOBODY_LINE)).not.toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.getByText(NOBODY_LINE)).toBeInTheDocument()
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()
    // Honest but not forever: the outcome line lingers before clearing
    // (pinned by its own test below).
  })

  it('the honest outcome clears itself after the toast-length linger', async () => {
    const { room } = await renderLobby()
    vi.useFakeTimers()
    armAsk(room)
    act(() => {
      vi.advanceTimersByTime(10_000)
    })
    expect(screen.getByText(NOBODY_LINE)).toBeInTheDocument()

    // The shared toast discipline (toastStore's ~5 s): one tick short it
    // still stands, the next it is gone.
    act(() => {
      vi.advanceTimersByTime(4_999)
    })
    expect(screen.getByText(NOBODY_LINE)).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(screen.queryByText(NOBODY_LINE)).not.toBeInTheDocument()
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()
  })

  it('a budget-blocked ask dismisses the card and arms no line', async () => {
    const { roomId, room } = await renderLobby()
    act(() => {
      room.peerJoin('peer-1')
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()
    // An earlier ask through the manager's public seam has consumed this
    // join's 1/min budget; the card's latch is untouched, so the offer
    // still stands.
    act(() => {
      expect(manager.requestHistory(roomId)).toBe(true)
    })
    await waitFor(() => {
      expect(room.action('hist-req').sends).toHaveLength(1)
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()

    // The tap dispatches nothing (the budget rejects it) and — the contract
    // under test — arms NO line: a blocked repeat ask has nothing to show.
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    expect(room.action('hist-req').sends).toHaveLength(1)
    expect(screen.queryByText(ASK_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()
    expect(useAppStore.getState().rooms[roomId]?.historyAskDismissed).toBe(true)
  })

  it('DM views and non-ask rooms never show either line', async () => {
    const { room } = await renderLobby()
    armAsk(room)
    expect(screen.getByText(ASKING_LINE)).toBeInTheDocument()

    // A different, non-ask room joined later: its own empty feed offers the
    // card, but neither feedback line exists there — and the lobby's line
    // does not bleed across the view switch (each view renders its own
    // room's record).
    const dev = await manager.joinRoom('dev')
    act(() => {
      useAppStore.getState().setActiveView({ kind: 'room', id: dev.roomId })
    })
    const devRoom = fake.rooms[fake.configs.map((entry) => entry.roomId).lastIndexOf(dev.roomId)]
    act(() => {
      devRoom.peerJoin('peer-1')
    })
    expect(screen.getByText(ASK_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()
    expect(screen.queryByText(NOBODY_LINE)).not.toBeInTheDocument()

    // The DM view has no ask card and no feedback line at all.
    act(() => {
      useAppStore.getState().ensureDmChannel('peer-1', 'luna-cauta', 'FAKE-FP')
      useAppStore.getState().setDmAvailable('peer-1', true)
      useAppStore.getState().setActiveView({ kind: 'dm', peerId: 'peer-1' })
    })
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()
    expect(screen.queryByText(NOBODY_LINE)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ask' })).not.toBeInTheDocument()
  })

  it('leaving the room clears the line and its timer (no stray updates after leave)', async () => {
    const { roomId, room } = await renderLobby()
    // Fake timers before the ask arms: a live pending phase timer is part
    // of the scenario the leave must clean up.
    vi.useFakeTimers()
    armAsk(room)
    expect(screen.getByText(ASKING_LINE)).toBeInTheDocument()

    await act(async () => {
      await manager.leaveRoom(roomId)
    })
    expect(useAppStore.getState().rooms[roomId]).toBeUndefined()
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()

    // Far past both deadlines (the 10 s swap and the 5 s linger): no stray
    // phase timer survived the leave — neither line can surface again.
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(screen.queryByText(ASKING_LINE)).not.toBeInTheDocument()
    expect(screen.queryByText(NOBODY_LINE)).not.toBeInTheDocument()
  })
})
