// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { SettingsModal } from '../src/components/settings/SettingsModal'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { ChatLayout } from '../src/components/chat/ChatLayout'
import { NetworkErrorBanner } from '../src/components/chat/NetworkErrorBanner'
import { FeedbackToast } from '../src/components/common/FeedbackToast'
import { useToastStore } from '../src/components/common/toastStore'
import * as manager from '../src/lib/p2p/roomManager'
import {
  ICE_ERROR_TEXT,
  MAX_ROOMS_ERROR_TEXT,
  P2P_IP_EXPOSURE_NOTE,
  SHARE_HISTORY_HINT,
  SHARE_HISTORY_LABEL,
  TRACKER_ERROR_TEXT,
  TURN_CREDENTIAL_MEMORY_HINT,
  TURN_CREDENTIAL_STORAGE_HINT,
  relayEntryErrorText,
} from '../src/components/settings/messages'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { pt } from '../src/i18n/pt'
import { setLocale, t } from '../src/i18n/index'
import { LEGACY_WEBTORRENT_TRACKERS, MAX_RELAYS } from '../src/lib/validateSettings'
import {
  createSessionIdentity,
  exportIdentityJwks,
  loadIdentity,
  restoreSessionIdentity,
} from '../src/lib/crypto/identity'
import { resetKeyVaultForTests } from '../src/lib/crypto/keyVault'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import { useAppStore, type Room, INITIAL_APP_STATE } from '../src/stores/useAppStore'
import { installFakeTrystero } from './fakeTrystero'
import { installFakeIndexedDB } from './fakeIndexedDB'

/**
 * M5 (RF-07/RF-08/RF-10): the settings modal with the General / Network /
 * Privacy / Appearance / About tabs (issue #342 task 1 added General, the
 * new default) — exact English control wording, instant persistence to the
 * stores, inline validation errors, the permission flow, identity
 * regeneration, the panic double confirmation and the nickname change with
 * persistence + presence re-announce.
 */

let fake: ReturnType<typeof installFakeTrystero>

class FakeNotification {
  static permission = 'default'
  static requestPermission = vi.fn(async () => 'granted')
}

function stubNotification(permission: string): void {
  FakeNotification.permission = permission
  // The browser flips its static permission when the user answers the prompt.
  FakeNotification.requestPermission = vi.fn(async () => {
    FakeNotification.permission = 'granted'
    return 'granted'
  })
  vi.stubGlobal('Notification', FakeNotification)
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  useUiStore.setState({ sidebarCollapsed: false, settingsOpen: false, panicStage: null })
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  // The direct-mode suites flip the store action, which drives the
  // roomManager transport seam (and the es locale test leaves Spanish on):
  // restore the module states so nothing leaks across tests.
  setLocale('en')
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

function renderModal(): void {
  render(<SettingsModal open onClose={() => {}} />)
}

/** Opens the modal straight on the Network tab — the same `initialTab`
 * deep-link entry the error banners use (issue #342 task 1: General is the
 * opening default now, and the Network-content suites address that tab
 * directly instead of walking to it). */
function renderNetworkModal(): void {
  render(<SettingsModal open onClose={() => {}} initialTab="network" />)
}

/** Issue #394 (task 1) — the panic dialog pair moved to the ChatLayout root,
 * so the panic suite mounts the SHELL and arms the shared settings seam (the
 * HeaderWithSharedSettings mold above): the Privacy button and THE one dialog
 * pair render in one document, exactly as in the app. The lobby auto-join
 * stays off — the harness tests the dialog chain, not the boot join. */
function renderShellOnPrivacy(): void {
  useSettingsStore.getState().setSettings({ autoJoinLobby: false })
  render(<ChatLayout />)
  act(() => {
    useUiStore.getState().openSettings()
  })
  openTab('Privacy')
}

function openTab(label: string): void {
  fireEvent.click(screen.getByRole('tab', { name: label }))
}

function rawSettings(): Record<string, unknown> {
  return JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as Record<string, unknown>
}

describe('SettingsModal shell (RF-07, RNF-05)', () => {
  // Audit E4 — the header ⚙ flips the shared `useUiStore.settingsOpen` seam
  // and ChatLayout renders THE one `<SettingsModal>` for the shell; the
  // harness mounts the exact pair ChatLayout mounts so the standalone header
  // drives the shared instance.
  function HeaderWithSharedSettings() {
    const settingsOpen = useUiStore((state) => state.settingsOpen)
    const closeSettings = useUiStore((state) => state.closeSettings)
    return (
      <>
        <ChatHeader room={null} onToggleSidebar={() => {}} />
        <SettingsModal open={settingsOpen} onClose={closeSettings} />
      </>
    )
  }

  it('opens from the header gear (shared settings seam) and shows the five tabs', () => {
    render(<HeaderWithSharedSettings />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    expect(useUiStore.getState().settingsOpen).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
    // Issue #342 (task 1) — General is the FIRST tab and opens by default.
    expect(screen.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Network' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Privacy' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Appearance' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'About' })).toBeInTheDocument()
    // The tab order: General · Network · Privacy · Appearance · About.
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      'General',
      'Network',
      'Privacy',
      'Appearance',
      'About',
    ])
    // Audit F2 — the nickname editor is no longer a strip above the tabs:
    // it only renders inside the Appearance tabpanel (see the Profile suite).
    expect(screen.queryByLabelText('Your nickname')).not.toBeInTheDocument()
  })

  it('closes on the ✕ button, Escape and the backdrop', () => {
    const onClose = vi.fn()
    render(<SettingsModal open onClose={onClose} />)

    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)

    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    fireEvent.mouseDown(dialog.parentElement as HTMLElement, { target: dialog.parentElement })
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('switching tabs shows each tab panel', () => {
    renderModal()
    // Issue #342 (task 1) — the modal opens on General, whose two toggles
    // (auto-join, stats HUD) render in the first panel.
    expect(screen.getByText('Auto-join #lobby on start')).toBeInTheDocument()

    openTab('Privacy')
    expect(screen.getByText('Desktop notifications')).toBeInTheDocument()

    openTab('Appearance')
    expect(screen.getByRole('radio', { name: 'System' })).toBeChecked()

    // Issue #289 — the fourth tab: About renders its philosophy section.
    openTab('About')
    expect(screen.getByText(en['about.philosophyHeading'])).toBeInTheDocument()

    openTab('Network')
    // Issue #342 (task 1) — Network keeps only the network controls; the
    // auto-join and stats-HUD toggles moved to General.
    expect(screen.getByText('Custom relays')).toBeInTheDocument()
    expect(screen.queryByText('Auto-join #lobby on start')).not.toBeInTheDocument()
  })

  it('reserves a scroll gutter on the tabpanel scroller (issue #341, task 3)', () => {
    renderModal()

    const scroller = screen.getByRole('tabpanel')
    // Issue #341 (task 3) — macOS Safari composites overlay scrollbars OVER
    // this edge and their ~10-15 px hit region made the right end of the
    // full-width option rows (SegmentedControl labels, Toggle glyphs)
    // unclickable. Both gutter classes are pinned literally: `pr-3` (12 px)
    // clears the hit region as the older-Safari fallback and the arbitrary
    // `[scrollbar-gutter:stable]` property is the durable fix.
    expect(scroller).toHaveClass('pr-3', '[scrollbar-gutter:stable]')

    // The scroll contract is otherwise unchanged (single-scrollbar AC7):
    // the tabpanel stays the only inner scroller of the flex-column panel.
    expect(scroller).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto')
  })

  it('uses a responsive two-column rail layout with decorative tab icons (issue #425, task 8)', () => {
    renderModal()

    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(dialog).toHaveClass('max-w-md', 'sm:max-w-2xl', 'rounded-xl', 'p-4', 'sm:p-5')

    const tablist = screen.getByRole('tablist', { name: 'Settings sections' })
    const tabpanel = screen.getByRole('tabpanel')
    const layoutWrapper = tablist.parentElement as HTMLElement
    expect(layoutWrapper).toBe(tabpanel.parentElement)
    expect(layoutWrapper).toHaveClass('flex', 'min-h-0', 'flex-1', 'flex-col', 'sm:flex-row')
    expect(tablist).toHaveClass(
      'overflow-x-auto',
      'sm:w-44',
      'sm:flex-col',
      'sm:border-r',
      'sm:border-border',
    )

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(5)
    expect(tabs[0]).toHaveClass('rounded-lg', 'bg-fill-subtle', 'font-semibold', 'text-text')
    expect(tabs[1]).toHaveClass('rounded-lg', 'text-muted')
    for (const tabEl of tabs) {
      const svg = tabEl.querySelector('svg')
      expect(svg).toBeInTheDocument()
      expect(svg).toHaveAttribute('aria-hidden', 'true')
      expect(svg).toHaveAttribute('viewBox', '0 0 20 20')
    }
  })
})

describe('Tabs pattern — APG (audit A6)', () => {
  const GENERAL_ID = 'settings-tab-general'
  const NETWORK_ID = 'settings-tab-network'
  const PRIVACY_ID = 'settings-tab-privacy'
  const APPEARANCE_ID = 'settings-tab-appearance'
  const ABOUT_ID = 'settings-tab-about'
  const PANEL_ID = 'settings-tabpanel'

  function tab(name: string): HTMLElement {
    return screen.getByRole('tab', { name })
  }

  it('tabs carry ids, aria-controls, aria-selected and the roving tabindex', () => {
    renderModal()

    const general = tab('General')
    const network = tab('Network')
    const privacy = tab('Privacy')
    const appearance = tab('Appearance')
    const about = tab('About')

    // Stable per-tab ids, every tab wired to the single panel.
    expect(general).toHaveAttribute('id', GENERAL_ID)
    expect(network).toHaveAttribute('id', NETWORK_ID)
    expect(privacy).toHaveAttribute('id', PRIVACY_ID)
    expect(appearance).toHaveAttribute('id', APPEARANCE_ID)
    expect(about).toHaveAttribute('id', ABOUT_ID)
    for (const element of [general, network, privacy, appearance, about]) {
      expect(element).toHaveAttribute('aria-controls', PANEL_ID)
    }

    // Roving tabindex: the selected tab joins the Tab order, the rest −1.
    // Issue #342 (task 1) — General is the default selection.
    expect(general).toHaveAttribute('aria-selected', 'true')
    expect(general).toHaveAttribute('tabindex', '0')
    expect(network).toHaveAttribute('aria-selected', 'false')
    expect(network).toHaveAttribute('tabindex', '-1')
    expect(privacy).toHaveAttribute('aria-selected', 'false')
    expect(privacy).toHaveAttribute('tabindex', '-1')
    expect(appearance).toHaveAttribute('aria-selected', 'false')
    expect(appearance).toHaveAttribute('tabindex', '-1')
    expect(about).toHaveAttribute('aria-selected', 'false')
    expect(about).toHaveAttribute('tabindex', '-1')
  })

  it('the panel is the controlled tabpanel: id, active-tab label, focusable', () => {
    renderModal()

    const panel = screen.getByRole('tabpanel')
    expect(panel).toHaveAttribute('id', PANEL_ID)
    expect(panel).toHaveAttribute('aria-labelledby', GENERAL_ID)
    expect(panel).toHaveAttribute('tabindex', '0')

    // The label follows the selection (aria-labelledby → the active tab id).
    openTab('Network')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', NETWORK_ID)

    openTab('Privacy')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', PRIVACY_ID)

    // Issue #289 — the fourth tab labels the panel just the same.
    openTab('About')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', ABOUT_ID)
  })

  it('ArrowRight/ArrowLeft move selection AND focus together, with wrap-around', () => {
    renderModal()
    const general = tab('General')
    general.focus()

    fireEvent.keyDown(general, { key: 'ArrowRight' })
    expect(tab('Network')).toHaveFocus()
    expect(tab('Network')).toHaveAttribute('aria-selected', 'true')
    expect(tab('Network')).toHaveAttribute('tabindex', '0')
    expect(general).toHaveAttribute('tabindex', '-1')
    // Automatic activation: the panel content swaps in the same keystroke.
    expect(screen.getByText('Custom relays')).toBeInTheDocument()

    fireEvent.keyDown(tab('Network'), { key: 'ArrowRight' })
    expect(tab('Privacy')).toHaveFocus()
    expect(tab('Privacy')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Desktop notifications')).toBeInTheDocument()

    // Issue #342 (task 1) — the walk traverses all five tabs.
    fireEvent.keyDown(tab('Privacy'), { key: 'ArrowRight' })
    expect(tab('Appearance')).toHaveFocus()
    expect(tab('Appearance')).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(tab('Appearance'), { key: 'ArrowRight' })
    expect(tab('About')).toHaveFocus()
    expect(tab('About')).toHaveAttribute('aria-selected', 'true')
    expect(tab('About')).toHaveAttribute('tabindex', '0')
    expect(screen.getByText(en['about.philosophyHeading'])).toBeInTheDocument()

    // Wraps: Right on the last tab returns to the first.
    fireEvent.keyDown(tab('About'), { key: 'ArrowRight' })
    expect(tab('General')).toHaveFocus()
    expect(tab('General')).toHaveAttribute('aria-selected', 'true')

    // And Left on the first tab wraps to the last.
    fireEvent.keyDown(tab('General'), { key: 'ArrowLeft' })
    expect(tab('About')).toHaveFocus()
    expect(tab('About')).toHaveAttribute('aria-selected', 'true')
  })

  it('arrows never scroll (preventDefault) and Home/End jump to the ends', () => {
    renderModal()
    const general = tab('General')
    general.focus()

    // The arrows must not scroll the modal's inner overflow panel.
    const right = createEvent.keyDown(general, { key: 'ArrowRight' })
    fireEvent(general, right)
    expect(right.defaultPrevented).toBe(true)

    fireEvent.keyDown(tab('Network'), { key: 'End' })
    expect(tab('About')).toHaveFocus()
    expect(tab('About')).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(tab('About'), { key: 'Home' })
    expect(tab('General')).toHaveFocus()
    expect(tab('General')).toHaveAttribute('aria-selected', 'true')
  })

  it('ArrowDown/ArrowUp move selection AND focus together for the vertical rail, with wrap-around', () => {
    renderModal()
    const general = tab('General')
    general.focus()

    const down = createEvent.keyDown(general, { key: 'ArrowDown' })
    fireEvent(general, down)
    expect(down.defaultPrevented).toBe(true)
    expect(tab('Network')).toHaveFocus()
    expect(tab('Network')).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(tab('Network'), { key: 'ArrowDown' })
    fireEvent.keyDown(tab('Privacy'), { key: 'ArrowDown' })
    fireEvent.keyDown(tab('Appearance'), { key: 'ArrowDown' })
    expect(tab('About')).toHaveFocus()
    expect(tab('About')).toHaveAttribute('aria-selected', 'true')

    // Wraps from last to first on ArrowDown, and first to last on ArrowUp.
    fireEvent.keyDown(tab('About'), { key: 'ArrowDown' })
    expect(tab('General')).toHaveFocus()
    expect(tab('General')).toHaveAttribute('aria-selected', 'true')

    const up = createEvent.keyDown(tab('General'), { key: 'ArrowUp' })
    fireEvent(tab('General'), up)
    expect(up.defaultPrevented).toBe(true)
    expect(tab('About')).toHaveFocus()
    expect(tab('About')).toHaveAttribute('aria-selected', 'true')
  })

  it('the NetworkErrorBanner deep link still lands on the Network tab', () => {
    // The banner's "Open settings" shortcut (RF-07) mounts its own
    // SettingsModal with initialTab="network" — the A6 pattern must not
    // disturb which tab it opens nor leave the roving tabindex inconsistent
    // (issue #342 task 1: even with General as the default, the deep link
    // contract stays Network).
    const errorRoom: Room = {
      id: 'r1',
      name: 'lobby',
      hasPassword: false,
      status: 'error',
      peers: [],
      messages: [],
      typing: {},
      unread: 0,
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      historyAskDismissed: false,
    }
    act(() => {
      useAppStore.setState({ rooms: { r1: errorRoom } })
    })
    render(<NetworkErrorBanner />)

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }))

    expect(tab('Network')).toHaveAttribute('aria-selected', 'true')
    expect(tab('Network')).toHaveAttribute('tabindex', '0')
    expect(tab('General')).toHaveAttribute('tabindex', '-1')
    expect(tab('Privacy')).toHaveAttribute('tabindex', '-1')
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', NETWORK_ID)
  })
})

