import { describe, expect, it } from 'vitest'
import { build, type BuildOptions } from 'esbuild'
import { readFileSync } from 'node:fs'

/**
 * Issue #435 — the tree-shakability boundary, verified by REAL bundling
 * (the source-level half of the issue's bundle-analysis acceptance
 * criterion; #437 owns the npm/subpath build that turns it into the
 * package contract). Three facts are pinned:
 *
 * 1. THE BASE CLIENT NEVER PULLS A CAPABILITY MODULE: bundling
 *    `createGritosClient`'s entry (`src/lib/client/client.ts`) produces an
 *    output that contains NONE of the capability symbols
 *    (`withDirectMessages` / `withFileTransfer` / `withBoard` /
 *    `withCalls`) and never references the jsqr QR decoder — an embedder
 *    importing only the base client carries no capability code.
 * 2. EACH CAPABILITY IS PULLED ONLY BY ITS OWN ENTRY: bundling each
 *    `src/lib/client/modules/*.ts` entry emits exactly its own `withX`
 *    symbol (the modules do not drag each other in).
 * 3. THE jsqr LAZY LOADING IS PRESERVED: the DM module (the only one that
 *    reaches `src/lib/qrScan.ts`, for `verifyContact`'s payload parser)
 *    carries no jsqr reference at all — the tree-shaken entry keeps only
 *    the payload parser — and the source-level laziness contract of
 *    `qrScan.ts` (the ONE dynamic `import('jsqr')`) stays pinned, so the
 *    ~250 KB decoder keeps loading exactly where it does today.
 *
 * The builds mark the npm dependencies external: this test pins the
 * SOURCE-LEVEL import graph of the workspace, not dependency bundling.
 * Entry paths are relative to the project root (the vitest cwd), and the
 * file reads ride the `node-builtins.d.ts` shim (no @types/node — the
 * buildOutput.test.ts discipline).
 */

/** The npm packages the boundary builds leave outside (source graph only). */
const EXTERNAL = [
  'jsqr',
  'qrcode-generator',
  'react',
  'react-dom',
  'zustand',
  '@trystero-p2p/*',
]

async function bundleSource(entry: string): Promise<string> {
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
  // write:false guarantees in-memory outputs; the guard is for the type.
  const outputFiles = result.outputFiles ?? []
  return outputFiles.map((file) => file.text).join('\n')
}

describe('capability module boundaries (issue #435 tree-shakability)', () => {
  it('the base client bundle contains no capability module and no jsqr reference', async () => {
    const output = await bundleSource('src/lib/client/client.ts')
    // No capability surface:
    expect(output).not.toContain('withDirectMessages')
    expect(output).not.toContain('withFileTransfer')
    expect(output).not.toContain('withBoard')
    expect(output).not.toContain('withCalls')
    // No capability-module file markers either (the emitter, the guard):
    expect(output).not.toContain('CapabilityEvents')
    expect(output).not.toContain('beginCapabilityAttach')
    // The QR decoder never rides the base import:
    expect(output).not.toContain('jsqr')
  })

  it('each capability entry pulls exactly its own withX symbol', async () => {
    const entries: readonly [entry: string, symbol: string][] = [
      ['src/lib/client/modules/dm.ts', 'withDirectMessages'],
      ['src/lib/client/modules/files.ts', 'withFileTransfer'],
      ['src/lib/client/modules/board.ts', 'withBoard'],
      ['src/lib/client/modules/calls.ts', 'withCalls'],
    ]
    for (const [entry, symbol] of entries) {
      const output = await bundleSource(entry)
      expect(output, entry).toContain(`function ${symbol}`)
      // The siblings stay out of this entry's bundle:
      for (const [, other] of entries) {
        if (other === symbol) continue
        expect(output, `${entry} must not pull ${other}`).not.toContain(`function ${other}`)
      }
    }
  })

  it('the DM module never pulls the jsqr decoder (and its laziness stays pinned)', async () => {
    const output = await bundleSource('src/lib/client/modules/dm.ts')
    // The DM capability reaches `qrScan.ts` ONLY for `parseContactFingerprint`
    // (verifyContact's payload parser): the tree-shaken bundle carries no
    // jsqr reference at all — the ~250 KB decoder stays out of every
    // capability entry that does not import the camera scanner.
    expect(output).not.toContain('jsqr')
    // The laziness contract itself is source-pinned: qrScan.ts loads jsqr
    // through the ONE dynamic import and never a static pull (the docblock's
    // "the ONLY place the package is ever referenced").
    const qrScanSource = readFileSync('src/lib/qrScan.ts', 'utf8')
    expect(qrScanSource).toMatch(/await import\('jsqr'\)/)
    expect(qrScanSource).not.toMatch(/from\s+'jsqr'/)
  })

  it('the client factory source never imports the capability modules (the structural pin)', () => {
    // Belt and braces beside the bundle assertion above: the source-level
    // rule the #437 subpath build maps — `client.ts` (and the client state)
    // import none of `src/lib/client/modules/*`.
    const clientSource = readFileSync('src/lib/client/client.ts', 'utf8')
    expect(clientSource).not.toMatch(/from\s+'\.\.?\/(modules|capabilities)/)
    const stateSource = readFileSync('src/lib/client/clientState.ts', 'utf8')
    expect(stateSource).not.toMatch(/from\s+'\.\.?\/(modules|capabilities)/)
  })
})
