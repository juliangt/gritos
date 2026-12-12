// @vitest-environment jsdom
import './dom-setup'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  downloadTranscript,
  transcriptFilename,
  transcriptToJson,
  transcriptToMarkdown,
  type TranscriptConversation,
} from '../src/lib/transcriptExport'
import type { Message } from '../src/stores/useAppStore'

/**
 * Issue #390 (task 1) — the transcript exporter: the markdown line grammar
 * (plain/own/system/action rows plus the fixed-order row markers for
 * queued, unconfirmed, recovered and reactions), the header block (label,
 * honest kind note, local export timestamp, provenance line), the verbatim
 * JSON dump and its round-trip, the full filename matrix, the empty-feed
 * honesty and the silent no-op download contract (the boardExport mold).
 * Timezone-proof by construction: every fixture builds its Dates through
 * the LOCAL Date constructor, so the local getters inside the formatters
 * invert them identically in any CI timezone.
 */

/** Fixed instants (local time): 14:02 and 09:05 on 2026-01-15. */
const TS_1402 = new Date(2026, 0, 15, 14, 2).getTime()
const TS_0905 = new Date(2026, 0, 15, 9, 5).getTime()
/** The explicit export instant the functions take: 14:30 local. */
const EXPORTED_AT = new Date(2026, 0, 15, 14, 30)

const PROVENANCE_LINE =
  "This transcript was exported from Gritos' in-memory session feed; it was never stored anywhere."

const room: TranscriptConversation = { kind: 'room', id: 'lobby-derived-hash', label: '#lobby' }
const dm: TranscriptConversation = { kind: 'dm', id: 'dm:peer-fp', label: 'bob' }
const manual: TranscriptConversation = { kind: 'manual', label: 'carol' }

/** One store row (the full required shape; optional flags via overrides). */
function message(overrides: Partial<Message> = {}): Message {
  return {
    id: 'm1',
    roomId: 'lobby',
    authorId: 'peer-a',
    authorNick: 'alice',
    text: 'hello',
    ts: TS_1402,
    encrypted: false,
    status: 'delivered',
    ...overrides,
  }
}

/** The last content line of a one-message markdown transcript. */
function lastLine(text: string): string {
  const lines = text.split('\n')
  expect(lines[lines.length - 1]).toBe('')
  return lines[lines.length - 2] as string
}

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

function restoreUrlStubs(): void {
  for (const [name, descriptor] of [
    ['createObjectURL', originalCreateObjectURL],
    ['revokeObjectURL', originalRevokeObjectURL],
  ] as const) {
    if (descriptor === undefined) {
      Reflect.deleteProperty(URL, name)
    } else {
      Object.defineProperty(URL, name, descriptor)
    }
  }
}

/** Installs the download plumbing stubs (the boardExport mold, minus the
 * canvas): records the created Blob per object URL and the clicked anchors. */
function installDownloadStubs(): {
  clicked: HTMLAnchorElement[]
  blobs: Blob[]
  createObjectURL: Mock
  revokeObjectURL: Mock
} {
  const blobs: Blob[] = []
  const createdUrl = 'blob:transcript'
  const createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob)
    return createdUrl
  })
  const revokeObjectURL = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', {
    value: createObjectURL,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: revokeObjectURL,
    configurable: true,
    writable: true,
  })
  const clicked: HTMLAnchorElement[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push(this)
  })
  return { clicked, blobs, createObjectURL, revokeObjectURL }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  restoreUrlStubs()
})

describe('transcriptToMarkdown — header block (issue #390)', () => {
  it('opens with the app name, the room label with its kind, the local export timestamp and the provenance line', () => {
    const doc = transcriptToMarkdown(room, [], EXPORTED_AT)
    const lines = doc.split('\n')
    expect(lines[0]).toBe('# Gritos transcript')
    expect(lines[2]).toBe('Conversation: #lobby (room)')
    // Local clock digits (the feed's own discipline), not UTC ISO — the
    // explicit "(local time)" note keeps them unambiguous in a file.
    expect(lines[3]).toBe('Exported: 2026-01-15 14:30 (local time)')
    expect(lines[5]).toBe(PROVENANCE_LINE)
    expect(lines[7]).toBe('---')
  })

  it('notes the DM and manual-DM kinds honestly next to the peer nick label', () => {
    const dmDoc = transcriptToMarkdown(dm, [], EXPORTED_AT)
    expect(dmDoc).toContain('Conversation: bob (direct message)')
    const manualDoc = transcriptToMarkdown(manual, [], EXPORTED_AT)
    expect(manualDoc).toContain('Conversation: carol (manual direct message)')
  })

  it('ends with a trailing newline', () => {
    expect(transcriptToMarkdown(room, [], EXPORTED_AT).endsWith('\n')).toBe(true)
  })
})

