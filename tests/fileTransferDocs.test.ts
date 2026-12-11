import { describe, expect, it } from 'vitest'
import features from '../docs/features.md?raw'
import limitations from '../docs/limitations.md?raw'
import spec from '../docs/spec.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import {
  FILE_CHUNK_PAYLOAD_BYTES,
  FILE_CREDIT_WINDOW,
  FILE_MIME_MAX_LENGTH,
  FILE_NAME_MAX_LENGTH,
  FILE_OFFER_RATE_CAP,
  FILE_STALL_TIMEOUT_MS,
  MAX_FILE_BYTES,
  MAX_TRANSFERS_PER_PEER,
} from '../src/lib/p2p/fileTransfer'
import {
  FILE_COPY_HASH,
  FILE_ENC_STATE_CLEAR,
  FILE_ENC_WARNING_PUBLIC,
  FILE_HASH_LABEL,
  FILE_HASH_VERIFIED_ARIA,
  FILE_HASH_VERIFIED_TEXT,
  fileFailureText,
  fileRefusalText,
} from '../src/components/settings/messages'
import { es } from '../src/i18n/es'

/**
 * Release guard for issue #103 (P2P file and image transfer over data
 * channels). Started in phase 1 (the §12.4 design note that is the BINDING
 * CONTRACT for the later phases — crypto, engine `lib/p2p/fileTransfer.ts`,
 * UI, docs) and extended in phase 5 (docs + QA), it pins:
 *
 *  1. the §12.4 subsection heading exists and the §12 roadmap item
 *     references it,
 *  2. the implemented-status lead (what shipped: engine, crypto, UI — and
 *     the four interpretation points the engine resolved: room/DM key
 *     disambiguation by GCM auth, file-end-on-last-dispatch, sliding-window
 *     acks, gap-chunk drops),
 *  3. the exact binary framing byte layout of `file-chunk`
 *     (`[8 B fileId ‖ uint32 BE seq ‖ payload ≤ 16 384 B]`),
 *  4. the 20 MB receiver hard cap constant name (`MAX_FILE_BYTES`),
 *  5. the no-broadcast non-goal (directed 1:1 only — mesh amplification
 *     rejected),
 *  6. the credit window constant (`FILE_CREDIT_WINDOW = 8`) with the
 *     `file-ack {id, nextSeq, grant}` action,
 *  7. the seal-then-frame encryption decision and the memory-only store
 *     representation (`fileOffers` map, not a feed message),
 *  8. the §7.1 action table rows for the five file actions, in lockstep
 *     with the shipped engine constants,
 *  9. the §8.1 memory-only store note (the `fileOffers` map lives in the
 *     engine, NOT in `AppState`; no new `localStorage` key) and the §11
 *     RAM limitation,
 * 10. the §12 roadmap item 1 marked implemented,
 * 11. the features-reference bullet plus its limitations entry, and
 * 12. the manual QA matrix in `docs/qa-checklist.md` (QA-103-1..15).
 *
 * Since issue #299 (content hash in `file-meta`) it also pins:
 *
 * 13. the §7.1 wire shape with the optional `hash?` field and the §12.4 R3
 *     validation contract (absent → valid for legacy senders — the extra
 *     key is inert to old builds' known-key reads; malformed present → the
 *     WHOLE meta invalid),
 * 14. the R4 caveat (integrity, NOT authentication — signed meta stays
 *     future work), and
 * 15. the pinned Option A sender memory shape (one bounded read + digest at
 *     offer time, chunks sliced FROM the buffer; the 20 MB cap bounds it),
 * 16. the task-3 UI copy that renders the hash (issue #299, R7/R10): the
 *     consent-card/pre-send line's label and copy affordance and the
 *     done-card verified cue — frozen verbatim in BOTH dictionaries, with
 *     the R4 honesty guard (integrity/comparison, never safety or
 *     authenticity), and
 * 17. the task-4 docs sweep: the §12.4 UI-disclosure note (the hash on the
 *     consent card before acceptance, the done-card verified cue, the
 *     checksum-mismatch refusal with no download, the unverified legacy
 *     completion), the features-reference clause with its R4 honesty line
 *     and the five QA rows QA-103-11..15 quoting the frozen strings.
 *
 * The markdown is read through vite's `?raw` transform (no `node:fs` — the
 * project deliberately ships no Node types), so the assertions run against
 * the exact bytes on disk.
 */

