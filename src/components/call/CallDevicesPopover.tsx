import { useEffect, useRef, useState } from 'react'
import { renderInPortal, useAnchoredPopover } from '../../hooks/useAnchoredPopover'
import { listMediaDevices, onMediaDevicesChanged } from '../../hooks/useCall'
import { useT } from '../../i18n/index'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { buttonStyle } from '../common/buttonStyles'
import { ACTION_AREA } from '../common/hitArea'
import { StyledSelect } from '../common/StyledSelect'
import { showToast } from '../common/toastStore'

/**
 * Issue #400 (task 3) — the in-call Devices affordance: a labeled trigger
 * in the shared control row (CallControls mounts it once, so the compact
 * CallBar AND the expanded CallOverlay both get it — the row's one-wiring
 * contract) opening the anchored two-select surface (the
 * TranscriptExportButton mold: portal to body, fixed under the trigger,
 * Esc/outside/scroll/resize dismissals, Esc hands the focus back).
 *
 * SEQUENCING — write FIRST, switch SECOND (the component's whole contract):
 * the engine's `switchCallDevice` reads the CURRENT settings preference for
 * the kind at switch time (its module lets mirror the settings store through
 * a synchronous zustand subscription), so the preference write must land
 * before the switch call or the switch would capture from the OLD device.
 * Selecting "Default" (value '') writes `null` — the capture constraints
 * then carry no `deviceId` and the browser default is captured; the switch
 * is still called (the no-op check never fires for a null id, so a real
 * re-capture to the default device happens even when one was already live).
 *
 * REVERT ON FAILURE — the select has NO local mirror state: its value IS
 * the settings store's preference (`preferredCameraId`/`preferredMicId`),
 * so a failed switch (the engine's honest `false` — capture denied, a
 * rollback, a dead call) reverts by writing the previous preference back:
 * the store write moves the engine's lets AND the select in one step. The
 * shared feedback-toast store (#323/#95 mold) carries the honest warning:
 * the switch failed, the call continues on the previous device. A rejected
 * wrapper promise is folded into the same honest `false` (the engine
 * resolves `false` on every failure path; the catch only closes the gap).
 *
 * HONEST DEVICE NAMING — the engine passes the raw `MediaDeviceInfo`s
 * through (pre-permission labels may be empty; the engine fabricates
 * nothing), so this component owns the rendering:
 *  - a device with a `label` renders it verbatim;
 *  - a device with an EMPTY label renders numbered by its 1-based
 *    position in the enumeration — "Camera 2" / "Microphone 2" — the only
 *    fact available (its list position; no invented brand);
 *  - a preference whose device the enumeration NO LONGER SHOWS (unplugged
 *    mid-call, AC2's staleness) renders as an extra option — the bare kind
 *    noun + the "(unavailable)" marker — so the current preference stays
 *    visible and revertible instead of silently vanishing from the select.
 *
 * LIFECYCLE — the lists refresh on `devicechange` only while the popover
 * is open: one `onMediaDevicesChanged` subscription armed on open
 * (first-refresh included) and released on close/unmount, so nothing
 * polls in the background and the engine's relay touches
 * `navigator.mediaDevices` only while someone looks at the surface.
 *
 * ANCHOR — the hook's fixed anchor is clamped to the viewport here: the
 * control row can wrap on narrow phones, so a trigger near either edge
 * must not push the 224 px surface off-screen (the raw left-anchor is kept
 * — the row hugs the strip's left edge, so the surface grows into free row
 * space; no TranscriptExportButton right-align translate). jsdom rects are
 * all-zero, which makes the clamp a no-op there: the suites assert
 * behavior, not coordinates.
 */

/** The popover surface width — must stay in lockstep with the `w-56`
 * class on the fixed wrapper (Tailwind's spacing scale: 14 × 16 px). */
const POPOVER_WIDTH_PX = 224

