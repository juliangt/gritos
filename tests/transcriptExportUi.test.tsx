// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { DmHeader } from '../src/components/dm/DmHeader'
import { downloadTranscript, transcriptToJson, transcriptToMarkdown } from '../src/lib/transcriptExport'
import {
  useAppStore,
  type DmChannel,
  type Message,
  type Peer,
  type Room,
} from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Issue #390 (task 2) — the header export entry's UI wiring. Task 1's
 * suites (tests/transcriptExport.test.ts) pin the formats themselves; this
 * suite pins the HAND-OFF: `lib/transcriptExport` is mocked around its real
 * implementations (the dmHeaderFingerprint importOriginal mold) so every
 * assertion reads the exact conversation the UI hands the exporter —
 * through BOTH header surfaces (AC1: room, DM and manual DM render the
 * entry), with the real `transcriptFilename` computing the download name
 * from the passed facts.
 *
 * The silent no-op decision (asked explicitly by the task): the mocked
 * module alone never exercises the REAL download guard, so one test swaps
 * the mock for the actual `downloadTranscript` (vi.importActual) under the
 * same environment stub the exporter tests used (`Blob` stubbed undefined)
 * and asserts the click neither throws noise into the DOM nor leaves an
 * anchor behind — the end-to-end degrade-quietly path, not just the wiring.
 */

// The en copy of the new keys — the exact-text contract (components and
// tests read the same strings through `t`).
const EXPORT_ARIA = 'Export the conversation'
const MARKDOWN_ACTION = 'Download as Markdown'
const JSON_ACTION = 'Download as JSON'
const MEMORY_NOTE = 'Read-only — nothing is saved until you download a file.'

vi.mock('../src/lib/transcriptExport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/transcriptExport')>()
  return {
    ...actual,
    // The builders keep their real implementations (pure serialization —
    // asserted for real content downstream); the DOM-touching download is a
    // recording no-op except where a test swaps the real one in.
    transcriptToMarkdown: vi.fn(actual.transcriptToMarkdown),
    transcriptToJson: vi.fn(actual.transcriptToJson),
    downloadTranscript: vi.fn(),
  }
})

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  useAppStore.setState(useAppStore.getInitialState())
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function peer(id: string): Peer {
  return { id, nickname: `nick-${id}`, fingerprint: null, latencyMs: null, degraded: false }
}

/** One store row (the transcriptExport.test.ts mold). */
function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 'm1',
    roomId: 'lobby',
    authorId: 'peer-a',
    authorNick: 'alice',
    text: 'hello',
    ts: new Date(2026, 0, 15, 14, 2).getTime(),
    encrypted: false,
    status: 'delivered',
    ...overrides,
  }
}

/** The chatHeaderMobile.test.tsx room mold, with a two-row feed. */
function room(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-x',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers: [peer('a'), peer('b')],
    messages: [message(), message({ id: 'm2', authorNick: 'bea', text: 'early bird' })],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    ...overrides,
  }
}

/** The dmHeaderMobile.test.tsx channel mold (the dmHeaderFingerprint one
 * minus the fingerprint — no TOFU affordances belong in these pins), with a
 * one-row dm feed. */
function channel(overrides: Partial<DmChannel> = {}): DmChannel {
  return {
    peerId: 'peer-a',
    peerNick: 'zorro-b',
    peerFingerprint: null,
    messages: [message({ roomId: 'dm:peer-a' })],
    unread: 0,
    expiredCount: 0,
    available: true,
    typing: {},
    keyChanged: false,
    verified: false,
    compat: 'compatible',
    ...overrides,
  }
}

/** Opens the export menu from the header trigger. */
function openExportMenu(): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: EXPORT_ARIA }))
  return screen.getByRole('menu', { name: EXPORT_ARIA })
}

