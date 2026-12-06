import type { DmChannel } from '../../stores/useAppStore'
import { displayFingerprint } from '../../lib/crypto/identity'
import { tPlural, useT } from '../../i18n/index'
import { useUiStore } from '../../stores/useUiStore'
import { HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { showToast } from '../common/toastStore'
import { GearIcon, MenuIcon } from '../common/icons'

/**
 * DM header (spec RF-04/§10.1): the peer's nickname, its fingerprint in the
 * 8×4 format (128 bits, issue #23) with the exact TOFU verification notice,
 * and the connection state — while the peer shares a room the header mirrors
 * the room peer count; once it left every shared room it shows the exact
 * disconnected text instead. Issue #22: when the channel is flagged
 * `keyChanged` (the peer's live fingerprint differs from the pinned
 * first-seen one) a visible warning replaces the verification notice; it is
 * advisory — the pinned fingerprint stays displayed and messages keep
 * flowing. Issue #122: whichever form the transport stored (the room and
 * manual paths keep the spaced display string, the signal path the canonical
 * one) renders through `displayFingerprint` so every DM header shows the
 * identical spaced 8×4 groups. Audit B3 — on phones (<640 px) the header
 * wraps into rows instead of truncating one 580-px line into a 281-px
 * header: the tap-to-copy fingerprint takes the first rows (breaking at the
 * 8×4 group spaces when narrow), the RF-04 verification notice gets its own
 * full-width row (it was completely invisible on a phone), and the fixed
 * '1 peer' count — pure noise in a 1:1 chat — is dropped. At ≥640 px the
 * §10.1 layout is unchanged. Audit A5 — the ☰/⚙ icon buttons carry the
 * shared ≥40 px hit area (`hitArea.ts`). Audit H2 — the copy confirmation
 * left the inline span for the shared feedback toast (success kind; the B3
 * mobile row structure is untouched — the span was never part of the wrap
 * group), and a denied clipboard — previously swallowed silently — shows
 * the honest warning toast instead (`common.copyFailed`).
 *
 * Audit E4 — the ⚙ entry no longer owns a local settings state + modal
 * instance: it flips the shared `useUiStore.settingsOpen` seam and ChatLayout
 * renders THE one `<SettingsModal>` for the shell (so the sidebar identity
 * footer's menu opens settings here too, where this header replaces
 * ChatHeader).
 */
export function DmHeader(props: { channel: DmChannel | null; onToggleSidebar: () => void }) {
  const t = useT()
  // Audit E4 — the ⚙ flips the SHARED settings seam (useUiStore.settingsOpen);
  // ChatLayout renders the one `<SettingsModal>` for the whole shell.
  const openSettings = useUiStore((state) => state.openSettings)
  const channel = props.channel

  // Audit B3 — tap-to-copy: the fingerprint copies in the exact displayed
  // spaced 8×4 form (the PeerList menu copies the same string), confirming
  // on the shared feedback toast (audit H2).
  const copyFingerprint = () => {
    if (channel === null || channel.peerFingerprint === null) return
    void navigator.clipboard
      ?.writeText(displayFingerprint(channel.peerFingerprint))
      .then(() => {
        showToast({ kind: 'success', message: t('dm.fingerprintCopied') })
      })
      .catch(() => {
        // Audit H2 — clipboard denied is no longer silent: the warning
        // toast says so honestly; the fingerprint remains visible here.
        showToast({ kind: 'warning', message: t('common.copyFailed') })
      })
  }

  const fingerprint =
    channel !== null && channel.peerFingerprint !== null
      ? displayFingerprint(channel.peerFingerprint)
      : null

  return (
    // Audit B5 — the old `py-2` splits so the top keeps its 0.5rem floor
    // but grows to the notch inset in standalone mode (`pt-safe-*`,
    // index.css; 0 elsewhere, so browser/desktop layouts are unchanged).
    <header className="flex items-center gap-2 border-b border-border bg-surface px-3 pt-safe-2 pb-2">
      {/* Audit C4 — the header's quiet icon controls are the ghost variant,
          composed with the shared hit area. */}
      <button
        type="button"
        onClick={props.onToggleSidebar}
        aria-label={t('chat.toggleSidebarAria')}
        title={t('chat.toggleSidebarTitle')}
        className={buttonStyle('ghost') + ` ${HIT_AREA}`}
      >
        <MenuIcon />
      </button>

      {channel === null ? (
        <h1 className="text-sm font-semibold">gritos</h1>
      ) : (
        <div className="flex min-w-0 flex-col">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-sm font-semibold">{channel.peerNick}</h1>
            {/* Audit B3 — the count is always exactly 1 here, so phones drop
                it; the disconnected wording keeps its own visible line. */}
            <span
              className={`text-xs ${channel.available ? 'hidden shrink-0 text-muted sm:inline' : 'shrink-0 text-accent'}`}
              role="status"
            >
              {channel.available
                ? tPlural('common.peerCount', 1)
                : t('dm.peerDisconnected')}
            </span>
          </div>
          {/* Audit B3 — under 640 px the pinned fingerprint+notice pair wraps
              into rows instead of one truncated line: the fingerprint breaks
              at the 8×4 group spaces when the header is narrower than the
              39 characters, the RF-04 notice sits on its own full-width row
              (`basis-full`), and the '·' separator disappears with the
              single-line layout. At ≥640 px `sm:truncate` restores the
              original single §10.1 line, ellipsis included. */}
          <div className="text-xs text-muted max-sm:flex max-sm:flex-wrap sm:truncate">
            {fingerprint === null ? (
              <span className="font-mono">— — —</span>
            ) : (
              <button
                type="button"
                onClick={copyFingerprint}
                aria-label={t('dm.copyFingerprint')}
                title={t('dm.copyFingerprint')}
                className="cursor-pointer text-left font-mono max-sm:break-words"
              >
                {fingerprint}
              </button>
            )}
            <span aria-hidden="true" className="max-sm:hidden">
              {' · '}
            </span>
            <span className="max-sm:basis-full">
              {channel.keyChanged ? t('dm.keyChangedWarning') : t('dm.verifyNotice')}
            </span>
          </div>
          {channel.keyChanged && (
            <p className="text-xs text-accent" role="alert">
              {t('dm.keyChangedHint')}
            </p>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={openSettings}
        aria-label={t('common.settings')}
        title={t('common.settings')}
        className={buttonStyle('ghost', 'ml-auto') + ` ${HIT_AREA}`}
      >
        <GearIcon />
      </button>
    </header>
  )
}
