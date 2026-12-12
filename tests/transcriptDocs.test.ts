import { describe, expect, it } from 'vitest'
import featuresRaw from '../docs/features.md?raw'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import readmeRaw from '../README.md?raw'
import { en } from '../src/i18n/en'
import { transcriptToMarkdown } from '../src/lib/transcriptExport'

/**
 * Release guard for issue #390 (transcript export) — task 3's docs half,
 * pinned against the exact bytes on disk (the voiceNotesDocs recipe: vite's
 * `?raw` transform, no `node:fs` — the project deliberately ships no Node
 * types). The pins match on STABLE phrases this issue's own prose
 * introduced — never on full sentences of neighboring sections — so
 * re-wording a neighbor cannot break them, while dropping any of the
 * documented facts does:
 *
 *  1. features.md's "Input & polish" block (the composer-features section
 *     where voice notes landed) carries the transcript-export bullet: the
 *     entry on BOTH header surfaces (room + DM, the shared component), the
 *     two formats with the filename scheme, the Markdown fidelity points
 *     (own/system/action lines, reactions, the queued/not-confirmed/
 *     recovered markers, expired-absent), the verbatim round-trippable
 *     JSON dump and the read-only ethos with the fixed-English artifact;
 *  2. the shipped copy the docs quote, in lockstep (the fileTransferDocs
 *     mold): the four frozen `export.*` strings (trigger name, both
 *     actions, the honest subline) and the provenance line — quoted by
 *     features.md verbatim AND emitted by the module itself, so the doc
 *     and the code cannot drift apart silently;
 *  3. the QA matrix carries the eight QA-390 rows for every behavior the
 *     task names — the three headers, both downloads with the filename
 *     scheme, the markdown fidelity markers, the JSON round-trip,
 *     expired-absent, zero persistence/no network, the Blob-less no-op
 *     and dismissal exporting nothing;
 *  4. the README's "Ephemeral & consent" list carries the one-clause
 *     mention, next to the no-persistence claims it literalizes.
 */
