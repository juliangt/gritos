import { describe, expect, it } from 'vitest'
import zeroTrace from '../docs/zero-trace.md?raw'
import security from '../docs/security.md?raw'
import { DEFAULT_PERSISTENCE } from '../src/lib/core/config'
import { isEphemeralPersistence, localStorageAdapter, memoryStorageAdapter } from '../src/lib/core/storage'
import { configureGritosCore, resetGritosConfig } from '../src/lib/core/config'

/**
 * Drift guard for issue #433 (the zero-trace ephemeral mode). The runtime
 * guarantees live in the behavioral suites (coreStorage, ephemeralPersist-
 * ence); this suite keeps the WRITTEN claims of docs/zero-trace.md from
 * regressing — the honest boundary especially, since the note's whole
 * value is stating precisely what zero-trace does NOT cover:
 *
 *  1. the default really is `'none'` (the doc's table must never describe
 *     a different default than the engine ships),
 *  2. the honest-boundary section exists with its named items (RAM/GC,
 *     WebRTC/relay metadata, the compromised-context defeat, host-owned
 *     state, the SPA's pinned mode),
 *  3. the upstream @trystero-p2p/nostr caveat is recorded with its exact
 *     evidence (the single `identity-idb.mjs` touch, the `identity: 'none'`
 *     bypass, and the wipe-opens-IndexedDB residual that ephemeral mode
 *     skips),
 *  4. the note's adapter names match the module's actual exports.
 */

describe('zero-trace documentation (issue #433)', () => {
  it('the documented default matches the engine default (zero-trace)', () => {
    expect(DEFAULT_PERSISTENCE).toBe('none')
    expect(zeroTrace).toContain("The SDK engine's DEFAULT persistence is `'none'`")
    expect(zeroTrace).toContain('| `\'none\'` (default) |')
  })

  it('the honest boundary is stated, with each named item present', () => {
    expect(zeroTrace).toContain('### What stays OUTSIDE JS control')
    expect(zeroTrace).toContain('RAM is not a wipe surface')
    expect(zeroTrace).toContain('Peers and relays see metadata, by design')
    expect(zeroTrace).toContain('A compromised context defeats everything')
    expect(zeroTrace).toContain("The host's own state is the host's")
    expect(zeroTrace).toContain('The SPA keeps its storage')
    // The superseded overclaim must not come back: no "zero trace" framing
    // that forgets the storage-only scope of the promise.
    expect(zeroTrace).not.toContain('leaves no memory trace')
    expect(zeroTrace).not.toContain('no IP exposure')
  })

  it('the upstream transport caveat is documented with its exact evidence', () => {
    expect(zeroTrace).toContain('## The upstream transport caveat')
    expect(zeroTrace).toContain('`@trystero-p2p/nostr@0.27.0`')
    expect(zeroTrace).toContain('identity-idb.mjs')
    expect(zeroTrace).toContain('`trystero_identity_v1`')
    expect(zeroTrace).toContain("with `identity: 'none'` it takes the ephemeral branch")
    // The residual honesty: the wipe itself would open IndexedDB, and
    // ephemeral mode skips that half.
    expect(zeroTrace).toContain('wipes can open IndexedDB; ephemeral mode skips them')
    // The SPA security doc keeps the transport-identity section the note
    // links to (the cross-link must not rot).
    expect(security).toContain('## Transport identity (issues #142, #154)')
  })

  it('the documented adapters are the module\'s actual exports, and they work', () => {
    expect(zeroTrace).toContain('`memoryStorageAdapter`')
    expect(zeroTrace).toContain('localStorageAdapter')
    expect(zeroTrace).toContain('`engineStorage()`')
    const memory = memoryStorageAdapter()
    memory.setItem('gritos:doc-guard', 'v')
    expect(memory.getItem('gritos:doc-guard')).toBe('v')
    memory.clear()
    expect(memory.getItem('gritos:doc-guard')).toBeNull()
    expect(typeof localStorageAdapter().clear).toBe('function')
    configureGritosCore({ appId: 'doc-guard', persistence: 'none' })
    expect(isEphemeralPersistence()).toBe(true)
    resetGritosConfig()
  })
})
