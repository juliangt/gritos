import { tPlural, useT } from '../../i18n/index'
import { normalizeNickname } from '../../lib/nickname'
import { isDefaultRoomDraft } from '../../lib/roomNames'
import { useSettingsStore } from '../../stores/useSettingsStore'
import type { RoomMode } from './RoomPicker'

/**
 * The RF-02 room-name rule, mirroring OnboardingScreen and RoomPicker so the
 * summary reflects the exact enter-time validation gate without importing the
 * transport layer.
 */
const ROOM_NAME_PATTERN = /^[a-z0-9_-]{1,32}$/

export interface OnboardingSummaryProps {
  nickname: string
  roomName: string
  roomMode: RoomMode
  linkedRoom: { name: string; sealed: boolean } | null
}

/** Extracts a compact hostname (with port if explicit) for the relay list. */
function relayHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/**
 * Issue #313, task 14 — minimalist, live configuration summary panel riding
 * beside the onboarding form on desktop (`md:`) and stacked cleanly below on
 * narrow mobile viewports.
 *
 * Honesty contract: every derived value mirrors `OnboardingScreen`'s `enter()`
 * logic (normalized nickname / random fallback, `#room=` deep-link precedence,
 * untouched `lobby` default vs. `autoJoinLobby`, RF-02 normalization, live
 * settings store subscriptions for relays and custom ICE servers).
 *
 * Custody contract (R8): passwords and passphrases are never accepted as props
 * and never rendered.
 */
export function OnboardingSummary({
  nickname,
  roomName,
  roomMode,
  linkedRoom,
}: OnboardingSummaryProps) {
  const t = useT()
  const autoJoinLobby = useSettingsStore((state) => state.settings.autoJoinLobby)
  const trackers = useSettingsStore((state) => state.settings.trackers)
  const iceServers = useSettingsStore((state) => state.settings.iceServers)

  const normalizedNick = normalizeNickname(nickname)
  const isDefaultRoom = roomName.trim() === '' || isDefaultRoomDraft(roomName)

  let roomLabel: string
  let roomClass: string
  if (linkedRoom !== null) {
    roomLabel = `#${linkedRoom.name}`
    roomClass = 'font-mono text-text'
  } else if (isDefaultRoom) {
    if (autoJoinLobby) {
      roomLabel = '#lobby'
      roomClass = 'font-mono text-text'
    } else {
      roomLabel = t('onboarding.summaryNone')
      roomClass = 'text-muted'
    }
  } else {
    const normalizedRoom = roomName.trim().toLowerCase().replace(/\s+/g, '-')
    if (ROOM_NAME_PATTERN.test(normalizedRoom)) {
      roomLabel = `#${normalizedRoom}`
      roomClass = 'font-mono text-text'
    } else {
      roomLabel = '—'
      roomClass = 'text-danger'
    }
  }

  const showMode = !(linkedRoom === null && isDefaultRoom && !autoJoinLobby)
  let modeLabel: string | null = null
  if (showMode) {
    if (linkedRoom !== null) {
      modeLabel = linkedRoom.sealed
        ? t('sidebar.sealedRoomLabel')
        : t('onboarding.roomModePublic')
    } else if (isDefaultRoom) {
      modeLabel = t('onboarding.roomModePublic')
    } else if (roomMode === 'public') {
      modeLabel = t('onboarding.roomModePublic')
    } else if (roomMode === 'private') {
      modeLabel = t('onboarding.roomModePrivate')
    } else {
      modeLabel = t('sidebar.sealedRoomLabel')
    }
  }

  return (
    <aside
      aria-label={t('onboarding.summaryHeading')}
      className="w-full max-w-sm rounded-2xl border border-border bg-surface/80 p-4 shadow-elevated-sm md:w-72 md:shrink-0 lg:w-80"
    >
      <h2 className="mb-2.5 text-xs font-bold text-muted">
        {t('onboarding.summaryHeading')}
      </h2>
      <dl className="flex flex-col gap-2 text-xs">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-muted">{t('onboarding.summaryNickname')}</dt>
          <dd
            className={
              normalizedNick === ''
                ? 'min-w-0 truncate text-right italic text-muted'
                : 'min-w-0 break-all text-right font-mono text-text'
            }
          >
            {normalizedNick === '' ? t('onboarding.summaryRandom') : normalizedNick}
          </dd>
        </div>

        <div className="flex items-baseline justify-between gap-3">
          <dt className="shrink-0 text-muted">{t('onboarding.summaryRoom')}</dt>
          <dd className={`min-w-0 break-all text-right ${roomClass}`}>{roomLabel}</dd>
        </div>

        {modeLabel !== null && (
          <div className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-muted">{t('onboarding.summaryMode')}</dt>
            <dd className="min-w-0 truncate text-right text-text">{modeLabel}</dd>
          </div>
        )}

        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
          <dt className="shrink-0 text-muted">{t('onboarding.summaryRelays')}</dt>
          <dd className="min-w-0 truncate text-right text-text">
            {trackers.length === 0
              ? t('onboarding.relaysModeDefault')
              : tPlural('onboarding.summaryCustomCount', trackers.length)}
          </dd>
          {trackers.length > 0 && (
            <dd className="col-span-2 min-w-0">
              <ul className="flex flex-col gap-0.5">
                {trackers.map((url) => (
                  <li
                    key={url}
                    className="min-w-0 break-all text-right font-mono text-[11px] text-muted"
                  >
                    {relayHost(url)}
                  </li>
                ))}
              </ul>
            </dd>
          )}
        </div>

        {iceServers.length > 0 && (
          <div className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-muted">{t('onboarding.summaryIce')}</dt>
            <dd className="min-w-0 truncate text-right text-text">
              {tPlural('onboarding.summaryCustomCount', iceServers.length)}
            </dd>
          </div>
        )}
      </dl>
    </aside>
  )
}
