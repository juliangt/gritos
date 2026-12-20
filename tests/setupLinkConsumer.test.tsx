// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from '../src/App'
import { en } from '../src/i18n/en'
import { setLocale, t } from '../src/i18n/index'
import { deriveRoomId, deriveSealedRoomId } from '../src/lib/crypto/hashes'
import { bytesToBase64 } from '../src/lib/crypto/dm'
import { resetManagerForTests, setJoinRoomFactory } from '../src/lib/p2p/roomManager'
import {
  buildSetupParam,
  setupPayloadToSettingsPatch,
  type SetupConfig,
  type SetupPayload,
} from '../src/lib/setupLinks'
import { INITIAL_APP_STATE, useAppStore, type Identity } from '../src/stores/useAppStore'
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  useSettingsStore,
} from '../src/stores/useSettingsStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #279 (task 3) — setup-link consumer disclosure and confirm-to-apply
 * flows across both `OnboardingScreen` (fresh visitor) and `ChatLayout`
 * (returning visitor):
 *
 * - Zero silent writes: mounting with `#setup=` never mutates settings or
 *   `localStorage`; only an explicit Apply click writes to `useSettingsStore`.
 * - Wholesale replace per included field while preserving omitted settings
 *   (including `rememberTurnCredentials` and appearance preferences).
 * - Full upfront disclosure: counts + "replaces your current list" + exact
 *   relay and ICE server URLs in monospace + auto-join #lobby state.
 * - Hash consumed on Apply/Not now (and on ChatLayout mount / Onboarding Enter)
 *   so reloading never re-asks or re-applies, while preserving companion
 *   `#room=` (plain and `&s=1` sealed, RF-05 intact).
 * - Invalid/hostile `setup=` params fail silently with zero disclosure and
 *   leave companion `#room=` joins working unchanged.
 * - Spec §8.2 storage invariant: zero new `gritos:*` keys created.
 */

let fake: ReturnType<typeof installFakeTrystero>

const IDENTITY: Identity = {
  nickname: 'zorro-bravo',
  fingerprint: 'A31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

const FULL_CONFIG: SetupConfig = {
  relays: ['wss://relay-one.example', 'wss://relay-two.example/nostr'],
  iceServers: [
    { urls: 'stun:stun.custom.example:3478' },
    { urls: 'turn:turn.custom.example:3478', username: 'guest', credential: 'must-strip' },
  ],
  autoJoinLobby: false,
}

function encodeParam(config: SetupConfig): string {
  const param = buildSetupParam(config)
  if (param === null) throw new Error('Expected non-null setup param')
  return param
}

function gritosStorageKeys(): string[] {
  return Object.keys(localStorage).filter((key) => key.startsWith('gritos:'))
}

beforeEach(() => {
  localStorage.clear()
  window.history.pushState({}, '', '/')
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  // Drop the resetSettings write so tests can distinguish untouched storage
  // (null) from an explicit Apply write.
  localStorage.clear()
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  setLocale('en')
  resetManagerForTests()
  setJoinRoomFactory(null)
  window.history.pushState({}, '', '/')
  vi.useRealTimers()
})

describe('setupPayloadToSettingsPatch (pure patch helper)', () => {
  it('maps included fields for wholesale replacement, omits absent fields, and strips credentials defensively', () => {
    const smuggled: SetupPayload = {
      v: 1,
      relays: ['wss://relay.example'],
      iceServers: [
        {
          urls: 'turn:turn.example:3478',
          username: 'alice',
          credential: 'secret-should-not-survive',
        },
      ],
      autoJoinLobby: false,
    }

    const patch = setupPayloadToSettingsPatch(smuggled)
    expect(patch).toEqual({
      trackers: ['wss://relay.example'],
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'alice' }],
      autoJoinLobby: false,
    })
    expect('rememberTurnCredentials' in patch).toBe(false)
    expect('theme' in patch).toBe(false)

    // Partial payload only emits its own field.
    expect(setupPayloadToSettingsPatch({ v: 1, autoJoinLobby: true })).toEqual({
      autoJoinLobby: true,
    })
  })
})

