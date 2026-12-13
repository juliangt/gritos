// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { ChatInput } from '../src/components/chat/ChatInput'
import {
  DM_DISCONNECTED_TEXT,
  DM_LEGACY_PEER_TEXT,
  UNKNOWN_COMMAND_HINT,
  TYPING_SIGNAL_THROTTLE_MS,
} from '../src/lib/feed'
import { en } from '../src/i18n/en'
import { SLASH_COMMANDS } from '../src/lib/slashCommands'
import {
  FILE_CANCEL_BUTTON,
  FILE_DIALOG_LABEL,
  FILE_PICK_LABEL,
  FILE_SEND_BUTTON,
  MENTION_POPUP_LABEL,
  NO_EXPIRY_LABEL,
  SLASH_POPUP_LABEL,
  TTL_1H_LABEL,
  TTL_30S_LABEL,
  TTL_5M_LABEL,
  TTL_SELECT_LABEL,
} from '../src/components/settings/messages'
import { useUiStore } from '../src/stores/useUiStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import type { Peer, Room } from '../src/stores/useAppStore'

const {
  sendChat,
  sendTyping,
  sendDm,
  sendDmTyping,
  sendManualDm,
  sendManualDmTyping,
  sendGlobalDm,
  sendGlobalDmTyping,
} = vi.hoisted(() => ({
  sendChat: vi.fn(),
  sendTyping: vi.fn(),
  sendDm: vi.fn(async () => true),
  sendDmTyping: vi.fn(),
  sendManualDm: vi.fn(async () => true),
  sendManualDmTyping: vi.fn(),
  sendGlobalDm: vi.fn(async () => true),
  sendGlobalDmTyping: vi.fn(),
}))

vi.mock('../src/hooks/useRoomManager', () => ({
  // Stable references: the component's cleanup effects depend on them.
  useRoomManager: () => ({
    sendChat,
    sendTyping,
    sendDm,
    sendDmTyping,
    sendManualDm,
    sendManualDmTyping,
    sendGlobalDm,
    sendGlobalDmTyping,
  }),
}))

// ---------------------------------------------------------------------------
// Issue #391 (task 3) — the file-transfer bridge is mocked file-wide: the
// composer always calls useFileTransfers(), but only the pre-send dialog's
// Send ever reaches a seam, so the stub is inert for every other describe
// and gives the preset-dialog pins a readable engine boundary (the ok
// outcome resolves the SendFileOutcome contract the dialog closes on).
// ---------------------------------------------------------------------------

const { sendRoomFileStub, sendDmFileStub } = vi.hoisted(() => ({
  sendRoomFileStub: vi.fn(
    async (_roomId: string, _peerId: string, _file: File) => ({
      ok: true as const,
      id: 'stub-transfer',
      key: 'peer:stub-transfer',
      settled: Promise.resolve('done' as const),
    }),
  ),
  sendDmFileStub: vi.fn(
    async (_peerId: string, _file: File) => ({
      ok: true as const,
      id: 'stub-transfer',
      key: 'peer:stub-transfer',
      settled: Promise.resolve('done' as const),
    }),
  ),
}))

vi.mock('../src/hooks/useFileTransfers', () => ({
  useFileTransfers: () => ({
    transfers: {},
    visibleInRoom: () => [],
    visibleWithPeer: () => [],
    sendRoomFile: sendRoomFileStub,
    sendDmFile: sendDmFileStub,
    accept: () => {},
    decline: () => {},
    cancel: () => {},
    dismiss: () => {},
  }),
}))

// ---------------------------------------------------------------------------
// Issue #391 (task 2) — the voiceRecorder module surface is mocked for
// controllable stubs: the support probe AND startVoiceRecording. The real
// `voiceNoteFilename` logic is kept via importOriginal and asserted through
// the constructed File's name. The DEFAULT stub reports UNSUPPORTED, so
// every pre-#391 describe in this file renders byte-identical composer
// chrome (no mic button, no probe-driven behavior); the voice describe
// below opts in per test.
// ---------------------------------------------------------------------------

const { voiceRecordingSupportStub, startVoiceRecordingStub } = vi.hoisted(() => ({
  voiceRecordingSupportStub: vi.fn(),
  startVoiceRecordingStub: vi.fn(),
}))

vi.mock('../src/lib/voiceRecorder', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/voiceRecorder')>()
  return {
    ...actual,
    voiceRecordingSupport: voiceRecordingSupportStub,
    startVoiceRecording: startVoiceRecordingStub,
  }
})

voiceRecordingSupportStub.mockReturnValue({ supported: false, mime: null, extension: 'webm' })

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-1',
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

beforeEach(() => {
  vi.useFakeTimers()
  sendChat.mockClear()
  sendTyping.mockClear()
  sendDm.mockClear()
  sendDmTyping.mockClear()
  sendManualDm.mockClear()
  sendManualDmTyping.mockClear()
  sendGlobalDm.mockClear()
  sendGlobalDmTyping.mockClear()
  sendRoomFileStub.mockClear()
  sendDmFileStub.mockClear()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const textarea = () => screen.getByLabelText('Write a message') as HTMLTextAreaElement

/**
 * Issue #298 task 4 — the `formatIncompatible` composer hint (en snapshot;
 * no feed shim exists — the only consumer resolves the key live via `t`).
 */
const DM_INCOMPATIBLE_PEER_TEXT = en['dm.incompatiblePeer']

/**
 * Issue #405 (task 3) — the cold gate-announcing target's hint (en snapshot,
 * same seam as the compat lines above).
 */
const DM_GATED_PEER_TEXT = en['dm.gatedPeer']

describe('ChatInput (RF-03)', () => {
  it('sends on Enter and clears the field', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'hola mundo' } })
    fireEvent.keyDown(textarea(), { key: 'Enter', shiftKey: false })
    expect(sendChat).toHaveBeenCalledWith('room-1', 'hola mundo')
    expect(textarea().value).toBe('')
  })

  it('inserts a newline on Shift+Enter without sending', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'line 1' } })
    fireEvent.keyDown(textarea(), { key: 'Enter', shiftKey: true })
    expect(sendChat).not.toHaveBeenCalled()

    fireEvent.change(textarea(), { target: { value: 'line 1\nline 2' } })
    expect(textarea().value).toBe('line 1\nline 2')
    expect(sendChat).not.toHaveBeenCalled()
  })

  it('also sends via the Send button', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'via button' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(sendChat).toHaveBeenCalledWith('room-1', 'via button')
  })

  it('blocks sending above 4000 chars and shows the counter', () => {
    render(<ChatInput room={makeRoom()} />)
    const long = 'a'.repeat(4001)
    fireEvent.change(textarea(), { target: { value: long } })
    expect(screen.getByText('4001/4000')).toBeInTheDocument()
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(sendChat).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it('shows the counter from 3800 chars onward only', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'a'.repeat(3799) } })
    expect(screen.queryByText('3799/4000')).not.toBeInTheDocument()
    fireEvent.change(textarea(), { target: { value: 'a'.repeat(3800) } })
    expect(screen.getByText('3800/4000')).toBeInTheDocument()
  })

  it('ignores empty/whitespace-only sends', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '   ' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendChat).not.toHaveBeenCalled()
  })

  it('throttles typing signals to 1/s and stops after idle', async () => {
    render(<ChatInput room={makeRoom()} />)

    fireEvent.change(textarea(), { target: { value: 'a' } })
    expect(sendTyping).toHaveBeenCalledWith('room-1', true)
    expect(sendTyping).toHaveBeenCalledTimes(1)

    // Rapid keystrokes inside the window: no extra signal.
    fireEvent.change(textarea(), { target: { value: 'ab' } })
    fireEvent.change(textarea(), { target: { value: 'abc' } })
    expect(sendTyping).toHaveBeenCalledTimes(1)

    // After the 1 s window the next keystroke signals again.
    vi.advanceTimersByTime(TYPING_SIGNAL_THROTTLE_MS)
    fireEvent.change(textarea(), { target: { value: 'abcd' } })
    expect(sendTyping).toHaveBeenCalledTimes(2)
    expect(sendTyping).toHaveBeenLastCalledWith('room-1', true)

    // 2 s idle → stop signal, exactly once.
    sendTyping.mockClear()
    await vi.advanceTimersByTimeAsync(2000)
    expect(sendTyping).toHaveBeenCalledTimes(1)
    expect(sendTyping).toHaveBeenCalledWith('room-1', false)
  })

  it('stops the typing signal on send and on blur', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'hola' } })
    expect(sendTyping).toHaveBeenCalledWith('room-1', true)

    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendTyping).toHaveBeenCalledWith('room-1', false)

    // Compose again, then blur: another stop, no duplicates.
    fireEvent.change(textarea(), { target: { value: 'otra' } })
    fireEvent.blur(textarea())
    const stops = sendTyping.mock.calls.filter((call) => call[1] === false)
    expect(stops).toHaveLength(2)
  })

  it('renders no queue note in the composer across room statuses (audit D12, §10.3)', () => {
    // Audit D12 — the old 'Queued until connected…' note is gone: one static
    // line read as a permanent error in a healthy empty room and could not
    // cover the connecting-with-peers handshake or a real network error. The
    // header status line, the feed's empty state and the per-row queued
    // markers own the state; sends still queue locally (next test pins that).
    const { rerender } = render(<ChatInput room={makeRoom({ status: 'searching' })} />)
    expect(screen.queryByText('Queued until connected…')).not.toBeInTheDocument()

    rerender(<ChatInput room={makeRoom({ status: 'error' })} />)
    expect(screen.queryByText('Queued until connected…')).not.toBeInTheDocument()

    rerender(<ChatInput room={makeRoom({ status: 'connected' })} />)
    expect(screen.queryByText('Queued until connected…')).not.toBeInTheDocument()
  })

  it('sends while disconnected too (the manager queues it)', () => {
    render(<ChatInput room={makeRoom({ status: 'searching' })} />)
    fireEvent.change(textarea(), { target: { value: 'en cola' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendChat).toHaveBeenCalledWith('room-1', 'en cola')
  })
})

// ---------------------------------------------------------------------------
// DM composer states (RF-04 + issues #93/#298, spec §12.1): the same
// mechanism that hard-blocks a disconnected peer blocks BOTH incompatible
// compat states — `legacy` (a v1 build without a session-ephemeral
// `ephkeys` announce) and `formatIncompatible` (an app whose announced DM
// format differs from ours) — each with its OWN hint line, never both.
// ---------------------------------------------------------------------------

