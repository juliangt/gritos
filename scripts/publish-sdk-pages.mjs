#!/usr/bin/env node
/**
 * Issue #468 — the `sdk-pages` version store WRITER (release pipeline only).
 *
 * GitHub Pages replaces its whole deployed artifact on every release, so the
 * version-pinned widget embeds promised at
 * `https://juliangt.github.io/gritos/sdk/<version>/widget.iife.js`
 * (docs/sdk.md, docs/sdk-security.md §4) need a durable place where every
 * released version ACCUMULATES — a deploy can only serve what its artifact
 * carries, and the previous release's folder would otherwise vanish. That
 * place is the machine-owned, append-only `sdk-pages` branch:
 *
 *   sdk/<version>/widget.iife.js   the <script> embed bundle
 *   sdk/<version>/widget.sri       its SHA-384 manifest, served beside it
 *
 * The store ships the version-pinned EMBED — the IIFE and its manifest —
 * which is exactly the contract docs/sdk.md and docs/sdk-security.md §4
 * pin (`https://juliangt.github.io/gritos/sdk/<version>/widget.iife.js`).
 * The ESM `widget.js` is deliberately not part of the store: the manifest
 * covers only the IIFE (the widget build's SRI plugin runs per format and
 * the IIFE build's emission is the surviving one — verified over the real
 * dist), and bundler-consumed ESM belongs to npm/git pinning, not to a
 * pinned CDN copy.
 *
 * This script publishes exactly those three files — from the tree the
 * release pre-flight already built and gated (`npm run build:sdk`) — as ONE
 * commit onto the store, then pushes it. Guarantees:
 *
 * - FAIL CLOSED on integrity: every shipped file listed in `widget.sri` is
 *   re-hashed over the actual bytes; a mismatch aborts before any push.
 * - IMMUTABLE versions: an existing `sdk/<version>/` carrying divergent
 *   bytes hard-fails (a version never changes once published); identical
 *   bytes short-circuit to a no-op, so re-dispatching a release after a
 *   mid-run failure converges (docs/release.md).
 * - APPEND-ONLY by construction: plain (never forced) pushes — a historical
 *   rewrite cannot fast-forward, so git itself rejects it — and a missing
 *   store is seeded as its own root commit. Nothing outside `sdk/<version>/`
 *   is ever modified.
 *
 * The `Standard` ruleset requires signatures on the default branch only, so
 * unsigned runner commits are accepted here; the store is written through
 * plain git (no API detour, unlike the version bump). The only production
 * caller is release.yml — the store's single writer, like main — and it runs
 * AFTER the tag step and BEFORE the deploy job dispatch, so the deploy that
 * ships vX.Y.Z reads a store that already carries vX.Y.Z.
 *
 * `--remote`, `--branch`, `--dist` and `--dry-run` exist so the whole flow is
 * exercisable against a local bare repo — the standing unit tests
 * (tests/sdkPagesStore.test.ts) drive exactly those flags, and `--dry-run`
 * stops short of the push while still building the commit.
 *
 * Usage:
 *   node scripts/publish-sdk-pages.mjs --version 1.4.0 [--remote origin]
 *        [--branch sdk-pages] [--dist packages/widget/dist] [--dry-run]
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

/** The exact artifact set a published version carries — nothing else. */
const SHIPPED_FILES = ['widget.iife.js', 'widget.sri']

/** Same strictness as release.yml's pre-flight: no leading v, no prerelease. */
const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+$/

/** `<integrity>  <filename>` lines, openssl/sha384sum style (see §4 of sdk-security.md). */
const SRI_LINE = /^(sha384-[A-Za-z0-9+/]+={0,2})  (\S+)$/

function parseArgs(argv) {
  const args = {
    remote: 'origin',
    branch: 'sdk-pages',
    dist: 'packages/widget/dist',
    dryRun: false,
    version: '',
  }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--dry-run') args.dryRun = true
    else if (flag === '--version') args.version = argv[++i] ?? ''
    else if (flag === '--remote') args.remote = argv[++i] ?? ''
    else if (flag === '--branch') args.branch = argv[++i] ?? ''
    else if (flag === '--dist') args.dist = argv[++i] ?? ''
    else {
      console.error(`unknown argument: ${flag}`)
      process.exit(2)
    }
  }
  return args
}

/** Runs git in `cwd`, throwing with the command and stderr on failure. */
function git(cwd, ...cmd) {
  try {
    return execFileSync('git', cmd, { cwd, encoding: 'utf8' })
  } catch (error) {
    const stderr = error instanceof Error ? error.stderr?.toString().trim() : ''
    throw new Error(`git ${cmd.join(' ')} failed${stderr ? `: ${stderr}` : ''}`)
  }
}

function sha384(file) {
  return `sha384-${createHash('sha384').update(readFileSync(file)).digest('base64')}`
}

