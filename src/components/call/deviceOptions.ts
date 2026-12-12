import type { TranslationKey } from '../../i18n/index'

/**
 * Issue #400 (tasks 3+4) — the SHARED honest device-naming vocabulary for
 * the two device-picker surfaces: the in-call `CallDevicesPopover` (task 3)
 * and the Settings → Network pre-call section (task 4). Extracted from the
 * popover's private helpers (task 3 owned them inline) so both surfaces
 * render the enumeration IDENTICALLY from one implementation — the fallback
 * logic exists exactly once, never forked. The engine passes the raw
 * `MediaDeviceInfo`s through (pre-permission labels may be empty; it
 * fabricates nothing), so these pure helpers own the rendering rules:
 *
 *  - a device with a `label` renders it verbatim;
 *  - a device with an EMPTY label renders numbered by its 1-based position
 *    in the enumeration — "Camera 2" / "Microphone 2" — the only fact
 *    available (its list position; no invented brand);
 *  - a stored preference whose device the enumeration NO LONGER SHOWS
 *    (unplugged, AC2's staleness) renders as an extra select option — the
 *    bare kind noun + the "(unavailable)" marker — so the current
 *    preference stays visible and revertible instead of silently vanishing
 *    from the select.
 *
 * The helpers take the translator (`t`, `useT`'s return) as a parameter:
 * they are pure otherwise, so either surface can call them from render or
 * from tests with the same result under the live locale.
 */

/** The `t`-shaped translator (`useT`'s return type) the helpers render through. */
type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string

/** The two capture kinds the app picks devices for (audio OUTPUT is out of scope — no `setSinkId` in v1). */
export type DevicePreferenceKind = 'video' | 'audio'

/**
 * One device option's honest label: the browser's label verbatim, or — for
 * a device the browser has not named yet (pre-permission labels may be
 * empty) — numbered by its 1-based `position` in the enumeration.
 */
export function deviceOptionLabel(
  t: Translate,
  device: MediaDeviceInfo,
  kind: DevicePreferenceKind,
  position: number,
): string {
  if (device.label !== '') return device.label
  return kind === 'video'
    ? t('call.device.cameraFallback', { position })
    : t('call.device.micFallback', { position })
}

/**
 * Whether a stored preference's device is missing from the enumeration
 * (the AC2 staleness the "(unavailable)" option renders).
 */
export function preferenceIsStale(
  preference: string | null,
  list: readonly MediaDeviceInfo[],
): boolean {
  return preference !== null && !list.some((device) => device.deviceId === preference)
}

/**
 * The stale-preference option's label: the bare kind noun + the
 * "(unavailable)" marker — the current preference stays visible and
 * revertible, never silently vanished from the select.
 */
export function stalePreferenceOptionLabel(t: Translate, kind: DevicePreferenceKind): string {
  const noun = kind === 'video' ? t('call.device.camera') : t('call.device.microphone')
  return `${noun} ${t('call.device.unavailable')}`
}