describe('ChatInput DM composer (RF-04, issues #93/#298)', () => {
  it('sends a DM through the manager bridge when the peer is available', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    fireEvent.change(textarea(), { target: { value: 'hola dm' } })
    expect(sendDmTyping).toHaveBeenCalledWith('peer-9', true)
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'hola dm')
    expect(textarea()).toBeEnabled()
    // `compatible` + connected: NEITHER compat hint renders (and no
    // disconnected status either).
    expect(screen.queryByText(DM_DISCONNECTED_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByText(DM_LEGACY_PEER_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByText(DM_INCOMPATIBLE_PEER_TEXT)).not.toBeInTheDocument()
  })

  it('blocks the composer with the legacy-peer hint (issue #93)', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true, compat: 'legacy' }} />)

    expect(textarea()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(screen.getByText(DM_LEGACY_PEER_TEXT)).toBeInTheDocument()
    // Exactly one hint: the incompatible line must not appear too.
    expect(screen.queryByText(DM_INCOMPATIBLE_PEER_TEXT)).not.toBeInTheDocument()
    // The peer IS connected: the disconnected text must not appear too.
    expect(screen.queryByText(DM_DISCONNECTED_TEXT)).not.toBeInTheDocument()

    // Even a submit attempt (Enter) never reaches the manager.
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).not.toHaveBeenCalled()
  })

  it('blocks the composer with the outdated-app hint (issue #298, formatIncompatible)', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true, compat: 'formatIncompatible' }} />)

    expect(textarea()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    // The actionable, honest outdated-build guidance — their app cannot
    // open our DMs, reload or update is the way out — NOT the legacy
    // wording, and never a crypto error.
    expect(screen.getByText(DM_INCOMPATIBLE_PEER_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(DM_LEGACY_PEER_TEXT)).not.toBeInTheDocument()
    // The peer IS connected: the disconnected text must not appear too.
    expect(screen.queryByText(DM_DISCONNECTED_TEXT)).not.toBeInTheDocument()

    // Even a submit attempt (Enter) never reaches the manager.
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Issue #405 (task 3) — the composer's cold-target block. The verdict rides
// in PRECOMPUTED from ChatLayout (`dmGateBlocked`: the target announced the
// contacts-only `dmGate` caps bit AND no session-contact evidence exists);
// here the composer mold is pinned: the block rides the exact
// disabled/notice machinery of the compat block, the notice names the real
// contact paths, an open contact channel (or a non-announcing peer) renders
// nothing, and a formatIncompatible verdict keeps precedence.
// ---------------------------------------------------------------------------

describe('ChatInput DM composer cold-gate block (issue #405, task 3)', () => {
  it('blocks the composer with the gated-peer hint for a gate-announcing non-contact target', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true, dmGateBlocked: true }} />)

    // The exact compat-block mold: textarea, Send and the TTL trigger all
    // read the same `blocked` flag.
    expect(textarea()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(ttlToggle()).toBeDisabled()
    // The honest notice names the ACTUAL contact paths (their knock consent,
    // a verification, a room conversation they reply in) — one line only.
    expect(screen.getByText(DM_GATED_PEER_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(DM_LEGACY_PEER_TEXT)).not.toBeInTheDocument()
    expect(screen.queryByText(DM_INCOMPATIBLE_PEER_TEXT)).not.toBeInTheDocument()
    // The peer IS connected and announced compatibly: no disconnected or
    // legacy chrome anywhere.
    expect(screen.queryByText(DM_DISCONNECTED_TEXT)).not.toBeInTheDocument()

    // The blocked send never fires — the very drop the block spares both
    // sides of.
    fireEvent.change(textarea(), { target: { value: 'hola desconocido' } })
    expect(textarea().value).toBe('hola desconocido')
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(sendDm).not.toHaveBeenCalled()
  })

  it('renders no gate notice and lets the send flow once the contact channel exists (dmGateBlocked false)', () => {
    // ChatLayout's verdict after `isDmGateSessionContact` finds the evidence:
    // the same gate-announcing peer, but a contact channel is in place.
    render(<ChatInput dm={{ peerId: 'peer-9', available: true, dmGateBlocked: false }} />)

    expect(textarea()).toBeEnabled()
    expect(screen.queryByText(DM_GATED_PEER_TEXT)).not.toBeInTheDocument()
    fireEvent.change(textarea(), { target: { value: 'hola de nuevo' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'hola de nuevo')
  })

  it('is byte-identical today for a peer that announces no bit (no dmGateBlocked prop)', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)

    expect(textarea()).toBeEnabled()
    expect(screen.queryByText(DM_GATED_PEER_TEXT)).not.toBeInTheDocument()
    fireEvent.change(textarea(), { target: { value: 'hola normal' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'hola normal')
  })

  it('a formatIncompatible verdict keeps precedence over the gate line (one hint, never both)', () => {
    // A gate announce implies a caps announce, so the realistic overlap is
    // with a FOREIGN dmPv: the outdated-app fix is the precondition anyway,
    // so its line renders and the gate line stays off.
    render(
      <ChatInput
        dm={{ peerId: 'peer-9', available: true, compat: 'formatIncompatible', dmGateBlocked: true }}
      />,
    )

    expect(textarea()).toBeDisabled()
    expect(screen.getByText(DM_INCOMPATIBLE_PEER_TEXT)).toBeInTheDocument()
    expect(screen.queryByText(DM_GATED_PEER_TEXT)).not.toBeInTheDocument()
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// Issue #96 — per-message TTL picker: a memory-only native combobox offered
// in both room and DM modes. 'No expiry' (the default) omits the ttl
// argument entirely; the picks map to whole seconds (30/300/3600) on the
// sendChat/sendDm seam. The selection survives consecutive sends until
// changed and resets on remount (never persisted). Issue #349 (task 2) —
// the picker collapsed behind a timer icon: the SAME native select is
// revealed only while the picker is open, so every pick opens first and
// the collapsed interaction contract is pinned in the task-2 describe
// below.
// ---------------------------------------------------------------------------

const TTL_TOGGLE_LABEL = en['chat.ttlToggle']
const ttlToggle = () => screen.getByRole('button', { name: TTL_TOGGLE_LABEL }) as HTMLButtonElement
const ttlSelect = () =>
  screen.getByRole('combobox', { name: TTL_SELECT_LABEL }) as HTMLSelectElement

/** Issue #349 (task 2) — reveals the select through the trigger; the
 * focus-on-open effect runs, so the select comes back focused. */
function openTtlPicker(): HTMLSelectElement {
  fireEvent.click(ttlToggle())
  return ttlSelect()
}

/** Issue #349 (task 2) — a pick: open, then change. The change collapses
 * the picker (close-on-selection-change), leaving the armed state behind. */
function pickTtl(value: string): void {
  fireEvent.click(ttlToggle())
  fireEvent.change(ttlSelect(), { target: { value } })
}

describe('ChatInput TTL picker (issue #96)', () => {
  it('rests collapsed behind the timer icon: no select mounted, aria-expanded false', () => {
    render(<ChatInput room={makeRoom()} />)

    expect(ttlToggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()
  })

  it('reveals the select with its accessible name, the No expiry default and the options, and moves the focus into it', () => {
    render(<ChatInput room={makeRoom()} />)

    const select = openTtlPicker()
    expect(ttlToggle()).toHaveAttribute('aria-expanded', 'true')
    expect(select).toHaveFocus()
    expect(select).toHaveValue('')
    expect(within(select).getByRole('option', { name: NO_EXPIRY_LABEL })).toHaveValue('')
    expect(within(select).getByRole('option', { name: TTL_30S_LABEL })).toHaveValue('30')
    expect(within(select).getByRole('option', { name: TTL_5M_LABEL })).toHaveValue('300')
    expect(within(select).getByRole('option', { name: TTL_1H_LABEL })).toHaveValue('3600')
  })

  it('reveals the select in DM mode too', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    expect(openTtlPicker()).toHaveValue('')
  })

  it.each([
    [TTL_30S_LABEL, '30', 30],
    [TTL_5M_LABEL, '300', 300],
    [TTL_1H_LABEL, '3600', 3600],
  ])('picking %s sends ttl %i through sendChat', (_label, raw, ttl) => {
    render(<ChatInput room={makeRoom()} />)
    pickTtl(raw)
    fireEvent.change(textarea(), { target: { value: 'send me' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendChat).toHaveBeenCalledWith('room-1', 'send me', ttl)
  })

  it('sends a DM with the picked ttl through sendDm', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    pickTtl('30')
    fireEvent.change(textarea(), { target: { value: 'hola dm' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'hola dm', 30)
  })

  it('No expiry keeps the two-argument call (no ttl reaches the envelope)', () => {
    const room = render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'sin ttl' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendChat).toHaveBeenCalledTimes(1)
    expect(sendChat.mock.calls[0]).toHaveLength(2)
    room.unmount()

    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    fireEvent.change(textarea(), { target: { value: 'dm sin ttl' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledTimes(1)
    expect(sendDm.mock.calls[0]).toHaveLength(2)
  })

  it('keeps the selection across consecutive sends until changed', () => {
    render(<ChatInput room={makeRoom()} />)
    pickTtl('300')
    fireEvent.change(textarea(), { target: { value: 'uno' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    fireEvent.change(textarea(), { target: { value: 'dos' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendChat).toHaveBeenNthCalledWith(1, 'room-1', 'uno', 300)
    expect(sendChat).toHaveBeenNthCalledWith(2, 'room-1', 'dos', 300)
  })

  it('resets to No expiry on remount (memory-only state)', () => {
    const first = render(<ChatInput room={makeRoom()} />)
    pickTtl('30')
    fireEvent.change(textarea(), { target: { value: 'first session' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendChat).toHaveBeenCalledWith('room-1', 'first session', 30)
    first.unmount()

    sendChat.mockClear() // Judge only the second mount's calls.
    render(<ChatInput room={makeRoom()} />)
    // Collapsed again on the fresh mount, and the revealed select starts
    // from No expiry.
    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()
    expect(openTtlPicker()).toHaveValue('')
    fireEvent.change(textarea(), { target: { value: 'second session' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendChat.mock.calls[0]).toHaveLength(2)
  })

  it('is enabled and operable in both modes, hard-blocked with a blocked DM', () => {
    // Native select: jsdom cannot drive the option popup, so change events
    // stand in for the arrow-key selection a keyboard user makes; the armed
    // chip is the visible trace once the pick collapses the picker.
    const roomView = render(<ChatInput room={makeRoom()} />)
    expect(ttlToggle()).toBeEnabled()
    pickTtl('3600')
    expect(screen.getByText(`Expiry: ${TTL_1H_LABEL}`)).toBeInTheDocument()
    roomView.unmount()

    render(<ChatInput dm={{ peerId: 'peer-9', available: true, compat: 'legacy' }} />)
    expect(ttlToggle()).toBeDisabled()
    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Audit D7 (P1) — the armed expiry pick used to be visible only as the
// small native select's changed option, while silently persisting across
// sends. While an expiry is armed a visible accent chip rides beside the
// timer icon (issue #349, task 2 — the icon replaced the always-mounted
// select as the chip's neighbor): the picked option's localized label + an
// ✕ that resets the pick to the default. The select itself, its options and
// the TTL semantics on the send path are untouched: presentation only.
// ---------------------------------------------------------------------------

describe('ChatInput armed-expiry chip (audit D7)', () => {
  const CHIP_DISMISS = 'Clear the message expiry'

  it('the default state renders no chip', () => {
    render(<ChatInput room={makeRoom()} />)

    expect(screen.queryByText(`Expiry: ${TTL_5M_LABEL}`)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: CHIP_DISMISS })).not.toBeInTheDocument()
  })

  it('arming an expiry shows the chip beside the collapsed trigger with the picked option label', () => {
    render(<ChatInput room={makeRoom()} />)
    pickTtl('300')

    // The chip's visible label reuses the select option's exact copy.
    const label = screen.getByText(`Expiry: ${TTL_5M_LABEL}`)
    // Beside the timer icon: immediate sibling in the composer bar's single
    // row (A5/D1 — no extra line, the bar keeps its one-row layout). The
    // pick collapsed the picker, so the neighbor is the trigger button, not
    // the select.
    expect(label.parentElement!.previousElementSibling).toBe(ttlToggle())
    expect(ttlToggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()
    // The ✕ inside the chip is reachable by its accessible name.
    expect(screen.getByRole('button', { name: CHIP_DISMISS })).toBeInTheDocument()
  })

  it('the chip ✕ resets the pick to No expiry, back to the plain icon, and the next send omits the ttl', () => {
    render(<ChatInput room={makeRoom()} />)
    pickTtl('300')
    fireEvent.click(screen.getByRole('button', { name: CHIP_DISMISS }))

    expect(screen.queryByText(`Expiry: ${TTL_5M_LABEL}`)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: CHIP_DISMISS })).not.toBeInTheDocument()
    // Back to the plain icon: no chip, no select mounted (issue #349, task 2).
    expect(ttlToggle()).toBeInTheDocument()
    expect(ttlToggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()

    // And the cleared pick is the one the send path sees (two-arg call).
    fireEvent.change(textarea(), { target: { value: 'sin ttl otra vez' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendChat.mock.calls[0]).toHaveLength(2)
  })

  it('a DM-mode arm shows the chip too (both composer modes)', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    pickTtl('30')

    expect(screen.getByText(`Expiry: ${TTL_30S_LABEL}`)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: CHIP_DISMISS })).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Issue #349 (task 2) — the collapsible TTL picker: the always-mounted
// timer icon trigger reveals the SAME native select (kept, not
// reimplemented, so #96's keyboard model survives) and moves the focus into
// it on open; a pick collapses back to the icon; Esc closes with the focus
// returned to the trigger and a pointer-down outside closes without
// stealing it; while armed, the D7 chip is the visible state and a re-open
// lands on the armed value.
// ---------------------------------------------------------------------------

describe('ChatInput collapsible TTL picker (issue #349, task 2)', () => {
  it('the trigger is a ghost icon button with a localized tooltip and the ACTION_AREA floor', () => {
    render(<ChatInput room={makeRoom()} />)

    const trigger = ttlToggle()
    expect(trigger).toHaveAttribute('title', TTL_TOGGLE_LABEL)
    expect(trigger).toHaveTextContent('')
    expect(trigger.querySelector('svg')).not.toBeNull()
    expect(trigger).toHaveClass('min-h-10', 'inline-flex', 'items-center') // ACTION_AREA (audit A5)
    expect(trigger).toHaveClass('hover:bg-bg') // the ghost variant (audit C4)
  })

  it('activating the trigger opens the select and moves the focus into it', () => {
    render(<ChatInput room={makeRoom()} />)

    const select = openTtlPicker()
    expect(ttlToggle()).toHaveAttribute('aria-expanded', 'true')
    expect(select).toHaveFocus()
    expect(select).toHaveValue('')
  })

  it('picking a value arms the chip, collapses back to the icon and keeps the focus on the trigger', () => {
    render(<ChatInput room={makeRoom()} />)

    openTtlPicker()
    fireEvent.change(ttlSelect(), { target: { value: '300' } })

    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()
    expect(screen.getByText(`Expiry: ${TTL_5M_LABEL}`)).toBeInTheDocument()
    expect(ttlToggle()).toHaveAttribute('aria-expanded', 'false')
    expect(ttlToggle()).toHaveFocus()
  })

  it('picking No expiry collapses too, without arming the chip', () => {
    render(<ChatInput room={makeRoom()} />)

    openTtlPicker()
    fireEvent.change(ttlSelect(), { target: { value: '' } })

    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByText(`Expiry: ${TTL_5M_LABEL}`)).not.toBeInTheDocument()
  })

  it('a second trigger press closes the picker, and a pointer-down on the trigger never outside-closes first', () => {
    render(<ChatInput room={makeRoom()} />)

    const trigger = ttlToggle()
    fireEvent.click(trigger)
    expect(ttlSelect()).toBeInTheDocument()
    // The trigger counts as inside: pressing it while open is the toggle
    // path, not an outside dismissal.
    fireEvent.mouseDown(trigger)
    expect(ttlSelect()).toBeInTheDocument()

    fireEvent.click(trigger)
    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('Esc collapses the picker and returns the focus to the trigger', () => {
    render(<ChatInput room={makeRoom()} />)

    const trigger = ttlToggle()
    fireEvent.click(trigger)
    expect(ttlSelect()).toHaveFocus()
    fireEvent.keyDown(ttlSelect(), { key: 'Escape' })

    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('a pointer-down outside the picker closes it without stealing the focus', () => {
    render(<ChatInput room={makeRoom()} />)

    const trigger = ttlToggle()
    fireEvent.click(trigger)
    trigger.focus()
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Send' }))

    expect(screen.queryByRole('combobox', { name: TTL_SELECT_LABEL })).not.toBeInTheDocument()
    expect(trigger).toHaveFocus() // the shared-hook contract: close, never yank
  })

  it('re-opening while armed focuses the select on the armed value', () => {
    render(<ChatInput room={makeRoom()} />)

    pickTtl('300')
    const select = openTtlPicker()

    expect(select).toHaveFocus()
    expect(select).toHaveValue('300')
  })

  it('the keyboard round trip: the trigger sits after the textarea in Tab order and activation opens onto the focused select', () => {
    render(<ChatInput room={makeRoom()} />)

    // jsdom neither traverses focus on Tab nor synthesizes a button's Enter
    // activation, so the Tab leg is pinned through DOM order (the #310
    // textarea → toolbar → Send order) and the Enter leg rides the click
    // event a browser dispatches for the keypress.
    const trigger = ttlToggle()
    expect(
      textarea().compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    trigger.focus()
    fireEvent.click(trigger)

    expect(ttlToggle()).toHaveAttribute('aria-expanded', 'true')
    expect(ttlSelect()).toHaveFocus()
  })
})

// ---------------------------------------------------------------------------
// Issue #99 Phase 3 — slash commands in the composer. The popup is a plain
// listbox driven by the textarea (ARIA combobox pattern): the options are
// never focusable, so the focus stays on the input through every
// interaction. Submitting runs parseSlashCommand + executeSlashCommand: the
// executor's send-chat directives (/me, the '\/' escape hatch) come back
// through the same mode-aware send path (sendChat with isAction in a room,
// sendDm in a DM), unknown verbs and parse errors show the inline hint and
// send nothing. These tests use real timers: the executor is async (the
// directive resolves a microtask after Enter), and the useUiStore is reset
// because real commands flip its seams (/help, /clear).
// ---------------------------------------------------------------------------

const slashListbox = () => screen.getByRole('listbox', { name: SLASH_POPUP_LABEL })

/** Flushes the executor's async directive after a submit/selection. */
const flushExecutor = () => act(async () => {})

describe('ChatInput slash popup (issue #99 Phase 3)', () => {
  beforeEach(() => {
    vi.useRealTimers()
    useUiStore.setState({
      joinPopoverName: null,
      helpOpen: false,
      clearFeedOpen: false,
      recoveryRoom: null,
    })
  })

  it('opens on a bare "/" listing every command with listbox semantics', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/' } })

    const listbox = slashListbox()
    // Audit C2 / Issue #425 — the popup floats above the composer (absolute, z-20),
    // carrying the md elevation token, strong border, rounded-xl, and popover entrance.
    expect(listbox).toHaveClass(
      'gritos-popover-in',
      'rounded-xl',
      'shadow-elevated-md',
      'border-border-strong',
    )
    // Audit A12 — the combobox pattern exists only while the popup is open.
    expect(textarea()).toHaveAttribute('role', 'combobox')
    expect(textarea()).toHaveAttribute('aria-expanded', 'true')
    expect(textarea()).toHaveAttribute('aria-autocomplete', 'list')
    expect(textarea()).toHaveAttribute('aria-controls', listbox.id)
    const options = within(listbox).getAllByRole('option')
    expect(options).toHaveLength(SLASH_COMMANDS.length)
    // The first option starts active and is announced by the textarea.
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
    expect(textarea()).toHaveAttribute('aria-activedescendant', options[0]?.id)
    // Each option's ACCESSIBLE NAME carries its usage line (function
    // matcher: the accname is usage + help; asymmetric matchers do not
    // work as ByRole name matchers under vitest).
    for (const command of SLASH_COMMANDS) {
      expect(
        within(listbox).getByRole('option', {
          name: (accessibleName) => accessibleName.includes(command.usage),
        }),
      ).toBeInTheDocument()
    }
  })

  it('rests as a plain textarea — no phantom collapsed combobox (audit A12)', () => {
    render(<ChatInput room={makeRoom()} />)

    // Empty composer: a plain textarea, not a collapsed combobox.
    expect(textarea()).not.toHaveAttribute('role')
    expect(textarea()).not.toHaveAttribute('aria-expanded')
    expect(textarea()).not.toHaveAttribute('aria-autocomplete')

    // Plain prose never summons the pattern either.
    fireEvent.change(textarea(), { target: { value: 'hola mundo' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(textarea()).not.toHaveAttribute('role')
    expect(textarea()).not.toHaveAttribute('aria-expanded')

    // A verb with no candidates ('/x') stays a plain textarea too.
    fireEvent.change(textarea(), { target: { value: '/x' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(textarea()).not.toHaveAttribute('role')
    expect(textarea()).not.toHaveAttribute('aria-expanded')
  })

  it('filters by verb prefix ("/n" → /nick, "/h" → /help)', () => {
    render(<ChatInput room={makeRoom()} />)

    fireEvent.change(textarea(), { target: { value: '/n' } })
    expect(within(slashListbox()).getAllByRole('option')).toHaveLength(1)
    expect(within(slashListbox()).getByRole('option', { name: /\/nick/ })).toBeInTheDocument()

    fireEvent.change(textarea(), { target: { value: '/h' } })
    expect(within(slashListbox()).getAllByRole('option')).toHaveLength(1)
    expect(within(slashListbox()).getByRole('option', { name: /\/help/ })).toBeInTheDocument()
  })

  it('never opens for the escape hatch or once arguments begin', () => {
    render(<ChatInput room={makeRoom()} />)

    fireEvent.change(textarea(), { target: { value: '\\/hola' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    // Audit A12 — a closed popup leaves a plain textarea: no collapsed-
    // combobox announcement, no autocomplete list semantics.
    expect(textarea()).not.toHaveAttribute('role')
    expect(textarea()).not.toHaveAttribute('aria-expanded')
    expect(textarea()).not.toHaveAttribute('aria-autocomplete')

    fireEvent.change(textarea(), { target: { value: '/me se estira' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    // A verb with no prefix match closes the popup entirely ('/x').
    fireEvent.change(textarea(), { target: { value: '/x' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('closes on Esc, keeps the text, and typing again re-opens it', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/n' } })
    expect(slashListbox()).toBeInTheDocument()

    fireEvent.keyDown(textarea(), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(textarea()).toHaveValue('/n')
    // Audit A12 — a dismissed token is a plain textarea again; typing
    // re-opens the popup and the combobox semantics with it.
    expect(textarea()).not.toHaveAttribute('role')
    expect(textarea()).not.toHaveAttribute('aria-expanded')

    // Esc is dismissal, not destruction: the next keystroke re-opens.
    fireEvent.change(textarea(), { target: { value: '/r' } })
    expect(slashListbox()).toBeInTheDocument()
    expect(textarea()).toHaveAttribute('role', 'combobox')

    // Esc is dismissal, not destruction: the next keystroke re-opens.
    fireEvent.change(textarea(), { target: { value: '/r' } })
    expect(slashListbox()).toBeInTheDocument()
  })

  it('moves the active option with the arrows, wrapping at both ends', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/' } })
    const options = within(slashListbox()).getAllByRole('option')

    fireEvent.keyDown(textarea(), { key: 'ArrowDown' })
    expect(textarea()).toHaveAttribute('aria-activedescendant', options[1]?.id)
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    expect(options[0]).toHaveAttribute('aria-selected', 'false')

    fireEvent.keyDown(textarea(), { key: 'ArrowUp' })
    fireEvent.keyDown(textarea(), { key: 'ArrowUp' })
    expect(textarea()).toHaveAttribute(
      'aria-activedescendant',
      options[SLASH_COMMANDS.length - 1]?.id,
    )
  })

  it('Enter on a zero-arg candidate executes it at once and clears the input', async () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/h' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(textarea()).toHaveValue('')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await flushExecutor()
    expect(useUiStore.getState().helpOpen).toBe(true)
    expect(sendChat).not.toHaveBeenCalled()
  })

  it('Enter on an argument candidate fills "/nick " with the caret at the end', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/ni' } })
    textarea().focus()
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(textarea()).toHaveValue('/nick ')
    expect(textarea().selectionStart).toBe('/nick '.length)
    expect(textarea().selectionStart).toBe(textarea().selectionEnd)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(textarea()).toHaveFocus()
  })

  it('Tab also selects the active candidate', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/ni' } })
    fireEvent.keyDown(textarea(), { key: 'Tab' })

    expect(textarea()).toHaveValue('/nick ')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('a mouse click selects without moving the focus away from the input', async () => {
    render(<ChatInput room={makeRoom()} />)
    textarea().focus()
    fireEvent.change(textarea(), { target: { value: '/' } })
    fireEvent.click(within(slashListbox()).getByRole('option', { name: /\/help/ }))

    expect(textarea()).toHaveValue('')
    await flushExecutor()
    expect(useUiStore.getState().helpOpen).toBe(true)
    expect(textarea()).toHaveFocus()
  })

  it('the focus stays on the textarea through navigation and dismissal', () => {
    render(<ChatInput room={makeRoom()} />)
    textarea().focus()
    fireEvent.change(textarea(), { target: { value: '/' } })
    fireEvent.keyDown(textarea(), { key: 'ArrowDown' })
    fireEvent.keyDown(textarea(), { key: 'ArrowUp' })
    fireEvent.keyDown(textarea(), { key: 'Escape' })

    expect(textarea()).toHaveFocus()
  })
})

describe('ChatInput slash submit (issue #99 Phase 3)', () => {
  beforeEach(() => {
    vi.useRealTimers()
    useUiStore.setState({
      joinPopoverName: null,
      helpOpen: false,
      clearFeedOpen: false,
      recoveryRoom: null,
    })
  })

  it('an unknown verb shows the exact inline hint, sends nothing, keeps the text', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/foo bar' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(screen.getByRole('status')).toHaveTextContent(UNKNOWN_COMMAND_HINT)
    expect(sendChat).not.toHaveBeenCalled()
    expect(textarea()).toHaveValue('/foo bar')
  })

  it('a parse-level error hints inline with the owning wording', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/nick x!' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(screen.getByRole('status')).toHaveTextContent(
      `${en['errors.nicknameInvalid']} Usage: /nick <name>`,
    )
    expect(sendChat).not.toHaveBeenCalled()
    expect(textarea()).toHaveValue('/nick x!')
  })

  it('the hint clears on the next edit', () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/foo' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(screen.getByRole('status')).toBeInTheDocument()

    fireEvent.change(textarea(), { target: { value: '/foo hola' } })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('the escape hatch sends the literal text as chat, without a popup', async () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '\\/hola' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    await flushExecutor()
    expect(sendChat).toHaveBeenCalledWith('room-1', '/hola')
    expect(textarea()).toHaveValue('')
  })

  it('/me in a room routes the directive through sendChat with isAction', async () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/me se estira' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    await flushExecutor()
    expect(sendChat).toHaveBeenCalledWith('room-1', 'se estira', undefined, { isAction: true })
    expect(textarea()).toHaveValue('')
  })

  it('/me in a DM routes the directive through sendDm (the composer owns the mode)', async () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    fireEvent.change(textarea(), { target: { value: '/me asiente' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    await flushExecutor()
    expect(sendDm).toHaveBeenCalledWith('peer-9', 'asiente')
    expect(sendChat).not.toHaveBeenCalled()
    expect(textarea()).toHaveValue('')
  })

  it('a typed zero-arg command executes, clears and never sends', async () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/rooms' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    await flushExecutor()
    expect(sendChat).not.toHaveBeenCalled()
    expect(textarea()).toHaveValue('')
  })

  it('room-scoped commands in a DM run the executor naturally (no send, no crash)', async () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    fireEvent.change(textarea(), { target: { value: '/leave' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    await flushExecutor()
    expect(sendDm).not.toHaveBeenCalled()
    expect(sendChat).not.toHaveBeenCalled()
    expect(textarea()).toHaveValue('')
  })
})

// ---------------------------------------------------------------------------
// Audit D13 — @ mention autocomplete: while an @-token is being typed (an
// '@' at a token start followed by a partial nick, anchored at the caret)
// a second inline popup lists the conversation roster (the room's peers or
// the DM peer; never the own nick) filtered case-insensitively by prefix.
// The slash popup's exact rendering pattern, combobox plumbing (the A12
// gating extended: only an open popup — either one — makes the textarea a
// combobox) and keyboard model: ↑ ↓ cycle with wraparound, Enter/Tab insert
// the completed `@nick ` (plain composer text; the wire format is
// untouched), Esc dismisses (typing re-opens).
// ---------------------------------------------------------------------------

const mentionListbox = () => screen.getByRole('listbox', { name: MENTION_POPUP_LABEL })

const ROSTER_PEERS: Peer[] = [
  { id: 'peer-1', nickname: 'luna-cauta', fingerprint: null, latencyMs: 42, degraded: false },
  { id: 'peer-2', nickname: 'zorro-bravo', fingerprint: null, latencyMs: 42, degraded: false },
]

describe('ChatInput mention popup (audit D13)', () => {
  it('opens on a bare "@" listing the roster nicks with combobox semantics', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    fireEvent.change(textarea(), { target: { value: '@' } })

    const listbox = mentionListbox()
    // Audit C2 / Issue #425 — the same floating-panel vocabulary as the slash popup.
    expect(listbox).toHaveClass(
      'gritos-popover-in',
      'rounded-xl',
      'shadow-elevated-md',
      'border-border-strong',
    )
    // Audit A12/D13 — the combobox pattern exists only while the popup is
    // open, and names ITS listbox.
    expect(textarea()).toHaveAttribute('role', 'combobox')
    expect(textarea()).toHaveAttribute('aria-expanded', 'true')
    expect(textarea()).toHaveAttribute('aria-autocomplete', 'list')
    expect(textarea()).toHaveAttribute('aria-controls', listbox.id)
    const options = within(listbox).getAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual(['@luna-cauta', '@zorro-bravo'])
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
    expect(textarea()).toHaveAttribute('aria-activedescendant', options[0]?.id)
  })

  it('filters by case-insensitive prefix and closes on a token with no matches', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)

    fireEvent.change(textarea(), { target: { value: '@LU' } })
    const options = within(mentionListbox()).getAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0]).toHaveTextContent('luna-cauta')

    fireEvent.change(textarea(), { target: { value: '@zzz' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    // Audit A12 — a candidate-less token is a plain textarea, no phantom
    // collapsed combobox.
    expect(textarea()).not.toHaveAttribute('role')
    expect(textarea()).not.toHaveAttribute('aria-expanded')
    expect(textarea()).not.toHaveAttribute('aria-autocomplete')
  })

  it('never opens with a peerless roster', () => {
    render(<ChatInput room={makeRoom({ peers: [] })} />)
    fireEvent.change(textarea(), { target: { value: 'mail@host' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('never opens mid-word (@ must start a token)', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    fireEvent.change(textarea(), { target: { value: 'hola@lu' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(textarea()).not.toHaveAttribute('role')
  })

  it('opens mid-composer (the @-token needs a token start, not position 0)', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    fireEvent.change(textarea(), { target: { value: 'hola @lu' } })
    expect(within(mentionListbox()).getAllByRole('option')).toHaveLength(1)
    expect(within(mentionListbox()).getByRole('option', { name: /luna-cauta/ })).toBeInTheDocument()
  })

  it('Enter inserts "@nick " at the caret, closes the popup and never sends', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    textarea().focus()
    fireEvent.change(textarea(), { target: { value: 'hola @lu' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    // The completed nick plus ONE trailing space; the prefix text survives.
    expect(textarea()).toHaveValue('hola @luna-cauta ')
    expect(textarea().selectionStart).toBe('hola @luna-cauta '.length)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(textarea()).toHaveFocus()
    expect(sendChat).not.toHaveBeenCalled()
  })

  it('Tab also inserts the completed mention', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    fireEvent.change(textarea(), { target: { value: '@zo' } })
    fireEvent.keyDown(textarea(), { key: 'Tab' })

    expect(textarea()).toHaveValue('@zorro-bravo ')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('cycles the active option with the arrows, wrapping at both ends', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    fireEvent.change(textarea(), { target: { value: '@' } })
    const options = within(mentionListbox()).getAllByRole('option')

    fireEvent.keyDown(textarea(), { key: 'ArrowDown' })
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    expect(options[0]).toHaveAttribute('aria-selected', 'false')
    expect(textarea()).toHaveAttribute('aria-activedescendant', options[1]?.id)

    fireEvent.keyDown(textarea(), { key: 'ArrowDown' })
    expect(textarea()).toHaveAttribute('aria-activedescendant', options[0]?.id)

    fireEvent.keyDown(textarea(), { key: 'ArrowUp' })
    expect(textarea()).toHaveAttribute('aria-activedescendant', options[1]?.id)
  })

  it('Enter picks the option the arrows moved to', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    fireEvent.change(textarea(), { target: { value: '@' } })
    fireEvent.keyDown(textarea(), { key: 'ArrowDown' })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(textarea()).toHaveValue('@zorro-bravo ')
  })

  it('closes on Esc, keeps the text, and typing again re-opens it', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    fireEvent.change(textarea(), { target: { value: '@lu' } })
    expect(mentionListbox()).toBeInTheDocument()

    fireEvent.keyDown(textarea(), { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(textarea()).toHaveValue('@lu')
    // Audit A12 — a dismissed token is a plain textarea again.
    expect(textarea()).not.toHaveAttribute('role')
    expect(textarea()).not.toHaveAttribute('aria-expanded')

    // Esc is dismissal, not destruction: the next keystroke re-opens.
    fireEvent.change(textarea(), { target: { value: '@lun' } })
    expect(mentionListbox()).toBeInTheDocument()
    expect(textarea()).toHaveAttribute('role', 'combobox')
  })

  it('a mouse click picks without moving the focus away from the input', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    textarea().focus()
    fireEvent.change(textarea(), { target: { value: '@zo' } })
    fireEvent.click(within(mentionListbox()).getByRole('option', { name: /zorro-bravo/ }))

    expect(textarea()).toHaveValue('@zorro-bravo ')
    expect(textarea()).toHaveFocus()
  })

  it('a DM view completes the peer nick', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true, peerNick: 'luna-cauta' }} />)
    fireEvent.change(textarea(), { target: { value: '@lu' } })
    expect(within(mentionListbox()).getAllByRole('option')).toHaveLength(1)
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(textarea()).toHaveValue('@luna-cauta ')
    expect(sendDm).not.toHaveBeenCalled()
  })

  it('never offers the own nickname and deduplicates repeated peer nicks', () => {
    // The roster is the PEERS only (the /dm §10.7 precedent: the user
    // themselves is never a candidate), and two peers announcing the same
    // nick share one completion entry.
    const duplicated: Peer[] = [
      { id: 'peer-1', nickname: 'luna-cauta', fingerprint: null, latencyMs: 42, degraded: false },
      { id: 'peer-2', nickname: 'luna-cauta', fingerprint: null, latencyMs: 42, degraded: false },
    ]
    render(<ChatInput room={makeRoom({ peers: duplicated })} />)
    fireEvent.change(textarea(), { target: { value: '@' } })

    expect(within(mentionListbox()).getAllByRole('option')).toHaveLength(1)
  })

  it('the slash and mention popups are mutually exclusive', () => {
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)

    fireEvent.change(textarea(), { target: { value: '/n' } })
    expect(screen.getByRole('listbox', { name: SLASH_POPUP_LABEL })).toBeInTheDocument()
    expect(screen.queryByRole('listbox', { name: MENTION_POPUP_LABEL })).not.toBeInTheDocument()

    fireEvent.change(textarea(), { target: { value: '@lu' } })
    expect(screen.getByRole('listbox', { name: MENTION_POPUP_LABEL })).toBeInTheDocument()
    expect(screen.queryByRole('listbox', { name: SLASH_POPUP_LABEL })).not.toBeInTheDocument()
  })
})

describe('ChatInput hit areas (audit A5)', () => {
  it('grows ≥40 px hit areas on Send, Attach, the TTL trigger and the revealed select', () => {
    render(<ChatInput room={makeRoom()} />)

    // The audit measured Send at 54×28 px and the TTL select / Attach at
    // 26 px tall. ACTION_AREA's `min-h-10` is the 40 px floor with the
    // label vertically centered; the composer bar stays one row and the
    // font sizes are untouched.
    expect(screen.getByRole('button', { name: 'Send' })).toHaveClass(
      'min-h-10',
      'inline-flex',
      'items-center',
    )
    // The Attach button is icon-only since #349 and is still named by its
    // aria-label ('Attach a file').
    expect(screen.getByRole('button', { name: 'Attach a file' })).toHaveClass(
      'min-h-10',
      'inline-flex',
      'items-center',
    )
    // Issue #349 (task 2) — the collapsed TTL picker keeps the floor on the
    // timer trigger, and the revealed select keeps the StyledSelect 40 px box.
    expect(screen.getByRole('button', { name: TTL_TOGGLE_LABEL })).toHaveClass(
      'min-h-10',
      'inline-flex',
      'items-center',
    )
    expect(openTtlPicker()).toHaveClass('min-h-10')

    // The single-line textarea clears the same floor.
    expect(textarea()).toHaveClass('min-h-10')
  })
})

// ---------------------------------------------------------------------------
// Issue #346 — the composer's placeholder is the plain copy everywhere. The
// old audit D14 contract (advertise «(Markdown)» only where the always-on
// hint span is visible, synced to the 640 px `sm` edge through the
// breakpoint-matched useMediaQuery subscription) died with the hint span:
// no viewport switches, no advertising, ever.
// ---------------------------------------------------------------------------

describe('ChatInput plain placeholder (issue #346)', () => {
  it('the placeholder is the plain copy — no Markdown advertising anywhere', () => {
    render(<ChatInput room={makeRoom()} />)

    const placeholder = textarea().getAttribute('placeholder')
    expect(placeholder).toBe('Message…')
    expect(placeholder).not.toContain('Markdown')
  })
})

// ---------------------------------------------------------------------------
// Issue #346 (task 2) — the composer's floating Markdown help panel: the
// helper bar's leading ghost toggle opens a NON-MODAL cheat sheet above the
// bar listing exactly the parser's subset (src/lib/markdown/parse.ts). The
// contract pinned here: the toggle rests with aria-expanded false and a
// localized accessible name + tooltip; opening flips aria-expanded true,
// wires aria-controls and renders the eight `syntax → effect` rows; toggle
// click, Esc (focus returns to the toggle) and an outside pointer-down
// close it; the composer keeps typing underneath; and the panel carries the
// popups' upward-anchored, bar-bounded class contract (never covers the
// textarea, never wider than the shell — the #335 phone lesson).
// ---------------------------------------------------------------------------

describe('ChatInput markdown help panel (issue #346, task 2)', () => {
  const TOGGLE_NAME = en['chat.markdownHelpToggle']
  const PANEL_LABEL = en['chat.markdownHelpPanelLabel']

  const openPanel = () => {
    const toggle = screen.getByRole('button', { name: TOGGLE_NAME })
    fireEvent.click(toggle)
    return { toggle, panel: screen.getByRole('group', { name: PANEL_LABEL }) }
  }

  it('rests as a ghost icon toggle: aria-expanded false, tooltip, ≥40 px hit area', () => {
    render(<ChatInput room={makeRoom()} />)

    const toggle = screen.getByRole('button', { name: TOGGLE_NAME })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('title', TOGGLE_NAME)
    expect(toggle).toHaveTextContent('')
    expect(toggle.querySelector('svg')).not.toBeNull()
    expect(toggle).toHaveClass('min-h-10') // ACTION_AREA (audit A5)
    expect(toggle).toHaveClass('hover:bg-bg', 'rounded-lg') // the ghost variant (audit C4 / #425)
    expect(screen.queryByRole('group', { name: PANEL_LABEL })).not.toBeInTheDocument()
  })

  it('opens the full parse.ts subset as `syntax → effect` rows and flips aria-expanded true', () => {
    render(<ChatInput room={makeRoom()} />)

    const { toggle, panel } = openPanel()
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAttribute('aria-controls', panel.id)

    // Eight rows, one per parser feature; several distinctive pairs pinned
    // truthfully against parse.ts: bold, the http/https-only explicit link,
    // the autolinked bare URL and the roster mention.
    expect(within(panel).getAllByRole('listitem')).toHaveLength(8)
    expect(within(panel).getByText('**text**')).toBeInTheDocument()
    expect(within(panel).getByText('Bold text')).toBeInTheDocument()
    expect(within(panel).getByText('[text](https://…)')).toBeInTheDocument()
    expect(within(panel).getByText('Link (http/https only)')).toBeInTheDocument()
    expect(within(panel).getByText('https://…')).toBeInTheDocument()
    expect(within(panel).getByText('A bare URL becomes a link')).toBeInTheDocument()
    expect(within(panel).getByText('@nickname')).toBeInTheDocument()
    expect(within(panel).getByText('Highlights that person')).toBeInTheDocument()
    // The `syntax → effect` contract: the syntax column is monospace.
    expect(within(panel).getByText('**text**')).toHaveClass('font-mono')
  })

  it('closes on a second toggle click, and a pointer-down on the toggle never outside-closes first', () => {
    render(<ChatInput room={makeRoom()} />)

    const toggle = screen.getByRole('button', { name: TOGGLE_NAME })
    fireEvent.click(toggle)
    // The toggle counts as inside: pressing it while open is the toggle
    // path, not an outside dismissal.
    fireEvent.mouseDown(toggle)
    expect(screen.getByRole('group', { name: PANEL_LABEL })).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(screen.queryByRole('group', { name: PANEL_LABEL })).not.toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).not.toHaveAttribute('aria-controls')
  })

  it('Esc closes the panel and returns focus to the toggle', () => {
    render(<ChatInput room={makeRoom()} />)

    const { toggle } = openPanel()
    textarea().focus()
    fireEvent.keyDown(textarea(), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: PANEL_LABEL })).not.toBeInTheDocument()
    expect(toggle).toHaveFocus()
  })

  it('a pointer-down outside the panel closes it without stealing focus', () => {
    render(<ChatInput room={makeRoom()} />)

    const { toggle } = openPanel()
    toggle.focus()
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Send' }))
    expect(screen.queryByRole('group', { name: PANEL_LABEL })).not.toBeInTheDocument()
    // The shared-hook contract: close, but never yank the focus.
    expect(toggle).toHaveFocus()
  })

  it('the composer stays typable with the panel open (non-modal, no close-on-typing)', () => {
    render(<ChatInput room={makeRoom()} />)

    openPanel()
    fireEvent.change(textarea(), { target: { value: '**hola**' } })
    expect(textarea().value).toBe('**hola**')
    expect(screen.getByRole('group', { name: PANEL_LABEL })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: TOGGLE_NAME })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('opens upward above the bar, bounded to it — never covering the textarea (class contract)', () => {
    render(<ChatInput room={makeRoom()} />)

    const { panel } = openPanel()
    // Anchored above the whole composer wrapper (textarea included), in the
    // slash/mention popups' positioning spot inside the centered column.
    expect(panel).toHaveClass('absolute', 'bottom-full', 'left-0')
    expect(textarea().parentElement).toContainElement(panel)
    // Bounded to the bar's width, so a ~375 px phone keeps it in-viewport.
    expect(panel).toHaveClass('w-full', 'max-w-md')
    // Height bounded with internal scroll on short screens; C2 elevation & #425 popover surface.
    expect(panel).toHaveClass('max-h-64', 'overflow-y-auto')
    expect(panel).toHaveClass(
      'gritos-popover-in',
      'z-20',
      'rounded-xl',
      'border-border-strong',
      'bg-surface',
      'shadow-elevated-md',
    )
  })
})

// ---------------------------------------------------------------------------
// Audit D15 — the composer's persisted Enter-mode preference
// (`composerEnter`, Settings → Appearance). 'send' (the default) is the
// untouched behavior: plain Enter sends. 'newline' serves the Shift-less
// touch keyboards: a plain Enter falls through to the textarea's native
// line break (never prevented, never sent) and sending happens via
// Ctrl/Cmd+Enter or the Send button. Every other binding is
// mode-invariant: Shift+Enter breaks the line in both modes and an open
// slash/mention popup keeps picking on Enter (the D13/A12 gating wins over
// the mode). Issue #346 — the helper slot only renders in 'newline' mode
// (the always-on Markdown tips are gone) and the placeholder stays the
// plain copy in both modes.
// ---------------------------------------------------------------------------

describe('ChatInput Enter-mode preference (audit D15)', () => {
  beforeEach(() => {
    useSettingsStore.getState().resetSettings()
  })

  afterEach(() => {
    useSettingsStore.getState().resetSettings()
  })

  it("the default 'send' mode keeps the pre-D15 behavior: plain Enter sends (and prevents the native break)", () => {
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'modo clásico' } })
    const enter = createEvent.keyDown(textarea(), { key: 'Enter' })
    fireEvent(textarea(), enter)
    expect(enter.defaultPrevented).toBe(true)
    expect(sendChat).toHaveBeenCalledWith('room-1', 'modo clásico')
    expect(textarea().value).toBe('')
  })

  it("the 'newline' mode lets plain Enter through (the native line break) without sending or preventing", () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'línea 1' } })
    const enter = createEvent.keyDown(textarea(), { key: 'Enter' })
    fireEvent(textarea(), enter)
    // No preventDefault → the textarea's native line break proceeds (jsdom
    // does not perform it, so the unsuppressed event plus the intact value
    // and the silent send path are the observable contract).
    expect(enter.defaultPrevented).toBe(false)
    expect(sendChat).not.toHaveBeenCalled()
    expect(textarea().value).toBe('línea 1')
  })

  it("the 'newline' mode sends via Ctrl+Enter and Cmd+Enter", () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'con control' } })
    fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true })
    expect(sendChat).toHaveBeenCalledWith('room-1', 'con control')
    expect(textarea().value).toBe('')

    fireEvent.change(textarea(), { target: { value: 'con comando' } })
    fireEvent.keyDown(textarea(), { key: 'Enter', metaKey: true })
    expect(sendChat).toHaveBeenCalledWith('room-1', 'con comando')
  })

  it("the Send button keeps sending in 'newline' mode", () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'por el botón' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(sendChat).toHaveBeenCalledWith('room-1', 'por el botón')
  })

  it('Shift+Enter never sends in either mode (the line break stays)', () => {
    const sendView = render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'línea' } })
    fireEvent.keyDown(textarea(), { key: 'Enter', shiftKey: true })
    expect(sendChat).not.toHaveBeenCalled()
    sendView.unmount()

    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'línea' } })
    fireEvent.keyDown(textarea(), { key: 'Enter', shiftKey: true })
    expect(sendChat).not.toHaveBeenCalled()
  })

  it("an open slash popup keeps picking on Enter in 'newline' mode (D13/A12 precedence)", () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<ChatInput room={makeRoom()} />)
    textarea().focus()
    fireEvent.change(textarea(), { target: { value: '/ni' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    // The pick wins over the mode: '/nick ' fills, no native break, no send.
    expect(textarea()).toHaveValue('/nick ')
    expect(sendChat).not.toHaveBeenCalled()
  })

  it("an open mention popup keeps inserting on Enter in 'newline' mode (D13/A12 precedence)", () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<ChatInput room={makeRoom({ peers: ROSTER_PEERS })} />)
    textarea().focus()
    fireEvent.change(textarea(), { target: { value: 'hola @lu' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(textarea()).toHaveValue('hola @luna-cauta ')
    expect(sendChat).not.toHaveBeenCalled()
  })

  it("the helper slot: 'send' mode shows no hint (the Markdown tips are gone), 'newline' keeps the send-paths hint", () => {
    const sendView = render(<ChatInput room={makeRoom()} />)
    // Issue #346 — the always-on Markdown tips are gone, and 'send' mode
    // renders nothing in the helper slot.
    expect(screen.queryByText('**bold** · *italic* · `code`')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Ctrl/Cmd+Enter sends · Shift+Enter adds a line break'),
    ).not.toBeInTheDocument()
    sendView.unmount()

    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<ChatInput room={makeRoom()} />)
    // The newline-mode hint names the send paths in the same `hidden
    // sm:inline` slot (phones keep the Send button as the affordance).
    const newlineHint = screen.getByText('Ctrl/Cmd+Enter sends · Shift+Enter adds a line break')
    expect(newlineHint).toHaveClass('hidden', 'sm:inline')
  })

  it("the placeholder stays the plain copy in 'newline' mode too (no Markdown advertising in any mode)", () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<ChatInput room={makeRoom()} />)

    const placeholder = textarea().getAttribute('placeholder')
    expect(placeholder).toBe('Message…')
    expect(placeholder).not.toContain('Markdown')
  })
})

// ---------------------------------------------------------------------------
// Audit I5 — the DM status spans in the composer bar own a full-width row
// on phones. The bar wraps only under the 640 px edge (`max-sm:flex-wrap`)
// and the accent status spans carry `max-sm:order-last max-sm:basis-full`
// (the B1 status-row / B2 banner idiom): their Spanish copy — the
// ~150-character disconnected hint and the 62-character legacy notice —
// used to squeeze into a ~140 px column between Attach and Send at
// 375 px, clipping the TTL select down to its bare chevron. The classes
// are `max-sm:`-scoped, so the ≥640 px single row is untouched (en/es
// desktop parity preserved; layout-only, no copy rewrites).
// ---------------------------------------------------------------------------

describe('ChatInput DM status spans on phones (audit I5)', () => {
  it('the disconnected hint takes a full-width phone row and the bar wraps', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: false }} onOpenContact={vi.fn()} />)

    const hint = screen.getByText(
      'You share no room with this peer right now. Reopen this conversation when you are both in a shared room again, or start a manual DM.',
    )
    expect(hint).toHaveClass('max-sm:order-last', 'max-sm:basis-full')
    // The bar lets the full-width span wrap onto its own row on phones;
    // at ≥640 px it stays the untouched single row.
    expect(hint.closest('div')).toHaveClass('max-sm:flex-wrap')
    // G2's actionable way out still rides inside the span.
    expect(screen.getByRole('button', { name: 'Start a manual DM' })).toBeInTheDocument()
  })

  it('the manual-channel disconnect notice takes the same full-width phone row', () => {
    render(<ChatInput dm={{ peerId: 'manual:abc', available: false, manual: true }} />)

    expect(screen.getByText(DM_DISCONNECTED_TEXT)).toHaveClass(
      'max-sm:order-last',
      'max-sm:basis-full',
    )
  })

  it('the legacy-peer notice takes the same full-width phone row', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true, compat: 'legacy' }} />)

    expect(screen.getByText(DM_LEGACY_PEER_TEXT)).toHaveClass(
      'max-sm:order-last',
      'max-sm:basis-full',
    )
  })

  it('the outdated-app notice takes the same full-width phone row (issue #298)', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: true, compat: 'formatIncompatible' }} />)

    expect(screen.getByText(DM_INCOMPATIBLE_PEER_TEXT)).toHaveClass(
      'max-sm:order-last',
      'max-sm:basis-full',
    )
  })
})

// ---------------------------------------------------------------------------
// Issue #300 (§12.7) — the board toggle rides the composer's control row
// (the attachment-button recipe): aria-pressed carries the open state, the
// toggle callback fires, and the button ignores the composer's blocked
// state (drawing solo is legitimate).
// ---------------------------------------------------------------------------

describe('ChatInput board toggle (issue #300)', () => {
  it('renders the toggle with aria-pressed and fires it; enabled while blocked', () => {
    const onToggle = vi.fn()
    const first = render(<ChatInput room={makeRoom()} board={{ open: false, onToggle }} />)
    const toggle = screen.getByRole('button', { name: en['board.openAria'] })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    expect(toggle).toBeEnabled()
    fireEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
    first.unmount()

    render(<ChatInput room={makeRoom()} board={{ open: true, onToggle }} />)
    expect(screen.getByRole('button', { name: en['board.openAria'] })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('stays enabled in a blocked DM (unavailable peer) and fires onToggle', () => {
    const onToggle = vi.fn()
    render(
      <ChatInput
        dm={{ peerId: 'peer-offline', available: false }}
        board={{ open: false, onToggle }}
      />,
    )
    const toggle = screen.getByRole('button', { name: en['board.openAria'] })
    expect(toggle).toBeEnabled()
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('absent board prop renders no toggle', () => {
    render(<ChatInput room={makeRoom()} />)
    expect(screen.queryByRole('button', { name: en['board.openAria'] })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Issue #349 (task 1) — the composer's attach and board buttons are
// icon-only: the paperclip/pencil glyphs carry the affordance and the
// localized copy survives as tooltip (files.attachButton / board.open) plus
// accessible name (files.attachLabel / board.openAria). The suite pins the
// icon-only reality — no visible text on either button — and the manual
// channel's hidden-attach gate, which must survive the rework.
// ---------------------------------------------------------------------------

describe('ChatInput icon-only composer buttons (issue #349, task 1)', () => {
  it('the attach button is the paperclip icon: tooltip copy, accessible name, no visible text', () => {
    render(<ChatInput room={makeRoom()} />)

    const attach = screen.getByRole('button', { name: en['files.attachLabel'] })
    expect(attach).toHaveAttribute('title', en['files.attachButton'])
    expect(attach).toHaveTextContent('')
    expect(attach.querySelector('svg')).not.toBeNull()
  })

  it('the board toggle is the pencil icon: board.open as tooltip, no visible text', () => {
    render(<ChatInput room={makeRoom()} board={{ open: false, onToggle: vi.fn() }} />)

    const toggle = screen.getByRole('button', { name: en['board.openAria'] })
    expect(toggle).toHaveAttribute('title', en['board.open'])
    expect(toggle).toHaveTextContent('')
    expect(toggle.querySelector('svg')).not.toBeNull()
  })

  it('manual channels still render no attach button while the board toggle stays', () => {
    render(
      <ChatInput
        dm={{ peerId: 'manual:abc', available: true, manual: true }}
        board={{ open: false, onToggle: vi.fn() }}
      />,
    )

    expect(screen.queryByRole('button', { name: en['files.attachLabel'] })).toBeNull()
    expect(screen.getByRole('button', { name: en['board.openAria'] })).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Issue #310 — mobile composer resilience: keep the single Send button
// anchored beside the textarea on narrow screens via a 2-column CSS Grid
// (preserving desktop Tab order: textarea → toolbar → Send), move secondary
// tools into a separate wrapping row, and cap textarea auto-grow at 96 px
// on compact-shell viewports (≤960 px wide or ≤500 px tall) vs 144 px on
// desktop so the feed and Send stay visible above the virtual keyboard.
// ---------------------------------------------------------------------------

describe('ChatInput mobile composer resilience (issue #310)', () => {
  const COMPACT_TEXTAREA_QUERY = '(max-width: 960px), (max-height: 500px)'

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses quiet ghost controls for toolbar icon buttons and primary for an open board toggle (issue #425)', () => {
    const first = render(<ChatInput room={makeRoom()} board={{ open: false, onToggle: vi.fn() }} />)
    for (const label of [
      en['chat.markdownHelpToggle'],
      en['chat.ttlToggle'],
      en['files.attachLabel'],
      en['board.openAria'],
    ]) {
      const btn = screen.getByRole('button', { name: label })
      expect(btn).toHaveClass('hover:bg-bg', 'rounded-lg', 'text-muted')
    }
    first.unmount()

    render(<ChatInput room={makeRoom()} board={{ open: true, onToggle: vi.fn() }} />)
    expect(screen.getByRole('button', { name: en['board.openAria'] })).toHaveClass(
      'bg-accent',
      'rounded-lg',
    )
  })

  it('uses a unified composer card with a 2-column grid pairing full-width textarea above toolbar and bottom-right Send', () => {
    render(<ChatInput room={makeRoom()} />)

    // Issue #312 / #425 — the form is the full-bleed frosted chrome strip only:
    // border, glass surface and safe-area padding stay edge-to-edge.
    const form = screen.getByRole('form', { name: en['chat.composerLabel'] })
    expect(form).toHaveClass(
      'border-t',
      'border-border',
      'bg-surface-glass',
      'px-3',
      'pt-2',
      'pb-safe-2',
    )
    expect(form).not.toHaveClass('relative', 'grid')

    // The centered reading-column wrapper is the unified rounded composer card
    // (`relative` keeps popups anchored above its top-left edge).
    const grid = textarea().parentElement as HTMLElement
    expect(grid).toHaveClass(
      'relative',
      'mx-auto',
      'grid',
      'w-full',
      'max-w-3xl',
      'grid-cols-[minmax(0,1fr)_auto]',
      'rounded-xl',
      'border',
      'border-border-strong',
      'bg-bg',
      'shadow-elevated-sm',
      'focus-within:border-accent',
    )

    const input = textarea()
    expect(input).toHaveClass(
      'col-start-1',
      'col-end-3',
      'row-start-1',
      'min-w-0',
      'border-0',
      'bg-transparent',
      'outline-none',
    )

    const sendButtons = screen.getAllByRole('button', { name: 'Send' })
    expect(sendButtons).toHaveLength(1)
    const sendButton = sendButtons[0]
    expect(sendButton).toHaveClass(
      'col-start-2',
      'col-end-3',
      'row-start-2',
      'shrink-0',
      'self-end',
      'rounded-lg',
      'text-xs',
      'min-h-10',
    )

    const toolbar = ttlToggle().closest('div')
    expect(toolbar).not.toBeNull()
    expect(toolbar).toHaveClass(
      'col-start-1',
      'col-end-2',
      'row-start-2',
      'max-sm:flex-wrap',
    )
    // Send sits as a direct grid child of the centered column wrapper,
    // outside the wrapping toolbar.
    expect(sendButton.parentElement).toBe(grid)
    expect(toolbar).not.toContainElement(sendButton)
  })

  it('clamps textarea height to 96px on compact-shell viewports and 144px on desktop', () => {
    const realMatchMedia = window.matchMedia.bind(window)
    const queries: string[] = []
    let compactMatches = true

    vi.stubGlobal('matchMedia', (query: string) => {
      queries.push(query)
      const base = realMatchMedia(query)
      if (query !== COMPACT_TEXTAREA_QUERY) return base
      return {
        ...base,
        get matches() {
          return compactMatches
        },
      }
    })

    const compactView = render(<ChatInput room={makeRoom()} />)
    // The JS twin subscribes to EXACTLY the compact-shell query (in sync
    // with the textarea's `compact-shell:max-h-24` variant).
    expect(queries).toContain(COMPACT_TEXTAREA_QUERY)

    const compactInput = textarea()
    expect(compactInput).toHaveClass('max-h-36', 'compact-shell:max-h-24')
    // An empty mount writes no inline height.
    expect(compactInput.style.height).toBe('')

    Object.defineProperty(compactInput, 'scrollHeight', { value: 220, configurable: true })
    fireEvent.change(compactInput, { target: { value: 'line 1\nline 2\nline 3\nline 4\nline 5' } })
    expect(compactInput.style.height).toBe('96px')

    // Crossing the compact-shell boundary (e.g. rotation out of the compact
    // shell) re-clamps the active multi-line draft to the desktop cap.
    compactMatches = false
    compactView.rerender(<ChatInput room={makeRoom()} />)
    expect(compactInput.style.height).toBe('144px')
    compactView.unmount()

    // Desktop mount (matches: false) clamps directly to 144px.
    render(<ChatInput room={makeRoom()} />)
    const desktopInput = textarea()
    Object.defineProperty(desktopInput, 'scrollHeight', { value: 220, configurable: true })
    fireEvent.change(desktopInput, { target: { value: 'line 1\nline 2\nline 3\nline 4\nline 5' } })
    expect(desktopInput.style.height).toBe('144px')
  })

  it('gives slash error hints a full-width phone row and bounds TTL select and armed chip widths', () => {
    render(<ChatInput room={makeRoom()} />)

    // Armed TTL chip carries max-w-full.
    pickTtl('300')
    const chipLabel = screen.getByText(`Expiry: ${TTL_5M_LABEL}`)
    expect(chipLabel.parentElement).toHaveClass('max-w-full')

    // TTL select sizing wrapper carries max-w-full (revealed state).
    expect(openTtlPicker().parentElement).toHaveClass('max-w-full')

    // Slash error hint wraps full-width at the end of the mobile toolbar.
    fireEvent.change(textarea(), { target: { value: '/unknowncmd' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(screen.getByRole('status')).toHaveClass('max-sm:order-last', 'max-sm:basis-full')
  })
})

// ---------------------------------------------------------------------------
// Issue #391 (task 2) — the composer's voice-note UI. The mic button gates
// on the memoized mime probe AND the attach entry's file-send rule (manual
// DM channels have no file host). The recording bar REPLACES the composer:
// a live mm:ss timer from ONE 1 s interval, the 5-minute cap note, Cancel
// (discard) and Stop (finalize), and an sr-only polite region announcing
// the running duration every ~15 s — never per tick. The preview bar plays
// the clip through an <audio controls> fed by a temporary object URL and
// offers Send (the File lands in the task-3 `pendingVoiceFile` seam,
// observed through the component's onPendingVoiceFile prop), Re-record and
// Discard (both discard-to-rest, revoking the URL). The cap auto-stop
// transitions to the preview with the honest marker, and a conversation
// switch or an unmount cancels the live recorder — no leaked mic.
// ---------------------------------------------------------------------------

const MIC_ARIA = en['voice.micAria']

/** A controllable recording-controller stub: the UI assigns `onAutoStop`
 * and drives stop/cancel; `stop()` resolves the configured clip payload. */
function makeControllerStub(clip: { blob: Blob; mime: string; durationMs: number }) {
  return {
    stop: vi.fn(async () => clip),
    cancel: vi.fn(),
    state: 'recording' as const,
    onAutoStop: null as (() => void) | null,
  }
}

describe('ChatInput voice notes (issue #391, task 2)', () => {
  const VOICE_MIME = 'audio/webm;codecs=opus'

  const createObjectUrlMock = vi.fn(() => 'blob:voice-mock')
  const revokeObjectUrlMock = vi.fn()

  beforeEach(() => {
    voiceRecordingSupportStub.mockClear()
    voiceRecordingSupportStub.mockReturnValue({
      supported: true,
      mime: VOICE_MIME,
      extension: 'webm',
    })
    startVoiceRecordingStub.mockReset()
    createObjectUrlMock.mockClear()
    revokeObjectUrlMock.mockClear()
    // jsdom implements neither blob-URL function; stub both so the preview
    // path can run and the revoke hygiene can be asserted.
    URL.createObjectURL = createObjectUrlMock
    URL.revokeObjectURL = revokeObjectUrlMock
  })

  afterEach(() => {
    // Back to the unsupported default for any later describe, and back to
    // the pristine (absent) blob-URL surface.
    voiceRecordingSupportStub.mockReturnValue({ supported: false, mime: null, extension: 'webm' })
    delete (URL as unknown as { createObjectURL?: unknown }).createObjectURL
    delete (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL
  })

  /** Clicks the mic and flushes the async capture start (the stub's
   * resolved controller attaches on a microtask). */
  async function clickMicAndFlush() {
    fireEvent.click(screen.getByRole('button', { name: MIC_ARIA }))
    await act(async () => {})
  }

  /** Starts a recording with a resolving controller and returns the stub.
   * `roomOverrides` lets a test shape the conversation (e.g. a roster peer
   * so the preset dialog's send gate opens). */
  async function startRecording(
    onPendingVoiceFile?: (file: File) => void,
    clip = {
      blob: new Blob(['voice-clip-bytes'], { type: VOICE_MIME }),
      mime: VOICE_MIME,
      durationMs: 12000,
    },
    roomOverrides: Partial<Room> = {},
  ) {
    const controller = makeControllerStub(clip)
    startVoiceRecordingStub.mockResolvedValue(controller)
    const view = render(
      <ChatInput room={makeRoom(roomOverrides)} onPendingVoiceFile={onPendingVoiceFile} />,
    )
    await clickMicAndFlush()
    return { controller, view, clip }
  }

  /** Issue #391 (task 3) — drives a take to the preview bar and presses the
   * preview's Send, landing the composer in the preset-dialog flow (the
   * hand-off state set, the dialog open preloaded). */
  async function reachPresetDialog(clip?: {
    blob: Blob
    mime: string
    durationMs: number
  }): Promise<void> {
    await startRecording(undefined, clip)
    fireEvent.click(screen.getByRole('button', { name: en['voice.stop'] }))
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: en['voice.send'] }))
  }

  it('renders the mic beside the attach entry when the probe reports support (attach recipe)', () => {
    render(<ChatInput room={makeRoom()} />)

    const mic = screen.getByRole('button', { name: MIC_ARIA })
    expect(mic).toHaveAttribute('title', MIC_ARIA)
    expect(mic).toHaveTextContent('') // icon-only since #349
    expect(mic.querySelector('svg')).not.toBeNull()
    expect(mic).toHaveClass('min-h-10', 'inline-flex', 'items-center', 'hover:bg-bg', 'rounded-lg') // ACTION_AREA (audit A5) + quiet ghost (#425)
    expect(mic).toBeEnabled()
  })

  it('probes once per mount, never per render (the probe is static per session)', () => {
    const view = render(<ChatInput room={makeRoom()} />)
    expect(voiceRecordingSupportStub).toHaveBeenCalledTimes(1)

    view.rerender(<ChatInput room={makeRoom({ unread: 3 })} />)
    expect(voiceRecordingSupportStub).toHaveBeenCalledTimes(1)
  })

  it('hides the mic on a manual DM channel (the attach gate — no recording possible)', () => {
    render(<ChatInput dm={{ peerId: 'manual:abc', available: true, manual: true }} />)

    expect(screen.queryByRole('button', { name: MIC_ARIA })).toBeNull()
    expect(startVoiceRecordingStub).not.toHaveBeenCalled()
  })

  it('hides the mic when the probe reports unsupported', () => {
    voiceRecordingSupportStub.mockReturnValue({ supported: false, mime: null, extension: 'webm' })
    render(<ChatInput room={makeRoom()} />)

    expect(screen.queryByRole('button', { name: MIC_ARIA })).toBeNull()
  })

  it('hard-blocks the mic with the composer on a disconnected DM peer (the attach rationale)', () => {
    render(<ChatInput dm={{ peerId: 'peer-9', available: false }} />)

    expect(screen.getByRole('button', { name: MIC_ARIA })).toBeDisabled()
  })

  it('records, previews and hands the File to the task-3 seam on Send', async () => {
    const onPendingVoiceFile = vi.fn()
    const { controller, clip } = await startRecording(onPendingVoiceFile)
    const blobSize = clip.blob.size

    // The recording bar replaces the composer: timer present, textarea gone, consistent card frame.
    expect(startVoiceRecordingStub).toHaveBeenCalledTimes(1)
    const recordingBar = screen.getByRole('group', { name: en['voice.recordingTitle'] })
    expect(recordingBar).toBeInTheDocument()
    expect(recordingBar).toHaveClass('rounded-xl', 'border', 'border-border-strong', 'bg-bg', 'px-3', 'py-2')
    expect(screen.queryByLabelText('Write a message')).toBeNull()
    expect(screen.getByText('0:00')).toBeInTheDocument()
    expect(screen.getByText(en['voice.capNote'])).toBeInTheDocument()

    // The single 1 s cadence drives the visible timer.
    await act(async () => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.getByText('0:02')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: en['voice.stop'] }))
    await act(async () => {})
    expect(controller.stop).toHaveBeenCalledTimes(1)

    // The preview bar: audio from a temporary object URL, duration shown, consistent card frame.
    expect(createObjectUrlMock).toHaveBeenCalledWith(clip.blob)
    const previewBar = screen.getByRole('group', { name: en['voice.previewTitle'] })
    expect(previewBar).toBeInTheDocument()
    expect(previewBar).toHaveClass('rounded-xl', 'border', 'border-border-strong', 'bg-bg', 'px-3', 'py-2')
    const audio = screen.getByLabelText(en['voice.durationAria'].replace('{duration}', '0:12'))
    expect(audio.tagName).toBe('AUDIO')
    expect(audio).toHaveAttribute('src', 'blob:voice-mock')
    expect(screen.getByText('0:12')).toBeInTheDocument()

    // Send: the File lands in the hand-off state with the REAL
    // voiceNoteFilename naming (kept via importOriginal), the stub mime and
    // the blob size — then the composer rests.
    fireEvent.click(screen.getByRole('button', { name: en['voice.send'] }))
    expect(onPendingVoiceFile).toHaveBeenCalledTimes(1)
    const file = onPendingVoiceFile.mock.calls[0]?.[0] as File
    expect(file.name).toMatch(/^gritos-voice-\d{8}-\d{6}\.webm$/)
    expect(file.type).toBe(VOICE_MIME)
    expect(file.size).toBe(blobSize) // the File wraps the clip blob's bytes
    expect(screen.queryByRole('group', { name: en['voice.previewTitle'] })).toBeNull()
    expect(screen.getByLabelText('Write a message')).toBeInTheDocument()

    // URL hygiene: the temporary object URL was revoked exactly once, at
    // the moment the preview bar closed.
    expect(revokeObjectUrlMock).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrlMock).toHaveBeenCalledWith('blob:voice-mock')
  })

  it('announces the running duration politely every ~15 s, never per tick', async () => {
    await startRecording()

    await act(async () => {
      vi.advanceTimersByTime(5000)
    })
    expect(screen.queryByText('Recording, 0:05')).not.toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(10000)
    })
    // 15 s: the sr-only polite region speaks (mm:ss interpolated).
    expect(screen.getByText('Recording, 0:15')).toBeInTheDocument()

    await act(async () => {
      vi.advanceTimersByTime(1000)
    })
    // 16 s: no per-tick announcement spam; the visible timer keeps counting.
    expect(screen.queryByText('Recording, 0:16')).not.toBeInTheDocument()
    expect(screen.getByText('0:16')).toBeInTheDocument()
  })

  it('Cancel during recording discards: controller.cancel called, no preview, no clip', async () => {
    const onPendingVoiceFile = vi.fn()
    const { controller } = await startRecording(onPendingVoiceFile)

    fireEvent.click(screen.getByRole('button', { name: en['voice.cancel'] }))

    expect(controller.cancel).toHaveBeenCalledTimes(1)
    expect(controller.stop).not.toHaveBeenCalled()
    expect(onPendingVoiceFile).not.toHaveBeenCalled()
    expect(createObjectUrlMock).not.toHaveBeenCalled()
    // Back to rest: the composer is back with the mic beside the attach.
    expect(screen.getByLabelText('Write a message')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: en['voice.recordingTitle'] })).toBeNull()
    expect(screen.getByRole('button', { name: MIC_ARIA })).toBeInTheDocument()
  })

  it('Re-record from the preview revokes the URL and discards to rest (never straight into a new take)', async () => {
    const onPendingVoiceFile = vi.fn()
    await startRecording(onPendingVoiceFile)

    fireEvent.click(screen.getByRole('button', { name: en['voice.stop'] }))
    await act(async () => {})
    expect(screen.getByRole('group', { name: en['voice.previewTitle'] })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: en['voice.rerecord'] }))

    expect(revokeObjectUrlMock).toHaveBeenCalledTimes(1)
    expect(revokeObjectUrlMock).toHaveBeenCalledWith('blob:voice-mock')
    expect(onPendingVoiceFile).not.toHaveBeenCalled()
    // Rest, not a live recording: the mic re-opens only on a fresh gesture.
    expect(screen.getByLabelText('Write a message')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: en['voice.recordingTitle'] })).toBeNull()
    expect(startVoiceRecordingStub).toHaveBeenCalledTimes(1)
  })

  it('Discard from the preview also revokes the URL and returns to rest', async () => {
    const onPendingVoiceFile = vi.fn()
    await startRecording(onPendingVoiceFile)

    fireEvent.click(screen.getByRole('button', { name: en['voice.stop'] }))
    await act(async () => {})

    fireEvent.click(screen.getByRole('button', { name: en['voice.discard'] }))

    expect(revokeObjectUrlMock).toHaveBeenCalledTimes(1)
    expect(onPendingVoiceFile).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Write a message')).toBeInTheDocument()
  })

  it('the cap auto-stop transitions to the preview with the honest cap marker', async () => {
    const { controller } = await startRecording()
    expect(screen.queryByText(en['voice.autoStopped'])).not.toBeInTheDocument()

    await act(async () => {
      controller.onAutoStop?.()
    })

    // The clip still completes through the single stop() channel.
    expect(controller.stop).toHaveBeenCalledTimes(1)
    expect(screen.getByText(en['voice.autoStopped'])).toBeInTheDocument()
    // The marker REPLACED the plain preview heading, not stacked on it.
    expect(screen.queryByText(en['voice.previewTitle'])).not.toBeInTheDocument()
    const audio = screen.getByLabelText(en['voice.durationAria'].replace('{duration}', '0:12'))
    expect(audio.tagName).toBe('AUDIO')
  })

  it('cancels the live recorder on a conversation switch (no leaked mic)', async () => {
    const { controller, view } = await startRecording()
    expect(screen.getByRole('group', { name: en['voice.recordingTitle'] })).toBeInTheDocument()

    view.rerender(<ChatInput room={makeRoom({ id: 'room-2' })} />)

    expect(controller.cancel).toHaveBeenCalledTimes(1)
    await act(async () => {})
    // The new conversation rests: the mic is available again, no bar.
    expect(screen.getByRole('button', { name: MIC_ARIA })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: en['voice.recordingTitle'] })).toBeNull()
  })

  it('cancels the live recorder on unmount too', async () => {
    const { controller, view } = await startRecording()

    view.unmount()

    expect(controller.cancel).toHaveBeenCalledTimes(1)
  })

  it('phrases a rejected mic start honestly and returns to rest', async () => {
    startVoiceRecordingStub.mockRejectedValue(new Error('NotAllowedError: permission denied'))
    render(<ChatInput room={makeRoom()} />)

    await clickMicAndFlush()

    // The raw getUserMedia rejection is never shown; the composer's own
    // honest line renders in the status slot and the composer never left.
    expect(screen.getByRole('status')).toHaveTextContent(en['voice.startFailed'])
    expect(screen.getByLabelText('Write a message')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: en['voice.recordingTitle'] })).toBeNull()
    expect(createObjectUrlMock).not.toHaveBeenCalled()
  })

  // -----------------------------------------------------------------------
  // Issue #391 (task 3) — the hand-off into the pre-send dialog: the
  // preview's Send opens the SAME FileSendDialog the attach flow uses,
  // preloaded with the clip (`presetFile` — the picker hidden, everything
  // else the standard consent flow). Cancel discards the hand-off; a send
  // flows through the engine seam with the SAME File; and the manual-DM
  // render guard keeps the preset dialog impossible on a trackerless
  // channel (the mic is hidden there — task 2's pin — so the state can
  // never be set; the guard pins it even when set out of band).
  // -----------------------------------------------------------------------

  it('preview Send opens the pre-send dialog preloaded with the clip (no picker)', async () => {
    const onPendingVoiceFile = vi.fn()
    const { clip } = await startRecording(onPendingVoiceFile)

    fireEvent.click(screen.getByRole('button', { name: en['voice.stop'] }))
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: en['voice.send'] }))

    // The standard file dialog, preloaded: the meta line names the clip
    // with the real voiceNoteFilename scheme and the stub mime.
    expect(screen.getByRole('dialog', { name: FILE_DIALOG_LABEL })).toBeInTheDocument()
    const meta = screen.getByTestId('file-meta-line')
    expect(meta).toHaveTextContent(/^gritos-voice-\d{8}-\d{6}\.webm/)
    expect(meta).toHaveTextContent(VOICE_MIME)
    expect(meta).toHaveTextContent(String(clip.blob.size))
    // NO picker: a preset dialog must not invite replacing the recorded
    // take with a random file.
    expect(screen.queryByLabelText(FILE_PICK_LABEL)).not.toBeInTheDocument()
    // The composer returned to rest behind the dialog (the preview bar is
    // gone and its URL hygiene already ran), the draft text intact.
    expect(screen.queryByRole('group', { name: en['voice.previewTitle'] })).toBeNull()
    expect(screen.getByLabelText('Write a message')).toBeInTheDocument()
    // The observer still mirrors the atomic hand-off write.
    expect(onPendingVoiceFile).toHaveBeenCalledTimes(1)
  })

  it('preset-dialog Cancel clears the hand-off: dialog closed, composer at rest, nothing sent', async () => {
    await reachPresetDialog()
    expect(screen.getByRole('dialog', { name: FILE_DIALOG_LABEL })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: FILE_CANCEL_BUTTON }))

    // The dialog's open state IS the hand-off state (open derives from
    // `pendingVoiceFile`), so closing here pins the clear; the composer is
    // back at rest and the engine seam never saw the clip.
    expect(screen.queryByRole('dialog', { name: FILE_DIALOG_LABEL })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Write a message')).toBeInTheDocument()
    expect(sendRoomFileStub).not.toHaveBeenCalled()
  })

  it('the render guard: a set hand-off never renders the preset dialog on a manual DM', async () => {
    // Drive the hand-off as far as the open dialog in room mode, then
    // switch the SAME composer instance to a manual DM channel while the
    // hand-off state is still set: the mic is hidden there (task 2's pin),
    // and the render guard must keep the preset dialog closed too — a
    // manual channel has no file host to send through.
    const { view } = await startRecording()
    fireEvent.click(screen.getByRole('button', { name: en['voice.stop'] }))
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: en['voice.send'] }))
    expect(screen.getByRole('dialog', { name: FILE_DIALOG_LABEL })).toBeInTheDocument()

    view.rerender(<ChatInput dm={{ peerId: 'manual:abc', available: true, manual: true }} />)

    expect(screen.queryByRole('dialog', { name: FILE_DIALOG_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: MIC_ARIA })).toBeNull()
    expect(screen.queryByRole('button', { name: en['files.attachLabel'] })).toBeNull()
  })

  it('end to end: preview Send → dialog Send hands the SAME clip File to the engine seam', async () => {
    const clip = {
      blob: new Blob(['voice-clip-bytes'], { type: VOICE_MIME }),
      mime: VOICE_MIME,
      durationMs: 12000,
    }
    // A roster peer so the room dialog's send gate opens.
    await startRecording(undefined, clip, { peers: [ROSTER_PEERS[0]] })

    fireEvent.click(screen.getByRole('button', { name: en['voice.stop'] }))
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: en['voice.send'] }))
    expect(screen.getByRole('dialog', { name: FILE_DIALOG_LABEL })).toBeInTheDocument()

    // The dialog's Send rides the SAME onSend seam as the attach flow: the
    // engine receives the clip's exact File (name scheme, mime, bytes) and
    // the receiver experience stays the byte-for-byte standard consent flow.
    fireEvent.click(screen.getByRole('button', { name: FILE_SEND_BUTTON }))
    await act(async () => {})

    expect(sendRoomFileStub).toHaveBeenCalledTimes(1)
    const [roomId, peerId, file] = sendRoomFileStub.mock.calls[0]
    expect(roomId).toBe('room-1')
    expect(peerId).toBe('peer-1')
    expect(file.name).toMatch(/^gritos-voice-\d{8}-\d{6}\.webm$/)
    expect(file.type).toBe(VOICE_MIME)
    expect(file.size).toBe(clip.blob.size)
    // The ok outcome closes the dialog through the same seam; rest again.
    expect(screen.queryByRole('dialog', { name: FILE_DIALOG_LABEL })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Write a message')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Issue #388 (task 2) — the composer's reply preview chip: when MessageItem's
// Reply affordances arm the memory-only useUiStore session field, a note
// rides ABOVE the composer input showing the target's nick and a single-line
// plain-text excerpt (never markdown), with the FULL «Replying to <nick>:
// <excerpt>» context as its accessible name. ✕ and the composer's Escape
// cancel (Escape layers: an open slash/mention popup owns it first); a
// conversation switch or unmount clears (task 3 wires the send-clear). The
// storage pin for the armed state lives in tests/persistence.test.ts (the
// persistence-pin mold).
// ---------------------------------------------------------------------------

describe('ChatInput reply chip (issue #388, task 2)', () => {
  beforeEach(() => {
    useUiStore.getState().clearReply()
  })

  it('renders the armed target above the composer with author, excerpt and the full-context a11y name', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola mundo' })
    render(<ChatInput room={makeRoom()} />)

    const chip = screen.getByRole('note', { name: 'Replying to luna-cauta: hola mundo' })
    expect(chip).toHaveTextContent('luna-cauta')
    expect(chip).toHaveTextContent('hola mundo')
    // One line, CSS-truncated (the stored excerpt is already wire-capped at
    // arm time — MessageItem slices to REPLY_EXCERPT_MAX_LENGTH).
    const textLine = chip.querySelector('.truncate')
    expect(textLine).not.toBeNull()
    expect(textLine).toHaveTextContent('hola mundo')
  })

  it('never renders markdown: the excerpt stays literal plain text', () => {
    useUiStore
      .getState()
      .armReply({ id: 'm0', authorNick: 'zorro-bravo', excerpt: '**bold** and `code`' })
    render(<ChatInput room={makeRoom()} />)

    const chip = screen.getByRole('note', { name: 'Replying to zorro-bravo: **bold** and `code`' })
    expect(chip.querySelector('strong')).toBeNull()
    expect(chip.querySelector('code')).toBeNull()
    expect(chip).toHaveTextContent('**bold** and `code`')
  })

  it('the ✕ cancels: the store seam clears and the chip unmounts', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput room={makeRoom()} />)

    fireEvent.click(screen.getByRole('button', { name: en['common.replyChipDismiss'] }))

    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
  })

  it('Escape in the composer cancels the armed reply (the draft text survives)', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'borrador' } })

    fireEvent.keyDown(textarea(), { key: 'Escape' })

    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
    expect(textarea().value).toBe('borrador')
  })

  it('an open popup layer owns Escape first; the chip cancels on the NEXT Escape', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/' } })
    expect(screen.getByRole('listbox', { name: SLASH_POPUP_LABEL })).toBeInTheDocument()

    // First Escape: the slash popup's dismissal — the inner layer wins and
    // the armed reply survives.
    fireEvent.keyDown(textarea(), { key: 'Escape' })
    expect(screen.queryByRole('listbox', { name: SLASH_POPUP_LABEL })).not.toBeInTheDocument()
    expect(useUiStore.getState().replyTarget).not.toBeNull()

    // Second Escape: the chip cancels.
    fireEvent.keyDown(textarea(), { key: 'Escape' })
    expect(useUiStore.getState().replyTarget).toBeNull()
  })

  it('a conversation switch clears the armed target', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    const view = render(<ChatInput room={makeRoom({ id: 'room-1' })} />)
    expect(screen.getByRole('note', { name: /Replying to/ })).toBeInTheDocument()

    view.rerender(<ChatInput room={makeRoom({ id: 'room-2' })} />)

    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
  })

  it('unmounting the composer clears the armed target too', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    const view = render(<ChatInput room={makeRoom()} />)
    expect(screen.getByRole('note', { name: /Replying to/ })).toBeInTheDocument()

    view.unmount()

    expect(useUiStore.getState().replyTarget).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Issue #388 (task 3) — the send path stamps the armed reply and disarms.
// The composer's ONE send path (sendText) serves the plain submit AND the
// executor's send-chat directives (/me, the '\/' escape hatch), so a reply
// armed for a /me rides for free — the three fields go through the
// useRoomManager.sendChat opts (the seam the TTL pick rides; the executor
// stays reply-blind, no SlashExecutorContext member needed). The manager
// stamps the envelope and mirrors the echo (pinned at the manager level in
// tests/roomManager.test.ts, queued path included); the disarm follows the
// send attempt — the point where the draft clears — so a queued send
// disarms too (its row keeps the fields), and refusals (empty text, unknown
// verb, over-cap) leave the target armed exactly as they leave the draft.
// ---------------------------------------------------------------------------

describe('ChatInput reply send (issue #388, task 3)', () => {
  beforeEach(() => {
    vi.useRealTimers()
    useUiStore.getState().clearReply()
  })

  afterEach(() => {
    if (useUiStore.getState().replyTarget !== null) useUiStore.getState().clearReply()
  })

  it('an armed reply stamps the three fields on the send seam and closes the chip', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola mundo' })
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'respuesta' } })

    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(sendChat).toHaveBeenCalledWith('room-1', 'respuesta', undefined, {
      replyTo: 'm0',
      replyExcerpt: 'hola mundo',
      replyAuthor: 'luna-cauta',
    })
    // Draft-clear == reply-clear: the chip closes with the send, the store
    // seam disarmed.
    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
    expect(textarea().value).toBe('')
  })

  it('the next send after a reply carries no reply fields (disarmed)', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: 'con cita' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendChat).toHaveBeenCalledTimes(1)

    fireEvent.change(textarea(), { target: { value: 'sin cita' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    // The exact two-argument form — the byte-identical no-reply pin.
    expect(sendChat).toHaveBeenNthCalledWith(2, 'room-1', 'sin cita')
  })

  it('a send with empty text while armed refuses and does NOT disarm', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput room={makeRoom()} />)

    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(sendChat).not.toHaveBeenCalled()
    expect(useUiStore.getState().replyTarget).not.toBeNull()
    expect(screen.getByRole('note', { name: /Replying to/ })).toBeInTheDocument()
  })

  it('a queued send (searching room) stamps the fields and disarms too', () => {
    // The manager parks the ALREADY-STAMPED envelope in pendingChats and
    // the queued echo row keeps its reply fields (pinned with the store row
    // in tests/roomManager.test.ts); the composer still returns to rest.
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput room={makeRoom({ status: 'searching' })} />)
    fireEvent.change(textarea(), { target: { value: 'en cola' } })

    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(sendChat).toHaveBeenCalledWith('room-1', 'en cola', undefined, {
      replyTo: 'm0',
      replyExcerpt: 'hola',
      replyAuthor: 'luna-cauta',
    })
    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
  })

  it('a conversation switch mid-armed leaves no stale fields on the new conversation send', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    const view = render(<ChatInput room={makeRoom({ id: 'room-1' })} />)
    expect(screen.getByRole('note', { name: /Replying to/ })).toBeInTheDocument()

    view.rerender(<ChatInput room={makeRoom({ id: 'room-2' })} />)
    expect(useUiStore.getState().replyTarget).toBeNull() // the switch cleared it

    fireEvent.change(textarea(), { target: { value: 'nueva sala' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    // The exact two-argument form to room-2: no stale fields rode over.
    expect(sendChat).toHaveBeenCalledWith('room-2', 'nueva sala')
  })

  it('/me with an armed reply rides the fields through the SAME send path', async () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput room={makeRoom()} />)
    fireEvent.change(textarea(), { target: { value: '/me saluda' } })

    // The Enter dispatch and the executor's microtask (sendText + the
    // clearReply store write) flush inside ONE act scope — the disarm's
    // re-render must not land outside act (the react act-environment warning).
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' })
    })
    await flushExecutor()

    // The directive resolved to the shared sendText call: isAction AND the
    // reply fields ride the one opts object.
    expect(sendChat).toHaveBeenCalledWith('room-1', 'saluda', undefined, {
      isAction: true,
      replyTo: 'm0',
      replyExcerpt: 'hola',
      replyAuthor: 'luna-cauta',
    })
    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Issue #388 (task 4) — the DM branches stamp and disarm with the room
