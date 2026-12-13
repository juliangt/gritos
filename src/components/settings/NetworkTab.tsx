import { useEffect, useMemo, useState } from 'react'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useAppStore, type Settings } from '../../stores/useAppStore'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useLiveNetworkStatus } from '../../hooks/useLiveNetworkStatus'
import { listMediaDevices, onMediaDevicesChanged } from '../../hooks/useCall'
import {
  deviceOptionLabel,
  preferenceIsStale,
  stalePreferenceOptionLabel,
} from '../call/deviceOptions'
import { ConfirmDialog } from '../common/ConfirmDialog'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { Spinner } from '../common/Spinner'
import { StyledSelect } from '../common/StyledSelect'
import { CloseIcon } from '../common/icons'
import { tPlural, useT, type TranslationKey } from '../../i18n/index'
import type { LinkSummary } from '../../lib/p2p/transportStats'
import {
  MAX_RELAYS,
  validateRelayEntry,
  type RelayEntryReason,
} from '../../lib/validateSettings'
import { relayEntryErrorText } from './messages'
import { Toggle } from './Toggle'

/**
 * Network tab (RF-07): custom Nostr relays (wss:// — persisted in
 * the legacy `trackers` settings field, see lib/validateSettings.ts), ICE
 * servers (stun:/turn: with TURN credentials), the 1–6 active-room cap and
 * the "Reconnect all" note + button that applies the settings via
 * reconnectAll(). (Issue #342 task 1: the auto-join toggle and the stats
 * HUD toggle moved to the new first tab, GeneralTab — this tab keeps every
 * network-related control.) Valid values persist instantly; invalid ones show the
 * inline (locale-live) error and are not saved. Issue #30: a toggle decides
 * whether TURN credentials persist in this browser — off keeps them
 * session-only (memory), and both states carry a disclosure. Audit F3: the
 * Reconnect-all action is a demoted (secondary) control that asks for
 * consent through the shared ConfirmDialog while any room/DM is actually
 * connected, and a muted pending-changes notice surfaces when the tab holds
 * uncommitted draft edits while live. Audit F4: switching a row's type
 * select swaps ONLY the URL's scheme prefix (the typed host:port survives),
 * and the credentials toggle renders only while a TURN row actually exists
 * — its stored setting is never touched while it is hidden. Audit H5: the
 * Reconnect-all button holds the shared Spinner + 'Reconnecting…' busy state
 * for the whole leave→rejoin sweep (it awaits reconnectAll through the hook
 * seam now, and the early return gates double-submits from either path).
 * Issue #288: both relay paths — filling the add row and editing an existing
 * one — route through lib/validateSettings.ts' `validateRelayEntry`, so each
 * refusal renders its own honest line (`relayEntryErrorText`; uppercase
 * `WSS://` spellings pass, fragments/credentials/legacy BitTorrent
 * trackers/duplicates are refused specifically) and at the MAX_RELAYS cap
 * the Add-relay button disables with the cap hint beside it. Issue #291
 * (R7): the direct-mode switch sits under the relay list (both answer
 * "which relays am I using") and acts immediately through the app store's
 * `setDirectMode` — the same single-truth path the chat banner uses, no
 * apply step. While the mode parks the relays, the relay-list editor and
 * the Reconnect-all control render disabled with the locked hint beside
 * them (edits made while parked could not reach the woken sockets of the
 * already-open rooms); the saved list stays readable, only editing locks,
 * and the switch itself is never in the disabled set — turning the mode
 * OFF from here is the recovery path.
 *
 * Issue #295 (task 5): a "Live status" section sits right after the
 * direct-mode switch — as close to "under the relay list" as #291's
 * insertion allows, so the relay rows answer the list's and the switch's
 * question ("which relays am I using / am I actually connected to") in one
 * place, and the parked-socket consequence is visible directly below the
 * switch that causes it. Display-only diagnostics (R7): per-relay rows
 * read the roomManager's `getRelaySocketStates()` through the polling
 * `useLiveNetworkStatus` hook (never opens or probes a socket — a parked
 * or absent socket renders as "offline"), and per-active-room rows read
 * what the store already holds (Task 4's sampled `linkSummary` — never
 * re-sampled here — and Task 2's `handshakeFailures` counter as a muted
 * count above 0). No actions, no editing; undeterminable transport renders
 * nothing (R6's honesty rule); when no relays are configured and none are
 * pooled, the section reuses the relay group's defaults note verbatim.
 *
 * Issue #400 (task 4): the pre-call "Media devices" section — camera/mic
 * preference selects beside the call-quality picker, write-only pre-call
 * (the preference applies at the next capture; the in-call popover is the
 * live path). See the MediaDevicesSection docblock.
 */

