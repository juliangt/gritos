import { useState } from 'react'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useRoomManager } from '../../hooks/useRoomManager'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'
import { useT } from '../../i18n/index'
import { Toggle } from './Toggle'

/**
 * Network tab (RF-07): auto-join, custom Nostr relays (wss:// — persisted in
 * the legacy `trackers` settings field, see lib/validateSettings.ts), ICE
 * servers (stun:/turn: with TURN credentials), the 1–6 active-room cap and
 * the "Reconnect all" note + button that applies the settings via
 * reconnectAll(). Valid values persist instantly; invalid ones show the
 * inline (locale-live) error and are not saved. Issue #30: a toggle decides
 * whether TURN credentials persist in this browser — off keeps them
 * session-only (memory), and both states carry a disclosure.
 */

/** wss:// scheme + something after it. */
function isValidTrackerUrl(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.startsWith('wss://') && trimmed.length > 'wss://'.length
}

/** stun:/turn: scheme + something after it. */
function isValidIceUrl(value: string): boolean {
  const trimmed = value.trim()
  return (
    (trimmed.startsWith('stun:') || trimmed.startsWith('turn:')) && trimmed.length > 'stun:'.length
  )
}

interface IceRow {
  kind: 'stun' | 'turn'
  url: string
  username: string
  credential: string
}

function rowsFromSettings(servers: readonly RTCIceServer[]): IceRow[] {
  return servers.map((server) => {
    const url = typeof server.urls === 'string' ? server.urls : ''
    return {
      kind: url.startsWith('turn:') ? ('turn' as const) : ('stun' as const),
      url,
      username: server.username ?? '',
      credential: typeof server.credential === 'string' ? server.credential : '',
    }
  })
}

function rowsToSettings(rows: readonly IceRow[]): RTCIceServer[] {
  return rows
    .filter((row) => row.url.trim() !== '' && isValidIceUrl(row.url))
    .map((row) =>
      row.kind === 'turn'
        ? { urls: row.url.trim(), username: row.username, credential: row.credential }
        : { urls: row.url.trim() },
    )
}

