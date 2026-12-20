// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  configureGritosCore,
  resetGritosConfig,
  type StorageAdapter,
} from '../src/lib/core/config'
import {
  clearEngineEphemeralStorage,
  engineStorage,
  isEphemeralPersistence,
  localStorageAdapter,
  memoryStorageAdapter,
} from '../src/lib/core/storage'
import { IDENTITY_STORAGE_KEY } from '../src/lib/crypto/identity'
import { ROOMS_STORAGE_KEY } from '../src/lib/recentRooms'
import { TOFU_STORAGE_KEY } from '../src/lib/tofu'

/**
 * Issue #433 — the storage adapters and the engine's persistence facade
 * (`src/lib/core/storage`): the built-in memory and localStorage adapters,
 * the per-operation resolution of the standing `persistence` configuration,
 * the namespace-scoped clear contract (a DOM clear would wipe unrelated
 * origin keys — no panic path may ever do that) and the ephemeral-mode
 * helpers the teardown paths use.
 */

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  configureGritosCore({ appId: 'storage-433' })
})

afterEach(() => {
  resetGritosConfig()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

describe('memoryStorageAdapter (issue #433)', () => {
  it('roundtrips, overwrites and removes without touching any browser API', () => {
    const adapter = memoryStorageAdapter()
    expect(adapter.getItem('gritos:identity')).toBeNull()
    adapter.setItem('gritos:identity', '{"nickname":"zorro"}')
    expect(adapter.getItem('gritos:identity')).toBe('{"nickname":"zorro"}')
    adapter.setItem('gritos:identity', '{"nickname":"luna"}')
    expect(adapter.getItem('gritos:identity')).toBe('{"nickname":"luna"}')
    adapter.removeItem('gritos:identity')
    expect(adapter.getItem('gritos:identity')).toBeNull()
    // Removing an absent key is a no-op; the map is a plain string map.
    expect(() => adapter.removeItem('never-was')).not.toThrow()
  })

  it('instances are independent — one host adapter never leaks into another', () => {
    const a = memoryStorageAdapter()
    const b = memoryStorageAdapter()
    a.setItem('key', 'a')
    expect(b.getItem('key')).toBeNull()
    a.clear()
    expect(a.getItem('key')).toBeNull()
    b.setItem('key', 'b')
    expect(b.getItem('key')).toBe('b')
  })

  it('clear() empties the whole map (an adapter used as engine storage holds only engine records)', () => {
    const adapter = memoryStorageAdapter()
    adapter.setItem(TOFU_STORAGE_KEY, '{}')
    adapter.setItem(ROOMS_STORAGE_KEY, '{"recent":[]}')
    adapter.clear()
    expect(adapter.getItem(TOFU_STORAGE_KEY)).toBeNull()
    expect(adapter.getItem(ROOMS_STORAGE_KEY)).toBeNull()
  })
})

describe('localStorageAdapter (issue #433)', () => {
  it('roundtrips through the DOM localStorage — the SPA behavior behind the seam', () => {
    const adapter = localStorageAdapter()
    expect(adapter.getItem('other-app:data')).toBeNull()
    localStorage.setItem('other-app:data', 'keep-me')
    expect(adapter.getItem('other-app:data')).toBe('keep-me')
    adapter.setItem(IDENTITY_STORAGE_KEY, '{"nickname":"zorro"}')
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBe('{"nickname":"zorro"}')
    adapter.removeItem(IDENTITY_STORAGE_KEY)
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
  })

  it('clear() removes ONLY the gritos:* namespace keys — never other origins', () => {
    const adapter = localStorageAdapter()
    localStorage.setItem(IDENTITY_STORAGE_KEY, '{}')
    localStorage.setItem(TOFU_STORAGE_KEY, '{}')
    localStorage.setItem(ROOMS_STORAGE_KEY, '{}')
    localStorage.setItem('gritos:some-future-key', '{}')
    localStorage.setItem('other-app:data', 'keep-me')

    adapter.clear()

    expect(localStorage.getItem('other-app:data')).toBe('keep-me')
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(ROOMS_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem('gritos:some-future-key')).toBeNull()
  })

  it('is null-safe outside a browser (no localStorage): reads null, writes no-op', () => {
    vi.stubGlobal('localStorage', undefined)
    const adapter = localStorageAdapter()
    expect(adapter.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(() => {
      adapter.setItem(IDENTITY_STORAGE_KEY, '{}')
      adapter.removeItem(IDENTITY_STORAGE_KEY)
      adapter.clear()
    }).not.toThrow()
  })
})

describe('engineStorage — the per-operation persistence resolution (issue #433)', () => {
  it("resolves 'none' to the engine's memory singleton with zero browser writes", () => {
    configureGritosCore({ appId: 'x', persistence: 'none' })
    expect(isEphemeralPersistence()).toBe(true)
    const storage = engineStorage()
    storage.setItem(TOFU_STORAGE_KEY, '{"peer":{"fingerprint":"AA"}}')
    expect(storage.getItem(TOFU_STORAGE_KEY)).toBe('{"peer":{"fingerprint":"AA"}}')
    // The DOM storages never heard about it (jsdom provides both here).
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBeNull()
    expect(sessionStorage.getItem(TOFU_STORAGE_KEY)).toBeNull()
    clearEngineEphemeralStorage()
    expect(storage.getItem(TOFU_STORAGE_KEY)).toBeNull()
  })

  it("resolves 'localStorage' to the DOM adapter — the SPA's pinned mode", () => {
    configureGritosCore({ appId: 'x', persistence: 'localStorage' })
    expect(isEphemeralPersistence()).toBe(false)
    engineStorage().setItem(IDENTITY_STORAGE_KEY, '{"nickname":"zorro"}')
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBe('{"nickname":"zorro"}')
  })

  it('passes a host adapter through verbatim (including one without clear)', () => {
    const records = new Map<string, string>()
    const host: StorageAdapter = {
      getItem: (key) => (records.has(key) ? (records.get(key) as string) : null),
      setItem: (key, value) => void records.set(key, value),
      removeItem: (key) => void records.delete(key),
    }
    configureGritosCore({ appId: 'x', persistence: host })
    engineStorage().setItem(TOFU_STORAGE_KEY, 'host-value')
    expect(host.getItem(TOFU_STORAGE_KEY)).toBe('host-value')
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBeNull()
    // No clear() on the host adapter: the wipe falls back to the key list.
    expect((engineStorage() as StorageAdapter).clear).toBeUndefined()
  })

  it('the mode is consulted per operation — flipping it redirects the next write', () => {
    configureGritosCore({ appId: 'x', persistence: 'none' })
    engineStorage().setItem(ROOMS_STORAGE_KEY, '{"recent":["a"]}')
    configureGritosCore({ appId: 'x', persistence: 'localStorage' })
    // No migration: the memory record is invisible to the new mode...
    expect(engineStorage().getItem(ROOMS_STORAGE_KEY)).toBeNull()
    // ...and the next write lands in the new home.
    engineStorage().setItem(ROOMS_STORAGE_KEY, '{"recent":["b"]}')
    expect(localStorage.getItem(ROOMS_STORAGE_KEY)).toBe('{"recent":["b"]}')
  })

  it('clearEngineEphemeralStorage only clears in ephemeral mode — a persisted mode is untouched', () => {
    configureGritosCore({ appId: 'x', persistence: 'none' })
    engineStorage().setItem(TOFU_STORAGE_KEY, 'ephemeral-pin')
    configureGritosCore({ appId: 'x', persistence: 'localStorage' })
    localStorage.setItem(TOFU_STORAGE_KEY, 'persisted-pin')
    // destroy() runs this under whichever mode is standing: in persisted
    // mode the host's storage is NOT the engine's to drop wholesale.
    clearEngineEphemeralStorage()
    expect(localStorage.getItem(TOFU_STORAGE_KEY)).toBe('persisted-pin')
    configureGritosCore({ appId: 'x', persistence: 'none' })
    clearEngineEphemeralStorage()
    expect(engineStorage().getItem(TOFU_STORAGE_KEY)).toBeNull()
  })
})
