/**
 * Markdown/JSON transcript export of the in-memory chat feed (issue #390,
 * task 1) — the `boardExport.ts` mold applied to messages: pure
 * serialization functions plus the one DOM-touching download step. Read-only
 * over memory by construction (AC4): the module touches no storage, no
 * network and no clipboard — the only side effect is the download the user
 * explicitly requested ("nothing is saved until you choose to save").
 *
 * What is exported is EXACTLY what the feed shows: the caller passes the
 * active conversation's `messages` array straight out of the store
 * (`Room.messages` / `DmChannel.messages`, the 500-FIFO arrays). TTL-expired
 * and FIFO-trimmed rows are simply absent — the export never resurrects
 * anything the user cannot see.
 *
 * Format decisions (all pinned by tests/transcriptExport.test.ts):
 *
 * - The document body is FIXED ENGLISH, not locale-live UI copy: a saved
 *   file is an artifact that outlives the session and must not shift when
 *   the user later switches the app language (and the conversation content
 *   itself is language-agnostic). Task 2's i18n keys cover the popover
 *   chrome only.
 * - Per-row clock: `formatTimeHHMM` — the EXACT digits the live feed
 *   renders, local time, so the file matches what the user saw. No markdown
 *   escaping of message text either: the feed renders text as Markdown, so
 *   the verbatim text is the faithful mirror (escaping would alter content).
 *   Multi-line texts keep their embedded newlines verbatim.
 * - Own-marker: ` (you)` rendered right after the author phrase — outside
 *   the bold nick, after an italic action phrase — keyed on the store's
 *   own-identity field `authorId === 'self'` (the field MessageItem and
 *   every unread path key on), never a nick comparison.
 * - System lines (`kind: 'system'`, join/leave/cap furniture) render the
 *   row's text verbatim in italics — they are complete sentences already.
 * - `/me` actions (`isAction`) render as `*nick text*`, the MessageItem
 *   reading of the flag.
 * - Row markers append after the body in a FIXED order — `(queued)`, then
 *   `(not confirmed)`, then `(recovered)`, then reactions — using the same
 *   "delivered always wins over a stale flag" reading as the feed's receipt
 *   slot (`MessageItem`): `queued`/`receiptUnconfirmed` only mark while
 *   `status !== 'delivered'`, and the unconfirmed cue additionally requires
 *   a `dm:` roomId exactly like the renderer. A bare `status: 'sent'` gets
 *   NO marker: the single-✓ state is transient in-flight noise, while
 *   queued and unconfirmed are the two states the feed actually words. The
 *   JSON dump keeps every raw field verbatim for anything finer.
 * - Reactions render from `reactions` (peerIds per whitelisted emoji) in
 *   whitelist order (`REACT_EMOJIS`), count = peerIds.length: ` (👍 ×2)`,
 *   with a bare ` (👍)` for a single reactor.
 * - `recovered` rows get ` (recovered)` — the feed already dims them under
 *   the recovered separator, so the honest transcript marks provenance too.
 * - `sealed` rows (issue #405, task 4 — the lock badge's local-only flag)
 *   gain NO markdown marker: the per-row encryption fact is context the
 *   conversation header already carries (a DM or a keyed room), and the
 *   JSON dump keeps the raw flag verbatim for anything finer — Markdown
 *   output stays byte-identical to the pre-#405 shape (AC5).
 * - Header timestamp: `formatFullDateTime` (locale-neutral local clock
 *   digits, same discipline as the feed) + an explicit "(local time)" note —
 *   NOT `toISOString()`, whose UTC digits would sit a timezone away from the
 *   per-row clock right below it.
 *
 * jsdom note (the boardExport/qrCanvas degrade-quietly contract): without
 * Blob support or `URL.createObjectURL` the download no-ops SILENTLY — no
 * throw, no console noise — so callers keep working without the file.
 */

import { formatFullDateTime, formatTimeHHMM } from './feed'
import { REACT_EMOJIS } from './p2p/protocol'
import type { Message } from '../stores/useAppStore'

/**
 * The conversation kinds a transcript can cover (issue #390): a room feed,
 * a peer DM and a manual DM. The JSON dump and the filename scheme both
 * switch on this.
 */
export type TranscriptKind = 'room' | 'dm' | 'manual'

/** The two export formats, riding the filename extension. */
export type TranscriptExt = 'md' | 'json'

/**
 * The active-conversation descriptor the header entry (task 2) passes down.
 * `label` is the conversation's display label verbatim — `#room` for rooms,
 * the peer nick for DMs — rendered as-is in both formats. `id` (the room id
 * or the `dm:<peerId>` key) is optional and only rides the JSON dump.
 */
export interface TranscriptConversation {
  kind: TranscriptKind
  id?: string
  label: string
}

/**
 * The provenance line every markdown transcript carries (issue #390, AC2's
 * "session memory only" honesty): one line, no caveats hidden in a footer.
 */
const PROVENANCE_LINE =
  "This transcript was exported from Gritos' in-memory session feed; it was never stored anywhere."

/**
 * The conversation kind's honest label for the markdown header: manual DMs
 * say exactly what they are (the `dm.manualMarkAria` tone — "Manual DM — no
 * shared room"), not a disguised room.
 */
function kindLabel(kind: TranscriptKind): string {
  switch (kind) {
    case 'room':
      return 'room'
    case 'dm':
      return 'direct message'
    case 'manual':
      return 'manual direct message'
  }
}

/**
 * The row markers appended after a message body, in the fixed documented
 * order: receipt states (same delivered-wins reading as MessageItem), then
 * the recovered provenance mark, then reactions in whitelist order —
 * ` (queued)`, ` (not confirmed)`, ` (recovered)`, ` (👍 ×2)`.
 */
