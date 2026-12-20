import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_GRITOS_CONFIG,
  configureGritosCore,
  resetGritosConfig,
  resolveGritosConfig,
  runtimeGritosConfig,
  setCoreRelays,
  type GritosConfig,
  type GritosPersistence,
  type StorageAdapter,
} from '../src/lib/core/config'
import { CoreError } from '../src/lib/core/contract'
import { setIdentityNicknameAnnouncer } from '../src/lib/core/identityAnnounce'
import * as manager from '../src/lib/p2p/roomManager'
import { NicknameError, RoomLimitError } from '../src/lib/p2p/roomManager'
import { LEGACY_WEBTORRENT_TRACKERS, MAX_RELAYS } from '../src/lib/validateSettings'
import { useAppStore } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #432 — the runtime configuration and dependency-injection layer.
 * These tests pin the `GritosConfig` contract (defaults, structured
 * fail-fast validation), the registry semantics (replace-on-configure,
 * survive-a-failed-reconfigure, per-field relay updates), the engine
 * wiring (appId → swarm namespace isolation, relay/ICE/room-cap overrides
 * against the host settings fallback, immediate presence re-announce on
 * `setNickname`, the `autoReconnect` net-watch gate) and the standing
 * "the engine never reads the build environment" grep guard.
 */

/**
 * Casts an intentionally-broken literal through the config type: the
 * compiler refuses these shapes, the runtime validator must too.
 */
function raw(config: Record<string, unknown>): GritosConfig {
  return config as unknown as GritosConfig
}

/** Expects a CoreError with the given structured code (and params, if any). */
function expectConfigError(run: () => void, code: string, params?: Record<string, unknown>): void {
  let thrown: unknown
  try {
    run()
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(CoreError)
  const coreError = thrown as CoreError
  expect(coreError.code).toBe(code)
  if (params !== undefined) {
    expect(coreError.params).toEqual(params)
  }
}

// ---------------------------------------------------------------------------
// Defaults + registry semantics
// ---------------------------------------------------------------------------

describe('GritosConfig defaults and registry semantics (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
  })

  it('an empty configuration resolves to the documented defaults', () => {
    expect(resolveGritosConfig({})).toEqual(DEFAULT_GRITOS_CONFIG)
    // Issue #433 — the engine default IS the zero-trace ephemeral mode: an
    // SDK embed that configures nothing writes zero browser storage. The
    // SPA bootstrap pins `'localStorage'` explicitly (bindGritosCore).
    expect(DEFAULT_GRITOS_CONFIG).toEqual({
      appId: null,
      relays: null,
      iceServers: null,
      nickname: null,
      maxActiveRooms: null,
      autoReconnect: true,
      persistence: 'none',
    })
  })

  it('the registry starts (and resets) pristine', () => {
    expect(runtimeGritosConfig()).toEqual(DEFAULT_GRITOS_CONFIG)
    configureGritosCore({ appId: 'x' })
    expect(runtimeGritosConfig().appId).toBe('x')
    resetGritosConfig()
    expect(runtimeGritosConfig()).toEqual(DEFAULT_GRITOS_CONFIG)
  })

  it('configureGritosCore replaces the previous statement wholesale', () => {
    configureGritosCore({ appId: 'a', relays: ['wss://relay.example'], autoReconnect: false })
    configureGritosCore({ appId: 'b' })
    expect(runtimeGritosConfig()).toEqual({ ...DEFAULT_GRITOS_CONFIG, appId: 'b' })
  })

  it('a failed reconfiguration installs nothing — the standing config survives', () => {
    configureGritosCore({ appId: 'good', relays: ['wss://relay.example'] })
    expectConfigError(() => configureGritosCore({ appId: 'good', relays: ['http://junk'] }), 'invalid_relay')
    expect(runtimeGritosConfig()).toEqual({
      ...DEFAULT_GRITOS_CONFIG,
      appId: 'good',
      relays: ['wss://relay.example'],
    })
  })

  it('a full valid configuration resolves every field', () => {
    const adapter: StorageAdapter = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    }
    const resolved = configureGritosCore({
      appId: ' full/app ',
      relays: ['wss://relay.example'],
      iceServers: [{ urls: 'stun:stun.example' }],
      nickname: 'fox-bold',
      maxActiveRooms: 3,
      autoReconnect: false,
      persistence: adapter,
    })
    expect(resolved).toEqual({
      appId: 'full/app',
      relays: ['wss://relay.example'],
      iceServers: [{ urls: 'stun:stun.example' }],
      nickname: expect.any(Function),
      maxActiveRooms: 3,
      autoReconnect: false,
      persistence: adapter,
    })
  })
})

