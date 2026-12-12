import { describe, expect, it } from 'vitest'
import featuresRaw from '../docs/features.md?raw'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import specRaw from '../docs/spec.md?raw'
import { en } from '../src/i18n/en'
import { VOICE_NOTE_MAX_DURATION_MS } from '../src/lib/voiceRecorder'
import { FILE_ENC_STATE_CLEAR, FILE_ENC_WARNING_PUBLIC } from '../src/components/settings/messages'

/**
 * Release guard for issue #391 (voice notes in the composer) — task 4's
 * docs half, pinned against the exact bytes on disk (the qrVerifyDocs /
 * fileTransferDocs recipe: vite's `?raw` transform, no `node:fs` — the
 * project deliberately ships no Node types). The pins match on STABLE
 * phrases this issue's own prose introduced — never on full sentences of
 * neighboring sections — so re-wording a neighbor cannot break them, while
 * dropping any of the documented facts does:
 *
 *  1. features.md's "Input & polish" block (the composer-features section
 *     where reactions, slash commands and the drawing board live) carries
 *     the voice-notes bullet: the flow (mic → record with the 5-minute cap
 *     → preview → send through the file pipeline), the two visibility
 *     gates (a recordable mime AND a file-hosting conversation — manual
 *     DMs never see the mic), the never-auto-sending preview with its
 *     revoked-on-every-exit object URL, the preset hand-off (picker hidden,
 *     everything else identical), the byte-for-byte standard receiver
 *     experience and the honest no-persistence note;
 *  2. the shipped constants the docs quote, in lockstep (the
 *     fileTransferDocs mold): the 5-minute cap constant and the frozen
 *     `voice.*` copy the docs quote verbatim (mic name, cap note, the
 *     auto-stop marker, the denied-mic phrase);
 *  3. the QA matrix carries the twelve QA-391 rows for every behavior the
 *     task names — mic gating, timer + Cancel/Stop, the cap auto-stop with
 *     its marker, the playback that never sends, the revoking discards,
 *     the preset dialog, the receiver's consent card, the public-room
 *     warning (quoting the frozen warning verbatim), URL revocation and
 *     the five-keys invariant;
 *  4. spec §12.4's Interactions list carries the ONE spec touch this
 *     docs-only task makes: voice notes are the file pipeline's second
 *     client — no new action, no `file-meta` change, no store key (no §12
 *     design note of its own, exactly like issue #392's no-surface
 *     precedent; §10.4 is deliberately untouched — the UX detail lives in
 *     features.md, and duplicating it in the v1 spec would go stale).
 */
