import { describe, expect, it } from 'vitest'
import noticesTxt from '../public/third-party-notices.txt?raw'
import {
  ABOUT_CATALOG,
  APACHE_NOTICE_TEXT,
  MIT_PERMISSION_TEXT,
  renderThirdPartyNotices,
} from '../src/components/about/aboutCatalog'

/**
 * Drift guard for the standalone third-party notice (issue #289, task 2).
 * `public/third-party-notices.txt` is a generated artifact: the one
 * renderer `renderThirdPartyNotices()` builds the document from the
 * catalogue, and the file on disk must be its return value — byte for
 * byte. A hand edit that survives here would fork the notice from the
 * catalogue the About tab (task 3) renders, and a catalogue edit without
 * regenerating the file would ship a hosted notice stale against the
 * bundled one. The central assertion pins the file to the renderer's exact
 * bytes (trailing newline included); the surrounding checks are sanity
 * guards on the renderer's own output shape, so a structural regression in
 * the template fails with a message that names the missing piece instead
 * of only a byte-diff.
 *
 * The notice covers the shipped bundle only — the `runtime` scope — so a
 * build-scope package name appearing anywhere in the file means the
 * renderer grew wrong scope and is asserted impossible per entry.
 *
 * The file is read through vite's `?raw` transform (no `node:fs` — the
 * project deliberately ships no Node types), so the assertions run against
 * the exact bytes on disk, and `renderThirdPartyNotices()` is imported
 * straight from the pure catalogue module (no DOM, no React, no Node APIs).
 */

const RUNTIME = ABOUT_CATALOG.filter((entry) => entry.scope === 'runtime')
const BUILD = ABOUT_CATALOG.filter((entry) => entry.scope === 'build')

describe('third-party notice file (issue #289, task 2)', () => {
  it('is byte-exact renderThirdPartyNotices() output', () => {
    // One source, two outputs: the file must never diverge from the
    // renderer — regenerate it after any catalogue or template edit rather
    // than editing it by hand. Byte equality is the whole guard.
    expect(noticesTxt).toBe(renderThirdPartyNotices())
  })

  it('ends with exactly one trailing newline', () => {
    // Plain-text documents that lose their final newline diff noisily and
    // concatenate badly; a doubled one would mean the renderer appended
    // blank lines at the end. Both drift directions fail explicitly here
    // (and implicitly in the byte pin above).
    expect(noticesTxt.endsWith('\n')).toBe(true)
    expect(noticesTxt.endsWith('\n\n')).toBe(false)
  })

  it('lists every runtime library with its exact version, copyright and repository', () => {
    // The per-library rows are the notice's legal payload: a version, a
    // copyright line or a repository URL dropped or reworded in the
    // renderer's template fails here per entry, naming the library.
    for (const entry of RUNTIME) {
      expect(noticesTxt, `${entry.name}: its "name version" row is missing`).toContain(
        `${entry.name} ${entry.version}`,
      )
      expect(noticesTxt, `${entry.name}: its copyright line is missing`).toContain(
        `Copyright line: ${entry.copyright}`,
      )
      expect(noticesTxt, `${entry.name}: its repository URL is missing`).toContain(
        `Repository: ${entry.repository}`,
      )
    }
  })

  it('renders one "Copyright line:" row per runtime entry', () => {
    // Counts, not just presence: a duplicated or swallowed row (a library
    // rendered twice, one entry silently skipped by a broken map) passes
    // every toContain above but trips this.
    expect(noticesTxt.split('Copyright line: ').length - 1).toBe(RUNTIME.length)
  })

  it('repeats every MIT runtime copyright line above the MIT permission text', () => {
    // The "The MIT license" section prints the MIT entries' copyright lines
    // once more — the lines MIT's grant text refers to as "the above
    // copyright notice" — followed by the permission block; a renderer that
    // lost that list would ship a permission text with nothing above it.
    // Since issue #392 the list covers ONLY the MIT entries: a non-MIT
    // library's line must never sit under MIT's grant (pinned below).
    const mitEntries = RUNTIME.filter((entry) => entry.license === 'MIT')
    expect(mitEntries.length, 'the runtime group must still carry MIT entries').toBeGreaterThan(0)
    for (const entry of mitEntries) {
      expect(
        noticesTxt,
        `${entry.name}: its copyright line is missing from the MIT section`,
      ).toContain(entry.copyright)
    }
  })

  it('gives the non-MIT runtime library its own Apache-2.0 section, never the MIT one', () => {
    // Issue #392 — jsqr ships Apache-2.0: the notice must state the license
    // split honestly. Its copyright line and the appendix notice that
    // license requires appear in the jsqr section, and the MIT section
    // (bounded by the two section headers) must NOT contain them — a
    // copyright line above the wrong grant is a false license claim.
    const jsqr = RUNTIME.find((entry) => entry.name === 'jsqr')
    expect(jsqr, 'the catalogue must carry the jsqr entry').toBeDefined()
    expect(jsqr?.license).toBe('Apache-2.0')
    const mitSection = noticesTxt.slice(
      noticesTxt.indexOf('The MIT license'),
      noticesTxt.indexOf('Apache-2.0 — jsqr'),
    )
    expect(mitSection).not.toContain('jsqr')
    expect(mitSection, 'jsqr must not sit under the MIT grant').not.toContain(jsqr!.copyright)
    const apacheSection = noticesTxt.slice(noticesTxt.indexOf('Apache-2.0 — jsqr'))
    expect(apacheSection).toContain(jsqr!.copyright)
    expect(apacheSection, 'the Apache section must carry the appendix notice').toContain(
      APACHE_NOTICE_TEXT,
    )
    expect(APACHE_NOTICE_TEXT).toContain('http://www.apache.org/licenses/LICENSE-2.0')
  })

  it('prints the MIT permission text exactly once', () => {
    // The permission text covers all eight libraries collectively, so the
    // renderer emits it a single time: a per-library repetition would mean
    // the document doubled its grant block, and a total absence would ship
    // copyright lines without their license.
    expect(noticesTxt.split(MIT_PERMISSION_TEXT).length - 1).toBe(1)
  })

  it("closes with gritos' own MIT notice and the repository LICENSE link", () => {
    // gritos is MIT too, so the shipped permission text covers it as well —
    // the closing section states the holder and points at the full LICENSE.
    // The holder string is the same one tests/aboutCatalog.test.ts pins in
    // its task-2 groundwork describe.
    expect(noticesTxt).toContain('Copyright (c) 2026 Julián Garcia Tuñón')
    expect(noticesTxt).toContain('gritos is licensed under the MIT License')
    expect(noticesTxt).toContain('https://github.com/juliangt/gritos/blob/main/LICENSE')
  })

  it('names no build-scope package — the notice covers shipped code only', () => {
    // The notice announces what runs in the visitor's browser. A build
    // tool (vite, eslint, vitest, ...) appearing in it means the renderer
    // grew wrong scope — the announcement would be false — so every build
    // entry is asserted absent from the file, by name.
    for (const entry of BUILD) {
      expect(
        noticesTxt.includes(entry.name),
        `"${entry.name}" is build-scope but appears in the notice — ` +
          'the renderer must cover the runtime scope only',
      ).toBe(false)
    }
  })
})