// ---------------------------------------------------------------------------
// appId — runtime namespace configuration
// ---------------------------------------------------------------------------

describe('GritosConfig appId (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
  })

  it('is stored trimmed and exposed through the runtime snapshot', () => {
    expect(configureGritosCore({ appId: '  spaced/id  ' }).appId).toBe('spaced/id')
  })

  it('an explicitly blank appId fails fast with missing_app_id', () => {
    expectConfigError(() => configureGritosCore({ appId: '' }), 'missing_app_id')
    expectConfigError(() => configureGritosCore({ appId: '   ' }), 'missing_app_id')
  })

  it('an omitted appId stays null — the engine fails joins later, never silently', () => {
    expect(configureGritosCore({}).appId).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// relays — structured validation through the settings rules
// ---------------------------------------------------------------------------

describe('GritosConfig relays (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
  })

  it('accepts a valid wss:// list, trimmed, order preserved', () => {
    expect(configureGritosCore({ relays: ['wss://a.example', ' wss://b.example '] }).relays).toEqual([
      'wss://a.example',
      'wss://b.example',
    ])
  })

  it('rejects malformed entries with the structured reason', () => {
    for (const entry of ['http://a.example', 'ws://a.example', 'wss://', 'not a url']) {
      expectConfigError(
        () => configureGritosCore({ relays: ['wss://a.example', entry] }),
        'invalid_relay',
        { entry, reason: 'malformed' },
      )
    }
  })

  it('rejects fragments and credentials as not-allowed', () => {
    expectConfigError(
      () => configureGritosCore({ relays: ['wss://a.example#frag'] }),
      'invalid_relay',
      { entry: 'wss://a.example#frag', reason: 'not-allowed' },
    )
    expectConfigError(
      () => configureGritosCore({ relays: ['wss://user:pass@a.example'] }),
      'invalid_relay',
      { entry: 'wss://user:pass@a.example', reason: 'not-allowed' },
    )
  })

  it('rejects the legacy WebTorrent trackers', () => {
    const legacy = LEGACY_WEBTORRENT_TRACKERS[0] as string
    expectConfigError(() => configureGritosCore({ relays: [legacy] }), 'invalid_relay', {
      entry: legacy,
      reason: 'legacy-tracker',
    })
  })

  it('rejects duplicates within the list on the relay identity key', () => {
    expectConfigError(
      () => configureGritosCore({ relays: ['wss://a.example', 'WSS://A.example/'] }),
      'invalid_relay',
      { entry: 'WSS://A.example/', reason: 'duplicate' },
    )
  })

  it(`enforces the MAX_RELAYS cap of ${String(MAX_RELAYS)} (the cap refuses)`, () => {
    const tooMany = Array.from({ length: MAX_RELAYS + 1 }, (_, i) => `wss://r${String(i)}.example`)
    expectConfigError(
      () => configureGritosCore({ relays: tooMany }),
      'invalid_relay',
      { entry: `wss://r${String(MAX_RELAYS)}.example`, reason: 'full' },
    )
    expect(MAX_RELAYS).toBe(5)
  })

  it('a non-array relays value is invalid_config, not a crash', () => {
    expectConfigError(() => configureGritosCore(raw({ relays: 'wss://a.example' })), 'invalid_config', {
      field: 'relays',
    })
  })
})