describe('TranscriptExportButton in ChatHeader — the room hand-off (issue #390)', () => {
  it('renders the trigger in the share/QR cluster with its accessible name, icon and phone hit floor', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: EXPORT_ARIA })
    // The cluster idiom: the icon is decoration, the name/title are the
    // localized key, the menu relationship is announced, and the phone hit
    // floor rides the host's MOBILE_HIT_AREA (this cluster's own idiom).
    expect(trigger.querySelector('svg')).not.toBeNull()
    expect(trigger).toHaveAttribute('title', EXPORT_ARIA)
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveClass('max-sm:min-h-10', 'max-sm:min-w-10')
    // Placement pin: the entry sits in the trailing cluster right after the
    // QR trigger (and before the always-on ⚙), so the cluster's order is
    // share → QR → export → settings.
    expect(trigger.previousElementSibling).toBe(
      screen.getByRole('button', { name: 'Room QR code' }),
    )
    expect(screen.getByRole('button', { name: 'Settings' }).previousElementSibling).toBe(trigger)
  })

  it('the Markdown action hands the room conversation to the exporter and downloads the .md name', () => {
    const fixture = room()
    render(<ChatHeader room={fixture} onToggleSidebar={vi.fn()} />)

    const menu = openExportMenu()
    // Exactly two explicit actions under the honest subline.
    expect(screen.getByText(MEMORY_NOTE)).toBeInTheDocument()
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(2)
    fireEvent.click(within(menu).getByRole('menuitem', { name: MARKDOWN_ACTION }))

    // The hand-off: the room kind, the '#name' label, the feed VERBATIM (the
    // store array by identity — read-only over memory, AC4), a click-time
    // Date. The content then rides the real builder's output.
    expect(vi.mocked(transcriptToMarkdown)).toHaveBeenCalledTimes(1)
    const [conversation, messages, exportedAt] = vi.mocked(transcriptToMarkdown).mock.calls[0]
    expect(conversation).toEqual({ kind: 'room', label: '#lobby' })
    expect(messages).toBe(fixture.messages)
    expect(exportedAt).toBeInstanceOf(Date)
    // The real transcriptFilename (unmocked) computed the room name in.
    expect(vi.mocked(downloadTranscript)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(downloadTranscript).mock.calls[0][0]).toContain('# Gritos transcript')
    expect(vi.mocked(downloadTranscript).mock.calls[0][1]).toBe('gritos-transcript-lobby.md')
    // Firing an action closes the menu.
    expect(screen.queryByRole('menu', { name: EXPORT_ARIA })).not.toBeInTheDocument()
  })

  it('the JSON action likewise hands the same conversation and downloads the .json name', () => {
    const fixture = room()
    render(<ChatHeader room={fixture} onToggleSidebar={vi.fn()} />)

    openExportMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: JSON_ACTION }))

    expect(vi.mocked(transcriptToJson)).toHaveBeenCalledTimes(1)
    const [conversation, messages, exportedAt] = vi.mocked(transcriptToJson).mock.calls[0]
    expect(conversation).toEqual({ kind: 'room', label: '#lobby' })
    expect(messages).toBe(fixture.messages)
    expect(exportedAt).toBeInstanceOf(Date)
    expect(vi.mocked(downloadTranscript)).toHaveBeenCalledWith(expect.any(String), 'gritos-transcript-lobby.json')
    expect(vi.mocked(transcriptToMarkdown)).not.toHaveBeenCalled()
  })

  it('Escape and outside clicks dismiss without exporting; Esc hands the focus back', () => {
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)
    const trigger = screen.getByRole('button', { name: EXPORT_ARIA })

    // Esc closes, returns the focus to the trigger (the hook contract) and
    // exports nothing.
    openExportMenu()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: EXPORT_ARIA })).not.toBeInTheDocument()
    expect(document.activeElement).toBe(trigger)
    expect(vi.mocked(downloadTranscript)).not.toHaveBeenCalled()
    expect(vi.mocked(transcriptToMarkdown)).not.toHaveBeenCalled()
    expect(vi.mocked(transcriptToJson)).not.toHaveBeenCalled()

    // An outside pointer-down (the portal lives in body, so the click must
    // land beyond the menu) also dismisses, still without exporting.
    openExportMenu()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu', { name: EXPORT_ARIA })).not.toBeInTheDocument()
    expect(vi.mocked(downloadTranscript)).not.toHaveBeenCalled()
  })

  it('no entry renders without an active room (the gritos h1 branch)', () => {
    render(<ChatHeader room={null} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByRole('button', { name: EXPORT_ARIA })).not.toBeInTheDocument()
  })
})

