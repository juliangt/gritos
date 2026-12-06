import { useState } from 'react'
import {
  notificationPermissionState,
  requestNotificationPermission,
  type NotificationPermissionState,
} from '../../lib/notifications'
import { panicWipe } from '../../lib/panic'
import { displayFingerprint, identityKeyStoredPlaintext } from '../../lib/crypto/identity'
import { getMutedNickname, useSettingsStore } from '../../stores/useSettingsStore'
import { useAppStore } from '../../stores/useAppStore'
import { useRoomManager } from '../../hooks/useRoomManager'
import { ConfirmDialog } from '../common/ConfirmDialog'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { showToast } from '../common/toastStore'
import { Toggle } from './Toggle'
import { useT, type TranslationKey } from '../../i18n/index'
import { unmutePeerAction } from './messages'

/**
 * Privacy tab (RF-07/RF-08): the "Your identity" section with the user's
 * own copyable fingerprint (audit E5), the notifications toggle with its
 * permission request flow, remember-recents, the opt-in history-gossip
 * consent (issue #102), the opt-in global-DM channel with its honest
 * §9.5 exposure disclosure (issue #105), the local mute list with per-row
 * unmute (issue #95), the P2P exposure disclosure (issue #35), an at-rest
 * storage note for the wrapped identity key (issue #24) and for the TURN
 * credentials (issue #30), the visible degraded-storage notice while the
 * identity key sits unencrypted (issue #155 — derived from the persisted
 * envelope itself, so it survives reloads and clears once the vault has
 * re-wrapped the record), identity regeneration behind a confirming
 * dialog, the transport-identity reset behind a confirming dialog
 * (issue #154) and the panic button behind a double confirmation. Every
 * rendered string resolves through `t` (issue #119 — locale-live).
 */

/**
 * Audit E5 — the "Your identity" section, first in the tab: the user's own
 * fingerprint in the spaced 8×4 display form (`displayFingerprint`, the
 * DmHeader/PeerList/E4-footer pattern — every surface renders the identical
 * groups) at the tab's readable `text-sm` size, with a Copy button wired to
 * the H2 feedback contract: success toast (`dm.fingerprintCopied`) or the
 * honest warning when the clipboard is denied (`common.copyFailed`). The
 * section is deliberately NOT gated behind the Global-DM opt-in (or any
 * other setting): the own fingerprint is not destructive and belongs to the
 * user, so it sits at the top — the destructive identity actions
 * (regenerate / transport reset / panic) stay at the bottom — and renders
 * regardless of `settings.globalDm`. It renders nothing without an identity
 * (like the E4 sidebar footer), which keeps identity-less standalone
 * renders unchanged. Reused copy (no new action keys): visible `common.copy`
 * named `dm.copyFingerprint` for the accessible label.
 */
function IdentitySection() {
  const t = useT()
  const identity = useAppStore((state) => state.identity)

  if (identity === null) return null

  // Same copy pattern as PeerList/DmHeader/the E4 footer: the displayed
  // spaced 8×4 form, feedback on the shared toast for success and for a
  // denied clipboard.
  const copyOwnFingerprint = () => {
    void navigator.clipboard
      ?.writeText(displayFingerprint(identity.fingerprint))
      .then(() => {
        showToast({ kind: 'success', message: t('dm.fingerprintCopied') })
      })
      .catch(() => {
        showToast({ kind: 'warning', message: t('common.copyFailed') })
      })
  }

  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t('settings.identityHeading')}</h3>
      <p className="text-xs text-muted">{t('settings.identityShareHint')}</p>
      <div className="flex items-center justify-between gap-2">
        {/* The full fingerprint stays readable (it wraps at the 8×4 group
            spaces when narrow) — this is the value peers verify against. */}
        <span className="min-w-0 font-mono text-sm break-words">
          {displayFingerprint(identity.fingerprint)}
        </span>
        <button
          type="button"
          aria-label={t('dm.copyFingerprint')}
          onClick={copyOwnFingerprint}
          className={buttonStyle('secondary', 'shrink-0 px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('common.copy')}
        </button>
      </div>
    </div>
  )
}

/** Issue #95 — canonical fingerprint shortened to its first two 8×4 display
 * groups: enough to tell entries apart without printing the 39-char form. */
function shortFingerprint(canonical: string): string {
  const grouped = canonical.replace(/(.{4})(?=.)/g, '$1 ')
  return `${grouped.split(' ').slice(0, 2).join(' ')}…`
}