/**
 * Issue #288 — the per-row relay gate, replacing the old starts-with
 * `wss://` check: the row's value runs through the shared
 * `validateRelayEntry` (lib/validateSettings.ts) so every refusal —
 * malformed, not-allowed, legacy-tracker, duplicate, full — surfaces with
 * its own honest line instead of one generic scheme error, and spellings
 * the parser accepts but the prefix check rejected (`WSS://Relay.Example`)
 * save instead of being dropped by the next rehydration.
 *
 * `current` is the REST of the draft in its saved form (trimmed, blanks
 * dropped) with the row's own entry excluded: updating a saved relay is
 * compared against the other rows only, so an in-place edit never
 * self-reports as a duplicate of the spelling it is replacing, while a true
 * copy of another row still does. Blank rows are the add row's empty draft,
 * not entries, and stay exempt. Null for a blank or accepted row; the
 * `RelayEntryReason` otherwise — the same enum `relayEntryErrorText`
 * renders.
 */
function refusedRelayReason(draft: readonly string[], index: number): RelayEntryReason | null {
  const value = draft[index]?.trim() ?? ''
  if (value === '') return null
  const others = draft
    .filter((_, i) => i !== index)
    .map((url) => url.trim())
    .filter((url) => url !== '')
  const result = validateRelayEntry(value, others)
  return result.ok ? null : result.reason
}

/**
 * Issue #295 (task 5) — the relay-row shape vocabulary (audit A8/C8: shape
 * + text, never color alone), speaking StatusDot's language: the solid
 * dot — the set's only filled circle — for "connected", the hollow ring
 * (LatencyMark's no-data shape) for "offline". The adjacent text carries
 * the state; the mark is aria-hidden so rows announce once.
 */
const RELAY_OPEN_DOT_CLASSES = 'inline-block h-2 w-2 shrink-0 rounded-full bg-success'
const RELAY_CLOSED_RING_CLASSES =
  'inline-block h-2 w-2 shrink-0 rounded-full border-[1.5px] border-border-strong'

/**
 * Issue #295 (task 5) — the room row's transport summary reuses the
 * header's `chat.link*` keys (task 3's vocabulary, no duplicates).
 * 'unknown' and an absent sample map to nothing — the row renders the
 * room name alone, honesty over completeness (R6's render-nothing rule,
 * the same branch `connectionStatusText` takes).
 */
const LINK_SUMMARY_KEYS: Partial<Record<LinkSummary, TranslationKey>> = {
  direct: 'chat.linkDirect',
  relay: 'chat.linkRelay',
  mixed: 'chat.linkMixed',
}

/**
 * Issue #295 (task 5) — the "Live status" section (display-only
 * diagnostics; see the tab docblock for the placement decision). One row
 * per pooled relay socket (url + shape-coded connected/offline text) and
 * one per active room (name + transport summary + the muted
 * handshake-failure count above 0). No actions, no editing — the section
 * holds no interactive element at all. With no relays configured AND an
 * empty pool it reuses the relay group's defaults note verbatim (the
 * library's default Nostr relays are exactly what would pool on the next
 * join); with configured relays but no pooled sockets it renders nothing
 * beyond the heading — there is no honest live fact yet. (The floating
 * stats HUD's settings entry used to sit directly above this section —
 * issue #321 (task 3) — but issue #342 (task 1) moved it to the General
 * tab, leaving this one display-only up top.)
 */
