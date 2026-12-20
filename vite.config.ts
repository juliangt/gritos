import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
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

/**
 * The build identity baked for the bottom-left stamp (issue #384). Both
 * fields are nullable by contract: an undeterminable fact renders NOTHING
 * at runtime — never a guess (the StatsHud R3 discipline). `commit` is the
 * FULL sha (the UI shortens it); `version` is the nearest `v*` tag with
 * the honest `-dirty` suffix kept for uncommitted trees.
 */
export interface BuildInfo {
  version: string | null
  commit: string | null
}

/**
 * Pure precedence core of the version stamp (issue #413), split out for the
 * test suite: package.json wins when it is strictly AHEAD of the nearest
 * reachable `v*` tag (or when no tag is reachable at all), the tag wins
 * otherwise — including equality, which is the tagged release checkout's
 * exact shape. A malformed package version keeps the tag grammar. The
 * `-dirty` marker (carried on the tag by parseBuildInfo) survives the
 * switch — an uncommitted tree says so whichever fact names the version.
 *
 * Rationale: the release pipeline bumps package.json (`chore(release)`) on
 * develop BEFORE cutting the tag on main's release-merge commit, so on any
 * build from develop the nearest reachable tag lags the real version — the
 * #413 bug (a develop build stamped v1.1.0 while the release was v1.1.6).
 * package.json ships inside the build itself, so it is the honest fallback
 * when git cannot describe anything.
 */
export function stampedVersion(
  packageVersion: string | null | undefined,
  tag: string | null,
): string | null {
  if (packageVersion === null || packageVersion === undefined || packageVersion.trim() === '') {
    return tag
  }
  const semver = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(packageVersion.trim())
  if (semver === null) return tag
  const dirty = tag !== null && tag.endsWith('-dirty')
  const bareTag = tag === null ? null : tag.replace(/-dirty$/, '')
  const tagMatch = bareTag === null ? null : /^v(\d+)\.(\d+)\.(\d+)$/.exec(bareTag)
  if (tagMatch === null) return `v${semver[1]}.${semver[2]}.${semver[3]}${dirty ? '-dirty' : ''}`
  for (let i = 1; i <= 3; i++) {
    const pkgPart = Number(semver[i])
    const tagPart = Number(tagMatch[i])
    if (pkgPart !== tagPart) {
      return pkgPart > tagPart
        ? `v${semver[1]}.${semver[2]}.${semver[3]}${dirty ? '-dirty' : ''}`
        : tag
    }
  }
  // Equal: the tagged checkout — the tag (identical text) is authoritative.
  return tag
}

/**
 * Pure parse core of resolveBuildInfo (issue #384), split out so tests can
 * pin the `git describe` grammar without running git (the
 * bakedAppIdDecision pattern):
 *
 * - `v1.1.6` — a tagged, clean checkout, exactly what the deploy workflow
 *   builds (it checks out the newest vX.Y.Z tag): version `v1.1.6`;
 * - `v1.1.0-42-g91e09ad` — commits past the nearest tag: the tag names the
 *   version UNLESS package.json is ahead of it (issue #413's
 *   `stampedVersion` precedence — the develop-build shape), with the commit
 *   field carrying the exact sha — the distance and the describe-embedded
 *   sha would duplicate it in the stamp;
 * - a `-dirty` suffix survives on either shape (`v1.1.6-dirty`,
 *   `v1.1.0-3-g91e09ad-dirty`): a build from an uncommitted tree says so;
 * - a bare sha (`--always`'s fallback when NO `v*` tag exists at or above
 *   HEAD) → the tag-side version is null and package.json takes over (null
 *   when it is unreadable too — a sha is not a version, and an unreadable
 *   package stays a null, never a guess).
 */
export function parseBuildInfo(
  describeOutput: string,
  commitOutput: string,
  packageVersion?: string | null,
): BuildInfo {
  const described = describeOutput.trim()
  const commit = commitOutput.trim() === '' ? null : commitOutput.trim()
  if (/^[0-9a-f]+(-dirty)?$/.test(described)) {
    return { version: stampedVersion(packageVersion, null), commit }
  }
  // `<tag>` or `<tag>-<distance>-g<sha>`, either optionally `-dirty`:
  // strip the distance chunk, keeping the dirty marker (the `$1` group).
  const tag = described.replace(/-\d+-g[0-9a-f]+(-dirty)?$/, '$1')
  const version = tag === '' ? null : tag
  return { version: stampedVersion(packageVersion, version), commit }
}

/**
 * Issue #413 — the third read behind the stamp: the built tree's own
 * package.json version. The release pipeline bumps it on develop before
 * cutting the tag on main, so it names the current release even where the
 * nearest reachable tag lags; it feeds `stampedVersion`'s precedence. Null
 * when unreadable — the honesty rule holds.
 */
