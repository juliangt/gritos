import { useState, type ReactNode } from 'react'
import {
  notificationPermissionState,
  requestNotificationPermission,
  type NotificationPermissionState,
} from '../../lib/notifications'
import { displayFingerprint, identityKeyStoredPlaintext } from '../../lib/crypto/identity'
import { getMutedNickname, useSettingsStore } from '../../stores/useSettingsStore'
import { useAppStore } from '../../stores/useAppStore'
import { useUiStore } from '../../stores/useUiStore'
import { useRoomManager } from '../../hooks/useRoomManager'
import { ConfirmDialog } from '../common/ConfirmDialog'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { Spinner } from '../common/Spinner'
import { showToast } from '../common/toastStore'
import { Toggle } from './Toggle'
import { useT, type TranslationKey } from '../../i18n/index'
import { unmutePeerAction } from './messages'

/**
 * Privacy tab (RF-07/RF-08), grouped into titled sections (audit F1): the
 * "Your identity" section with the user's own copyable fingerprint (audit
 * E5) leads, then Notifications (the permission request flow), Muted peers
 * (issue #95), Network exposure (the opt-in history-gossip consent #102,
 * the opt-in global-DM channel #105, the DM acceptance gate #405 and the
 * honest P2P IP-exposure note #35), Data on this device (remember-recents,
 * the at-rest storage notes #24/#30 and the degraded-storage alert #155)
 * and — LAST, in the C8 danger box — the Danger zone with the destructive
 * actions: identity regeneration, the transport-identity reset (#154) and
 * the panic wipe.
 *
 * Long disclosures (the multi-line muted paragraphs) collapse behind a
 * native <details>/<summary> "Read more" (audit F1) — the full text stays
 * in the record, nothing is deleted; the short one-line hints stay visible.
 * Every rendered string resolves through `t` (issue #119 — locale-live).
 *
 * Audit H5 — the two danger actions that RUN after their dialog closes
 * (identity regeneration, the transport-identity reset) swap their resting
 * label for the shared G4 Spinner + a state label while their await runs
 * (the D17 idiom): regeneration re-derives the whole keypair (Web Crypto
 * generateKey + the vault wrap) and the reset clears IndexedDB before the
 * reload, both user-noticeable. The permission-request button stays
 * untouched — its wait is owned by the browser's native prompt, not this
 * UI.
 *
 * Issue #394 (task 1) — the panic button only arms the shared session seam
 * (`useUiStore.openPanicConfirm`): its DOUBLE-confirm dialog pair moved to
 * the ChatLayout root (the audit E4 single-instance discipline), so task 2's
 * keyboard hotkey opens the same ritual from anywhere. The copy/keys are
 * unchanged — the dialogs just render one door over.
 */

/**
 * Audit F1 — one titled Privacy-tab section: an `h3` heading in the E5
 * vocabulary (`text-sm font-semibold`) over the section's controls. With
 * `danger` it is the LAST section (the destructive actions): a C8 danger
 * box (`border-danger/40 rounded-lg p-3`) with the danger-tinted heading,
 * so identity regeneration, the transport reset and the panic wipe read as
 * separated from the everyday settings.
 */
function PrivacySection(props: {
  headingKey: TranslationKey
  danger?: boolean
  children: ReactNode
}) {
  const t = useT()
  return (
    <section
      className={
        props.danger === true
          ? 'flex flex-col gap-3 rounded-lg border border-danger/40 p-3'
          : 'flex flex-col gap-2.5 rounded-xl border border-border bg-bg/50 p-3.5'
      }
    >
      <h3 className={props.danger === true ? 'text-sm font-semibold text-danger' : 'text-sm font-semibold'}>
        {t(props.headingKey)}
      </h3>
      {props.children}
    </section>
  )
}

/**
 * Audit F1 — a long disclosure collapsed behind a native
 * `<details>`/`<summary>` "Read more": the full text stays in the DOM
 * (nothing deleted — the browser just hides it until the summary opens,
 * which brings the keyboard/AT disclosure semantics for free). Only the
 * multi-line disclosures (the §9.5 global-DM exposure, the history-gossip
 * consent, the P2P IP note, the at-rest storage notes, the mute-list rules)
 * collapse; short one-line hints stay visible on their controls.
 *
 * Issue #411 — the summary no longer reads as a bare "Read more": every
 * disclosure carries a short `topicKey` naming what it expands ("Read
 * more: TURN credentials on this device"), so adjacent collapsed rows are
 * distinguishable — and their purpose readable — BEFORE opening. The AT
 * name rides the same text (the summary's accessible name is the whole
 * line), so screen-reader users get the topic for free too.
 */