function LiveStatusSection() {
  const t = useT()
  const settings = useSettingsStore((state) => state.settings)
  const live = useLiveNetworkStatus()
  return (
    <section className="flex flex-col gap-1.5 rounded-xl border border-border bg-bg/50 p-3.5">
      <h3 className="text-sm font-semibold">{t('settings.liveStatusTitle')}</h3>
      {live.relays.length === 0 && settings.trackers.length === 0 && (
        <p className="text-xs text-muted">{t('settings.emptyTrackersHint')}</p>
      )}
      {live.relays.map((relay) => (
        <div key={relay.url} className="flex items-center gap-1.5 text-xs">
          <span
            aria-hidden="true"
            className={relay.open ? RELAY_OPEN_DOT_CLASSES : RELAY_CLOSED_RING_CLASSES}
          />
          <span className="min-w-0 flex-1 truncate font-mono">{relay.url}</span>
          <span className="shrink-0 text-muted">
            {relay.open ? t('settings.relayRowOpen') : t('settings.relayRowClosed')}
          </span>
        </div>
      ))}
      {live.rooms.map((room) => {
        const linkKey =
          room.linkSummary === undefined ? undefined : LINK_SUMMARY_KEYS[room.linkSummary]
        return (
          <div key={room.roomId} className="flex items-center gap-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate">#{room.name}</span>
            {linkKey !== undefined && <span className="shrink-0">{t(linkKey)}</span>}
            {room.handshakeFailures > 0 && (
              <span className="shrink-0 text-muted">
                {tPlural('settings.handshakeFailuresCount', room.handshakeFailures)}
              </span>
            )}
          </div>
        )
      })}
    </section>
  )
}

/**
 * Issue #400 (task 4) — the PRE-CALL "Media devices" section, directly
 * below the call-quality picker (both answer "how should calls behave on
 * this machine/network"). Two `StyledSelect`s — camera and microphone,
 * "Default" first (value '') — write the `preferredCameraId`/
 * `preferredMicId` settings preferences (Task 1's fields) through the
 * store's instant `setSettings` path, the same single-truth write every
 * control in this tab uses.
 *
 * PRE-CALL SEMANTICS — WRITE ONLY: no call is up here, so nothing live
 * happens on change (no `switchCallDevice`, no capture — the engine seam
 * is never touched from this surface). The preference applies at the NEXT
 * capture (place/accept/upgrade, per Task 1's constraint merge), and the
 * section's hint line says exactly that, including the in-call popover as
 * the live path.
 *
 * HONEST NAMING — the enumeration rides Task 2's seam
 * (`listMediaDevices`/`onMediaDevicesChanged` through the useCall
 * re-exports, the same path the in-call popover runs) and renders through
 * the SHARED `../call/deviceOptions` helpers (extracted from Task 3's
 * popover so both surfaces render identically — one implementation of the
 * numbered empty-label fallbacks and the "(unavailable)" stale marker,
 * never a fork).
 *
 * LIFECYCLE — the lists load on mount and refresh on `devicechange` while
 * the tab is mounted (one subscription armed on mount, released on
 * unmount — no background polling while the modal is closed).
 */