export function CallDevicesPopover(props: {
  /** The live call's transport peerId — the switch targets it. */
  peerId: string
  /** The calling surface's own hook wrapper (useCall.switchCallDevice). */
  onSwitchDevice: (peerId: string, kind: 'audio' | 'video') => Promise<boolean>
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const { popoverRef, pos, openAt } = useAnchoredPopover({
    open,
    onClose: () => setOpen(false),
    insideRefs: [triggerRef],
    returnFocusRef: triggerRef,
    // Keyboard entry lands on the first select (audit A7; a focus-induced
    // scroll is prevented inside the hook).
    focusOnOpen: true,
  })

  // The preferences are the select values' single source of truth — the
  // revert-on-failure write moves them and the selects follow.
  const preferredCameraId = useSettingsStore((state) => state.settings.preferredCameraId)
  const preferredMicId = useSettingsStore((state) => state.settings.preferredMicId)

  // The raw enumeration, fetched fresh on every open and refreshed on
  // `devicechange` while open (no cache, no background polling).
  const [devices, setDevices] = useState<{
    cameras: MediaDeviceInfo[]
    microphones: MediaDeviceInfo[]
  }>({ cameras: [], microphones: [] })

  useEffect(() => {
    if (!open) return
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
  }, [open])

  const toggle = () => {
    if (triggerRef.current !== null) openAt(triggerRef.current)
    setOpen((value) => !value)
  }

  const writePreference = (kind: 'audio' | 'video', value: string | null) => {
    const store = useSettingsStore.getState()
    if (kind === 'video') store.setSettings({ preferredCameraId: value })
    else store.setSettings({ preferredMicId: value })
  }

  /** The one change path of both selects (see the docblock's sequencing). */
  const applyDevice = (kind: 'audio' | 'video', deviceId: string) => {
    const previous = useSettingsStore.getState().settings[
      kind === 'video' ? 'preferredCameraId' : 'preferredMicId'
    ]
    const target = deviceId === '' ? null : deviceId
    // WRITE FIRST — the engine reads the preference at switch time; the
    // synchronous store subscription lands the module lets before the
    // switch call below. An idempotent re-select writes nothing.
    if (previous !== target) writePreference(kind, target)
    void props
      .onSwitchDevice(props.peerId, kind)
      .then((switched) => {
        if (switched) return
        // The honest revert: the previous preference goes back (the select
        // follows the store), the call continues on the old device, and
        // the shared toast states the failure plainly.
        const current = useSettingsStore.getState().settings[
          kind === 'video' ? 'preferredCameraId' : 'preferredMicId'
        ]
        if (current !== previous) writePreference(kind, previous)
        showToast({ kind: 'warning', message: t('call.device.switchFailed') })
      })
      .catch(() => {
        // The engine resolves `false` on every failure path; a rejection
        // folds into the same honest revert.
        const current = useSettingsStore.getState().settings[
          kind === 'video' ? 'preferredCameraId' : 'preferredMicId'
        ]
        if (current !== previous) writePreference(kind, previous)
        showToast({ kind: 'warning', message: t('call.device.switchFailed') })
      })
  }

  /** One device option's honest label (see the docblock's naming rules). */
  const deviceLabel = (device: MediaDeviceInfo, kind: 'video' | 'audio', position: number) => {
    if (device.label !== '') return device.label
    return kind === 'video'
      ? t('call.device.cameraFallback', { position })
      : t('call.device.micFallback', { position })
  }

  /** Whether the preference's device is missing from the enumeration. */
  const preferenceIsStale = (preference: string | null, list: MediaDeviceInfo[]) =>
    preference !== null && !list.some((device) => device.deviceId === preference)

  const staleCamera = preferenceIsStale(preferredCameraId, devices.cameras)
  const staleMic = preferenceIsStale(preferredMicId, devices.microphones)

  return (
    <>
      {/* The row's ghost labeled affordance: the visible text IS the
          accessible name (no aria-label override — the row's documented
          pattern), the title names the ACTION, the hit floor rides
          ACTION_AREA. The text keeps the inherited color — NOT the muted
          ghost of the old #333 bug: a labeled quiet control stays
          discoverable next to the row's secondary buttons. */}
      <button
        type="button"
        ref={triggerRef}
        onClick={toggle}
        title={t('call.device.title')}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={buttonStyle('ghost', 'px-3 py-1.5 text-xs font-medium') + ` ${ACTION_AREA}`}
      >
        {t('call.device.button')}
      </button>
      {open &&
        renderInPortal(
          // The fixed wrapper from the hook, left-anchored and clamped to
          // the viewport (see the docblock's anchor note). z-50: the only
          // tier above the CallOverlay's z-40 backdrop, so the surface
          // works from the expanded view too (the toast shares this tier
          // from the opposite corner — disjoint anchors).
          <div
            ref={popoverRef}
            style={{
              position: 'fixed',
              top: pos.top,
              left: Math.max(
                8,
                Math.min(
                  pos.left,
                  (typeof window === 'undefined' ? 0 : window.innerWidth) - POPOVER_WIDTH_PX,
                ),
              ),
            }}
            className="z-50 w-56"
          >
            <div
              role="dialog"
              aria-label={t('call.device.popoverAria')}
              className="flex flex-col gap-3 rounded-lg border border-border-strong bg-surface p-3 text-sm shadow-elevated-md"
            >
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium" htmlFor="call-device-camera">
                  {t('call.device.camera')}
                </label>
                <StyledSelect
                  id="call-device-camera"
                  value={preferredCameraId ?? ''}
                  onChange={(event) => applyDevice('video', event.target.value)}
                  className="w-full text-xs"
                >
                  <option value="">{t('call.device.default')}</option>
                  {devices.cameras.map((device, index) => (
                    <option key={`${device.deviceId}-${index}`} value={device.deviceId}>
                      {deviceLabel(device, 'video', index + 1)}
                    </option>
                  ))}
                  {staleCamera && (
                    // The staleCamera guard implies the preference is a
                    // string; `?? ''` only closes the type for TS.
                    <option value={preferredCameraId ?? ''}>
                      {`${t('call.device.camera')} ${t('call.device.unavailable')}`}
                    </option>
                  )}
                </StyledSelect>
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium" htmlFor="call-device-mic">
                  {t('call.device.microphone')}
                </label>
                <StyledSelect
                  id="call-device-mic"
                  value={preferredMicId ?? ''}
                  onChange={(event) => applyDevice('audio', event.target.value)}
                  className="w-full text-xs"
                >
                  <option value="">{t('call.device.default')}</option>
                  {devices.microphones.map((device, index) => (
                    <option key={`${device.deviceId}-${index}`} value={device.deviceId}>
                      {deviceLabel(device, 'audio', index + 1)}
                    </option>
                  ))}
                  {staleMic && (
                    // Same narrowing note as the camera option above.
                    <option value={preferredMicId ?? ''}>
                      {`${t('call.device.microphone')} ${t('call.device.unavailable')}`}
                    </option>
                  )}
                </StyledSelect>
              </div>
            </div>
          </div>,
        )}
    </>
  )
}