function Disclosure(props: { topicKey: TranslationKey; noteKey: TranslationKey }) {
  const t = useT()
  return (
    <details className="group text-xs text-muted">
      <summary className="inline-flex w-fit cursor-pointer list-none items-center gap-1 select-none [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="group-open:rotate-90">
          ▸
        </span>
        <span>
          {t('settings.readMore')}: {t(props.topicKey)}
        </span>
      </summary>
      <p className="mt-1">{t(props.noteKey)}</p>
    </details>
  )
}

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
 * (regenerate / transport reset / panic) stay in the Danger zone at the
 * bottom — and renders regardless of `settings.globalDm`. It renders
 * nothing without an identity (like the E4 sidebar footer), which keeps
 * identity-less standalone renders unchanged. Reused copy (no new action
 * keys): visible `common.copy` named `dm.copyFingerprint` for the
 * accessible label.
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
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-bg/50 p-3.5">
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
  // Issue #394 (task 1) — the panic chain's first door: the button only
  // arms the shared transient seam; ChatLayout renders the dialogs.
  const openPanicConfirm = useUiStore((state) => state.openPanicConfirm)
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
    <div className="flex flex-col gap-3">
      {/* Audit E5 — the own identity leads the tab: not destructive, so it
          never sits in the Danger zone at the bottom, and no opt-in (the
          Global-DM toggle below included) gates reaching it. */}
      <IdentitySection />

      {/* Audit F1 — Notifications: the desktop-notifications toggle with its
          permission-request flow. The permission state is a short one-liner
          and stays visible on the toggle; in the denied state that one-liner
          is the actionable cross-browser guidance (audit F6 — the padlock /
          site-settings icon in the address bar, no external link: no
          canonical stable settings URL exists and support deep links rot). */}
      <PrivacySection headingKey="settings.notificationsHeading">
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
      </PrivacySection>

      {/* Issue #95 — the local mute list: fingerprints persisted in
          `gritos:settings` with their last-seen nickname when known this
          session (the map rides memory-only); each row unmutes. The long
          keying-rules hint (#149) collapses behind Read more (audit F1). */}
      <PrivacySection headingKey="settings.mutedPeersHeading">
        {settings.mutedFingerprints.length === 0 ? (
          <p className="text-xs text-muted">{t('settings.emptyMutedPeers')}</p>
        ) : (
          <>
            <Disclosure topicKey="settings.disclosureMutedRules" noteKey="settings.mutedPeersHint" />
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
      </PrivacySection>

      {/* Audit F1 — Network exposure: what reaching the network reveals.
          The two opt-ins keep their exact labels; their long §9.5/#102
          disclosures collapse behind Read more, as does the #35 P2P note. */}
      <PrivacySection headingKey="settings.networkExposureHeading">
        {/* Issue #102 — opt-in history gossip: default silence. The flag
            rides `gritos:settings`; only an explicit peer request can ever
            pull history, and only while the consent is on. */}
        <div className="flex flex-col gap-1">
          <Toggle
            label={t('settings.shareHistoryLabel')}
            checked={settings.shareHistory}
            onChange={(shareHistory) => setSettings({ shareHistory })}
          />
          <Disclosure topicKey="settings.disclosureHistoryShare" noteKey="settings.shareHistoryHint" />
        </div>

        {/* Issue #105 (spec §12.5) — the global-DM opt-in: flipping the
            setting is ALL this does; the signal-channel manager's
            module-level subscription performs the actual swarm join/leave
            (and its teardown of the signal-backed channels), so the UI stays
            declarative. The collapsed hint is the honest §9.5 exposure
            disclosure. */}
        <div className="flex flex-col gap-1">
          <Toggle
            label={t('contact.toggleLabel')}
            checked={settings.globalDm}
            onChange={(globalDm) => setSettings({ globalDm })}
          />
          <Disclosure topicKey="settings.disclosureGlobalDm" noteKey="contact.toggleHint" />
        </div>

        {/* Issue #405 (task 1) — the DM acceptance gate, in the global-DM
            toggle's exact shape: the toggle reads checked = contacts-only
            (the stricter state is the explicit choice, never a default),
            the hint under the label names the CURRENT option of the two,
            and the collapsed disclosure is the honest, complete semantics —
            what a contact is, the silent drop, the always-flowing replies,
            the session-scoped contact set and the untouched knock consent +
            manual DMs. The write itself stays declarative: enforcement is
            task 2's job at the DM receive seam. */}
        <div className="flex flex-col gap-1">
          <Toggle
            label={t('settings.dmPolicyLabel')}
            checked={settings.dmPolicy === 'contacts'}
            hint={
              settings.dmPolicy === 'contacts'
                ? t('settings.dmPolicyOptionContacts')
                : t('settings.dmPolicyOptionEveryone')
            }
            onChange={(contactsOnly) =>
              setSettings({ dmPolicy: contactsOnly ? 'contacts' : 'everyone' })
            }
          />
          <Disclosure topicKey="settings.disclosureDmPolicy" noteKey="settings.dmPolicyHint" />
        </div>

        {/* Issue #35 — P2P transparency: what room peers (and trackers) see. */}
        <Disclosure topicKey="settings.disclosureP2pIp" noteKey="settings.p2pIpExposureNote" />
      </PrivacySection>

      {/* Audit F1 — Data on this device: what the app persists locally.
          The at-rest notes (#30/#24) collapse; the degraded-storage notice
          (#155) is an ACTIVE warning, so it stays visible (role=alert). */}
      <PrivacySection headingKey="settings.localDataHeading">
        <Toggle
          label={t('settings.rememberRoomsLabel')}
          checked={settings.rememberRooms}
          onChange={(rememberRooms) => setSettings({ rememberRooms })}
        />
        {/* Issue #30 — TURN credentials at rest (the note points at the
            Network-tab toggle that keeps them memory-only). */}
        <Disclosure
          topicKey="settings.disclosureTurnAtRest"
          noteKey="settings.turnCredentialAtRestNote"
        />
        <div className="flex flex-col gap-1">
          {/* Issue #24 — the wrapped identity key at rest. */}
          <Disclosure
            topicKey="settings.disclosureIdentityAtRest"
            noteKey="settings.identityKeyAtRestNote"
          />
          {/* Issue #155 — the degraded-storage notice: rendered only while
              the persisted record actually holds the private key
              unencrypted (a transient vault failure wrote it, and the vault
              has not managed to re-wrap it yet). Derived from the envelope
              shape at render time, so it never shows for a wrapped record
              and disappears once the automatic re-wrap lands. */}
          {identityKeyStoredPlaintext() && (
            <p className="text-xs text-danger" role="alert">
              {t('settings.identityPlaintextNotice')}
            </p>
          )}
        </div>
      </PrivacySection>

      {/* Audit F1 — Danger zone LAST, visually separated: the destructive
          actions in the C8 danger box under the danger-tinted heading. */}
      <PrivacySection danger headingKey="settings.dangerZoneHeading">
        <div className="flex flex-col gap-1">
          <p className="text-xs text-muted">{t('settings.regenerateHint')}</p>
          {/* Audit H5 — the D17 busy idiom on the action that runs after the
              dialog closes: Spinner (aria-hidden) + state label ride the
              disabled dim until regenerateIdentity resolves. */}
          {/* Issue #412 — the standing destructive actions wear the quiet
              dangerTinted outline; the solid danger fill stays on the panic
              button below (the one loud destructive control). */}
          <button
            type="button"
            onClick={() => setRegenerateDialogOpen(true)}
            disabled={regenerating}
            className={buttonStyle('dangerTinted', 'self-start px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
          >
            {regenerating ? (
              <span className="flex items-center gap-1.5">
                <Spinner className="h-3 w-3 shrink-0 border-current" />
                {t('settings.regeneratingBusy')}
              </span>
            ) : (
              t('settings.regenerateIdentity')
            )}
          </button>
        </div>

        {/* Issue #154 — the transport-identity reset: clears the device
            signing key the P2P library may persist in IndexedDB (a full
            panic also clears it, but this control does it alone), then
            reloads so every peer sees a fresh transport identity. Its long
            note collapses behind Read more (audit F1). */}
        <div className="flex flex-col gap-1">
          <Disclosure
            topicKey="settings.disclosureTransportReset"
            noteKey="settings.transportIdentityNote"
          />
          {/* Audit H5 — same D17 busy idiom: the button stays disabled with
              the state label until the record clears and the reload fires. */}
          <button
            type="button"
            onClick={() => setTransportDialogOpen(true)}
            disabled={resettingTransport}
            className={buttonStyle('dangerTinted', 'self-start px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
          >
            {resettingTransport ? (
              <span className="flex items-center gap-1.5">
                <Spinner className="h-3 w-3 shrink-0 border-current" />
                {t('settings.transportResetBusy')}
              </span>
            ) : (
              t('settings.transportIdentityAction')
            )}
          </button>
        </div>

        <div className="flex flex-col gap-1">
          <p className="text-xs text-muted">{t('panic.lastResortNote')}</p>
          {/* Audit C4 — the panic action is the `danger` variant (audit C8's
              token fill; text-accent-text keeps the pair ≥ 4.5:1 in both
              themes) and gains the press/disabled states with it. */}
          <button
            type="button"
            onClick={openPanicConfirm}
            className={buttonStyle('danger', 'self-start px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
          >
            {t('panic.buttonLabel')}
          </button>
        </div>
      </PrivacySection>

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
    </div>
  )
}
