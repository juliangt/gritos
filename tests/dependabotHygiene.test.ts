import { describe, expect, it } from 'vitest'
import dependabot from '../.github/dependabot.yml?raw'
import ciWorkflow from '../.github/workflows/ci.yml?raw'
import auditWorkflow from '../.github/workflows/audit.yml?raw'
import pkgJson from '../package.json?raw'
import security from '../docs/security.md?raw'

/**
 * Supply-chain hygiene guard for issue #156. A Dependabot hold that outlives
 * the migration it waits for silently swallows every later release of the
 * dependency — security patches included (the #156 regression: the Trystero
 * ignore for `>=0.27` survived the landing of #142 while `0.27.0` was
 * already installed). The workflow files are YAML, so `npm run build` never
 * exercises them; these assertions are the standing check. They pin:
 *
 *  1. no `dependabot.yml` ignore rule matches the installed version of a
 *     direct dependency (an ignore may only sit BELOW the installed pin,
 *     waiting on a migration that has not landed yet),
 *  2. the ignore-lifecycle convention is written in the file itself,
 *  3. both workflows declare least-privilege `permissions: contents: read`
 *     and keep their triggers untouched (CI manual-only per AGENTS.md;
 *     audit keeps its weekly schedule),
 *  4. every `actions/*` step is pinned to a full commit SHA with the
 *     release version in a comment, and the `github-actions` Dependabot
 *     ecosystem that keeps those pins current stays configured,
 *  5. docs/security.md ("Supply chain") describes this configuration.
 *
 * The files are read through vite's `?raw` transform (no `node:fs` — the
 * project deliberately ships no Node types), so the assertions run against
 * the exact bytes on disk. The ignore-range parser below is deliberately
 * naive (the `>=X` style the file actually uses): an ignore spec it cannot
 * understand FAILS the suite instead of passing silently — fail closed, so
 * a new operator forces the parser to be extended rather than letting a
 * hold hide from this guard.
 */

/** Installed version of every direct dependency, from package.json. */
const DIRECT_DEPENDENCIES: Record<string, string> = (() => {
  const pkg = JSON.parse(pkgJson) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
  }
  return { ...pkg.dependencies, ...pkg.devDependencies }
})()

/** One `ignore:` entry of dependabot.yml. `versions: null` means "all of them". */
interface IgnoreRule {
  name: string
  versions: string[] | null
}

/**
 * Naive parser for the ignore entries: strips comment lines, then collects
 * each `- dependency-name:` line plus its more-indented continuation lines
 * and picks the `versions: [...]` array out of the block. No YAML library —
 * the file's shape is fixed and small.
 */
function parseIgnoreRules(raw: string): IgnoreRule[] {
  const lines = raw.split('\n').filter((line) => !line.trimStart().startsWith('#'))
  const rules: IgnoreRule[] = []
  for (let i = 0; i < lines.length; i++) {
    const header = lines[i].match(/^(\s*)-\s+dependency-name:\s*"?([^"\n]+?)"?\s*$/)
    if (!header) continue
    const blockIndent = header[1].length
    const block = [lines[i]]
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]
      if (line.length - line.trimStart().length <= blockIndent) break
      block.push(line)
    }
    const versions = block.join('\n').match(/versions:\s*\[([^\]]*)\]/)
    rules.push({
      name: header[2].trim(),
      versions: versions
        ? versions[1]
            .split(',')
            .map((spec) => spec.trim().replace(/^['"]|['"]$/g, ''))
            .filter((spec) => spec !== '')
        : null,
    })
  }
  return rules
}

/** Parses a plain numeric dotted version. Prerelease tags are not supported. */
function parseVersion(version: string): number[] {
  const parts = version.split('.').map((part) => Number.parseInt(part, 10))
  if (parts.some((part) => !Number.isInteger(part) || part < 0)) {
    throw new Error(`Unsupported version "${version}" — extend the naive parser in this test`)
  }
  return parts
}

/** -1 | 0 | 1 comparing two dotted numeric versions component-wise. */
function compareVersions(a: string, b: string): number {
  const left = parseVersion(a)
  const right = parseVersion(b)
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const l = left[i] ?? 0
    const r = right[i] ?? 0
    if (l !== r) return l < r ? -1 : 1
  }
  return 0
}

/**
 * Whether one ignore spec (e.g. `>=7`) matches an installed version.
 * Unknown operators throw — the suite must never silently pass a hold it
 * cannot understand.
 */
function ignoreSpecMatches(installed: string, spec: string): boolean {
  if (spec.startsWith('>=')) return compareVersions(installed, spec.slice(2)) >= 0
  if (spec.startsWith('=')) return compareVersions(installed, spec.slice(1)) === 0
  throw new Error(`Unsupported ignore range "${spec}" — extend the naive parser in this test`)
}

/** The `on:` block of a workflow: from the `on:` key to the next top-level key. */
function triggerBlock(raw: string): string {
  const match = raw.match(/^on:\n([\s\S]*?)\n(?=(permissions|jobs):)/m)
  expect(match, 'the workflow must declare an `on:` block').toBeTruthy()
  return match![1]
}

