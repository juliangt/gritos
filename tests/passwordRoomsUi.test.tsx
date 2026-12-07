// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SelfInfo } from '@trystero-p2p/nostr'
import { JoinRoomPopover } from '../src/components/sidebar/JoinRoomPopover'
import { ChatLayout } from '../src/components/chat/ChatLayout'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { MessageFeed } from '../src/components/chat/MessageFeed'
import { RoomList } from '../src/components/sidebar/RoomList'
import { useAppStore, type Message, type Peer, type Room } from '../src/stores/useAppStore'
import { deriveRoomId, deriveSealedRoomId } from '../src/lib/crypto/hashes'
import {
  ENCRYPTED_MESSAGE_PLACEHOLDER,
  EMPTY_ROOM_PASSWORD_TEXT,
  ENCRYPTED_ROOM_HINT,
  sealedWrongPassphraseHintVisible,
} from '../src/lib/rooms'
import {
  joinRoom,
  resetManagerForTests,
  setJoinRoomFactory,
  type TrysteroJoinRoom,
} from '../src/lib/p2p/roomManager'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { FakeTrysteroRoom, installFakeTrystero } from './fakeTrystero'
import { t } from '../src/i18n/index'

/**
 * M4 UI (RF-05): the join popover's mode pick and password field, the
 * not-found status text in the room header, the 🔒 indicators and the
 * encrypted-placeholder feed rendering.
 *
 * Issue #294 (task 5) — the old 'Encrypted room' checkbox is now the
 * SegmentedControl's Private segment (open decision 1: Public | Private |
 * Sealed, the #288/#292 precedent); Sealed reveals the same reused password
 * row under the two honest Task-3 disclosures and submits the options-
 * object join. The suite also pins the wrong-passphrase hint: the
 * placeholder-domination predicate and its calm, dismissible, composer-
 * never-blocking render in the shell.
 */

/** Issue #294 — the mode segments are real radios; the tests select them
 * like a user does (click through the label's input). */
function pickMode(label: string): void {
  fireEvent.click(screen.getByRole('radio', { name: label }))
}

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  resetManagerForTests()
  setJoinRoomFactory(null)
  vi.useRealTimers()
})

function room(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-x',
    name: 'x',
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

describe('JoinRoomPopover — the 3-way mode pick (issue #294, decision 1)', () => {
  it('renders exactly the three mode segments, Public checked at rest', () => {
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    expect(screen.getByRole('radio', { name: 'Public' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Private' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Sealed room' })).not.toBeChecked()
    // No secret row and no disclosures while Public.
    expect(screen.queryByLabelText('Room password')).not.toBeInTheDocument()
    expect(screen.queryByText(ENCRYPTED_ROOM_HINT)).not.toBeInTheDocument()
  })

  it('Public joins without a secret (the day-one behavior)', async () => {
    const onJoined = vi.fn()
    render(<JoinRoomPopover onJoined={onJoined} />)

    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'publica' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    const expectedRoomId = await deriveRoomId('publica')
    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
      expect(fake.configs[0]?.roomId).toBe(expectedRoomId)
      expect(onJoined).toHaveBeenCalledWith(expectedRoomId)
    })
    expect(useAppStore.getState().rooms[expectedRoomId]?.hasPassword).toBe(false)
    expect(useAppStore.getState().rooms[expectedRoomId]?.sealed).toBeUndefined()
  })
})