function rowMarkers(message: Message): string {
  let markers = ''
  if (message.queued === true && message.status !== 'delivered') markers += ' (queued)'
  if (
    message.receiptUnconfirmed === true &&
    message.status !== 'delivered' &&
    message.roomId.startsWith('dm:')
  ) {
    markers += ' (not confirmed)'
  }
  if (message.recovered === true) markers += ' (recovered)'
  const reactions = message.reactions
  if (reactions !== undefined) {
    for (const emoji of REACT_EMOJIS) {
      const reactors = reactions[emoji]
      if (reactors === undefined || reactors.length === 0) continue
      markers += reactors.length === 1 ? ` (${emoji})` : ` (${emoji} ×${reactors.length})`
    }
  }
  return markers
}

/**
 * One transcript line per message row, the documented formats: system lines
 * italic verbatim; `/me` actions as `*nick text*`; everything else as
 * `[HH:MM] **nick**: text` — the own-marker ` (you)` sitting right after
 * the author phrase in both shapes, row markers appended after the body.
 */
function transcriptLine(message: Message): string {
  const time = `[${formatTimeHHMM(message.ts)}]`
  if (message.kind === 'system') {
    return `${time} *${message.text}*`
  }
  const own = message.authorId === 'self' ? ' (you)' : ''
  const body =
    message.isAction === true
      ? `*${message.authorNick} ${message.text}*${own}`
      : `**${message.authorNick}**${own}: ${message.text}`
  return `${time} ${body}${rowMarkers(message)}`
}

/**
 * Renders the conversation as a human-readable Markdown log: a header block
 * (app name, conversation label with its kind noted honestly, the local
 * export timestamp, the provenance line), an `---` rule, then one line per
 * message (see the module docblock for the per-row formats). An empty feed
 * yields the header block alone — honest empty, never a crash. The document
 * body is fixed English (see the docblock); text is emitted verbatim,
 * unescaped.
 */
export function transcriptToMarkdown(
  conversation: TranscriptConversation,
  messages: readonly Message[],
  exportedAt: Date,
): string {
  const lines = [
    '# Gritos transcript',
    '',
    `Conversation: ${conversation.label} (${kindLabel(conversation.kind)})`,
    `Exported: ${formatFullDateTime(exportedAt.getTime())} (local time)`,
    '',
    PROVENANCE_LINE,
    '',
    '---',
    ...messages.map(transcriptLine),
  ]
  return lines.join('\n') + '\n'
}

/**
 * Renders the conversation as the structured JSON dump (issue #390, AC3):
 * `{ app: 'gritos', exportedAt: <ISO>, conversation: { kind, id?, label },
 * messages: [ …store rows verbatim… ] }`. NO transformation beyond
 * serialization — the store's `Message` objects are embedded as-is and the
 * output round-trips (`JSON.parse` → messages deep-equal the input). Issue
 * #405 (task 4): `sealed` rides this verbatim embed for free (present rows
 * carry `true`, unmarked rows stay absent — the flag is never synthesized
 * or stripped here). `exportedAt` is the one ISO 8601 instant in the file:
 * machine-readable UTC there, where the markdown header chose local clock
 * digits for the human reader. 2-space indent + trailing newline:
 * whitespace is not a transformation, and a debuggable diff is worth the
 * bytes.
 */
export function transcriptToJson(
  conversation: TranscriptConversation,
  messages: readonly Message[],
  exportedAt: Date,
): string {
  const payload = {
    app: 'gritos',
    exportedAt: exportedAt.toISOString(),
    conversation: {
      kind: conversation.kind,
      ...(conversation.id !== undefined ? { id: conversation.id } : {}),
      label: conversation.label,
    },
    messages,
  }
  return JSON.stringify(payload, null, 2) + '\n'
}

/**
 * Download filename for a transcript. Rooms ride the RF-02 room name —
 * normalized to [a-z0-9_-] before it ever reaches a `Room`, so it is
 * already filesystem-safe without extra escaping (the `boardPngFilename`
 * reasoning); a missing/empty room name degrades to the plain name (the
 * `qrSetupPngFilename` rule). DM and manual-DM transcripts share the
 * generic `gritos-transcript-dm`: peer fingerprints and nicks are not names
 * a user chose — none of them belongs in a filename (the `gritos-board.png`
 * precedent).
 */
export function transcriptFilename(
  kind: TranscriptKind,
  roomName: string | null,
  ext: TranscriptExt,
): string {
  if (kind === 'room' && roomName !== null && roomName !== '') {
    return `gritos-transcript-${roomName}.${ext}`
  }
  return kind === 'room' ? `gritos-transcript.${ext}` : `gritos-transcript-dm.${ext}`
}

/** The Blob mime for a transcript filename: JSON is JSON, anything else
 * (the only caller-supplied names come from `transcriptFilename`) is
 * Markdown, UTF-8. */
function transcriptMimeType(filename: string): string {
  return filename.endsWith('.json') ? 'application/json' : 'text/markdown;charset=utf-8'
}

/**
 * Hands `content` to the browser as a file download named `filename`: Blob →
 * object URL → `<a download>` click → revoke — the `boardExport.ts` plumbing
 * verbatim. No-ops SILENTLY when the platform lacks the pieces (no Blob, no
 * `URL.createObjectURL`, no document — the jsdom test env): no throw, no
 * console noise, the same degrade-quietly contract as the QR and board
 * exporters.
 */
export function downloadTranscript(content: string, filename: string): void {
  if (
    typeof Blob === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof document === 'undefined'
  ) {
    return
  }
  const blob = new Blob([content], { type: transcriptMimeType(filename) })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url)
}