/** The actions this repo consumes, with the release each pinned SHA is. */
const PINNED_ACTIONS: Record<string, { sha: string; version: string }> = {
  'actions/checkout': { sha: '3d3c42e5aac5ba805825da76410c181273ba90b1', version: 'v7.0.1' },
  'actions/setup-node': { sha: '8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce', version: 'v7.2.0' },
  'actions/upload-artifact': { sha: 'cf430e030ddbb5b0abf93d22962f4752f3646cd9', version: 'v7.0.2' },
}

const WORKFLOWS: Array<[string, string]> = [
  ['.github/workflows/ci.yml', ciWorkflow],
  ['.github/workflows/audit.yml', auditWorkflow],
]

describe('dependabot hygiene (issue #156)', () => {
  it('has no ignore rule that matches the installed version of a direct dependency', () => {
    const rules = parseIgnoreRules(dependabot)
    for (const rule of rules) {
      const installed = DIRECT_DEPENDENCIES[rule.name]
      expect(
        installed,
        `the ignore for "${rule.name}" names a dependency that is no longer direct — ` +
          'the entry is stale and must be deleted (issue #156 convention)',
      ).toBeDefined()
      if (rule.versions === null) {
        throw new Error(
          `the ignore for "${rule.name}" lists no versions (it matches every release)`,
        )
      }
      for (const spec of rule.versions) {
        expect(
          ignoreSpecMatches(installed!, spec),
          `ignore "${rule.name} ${spec}" matches the installed ${rule.name}@${installed} — ` +
            'the hold outlived its migration and is suppressing Dependabot updates',
        ).toBe(false)
      }
    }
  })

  it('records the ignore-lifecycle convention in the file itself', () => {
    expect(dependabot).toContain('removed in the SAME PR')
    expect(dependabot).toContain('#141')
  })
})

describe('workflow least privilege and pinning (issue #156)', () => {
  it('declares workflow-level permissions: contents: read in both workflows', () => {
    for (const [name, raw] of WORKFLOWS) {
      expect(raw, `${name} must declare a permissions block`).toMatch(
        /^permissions:\n  contents: read$/m,
      )
    }
  })

  it('keeps the triggers exactly as they are (CI manual-only; audit weekly + manual)', () => {
    const ci = triggerBlock(ciWorkflow)
    expect(ci).toMatch(/^\s+workflow_dispatch:\s*$/m)
    expect(ci).not.toMatch(/^\s+(push|pull_request|schedule):\s*$/m)

    const audit = triggerBlock(auditWorkflow)
    expect(audit).toMatch(/^\s+schedule:\s*$/m)
    expect(audit).toMatch(/^\s+workflow_dispatch:\s*$/m)
    expect(audit).not.toMatch(/^\s+(push|pull_request):\s*$/m)
  })

  it('pins every actions/* step to the exact release SHA, with the version in a comment', () => {
    for (const [name, raw] of WORKFLOWS) {
      const allUses = [...raw.matchAll(/uses:\s*(\S+)/g)].map((match) => match[1])
      expect(allUses.length, `${name} must still reference actions`).toBeGreaterThan(0)
      const pinned = new Map(
        [...raw.matchAll(/uses:\s*(actions\/[\w.-]+)@([0-9a-f]{40})\s*#\s*(v[\d.]+)/g)].map(
          (match) => [match[1], { sha: match[2], version: match[3] }],
        ),
      )
      expect(
        pinned.size,
        `${name}: every uses must be pinned to a full commit SHA with a "# vX.Y.Z" comment, ` +
          `found ${pinned.size} of ${allUses.length} pinned (${allUses.join(', ')})`,
      ).toBe(allUses.length)
      for (const ref of allUses) {
        const action = ref.split('@')[0]!
        const expected = PINNED_ACTIONS[action]
        expect(
          expected,
          `${name}: unknown action "${action}" — resolve its release SHA and add it to PINNED_ACTIONS`,
        ).toBeDefined()
        expect(pinned.get(action)!.sha, `${name}: ${action} is pinned to the wrong SHA`).toBe(
          expected.sha,
        )
        expect(
          pinned.get(action)!.version,
          `${name}: ${action} must comment the release the SHA stands for`,
        ).toBe(expected.version)
      }
    }
  })

  it('keeps the github-actions ecosystem configured so the SHA pins stay current', () => {
    expect(dependabot).toMatch(/package-ecosystem:\s*github-actions/)
  })
})

describe('supply-chain documentation (issue #156)', () => {
  it('documents the ignore-lifecycle convention and the regression that motivated it', () => {
    expect(security).toContain(
      'an ignore entry in `.github/dependabot.yml` exists only while a tracked migration blocks the upgrade',
    )
    expect(security).toContain('removed in the same PR that lands the migration')
    expect(security).toContain('the #156 regression')
  })

  it('documents least-privilege workflow permissions and SHA pinning kept current by Dependabot', () => {
    expect(security).toContain('least-privilege `permissions: contents: read`')
    expect(security).toContain('pinned to a full commit SHA')
    expect(security).toContain('`github-actions` Dependabot ecosystem keeps those SHA pins current')
  })

  it('keeps the release-tracking claim: every Trystero release surfaces as its own Dependabot PR', () => {
    expect(security).toContain(
      'every upstream release of the transport library `@trystero-p2p/nostr` surfaces as its own reviewable Dependabot PR',
    )
  })
})
