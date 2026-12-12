/**
 * The build stamp's baked facts (issue #384): the version + commit that
 * vite.config.ts resolves from git once per config evaluation and injects
 * through the `__GRITOS_BUILD_INFO__` define. Compile-time replacement
 * only — nothing is ever fetched at runtime (the strict CSP meta forbids
 * it, and the buildOutput suite audits every source file for that). The
 * deploy workflow checks out the newest `vX.Y.Z` tag before building, so
 * the baked version IS the deployed release; on develop builds — where the
 * release tags live on main's merge commits and the nearest reachable tag
 * lags — package.json (bumped by the release pipeline before the tag is
 * cut) wins when it is ahead (issue #413's precedence).
 */

/** The shape the build bakes; both fields nullable by contract. */
export interface BuildInfo {
  /**
   * The nearest `v*` tag (`git describe --tags`), with the honest `-dirty`
   * suffix kept for uncommitted trees; null when no tag exists at or above
   * HEAD (a bare sha is not a version).
   */
  version: string | null
  /** The full sha of the commit the build checked out; null when git was unavailable. */
  commit: string | null
}

/**
 * Ambient global replaced at build time. Declared module-local (not in
 * vite-env.d.ts) so this file is the ONLY reader of the raw global — every
 * other surface goes through `readBuildInfo` below.
 */
declare const __GRITOS_BUILD_INFO__: BuildInfo | undefined

/**
 * The one read seam for the baked facts, called at RENDER time (not module
 * load) so tests can `vi.stubGlobal('__GRITOS_BUILD_INFO__', fixture)`
 * without import-order gymnastics. The `typeof` guard keeps environments
 * where the define never applied (a plain ts-node run, a future tool) from
 * throwing a ReferenceError: they degrade to nulls, and the stamp renders
 * nothing — the measured-honesty rule (StatsHud R3): an undeterminable
 * fact shows nothing, never a guess.
 */
export function readBuildInfo(): BuildInfo {
  if (typeof __GRITOS_BUILD_INFO__ === 'undefined') return { version: null, commit: null }
  return __GRITOS_BUILD_INFO__
}
