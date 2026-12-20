import { describe, expect, it } from 'vitest'
import deployWorkflow from '../.github/workflows/deploy-pages.yml?raw'
import releaseWorkflow from '../.github/workflows/release.yml?raw'
import copyScript from '../scripts/copy-sdk-pages-to-dist.mjs?raw'
import publishScript from '../scripts/publish-sdk-pages.mjs?raw'

/**
 * Issue #468 — the SDK release-pipeline drift guard, the `?raw`-workflow
 * style of dependabotHygiene.test.ts applied to the two new steps the SDK
 * added to the release machine. YAML is never exercised by `npm run build`,
 * and the SDK steps coordinate ACROSS two workflows — the release job
 * publishes the version store and the deploy mirrors it — so the dangerous
 * failure is a refactor that silently breaks that ordering. These
 * assertions pin:
 *
 *  1. the pre-flight SDK build gate: `npm run build:sdk` runs on develop
 *     BEFORE any mutation (budgets/SRI red = zero-mutation abort), exactly
 *     once;
 *  2. the store publish step: runs in the release job, strictly AFTER the
 *     tag/release step and strictly BEFORE the deploy dispatch, passing the
 *     requested version — the deploy of vX.Y.Z must read a store that
 *     already carries vX.Y.Z;
 *  3. the deploy copy step: mirrors the store into dist/sdk/ AFTER the SPA
 *     build but BEFORE the Pages artifact upload, guarded for pre-#468
 *     tags, and NEVER rebuilds or publishes the SDK (reader-only);
 *  4. the store stays append-only at every level the workflow controls:
 *     no force anywhere in release.yml (the script refuses version
 *     rewrites itself);
 *  5. the two scripts the workflows invoke exist and carry their core
 *     guarantees (fail-closed integrity, mirror semantics).
 *
 * Deliberately NOT re-pinned here: the trigger policies, the exact
 * permission shapes and the action SHA pins — dependabotHygiene.test.ts
 * owns those for both workflows, and duplicating them would rot one of the
 * two copies first.
 */

/** Index of a needle, -1 when absent — for the ordering assertions. */
function at(haystack: string, needle: string): number {
  const index = haystack.indexOf(needle)
  expect(index, `expected to find ${JSON.stringify(needle)} in the workflow`).toBeGreaterThan(-1)
  return index
}

