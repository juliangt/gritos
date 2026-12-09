import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { defineConfig, type Plugin } from 'vitest/config'
import type { Logger } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * Issue #325 — the appId the vitest suite bakes into its in-memory builds
 * (`test.env` below). Vitest also exports it into the test workers'
 * `process.env`, and Vite's env resolution gives `process.env` the highest
 * priority — so this literal doubles as the fingerprint of a contaminated
 * build environment (see gritosAppIdGuard). One exported constant as the
 * single source of truth; task 2's unit tests import it.
 */
export const VITEST_APP_ID_FIXTURE = 'gritos-app-v1'

/** What gritosAppIdGuard should do about the appId this build would bake. */
export type BakedAppIdDecision = 'skip' | 'log' | 'warn' | 'fail'

/**
 * Pure decision core of gritosAppIdGuard (issue #325), split out so task 2's
 * tests can pin the semantics without running a build:
 *
 * - `undefined` or blank → 'skip': #90 deliberately makes a missing appId a
 *   runtime failure (MissingAppIdError in src/lib/p2p/appId.ts), so the
 *   guard only notes it at build time — warning-only, since CI builds have
 *   no `.env` and must stay green.
 * - the fixture value under vitest → 'warn': vitest's in-memory builds bake
 *   the fixture via `test.env` by design; failing would break the suite.
 * - the fixture value outside vitest → 'fail': the contamination
 *   fingerprint observed in #325 — a real build must never ship the
 *   fixture.
 * - anything else → 'log': a real appId, recorded for swarm forensics.
 */
export function bakedAppIdDecision(
  appId: string | undefined,
  underVitest: boolean,
): BakedAppIdDecision {
  if (appId === undefined || appId.trim() === '') return 'skip'
  if (appId === VITEST_APP_ID_FIXTURE) return underVitest ? 'warn' : 'fail'
  return 'log'
}

/**
 * Dev-only (M6): the strict CSP meta in index.html targets the production
 * build. Vite's dev server injects an inline HMR preamble module that a
 * hash-pinned `script-src` can never allow-list, so the meta is removed
 * while serving in dev — `vite build` output keeps it untouched.
 */
function stripCspMetaInDev(): Plugin {
  return {
    name: 'strip-csp-meta-in-dev',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?>/, '')
    },
  }
}

/**
 * Static public/ assets the offline app shell precaches (issue #104,
 * phase 2), enumerated explicitly. If public/ gains a shell-relevant file
 * it must be added here — tests/buildOutput.test.ts asserts this list
 * matches the served files of dist/ exactly, so an omission fails CI.
 * `./third-party-notices.txt` (issue #289, task 2) is the generated
 * third-party notice document: precaching it keeps the offline shell
 * carrying the third-party licenses, and its bytes fold into the cache
 * version digest below like every other served file.
 */
const SW_PUBLIC_ASSETS = [
  './manifest.webmanifest',
  './favicon.svg',
  './favicon-32.png',
  './apple-touch-icon.png',
  './robots.txt',
  './third-party-notices.txt',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
]

/**
 * Issue #104 (phase 2): injects the offline shell into public/sw.js.
 * public/sw.js ships with two placeholders; this plugin rewrites them into
 * the emitted dist/sw.js (the public/ source is never mutated):
 *
 *   - `__GRITOS_CACHE_VERSION__` becomes `gritos-shell-v` plus a sha256
 *     digest over everything the worker serves (the precache list, the
 *     built index.html and the static public assets), so any build whose
 *     served content changed gets a fresh cache and the activate handler
 *     deletes the stale ones;
 *   - the `'__GRITOS_PRECACHE_URLS__'` string becomes the JSON array of
 *     this build's shell URLs: './', './index.html', SW_PUBLIC_ASSETS and
 *     the hashed build outputs.
 *
 * Emitted from generateBundle (order 'post', so every other plugin's
 * emission is already part of the bundle it scans): Vite copies public/
 * into the out dir at renderStart, which runs before generateBundle, so
 * this emission overwrites the verbatim copy with the injected one. Builds
 * only — the dev server stays SW-free (stripCspMetaInDev's philosophy in
 * reverse).
 */
function gritosSwManifest(): Plugin {
  let publicDir = ''
  return {
    name: 'gritos-sw-manifest',
    apply: 'build',
    configResolved(config) {
      publicDir = config.publicDir
    },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        if (!publicDir) return
        const swSource = await readFile(`${publicDir}/sw.js`, 'utf8')
        const buildAssets = Object.values(bundle)
          .map((entry) => entry.fileName)
          .filter((name) => name !== 'index.html' && !name.endsWith('.map'))
        const urls = [
          './',
          './index.html',
          ...SW_PUBLIC_ASSETS,
          ...buildAssets.map((name) => `./${name}`),
        ].sort()
        const digest = createHash('sha256')
        digest.update(swSource)
        digest.update(JSON.stringify(urls))
        const index = Object.values(bundle).find((entry) => entry.fileName === 'index.html')
        if (index?.type === 'asset') digest.update(index.source)
        for (const asset of SW_PUBLIC_ASSETS) {
          digest.update(await readFile(`${publicDir}/${asset.slice(2)}`))
        }
        const version = `gritos-shell-v${digest.digest('hex').slice(0, 12)}`
        this.emitFile({
          type: 'asset',
          fileName: 'sw.js',
          source: swSource
            .replace('__GRITOS_CACHE_VERSION__', version)
            .replace(`'__GRITOS_PRECACHE_URLS__'`, JSON.stringify(urls)),
        })
      },
    },
  }
}

