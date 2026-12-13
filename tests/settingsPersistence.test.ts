// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { panicWipe } from '../src/lib/panic'
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'

describe('settings persistence (spec §8.2)', () => {
  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
  })

  it('writes the raw Settings JSON under gritos:settings', () => {
    useSettingsStore.getState().setSettings({ theme: 'dark' })

    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw as string) as Record<string, unknown>
    // Raw Settings object — NOT wrapped in zustand's { state, version }.
    expect(parsed.theme).toBe('dark')
    expect(parsed.autoJoinLobby).toBe(true)
    expect(parsed).not.toHaveProperty('state')
    expect(parsed).not.toHaveProperty('version')
  })

  it('rehydrates persisted values on store creation', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark', maxActiveRooms: 6 }))

    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')

    expect(freshStore.getState().settings.theme).toBe('dark')
    expect(freshStore.getState().settings.maxActiveRooms).toBe(6)
  })

  it('fills unknown or missing fields with the defaults on rehydration', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))

    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')

    expect(freshStore.getState().settings.theme).toBe('dark')
    expect(freshStore.getState().settings.autoJoinLobby).toBe(true)
    expect(freshStore.getState().settings.rememberRooms).toBe(true)
  })

  it('survives malformed payloads without throwing', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, '{not json')

    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')

    expect(freshStore.getState().settings).toEqual(
      expect.objectContaining({ theme: 'system', maxActiveRooms: 4 }),
    )
  })

  it('keeps TURN credentials in gritos:settings while rememberTurnCredentials is on (issue #30)', () => {
    useSettingsStore.getState().setSettings({
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' }],
    })

    const parsed = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
      rememberTurnCredentials: boolean
      iceServers: Array<Record<string, unknown>>
    }
    expect(parsed.rememberTurnCredentials).toBe(true)
    expect(parsed.iceServers).toEqual([
      { urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' },
    ])
  })

  it('strips TURN credentials from gritos:settings while rememberTurnCredentials is off (issue #30)', () => {
    useSettingsStore.getState().setSettings({
      rememberTurnCredentials: false,
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' }],
    })

    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY) as string
    const parsed = JSON.parse(raw) as {
      rememberTurnCredentials: boolean
      iceServers: Array<Record<string, unknown>>
    }
    // urls/username still persist; no credential field survives anywhere.
    expect(parsed.rememberTurnCredentials).toBe(false)
    expect(parsed.iceServers).toEqual([{ urls: 'turn:turn.example:3478', username: 'ana' }])
    expect(raw).not.toContain('"credential"')
    // The session store keeps the credential so the relay config keeps
    // working; only the persisted JSON lost it.
    expect(useSettingsStore.getState().settings.iceServers).toEqual([
      { urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' },
    ])
  })

  it('rewrites stored settings without credentials when the toggle turns off (issue #30)', () => {
    useSettingsStore.getState().setSettings({
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'ana', credential: 'secreta' }],
    })
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toContain('"credential"')

    useSettingsStore.getState().setSettings({ rememberTurnCredentials: false })
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY) as string
    expect(raw).not.toContain('"credential"')
  })

  it('persists and rehydrates the history-gossip consent flag (issue #102)', async () => {
    // Off by default; the persisted record carries the field either way
    // (it rides `gritos:settings` — no sixth `gritos:*` key).
    expect(useSettingsStore.getState().settings.shareHistory).toBe(false)
    expect(
      (
        JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
          shareHistory: boolean
        }
      ).shareHistory,
    ).toBe(false)

    useSettingsStore.getState().setSettings({ shareHistory: true })
    expect(
      (
        JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
          shareHistory: boolean
        }
      ).shareHistory,
    ).toBe(true)

    // A reload restores the consent.
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.shareHistory).toBe(true)
  })

  it('persists and rehydrates the UI language (issue #119)', async () => {
    // The raw choice ('auto' by default) rides `gritos:settings`; the
    // RESOLVED locale lives in the i18n runtime, never in this record.
    expect(useSettingsStore.getState().settings.language).toBe('auto')
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { language: string })
        .language,
    ).toBe('auto')

    useSettingsStore.getState().setSettings({ language: 'es' })
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { language: string })
        .language,
    ).toBe('es')

    // A reload restores the pinned language.
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.language).toBe('es')
  })

  it('persists and rehydrates the UI text size (audit C10)', async () => {
    // 'm' (the untouched Tailwind scale) rides `gritos:settings` from the
    // start, like every other field.
    expect(useSettingsStore.getState().settings.textSize).toBe('m')
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { textSize: string })
        .textSize,
    ).toBe('m')

    useSettingsStore.getState().setSettings({ textSize: 'l' })
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { textSize: string })
        .textSize,
    ).toBe('l')

    // A reload restores the persisted size — useTextSize then applies the
    // data-textsize attribute before the first paint (hooks/useTextSize).
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.textSize).toBe('l')
  })

  it('persists and rehydrates the composer Enter mode (audit D15)', async () => {
    // 'send' (the untouched Enter-sends behavior) rides `gritos:settings`
    // from the start, like every other field.
    expect(useSettingsStore.getState().settings.composerEnter).toBe('send')
    expect(
      (
        JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
          composerEnter: string
        }
      ).composerEnter,
    ).toBe('send')

    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    expect(
      (
        JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
          composerEnter: string
        }
      ).composerEnter,
    ).toBe('newline')

    // A reload restores the persisted pick — ChatInput then applies it to
    // the very next keystroke, no reload needed.
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.composerEnter).toBe('newline')
  })

  it('persists and rehydrates the Suggested-section disclosure (audit E10)', async () => {
    // true (the untouched sidebar) rides `gritos:settings` from the start,
    // like every other field.
    expect(useSettingsStore.getState().settings.showSuggestedRooms).toBe(true)
    expect(
      (
        JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
          showSuggestedRooms: boolean
        }
      ).showSuggestedRooms,
    ).toBe(true)

    // The disclosure's collapse is ONE setSettings write — same single-key
    // record, no new `gritos:*` key.
    useSettingsStore.getState().setSettings({ showSuggestedRooms: false })
    expect(
      (
        JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
          showSuggestedRooms: boolean
        }
      ).showSuggestedRooms,
    ).toBe(false)
    expect(Object.keys(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string))).toContain(
      'showSuggestedRooms',
    )

    // A reload restores the collapsed choice — the sidebar then mounts with
    // the Suggested rows already hidden.
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.showSuggestedRooms).toBe(false)
  })

  it('persists and rehydrates the stats HUD toggle (issue #321)', async () => {
    // Off by default; the flag rides `gritos:settings` (no sixth
    // `gritos:*` key — the HUD's own counters stay memory-only, 12.9 R2).
    expect(useSettingsStore.getState().settings.statsHud).toBe(false)
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { statsHud: boolean })
        .statsHud,
    ).toBe(false)

    // The Network tab's write is ONE setSettings call — same single-key
    // record as every other field.
    useSettingsStore.getState().setSettings({ statsHud: true })
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { statsHud: boolean })
        .statsHud,
    ).toBe(true)

    // A reload restores the choice — the task-4 hook then mounts the HUD.
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.statsHud).toBe(true)
  })

  it('persists and rehydrates the preferred capture devices (issue #400)', async () => {
    // null (the browser default) rides `gritos:settings` from the start,
    // like every other field — no sixth `gritos:*` key.
    expect(useSettingsStore.getState().settings.preferredCameraId).toBeNull()
    expect(useSettingsStore.getState().settings.preferredMicId).toBeNull()
    const initial = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
      preferredCameraId: string | null
      preferredMicId: string | null
    }
    expect(initial.preferredCameraId).toBeNull()
    expect(initial.preferredMicId).toBeNull()

    // The picker's write is ONE setSettings call — same single-key record.
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1', preferredMicId: 'mic-1' })
    const stored = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
      preferredCameraId: string
      preferredMicId: string
    }
    expect(stored.preferredCameraId).toBe('cam-1')
    expect(stored.preferredMicId).toBe('mic-1')

    // A reload restores the pins — the next capture pins the same devices.
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.preferredCameraId).toBe('cam-1')
    expect(freshStore.getState().settings.preferredMicId).toBe('mic-1')
  })

  it('persists and rehydrates the DM acceptance policy, and the panic wipe restores everyone (issue #405)', async () => {
    // 'everyone' (the untouched behavior) rides `gritos:settings` from the
    // start, like every other field — no sixth `gritos:*` key.
    expect(useSettingsStore.getState().settings.dmPolicy).toBe('everyone')
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { dmPolicy: string })
        .dmPolicy,
    ).toBe('everyone')

    // The Privacy tab's write is ONE setSettings call — same single-key
    // record as every other field.
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { dmPolicy: string })
        .dmPolicy,
    ).toBe('contacts')

    // A reload restores the stricter gate.
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.dmPolicy).toBe('contacts')

    // RF-08 — the panic wipe removes the whole `gritos:settings` record and
    // resets the in-memory defaults, so the wiped profile boots open again
    // (`reload: false` keeps the test in this document, the #292 mold).
    await panicWipe({ reload: false })
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()
    expect(useSettingsStore.getState().settings.dmPolicy).toBe('everyone')
  })

  it('normalizes empty-string device ids on disk back to null (issue #400)', async () => {
    // '' is junk, not "default": rehydration nulls it so the capture
    // constraints can never carry a `deviceId: { exact: '' }` that no
    // device matches, while a real sibling preference survives.
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ preferredCameraId: '', preferredMicId: 'mic-keep' }),
    )
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.preferredCameraId).toBeNull()
    expect(freshStore.getState().settings.preferredMicId).toBe('mic-keep')
  })

  it('persists the chosen-room lobby flip across a reload (issue #292)', async () => {
    // Decision 1b — the enter path's exact write (OnboardingScreen.enter):
    // choosing a room flips `autoJoinLobby` off ONCE, before any join. No
    // new field, no new key — the flip rides `gritos:settings`.
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { autoJoinLobby: boolean })
        .autoJoinLobby,
    ).toBe(false)

    // The choice outlives the session: a later visit rehydrates `false`, so
    // ChatLayout's boot auto-join gate never re-joins #lobby.
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.autoJoinLobby).toBe(false)
  })

  it('the panic wipe restores the lobby auto-join default (issue #292)', async () => {
    // The flip is on disk, as the enter path left it.
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { autoJoinLobby: boolean })
        .autoJoinLobby,
    ).toBe(false)

    // RF-08 — the panic restores the in-memory defaults and then removes
    // the whole `gritos:settings` record. `reload: false` keeps the test in
    // this document; the IndexedDB clears no-op in plain jsdom (see
    // tests/panic.test.ts).
    await panicWipe({ reload: false })
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(
      DEFAULT_SETTINGS.autoJoinLobby,
    )

    // The wiped profile boots like a first visit: hydration finds no record
    // and the documented default (auto-join on) applies again.
    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.autoJoinLobby).toBe(true)
  })

  it('normalizes a record without autoJoinLobby back to the lobby default (issue #292)', async () => {
    // Forward-compat: a payload lacking the field (an old build's record or
    // a hand-edited one) falls back to the documented default in
    // normalizeSettings — an upgrade never lands with the flip already off;
    // the lobby behavior holds until the user chooses a room (decision 1b).
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({ theme: 'dark', rememberRooms: false }),
    )

    vi.resetModules()
    const { useSettingsStore: freshStore } = await import('../src/stores/useSettingsStore')
    expect(freshStore.getState().settings.autoJoinLobby).toBe(true)
    // Only the missing field is filled: the record's real choices survive.
    expect(freshStore.getState().settings.theme).toBe('dark')
    expect(freshStore.getState().settings.rememberRooms).toBe(false)
  })
})