/** Verifies the shipped files against the shipped manifest, over real bytes. */
function verifyIntegrity(distDir) {
  const sriPath = join(distDir, 'widget.sri')
  if (!existsSync(sriPath)) {
    throw new Error('packages/widget/dist/widget.sri is missing — run `npm run build:sdk` first')
  }
  const manifest = new Map(
    readFileSync(sriPath, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const match = line.match(SRI_LINE)
        if (!match) throw new Error(`widget.sri line is not <sha384-integrity>  <filename>: ${line}`)
        return [match[2], match[1]]
      }),
  )
  for (const file of SHIPPED_FILES) {
    const path = join(distDir, file)
    if (!existsSync(path)) {
      throw new Error(`packages/widget/dist/${file} is missing — run \`npm run build:sdk\` first`)
    }
    if (file === 'widget.sri') continue // the manifest is not self-listed
    const recorded = manifest.get(file)
    if (recorded == null) {
      throw new Error(`widget.sri does not cover ${file} — the store never ships an unhashed bundle`)
    }
    const actual = sha384(path)
    if (actual !== recorded) {
      throw new Error(
        `widget.sri hash mismatch for ${file}: manifest ${recorded}, actual ${actual} — ` +
          'stale manifest or stale bundle; re-run `npm run build:sdk`',
      )
    }
  }
}

/** Reads the three artifacts, returning a Map<filename, Buffer>. */
function readArtifacts(distDir) {
  const files = new Map()
  for (const file of SHIPPED_FILES) {
    files.set(file, readFileSync(join(distDir, file)))
  }
  return files
}

/**
 * Byte-exact comparison of the store's existing `sdk/<version>/` against the
 * artifacts about to be published: null when the folder does not exist, an
 * array of differing/missing file names when it does.
 */
function compareExistingVersion(storeDir, version, files) {
  const versionDir = join(storeDir, 'sdk', version)
  if (!existsSync(versionDir)) return null
  const differences = []
  for (const file of SHIPPED_FILES) {
    const path = join(versionDir, file)
    if (!existsSync(path)) differences.push(`${file} (missing in store)`)
    else if (!files.get(file).equals(readFileSync(path))) differences.push(file)
  }
  return differences
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!SEMVER.test(args.version)) {
    console.error(`--version "${args.version}" is not X.Y.Z semver (no leading v)`)
    process.exit(2)
  }
  const distDir = resolve(args.dist)
  verifyIntegrity(distDir)
  const files = readArtifacts(distDir)

  // The caller may name a remote (the workflow's default `origin`) or pass
  // a URL/path (`--remote` in tests). A NAME only resolves inside the
  // invoking repo — the temp store repo needs the actual URL. The first
  // 1.4.0 run hit exactly this: the seed path added a remote whose URL was
  // the literal string "origin" and the push died with "'origin' does not
  // appear to be a git repository". Resolve names to their URL; anything
  // that is not a configured remote is treated as a URL/path verbatim.
  const namedRemote = spawnSync('git', ['remote', 'get-url', args.remote], { encoding: 'utf8' })
  const remoteUrl =
    namedRemote.status === 0 && namedRemote.stdout.trim() !== ''
      ? namedRemote.stdout.trim()
      : args.remote

  // A missing store seeds its own root commit; an existing one is cloned
  // shallow — the writer only ever adds one commit on top. ls-remote answers
  // exit code 2 for "no matching refs", which is the expected absent case.
  const probe = spawnSync('git', ['ls-remote', '--exit-code', remoteUrl, `refs/heads/${args.branch}`], {
    encoding: 'utf8',
  })
  if (probe.status !== 0 && probe.status !== 2) {
    throw new Error(
      `git ls-remote ${args.remote} failed${probe.stderr ? `: ${probe.stderr.trim()}` : ''}`,
    )
  }
  const storeExists = probe.status === 0 && probe.stdout.trim().length > 0
  const work = mkdtempSync(join(tmpdir(), 'sdk-pages-'))
  try {
    if (storeExists) {
      git('.', 'clone', '--depth', '1', '--branch', args.branch, remoteUrl, work)
    } else {
      console.log(`no ${args.branch} branch on ${args.remote} yet — seeding it with this version`)
      git('.', 'init', '--initial-branch', args.branch, work)
      git(work, 'remote', 'add', 'origin', remoteUrl)
    }
    // The store's commits are runner-made and unsigned by design (ruleset
    // covers the default branch only) — pin the bot identity so local runs
    // and the workflow produce the same author.
    git(work, 'config', 'user.name', 'github-actions[bot]')
    git(work, 'config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com')

    const divergence = compareExistingVersion(work, args.version, files)
    if (divergence != null && divergence.length > 0) {
      console.error(
        `sdk/${args.version} already exists on ${args.branch} with DIFFERENT bytes: ` +
          `${divergence.join(', ')}. A published version is immutable — if this is a genuine ` +
          're-release of the same number with new sources, clean the folder on the store branch ' +
          'explicitly first (docs/release.md).',
      )
      process.exit(1)
    }
    if (divergence != null) {
      console.log(`sdk/${args.version} is already published with identical bytes — nothing to do`)
      process.exit(0)
    }

    const versionDir = join(work, 'sdk', args.version)
    mkdirSync(versionDir, { recursive: true })
    for (const [file, bytes] of files) {
      writeFileSync(join(versionDir, file), bytes)
    }
    git(work, 'add', `sdk/${args.version}`)
    git(
      work,
      'commit',
      '-m',
      `chore(sdk-pages): v${args.version} (release pipeline, issue #468)`,
    )
    const sha = git(work, 'rev-parse', '--short', 'HEAD').trim()
    if (args.dryRun) {
      console.log(`dry run: commit ${sha} built but NOT pushed to ${args.remote}`)
    } else {
      git(work, 'push', 'origin', `HEAD:refs/heads/${args.branch}`)
      console.log(`published sdk/${args.version} to ${args.remote}/${args.branch} (${sha})`)
    }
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
