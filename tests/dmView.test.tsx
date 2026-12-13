// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ChatLayout } from '../src/components/chat/ChatLayout'
import * as manager from '../src/lib/p2p/roomManager'
import { TTL_SELECT_LABEL } from '../src/components/settings/messages'
import { TOFU_STORAGE_KEY, pinTofuFingerprint } from '../src/lib/tofu'
import { canonicalFingerprint } from '../src/lib/crypto/dm'
import {
  INITIAL_APP_STATE,
  useAppStore,
  type Identity,
  type Message,
  type Room,
} from '../src/stores/useAppStore'
import { installFakeTrystero } from './fakeTrystero'
import { en } from '../src/i18n/en'

/**
 * M3 UI (RF-04/§10.1): the DM view reuses the chat shell — feed, typing
 * bar, composer — under a fingerprint header with the in-place TOFU
 * verification (the #348 single-line header: the compare guidance rides the
 * verify control's tooltip, there is no always-visible notice line), the
 * unread-cleared DmList entry in the sidebar and the hard-blocked composer
 * once the peer leaves every shared room.
 */

const { sendDm, sendDmTyping, openDm } = vi.hoisted(() => ({
  sendDm: vi.fn(async () => true),
  sendDmTyping: vi.fn(),
  openDm: vi.fn((peerId: string) => manager.openDmChannel(peerId)),
}))

vi.mock('../src/hooks/useRoomManager', () => ({
  useRoomManager: () => ({
    joinRoom: vi.fn(async () => null),
    joinRoomFocused: vi.fn(async () => ({ roomId: null, error: null })),
    leaveRoom: vi.fn(),
    sendChat: vi.fn(),
    sendTyping: vi.fn(),
    sendDm,
    sendDmTyping,
    openDm,
    changeNickname: vi.fn(),
    reconnectAll: vi.fn(),
    enterWithNickname: vi.fn(async () => {}),
  }),
}))

const IDENTITY: Identity = {
  nickname: 'luna-cauta',
  fingerprint: 'B31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

function dmMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'dm-1',
    roomId: 'dm:peer-9',
    authorId: 'peer-9',
    authorNick: 'zorro-bravo',
    text: 'hola en secreto',
    ts: Date.now(),
    encrypted: false,
    status: 'delivered',
    kind: 'user',
    ...overrides,
  }
}

function room(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-lobby',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers: [
      {
        id: 'peer-9',
        nickname: 'zorro-bravo',
        fingerprint: 'A31F 09BC 77D2 4E5A',
        latencyMs: 30,
        degraded: false,
      },
    ],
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

beforeEach(() => {
  localStorage.clear()
  installFakeTrystero()
  const store = useAppStore.getState()
  store.setIdentity(IDENTITY)
  store.upsertRoom(room())
  store.ensureDmChannel('peer-9', 'zorro-bravo', 'A31F 09BC 77D2 4E5A')
  // The peer shares the seeded room, so the channel is available.
  store.setDmAvailable('peer-9', true)
  // One decrypted DM already sits on the channel.
  store.appendDmMessage('peer-9', dmMessage())
  store.setActiveView({ kind: 'dm', peerId: 'peer-9' })
})

afterEach(() => {
  cleanup()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  useAppStore.setState({ ...INITIAL_APP_STATE })
  sendDm.mockClear()
  sendDmTyping.mockClear()
  openDm.mockClear()
})