function MediaDevicesSection() {
  const t = useT()
  const preferredCameraId = useSettingsStore((state) => state.settings.preferredCameraId)
  const preferredMicId = useSettingsStore((state) => state.settings.preferredMicId)
  const setSettings = useSettingsStore((state) => state.setSettings)
  // The raw enumeration, fetched on mount and refreshed on `devicechange`
  // while mounted (no cache, no background polling).
  const [devices, setDevices] = useState<{
    cameras: MediaDeviceInfo[]
    microphones: MediaDeviceInfo[]
  }>({ cameras: [], microphones: [] })

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      void listMediaDevices().then((result) => {
        if (!cancelled) setDevices(result)
      })
    }
    refresh()
    const unsubscribe = onMediaDevicesChanged(refresh)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  /** The one change path of both selects — the preference write, nothing else. */
  const applyDevice = (kind: 'video' | 'audio', deviceId: string): void => {
    const previous = kind === 'video' ? preferredCameraId : preferredMicId
    // '' is "Default" → `null` (the browser default — null is a VALUE in
    // these fields, see useSettingsStore). An idempotent re-select writes
    // nothing. No live switch: the next capture merges the preference in.
    const target = deviceId === '' ? null : deviceId
    if (previous === target) return
    if (kind === 'video') setSettings({ preferredCameraId: target })
    else setSettings({ preferredMicId: target })
  }

  const staleCamera = preferenceIsStale(preferredCameraId, devices.cameras)
  const staleMic = preferenceIsStale(preferredMicId, devices.microphones)

  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold">{t('settings.mediaDevicesTitle')}</h3>
      <label className="text-sm font-medium" htmlFor="preferred-camera">
        {t('call.device.camera')}
      </label>
      <StyledSelect
        id="preferred-camera"
        value={preferredCameraId ?? ''}
        onChange={(event) => applyDevice('video', event.target.value)}
        className="text-sm"
      >
        <option value="">{t('call.device.default')}</option>
        {devices.cameras.map((device, index) => (
          <option key={`${device.deviceId}-${index}`} value={device.deviceId}>
            {deviceOptionLabel(t, device, 'video', index + 1)}
          </option>
        ))}
        {staleCamera && (
          // The staleCamera guard implies the preference is a string;
          // `?? ''` only closes the type for TS (the popover's note).
          <option value={preferredCameraId ?? ''}>
            {stalePreferenceOptionLabel(t, 'video')}
          </option>
        )}
      </StyledSelect>
      <label className="text-sm font-medium" htmlFor="preferred-mic">
        {t('call.device.microphone')}
      </label>
      <StyledSelect
        id="preferred-mic"
        value={preferredMicId ?? ''}
        onChange={(event) => applyDevice('audio', event.target.value)}
        className="text-sm"
      >
        <option value="">{t('call.device.default')}</option>
        {devices.microphones.map((device, index) => (
          <option key={`${device.deviceId}-${index}`} value={device.deviceId}>
            {deviceOptionLabel(t, device, 'audio', index + 1)}
          </option>
        ))}
        {staleMic && (
          // Same narrowing note as the camera option above.
          <option value={preferredMicId ?? ''}>{stalePreferenceOptionLabel(t, 'audio')}</option>
        )}
      </StyledSelect>
      {/* The honest pre-call hint: this surface only PREFERS; the live
          switch lives in the call controls (the popover). */}
      <p className="text-xs text-muted">{t('settings.mediaDevicesHint')}</p>
    </div>
  )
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

/**
 * Audit F4 — the ICE schemes accepted by lib/validateSettings.ts'
 * ICE_PROTOCOLS (`stun:`/`turn:`/`turns:`; `stuns:` is deliberately NOT one
 * of them), anchored at the start of the field with any leading whitespace
 * the validator would trim anyway.
 */
const ICE_SCHEME_PATTERN = /^\s*(stun:|turn:|turns:)/i

/**
 * Audit F4 — the row type select swaps ONLY the scheme prefix of the
 * current URL and keeps everything after it verbatim (the old behavior
 * reset the whole field to the bare `stun:`/`turn:`, wiping whatever the
 * user had typed). URL-less rows stay empty; a `turns:` prefix switching to
 * TURN keeps `turns:` (already a TURN scheme), and any TURN-family prefix
 * switching to STUN lands on `stun:` — the scheme the validation accepts
 * (`stuns:` is not one of lib/validateSettings.ts' ICE_PROTOCOLS).
 */
