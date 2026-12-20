import { resolve } from 'node:path'
import { defineConfig } from 'vite'

/**
 * Issue #439 — the `@gritos/react` library build: the three ESM entries of
 * the package (the main adapter, plus the OPTIONAL companion hooks the
 * exports map publishes as `@gritos/react/data` and `@gritos/react/dm`)
 * with the react runtime and @gritos/core kept EXTERNAL (they are the
 * package's declared dependency/peer surface — the react bundle must
 * never carry a second client instance, nor react itself; the externals
 * are matched as a PREFIX so the core subpath specifiers the companions
 * import (`@gritos/core/data`, `@gritos/core/dm`) resolve through the
 * core package's own exports map at the consumer's end).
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
        react: resolve(SRC, 'react/index.ts'),
        data: resolve(SRC, 'react/data.ts'),
        dm: resolve(SRC, 'react/dm.ts'),
      },
    },
    rollupOptions: {
      external: [
        'react',
        'react-dom',
        'react/jsx-runtime',
        /^@gritos\/core(\/.*)?$/,
      ],
      output: {
        entryFileNames: '[name].js',
      },
    },
  },
})
