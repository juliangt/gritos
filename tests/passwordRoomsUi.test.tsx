// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SelfInfo } from '@trystero-p2p/nostr'
import { JoinRoomPopover } from '../src/components/sidebar/JoinRoomPopover'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { MessageFeed } from '../src/components/chat/MessageFeed'
import { RoomList } from '../src/components/sidebar/RoomList'
import { useAppStore, type Message, type Room } from '../src/stores/useAppStore'
import { deriveRoomId } from '../src/lib/crypto/hashes'
import {
  ENCRYPTED_MESSAGE_PLACEHOLDER,
  EMPTY_ROOM_PASSWORD_TEXT,
  ENCRYPTED_ROOM_HINT,
} from '../src/lib/rooms'
import {
  resetManagerForTests,
  setJoinRoomFactory,
  type TrysteroJoinRoom,
} from '../src/lib/p2p/roomManager'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { FakeTrysteroRoom, installFakeTrystero } from './fakeTrystero'

/**
 * M4 UI (RF-05): the join popover's 'Encrypted room' toggle and password
 * field, the not-found status text in the room header, the 🔒 indicators
 * and the encrypted-placeholder feed rendering.
 */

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

describe('JoinRoomPopover — encrypted room toggle (RF-05)', () => {
  it('hides the password field until the toggle is on, then shows it with the exact hint', () => {
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    expect(screen.queryByLabelText('Room password')).not.toBeInTheDocument()
    expect(screen.queryByText(ENCRYPTED_ROOM_HINT)).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Encrypted room'))
    expect(screen.getByLabelText('Room password')).toBeEnabled()
    expect(screen.getByText(ENCRYPTED_ROOM_HINT)).toHaveTextContent(
      'Whoever lacks the password will not find this room.',
    )

    fireEvent.click(screen.getByLabelText('Encrypted room'))
    expect(screen.queryByLabelText('Room password')).not.toBeInTheDocument()
  })

  it('requires a non-empty password when the toggle is on (inline error)', () => {
    render(<JoinRoomPopover onJoined={vi.fn()} />)

    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'secreta' },
    })
    fireEvent.click(screen.getByLabelText('Encrypted room'))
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
    fireEvent.click(screen.getByLabelText('Encrypted room'))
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
  })

  it('joins without a password when the toggle stays off (public room)', async () => {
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
    fireEvent.click(screen.getByLabelText('Encrypted room'))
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

  it('a shown password still joins exactly like a hidden one', async () => {
    const onJoined = vi.fn()
    render(<JoinRoomPopover onJoined={onJoined} />)

    fireEvent.change(screen.getByLabelText('Room name'), { target: { value: 'secreta' } })
    fireEvent.click(screen.getByLabelText('Encrypted room'))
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
    fireEvent.click(screen.getByLabelText('Encrypted room'))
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
    fireEvent.click(screen.getByLabelText('Encrypted room'))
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