describe('transcriptToMarkdown — message line formats', () => {
  it("renders a plain peer message as [HH:MM] **nick**: text with zero-padded local clock digits", () => {
    const doc = transcriptToMarkdown(
      room,
      [
        message({ ts: TS_1402 }),
        message({ id: 'm2', authorNick: 'bea', text: 'early bird', ts: TS_0905 }),
      ],
      EXPORTED_AT,
    )
    const lines = doc.split('\n')
    expect(lines[8]).toBe('[14:02] **alice**: hello')
    expect(lines[9]).toBe('[09:05] **bea**: early bird')
  })

  it("marks own messages with the (you) suffix on the nick (authorId === 'self')", () => {
    const doc = transcriptToMarkdown(
      room,
      [message({ authorId: 'self', authorNick: 'jules', text: 'hi there' })],
      EXPORTED_AT,
    )
    expect(lastLine(doc)).toBe('[14:02] **jules** (you): hi there')
  })

  it('renders system lines italic, text verbatim', () => {
    const doc = transcriptToMarkdown(
      room,
      [message({ authorId: 'system', authorNick: 'system', kind: 'system', text: 'alice joined' })],
      EXPORTED_AT,
    )
    expect(lastLine(doc)).toBe('[14:02] *alice joined*')
  })

  it('renders /me actions as italic *nick text*, the (you) marker right after the phrase', () => {
    const doc = transcriptToMarkdown(
      room,
      [
        message({ isAction: true, text: 'waves' }),
        message({
          id: 'm2',
          authorId: 'self',
          authorNick: 'jules',
          isAction: true,
          text: 'dances',
        }),
      ],
      EXPORTED_AT,
    )
    const lines = doc.split('\n')
    expect(lines[8]).toBe('[14:02] *alice waves*')
    expect(lines[9]).toBe('[14:02] *jules dances* (you)')
  })

  it('appends aggregated reactions in whitelist order, one group per emoji', () => {
    const doc = transcriptToMarkdown(
      room,
      [
        message({
          reactions: { '👍': ['peer-1', 'peer-2'], '🎉': ['peer-3'] },
        }),
        message({ id: 'm2', reactions: { '❤️': ['peer-1'] } }),
      ],
      EXPORTED_AT,
    )
    const lines = doc.split('\n')
    expect(lines[8]).toBe('[14:02] **alice**: hello (👍 ×2) (🎉)')
    // A single reactor renders bare, without a ×1.
    expect(lines[9]).toBe('[14:02] **alice**: hello (❤️)')
  })

  it("marks queued rows (queued) while the status is not 'delivered'", () => {
    const doc = transcriptToMarkdown(
      room,
      [
        message({ queued: true, status: 'sent' }),
        message({ id: 'm2', queued: true }), // delivered wins over the stale flag
      ],
      EXPORTED_AT,
    )
    const lines = doc.split('\n')
    expect(lines[8]).toBe('[14:02] **alice**: hello (queued)')
    expect(lines[9]).toBe('[14:02] **alice**: hello')
  })

  it("marks unconfirmed DM receipts (not confirmed) with the renderer's delivered-wins and dm-only guards", () => {
    const doc = transcriptToMarkdown(
      dm,
      [
        message({ roomId: 'dm:peer-fp', status: 'sent', receiptUnconfirmed: true }),
        message({ id: 'm2', roomId: 'dm:peer-fp', receiptUnconfirmed: true }),
        message({ id: 'm3', roomId: 'lobby', status: 'sent', receiptUnconfirmed: true }),
      ],
      EXPORTED_AT,
    )
    const lines = doc.split('\n')
    expect(lines[8]).toBe('[14:02] **alice**: hello (not confirmed)')
    // delivered wins over the stale flag…
    expect(lines[9]).toBe('[14:02] **alice**: hello')
    // …and the cue stays dm-only, exactly like MessageItem's receipt slot.
    expect(lines[10]).toBe('[14:02] **alice**: hello')
  })

  it('marks recovered rows (recovered) and stacks the markers in the fixed order', () => {
    const doc = transcriptToMarkdown(
      room,
      [message({ recovered: true })],
      EXPORTED_AT,
    )
    expect(lastLine(doc)).toBe('[14:02] **alice**: hello (recovered)')

    const stacked = transcriptToMarkdown(
      room,
      [
        message({
          queued: true,
          status: 'sent',
          recovered: true,
          reactions: { '👍': ['peer-1', 'peer-2'] },
        }),
      ],
      EXPORTED_AT,
    )
    // Receipt states, then provenance, then reactions — the documented order.
    expect(lastLine(stacked)).toBe('[14:02] **alice**: hello (queued) (recovered) (👍 ×2)')
  })

  it('gives sealed rows NO marker — the md shape is unchanged by issue #405 (AC5)', () => {
    // The lock badge lives in the live feed only; the markdown line for a
    // sealed row is byte-identical to the pre-#405 shape (the conversation
    // header — DM or keyed room — already carries the encryption fact).
    const sealedRow = transcriptToMarkdown(
      room,
      [message({ sealed: true })],
      EXPORTED_AT,
    )
    expect(lastLine(sealedRow)).toBe('[14:02] **alice**: hello')

    // Sealed adds nothing to the marker stack either — the fixed order is
    // untouched by the new flag.
    const stacked = transcriptToMarkdown(
      room,
      [
        message({
          sealed: true,
          queued: true,
          status: 'sent',
          recovered: true,
          reactions: { '👍': ['peer-1'] },
        }),
      ],
      EXPORTED_AT,
    )
    expect(lastLine(stacked)).toBe('[14:02] **alice**: hello (queued) (recovered) (👍)')
    expect(stacked).not.toContain('sealed')
    expect(stacked).not.toContain('encrypted')
  })

  it('gives a bare in-flight sent status NO marker (the transient ✓ is not a wording state)', () => {
    const doc = transcriptToMarkdown(room, [message({ status: 'sent' })], EXPORTED_AT)
    expect(lastLine(doc)).toBe('[14:02] **alice**: hello')
  })

  it('emits an empty feed as the header block alone — honest empty, never a crash', () => {
    const doc = transcriptToMarkdown(room, [], EXPORTED_AT)
    const lines = doc.split('\n')
    expect(lines).toHaveLength(9) // 8 header lines + the trailing '' of the final \n
    expect(lines[7]).toBe('---')
    expect(doc).not.toContain('**alice**')
  })
})