// ---------------------------------------------------------------------------
// iceServers
// ---------------------------------------------------------------------------

describe('GritosConfig iceServers (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
  })

  it('accepts stun/turn entries and keeps credentials (runtime config is not storage)', () => {
    // Entries come back REBUILT through the settings rules: a single-element
    // urls array collapses to the string form (the canonical shape
    // normalizeIceServer has always produced), unknown keys are gone.
    expect(
      configureGritosCore({
        iceServers: [
          { urls: 'stun:stun.example' },
          { urls: ['turn:turn.example:3478?transport=udp'], username: 'u', credential: 'p' },
        ],
      }).iceServers,
    ).toEqual([
      { urls: 'stun:stun.example' },
      { urls: 'turn:turn.example:3478?transport=udp', username: 'u', credential: 'p' },
    ])
  })

  it('rejects junk entries with invalid_config (structured, index included)', () => {
    expectConfigError(
      () => configureGritosCore({ iceServers: [{ urls: 'stun:ok.example' }, { urls: 'ftp://x' }] }),
      'invalid_config',
      { field: 'iceServers', index: 1 },
    )
    expectConfigError(
      () => configureGritosCore(raw({ iceServers: [{ noUrlsHere: true }] })),
      'invalid_config',
      { field: 'iceServers', index: 0 },
    )
    expectConfigError(() => configureGritosCore(raw({ iceServers: 'junk' })), 'invalid_config', {
      field: 'iceServers',
    })
  })
})

// ---------------------------------------------------------------------------
// nickname
// ---------------------------------------------------------------------------

describe('GritosConfig nickname (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
  })

  it('accepts a valid string and resolves it through the installed resolver', () => {
    const resolved = configureGritosCore({ nickname: '  fox-bold  ' }).nickname
    expect(resolved).not.toBeNull()
    expect(resolved?.()).toBe('fox-bold')
  })

  it('rejects an invalid string immediately with invalid_nickname', () => {
    expectConfigError(() => configureGritosCore({ nickname: 'x' }), 'invalid_nickname', {
      nickname: 'x',
    })
  })

  it('accepts a resolver function and evaluates it lazily', () => {
    let calls = 0
    const resolved = configureGritosCore({
      nickname: () => {
        calls += 1
        return 'moon-wary'
      },
    }).nickname
    expect(calls).toBe(0) // nothing evaluated at configuration time
    expect(resolved?.()).toBe('moon-wary')
    expect(calls).toBe(1)
  })

  it('a resolver returning an invalid nickname throws invalid_nickname at resolution', () => {
    const resolved = configureGritosCore({ nickname: () => 'x' }).nickname
    expectConfigError(() => resolved?.(), 'invalid_nickname', { nickname: 'x' })
  })

  it('a resolver returning blank reads as "not supplied" (empty string)', () => {
    const resolved = configureGritosCore({ nickname: () => '   ' }).nickname
    expect(resolved?.()).toBe('')
  })
})

// ---------------------------------------------------------------------------
// maxActiveRooms / autoReconnect / persistence
// ---------------------------------------------------------------------------

