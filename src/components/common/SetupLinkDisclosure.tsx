import { ACTION_AREA } from './hitArea'
import { buttonStyle } from './buttonStyles'
import { tPlural, useT } from '../../i18n/index'
import type { SetupPayload } from '../../lib/setupLinks'

/**
 * Issue #279 (task 3) — shared confirm-to-apply disclosure for `#setup=<b64>`
 * deep links, rendered inline on `OnboardingScreen` and inside a `Modal` on
 * `ChatLayout`.
 *
 * Security & honesty invariants:
 * - Purely presentational: never mutates `useSettingsStore` or `localStorage`
 *   on its own — only invokes `onApply` / `onDismiss` on explicit user clicks.
 * - Lists EVERY setting carried by `payload`, displays the exact server URLs in
 *   monospace so the recipient can inspect every endpoint before trusting it,
 *   and states wholesale replacement upfront for relays and ICE servers.
 * - Safe-choice focus order: `Not now` sits first in DOM order (matching
 *   `ConfirmDialog`), so when hosted inside `Modal` initial keyboard focus
 *   lands on dismissing rather than applying.
 */
export interface SetupLinkDisclosureProps {
  payload: SetupPayload
  onApply: () => void
  onDismiss: () => void
  /** Disables both action buttons while an outer flow (e.g. onboarding Enter) is busy. */
  disabled?: boolean
}

function formatIceServerLabel(server: RTCIceServer): string {
  const urlsText = Array.isArray(server.urls) ? server.urls.join(', ') : server.urls
  if (typeof server.username === 'string' && server.username !== '') {
    return `${urlsText} (${server.username})`
  }
  return urlsText
}

export function SetupLinkDisclosure(props: SetupLinkDisclosureProps) {
  const t = useT()
  const { payload, onApply, onDismiss, disabled = false } = props

  return (
    <div>
      <h2 className="text-base font-semibold">{t('setupQr.disclosureTitle')}</h2>
      <p className="mt-1 text-xs text-muted">{t('setupQr.disclosureHint')}</p>

      <ul className="mt-3 flex flex-col gap-2 text-xs text-text">
        {payload.relays !== undefined && (
          <li>
            <p className="font-medium">
              {tPlural('setupQr.disclosureRelays', payload.relays.length)}
            </p>
            <ul className="mt-1 flex flex-col gap-0.5 pl-3 font-mono text-muted">
              {payload.relays.map((url) => (
                <li key={url} className="break-all">
                  {url}
                </li>
              ))}
            </ul>
          </li>
        )}

        {payload.iceServers !== undefined && (
          <li>
            <p className="font-medium">
              {tPlural('setupQr.disclosureIce', payload.iceServers.length)}
            </p>
            <ul className="mt-1 flex flex-col gap-0.5 pl-3 font-mono text-muted">
              {payload.iceServers.map((server, index) => {
                const label = formatIceServerLabel(server)
                return (
                  <li key={`${index}:${label}`} className="break-all">
                    {label}
                  </li>
                )
              })}
            </ul>
          </li>
        )}

        {payload.autoJoinLobby !== undefined && (
          <li className="font-medium">
            {t('setupQr.disclosureAutoJoin', {
              state: payload.autoJoinLobby ? t('setupQr.stateOn') : t('setupQr.stateOff'),
            })}
          </li>
        )}
      </ul>

      {/* Audit A5/C4 — both buttons use shared variants and the >=40 px
          ACTION_AREA floor; Not now sits first so Modal focus starts on the
          safe choice (matching ConfirmDialog). */}
      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={onDismiss}
          className={buttonStyle('secondary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('setupQr.dismissButton')}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onApply}
          className={buttonStyle('primary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('setupQr.applyButton')}
        </button>
      </div>
    </div>
  )
}