describe('release.yml — the SDK gate and the store publish (issue #468)', () => {
  it('gates every release on the SDK build before any mutation', () => {
    // Position IS the guarantee: the gate sits with the other pre-flight
    // steps, before the version bump — the first mutating step. Red here
    // aborts with the repository untouched (the pre-flight contract).
    const gate = at(releaseWorkflow, 'Pre-flight — SDK build gate (budgets, SRI, declarations)')
    expect(releaseWorkflow, 'the gate must run npm run build:sdk').toContain('run: npm run build:sdk')
    expect(
      gate,
      'the SDK gate must precede the version bump (the first mutation)',
    ).toBeLessThan(at(releaseWorkflow, '- name: Bump the version on develop'))
    expect(
      gate,
      'the SDK gate must precede the release PR (the second mutation)',
    ).toBeLessThan(at(releaseWorkflow, '- name: Open or reuse the release PR (develop → main)'))
    // Exactly one gate: the pre-flight build is also the one the store
    // publish ships — a second build would duplicate the gate's job.
    expect(
      releaseWorkflow.match(/run: npm run build:sdk/g)?.length,
      'the SDK build must appear exactly once in release.yml',
    ).toBe(1)
  })

  it('publishes the store after the tag and before dispatching the deploy', () => {
    const publish = at(releaseWorkflow, 'node scripts/publish-sdk-pages.mjs --version "$VERSION"')
    const tagStep = at(releaseWorkflow, '- name: Tag the merge commit and publish the GitHub Release')
    const deployDispatch = at(releaseWorkflow, 'gh workflow run deploy-pages.yml --ref develop -f tag="$TAG"')
    expect(
      publish,
      'the store publish must come after the tag step (it ships the cut version)',
    ).toBeGreaterThan(tagStep)
    expect(
      publish,
      'the store publish must come before the deploy dispatch (the deploy of vX.Y.Z ' +
        'reads a store that already carries vX.Y.Z)',
    ).toBeLessThan(deployDispatch)
    // The version folder comes from the requested input, not the local
    // tree: the release job's checkout predates the API-made bump.
    expect(releaseWorkflow).toContain('VERSION: ${{ inputs.version }}')
  })

  it('keeps the store append-only: no force anywhere', () => {
    // The bump's ref update deliberately passes `-F force=false`; nothing
    // else may ever force — the store's immutability relies on git's own
    // fast-forward refusal plus the script's version-immutability check.
    expect(releaseWorkflow, 'no force push may exist in the release pipeline').not.toContain(
      '--force',
    )
    expect(releaseWorkflow).not.toMatch(/push.*-f\s|push\s+-f/)
  })

  it('runs the publish step with no extra job-level permissions', () => {
    // The publish pushes with the workflow's existing `contents: write` —
    // the release job must NOT grow its own permissions block (the pinned
    // workflow-level shape stays exactly contents: write + pull-requests:
    // write, enforced by dependabotHygiene.test.ts).
    const releaseJob = releaseWorkflow.slice(
      at(releaseWorkflow, 'jobs:'),
      at(releaseWorkflow, '  deploy:'),
    )
    expect(releaseJob, 'the release job must not declare its own permissions').not.toMatch(
      /^\s+permissions:/m,
    )
  })
})

describe('deploy-pages.yml — the store copy (issue #468)', () => {
  it('mirrors the store after the build and before the artifact upload', () => {
    const copy = at(deployWorkflow, 'node scripts/copy-sdk-pages-to-dist.mjs --dist dist')
    expect(
      copy,
      'the copy must come after the SPA build (it adds to dist/)',
    ).toBeGreaterThan(at(deployWorkflow, '- name: Build'))
    expect(
      copy,
      'the copy must come before the Pages artifact upload (dist/sdk/ must ship)',
    ).toBeLessThan(at(deployWorkflow, 'uses: actions/upload-pages-artifact'))
  })

  it('guards pre-#468 tags: the rollback path skips when the checkout predates the script', () => {
    // Workflow definitions run from the dispatch ref; the checkout is the
    // TAG. A v1.3.0 rollback carries no scripts/copy-sdk-pages-to-dist.mjs,
    // so the step must detect that and exit green — a rollback must never
    // turn red over an artifact it predates.
    expect(deployWorkflow).toContain('if [ ! -f scripts/copy-sdk-pages-to-dist.mjs ]')
  })

  it('never rebuilds or publishes the SDK — the deploy is a store reader', () => {
    expect(
      deployWorkflow,
      'deploys ship the store; an SDK build here would break pre-SDK rollbacks',
    ).not.toContain('build:sdk')
    expect(deployWorkflow, 'only release.yml writes the store').not.toContain('publish-sdk-pages')
  })
})

describe('the store scripts the workflows invoke (issue #468)', () => {
  it('exist and carry the writer guarantees', () => {
    expect(publishScript.length).toBeGreaterThan(0)
    expect(publishScript).toContain("branch: 'sdk-pages'")
    expect(publishScript).toContain('widget.sri hash mismatch')
    expect(publishScript).toContain('is immutable')
    expect(publishScript).toContain("'--dry-run'")
  })

  it('exist and carry the reader guarantees', () => {
    expect(copyScript.length).toBeGreaterThan(0)
    expect(copyScript).toContain("branch: 'sdk-pages'")
    expect(copyScript).toContain('nothing to ship')
    // The mirror mechanism: dist/sdk is replaced, never merged.
    expect(copyScript).toContain("join(distDir, 'sdk')")
  })
})
