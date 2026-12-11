// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { NetworkTab } from '../src/components/settings/NetworkTab'
import { SetupQrSection } from '../src/components/chat/SetupQrSection'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { setLocale, t } from '../src/i18n/index'
import { base64ToBytes } from '../src/lib/crypto/dm'
import * as manager from '../src/lib/p2p/roomManager'
import { buildQrMatrix, type QrMatrix } from '../src/lib/qr'
import {
  QR_DARK_COLOR,
  QR_EXPORT_MIN_PX,
  QR_LIGHT_COLOR,
  QR_ONSCREEN_MIN_CSS_PX,
  qrExportModulePx,
  qrOnscreenCssSize,
  qrOnscreenModulePx,
  qrPixelSize,
  qrSetupPngFilename,
} from '../src/lib/qrCanvas'
import {
  SETUP_LINK_DENSE_WARN_CHARS,
  SETUP_PARAM_MAX_CHARS,
  buildSetupLink,
  parseSetupHash,
} from '../src/lib/setupLinks'
import { parseRoomHash } from '../src/lib/shareLinks'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'
import { INITIAL_APP_STATE, useAppStore } from '../src/stores/useAppStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #279 (task 2) — "Setup QR" generator UI tests. Since issue #341
 * (task 2) the component lives in `src/components/chat/` and mounts as the
 * room QR dialog's «Configure QR» step — it is no longer a Settings section.
 *
 * Covers:
 * - The component's own accessible structure (section + heading), labels,
 *   disabled toggles + hints, and Audit A5 ACTION_AREA hit floors.
 * - Issue #341 (AC3): rendering `<NetworkTab />` no longer contains the
 *   Setup QR section — no settings-only entry point remains.
 * - Composing relays + ICE + autoJoinLobby + room into a `#room=…&setup=…`
 *   link that round-trips cleanly through `parseRoomHash` and `parseSetupHash`.
 * - Config-only (`#setup=…`) and room-only (`#room=…`) link generation.
 * - Unconditional TURN credential exclusion (both disclosure visibility and
 *   zero credential leakage in plaintext or decoded base64 payload).
 * - Inline room-name validation (suppresses QR preview on invalid name).
 * - Audit G5 integer DPR-aware canvas painting.
 * - Dense-QR warning (> SETUP_LINK_DENSE_WARN_CHARS) and oversize inline error
 *   (> SETUP_PARAM_MAX_CHARS, no uncaught throw).
 * - PNG download (`gritos-setup.png` / `gritos-setup-<room>.png`).
 * - Share flow (`navigator.share`, AbortError silence, non-abort fallback to
 *   clipboard, clipboard success/failure status live region).
 * - Locale liveness (es) and zero localStorage pollution from generator state.
 */

class RecordingContext {
  readonly fillStyles: string[] = []
  readonly rects: Array<{ x: number; y: number; w: number; h: number }> = []
  private current = ''

  get fillStyle(): string {
    return this.current
  }

  set fillStyle(value: string) {
    this.current = value
    this.fillStyles.push(value)
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.rects.push({ x, y, w, h })
  }
}

const contexts = new WeakMap<HTMLCanvasElement, RecordingContext>()

function installCanvasStub(): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    let context = contexts.get(this)
    if (context === undefined) {
      context = new RecordingContext()
      contexts.set(this, context)
    }
    return context as unknown as CanvasRenderingContext2D
  })
}

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

function restoreUrlStubs(): void {
  for (const [name, descriptor] of [
    ['createObjectURL', originalCreateObjectURL],
    ['revokeObjectURL', originalRevokeObjectURL],
  ] as const) {
    if (descriptor === undefined) {
      Reflect.deleteProperty(URL, name)
    } else {
      Object.defineProperty(URL, name, descriptor)
    }
  }
}

function stubNavigatorProperty(name: 'share' | 'clipboard', value: unknown): void {
  Object.defineProperty(window.navigator, name, { value, configurable: true })
}

function countDark(matrix: QrMatrix): number {
  let count = 0
  for (let row = 0; row < matrix.moduleCount; row++) {
    for (let col = 0; col < matrix.moduleCount; col++) {
      if (matrix.isDark(row, col)) count++
    }
  }
  return count
}