describe('transcriptToJson — the verbatim structured dump', () => {
  it('carries exactly the app/exportedAt/conversation/messages top-level keys', () => {
    const json = transcriptToJson(room, [message()], EXPORTED_AT)
    const parsed = JSON.parse(json) as Record<string, unknown>
    expect(Object.keys(parsed)).toEqual(['app', 'exportedAt', 'conversation', 'messages'])
    expect(parsed['app']).toBe('gritos')
    expect(parsed['exportedAt']).toBe(EXPORTED_AT.toISOString())
  })

  it('keeps conversation kind/id/label verbatim, omitting the id when absent', () => {
    const withId = JSON.parse(transcriptToJson(room, [], EXPORTED_AT)) as {
      conversation: Record<string, unknown>
    }
    expect(Object.keys(withId['conversation'] as object)).toEqual(['kind', 'id', 'label'])
    expect(withId['conversation']).toEqual({ kind: 'room', id: 'lobby-derived-hash', label: '#lobby' })

    const withoutId = JSON.parse(transcriptToJson(manual, [], EXPORTED_AT)) as {
      conversation: Record<string, unknown>
    }
    expect(Object.keys(withoutId['conversation'] as object)).toEqual(['kind', 'label'])
    expect(withoutId['conversation']).toEqual({ kind: 'manual', label: 'carol' })
  })

  it('round-trips: the parsed messages deep-equal the input rows, every store field verbatim', () => {
    const rows: Message[] = [
      message({
        kind: 'user',
        expiresAt: TS_1402 + 60_000,
        reactions: { '👍': ['peer-1'], '🎉': ['peer-2', 'peer-3'] },
        isAction: false,
        recovered: false,
        queued: false,
        receiptUnconfirmed: false,
        sealed: true,
      }),
      message({
        id: 'm2',
        roomId: 'dm:peer-fp',
        authorId: 'self',
        authorNick: 'jules',
        text: 'line one\nline two **bold**',
        encrypted: true,
        status: 'sent',
        kind: 'system',
        isAction: true,
        recovered: true,
        queued: true,
        receiptUnconfirmed: true,
      }),
    ]
    const json = transcriptToJson(dm, rows, EXPORTED_AT)
    expect(json.endsWith('\n')).toBe(true)
    const parsed = JSON.parse(json) as { messages: Message[] }
    expect(parsed.messages).toStrictEqual(rows)
  })

  it('carries sealed verbatim (issue #405): flagged rows true, unmarked rows absent', () => {
    const rows: Message[] = [message({ sealed: true }), message({ id: 'm2' })]
    const parsed = JSON.parse(transcriptToJson(room, rows, EXPORTED_AT)) as {
      messages: Array<Record<string, unknown>>
    }
    expect(parsed.messages[0]?.['sealed']).toBe(true)
    // The verbatim dump never synthesizes the flag: a public-room row's
    // absence survives the round trip (the honest "not sealed" signal).
    expect('sealed' in (parsed.messages[1] ?? {})).toBe(false)
  })
})