describe('TranscriptExportButton in DmHeader — the dm/manual hand-off (issue #390)', () => {
  it('renders for a peer DM with the always-on hit floor and hands kind dm, the peer-nick label and the channel feed', () => {
    const fixture = channel()
    render(<DmHeader channel={fixture} onToggleSidebar={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: EXPORT_ARIA })
    // The DmHeader cluster idiom: HIT_AREA is always-on here (no max-sm:).
    expect(trigger).toHaveClass('inline-flex', 'min-h-10', 'min-w-10')

    openExportMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: MARKDOWN_ACTION }))

    expect(vi.mocked(transcriptToMarkdown)).toHaveBeenCalledTimes(1)
    const [conversation, messages] = vi.mocked(transcriptToMarkdown).mock.calls[0]
    expect(conversation).toEqual({ kind: 'dm', label: 'zorro-b' })
    expect(messages).toBe(fixture.messages)
    // No peer nick or fingerprint in the name — the generic dm file (the
    // real transcriptFilename computed it from kind 'dm').
    expect(vi.mocked(downloadTranscript)).toHaveBeenCalledWith(expect.any(String), 'gritos-transcript-dm.md')
  })

  it('a manual DM channel carries kind manual through the same hand-off', () => {
    const fixture = channel({ manual: true, peerId: 'manual:abc' })
    render(<DmHeader channel={fixture} onToggleSidebar={vi.fn()} />)

    openExportMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: JSON_ACTION }))

    expect(vi.mocked(transcriptToJson)).toHaveBeenCalledTimes(1)
    const [conversation, messages] = vi.mocked(transcriptToJson).mock.calls[0]
    expect(conversation).toEqual({ kind: 'manual', label: 'zorro-b' })
    expect(messages).toBe(fixture.messages)
    expect(vi.mocked(downloadTranscript)).toHaveBeenCalledWith(expect.any(String), 'gritos-transcript-dm.json')
  })

  it('no entry renders without an active channel (the gritos h1 branch)', () => {
    render(<DmHeader channel={null} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByRole('button', { name: EXPORT_ARIA })).not.toBeInTheDocument()
  })
})

describe('TranscriptExportButton — the real download path degrades quietly (issue #390)', () => {
  it('clicking an action with no Blob support silently no-ops through the real downloadTranscript', async () => {
    // The task-1 module contract, exercised through the UI: the mock swaps
    // to the ACTUAL download function for this one call, under the same
    // Blob-less environment stub the exporter tests used.
    const actual = await vi.importActual<typeof import('../src/lib/transcriptExport')>(
      '../src/lib/transcriptExport',
    )
    vi.stubGlobal('Blob', undefined)
    render(<ChatHeader room={room()} onToggleSidebar={vi.fn()} />)

    openExportMenu()
    vi.mocked(downloadTranscript).mockImplementationOnce(actual.downloadTranscript)
    fireEvent.click(screen.getByRole('menuitem', { name: MARKDOWN_ACTION }))

    // The hand-off still happened (filename from the real transcriptFilename)…
    expect(vi.mocked(downloadTranscript)).toHaveBeenCalledWith(expect.any(String), 'gritos-transcript-lobby.md')
    // …and the real guard held: no anchor was ever created or clicked, and
    // the UI kept working (the menu closed, the trigger still toggles).
    expect(document.querySelectorAll('a')).toHaveLength(0)
    expect(screen.queryByRole('menu', { name: EXPORT_ARIA })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: EXPORT_ARIA }))
    expect(screen.getByRole('menu', { name: EXPORT_ARIA })).toBeInTheDocument()
  })
})
