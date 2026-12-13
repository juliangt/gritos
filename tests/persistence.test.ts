// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import spec from '../docs/spec.md?raw'
import { IDENTITY_STORAGE_KEY, loadIdentity, persistIdentity } from '../src/lib/crypto/identity'
import {
  loadRecentRooms,
  pushRecentRoom,
  RECENT_ROOMS_CAP,
  ROOMS_STORAGE_KEY,
  saveRecentRooms,
} from '../src/lib/recentRooms'
import { DEFAULT_UI, UI_STORAGE_KEY, useUiStore } from '../src/stores/useUiStore'

beforeEach(() => {
  localStorage.clear()
})

describe('identity persistence — M2 profile (§8.2, RF-01)', () => {
  it('writes the raw profile JSON under gritos:identity', async () => {
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: 'A31F 09BC 77D2 4E5A',
      createdAt: 1_700_000_000_000,
    })
    const raw = localStorage.getItem(IDENTITY_STORAGE_KEY)
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw as string) as Record<string, unknown>
    expect(parsed).toMatchObject({
      nickname: 'zorro-bravo',
      fingerprint: 'A31F 09BC 77D2 4E5A',
      createdAt: 1_700_000_000_000,
    })
    // Profile-only record: no key material of any kind (issue #24).
    expect(parsed.privJwk).toBeUndefined()
    expect(parsed.priv).toBeUndefined()
  })

  it('roundtrips through loadIdentity', async () => {
    expect(loadIdentity()).toBeNull() // first visit
    await persistIdentity({
      nickname: 'luna-cauta',
      fingerprint: 'ABCD EF01 2345 6789',
      createdAt: 1,
      pubJwk: { kty: 'EC' },
    })
    // loadIdentity surfaces the legacy plaintext `privJwk` (read from
    // pre-#24 records) as `legacyPrivJwk`; the envelope lives in `priv`.
    expect(loadIdentity()).toEqual({
      nickname: 'luna-cauta',
      fingerprint: 'ABCD EF01 2345 6789',
      createdAt: 1,
      pubJwk: { kty: 'EC' },
      priv: undefined,
      legacyPrivJwk: undefined,
    })
  })

  it('roundtrips a legacy plaintext private JWK through loadIdentity (migration input)', async () => {
    localStorage.setItem(
      IDENTITY_STORAGE_KEY,
      JSON.stringify({
        nickname: 'luna-cauta',
        fingerprint: 'ABCD EF01 2345 6789',
        createdAt: 1,
        pubJwk: { kty: 'EC' },
        privJwk: { kty: 'EC', d: 'secret' },
      }),
    )
    const persisted = loadIdentity()
    expect(persisted?.legacyPrivJwk).toEqual({ kty: 'EC', d: 'secret' })
    expect(persisted?.priv).toBeUndefined()
  })

  it('rejects corrupted or incomplete payloads', () => {
    localStorage.setItem(IDENTITY_STORAGE_KEY, '{not json')
    expect(loadIdentity()).toBeNull()

    localStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify({ nickname: 'x' }))
    expect(loadIdentity()).toBeNull()

    localStorage.setItem(IDENTITY_STORAGE_KEY, 'null')
    expect(loadIdentity()).toBeNull()
  })
})

describe('recent rooms persistence (§8.2 gritos:rooms)', () => {
  it('pushes most-recent-first, deduped, capped at 10', () => {
    let list: string[] = []
    for (let i = 1; i <= 12; i += 1) list = pushRecentRoom(list, `sala-${i}`)
    expect(list[0]).toBe('sala-12')
    expect(list).toHaveLength(RECENT_ROOMS_CAP)
    expect(list).not.toContain('sala-1')

    list = pushRecentRoom(list, 'sala-5')
    expect(list[0]).toBe('sala-5')
    expect(list.filter((name) => name === 'sala-5')).toHaveLength(1)
  })

  it('stores and loads the {recent} envelope', () => {
    expect(loadRecentRooms()).toEqual([])
    saveRecentRooms(['dev', 'lobby'])
    expect(JSON.parse(localStorage.getItem(ROOMS_STORAGE_KEY) as string)).toEqual({
      recent: ['dev', 'lobby'],
    })
    expect(loadRecentRooms()).toEqual(['dev', 'lobby'])
  })

  it('survives corrupted payloads', () => {
    localStorage.setItem(ROOMS_STORAGE_KEY, 'nope')
    expect(loadRecentRooms()).toEqual([])
    localStorage.setItem(ROOMS_STORAGE_KEY, JSON.stringify({ recent: [1, 'ok', null] }))
    expect(loadRecentRooms()).toEqual(['ok'])
  })
})