describe('OnboardingScreen setup-link consumer (fresh visitor)', () => {
  it('discloses relays, ICE servers, and auto-join #lobby without writing settings before Apply', () => {
    const param = encodeParam(FULL_CONFIG)
    window.history.pushState({}, '', `/#room=community&setup=${param}`)
    render(<App />)

    const region = screen.getByRole('region', { name: en['setupQr.disclosureTitle'] })
    expect(within(region).getByText(en['setupQr.disclosureTitle'])).toBeInTheDocument()
    expect(within(region).getByText(en['setupQr.disclosureHint'])).toBeInTheDocument()
    expect(
      within(region).getByText('2 relays (replaces your current list)'),
    ).toBeInTheDocument()
    expect(within(region).getByText('wss://relay-one.example')).toBeInTheDocument()
    expect(within(region).getByText('wss://relay-two.example/nostr')).toBeInTheDocument()
    expect(
      within(region).getByText('2 ICE servers (replaces your current list)'),
    ).toBeInTheDocument()
    expect(within(region).getByText('stun:stun.custom.example:3478')).toBeInTheDocument()
    expect(within(region).getByText('turn:turn.custom.example:3478 (guest)')).toBeInTheDocument()
    expect(within(region).getByText('Auto-join #lobby: off')).toBeInTheDocument()
    expect(within(region).queryByText(/must-strip/)).not.toBeInTheDocument()

    // Companion room hint is visible too.
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })
    expect(within(enterForm).getByText('#community')).toBeInTheDocument()

    // Zero silent writes before clicking Apply.
    expect(useSettingsStore.getState().settings).toEqual(DEFAULT_SETTINGS)
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
  })

  it('Apply persists settings, clears hash, and submitting Enter joins #community over the applied servers', async () => {
    const param = encodeParam(FULL_CONFIG)
    window.history.pushState({}, '', `/#room=community&setup=${param}`)
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: en['setupQr.applyButton'] }))

    // Disclosure dismissed, status notice shown, hash consumed.
    expect(
      screen.queryByRole('region', { name: en['setupQr.disclosureTitle'] }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(en['setupQr.appliedNotice'])
    expect(window.location.hash).toBe('')

    // Exact settings persisted (credential stripped, rememberTurnCredentials untouched).
    expect(useSettingsStore.getState().settings.trackers).toEqual([
      'wss://relay-one.example',
      'wss://relay-two.example/nostr',
    ])
    expect(useSettingsStore.getState().settings.iceServers).toEqual([
      { urls: 'stun:stun.custom.example:3478' },
      { urls: 'turn:turn.custom.example:3478', username: 'guest' },
    ])
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(false)
    expect(useSettingsStore.getState().settings.rememberTurnCredentials).toBe(true)

    const persistedRaw = localStorage.getItem(SETTINGS_STORAGE_KEY)
    expect(persistedRaw).not.toBeNull()
    expect(persistedRaw).not.toContain('must-strip')

    // Companion room survives hash clearing and Enter joins it over the new config.
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })
    expect(within(enterForm).getByText('#community')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    const communityId = await deriveRoomId('community')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: communityId })
    })
    // autoJoinLobby was set to false, so ONLY #community joined!
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    const joinEntry = fake.configs.find((entry) => entry.roomId === communityId)
    expect(joinEntry?.config).toMatchObject({
      relayConfig: { urls: ['wss://relay-one.example', 'wss://relay-two.example/nostr'] },
      rtcConfig: {
        iceServers: [
          { urls: 'stun:stun.custom.example:3478' },
          { urls: 'turn:turn.custom.example:3478', username: 'guest' },
        ],
      },
    })
  })

  it('Not now persists nothing, clears hash, and Enter still joins #community with default settings', async () => {
    const param = encodeParam(FULL_CONFIG)
    window.history.pushState({}, '', `/#room=community&setup=${param}`)
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: en['setupQr.dismissButton'] }))

    expect(
      screen.queryByRole('region', { name: en['setupQr.disclosureTitle'] }),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(en['setupQr.appliedNotice'])).not.toBeInTheDocument()
    expect(window.location.hash).toBe('')
    expect(useSettingsStore.getState().settings).toEqual(DEFAULT_SETTINGS)
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()

    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    const communityId = await deriveRoomId('community')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: communityId })
    })
    // Default settings kept: no custom relayConfig or rtcConfig, and #lobby joined too.
    const communityEntry = fake.configs.find((entry) => entry.roomId === communityId)
    expect(communityEntry?.config).not.toHaveProperty('relayConfig')
    expect(communityEntry?.config).not.toHaveProperty('rtcConfig')
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
  })

  it('pressing Enter directly without clicking Apply leaves settings untouched and does not re-prompt in ChatLayout', async () => {
    const param = encodeParam(FULL_CONFIG)
    window.history.pushState({}, '', `/#room=community&setup=${param}`)
    render(<App />)

    expect(screen.getByRole('region', { name: en['setupQr.disclosureTitle'] })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    const communityId = await deriveRoomId('community')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: communityId })
    })

    // Zero silent writes, hash cleared, and ChatLayout did NOT open a modal.
    expect(useSettingsStore.getState().settings).toEqual(DEFAULT_SETTINGS)
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()
    expect(window.location.hash).toBe('')
    expect(
      screen.queryByRole('dialog', { name: en['setupQr.disclosureTitle'] }),
    ).not.toBeInTheDocument()
  })

  it('handles config-only #setup= links for both Apply and Not now', () => {
    const param = encodeParam({ relays: ['wss://only-relay.example'] })
    window.history.pushState({}, '', `/#setup=${param}`)
    const { unmount } = render(<App />)

    expect(screen.getByText('1 relay (replaces your current list)')).toBeInTheDocument()
    expect(screen.getByText('wss://only-relay.example')).toBeInTheDocument()
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: en['setupQr.applyButton'] }))
    expect(window.location.hash).toBe('')
    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://only-relay.example'])
    // Expanding RelayPicker reflects the applied relay live from the store.
    fireEvent.click(screen.getByRole('button', { name: en['onboarding.relayConfigToggle'] }))
    expect(screen.getByRole('radio', { name: en['onboarding.relaysModeCustom'] })).toBeChecked()
    expect(screen.getByText('wss://only-relay.example')).toBeInTheDocument()

    // Dismiss path on a fresh mount.
    unmount()
    useSettingsStore.getState().resetSettings()
    localStorage.clear()
    window.history.pushState({}, '', `/#setup=${param}`)
    render(<App />)

    fireEvent.click(screen.getByRole('button', { name: en['setupQr.dismissButton'] }))
    expect(window.location.hash).toBe('')
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()
  })

  it('preserves sealed room passphrase flow when paired with #setup= on onboarding (RF-05)', async () => {
    const param = encodeParam({ relays: ['wss://sealed-relay.example'], autoJoinLobby: false })
    window.history.pushState({}, '', `/#room=vault&s=1&setup=${param}`)
    render(<App />)

    expect(screen.getByRole('region', { name: en['setupQr.disclosureTitle'] })).toBeInTheDocument()
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })
    expect(within(enterForm).getByText('#vault')).toBeInTheDocument()
    expect(within(enterForm).getByText(t('chat.sealedDeepLinkPrompt'))).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: en['setupQr.applyButton'] }))
    expect(window.location.hash).toBe('')

    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.change(screen.getByLabelText('Room password'), {
      target: { value: 'top-secret' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    const vaultId = await deriveSealedRoomId('vault')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: vaultId })
    })
    expect(useAppStore.getState().rooms[vaultId]?.sealed).toBe(true)
    const joinEntry = fake.configs.find((entry) => entry.roomId === vaultId)
    expect(joinEntry?.config).toMatchObject({
      relayConfig: { urls: ['wss://sealed-relay.example'] },
    })
  })

  it('ignores invalid #room=community&setup=GARBAGE with no disclosure and joins #community normally', async () => {
    window.history.pushState({}, '', '/#room=community&setup=GARBAGE')
    render(<App />)

    expect(
      screen.queryByRole('region', { name: en['setupQr.disclosureTitle'] }),
    ).not.toBeInTheDocument()
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })
    expect(within(enterForm).getByText('#community')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Your nickname'), {
      target: { value: 'zorro-bravo' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

    const communityId = await deriveRoomId('community')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: communityId })
    })
    expect(window.location.hash).toBe('')
  })
})

