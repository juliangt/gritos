import { describe, expect, it } from 'vitest'
import features from '../docs/features.md?raw'
import spec from '../docs/spec.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import { REPLY_EXCERPT_MAX_LENGTH, REPLY_TO_MAX_LENGTH } from '../src/lib/p2p/protocol'
import { en } from '../src/i18n/en'

/**
 * Release guard for issue #388 (chat replies) — task 5's docs half,
 * following the topicDocs recipe: vite's `?raw` transform (no `node:fs` —
 * the project deliberately ships no Node types), so the assertions run
 * against the exact bytes on disk, and the pins match on STABLE phrases
 * this issue's own prose introduced, with the wire caps interpolated from
 * the shipped source constants (the callDocs interpolation discipline —
 * a constants change fails the doc pins instead of drifting silently).
 * The pins lock the documented facts to the shipped code:
 *
 *  1. the features reference grows the `Chat replies (issue #388)` bullet
 *     in the reactions' neighborhood: both action surfaces (fine-pointer
 *     hover rail, coarse-pointer ⋯ menu), the memory-only composer chip
 *     with its full-context accessible name and its four cancel paths,
 *     the three additive wire fields with their caps, the excerpt-ships-
 *     in-payload design with its honest ~120-chars-per-reply cost, the
 *     field-level drop tolerance, the no-version-bump mixed-build safety,
 *     the scroll/fallback rendering and the all-kinds parity;
 *  2. spec §7.1's `chat` and `dm` action rows name the three OPTIONAL
 *     reply fields with the ADDITIVE / NO-version-bump / FIELD-LEVEL-drop
 *     contract (the chat row first, the dm row pointing back at it);
 *  3. spec §7.2's envelope block grows the three field lines after `ttl`
 *     (the additive-field position) and the `The reply fields` paragraph,
 *     in lockstep with `REPLY_TO_MAX_LENGTH` and `REPLY_EXCERPT_MAX_LENGTH`
 *     and with the field-level-vs-whole-envelope contrast against `ttl`;
 *  4. spec §7.3's compatibility rule extends the additive-field class with
 *     the field-level tolerance (never discarded whole);
 *  5. the manual QA matrix ships QA-388-1..15 quoting the shipped copy the
 *     rows assert ("Reply", "Go to the replied message", the
 *     "original message no longer available" fallback) in the topicDocs
 *     copy-lockstep mold, covering both surfaces, the chip's cancel paths,
 *     the wire fields, the mixed-build tab, the capped plain-text quote,
 *     the scroll, the excerpt-stands and both-gone fallbacks, the three-
 *     kind parity, the system-row gate, the version gate and the
 *     five-keys storage invariant.
 */