describe('UI state persistence (§8.2 gritos:ui)', () => {
  it('starts expanded by default', () => {
    expect(useUiStore.getState().sidebarCollapsed).toBe(false)
    expect(DEFAULT_UI).toEqual({ sidebarCollapsed: false })
  })

  it('persists the collapsed flag and rehydrates it', async () => {
    useUiStore.getState().toggleSidebar()
    expect(useUiStore.getState().sidebarCollapsed).toBe(true)
    expect(JSON.parse(localStorage.getItem(UI_STORAGE_KEY) as string)).toEqual({
      sidebarCollapsed: true,
    })

    vi.resetModules()
    const { useUiStore: fresh } = await import('../src/stores/useUiStore')
    expect(fresh.getState().sidebarCollapsed).toBe(true)

    // Back to expanded for other suites sharing this module instance.
    fresh.getState().toggleSidebar()
  })

  it('keeps the session-only seams out of gritos:ui (issue #396, task 2)', () => {
    // The same-name coexistence seam is memory-only, the `linkedPublicJoin`
    // discipline verbatim (`partialize` keeps only `sidebarCollapsed`): it
    // describes a transient overlap of this page's rooms, so arming it must
    // not leak anything into the persisted envelope — a reload starts with
    // no overlap warning, and the next keyed join re-arms it if true.
    useUiStore.getState().armSameNamePublicTwin('lobby', 'room-x')
    expect(useUiStore.getState().sameNamePublicTwin).toEqual({
      name: 'lobby',
      publicRoomId: 'room-x',
    })
    // The persist write fired (every set does): the envelope stays
    // sidebarCollapsed-only, mirroring the live flag whatever the suites
    // before this one left it at.
    expect(JSON.parse(localStorage.getItem(UI_STORAGE_KEY) as string)).toEqual({
      sidebarCollapsed: useUiStore.getState().sidebarCollapsed,
    })
    useUiStore.getState().clearSameNamePublicTwin()
    expect(useUiStore.getState().sameNamePublicTwin).toBeNull()
  })

  it('keeps the panic confirm chain out of gritos:ui (issue #394, task 1)', () => {
    // The lifted double-confirm stage is memory-only, the `clearFeedOpen` /
    // `linkedPublicJoin` discipline verbatim (`partialize` keeps only
    // `sidebarCollapsed`): it describes a transient dialog ritual of this
    // tab — the wipe reloads into a clean onboarding, so a stale stage after
    // a reload cannot exist and no transition may leak into the persisted
    // envelope (the envelope stays sidebarCollapsed-only after every one).
    useUiStore.getState().openPanicConfirm()
    expect(useUiStore.getState().panicStage).toBe('confirm')
    expect(JSON.parse(localStorage.getItem(UI_STORAGE_KEY) as string)).toEqual({
      sidebarCollapsed: useUiStore.getState().sidebarCollapsed,
    })

    useUiStore.getState().advancePanicConfirm()
    expect(useUiStore.getState().panicStage).toBe('final')
    // Re-arming while the chain is open is a no-op: repeated triggers (the
    // Settings button, task 2's hotkey) never restart or rewind the ritual.
    useUiStore.getState().openPanicConfirm()
    expect(useUiStore.getState().panicStage).toBe('final')
    expect(JSON.parse(localStorage.getItem(UI_STORAGE_KEY) as string)).toEqual({
      sidebarCollapsed: useUiStore.getState().sidebarCollapsed,
    })

    // Cancel at either stage clears outright...
    useUiStore.getState().cancelPanicConfirm()
    expect(useUiStore.getState().panicStage).toBeNull()
    // ...and the final confirm's explicit pre-wipe clear is its own action.
    useUiStore.getState().advancePanicConfirm()
    useUiStore.getState().resetPanicConfirm()
    expect(useUiStore.getState().panicStage).toBeNull()
    expect(JSON.parse(localStorage.getItem(UI_STORAGE_KEY) as string)).toEqual({
      sidebarCollapsed: useUiStore.getState().sidebarCollapsed,
    })
  })

  it('keeps the armed reply target out of gritos:ui (issue #388, task 2)', () => {
    // The reply chip's target is memory-only, the `sameNamePublicTwin` /
    // `panicStage` session-slice discipline verbatim (`partialize` keeps
    // only `sidebarCollapsed`): it carries THIS tab's feed content (a
    // message id, a nickname, an excerpt of a row's text), so a reload
    // must start with a clean composer and the persisted envelope must
    // never grow reply fields. (armReply is a useUiStore setState — no
    // other store envelope is reachable from the action, so gritos:ui is
    // the only key the arming can ever touch.)
    useUiStore.getState().armReply({ id: 'm0', authorNick: 'luna-cauta', excerpt: 'hola' })
    expect(useUiStore.getState().replyTarget).toEqual({
      id: 'm0',
      authorNick: 'luna-cauta',
      excerpt: 'hola',
    })
    // The persist write fired (every set does): the envelope stays
    // sidebarCollapsed-only.
    expect(JSON.parse(localStorage.getItem(UI_STORAGE_KEY) as string)).toEqual({
      sidebarCollapsed: useUiStore.getState().sidebarCollapsed,
    })
    useUiStore.getState().clearReply()
    expect(useUiStore.getState().replyTarget).toBeNull()
  })

  it('spec §8.1 documents the panic chain as a memory-only session seam (issue #394, task 3)', () => {
    // The docs mirror of this describe: §8.1's trailing-paragraph mold
    // (state that lives in NEITHER AppState NOR a persistence key) names
    // the `panicStage` chain, the no-sixth-key fact and the two-door
    // design, while §8.2's key table stays untouched at five keys.
    expect(spec).toContain(
      "**The ui store's session seams (issues #99, #386, #396, #394): the shell's dialog state lives in a second Zustand store and NEVER persists.**",
    )
    expect(spec).toContain("`panicStage: 'confirm' | 'final' | null`")
    expect(spec).toContain('partialize` persists exactly one field, `sidebarCollapsed`')
    expect(spec).toContain('It introduces no sixth `gritos:*` key')
    expect(spec).toContain('two doors and one ritual')
    expect(spec).toContain('the wipe itself still requires BOTH explicit confirms')
    const storageKeyRows = spec.match(/^\| `gritos:/gm) ?? []
    expect(storageKeyRows).toHaveLength(5)
  })
})