describe('transcriptFilename — the full room/dm/manual × md/json matrix', () => {
  it('names room transcripts after the RF-02 room name (filesystem-safe)', () => {
    expect(transcriptFilename('room', 'lobby', 'md')).toBe('gritos-transcript-lobby.md')
    expect(transcriptFilename('room', 'team_alpha-1', 'json')).toBe(
      'gritos-transcript-team_alpha-1.json',
    )
  })

  it('keeps peer fingerprints and nicks out of dm and manual filenames — the generic dm name', () => {
    expect(transcriptFilename('dm', null, 'md')).toBe('gritos-transcript-dm.md')
    expect(transcriptFilename('dm', 'bob', 'json')).toBe('gritos-transcript-dm.json')
    expect(transcriptFilename('manual', null, 'md')).toBe('gritos-transcript-dm.md')
    expect(transcriptFilename('manual', 'carol', 'json')).toBe('gritos-transcript-dm.json')
  })

  it('degrades a missing/empty room name to the plain name (the qrSetupPngFilename rule)', () => {
    expect(transcriptFilename('room', null, 'md')).toBe('gritos-transcript.md')
    expect(transcriptFilename('room', '', 'json')).toBe('gritos-transcript.json')
  })
})

describe('downloadTranscript — the boardExport plumbing, silent no-op contract', () => {
  it('blobs the content, fires the <a download> click on an object URL and revokes it', async () => {
    const { clicked, blobs, createObjectURL, revokeObjectURL } = installDownloadStubs()

    downloadTranscript('[14:02] **alice**: hello', 'gritos-transcript-lobby.md')

    expect(clicked).toHaveLength(1)
    const anchor = clicked[0]
    expect(anchor?.download).toBe('gritos-transcript-lobby.md')
    expect(anchor?.href).toBe('blob:transcript')
    // Appended for the click, removed right after, URL revoked.
    expect(anchor?.parentElement).toBeNull()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:transcript')
    // Markdown rides the text/markdown mime; the bytes are the exact content.
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(blobs[0]?.type).toBe('text/markdown;charset=utf-8')
    expect(await blobs[0]?.text()).toBe('[14:02] **alice**: hello')
  })

  it('rides the application/json mime for .json filenames', () => {
    const { blobs } = installDownloadStubs()
    downloadTranscript('{}', 'gritos-transcript-dm.json')
    expect(blobs[0]?.type).toBe('application/json')
  })

  it('no-ops silently when Blob support is missing', () => {
    const { clicked, createObjectURL, revokeObjectURL } = installDownloadStubs()
    vi.stubGlobal('Blob', undefined)

    expect(() =>
      downloadTranscript('[14:02] **alice**: hello', 'gritos-transcript-lobby.md'),
    ).not.toThrow()

    expect(clicked).toHaveLength(0)
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(revokeObjectURL).not.toHaveBeenCalled()
    expect(document.querySelectorAll('a')).toHaveLength(0)
  })

  it('no-ops silently when URL.createObjectURL is missing (the jsdom contract)', () => {
    const { clicked, revokeObjectURL } = installDownloadStubs()
    // Simulate the missing API as a browser without it would present:
    // a non-function in the slot. (This env's URL is a wrapper class whose
    // own static forwards to Node's URL, so deleting the own property would
    // fall through to the inherited one instead of removing it.)
    Object.defineProperty(URL, 'createObjectURL', { value: undefined })

    expect(() =>
      downloadTranscript('[14:02] **alice**: hello', 'gritos-transcript-lobby.md'),
    ).not.toThrow()

    expect(clicked).toHaveLength(0)
    expect(revokeObjectURL).not.toHaveBeenCalled()
    expect(document.querySelectorAll('a')).toHaveLength(0)
  })
})
