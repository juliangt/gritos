import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/**
 * Issue #437 — the `@gritos/widget` library build: a SELF-CONTAINED embed
 * (ESM for bundlers, IIFE for `<script>` CDN embedding). Unlike the core
 * build, nothing is external — a widget embed must run from one file (or
 * one directory) on a static host with no package manager, so the whole
 * client graph, engines included, is inlined (the IIFE build sets
 * inlineDynamicImports: true automatically for the lazy feature engines).
 * The entry is the placeholder mount (src/widget/index.ts — issue #438
 * replaces the guts); the pipeline, the SRI manifest and the budget that
 * wrap it are this issue's deliverable.
 */

/** The repo's shared source tree, resolved from this config's location. */
const SRC = resolve(import.meta.dirname, '../../src')

/**
 * Emits `dist/widget.sri` — the SHA-384 Subresource Integrity manifest for
 * every JS artifact of the build (the `<script>`-embeddable files). Format:
 * the standard `<hash>  <filename>` lines (openssl/sha384sum style), so an
 * integrator can verify a CDN copy with `sha384sum -c`-like tooling or
 * paste the integrity attribute straight into the script tag. Generated at
 * generateBundle/order 'post': every other plugin's emission is already in
 * the bundle, and the hashes are computed over the FINAL bytes.
 */
function gritosSriManifest(): Plugin {
  return {
    name: 'gritos-sri-manifest',
    apply: 'build',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const lines: string[] = []
        for (const file of Object.values(bundle)) {
          if (file.type !== 'chunk') continue
          const integrity = `sha384-${createHash('sha384').update(file.code).digest('base64')}`
          lines.push(`${integrity}  ${file.fileName}`)
        }
        if (lines.length === 0) throw new Error('[gritos-sri-manifest] no JS chunks to hash')
        this.emitFile({
          type: 'asset',
          fileName: 'widget.sri',
          source: `${lines.sort().join('\n')}\n`,
        })
      },
    },
  }
}

export default defineConfig({
  plugins: [gritosSriManifest()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    lib: {
      entry: resolve(SRC, 'widget/index.ts'),
      formats: ['es', 'iife'],
      name: 'GritosWidget',
      fileName: (format) => (format === 'es' ? 'widget.js' : 'widget.iife.js'),
    },
    rollupOptions: {
      output: {
        // STANDALONE, singularly: the lazy feature-engine dynamic imports
        // are inlined into the single ESM file too — a CDN embedder loads
        // exactly one file per format, no sibling chunk fetching.
        inlineDynamicImports: true,
      },
    },
  },
})