describe('file transfer documentation (issue #103, phases 1 + 5)', () => {
  it('adds the §12.4 design note and its §12 roadmap reference', () => {
    expect(spec).toContain('### 12.4 Design note: P2P file transfer over DataChannel (issue #103)')
    expect(spec).toContain('design note in 12.4')
  })

  it('leads §12.4 with the implemented status: what shipped, and the four points the engine resolved', () => {
    expect(spec).toContain('**Status: implemented (issue #103).**')
    expect(spec).not.toContain('pending implementation')
    // What shipped, where (engine, crypto, UI).
    expect(spec).toContain(
      'the engine —framing, credit window, caps, state machine— lives in `lib/p2p/fileTransfer.ts`',
    )
    expect(spec).toContain('the binary chunk sealing in `lib/crypto/chunkCipher.ts`')
    expect(spec).toContain('the `useFileTransfers` bridge')
    // Ambiguity 1: the wire cannot say which key sealed a chunk — GCM auth picks.
    expect(spec).toContain('the GCM AUTHENTICATION picks')
    // Ambiguity 2: file-end rides the last DISPATCH, not the ack barrier.
    expect(spec).toContain('right after DISPATCHING the last chunk')
    // Ambiguity 3: sliding window — every ack re-grants the FULL window.
    expect(spec).toContain('re-grant the FULL window')
    // Ambiguity 4: gap chunks are dropped (contiguous discipline).
    expect(spec).toContain('a gapped chunk is DROPPED')
    // The §12.2 bridge: the note below is the approved design the code followed.
    expect(spec).toContain('What follows is the approved design note the implementation followed.')
  })

  it('pins the exact file-chunk binary framing byte layout', () => {
    expect(spec).toContain('[8 B fileId ‖ uint32 BE seq ‖ payload ≤ 16 384 B]')
    expect(spec).toContain(
      `FILE_CHUNK_PAYLOAD_BYTES = ${Math.floor(FILE_CHUNK_PAYLOAD_BYTES / 1000)} ${
        FILE_CHUNK_PAYLOAD_BYTES % 1000
      }`,
    )
    expect(spec).toContain("the first 8 bytes of the SHA-256 of the meta's `id`")
  })

  it('pins the 20 MB receiver hard cap constant name', () => {
    expect(MAX_FILE_BYTES).toBe(20 * 1024 * 1024)
    expect(spec).toContain('MAX_FILE_BYTES = 20 × 1024 × 1024')
    expect(spec).toContain("the RECEIVER's hard cap")
  })

  it('pins the no-broadcast non-goal (directed 1:1, mesh amplification rejected)', () => {
    expect(spec).toContain('No transfer is ever broadcast to the room')
    expect(spec).toContain('directed 1:1 to each accepting peer, never broadcast')
  })

  it('pins the credit window and the file-ack flow-control action', () => {
    expect(spec).toContain(`FILE_CREDIT_WINDOW = ${FILE_CREDIT_WINDOW}`)
    expect(spec).toContain('`file-ack {id, nextSeq, grant}`')
    expect(spec).toContain(`FILE_STALL_TIMEOUT_MS = ${FILE_STALL_TIMEOUT_MS / 1000}_000`)
  })

  it('pins the seal-then-frame encryption decision and the no-extra-salt rule', () => {
    expect(spec).toContain('seal before framing (seal-then-frame)')
    expect(spec).toContain('No additional salt')
  })

  it('pins the memory-only store representation: fileOffers map, never a feed message', () => {
    expect(spec).toContain('`fileOffers` map, not a feed row')
    expect(spec).toContain('TTL (issue #96): does NOT apply to the files')
  })

  it('documents the five file actions in the §7.1 table, in lockstep with the engine constants', () => {
    // The five rows, in §12.4's registration order (after `hist`, before `ping`).
    expect(spec).toContain('| `file-meta`')
    expect(spec).toContain('| `file-chunk`')
    expect(spec).toContain('| `file-ack`')
    expect(spec).toContain('| `file-end`')
    expect(spec).toContain('| `file-abort`')
    // Wire shapes.
    expect(spec).toContain('`{id, name, size, mime, chunks, enc, hash?}` (JSON)')
    expect(spec).toContain(
      '`Uint8Array` binary: `[8 B fileId ‖ uint32 BE seq ‖ payload ≤ 16 384 B]`',
    )
    expect(spec).toContain('`{id, nextSeq, grant}` (tiny JSON)')
    expect(spec).toContain('| `{id}` (JSON)')
    // parseFileMeta bounds, from the shipped constants.
    expect(spec).toContain('1..20 MB (`MAX_FILE_BYTES`)')
    expect(spec).toContain(`${FILE_NAME_MAX_LENGTH} (\`FILE_NAME_MAX_LENGTH\`)`)
    expect(spec).toContain(`${FILE_MIME_MAX_LENGTH} characters (\`FILE_MIME_MAX_LENGTH\``)
    expect(spec).toContain('`enc` a boolean REQUIRED with no default')
    expect(spec).toContain('`ceil(size / FILE_CHUNK_PAYLOAD_BYTES)`')
    // Caps and budgets.
    expect(spec).toContain(`FILE_OFFER_RATE_CAP = ${FILE_OFFER_RATE_CAP}`)
    expect(spec).toContain(`\`FILE_OFFER_RATE_CAP\` offers per peer per minute`)
    expect(spec).toContain(`\`MAX_TRANSFERS_PER_PEER\` concurrent transfers per peer`)
    expect(spec).toContain('`grant` (0..`FILE_CREDIT_WINDOW`)')
    // Directed 1:1 only, mute gate first, consent before bytes.
    expect(spec).toContain('directed 1:1 transfer')
    expect(spec).toContain('never broadcast, 12.4')
    expect(spec).toContain('Mute gate (issue #95) before any parsing')
    expect(spec).toContain('Before acceptance not a single byte flows')
    expect(spec).toContain('IS the acceptance of the offer')
  })

  it('documents the §8.1 store note: the fileOffers map lives in the engine, no new storage key', () => {
    expect(spec).toContain(
      '**File transfers (issue #103, 12.4): the `fileOffers` map does NOT live in `AppState`.**',
    )
    expect(spec).toContain('`fileOffers: Record<string, FileTransferRecord>`')
    expect(spec).toContain('(`getFileTransfers`)')
    expect(spec).toContain('(`revokeTransferUrl`)')
    expect(spec).toContain('the card IS the disclosure')
    expect(spec).toContain('**It introduces no persistence key** (8.2)')
    expect(spec).toContain('the five-`gritos:*`-keys invariant stays intact')
    expect(spec).toContain('`abortAllFileTransfers`')
    expect(spec).toContain('`abortAllOnIdentityRegeneration`')
    expect(spec).toContain('A reload loses it all')
  })

  it('carries the §11 RAM limitation: 20 MB blobs, the concurrency cap as mitigation, nothing persisted', () => {
    expect(spec).toContain('9. **File transfers live in RAM (issue #103, 12.4)**')
    expect(spec).toContain('up to 20 MB per file')
    expect(spec).toContain(`\`MAX_TRANSFERS_PER_PEER = ${MAX_TRANSFERS_PER_PEER}\``)
    expect(spec).toContain('60 MB per peer and direction')
    expect(spec).toContain('object URLs are revoked')
    expect(spec).toContain('it fails the transfer, with no resume')
  })

  it('marks roadmap item 1 implemented', () => {
    expect(spec).toContain('design note in 12.4): **implemented**')
    expect(spec).toContain('the first `file-ack` carrying the credit window IS the acceptance')
    expect(spec).toContain('the sealed meta and compression remain future work')
  })

  it('documents the feature under a features-reference bullet with consent-first, the cap and memory-only', () => {
    expect(features).toContain('**P2P file and image transfer (issue #103)**')
    // Issue #349 (task 3) — the entry point is icon-only now; the pin follows
    // the bullet's own wording (paperclip icon, copy riding tooltip + name).
    expect(features).toContain('Attach button (a paperclip icon since issue #349')
    expect(features).toContain('offers a file (≤ 20 MB)')
    expect(features).toContain('must be accepted before a single byte flows')
    expect(features).toContain('no auto-download, ever')
    expect(features).toContain('public rooms are DTLS-only')
    expect(features).toContain('explicit pre-send warning')
    expect(features).toContain('Memory-only end to end')
    expect(features).toContain('nothing touches `localStorage`/IndexedDB')
    expect(features).toContain('a reload loses everything')
    expect(features).toContain('reconnect mid-transfer fails the transfer with no resume')
  })

  it('adds the RAM limitation to the limitations reference', () => {
    expect(limitations).toContain('9. **File transfers live in RAM (issue #103):**')
    expect(limitations).toContain('up to 20 MB per file')
    expect(limitations).toContain(
      `${MAX_TRANSFERS_PER_PEER} concurrent transfers per peer (both sides)`,
    )
    expect(limitations).toContain('Nothing is persisted: a reload loses every transfer')
  })

  it('ships the manual file-transfer matrix in docs/qa-checklist.md', () => {
    expect(qaChecklist).toContain('## Issue #103 — file transfer')
    expect(qaChecklist.match(/QA-103-\d+/g) ?? []).toHaveLength(15)
    for (let n = 1; n <= 15; n += 1) {
      expect(qaChecklist).toContain(`QA-103-${n}`)
    }
    // The consent card and dialog encryption states are pinned to the exact UI strings.
    expect(qaChecklist).toContain(FILE_ENC_WARNING_PUBLIC)
    expect(qaChecklist).toContain(FILE_ENC_STATE_CLEAR)
    expect(qaChecklist).toContain(fileRefusalText('concurrency-cap'))
  })

  it('pins the audit-G6 amendments: the one unread-badge cue and the readable progress', () => {
    // §8.1's zero-arrival note gained the one badge cue (the wording keeps
    // the "the card IS the disclosure" anchor the older pin asserts).
    expect(spec).toContain('Audit G6 (issue #271) amends the unread clause with ONE deliberate cue')
    expect(spec).toContain(
      "an incoming offer whose conversation is NOT the active view raises that conversation's unread badge",
    )
    // §12.4's store-representation note carries the same amendment.
    expect(spec).toContain('Audit G6 (issue #271) adds ONE deliberate cue')
    // The §7.1 file-meta row no longer promises a zero unread: the badge
    // exception replaced the old "(no unread, …)" parenthetical.
    expect(spec).not.toContain('(no unread, no notification, no receipt)')
    expect(spec).toContain('except ONE cue from audit G6 (issue #271)')
    // QA matrix: the percent + bytes progress format and the
    // background-offer badge behavior.
    expect(qaChecklist).toContain('percent plus transferred/total bytes, audit G6')
    expect(qaChecklist).toContain("raises that conversation's unread badge")
  })

  it('pins the issue #299 content hash: R3 contract, R4 caveat and the Option A memory shape', () => {
    // §7.1 + §12.4: optional field, exactly 64 lowercase hex when present,
    // the plaintext-content digest computed before the offer in BOTH modes.
    expect(spec).toContain('`{id, name, size, mime, chunks, enc, hash?}` (JSON)')
    expect(spec).toContain('EXACTLY 64 lowercase hex chars (`FILE_META_HASH_PATTERN`)')
    expect(spec).toContain("the SHA-256 of the file's PLAINTEXT")
    expect(spec).toContain('computed by the sender BEFORE the offer, in BOTH `enc` modes')
    // R3: absent is valid (legacy senders — the extra JSON key is inert to
    // old builds' known-key reads); malformed present → whole meta invalid.
    expect(spec).toContain("a pre-#299 sender's meta stays legal — mixed builds")
    expect(spec).toContain("the extra JSON key is INERT to an old build's `parseFileMeta`")
    // R4: integrity, never authentication.
    expect(spec).toContain('`hash` is integrity, NOT authentication (issue #299)')
    expect(spec).toContain('A lying sender can lie about its hash')
    // Option A memory shape: one bounded read + digest at offer time, then
    // buffer slicing; the 20 MB cap keeps bounding it.
    expect(spec).toContain('reads the file ONCE into a bounded buffer at offer time')
    expect(spec).toContain('slices every chunk FROM that buffer')
    // The hash joins the clear-metadata exposure class of §12.4's crypto note.
    expect(spec).toContain('since issue #299, the content `hash`)')
  })

  it('pins the issue #299 task-3 UI copy: hash line, copy affordance, verified cue', () => {
    // The consent-disclosure line (label + copy affordance) and the done
    // cue, frozen verbatim in BOTH dictionaries — the hash is part of what
    // the consent discloses, so its copy is frozen like the other files.*
    // honesty lines (R7/R10: strings and pins land in the same commits).
    expect(FILE_HASH_LABEL).toBe('Content hash (SHA-256)')
    expect(es['files.hashLabel']).toBe('Hash del contenido (SHA-256)')
    expect(FILE_COPY_HASH).toBe('Copy hash')
    expect(es['files.copyHash']).toBe('Copiar el hash')
    expect(FILE_HASH_VERIFIED_TEXT).toBe('Hash verified')
    expect(es['files.hashVerified']).toBe('Hash verificado')
    expect(FILE_HASH_VERIFIED_ARIA).toBe(
      'Hash verified: the received content matches the hash announced in the offer.',
    )
    expect(es['files.hashVerifiedAria']).toBe(
      'Hash verificado: el contenido recibido coincide con el hash anunciado en la oferta.',
    )
    // R4 honesty guard: the copy states what the hash DOES (integrity,
    // out-of-band comparison — "verified" names the comparison that ran)
    // and never claims safety, authenticity or any guarantee — in either
    // language.
    for (const wording of [
      FILE_HASH_LABEL,
      FILE_COPY_HASH,
      FILE_HASH_VERIFIED_TEXT,
      FILE_HASH_VERIFIED_ARIA,
      es['files.hashLabel'],
      es['files.copyHash'],
      es['files.hashVerified'],
      es['files.hashVerifiedAria'],
    ]) {
      expect(wording.toLowerCase()).not.toMatch(
        /safe|authentic|guarantee|seguro|aut[ée]ntic|garantiz/,
      )
    }
  })

  it('pins the issue #299 task-4 docs sweep: §12.4 UI disclosure, features clause, QA rows', () => {
    // §12.4's design note names the three UI surfaces the hash rides (the
    // consent card BEFORE Accept, the done cue, the mismatch refusal with no
    // download) and the unverified legacy completion.
    expect(spec).toContain('**UI disclosure (issue #299).**')
    expect(spec).toContain('a labeled copy affordance that puts the FULL 64 hex chars on the clipboard')
    expect(spec).toContain('a match adds the "Hash verified" cue to the done card')
    expect(spec).toContain('fails the transfer as `checksum-mismatch`')
    expect(spec).toContain('no file ever offered for download')
    expect(spec).toContain('a legacy sender that omits `hash` completes unverified')
    // The features reference carries the flow plus the R4 honesty line
    // (integrity and comparison, never a producer proof).
    expect(features).toContain('Since issue #299 the offer carries the SHA-256 content hash')
    expect(features).toContain('the consent card shows it before Accept with a copy affordance')
    expect(features).toContain('a match adds a "Hash verified" cue to the done card')
    expect(features).toContain('no file is ever offered for download')
    expect(features).toContain('a legacy sender without a hash completes unverified')
    expect(features).toContain('The hash is integrity, not authentication')
    // The five QA rows quote the frozen strings verbatim.
    expect(qaChecklist).toContain(FILE_HASH_LABEL)
    expect(qaChecklist).toContain(FILE_COPY_HASH)
    expect(qaChecklist).toContain(FILE_HASH_VERIFIED_TEXT)
    expect(qaChecklist).toContain(FILE_HASH_VERIFIED_ARIA)
    expect(qaChecklist).toContain(fileFailureText('checksum-mismatch'))
    // The R4 caveat travels with the flow: the honesty line is part of the
    // pinned clause set above ("The hash is integrity, not authentication").
  })
})
