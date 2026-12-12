import { describe, expect, it } from 'vitest'
import features from '../docs/features.md?raw'
import spec from '../docs/spec.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import { TOPIC_MAX_LENGTH } from '../src/lib/p2p/protocol'
import { en } from '../src/i18n/en'

/**
 * Release guard for issue #389 (the /topic command and the session-only
 * room topic) — task 4's docs half, following the transcriptDocs recipe:
 * vite's `?raw` transform (no `node:fs` — the project deliberately ships no
 * Node types), so the assertions run against the exact bytes on disk, and
 * the pins match on STABLE phrases this issue's own prose introduced. The
 * pins lock the documented facts to the shipped code:
 *
 *  1. spec §7.1 grows the `topic` wire-action row, between `typing` and
 *     `receipt` (the registration order), in lockstep with the shipped
 *     `TOPIC_MAX_LENGTH` — payload shape, the cap measured AFTER trim with
 *     drop-whole (never sliced) and the empty-after-trim invalidation, the
 *     `typing` receive mold (mute gate → validator → guarded fold), the
 *     deliberate NO rate cap and its WHY (one scalar, one store set per
 *     DISTINCT value), last-write-wins authority, the session-only
 *     contract with the no-late-joiner limitation and the mixed-build
 *     ADDITIVE, NO version bump tolerance;
 *  2. spec §7.3 carries the session-topic protocol rule (the
 *     last-write-wins/no-authority semantics, the idempotent fold, the
 *     WHY of no caps, the session-only/no-gossip/no-late-joiner facts);
 *  3. spec §8.1 grows the `Room` interface with the memory-only
 *     `topic?: string | null` field, in store lockstep;
 *  4. spec §12.7's action-count figure stays in lockstep with the code pin
 *     (29 actions since task 1 registered `topic`);
 *  5. the features reference's slash-commands bullet documents the
 *     user-facing behavior honestly: both command paths, the inline
 *     oversize refusal (never truncated), the DM refusal, the header
 *     truncation with the full text accessible, the no-authority
 *     last-write-wins semantics and the session-only limitation;
 *  6. the manual QA matrix ships QA-389-1..9, quoting the shipped copy the
 *     rows assert ("Topic:", the oversize error, the DM refusal line), in
 *     the fileTransferDocs copy-lockstep mold;
 *  7. spec §10.7's `/topic` command row (landed by task 3) stays present —
 *     the sweep guard for the command surface.
 */