describe('ChatLayout setup-link consumer (existing identity)', () => {
  it('shows modal BEFORE joining #community, clears hash, zero silent writes, then Apply persists wholesale and joins', async () => {
    // Pre-existing user settings that should be wholesale-replaced (relays/ICE)
    // vs preserved (theme, rememberTurnCredentials).
    useSettingsStore.getState().setSettings({
      trackers: ['wss://old-relay.example'],
      iceServers: [
        { urls: 'turn:old.example:3478', username: 'old', credential: 'old-cred' },
      ],
      theme: 'dark',
      rememberTurnCredentials: false,
      autoJoinLobby: true,
    })
    const snapshotBefore = localStorage.getItem(SETTINGS_STORAGE_KEY)
    useAppStore.getState().setIdentity(IDENTITY)

    const param = encodeParam(FULL_CONFIG)
    window.history.pushState({}, '', `/#room=community&setup=${param}`)
    render(<App />)

    const dialog = screen.getByRole('dialog', { name: en['setupQr.disclosureTitle'] })
    expect(dialog).toBeInTheDocument()
    expect(within(dialog).getByText('2 relays (replaces your current list)')).toBeInTheDocument()
    expect(within(dialog).getByText('wss://relay-one.example')).toBeInTheDocument()
    expect(within(dialog).getByText('2 ICE servers (replaces your current list)')).toBeInTheDocument()
    expect(within(dialog).getByText('Auto-join #lobby: off')).toBeInTheDocument()

    // Hash consumed immediately on mount so reload never re-prompts.
    expect(window.location.hash).toBe('')

    // Deferred boot: ZERO joins and ZERO settings writes before Apply.
    // Deterministic probe, no fixed sleep: both boot joins are gated by the
    // synchronous pendingSetup ref (initialized in render, before any
    // effect) and would fire inside the commit's effect/microtask chain —
    // once that chain drains, a violation is already visible and a fixed
    // 25 ms real-time sleep adds nothing but a race against the CI runner
    // (the v1.4.0 release pre-flight red at 19:17Z, issue #468 follow-up).
    for (let drain = 0; drain < 5; drain += 1) await Promise.resolve()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBe(snapshotBefore)
    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://old-relay.example'])

    // Click Apply: wholesale replace included fields, preserve untouched fields, join #community.
    fireEvent.click(within(dialog).getByRole('button', { name: en['setupQr.applyButton'] }))

    expect(
      screen.queryByRole('dialog', { name: en['setupQr.disclosureTitle'] }),
    ).not.toBeInTheDocument()

    const settings = useSettingsStore.getState().settings
    expect(settings.trackers).toEqual([
      'wss://relay-one.example',
      'wss://relay-two.example/nostr',
    ])
    expect(settings.iceServers).toEqual([
      { urls: 'stun:stun.custom.example:3478' },
      { urls: 'turn:turn.custom.example:3478', username: 'guest' },
    ])
    expect(settings.autoJoinLobby).toBe(false)
    expect(settings.rememberTurnCredentials).toBe(false)
    expect(settings.theme).toBe('dark')

    const communityId = await deriveRoomId('community')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: communityId })
    })
    // autoJoinLobby flipped to false, so ONLY #community joined — using the new servers!
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(fake.configs[0]?.config).toMatchObject({
      relayConfig: { urls: ['wss://relay-one.example', 'wss://relay-two.example/nostr'] },
      rtcConfig: {
        iceServers: [
          { urls: 'stun:stun.custom.example:3478' },
          { urls: 'turn:turn.custom.example:3478', username: 'guest' },
        ],
      },
    })
  })

  it('Not now persists nothing and still joins #community with existing settings', async () => {
    useSettingsStore.getState().setSettings({
      trackers: ['wss://existing.example'],
      autoJoinLobby: false,
    })
    const snapshotBefore = localStorage.getItem(SETTINGS_STORAGE_KEY)
    useAppStore.getState().setIdentity(IDENTITY)

    const param = encodeParam(FULL_CONFIG)
    window.history.pushState({}, '', `/#room=community&setup=${param}`)
    render(<App />)

    const dialog = screen.getByRole('dialog', { name: en['setupQr.disclosureTitle'] })
    expect(window.location.hash).toBe('')
    expect(fake.joinRoomFn).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: en['setupQr.dismissButton'] }))

    expect(
      screen.queryByRole('dialog', { name: en['setupQr.disclosureTitle'] }),
    ).not.toBeInTheDocument()
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBe(snapshotBefore)
    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://existing.example'])

    const communityId = await deriveRoomId('community')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: communityId })
    })
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(fake.configs[0]?.config).toMatchObject({
      relayConfig: { urls: ['wss://existing.example'] },
    })
  })

  it('config-only #setup= renders modal, applies or dismisses cleanly, and honors autoJoinLobby', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    const param = encodeParam({ relays: ['wss://cfg-only.example'], autoJoinLobby: false })
    window.history.pushState({}, '', `/#setup=${param}`)
    const { unmount } = render(<App />)

    const dialog = screen.getByRole('dialog', { name: en['setupQr.disclosureTitle'] })
    expect(window.location.hash).toBe('')
    expect(fake.joinRoomFn).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: en['setupQr.applyButton'] }))
    expect(
      screen.queryByRole('dialog', { name: en['setupQr.disclosureTitle'] }),
    ).not.toBeInTheDocument()
    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://cfg-only.example'])
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(fake.joinRoomFn).not.toHaveBeenCalled()

    // Now test Not now with default autoJoinLobby: true -> #lobby joins with untouched settings.
    unmount()
    resetManagerForTests()
    fake = installFakeTrystero()
    useAppStore.setState({ ...INITIAL_APP_STATE })
    useSettingsStore.getState().resetSettings()
    localStorage.clear()
    useAppStore.getState().setIdentity(IDENTITY)

    window.history.pushState({}, '', `/#setup=${param}`)
    render(<App />)

    const dialog2 = screen.getByRole('dialog', { name: en['setupQr.disclosureTitle'] })
    expect(window.location.hash).toBe('')
    fireEvent.click(within(dialog2).getByRole('button', { name: en['setupQr.dismissButton'] }))

    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
    const lobbyId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: lobbyId })
    })
    expect(fake.configs[0]?.config).not.toHaveProperty('relayConfig')
  })

  it('sealed room + setup (#room=vault&s=1&setup=...) shows setup modal first, then sealed passphrase prompt (RF-05)', async () => {
    useAppStore.getState().setIdentity(IDENTITY)
    const param = encodeParam({ relays: ['wss://vault-relay.example'] })
    window.history.pushState({}, '', `/#room=vault&s=1&setup=${param}`)
    const { unmount } = render(<App />)

    // Setup modal renders first; sealed prompt is held back and zero rooms joined.
    const dialog = screen.getByRole('dialog', { name: en['setupQr.disclosureTitle'] })
    expect(window.location.hash).toBe('')
    expect(screen.queryByText(t('chat.sealedDeepLinkPrompt'))).not.toBeInTheDocument()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()

    // Apply -> setup modal closes, sealed passphrase prompt appears (still zero joins!).
    fireEvent.click(within(dialog).getByRole('button', { name: en['setupQr.applyButton'] }))
    expect(
      screen.queryByRole('dialog', { name: en['setupQr.disclosureTitle'] }),
    ).not.toBeInTheDocument()
    expect(await screen.findByText(t('chat.sealedDeepLinkPrompt'))).toBeInTheDocument()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()

    // Enter passphrase -> joins #vault in sealed mode over the newly applied relay.
    fireEvent.change(screen.getByLabelText('Room password'), {
      target: { value: 'open-sesame' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Join with password' }))

    const vaultId = await deriveSealedRoomId('vault')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: vaultId })
    })
    expect(useAppStore.getState().rooms[vaultId]?.sealed).toBe(true)
    expect(fake.configs[0]?.config).toMatchObject({
      relayConfig: { urls: ['wss://vault-relay.example'] },
    })

    // Dismiss path also reveals the sealed passphrase prompt without writing settings.
    unmount()
    resetManagerForTests()
    fake = installFakeTrystero()
    useAppStore.setState({ ...INITIAL_APP_STATE })
    useSettingsStore.getState().resetSettings()
    localStorage.clear()
    useAppStore.getState().setIdentity(IDENTITY)

    window.history.pushState({}, '', `/#room=vault&s=1&setup=${param}`)
    render(<App />)

    const dialog2 = screen.getByRole('dialog', { name: en['setupQr.disclosureTitle'] })
    fireEvent.click(within(dialog2).getByRole('button', { name: en['setupQr.dismissButton'] }))
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeNull()
    expect(await screen.findByText(t('chat.sealedDeepLinkPrompt'))).toBeInTheDocument()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
  })

  it('ignores invalid #room=community&setup=GARBAGE and joins #community immediately with no modal', async () => {
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    useAppStore.getState().setIdentity(IDENTITY)
    window.history.pushState({}, '', '/#room=community&setup=GARBAGE')
    render(<App />)

    expect(
      screen.queryByRole('dialog', { name: en['setupQr.disclosureTitle'] }),
    ).not.toBeInTheDocument()

    const communityId = await deriveRoomId('community')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: communityId })
    })
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(window.location.hash).toBe('')
  })
})

