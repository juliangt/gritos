import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { WIDGET_ATTRIBUTES, WIDGET_FEATURES } from '../src/widget/attributes'
import { GRITOS_CHAT_EVENTS } from '../src/widget/index'
import { WIDGET_CSS } from '../src/widget/styles'

/**
 * Issue #441 — the integration-recipes drift guard. The six recipes under
 * `examples/sdk/` are documentation with executable pretensions: they must
 * keep matching the REAL embed surface. This suite pins:
 *
 *  1. EXISTENCE — every recipe directory ships its README and its runnable
 *     page (plus the app module where the recipe documents host JS);
 *  2. the WIDGET recipes' `<gritos-chat>` attribute names against
 *     `WIDGET_ATTRIBUTES` (the element's own `observedAttributes` source),
 *     their `features` tokens against `WIDGET_FEATURES`;
 *  3. every `gritos:*` event name any recipe file listens for against
 *     `GRITOS_CHAT_EVENTS` (the element's dispatch table);
 *  4. every `--gritos-*` theming token a recipe sets against the widget's
 *     shipped stylesheet (`WIDGET_CSS`) — a renamed custom property would
 *     silently drop the recipe's theming;
 *  5. the import paths: widget recipes load the REAL built IIFE, the
 *     headless recipes import the REAL built core dist modules (the
 *     "works today in-repo" contract of docs/sdk.md §7) — and the module
 *     code itself is compile-checked against the package declarations by
 *     `tests/sdkConsumerTypes.test.ts`.
 */

const ROOT = join(import.meta.dirname, '..')
const SDK_EXAMPLES = 'examples/sdk'

interface Recipe {
  /** Directory name under examples/sdk/. */
  readonly dir: string
  /** The persona line the recipe README must carry. */
  readonly persona: string
  /** Whether the recipe hosts a `<gritos-chat>` element. */
  readonly widget: boolean
  /** Whether the recipe imports the headless core dist. */
  readonly core: boolean
  /** Extra files the recipe ships besides README + index.html. */
  readonly extraFiles?: readonly string[]
}

const RECIPES: readonly Recipe[] = [
  { dir: 'class-discussion', persona: 'Static site / Education', widget: true, core: false },
  { dir: 'doc-annotations', persona: 'DevTools / Collaboration', widget: false, core: true, extraFiles: ['app.js'] },
  { dir: 'anonymous-dropbox', persona: 'Journalism / Whistleblowing', widget: true, core: false, extraFiles: ['app.js'] },
  { dir: 'support-line', persona: 'Mental Health / Support', widget: true, core: false, extraFiles: ['app.js'] },
  { dir: 'game-lobby', persona: 'Indie Multiplayer Web Game', widget: false, core: true, extraFiles: ['app.js'] },
  { dir: 'p2p-trade-chat', persona: 'Web3 / DeFi', widget: false, core: true, extraFiles: ['app.js'] },
]

function recipeFile(recipe: Recipe, name: string): string {
  return readFileSync(join(ROOT, SDK_EXAMPLES, recipe.dir, name), 'utf8')
}

