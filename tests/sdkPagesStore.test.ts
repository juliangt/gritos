import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * Issue #468 — the `sdk-pages` version store, proved end-to-end against
 * local bare-repo fixtures (no network, no GitHub): the writer
 * (`scripts/publish-sdk-pages.mjs`, release.yml's publish step) and the
 * reader (`scripts/copy-sdk-pages-to-dist.mjs`, deploy-pages.yml's copy
 * step).
 *
 * The store exists because a Pages deploy replaces its whole artifact: the
 * version-pinned embed URLs promised by docs/sdk.md / sdk-security.md §4
 * (`/gritos/sdk/<version>/widget.iife.js`) must keep serving EVERY released
 * version, so released folders accumulate on an append-only branch that
 * deploys mirror into `dist/sdk/`. These tests pin the writer/reader
 * contract that the workflows then call into:
 *
 * - the writer SEEDS a missing store with a root commit and APPENDS to an
 *   existing one — previous versions survive (the pinning guarantee);
 * - published versions are IMMUTABLE: identical bytes are an idempotent
 *   no-op (re-dispatch convergence, docs/release.md), divergent bytes fail
 *   without touching the store;
 * - the writer FAILS CLOSED on integrity: the shipped `widget.sri` manifest
 *   must describe the actual bytes of every shipped bundle (re-hashed
 *   here over real files), and a tampered bundle never reaches a push;
 * - the reader MIRRORS the store into `dist/sdk/` (stale local folders are
 *   replaced, never merged), writes nothing outside that folder, and stays
 *   green with a note when the store is absent (pre-SDK rollbacks).
 *
 * Both scripts are driven as real child processes (`node scripts/…`) — the
 * same invocation the workflows use — with `--remote` pointed at a local
 * bare repo, mirroring the `--dry-run` escape hatch the writer carries.
 */

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const PUBLISH_SCRIPT = 'scripts/publish-sdk-pages.mjs'
const COPY_SCRIPT = 'scripts/copy-sdk-pages-to-dist.mjs'
const STORE_BRANCH = 'sdk-pages'

interface RunResult {
  status: number
  stdout: string
  stderr: string
}

/** Runs one of the store scripts exactly like the workflows do. */
function runScript(script: string, args: string[]): RunResult {
  const result = spawnSync('node', [script, ...args], { cwd: ROOT, encoding: 'utf8' })
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr }
}

function git(cwd: string, ...cmd: string[]): string {
  return execFileSync('git', cmd, { cwd, encoding: 'utf8' }).toString()
}

/** The SHA-384 integrity prefix, exactly as packages/widget's build emits it. */
function integrity(content: string): string {
  return `sha384-${createHash('sha384').update(content).digest('base64')}`
}

/**
 * A fake built widget dist: both bundles (the ESM exists in the real dist
 * but is deliberately NOT shipped — the SRI manifest covers only the
 * `<script>`-embeddable IIFE, the surviving emission of the widget build's
 * per-format SRI plugin) plus a CORRECT `widget.sri` manifest over the
 * IIFE's actual bytes (sorted lines + trailing newline, the
 * gritosSriManifest plugin's format).
 */
function makeWidgetDist(dir: string, iife: string, esm: string): string {
  const dist = join(dir, 'widget-dist')
  mkdirSync(dist, { recursive: true })
  writeFileSync(join(dist, 'widget.iife.js'), iife)
  writeFileSync(join(dist, 'widget.js'), esm)
  writeFileSync(join(dist, 'widget.sri'), `${integrity(iife)}  widget.iife.js\n`)
  return dist
}

/** An empty bare repo standing in for `origin`. */
function makeBareRemote(dir: string): string {
  const remote = join(dir, 'store.git')
  execFileSync('git', ['init', '--bare', remote])
  return remote
}

/** Clones the store branch for assertions; the caller owns cleanup. */
function cloneStore(remote: string, into: string): string {
  git(ROOT, 'clone', '--branch', STORE_BRANCH, remote, into)
  return into
}