describe('storage invariant and credential safety on Apply', () => {
  it('creates zero extra gritos:* localStorage keys and never persists smuggled TURN credentials', () => {
    // Hand-craft a raw base64 payload attempting to smuggle a TURN credential
    // and unknown keys straight into the hash.
    const rawHostile = bytesToBase64(
      new TextEncoder().encode(
        JSON.stringify({
          v: 1,
          relays: ['wss://clean-relay.example'],
          iceServers: [
            { urls: 'turn:turn.example:3478', username: 'u', credential: 'smuggled-secret' },
          ],
          autoJoinLobby: false,
          rememberTurnCredentials: false,
          evilExtra: 'nope',
        }),
      ),
    )

    window.history.pushState({}, '', `/#setup=${rawHostile}`)
    render(<App />)

    // Before Apply: zero gritos:* keys written.
    expect(gritosStorageKeys()).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: en['setupQr.applyButton'] }))

    // After Apply: ONLY gritos:settings was created (zero new gritos:* keys).
    expect(gritosStorageKeys()).toEqual([SETTINGS_STORAGE_KEY])

    const persistedRaw = localStorage.getItem(SETTINGS_STORAGE_KEY) as string
    expect(persistedRaw).not.toContain('smuggled-secret')
    expect(persistedRaw).not.toContain('evilExtra')
    // rememberTurnCredentials stayed at its default (true), never touched by link.
    expect(useSettingsStore.getState().settings.rememberTurnCredentials).toBe(true)
    expect(useSettingsStore.getState().settings.iceServers).toEqual([
      { urls: 'turn:turn.example:3478', username: 'u' },
    ])
  })
})
