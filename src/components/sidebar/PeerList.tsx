import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { type Peer, type Room, useAppStore } from '../../stores/useAppStore'
import { canonicalFingerprint } from '../../lib/crypto/dm'
import { displayFingerprint } from '../../lib/crypto/identity'
import { disambiguatedNickname } from '../../lib/nickname'
import type { CallMedia } from '../../lib/p2p/call'
import { placeCall } from '../../lib/p2p/roomManager'
import { renderInPortal, useAnchoredPopover } from '../../hooks/useAnchoredPopover'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { ConfirmDialog } from '../common/ConfirmDialog'
import { ACTION_AREA } from '../common/hitArea'
import { LatencyMark } from '../common/LatencyMark'
import { WarningIcon } from '../common/icons'
import { showToast, showUndoToast } from '../common/toastStore'
import { tPlural, useT } from '../../i18n/index'
import { placeCallRefusalText } from '../call/callPeer'

/*
 * Audit A4 — visible selected state for sidebar rows: a 3px accent bar on
 * the leading edge, inset inside the rounded row (absolute, so layout is
 * unchanged). For peer rows the selected state is the open action menu
 * (aria-expanded); the bar matches the treatment of active rooms and DMs
 * (RoomList/DmList) and, unlike the old `bg-surface` fill — the exact color
 * of the sidebar — clears 3:1 (WCAG 1.4.11) against it in both themes.
 * Hover uses the page-background token for the same reason.
 */
const SELECTED_ROW_CLASSES =
  'before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:rounded-full before:bg-accent before:content-[""]'

/**
 * Audit E8 — the open peer menu renders through a portal into document.body
 * (`renderInPortal`, the shared anchored-popover route), so it escapes the
 * sidebar's `overflow-y-auto` scroll container: absolutely positioned inside
 * it, a long peer list could clip the menu or demand scrolling to reach its
 * items (the Modal/toast precedent — the only other portal consumers in the
 * app).
 */

/**
 * *Pares* section (RF-06): peers of the active view with nickname and
 * latency mark (audit A8 LatencyMark: solid dot good/mid/poor, hollow ring
 * no-data — the textual band + ms ride the mark's accessible name, and the
 * mark is a tab stop so keyboard users reach it too).
 * Duplicate nicknames get a short peerId suffix ('nick·a3f1'). Clicking a
 * peer opens the menu (§10.1): 'Direct message' (M3, RF-04) opens the
 * E2EE DM view; issue #320 adds 'Voice call'/'Video call' right after it
 * (the invite rides the transport peerId, success also opens the DM view —
 * exactly one call surface — and any typed refusal lands on the honest
 * warning toast); 'Copy fingerprint' uses the clipboard; issue #95 adds
 * 'Mute' (local mute keyed by the identity fingerprint, with a
 * confirm when the peer has an open DM channel — muting also ignores its
 * future DMs) or 'Unmute' while muted. The menu closes
 * on Esc, outside clicks and after any action. Audit D2 — every mute
 * (direct or dialog-confirmed) lands on the shared undo toast; its Undo
 * unmutes by fingerprint. Audit H2 — the copy confirmation left the old
 * bottom paragraph for the shared feedback toast (success kind), and a
 * denied clipboard — previously swallowed silently — shows the honest
 * warning toast instead (`common.copyFailed`). Issue #22 (TOFU): peers
 * whose DM channel is flagged `keyChanged` show the pinned first-seen
 * fingerprint (copy) plus a visible rotation warning.
 *
 * Audit A7 (P2) — the menu gets the full keyboard model: opening moves the
 * focus to its first item, ArrowDown/ArrowUp cycle the items (wrapping at
 * both ends, the RoomSwitcher convention) and Esc closes AND returns the
 * focus to the trigger button, so keyboard users do not fall to <body>
 * (outside clicks close without stealing the focus from wherever the user
 * clicked). The row tooltip shows the FULL nickname — the nickname is the
 * content that truncates, and the fingerprint keeps its own surfaces (the
 * DM header's verifiable display and the menu's copy action).
 *
 * Audit E8 (P3) — the open menu renders in a portal at document.body,
 * anchored to the trigger with fixed positioning from its
 * `getBoundingClientRect()` at open time: it used to be absolutely
 * positioned INSIDE the sidebar's `overflow-y-auto` list wrapper, so a long
 * peer list could clip it or demand scrolling to reach its items. Scroll
 * (anywhere, capture phase) or a viewport resize while it is open closes
 * the menu — the anchor is stale by then. Audit G8 — that whole anchor
 * contract (portal, fixed anchor, Esc/outside/scroll dismissals, the A7
 * focus-on-open and Esc focus-return hands) is extracted into the shared
 * `hooks/useAnchoredPopover` so the join popover rides the exact same
 * behavior; the menu keeps only its row-specific bits (the arrow cycling
 * below, the per-row trigger).
 */
