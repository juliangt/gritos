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
 * Widget + react entry declarations are SELF-CONTAINED (their public APIs
 * reference only their own types, or the external `@gritos/core`), so the
 * mirrored declaration tree tsc emits for the rest of the program is dead
 * weight in the published package — trimmed here, guarded by an assertion
 * that the entry d.ts really has no relative imports (if a future API
 * change adds one, the trim fails loudly instead of shipping broken
 * declarations). The core package keeps its full mirrored tree: its
 * entries DO reference it (`./client.js`, `./types.js`, ...).
 */
const ENTRY_DTS = { widget: 'widget/index.d.ts', react: 'react/index.d.ts' }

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
  if (/from\s*['"]\.\.?\/|import\s*\(\s*['"]\.\.?\//.test(source)) {
    throw new Error(
      `packages/${name} entry declarations gained a relative import — update the trim in scripts/postprocess-dts.mjs`,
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
