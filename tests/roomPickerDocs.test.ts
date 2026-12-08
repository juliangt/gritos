import { describe, expect, it } from 'vitest'
import featuresRaw from '../docs/features.md?raw'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import specRaw from '../docs/spec.md?raw'
import onboardingRaw from '../src/components/onboarding/OnboardingScreen.tsx?raw'
import roomPickerRaw from '../src/components/onboarding/RoomPicker.tsx?raw'
import joinPopoverRaw from '../src/components/sidebar/JoinRoomPopover.tsx?raw'
import roomNamesRaw from '../src/lib/roomNames.ts?raw'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'

/**
 * Release guard for issue #292 (the home-screen room picker) — the docs +
 * QA half of the feature, plus the drift guards that keep the written
 * claims, the copy contract and the one-curated-source rule from silently
 * regressing. Pins:
 *
 *  1. the docs this issue touched: the spec (the RF-01 acceptance bullet
 *     and the §10.2 wireframe, IN wireframe order, quoting the pinned UI
 *     strings), the feature-reference bullet and the QA-RM-1..12 manual
 *     matrix;
 *  2. source-vs-docs coherence: every `t('…')` key the controlled
 *     `RoomPicker` reads exists in BOTH dictionaries (the exact reuse list,
 *     so a rename or a re-worded duplicate fails loudly), and the component
 *     imports nothing from the transport modules (`lib/p2p/`) or the
 *     shared hooks — its R1 boundary, restated in the docs as "renders and
 *     validates but never joins"; issue #294 task 8 extends the reuse list
 *     with the popover's sealed keys and the docs with the third segment
 *     (issue #313 task 10 trims the onboarding picker to only the single
 *     concise `sidebar.sealedRoomHint`, leaving `sidebar.sealedMetadataNote`
 *     on the in-chat join popover);
 *  3. decision 2's one-curated-source rule: `generateRoomName` exists and
 *     its ONLY import is `./nickname`;
 *  4. the §10.2-quoted strings are built from the en dictionary (never
 *     duplicated literals), so re-wording the English copy fails the doc
 *     assertions here instead of drifting the wireframe;
 *  5. the copy contract with the join popover: `settings.emptyRoomPassword`
 *     and `settings.encryptedRoomHint` are referenced by BOTH surfaces —
 *     no re-worded duplicates shipped;
 *  6. no retired 100vh-era utility literal in the new/related sources or
 *     docs (the B4 pin; the needle is assembled so this file cannot become
 *     a Tailwind candidate and defeat its own assertion — the scanner reads
 *     test files too, so not even a comment here may carry the whole
 *     literal).
 *
 * All markdown and sources are read through vite's `?raw` transform (no
 * `node:fs` — the project deliberately ships no Node types), so the
 * assertions run against the exact bytes on disk (the
 * tests/relayPickerDocs.test.ts pattern).
 */

/** The i18n keys the controlled picker reads, extracted from its source. */
const referencedKeys = [...roomPickerRaw.matchAll(/\bt\('([a-z][a-zA-Z0-9.]*)'\)/g)].map(
  (match) => match[1],
)

/** The onboarding section's own keys — the drift-prone new copy. Issue
 * #313, task 6 — the collapsed disclosure's heading button is the
 * section's visible title (the skip hint is deduped away). Issue #313,
 * task 7 — the Private hint key is gone too: the Private contract is the
 * reused `settings.encryptedRoomHint` (in REUSED_KEYS below). */
const SECTION_KEYS = [
  'onboarding.roomConfigToggle',
  'onboarding.roomLabel',
  'onboarding.roomNameAria',
  'onboarding.roomPlaceholder',
  'onboarding.roomSurpriseAria',
  'onboarding.roomModePublic',
  'onboarding.roomModePrivate',
  'onboarding.roomPublicHint',
] as const

/** The popover keys the section reuses verbatim (the copy contract).
 * Issue #294 task 8 — the sealed label and hint ride the popover's own keys
 * verbatim, never a re-worded home-picker copy (issue #313 task 10 removed
 * `sidebar.sealedMetadataNote` from `RoomPicker`, leaving it on the in-chat
 * join popover). */
const REUSED_KEYS = [
  'sidebar.roomPasswordAria',
  'sidebar.roomPasswordPlaceholder',
  'sidebar.showPasswordAria',
  'sidebar.hidePasswordAria',
  'sidebar.joinPreview',
  'sidebar.sealedRoomLabel',
  'sidebar.sealedRoomHint',
  'settings.encryptedRoomHint',
  'settings.invalidRoomName',
] as const