export function PeerList({ room }: { room: Room | null }) {
  const t = useT()
  const [menuPeerId, setMenuPeerId] = useState<string | null>(null)
  // Issue #95 — peer waiting for the mute confirmation (open DM channel).
  const [confirmMutePeer, setConfirmMutePeer] = useState<Peer | null>(null)
  const sectionRef = useRef<HTMLElement>(null)
  // Audit A7 — the trigger that opened the menu (Esc hands the focus back
  // to it), and the open menu's own element (item focus + arrow cycling —
  // the hook's popoverRef).
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  // Audit E8/G8 — the shared anchored-floating-surface contract: portal +
  // fixed anchor + the dismissal set + the focus hands (jsdom rects are
  // all-zero, which is harmless — the suites assert behavior, not
  // coordinates). The names carry the E8 originals (menuRef/menuPos).
  const { popoverRef: menuRef, pos: menuPos, openAt: anchorMenuAt } = useAnchoredPopover({
    open: menuPeerId !== null,
    onClose: () => setMenuPeerId(null),
    insideRefs: [sectionRef],
    returnFocusRef: triggerRef,
    focusOnOpen: true,
  })
  const { openDm, muteFromUi, unmuteFromUi } = useRoomManager()
  const dms = useAppStore((state) => state.dms)
  const mutedFingerprints = useSettingsStore((state) => state.settings.mutedFingerprints)

  // Audit A7/E8 — the dismissal contract (Esc with focus return, outside
  // pointer-down, scroll/resize) and the focus-on-open hand live in the
  // shared `useAnchoredPopover` above since audit G8.

  // Audit A7 — menu arrows, the RoomSwitcher convention: focus walks the
  // items cyclically, wrapping at both ends. The menu div receives the
  // event bubbled from whichever item holds the focus.
  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ??
        [],
    )
    if (items.length === 0) return
    event.preventDefault()
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement)
    const nextIndex =
      currentIndex === -1
        ? event.key === 'ArrowDown'
          ? 0
          : items.length - 1
        : event.key === 'ArrowDown'
          ? (currentIndex + 1) % items.length
          : (currentIndex - 1 + items.length) % items.length
    items[nextIndex]?.focus({ preventScroll: true })
  }

  if (room === null) return null

  // Issue #22 — for a flagged peer the DM channel holds the pinned
  // first-seen fingerprint; it is what gets displayed and copied. Issue
  // #122 — normalized to the spaced 8×4 form so the tooltip and the copied
  // string match the DM header regardless of which form the transport
  // stored (the mute comparisons canonicalize either way).
  const displayedFingerprint = (peer: Peer): string | null => {
    const channel = dms[peer.id]
    const fingerprint =
      channel !== undefined && channel.keyChanged && channel.peerFingerprint !== null
        ? channel.peerFingerprint
        : peer.fingerprint
    return fingerprint === null ? null : displayFingerprint(fingerprint)
  }

  const copyFingerprint = (peer: Peer) => {
    setMenuPeerId(null)
    const fingerprint = displayedFingerprint(peer)
    if (fingerprint === null) return
    void navigator.clipboard
      ?.writeText(fingerprint)
      .then(() => {
        // Audit H2 — the copy confirms on the shared toast (the old bottom
        // paragraph is gone; the menu closed above regardless).
        showToast({ kind: 'success', message: t('dm.fingerprintCopied') })
      })
      .catch(() => {
        // Audit H2 — clipboard denied is no longer silent: the warning
        // toast says so honestly; the fingerprint remains visible in the
        // DM view.
        showToast({ kind: 'warning', message: t('common.copyFailed') })
      })
  }

  const startDm = (peer: Peer) => {
    setMenuPeerId(null)
    openDm(peer.id)
  }

  // Issue #320 (task 4, decision 1b) — the peer menu's call entries: a
  // voice or video invite to THIS room peer (peer.id IS the transport
  // peerId the engine keys sessions by). On success the DM context opens
  // too — `openDm`, the exact call `startDm` makes — so there is exactly
  // one call surface (the DM view's strip + the global inbound card), and
  // every typed refusal lands on the honest warning toast.
  const startCall = (peer: Peer, media: CallMedia) => {
    setMenuPeerId(null)
    void placeCall(peer.id, media).then((outcome) => {
      if (outcome.ok) {
        openDm(peer.id)
        return
      }
      showToast({ kind: 'warning', message: placeCallRefusalText(outcome.reason, t) })
    })
  }

  // Issue #95 — whether the peer's displayed fingerprint is on the mute
  // list (the list persists canonical form; the displayed value may carry
  // the spaced 8×4 groups).
  const isPeerMuted = (peer: Peer): boolean => {
    const fingerprint = displayedFingerprint(peer)
    return fingerprint !== null && mutedFingerprints.includes(canonicalFingerprint(fingerprint))
  }

  const applyMute = (peer: Peer) => {
    setMenuPeerId(null)
    setConfirmMutePeer(null)
    const fingerprint = displayedFingerprint(peer)
    if (fingerprint === null) return
    if (!muteFromUi(fingerprint, peer.nickname)) return
    // Audit D2 — the same undo toast the message rows show, fed by BOTH
    // paths that land here: the direct menu entry and the DM-channel
    // confirmation (its dialog stays as-is; confirming is a mute like any
    // other, so it gets the same feedback + undo). Undo unmutes by the
    // same fingerprint. The toast names the peer the way the row does
    // (the disambiguated display name). A failed mute (malformed
    // fingerprint, full list) shows no toast — nothing happened.
    showUndoToast({
      message: t('common.mutedToast', {
        nickname: disambiguatedNickname(peer.nickname, peer.id, room.peers),
      }),
      onUndo: () => {
        unmuteFromUi(fingerprint)
      },
    })
  }

  // Muting a peer with an open DM channel also ignores its future DMs
  // (phase 2 enforcement): that loss is disclosed behind a confirm.
  const requestMute = (peer: Peer) => {
    const fingerprint = displayedFingerprint(peer)
    if (fingerprint === null) return
    if (dms[peer.id] !== undefined) {
      setMenuPeerId(null)
      setConfirmMutePeer(peer)
      return
    }
    applyMute(peer)
  }

  const unmutePeer = (peer: Peer) => {
    setMenuPeerId(null)
    const fingerprint = displayedFingerprint(peer)
    if (fingerprint === null) return
    unmuteFromUi(fingerprint)
  }

  return (
    <section
      ref={sectionRef}
      aria-label={t('sidebar.peersSectionLabel')}
      className="flex flex-col gap-1"
    >
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
        {tPlural('sidebar.peerCount', room.peers.length)}
      </h2>
      {room.peers.length === 0 && (
        // Audit C7 — the same 14px helper tier as the other sidebar
        // empty-state helpers.
        <p className="text-sm text-muted">{t('sidebar.emptyPeers')}</p>
      )}
      <ul className="flex flex-col">
        {room.peers.map((peer) => {
          const displayName = disambiguatedNickname(peer.nickname, peer.id, room.peers)
          const fingerprint = displayedFingerprint(peer)
          const keyChanged = dms[peer.id]?.keyChanged === true
          return (
            <li key={peer.id} className="flex flex-col">
              <button
                type="button"
                onClick={(event) => {
                  // Audit A7 — remembered so Esc can hand the focus back to
                  // this exact trigger (deterministic even where a click
                  // leaves the button unfocused, e.g. Safari).
                  const trigger = event.currentTarget
                  triggerRef.current = trigger
                  // Audit E8/G8 — anchor the portal to THIS trigger via the
                  // shared hook (the old in-row `left-2 top-7` offsets,
                  // measured from the row's viewport position: +8 px inset,
                  // +2 px gap).
                  anchorMenuAt(trigger)
                  setMenuPeerId((current) => (current === peer.id ? null : peer.id))
                }}
                aria-expanded={menuPeerId === peer.id}
                aria-haspopup="menu"
                className={`relative flex items-center gap-1.5 truncate rounded-md px-1.5 py-1 text-left hover:bg-bg ${
                  menuPeerId === peer.id ? SELECTED_ROW_CLASSES : ''
                }`}
                // Audit A7 — the tooltip reveals what truncates: the FULL
                // nickname (the old fingerprint tooltip answered a question
                // the row never asked). The fingerprint keeps its own
                // surfaces: the DM header's verifiable display and the
                // menu's copy action below.
                title={displayName}
              >
                {/* Audit A8 — shape-coded mark, focusable so the state + ms
                    in its accessible name/title are keyboard-reachable. */}
                <LatencyMark latencyMs={peer.latencyMs} degraded={peer.degraded} focusable />
                <span className="truncate">{displayName}</span>
                {keyChanged && (
                  // Audit C8 — same keyChanged state as the menu alert:
                  // the warning glyph speaks in danger as well. Audit C1 —
                  // the ⚠ glyph is the shared WarningIcon (aria-hidden; the
                  // span's role/aria-label keep announcing the state).
                  <span
                    role="img"
                    aria-label={t('sidebar.fingerprintChangedAria')}
                    className="text-danger"
                  >
                    <WarningIcon size={12} className="inline-block align-[-1px]" />
                  </span>
                )}
              </button>
              {menuPeerId === peer.id &&
                renderInPortal(
                  <div
                    style={{ position: 'fixed', top: menuPos.top, left: menuPos.left }}
                    className="z-10"
                  >
                    <div
                      ref={menuRef}
                      role="menu"
                      aria-label={t('sidebar.peerActionsLabel', { nickname: displayName })}
                      onKeyDown={onMenuKeyDown}
                      className="flex flex-col rounded-lg border border-border-strong bg-surface p-1 text-xs shadow-elevated-md"
                    >
                      {keyChanged && (
                        // Audit C8 — security alert speaks in danger, not accent.
                        <p role="alert" className="px-2 py-1 text-danger">
                          {t('dm.keyChangedWarning')}
                        </p>
                      )}
                      {/* Audit A5 — the §10.1 menu items were ~24 px rows;
                      ACTION_AREA raises each to the 40 px floor. */}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => startDm(peer)}
                        className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
                      >
                        {t('dm.directMessageAction')}
                      </button>
                      {/* Issue #320 (task 4) — the call entries ride right
                      after "Direct message" (decision 1b): both share the
                      menu item wiring (`role="menuitem"`, ACTION_AREA), the
                      keyboard cycling walks them generically, and both open
                      the DM context on success so the call renders in its
                      one surface. */}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => startCall(peer, 'audio')}
                        className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
                      >
                        {t('call.action.voiceCall')}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => startCall(peer, 'av')}
                        className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
                      >
                        {t('call.action.videoCall')}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={fingerprint === null}
                        onClick={() => copyFingerprint(peer)}
                        className={`rounded-md px-2 py-1 text-left hover:bg-bg disabled:text-muted ${ACTION_AREA}`}
                      >
                        {t('dm.copyFingerprint')}
                      </button>
                      {isPeerMuted(peer) ? (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={fingerprint === null}
                          onClick={() => unmutePeer(peer)}
                          className={`rounded-md px-2 py-1 text-left hover:bg-bg disabled:text-muted ${ACTION_AREA}`}
                        >
                          {t('common.unmute')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={fingerprint === null}
                          onClick={() => requestMute(peer)}
                          className={`rounded-md px-2 py-1 text-left hover:bg-bg disabled:text-muted ${ACTION_AREA}`}
                        >
                          {t('common.mute')}
                        </button>
                      )}
                    </div>
                  </div>,
                )}
            </li>
          )
        })}
      </ul>

      {/* Issue #95 — muting a peer with an open DM channel discloses that its
          future DMs will be ignored too (phase 2 receive-path enforcement). */}
      <ConfirmDialog
        open={confirmMutePeer !== null}
        title={t('settings.muteDmDialogTitle')}
        body={t('settings.muteDmDialogBody')}
        confirmLabel={t('common.mute')}
        danger
        onConfirm={() => {
          if (confirmMutePeer !== null) applyMute(confirmMutePeer)
        }}
        onCancel={() => setConfirmMutePeer(null)}
      />
    </section>
  )
}