describe('GritosConfig scalar fields (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
  })

  it('maxActiveRooms clamps into the 1..6 RF-02 bound', () => {
    expect(configureGritosCore({ maxActiveRooms: 3 }).maxActiveRooms).toBe(3)
    expect(configureGritosCore({ maxActiveRooms: 0 }).maxActiveRooms).toBe(1)
    expect(configureGritosCore({ maxActiveRooms: 99 }).maxActiveRooms).toBe(6)
    expect(configureGritosCore({ maxActiveRooms: 4.7 }).maxActiveRooms).toBe(4)
  })

  it('maxActiveRooms rejects non-numeric values', () => {
    expectConfigError(() => configureGritosCore(raw({ maxActiveRooms: '4' })), 'invalid_config', {
      field: 'maxActiveRooms',
    })
    expectConfigError(() => configureGritosCore(raw({ maxActiveRooms: Number.NaN })), 'invalid_config', {
      field: 'maxActiveRooms',
    })
  })

  it('autoReconnect defaults to true and takes strict booleans', () => {
    expect(configureGritosCore({}).autoReconnect).toBe(true)
    expect(configureGritosCore({ autoReconnect: false }).autoReconnect).toBe(false)
    expectConfigError(() => configureGritosCore(raw({ autoReconnect: 'no' })), 'invalid_config', {
      field: 'autoReconnect',
    })
  })

  it('persistence accepts the union members and a structural StorageAdapter', () => {
    // Issue #433 — the default flipped to the zero-trace `'none'` (the SDK
    // embed default); the SPA pins `'localStorage'` in its bootstrap.
    expect(configureGritosCore({}).persistence).toBe('none')
    expect(configureGritosCore({ persistence: 'localStorage' }).persistence).toBe('localStorage')
    const adapter: StorageAdapter = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    }
    expect(configureGritosCore({ persistence: adapter }).persistence).toBe(adapter)
    const partial = { getItem: () => null } as unknown as GritosPersistence
    expectConfigError(() => configureGritosCore({ persistence: partial }), 'invalid_config', {
      field: 'persistence',
    })
    expectConfigError(
      () => configureGritosCore(raw({ persistence: 'indexeddb' })),
      'invalid_config',
      { field: 'persistence' },
    )
  })
})

// ---------------------------------------------------------------------------
// Runtime updates — setCoreRelays
// ---------------------------------------------------------------------------

describe('setCoreRelays (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
  })

  it('updates only the relays, preserving every other field', () => {
    configureGritosCore({ appId: 'live', autoReconnect: false, maxActiveRooms: 5 })
    const updated = setCoreRelays(['wss://new.example'])
    expect(updated.relays).toEqual(['wss://new.example'])
    expect(updated.appId).toBe('live')
    expect(updated.autoReconnect).toBe(false)
    expect(updated.maxActiveRooms).toBe(5)
    expect(runtimeGritosConfig().relays).toEqual(['wss://new.example'])
  })

  it('a rejected update leaves the standing configuration intact', () => {
    configureGritosCore({ relays: ['wss://keep.example'] })
    expectConfigError(() => setCoreRelays(['wss://ok.example', 'ws://bad.example']), 'invalid_relay', {
      entry: 'ws://bad.example',
      reason: 'malformed',
    })
    expect(runtimeGritosConfig().relays).toEqual(['wss://keep.example'])
  })
})

// ---------------------------------------------------------------------------
// Swarm wiring — joins over the fake Trystero
// ---------------------------------------------------------------------------

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  vi.useFakeTimers()
  fake = installFakeTrystero()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
  vi.useRealTimers()
})

async function join(name: string) {
  const connection = await manager.joinRoom(name)
  return { connection, room: fake.rooms[fake.rooms.length - 1], roomId: connection.roomId }
}

