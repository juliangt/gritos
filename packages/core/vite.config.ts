import { resolve } from 'node:path'
import { defineConfig } from 'vite'

/**
 * Issue #437 — the `@gritos/core` library build: six ESM entry points (the
 * package root plus the five optional capability subpaths), built from the
 * SHARED source tree (`src/` — the packages are a build/export layer, the
 * source never moves). The npm dependencies stay external (a library never
 * bundles its own dependency graph — one Trystero instance per consumer),
 * and the feature engines ride the dynamic-import chunks that the lazy
 * seam (src/lib/p2p/featureEngines.ts) pulls at the first swarm join, so
 * the base entry statically carries none of them (verified by
 * scripts/check-sdk-bundles.mjs, which walks the emitted chunk graph).
 *
 * No appId is baked: since #432 the Trystero appId is a runtime config
 * input (`config.appId`), so SDK builds carry no build-environment value.
 */

/** The repo's shared source tree, resolved from this config's location. */
const SRC = resolve(import.meta.dirname, '../../src')

export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    lib: {
      formats: ['es'],
      entry: {
        index: resolve(SRC, 'lib/client/index.ts'),
        dm: resolve(SRC, 'lib/client/modules/dm.ts'),
        files: resolve(SRC, 'lib/client/modules/files.ts'),
        board: resolve(SRC, 'lib/client/modules/board.ts'),
        calls: resolve(SRC, 'lib/client/modules/calls.ts'),
        data: resolve(SRC, 'lib/client/modules/data.ts'),
      },
    },
    rollupOptions: {
      external: ['@trystero-p2p/nostr', 'jsqr'],
      output: {
        // Stable names the exports map points at; shared and lazy engine
        // chunks get hashed names beside them.
        entryFileNames: '[name].js',
        chunkFileNames: 'chunk-[name]-[hash].js',
      },
    },
  },
})