/** Extracts the attribute blob of every `<gritos-chat …>` tag in the HTML. */
function widgetTagAttributes(html: string): string[] {
  const tags = [...html.matchAll(/<gritos-chat\b([^>]*)>/g)].map((match) => match[1] ?? '')
  return tags.flatMap((tag) =>
    [...tag.matchAll(/\b([a-z][a-z-]*)=(?:"[^"]*"|'[^']*'|\S+)/g)].map((attr) => attr[1] ?? ''),
  )
}

describe('the six SDK integration recipes exist and are documented (issue #441)', () => {
  it('every recipe directory carries its README and runnable page', () => {
    for (const recipe of RECIPES) {
      const base = join(ROOT, SDK_EXAMPLES, recipe.dir)
      expect(existsSync(join(base, 'README.md')), `${recipe.dir}/README.md`).toBe(true)
      expect(existsSync(join(base, 'index.html')), `${recipe.dir}/index.html`).toBe(true)
      for (const extra of recipe.extraFiles ?? []) {
        expect(existsSync(join(base, extra)), `${recipe.dir}/${extra}`).toBe(true)
      }
      const readme = recipeFile(recipe, 'README.md')
      expect(readme).toContain(recipe.persona)
      // The honest today-vs-post-publish contract: every README says what
      // works in-repo (the local build) and what changes after publish.
      expect(readme).toContain('npm run build:sdk')
      expect(readme).toContain('docs/sdk-security.md')
    }
  })

  it('the docs recipe index lists exactly the six directories', () => {
    const sdkDoc = readFileSync(join(ROOT, 'docs/sdk.md'), 'utf8')
    for (const recipe of RECIPES) {
      expect(sdkDoc).toContain(`examples/sdk/${recipe.dir}/`)
    }
  })
})

/** Global HTML attributes a host may legitimately put on the element (they
 * are not the widget's own vocabulary). */
const GLOBAL_HTML_ATTRIBUTES = new Set([
  'class', 'id', 'style', 'hidden', 'title', 'dir', 'part', 'slot', 'role', 'tabindex',
])

describe('widget recipes speak the real element vocabulary', () => {
  const widgetRecipes = RECIPES.filter((recipe) => recipe.widget)

  it('every <gritos-chat> attribute in the recipes is a real observed attribute', () => {
    for (const recipe of widgetRecipes) {
      const html = recipeFile(recipe, 'index.html')
      const used = widgetTagAttributes(html)
      expect(used.length, `${recipe.dir} embeds a gritos-chat tag`).toBeGreaterThan(0)
      for (const attribute of used) {
        if (GLOBAL_HTML_ATTRIBUTES.has(attribute) || attribute.startsWith('aria-') || attribute.startsWith('data-')) {
          continue
        }
        expect(
          (WIDGET_ATTRIBUTES as readonly string[]).includes(attribute),
          `${recipe.dir} uses unknown attribute '${attribute}'`,
        ).toBe(true)
      }
    }
  })

  it('every features token is a real feature', () => {
    for (const recipe of widgetRecipes) {
      const html = recipeFile(recipe, 'index.html')
      for (const match of html.matchAll(/features="([^"]*)"/g)) {
        for (const token of (match[1] ?? '').split(',')) {
          const feature = token.trim().toLowerCase()
          if (feature === '') continue
          expect(
            (WIDGET_FEATURES as readonly string[]).includes(feature),
            `${recipe.dir} enables unknown feature '${feature}'`,
          ).toBe(true)
        }
      }
    }
  })

  it('every gritos:* event a recipe references is a real dispatched event', () => {
    // Only QUOTED occurrences count — a listener string in code. Prose may
    // name storage keys (`gritos:tofu`) that are not events.
    const realEvents = Object.values(GRITOS_CHAT_EVENTS) as string[]
    const eventRef = /['"`](gritos:[a-z-]+)['"]/g
    for (const recipe of [...widgetRecipes, ...RECIPES.filter((r) => r.core)]) {
      const sources = ['index.html', ...(recipe.extraFiles ?? [])].map((name) =>
        recipeFile(recipe, name),
      )
      for (const source of sources) {
        for (const match of source.matchAll(eventRef)) {
          expect(
            realEvents.includes(match[1] ?? ''),
            `${recipe.dir} references unknown event '${match[1]}'`,
          ).toBe(true)
        }
      }
    }
  })

  it('every --gritos-* theming token a recipe sets exists in the shipped stylesheet', () => {
    for (const recipe of widgetRecipes) {
      const html = recipeFile(recipe, 'index.html')
      for (const match of html.matchAll(/--gritos-[a-z0-9-]+/g)) {
        expect(
          WIDGET_CSS.includes(match[0]),
          `${recipe.dir} themes unknown custom property '${match[0]}'`,
        ).toBe(true)
      }
    }
  })

  it('widget recipes load the real built IIFE (the in-repo contract)', () => {
    for (const recipe of widgetRecipes) {
      expect(recipeFile(recipe, 'index.html')).toContain(
        'src="../../../packages/widget/dist/widget.iife.js"',
      )
    }
  })
})

describe('headless recipes import the real built core dist', () => {
  const coreRecipes = RECIPES.filter((recipe) => recipe.core)

  it('every core import targets the local build path (docs/sdk.md §7)', () => {
    for (const recipe of coreRecipes) {
      const appJs = recipeFile(recipe, 'app.js')
      const imports = [...appJs.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1] ?? '')
      expect(imports.length, `${recipe.dir} imports the SDK`).toBeGreaterThan(0)
      for (const specifier of imports) {
        expect(
          specifier.startsWith('../../../packages/core/dist/'),
          `${recipe.dir} imports '${specifier}' — expected the local core dist`,
        ).toBe(true)
      }
    }
  })

  it('the data channel recipe uses the real topic contract in its copy', () => {
    // game-lobby documents the topic rules; keep them aligned with the
    // capability module's contract (docs/sdk.md §4.5).
    const readme = recipeFile(RECIPES[4], 'README.md')
    expect(readme).toContain('1..64 chars')
    expect(readme).toContain('48 KiB')
    expect(readme).toContain('120/min')
  })

  it('the trade-chat recipe documents the real verifyContact verdicts', () => {
    const appJs = recipeFile(RECIPES[5], 'app.js')
    for (const verdict of ['verified', 'mismatch', 'unknown-peer', 'invalid-payload']) {
      expect(appJs).toContain(`'${verdict}'`)
    }
  })
})
