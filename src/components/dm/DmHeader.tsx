import { useState } from 'react'
import type { DmChannel } from '../../stores/useAppStore'
import { useAppStore } from '../../stores/useAppStore'
import { displayFingerprint } from '../../lib/crypto/identity'
import { getTofuFingerprint, setTofuVerified } from '../../lib/tofu'
import { placeCall } from '../../lib/p2p/roomManager'
import { tPlural, useT } from '../../i18n/index'
import { useUiStore } from '../../stores/useUiStore'
import { HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { showToast } from '../common/toastStore'
import { CheckIcon, GearIcon, MenuIcon, PhoneIcon, QrCodeIcon } from '../common/icons'
import { DirectModeChip } from '../chat/DirectModeBanner'
import { TranscriptExportButton } from '../chat/TranscriptExportButton'
import { callTargetForChannel, placeCallRefusalText } from '../call/callPeer'
import { QrVerifyModal } from './QrVerifyModal'

/**
 * DM header (spec RF-04/§10.1): the peer's nickname, its fingerprint in the
 * 8×4 format (128 bits, issue #23), the connection state — while the peer
 * shares a room the header mirrors the room peer count; once it left every
 * shared room it shows the exact disconnected text instead — and the TOFU
 * verification affordances, under the issue #348 single-line contract: a
 * calm header is ONE content row at ≥640 px and at most two compact rows on
 * phones. There is NO always-visible verification notice line anymore: the
 * compare guidance lives in the icon-only verify control's tooltip
 * (`dm.markVerifiedHint`), and a verified pin's ✓ mark keeps
 * `dm.verifiedNotice` as its own tooltip on the fingerprint row.
 *
 * Issue #122: whichever form the transport stored (the room and manual paths
 * keep the spaced display string, the signal path the canonical one) renders
 * through `displayFingerprint` so every DM header shows the identical spaced
 * 8×4 groups. Audit H2 — the copy confirmation rides the shared feedback
 * toast (success kind), and a denied clipboard — previously swallowed
 * silently — shows the honest warning toast instead (`common.copyFailed`).
 *
 * Audit B3 — on phones (<640 px) the header keeps at most two compact rows:
 * row 1 carries ☰ + the nickname/status group (with 📞 ⚙ flanking it), row 2
 * the fingerprint row, whose tap-to-copy button wraps at the 8×4 group
 * spaces instead of truncating one 580-px line into a 281-px header (the
 * `max-sm:break-words` discipline; the retired notice's old `basis-full`
 * row and the '·' desktop separator are gone with it). The fixed '1 peer'
 * count — pure noise in a 1:1 chat — stays dropped on phones, while the
 * disconnected wording keeps its own visible line there.
 *
 * The ≥640 px one-row collapse is a GRID, not a wrapping flex row: the
 * nickname/status row sits in the `1fr` column (so the nickname truncates
 * under real width pressure) and the fingerprint row in the `auto` column
 * (`sm:shrink-0` on the button — the fingerprint is NEVER truncated). A
 * wrapping flex row could not promise this: line breaking happens on
 * hypothetical sizes, so a long nickname would push the fingerprint row to
 * a second calm line instead of letting the nickname yield.
 *
 * Audit A5 — the ☰/⚙ icon buttons carry the shared ≥40 px hit area
 * (`hitArea.ts`); the verify control rides the fingerprint row with the
 * same hit area, icon-only (`CheckIcon` — the ✓ glyph the verified mark
 * already uses), with `dm.markVerified` as its accessible name (the action)
 * and `dm.markVerifiedHint` as its tooltip (the compare guidance).
 *
 * Audit G2 (issue #267) — the fingerprint is verifiable in place: the
 * control writes `verified: true` INTO the peer's existing `gritos:tofu`
 * record (same storage key — the store's `setDmVerified`/
 * `setManualDmVerified` mirror keeps the channel in sync), and the ✓
 * affordance then rides the fingerprint row. The key-CHANGED warning
 * (issue #22, #267) ALWAYS outranks the mark — and it is the one state that
 * may grow the header: its ⚠ warning row and `role="alert"` hint row keep
 * their own full-width rows at EVERY viewport (`sm:col-span-2`), even for a
 * verified pin, and while `keyChanged` stands the verify control hides
 * (verifying against a flagged rotation is what the out-of-band check is
 * for). A security alarm may grow the header; a calm state may not.
 *
 * Issue #291 (R6) — the direct-mode chip rides the nickname/status row next
 * to the connection state (the only header this view mounts — the
 * room-surface twin lives in ChatHeader's status group). Display-only v1 —
 * see DirectModeChip.
 *
 * Audit E4 — the ⚙ entry no longer owns a local settings state + modal
 * instance: it flips the shared `useUiStore.settingsOpen` seam and ChatLayout
 * renders THE one `<SettingsModal>` for the shell (so the sidebar identity
 * footer's menu opens settings here too, where this header replaces
 * ChatHeader).
 *
 * Issue #320 (task 4) — the voice-call entry button rides the header's
 * right group: it places an audio call to the channel's TRANSPORT peer
 * (the room key IS the transport id; a signal channel resolves through its
 * swarm's seam; a manual channel has none) and every refusal — an
 * unreachable transport included — lands on the honest warning toast, never
 * a silent swallow.
 *
 * Issue #392 (task 3) — the verify cluster grows the "Verify by QR" entry:
 * an icon-only control (the new `QrCodeIcon` — chosen over ChatHeader's
 * legacy "QR" text-button idiom so the cluster stays one icon-only row at a
 * single visual weight, exactly like the mark-verified sibling) riding the
 * EXACT mark-verified gate (`!keyChanged && !verified && fingerprint`): the
 * flow is pointless once verified and withheld while a rotation stands (the
 * out-of-band check is what resolves a flagged pin). The accessible name
 * states the action (`dm.qrVerify.entryAria`); the tooltip carries the
 * ritual guidance (`dm.qrVerify.entryHint`). It flips component-local
 * `qrVerifyOpen` state (the PrivacyTab mold — this is per-header UI state,
 * not shared) and mounts `<QrVerifyModal>` with `myFingerprint` read from
 * `useAppStore.identity.fingerprint` (the ContactFlow seam; null renders
 * the modal's honest no-identity note). The modal NEVER writes TOFU itself:
 * on a canonical match it reports through `onVerified` — the header's
 * existing `markVerified` seam stays THE one writer of the ✓.
 *
 * Issue #390 (task 2) — the transcript export entry joins the right control
 * group (after the call trigger, before the always-on ⚙): the shared
 * `TranscriptExportButton` opened for the active channel with its kind
 * following the `manual` marker, the peer-nick label and the feed —
 * read-only over memory (AC4); the component owns the contract, this header
 * only passes the channel's facts.
 */
export function DmHeader(props: {
  channel: DmChannel | null
  onToggleSidebar: () => void
  /** Issue #425 — omit the header ⚙ when the open desktop sidebar exposes Settings. */
  hideSettings?: boolean
}) {
  const t = useT()
  // Audit E4 — the ⚙ flips the SHARED settings seam (useUiStore.settingsOpen);
  // ChatLayout renders the one `<SettingsModal>` for the whole shell.
  const openSettings = useUiStore((state) => state.openSettings)
  const setDmVerified = useAppStore((state) => state.setDmVerified)
  const setManualDmVerified = useAppStore((state) => state.setManualDmVerified)
  // Issue #392 (task 3) — the QR verify modal's `myFingerprint`: the local
  // identity exactly as ContactFlow's "My contact" pane reads it
  // (`identity.fingerprint`); null when the session has no identity (the
  // modal then renders its honest no-identity note).
  const identity = useAppStore((state) => state.identity)
  const channel = props.channel
  // Issue #392 (task 3) — component-local UI state (the PrivacyTab mold):
  // whether the QR verify dialog rides open on this header. Not shared —
  // no other surface drives it.
  const [qrVerifyOpen, setQrVerifyOpen] = useState(false)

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

  // Audit G2 — marks the peer's pinned fingerprint as verified: the mark
  // persists inside the existing `gritos:tofu` record (no new storage key)
  // and the channel mirror flips so the affordance renders immediately.
  // `channel.peerId` is the TOFU key for every channel kind (the Trystero
  // peerId, the canonical global fingerprint or the `manual:` key). A pin
  // is the prerequisite (every fingerprinted channel is pinned), so the
  // tofu write is guarded against the theoretical unpinned case.
  const markVerified = () => {
    if (channel === null || channel.peerFingerprint === null) return
    if (getTofuFingerprint(channel.peerId) === null) return
    setTofuVerified(channel.peerId, true)
    if (channel.manual === true) setManualDmVerified(channel.peerId, true)
    else setDmVerified(channel.peerId, true)
  }

  // Issue #320 (task 4) — the voice-call entry point (decision 1b): places
  // an audio call to the channel's TRANSPORT peer (room channels key the
  // store by the same id; signal channels resolve through their swarm's
  // seam; manual channels have none). The button stays visible whatever
  // the channel state — a call with no reachable transport, or any typed
  // engine refusal, surfaces on the honest warning toast instead of
  // disappearing into a disabled control or a silent swallow.
  const startVoiceCall = () => {
    if (channel === null) return
    const target = callTargetForChannel(channel)
    if (target === null) {
      showToast({ kind: 'warning', message: t('call.error.peerUnavailable') })
      return
    }
    void placeCall(target, 'audio').then((outcome) => {
      if (outcome.ok) return
      showToast({ kind: 'warning', message: placeCallRefusalText(outcome.reason, t) })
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
    // Issue #348 — on phones the flanking icon buttons top-align with the
    // nickname row (row 1 owns ☰ 📞 ⚙); at ≥640 px there is one row anyway.
    <header className="flex items-center gap-2 border-b border-border bg-surface-glass px-3 pt-safe-2 pb-2 max-sm:items-start">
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
        <h1 className="max-sm:self-center text-sm font-semibold">gritos</h1>
      ) : (
        // Issue #348 — the content rows. Phones stack them (`flex-col`); at
        // ≥640 px the grid collapses them onto ONE row: the nickname/status
        // row in the `1fr` column (the nickname truncates), the fingerprint
        // row in the `auto` column (never truncated).
        <div className="flex min-w-0 flex-col sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-x-2">
          {/* Row 1 — nickname, connection state, direct-mode chip. */}
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="min-w-0 truncate text-sm font-semibold">{channel.peerNick}</h1>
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
            <DirectModeChip />
          </div>
          {/* Row 2 — the fingerprint row (the grid's `auto` column at
              ≥640 px, the second compact row on phones): the tap-to-copy
              fingerprint — wrapping at the 8×4 group spaces on phones, never
              truncated (`sm:shrink-0`) — with the verification affordances
              riding it. The always-visible RF-04 notice line is retired
              (issue #348): the compare guidance moved into the verify
              control's tooltip. */}
          <div className="flex items-center gap-1 text-xs text-muted">
            {fingerprint === null ? (
              <span className="font-mono">— — —</span>
            ) : (
              <button
                type="button"
                onClick={copyFingerprint}
                aria-label={t('dm.copyFingerprint')}
                title={t('dm.copyFingerprint')}
                className="cursor-pointer rounded-md px-1.5 py-0.5 text-left font-mono hover:bg-bg/70 hover:text-text max-sm:break-words sm:shrink-0"
              >
                {fingerprint}
              </button>
            )}
            {/* Audit G2 — the mark-as-verified control, icon-only since
                issue #348: only for a pinned, unverified, non-rotated
                fingerprint (a flagged rotation hides it — see the warning
                below; the out-of-band check IS the resolution path). The
                accessible name states the ACTION (`dm.markVerified`); the
                tooltip carries the compare guidance (`dm.markVerifiedHint`).
                Ghost + shared hit area, quiet `text-muted` until hovered.
                Issue #392 (task 3) — the "Verify by QR" entry rides the SAME
                gate (a fragment, so both controls share the one visibility
                condition): icon-only `QrCodeIcon` at the sibling's scale,
                accessible name = the action (`dm.qrVerify.entryAria`), the
                ritual guidance as the tooltip (`dm.qrVerify.entryHint`). It
                only flips `qrVerifyOpen` — the dialog mounted below reports
                back through `markVerified`, which stays the one TOFU writer. */}
            {!channel.keyChanged && !channel.verified && fingerprint !== null && (
              <>
                <button
                  type="button"
                  onClick={markVerified}
                  aria-label={t('dm.markVerified')}
                  title={t('dm.markVerifiedHint')}
                  className={buttonStyle('ghost', 'shrink-0 text-muted hover:text-text') + ` ${HIT_AREA}`}
                >
                  <CheckIcon size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setQrVerifyOpen(true)}
                  aria-label={t('dm.qrVerify.entryAria')}
                  title={t('dm.qrVerify.entryHint')}
                  className={buttonStyle('ghost', 'shrink-0 text-muted hover:text-text') + ` ${HIT_AREA}`}
                >
                  <QrCodeIcon size={14} />
                </button>
              </>
            )}
            {/* Audit G2 — the verified mark rides the fingerprint row: a ✓
                in the accent color with its own accessible name (the glyph
                itself stays decorative, the house icon rule); since
                issue #348 its TOOLTIP is `dm.verifiedNotice`. A verified pin
                whose live key rotated keeps the mark (the pin was verified)
                — the warning rows below are what outranks the notices. */}
            {channel.verified && fingerprint !== null && (
              <span
                role="img"
                aria-label={t('dm.verifiedAria')}
                title={t('dm.verifiedNotice')}
                className="inline-flex shrink-0 items-center rounded-full border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-accent"
              >
                <CheckIcon size={12} />
              </span>
            )}
          </div>
          {/* Issue #22 / audit G2 — the key-changed alarm is the one state
              that may grow the header: its ⚠ warning row and `role="alert"`
              hint row keep their own full-width rows at EVERY viewport
              (`sm:col-span-2`), calm layout or not. */}
          {channel.keyChanged && (
            <>
              <p className="text-xs text-muted sm:col-span-2">{t('dm.keyChangedWarning')}</p>
              <p className="text-xs text-accent sm:col-span-2" role="alert">
                {t('dm.keyChangedHint')}
              </p>
            </>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={startVoiceCall}
        aria-label={t('call.aria.voiceCall', { nick: channel?.peerNick ?? '' })}
        title={t('call.aria.voiceCall', { nick: channel?.peerNick ?? '' })}
        className={buttonStyle('ghost', 'ml-auto') + ` ${HIT_AREA}`}
      >
        <PhoneIcon />
      </button>

      {/* Issue #390 (task 2) — the transcript export entry rides the right
          control group (after the call trigger, before the always-on ⚙, the
          ChatHeader cluster order): AC1 covers the manual DM too, so the
          kind follows the channel's `manual` marker (the §12.2 trackerless
          channels — the DmChannel field the store keys them by) and the
          facts are the channel's own (peer-nick label, no room name for the
          filename, the feed verbatim — read-only over memory; the component
          owns that contract). Channel-scoped like the export itself, so it
          hides with the gritos h1 branch. */}
      {channel !== null && (
        <TranscriptExportButton
          kind={channel.manual === true ? 'manual' : 'dm'}
          label={channel.peerNick}
          roomName={null}
          messages={channel.messages}
          className={HIT_AREA}
        />
      )}

      {props.hideSettings !== true && (
        <button
          type="button"
          onClick={openSettings}
          aria-label={t('common.settings')}
          title={t('common.settings')}
          className={buttonStyle('ghost') + ` ${HIT_AREA}`}
        >
          <GearIcon />
        </button>
      )}

      {/* Issue #392 (task 3) — the verify dialog itself: one instance per
          header, mounted while a channel exists and flipped by the local
          `open` state (the QrSharePopover mold). The props are the channel
          facts verbatim; `onVerified` is the header's own `markVerified`
          seam (store mirror + `setTofuVerified`) — the modal reports, the
          header marks, so the modal never writes TOFU itself. Rendered
          outside the row grid (it portals into document.body when open and
          renders null when closed). */}
      {channel !== null && (
        <QrVerifyModal
          open={qrVerifyOpen}
          peerNick={channel.peerNick}
          peerId={channel.peerId}
          peerFingerprint={channel.peerFingerprint}
          myFingerprint={identity === null ? null : identity.fingerprint}
          onVerified={markVerified}
          onClose={() => setQrVerifyOpen(false)}
        />
      )}
    </header>
  )
}