describe('JoinRoomPopover — Private mode (the RF-05 password room, unchanged behavior)', () => {
  it('hides the password field until Private is picked, then shows it with the exact hint', () => {
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    expect(screen.queryByLabelText('Room password')).not.toBeInTheDocument()
    expect(screen.queryByText(ENCRYPTED_ROOM_HINT)).not.toBeInTheDocument()

    pickMode('Private')
    expect(screen.getByLabelText('Room password')).toBeEnabled()
    expect(screen.getByText(ENCRYPTED_ROOM_HINT)).toHaveTextContent(
      'Whoever lacks the password will not find this room.',
    )
    // The Private row carries NO sealed disclosure: the password room's
    // promise (settings.encryptedRoomHint) is true here, the sealed pair
    // would be false advertising.
    expect(screen.queryByText(t('sidebar.sealedRoomHint'))).not.toBeInTheDocument()
    expect(screen.queryByText(t('sidebar.sealedMetadataNote'))).not.toBeInTheDocument()

    pickMode('Public')
    expect(screen.queryByLabelText('Room password')).not.toBeInTheDocument()
  })

  it('requires a non-empty password when Private is picked (inline error)', () => {
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'secreta' },
    })
    pickMode('Private')
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    expect(screen.getByRole('alert')).toHaveTextContent(EMPTY_ROOM_PASSWORD_TEXT)
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
  })

  it('joins with the password: the manager receives it and the room is marked hasPassword', async () => {
    const onJoined = vi.fn()
    render(<JoinRoomPopover onJoined={onJoined} />)

    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'Mi Sala' },
    })
    pickMode('Private')
    fireEvent.change(screen.getByLabelText('Room password'), {
      target: { value: 'clave-secreta' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    const expectedRoomId = await deriveRoomId('mi-sala', 'clave-secreta')
    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
      expect(fake.configs[0]?.roomId).toBe(expectedRoomId)
      expect(onJoined).toHaveBeenCalledWith(expectedRoomId)
    })
    expect(useAppStore.getState().rooms[expectedRoomId]?.hasPassword).toBe(true)
    expect(useAppStore.getState().rooms[expectedRoomId]?.sealed).toBeUndefined()
  })
})