describe('General tab (issue #342, task 1)', () => {
  it('hosts the moved auto-join and stats-HUD toggles; Network no longer renders them', () => {
    renderModal()
    // The two moved toggles are the General tab's content (auto-join is on
    // by default, the HUD off) with the HUD hint beside its label. The HUD
    // label is pinned by its literal "Statistics" (issue #342 task 2's
    // rename; the dictionaries hold the only other copies).
    expect(screen.getByRole('checkbox', { name: 'Auto-join #lobby on start' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Statistics' })).not.toBeChecked()
    expect(screen.getByText(en['settings.statsHudHint'])).toBeInTheDocument()

    openTab('Network')
    expect(screen.queryByRole('checkbox', { name: 'Auto-join #lobby on start' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Statistics' })).not.toBeInTheDocument()
  })

  it('persists autoJoinLobby instantly to the store and gritos:settings', () => {
    renderModal()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Auto-join #lobby on start' }))
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(false)
    expect(rawSettings().autoJoinLobby).toBe(false)
  })
})

describe('Red tab (RF-07)', () => {
  it('shows the defaults hint and validates the wss:// scheme on trackers', () => {
    renderNetworkModal()
    // Issue #295 (task 5): the live-status section reuses the exact key, so
    // with an empty list the wording renders twice (relay group + live
    // section) — both instances pinned, the group's own one first.
    expect(
      screen.getAllByText('Empty list: Trystero’s default Nostr relays are used.'),
    ).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Add relay' }))
    const input = screen.getByLabelText('Relay 1')
    fireEvent.change(input, { target: { value: 'http://no' } })
    expect(screen.getByRole('alert')).toHaveTextContent(TRACKER_ERROR_TEXT)
    expect(useSettingsStore.getState().settings.trackers).toEqual([])

    fireEvent.change(input, { target: { value: 'wss://relay.example:443' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://relay.example:443'])
    expect(rawSettings().trackers).toEqual(['wss://relay.example:443'])
  })

  it('removes tracker rows and the list returns to defaults (empty)', () => {
    useSettingsStore.getState().setSettings({ trackers: ['wss://uno.ejemplo'] })
    renderNetworkModal()

    fireEvent.click(screen.getByRole('button', { name: 'Remove relay 1' }))
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
    expect(
      screen.getAllByText('Empty list: Trystero’s default Nostr relays are used.'),
    ).toHaveLength(2)
  })

  it('adds STUN and TURN ICE servers with credentials', () => {
    renderNetworkModal()
    expect(
      screen.getByText('Empty list: Trystero’s default ICE configuration is used.'),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Add ICE server' }))
    fireEvent.change(screen.getByLabelText('ICE server URL 1'), {
      target: { value: 'stun:stun.ejemplo:19302' },
    })
    expect(useSettingsStore.getState().settings.iceServers).toEqual([
      { urls: 'stun:stun.ejemplo:19302' },
    ])

    fireEvent.change(screen.getByLabelText('ICE server type 1'), {
      target: { value: 'turn' },
    })
    expect(screen.getByLabelText('TURN username 1')).toBeInTheDocument()
    expect(screen.getByLabelText('TURN password 1')).toBeInTheDocument()
    // Issue #30: the persistent-storage disclosure sits next to the fields.
    expect(screen.getByText(TURN_CREDENTIAL_STORAGE_HINT)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('TURN username 1'), { target: { value: 'ana' } })
    fireEvent.change(screen.getByLabelText('TURN password 1'), { target: { value: 'secreta' } })
    fireEvent.change(screen.getByLabelText('ICE server URL 1'), {
      target: { value: 'turn:turn.ejemplo:3478' },
    })

    expect(useSettingsStore.getState().settings.iceServers).toEqual([
      { urls: 'turn:turn.ejemplo:3478', username: 'ana', credential: 'secreta' },
    ])
  })

  it('keeps typed TURN credentials memory-only when remembering is off (issue #30)', () => {
    useSettingsStore.getState().setSettings({ rememberTurnCredentials: false })
    renderNetworkModal()

    fireEvent.click(screen.getByRole('button', { name: 'Add ICE server' }))
    fireEvent.change(screen.getByLabelText('ICE server type 1'), {
      target: { value: 'turn' },
    })
    fireEvent.change(screen.getByLabelText('ICE server URL 1'), {
      target: { value: 'turn:turn.ejemplo:3478' },
    })
    fireEvent.change(screen.getByLabelText('TURN username 1'), { target: { value: 'ana' } })
    fireEvent.change(screen.getByLabelText('TURN password 1'), { target: { value: 'secreta' } })

    // The credential lives in the store for the session...
    expect(useSettingsStore.getState().settings.iceServers).toEqual([
      { urls: 'turn:turn.ejemplo:3478', username: 'ana', credential: 'secreta' },
    ])
    // ...but never reaches the persisted JSON.
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY) as string
    expect(raw).not.toContain('"credential"')
  })

  it('remembers TURN credentials by default and goes memory-only when unchecked (issue #30)', () => {
    // Audit F4: the toggle renders only while a TURN server is configured,
    // so this toggle-behavior pin seeds one first (through the store, the
    // way a saved record rehydrates).
    useSettingsStore.getState().setSettings({
      iceServers: [{ urls: 'turn:turn.ejemplo:3478', username: 'ana', credential: 'secreta' }],
    })
    renderNetworkModal()
    const toggle = screen.getByRole('checkbox', {
      name: 'Remember TURN credentials in this browser',
    })
    expect(toggle).toBeChecked()
    expect(useSettingsStore.getState().settings.rememberTurnCredentials).toBe(true)

    fireEvent.click(toggle)
    expect(useSettingsStore.getState().settings.rememberTurnCredentials).toBe(false)
    expect(screen.getByText(TURN_CREDENTIAL_MEMORY_HINT)).toBeInTheDocument()
    expect(rawSettings().rememberTurnCredentials).toBe(false)

    fireEvent.click(toggle)
    expect(useSettingsStore.getState().settings.rememberTurnCredentials).toBe(true)
    expect(screen.queryByText(TURN_CREDENTIAL_MEMORY_HINT)).not.toBeInTheDocument()
  })

  it('rejects a wrong ICE scheme with the inline error and keeps the store clean', () => {
    useSettingsStore.getState().setSettings({ iceServers: [{ urls: 'stun:ok.ejemplo' }] })
    renderNetworkModal()

    fireEvent.change(screen.getByLabelText('ICE server URL 1'), {
      target: { value: 'http:' },
    })
    expect(screen.getByRole('alert')).toHaveTextContent(ICE_ERROR_TEXT)
    // The last valid value stays in the store; the invalid draft does not.
    expect(useSettingsStore.getState().settings.iceServers).toEqual([{ urls: 'stun:ok.ejemplo' }])
  })

  it('clamps the room limit to 1–6 and reports out-of-range values', () => {
    renderNetworkModal()
    const input = screen.getByLabelText('Active room limit')

    fireEvent.change(input, { target: { value: '9' } })
    expect(screen.getByRole('alert')).toHaveTextContent(MAX_ROOMS_ERROR_TEXT)
    expect(useSettingsStore.getState().settings.maxActiveRooms).toBe(4)

    fireEvent.change(input, { target: { value: '2' } })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(useSettingsStore.getState().settings.maxActiveRooms).toBe(2)

    fireEvent.change(input, { target: { value: '0' } })
    fireEvent.blur(input)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(input).toHaveValue(1)
    expect(useSettingsStore.getState().settings.maxActiveRooms).toBe(1)
  })

  it('Reconnect all re-joins every active room with the new settings', async () => {
    await manager.joinRoom('lobby')
    const firstRoom = fake.rooms[0]
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)

    useSettingsStore.getState().setSettings({ trackers: ['wss://nuevo.ejemplo'] })
    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect all' }))

    await waitFor(() => expect(fake.joinRoomFn).toHaveBeenCalledTimes(2))
    expect(firstRoom.leave).toHaveBeenCalledTimes(1)
    expect(fake.configs[1]?.config).toEqual({
      appId: 'gritos-app-v1',
      identity: 'none',
      relayConfig: { urls: ['wss://nuevo.ejemplo'] },
    })
  })
})

describe('Network tab — shared relay gate (issue #288)', () => {
  /** MAX_RELAYS distinct valid relays, the way the store would hold them. */
  function capRelays(): string[] {
    return Array.from({ length: MAX_RELAYS }, (_, index) => `wss://relay-${index + 1}.example`)
  }

  it('accepts an uppercase WSS:// spelling and saves it verbatim', () => {
    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Add relay' }))
    fireEvent.change(screen.getByLabelText('Relay 1'), {
      target: { value: 'WSS://Relay.Example' },
    })

    // The WHATWG parser lowercases scheme and host, but the stored value
    // stays what the user typed — the old prefix check refused this spelling
    // and the next rehydration would have dropped it.
    expect(useSettingsStore.getState().settings.trackers).toEqual(['WSS://Relay.Example'])
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('refuses a URL with a space (unparseable host) with the wss:// message and saves nothing', () => {
    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Add relay' }))
    fireEvent.change(screen.getByLabelText('Relay 1'), {
      target: { value: 'wss://relay example' },
    })

    expect(screen.getByRole('alert')).toHaveTextContent(relayEntryErrorText('malformed'))
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
  })

  it('refuses an edit that duplicates another row with the duplicate message (en dictionary)', () => {
    useSettingsStore.getState().setSettings({
      trackers: ['wss://uno.ejemplo', 'wss://dos.ejemplo'],
    })
    renderNetworkModal()

    // Editing relay 1 INTO relay 2's spelling (any equivalent casing) is a
    // duplicate of ROW 2 — while the row's own previous spelling is excluded
    // from the comparison and cannot self-report.
    fireEvent.change(screen.getByLabelText('Relay 1'), {
      target: { value: 'WSS://DOS.ejemplo' },
    })

    expect(screen.getByRole('alert')).toHaveTextContent(en['settings.relayErrorDuplicate'])
    expect(useSettingsStore.getState().settings.trackers).toEqual([
      'wss://uno.ejemplo',
      'wss://dos.ejemplo',
    ])
  })

  it('commits an in-place edit to a new valid relay (the update path never self-duplicates)', () => {
    useSettingsStore.getState().setSettings({ trackers: ['wss://uno.ejemplo'] })
    renderNetworkModal()

    fireEvent.change(screen.getByLabelText('Relay 1'), {
      target: { value: 'wss://dos.ejemplo' },
    })

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://dos.ejemplo'])
  })

  it('refuses a #fragment URL with the not-allowed message and saves nothing', () => {
    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Add relay' }))
    fireEvent.change(screen.getByLabelText('Relay 1'), {
      target: { value: 'wss://relay.example/#frag' },
    })

    expect(screen.getByRole('alert')).toHaveTextContent(relayEntryErrorText('not-allowed'))
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
  })

  it('refuses a user:password URL with the not-allowed message and saves nothing', () => {
    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Add relay' }))
    fireEvent.change(screen.getByLabelText('Relay 1'), {
      target: { value: 'wss://user:pass@relay.example' },
    })

    expect(screen.getByRole('alert')).toHaveTextContent(relayEntryErrorText('not-allowed'))
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
  })

  it('refuses a legacy WebTorrent tracker with the legacy message and saves nothing', () => {
    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Add relay' }))
    fireEvent.change(screen.getByLabelText('Relay 1'), {
      target: { value: LEGACY_WEBTORRENT_TRACKERS[0] },
    })

    expect(screen.getByRole('alert')).toHaveTextContent(relayEntryErrorText('legacy-tracker'))
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
  })

  it('at the MAX_RELAYS cap Add relay disables with the cap hint, and removing a row re-enables it', () => {
    useSettingsStore.getState().setSettings({ trackers: capRelays() })
    renderNetworkModal()

    const addButton = screen.getByRole('button', { name: 'Add relay' })
    expect(addButton).toBeDisabled()
    expect(screen.getByText(t('settings.relayErrorFull', { max: MAX_RELAYS }))).toBeInTheDocument()

    // Removing one row frees a slot: the shortened list persists, the hint
    // goes and the button comes back.
    fireEvent.click(screen.getByRole('button', { name: 'Remove relay 1' }))
    expect(useSettingsStore.getState().settings.trackers).toHaveLength(MAX_RELAYS - 1)
    expect(addButton).toBeEnabled()
    expect(
      screen.queryByText(t('settings.relayErrorFull', { max: MAX_RELAYS })),
    ).not.toBeInTheDocument()
  })
})

describe('Network tab — direct mode switch + locked controls (issue #291, task 5)', () => {
  /** The switch, addressed by its visible label (the Toggle row's name). */
  function directSwitch(): HTMLInputElement {
    return screen.getByRole('checkbox', {
      name: en['settings.directModeLabel'],
    }) as HTMLInputElement
  }

  it('renders the switch with its hint under the relay list, off and enabled by default', () => {
    renderNetworkModal()

    const switchInput = directSwitch()
    expect(switchInput).not.toBeChecked()
    // Never in the disabled set: turning the mode OFF from here is the
    // recovery path (R7's escape hatch).
    expect(switchInput).not.toBeDisabled()
    expect(screen.getByText(en['settings.directModeHint'])).toBeInTheDocument()

    // Placement pins the slot the three i18n keys were inserted at: after
    // the relay-list fieldset, before the ICE one — both the switch and the
    // list answer "which relays am I using".
    const relayFieldset = screen.getByText('Custom relays').closest('fieldset')
    const iceFieldset = screen.getByText('ICE servers (STUN/TURN)').closest('fieldset')
    expect(relayFieldset).not.toBeNull()
    expect(iceFieldset).not.toBeNull()
    expect(
      (relayFieldset as HTMLElement).compareDocumentPosition(switchInput) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      switchInput.compareDocumentPosition(iceFieldset as HTMLElement) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('toggling acts immediately through the store action and the roomManager seam flips with it', () => {
    renderNetworkModal()
    expect(useAppStore.getState().directMode).toBe(false)
    expect(manager.isDirectMode()).toBe(false)

    // No apply/confirm step: the click itself drives the single-truth path
    // (store action → roomManager seam → the library's relay parking).
    fireEvent.click(directSwitch())
    expect(useAppStore.getState().directMode).toBe(true)
    expect(manager.isDirectMode()).toBe(true)

    fireEvent.click(directSwitch())
    expect(useAppStore.getState().directMode).toBe(false)
    expect(manager.isDirectMode()).toBe(false)
    // R3 — session-only: nothing reached the persisted settings JSON.
    expect(rawSettings().directMode).toBeUndefined()
  })

  it('while on: the relay editor locks with the hint and the saved list stays readable', () => {
    useSettingsStore.getState().setSettings({ trackers: ['wss://uno.ejemplo'] })
    renderNetworkModal()

    fireEvent.click(directSwitch())

    // Every editing control of the relay list disabled (R7)…
    expect(screen.getByLabelText('Relay 1')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Remove relay 1' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add relay' })).toBeDisabled()
    // …the reason visible beside them (the repo's disabled-with-reason
    // idiom, the cap-hint pattern) — scoped to the relay fieldset, since
    // the locked reconnect control carries its own copy of the hint too…
    expect(
      within(screen.getByText('Custom relays').closest('fieldset') as HTMLElement).getByText(
        en['settings.directModeLockedHint'],
      ),
    ).toBeInTheDocument()
    // …and the effective list still rendered truthfully (issue #288
    // semantics unchanged: the rows stay readable, only editing locks).
    expect(screen.getByLabelText('Relay 1')).toHaveValue('wss://uno.ejemplo')
    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://uno.ejemplo'])
  })

  it('while on: the reconnect/apply control locks with the same reason and no sweep can start', async () => {
    await manager.joinRoom('lobby')
    const firstRoom = fake.rooms[0]
    renderNetworkModal()

    fireEvent.click(directSwitch())

    const reconnect = screen.getByRole('button', { name: 'Reconnect all' })
    expect(reconnect).toBeDisabled()
    // Both locked groups (relay editor + reconnect) carry the reason.
    expect(screen.getAllByText(en['settings.directModeLockedHint'])).toHaveLength(2)

    // Even a forced click (React still delivers events to disabled
    // buttons) starts nothing: the parked guard short-circuits before the
    // consent dialog, so the established room is never torn down — the
    // exact channel direct mode exists to preserve (R4 refuses the sweep
    // at the seam anyway).
    fireEvent.click(reconnect)
    expect(screen.queryByText(t('settings.reconnectConfirmBody'))).not.toBeInTheDocument()
    expect(firstRoom.leave).not.toHaveBeenCalled()
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
  })

  it('the switch itself never locks — toggling off is the recovery path and unlocks everything', () => {
    useSettingsStore.getState().setSettings({ trackers: ['wss://uno.ejemplo'] })
    renderNetworkModal()

    fireEvent.click(directSwitch())
    expect(directSwitch()).not.toBeDisabled()
    expect(screen.getByLabelText('Relay 1')).toBeDisabled()

    // The recovery path: turning the mode off re-enables every locked
    // control and retires the hint.
    fireEvent.click(directSwitch())
    expect(useAppStore.getState().directMode).toBe(false)
    expect(manager.isDirectMode()).toBe(false)
    expect(screen.getByLabelText('Relay 1')).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Remove relay 1' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Add relay' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Reconnect all' })).toBeEnabled()
    expect(screen.queryByText(en['settings.directModeLockedHint'])).not.toBeInTheDocument()
  })

  it('is locale-live (es): the label, the hint and the locked reason flip with the locale', () => {
    useSettingsStore.getState().setSettings({ trackers: ['wss://uno.ejemplo'] })
    setLocale('es')
    renderNetworkModal()

    // The switch speaks Spanish and still drives the single-truth path.
    const esSwitch = screen.getByRole('checkbox', { name: es['settings.directModeLabel'] })
    expect(screen.getByText(es['settings.directModeHint'])).toBeInTheDocument()
    fireEvent.click(esSwitch)
    expect(useAppStore.getState().directMode).toBe(true)
    expect(manager.isDirectMode()).toBe(true)
    expect(screen.getAllByText(es['settings.directModeLockedHint'])).toHaveLength(2)
  })
})

describe('Network tab — live status section (issue #295, task 5)', () => {
  /** The section, addressed through its heading (the E5 section vocabulary). */
  function liveSection(headingName: string = en['settings.liveStatusTitle']): HTMLElement {
    return screen.getByRole('heading', { name: headingName }).closest('section') as HTMLElement
  }

  /** Seeds one active room record straight into the store. */
  function seedRoom(overrides: Partial<Room> = {}): Room {
    return {
      id: 'r1',
      name: 'lobby',
      hasPassword: false,
      status: 'connected',
      peers: [],
      messages: [],
      typing: {},
      unread: 0,
      fifoTrimmed: false,
      expiredCount: 0,
      recoveredCount: 0,
      historyAskDismissed: false,
      ...overrides,
    }
  }

  afterEach(() => {
    manager.setRelaySocketsProvider(null)
  })

  it('renders the section between the direct-mode switch and the ICE group', () => {
    renderNetworkModal()
    const heading = screen.getByRole('heading', { name: en['settings.liveStatusTitle'] })
    const directSwitch = screen.getByRole('checkbox', { name: en['settings.directModeLabel'] })
    const iceFieldset = screen.getByText('ICE servers (STUN/TURN)').closest('fieldset')
    expect(iceFieldset).not.toBeNull()
    // The #295 slot: as close to "under the relay list" as #291's insertion
    // allows — the parked mode's consequence (offline relay rows) reads
    // directly below the switch that causes it.
    expect(
      directSwitch.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      heading.compareDocumentPosition(iceFieldset as HTMLElement) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('renders one row per pooled relay: shape-coded mark + keyed text, never color alone', () => {
    manager.setRelaySocketsProvider(() => ({
      'wss://zeta.example': { readyState: 1 },
      'wss://alpha.example': { readyState: 3 },
    }))
    renderNetworkModal()

    const section = liveSection()
    // Deterministic order (by url), the url verbatim, the state text beside it.
    expect(
      within(section)
        .getAllByText(/wss:\/\//)
        .map((row) => row.textContent),
    ).toEqual(['wss://alpha.example', 'wss://zeta.example'])
    // Shape vocabulary (audit A8/C8): the open row's mark is the solid
    // success dot — the set's only filled circle — the closed one the
    // hollow ring; the text carries the state either way.
    const openRow = screen.getByText('wss://zeta.example').closest('div') as HTMLElement
    expect(within(openRow).getByText(en['settings.relayRowOpen'])).toBeInTheDocument()
    const openMark = openRow.firstElementChild as HTMLElement
    expect(openMark).toHaveClass('rounded-full', 'bg-success')
    expect(openMark).not.toHaveClass('border-[1.5px]')

    const closedRow = screen.getByText('wss://alpha.example').closest('div') as HTMLElement
    expect(within(closedRow).getByText(en['settings.relayRowClosed'])).toBeInTheDocument()
    const closedMark = closedRow.firstElementChild as HTMLElement
    expect(closedMark).toHaveClass('rounded-full', 'border-[1.5px]')
    expect(closedMark).not.toHaveClass('bg-success')
  })

  it('no relays configured and an empty pool → the muted defaults note (reused verbatim)', () => {
    renderNetworkModal()
    const section = liveSection()
    // No live rows yet (nothing has pooled) and the exact
    // `settings.emptyTrackersHint` wording — no new key.
    expect(within(section).queryByText(/wss:\/\//)).not.toBeInTheDocument()
    expect(within(section).getByText(en['settings.emptyTrackersHint'])).toBeInTheDocument()
  })

  it('configured relays but an empty pool → no rows and no defaults note (nothing honest yet)', () => {
    useSettingsStore.getState().setSettings({ trackers: ['wss://uno.ejemplo'] })
    renderNetworkModal()
    const section = liveSection()
    // The defaults note would be a lie here — the configured relays are
    // what will pool — so the section holds just the heading.
    expect(within(section).queryByText(/wss:\/\//)).not.toBeInTheDocument()
    expect(within(section).queryByText(en['settings.emptyTrackersHint'])).not.toBeInTheDocument()
  })

  it('renders one row per active room: name + transport summary + muted handshake count', () => {
    useAppStore.setState({
      rooms: {
        r1: seedRoom({ id: 'r1', name: 'lobby', linkSummary: 'direct', handshakeFailures: 2 }),
        r2: seedRoom({ id: 'r2', name: 'dev', linkSummary: 'mixed' }),
      },
    })
    renderNetworkModal()

    const lobbyRow = screen.getByText('#lobby').closest('div') as HTMLElement
    expect(within(lobbyRow).getByText(en['chat.linkDirect'])).toBeInTheDocument()
    // The muted diagnostic (the {count} tPlural convention), only above 0.
    const count = within(lobbyRow).getByText('2 handshake failures')
    expect(count).toHaveClass('text-muted')

    const devRow = screen.getByText('#dev').closest('div') as HTMLElement
    expect(within(devRow).getByText(en['chat.linkMixed'])).toBeInTheDocument()
    expect(within(devRow).queryByText(/handshake failure/)).not.toBeInTheDocument()
  })

  it('undeterminable transport renders nothing — the row is the name alone (R6)', () => {
    useAppStore.setState({
      rooms: {
        r1: seedRoom({ id: 'r1', name: 'lobby' }), // no sample yet
        r2: seedRoom({ id: 'r2', name: 'dev', linkSummary: 'unknown' }), // sampled, undeterminable
        r3: seedRoom({ id: 'r3', name: 'priv', handshakeFailures: 1 }),
      },
    })
    renderNetworkModal()

    const section = liveSection()
    expect(within(section).queryByText(en['chat.linkDirect'])).not.toBeInTheDocument()
    expect(within(section).queryByText(en['chat.linkRelay'])).not.toBeInTheDocument()
    expect(within(section).queryByText(en['chat.linkMixed'])).not.toBeInTheDocument()
    // The count stands alone when the transport is undeterminable — the two
    // facts are independent (task 2's counter never latches anything).
    const privRow = screen.getByText('#priv').closest('div') as HTMLElement
    expect(within(privRow).getByText('1 handshake failure')).toBeInTheDocument()
  })

  it('direct mode on: parked sockets (readyState !== 1) render offline — no special casing', () => {
    useAppStore.setState({ directMode: true })
    manager.setRelaySocketsProvider(() => ({
      'wss://parked.example': { readyState: 3 },
    }))
    renderNetworkModal()

    const parkedRow = screen.getByText('wss://parked.example').closest('div') as HTMLElement
    expect(within(parkedRow).getByText(en['settings.relayRowClosed'])).toBeInTheDocument()
    expect(within(parkedRow).queryByText(en['settings.relayRowOpen'])).not.toBeInTheDocument()
  })

  it('the section is display-only diagnostics: no interactive element at all', () => {
    manager.setRelaySocketsProvider(() => ({ 'wss://relay.example': { readyState: 1 } }))
    useAppStore.setState({ rooms: { r1: seedRoom({ handshakeFailures: 1 }) } })
    renderNetworkModal()
    const section = liveSection()
    expect(within(section).queryByRole('button')).not.toBeInTheDocument()
    expect(within(section).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(within(section).queryByRole('link')).not.toBeInTheDocument()
    expect(within(section).queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('the section refreshes on the light cadence: a relay death lands within one poll', () => {
    vi.useFakeTimers()
    try {
      let sockets: Record<string, { readyState: number }> = {
        'wss://relay.example': { readyState: 1 },
      }
      manager.setRelaySocketsProvider(() => sockets)
      renderNetworkModal()
      const section = liveSection()
      expect(within(section).getByText(en['settings.relayRowOpen'])).toBeInTheDocument()

      // The kill-a-relay smoke (issue exit criteria), deterministically:
      // the row flips on the next 5 s tick, no interaction needed.
      sockets = { 'wss://relay.example': { readyState: 3 } }
      act(() => {
        vi.advanceTimersByTime(5_000)
      })
      expect(within(section).getByText(en['settings.relayRowClosed'])).toBeInTheDocument()
      expect(within(section).queryByText(en['settings.relayRowOpen'])).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('is locale-live (es): the section, the row states and the count flip with the locale', () => {
    manager.setRelaySocketsProvider(() => ({
      'wss://open.example': { readyState: 1 },
      'wss://closed.example': { readyState: 3 },
    }))
    useAppStore.setState({
      rooms: {
        r1: seedRoom({ id: 'r1', name: 'lobby', linkSummary: 'relay', handshakeFailures: 2 }),
      },
    })
    setLocale('es')
    renderNetworkModal()

    const section = liveSection(es['settings.liveStatusTitle'])
    expect(within(section).getByText(es['settings.liveStatusTitle'])).toBeInTheDocument()
    expect(within(section).getByText(es['settings.relayRowOpen'])).toBeInTheDocument()
    expect(within(section).getByText(es['settings.relayRowClosed'])).toBeInTheDocument()
    expect(within(section).getByText(es['chat.linkRelay'])).toBeInTheDocument()
    expect(within(section).getByText('2 fallos de handshake')).toBeInTheDocument()
  })
})

describe('General tab — stats HUD toggle (issue #321, task 3; General home by #342 task 1)', () => {
  it('renders in the General tab, off by default, hint beside the label', () => {
    renderModal()
    const toggle = screen.getByRole('checkbox', { name: en['settings.statsHudLabel'] })
    expect(toggle).not.toBeChecked()
    expect(screen.getByText(en['settings.statsHudHint'])).toBeInTheDocument()

    // The old slot (directly above the "Live status" heading, between the
    // direct-mode switch and the section) is gone with the move: Network
    // keeps the section without any HUD toggle above it, and the HUD
    // control only exists on General.
    openTab('Network')
    expect(screen.queryByRole('checkbox', { name: en['settings.statsHudLabel'] })).not.toBeInTheDocument()
    const heading = screen.getByRole('heading', { name: en['settings.liveStatusTitle'] })
    const directSwitch = screen.getByRole('checkbox', { name: en['settings.directModeLabel'] })
    expect(
      directSwitch.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('persists instantly through the store setSettings path (no engine wiring here)', () => {
    renderModal()
    const toggle = screen.getByRole('checkbox', { name: en['settings.statsHudLabel'] })
    fireEvent.click(toggle)

    expect(toggle).toBeChecked()
    expect(useSettingsStore.getState().settings.statsHud).toBe(true)
    expect(rawSettings().statsHud).toBe(true)

    // Off again: the same single-field write, nothing else touched.
    fireEvent.click(toggle)
    expect(useSettingsStore.getState().settings.statsHud).toBe(false)
    expect(rawSettings().statsHud).toBe(false)
    expect(rawSettings().theme).toBe('system')
  })

  it('is locale-live (es): the label and the hint flip with the locale', () => {
    setLocale('es')
    renderModal()
    const toggle = screen.getByRole('checkbox', { name: es['settings.statsHudLabel'] })
    expect(screen.getByText(es['settings.statsHudHint'])).toBeInTheDocument()
    fireEvent.click(toggle)
    expect(useSettingsStore.getState().settings.statsHud).toBe(true)
  })
})

describe('Network tab — call quality picker (issue #320, task 5)', () => {
  it('renders the labeled picker with the five honest options, auto by default', () => {
    renderNetworkModal()
    const picker = screen.getByLabelText(en['settings.callQualityLabel'])
    expect(picker).toHaveValue('auto')
    expect(screen.getByText(en['settings.callQualityHelp'])).toBeInTheDocument()
    // The five exact literals; the four tier labels REUSE the call.quality.*
    // keys (no forks) and 'auto' keeps its own label.
    const options = within(picker).getAllByRole(
      'option',
    ) as HTMLOptionElement[]
    expect(options.map((option) => option.textContent)).toEqual([
      en['settings.callQualityAuto'],
      en['call.quality.audioOnly'],
      en['call.quality.low'],
      en['call.quality.medium'],
      en['call.quality.high'],
    ])
    expect(options.map((option) => option.value)).toEqual([
      'auto',
      'audio-only',
      'low',
      'medium',
      'high',
    ])
  })

  it('changing it persists instantly and reaches the engine (the setQualityPref wiring)', () => {
    renderNetworkModal()
    const changes: number[] = []
    const unsubscribe = manager.onCallChange(() => changes.push(changes.length + 1))
    const picker = screen.getByLabelText(en['settings.callQualityLabel'])

    fireEvent.change(picker, { target: { value: 'low' } })
    expect(useSettingsStore.getState().settings.callQuality).toBe('low')
    expect(rawSettings().callQuality).toBe('low')
    // The engine's settings subscription ran setQualityPref in the same
    // write — it notifies the call listeners (a live call re-applies).
    expect(changes.length).toBeGreaterThan(0)

    // Back to auto: the same single-field write, nothing else touched.
    fireEvent.change(picker, { target: { value: 'auto' } })
    expect(useSettingsStore.getState().settings.callQuality).toBe('auto')
    expect(rawSettings().callQuality).toBe('auto')
    expect(rawSettings().theme).toBe('system')
    unsubscribe()
  })

  it('is locale-live (es): the label, the helper and the option labels flip with the locale', () => {
    setLocale('es')
    renderNetworkModal()
    const picker = screen.getByLabelText(es['settings.callQualityLabel'])
    expect(screen.getByText(es['settings.callQualityHelp'])).toBeInTheDocument()
    const options = within(picker).getAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual([
      es['settings.callQualityAuto'],
      es['call.quality.audioOnly'],
      es['call.quality.low'],
      es['call.quality.medium'],
      es['call.quality.high'],
    ])
    fireEvent.change(picker, { target: { value: 'high' } })
    expect(useSettingsStore.getState().settings.callQuality).toBe('high')
  })
})

describe('Network tab — pre-call media devices (issue #400, task 4)', () => {
  /** A raw MediaDeviceInfo exactly as the enumeration seam produces them. */
  function fakeDevice(kind: string, deviceId: string, label: string): MediaDeviceInfo {
    return { deviceId, kind, label, groupId: 'g', toJSON: () => null } as unknown as MediaDeviceInfo
  }

  /**
   * The callUi testbed mold (issue #400 task 3): installs the engine's REAL
   * enumeration seam — the section's `listMediaDevices`/
   * `onMediaDevicesChanged` path runs for real against the engine module,
   * and the tests drive the seam directly. The device list stays mutable
   * mid-test (a device plugged in while the tab is mounted); the recorded
   * relay callbacks + the detach counter pin the devicechange lifecycle.
   */
  function installDeviceSeam(initial: MediaDeviceInfo[]) {
    let devices = initial
    const relayListeners: (() => void)[] = []
    let detachCalls = 0
    manager.setMediaDeviceEnumerationSeam({
      listDevices: async () => devices,
      onDeviceChange: (cb) => {
        relayListeners.push(cb)
        return () => {
          detachCalls += 1
        }
      },
    })
    return {
      fire: () => {
        for (const listener of [...relayListeners]) listener()
      },
      setDevices: (next: MediaDeviceInfo[]) => {
        devices = next
      },
      getDetachCalls: () => detachCalls,
    }
  }

  function sectionSelects(): { camera: HTMLSelectElement; mic: HTMLSelectElement } {
    return {
      camera: screen.getByLabelText(en['call.device.camera']) as HTMLSelectElement,
      mic: screen.getByLabelText(en['call.device.microphone']) as HTMLSelectElement,
    }
  }

  it('renders the section: both selects, Default first, the fake-enumerated devices, the hint line', async () => {
    installDeviceSeam([
      fakeDevice('videoinput', 'cam-1', 'External Camera'),
      fakeDevice('videoinput', 'cam-2', ''),
      fakeDevice('audioinput', 'mic-1', 'Built-in Microphone'),
      fakeDevice('audioinput', 'mic-2', ''),
      fakeDevice('audiooutput', 'spk-1', 'Speakers'),
    ])
    renderNetworkModal()
    expect(
      screen.getByRole('heading', { name: en['settings.mediaDevicesTitle'] }),
    ).toBeInTheDocument()
    const { camera, mic } = sectionSelects()
    await act(async () => {}) // the enumeration lands
    const cameraOptions = Array.from(camera.options).map((option) => ({
      value: option.value,
      text: option.textContent,
    }))
    // Default leads (value ''), the labeled device renders verbatim, and the
    // label-less ones render numbered by their list position — the SHARED
    // deviceOptions helpers (the in-call popover renders identically). The
    // audiooutput device is out of scope (no setSinkId in v1).
    expect(cameraOptions).toEqual([
      { value: '', text: en['call.device.default'] },
      { value: 'cam-1', text: 'External Camera' },
      { value: 'cam-2', text: 'Camera 2' },
    ])
    const micOptions = Array.from(mic.options).map((option) => option.textContent)
    expect(micOptions).toEqual([en['call.device.default'], 'Built-in Microphone', 'Microphone 2'])
    expect(micOptions.join(' ')).not.toContain('Speakers')
    // No preference seeded: both selects sit on Default (the null
    // preference), and the honest pre-call hint renders under the selects.
    expect(camera.value).toBe('')
    expect(mic.value).toBe('')
    expect(screen.getByText(en['settings.mediaDevicesHint'])).toBeInTheDocument()
  })

  it('picking a camera/mic writes the exact preference (store + persisted JSON); Default writes null', async () => {
    installDeviceSeam([
      fakeDevice('videoinput', 'cam-1', 'External Camera'),
      fakeDevice('audioinput', 'mic-1', 'Built-in Microphone'),
    ])
    renderNetworkModal()
    await act(async () => {})
    const { camera, mic } = sectionSelects()

    fireEvent.change(camera, { target: { value: 'cam-1' } })
    expect(useSettingsStore.getState().settings.preferredCameraId).toBe('cam-1')
    expect(rawSettings().preferredCameraId).toBe('cam-1')
    expect(useSettingsStore.getState().settings.preferredMicId).toBeNull()

    fireEvent.change(mic, { target: { value: 'mic-1' } })
    expect(useSettingsStore.getState().settings.preferredMicId).toBe('mic-1')
    expect(rawSettings().preferredMicId).toBe('mic-1')

    // Default is value '': the write is `null` — the browser default at the
    // next capture — and the persisted JSON carries the null verbatim.
    fireEvent.change(camera, { target: { value: '' } })
    expect(useSettingsStore.getState().settings.preferredCameraId).toBeNull()
    expect(rawSettings().preferredCameraId).toBeNull()
    // Only the touched field moved.
    expect(useSettingsStore.getState().settings.preferredMicId).toBe('mic-1')
    expect(rawSettings().preferredMicId).toBe('mic-1')
  })

  it('is WRITE-ONLY pre-call: the live-switch seam is never called, the engine stays idle', async () => {
    installDeviceSeam([
      fakeDevice('videoinput', 'cam-1', 'External Camera'),
      fakeDevice('audioinput', 'mic-1', 'Built-in Microphone'),
    ])
    // The honest assertion: the live-switch seam is spied on the REAL engine
    // module and must NEVER fire from this surface (no call is up here — the
    // preference applies at the NEXT capture; the in-call popover is the
    // live path). The engine-state guard rides along: still idle throughout.
    const switchSpy = vi.spyOn(manager, 'switchCallDevice')
    renderNetworkModal()
    await act(async () => {})
    const { camera, mic } = sectionSelects()
    fireEvent.change(camera, { target: { value: 'cam-1' } })
    fireEvent.change(mic, { target: { value: 'mic-1' } })
    fireEvent.change(camera, { target: { value: '' } })
    expect(switchSpy).not.toHaveBeenCalled()
    expect(manager.getCallSnapshot().livePeerId).toBeNull()
  })

  it('renders (unavailable) for a stored preference the enumeration no longer shows', async () => {
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-gone' })
    installDeviceSeam([fakeDevice('videoinput', 'cam-1', 'External Camera')])
    renderNetworkModal()
    await act(async () => {})
    const { camera } = sectionSelects()
    const options = Array.from(camera.options).map((option) => ({
      value: option.value,
      text: option.textContent,
    }))
    // The gone device stays in the select — the current preference remains
    // visible and revertible — honestly marked, never silently vanished.
    expect(options).toEqual([
      { value: '', text: en['call.device.default'] },
      { value: 'cam-1', text: 'External Camera' },
      {
        value: 'cam-gone',
        text: `${en['call.device.camera']} ${en['call.device.unavailable']}`,
      },
    ])
    expect(camera.value).toBe('cam-gone')
    // Revertible: picking Default clears the stale preference (pre-call
    // semantics — the write alone, no live anything).
    fireEvent.change(camera, { target: { value: '' } })
    expect(useSettingsStore.getState().settings.preferredCameraId).toBeNull()
  })

  it('refreshes on devicechange while mounted; unmount unsubscribes', async () => {
    const seam = installDeviceSeam([fakeDevice('videoinput', 'cam-1', 'External Camera')])
    const { unmount } = render(<SettingsModal open onClose={() => {}} initialTab="network" />)
    await act(async () => {})
    expect(sectionSelects().camera.options).toHaveLength(2)

    // A camera is plugged in while the tab is mounted: the list refreshes
    // through the one devicechange subscription (no background polling).
    seam.setDevices([
      fakeDevice('videoinput', 'cam-1', 'External Camera'),
      fakeDevice('videoinput', 'cam-2', 'New Camera'),
    ])
    act(() => {
      seam.fire()
    })
    await act(async () => {})
    const camera = sectionSelects().camera
    expect(camera.options).toHaveLength(3)
    expect(
      Array.from(camera.options).some((option) => option.textContent === 'New Camera'),
    ).toBe(true)

    // Unmount releases the ONE subscription — the engine's relay detach
    // hits the seam's unsubscribe exactly once.
    expect(seam.getDetachCalls()).toBe(0)
    unmount()
    expect(seam.getDetachCalls()).toBe(1)
  })

  it('is locale-live (es): the heading, the labels and the hint flip with the locale', async () => {
    setLocale('es')
    installDeviceSeam([fakeDevice('videoinput', 'cam-1', 'External Camera')])
    renderNetworkModal()
    expect(
      screen.getByRole('heading', { name: es['settings.mediaDevicesTitle'] }),
    ).toBeInTheDocument()
    const camera = screen.getByLabelText(es['call.device.camera']) as HTMLSelectElement
    await act(async () => {})
    expect(Array.from(camera.options).map((option) => option.textContent)).toEqual([
      es['call.device.default'],
      'External Camera',
    ])
    expect(screen.getByText(es['settings.mediaDevicesHint'])).toBeInTheDocument()
    fireEvent.change(camera, { target: { value: 'cam-1' } })
    expect(useSettingsStore.getState().settings.preferredCameraId).toBe('cam-1')
  })
})

describe('media devices i18n (issue #400, task 4)', () => {
  it('pins the settings.mediaDevices* keys verbatim in en, es and pt (compile parity + runtime truth)', () => {
    const keys = ['settings.mediaDevicesTitle', 'settings.mediaDevicesHint'] as const
    for (const key of keys) {
      for (const dictionary of [en, es, pt]) {
        expect(typeof dictionary[key]).toBe('string')
        expect((dictionary[key] as string).length).toBeGreaterThan(0)
      }
    }
    // The exact copy, pinned in all three dictionaries. The select labels
    // and option labels REUSE the `call.device.*` keys — pinned by the
    // devices-i18n suite of task 3, so they are not re-pinned here.
    expect(en['settings.mediaDevicesTitle']).toBe('Media devices')
    expect(en['settings.mediaDevicesHint']).toBe(
      'Applies to your next call. You can also switch devices during a call from the call controls.',
    )
    expect(es['settings.mediaDevicesTitle']).toBe('Dispositivos multimedia')
    expect(es['settings.mediaDevicesHint']).toBe(
      'Se aplicará en tu próxima llamada. También puedes cambiar de dispositivo durante una llamada desde los controles de la llamada.',
    )
    expect(pt['settings.mediaDevicesTitle']).toBe('Dispositivos de mídia')
    expect(pt['settings.mediaDevicesHint']).toBe(
      'Vale para a sua próxima chamada. Você também pode trocar de dispositivo durante uma chamada pelos controles da chamada.',
    )
  })
})

describe('Network tab — reconnect confirmation + pending notice (audit F3)', () => {
  /** Joins a room and drives a fake peer in, i.e. store status 'connected'. */
  async function joinConnectedRoom(): Promise<string> {
    const connection = await manager.joinRoom('lobby')
    fake.rooms[0].peerJoin('peer-1')
    expect(useAppStore.getState().rooms[connection.roomId]?.status).toBe('connected')
    return connection.roomId
  }

  it('renders Reconnect all with the shared secondary variant (C4/F3 styling pin)', () => {
    renderNetworkModal()
    const button = screen.getByRole('button', { name: 'Reconnect all' })
    expect(button).toHaveClass('bg-surface', 'border-border-strong')
    expect(button).not.toHaveClass('bg-accent')
  })

  it('acts immediately while nothing is connected — no dialog for a hunting room', async () => {
    const connection = await manager.joinRoom('lobby')
    const firstRoom = fake.rooms[0]
    expect(useAppStore.getState().rooms[connection.roomId]?.status).toBe('searching')

    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect all' }))

    expect(screen.queryByRole('dialog', { name: 'Reconnect all' })).not.toBeInTheDocument()
    await waitFor(() => expect(fake.joinRoomFn).toHaveBeenCalledTimes(2))
    expect(firstRoom.leave).toHaveBeenCalledTimes(1)
  })

  it('asks for confirmation while a room is connected and re-joins on confirm', async () => {
    await joinConnectedRoom()
    const firstRoom = fake.rooms[0]

    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect all' }))

    // The exact F3 copy, inside a dialog; nothing has dropped before the
    // explicit confirm.
    expect(screen.getByRole('dialog', { name: 'Reconnect all' })).toBeInTheDocument()
    expect(
      screen.getByText(
        'This drops every active connection and reconnects from the new settings. Continue?',
      ),
    ).toBeInTheDocument()
    expect(firstRoom.leave).not.toHaveBeenCalled()
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))
    await waitFor(() => expect(fake.joinRoomFn).toHaveBeenCalledTimes(2))
    expect(firstRoom.leave).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Reconnect all' })).not.toBeInTheDocument()
  })

  it('leaves every connection untouched while the dialog is cancelled', async () => {
    await joinConnectedRoom()
    const firstRoom = fake.rooms[0]

    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByRole('dialog', { name: 'Reconnect all' })).not.toBeInTheDocument()
    expect(firstRoom.leave).not.toHaveBeenCalled()
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
  })

  it('shows the pending-changes notice while connected with uncommitted draft edits', async () => {
    await joinConnectedRoom()

    renderNetworkModal()
    expect(screen.queryByText(en['settings.pendingChangesNotice'])).not.toBeInTheDocument()

    // An in-flight invalid edit: the draft differs from the saved store.
    fireEvent.click(screen.getByRole('button', { name: 'Add relay' }))
    fireEvent.change(screen.getByLabelText('Relay 1'), { target: { value: 'http://no' } })

    // The muted-callout shape: the warning token lives in the left-border
    // accent only; the text stays the muted hint tone (not an alarm).
    const notice = screen.getByText(en['settings.pendingChangesNotice'])
    expect(notice).toHaveClass('text-muted', 'border-l-2', 'border-warning')
  })

  it('retires the notice once the draft commits (valid edits save instantly)', async () => {
    await joinConnectedRoom()

    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Add relay' }))
    const input = screen.getByLabelText('Relay 1')
    fireEvent.change(input, { target: { value: 'http://no' } })
    expect(screen.getByText(en['settings.pendingChangesNotice'])).toBeInTheDocument()

    // Fixing the URL is a valid edit: it commits to the store, the draft
    // matches the saved settings again and the notice disappears.
    fireEvent.change(input, { target: { value: 'wss://relay.example:443' } })
    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://relay.example:443'])
    expect(screen.queryByText(en['settings.pendingChangesNotice'])).not.toBeInTheDocument()
  })

  it('shows no notice for edited drafts while nothing is connected', () => {
    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Add relay' }))
    fireEvent.change(screen.getByLabelText('Relay 1'), { target: { value: 'http://no' } })

    expect(screen.queryByText(en['settings.pendingChangesNotice'])).not.toBeInTheDocument()
  })
})

describe('ICE editor traps (audit F4)', () => {
  const TURN_TOGGLE_LABEL = 'Remember TURN credentials in this browser'

  it('switching the type select swaps only the scheme and keeps the typed URL', () => {
    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Add ICE server' }))
    const url = screen.getByLabelText('ICE server URL 1')
    fireEvent.change(url, { target: { value: 'stun:my.server.example:3478' } })

    // STUN → TURN: the typed host:port survives verbatim under the new
    // scheme, in the draft AND in the committed store.
    fireEvent.change(screen.getByLabelText('ICE server type 1'), { target: { value: 'turn' } })
    expect(url).toHaveValue('turn:my.server.example:3478')
    expect(useSettingsStore.getState().settings.iceServers).toEqual([
      { urls: 'turn:my.server.example:3478', username: '', credential: '' },
    ])

    // And back: the body survives the round trip too.
    fireEvent.change(screen.getByLabelText('ICE server type 1'), { target: { value: 'stun' } })
    expect(url).toHaveValue('stun:my.server.example:3478')
    expect(useSettingsStore.getState().settings.iceServers).toEqual([
      { urls: 'stun:my.server.example:3478' },
    ])
  })

  it('switching the type on a URL-less row leaves it empty', () => {
    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Add ICE server' }))
    const url = screen.getByLabelText('ICE server URL 1')
    fireEvent.change(url, { target: { value: '' } })

    fireEvent.change(screen.getByLabelText('ICE server type 1'), { target: { value: 'turn' } })
    expect(url).toHaveValue('')
    // The blank row is not committed to the store either way.
    expect(useSettingsStore.getState().settings.iceServers).toEqual([])
  })

  it('a stored turns: URL keeps its variant on a TURN switch and lands on stun: otherwise', () => {
    // `turns:` is one of lib/validateSettings.ts' accepted ICE schemes (an
    // imported record can carry it into the draft), so the swap must mirror
    // that set: TURN → TURN keeps `turns:`, while → STUN lands on `stun:`
    // because `stuns:` is NOT accepted and would break the row.
    useSettingsStore.getState().setSettings({
      iceServers: [{ urls: 'turns:turn.ejemplo:5349', username: 'ana' }],
    })
    renderNetworkModal()
    const url = screen.getByLabelText('ICE server URL 1')
    expect(url).toHaveValue('turns:turn.ejemplo:5349')

    fireEvent.change(screen.getByLabelText('ICE server type 1'), { target: { value: 'turn' } })
    expect(url).toHaveValue('turns:turn.ejemplo:5349')

    fireEvent.change(screen.getByLabelText('ICE server type 1'), { target: { value: 'stun' } })
    expect(url).toHaveValue('stun:turn.ejemplo:5349')
  })

  it('shows the credentials toggle only while a TURN row exists', () => {
    renderNetworkModal()
    // No ICE rows at all: hidden.
    expect(screen.queryByRole('checkbox', { name: TURN_TOGGLE_LABEL })).not.toBeInTheDocument()

    // A STUN-only editor keeps it hidden.
    fireEvent.click(screen.getByRole('button', { name: 'Add ICE server' }))
    fireEvent.change(screen.getByLabelText('ICE server URL 1'), {
      target: { value: 'stun:stun.ejemplo:19302' },
    })
    expect(screen.queryByRole('checkbox', { name: TURN_TOGGLE_LABEL })).not.toBeInTheDocument()

    // The row switching to TURN reveals it (the swapped `turn:` scheme
    // counts), together with the row's credential fields.
    fireEvent.change(screen.getByLabelText('ICE server type 1'), { target: { value: 'turn' } })
    expect(screen.getByRole('checkbox', { name: TURN_TOGGLE_LABEL })).toBeInTheDocument()
    expect(screen.getByLabelText('TURN username 1')).toBeInTheDocument()
  })

  it('the hidden toggle never mutates the stored setting', () => {
    // The flag defaults to true; with no TURN rows the toggle is absent, so
    // nothing in the ICE editor may write it — including a STUN commit.
    renderNetworkModal()
    expect(screen.queryByRole('checkbox', { name: TURN_TOGGLE_LABEL })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Add ICE server' }))
    fireEvent.change(screen.getByLabelText('ICE server URL 1'), {
      target: { value: 'stun:stun.ejemplo:19302' },
    })
    expect(useSettingsStore.getState().settings.iceServers).toEqual([
      { urls: 'stun:stun.ejemplo:19302' },
    ])
    expect(useSettingsStore.getState().settings.rememberTurnCredentials).toBe(true)
    expect(rawSettings().rememberTurnCredentials).toBe(true)
  })
})

describe('Privacy tab (RF-07/RF-08)', () => {
  it('shows the permission states and enables the toggle only when granted', async () => {
    stubNotification('default')
    const { unmount } = render(<SettingsModal open onClose={() => {}} />)
    openTab('Privacy')

    const toggle = screen.getByRole('checkbox', { name: 'Desktop notifications' })
    expect(toggle).toBeDisabled()
    expect(screen.getByText('Permission not requested.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Allow notifications' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Allow notifications' }))
    await waitFor(() => expect(screen.getByText('Permission granted.')).toBeInTheDocument())
    expect(toggle).toBeEnabled()
    unmount()

    // Denied (audit F6): not a dead end — the hint is the honest line PLUS
    // the actionable cross-browser guidance (WHERE to look: the address-bar
    // padlock / site-settings icon; no external link, since no canonical
    // stable settings URL exists). Toggle and request button stay disabled.
    stubNotification('denied')
    render(<SettingsModal open onClose={() => {}} />)
    openTab('Privacy')
    expect(
      screen.getByText(
        'Permission denied. Open the padlock or site-settings icon in the address bar and allow notifications there.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Desktop notifications' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Allow notifications' })).toBeDisabled()
  })

  it('toggles desktop notifications only behind a granted permission', () => {
    stubNotification('granted')
    renderModal()
    openTab('Privacy')

    const toggle = screen.getByRole('checkbox', { name: 'Desktop notifications' })
    expect(toggle).toBeEnabled()
    fireEvent.click(toggle)
    expect(useSettingsStore.getState().settings.notifications).toBe(true)
    expect(rawSettings().notifications).toBe(true)
  })

  it('persists rememberRooms', () => {
    renderModal()
    openTab('Privacy')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Remember recent rooms' }))
    expect(useSettingsStore.getState().settings.rememberRooms).toBe(false)
    expect(rawSettings().rememberRooms).toBe(false)
  })

  it('renders the history-gossip consent off by default with its collapsed disclosure (issue #102, F1)', () => {
    renderModal()
    openTab('Privacy')

    // The exact issue string, with the long explanatory hint COLLAPSED
    // behind the native "Read more" disclosure (audit F1): the full text
    // stays in the DOM and the summary reveals it — nothing is deleted.
    expect(screen.getByText(SHARE_HISTORY_LABEL)).toBeInTheDocument()
    const disclosure = screen.getByText(SHARE_HISTORY_HINT).closest('details')
    expect(disclosure).not.toHaveAttribute('open')
    fireEvent.click(within(disclosure as HTMLElement).getByText(/Read more:/))
    expect(disclosure).toHaveAttribute('open')

    // Default silence, and flipping the toggle writes the store and the
    // persisted `gritos:settings` record instantly.
    const toggle = screen.getByRole('checkbox', { name: SHARE_HISTORY_LABEL })
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    expect(useSettingsStore.getState().settings.shareHistory).toBe(true)
    expect(rawSettings().shareHistory).toBe(true)

    fireEvent.click(toggle)
    expect(useSettingsStore.getState().settings.shareHistory).toBe(false)
    expect(rawSettings().shareHistory).toBe(false)
  })

  it('discloses that TURN credentials are stored unencrypted (issue #30)', () => {
    renderModal()
    openTab('Privacy')
    // The at-rest note collapses behind Read more (audit F1); the summary
    // reveals the full disclosure, including the Network-tab pointer.
    const disclosure = screen.getByText(/stored unencrypted in this browser/).closest('details')
    expect(disclosure).not.toHaveAttribute('open')
    // Issue #411 — the summary names its topic, so the collapsed row is
    // identifiable before opening; the click target matches that line.
    expect(within(disclosure as HTMLElement).getByText(/Read more:/)).toHaveTextContent(
      'TURN credentials on this device',
    )
    fireEvent.click(within(disclosure as HTMLElement).getByText(/Read more:/))
    expect(screen.getByText(/stored unencrypted in this browser/)).toBeVisible()
    expect(screen.getByText(/Remember TURN credentials in this browser/)).toBeInTheDocument()
  })

  it('discloses the P2P IP exposure to room peers (issue #35)', () => {
    renderModal()
    openTab('Privacy')
    // The note collapses behind Read more (audit F1); the summary reveals it.
    const disclosure = screen.getByText(P2P_IP_EXPOSURE_NOTE).closest('details')
    expect(disclosure).not.toHaveAttribute('open')
    fireEvent.click(within(disclosure as HTMLElement).getByText(/Read more:/))
    expect(screen.getByText(P2P_IP_EXPOSURE_NOTE)).toBeVisible()
  })

  it('Regenerate identity confirms with the exact warning and swaps the keypair', async () => {
    stubNotification('granted')
    // A real session with a persisted identity (like after onboarding).
    const { createSessionIdentity, exportIdentityJwks, persistIdentity } =
      await import('../src/lib/crypto/identity')
    const session = await createSessionIdentity('zorro-bravo')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })
    await manager.joinRoom('lobby')
    fake.rooms[0].peerJoin('peer-1')
    // The peer announces its raw key so the manager learns a target for the
    // post-regeneration `keys` re-announce.
    fake.rooms[0].receive('keys', new Uint8Array(65).fill(5), 'peer-1')
    const presenceBefore = fake.rooms[0].action('presence').sends.length
    const keysBefore = fake.rooms[0].action('keys').sends.length
    const fingerprintBefore = useAppStore.getState().identity?.fingerprint

    renderModal()
    openTab('Privacy')
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate identity' }))

    // The exact RF-07 warning, inside a dialog.
    expect(
      screen.getByText(
        'A new key pair will be generated: your fingerprint will change and the DM channels with your peers will stop matching. Continue?',
      ),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))
    await waitFor(() =>
      expect(useAppStore.getState().identity?.fingerprint).not.toBe(fingerprintBefore),
    )

    // Persisted under gritos:identity and re-announced to the connected peer.
    const persisted = JSON.parse(localStorage.getItem('gritos:identity') as string) as {
      fingerprint: string
      nickname: string
    }
    expect(persisted.fingerprint).toBe(useAppStore.getState().identity?.fingerprint)
    expect(persisted.nickname).toBe('zorro-bravo')
    expect(fake.rooms[0].action('presence').sends.length).toBeGreaterThan(presenceBefore)
    // The `keys` re-announce happens after an awaited ephemeral-keygen inside
    // regenerateSessionIdentity, so it can land after the fingerprint swap
    // this test already waited for — wait for it explicitly.
    await waitFor(() => expect(fake.rooms[0].action('keys').sends.length).toBe(keysBefore + 1))
    // The dialog is gone afterwards.
    expect(screen.queryByRole('dialog', { name: 'Regenerate identity' })).not.toBeInTheDocument()
  })

  it('the panic button asks twice and wipes everything on the final confirm', async () => {
    stubNotification('granted')
    const reload = vi.fn()
    useSettingsStore.getState().setSettings({ theme: 'dark' })
    localStorage.setItem('gritos:identity', '{"nickname":"zorro-bravo"}')
    localStorage.setItem('other-app:data', 'keep-me')

    // The shell mounts BEFORE the location stub: its boot-time hash readers
    // run against the real jsdom location; the stub only serves the wipe's
    // reload below.
    renderShellOnPrivacy()
    vi.stubGlobal('location', { reload })

    fireEvent.click(screen.getByRole('button', { name: 'Wipe everything and leave' }))

    // Issue #394 (task 1) — the door: the button only arms the shared
    // session seam; the dialog renders at the ChatLayout root.
    expect(useUiStore.getState().panicStage).toBe('confirm')
    // First confirmation, exact RF-08 text, red confirm.
    expect(
      screen.getByText('Nickname, keys, settings and every local trace will be wiped. Continue?'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    // Second confirmation before anything is destroyed — a single confirm
    // never wipes.
    expect(useUiStore.getState().panicStage).toBe('final')
    expect(
      screen.getByText(
        'This action is definitive: every connection will be closed and the app will reload to start from scratch.',
      ),
    ).toBeInTheDocument()
    expect(localStorage.getItem('gritos:identity')).not.toBeNull()

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    // The final confirm cleared the stage for the synchronous window before
    // the async wipe reloads (the explicit `resetPanicConfirm`).
    expect(useUiStore.getState().panicStage).toBeNull()
    expect(Object.keys(localStorage).filter((key) => key.startsWith('gritos:'))).toEqual([])
    expect(localStorage.getItem('other-app:data')).toBe('keep-me')
    expect(useSettingsStore.getState().settings.theme).toBe('system')
    expect(useAppStore.getState().identity).toBeNull()
    // Issue #154 — panicWipe is async (the IndexedDB clears are awaited):
    // drain the tail so the reload lands before the environment is unstubbed.
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
  })

  it('the panic button does nothing while the dialog is cancelled', () => {
    stubNotification('default')
    localStorage.setItem('gritos:identity', '{"nickname":"zorro-bravo"}')
    renderShellOnPrivacy()

    fireEvent.click(screen.getByRole('button', { name: 'Wipe everything and leave' }))
    expect(useUiStore.getState().panicStage).toBe('confirm')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(useUiStore.getState().panicStage).toBeNull()
    expect(
      screen.queryByText(
        'Nickname, keys, settings and every local trace will be wiped. Continue?',
      ),
    ).not.toBeInTheDocument()
    expect(localStorage.getItem('gritos:identity')).not.toBeNull()
  })

  it('cancelling at the FINAL dialog clears the chain without wiping (issue #394, task 1)', () => {
    stubNotification('default')
    localStorage.setItem('gritos:identity', '{"nickname":"zorro-bravo"}')
    renderShellOnPrivacy()

    fireEvent.click(screen.getByRole('button', { name: 'Wipe everything and leave' }))
    // Advance past the first dialog: the stage is the destructive one.
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))
    expect(useUiStore.getState().panicStage).toBe('final')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(useUiStore.getState().panicStage).toBeNull()
    expect(screen.queryByText(/This action is definitive/)).not.toBeInTheDocument()
    expect(localStorage.getItem('gritos:identity')).not.toBeNull()
  })

  it('the transport-identity reset confirms, clears the identity record and reloads (issue #154)', async () => {
    stubNotification('granted')
    const fakeDb = installFakeIndexedDB()
    // A `trystero_identity_v1` record the way a persisted-mode build (the
    // old `identity: 'local'` pin) would have left it, keyed by the appId.
    const identities = new Map<string, unknown>()
    identities.set('gritos-app-v1', { userId: 'stable-user-id', privateKey: 'secret' })
    fakeDb.databases.set('trystero_identity_v1', new Map([['identities', identities]]))
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    renderModal()
    openTab('Privacy')
    fireEvent.click(screen.getByRole('button', { name: 'Reset transport identity' }))

    // The exact confirm copy: a new transport identity, reload, nothing else.
    // (Audit I4 — "signaling channel" replaces the "signal swarm" jargon.)
    expect(
      screen.getByText(
        'The transport signing key stored in this browser will be deleted and the app will reload: rooms and the signaling channel will see you as a new peer. Continue?',
      ),
    ).toBeInTheDocument()
    // Nothing was cleared before the confirmation.
    expect(identities.has('gritos-app-v1')).toBe(true)
    expect(reload).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    // The record is gone and the page reloads (the reliable re-derivation:
    // the endpoint identity lives in the strategy module's memory).
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(identities.has('gritos-app-v1')).toBe(false)
  })

  it('the transport-identity reset does nothing while the dialog is cancelled (issue #154)', () => {
    stubNotification('default')
    const fakeDb = installFakeIndexedDB()
    const identities = new Map<string, unknown>()
    identities.set('gritos-app-v1', { userId: 'stable-user-id', privateKey: 'secret' })
    fakeDb.databases.set('trystero_identity_v1', new Map([['identities', identities]]))
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    renderModal()
    openTab('Privacy')
    fireEvent.click(screen.getByRole('button', { name: 'Reset transport identity' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(identities.has('gritos-app-v1')).toBe(true)
    expect(reload).not.toHaveBeenCalled()
  })

  it('warns while the identity key is stored unencrypted and clears once it is re-wrapped (issue #155)', async () => {
    // A REAL keypair, degraded: a transient vault failure wrote the private
    // JWK as a v0 passthrough envelope (the plaintext JWK inside `plain`).
    const session = await createSessionIdentity('luna-cauta')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    localStorage.setItem(
      'gritos:identity',
      JSON.stringify({
        nickname: 'luna-cauta',
        fingerprint: session.identity.fingerprint,
        createdAt: session.identity.createdAt,
        pubJwk,
        priv: JSON.stringify({ v: 0, plain: JSON.stringify(privJwk) }),
      }),
    )

    renderModal()
    openTab('Privacy')
    expect(screen.getByText(en['settings.identityPlaintextNotice'])).toBeInTheDocument()
    cleanup()

    // The recovery: with a usable vault, the session restore re-wraps the
    // record to a v1 envelope (reported as migrated)...
    installFakeIndexedDB()
    resetKeyVaultForTests()
    const restored = await restoreSessionIdentity(
      loadIdentity() as NonNullable<ReturnType<typeof loadIdentity>>,
    )
    expect(restored.migrated).toBe(true)

    // ...and the notice is gone: it keys on the stored envelope shape, so
    // it survives reloads while the plaintext record is in effect and
    // disappears exactly when the record is wrapped again.
    renderModal()
    openTab('Privacy')
    expect(screen.queryByText(en['settings.identityPlaintextNotice'])).not.toBeInTheDocument()
  })
})

describe('Privacy tab structure (audit F1)', () => {
  // Same identity seed as the E5 suite: with an identity, the tab renders
  // its full section map — "Your identity" first, the Danger zone last.
  const OWN_FP = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'

  function seedIdentity(): void {
    useAppStore.getState().setIdentity({
      nickname: 'zorro-bravo',
      fingerprint: OWN_FP,
      createdAt: 1_700_000_000_000,
    })
  }

  it('groups the tab into titled sections: Your identity first, Danger zone last', () => {
    seedIdentity()
    renderModal()
    openTab('Privacy')

    // The E5 heading vocabulary (`h3 text-sm font-semibold`) for every
    // section, in F1's fixed order.
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Your identity',
      'Notifications',
      'Muted peers',
      'Network exposure',
      'Data on this device',
      'Danger zone',
    ])
  })

  it('collapses the long disclosures behind Read more details and keeps short hints visible', () => {
    renderModal()
    openTab('Privacy')

    // Seven long disclosures collapse by default (the mute-list hint only
    // exists once a peer is muted — see the #95 suite; issue #405 task 1
    // added the DM-gate disclosure): every summary starts closed.
    const summaries = screen.getAllByText(/Read more:/)
    expect(summaries).toHaveLength(7)
    for (const summary of summaries) {
      expect(summary.closest('details')).not.toHaveAttribute('open')
    }

    // Issue #411 — every collapsed summary NAMES its topic ("Read more:
    // <topic>"), and no two rows share one: the user can tell the rows
    // apart before opening any of them.
    const topics = summaries.map((summary) => summary.textContent?.replace(/^Read more: /, ''))
    expect(topics.every((topic) => topic !== undefined && topic.length > 0)).toBe(true)
    expect(new Set(topics).size).toBe(7)

    // The native summary click toggles the disclosure open and closed.
    const first = summaries[0] as HTMLElement
    fireEvent.click(first)
    expect(first.closest('details')).toHaveAttribute('open')
    fireEvent.click(first)
    expect(first.closest('details')).not.toHaveAttribute('open')

    // Short one-liners stay visible OUTSIDE any details: the permission
    // line on the toggle, the regenerate hint and the panic note.
    expect(screen.getByText(en['settings.permissionUnsupported']).closest('details')).toBeNull()
    expect(screen.getByText(en['settings.regenerateHint']).closest('details')).toBeNull()
    expect(screen.getByText(en['panic.lastResortNote']).closest('details')).toBeNull()
  })

  it('puts the destructive actions in a danger-styled box with no everyday settings in it', () => {
    seedIdentity()
    renderModal()
    openTab('Privacy')

    // The Danger zone heading is danger-tinted and the section is the C8
    // danger box (the only bordered, padded section in the tab).
    const dangerHeading = screen.getByRole('heading', { name: 'Danger zone' })
    expect(dangerHeading).toHaveClass('text-danger')
    const danger = dangerHeading.closest('section')
    expect(danger).toHaveClass('border-danger/40', 'rounded-lg', 'p-3')

    // All three destructive actions live inside the box…
    expect(
      within(danger as HTMLElement).getByRole('button', { name: 'Regenerate identity' }),
    ).toBeInTheDocument()
    expect(
      within(danger as HTMLElement).getByRole('button', { name: 'Reset transport identity' }),
    ).toBeInTheDocument()
    expect(
      within(danger as HTMLElement).getByRole('button', { name: 'Wipe everything and leave' }),
    ).toBeInTheDocument()
    // …and no everyday setting (or the E5 identity block) leaks into it.
    expect(within(danger as HTMLElement).queryByRole('checkbox')).toBeNull()
    expect(
      within(danger as HTMLElement).queryByRole('button', { name: 'Copy fingerprint' }),
    ).toBeNull()
  })
})

describe('Privacy tab — DM acceptance gate (issue #405, task 1)', () => {
  /** The gate toggle, addressed by its visible label (the Toggle row's name). */
  function dmPolicyToggle(): HTMLInputElement {
    return screen.getByRole('checkbox', { name: en['settings.dmPolicyLabel'] }) as HTMLInputElement
  }

  it('renders in the Network exposure section, open by default, with the current option as its hint', () => {
    renderModal()
    openTab('Privacy')

    // The toggle is OFF at the 'everyone' default and the hint under the
    // label names the CURRENT option of the two (the `dmPolicyOption*`
    // words) — the honest "Direct messages: everyone / only verified &
    // accepted contacts" reading.
    const toggle = dmPolicyToggle()
    expect(toggle).not.toBeChecked()
    expect(screen.getByText(en['settings.dmPolicyLabel'])).toBeInTheDocument()
    expect(screen.getByText(en['settings.dmPolicyOptionEveryone'])).toBeInTheDocument()
    expect(screen.queryByText(en['settings.dmPolicyOptionContacts'])).not.toBeInTheDocument()

    // The long honest semantics collapse behind Read more (audit F1): the
    // full disclosure stays in the DOM, closed until the summary opens it.
    const disclosure = screen.getByText(en['settings.dmPolicyHint']).closest('details')
    expect(disclosure).not.toHaveAttribute('open')
    fireEvent.click(within(disclosure as HTMLElement).getByText(/Read more:/))
    expect(disclosure).toHaveAttribute('open')

    // Placement: the gate sits inside the "Network exposure" section — the
    // consent area beside the global-DM toggle, never in the Danger zone.
    const section = screen
      .getByRole('heading', { name: 'Network exposure' })
      .closest('section') as HTMLElement
    expect(within(section).getByRole('checkbox', { name: en['settings.dmPolicyLabel'] })).toBe(
      toggle,
    )
    const danger = screen
      .getByRole('heading', { name: 'Danger zone' })
      .closest('section') as HTMLElement
    expect(within(danger).queryByRole('checkbox', { name: en['settings.dmPolicyLabel'] })).toBeNull()
  })

  it('switching writes contacts/everyone to the store and the gritos:settings record instantly', () => {
    renderModal()
    openTab('Privacy')

    const toggle = dmPolicyToggle()
    fireEvent.click(toggle)
    expect(toggle).toBeChecked()
    expect(useSettingsStore.getState().settings.dmPolicy).toBe('contacts')
    expect(rawSettings().dmPolicy).toBe('contacts')
    // The current-option hint flipped with the state.
    expect(screen.getByText(en['settings.dmPolicyOptionContacts'])).toBeInTheDocument()
    expect(screen.queryByText(en['settings.dmPolicyOptionEveryone'])).not.toBeInTheDocument()

    // Back to open: the same single-field write, nothing else touched.
    fireEvent.click(toggle)
    expect(useSettingsStore.getState().settings.dmPolicy).toBe('everyone')
    expect(rawSettings().dmPolicy).toBe('everyone')
    expect(rawSettings().theme).toBe('system')
  })

  it('is locale-live (es): the label, the option word and the disclosure flip with the locale', () => {
    setLocale('es')
    // Tab labels are translated too, so the tab is entered by its deep link
    // (the renderNetworkModal mold), not by an English label.
    render(<SettingsModal open onClose={() => {}} initialTab="privacy" />)

    const esToggle = screen.getByRole('checkbox', { name: es['settings.dmPolicyLabel'] })
    expect(esToggle).not.toBeChecked()
    expect(screen.getByText(es['settings.dmPolicyOptionEveryone'])).toBeInTheDocument()
    fireEvent.click(esToggle)
    expect(useSettingsStore.getState().settings.dmPolicy).toBe('contacts')
    expect(screen.getByText(es['settings.dmPolicyOptionContacts'])).toBeInTheDocument()
    expect(screen.getByText(es['settings.dmPolicyHint'])).toBeInTheDocument()
  })
})

describe('Privacy tab — Your identity (audit E5)', () => {
  // 128-bit fingerprint in the spaced 8×4 display form, as the session
  // identity stores it (computeFingerprint's §9.1 format).
  const OWN_FP = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'

  beforeEach(() => {
    useToastStore.getState().dismiss()
  })

  afterEach(() => {
    useToastStore.getState().dismiss()
    Reflect.deleteProperty(window.navigator, 'clipboard')
  })

  function seedIdentity(): void {
    useAppStore.getState().setIdentity({
      nickname: 'zorro-bravo',
      fingerprint: OWN_FP,
      createdAt: 1_700_000_000_000,
    })
  }

  function stubClipboard(writeText: ReturnType<typeof vi.fn>): void {
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
  }

  it('renders the section with the spaced fingerprint while Global DM is OFF (no opt-in gate)', () => {
    // The whole point of E5: the own fingerprint is reachable without the
    // Global-DM opt-in, so the section renders with the setting at its
    // default OFF (set explicitly to pin the contract).
    useSettingsStore.getState().setSettings({ globalDm: false })
    seedIdentity()
    renderModal()
    openTab('Privacy')

    expect(screen.getByRole('heading', { name: 'Your identity' })).toBeInTheDocument()
    expect(screen.getByText('Share it so others can verify your messages.')).toBeInTheDocument()
    expect(screen.getByText(OWN_FP)).toHaveClass('font-mono')
    expect(screen.getByRole('button', { name: 'Copy fingerprint' })).toBeEnabled()
    // The Global-DM toggle stays OFF and the section is still there.
    expect(screen.getByRole('checkbox', { name: 'Global DM channel' })).not.toBeChecked()
  })

  it('renders nothing without an identity (identity-less renders stay unchanged)', () => {
    renderModal()
    openTab('Privacy')
    expect(screen.queryByRole('heading', { name: 'Your identity' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy fingerprint' })).not.toBeInTheDocument()
  })

  it('Copy writes the spaced own fingerprint to the clipboard and confirms on the success toast', async () => {
    seedIdentity()
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    render(
      <>
        <SettingsModal open onClose={() => {}} />
        <FeedbackToast />
      </>,
    )
    openTab('Privacy')

    fireEvent.click(screen.getByRole('button', { name: 'Copy fingerprint' }))

    // The H2 contract, same as DmHeader/PeerList/E4 footer: the exact
    // displayed spaced 8×4 form goes to the clipboard and the pinned
    // `dm.fingerprintCopied` wording confirms on a success toast.
    const toast = await screen.findByText('Fingerprint copied.')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(OWN_FP)
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'success')
  })

  it('a denied clipboard shows the honest warning toast (no crash, no success)', async () => {
    seedIdentity()
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    stubClipboard(writeText)
    render(
      <>
        <SettingsModal open onClose={() => {}} />
        <FeedbackToast />
      </>,
    )
    openTab('Privacy')

    fireEvent.click(screen.getByRole('button', { name: 'Copy fingerprint' }))

    const toast = await screen.findByText('Copy failed — the browser blocked clipboard access.')
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'warning')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Fingerprint copied.')).not.toBeInTheDocument()
  })
})

describe('Privacy mute list (issue #95)', () => {
  const PEER_FP = 'A31F 09BC 77D2 4E5A 0F1E 2D3C 4B5A 6978'
  const CANONICAL_FP = 'A31F09BC77D24E5A0F1E2D3C4B5A6978'
  const OTHER_FP = 'B31F09BC77D24E5A0F1E2D3C4B5A6978'

  it('shows the empty state until a peer is muted', () => {
    renderModal()
    openTab('Privacy')
    expect(screen.getByText('You have not muted any peer.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Unmute/ })).not.toBeInTheDocument()
  })

  it('lists muted peers with nickname and truncated fingerprint, and unmutes per row', () => {
    expect(useSettingsStore.getState().muteFingerprint(PEER_FP, 'luna-cauta')).toBe(true)
    // A second entry written straight into the persisted list bypasses the
    // memory-only nickname map (like a record rehydrated after a reload):
    // its row degrades to the truncated fingerprint.
    useSettingsStore.getState().setSettings({ mutedFingerprints: [CANONICAL_FP, OTHER_FP] })
    renderModal()
    openTab('Privacy')

    expect(screen.getByRole('heading', { name: 'Muted peers' })).toBeInTheDocument()
    expect(screen.getByText('luna-cauta')).toBeInTheDocument()
    expect(screen.getByText('A31F 09BC…')).toBeInTheDocument()
    expect(screen.getByText('B31F 09BC…')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Unmute @luna-cauta' }))
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([OTHER_FP])
    expect(screen.queryByText('A31F 09BC…')).not.toBeInTheDocument()

    // The nickname-less row's button is identified by its fingerprint.
    fireEvent.click(screen.getByRole('button', { name: 'Unmute B31F 09BC…' }))
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([])
    expect(screen.getByText('You have not muted any peer.')).toBeInTheDocument()
  })

  it('unmuting from the list appends the local system line to the active room (issue #95)', async () => {
    const connection = await manager.joinRoom('lobby')
    useAppStore.getState().setActiveView({ kind: 'room', id: connection.roomId })
    expect(useSettingsStore.getState().muteFingerprint(PEER_FP, 'luna-cauta')).toBe(true)

    renderModal()
    openTab('Privacy')
    fireEvent.click(screen.getByRole('button', { name: 'Unmute @luna-cauta' }))

    const messages = useAppStore.getState().rooms[connection.roomId]?.messages ?? []
    expect(
      messages.some((m) => m.kind === 'system' && m.text === '@luna-cauta is no longer muted'),
    ).toBe(true)
  })
})

describe('Appearance tab (RF-07/RF-10)', () => {
  it('the theme radio group drives the settings store (single source of truth)', () => {
    renderModal()
    openTab('Appearance')

    expect(screen.getByRole('radio', { name: 'System' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(useSettingsStore.getState().settings.theme).toBe('dark')
    expect(rawSettings().theme).toBe('dark')

    fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    expect(useSettingsStore.getState().settings.theme).toBe('light')
  })

  it('the sidebar collapse toggle binds to gritos:ui', () => {
    renderModal()
    openTab('Appearance')

    const toggle = screen.getByRole('checkbox', { name: 'Collapse sidebar on start' })
    fireEvent.click(toggle)
    expect(useUiStore.getState().sidebarCollapsed).toBe(true)
    expect(JSON.parse(localStorage.getItem('gritos:ui') as string)).toEqual({
      sidebarCollapsed: true,
    })
  })

  it('groups a Profile section at the top of the tab (audit F2)', () => {
    renderModal()
    openTab('Appearance')

    // The F1/E5 section-heading vocabulary over the moved editor; the
    // section is the FIRST block of the tab, ahead of the theme group.
    const heading = screen.getByRole('heading', { name: 'Profile' })
    expect(heading).toHaveClass('text-sm', 'font-semibold')
    const section = heading.closest('section')
    const tabpanel = screen.getByRole('tabpanel')
    expect(section).not.toBeNull()
    const tabRoot = tabpanel.firstElementChild
    expect(section?.parentElement).toBe(tabRoot)
    expect(tabRoot?.firstElementChild).toBe(section)
    // The editor lives INSIDE the Appearance panel now — nothing renders
    // above the tabs (pinned by the shell suite on the Network tab).
    expect(within(section as HTMLElement).getByLabelText('Your nickname')).toBeInTheDocument()
    expect(
      within(section as HTMLElement).getByRole('button', { name: 'Save nickname' }),
    ).toBeInTheDocument()
  })
})

describe('nickname change — Appearance → Profile (RF-01/RF-07, audit F2)', () => {
  it('applies on blur: store + gritos:identity + presence re-announce', async () => {
    const { createSessionIdentity, exportIdentityJwks, persistIdentity } =
      await import('../src/lib/crypto/identity')
    const session = await createSessionIdentity('zorro-bravo')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })
    await manager.joinRoom('lobby')
    fake.rooms[0].peerJoin('peer-1')
    const presenceBefore = fake.rooms[0].action('presence').sends.length

    renderModal()
    // Audit F2 — the editor lives in the Appearance tab's Profile section.
    openTab('Appearance')
    const input = screen.getByLabelText('Your nickname')
    expect(input).toHaveValue('zorro-bravo')

    fireEvent.change(input, { target: { value: 'luna-cauta' } })
    fireEvent.blur(input)

    expect(useAppStore.getState().identity?.nickname).toBe('luna-cauta')
    // Issue #24: persistIdentity is async now — the re-persist keeps the
    // stored envelope but still lands a microtask after the blur, so the
    // storage read waits for it.
    await waitFor(() => {
      const persisted = JSON.parse(localStorage.getItem('gritos:identity') as string) as {
        nickname: string
      }
      expect(persisted.nickname).toBe('luna-cauta')
    })
    const lastPresence = fake.rooms[0].action('presence').sends.at(-1)
    expect(lastPresence?.data).toMatchObject({ nick: 'luna-cauta' })
    expect(lastPresence?.options).toBeUndefined() // broadcast to every peer
    expect(fake.rooms[0].action('presence').sends.length).toBe(presenceBefore + 1)
  })

  it('rejects invalid nicknames with the RF-01 inline error', () => {
    renderModal()
    openTab('Appearance')
    const input = screen.getByLabelText('Your nickname')
    fireEvent.change(input, { target: { value: 'a' } })
    fireEvent.blur(input)

    expect(screen.getByRole('alert')).toHaveTextContent(en['errors.nicknameInvalid'])
    expect(useAppStore.getState().identity?.nickname).not.toBe('a')
  })

  it('saves through the Save nickname button (form submit, same RF-01 path)', async () => {
    // A real session identity (like the blur test): setNickname acts on the
    // manager's module session, and only bootstraps (async) without one.
    const { createSessionIdentity, exportIdentityJwks, persistIdentity } =
      await import('../src/lib/crypto/identity')
    const session = await createSessionIdentity('zorro-bravo')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })
    await manager.joinRoom('lobby')

    renderModal()
    openTab('Appearance')
    const input = screen.getByLabelText('Your nickname')
    fireEvent.change(input, { target: { value: 'luna-cauta' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save nickname' }))

    expect(useAppStore.getState().identity?.nickname).toBe('luna-cauta')
    expect(input).toHaveValue('luna-cauta')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    // The §8.2 identity record is re-persisted with the new nickname.
    await waitFor(() => {
      const persisted = JSON.parse(localStorage.getItem('gritos:identity') as string) as {
        nickname: string
      }
      expect(persisted.nickname).toBe('luna-cauta')
    })
  })

  it('an empty draft restores the current nickname and stays error-free', () => {
    useAppStore.getState().setIdentity({
      nickname: 'zorro-bravo',
      fingerprint: 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678',
      createdAt: 1_700_000_000_000,
    })
    renderModal()
    openTab('Appearance')
    const input = screen.getByLabelText('Your nickname')
    expect(input).toHaveValue('zorro-bravo')

    fireEvent.change(input, { target: { value: '' } })
    fireEvent.blur(input)

    expect(input).toHaveValue('zorro-bravo')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
  })
})

describe('Busy states on long actions (audit H5)', () => {
  it('Regenerate identity swaps to the spinner busy state while the keypair regenerates', async () => {
    stubNotification('granted')
    // A real session with a persisted identity (like after onboarding), so
    // regenerateSessionIdentity runs past its no-session guard.
    const { createSessionIdentity, exportIdentityJwks, persistIdentity } =
      await import('../src/lib/crypto/identity')
    const session = await createSessionIdentity('zorro-bravo')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })
    await manager.joinRoom('lobby')
    const fingerprintBefore = useAppStore.getState().identity?.fingerprint

    // Hold the FIRST keypair generation of the regeneration open (the same
    // ECDH `generateKey` gate the onboarding G1/H5 suite uses).
    const subtle = crypto.subtle
    const realGenerateKey = subtle.generateKey.bind(subtle)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const spy = vi
      .spyOn(subtle, 'generateKey')
      .mockImplementation((...args: Parameters<typeof realGenerateKey>) =>
        realGenerateKey(...args).then((keypair) => gate.then(() => keypair)),
      )

    try {
      renderModal()
      openTab('Privacy')
      fireEvent.click(screen.getByRole('button', { name: 'Regenerate identity' }))
      fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

      // The dialog is gone; the trigger holds the D17 busy idiom: disabled,
      // relabeled, shared Spinner (aria-hidden) riding the label.
      expect(screen.queryByRole('dialog', { name: 'Regenerate identity' })).not.toBeInTheDocument()
      const busy = screen.getByRole('button', { name: 'Regenerating…' })
      expect(busy).toBeDisabled()
      const spinner = busy.querySelector('span[aria-hidden="true"]')
      expect(spinner).not.toBeNull()
      expect(spinner).toHaveClass('motion-safe:animate-spin')
      expect(screen.queryByRole('button', { name: 'Regenerate identity' })).not.toBeInTheDocument()

      release()
      await waitFor(() => {
        expect(useAppStore.getState().identity?.fingerprint).not.toBe(fingerprintBefore)
      })
      // The resting label (and enabled state) come back once the await ends.
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Regenerate identity' })).toBeEnabled()
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('the transport-identity reset holds the spinner busy state until the record clears and the reload fires', async () => {
    stubNotification('granted')
    installFakeIndexedDB()
    const reload = vi.fn()
    vi.stubGlobal('location', { reload })

    renderModal()
    openTab('Privacy')
    fireEvent.click(screen.getByRole('button', { name: 'Reset transport identity' }))
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    // The dialog is gone; the trigger holds the D17 busy idiom while the
    // IndexedDB clear runs (the fake settles on microtasks, so the
    // synchronous assertion lands inside the busy window deterministically).
    expect(
      screen.queryByRole('dialog', { name: 'Reset transport identity' }),
    ).not.toBeInTheDocument()
    const busy = screen.getByRole('button', { name: 'Resetting…' })
    expect(busy).toBeDisabled()
    const spinner = busy.querySelector('span[aria-hidden="true"]')
    expect(spinner).not.toBeNull()
    expect(spinner).toHaveClass('motion-safe:animate-spin')

    // The reset ends in the reload, and the resting label comes back (the
    // finally runs before the reload call — the stub no-ops it).
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Reset transport identity' })).toBeEnabled()
    })
  })

  it('Reconnect all holds the spinner busy state for the whole leave→rejoin sweep', async () => {
    // A connected room (the F3 joinConnectedRoom recipe), so the sweep goes
    // through the consent dialog.
    const connection = await manager.joinRoom('lobby')
    fake.rooms[0].peerJoin('peer-1')
    expect(useAppStore.getState().rooms[connection.roomId]?.status).toBe('connected')
    const firstRoom = fake.rooms[0]

    // Hold the sweep's FIRST step (the fake leave) open until the busy
    // assertions have run.
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    firstRoom.leave.mockImplementationOnce(() => gate)

    renderNetworkModal()
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect all' }))
    // Something is live: the F3 consent dialog comes first.
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    // D17 busy idiom on the demoted secondary button: disabled, relabeled,
    // shared Spinner riding the label.
    expect(screen.queryByRole('dialog', { name: 'Reconnect all' })).not.toBeInTheDocument()
    const busy = screen.getByRole('button', { name: 'Reconnecting…' })
    expect(busy).toBeDisabled()
    const spinner = busy.querySelector('span[aria-hidden="true"]')
    expect(spinner).not.toBeNull()
    expect(spinner).toHaveClass('motion-safe:animate-spin')

    // The gate doubles as the double-submit probe: a second click while busy
    // must not start a second sweep (the leave runs exactly once).
    fireEvent.click(busy)
    expect(firstRoom.leave).toHaveBeenCalledTimes(1)
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)

    release()
    await waitFor(() => expect(fake.joinRoomFn).toHaveBeenCalledTimes(2))
    expect(firstRoom.leave).toHaveBeenCalledTimes(1)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Reconnect all' })).toBeEnabled()
    })
  })
})
