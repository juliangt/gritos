import { useEffect, useRef, useState } from 'react'
import { RoomList } from './RoomList'
import { PeerList } from './PeerList'
import { DmList } from './DmList'
import { JoinRoomPopover } from './JoinRoomPopover'
import { useAppStore } from '../../stores/useAppStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useUiStore } from '../../stores/useUiStore'
import { renderInPortal, useAnchoredPopover } from '../../hooks/useAnchoredPopover'
import { displayFingerprint } from '../../lib/crypto/identity'
import { authorColor } from '../../lib/color'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { EllipsisIcon, GearIcon, SearchIcon } from '../common/icons'
import { BuildStamp } from '../common/BuildStamp'
import { showToast } from '../common/toastStore'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useT } from '../../i18n/index'

/**
 * The identity footer (audit E4 — the sidebar had no self-identity surface):
 * the user's own nickname on the left and a compact ⋯ trigger on the right
 * opening the small account menu (the PeerList menu pattern: closes on Esc,
 * outside clicks and after any action). Deliberately SMALL — no status line
 * and no theme/language quick actions. Its entries:
 * - `common.settings` flips the shared `useUiStore.settingsOpen` seam, so the
 *   ONE `<SettingsModal>` ChatLayout renders opens (same instance the header
 *   ⚙ opens — never a second mount).
 * - `dm.copyFingerprint` copies the OWN fingerprint in the spaced 8×4 form
 *   (`displayFingerprint`, the DmHeader/PeerList pattern) with the H2
 *   feedback contract: success toast (`dm.fingerprintCopied`) or the honest
 *   warning when the clipboard is denied (`common.copyFailed`).
 * The footer is pinned below the lists (they keep their own scroll container)
 * and rides the sidebar's padding, so the B5 drawer safe-area insets are
 * untouched. It renders only with an identity (the shell only mounts with
 * one), which also keeps identity-less standalone renders unchanged.
 * Since issue #384 a second row beneath the nickname — the BuildStamp's
 * baked version + commit (non-interactive, renders nothing when the build
 * environment had no git facts) — puts the deployed identity in the shell's
 * bottom-left corner; the drawer inherits it with the sidebar.
 */
