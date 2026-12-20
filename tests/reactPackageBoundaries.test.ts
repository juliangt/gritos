import { describe, expect, it } from 'vitest'
import { build, type BuildOptions } from 'esbuild'

/**
 * Issue #439 — the react adapter's import-graph contract, verified by REAL
 * bundling (the clientModuleBoundaries mold):
 *
 * 1. NO ZUSTAND IN THE HOST: bundling the adapter's three entries pulls no
 *    zustand (and no SPA store/i18n/component module) — the acceptance
 *    criterion "does not require Zustand in the host application".
 * 2. REACT IS A PEER, NOT A DEPENDENCY: every entry imports react (the
 *    bundler resolves it as an external) and never inlines it.
 * 3. THE CLIENT IS THE PACKAGE DEPENDENCY: the entries reference
 *    `@gritos/core` (and the companions its `data`/`dm` subpaths) as
 *    module specifiers — one client instance per page, the engine's
 *    guardrail; the capability attachment's identity depends on it.
 *
 * The builds mark the package surface external: this pins the SOURCE-LEVEL
 * import graph of the workspace (a fresh checkout needs no built dist).
 */

const EXTERNAL = [
  'react',
  'react-dom',
  'react/jsx-runtime',
  '@gritos/core',
  '@gritos/core/data',
  '@gritos/core/dm',
]

async function bundleEntry(entry: string): Promise<string> {
  const options: BuildOptions = {
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    external: EXTERNAL,
    logLevel: 'silent',
    legalComments: 'none',
  }
  const result = await build(options)
  const outputFiles = result.outputFiles ?? []
  return outputFiles.map((file) => file.text).join('\n')
}

describe('react adapter import graph (issue #439)', () => {
  it.each([
    ['src/react/index.ts', '@gritos/core'],
    ['src/react/data.ts', '@gritos/core/data'],
    ['src/react/dm.ts', '@gritos/core/dm'],
  ])('%s bundles without zustand, with react and the client as imports', async (entry, clientSpecifier) => {
    const output = await bundleEntry(entry)
    // No zustand anywhere in the graph:
    expect(output).not.toContain('zustand')
    // No SPA modules (stores/bootstrap/i18n/components would pull zustand
    // or app code in):
    expect(output).not.toContain('useAppStore')
    expect(output).not.toContain('bindGritosCore')
    expect(output).not.toContain('translate')
    // react and the client stay package-specifier imports:
    expect(output).toMatch(/from\s*["']react/)
    expect(output).toContain(clientSpecifier)
  })
})