/** NotificationPermissionState → dictionary key (resolved through `t`). */
function permissionKey(state: NotificationPermissionState): TranslationKey {
  switch (state) {
    case 'granted':
      return 'settings.permissionGranted'
    case 'denied':
      return 'settings.permissionDenied'
    case 'unsupported':
      return 'settings.permissionUnsupported'
    default:
      return 'settings.permissionDefault'
  }
}

export function PrivacyTab() {
  const t = useT()
  const settings = useSettingsStore((state) => state.settings)
  const setSettings = useSettingsStore((state) => state.setSettings)
  // Never bootstraps an identity: regeneration acts on the session only.
  const { regenerateIdentity, resetTransportIdentity, unmuteFromUi } = useRoomManager({
    ensureIdentity: false,
  })
  const [permission, setPermission] = useState<NotificationPermissionState>(() =>
    notificationPermissionState(),
  )
  const [regenerateDialogOpen, setRegenerateDialogOpen] = useState(false)
  const [transportDialogOpen, setTransportDialogOpen] = useState(false)
  const [panicDialogOpen, setPanicDialogOpen] = useState(false)
  const [panicFinalOpen, setPanicFinalOpen] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [resettingTransport, setResettingTransport] = useState(false)

  const askPermission = async (): Promise<void> => {
    await requestNotificationPermission()
    setPermission(notificationPermissionState())
  }

  const confirmRegenerate = async (): Promise<void> => {
    setRegenerateDialogOpen(false)
    setRegenerating(true)
    try {
      await regenerateIdentity()
    } finally {
      setRegenerating(false)
    }
  }

  // Issue #154 — the transport-identity reset: clear the IndexedDB record,
  // then reload so the P2P library's module-level caches re-derive every
  // identity from scratch (a reload is the reliable re-derivation — the
  // endpoint identity lives in module memory, so an in-page reset alone
  // would leave the current peerId in place).
  const confirmTransportReset = async (): Promise<void> => {
    setTransportDialogOpen(false)
    setResettingTransport(true)
    try {
      await resetTransportIdentity()
    } finally {
      setResettingTransport(false)
    }
    window.location.reload()
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Audit E5 — the own identity leads the tab: not destructive, so it
          never sits in the danger zone at the bottom, and no opt-in (the
          Global-DM toggle below included) gates reaching it. */}
      <IdentitySection />

      <div className="flex flex-col gap-1">
        <Toggle
          label={t('settings.notificationsLabel')}
          checked={settings.notifications}
          disabled={permission !== 'granted'}
          hint={t(permissionKey(permission))}
          onChange={(notifications) => setSettings({ notifications })}
        />
        <button
          type="button"
          onClick={() => void askPermission()}
          disabled={permission !== 'default'}
          className={buttonStyle('secondary', 'self-start px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('settings.allowNotifications')}
        </button>
      </div>

      <Toggle
        label={t('settings.rememberRoomsLabel')}
        checked={settings.rememberRooms}
        onChange={(rememberRooms) => setSettings({ rememberRooms })}
      />

      {/* Issue #102 — opt-in history gossip: default silence. The flag rides
          `gritos:settings`; only an explicit peer request can ever pull
          history, and only while the consent is on. */}
      <Toggle
        label={t('settings.shareHistoryLabel')}
        checked={settings.shareHistory}
        hint={t('settings.shareHistoryHint')}
        onChange={(shareHistory) => setSettings({ shareHistory })}
      />

      {/* Issue #105 (spec §12.5) — the global-DM opt-in: flipping the setting
          is ALL this does; the signal-channel manager's module-level
          subscription performs the actual swarm join/leave (and its teardown
          of the signal-backed channels), so the UI stays declarative. The
          hint is the honest §9.5 exposure disclosure. */}
      <Toggle
        label={t('contact.toggleLabel')}
        checked={settings.globalDm}
        hint={t('contact.toggleHint')}
        onChange={(globalDm) => setSettings({ globalDm })}
      />

      {/* Issue #95 — the local mute list: fingerprints persisted in
          `gritos:settings` with their last-seen nickname when known this
          session (the map rides memory-only); each row unmutes. */}
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <h3 className="text-sm font-semibold">{t('settings.mutedPeersHeading')}</h3>
        {settings.mutedFingerprints.length === 0 ? (
          <p className="text-xs text-muted">{t('settings.emptyMutedPeers')}</p>
        ) : (
          <>
            <p className="text-xs text-muted">{t('settings.mutedPeersHint')}</p>
            <ul className="flex flex-col gap-1">
              {settings.mutedFingerprints.map((fingerprint) => {
                const nickname = getMutedNickname(fingerprint)
                const shortFp = shortFingerprint(fingerprint)
                return (
                  <li key={fingerprint} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-sm">
                      {nickname !== null && <span className="mr-2">{nickname}</span>}
                      <span className="font-mono text-xs text-muted">{shortFp}</span>
                    </span>
                    <button
                      type="button"
                      aria-label={unmutePeerAction(nickname !== null ? `@${nickname}` : shortFp)}
                      onClick={() => unmuteFromUi(fingerprint)}
                      className={buttonStyle('secondary', 'shrink-0 px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
                    >
                      {t('common.unmute')}
                    </button>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </div>

      {/* Issue #35 — P2P transparency: what room peers (and trackers) see. */}
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <p className="text-xs text-muted">{t('settings.p2pIpExposureNote')}</p>
      </div>

      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <p className="text-xs text-muted">{t('settings.turnCredentialAtRestNote')}</p>
      </div>

      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <p className="text-xs text-muted">{t('settings.identityKeyAtRestNote')}</p>
        {/* Issue #155 — the degraded-storage notice: rendered only while the
            persisted record actually holds the private key unencrypted (a
            transient vault failure wrote it, and the vault has not managed
            to re-wrap it yet). Derived from the envelope shape at render
            time, so it never shows for a wrapped record and disappears once
            the automatic re-wrap lands. */}
        {identityKeyStoredPlaintext() && (
          <p className="text-xs text-danger" role="alert">
            {t('settings.identityPlaintextNotice')}
          </p>
        )}
        <p className="text-xs text-muted">{t('settings.regenerateHint')}</p>
        <button
          type="button"
          onClick={() => setRegenerateDialogOpen(true)}
          disabled={regenerating}
          className={buttonStyle('secondary', 'self-start px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('settings.regenerateIdentity')}
        </button>
      </div>

      {/* Issue #154 — the transport-identity reset: clears the device signing
          key the P2P library may persist in IndexedDB (a full panic also
          clears it, but this control does it alone), then reloads so every
          peer sees a fresh transport identity. */}
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <p className="text-xs text-muted">{t('settings.transportIdentityNote')}</p>
        <button
          type="button"
          onClick={() => setTransportDialogOpen(true)}
          disabled={resettingTransport}
          className={buttonStyle('secondary', 'self-start px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('settings.transportIdentityAction')}
        </button>
      </div>

      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <p className="text-xs text-muted">{t('panic.lastResortNote')}</p>
        {/* Audit C4 — the panic action is the `danger` variant (audit C8's
            token fill; text-accent-text keeps the pair ≥ 4.5:1 in both
            themes) and gains the press/disabled states with it. */}
        <button
          type="button"
          onClick={() => setPanicDialogOpen(true)}
          className={buttonStyle('danger', 'self-start px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {t('panic.buttonLabel')}
        </button>
      </div>

      <ConfirmDialog
        open={regenerateDialogOpen}
        title={t('settings.regenerateIdentity')}
        body={t('settings.regenerateDialogBody')}
        confirmLabel={t('settings.regenerateConfirm')}
        danger
        onConfirm={() => void confirmRegenerate()}
        onCancel={() => setRegenerateDialogOpen(false)}
      />

      <ConfirmDialog
        open={transportDialogOpen}
        title={t('settings.transportIdentityAction')}
        body={t('settings.transportIdentityDialogBody')}
        confirmLabel={t('settings.transportIdentityConfirm')}
        danger
        onConfirm={() => void confirmTransportReset()}
        onCancel={() => setTransportDialogOpen(false)}
      />

      <ConfirmDialog
        open={panicDialogOpen}
        title={t('panic.buttonLabel')}
        body={t('panic.dialogBody')}
        confirmLabel={t('common.continue')}
        danger
        onConfirm={() => {
          setPanicDialogOpen(false)
          setPanicFinalOpen(true)
        }}
        onCancel={() => setPanicDialogOpen(false)}
      />

      <ConfirmDialog
        open={panicFinalOpen}
        title={t('panic.buttonLabel')}
        body={t('panic.finalDialogBody')}
        confirmLabel={t('panic.buttonLabel')}
        danger
        onConfirm={() => {
          setPanicFinalOpen(false)
          panicWipe()
        }}
        onCancel={() => setPanicFinalOpen(false)}
      />
    </div>
  )
}