describe('chat replies documentation (issue #388, task 5)', () => {
  it('documents the replies in the features reference, beside the reactions bullet, with the shipped caps', () => {
    // The bullet lives where messaging features do — the reactions'
    // neighborhood in "Input & polish" — and leads with the action.
    expect(features).toContain('- **Chat replies (issue #388)**')
    expect(
      features.indexOf('- **Emoji reactions (issue #98)**'),
    ).toBeLessThan(features.indexOf('- **Chat replies (issue #388)**'))
    // Both per-row action surfaces.
    expect(features).toContain('the ↩ Reply button leading the hover rail')
    expect(features).toContain('the always-visible ⋯ "Message actions" menu carries the same «Reply» entry')
    // The scope guards: replyable rows and the honest exclusions.
    expect(features).toContain('all three conversation kinds')
    expect(features).toContain('system lines and failed-decrypt placeholders are excluded honestly')
    expect(features).toContain('replying TO a system line is impossible')
    // The memory-only chip: full-context a11y and every cancel path.
    expect(features).toContain('memory-only UI-store session field')
    expect(features).toContain('«Replying to {nick}: {excerpt}» context in its accessible name')
    expect(features).toContain('cancelled by its ✕, by Escape in the composer, by switching conversations, and disarmed by the send itself')
    // The wire fields, with the caps interpolated from the source constants.
    expect(features).toContain(`\`replyTo\` (the original's wire message id, ≤ ${REPLY_TO_MAX_LENGTH} chars)`)
    expect(features).toContain('shipped IN the payload')
    expect(features).toContain(`≤ ${REPLY_EXCERPT_MAX_LENGTH} chars after trim`)
    expect(features).toContain('~120 characters of payload per reply')
    // Field-level tolerance and mixed-build safety.
    expect(features).toContain('a malformed field drops THE FIELD and the message proceeds as a plain chat')
    expect(features).toContain('NO version bump: old builds drop the unknown fields silently, mixed-build safe in both directions')
    // Stamp, queue-carry, mirror and gossip parity.
    expect(features).toContain('queued DMs carry them through the availability-flip flush')
    expect(features).toContain('history gossip replays them on both hops')
    // The quote rendering and its scroll/fallback behavior.
    expect(features).toContain('a single-line plain-text excerpt, verbatim and NEVER re-parsed as markdown')
    expect(features).toContain("clicking the quote while the original is still in the feed's in-memory window scrolls to it")
    expect(features).toContain('lets the excerpt stand alone')
    expect(features).toContain(`"${en['chat.quoteUnavailable']}" line — expired content never resurrects`)
  })

  it('gains the three fields in the §7.1 chat and dm rows, with the additive field-level contract', () => {
    // The chat row names the three optional fields and their contract.
    expect(spec).toContain('Since issue #388 the envelope may carry the three OPTIONAL reply fields')
    expect(spec).toContain('(`replyTo`/`replyExcerpt`/`replyAuthor`, 7.2) on a reply')
    expect(spec).toContain('strictly ADDITIVE — NO version bump, an old build ignores the unknown fields silently and renders the body as a plain message')
    expect(spec).toContain('with FIELD-LEVEL receive tolerance (7.2): a malformed field drops THE FIELD, never the message, which proceeds as a plain chat')
    // The dm row points back at the chat row's contract.
    expect(spec).toContain('The same three optional reply fields (issue #388, 7.2) stamp the sealed v4 header on a reply')
    expect(spec).toContain('the same ADDITIVE, NO-version-bump, FIELD-LEVEL-drop contract as the `chat` row above')
    // Row order: the chat cell precedes the dm cell it points at.
    expect(spec.indexOf('Room message (plaintext or password-encrypted)')).toBeLessThan(
      spec.indexOf('The same three optional reply fields'),
    )
  })

  it('documents the reply fields in §7.2, after ttl, in lockstep with the shipped cap constants', () => {
    // The envelope block grows the three field lines after the ttl line.
    expect(spec).toContain('"replyTo": "uuid-of-original"')
    expect(spec).toContain('"replyExcerpt": "the original text…"')
    expect(spec).toContain('"replyAuthor": "fox-bold"')
    expect(spec).toContain(`≤ ${REPLY_TO_MAX_LENGTH} chars (REPLY_TO_MAX_LENGTH)`)
    expect(spec).toContain(`≤ ${REPLY_EXCERPT_MAX_LENGTH} chars after trim (REPLY_EXCERPT_MAX_LENGTH)`)
    // The paragraph follows the ttl paragraph, the additive-field position.
    expect(spec.indexOf('**The `ttl` field (issue #96)**')).toBeLessThan(
      spec.indexOf('**The reply fields (issue #388)**'),
    )
    expect(spec).toContain('**The reply fields (issue #388)** are additive and **introduce no new version**')
    // The caps, interpolated from the source constants.
    expect(spec).toContain(`≤ ${REPLY_TO_MAX_LENGTH} characters (\`REPLY_TO_MAX_LENGTH\``)
    expect(spec).toContain(`capped at ≤ ${REPLY_EXCERPT_MAX_LENGTH} characters (\`REPLY_EXCERPT_MAX_LENGTH\`)`)
    // The excerpt design: sender's send-time copy, O(1) receiver rendering.
    expect(spec).toContain('taken from the SENDER\'s copy at send time and shipped IN the payload')
    expect(spec).toContain('renders the quote header O(1) even when the original row is already gone')
    // The field-level-vs-whole-envelope contrast against ttl.
    expect(spec).toContain('The receive tolerance is deliberately **FIELD-LEVEL**, unlike the `ttl` above')
    expect(spec).toContain('drops THE FIELD alone and the message proceeds as a plain chat')
  })

  it('extends the §7.3 compatibility rule with the field-level additive tolerance', () => {
    expect(spec).toContain('The reply fields (issue #388, 7.2) take the additive class one step further')
    expect(spec).toContain('ride BOTH envelope kinds at the current per-kind version with NO bump')
    expect(spec).toContain('a malformed field is dropped alone and the message proceeds as a plain chat, never discarded whole')
    expect(spec).toContain("a reply's quote is decoration over content the receiver can still read")
  })

  it('ships the manual replies matrix in docs/qa-checklist.md, quoting the shipped copy', () => {
    expect(qaChecklist).toContain('## Chat replies (issue #388)')
    expect(qaChecklist.match(/QA-388-\d+/g) ?? []).toHaveLength(15)
    for (let n = 1; n <= 15; n += 1) {
      expect(qaChecklist).toContain(`QA-388-${n}`)
    }
    // The rows quote the shipped strings they assert (copy lockstep).
    expect(qaChecklist).toContain(`"${en['common.replyAction']}" accessible name`)
    expect(qaChecklist).toContain(`"${en['chat.quoteGoTo']}" accessible name`)
    expect(qaChecklist).toContain(`"${en['chat.quoteUnavailable']}"`)
    // Both surfaces, and the chip's arm/cancel/send paths.
    expect(qaChecklist).toContain('Reply on the fine-pointer rail')
    expect(qaChecklist).toContain('Reply on the coarse-pointer menu')
    expect(qaChecklist).toContain('Chip cancel paths')
    expect(qaChecklist).toContain('Send disarms')
    // The wire, the mixed-build tab and the version gate.
    expect(qaChecklist).toContain('Fields on the wire')
    expect(qaChecklist).toContain('Mixed-build tolerance')
    expect(qaChecklist).toContain('drops the FIELD, never the message')
    expect(qaChecklist).toContain('No version bump')
    // The quote: capped plain text, scroll, and both fallbacks.
    expect(qaChecklist).toContain(`plain-text excerpt capped at ${REPLY_EXCERPT_MAX_LENGTH} characters`)
    expect(qaChecklist).toContain('the markdown is NEVER rendered')
    expect(qaChecklist).toContain('Click scrolls')
    expect(qaChecklist).toContain('Original gone, excerpt stands')
    expect(qaChecklist).toContain('Both gone → fallback')
    // Parity, the system-row gate, and the memory-only premise.
    expect(qaChecklist).toContain('All three kinds')
    expect(qaChecklist).toContain('System rows not replyable')
    expect(qaChecklist).toContain('Nothing persisted')
    expect(qaChecklist).toContain('Still exactly the five `gritos:*` keys')
  })
})