// branch's exact timing: every DM transport's seam (the room-backed sendDm,
// the manual sendManualDm, the signal sendGlobalDm) takes the three-field
// opts, and the chip closes on the send attempt in every conversation kind.
// The no-reply calls keep the byte-identical two/three-argument forms.
// ---------------------------------------------------------------------------

describe('ChatInput DM reply send (issue #388, task 4)', () => {
  beforeEach(() => {
    vi.useRealTimers()
    useUiStore.getState().clearReply()
  })

  afterEach(() => {
    if (useUiStore.getState().replyTarget !== null) useUiStore.getState().clearReply()
  })

  it('an armed reply stamps the three fields on the DM seam and closes the chip', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola dm' })
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    fireEvent.change(textarea(), { target: { value: 'respuesta dm' } })

    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(sendDm).toHaveBeenCalledWith('peer-9', 'respuesta dm', undefined, {
      replyTo: 'm0',
      replyExcerpt: 'hola dm',
      replyAuthor: 'luna-cauta',
    })
    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
  })

  it('a DM send with ttl and an armed reply keeps all four arguments', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    // Pick a TTL (30 s) before sending (the #349 reveal-then-change mold).
    pickTtl('30')
    fireEvent.change(textarea(), { target: { value: 'con todo' } })

    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(sendDm).toHaveBeenCalledWith('peer-9', 'con todo', 30, {
      replyTo: 'm0',
      replyExcerpt: 'hola',
      replyAuthor: 'luna-cauta',
    })
    expect(useUiStore.getState().replyTarget).toBeNull()
  })

  it('the next DM send after a reply carries no reply fields (disarmed)', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)
    fireEvent.change(textarea(), { target: { value: 'con cita' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    expect(sendDm).toHaveBeenCalledTimes(1)

    fireEvent.change(textarea(), { target: { value: 'sin cita' } })
    fireEvent.keyDown(textarea(), { key: 'Enter' })

    // The exact two-argument form — the byte-identical no-reply pin.
    expect(sendDm).toHaveBeenNthCalledWith(2, 'peer-9', 'sin cita')
  })

  it('a DM send that refuses the empty text keeps the target armed (draft parity)', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    render(<ChatInput dm={{ peerId: 'peer-9', available: true }} />)

    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(sendDm).not.toHaveBeenCalled()
    expect(useUiStore.getState().replyTarget).not.toBeNull()
  })

  it('the manual-channel branch stamps the fields on sendManualDm (the separate seam, extended identically)', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'zorro-b', excerpt: 'manual' })
    render(<ChatInput dm={{ peerId: 'manual:abc', available: true, manual: true }} />)
    fireEvent.change(textarea(), { target: { value: 'respuesta manual' } })

    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(sendManualDm).toHaveBeenCalledWith('manual:abc', 'respuesta manual', undefined, {
      replyTo: 'm0',
      replyExcerpt: 'manual',
      replyAuthor: 'zorro-b',
    })
    expect(sendDm).not.toHaveBeenCalled()
    expect(useUiStore.getState().replyTarget).toBeNull()
    expect(screen.queryByRole('note', { name: /Replying to/ })).not.toBeInTheDocument()
  })

  it('the signal-channel branch stamps the fields on sendGlobalDm', () => {
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'zorro-b', excerpt: 'global' })
    render(<ChatInput dm={{ peerId: 'fp-9', available: true, global: true }} />)
    fireEvent.change(textarea(), { target: { value: 'respuesta global' } })

    fireEvent.keyDown(textarea(), { key: 'Enter' })

    expect(sendGlobalDm).toHaveBeenCalledWith('fp-9', 'respuesta global', undefined, {
      replyTo: 'm0',
      replyExcerpt: 'global',
      replyAuthor: 'zorro-b',
    })
    expect(sendDm).not.toHaveBeenCalled()
    expect(useUiStore.getState().replyTarget).toBeNull()
  })
})
