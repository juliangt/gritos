import { describe, expect, it } from 'vitest'
import spec from '../docs/spec.md?raw'
import features from '../docs/features.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'

/**
 * Release guard for issue #346 — the composer's Markdown help, task-3 docs
 * phase, following the ttlDocs pattern: the §10.4 composer-input bullet is
 * the BINDING CONTRACT for the design, so the docs are pinned alongside the
 * dictionaries they reference. Pins:
 *
 *  1. spec §10.4's rewritten input bullet: the plain placeholder and the
 *     "no static Markdown advertising" decision, the helper bar's
 *     "Markdown help" toggle (`chat.markdownHelpToggle`, `aria-expanded`),
 *     the floating non-modal cheat sheet (`chat.markdownHelpPanelLabel`)
 *     opening upward above the bar — never covering the textarea,
 *     viewport-safe on phones — the full supported subset as
 *     literal-syntax → effect rows, the toggle/Esc/outside-pointer-down
 *     closure with focus return, and the unchanged newline-mode send-paths
 *     hint (audit D15),
 *  2. the OLD design's absence from spec: no "Markdown contextual help"
 *     hint strip wording and no `**bold** · *italic*` strip literal — a
 *     regression guard against the strip sneaking back into the docs,
 *  3. the features reference bullet: the renderer-subset claims stay
 *     truthful (bold, italic, inline code, http/https links only, escaped
 *     raw HTML and `javascript:` URLs, mentioning mentions) while carrying
 *     the on-demand panel (the toggle button, the full-subset cheat sheet)
 *     that replaced the always-visible strip,
 *  4. QA-D15-4's truthful revision (no Markdown strip returns in either
 *     mode — the tips live behind the on-demand toggle), and
 *  5. the dictionaries the docs name: the ten shipped `chat.markdownHelp*`
 *     keys (toggle + panel label + exactly eight effect rows) exist in en
 *     and es, the retired `chat.markdownHint` /
 *     `chat.messagePlaceholderPlain` keys are gone from both, and the
 *     newline hint `chat.enterNewlineHint` survives (the bar's only other
 *     helper text).
 *
 * The markdown is read through vite's `?raw` transform (no `node:fs` — the
 * project deliberately ships no Node types), so the assertions run against
 * the exact bytes on disk.
 */

const MARKDOWN_HELP_EFFECT_KEYS = [
  'chat.markdownHelpBold',
  'chat.markdownHelpItalic',
  'chat.markdownHelpCode',
  'chat.markdownHelpFence',
  'chat.markdownHelpLink',
  'chat.markdownHelpAutolink',
  'chat.markdownHelpMention',
  'chat.markdownHelpBreak',
] as const

describe('composer markdown help documentation (issue #346, task 3)', () => {
  it('rewrites the §10.4 input bullet: plain placeholder, on-demand toggle, floating panel', () => {
    // The plain placeholder and the no-static-advertising decision.
    expect(spec).toContain(
      'a character counter from 3800/4000 and a plain placeholder ("Message…", `chat.messagePlaceholder`',
    )
    expect(spec).toContain('the composer advertises no Markdown statically')
    expect(spec).toContain('the always-on hint strip and the «(Markdown)» placeholder suffix are gone')
    // The toggle and the floating non-modal cheat sheet, opening upward.
    expect(spec).toContain('Markdown help is on demand instead')
    expect(spec).toContain('"Markdown help" toggle (`chat.markdownHelpToggle`, `aria-expanded`)')
    expect(spec).toContain('non-modal cheat sheet ("Markdown formatting", `chat.markdownHelpPanelLabel`)')
    expect(spec).toContain('upward above the bar')
    expect(spec).toContain('never covers the textarea and stays inside a phone viewport')
    // The full supported subset, as literal-syntax → effect rows.
    expect(spec).toContain('listing the full supported subset as literal-syntax → effect rows')
    expect(spec).toContain('`**text**` bold')
    expect(spec).toContain('`*text*` italic')
    expect(spec).toContain('`` `text` `` inline code')
    expect(spec).toContain('triple-backtick fenced blocks')
    expect(spec).toContain('`[text](https://…)` links (http/https)')
    expect(spec).toContain('bare autolinked URLs')
    expect(spec).toContain('`@nickname` mentions and line breaks')
    // The closure contract and the unchanged D15 newline hint.
    expect(spec).toContain('Only the toggle, `Esc` or a pointer-down outside close it')
    expect(spec).toContain('focus returns to the toggle')
    expect(spec).toContain('the newline-mode send-paths hint (`chat.enterNewlineHint`, audit D15) is unchanged')
  })

  it('keeps the old hint-strip design out of spec (regression guard)', () => {
    expect(spec).not.toContain('Markdown contextual help')
    expect(spec).not.toContain('**bold** · *italic*')
  })

  it('carries the on-demand panel in the features bullet with the renderer subset intact', () => {
    // The renderer-subset claims stay truthful, unchanged.
    expect(features).toContain('**Markdown subset**')
    expect(features).toContain('bold, italic, inline code, links (http/https only)')
    expect(features).toContain('raw HTML, script injection and `javascript:` URLs are escaped')
    expect(features).toContain('Mentions highlight and can raise desktop notifications')
    // The on-demand help panel that replaced the always-visible strip.
    expect(features).toContain('The composer teaches this subset on demand (issue #346)')
    expect(features).toContain('an always-visible hint strip is gone')
    expect(features).toContain('"Markdown help" toggle in the composer\'s helper bar opens a floating cheat-sheet panel')
    expect(features).toContain(
      'full supported subset (bold, italic, inline code, fenced blocks, links, autolinked URLs, mentions, line breaks)',
    )
    expect(features).toContain('`syntax → effect` rows')
    expect(features).toContain("the input's placeholder stays plain")
  })

  it('keeps QA-D15-4 truthful: no strip returns, the tips live behind the toggle', () => {
    expect(qaChecklist).toContain('since issue #346 no Markdown strip returns in either mode')
    expect(qaChecklist).toContain('on-demand "Markdown help" toggle')
    expect(qaChecklist).not.toContain('the Markdown tips return')
  })

  it('pins the dictionaries the docs name: ten new keys, two retired, one surviving', () => {
    // Toggle + panel label, in both locales.
    expect(en['chat.markdownHelpToggle']).toBe('Markdown help')
    expect(en['chat.markdownHelpPanelLabel']).toBe('Markdown formatting')
    expect(es['chat.markdownHelpToggle']).toBe('Ayuda de Markdown')
    expect(es['chat.markdownHelpPanelLabel']).toBe('Formato Markdown')
    // Exactly the eight effect rows, no more, no fewer.
    for (const key of MARKDOWN_HELP_EFFECT_KEYS) {
      expect(en[key]).toBeTruthy()
      expect(es[key]).toBeTruthy()
    }
    expect(Object.keys(en).filter((k) => k.startsWith('chat.markdownHelp'))).toHaveLength(10)
    expect(Object.keys(es).filter((k) => k.startsWith('chat.markdownHelp'))).toHaveLength(10)
    // The retired advertising keys are gone from both dictionaries.
    for (const dict of [en, es]) {
      expect('chat.markdownHint' in dict).toBe(false)
      expect('chat.messagePlaceholderPlain' in dict).toBe(false)
    }
    // The newline-mode send-paths hint survives (the D15 helper line).
    expect(en['chat.enterNewlineHint']).toBe('Ctrl/Cmd+Enter sends · Shift+Enter adds a line break')
    expect(es['chat.enterNewlineHint']).toBeTruthy()
  })
})