describe('runtime config → swarm joins (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
  })

  it('different appIds join different Trystero namespaces (the isolation contract)', async () => {
    configureGritosCore({ appId: 'org-one/app' })
    await join('lobby')
    configureGritosCore({ appId: 'org-two/app' })
    await join('room-b')
    expect(fake.configs[0]?.config).toMatchObject({ appId: 'org-one/app' })
    expect(fake.configs[1]?.config).toMatchObject({ appId: 'org-two/app' })
  })

  it('no configured relays and empty settings ship no relayConfig (the bundled default applies)', async () => {
    configureGritosCore({ appId: 'defaults-app' })
    await join('lobby')
    expect(fake.configs[0]?.config).toEqual({ appId: 'defaults-app', identity: 'none' })
  })

  it('a configured relay list overrides the host settings from the next join', async () => {
    useSettingsStore.getState().setSettings({ trackers: ['wss://settings.example/relay'] })
    configureGritosCore({ appId: 'relays-app', relays: ['wss://config.example/a'] })
    await join('lobby')
    expect(fake.configs[0]?.config).toMatchObject({
      relayConfig: { urls: ['wss://config.example/a'] },
    })
  })

  it('without configured relays the host settings drive the relay list (the SPA path)', async () => {
    configureGritosCore({ appId: 'spa-app' })
    useSettingsStore.getState().setSettings({ trackers: ['wss://settings.example/relay'] })
    await join('lobby')
    expect(fake.configs[0]?.config).toMatchObject({
      relayConfig: { urls: ['wss://settings.example/relay'] },
    })
  })

  it('a configured ICE list overrides the host settings (rtcConfig)', async () => {
    useSettingsStore.getState().setSettings({
      iceServers: [{ urls: 'stun:settings.example' }],
    })
    configureGritosCore({ appId: 'ice-app', iceServers: [{ urls: 'stun:config.example' }] })
    await join('lobby')
    expect(fake.configs[0]?.config).toMatchObject({
      rtcConfig: { iceServers: [{ urls: 'stun:config.example' }] },
    })
  })

  it('setCoreRelays takes effect on the next join of a live client', async () => {
    configureGritosCore({ appId: 'live-app', relays: ['wss://before.example'] })
    await join('lobby')
    setCoreRelays(['wss://after.example'])
    await join('second')
    expect(fake.configs[0]?.config).toMatchObject({ relayConfig: { urls: ['wss://before.example'] } })
    expect(fake.configs[1]?.config).toMatchObject({ relayConfig: { urls: ['wss://after.example'] } })
  })

  it('an explicit maxActiveRooms overrides the settings-driven cap', async () => {
    useSettingsStore.getState().setSettings({ maxActiveRooms: 1 })
    configureGritosCore({ appId: 'cap-app', maxActiveRooms: 2 })
    await join('room-one')
    await join('room-two')
    expect(manager.getActiveRoomCount()).toBe(2)
  })

  it('without a configured cap the settings value governs (RF-02 unchanged)', async () => {
    configureGritosCore({ appId: 'cap-app' })
    useSettingsStore.getState().setSettings({ maxActiveRooms: 1 })
    await join('room-one')
    await expect(join('room-two')).rejects.toThrow(RoomLimitError)
  })

  it('a missing appId still fails the join fast (missing_app_id)', async () => {
    configureGritosCore({ appId: 'doomed' })
    await join('room-one') // joins fine while the appId exists
    configureGritosCore({}) // the host withdraws it (replaced wholesale)
    await expect(join('room-two')).rejects.toThrow(CoreError)
    await expect(join('room-two')).rejects.toMatchObject({ code: 'missing_app_id' })
  })
})

// ---------------------------------------------------------------------------
// Nickname — immediate presence re-announce
// ---------------------------------------------------------------------------