function IdentityFooter() {
  const t = useT()
  const identity = useAppStore((state) => state.identity)
  const openSettings = useUiStore((state) => state.openSettings)
  const [menuOpen, setMenuOpen] = useState(false)
  const footerRef = useRef<HTMLElement>(null)

  // The PeerList menu's close contract: Esc and any click outside the footer.
  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    const onPointerDown = (event: MouseEvent) => {
      if (footerRef.current !== null && !footerRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [menuOpen])

  if (identity === null) return null

  const openSettingsFromMenu = () => {
    setMenuOpen(false)
    openSettings()
  }

  // Same copy pattern as PeerList/DmHeader: the displayed spaced form, the
  // shared feedback toast for success and for a denied clipboard.
  const copyOwnFingerprint = () => {
    setMenuOpen(false)
    void navigator.clipboard
      ?.writeText(displayFingerprint(identity.fingerprint))
      .then(() => {
        showToast({ kind: 'success', message: t('dm.fingerprintCopied') })
      })
      .catch(() => {
        showToast({ kind: 'warning', message: t('common.copyFailed') })
      })
  }

  const avatarInitial = Array.from(identity.nickname.trim())[0] ?? '?'

  return (
    // Issue #384 — the footer is two rows now: the flex-col wrapper keeps
    // the nickname/⋯ row intact (the menu still anchors to the `relative`
    // footer and opens upward via bottom-full) and pins the build stamp's
    // version + commit beneath it — the bottom-left corner of the shell.
    // The stamp is plain text (BuildStamp renders null with no baked
    // facts), so the row adds no focus stops and costs ~18 px of the
    // pinned footer; the lists' scroll area above absorbs it.
    <footer
      ref={footerRef}
      className="relative mt-2 flex shrink-0 flex-col gap-0.5 border-t border-border pt-2"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span
          aria-hidden="true"
          style={{ color: authorColor(identity.fingerprint) }}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-bg text-xs font-semibold uppercase"
        >
          {avatarInitial}
        </span>
        <span className="min-w-0 flex-1 truncate font-semibold">{identity.nickname}</span>
        <div className="flex shrink-0 items-center">
          <button
            type="button"
            onClick={openSettings}
            aria-label={t('common.settings')}
            title={t('common.settings')}
            className={buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
          >
            <GearIcon size={16} />
          </button>
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            aria-label={t('sidebar.accountActionsLabel')}
            title={t('sidebar.accountActionsLabel')}
            className={buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
          >
            <EllipsisIcon size={16} />
          </button>
        </div>
      </div>
      <BuildStamp />
      {menuOpen && (
        // Opens upward (the footer sits at the sidebar's bottom) with the
        // PeerList menu's floating surface: strong border + md elevation.
        <div
          role="menu"
          aria-label={t('sidebar.accountActionsLabel')}
          className="absolute bottom-full right-0 z-10 mb-1 flex flex-col rounded-lg border border-border-strong bg-surface p-1 text-xs shadow-elevated-md"
        >
          <button
            type="button"
            role="menuitem"
            onClick={openSettingsFromMenu}
            className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
          >
            {t('common.settings')}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={copyOwnFingerprint}
            className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
          >
            {t('dm.copyFingerprint')}
          </button>
        </div>
      )}
    </footer>
  )
}

/**
 * Collapsible sidebar (spec §10.1): *Activas*, *Sugeridas*, *Recientes*
 * (RF-02), [+ Unirse] popover, the *Pares* section of the active view
 * (RF-06) and the "Direct messages" channels with their unread badges
 * (RF-04). Visibility/collapse is owned by the layout (desktop persistence
 * under `gritos:ui`; mobile drawer), this component renders the content.
 * Audit E4 — a pinned identity footer (own nickname + the account menu)
 * sits below the lists: the lists keep the one scroll container, the footer
 * never scrolls away.
 */
export function Sidebar(props: {
  onRoomOpened?: () => void
  onOpenManualDm?: () => void
  onOpenContact?: () => void
  onOpenQuickSwitcher?: () => void
}) {
  const t = useT()
  const rooms = useAppStore((state) => state.rooms)
  const dms = useAppStore((state) => state.dms)
  const manualDms = useAppStore((state) => state.manualDms)
  const recentRooms = useAppStore((state) => state.recentRooms)
  const activeView = useAppStore((state) => state.activeView)
  const rememberRooms = useSettingsStore((state) => state.settings.rememberRooms)
  // Audit E10 — the Suggested disclosure's state lives in the persisted
  // settings (the C10/D15 precedent: one field inside `gritos:settings`,
  // spec §8.2's single record); the toggle is ONE setSettings write.
  const showSuggestions = useSettingsStore((state) => state.settings.showSuggestedRooms)
  const setSettings = useSettingsStore((state) => state.setSettings)
  // Issue #99 — /room on a room that may need a password (or any executor
  // path) opens this popover prefilled through the ui-store seam; the local
  // toggle keeps working as before. Either source opens the same form, and
  // either close path clears both.
  const joinPopoverName = useUiStore((state) => state.joinPopoverName)
  const closeJoinPopover = useUiStore((state) => state.closeJoinPopover)
  const { joinRoomFocused, leaveRoom } = useRoomManager()

  const [joinOpen, setJoinOpen] = useState(false)
  // Last joinByName rejection; rendered inside the open popover (issue #87),
  // so it is always set together with joinOpen and cleared on close/success.
  const [joinError, setJoinError] = useState<string | null>(null)
  // Audit E7 — the name of THAT rejected join (a suggested or recents
  // click), so a cap rejection inside the popover can offer 'Leave & join'
  // with a known target. Same lifecycle as joinError.
  const [joinAttemptName, setJoinAttemptName] = useState<string | null>(null)
  const joinFormOpen = joinOpen || joinPopoverName !== null

  const roomList = Object.values(rooms)
  // Issue #97 — room-backed and manual channels render as one list; manual
  // channels carry the manual marker icon inside DmList (§10.10).
  const dmList = [...Object.values(dms), ...Object.values(manualDms)]
  const activeRoomId =
    activeView?.kind === 'room' && rooms[activeView.id] !== undefined ? activeView.id : null
  const activeRoom = activeRoomId !== null ? rooms[activeRoomId] : null
  const activeDmPeerId = activeView?.kind === 'dm' ? activeView.peerId : null

  const openRoom = (roomId: string) => {
    useAppStore.getState().setActiveView({ kind: 'room', id: roomId })
    props.onRoomOpened?.()
  }

  const openDm = (peerId: string) => {
    // setActiveView clears the channel's unread badge (RF-04).
    useAppStore.getState().setActiveView({ kind: 'dm', peerId })
    props.onRoomOpened?.()
  }

  const joinByName = async (name: string) => {
    const { roomId, error } = await joinRoomFocused(name)
    if (error !== null) {
      setJoinError(error)
      setJoinAttemptName(name)
      setJoinOpen(true)
      return
    }
    setJoinError(null)
    setJoinAttemptName(null)
    setJoinOpen(false)
    if (roomId !== null) props.onRoomOpened?.()
  }

  /** Closes the join popover and clears everything set with it. */
  const closeJoinForm = () => {
    setJoinOpen(false)
    setJoinError(null)
    setJoinAttemptName(null)
    closeJoinPopover()
  }

  // Audit G8 — the popover no longer expands inline (that pushed the whole
  // sidebar content down): it renders through the shared anchored-popover
  // contract (the E8 peer-menu machinery, hooks/useAnchoredPopover),
  // portaled to body and floated under the + Join trigger. The trigger
  // counts as "inside" for the outside-close, so its own click toggle stays
  // the one handler for it, and Esc hands the focus back to it (A7).
  const joinTriggerRef = useRef<HTMLButtonElement>(null)
  const { popoverRef: joinPopoverRef, pos: joinPos, openAt: anchorJoinAt } = useAnchoredPopover({
    open: joinFormOpen,
    onClose: closeJoinForm,
    insideRefs: [joinTriggerRef],
    returnFocusRef: joinTriggerRef,
  })
  // Anchor on EVERY open path: the trigger click and the ui-store executor
  // seam (issue #99 opens the popover without any click to measure). The
  // anchor callback is stable, so this runs on open transitions only.
  useEffect(() => {
    if (joinFormOpen && joinTriggerRef.current !== null) anchorJoinAt(joinTriggerRef.current)
  }, [joinFormOpen, anchorJoinAt])

  return (
    // Audit E4 — the root is now a flex column (no scroll of its own): the
    // lists scroll inside `min-h-0 flex-1` while the identity footer stays
    // pinned below. Padding stays on the root, so the drawer's B5 safe-area
    // insets keep framing the whole sidebar.
    <div className="flex h-full w-64 flex-col border-r border-border bg-surface p-3 text-sm">
      {props.onOpenQuickSwitcher !== undefined && (
        <button
          type="button"
          onClick={props.onOpenQuickSwitcher}
          title={t('chat.quickSwitcherLabel')}
          className={`mb-3 w-full shrink-0 justify-between gap-2 rounded-lg border border-border bg-bg/70 px-2.5 py-1.5 text-xs text-muted hover:border-border-strong hover:text-text motion-safe:transition-colors ${ACTION_AREA}`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <SearchIcon size={15} />
            <span className="truncate">{t('sidebar.quickSearch')}</span>
          </span>
          <kbd
            aria-hidden="true"
            className="pointer-coarse:hidden hidden shrink-0 rounded border border-border bg-surface px-1.5 py-0.5 font-sans text-[10px] leading-none text-muted sm:inline"
          >
            ⌘K
          </kbd>
        </button>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <RoomList
          rooms={roomList}
          recentRooms={recentRooms}
          showRecents={rememberRooms}
          showSuggestions={showSuggestions}
          activeRoomId={activeRoomId}
          onOpenRoom={openRoom}
          onLeaveRoom={(roomId) => leaveRoom(roomId)}
          onJoinByName={(name) => void joinByName(name)}
          onToggleSuggestions={() => setSettings({ showSuggestedRooms: !showSuggestions })}
          joinTriggerRef={joinTriggerRef}
          joinExpanded={joinFormOpen}
          onToggleJoin={() => setJoinOpen((open) => !open)}
        />

        {joinFormOpen &&
          // Audit G8 — portaled to body, fixed under the trigger (the E8
          // anchor discipline shared with the peer menu): opening it can
          // no longer push the sidebar content down, and no sidebar scroll
          // container can clip it. The wrapper is the sidebar's inner
          // width (w-64 minus its padding) so the form keeps its size.
          renderInPortal(
            <div
              ref={joinPopoverRef}
              style={{ position: 'fixed', top: joinPos.top, left: joinPos.left }}
              className="z-10 w-[232px]"
            >
              <JoinRoomPopover
                // Issue #87: a rejected joinByName (e.g. the RF-02 cap) surfaces
                // inside this popover; onJoined/onDismiss clear it with it.
                // Issue #99: an executor request prefills the name.
                // Audit E7: the rejected join's name rides along, so a cap
                // rejection can offer 'Leave & join' with a known target.
                initialName={joinPopoverName ?? undefined}
                managerError={joinError}
                attemptedName={joinAttemptName ?? undefined}
                onJoined={() => {
                  closeJoinForm()
                  props.onRoomOpened?.()
                }}
                onDismiss={closeJoinForm}
              />
            </div>,
          )}

        {/* Issue #343 — the peer menu's view-opening actions (Direct message,
            Voice/Video call success) ride the SAME drawer-close seam the
            room/DM rows and the join popover fire (`onRoomOpened`): in the
            compact shell ChatLayout closes the drawer with it, so the DM
            view + call strip are not left underneath the z-30 overlay.
            Non-navigating entries (Copy fingerprint, Mute/Unmute) never call
            it, and the desktop persistent aside is untouched — the callback
            only flips the drawer state, which exists in the compact shell
            alone. */}
        <PeerList room={activeRoom} onViewOpened={props.onRoomOpened} />

        <DmList
          channels={dmList}
          activePeerId={activeDmPeerId}
          onOpenDm={openDm}
          onOpenInvite={props.onOpenManualDm}
          onOpenContact={props.onOpenContact}
        />
      </div>

      <IdentityFooter />
    </div>
  )
}