function setupSection(headingName: string = en['setupQr.heading']): HTMLElement {
  return screen.getByRole('heading', { name: headingName }).closest('section') as HTMLElement
}

beforeEach(() => {
  localStorage.clear()
  setLocale('en')
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  installFakeTrystero()
  installCanvasStub()
})

afterEach(() => {
  cleanup()
  setLocale('en')
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  Reflect.deleteProperty(window.navigator, 'share')
  Reflect.deleteProperty(window.navigator, 'clipboard')
  vi.restoreAllMocks()
  restoreUrlStubs()
  localStorage.clear()
})

describe('qrSetupPngFilename (src/lib/qrCanvas.ts)', () => {
  it('names room-scoped and config-only setup PNGs cleanly', () => {
    expect(qrSetupPngFilename('lobby')).toBe('gritos-setup-lobby.png')
    expect(qrSetupPngFilename('team_alpha-1')).toBe('gritos-setup-team_alpha-1.png')
    expect(qrSetupPngFilename(null)).toBe('gritos-setup.png')
    expect(qrSetupPngFilename('')).toBe('gritos-setup.png')
  })
})

describe('SetupQrSection — the room QR dialog\'s «Configure QR» step (issue #279, moved by #341)', () => {
  it('renders its own section with accessible labels, default empty state, and no persistence', () => {
    render(<SetupQrSection />)

    const section = setupSection()
    expect(
      within(section).getByRole('heading', { name: en['setupQr.heading'] }),
    ).toBeInTheDocument()
    expect(within(section).getByText(en['setupQr.description'])).toBeInTheDocument()

    // With default settings (no custom relays, no ICE servers), both server
    // toggles start unchecked and disabled with their own hints.
    const relaysToggle = within(section).getByRole('checkbox', {
      name: t('setupQr.includeRelays', { count: 0 }),
    })
    expect(relaysToggle).toBeDisabled()
    expect(relaysToggle).not.toBeChecked()
    expect(within(section).getByText(en['setupQr.noCustomRelaysHint'])).toBeInTheDocument()

    const iceToggle = within(section).getByRole('checkbox', {
      name: t('setupQr.includeIce', { count: 0 }),
    })
    expect(iceToggle).toBeDisabled()
    expect(iceToggle).not.toBeChecked()
    expect(within(section).getByText(en['setupQr.noIceHint'])).toBeInTheDocument()

    const autoJoinToggle = within(section).getByRole('checkbox', {
      name: t('setupQr.includeAutoJoin', { state: en['setupQr.stateOn'] }),
    })
    expect(autoJoinToggle).toBeEnabled()
    expect(autoJoinToggle).not.toBeChecked()

    expect(within(section).getByLabelText(en['setupQr.roomLabel'])).toHaveValue('')
    expect(within(section).getByText(en['setupQr.noPasswordNote'])).toBeInTheDocument()
    expect(within(section).getByText(en['setupQr.emptyHint'])).toBeInTheDocument()
    expect(within(section).queryByRole('img', { name: en['setupQr.canvasAria'] })).toBeNull()
    expect(within(section).queryByRole('alert')).toBeNull()

    // Interacting with generator controls never persists anything: the
    // settings record stays byte-identical and the store's autoJoinLobby
    // untouched (the includeAutoJoin checkbox is component-local state).
    const persistedBefore = localStorage.getItem(SETTINGS_STORAGE_KEY)
    fireEvent.click(autoJoinToggle)
    fireEvent.change(within(section).getByLabelText(en['setupQr.roomLabel']), {
      target: { value: 'meetup' },
    })
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).toBe(persistedBefore)
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(true)

    // Both action buttons carry the Audit A5 ACTION_AREA ≥40 px hit floor.
    const downloadBtn = within(section).getByRole('button', { name: en['setupQr.downloadButton'] })
    const shareBtn = within(section).getByRole('button', { name: en['setupQr.shareButton'] })
    expect(downloadBtn).toHaveClass('min-h-10', 'inline-flex', 'items-center')
    expect(shareBtn).toHaveClass('min-h-10', 'inline-flex', 'items-center')
  })

  it('leaves NetworkTab without any Setup QR entry point (issue #341, AC3)', () => {
    render(<NetworkTab />)

    // The generator moved to the room QR dialog's «Configure QR» step: no
    // settings-only entry point remains anywhere in the Network tab.
    expect(screen.queryByRole('heading', { name: en['setupQr.heading'] })).toBeNull()
    expect(screen.queryByText(en['setupQr.description'])).toBeNull()
    expect(screen.queryByLabelText(en['setupQr.roomLabel'])).toBeNull()
    expect(screen.queryByRole('button', { name: en['setupQr.downloadButton'] })).toBeNull()
    expect(screen.queryByRole('button', { name: en['setupQr.shareButton'] })).toBeNull()
  })

  it('composes relays + ICE + autoJoinLobby + room into an exact link that round-trips cleanly', () => {
    const relays = ['wss://relay.example', 'wss://backup.example:8443/nostr']
    const iceServers: RTCIceServer[] = [
      { urls: 'stun:stun.example:3478' },
      { urls: 'turn:turn.example:3478', username: 'guest' },
    ]
    useSettingsStore.getState().setSettings({
      trackers: relays,
      iceServers,
      autoJoinLobby: false,
    })

    render(<SetupQrSection />)

    // Relays default to checked when custom relays are configured.
    const relaysToggle = screen.getByRole('checkbox', {
      name: t('setupQr.includeRelays', { count: 2 }),
    })
    expect(relaysToggle).toBeChecked()
    expect(relaysToggle).toBeEnabled()

    // Check ICE servers and auto-join (#lobby is off).
    fireEvent.click(
      screen.getByRole('checkbox', { name: t('setupQr.includeIce', { count: 2 }) }),
    )
    fireEvent.click(
      screen.getByRole('checkbox', {
        name: t('setupQr.includeAutoJoin', { state: en['setupQr.stateOff'] }),
      }),
    )

    // Enter a room name that normalizes (uppercase + spaces → lowercase hyphen).
    fireEvent.change(screen.getByLabelText(en['setupQr.roomLabel']), {
      target: { value: '  Team Chat  ' },
    })
    expect(screen.getByText(t('setupQr.roomPreview', { name: 'team-chat' }))).toBeInTheDocument()

    const expectedLink = buildSetupLink('team-chat', {
      relays,
      iceServers,
      autoJoinLobby: false,
    }) as string
    expect(expectedLink).toContain('#room=team-chat&setup=')
    expect(screen.getByText(expectedLink)).toBeInTheDocument()

    // Round-trip through BOTH parseRoomHash and parseSetupHash.
    const hash = expectedLink.slice(expectedLink.indexOf('#'))
    expect(parseRoomHash(hash)).toEqual({ name: 'team-chat', sealed: false })
    expect(parseSetupHash(hash)).toEqual({
      v: 1,
      relays,
      iceServers,
      autoJoinLobby: false,
    })

    // Canvas painted with Audit G5 integer sizing and exact matrix dark modules.
    const matrix = buildQrMatrix(expectedLink)
    const expectedVersion = (matrix.moduleCount - 17) / 4
    expect(
      screen.getByText(
        t('setupQr.sizeInfo', { chars: expectedLink.length, version: expectedVersion }),
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(en['setupQr.sameInstallNote'])).toBeInTheDocument()

    const canvas = screen.getByRole('img', { name: en['setupQr.canvasAria'] }) as HTMLCanvasElement
    const cssSize = qrOnscreenCssSize(matrix.moduleCount)
    const cssModule = qrOnscreenModulePx(matrix.moduleCount)
    expect(canvas.width).toBe(cssSize)
    expect(canvas.width).toBeGreaterThanOrEqual(QR_ONSCREEN_MIN_CSS_PX)
    expect(canvas.style.width).toBe(`${cssSize}px`)
    expect(canvas.style.height).toBe(`${cssSize}px`)

    const context = contexts.get(canvas)
    // The canvas repaints on every composer change (relay default, ICE
    // toggle, auto-join toggle, room draft); each paint appends its own
    // fillStyle pair and rect run. The FINAL paint must be the one for
    // exactly the final link — assert that last segment.
    expect(context?.fillStyles.slice(-2)).toEqual([QR_LIGHT_COLOR, QR_DARK_COLOR])
    const finalRects = context?.rects.slice(-(1 + countDark(matrix))) ?? []
    expect(finalRects).toHaveLength(1 + countDark(matrix))
    const [background, ...moduleRects] = finalRects
    expect(background).toEqual({ x: 0, y: 0, w: canvas.width, h: canvas.height })
    for (const rect of moduleRects) {
      expect(rect.w).toBe(cssModule)
      expect(rect.h).toBe(cssModule)
    }
  })

  it('generates valid config-only (#setup=…) and room-only (#room=…) links', () => {
    useSettingsStore.getState().setSettings({
      trackers: ['wss://relay.example'],
    })

    render(<SetupQrSection />)

    // Config-only: relays checked by default, room empty.
    const configOnlyLink = buildSetupLink(null, { relays: ['wss://relay.example'] }) as string
    expect(configOnlyLink).toMatch(/#setup=[A-Za-z0-9+/=]+$/)
    expect(screen.getByText(configOnlyLink)).toBeInTheDocument()
    expect(parseRoomHash(configOnlyLink.slice(configOnlyLink.indexOf('#')))).toBeNull()
    expect(parseSetupHash(configOnlyLink.slice(configOnlyLink.indexOf('#')))).toEqual({
      v: 1,
      relays: ['wss://relay.example'],
    })

    // Switch to room-only: uncheck relays and type a room name.
    fireEvent.click(
      screen.getByRole('checkbox', { name: t('setupQr.includeRelays', { count: 1 }) }),
    )
    expect(screen.getByText(en['setupQr.emptyHint'])).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(en['setupQr.roomLabel']), {
      target: { value: 'lobby' },
    })

    const roomOnlyLink = buildSetupLink('lobby', {}) as string
    expect(roomOnlyLink).toMatch(/#room=lobby$/)
    expect(screen.getByText(roomOnlyLink)).toBeInTheDocument()
    expect(parseRoomHash(roomOnlyLink.slice(roomOnlyLink.indexOf('#')))).toEqual({
      name: 'lobby',
      sealed: false,
    })
    expect(parseSetupHash(roomOnlyLink.slice(roomOnlyLink.indexOf('#')))).toBeNull()
  })

  it('surfaces credentialsExcludedNote when TURN credentials exist and never leaks the credential', () => {
    const SECRET_CREDENTIAL = 'super-secret-turn-password-9999'
    useSettingsStore.getState().setSettings({
      iceServers: [
        {
          urls: 'turn:turn.example:3478',
          username: 'turn-user',
          credential: SECRET_CREDENTIAL,
        },
      ],
    })

    render(<SetupQrSection />)

    // Disclosure renders whenever any stored ICE server carries a credential.
    expect(screen.getByText(en['setupQr.credentialsExcludedNote'])).toBeInTheDocument()

    // Check Include ICE servers to emit the setup link.
    fireEvent.click(
      screen.getByRole('checkbox', { name: t('setupQr.includeIce', { count: 1 }) }),
    )

    const expectedLink = buildSetupLink(null, {
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'turn-user' }],
    }) as string
    expect(screen.getByText(expectedLink)).toBeInTheDocument()

    // Never in the URL text...
    expect(expectedLink).not.toContain(SECRET_CREDENTIAL)
    // ...never in the raw decoded JSON inside `setup=`...
    const rawParam = expectedLink.slice(expectedLink.indexOf('setup=') + 'setup='.length)
    const rawJson = new TextDecoder().decode(base64ToBytes(rawParam))
    expect(rawJson).not.toContain(SECRET_CREDENTIAL)
    expect(rawJson).not.toContain('credential')
    // ...and parsed payload keeps urls + username only.
    expect(parseSetupHash(expectedLink.slice(expectedLink.indexOf('#')))).toEqual({
      v: 1,
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'turn-user' }],
    })
  })

  it('omits credentialsExcludedNote when stored ICE servers have no credential', () => {
    useSettingsStore.getState().setSettings({
      iceServers: [{ urls: 'stun:stun.example:3478' }],
    })

    render(<SetupQrSection />)
    expect(screen.queryByText(en['setupQr.credentialsExcludedNote'])).not.toBeInTheDocument()
  })

  it('shows an inline alert and suppresses the QR preview when the room name is invalid', () => {
    useSettingsStore.getState().setSettings({ trackers: ['wss://relay.example'] })
    render(<SetupQrSection />)

    // Valid preview initially present from default-checked relays.
    expect(screen.getByRole('img', { name: en['setupQr.canvasAria'] })).toBeInTheDocument()

    const roomInput = screen.getByLabelText(en['setupQr.roomLabel'])
    fireEvent.change(roomInput, { target: { value: 'invalid!!room' } })

    expect(roomInput).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent(en['settings.invalidRoomName'])
    expect(screen.queryByRole('img', { name: en['setupQr.canvasAria'] })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: en['setupQr.downloadButton'] })).toBeNull()

    // Fixing the room name clears the error and restores the QR preview.
    fireEvent.change(roomInput, { target: { value: 'valid-room' } })
    expect(roomInput).toHaveAttribute('aria-invalid', 'false')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('img', { name: en['setupQr.canvasAria'] })).toBeInTheDocument()
  })

  it('shows the dense-QR warning when the generated link exceeds SETUP_LINK_DENSE_WARN_CHARS', () => {
    const longRelays = [
      'wss://relay-alpha-01.community.example.org/nostr-signaling',
      'wss://relay-alpha-02.community.example.org/nostr-signaling',
      'wss://relay-alpha-03.community.example.org/nostr-signaling',
      'wss://relay-alpha-04.community.example.org/nostr-signaling',
    ]
    useSettingsStore.getState().setSettings({ trackers: longRelays })

    render(<SetupQrSection />)

    const link = buildSetupLink(null, { relays: longRelays }) as string
    expect(link.length).toBeGreaterThan(SETUP_LINK_DENSE_WARN_CHARS)
    expect(screen.getByRole('img', { name: en['setupQr.canvasAria'] })).toBeInTheDocument()
    expect(screen.getByText(en['setupQr.denseWarning'])).toBeInTheDocument()
    // Dense is a soft warning, not a blocking alert.
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the inline tooLargeError alert cleanly without throwing when encoded payload exceeds 512 chars', () => {
    const hugeRelays = [
      'wss://relay-01.very-long-community-host-name.subdomain.example.org/signaling/nostr',
      'wss://relay-02.very-long-community-host-name.subdomain.example.org/signaling/nostr',
      'wss://relay-03.very-long-community-host-name.subdomain.example.org/signaling/nostr',
      'wss://relay-04.very-long-community-host-name.subdomain.example.org/signaling/nostr',
      'wss://relay-05.very-long-community-host-name.subdomain.example.org/signaling/nostr',
    ]
    useSettingsStore.getState().setSettings({ trackers: hugeRelays })

    render(<SetupQrSection />)

    expect(screen.getByRole('alert')).toHaveTextContent(
      t('setupQr.tooLargeError', { max: SETUP_PARAM_MAX_CHARS }),
    )
    expect(screen.queryByRole('img', { name: en['setupQr.canvasAria'] })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: en['setupQr.downloadButton'] })).toBeNull()
  })

  it('downloads PNG as gritos-setup.png (config-only) or gritos-setup-<room>.png (with room)', () => {
    const toBlobCanvases: HTMLCanvasElement[] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
      this: HTMLCanvasElement,
      callback: BlobCallback,
    ) {
      toBlobCanvases.push(this)
      callback(new Blob(['png-bytes'], { type: 'image/png' }))
    })
    const createdUrl = 'blob:setup-qr-png'
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', {
      value: () => createdUrl,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      configurable: true,
      writable: true,
    })
    const clicked: HTMLAnchorElement[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this)
    })

    useSettingsStore.getState().setSettings({ trackers: ['wss://relay.example'] })
    render(<SetupQrSection />)

    // Config-only download -> gritos-setup.png
    const configLink = buildSetupLink(null, { relays: ['wss://relay.example'] }) as string
    fireEvent.click(screen.getByRole('button', { name: en['setupQr.downloadButton'] }))

    const matrix = buildQrMatrix(configLink)
    const expectedSize = qrPixelSize(matrix.moduleCount, qrExportModulePx(matrix.moduleCount))
    expect(toBlobCanvases[0]?.width).toBe(expectedSize)
    expect(expectedSize).toBeGreaterThanOrEqual(QR_EXPORT_MIN_PX)
    expect(clicked).toHaveLength(1)
    expect(clicked[0]?.download).toBe('gritos-setup.png')
    expect(clicked[0]?.href).toBe(createdUrl)
    expect(revokeObjectURL).toHaveBeenCalledWith(createdUrl)

    // Add a room name -> gritos-setup-meetup.png
    fireEvent.change(screen.getByLabelText(en['setupQr.roomLabel']), {
      target: { value: 'Meetup' },
    })
    fireEvent.click(screen.getByRole('button', { name: en['setupQr.downloadButton'] }))
    expect(clicked).toHaveLength(2)
    expect(clicked[1]?.download).toBe('gritos-setup-meetup.png')
  })

  it('uses navigator.share when available and ignores AbortError silently', async () => {
    const share = vi.fn().mockResolvedValue(undefined)
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubNavigatorProperty('share', share)
    stubNavigatorProperty('clipboard', { writeText })

    useSettingsStore.getState().setSettings({ trackers: ['wss://relay.example'] })
    render(<SetupQrSection />)

    const expectedLink = buildSetupLink(null, { relays: ['wss://relay.example'] }) as string
    fireEvent.click(screen.getByRole('button', { name: en['setupQr.shareButton'] }))

    await waitFor(() => expect(share).toHaveBeenCalledTimes(1))
    expect(share).toHaveBeenCalledWith({
      title: en['setupQr.shareTitle'],
      url: expectedLink,
    })
    expect(writeText).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()

    // Dismissing the native share sheet (AbortError) does not fall back to clipboard.
    const abortError = Object.assign(new Error('Share canceled'), { name: 'AbortError' })
    share.mockRejectedValueOnce(abortError)
    fireEvent.click(screen.getByRole('button', { name: en['setupQr.shareButton'] }))
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2))
    expect(writeText).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('falls back to clipboard on non-abort share rejection and when navigator.share is absent', async () => {
    const share = vi.fn().mockRejectedValueOnce(new Error('NotAllowedError'))
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubNavigatorProperty('share', share)
    stubNavigatorProperty('clipboard', { writeText })

    useSettingsStore.getState().setSettings({ trackers: ['wss://relay.example'] })
    render(<SetupQrSection />)

    const expectedLink = buildSetupLink(null, { relays: ['wss://relay.example'] }) as string
    fireEvent.click(screen.getByRole('button', { name: en['setupQr.shareButton'] }))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expectedLink))
    expect(screen.getByRole('status')).toHaveTextContent(en['setupQr.copied'])

    // Changing the link clears the stale copied status.
    fireEvent.change(screen.getByLabelText(en['setupQr.roomLabel']), {
      target: { value: 'lobby' },
    })
    expect(screen.queryByRole('status')).toBeNull()

    // Without navigator.share, clipboard denial reports setupQr.copyFailed.
    Reflect.deleteProperty(window.navigator, 'share')
    writeText.mockRejectedValueOnce(new Error('denied'))
    fireEvent.click(screen.getByRole('button', { name: en['setupQr.shareButton'] }))

    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent(en['setupQr.copyFailed'])
  })

  it('is locale-live (es): headings, disclosures, and controls flip to Spanish', () => {
    useSettingsStore.getState().setSettings({
      trackers: ['wss://relay.example'],
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'u', credential: 'p' }],
    })
    setLocale('es')

    render(<SetupQrSection />)

    expect(screen.getByRole('heading', { name: es['setupQr.heading'] })).toBeInTheDocument()
    expect(screen.getByText(es['setupQr.description'])).toBeInTheDocument()
    expect(screen.getByText(es['setupQr.credentialsExcludedNote'])).toBeInTheDocument()
    expect(screen.getByText(es['setupQr.noPasswordNote'])).toBeInTheDocument()
    expect(screen.getByText(es['setupQr.sameInstallNote'])).toBeInTheDocument()
    expect(screen.getByRole('button', { name: es['setupQr.downloadButton'] })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: es['setupQr.shareButton'] })).toBeInTheDocument()
  })
})