function commitCount(repo: string): number {
  return Number(git(repo, 'rev-list', '--count', 'HEAD').trim())
}

function versionFiles(store: string, version: string): Record<string, string> {
  const dir = join(store, 'sdk', version)
  const files: Record<string, string> = {}
  for (const name of ['widget.iife.js', 'widget.sri']) {
    files[name] = readFileSync(join(dir, name), 'utf8')
  }
  return files
}

/** A temp workspace per test: remotes, dists and clones all live here. */
let workspace: string

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true })
})

describe('publish-sdk-pages: the store writer (issue #468)', () => {
  it('rejects a malformed version before touching anything', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const dist = makeWidgetDist(join(workspace, 'a'), 'iife-a', 'esm-a')
    const result = runScript(PUBLISH_SCRIPT, ['--version', 'v1.4.0', '--remote', remote, '--dist', dist])
    expect(result.status).toBe(2)
    expect(git(ROOT, 'ls-remote', remote)).toBe('')
  })

  it('fails closed when the built artifacts are missing (fresh tree, no build:sdk)', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const empty = join(workspace, 'empty-dist')
    mkdirSync(empty, { recursive: true })
    const result = runScript(PUBLISH_SCRIPT, [
      '--version',
      '1.4.0',
      '--remote',
      remote,
      '--dist',
      empty,
    ])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('npm run build:sdk')
    expect(git(ROOT, 'ls-remote', remote)).toBe('')
  })

  it('fails closed on a stale manifest — tampered bundle, correct-looking dist', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const dist = makeWidgetDist(join(workspace, 'a'), 'iife-a', 'esm-a')
    // The exact #437 hazard: the bundle changed after the manifest was
    // written over it. The bytes LOOK publishable; the hash says otherwise.
    writeFileSync(join(dist, 'widget.iife.js'), 'iife-TAMPERED')
    const result = runScript(PUBLISH_SCRIPT, ['--version', '1.4.0', '--remote', remote, '--dist', dist])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('hash mismatch')
    expect(git(ROOT, 'ls-remote', remote)).toBe('')
  })

  it('seeds a missing store with the version and the exact artifact set', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const iife = 'iife-one'
    const esm = 'esm-one'
    const dist = makeWidgetDist(join(workspace, 'one'), iife, esm)
    const result = runScript(PUBLISH_SCRIPT, ['--version', '1.4.0', '--remote', remote, '--dist', dist])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('seeding')
    const store = cloneStore(remote, join(workspace, 'clone'))
    expect(versionFiles(store, '1.4.0')).toEqual({
      'widget.iife.js': iife,
      'widget.sri': expect.stringContaining(integrity(iife)),
    })
    // The exact artifact set: the pinned embed and its manifest, nothing
    // else (the ESM bundle is not part of the store's contract).
    expect(readdirSync(join(store, 'sdk', '1.4.0')).sort()).toEqual([
      'widget.iife.js',
      'widget.sri',
    ])
    expect(git(store, 'log', '--format=%s')).toBe('chore(sdk-pages): v1.4.0 (release pipeline, issue #468)\n')
  })

  it('seeds through a remote NAMED origin — the workflow invocation, no --remote flag', () => {
    // Regression for the first 1.4.0 release run: with the default
    // `--remote origin` (a NAME, not a URL), the seed path added a remote
    // whose URL was the literal string "origin" and the push died with
    // "'origin' does not appear to be a git repository". The tests above
    // always pass a --remote PATH, so the bug needed this file to run the
    // script inside a work repo whose remote is genuinely NAMED origin —
    // exactly what the release workflow's checkout provides.
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const repo = join(workspace, 'work-repo')
    execFileSync('git', ['clone', remote, repo])
    const dist = makeWidgetDist(join(workspace, 'one'), 'iife-one', 'esm-one')
    const result = spawnSync('node', [join(ROOT, PUBLISH_SCRIPT), '--version', '1.4.0', '--dist', dist], {
      cwd: repo,
      encoding: 'utf8',
    })
    expect(result.status, `stdout: ${result.stdout}\nstderr: ${result.stderr}`).toBe(0)
    const store = cloneStore(remote, join(workspace, 'clone'))
    expect(readFileSync(join(store, 'sdk', '1.4.0', 'widget.iife.js'), 'utf8')).toBe('iife-one')
  })

  it('appends a second version and keeps the first byte-for-byte (version pinning)', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const one = makeWidgetDist(join(workspace, 'one'), 'iife-one', 'esm-one')
    expect(runScript(PUBLISH_SCRIPT, ['--version', '1.4.0', '--remote', remote, '--dist', one]).status).toBe(0)
    const two = makeWidgetDist(join(workspace, 'two'), 'iife-two', 'esm-two')
    expect(runScript(PUBLISH_SCRIPT, ['--version', '1.5.0', '--remote', remote, '--dist', two]).status).toBe(0)
    const store = cloneStore(remote, join(workspace, 'clone'))
    expect(Object.keys(versionFiles(store, '1.4.0'))).toContain('widget.iife.js')
    expect(readFileSync(join(store, 'sdk', '1.4.0', 'widget.iife.js'), 'utf8')).toBe('iife-one')
    expect(readFileSync(join(store, 'sdk', '1.5.0', 'widget.iife.js'), 'utf8')).toBe('iife-two')
  })

  it('is idempotent for identical bytes — the re-dispatch convergence', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const dist = makeWidgetDist(join(workspace, 'one'), 'iife-one', 'esm-one')
    expect(runScript(PUBLISH_SCRIPT, ['--version', '1.4.0', '--remote', remote, '--dist', dist]).status).toBe(0)
    const before = commitCount(cloneStore(remote, join(workspace, 'before')))
    const result = runScript(PUBLISH_SCRIPT, ['--version', '1.4.0', '--remote', remote, '--dist', dist])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('nothing to do')
    expect(commitCount(cloneStore(remote, join(workspace, 'after')))).toBe(before)
  })

  it('refuses to overwrite a published version with different bytes', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const one = makeWidgetDist(join(workspace, 'one'), 'iife-one', 'esm-one')
    expect(runScript(PUBLISH_SCRIPT, ['--version', '1.4.0', '--remote', remote, '--dist', one]).status).toBe(0)
    const store = cloneStore(remote, join(workspace, 'clone'))
    const before = commitCount(store)
    const divergent = makeWidgetDist(join(workspace, 'divergent'), 'iife-CHANGED', 'esm-one')
    const result = runScript(PUBLISH_SCRIPT, ['--version', '1.4.0', '--remote', remote, '--dist', divergent])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('immutable')
    expect(commitCount(cloneStore(remote, join(workspace, 'after')))).toBe(before)
    expect(readFileSync(join(store, 'sdk', '1.4.0', 'widget.iife.js'), 'utf8')).toBe('iife-one')
  })

  it('builds the commit but never pushes under --dry-run', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const dist = makeWidgetDist(join(workspace, 'one'), 'iife-one', 'esm-one')
    const result = runScript(PUBLISH_SCRIPT, [
      '--version',
      '1.4.0',
      '--remote',
      remote,
      '--dist',
      dist,
      '--dry-run',
    ])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('dry run')
    expect(git(ROOT, 'ls-remote', remote)).toBe('')
  })
})

