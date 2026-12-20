import { describe, expect, it } from 'vitest'
import { MissingAppIdError, resolveTrysteroAppId } from '../src/lib/p2p/appId'
import { configureGritosCore, resetGritosConfig } from '../src/lib/core/config'

/**
 * Issue #90/#432 — the Trystero appId (§9.4) is a RUNTIME configuration
 * input: the SPA bootstrap injects the build-environment variable into the
 * runtime config registry and the engine resolves the value from there per
 * join. A missing or blank value must fail fast (a silent fallback would
 * quietly fork the discovery swarm), and the value is trimmed so a stray
 * space in a host's configuration cannot split a namespace into two.
 */

describe('resolveTrysteroAppId (issue #90/#432)', () => {
  it('returns the configured value, trimmed', () => {
    expect(resolveTrysteroAppId('  my-uuid/gritos-dev \n')).toBe('my-uuid/gritos-dev')
  })

  it('throws MissingAppIdError when the value is missing or blank', () => {
    expect(() => resolveTrysteroAppId(undefined)).toThrow(MissingAppIdError)
    expect(() => resolveTrysteroAppId(null)).toThrow(MissingAppIdError)
    expect(() => resolveTrysteroAppId('')).toThrow(MissingAppIdError)
    expect(() => resolveTrysteroAppId('   ')).toThrow(MissingAppIdError)
  })

  it('carries the structured missing_app_id code (the contract API)', () => {
    try {
      resolveTrysteroAppId(null)
      throw new Error('expected MissingAppIdError')
    } catch (error) {
      expect((error as MissingAppIdError).code).toBe('missing_app_id')
    }
  })

  it('names the SPA env variable and the SDK runtime config in the message', () => {
    expect(() => resolveTrysteroAppId(undefined)).toThrow(/VITE_TRYSTERO_APP_ID/)
    expect(() => resolveTrysteroAppId(undefined)).toThrow(/GritosConfig/)
  })

  it('resolves the appId the SPA bootstrap configured at runtime', () => {
    // The vitest fixture (vite.config.ts test.env) reaches this registry
    // through bindGritosCore (tests/setupCore.ts) — the same path the
    // production bootstrap takes, which is what roomManager forwards to
    // every joinRoom config.
    expect(resolveTrysteroAppId(configureGritosCore({ appId: 'sdk-runtime-id' }).appId)).toBe(
      'sdk-runtime-id',
    )
    resetGritosConfig()
  })

  it('an omitted config appId fails at resolution, never silently', () => {
    resetGritosConfig()
    expect(() => resolveTrysteroAppId(configureGritosCore({}).appId)).toThrow(MissingAppIdError)
  })
})