function swapIceScheme(url: string, kind: IceRow['kind']): string {
  const match = ICE_SCHEME_PATTERN.exec(url)
  if (match === null) return url
  const scheme =
    kind === 'turn' ? (match[1].toLowerCase() === 'turns:' ? 'turns:' : 'turn:') : 'stun:'
  return url.slice(0, match.index) + scheme + url.slice(match.index + match[0].length)
}

export function NetworkTab() {
  const t = useT()
  const settings = useSettingsStore((state) => state.settings)
  const setSettings = useSettingsStore((state) => state.setSettings)
  // Never bootstraps an identity; reconnect-all acts on the session only.
  const { reconnectAll } = useRoomManager({ ensureIdentity: false })
  // Issue #291 — the session-only direct-mode flag and its single UI entry.
  // The action drives the roomManager transport seam first (park/wake the
  // relay pool) and then mirrors the choice into the flag, so the switch,
  // the header chip and the chat banner all read one truth. Never persisted.
  const directMode = useAppStore((state) => state.directMode)
  const setDirectMode = useAppStore((state) => state.setDirectMode)

  // Audit F3 — "something live": at least one room has actually connected
  // (peers on the mesh) or a DM channel (room-backed, manual or global) is
  // available. A session that is only hunting ('searching', zero peers) has
  // nothing to drop — a reconnect just re-arms the same hunt — so there the
  // confirmation would be noise and the action runs directly.
  const hasLiveConnections = useAppStore(
    (state) =>
      Object.values(state.rooms).some((room) => room.status === 'connected') ||
      Object.values(state.dms).some((channel) => channel.available) ||
      Object.values(state.manualDms).some((channel) => channel.available),
  )
  const [reconnectConfirmOpen, setReconnectConfirmOpen] = useState(false)
  // Audit H5 — the sweep in flight: leave→rejoin runs sequentially for EVERY
  // room (password rooms re-derive their key through the 600k-iteration
  // PBKDF2), so the button holds the shared busy state until reconnectAll
  // resolves. Also the double-submit gate for both call paths.
  const [reconnecting, setReconnecting] = useState(false)

  // Draft lists: valid values commit to the store on every change; invalid
  // ones stay in the draft and surface the inline error instead.
  const [trackerDraft, setTrackerDraft] = useState<string[]>(settings.trackers)
  const [iceDraft, setIceDraft] = useState<IceRow[]>(() => rowsFromSettings(settings.iceServers))
  const [maxRoomsDraft, setMaxRoomsDraft] = useState(String(settings.maxActiveRooms))
  const [maxRoomsError, setMaxRoomsError] = useState<string | null>(null)

  // Issue #288 — the single inline alert names the FIRST refusing row
  // (top-down) with that row's own honest line; the per-row gate is the
  // same `refusedRelayReason` the commit checks below run, so what the
  // alert reports is exactly what blocks the store write.
  const trackerError =
    trackerDraft
      .map((_, index) => refusedRelayReason(trackerDraft, index))
      .find((reason) => reason !== null) ?? null
  // Issue #288 — the relay-list cap, on the SAVED list: once it holds
  // MAX_RELAYS relays the add button disables (the entry gate refuses, it
  // never evicts) and the cap hint explains why, reusing the `full`
  // refusal's copy with MAX_RELAYS single-sourced from validateSettings.
  const atRelayCap = settings.trackers.length >= MAX_RELAYS
  const iceError =
    iceDraft.some((row) => row.url.trim() !== '' && !isValidIceUrl(row.url)) === true
      ? t('settings.iceError')
      : null
  // Audit F4 — a row counts as TURN by its URL's scheme (turn:/turns:,
  // case-insensitive — the same TURN family lib/validateSettings.ts
  // accepts), however it got that way: a select switch or a typed URL. The
  // bare `turn:` seed a fresh switch leaves on an empty row counts too.
  const hasTurnRow = iceDraft.some((row) => /^turns?:/i.test(row.url.trim()))

  const updateTrackerRow = (index: number, value: string): void => {
    const next = trackerDraft.map((url, i) => (i === index ? value : url))
    setTrackerDraft(next)
    // Issue #288 — the commit gate is the same shared entry gate (one
    // decision per row, see refusedRelayReason): a refused row keeps its
    // text in the draft and the whole saved list untouched.
    if (next.every((_, i) => refusedRelayReason(next, i) === null)) {
      setSettings({
        trackers: next.map((url) => url.trim()).filter((url) => url !== ''),
      })
    }
  }

  const addTrackerRow = (): void => setTrackerDraft([...trackerDraft, ''])

  const removeTrackerRow = (index: number): void => {
    const next = trackerDraft.filter((_, i) => i !== index)
    setTrackerDraft(next)
    if (next.every((_, i) => refusedRelayReason(next, i) === null)) {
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

  // Audit F3 — the pending signal: every VALID edit commits to the store
  // instantly (the handlers above), so a draft that differs from the saved
  // settings is exactly an edit still in flight. Each draft is compared in
  // its SAVED form — the same shape the handlers write — so blank rows never
  // count as changes, and the ICE side runs BOTH sides through the same rows
  // round-trip so representational quirks (a stored TURN entry without the
  // empty-string username/credential the draft form carries) never read as
  // pending. No alarm: the notice renders as the muted warning-border
  // callout next to the reconnect action.
  const draftsDirty = useMemo(() => {
    const draftTrackers = trackerDraft.map((url) => url.trim()).filter((url) => url !== '')
    if (JSON.stringify(draftTrackers) !== JSON.stringify(settings.trackers)) return true
    const draftIce = rowsToSettings(iceDraft)
    const savedIce = rowsToSettings(rowsFromSettings(settings.iceServers))
    if (JSON.stringify(draftIce) !== JSON.stringify(savedIce)) return true
    return Number.parseInt(maxRoomsDraft, 10) !== settings.maxActiveRooms
  }, [trackerDraft, iceDraft, maxRoomsDraft, settings])

  // Audit H5 — the awaited sweep: the button stays in the busy state until
  // the whole leave→rejoin sequence resolves, whatever path started it.
  const runReconnectAll = async (): Promise<void> => {
    if (reconnecting) return
    setReconnecting(true)
    try {
      await reconnectAll()
    } finally {
      setReconnecting(false)
    }
  }

  // Audit F3 — the B7 consent pattern: with something live, Reconnect-all
  // opens the shared ConfirmDialog first (cancel/Esc/backdrop abort); with
  // nothing live it acts immediately — no pointless dialog. The manager call
  // itself is untouched. Issue #291 (R4/R7) — direct mode refuses the sweep
  // at the seam (it would tear down the live channels the mode preserves),
  // so the parked state short-circuits here too: the button renders
  // disabled, and even a forced click cannot start a sweep whose promise
  // would only reject.
  const requestReconnectAll = (): void => {
    if (reconnecting || directMode) return
    if (hasLiveConnections) setReconnectConfirmOpen(true)
    else void runReconnectAll()
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Relays & direct mode card */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg/50 p-3.5">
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
                aria-invalid={refusedRelayReason(trackerDraft, index) !== null}
                disabled={directMode}
                title={directMode ? t('settings.directModeLockedHint') : undefined}
                onChange={(event) => updateTrackerRow(index, event.target.value)}
                className="min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2 py-1 text-xs focus:border-accent"
              />
              <button
                type="button"
                aria-label={t('settings.removeTrackerRowLabel', { index: index + 1 })}
                title={directMode ? t('settings.directModeLockedHint') : t('settings.removeTrackerTitle')}
                disabled={directMode}
                onClick={() => removeTrackerRow(index)}
                className={buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
              >
                <CloseIcon size={14} />
              </button>
            </div>
          ))}
          {trackerError !== null && (
            <p role="alert" className="text-xs text-danger">
              {relayEntryErrorText(trackerError)}
            </p>
          )}
          {atRelayCap && (
            <p className="text-xs text-muted">{t('settings.relayErrorFull', { max: MAX_RELAYS })}</p>
          )}
          {/* Issue #291 (R7) — the parked-state lock: same disabled + visible
              hint pattern as the cap above (the repo's disabled-with-reason
              idiom), with the reason on the tooltip too. The saved list stays
              readable above — only editing locks. */}
          {directMode && (
            <p className="text-xs text-muted">{t('settings.directModeLockedHint')}</p>
          )}
          <button
            type="button"
            onClick={addTrackerRow}
            disabled={atRelayCap || directMode}
            title={directMode ? t('settings.directModeLockedHint') : undefined}
            className={buttonStyle('secondary', 'self-start px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
          >
            {t('settings.addTracker')}
          </button>
        </fieldset>

        {/* Issue #291 — the direct-mode switch, under the relay list (both
            answer "which relays am I using"; the i18n keys were placed in the
            same slot). Acts immediately through the store's single-truth
            action — no apply step — and is NEVER disabled: turning the mode
            off here is the recovery path, so it stays out of the locked set. */}
        <Toggle
          label={t('settings.directModeLabel')}
          checked={directMode}
          hint={t('settings.directModeHint')}
          onChange={setDirectMode}
        />
      </div>

      {/* Issue #295 (task 5) — the live-status section, directly below the
          switch whose parked mode its relay rows make visible (see the
          LiveStatusSection docblock). Display-only: no action, no editing. */}
      <LiveStatusSection />

      {/* ICE servers & TURN credentials card */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg/50 p-3.5">
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium">{t('settings.iceServersHeading')}</legend>
          {iceDraft.length === 0 && <p className="text-xs text-muted">{t('settings.emptyIceHint')}</p>}
          {iceDraft.map((row, index) => (
            <div key={index} className="flex flex-col gap-1 rounded-lg border border-border p-2">
              <div className="flex items-center gap-1">
                {/* Audit D16 — the themed StyledSelect chrome (native
                    semantics kept, OS artwork stripped). */}
                <StyledSelect
                  value={row.kind}
                  aria-label={t('settings.iceTypeRowLabel', { index: index + 1 })}
                  onChange={(event) => {
                    const kind: IceRow['kind'] = event.target.value === 'turn' ? 'turn' : 'stun'
                    // Audit F4 — only the scheme prefix flips; the URL the
                    // user typed survives the switch verbatim.
                    updateIceRow(index, { kind, url: swapIceScheme(row.url, kind) })
                  }}
                  className="text-xs"
                >
                  <option value="stun">{t('settings.stunOption')}</option>
                  <option value="turn">{t('settings.turnOption')}</option>
                </StyledSelect>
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
          {settings.rememberTurnCredentials && hasTurnRow && (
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

        {/* Audit F4 — the toggle is meaningful only with a TURN server to
            remember credentials FOR, so it renders just while at least one row
            carries a turn:/turns: URL. Hidden does NOT mean off: the stored
            `rememberTurnCredentials` setting is left exactly as it was. */}
        {hasTurnRow && (
          <Toggle
            label={t('settings.rememberTurnCredentialsLabel')}
            checked={settings.rememberTurnCredentials}
            hint={settings.rememberTurnCredentials ? undefined : t('settings.turnCredentialMemoryHint')}
            onChange={(rememberTurnCredentials) => setSettings({ rememberTurnCredentials })}
          />
        )}
      </div>

      {/* Calls: quality & pre-call media devices card */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg/50 p-3.5">
        {/* Issue #320 (task 5) — the peer-call quality preference, with the
            network/ICE controls (it answers "how should calls ride this
            network"). Persistence only: the choice rides the same instant
            `setSettings` path as every control here into `gritos:settings`
            (spec §8.2, no sixth key); a live call picks it up instantly via
            the call engine's own settings subscription — never wired from
            this tab. The four tier option labels reuse the `call.quality.*`
            keys (no forks); 'auto' keeps its own label. */}
        <div className="flex flex-col gap-1">
          <label className="text-sm font-medium" htmlFor="call-quality">
            {t('settings.callQualityLabel')}
          </label>
          <StyledSelect
            id="call-quality"
            value={settings.callQuality}
            onChange={(event) => setSettings({ callQuality: event.target.value as Settings['callQuality'] })}
            className="text-sm"
          >
            <option value="auto">{t('settings.callQualityAuto')}</option>
            <option value="audio-only">{t('call.quality.audioOnly')}</option>
            <option value="low">{t('call.quality.low')}</option>
            <option value="medium">{t('call.quality.medium')}</option>
            <option value="high">{t('call.quality.high')}</option>
          </StyledSelect>
          <p className="text-xs text-muted">{t('settings.callQualityHelp')}</p>
        </div>

        {/* Issue #400 (task 4) — the pre-call media devices section: the
            camera/mic preferences live beside the call-quality picker (both
            answer "how should calls behave here"), WRITE-ONLY pre-call (no
            live switch — the preference applies at the next capture; the
            section's hint names the in-call popover as the live path). See
            the MediaDevicesSection docblock. */}
        <MediaDevicesSection />
      </div>

      {/* Room cap & reconnect card */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg/50 p-3.5">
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
          {/* Audit F3 — the pending-changes notice: only while the tab holds
              uncommitted draft edits AND a connection is live. The warning
              token renders as the left-border accent only (its pinned C8 duty
              is non-text fill), with the line itself in the muted hint tone —
              a nudge, not an alarm. */}
          {draftsDirty && hasLiveConnections && (
            <p className="border-l-2 border-warning pl-2 text-xs text-muted">
              {t('settings.pendingChangesNotice')}
            </p>
          )}
          {/* Issue #291 (R7) — while direct mode parks the relays, the apply
              path locks with the same reason: reconnectAll leaves and re-joins
              every room, destroying the live channels the mode preserves (and
              the seam refuses it — R4). Same disabled + visible-hint pattern
              as the relay editor above. */}
          {directMode && (
            <p className="text-xs text-muted">{t('settings.directModeLockedHint')}</p>
          )}
          {/* Audits C4 + F3 — the demoted Reconnect-all: a disruptive bulk
              action, not a primary CTA. The shared secondary variant carries
              the complete hover/press/disabled state set. Audit H5 — while the
              sweep runs, the D17 busy idiom (Spinner aria-hidden + state label)
              rides the disabled dim. */}
          <button
            type="button"
            onClick={requestReconnectAll}
            disabled={reconnecting || directMode}
            title={directMode ? t('settings.directModeLockedHint') : undefined}
            className={buttonStyle('secondary', 'self-start px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
          >
            {reconnecting ? (
              <span className="flex items-center gap-1.5">
                <Spinner className="h-3 w-3 shrink-0 border-current" />
                {t('settings.reconnectingBusy')}
              </span>
            ) : (
              t('settings.reconnectAll')
            )}
          </button>
        </div>
      </div>

      {/* Audit F3 — the B7 wiring: consent before the drop, focus starts on
          Cancel. The confirm button stays the plain primary: disruptive but
          recoverable (connections re-establish), so the danger variant stays
          reserved for the destructive actions. */}
      <ConfirmDialog
        open={reconnectConfirmOpen}
        title={t('settings.reconnectAll')}
        body={t('settings.reconnectConfirmBody')}
        confirmLabel={t('settings.reconnectConfirm')}
        onConfirm={() => {
          setReconnectConfirmOpen(false)
          void runReconnectAll()
        }}
        onCancel={() => setReconnectConfirmOpen(false)}
      />
    </div>
  )
}
