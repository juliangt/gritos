import { resolve } from 'node:path'
import { defineConfig } from 'vite'

/**
 * Issue #437 — the `@gritos/react` library build: one ESM entry with the
 * react runtime and @gritos/core kept EXTERNAL (both are the package's
 * declared dependency/peer surface — the react bundle must never carry a
 * second client instance, see the entry's docblock). The full hooks
 * surface is issue #439; this build wires the package, the peer
 * declarations and the declarations pipeline.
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
      entry: { react: resolve(SRC, 'react/index.ts') },
    },
    rollupOptions: {
      external: ['react', 'react-dom', 'react/jsx-runtime', '@gritos/core'],
      output: {
        entryFileNames: '[name].js',
      },
    },
  },
})