describe('JoinRoomPopover — Sealed mode (issue #294)', () => {
  it('reveals the reused password row under BOTH honest disclosures, without the password-room promise', () => {
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    pickMode('Sealed room')

    // The reused row (same keys as Private — the row reads the same in
    // both modes).
    expect(screen.getByLabelText('Room password')).toBeEnabled()
    expect(screen.getByLabelText('Room password')).toHaveAttribute('type', 'password')
    expect(screen.getByRole('button', { name: 'Show password' })).toBeInTheDocument()

    // Both Task-3 disclosures render at pick time (the #292 presentation:
    // hint paragraphs under the control)…
    expect(screen.getByText(t('sidebar.sealedRoomHint'))).toBeInTheDocument()
    expect(screen.getByText(t('sidebar.sealedMetadataNote'))).toBeInTheDocument()
    // …and the password-room hint deliberately does NOT (its first clause
    // is false in this mode — Task 3's decision).
    expect(screen.queryByText(ENCRYPTED_ROOM_HINT)).not.toBeInTheDocument()

    // Back to Public: row and disclosures vanish together.
    pickMode('Public')
    expect(screen.queryByLabelText('Room password')).not.toBeInTheDocument()
    expect(screen.queryByText(t('sidebar.sealedRoomHint'))).not.toBeInTheDocument()
    expect(screen.queryByText(t('sidebar.sealedMetadataNote'))).not.toBeInTheDocument()
  })

  it('requires a non-empty passphrase on empty submit (the reused inline error, no join)', () => {
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'sellada' },
    })
    pickMode('Sealed room')
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    expect(screen.getByRole('alert')).toHaveTextContent(EMPTY_ROOM_PASSWORD_TEXT)
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
  })

  it('submits the options-object join: the manager dials the sealed-prefix swarm and flags the room', async () => {
    const onJoined = vi.fn()
    render(<JoinRoomPopover onJoined={onJoined} />)

    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'Mi Sala' },
    })
    pickMode('Sealed room')
    fireEvent.change(screen.getByLabelText('Room password'), {
      target: { value: 'frase-secreta' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    const expectedRoomId = await deriveSealedRoomId('mi-sala')
    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
      expect(fake.configs[0]?.roomId).toBe(expectedRoomId)
      expect(onJoined).toHaveBeenCalledWith(expectedRoomId)
    })
    const stored = useAppStore.getState().rooms[expectedRoomId]
    expect(stored?.sealed).toBe(true)
    // hasPassword stays the §9.3/§9.4 password fact: false for sealed rooms.
    expect(stored?.hasPassword).toBe(false)
    // Never the password-branch swarm: the public id of the same name is a
    // different join (cross-mode isolation, the task-1 vectors).
    expect(expectedRoomId).not.toBe(await deriveRoomId('mi-sala'))
    expect(expectedRoomId).not.toBe(await deriveRoomId('mi-sala', 'frase-secreta'))
  })

  it('a capped sealed submit swaps back into the SEALED swarm (the swap target carries the mode)', async () => {
    useSettingsStore.getState().setSettings({ maxActiveRooms: 1 })
    await joinRoom('lobby') // takes the only slot
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    fireEvent.change(screen.getByLabelText('Room name'), { target: { value: 'sellada' } })
    pickMode('Sealed room')
    fireEvent.change(screen.getByLabelText('Room password'), { target: { value: 'frase' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Active room limit reached (1)')

    // The offer list appears; leaving the lobby joins the pending SEALED
    // room — the swap target carried the mode, so the factory's second
    // room must be the sealed-prefix id (never the public namespace).
    fireEvent.click(screen.getByRole('button', { name: 'Leave lobby and join sellada' }))
    const sealedId = await deriveSealedRoomId('sellada')
    await waitFor(() => {
      expect(fake.configs.some((entry) => entry.roomId === sealedId)).toBe(true)
    })
    expect(useAppStore.getState().rooms[sealedId]?.sealed).toBe(true)
  })
})

describe('password show/hide toggle (audit G8)', () => {
  /**
   * Audit G8 (umbrella #166, #286) — the password field had no way to verify
   * what was typed. A ghost eye button at the row's end flips the field's
   * `type` between password and text, and its accessible name states the
   * ACTION the tap performs, flipping with the visibility (the glyphs are
   * the shared aria-hidden EyeIcon/EyeOffIcon set). The row holds the A5
   * 40 px floor, and the flip touches nothing else: a shown password joins
   * exactly like a hidden one.
   */
  it('the eye flips the field between password and text and swaps its accessible name', () => {
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    // No toggle until the field exists.
    pickMode('Private')
    const field = screen.getByLabelText('Room password')
    expect(field).toHaveAttribute('type', 'password')
    // Resting state offers SHOWING; 'Hide' is not on offer yet.
    expect(screen.queryByRole('button', { name: 'Hide password' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(screen.getByLabelText('Room password')).toHaveAttribute('type', 'text')
    expect(screen.queryByRole('button', { name: 'Show password' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hide password' })).toBeInTheDocument()

    // And back: the action label flips with the field both ways.
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(screen.getByLabelText('Room password')).toHaveAttribute('type', 'password')
    expect(screen.getByRole('button', { name: 'Show password' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Hide password' })).not.toBeInTheDocument()
  })

  it('the Sealed row shares the same eye contract', () => {
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    pickMode('Sealed room')
    expect(screen.getByLabelText('Room password')).toHaveAttribute('type', 'password')
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(screen.getByLabelText('Room password')).toHaveAttribute('type', 'text')
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(screen.getByLabelText('Room password')).toHaveAttribute('type', 'password')
  })

  it('a shown password still joins exactly like a hidden one', async () => {
    const onJoined = vi.fn()
    render(<JoinRoomPopover onJoined={onJoined} />)

    fireEvent.change(screen.getByLabelText('Room name'), { target: { value: 'secreta' } })
    pickMode('Private')
    // Type while shown: the value lands the same and the join derives the
    // same password-keyed roomId.
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    fireEvent.change(screen.getByLabelText('Room password'), { target: { value: 'clave' } })

    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    const expectedRoomId = await deriveRoomId('secreta', 'clave')
    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
      expect(fake.configs[0]?.roomId).toBe(expectedRoomId)
      expect(onJoined).toHaveBeenCalledWith(expectedRoomId)
    })
    expect(useAppStore.getState().rooms[expectedRoomId]?.hasPassword).toBe(true)
  })
})

describe('JoinRoomPopover — join busy feedback (audit D17)', () => {
  /**
   * A room whose `getSelf` stays pending until the test releases it: the
   * manager calls the factory synchronously and then awaits `getSelf`, so
   * holding THAT promise holds the whole join — the exact window where the
   * popover's `busy` state (and the PBKDF2 wait it stands for) is visible.
   */
  function gatedJoinRoom() {
    const room = new FakeTrysteroRoom('room-x')
    let release: () => void = () => {}
    const pendingSelf = new Promise<SelfInfo>((resolve) => {
      release = () => resolve(room.selfInfo)
    })
    vi.spyOn(room, 'getSelf').mockReturnValue(pendingSelf)
    return { room, release }
  }

  it('swaps the submit to spinner + "Joining…" (disabled) while the join runs, and double-submit never reaches the manager', async () => {
    const onJoined = vi.fn()
    const { room, release } = gatedJoinRoom()
    const factory = vi.fn(() => room)
    setJoinRoomFactory(factory as unknown as TrysteroJoinRoom)
    render(<JoinRoomPopover onJoined={onJoined} />)

    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'secreta' },
    })
    pickMode('Private')
    fireEvent.change(screen.getByLabelText('Room password'), {
      target: { value: 'clave-secreta' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    // The busy window: the factory already ran (the join is inside
    // joinRoomFocused) but the gated getSelf keeps it pending.
    await waitFor(() => expect(factory).toHaveBeenCalledTimes(1))
    const joining = screen.getByRole('button', { name: 'Joining…' })
    expect(joining).toBeDisabled()
    // The G4 spinner rides inside the button as decoration; the label —
    // the button's accessible name — carries the state for screen readers.
    expect(joining.querySelector('span[aria-hidden="true"]')).not.toBeNull()

    // Double-submit is impossible: the busy gate returns before any manager
    // call, so the re-fired submit leaves the factory count at one.
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))
    expect(factory).toHaveBeenCalledTimes(1)

    // Success clears the feedback: onJoined fires (the parent then closes
    // the popover — pinned by the sidebar suite) and the resting button is
    // back, enabled, under its 'Join' label.
    release()
    const expectedRoomId = await deriveRoomId('secreta', 'clave-secreta')
    await waitFor(() => expect(onJoined).toHaveBeenCalledWith(expectedRoomId))
    expect(useAppStore.getState().rooms[expectedRoomId]?.hasPassword).toBe(true)
    expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Joining…' })).not.toBeInTheDocument()
  })

  it('a failed join restores the resting enabled button under the error line', async () => {
    const onJoined = vi.fn()
    const factory = vi.fn((): FakeTrysteroRoom => {
      throw new Error('boom — the swarm refused the join')
    })
    setJoinRoomFactory(factory as unknown as TrysteroJoinRoom)
    render(<JoinRoomPopover onJoined={onJoined} />)

    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'secreta' },
    })
    pickMode('Private')
    fireEvent.change(screen.getByLabelText('Room password'), {
      target: { value: 'clave-secreta' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    // The manager's error message surfaces verbatim (joinFocused returns
    // error.message; the popover prints it as the alert) and the busy
    // state is fully gone — no spinner, no disabled button.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'boom — the swarm refused the join',
    )
    expect(onJoined).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Joining…' })).not.toBeInTheDocument()
  })
})

describe('🔒 indicators and not-found status (RF-05)', () => {
  it('ChatHeader shows the lock indicator next to the room name when hasPassword', () => {
    render(
      <ChatHeader
        room={room({ id: 'room-x', name: 'secreta', hasPassword: true })}
        onToggleSidebar={vi.fn()}
      />,
    )
    // Audit C1 — the lock is the shared LockIcon inside the role="img"
    // span; query by the accessible name, not the old emoji glyph.
    expect(screen.getByRole('img', { name: 'Encrypted room' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Encrypted room' }).querySelector('svg')).not.toBeNull()
    expect(screen.getByText(/#secreta/)).toBeInTheDocument()
  })

  it('ChatHeader keeps the plain name for public rooms', () => {
    render(<ChatHeader room={room({ id: 'room-x', name: 'lobby' })} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByRole('img', { name: 'Encrypted room' })).not.toBeInTheDocument()
  })

  it('a password room that exhausts the heuristic shows the single not-found message', () => {
    render(
      <ChatHeader
        room={room({ id: 'room-x', name: 'secreta', hasPassword: true, status: 'error' })}
        onToggleSidebar={vi.fn()}
      />,
    )
    expect(screen.getByText('Room #secreta not found with that password')).toBeInTheDocument()
  })

  it('a public room in error shows the short header label; the dot keeps the §10.3 sentence (audit E1)', () => {
    render(
      <ChatHeader
        room={room({ id: 'room-x', name: 'lobby', status: 'error' })}
        onToggleSidebar={vi.fn()}
      />,
    )
    // Audit E1 — the header no longer repeats the NetworkErrorBanner's
    // sentence: the visible line is the short `chat.statusErrorShort`
    // label, and the banner keeps owning the detail.
    expect(screen.getByText('Connection problem')).toBeInTheDocument()
    expect(
      screen.queryByText(
        "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
      ),
    ).not.toBeInTheDocument()
    // Nothing is lost: the status dot's accessible name and tooltip carry
    // the exact §10.3 sentence.
    const dot = screen.getByRole(
      'img',
      {
        name: "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
      },
    )
    expect(dot).toHaveAttribute(
      'title',
      "Can't reach the network that helps people find this room — check your connection, or configure alternative relays in Settings.",
    )
  })

  it('RoomList marks password rooms with the lock indicator in the sidebar', () => {
    render(
      <RoomList
        rooms={[room({ id: 'room-x', name: 'secreta', hasPassword: true })]}
        recentRooms={[]}
        showRecents={false}
        showSuggestions
        activeRoomId={null}
        onOpenRoom={vi.fn()}
        onLeaveRoom={vi.fn()}
        onJoinByName={vi.fn()}
        onToggleSuggestions={vi.fn()}
      />,
    )
    // Audit C1 — the icon is aria-hidden; assert by the span's role/name.
    expect(screen.getByRole('img', { name: 'Encrypted room' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Encrypted room' }).querySelector('svg')).not.toBeNull()
  })
})

describe('encrypted placeholder rendering (RF-05)', () => {
  it('renders the placeholder message in the feed', () => {
    const placeholder: Message = {
      id: 'm1',
      roomId: 'room-x',
      authorId: 'peer-a',
      authorNick: 'zorro-bravo',
      text: ENCRYPTED_MESSAGE_PLACEHOLDER,
      ts: Date.now(),
      encrypted: true,
      status: 'delivered',
      kind: 'user',
    }
    render(
      <MessageFeed
        messages={[placeholder]}
        peers={[]}
        fifoTrimmed={false}
        expiredCount={0}
        recoveredCount={0}
        ariaLabel="Room messages"
      />,
    )
    expect(screen.getByText(ENCRYPTED_MESSAGE_PLACEHOLDER)).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Issue #294 (task 5) — the wrong-passphrase hint: the predicate (pure, in
// lib/rooms) and its render in the shell. The design: a wrong passphrase is
// NEVER an error state — the join succeeded (the swarm is public by
// design), peers are visible, sealed rows render as placeholders, and when
// the feed is placeholder-DOMINATED while peers are present a calm
// dismissible `role="status"` strip says so. It never blocks the composer.
// ---------------------------------------------------------------------------

function placeholderRow(id: string): Message {
  return {
    id,
    roomId: 'room-x',
    authorId: 'peer-a',
    authorNick: 'zorro-bravo',
    text: ENCRYPTED_MESSAGE_PLACEHOLDER,
    ts: Date.now(),
    encrypted: true,
    status: 'delivered',
    kind: 'user',
  }
}

function readableRow(id: string): Message {
  return {
    id,
    roomId: 'room-x',
    authorId: 'peer-b',
    authorNick: 'lince-claro',
    text: 'se lee',
    ts: Date.now(),
    encrypted: false,
    status: 'delivered',
    kind: 'user',
  }
}

function systemRow(id: string): Message {
  return { ...readableRow(id), id, authorId: 'system', text: 'zorro-bravo joined', kind: 'system' }
}

const ONE_PEER: Peer[] = [
  { id: 'peer-a', nickname: 'zorro-bravo', fingerprint: null, latencyMs: null, degraded: false },
]

describe('wrong-passphrase hint predicate (issue #294)', () => {
  it('fires when the sealed feed is placeholder-dominated with peers present', () => {
    const room = {
      sealed: true,
      peers: ONE_PEER,
      messages: [placeholderRow('p1'), placeholderRow('p2'), readableRow('r1')],
    }
    expect(sealedWrongPassphraseHintVisible(room)).toBe(true)
    // A single unopenable row with nothing readable yet is already the
    // wrong-passphrase signature (fresh join, the first received message
    // fails to open).
    expect(
      sealedWrongPassphraseHintVisible({
        sealed: true,
        peers: ONE_PEER,
        messages: [placeholderRow('p1')],
      }),
    ).toBe(true)
  })

  it('stays quiet while readable rows hold their own (honest room, one-off failure)', () => {
    const room = {
      sealed: true,
      peers: ONE_PEER,
      messages: [placeholderRow('p1'), readableRow('r1'), readableRow('r2')],
    }
    expect(sealedWrongPassphraseHintVisible(room)).toBe(false)
    // The equal split is not domination either.
    expect(
      sealedWrongPassphraseHintVisible({
        sealed: true,
        peers: ONE_PEER,
        messages: [placeholderRow('p1'), readableRow('r1')],
      }),
    ).toBe(false)
  })

  it('never fires without peers, without placeholders, or outside sealed rooms', () => {
    // Peers dropped to zero: quiet.
    expect(
      sealedWrongPassphraseHintVisible({
        sealed: true,
        peers: [],
        messages: [placeholderRow('p1'), placeholderRow('p2')],
      }),
    ).toBe(false)
    // No placeholders at all (correct passphrase, honest room): quiet.
    expect(
      sealedWrongPassphraseHintVisible({
        sealed: true,
        peers: ONE_PEER,
        messages: [readableRow('r1')],
      }),
    ).toBe(false)
    // Not a sealed room (public or password): quiet, whatever the feed.
    expect(
      sealedWrongPassphraseHintVisible({
        sealed: undefined,
        peers: ONE_PEER,
        messages: [placeholderRow('p1'), placeholderRow('p2')],
      }),
    ).toBe(false)
  })

  it('system lines never count on either side of the domination', () => {
    expect(
      sealedWrongPassphraseHintVisible({
        sealed: true,
        peers: ONE_PEER,
        messages: [placeholderRow('p1'), systemRow('s1'), systemRow('s2')],
      }),
    ).toBe(true)
    expect(
      sealedWrongPassphraseHintVisible({
        sealed: true,
        peers: ONE_PEER,
        messages: [readableRow('r1'), systemRow('s1')],
      }),
    ).toBe(false)
  })
})

describe('wrong-passphrase hint render (issue #294)', () => {
  beforeEach(() => {
    // The render test mounts the whole shell: no lobby auto-join — the
    // sealed room must be the only room and the only fake swarm.
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
  })

  it('shows the dismissible hint above an intact composer, and dismissing removes only the hint', async () => {
    const connection = await joinRoom('sellada', { mode: 'sealed', passphrase: 'wrong' })
    const swarm = fake.rooms[0] as FakeTrysteroRoom
    useAppStore.getState().setActiveView({ kind: 'room', id: connection.roomId })
    render(<ChatLayout />)

    // Peers arrive (visibility is part of the predicate).
    swarm.peerJoin('peer-a')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[connection.roomId]?.peers.length).toBe(1)
    })
    // No hint yet: no placeholders.
    expect(screen.queryByText(t('chat.sealedWrongPassphraseHint'))).not.toBeInTheDocument()

    // The wrong-passphrase traffic: sealed rows fail to open and append as
    // placeholders (the manager's failed-seal path appends `encrypted`
    // rows; the test feeds the store directly, the predicate reads it).
    useAppStore.getState().appendMessage(connection.roomId, placeholderRow('p1'))
    useAppStore.getState().appendMessage(connection.roomId, placeholderRow('p2'))

    // The calm hint renders (a status strip, not an alert) and the
    // composer is untouched.
    const hint = await screen.findByText(t('chat.sealedWrongPassphraseHint'))
    expect(hint).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const composer = screen.getByRole('textbox', { name: 'Write a message' })
    expect(composer).toBeEnabled()

    // Dismiss works: the hint goes, the composer stays.
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the notice' }))
    expect(screen.queryByText(t('chat.sealedWrongPassphraseHint'))).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Write a message' })).toBeEnabled()
  })

  it('never renders for a public room even with a placeholder-dominated feed and peers', async () => {
    const connection = await joinRoom('comun')
    const swarm = fake.rooms[0] as FakeTrysteroRoom
    useAppStore.getState().setActiveView({ kind: 'room', id: connection.roomId })
    render(<ChatLayout />)

    swarm.peerJoin('peer-a')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[connection.roomId]?.peers.length).toBe(1)
    })
    useAppStore.getState().appendMessage(connection.roomId, placeholderRow('p1'))
    useAppStore.getState().appendMessage(connection.roomId, placeholderRow('p2'))

    expect(screen.queryByText(t('chat.sealedWrongPassphraseHint'))).not.toBeInTheDocument()
  })
})
