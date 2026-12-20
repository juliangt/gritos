#!/usr/bin/env node
/**
 * Issue #437 — d.ts post-processing for the SDK packages.
 *
 * tsc emits declaration files whose RELATIVE import/export specifiers are
 * extensionless (the sources import `./types`, `../core/contract`, ...).
 * Extensionless relative specifiers in .d.ts files fail under
 * `moduleResolution: "node16" | "nodenext"` consumers, while bundled
 * resolution accepts them — rewriting them to explicit `.js` makes the
 * same declaration tree valid for BOTH worlds (and for bundlers, which
 * resolve `./x.js` → `./x.d.ts` per the standard TS convention).
 *
 * The transform is deliberately narrow: only specifiers that start with
 * `./` or `../` AND have no file extension are rewritten; package
 * specifiers (`@gritos/core`, `react`, ...) are preserved verbatim.
 *
 * Usage: `node scripts/postprocess-dts.mjs [core|widget|react]` — no
 * argument processes every SDK package that has a dist tree.
 */
import { readdirSync, readFileSync, statSync, existsSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(import.meta.url), '..', '..')
const PACKAGES = ['core', 'widget', 'react']
const targets = process.argv[2] ? [process.argv[2]] : PACKAGES

/** Rewrites one declaration file's extensionless relative specifiers. */
function rewrite(source) {
  return source.replace(
    /(from\s*|import\s*\(\s*)(['"])(\.\.?\/[^'"]+)\2/g,
    (match, head, quote, specifier) => {
      if (/\.[a-z]+$/.test(specifier)) return match // already has an extension
      return `${head}${quote}${specifier}.js${quote}`
    },
  )
}

/**
 * Widget + react entry declarations must not reference the mirrored
 * tree OUTSIDE their own package folder, so the dead weight tsc emits for
 * the rest of the program is trimmed here, guarded by an assertion per
 * package (if a future API change breaks the rule, the trim fails loudly
 * instead of shipping broken declarations):
 *
 * - widget: the entry is fully SELF-CONTAINED (no relative imports at
 *   all — the #437 rule, unchanged);
 * - react (#439): the entry re-exports its OWN sibling declarations
 *   (`./hooks`, `./chat` — the subpath entries' types ride the same
 *   folder), so RELATIVE IMPORTS THAT STAY INSIDE `dist/react/` are fine;
 *   an escaping `../` would reference the mirrored tree about to be
 *   trimmed and fails the build.
 *
 * The core package keeps its full mirrored tree: its entries DO reference
 * it (`./client.js`, `./types.js`, ...).
 */
const ENTRY_DTS = { widget: 'widget/index.d.ts', react: 'react/index.d.ts' }

/** The failing pattern per package: widget forbids any relative import,
 * react only imports that escape the react folder (dist/react/). */
const RELATIVE_GUARD = {
  widget: /from\s*['"]\.\.?\/|import\s*\(\s*['"]\.\.?\//,
  react: /from\s*['"]\.\.\/|import\s*\(\s*['"]\.\.\//,
}

let rewritten = 0
for (const name of targets) {
  if (!PACKAGES.includes(name)) throw new Error(`unknown SDK package '${name}'`)
  const dist = join(ROOT, 'packages', name, 'dist')
  if (!existsSync(dist)) throw new Error(`packages/${name}/dist is missing — run the SDK build first`)
  walk(dist)
  trim(name, dist)
}

function trim(name, dist) {
  const entry = ENTRY_DTS[name]
  if (entry === undefined) return
  const entryPath = join(dist, entry)
  if (!existsSync(entryPath)) throw new Error(`packages/${name}/dist/${entry} is missing`)
  const source = readFileSync(entryPath, 'utf8')
  if (RELATIVE_GUARD[name].test(source)) {
    throw new Error(
      `packages/${name} entry declarations gained a relative import outside their own folder — update the trim in scripts/postprocess-dts.mjs`,
    )
  }
  const dead = join(dist, 'lib')
  if (existsSync(dead)) {
    rmSync(dead, { recursive: true, force: true })
    console.log(`postprocess-dts: trimmed dead declaration tree packages/${name}/dist/lib`)
  }
}

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      walk(full)
    } else if (entry.endsWith('.d.ts')) {
      const before = readFileSync(full, 'utf8')
      const after = rewrite(before)
      if (after !== before) {
        writeFileSync(full, after)
        rewritten += 1
      }
    }
  }
}

console.log(`postprocess-dts: rewrote ${rewritten} declaration file(s)`)