function readPackageJsonVersion(): string | null {
  try {
    // Relative to the process cwd, exactly like the `git` execs above: vite
    // (and every importer of this config, tests included) evaluates it from
    // the project root, so the built tree's own manifest is what is read.
    const parsed: unknown = JSON.parse(readFileSync('package.json', 'utf8'))
    if (typeof parsed === 'object' && parsed !== null && 'version' in parsed) {
      const version = (parsed as { version: unknown }).version
      if (typeof version === 'string') return version
    }
    return null
  } catch {
    return null
  }
}

/**
 * Issue #384 — the `git` reads + the package.json read behind the stamp's
 * baked facts:
 *
 * - version: `git describe --tags --dirty --always --match=v[0-9]*` — on
 *   the deploy workflow's tag checkout this is exactly the deployed
 *   `vX.Y.Z`; on develop builds the nearest reachable tag LAGS (the release
 *   tags live on main's release-merge commits), so #413 lets package.json
 *   win when it is ahead (`stampedVersion` above).
 * - commit: `git rev-parse HEAD` — the checked-out commit, full sha.
 * - package.json version: the built tree's own — the precedence tiebreaker
 *   and the fallback when describe yields nothing usable.
 *
 * Deliberately NO `GITHUB_SHA` env fallback: in the workflow_dispatch
 * deploy that variable names the branch that triggered the dispatch, not
 * the checked-out release tag — baking it would lie about what is
 * deployed. Per-field honesty: a fact that cannot be determined renders
 * as null (nothing), never a guess. Computed once at config-module
 * evaluation — `define` needs a static value, and the vitest workers that
 * import this file simply pay one cheap exec pair + one small file read
 * per boot (the sw manifest already pays file reads per build the same
 * way).
 */
function resolveBuildInfo(): BuildInfo {
  const git = (args: string[]): string | null => {
    try {
      return execFileSync('git', args, { encoding: 'utf8' })
    } catch {
      return null
    }
  }
  const described = git(['describe', '--tags', '--dirty', '--always', '--match=v[0-9]*'])
  const commit = git(['rev-parse', 'HEAD'])
  const packageVersion = readPackageJsonVersion()
  if (described === null) {
    // No describe at all: package.json still names the version honestly
    // (it ships inside this tree); the commit only when rev-parse worked.
    return { version: stampedVersion(packageVersion, null), commit: commit === null ? null : commit.trim() }
  }
  return parseBuildInfo(described, commit ?? '', packageVersion)
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), stripCspMetaInDev(), gritosAppIdGuard(), gritosSwManifest()],
  // Issue #384 — the build stamp's facts, baked once per config evaluation:
  // `src/lib/buildInfo.ts` reads the global with a `typeof` guard, so an
  // environment where the define never applied degrades to nulls (nothing
  // rendered) instead of a ReferenceError. Compile-time replacement only —
  // no runtime fetch, which the strict CSP meta would forbid anyway.
  define: {
    __GRITOS_BUILD_INFO__: JSON.stringify(resolveBuildInfo()),
  },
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
    // Issue #431 — every test file binds the SPA's core adapter (the sink
    // over the global stores) before its imports run, the same binding
    // `main.tsx` performs in production: the decoupled engine emits typed
    // events and reads state through the CoreStateAdapter.
    setupFiles: ['./tests/setupCore.ts'],
    // Issue #90 — roomManager resolves the Trystero appId from
    // `import.meta.env.VITE_TRYSTERO_APP_ID` (src/lib/p2p/appId.ts). The
    // suite runs against this fixture value, and roomManager tests assert
    // it is the one forwarded to the joinRoom config.
    env: { VITE_TRYSTERO_APP_ID: VITEST_APP_ID_FIXTURE },
    // Issue #439 — the react adapter's sources import `@gritos/core` (and
    // its `data`/`dm` subpaths) through the PACKAGE specifier on purpose
    // (the SDK build externalizes it — one client instance per page). The
    // tsconfig paths-map those specifiers to the source tree for
    // typecheck; these aliases are the same mapping for the vitest
    // resolver, so `npm test` stays green on a fresh checkout with NO
    // built @gritos/core dist (the exact regexes keep `@gritos/core` from
    // swallowing its own subpaths). Test-only: production builds never
    // import these specifiers.
    alias: [
      { find: /^@gritos\/core$/, replacement: resolve(import.meta.dirname, 'src/lib/client/index.ts') },
      { find: /^@gritos\/core\/data$/, replacement: resolve(import.meta.dirname, 'src/lib/client/modules/data.ts') },
      { find: /^@gritos\/core\/dm$/, replacement: resolve(import.meta.dirname, 'src/lib/client/modules/dm.ts') },
    ],
  },
})