/**
 * Vitest workers run this file under Node, but the project ships no Node
 * types (`types: []` in both tsconfigs), so the one field the build guard
 * needs is declared here instead of adding @types/node — the same trick as
 * `nodeProcess` in tests/buildOutput.test.ts.
 */
const nodeProcess = (
  globalThis as unknown as { process?: { env: Record<string, string | undefined> } }
).process

/**
 * Issue #325 — surfaces the Trystero appId a production build is about to
 * bake, and hard-fails any build that would bake the vitest fixture. The
 * appId is Trystero's peer-discovery namespace (src/lib/p2p/appId.ts): two
 * builds carrying different values connect to their relays normally and
 * then never see each other — "0 peers forever" with no error anywhere.
 * That was #325's failure mode: a build started from an environment where
 * vitest had exported the `test.env` fixture into `process.env` baked
 * `gritos-app-v1`, because Vite's env resolution gives `process.env` the
 * highest priority. The fixture literal is therefore the contamination
 * fingerprint: outside vitest it fails the build outright; under vitest it
 * only warns, since vitest's in-memory builds bake the fixture by design
 * and the suite must stay green. A missing value stays warning-only — CI
 * builds with no `.env` must remain green, and #90 deliberately turns
 * absence into a runtime failure (MissingAppIdError), which is the honest
 * place for it.
 *
 * Like gritosSwManifest, state is captured in configResolved, but the work
 * runs in buildStart: the `resolveConfig()` calls in
 * tests/buildOutput.test.ts resolve the config without starting a build and
 * must not trigger this plugin's output (and the suite's in-memory builds
 * pin logLevel to 'silent'). Build-only — the dev server resolves env per
 * request and never bakes anything (stripCspMetaInDev's philosophy in
 * reverse).
 */
function gritosAppIdGuard(): Plugin {
  let appId: string | undefined
  let logger: Logger | undefined
  return {
    name: 'gritos-app-id-guard',
    apply: 'build',
    configResolved(config) {
      appId = config.env.VITE_TRYSTERO_APP_ID
      logger = config.logger
    },
    buildStart() {
      if (!logger) return
      const decision = bakedAppIdDecision(appId, !!nodeProcess?.env.VITEST)
      const baked = appId ?? ''
      const forkRisk = `the vitest fixture appId "${VITEST_APP_ID_FIXTURE}" is baked into this bundle — builds with a different value cannot discover these peers (forked swarm)`
      switch (decision) {
        case 'fail':
          throw new Error(
            `${forkRisk}. The build environment exports the vitest fixture value; rebuild with the deployment's real VITE_TRYSTERO_APP_ID loaded from .env.`,
          )
        case 'warn':
          logger.warn(
            `${forkRisk}. Vitest builds are allowed to bake it; a real build must never ship it.`,
          )
          break
        case 'skip':
          logger.warn(
            'no VITE_TRYSTERO_APP_ID in the build environment: joins will fail at runtime until a value is set (copy .env.example to .env) and the app is rebuilt',
          )
          break
        case 'log':
          logger.info(
            `appId baked into this bundle: ${baked} — builds with a different value cannot discover these peers`,
          )
          break
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), stripCspMetaInDev(), gritosAppIdGuard(), gritosSwManifest()],
  // Relative base (issue #40): the README recommends GitHub Pages, where a
  // project site is served under /<repo>/. A relative base emits asset URLs
  // that resolve on GitHub Pages, Netlify and nginx subpaths alike.
  base: './',
  build: {
    // Vite 8 defaults to the lightningcss minifier, which warns
    // ("Unknown at-rule") about Tailwind 4's @theme/@tailwind at-rules.
    // esbuild keeps the build output warning-free.
    cssMinify: 'esbuild',
  },
  test: {
    // Node by default (Node 22 ships Web Crypto globally, ready for the
    // crypto suites); DOM tests opt in per file with
    // `// @vitest-environment jsdom`.
    environment: 'node',
    // Issue #90 — roomManager resolves the Trystero appId from
    // `import.meta.env.VITE_TRYSTERO_APP_ID` (src/lib/p2p/appId.ts). The
    // suite runs against this fixture value, and roomManager tests assert
    // it is the one forwarded to the joinRoom config.
    env: { VITE_TRYSTERO_APP_ID: VITEST_APP_ID_FIXTURE },
  },
})