describe('DM view (RF-04)', () => {
  it('renders the single-line fingerprint header with the verify control and its tooltip', () => {
    render(<ChatLayout />)
    expect(screen.getByRole('heading', { level: 1, name: 'zorro-bravo' })).toBeInTheDocument()
    expect(screen.getByText(/A31F 09BC 77D2 4E5A/)).toBeInTheDocument()
    // Issue #348 — no always-visible notice line: the RF-04 compare guidance
    // rides the verify control's tooltip (`dm.markVerifiedHint`).
    expect(screen.getByRole('button', { name: 'Mark as verified' })).toHaveAttribute(
      'title',
      'Mark this fingerprint as verified after comparing it with your contact.',
    )
    expect(
      screen.queryByText('Compare it with your contact to verify their identity'),
    ).not.toBeInTheDocument()
    // Issue #22 — a clean channel shows no TOFU divergence warning.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    // Available: the header mirrors the room peer count.
    expect(screen.getByText('1 peer')).toBeInTheDocument()
    expect(screen.queryByText('The peer has disconnected')).not.toBeInTheDocument()
  })

  it('warns in the header when the peer key changed (issue #22, TOFU)', () => {
    useAppStore.getState().setDmKeyChanged('peer-9', true)
    render(<ChatLayout />)

    // The visible warning with the reinstallation/impersonation explanation.
    expect(
      screen.getByText('⚠ The fingerprint changed since your last verification'),
    ).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The peer may have reinstalled the app or could be an impersonation',
    )
    // The pinned first-seen fingerprint stays displayed (never rotated away).
    expect(screen.getByText(/A31F 09BC 77D2 4E5A/)).toBeInTheDocument()
    // Advisory only: the conversation keeps working.
    expect(screen.getByLabelText('Write a message')).toBeEnabled()
  })

  it('reuses the room feed and composer: messages render with receipts', () => {
    const store = useAppStore.getState()
    store.appendDmMessage('peer-9', {
      id: 'dm-2',
      roomId: 'dm:peer-9',
      authorId: 'self',
      authorNick: IDENTITY.nickname,
      text: 'respuesta propia',
      ts: Date.now(),
      encrypted: false,
      status: 'sent',
      kind: 'user',
    })
    render(<ChatLayout />)

    const feed = screen.getByLabelText('Direct messages with zorro-bravo')
    expect(feed.textContent).toContain('hola en secreto')
    expect(feed.textContent).toContain('respuesta propia')
    // Audit C1 — the ✓ receipt is the shared CheckIcon (aria-hidden);
    // the labeled span keeps announcing the pending state.
    expect(screen.getByLabelText('sent, pending receipt')).toBeInTheDocument()
    expect(screen.getByLabelText('sent, pending receipt').querySelector('svg')).not.toBeNull()
    const textarea = screen.getByLabelText('Write a message')
    expect(textarea).toBeEnabled()
    // The composer enables sending as soon as there is text.
    fireEvent.change(textarea, { target: { value: 'texto' } })
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('sends DMs and typing through the manager bridge', () => {
    render(<ChatLayout />)
    const textarea = screen.getByLabelText('Write a message')
    fireEvent.change(textarea, { target: { value: 'hola dm' } })
    expect(sendDmTyping).toHaveBeenCalledWith('peer-9', true)
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'hola dm')
    expect(sendDmTyping).toHaveBeenCalledWith('peer-9', false)
    expect(textarea).toHaveValue('')
  })

  // Issue #96 — the TTL picker lives in the shared composer, so the DM
  // view offers it too and threads the pick into sendDm. Issue #349
  // (task 2) — the picker is collapsed by default: the trigger reveals the
  // select before the pick.
  it('sends the picked ttl with the DM through the manager bridge', () => {
    render(<ChatLayout />)
    fireEvent.click(screen.getByRole('button', { name: 'Message expiry' }))
    fireEvent.change(screen.getByRole('combobox', { name: TTL_SELECT_LABEL }), {
      target: { value: '30' },
    })
    const textarea = screen.getByLabelText('Write a message')
    fireEvent.change(textarea, { target: { value: 'hola fugaz' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'hola fugaz', 30)
  })

  it('blocks the composer with the exact header text and the actionable guidance once the peer disconnects', () => {
    useAppStore.getState().setDmAvailable('peer-9', false)
    render(<ChatLayout />)

    // The header keeps the exact RF-04 wording…
    expect(screen.getByText('The peer has disconnected')).toBeInTheDocument()
    expect(screen.getByLabelText('Write a message')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    // …while the composer status is actionable (audit G2): BOTH ways back
    // are named and the manual-DM path is wired through the contact flow.
    expect(
      screen.getByText(
        'You share no room with this peer right now. Reopen this conversation when you are both in a shared room again, or start a manual DM.',
      ),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Start a manual DM' }))
    expect(screen.getByRole('dialog', { name: 'Contact by fingerprint' })).toBeInTheDocument()

    // The sidebar channel entry keeps the history with a disconnected marker.
    expect(screen.getByLabelText('peer disconnected')).toBeInTheDocument()
  })

  // Audit G2 (issue #267) — a verified fingerprint swaps the verify control
  // for the ✓ mark (whose tooltip is the verified notice since #348); the
  // mark lives in the existing `gritos:tofu` record.
  it('shows the verified ✓ mark instead of the verify control once the pin is marked verified', () => {
    const store = useAppStore.getState()
    pinTofuFingerprint('peer-9', 'A31F 09BC 77D2 4E5A')
    store.setDmVerified('peer-9', true)
    render(<ChatLayout />)

    const mark = screen.getByRole('img', { name: 'Fingerprint verified' })
    expect(mark).toHaveAttribute('title', 'You marked this fingerprint as verified')
    expect(
      screen.queryByText('Compare it with your contact to verify their identity'),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
    // No divergence: no warning either.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('marks the fingerprint verified from the header and persists it in the tofu record', () => {
    pinTofuFingerprint('peer-9', 'A31F 09BC 77D2 4E5A')
    render(<ChatLayout />)

    expect(screen.getByRole('button', { name: 'Mark as verified' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Mark as verified' }))

    // Same storage key, same record — the mark rides inside it.
    expect(JSON.parse(localStorage.getItem(TOFU_STORAGE_KEY) as string)).toEqual({
      'peer-9': { fingerprint: 'A31F 09BC 77D2 4E5A', verified: true },
    })
    expect(useAppStore.getState().dms['peer-9']?.verified).toBe(true)
    // The header flips without a remount: the ✓ mark replaces the control.
    const mark = screen.getByRole('img', { name: 'Fingerprint verified' })
    expect(mark).toHaveAttribute('title', 'You marked this fingerprint as verified')
    expect(screen.queryByRole('button', { name: 'Mark as verified' })).not.toBeInTheDocument()
  })

  // Issue #93 (spec §12.1): a connected peer running a legacy build (no
  // session-ephemeral announce) gets its own honest composer state — the
  // history stays readable, sending is hard-blocked with a hint.
  it('blocks the composer with the legacy hint when the peer is a legacy build', () => {
    useAppStore.getState().setDmCompat('peer-9', 'legacy')
    render(<ChatLayout />)

    // The peer is still connected: header shows the normal peer count and
    // no disconnected marker anywhere.
    expect(screen.getByText('1 peer')).toBeInTheDocument()
    expect(screen.queryByText('The peer has disconnected')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('peer disconnected')).not.toBeInTheDocument()

    // The composer is hard-blocked with the exact legacy hint — and ONLY
    // that one (issue #298 task 4: the states never share a line).
    expect(
      screen.getByText('This peer runs an older version without per-session encrypted DMs'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(
        'This peer runs an outdated app that cannot open our DMs — ask them to reload or update.',
      ),
    ).not.toBeInTheDocument()
    expect(screen.getByLabelText('Write a message')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  // Issue #298 task 4 (spec §12.1): the OTHER blocked state — a peer whose
  // announced DM format version differs from ours — blocks the composer
  // with its own actionable outdated-build copy, never the legacy line.
  it('blocks the composer with the outdated-app hint when the peer is formatIncompatible', () => {
    useAppStore.getState().setDmCompat('peer-9', 'formatIncompatible')
    render(<ChatLayout />)

    // Still connected: no disconnected chrome anywhere.
    expect(screen.getByText('1 peer')).toBeInTheDocument()
    expect(screen.queryByText('The peer has disconnected')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('peer disconnected')).not.toBeInTheDocument()

    // The actionable, honest outdated-app guidance renders — the reload or
    // update way out — and the legacy line stays off.
    expect(
      screen.getByText(
        'This peer runs an outdated app that cannot open our DMs — ask them to reload or update.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('This peer runs an older version without per-session encrypted DMs'),
    ).not.toBeInTheDocument()
    expect(screen.getByLabelText('Write a message')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it('keeps the composer enabled for a v2-capable peer (compat compatible)', () => {
    // Default channel state from beforeEach: compat is 'compatible'.
    render(<ChatLayout />)
    expect(
      screen.queryByText('This peer runs an older version without per-session encrypted DMs'),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText(
        'This peer runs an outdated app that cannot open our DMs — ask them to reload or update.',
      ),
    ).not.toBeInTheDocument()
    const textarea = screen.getByLabelText('Write a message')
    expect(textarea).toBeEnabled()
    fireEvent.change(textarea, { target: { value: 'texto' } })
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled()
  })

  it('opens the DM view from the peer menu (§10.1)', () => {
    // Start in the room view.
    useAppStore.getState().setActiveView({ kind: 'room', id: 'room-lobby' })
    render(<ChatLayout />)

    // Open the contextual Participants panel from the header toggle, then act
    // on the peer row inside the Peers region (DM list shares the nickname).
    fireEvent.click(screen.getByRole('button', { name: /participants/i }))
    const peersRegion = screen.getByRole('region', { name: 'Peers' })
    fireEvent.click(within(peersRegion).getByText('zorro-bravo').closest('button') as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Direct message' }))

    expect(openDm).toHaveBeenCalledWith('peer-9')
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'peer-9' })
    expect(screen.getByRole('heading', { level: 1, name: 'zorro-bravo' })).toBeInTheDocument()
  })

  it('shows the DM channels section with unread badges in the sidebar (RF-04)', () => {
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-2', 'luna-clara', null)
    store.appendDmMessage(
      'peer-2',
      dmMessage({ id: 'dm-9', roomId: 'dm:peer-2', authorId: 'peer-2', authorNick: 'luna-clara' }),
    )
    render(<ChatLayout />)

    const section = screen.getByRole('region', { name: 'Direct messages' })
    expect(section.textContent).toContain('luna-clara')
    expect(screen.getByLabelText('1 unread')).toBeInTheDocument()

    // Clicking navigates and clears the badge.
    fireEvent.click(screen.getByText('luna-clara'))
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'peer-2' })
    expect(useAppStore.getState().dms['peer-2']?.unread).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Issue #405 (task 3) — the composer's cold-target block, end to end through
// ChatLayout (the store fixtures drive the verdict ChatLayout precomputes:
// the channel's `dmGate` announce mirror + `isDmGateSessionContact`'s
// sender-side contact evidence). The target announcing the contacts-only
// gate with NO contact channel blocks the send with the honest notice; every
// actual contact path (their reply landing, the knock-accept's fp-keyed
// channel, the manual out-of-band channel) unblocks reactively; a
// non-announcing peer renders byte-identically to before the feature.
// ---------------------------------------------------------------------------

const DM_GATED_PEER_TEXT = en['dm.gatedPeer']
const DM_DISCONNECTED_HINT_TEXT = en['dm.disconnectedHint']
const A_FINGERPRINT = 'A31F 09BC 77D2 4E5A'
const A_CANONICAL_FP = canonicalFingerprint(A_FINGERPRINT)

describe('DM view cold-gate block (issue #405, task 3)', () => {
  /**
   * Rebuilds the fixture channel as the state a COLD open of the DM view
   * leaves (the documented open-materializes fact: openDmChannel →
   * ensureDmChannel creates the entry with zero messages) plus the
   * gate-announcing mirror. No peer-authored row exists — nothing ever
   * flowed between us.
   */
  function seedColdGateChannel(dmGate: boolean): void {
    const current = useAppStore.getState().dms['peer-9']
    if (current === undefined) throw new Error('fixture channel missing')
    useAppStore.setState({
      dms: {
        ...useAppStore.getState().dms,
        'peer-9': { ...current, messages: [], unread: 0, lastReadCount: 0, dmGate },
      },
    })
  }

  it('blocks the send with the honest notice for a gate-announcing non-contact target, and touches no channel state', () => {
    seedColdGateChannel(true)
    render(<ChatLayout />)

    expect(screen.getByText(DM_GATED_PEER_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(DM_DISCONNECTED_HINT_TEXT)).not.toBeInTheDocument()
    const textarea = screen.getByLabelText('Write a message')
    expect(textarea).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    // Every send attempt dies at the composer: the stubbed bridge never
    // fires and the channel keeps exactly its cold-open shape.
    fireEvent.change(textarea, { target: { value: 'hola, primera vez' } })
    expect(textarea).toHaveValue('hola, primera vez')
    fireEvent.keyDown(textarea, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(sendDm).not.toHaveBeenCalled()
    expect(useAppStore.getState().dms['peer-9']?.messages).toHaveLength(0)
  })

  it('unblocks reactively when their reply lands: the peer-authored row is the contact evidence', async () => {
    seedColdGateChannel(true)
    render(<ChatLayout />)
    expect(screen.getByText(DM_GATED_PEER_TEXT)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()

    // Their first message lands (their send path materialized their-side
    // channel before it reached us — the gate passes our replies now). The
    // verdict recomputes live, no remount: waitFor gives the subscribed
    // shell its flush.
    useAppStore.getState().appendDmMessage('peer-9', dmMessage({ id: 'dm-reply' }))
    await waitFor(() => {
      expect(screen.queryByText(DM_GATED_PEER_TEXT)).not.toBeInTheDocument()
    })

    const textarea = screen.getByLabelText('Write a message')
    expect(textarea).toBeEnabled()
    fireEvent.change(textarea, { target: { value: 'hola! respondo' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'hola! respondo')
  })

  it('a knock-accepted peer is not blocked: the fp-keyed channel the accept flow opened is contact evidence', () => {
    seedColdGateChannel(true)
    // The #105 accept flow's only session record: the signal-backed channel
    // under the peer's keys-derived canonical fingerprint — existence alone
    // is two-sided evidence (the accept opened it on both sides).
    const store = useAppStore.getState()
    store.ensureGlobalDmChannel(A_CANONICAL_FP, 'zorro-bravo', A_CANONICAL_FP)
    render(<ChatLayout />)

    expect(screen.queryByText(DM_GATED_PEER_TEXT)).not.toBeInTheDocument()
    const textarea = screen.getByLabelText('Write a message')
    expect(textarea).toBeEnabled()
    fireEvent.change(textarea, { target: { value: 'aceptaste mi knock' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'aceptaste mi knock')
  })

  it('a manual-channel peer is not blocked: the out-of-band SDP exchange is mutual consent', () => {
    seedColdGateChannel(true)
    useAppStore.getState().ensureManualDmChannel(`manual:${A_CANONICAL_FP}`, 'zorro-bravo', A_CANONICAL_FP)
    render(<ChatLayout />)

    expect(screen.queryByText(DM_GATED_PEER_TEXT)).not.toBeInTheDocument()
    const textarea = screen.getByLabelText('Write a message')
    expect(textarea).toBeEnabled()
    fireEvent.change(textarea, { target: { value: 'canal manual' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'canal manual')
  })

  it('renders byte-identically for a peer that announces no bit (no dmGate mirror, no notice)', () => {
    // The plain fixture channel: no dmGate mirror at all (the peer's latest
    // announce carried no bit — pre-#405 build or 'everyone' policy).
    render(<ChatLayout />)

    expect(screen.queryByText(DM_GATED_PEER_TEXT)).not.toBeInTheDocument()
    const textarea = screen.getByLabelText('Write a message')
    expect(textarea).toBeEnabled()
    fireEvent.change(textarea, { target: { value: 'hola tranquilo' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'hola tranquilo')
    expect(useAppStore.getState().dms['peer-9']?.dmGate).toBeUndefined()
  })
})
