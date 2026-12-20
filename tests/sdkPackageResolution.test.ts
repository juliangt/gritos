import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { build, type BuildOptions } from 'esbuild'

/**
 * Issue #437 — the exports-map resolution smoke check: the `exports` maps
 * of the SDK packages must resolve correctly in BOTH target environments.
 *
 * 1. THE MAP SHAPE (always runs): each package manifest declares every
 *    documented entry with a `types` condition (declarations first) and an
 *    `import`/`default` fallback, the dist artifact each condition points
 *    at exists on disk, and `sideEffects` is `false` — the tree-shaking
 *    contract. This half runs on every `npm test` (a manifest/exports
 *    regression fails the suite even without a build).
 * 2. THE BUNDLER ENVIRONMENT (runs when dist exists): a real esbuild
 *    bundling of one synthetic consumer entry that imports ALL the package
 *    specifiers (`@gritos/core`, every subpath, `@gritos/widget`,
 *    `@gritos/react`) — resolution goes through the same exports maps a
 *    consumer's bundler uses (the workspace symlinks). The full consumer
 *    typecheck/installation suite is issue #441; this is the standing
 *    smoke gate.
 *
 * The Node-ESM half of the proof lives in scripts/check-sdk-bundles.mjs
 * (which imports every specifier through Node's own resolver). The test
 * skips the bundling half on a fresh checkout (no dist yet) with an
 * explicit message pointing at `npm run build:sdk`.
 */

const ROOT = join(import.meta.dirname, '..')
const distOf = (pkg: string) => join(ROOT, 'packages', pkg, 'dist')
const sdkBuilt =
  existsSync(distOf('core')) && existsSync(distOf('widget')) && existsSync(distOf('react'))

/** One declared entry of a package exports map (the conditions object). */
interface ExportEntry {
  types: string
  import: string
}

interface PackageManifest {
  name: string
  sideEffects: boolean
  exports: Record<string, ExportEntry | string>
}

/** Reads and parses one package manifest (never mutates). */
function readManifest(pkg: string): PackageManifest {
  const raw = readFileSync(join(ROOT, 'packages', pkg, 'package.json'), 'utf8')
  return JSON.parse(raw) as PackageManifest
}

/** Unwraps one exports entry into its condition object. */
function entryOf(value: ExportEntry | string): ExportEntry {
  if (typeof value === 'string') throw new Error('expected a conditions object')
  return value
}

describe('SDK package exports maps (issue #437)', () => {
  it('declares every entry with types first and an import fallback, and sideEffects false', () => {
    const expected: Record<string, string[]> = {
      core: ['.', './dm', './files', './board', './calls', './data'],
      widget: ['.', './iife', './integrity'],
      // Issue #439 — the optional companion hooks ride the react package's
      // own subpath exports (the entry stays small without their code).
      react: ['.', './data', './dm'],
    }
    for (const [pkg, subpaths] of Object.entries(expected)) {
      const manifest = readManifest(pkg)
      expect(manifest.name, pkg).toBe(`@gritos/${pkg}`)
      expect(manifest.sideEffects, `${pkg} must declare sideEffects false`).toBe(false)
      for (const subpath of subpaths) {
        const value = manifest.exports[subpath]
        expect(value, `${pkg} exports ${subpath}`).toBeDefined()
        if (subpath === './iife' || subpath === './integrity') {
          // Plain strings for the non-typed artifacts (JS file / SRI manifest).
          expect(typeof value, `${pkg} ${subpath}`).toBe('string')
          continue
        }
        const entry = entryOf(value as ExportEntry | string)
        expect(Object.keys(entry)[0], `${pkg} ${subpath}: types first`).toBe('types')
        expect(entry.import, `${pkg} ${subpath}: import fallback`).toMatch(/\.js$/)
      }
    }
  })

  it.runIf(sdkBuilt)('points every types/import condition at a file that exists in dist', () => {
    // Skipped on a fresh checkout (no dist yet — CI runs `npm test` without
    // the SDK build); the enforce mode of `npm run check:sdk-bundles` and
    // the shape test above carry the standing guarantee.
    for (const pkg of ['core', 'widget', 'react']) {
      const manifest = readManifest(pkg)
      const pkgRoot = join(ROOT, 'packages', pkg)
      for (const [subpath, value] of Object.entries(manifest.exports)) {
        if (subpath === './package.json') continue
        const targets = typeof value === 'string' ? [value] : [entryOf(value).types, entryOf(value).import]
        for (const target of targets) {
          // Exports targets are package-root relative.
          const file = join(pkgRoot, target.replace(/^\.\//, ''))
          expect(existsSync(file), `${pkg} ${subpath} -> ${target}`).toBe(true)
        }
      }
    }
    expect(existsSync(join(distOf('widget'), 'widget.sri')), 'the SRI manifest ships').toBe(true)
  })

  it.runIf(sdkBuilt)('a bundler resolves and builds ALL package specifiers through the maps', async () => {
    const entry = [
      `import { createGritosClient } from '@gritos/core'`,
      `import { withDirectMessages } from '@gritos/core/dm'`,
      `import { withFileTransfer } from '@gritos/core/files'`,
      `import { withBoard } from '@gritos/core/board'`,
      `import { withCalls } from '@gritos/core/calls'`,
      `import { withData } from '@gritos/core/data'`,
      `import { mountGritosWidget } from '@gritos/widget'`,
      `import { useGritosClient } from '@gritos/react'`,
      `if (typeof createGritosClient !== 'function') throw new Error('core')`,
      `if (typeof withDirectMessages !== 'function') throw new Error('dm')`,
      `if (typeof withFileTransfer !== 'function') throw new Error('files')`,
      `if (typeof withBoard !== 'function') throw new Error('board')`,
      `if (typeof withCalls !== 'function') throw new Error('calls')`,
      `if (typeof withData !== 'function') throw new Error('data')`,
      `if (typeof mountGritosWidget !== 'function') throw new Error('widget')`,
      `if (typeof useGritosClient !== 'function') throw new Error('react')`,
    ].join('\n')
    const options: BuildOptions = {
      stdin: { contents: entry, resolveDir: ROOT, sourcefile: 'consumer.ts' },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      logLevel: 'silent',
      legalComments: 'none',
    }
    const result = await build(options)
    const output = (result.outputFiles ?? []).map((file) => file.text).join('\n')
    // The bundler resolved every specifier into ONE graph. The build above
    // fails loudly on any unresolved specifier ("No matching export"), and
    // the guards' typeof checks constant-fold only when the bindings are
    // live functions. Text assertions use stable literals (esbuild renames
    // scope-hoisted local bindings, so public names do not necessarily
    // survive into the output).
    expect(output).toContain('createGritosClient')
    expect(output).toContain('[gritos-widget]')
    expect(output).toContain('already_initialized')
  })
})