describe('room topic documentation (issue #389, task 4)', () => {
  it('documents the topic action in the §7.1 table, between typing and receipt, in lockstep with the wire cap', () => {
    // Payload shape: one scalar, `null` is the explicit CLEAR.
    expect(spec).toContain('| `topic`')
    expect(spec).toContain('`{topic: string \\| null}`')
    expect(spec).toContain('an empty string is never broadcast')
    // The cap is the shipped constant, and the doc states the AFTER-trim,
    // drop-whole discipline (never sliced; empty-after-trim invalid).
    expect(spec).toContain(`\`TOPIC_MAX_LENGTH\` = ${TOPIC_MAX_LENGTH} AFTER trim`)
    expect(spec).toContain('the ENTIRE payload is discarded, never sliced')
    expect(spec).toContain('empty-after-trim is invalid')
    // Receive path = the typing mold.
    expect(spec).toContain('Receive path = the `typing` mold: mute gate (issue #95)')
    // The deliberate NO rate cap, with the documented WHY.
    expect(spec).toContain('NO rate cap, deliberately')
    expect(spec).toContain('one store set per DISTINCT value')
    // Authority and lifetime.
    expect(spec).toContain('LAST WRITE WINS — no global ordering, no topic authority')
    expect(spec).toContain('never in history gossip')
    expect(spec).toContain('a late joiner does NOT receive the standing topic')
    // Mixed-build tolerance: additive, no version bump.
    expect(spec).toContain('ADDITIVE, NO version bump')
    expect(spec).toContain('a NEW NAMED action routes by name (the §12.3 spike)')
    // Row order mirrors the registration: typing, then topic, then receipt.
    expect(spec.indexOf('Typing indicator.')).toBeLessThan(
      spec.indexOf('Session room topic (issue #389)'),
    )
    expect(spec.indexOf('Session room topic (issue #389)')).toBeLessThan(
      spec.indexOf('Delivery receipt (batch, max 50 ids).'),
    )
  })

  it('adds the session-topic rule to §7.3: last write wins, session-only, no gossip, no late joiner', () => {
    expect(spec).toContain('- **Session topic (issue #389)**')
    // Authority: any peer, last write wins, no ordering, no authority.
    expect(spec).toContain('any peer may set or clear, there is no global ordering and no topic authority')
    // The idempotent fold is the WHY of the missing caps.
    expect(spec).toContain('the guarded, idempotent `setRoomTopic` fold (8.1)')
    expect(spec).toContain('NO rate cap and NO replay dedup')
    expect(spec).toContain('reactions accumulate per-message state that replays can corrupt')
    expect(spec).toContain('the exposure class the uncapped `typing` action already accepts')
    // Validator facts, in lockstep with the wire cap.
    expect(spec).toContain('over `TOPIC_MAX_LENGTH` = 200 measured AFTER trim, or trimming to empty')
    // Session-only: memory-only, no persistence, no gossip, no late joiner.
    expect(spec).toContain('SESSION-ONLY: memory-only `Room.topic` (8.1), never persisted')
    expect(spec).toContain('EXCLUDED from history gossip')
    expect(spec).toContain('so a late joiner does NOT receive the standing topic')
    // The limitation is stated as a decision, not an oversight.
    expect(spec).toContain('syncing a standing topic to late joiners (presence-riding sync) is out of scope')
  })

  it('grows the spec §8.1 state shape: Room.topic, memory-only and store-locked', () => {
    expect(spec).toContain('topic?: string | null // issue #389')
    expect(spec).toContain('LAST WRITE WINS — any peer\'s validated write overwrites the standing one')
    expect(spec).toContain('`undefined` and `null` are the same "no topic"')
    expect(spec).toContain('never persisted (no `gritos:*` key), excluded from history gossip (7.3)')
    expect(spec).toContain('a late joiner does NOT receive a standing topic (documented limitation)')
    // Field order mirrors the interface: typing, then topic, then unread.
    expect(spec.indexOf('typing: Record<string, number>')).toBeLessThan(
      spec.indexOf('topic?: string | null'),
    )
    expect(spec.indexOf('topic?: string | null')).toBeLessThan(spec.indexOf('  unread: number'))
  })

  it('keeps the §12.7 registration-count figure in lockstep with the 29-action code pin', () => {
    // Task 1 registered `topic` (the code pin grew 28 → 29); the doc
    // figure follows, and this suite is the sweep guard for the lockstep.
    expect(spec).toContain('the registration list is pinned by `tests/roomManager.test.ts` (29 actions)')
    expect(spec).not.toContain('(28 actions)')
  })

  it('documents the topic honestly in the features reference slash-commands bullet', () => {
    expect(features).toContain('nine English verbs (issue #112; `/topic` added by issue #389)')
    // Both command paths and the honest edges.
    expect(features).toContain('`/topic` (set the room\'s session topic line shown in the header')
    expect(features).toContain('oversized input refused inline, never truncated')
    expect(features).toContain('peers must see the topic the author typed')
    expect(features).toContain('in a DM the command refuses locally and sends nothing')
    expect(features).toContain('run with no text it clears the topic and the header row disappears')
    // Semantics: last write wins, no authority; a11y truncation.
    expect(features).toContain('last write wins — any peer may set or clear, there is no ordering and no topic authority')
    expect(features).toContain('full text stays accessible through the tooltip and the accessible name')
    // Session-only, with the limitation stated.
    expect(features).toContain('session-only: memory-only, never persisted, never part of history gossip')
    expect(features).toContain('a peer who joins late does NOT receive it')
  })

  it('ships the manual topic matrix in docs/qa-checklist.md, quoting the shipped copy', () => {
    expect(qaChecklist).toContain('## Room topic (issue #389)')
    expect(qaChecklist.match(/QA-389-\d+/g) ?? []).toHaveLength(9)
    for (let n = 1; n <= 9; n += 1) {
      expect(qaChecklist).toContain(`QA-389-${n}`)
    }
    // The rows quote the shipped strings they assert (copy lockstep).
    expect(qaChecklist).toContain(`"${en['chat.topicLabel']}" prefix`)
    expect(qaChecklist).toContain(en['slash.topicTooLong'])
    expect(qaChecklist).toContain(en['slash.noActiveRoom'])
    // The matrix carries every behavior the issue names.
    expect(qaChecklist).toContain('Set and broadcast: in tab A\'s room run `/topic movie night`')
    expect(qaChecklist).toContain('Oversized refused inline')
    expect(qaChecklist).toContain('DM refusal: in a DM conversation, run `/topic hello`')
    expect(qaChecklist).toContain('Late joiner does NOT get the topic')
    expect(qaChecklist).toContain('Nothing persisted')
    expect(qaChecklist).toContain('Old-build tolerance')
    expect(qaChecklist).toContain('ignores the unknown `topic` action without error')
    expect(qaChecklist).toContain('Still exactly the five `gritos:*` keys')
  })

  it('keeps the §10.7 command row from task 3 in place (sweep guard)', () => {
    expect(spec).toContain('Sets the session room topic (issue #389)')
    expect(spec).toContain('over the cap a local error line prints and NOTHING is sent or written')
    expect(spec).toContain('`/topic` with no text CLEARS the topic')
  })
})