describe('setNickname presence re-announce (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
    setIdentityNicknameAnnouncer(null)
  })

  it('announces the new nickname to the active room immediately', async () => {
    configureGritosCore({ appId: 'nick-app' })
    const { room } = await join('lobby')
    room.peerJoin('peer-1')

    manager.setNickname('fox-bold')

    const presence = room.lastSend('presence').data as { nick: string }
    expect(presence.nick).toBe('fox-bold')
    expect(useAppStore.getState().identity?.nickname).toBe('fox-bold')
  })

  it('fires the neutral identity-announce seam for the signal swarm', async () => {
    configureGritosCore({ appId: 'nick-app' })
    const { room } = await join('lobby')
    room.peerJoin('peer-1')
    let announced = 0
    setIdentityNicknameAnnouncer(() => {
      announced += 1
    })

    manager.setNickname('moon-wary')
    expect(announced).toBe(1)

    // The same nickname again: no state change, no announce.
    manager.setNickname('moon-wary')
    expect(announced).toBe(1)
  })

  it('an invalid nickname throws the structured error before any announce', async () => {
    configureGritosCore({ appId: 'nick-app' })
    const { room } = await join('lobby')
    room.peerJoin('peer-1')
    let announced = 0
    setIdentityNicknameAnnouncer(() => {
      announced += 1
    })

    const before = room.lastSend('presence').data as { nick: string }
    expect(() => manager.setNickname('x')).toThrow(NicknameError)
    expect(announced).toBe(0)
    const after = room.lastSend('presence').data as { nick: string }
    expect(after.nick).toBe(before.nick)
  })
})

// ---------------------------------------------------------------------------
// netWatch — the autoReconnect gate
// ---------------------------------------------------------------------------

/** The injectable navigator seam's test double (as in netRecovery.test.ts). */
function installFakeNavigator() {
  const listeners = new Map<string, Set<() => void>>()
  const nav = {
    visible: true,
    addListener(type: 'online' | 'offline' | 'visibilitychange', handler: () => void): void {
      const set = listeners.get(type) ?? new Set()
      set.add(handler)
      listeners.set(type, set)
    },
    removeListener(type: 'online' | 'offline' | 'visibilitychange', handler: () => void): void {
      listeners.get(type)?.delete(handler)
    },
    isDocumentVisible(): boolean {
      return nav.visible
    },
    fire(type: 'online' | 'offline' | 'visibilitychange'): void {
      for (const handler of [...(listeners.get(type) ?? [])]) handler()
    },
  }
  manager.setNetWatchNavigator(nav)
  return nav
}

describe('autoReconnect gates the net-watch recovery (issue #432)', () => {
  afterEach(() => {
    resetGritosConfig()
  })

  it('autoReconnect: false executes no recovery decision; true restores it', async () => {
    configureGritosCore({ appId: 'net-app', autoReconnect: false })
    const nav = installFakeNavigator()
    const { roomId } = await join('lobby')
    manager.setRelaySocketsProvider(() => ({ 'wss://r.example': { readyState: 1 } }))

    nav.fire('offline')
    expect(useAppStore.getState().rooms[roomId]?.netRecovering).toBeFalsy()

    // Re-configuring restores the automatic recovery live.
    configureGritosCore({ appId: 'net-app', autoReconnect: true })
    nav.fire('offline')
    expect(useAppStore.getState().rooms[roomId]?.netRecovering).toBe(true)
  })

  it('the default (autoReconnect on) keeps the #301 behavior', async () => {
    configureGritosCore({ appId: 'net-app' })
    const nav = installFakeNavigator()
    const { roomId } = await join('lobby')
    manager.setRelaySocketsProvider(() => ({ 'wss://r.example': { readyState: 1 } }))

    nav.fire('offline')
    expect(useAppStore.getState().rooms[roomId]?.netRecovering).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// The standing grep guard — the engine never reads the build environment
// ---------------------------------------------------------------------------

const coreSources = import.meta.glob('../src/lib/core/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>
const p2pSources = import.meta.glob('../src/lib/p2p/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

describe('the engine never reads the build environment (issue #432)', () => {
  it('no src/lib/core or src/lib/p2p source mentions the build-env literal', () => {
    for (const [file, source] of Object.entries({ ...coreSources, ...p2pSources })) {
      expect(source.includes('import.meta.env'), `${file} reads the build environment`).toBe(false)
    }
  })

  it('the scan actually covers both engine layers (the guard cannot pass vacuously)', () => {
    expect(Object.keys(coreSources).length).toBeGreaterThan(0)
    expect(Object.keys(p2pSources).length).toBeGreaterThan(0)
  })
})