describe('transcript export documentation (issue #390, task 3)', () => {
  it('features.md carries the transcript-export bullet with both header surfaces and the popover', () => {
    expect(featuresRaw).toContain('**Transcript export (issue #390)**')
    // One shared entry on all three conversation surfaces.
    expect(featuresRaw).toContain("an \"Export the conversation\" button in the room header's trailing action cluster")
    expect(featuresRaw).toContain("the DM header's control group")
    expect(featuresRaw).toContain('the same shared `TranscriptExportButton`')
    expect(featuresRaw).toContain('(room, peer DM, trackerless manual-invite DM)')
    // The two-action popover with the honest subline.
    expect(featuresRaw).toContain('**Download as Markdown** and **Download as JSON**')
    expect(featuresRaw).toContain('"Read-only — nothing is saved until you download a file."')
    // Read-only input: the in-memory feed, verbatim.
    expect(featuresRaw).toContain("the active conversation's in-memory 500-FIFO feed")
  })

  it('features.md pins the filename scheme and the Markdown fidelity points', () => {
    // Filenames: rooms ride the room name, DMs stay generic.
    expect(featuresRaw).toContain('`gritos-transcript-<room>.md` / `.json`')
    expect(featuresRaw).toContain('the generic `gritos-transcript-dm.md` / `.json`')
    expect(featuresRaw).toContain('none belongs in a filename (the `gritos-board.png` rule)')
    // The markdown header block, with the provenance line verbatim.
    expect(featuresRaw).toContain('(`room` / `direct message` / `manual direct message`)')
    expect(featuresRaw).toContain('the export timestamp in local-clock digits')
    expect(featuresRaw).toContain(
      "This transcript was exported from Gritos' in-memory session feed; it was never stored anywhere.",
    )
    // Per-row fidelity.
    expect(featuresRaw).toContain('one `[HH:MM] **nick**: text` line per row')
    expect(featuresRaw).toContain('own messages marked `(you)`')
    expect(featuresRaw).toContain('keyed on the store\'s own-identity field, never a nick comparison')
    expect(featuresRaw).toContain('system lines italic verbatim')
    expect(featuresRaw).toContain('`/me` actions as italic actions')
    expect(featuresRaw).toContain('(`(👍 ×2)` for two reactors, a bare `(👍)` for one)')
    expect(featuresRaw).toContain('`(queued)`, `(not confirmed)`, `(recovered)`')
    expect(featuresRaw).toContain('the same delivered-wins semantics as the message renderer')
  })

  it('features.md pins the expired-absent honesty, the JSON dump and the read-only ethos', () => {
    expect(featuresRaw).toContain('TTL-expired and FIFO-trimmed messages are simply absent')
    expect(featuresRaw).toContain('the export is exactly what the user sees, never a resurrection')
    expect(featuresRaw).toContain("`{ app: 'gritos', exportedAt, conversation: { kind, id?, label }, messages: [...] }`")
    expect(featuresRaw).toContain('with every store field verbatim')
    expect(featuresRaw).toContain('`JSON.parse` yields the input rows deep-equal')
    // The read-only ethos and the degrade-quietly contract.
    expect(featuresRaw).toContain('The ethos is read-only over memory')
    expect(featuresRaw).toContain('no storage write, no network call, no clipboard side effect')
    expect(featuresRaw).toContain('a browser without Blob support no-ops silently')
    // Fixed-English artifact; only the popover chrome is translated.
    expect(featuresRaw).toContain('The export document itself is fixed English on purpose')
    expect(featuresRaw).toContain('only the popover chrome is translated')
  })

  it('pins the shipped copy the docs quote, in lockstep', () => {
    // The frozen `export.*` strings the features bullet quotes verbatim.
    expect(en['export.buttonAria']).toBe('Export the conversation')
    expect(en['export.markdownAction']).toBe('Download as Markdown')
    expect(en['export.jsonAction']).toBe('Download as JSON')
    expect(en['export.memoryNote']).toBe('Read-only — nothing is saved until you download a file.')
    // The provenance line is a module-emitted fact, not just doc prose: the
    // docs quote exactly what every exported markdown file carries.
    const doc = transcriptToMarkdown({ kind: 'room', label: '#dev' }, [], new Date(0))
    expect(doc).toContain(
      "This transcript was exported from Gritos' in-memory session feed; it was never stored anywhere.",
    )
  })

  it('the QA matrix carries the eight QA-390 rows', () => {
    expect(qaChecklistRaw).toContain('## Transcript export (issue #390)')
    for (let i = 1; i <= 8; i += 1) {
      // The table pads the # column to the widest id (QA-390-1 is one
      // digit, but the header pads too) — match the cell with flexible
      // spacing, not a literal pipe pair.
      expect(qaChecklistRaw).toMatch(new RegExp(`\\| QA-390-${i} +\\|`))
    }
    // The honesty-critical rows the task names, as stable fragments.
    expect(qaChecklistRaw).toContain('renders on the room, the room-backed DM and the manual-invite DM headers')
    expect(qaChecklistRaw).toContain('`gritos-transcript-dev.md` then `gritos-transcript-dev.json`')
    expect(qaChecklistRaw).toContain('`gritos-transcript-dm.md` and `gritos-transcript-dm.json` for BOTH DM surfaces')
    expect(qaChecklistRaw).toContain('the fixed order `(queued)` → `(not confirmed)` → `(recovered)`')
    expect(qaChecklistRaw).toContain('`messages` parses back deep-equal to the store\'s feed rows')
    expect(qaChecklistRaw).toContain('The expired row is absent from the Markdown and from the JSON')
    expect(qaChecklistRaw).toContain('Still exactly the five `gritos:*` keys')
    expect(qaChecklistRaw).toContain('the export fires NO request')
    expect(qaChecklistRaw).toContain('A silent no-op: no throw, no console noise')
    expect(qaChecklistRaw).toContain('No file is written, no download starts')
  })

  it('the README features list carries the one-clause mention in Ephemeral & consent', () => {
    expect(readmeRaw).toContain('**Transcript export**')
    expect(readmeRaw).toContain('it reads only the in-memory feed')
    expect(readmeRaw).toContain('expired messages are simply absent')
    expect(readmeRaw).toContain('nothing is saved until you choose to download')
  })
})