describe('room picker documentation and drift guards (issue #292)', () => {
  it('adds the picker to the spec: the RF-01 acceptance bullet and the §10.2 wireframe', () => {
    // RF-01 — choosing the entry room is an onboarding acceptance criterion,
    // with decision 1b's consequence spelled out.
    expect(specRaw).toContain('The entry room can be chosen on this same screen (issue #292)')
    // The lobby default (the review's "lobby written in the field"): the
    // untouched draft is today's behavior, never a decision-1b choice.
    expect(specRaw).toContain('arrives written with the shared `lobby` default')
    expect(specRaw).toContain('choosing a room OTHER than the lobby default')
    expect(specRaw).toContain(
      'the field\'s inline "Generate another room name" refresh control draws a random four-word name',
    )
    expect(specRaw).toContain('Private being the existing §9.3/§9.4 password room')
    // Issue #294 task 8 + issue #313 task 10 — the sealed segment in the
    // RF-01 bullet: the popover's third segment with only its single concise
    // sealed hint at pick time, the required passphrase and the honest
    // random-name rationale ride the home picker.
    expect(specRaw).toContain('Sealed the §9.7 passphrase room (issue #294, task 8')
    expect(specRaw).toContain('only its single concise sealed hint at pick time')
    expect(specRaw).toContain('the same empty-passphrase refusal blocking "Enter"')
    expect(specRaw).toContain('name guessability = swarm findability')
    expect(specRaw).toContain('a flagged link\'s passphrase prompt owns the join')
    expect(specRaw).toContain('a `#room=` deep link keeps precedence over the choice')
    expect(specRaw).toContain('turns `autoJoinLobby` off once at enter (decision 1b)')
    expect(specRaw).toContain('no visit auto-joins `#lobby` afterward')
    // §10.2 — the layout listing, in wireframe order: nickname field, then
    // "Room configuration" stacked directly above "Relay configuration", with
    // the "Enter →" action row at the very bottom (issue #313, task 13).
    expect(specRaw).toContain('the room picker — directly below the nickname field (issue #292)')
    expect(specRaw).toContain('arriving written with the shared `lobby` default')
    expect(specRaw).toContain(
      'redraws it as a random four-word name (`noun-adjective-noun-adjective`',
    )
    // The review's icon-only dice: both generator controls are glyphs
    // riding their own field rows, named for screen readers.
    expect(specRaw).toContain('an icon-only glyph control riding the field row')
    expect(specRaw).toContain('the action row carries only the primary "Enter →" button')
    // Issue #313, task 13 — §10.2 wireframe order matches the live column:
    // "Room configuration" → "Relay configuration" → "Enter →".
    const onboardingSection = specRaw.slice(
      specRaw.indexOf('### 10.2 Onboarding'),
      specRaw.indexOf('### 10.3 Connection states'),
    )
    const roomIdx = onboardingSection.indexOf(`"${en['onboarding.roomConfigToggle']}"`)
    const relayIdx = onboardingSection.indexOf(`"${en['onboarding.relayConfigToggle']}"`)
    const enterIdx = onboardingSection.indexOf(`"${en['onboarding.enterButton']}"`)
    expect(roomIdx).toBeGreaterThan(-1)
    expect(relayIdx).toBeGreaterThan(roomIdx)
    expect(enterIdx).toBeGreaterThan(relayIdx)
    expect(specRaw).toContain('live `#normalized` preview')
    expect(specRaw).toContain(
      'removed the form-level `#lobby` auto-join hint from the onboarding screen',
    )
    // The R1 boundary, restated: the docs must never claim the picker joins
    // anything — the enter path runs the choice.
    expect(specRaw).toContain('the section renders and validates but never joins')
    expect(specRaw).toContain('it is not rendered at all (the link wins')
  })

  it('quotes only verbatim en dictionary strings in the §10.2 wireframe', () => {
    // The needles are the DICTIONARY values wrapped in the doc's double
    // quotes (the relay recipe's import-from-the-dictionary move): rewording
    // either side — copy or doc — breaks the pair loudly. Issue #294 task 8
    // — the pick's three segments, the third named by the popover's key.
    expect(specRaw).toContain(`"${en['onboarding.roomSurpriseAria']}"`)
    // Issue #313, task 6 — the collapsed disclosure's heading button, the
    // section's visible title in the wireframe.
    expect(specRaw).toContain(`"${en['onboarding.roomConfigToggle']}"`)
    expect(specRaw).toContain(
      `"${en['onboarding.roomModePublic']}" | "${en['onboarding.roomModePrivate']}" | "${en['sidebar.sealedRoomLabel']}"`,
    )
    // The §10.2 wireframe names the segment's single concise sealed hint
    // (issue #313, task 10) and the row's deliberate omission (the
    // password-room promise is false in sealed).
    expect(specRaw).toContain('only the single concise sealed hint at pick time — `sidebar.sealedRoomHint`')
    expect(specRaw).toContain('a password row copied verbatim from the join popover serving BOTH secret modes')
    expect(specRaw).toContain('Sealed withholds it — that hint\'s promise is false in a sealed room')
  })

  it('describes the picker in the feature reference', () => {
    expect(featuresRaw).toContain('**Home-screen room picker (issue #292)**')
    expect(featuresRaw).toContain('the room stays one click away under Recents')
    expect(featuresRaw).toContain('the password is never stored')
  })

  it('ships the manual QA matrix (QA-RM-1..14) in docs/qa-checklist.md', () => {
    expect(qaChecklistRaw).toContain('## Room picker (issue #292)')
    expect(qaChecklistRaw).toContain('DevTools → Network → WS filter')
    // Issue #294 task 8 extends the matrix with the sealed-segment rows.
    expect(qaChecklistRaw.match(/QA-RM-\d+/g) ?? []).toHaveLength(14)
    for (let n = 1; n <= 14; n += 1) {
      expect(qaChecklistRaw).toContain(`QA-RM-${n}`)
    }
    // The facts the matrix exists to prove, in words.
    expect(qaChecklistRaw).toContain('the messages are readable on both sides')
    expect(qaChecklistRaw).toContain('NOT `#lobby`')
    expect(qaChecklistRaw).toContain('gone from Recents')
    expect(qaChecklistRaw).toContain('Only the single concise sealed hint renders at pick time')
    expect(qaChecklistRaw).toContain('NO encrypted-room hint')
    expect(qaChecklistRaw).toContain('the deep link wins over the picker')
  })

  it('the picker source only references keys that exist in BOTH dictionaries', () => {
    expect(referencedKeys.length).toBeGreaterThan(0)
    for (const key of [...SECTION_KEYS, ...REUSED_KEYS]) {
      expect(referencedKeys).toContain(key)
    }
    expect(referencedKeys).not.toContain('sidebar.sealedMetadataNote')
    for (const key of referencedKeys) {
      expect(en[key as keyof typeof en]).toBeTruthy()
      expect(es[key as keyof typeof es]).toBeTruthy()
    }
  })

  it('imports nothing from the transport layer or the shared hooks (the R1 boundary)', () => {
    // The #288-style structure pin: RelayPicker only edits settings storage;
    // RoomPicker is one step further — it does not even draw its own name.
    // No `lib/p2p/` or `hooks/` import may appear in its module graph.
    expect(roomPickerRaw).not.toMatch(/from '[^']*(lib\/p2p|hooks)\//)
  })

  it('generateRoomName reuses the nickname wordlists as its only import (decision 2)', () => {
    expect(roomNamesRaw).toContain('export function generateRoomName')
    const imports = roomNamesRaw.match(/^import .+$/gm) ?? []
    expect(imports).toHaveLength(1)
    expect(imports[0]).toContain("from './nickname'")
  })

  it('keeps the copy contract: the reused popover strings serve both surfaces', () => {
    // The join popover is the original surface for both strings.
    expect(joinPopoverRaw).toContain('settings.emptyRoomPassword')
    expect(joinPopoverRaw).toContain('settings.encryptedRoomHint')
    // Issue #294 task 8 + issue #313 task 10 — the popover owns the sealed
    // copy: the home picker reuses `sidebar.sealedRoomLabel` and
    // `sidebar.sealedRoomHint` verbatim, while `sidebar.sealedMetadataNote`
    // stays on the in-chat join popover only.
    for (const key of ['sidebar.sealedRoomLabel', 'sidebar.sealedRoomHint']) {
      expect(joinPopoverRaw).toContain(key)
      expect(roomPickerRaw).toContain(key)
    }
    expect(joinPopoverRaw).toContain('sidebar.sealedMetadataNote')
    expect(roomPickerRaw).not.toContain('sidebar.sealedMetadataNote')
    // The picker side: the hint rides the copied PasswordRow; the
    // empty-password refusal lives in the parent's enter path (the picker
    // is controlled — the enter-time checks are the parent's).
    expect(roomPickerRaw).toContain('settings.encryptedRoomHint')
    expect(onboardingRaw).toContain('settings.emptyRoomPassword')
    // Both key NAMES appear across the picker-side sources.
    for (const key of ['settings.emptyRoomPassword', 'settings.encryptedRoomHint']) {
      expect(roomPickerRaw + onboardingRaw).toContain(key)
    }
  })

  it('ships no retired 100vh-era utility literal in the picker sources or the touched docs', () => {
    // The B4 pin (buildOutput.test.ts): the needle is assembled so the
    // scanner reading THIS file cannot register it as a live Tailwind
    // candidate and defeat its own assertion — not even this test's own
    // title or docblock carries the whole literal.
    const legacyUtility = ['.min-h', '-screen'].join('')
    for (const source of [roomPickerRaw, onboardingRaw, roomNamesRaw, specRaw, featuresRaw, qaChecklistRaw]) {
      expect(source).not.toContain(legacyUtility)
    }
  })
})