describe('copy-sdk-pages: the store reader (issue #468)', () => {
  /** A store carrying 1.4.0 and 1.5.0, published through the real writer. */
  function makeStore(remote: string): void {
    const one = makeWidgetDist(join(workspace, 'one'), 'iife-one', 'esm-one')
    expect(runScript(PUBLISH_SCRIPT, ['--version', '1.4.0', '--remote', remote, '--dist', one]).status).toBe(0)
    const two = makeWidgetDist(join(workspace, 'two'), 'iife-two', 'esm-two')
    expect(runScript(PUBLISH_SCRIPT, ['--version', '1.5.0', '--remote', remote, '--dist', two]).status).toBe(0)
  }

  function makeDist(extraFiles: Record<string, string> = {}): string {
    const dist = join(workspace, 'spa-dist')
    mkdirSync(dist, { recursive: true })
    writeFileSync(join(dist, 'index.html'), '<!doctype html>')
    for (const [name, content] of Object.entries(extraFiles)) {
      mkdirSync(join(dist, name, '..'), { recursive: true })
      writeFileSync(join(dist, name), content)
    }
    return dist
  }

  it('mirrors every published version into dist/sdk and nothing else', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    makeStore(remote)
    // Stale local state must not survive the mirror: a folder the store
    // never carried disappears, and SPA files outside sdk/ stay untouched.
    const dist = makeDist({ 'sdk/0.9.0/junk.js': 'stale', 'assets/app.js': 'spa' })
    const result = runScript(COPY_SCRIPT, ['--dist', dist, '--remote', remote])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('1.4.0, 1.5.0')
    expect(readdirSync(join(dist, 'sdk')).sort()).toEqual(['1.4.0', '1.5.0'])
    expect(readFileSync(join(dist, 'sdk', '1.4.0', 'widget.iife.js'), 'utf8')).toBe('iife-one')
    expect(readdirSync(join(dist, 'sdk', '1.5.0')).sort()).toEqual(['widget.iife.js', 'widget.sri'])
    expect(existsSync(join(dist, 'sdk', '0.9.0'))).toBe(false)
    expect(readFileSync(join(dist, 'assets', 'app.js'), 'utf8')).toBe('spa')
    expect(readFileSync(join(dist, 'index.html'), 'utf8')).toBe('<!doctype html>')
  })

  it('ships versions published after an earlier copy (append across deploys)', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    makeStore(remote)
    const dist = makeDist()
    expect(runScript(COPY_SCRIPT, ['--dist', dist, '--remote', remote]).status).toBe(0)
    const three = makeWidgetDist(join(workspace, 'three'), 'iife-three', 'esm-three')
    expect(runScript(PUBLISH_SCRIPT, ['--version', '1.6.0', '--remote', remote, '--dist', three]).status).toBe(0)
    expect(runScript(COPY_SCRIPT, ['--dist', dist, '--remote', remote]).status).toBe(0)
    // The pinning acceptance criterion: the 1.4.0 folder survived two
    // deploys and one newer release.
    expect(readFileSync(join(dist, 'sdk', '1.4.0', 'widget.iife.js'), 'utf8')).toBe('iife-one')
    expect(readFileSync(join(dist, 'sdk', '1.6.0', 'widget.iife.js'), 'utf8')).toBe('iife-three')
  })

  it('stays green and touches nothing when the store branch does not exist', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const remote = makeBareRemote(workspace)
    const dist = makeDist()
    const result = runScript(COPY_SCRIPT, ['--dist', dist, '--remote', remote])
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('nothing to ship')
    expect(existsSync(join(dist, 'sdk'))).toBe(false)
  })

  it('accepts a local store tree through --from (no git involved)', () => {
    workspace = mkdtempSync(join(tmpdir(), 'sdk-pages-test-'))
    const store = join(workspace, 'store-worktree')
    mkdirSync(join(store, 'sdk', '1.4.0'), { recursive: true })
    writeFileSync(join(store, 'sdk', '1.4.0', 'widget.iife.js'), 'iife-one')
    const dist = makeDist()
    const result = runScript(COPY_SCRIPT, ['--dist', dist, '--from', store])
    expect(result.status).toBe(0)
    expect(readFileSync(join(dist, 'sdk', '1.4.0', 'widget.iife.js'), 'utf8')).toBe('iife-one')
  })
})