describe('voice notes documentation (issue #391, task 4)', () => {
  it('features.md carries the voice-notes bullet with the flow and the visibility gates', () => {
    expect(featuresRaw).toContain('**Voice notes (issue #391)**')
    // The flow: mic → record with the cap → preview → the file pipeline.
    expect(featuresRaw).toContain("a mic button beside the composer's attach entry")
    expect(featuresRaw).toContain(
      'sends it through the EXISTING consent-first file pipeline',
    )
    expect(featuresRaw).toContain('the recording bar REPLACES the composer content')
    expect(featuresRaw).toContain('a live mm:ss timer')
    expect(featuresRaw).toContain('"Stops automatically at 5 minutes" cap note')
    expect(featuresRaw).toContain('Cancel (discard, back to rest) and Stop (finalize)')
    // Visibility is doubly honest: a recordable mime AND a file host.
    expect(featuresRaw).toContain('the `MediaRecorder` mime probe prefers `audio/webm;codecs=opus`')
    expect(featuresRaw).toContain('no recorder or no table hit means no mic, never a dead button')
    expect(featuresRaw).toContain('trackerless manual-invite DMs have no file host')
    // The cap auto-stop and the honest marker; failures refuse honestly.
    expect(featuresRaw).toContain('the recorder auto-stops itself')
    expect(featuresRaw).toContain('"Stopped — 5-minute limit reached"')
    expect(featuresRaw).toContain(
      'a denied or absent microphone refuses honestly in the helper bar\'s status slot',
    )
  })

  it('features.md pins the never-auto-sending preview and the revocation discipline', () => {
    expect(featuresRaw).toContain('Stopping NEVER sends')
    expect(featuresRaw).toContain('an `<audio controls>` player fed by a temporary object URL')
    expect(featuresRaw).toContain('Re-record and Discard both discard-to-rest')
    expect(featuresRaw).toContain('revoked the moment the preview closes on EVERY exit')
    expect(featuresRaw).toContain('nothing persists anywhere')
  })

  it('features.md pins the preset hand-off and the unchanged receiver experience', () => {
    // The clip wraps under the issue's naming scheme; the dialog preloads.
    expect(featuresRaw).toContain('`gritos-voice-<YYYYMMDD-HHmmss>.<ext>`')
    expect(featuresRaw).toContain('opens the standard pre-send dialog PRELOADED')
    expect(featuresRaw).toContain('the file picker is hidden')
    expect(featuresRaw).toContain('the SHA-256 hash preview')
    expect(featuresRaw).toContain('the recipient pick in rooms and the send gate')
    // Encryption notice per conversation kind: DMs sealed, public rooms warned.
    expect(featuresRaw).toContain('DMs are always end-to-end encrypted')
    expect(featuresRaw).toContain('public rooms carry the same explicit pre-send DTLS warning as any file')
    // The receiver sees the byte-for-byte standard consent flow.
    expect(featuresRaw).toContain('byte-for-byte the standard file flow')
    expect(featuresRaw).toContain('the same consent card with the "Content hash (SHA-256)" line before Accept')
    expect(featuresRaw).toContain('"Hash verified" cue on a matching completion')
  })

  it('features.md carries the honest no-persistence note', () => {
    expect(featuresRaw).toContain('Memory-only end to end like every transfer')
    expect(featuresRaw).toContain('still only five `gritos:*` keys')
    expect(featuresRaw).toContain('the clip dies with the tab')
  })

  it('pins the shipped constants and frozen copy the docs quote, in lockstep', () => {
    // The docs' "5-minute" claims ride the shipped cap constant.
    expect(VOICE_NOTE_MAX_DURATION_MS).toBe(5 * 60_000)
    // The `voice.*` strings the docs quote verbatim, frozen in the dictionary.
    expect(en['voice.micAria']).toBe('Record a voice note')
    expect(en['voice.capNote']).toBe('Stops automatically at 5 minutes')
    expect(en['voice.autoStopped']).toBe('Stopped — 5-minute limit reached')
    expect(en['voice.startFailed']).toBe(
      'The microphone could not be started — check the permission and try again.',
    )
  })

  it('the QA matrix carries the twelve QA-391 rows', () => {
    expect(qaChecklistRaw).toContain('## Voice notes (issue #391)')
    for (let i = 1; i <= 12; i += 1) {
      // The table pads the # column to the widest id (QA-391-10), so the
      // row cell is matched with flexible spacing, not a literal pipe pair.
      expect(qaChecklistRaw).toMatch(new RegExp(`\\| QA-391-${i} +\\|`))
    }
    // The honesty-critical rows the task names, as stable fragments.
    expect(qaChecklistRaw).toContain('NO mic at all (never a dead button)')
    expect(qaChecklistRaw).toContain('The recording bar REPLACES the composer content')
    expect(qaChecklistRaw).toContain('the honest marker "Stopped — 5-minute limit reached"')
    expect(qaChecklistRaw).toContain("Stopping never sends: the peer's tab stays silent")
    expect(qaChecklistRaw).toContain('the mic NEVER re-opens into a new take by itself')
    expect(qaChecklistRaw).toContain('the file picker is HIDDEN')
    expect(qaChecklistRaw).toContain('`gritos-voice-<YYYYMMDD-HHmmss>.<ext>`')
    expect(qaChecklistRaw).toContain('byte-for-byte STANDARD consent card')
    expect(qaChecklistRaw).toContain('zero live captures and zero URLs')
    expect(qaChecklistRaw).toContain('Still exactly the five `gritos:*` keys')
  })

  it('the public-room row quotes the frozen pre-send warning and the DTLS-only card state verbatim', () => {
    // The exact shipped copy — the same constants QA-103-5 is pinned to.
    expect(qaChecklistRaw).toContain(FILE_ENC_WARNING_PUBLIC)
    expect(qaChecklistRaw).toContain(FILE_ENC_STATE_CLEAR)
  })

  it('spec §12.4 names voice notes the pipeline\'s second client (the one spec touch)', () => {
    // The Interactions bullet — no §12 design note of its own (no wire,
    // storage or protocol surface) and no §10.4 sentence (features.md is
    // the UX reference; the v1 spec section would only go stale).
    expect(specRaw).toContain("Voice notes (issue #391): the composer's recorded clips are this pipeline's second client")
    expect(specRaw).toContain('opens the SAME pre-send dialog preloaded (the picker hidden')
    expect(specRaw).toContain('no new action, no `file-meta` change and no store key')
    expect(specRaw).toContain('lives and dies in memory exactly like the files above')
  })
})
