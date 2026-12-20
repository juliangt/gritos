#!/usr/bin/env node
/**
 * Issue #468 — the `sdk-pages` version store READER (Pages deploys only).
 *
 * release.yml publishes each release's widget artifacts to the append-only
 * `sdk-pages` store branch (scripts/publish-sdk-pages.mjs); THIS script is
 * what a Pages deploy runs, after the SPA build, to mirror that store into
 * `dist/sdk/` — the exact post-build-addition pattern of the tests badge
 * (`dist/badges/tests.json`), and the mechanism that makes the version-pinned
 * embed URLs promised by docs/sdk.md / docs/sdk-security.md §4 real:
 *
 *   https://juliangt.github.io/gritos/sdk/<version>/widget.iife.js
 *
 * Design constraints:
 *
 * - DEPLOYS NEVER REBUILD THE SDK. The deploy checks out the TAG, and a
 *   rollback to a pre-SDK tag (v1.3.0 and older) has no `packages/` at all —
 *   the store is fetched and copied, never reconstructed. A deploy of any
 *   tag therefore serves EVERY published version so far, which is exactly
 *   the pinning contract.
 * - TOLERANT BY DEFAULT: a repository with no store branch yet (every tag
 *   predating the first SDK release) exits 0 with a note — a rollback deploy
 *   must not turn red over an artifact it predates. The step in
 *   deploy-pages.yml additionally skips the script outright when the
 *   checked-out tag predates the script file itself (workflow definitions
 *   run from the dispatch ref, the checkout from the tag).
 * - MIRROR semantics: `dist/sdk/` is replaced with the store's `sdk/` tree
 *   exactly, so a stray local folder can never masquerade as a version.
 * - WRITE-SCOPED: nothing outside `<dist>/sdk/` is ever touched.
 *
 * The unit tests (tests/sdkPagesStore.test.ts) drive `--from` (a local
 * checkout of a store tree) and `--remote` (any git URL or path) against
 * temp fixtures; production uses the defaults (`origin`, branch
 * `sdk-pages`), which works on the shallow actions/checkout tree because a
 * depth-1 fetch of the store carries the tree `git archive` needs.
 *
 * Usage:
 *   node scripts/copy-sdk-pages-to-dist.mjs [--dist dist] [--remote origin]
 *        [--branch sdk-pages] [--from <store-worktree>]
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

function parseArgs(argv) {
  const args = { remote: 'origin', branch: 'sdk-pages', dist: 'dist', from: '' }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--dist') args.dist = argv[++i] ?? ''
    else if (flag === '--remote') args.remote = argv[++i] ?? ''
    else if (flag === '--branch') args.branch = argv[++i] ?? ''
    else if (flag === '--from') args.from = argv[++i] ?? ''
    else {
      console.error(`unknown argument: ${flag}`)
      process.exit(2)
    }
  }
  return args
}

function git(cwd, ...cmd) {
  try {
    return execFileSync('git', cmd, { cwd, encoding: 'utf8' })
  } catch (error) {
    const stderr = error instanceof Error ? error.stderr?.toString().trim() : ''
    throw new Error(`git ${cmd.join(' ')} failed${stderr ? `: ${stderr}` : ''}`)
  }
}

/** Extracts the store's `sdk/` tree into `work`, returning the tree path or null. */
function extractStore(args, work) {
  if (args.from !== '') {
    const from = resolve(args.from)
    const sdkDir = join(from, 'sdk')
    if (!existsSync(sdkDir)) {
      console.log('the store tree has no sdk/ prefix — nothing to ship')
      return null
    }
    cpSync(sdkDir, join(work, 'sdk'), { recursive: true })
    return join(work, 'sdk')
  }
  // Exit code 2 = no matching ref: the store does not exist yet (expected
  // for pre-SDK rollbacks), never an error.
  const probe = spawnSync('git', ['ls-remote', '--exit-code', args.remote, `refs/heads/${args.branch}`], {
    encoding: 'utf8',
  })
  if (probe.status !== 0 && probe.status !== 2) {
    throw new Error(
      `git ls-remote ${args.remote} failed${probe.stderr ? `: ${probe.stderr.trim()}` : ''}`,
    )
  }
  if (probe.status !== 0 || probe.stdout.trim() === '') {
    console.log(
      `no ${args.branch} store branch on ${args.remote} yet — nothing to ship ` +
        '(the tag predates the first SDK release, or no release has published a version)',
    )
    return null
  }
  git('.', 'fetch', '--depth', '1', args.remote, `refs/heads/${args.branch}`)
  git('.', 'archive', `--output=${join(work, 'store.tar')}`, 'FETCH_HEAD', 'sdk')
  execFileSync('tar', ['-xf', join(work, 'store.tar'), '-C', work], { stdio: 'ignore' })
  return join(work, 'sdk')
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const distDir = resolve(args.dist)
  if (!existsSync(distDir)) {
    throw new Error(`dist directory ${distDir} does not exist — run the SPA build first`)
  }

  const work = mkdtempSync(join(tmpdir(), 'sdk-pages-copy-'))
  try {
    const storeSdk = extractStore(args, work)
    if (storeSdk == null) return // the nothing-to-ship note is already printed
    const versions = readdirSync(storeSdk).filter((name) => statSync(join(storeSdk, name)).isDirectory())
    if (versions.length === 0) {
      console.log('the store carries no version folders — nothing to ship')
      return
    }
    // Mirror exactly: replace dist/sdk with the store tree, never merge.
    rmSync(join(distDir, 'sdk'), { recursive: true, force: true })
    cpSync(storeSdk, join(distDir, 'sdk'), { recursive: true })
    versions.sort()
    console.log(`shipped ${versions.length} SDK version(s) into ${join(args.dist, 'sdk')}: ${versions.join(', ')}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