export function NetworkTab() {
  const t = useT()
  const settings = useSettingsStore((state) => state.settings)
  const setSettings = useSettingsStore((state) => state.setSettings)
  // Never bootstraps an identity; reconnect-all acts on the session only.
  const { reconnectAll } = useRoomManager({ ensureIdentity: false })

  // Draft lists: valid values commit to the store on every change; invalid
  // ones stay in the draft and surface the inline error instead.
  const [trackerDraft, setTrackerDraft] = useState<string[]>(settings.trackers)
  const [iceDraft, setIceDraft] = useState<IceRow[]>(() => rowsFromSettings(settings.iceServers))
  const [maxRoomsDraft, setMaxRoomsDraft] = useState(String(settings.maxActiveRooms))
  const [maxRoomsError, setMaxRoomsError] = useState<string | null>(null)

  const trackerError =
    trackerDraft.some((url) => url.trim() !== '' && !isValidTrackerUrl(url)) === true
      ? t('settings.trackerError')
      : null
  const iceError =
    iceDraft.some((row) => row.url.trim() !== '' && !isValidIceUrl(row.url)) === true
      ? t('settings.iceError')
      : null

  const updateTrackerRow = (index: number, value: string): void => {
    const next = trackerDraft.map((url, i) => (i === index ? value : url))
    setTrackerDraft(next)
    if (next.every((url) => url.trim() === '' || isValidTrackerUrl(url))) {
      setSettings({
        trackers: next.map((url) => url.trim()).filter((url) => url !== ''),
      })
    }
  }

  const addTrackerRow = (): void => setTrackerDraft([...trackerDraft, ''])

  const removeTrackerRow = (index: number): void => {
    const next = trackerDraft.filter((_, i) => i !== index)
    setTrackerDraft(next)
    if (next.every((url) => url.trim() === '' || isValidTrackerUrl(url))) {
      setSettings({ trackers: next.map((url) => url.trim()).filter((url) => url !== '') })
    }
  }

  const updateIceRow = (index: number, patch: Partial<IceRow>): void => {
    const next = iceDraft.map((row, i) => (i === index ? { ...row, ...patch } : row))
    setIceDraft(next)
    if (next.every((row) => row.url.trim() === '' || isValidIceUrl(row.url))) {
      setSettings({ iceServers: rowsToSettings(next) })
    }
  }

  const addIceRow = (): void =>
    setIceDraft([...iceDraft, { kind: 'stun', url: 'stun:', username: '', credential: '' }])

  const removeIceRow = (index: number): void => {
    const next = iceDraft.filter((_, i) => i !== index)
    setIceDraft(next)
    if (next.every((row) => row.url.trim() === '' || isValidIceUrl(row.url))) {
      setSettings({ iceServers: rowsToSettings(next) })
    }
  }

  const updateMaxRooms = (raw: string): void => {
    setMaxRoomsDraft(raw)
    const parsed = Number.parseInt(raw, 10)
    if (Number.isNaN(parsed) || parsed < 1 || parsed > 6) {
      setMaxRoomsError(t('settings.maxRoomsError'))
      return
    }
    setMaxRoomsError(null)
    setSettings({ maxActiveRooms: parsed })
  }

  const blurMaxRooms = (): void => {
    const parsed = Number.parseInt(maxRoomsDraft, 10)
    const clamped = Number.isNaN(parsed) ? 4 : Math.min(6, Math.max(1, parsed))
    setMaxRoomsDraft(String(clamped))
    setMaxRoomsError(null)
    setSettings({ maxActiveRooms: clamped })
  }

  return (
    <div className="flex flex-col gap-4">
      <Toggle
        label={t('settings.autoJoinLobbyLabel')}
        checked={settings.autoJoinLobby}
        onChange={(autoJoinLobby) => setSettings({ autoJoinLobby })}
      />

      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">{t('settings.customTrackersHeading')}</legend>
        {trackerDraft.length === 0 && (
          <p className="text-xs text-muted">{t('settings.emptyTrackersHint')}</p>
        )}
        {trackerDraft.map((url, index) => (
          <div key={index} className="flex items-center gap-1">
            <input
              type="url"
              value={url}
              placeholder="wss://relay.example:443"
              aria-label={t('settings.trackerRowLabel', { index: index + 1 })}
              aria-invalid={url.trim() !== '' && !isValidTrackerUrl(url)}
              onChange={(event) => updateTrackerRow(index, event.target.value)}
              className="min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2 py-1 text-xs focus:border-accent"
            />
            <button
              type="button"
              aria-label={t('settings.removeTrackerRowLabel', { index: index + 1 })}
              title={t('settings.removeTrackerTitle')}
              onClick={() => removeTrackerRow(index)}
              className={buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
            >
              <CloseIcon size={14} />
            </button>
          </div>
        ))}
        {trackerError !== null && (
          <p role="alert" className="text-xs text-danger">
            {trackerError}
          </p>
        )}
        <button
          type="button"
          onClick={addTrackerRow}
          className={buttonStyle('secondary', 'self-start px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
        >
          {t('settings.addTracker')}
        </button>
      </fieldset>

      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">{t('settings.iceServersHeading')}</legend>
        {iceDraft.length === 0 && <p className="text-xs text-muted">{t('settings.emptyIceHint')}</p>}
        {iceDraft.map((row, index) => (
          <div key={index} className="flex flex-col gap-1 rounded-lg border border-border p-2">
            <div className="flex items-center gap-1">
              <select
                value={row.kind}
                aria-label={t('settings.iceTypeRowLabel', { index: index + 1 })}
                onChange={(event) =>
                  updateIceRow(index, {
                    kind: event.target.value === 'turn' ? 'turn' : 'stun',
                    url: event.target.value === 'turn' ? 'turn:' : 'stun:',
                  })
                }
                className="min-h-10 rounded-md border border-border-strong bg-surface px-1 py-1 text-xs"
              >
                <option value="stun">{t('settings.stunOption')}</option>
                <option value="turn">{t('settings.turnOption')}</option>
              </select>
              <input
                type="text"
                value={row.url}
                placeholder="stun:host:port"
                aria-label={t('settings.iceUrlRowLabel', { index: index + 1 })}
                aria-invalid={row.url.trim() !== '' && !isValidIceUrl(row.url)}
                onChange={(event) => updateIceRow(index, { url: event.target.value })}
                className="min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2 py-1 text-xs focus:border-accent"
              />
              <button
                type="button"
                aria-label={t('settings.removeIceRowLabel', { index: index + 1 })}
                title={t('settings.removeIceTitle')}
                onClick={() => removeIceRow(index)}
                className={buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
              >
                <CloseIcon size={14} />
              </button>
            </div>
            {row.kind === 'turn' && (
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={row.username}
                  placeholder={t('settings.turnUsernamePlaceholder')}
                  aria-label={t('settings.turnUsernameLabel', { index: index + 1 })}
                  autoComplete="off"
                  onChange={(event) => updateIceRow(index, { username: event.target.value })}
                  className="min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2 py-1 text-xs focus:border-accent"
                />
                <input
                  type="password"
                  value={row.credential}
                  placeholder={t('settings.turnPasswordPlaceholder')}
                  aria-label={t('settings.turnPasswordLabel', { index: index + 1 })}
                  autoComplete="new-password"
                  onChange={(event) => updateIceRow(index, { credential: event.target.value })}
                  className="min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2 py-1 text-xs focus:border-accent"
                />
              </div>
            )}
          </div>
        ))}
        {/* Issue #30: persistent-storage disclosure next to the TURN
            credential fields; the memory-only wording takes over while the
            remember toggle is off (it then lives under the checkbox). */}
        {settings.rememberTurnCredentials && iceDraft.some((row) => row.kind === 'turn') && (
          <p className="text-xs text-muted">{t('settings.turnCredentialStorageHint')}</p>
        )}
        {iceError !== null && (
          <p role="alert" className="text-xs text-danger">
            {iceError}
          </p>
        )}
        <button
          type="button"
          onClick={addIceRow}
          className={buttonStyle('secondary', 'self-start px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
        >
          {t('settings.addIceServer')}
        </button>
      </fieldset>

      <Toggle
        label={t('settings.rememberTurnCredentialsLabel')}
        checked={settings.rememberTurnCredentials}
        hint={settings.rememberTurnCredentials ? undefined : t('settings.turnCredentialMemoryHint')}
        onChange={(rememberTurnCredentials) => setSettings({ rememberTurnCredentials })}
      />

      <div className="flex flex-col gap-1">
        <label className="text-sm font-medium" htmlFor="max-active-rooms">
          {t('settings.maxActiveRoomsLabel')}
        </label>
        <input
          id="max-active-rooms"
          type="number"
          min={1}
          max={6}
          value={maxRoomsDraft}
          aria-invalid={maxRoomsError !== null}
          onChange={(event) => updateMaxRooms(event.target.value)}
          onBlur={blurMaxRooms}
          className="w-24 rounded-md border border-border-strong bg-surface px-2 py-1 text-sm focus:border-accent"
        />
        {maxRoomsError !== null && (
          <p role="alert" className="text-xs text-danger">
            {maxRoomsError}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <p className="text-xs text-muted">{t('settings.reconnectNote')}</p>
        {/* Audit C4 — the Reconnect-all primary from the shared variant (it
            had hover only; it now carries the press and disabled states too). */}
        <button
          type="button"
          onClick={() => void reconnectAll()}
          className={buttonStyle('primary', 'self-start px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('settings.reconnectAll')}
        </button>
      </div>
    </div>
  )
}
