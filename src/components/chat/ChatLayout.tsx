import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Sidebar } from '../sidebar/Sidebar'
import { PeerList } from '../sidebar/PeerList'
import { ChatHeader } from './ChatHeader'
import { MessageFeed } from './MessageFeed'
import { TypingBar } from './TypingBar'
import { ChatInput } from './ChatInput'
import { FileTransferCards } from './FileTransferCards'
import { BoardPanel } from '../board/BoardCanvas'
import { NetworkErrorBanner } from './NetworkErrorBanner'
import { IceBlockedBanner } from './IceBlockedBanner'
import { DirectModeBanner } from './DirectModeBanner'
import { RoomModeMismatchBanner } from './RoomModeMismatchBanner'
import { LinkedPublicJoinBanner } from './LinkedPublicJoinBanner'
import { SameNameTwinBanner } from './SameNameTwinBanner'
import { JoinRoomPopover } from '../sidebar/JoinRoomPopover'
import { DmHeader } from '../dm/DmHeader'
import { ManualDmWizard } from '../dm/ManualDmWizard'
import { ContactFlow } from '../dm/ContactFlow'
import { KnockConsentCards } from '../dm/KnockConsentCards'
import { InboundCallCard } from '../call/InboundCallCard'
import { CallBar } from '../call/CallBar'
import { CallOverlay } from '../call/CallOverlay'
import { callTargetForChannel } from '../call/callPeer'
import { ReturnToCallChip } from '../call/ReturnToCallChip'
import { RoomCallBar } from '../call/RoomCallBar'
import { SlashHelpModal } from './SlashHelpModal'
import { QuickSwitcher } from './QuickSwitcher'
import { SettingsModal } from '../settings/SettingsModal'
import { ConfirmDialog } from '../common/ConfirmDialog'
import { Modal } from '../common/Modal'
import { SetupLinkDisclosure } from '../common/SetupLinkDisclosure'
import { BrandMark } from '../common/BrandMark'
import { Spinner } from '../common/Spinner'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon, EyeIcon, EyeOffIcon } from '../common/icons'
import { useAppStore, type Room } from '../../stores/useAppStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useUiStore } from '../../stores/useUiStore'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { useLatency } from '../../hooks/useLatency'
import { useTransportSample } from '../../hooks/useTransportSample'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useExpirySweep } from '../../hooks/useExpirySweep'
import { useFileTransfers } from '../../hooks/useFileTransfers'
import { useRoomShare } from '../../hooks/useRoomShare'
import { useNotifications } from '../../hooks/useNotifications'
import { useFileTransferUnread } from '../../hooks/useFileTransferUnread'
import { useT } from '../../i18n/index'
import {
  clearRoomHash,
  parseContactHash,
  parseRoomHash,
  type ParsedRoomHash,
} from '../../lib/shareLinks'
import {
  parseSetupHash,
  setupPayloadToSettingsPatch,
  type SetupPayload,
} from '../../lib/setupLinks'
import {
  joinRoom,
  leaveRoom,
  requestHistory,
  answerHistoryRequest,
  isDmGateSessionContact,
} from '../../lib/p2p/roomManager'
import { canonicalFingerprint } from '../../lib/crypto/dm'
import { panicWipe } from '../../lib/panic'
import { dmFeedLabel } from '../../lib/feed'
import { disambiguatedNickname } from '../../lib/nickname'
import {
  SUGGESTED_ROOMS,
  roomModeBadge,
  sealedWrongPassphraseHintVisible,
  switcherEntries,
} from '../../lib/rooms'

/**
 * Spec §10.1 — when this matches, the sidebar becomes an overlay drawer.
 * Audit B8: a single width breakpoint handed landscape phones (e.g. 844×390)
 * the desktop layout — a persistent 256 px sidebar on a 390 px-tall screen.
 * The drawer now applies when the viewport is EITHER narrow OR short (one
 * comma-separated query, so `useMediaQuery` stays a single subscription).
 * 960 px is the audit's suggested width ceiling — every phone and portrait
 * tablet falls under it while it stays below Tailwind's 1024 px `lg` tier,
 * leaving the desktop shell a real window; 500 px of height covers every
 * landscape-phone height plus half-screened desktop windows. Desktop
 * (≥961 px wide AND ≥501 px tall) renders the unchanged persistent aside.
 */
const MOBILE_QUERY = '(max-width: 960px), (max-height: 500px)'

/** Invisible mount that runs the RF-06 ping/pong loop of ONE active room. */
function RoomLatencyLoop(props: { roomId: string }) {
  useLatency(props.roomId)
  return null
}

/**
 * Invisible mount that samples ONE room's transport paths (issue #295,
 * R6/R7): read-only `getStats()` polling through the roomManager seam,
 * feeding the header's transport suffix and the dot's per-peer detail.
 */
function RoomTransportSample(props: { roomId: string }) {
  useTransportSample(props.roomId)
  return null
}

/**
 * Audit E9 — the no-active-room state had no action: a bare hint pointed at
 * the sidebar and mentioned the Ctrl/Cmd+B shortcut, meaningless on touch.
 * It is now a small centered D11-style block — one muted line, ONE primary
 * «Join a room» CTA and the sidebar's suggested rooms (the SAME
 * SUGGESTED_ROOMS constant RoomList renders, minus already-active rooms)
 * as secondary buttons that join directly through the manager seam the
 * sidebar's suggestion rows fire (`joinRoomFocused`, which also focuses the
 * room — the first success unmounts this whole block). Audit C9 crowns the
 * block with the shared BrandMark (40 px, decorative): the brand's own
 * surface when the app has nothing to show yet.
 *
 * The join affordance is an INLINE `JoinRoomPopover` mount, not a pointer
 * at the sidebar's instance: the popover is self-contained (own local
 * state, own `joinRoomFocused` call), so a second instance cannot fight
 * the sidebar's, and it works whatever the sidebar is doing — collapsed on
 * desktop or drawer closed on mobile. A rejected suggested join reuses the
 * sidebar's issue-#87 pattern: the popover opens showing the manager
 * message on its alert line.
 */
function NoRoomEmptyState() {
  const t = useT()
  const rooms = useAppStore((state) => state.rooms)
  const { joinRoomFocused } = useRoomManager()
  const [joinOpen, setJoinOpen] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)
  // RoomList's filter: already-active suggestions don't render.
  const activeNames = new Set(Object.values(rooms).map((room) => room.name))
  const suggested = SUGGESTED_ROOMS.filter((name) => !activeNames.has(name))

  const joinByName = async (name: string) => {
    const { error } = await joinRoomFocused(name)
    if (error !== null) {
      setJoinError(error)
      setJoinOpen(true)
      return
    }
    setJoinError(null)
    setJoinOpen(false)
  }

  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
      {/* Audit C9 — the decorative brand mark above the hint: aria-hidden
          (the hint already names the app's state), 40 px per the audit's
          32–48 px window, centered by the block's own flex column. */}
      <BrandMark size={40} />
      <p className="max-w-sm text-sm leading-relaxed text-muted">{t('chat.noActiveRoomHint')}</p>
      {/* The D11 CTA row's exact vocabulary: shared variants + the ≥40 px
          ACTION_AREA hit floor (audits A5/C4), wrapping on narrow screens. */}
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => setJoinOpen((open) => !open)}
          aria-expanded={joinOpen}
          className={buttonStyle('primary', 'px-4 py-1.5 text-xs') + ` ${ACTION_AREA}`}
        >
          {t('chat.noActiveRoomJoinCta')}
        </button>
        {suggested.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => void joinByName(name)}
            className={
              buttonStyle('secondary', 'rounded-full px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`
            }
          >
            #{name}
          </button>
        ))}
      </div>
      {joinOpen && (
        // Same width cap as the issue-#41 password-recovery mount: the
        // popover keeps one size everywhere it renders.
        <div className="w-full max-w-xs">
          <JoinRoomPopover
            managerError={joinError}
            onJoined={() => {
              setJoinOpen(false)
              setJoinError(null)
            }}
            onDismiss={() => {
              setJoinOpen(false)
              setJoinError(null)
            }}
          />
        </div>
      )}
    </main>
  )
}

/**
 * Issue #294 — the sealed deep-link passphrase prompt, rendered INSTEAD of
 * any join while a flagged (`&s=1`) share link is pending: the room's
 * swarm is public by design, so the passphrase must be collected BEFORE the
 * manager ever dials — a flagged-link recipient never joins unreadable by
 * accident (strictly better than the password room's deep link, which
 * joins an empty swarm and only then offers the recovery form). The
 * passphrase row reuses the password-room keys verbatim
 * (sidebar.roomPasswordAria/Placeholder, the show/hide eye); an empty
 * passphrase refuses the join with the reused `settings.emptyRoomPassword`
 * inline error; the typed passphrase goes out as the manager's options
 * object (`{ mode: 'sealed', passphrase }`) and never touches the URL,
 * storage or a log (RF-05). A manager rejection (cap, invalid name)
 * surfaces on the same alert line — the D17 busy idiom covers the one
 * PBKDF2 pass. Dismissing the prompt joins nothing: the shell stays where
 * it was.
 */
function SealedJoinPrompt(props: {
  /** The RF-02-normalized room name parsed from the (already consumed) hash. */
  name: string
  onJoined: (roomId: string) => void
  onDismiss: () => void
}) {
  const t = useT()
  const [passphrase, setPassphrase] = useState('')
  const [showPassphrase, setShowPassphrase] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { joinRoomFocused } = useRoomManager()

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    if (passphrase === '') {
      setError(t('settings.emptyRoomPassword'))
      return
    }
    setBusy(true)
    const { roomId, error: joinError } = await joinRoomFocused(props.name, {
      mode: 'sealed',
      passphrase,
    })
    setBusy(false)
    if (joinError !== null) {
      setError(joinError)
      return
    }
    if (roomId !== null) props.onJoined(roomId)
  }

  return (
    <section
      aria-label={t('sidebar.sealedRoomLabel')}
      className="flex flex-col items-center gap-2 border-b border-border bg-surface px-3 py-3"
    >
      <p className="max-w-md text-center text-xs text-muted">{t('chat.sealedDeepLinkPrompt')}</p>
      <div className="w-full max-w-xs">
        <form
          aria-label={t('chat.joinWithPasswordLabel')}
          onSubmit={(event) => void submit(event)}
          className="flex flex-col gap-2 rounded-lg border border-border-strong bg-surface p-2 shadow-elevated-md"
        >
          {/* The reused password row (the popover's G8 recipe): the field
              plus the show/hide eye, accessible names stating the ACTION. */}
          <div className="flex min-h-10 items-center gap-1">
            <input
              aria-label={t('sidebar.roomPasswordAria')}
              autoFocus
              type={showPassphrase ? 'text' : 'password'}
              placeholder={t('sidebar.roomPasswordPlaceholder')}
              spellCheck={false}
              value={passphrase}
              onChange={(event) => {
                setPassphrase(event.target.value)
                setError(null)
              }}
              className="min-w-0 flex-1 rounded-md border border-border-strong bg-bg px-2 py-1.5 text-sm focus:border-accent"
            />
            <button
              type="button"
              onClick={() => setShowPassphrase((shown) => !shown)}
              aria-label={
                showPassphrase ? t('sidebar.hidePasswordAria') : t('sidebar.showPasswordAria')
              }
              title={
                showPassphrase ? t('sidebar.hidePasswordAria') : t('sidebar.showPasswordAria')
              }
              className={buttonStyle('ghost', 'px-1.5 text-muted hover:text-text') + ` ${HIT_AREA}`}
            >
              {showPassphrase ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
            </button>
          </div>
          {error !== null && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={busy}
              className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
            >
              {busy ? (
                <span className="flex items-center gap-1.5">
                  <Spinner className="h-3 w-3 shrink-0 border-current" />
                  {t('common.joining')}
                </span>
              ) : (
                t('common.join')
              )}
            </button>
            <button
              type="button"
              onClick={props.onDismiss}
              className={buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
            >
              {t('common.cancel')}
            </button>
          </div>
        </form>
      </div>
    </section>
  )
}

/**
 * Issue #294 — the dismissible wrong-passphrase hint for a sealed room:
 * the join succeeded (the swarm is public by design), peers are visible and
 * their sealed rows keep rendering as placeholders — the calm inline hint
 * says the passphrase is not opening the messages and points at re-entering
 * it. It NEVER blocks the composer and never produces an error state (a
 * `role="status"` polite strip, not an alert). Visibility is the shared
 * `sealedWrongPassphraseHintVisible` predicate (placeholder-dominated feed
 * + peers present, derived from store state); the dismissal is this
 * component's own memory-only state, reset by the mount key (the active
 * room's id) whenever the user switches rooms.
 */
function SealedPassphraseHint(props: { room: Room }) {
  const t = useT()
  const [dismissed, setDismissed] = useState(false)
  if (dismissed || !sealedWrongPassphraseHintVisible(props.room)) return null
  return (
    <div
      role="status"
      className="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5"
    >
      <p className="min-w-0 flex-1 text-xs text-muted">{t('chat.sealedWrongPassphraseHint')}</p>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label={t('common.dismissNotice')}
        title={t('common.dismissNotice')}
        className={buttonStyle('ghost', 'px-1.5 text-muted hover:text-text') + ` ${HIT_AREA}`}
      >
        <CloseIcon size={16} />
      </button>
    </div>
  )
}

/**
 * Issue #347 (task 3) — the asker-feedback clock for an accepted history
 * ask: how long the transient asking line waits for a recovered row before
 * it honestly reports the silence (a purely local timer — the §7.1 wire
 * format and the 1/min ask budget are untouched), and how long that honest
 * outcome lingers before it clears, the shared toast discipline
 * (toastStore's ~5 s). The record itself lives in the room store state
 * (`Room.historyAskFeedback`); these constants are this shell's policy.
 */
const HISTORY_ASK_FEEDBACK_TIMEOUT_MS = 10_000
const HISTORY_ASK_OUTCOME_CLEAR_MS = 5_000

/**
 * Chat shell (spec §10.1): collapsible sidebar (persisted collapse state
 * under `gritos:ui`, Ctrl/Cmd+B shortcut, overlay drawer on narrow/short
 * viewports) around
 * the main area — header, feed, typing bar and composer. The active view is
 * either a room or a 1:1 DM (RF-04): the DM view reuses the same feed,
 * typing bar and composer with the fingerprint header. Switching views
 * never touches the room connections (RF-02). Audit E3 — the keyboard-first
 * navigation layer lives here too: Ctrl/Cmd+K opens the quick switcher and
 * Alt+↑/↓ cycles the active rooms, both registered on the same window
 * keydown as the Ctrl/Cmd+B toggle.
 */
export function ChatLayout() {
  // Issue #119 — locale subscription: every rendered string resolves through
  // `t` (live snapshot), so a language switch re-renders the layout.
  const t = useT()
  const isMobile = useMediaQuery(MOBILE_QUERY)
  // Issue #103 phase 4 — the §12.4 transfer records drive the consent/
  // progress cards; the engine's module map stays the only owner (memory-
  // only, no store), this is purely the reactive view onto it.
  const fileTransfers = useFileTransfers()
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed)
  const toggleSidebar = useUiStore((state) => state.toggleSidebar)
  // Issue #99 — slash-command seams: the /help overlay, the /clear
  // confirmation and the password-recovery offer armed by a /room join.
  // All session-only ui-store fields (never persisted).
  const helpOpen = useUiStore((state) => state.helpOpen)
  const closeHelp = useUiStore((state) => state.closeHelp)
  const clearFeedOpen = useUiStore((state) => state.clearFeedOpen)
  const cancelClearFeed = useUiStore((state) => state.cancelClearFeed)
  const slashRecoveryRoom = useUiStore((state) => state.recoveryRoom)
  const clearPasswordRecovery = useUiStore((state) => state.clearPasswordRecovery)
  // Issue #386 (task 4, GAP B) — the name-only linked join's disclosure
  // seam (see the store field): armed by every unflagged '#room' join on
  // both entry screens, read here for the banner and the form offer.
  const linkedPublicJoin = useUiStore((state) => state.linkedPublicJoin)
  const armLinkedPublicJoin = useUiStore((state) => state.armLinkedPublicJoin)
  const clearLinkedPublicJoin = useUiStore((state) => state.clearLinkedPublicJoin)
  // Issue #396 (task 2) — the same-name coexistence seam (see the store
  // field): armed by the shared joinRoomFocused seam when a keyed join
  // overlapped an active public room of the same name, read here for the
  // banner; the leave/dismiss actions clear it (one-shot per overlap).
  const sameNamePublicTwin = useUiStore((state) => state.sameNamePublicTwin)
  const clearSameNamePublicTwin = useUiStore((state) => state.clearSameNamePublicTwin)
  // Audit E4 — THE one settings modal (RF-07) for the whole shell: the
  // ChatHeader/DmHeader ⚙ and the sidebar identity footer's menu all flip
  // the same session-only `settingsOpen` seam, and this top-level instance
  // renders it no matter which view is active (the sidebar footer must work
  // in the DM view too, where ChatHeader is not mounted).
  const settingsOpen = useUiStore((state) => state.settingsOpen)
  const closeSettings = useUiStore((state) => state.closeSettings)
  // Issue #394 (task 1) — the panic wipe's DOUBLE-confirm chain, lifted out
  // of PrivacyTab (see the store field): the Settings button and task 2's
  // hotkey are two doors to the same ritual, and this root renders THE one
  // dialog pair for the whole shell (the audit E4 discipline).
  const panicStage = useUiStore((state) => state.panicStage)
  const advancePanicConfirm = useUiStore((state) => state.advancePanicConfirm)
  const cancelPanicConfirm = useUiStore((state) => state.cancelPanicConfirm)
  const resetPanicConfirm = useUiStore((state) => state.resetPanicConfirm)
  const activeView = useAppStore((state) => state.activeView)
  const rooms = useAppStore((state) => state.rooms)
  const dms = useAppStore((state) => state.dms)
  const manualDms = useAppStore((state) => state.manualDms)
  const [drawerOpen, setDrawerOpen] = useState(false)
  // Issue #425 (task 5) — contextual right-hand Participants panel (desktop)
  // / slide-over drawer (mobile) for the active room's peer list.
  const [participantsOpen, setParticipantsOpen] = useState(false)
  // Issue #97 — the manual-DM wizard is layout-level state: both entry
  // points (sidebar "+ Invite", tracker-error banner shortcut) flip it
  // and the modal renders once, over everything.
  const [manualWizardOpen, setManualWizardOpen] = useState(false)
  // Audit E3 — the Ctrl/Cmd+K quick switcher is layout-level state like the
  // wizard: one session-only flag, the modal renders once, over everything.
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false)
  // Issue #105 — the contact flow is layout-level state like the wizard:
  // the sidebar «+ contact» entry opens it, and a `#contact=<fp>` deep
  // link opens it prefilled with the linked fingerprint. The linked fp is
  // read ONCE in this lazy initializer (the OnboardingScreen linked-room
  // precedent) — an invalid fp routes nothing, ignored at log level. The
  // flow works with the channel off too: the knock attempt surfaces the
  // honest typed 'signal-off' line pointing at the Privacy toggle.
  const [contactFlow, setContactFlow] = useState<{ open: boolean; prefill: string | null }>(() => {
    const fp = parseContactHash(window.location.hash)
    return fp === null ? { open: false, prefill: null } : { open: true, prefill: fp }
  })
  // The linked hash is consumed up front (a reload must never re-trigger
  // the flow); this is an external-URL update, never React state.
  useEffect(() => {
    if (contactFlow.open) clearRoomHash()
  }, [contactFlow.open])
  // Issue #300 (§12.7) — the drawing board panel: the open flag rides WITH
  // the conversation key, so a switch resets it without an effect (a stale
  // key simply reads closed). The panel mounts inside the view branches,
  // keyed per conversation, so a switch remounts it too.
  const [boardState, setBoardState] = useState<{ key: string; open: boolean }>({
    key: '',
    open: false,
  })
  const conversationKey =
    activeView?.kind === 'room'
      ? `room:${activeView.id}`
      : activeView?.kind === 'dm'
        ? `dm:${activeView.peerId}`
        : null
  const boardOpen = conversationKey !== null && boardState.key === conversationKey && boardState.open
  const toggleBoard = (): void => {
    if (conversationKey === null) return
    setBoardState({ key: conversationKey, open: !(boardState.key === conversationKey && boardState.open) })
  }
  // The opt-in drives the contact surface's visibility; the flow itself is
  // closed when the channel turns off mid-flow (its knock could never
  // resolve with the swarm gone).
  const globalDm = useSettingsStore((state) => state.settings.globalDm)
  // Issue #41 — name of the room this session entered through a '#room'
  // deep link, kept only to offer the password join form when that room
  // cannot find peers (linked password rooms are indistinguishable from
  // nonexistent ones until then, RF-05).
  const [linkedRoomName, setLinkedRoomName] = useState<string | null>(null)
  // Issue #279 (task 3) — setup deep links (`#setup=<b64>` or
  // `#room=<name>&setup=<b64>`): parsed ONCE on mount into state so the
  // confirm-to-apply modal renders BEFORE any automatic boot join dials the
  // network. The hash is consumed immediately in the effect below so a reload
  // never re-asks or re-applies. When absent (or invalid/hostile),
  // `pendingSetup` is null and every existing boot path runs untouched.
  const [pendingSetup, setPendingSetup] = useState<SetupPayload | null>(() =>
    parseSetupHash(window.location.hash),
  )
  const [pendingSetupRoom, setPendingSetupRoom] = useState<ParsedRoomHash | null>(() =>
    pendingSetup !== null ? parseRoomHash(window.location.hash) : null,
  )
  const deferredBootForSetupRef = useRef(pendingSetup !== null)
  const setupResolvedRef = useRef(false)
  useEffect(() => {
    if (deferredBootForSetupRef.current) clearRoomHash()
  }, [])
  // Issue #294 — a flagged (`&s=1`) deep link parks here instead of
  // joining: the sealed prompt collects the passphrase BEFORE any manager
  // call (see SealedJoinPrompt). Read ONCE in this lazy initializer (the
  // contactFlow/linkedRoom precedent — no setState inside the boot effect),
  // guarded like the join effect below: outside a secure context a flagged
  // link routes nothing. The hash consumption stays in the boot effect, so
  // a reload never re-triggers the flow.
  const [sealedPrompt, setSealedPrompt] = useState<{ name: string } | null>(() => {
    if (!window.isSecureContext) return null
    if (pendingSetup !== null) return null
    const linked = parseRoomHash(window.location.hash)
    return linked !== null && linked.sealed ? { name: linked.name } : null
  })

  // Issue #279 (task 3) — explicit resolution of a pending setup link modal.
  // Settings are NEVER written unless `apply` is true (explicit Apply click);
  // both Apply and Not now (or Esc/backdrop) then execute any deferred
  // companion room / sealed prompt / auto-join lobby boot step over whichever
  // settings are active.
  const resolveSetup = (apply: boolean): void => {
    if (pendingSetup === null || setupResolvedRef.current) return
    setupResolvedRef.current = true
    if (apply) {
      useSettingsStore.getState().setSettings(setupPayloadToSettingsPatch(pendingSetup))
    }
    const companionRoom = pendingSetupRoom
    setPendingSetup(null)
    setPendingSetupRoom(null)

    if (!window.isSecureContext) return
    if (companionRoom !== null && companionRoom.sealed) {
      setSealedPrompt({ name: companionRoom.name })
      return
    }
    if (useSettingsStore.getState().settings.autoJoinLobby && companionRoom?.name !== 'lobby') {
      void joinRoom('lobby')
        .then((connection) => {
          if (useAppStore.getState().activeView === null) {
            useAppStore.getState().setActiveView({ kind: 'room', id: connection.roomId })
          }
        })
        .catch(() => {
          // Cap reached or invalid name: nothing to auto-join; the sidebar
          // remains available.
        })
    }
    if (companionRoom !== null) {
      void joinRoom(companionRoom.name)
        .then((connection) => {
          setLinkedRoomName(companionRoom.name)
          // Issue #386 (task 4) — GAP B: the setup companion room is
          // inherently name-only (a companion `&s=1` routes to the sealed
          // prompt above, never here), so this join too may have landed in
          // the public branch of a room the sender meant as private: arm
          // the disclosure with the rest of the linked-join bookkeeping.
          armLinkedPublicJoin(companionRoom.name)
          useAppStore.getState().setActiveView({ kind: 'room', id: connection.roomId })
        })
        .catch(() => {
          // Cap reached or invalid name: nothing to auto-join; the sidebar
          // remains available.
        })
    }
  }

  const applySetup = (): void => resolveSetup(true)
  const dismissSetup = (): void => resolveSetup(false)

  useNotifications()
  // Audit G6 (issue #271) — offers landing in a non-active conversation
  // raise that conversation's unread badge (one seam subscription at this
  // level; the per-view cards hook instances must not multiply it).
  useFileTransferUnread()

  // Issue #96 — one session-wide 1 s tick expires TTL messages from every
  // room and DM feed (DM channels outlive rooms, so this is app-scoped).
  useExpirySweep()

  // RF-01/RF-07 — auto-join #lobby on start when the setting is on. The
  // manager dedups concurrent/in-flight joins (StrictMode, onboarding race).
  // Outside a secure context (plain HTTP on a LAN IP) Web Crypto is
  // unavailable and every join would reject: skip the attempt entirely —
  // NetworkErrorBanner explains why (issue #43).
  useEffect(() => {
    if (deferredBootForSetupRef.current) return
    if (!window.isSecureContext) return
    if (!useSettingsStore.getState().settings.autoJoinLobby) return
    void joinRoom('lobby')
      .then((connection) => {
        if (useAppStore.getState().activeView === null) {
          useAppStore.getState().setActiveView({ kind: 'room', id: connection.roomId })
        }
      })
      .catch(() => {
        // Cap reached or invalid name: nothing to auto-join; the sidebar
        // remains available.
      })
  }, [])

  // Issue #41 — '#room=<name>' deep links: the linked room is the
  // destination, so it joins on boot and takes the focus even when the
  // lobby auto-join above also runs. The hash is consumed up front (a
  // reload must never re-trigger the join) and never carries the password
  // (RF-05); a failed join (cap, invalid name) degrades to the current
  // behavior — the sidebar remains available.
  // Issue #294 — a SEALED-flagged link (`&s=1`) never auto-joins: the
  // prompt was armed by the `sealedPrompt` initializer above, so this
  // effect only consumes the hash and stands down on the flagged branch.
  // Deliberately no `linkedRoomName` arming on the sealed path either —
  // the #41 recovery form is the password-room flow, while a sealed room's
  // unreadable state speaks through the wrong-passphrase hint.
  // Issue #386 (task 4) — every UNFLAGGED join here is name-only (the
  // password never rides the URL, RF-05), so it may have landed in the
  // public branch of a room the sender meant as private: the successful
  // join arms the `linkedPublicJoin` disclosure seam alongside
  // `linkedRoomName` (a populated public namesake must be disclosed, not
  // silently trusted).
  useEffect(() => {
    if (deferredBootForSetupRef.current) return
    if (!window.isSecureContext) return
    const linked = parseRoomHash(window.location.hash)
    clearRoomHash()
    if (linked === null) return
    if (linked.sealed) return
    void joinRoom(linked.name)
      .then((connection) => {
        setLinkedRoomName(linked.name)
        // The getState() form of the sibling setActiveView call: this boot
        // effect runs once, so it reads the store seam directly instead of
        // widening the deps with the (stable) action.
        useUiStore.getState().armLinkedPublicJoin(linked.name)
        useAppStore.getState().setActiveView({ kind: 'room', id: connection.roomId })
      })
      .catch(() => {
        // Cap reached or invalid name: nothing to auto-join; the sidebar
        // remains available.
      })
  }, [])

  // Issue #105 — toggle off MID-FLOW: the «+ Contacto» entry hides (the
  // DmList reads the setting), the consent cards clear (their component
  // remounts through the key below) and an open contact dialog closes —
  // with the swarm gone its knock could never resolve. Only a true→false
  // TRANSITION closes the dialog: a deep link may open the flow while the
  // setting is still off, and that must not be undone on mount.
  const prevGlobalDmRef = useRef(globalDm)
  useEffect(() => {
    const wasOn = prevGlobalDmRef.current
    prevGlobalDmRef.current = globalDm
    if (wasOn && !globalDm) setContactFlow({ open: false, prefill: null })
  }, [globalDm])

  // Audit E3 — the shell's keyboard shortcuts, one window keydown:
  // - Ctrl/Cmd+B toggles the sidebar (§10.1): collapse on desktop, drawer
  //   on mobile.
  // - Ctrl/Cmd+K opens the quick switcher. Safe to handle anywhere (no
  //   input guard): with both modifiers held it cannot be ordinary typing,
  //   and once the modal is open it owns the follow-up keys through its own
  //   focus trap. Ctrl/Cmd+K is the quick-switcher convention elsewhere
  //   (editors, Slack, GitHub), so preventDefault keeps the browser from
  //   eating it (Chrome focuses the address bar, for one).
  // - Alt+↑/↓ cycles the active ROOMS in `switcherEntries` order, wrapping
  //   at both ends. Rooms only, by decision: cycling is about "the place I
  //   was reading" and unread rooms are exactly what it should surface,
  //   while DM channels are people — jumping into one unrequested reads as
  //   an interruption, and they are one Ctrl/Cmd+K away (the switcher lists
  //   both). Skipped while the event target is an input/textarea/select
  //   (or contentEditable): the composer owns plain and shifted arrows
  //   there, and Alt+arrows never hijack text entry.
  // - Ctrl/Cmd+Shift+P opens the panic wipe's DOUBLE-confirmation chain
  //   (issue #394, task 2): P for panic — the same ritual the Privacy
  //   tab's button arms through the shared `panicStage` seam, now one
  //   keystroke away from anywhere. The safety property: the hotkey only
  //   OPENS the first confirm — the wipe itself still requires BOTH
  //   explicit confirmations — so it is a shortcut to the ritual, never a
  //   replacement. No input guard (same reasoning as Ctrl/Cmd+K): with
  //   Ctrl/Cmd+Shift held, P cannot be ordinary typing, and preventDefault
  //   keeps the browser from eating the combo (Firefox maps it to the
  //   private window). The branch sits AFTER the existing ones so B/K and
  //   the Alt-cycling behavior is untouched: both of those exclude shift
  //   (and the arrows exclude Ctrl/Cmd), so nothing above can shadow the
  //   combo.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'b'
      ) {
        event.preventDefault()
        if (isMobile) setDrawerOpen((open) => !open)
        else toggleSidebar()
        return
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault()
        setQuickSwitcherOpen(true)
        return
      }
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.key === 'ArrowDown' || event.key === 'ArrowUp')
      ) {
        const target = event.target
        if (
          target instanceof HTMLElement &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return
        }
        event.preventDefault()
        const state = useAppStore.getState()
        const rooms = switcherEntries(state).rooms
        if (rooms.length === 0) return
        const activeRoomId = state.activeView?.kind === 'room' ? state.activeView.id : null
        const currentIndex =
          activeRoomId === null ? -1 : rooms.findIndex((room) => room.id === activeRoomId)
        // From no active room view, ArrowDown enters at the first room and
        // ArrowUp at the last (the header switcher's arrows do the same
        // from the trigger); otherwise cycle with wrap-around in both
        // directions.
        const nextIndex =
          currentIndex === -1
            ? event.key === 'ArrowDown'
              ? 0
              : rooms.length - 1
            : (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + rooms.length) % rooms.length
        const next = rooms[nextIndex]
        if (next === undefined) return
        state.setActiveView({ kind: 'room', id: next.id })
      }
      // Issue #394 (task 2) — Ctrl/Cmd+Shift+P arms the panic chain's first
      // confirm through the shared store seam, in the getState() form of
      // the Alt+↑/↓ sibling above: the handler's reads stay dependency-free
      // (no new effect deps). Held-key auto-repeat is dropped at the event
      // layer so holding the combo cannot spam the dialog state machine —
      // `openPanicConfirm` is already a no-op while the chain is open
      // (idempotent from any non-null stage, so a repeated tap never
      // restarts or rewinds an in-flight confirmation), but the guard makes
      // the intent explicit where the repeats arrive. The B/K branches take
      // no such guard by decision — their toggles predate this issue and
      // are pinned as-is by the audit-E3 suites; no behavior change outside
      // this issue's scope.
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === 'p'
      ) {
        event.preventDefault()
        if (event.repeat) return
        useUiStore.getState().openPanicConfirm()
        return
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isMobile, toggleSidebar])

  // RNF-05/issue #48 — the mobile drawer closes with Esc, moves the focus
  // into itself when opened and traps Tab inside (issue #48: with
  // role="dialog" aria-modal="true" the focus must never reach the chat
  // behind it); on close the focus returns to the ☰ toggle.
  const drawerVisible = isMobile && drawerOpen
  const drawerPanelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!drawerOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDrawerOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [drawerOpen])
  useFocusTrap({ open: drawerVisible, panelRef: drawerPanelRef })

  const activeRoom = activeView?.kind === 'room' ? (rooms[activeView.id] ?? null) : null
  const participantsVisible = participantsOpen && activeRoom !== null
  const participantsDrawerVisible = isMobile && participantsVisible
  const participantsPanelRef = useRef<HTMLDivElement>(null)
  useFocusTrap({
    open: participantsDrawerVisible,
    panelRef: participantsPanelRef,
    onEscape: () => setParticipantsOpen(false),
  })

  // Issue #386 (task 3) — the convergence banner's per-room dismissal set,
  // local component state like the sibling banners' internal sets, pruned
  // with their exact derived-state-during-render mold: the primitive
  // snapshot of latched room ids decides WHEN to re-prune (a dismissal
  // expires as soon as its room stops being latched — the flag is one-way
  // per record, so that happens when a fresh join recreates it or the
  // record dies on leave), and a re-latch after a fresh join re-announces.
  const modeMismatchLatchedIds = Object.values(rooms)
    .filter((room) => room.modeMismatch === true)
    .map((room) => room.id)
    .sort()
    .join(',')
  const [modeMismatchDismissal, setModeMismatchDismissal] = useState<{
    lastLatched: string
    dismissed: Set<string>
  }>(() => ({ lastLatched: modeMismatchLatchedIds, dismissed: new Set() }))
  if (modeMismatchLatchedIds !== modeMismatchDismissal.lastLatched) {
    const latched = new Set(
      modeMismatchLatchedIds === '' ? [] : modeMismatchLatchedIds.split(','),
    )
    setModeMismatchDismissal({
      lastLatched: modeMismatchLatchedIds,
      dismissed: new Set(
        [...modeMismatchDismissal.dismissed].filter((id) => latched.has(id)),
      ),
    })
  }

  // Issue #386 (task 4) — whether the recovery form was explicitly opened
  // for a room through the LinkedPublicJoinBanner's button. Keyed per room
  // id like the board strip's `{key, open}`: a switch reads the stale key
  // as closed (reset without an effect, the derived-state idiom), and the
  // banner's dismiss clears it outright. This is what makes the recovery
  // offer POPULATION-INDEPENDENT for name-only links: the day-one gate
  // below only mounts the form once the not-found heuristic exhausts
  // (error/peerlessHint), which a populated public namesake never does.
  const [linkedPublicForm, setLinkedPublicForm] = useState<{ roomId: string; open: boolean }>({
    roomId: '',
    open: false,
  })
  const linkedPublicFormOpen =
    activeRoom !== null && linkedPublicForm.open && linkedPublicForm.roomId === activeRoom.id
  // The recovery section's gate: the EXISTING day-one leg (a linked '#room'
  // name or /room recovery that exhausted the not-found heuristic) is
  // byte-identical; the banner leg ORs in the explicit open for the same
  // room — no other behavior change.
  const passwordRecoveryOpen =
    activeRoom !== null &&
    (linkedPublicFormOpen ||
      ((linkedRoomName ?? slashRecoveryRoom) === activeRoom.name &&
        (activeRoom.status === 'error' || activeRoom.peerlessHint === true)))

  // Issue #97 — a manual channel key (`manual:<fp>`) resolves from its own
  // slice; room-backed channels are looked up first (the maps are disjoint).
  const activeDm =
    activeView?.kind === 'dm'
      ? (dms[activeView.peerId] ?? manualDms[activeView.peerId] ?? null)
      : null
  // Issue #405 (task 3) — the composer's cold-target verdict, computed HERE
  // because the store subscriptions live here (the `dms`/`manualDms` slices
  // above): true only for a ROOM-BACKED channel whose peer's latest announce
  // carried the contacts-only `dmGate` bit AND whose session-contact evidence
  // (`isDmGateSessionContact`, the sender-side read of the task-2 gate's
  // facts) is empty — a send now would be dropped whole and silently by
  // their gate. Global and manual backings never reach it: their receive
  // paths never enter the gate, and their channels carry no `dmGate` mirror
  // anyway (the manual/global guard is defense in depth). The evidence read
  // is reactive: the peer's first landing message (or a knock-accept's
  // fp-keyed channel) re-renders the verdict away without a remount.
  const dmGateBlocked =
    activeDm !== null &&
    activeDm.dmGate === true &&
    activeDm.manual !== true &&
    activeDm.global !== true &&
    !isDmGateSessionContact(
      activeDm.peerId,
      activeDm.peerFingerprint === null ? null : canonicalFingerprint(activeDm.peerFingerprint),
      dms,
      manualDms,
    )
  // Audit D11 — the ONE room-share instance for the shell: ChatHeader owns
  // the QR popover it drives, and the empty room's feed CTAs (MessageFeed)
  // fire the same share/openQr handlers, so every invite affordance in a
  // room — header buttons and empty-state block — shares one seam.
  const roomShare = useRoomShare(activeRoom)

  // Issue #320 (task 4) — the DM conversation's call-strip target: the
  // TRANSPORT peerId the engine keys its sessions by (the room channel's
  // store key IS the transport id; a signal channel resolves through its
  // swarm's seam; manual channels have none → no strip). The bar renders
  // per conversation below; the overlay + the inbound card live at the
  // layout level. Issue #327 closed the v1 skip of the room view (task 3):
  // the room branch below mounts the SAME CallBar through RoomCallBar,
  // gated on the room's own peer ids + the engine's livePeerId (no
  // activeCallTarget there), and every view that does not already show the
  // controls keeps them one click away through task 2's return-to-call
  // chip mounted above the header.
  const activeCallTarget = activeDm !== null ? callTargetForChannel(activeDm) : null
  // Issue #327 (task 2) — the current room view's peer ids (the room.peers
  // rows), null when the view is not a room: the chip's visibility input
  // for `liveCallVisibleInView`'s room branch.
  const activeRoomPeerIds = activeRoom !== null ? activeRoom.peers.map((peer) => peer.id) : null

  // The DM feed reuses the room components: the remote peer rides in as a
  // one-entry peer list (mention candidates, typing bar, author colors).
  const dmPeers = useMemo(
    () =>
      activeDm === null
        ? []
        : [
            {
              id: activeDm.peerId,
              nickname: activeDm.peerNick,
              fingerprint: activeDm.peerFingerprint,
              latencyMs: null,
              degraded: false,
            },
          ],
    [activeDm],
  )

  // Issue #347 (task 3) — the asker's feedback for the ask outcome, purely
  // local (no protocol change; the 1/min ask budget untouched). The record
  // lives in the room store state (`room.historyAskFeedback`, armed by the
  // card's action below ONLY when the manager's requestHistory accepted the
  // ask — its boolean contract — so a budget-blocked repeat ask simply has
  // no line to show). Resolution needs no timer of its own: a recovered
  // delivery clears the record in the SAME store write that lands the rows
  // and bumps the recovered-separator counter (`appendRecoveredMessage`).
  // What is left to this component is the HONESTY clock: one effect
  // schedules the phase timers off the record's phase — 10 s of silence
  // swaps 'asking' for the honest outcome, the outcome clears itself after
  // the shared toast linger (the toastStore discipline). The writes go to
  // the store (an external system), never to component state; the effect's
  // cleanup cancels the pending timer on every change of its primitive
  // deps, so a room switch, a view switch to DM, a resolution or the
  // unmount all leave no stray update behind — and a leave additionally
  // drops the record with the room record itself (removeRoom). DM views
  // never arm it (there is no ask card there).
  const activeRoomId = activeRoom?.id ?? null
  const historyAskFeedbackPhase = activeRoom?.historyAskFeedback?.phase ?? null
  useEffect(() => {
    if (activeRoomId === null || historyAskFeedbackPhase === null) return
    const handle = window.setTimeout(
      () => {
        if (historyAskFeedbackPhase === 'asking') {
          useAppStore.getState().showHistoryAskOutcome(activeRoomId)
        } else {
          useAppStore.getState().clearHistoryAskFeedback(activeRoomId)
        }
      },
      historyAskFeedbackPhase === 'asking'
        ? HISTORY_ASK_FEEDBACK_TIMEOUT_MS
        : HISTORY_ASK_OUTCOME_CLEAR_MS,
    )
    return () => window.clearTimeout(handle)
  }, [activeRoomId, historyAskFeedbackPhase])

  // Compact-shell drawer-close seam: room/DM rows and the join popover close
  // the left sidebar drawer on mobile.
  const sidebar = (
    <Sidebar
      onRoomOpened={() => setDrawerOpen(false)}
      onOpenManualDm={() => setManualWizardOpen(true)}
      onOpenContact={() => setContactFlow({ open: true, prefill: null })}
      onOpenQuickSwitcher={() => setQuickSwitcherOpen(true)}
    />
  )

  // Issue #425 (task 5) — shared Participants panel content rendered in the
  // desktop right-hand aside or the mobile slide-over drawer.
  const participantsContent =
    activeRoom !== null ? (
      <>
        <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-muted">
            {t('chat.participantsPanelLabel')}
          </span>
          <button
            type="button"
            onClick={() => setParticipantsOpen(false)}
            aria-label={t('chat.participantsCloseAria')}
            title={t('chat.participantsCloseAria')}
            className={
              buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`
            }
          >
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <PeerList room={activeRoom} onViewOpened={() => setParticipantsOpen(false)} />
        </div>
      </>
    ) : null

  // Issue #102 phase 3 — the history-request card policy for the ACTIVE
  // room: offered only while the feed holds no chat rows yet (system join/
  // leave lines don't count), at least one peer can actually answer (audit
  // D10 — "Ask the room for the latest messages?" is pointless when nobody
  // is here) and not already dismissed this join. Either button dismisses
  // (memory-only, per join); [Pedir] routes through the manager's
  // requestHistory, whose per-room ask budget rate-limits repeat joins —
  // the card never asks automatically and disappears on tap.
  // Audit D10 (supersedes H1's deliberate 0-peer compromise; issue #347
  // tightens it to liveness): "can answer" means at least one NON-degraded
  // peer (`peers.some((peer) => !peer.degraded)`) — the RF-06 latency loop
  // pings every peer every 5 s and marks a peer `degraded` after 3
  // consecutive misses (~15 s, exactly the stale window in which
  // leave detection has not fired yet: a peer who closed their window, or
  // an otherwise silent one, reads as gone to a human), while an
  // idle-but-live peer still answers pings and stays non-degraded. The
  // peer list is store state this component already subscribes to, so this
  // derived condition re-evaluates on every join/leave AND every degraded
  // flip: the card hides live when the last live peer degrades and
  // (re)offers when a fresh live peer appears or a degraded one recovers.
  // The one-off latch (`historyAskDismissed`) is untouched. Consequence,
  // accepted: a tap can only happen with a peer present, so the manager's
  // parked-`hist-req` path (a request accepted while the room is still
  // searching, flushed by the first peer join) is no longer reachable
  // through this UI — the transport keeps it as the race guard for a peer
  // joining and leaving mid-flight (pinned at the manager level in
  // roomManager.test.ts).
  const offerHistoryAsk =
    activeRoom !== null &&
    !activeRoom.historyAskDismissed &&
    activeRoom.peers.some((peer) => !peer.degraded) &&
    !activeRoom.messages.some((message) => message.kind !== 'system')
  const historyAsk = offerHistoryAsk
    ? {
        onAsk: () => {
          if (activeRoom === null) return
          // Issue #347 (task 3) — the feedback line arms ONLY on an
          // accepted ask (requestHistory's boolean contract: dispatched or
          // parked, never for an unknown room or an exhausted budget — a
          // blocked repeat ask simply has no line to show). The card
          // dismisses either way, the per-join latch as before.
          if (requestHistory(activeRoom.id)) {
            useAppStore.getState().armHistoryAskFeedback(activeRoom.id)
          }
          useAppStore.getState().dismissHistoryAsk(activeRoom.id)
        },
        onDismiss: () => {
          if (activeRoom === null) return
          useAppStore.getState().dismissHistoryAsk(activeRoom.id)
        },
      }
    : undefined

  // Issue #347 (task 2) — the receiver-side consent policy for the ACTIVE
  // room: a validated `hist-req` that arrived while `shareHistory` was off
  // leaves a pending `historyShareAsk` record (replace-in-place, written by
  // the manager's consent wiring — this component only reads it), rendered
  // as the request card's sibling below the feed's top slot. The asker's
  // display name resolves from the room's peer list — the entry's announced
  // nickname (RF-06 disambiguation, the MessageItem rule) — falling back to
  // the truncated peer id for a peer whose announce has not landed. The
  // three buttons: [Share once] answers exactly this request through the
  // manager's `answerHistoryRequest` WITHOUT touching the setting;
  // [Always share] flips the Privacy tab's standing toggle AND answers;
  // [Ignore] only clears the record. Every button clears the card; nothing
  // auto-answers. The record cannot exist while the standing consent is ON
  // (the consent layer answers silently and clears stale ones), so no extra
  // visibility gate is needed here.
  const pendingShareAsk = activeRoom?.historyShareAsk
  const historyShareAsk =
    activeRoom !== null && pendingShareAsk !== undefined
      ? (() => {
          const roomId = activeRoom.id
          const { peerId, n } = pendingShareAsk
          const peer = activeRoom.peers.find((entry) => entry.id === peerId)
          const nickname = disambiguatedNickname(
            peer?.nickname ?? peerId.slice(0, 8),
            peerId,
            activeRoom.peers,
          )
          const clearAsk = () => useAppStore.getState().clearHistoryShareAsk(roomId)
          return {
            nickname,
            onShareOnce: () => {
              answerHistoryRequest(roomId, n)
              clearAsk()
            },
            onAlwaysShare: () => {
              useSettingsStore.getState().setSettings({ shareHistory: true })
              answerHistoryRequest(roomId, n)
              clearAsk()
            },
            onIgnore: clearAsk,
          }
        })()
      : undefined

  const desktopAsideVisible = !isMobile && !sidebarCollapsed

  return (
    // Audit B4 — the shell is sized to the DYNAMIC viewport: a fixed 100vh
    // height is taller than the visible viewport under mobile browser
    // chrome (collapsing/expanding toolbars), so the composer could sit
    // under the toolbar; `h-dvh` tracks the real visible height instead.
    // No 100vh fallback: dvh is Baseline (Chrome/Edge 108, Firefox 101,
    // Safari 15.4 — every browser in scope for a WebRTC + secure-context
    // app) and audit B9 already ships `max-h-[90dvh]` fallback-free. On
    // Chromium/Android the on-screen keyboard keeps shrinking this shell
    // through the `interactive-widget=resizes-content` viewport meta
    // (index.html); Firefox/Android resize by default and iOS Safari is
    // unchanged (it pans the visual viewport).
    <div className="flex h-dvh overflow-hidden">
      {/* RF-06 — latency is measured per room, not only for the focused one:
          every active room runs its own ping/pong loop. */}
      {Object.keys(rooms).map((roomId) => (
        <RoomLatencyLoop key={roomId} roomId={roomId} />
      ))}
      {/* Issue #295 — the transport sample runs per room too (read-only,
          R7): the header suffix and dot detail render from its store
          fields whether or not the room is focused. */}
      {Object.keys(rooms).map((roomId) => (
        <RoomTransportSample key={roomId} roomId={roomId} />
      ))}

      {desktopAsideVisible && <aside className="shrink-0">{sidebar}</aside>}

      {drawerVisible && (
        // Audit B5 — the drawer clears a landscape notch: the raw
        // left/right insets (pl-safe/pr-safe, index.css) pad the overlay's
        // in-flow drawer panel while the absolute backdrop still covers the
        // full screen. Both insets are 0 outside standalone/notched mode.
        <div
          className="fixed inset-0 z-30 flex pl-safe pr-safe"
          role="dialog"
          aria-modal="true"
          aria-label={t('chat.sidebarDrawerLabel')}
        >
          {/* Audit C6 — the drawer slides in (150 ms) over a fading
              backdrop. The classes only exist inside the
              `prefers-reduced-motion: no-preference` block of index.css,
              so under `reduce` the drawer opens statically. Slide-in only,
              on purpose: closing unmounts immediately (stateless, the
              focus/Esc contract above), and a slide-out would need a
              delayed-unmount state machine for one cosmetic frame. */}
          <div
            className="gritos-fade-in absolute inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <div
            ref={drawerPanelRef}
            tabIndex={-1}
            // Audit C2 — the drawer is a floating panel like a modal, so it
            // rides the lg elevation token instead of an ad-hoc Tailwind
            // shadow default. Solid `bg-surface` keeps the top bar (BrandMark
            // + ✕) opaque over the blurred backdrop and header beneath it.
            className="gritos-drawer-in relative h-full flex flex-col bg-surface shadow-elevated-lg focus:outline-none"
          >
            {/* Audit B6 — the drawer had zero close controls inside the
                panel: only the backdrop or picking a room closed it. The ✕
                rides the shared ghost style and hit-area constant, calls the
                same setState the backdrop does and, as the panel's first
                focusable, takes the focus trap's initial focus. The row sits
                above the scrolling sidebar so the control never scrolls
                away. Swipe-to-close is deliberately deferred (optional per
                the audit); this button, the backdrop, Esc and picking a
                room close the drawer today. Audit C9 — the row had room for
                a natural header: the BrandMark (20 px, aria-hidden) anchors
                the left edge while the ✕ keeps the right, so the drawer
                reads as the app's own surface. */}
            <div className="flex shrink-0 items-center justify-between border-r border-border bg-surface px-2 pt-2">
              <BrandMark size={20} className="ml-1" />
              <button
                type="button"
                aria-label={t('chat.sidebarDrawerClose')}
                onClick={() => setDrawerOpen(false)}
                className={
                  buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`
                }
              >
                <CloseIcon size={16} />
              </button>
            </div>
            {/* The wrapper bends the panel's height around the header row so
                the sidebar keeps its full-height overflow layout (B5's
                safe-area padding on the overlay above is untouched). */}
            <div className="min-h-0 flex-1">{sidebar}</div>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <NetworkErrorBanner onOpenManualDm={() => setManualWizardOpen(true)} />
        {/* Issue #295 (R3) — the blocked-diagnostic banner joins the slot
            between the red and direct-mode ones, the R3 priority rule:
            error > iceBlocked > peerless. The ice selector skips `error`
            rooms (a relay death must surface red) and the peerless state
            never renders a banner (its hint rides the status dot), so per
            room at most one of the three speaks. */}
        <IceBlockedBanner onOpenManualDm={() => setManualWizardOpen(true)} />
        {/* Issue #291 (R5) — the direct-mode peer-lost banner shares this
            slot as the red banner's calm sibling: the same "any room"
            window over the per-room `directPeerLost` latches, never the red
            vocabulary (a parked pool is a state the user chose). The fixed
            render order is the priority rule — error first, then the
            #295 blocked banner, then direct — and the latched rooms stay
            mutually exclusive per banner (NetworkErrorBanner's selector
            skips direct-latched rooms, the ice one skips `error` rooms). */}
        <DirectModeBanner />
        {/* Issue #386 (task 3) — the room-mode convergence banner: the
            ACTIVE room's own one-shot security hint (a peer of a different
            derivation branch announced itself into this swarm and was
            ignored at the app layer). Calm slot vocabulary like the ice
            banner; visibility is the room's `modeMismatch` latch minus the
            per-room dismissal set above, so a fresh join's re-latch always
            re-announces. */}
        {activeRoom !== null &&
          activeRoom.modeMismatch === true &&
          !modeMismatchDismissal.dismissed.has(activeRoom.id) && (
            <RoomModeMismatchBanner
              onDismiss={() =>
                setModeMismatchDismissal((prev) => {
                  if (prev.dismissed.has(activeRoom.id)) return prev
                  const dismissed = new Set(prev.dismissed)
                  dismissed.add(activeRoom.id)
                  return { lastLatched: prev.lastLatched, dismissed }
                })
              }
            />
          )}
        {/* Issue #386 (task 4) — GAP B's disclosure: this session entered
            the ACTIVE room through a NAME-ONLY '#room' link (the
            `linkedPublicJoin` seam), so the join ran in the public branch
            even if the sender meant a private room. The banner sits exactly
            on the room it describes (name match, the recovery section's
            own gate idiom) and states the fact plus the way out; the
            dismiss clears the store seam itself (one-shot per linked join)
            and any form-open state the button created. */}
        {activeRoom !== null &&
          linkedPublicJoin !== null &&
          activeRoom.name === linkedPublicJoin.name && (
            <LinkedPublicJoinBanner
              name={linkedPublicJoin.name}
              onOpenForm={() =>
                setLinkedPublicForm({ roomId: activeRoom.id, open: true })
              }
              onDismiss={() => {
                clearLinkedPublicJoin()
                setLinkedPublicForm({ roomId: '', open: false })
              }}
            />
          )}
        {/* Issue #396 (task 2) — the same-name coexistence hint: a KEYED join
            (password or sealed) resolved while an ACTIVE PUBLIC room of the
            same name stayed joined (the `sameNamePublicTwin` seam armed by
            the shared joinRoomFocused seam), so the sidebar holds two
            same-named rows. The banner sits exactly on the keyed room it
            describes (name match, keyed branch — the twin's public view of
            the same name never shows it, "this one" would lie there) and
            derives its last gate per render: the twin record must still
            exist in the store, so a twin left by other means (the sidebar's
            own ✕, a swap) clears the banner naturally, seam untouched. The
            [Leave] exits the PUBLIC twin through the same manager path the
            sidebar's room ✕ uses — by the seam's stored record id, so the
            right room is targeted even after navigation; the leave is
            user-initiated (never automatic) and each action retires the
            seam (one-shot per overlap). */}
        {activeRoom !== null &&
          sameNamePublicTwin !== null &&
          activeRoom.name === sameNamePublicTwin.name &&
          roomModeBadge(activeRoom) !== 'public' &&
          rooms[sameNamePublicTwin.publicRoomId] !== undefined && (
            <SameNameTwinBanner
              name={sameNamePublicTwin.name}
              mode={roomModeBadge(activeRoom) === 'sealed' ? 'sealed' : 'private'}
              onLeave={() => {
                void leaveRoom(sameNamePublicTwin.publicRoomId)
                clearSameNamePublicTwin()
              }}
              onDismiss={() => clearSameNamePublicTwin()}
            />
          )}
        {/* Issue #105 — inbound-knock consent cards: a non-blocking strip
            answerable wherever the user is; nothing renders while the
            global-DM opt-in is off (or no knocks are pending). The key
            remounts the strip on toggle flips: the manager drops every
            inbound knock on teardown, so stale cards must not resurface
            when the channel comes back. */}
        <KnockConsentCards key={globalDm ? 'global-dm-on' : 'global-dm-off'} />
        {/* Issue #320 (task 4) — the inbound-call consent card: the ring
            strip's sibling of the knock cards above, mounted OUTSIDE any
            conversation view so a ring is answerable from every view (the
            engine enforces ONE live call, so at most one card exists). It
            reads the engine snapshot itself and renders nothing while no
            ringing-in session exists. */}
        <InboundCallCard />
        {/* Issue #327 (task 2) — the return-to-call chip: the one global
            affordance for the LIVE call (the ring's own global surface is
            the inbound card just above). Renders only when the current
            view does not already show the call's controls, and its single
            activation navigates back to the strip's CallBar — or opens the
            expanded overlay when the DM cannot be opened. */}
        <ReturnToCallChip activeCallTarget={activeCallTarget} activeRoomPeerIds={activeRoomPeerIds} />
        {/* Issue #294 — the sealed deep-link prompt (see SealedJoinPrompt):
            rendered while a flagged link is pending, before any room view
            exists — joining waits for the passphrase. */}
        {sealedPrompt !== null && (
          <SealedJoinPrompt
            name={sealedPrompt.name}
            onJoined={(roomId) => {
              setSealedPrompt(null)
              useAppStore.getState().setActiveView({ kind: 'room', id: roomId })
            }}
            onDismiss={() => setSealedPrompt(null)}
          />
        )}
        {/* Issue #41 — a room entered through a share link that exhausted
            the not-found heuristic may simply need its password (RF-05:
            indistinguishable from a nonexistent room): offer the regular
            join form, prefilled, so the password can be entered. The form
            never reaches the URL or storage. Issue #99 — /room arms the
            same recovery for its name-only join (password rooms are
            undetectable from the name): the first source with a matching
            name wins, and dismissing either clears both. Issue #125 — the
            not-found state now surfaces as a peerless `searching` room over
            healthy trackers too, so the latched `peerlessHint` arms the
            same offer alongside the plain `error` status. Issue #386
            (task 4) — the LinkedPublicJoinBanner's button opens the SAME
            section for a name-only linked room regardless of its status
            (`passwordRecoveryOpen`'s OR leg): a POPULATED public namesake
            never exhausts the heuristic, so without it the banner's way
            out would lead nowhere. */}
        {activeRoom !== null && passwordRecoveryOpen && (
          <section
            aria-label={t('chat.joinWithPasswordLabel')}
            className="flex flex-col items-center gap-2 border-b border-border bg-surface px-3 py-3"
          >
            <p className="text-xs text-muted">{t('chat.passwordJoinPrompt')}</p>
            <div className="w-full max-w-xs">
              <JoinRoomPopover
                initialName={activeRoom.name}
                // Keeping the name on join lets the form come back when a
                // wrong password exhausts the heuristic again; only an
                // explicit dismiss retires the recovery offer (including
                // the #386 banner leg — the banner itself stays, so its
                // button can reopen the form).
                onDismiss={() => {
                  setLinkedRoomName(null)
                  clearPasswordRecovery()
                  setLinkedPublicForm({ roomId: '', open: false })
                }}
              />
            </div>
          </section>
        )}
        {activeDm !== null ? (
          <DmHeader
            channel={activeDm}
            onToggleSidebar={() => {
              if (isMobile) setDrawerOpen((open) => !open)
              else toggleSidebar()
            }}
            hideSettings={!isMobile && !sidebarCollapsed}
          />
        ) : (
          <ChatHeader
            room={activeRoom}
            onToggleSidebar={() => {
              if (isMobile) setDrawerOpen((open) => !open)
              else toggleSidebar()
            }}
            share={roomShare}
            // Audit E2 — the compact room switcher closes the collapsed-
            // sidebar awareness gap: only when the persistent aside is
            // hidden on DESKTOP (on mobile the ☰ opens the drawer, so the
            // B1 header rows stay untouched and the trigger never renders).
            showSwitcher={!isMobile && sidebarCollapsed}
            hideSettings={!isMobile && !sidebarCollapsed}
            participantsOpen={participantsVisible}
            onToggleParticipants={() => setParticipantsOpen((open) => !open)}
          />
        )}
        {activeDm !== null ? (
          <>
            <MessageFeed
              key={`dm:${activeDm.peerId}`}
              messages={activeDm.messages}
              peers={dmPeers}
              fifoTrimmed={false}
              expiredCount={activeDm.expiredCount}
              recoveredCount={0}
              // Audit D6 — the unread count captured on open (before the
              // badge cleared) drives the feed's "New messages" divider.
              unreadAtOpen={activeDm.lastReadCount ?? 0}
              ariaLabel={dmFeedLabel(activeDm.peerNick)}
              emptyStateText={t('feed.emptyDm')}
            />
            {/* Issue #300 (§12.7) — the DM board strip (decision (1a)): a
                compact panel between feed and composer, keyed per
                conversation so a switch remounts it (the once-per-session
                catch-up ask lives in the hook). The descriptor picks the
                engine: manual / signal-global / room-swarm DM. */}
            {boardOpen && (
              <BoardPanel
                key={`board:${conversationKey ?? ''}`}
                conversation={
                  activeDm.manual === true
                    ? { kind: 'manual', id: activeDm.peerId }
                    : activeDm.global === true
                      ? { kind: 'global', id: activeDm.peerId }
                      : { kind: 'dm', id: activeDm.peerId }
                }
                ariaLabel={t('board.open') + ' · ' + activeDm.peerNick}
                open={true}
                onClose={toggleBoard}
              />
            )}
            {/* Issue #103 phase 4 — the transfer strip of the DM view: every
                record with this peer (an incoming room-kind transfer from
                the same peer is that peer's transfer all the same). */}
            <FileTransferCards
              records={fileTransfers.visibleWithPeer(activeDm.peerId)}
              peerNick={(peerId) => (peerId === activeDm.peerId ? activeDm.peerNick : null)}
              onAccept={fileTransfers.accept}
              onDecline={fileTransfers.decline}
              onCancel={fileTransfers.cancel}
              onDismiss={fileTransfers.dismiss}
            />
            {/* Issue #320 (task 4) — the call strip of the DM view: the live
                call's state/quality line and controls (or the session-only
                ended line), keyed to the conversation's TRANSPORT peer —
                the same strip slot the transfer cards occupy. Renders
                nothing without an engine session row for this peer. */}
            {activeCallTarget !== null && <CallBar peerId={activeCallTarget} />}
            <TypingBar typing={activeDm.typing} peers={dmPeers} />
            <ChatInput
              dm={{
                peerId: activeDm.peerId,
                available: activeDm.available,
                compat: activeDm.compat,
                // Issue #97 — trackerless manual channels route the composer
                // through the manualDmManager, not the room DM paths.
                manual: activeDm.manual === true,
                // Issue #105 — signal-backed channels route the composer
                // through the signal channel manager, not the room paths.
                global: activeDm.global === true,
                // Issue #103 phase 4 — the file dialog's fixed recipient line.
                peerNick: activeDm.peerNick,
                // Issue #405 (task 3) — the precomputed cold-target verdict:
                // blocks the send with the honest `dm.gatedPeer` notice.
                dmGateBlocked,
              }}
              // Audit G2 (issue #267) — the composer's disconnected guidance
              // opens THE one contact-flow instance (same seam as the sidebar
              // «+ contact» entry); manual channels never show it (their
              // reconnect path is the blob wizard).
              onOpenContact={() => setContactFlow({ open: true, prefill: null })}
              board={{ open: boardOpen, onToggle: toggleBoard }}
            />
          </>
        ) : activeRoom === null ? (
          // Audit E9 — the actionable no-active-room state (see the
          // component docblock): it unmounts the moment a join or a switch
          // focuses a room.
          <NoRoomEmptyState />
        ) : (
          <>
            {/* Issue #294 — the wrong-passphrase hint rides above the feed
                (the key namespace keeps it distinct from the feed's —
                duplicate sibling keys would make React drop one — while
                still remounting per room id, so a switch resets its
                per-view dismissal); it is a calm status strip and never
                blocks the composer. */}
            <SealedPassphraseHint key={`sealed-hint:${activeRoom.id}`} room={activeRoom} />
            <MessageFeed
              key={activeRoom.id}
              messages={activeRoom.messages}
              peers={activeRoom.peers}
              fifoTrimmed={activeRoom.fifoTrimmed}
              expiredCount={activeRoom.expiredCount}
              recoveredCount={activeRoom.recoveredCount}
              // Audit D6 — the unread count captured on open (before the
              // badge cleared) drives the feed's "New messages" divider.
              unreadAtOpen={activeRoom.lastReadCount ?? 0}
              ariaLabel={t('chat.roomFeedLabel', { name: activeRoom.name })}
              emptyStateText={t('feed.emptyRoom')}
              // Audit D11 — the empty room's CTAs ride the SAME seam as the
              // header's share/QR buttons (the hook instance above).
              emptyActions={{ onShare: roomShare.shareRoom, onShowQr: roomShare.openQr }}
              historyAsk={historyAsk}
              // Issue #347 (task 3) — the transient asker-feedback line,
              // straight from the active room's record (undefined renders
              // nothing). DM feeds never receive it — this is the room
              // branch only.
              historyAskFeedback={activeRoom.historyAskFeedback}
              historyShareAsk={historyShareAsk}
            />
            {/* Issue #103 phase 4 — the transfer strip of the room view: the
                room's swarm minus the DM-kind sends (those stay scoped to
                their DM view). Card position is §12.4's UI call: a strip of
                its own below the feed, never a feed row. */}
            {/* Issue #300 (§12.7) — the room board strip (decision (1a)),
                keyed per room so a switch remounts it. */}
            {boardOpen && (
              <BoardPanel
                key={`board:${conversationKey ?? ''}`}
                conversation={{ kind: 'room', id: activeRoom.id }}
                ariaLabel={t('board.open') + ' · #' + activeRoom.name}
                open={true}
                onClose={toggleBoard}
              />
            )}
            <FileTransferCards
              records={fileTransfers.visibleInRoom(activeRoom.id)}
              peerNick={(peerId) =>
                activeRoom.peers.find((peer) => peer.id === peerId)?.nickname ?? null
              }
              onAccept={fileTransfers.accept}
              onDecline={fileTransfers.decline}
              onCancel={fileTransfers.cancel}
              onDismiss={fileTransfers.dismiss}
            />
            {/* Issue #327 (task 3) — the call strip of the room view, the
                same strip slot as the transfer cards above: the SAME CallBar
                the DM strip renders (the v1 mount was DM-only; this closes
                the parity gap for a call accepted from the room view). The
                gate pairs the engine's livePeerId with this room's peer ids
                — the room branch has no activeCallTarget and needs none —
                and CallBar's own gating applies (nothing without a session
                row; the unanswered ring stays with the global inbound card).
                The chip above the header stays hidden while this bar shows:
                same view ⇒ no chip (liveCallVisibleInView's room clause). */}
            <RoomCallBar activeRoomPeerIds={activeRoomPeerIds} />
            <TypingBar typing={activeRoom.typing} peers={activeRoom.peers} />
            <ChatInput
              room={activeRoom}
              board={{ open: boardOpen, onToggle: toggleBoard }}
            />
          </>
        )}
      </div>

      {!isMobile && participantsVisible && (
        <aside
          aria-label={t('chat.participantsPanelLabel')}
          className="flex w-64 shrink-0 flex-col border-l border-border bg-surface p-3 text-sm"
        >
          {participantsContent}
        </aside>
      )}

      {participantsDrawerVisible && (
        <div
          className="fixed inset-0 z-30 flex justify-end pl-safe pr-safe"
          role="dialog"
          aria-modal="true"
          aria-label={t('chat.participantsPanelLabel')}
        >
          <div
            className="gritos-fade-in absolute inset-0 bg-black/50"
            onClick={() => setParticipantsOpen(false)}
            aria-hidden="true"
          />
          <div
            ref={participantsPanelRef}
            tabIndex={-1}
            className="gritos-drawer-right-in relative flex h-full w-72 max-w-[85vw] flex-col border-l border-border bg-surface p-3 text-sm shadow-elevated-lg focus:outline-none"
          >
            {participantsContent}
          </div>
        </div>
      )}

      {/* Issue #97 — one wizard instance for both entry points; Esc and the
          backdrop cancel the pending flow (engine dispose, no traces). */}
      <ManualDmWizard open={manualWizardOpen} onClose={() => setManualWizardOpen(false)} />

      {/* Issue #105 — one contact-flow instance for both entry points
          (sidebar «+ contact», `#contact=` deep link prefill); the
          toggle-off effect above closes it with the channel. */}
      <ContactFlow
        open={contactFlow.open}
        initialFp={contactFlow.prefill}
        onClose={() => setContactFlow({ open: false, prefill: null })}
      />

      {/* Issue #99 — /help overlay: the command table renders straight from
          SLASH_COMMANDS; Esc/backdrop close through the Modal base. */}
      <SlashHelpModal open={helpOpen} onClose={closeHelp} />

      {/* Audit E3 — Ctrl/Cmd+K quick switcher: stacked like every other
          dialog (the Modal/openDialogs contract), so when it opens over the
          mobile drawer or another modal, Esc closes it topmost-first and
          the surface below keeps its own trap. */}
      <QuickSwitcher open={quickSwitcherOpen} onClose={() => setQuickSwitcherOpen(false)} />

      {/* Audit E4 — the shared settings modal (RF-07): one instance for every
          entry point (header ⚙ buttons, the sidebar identity footer's menu),
          session-only like the overlays above (the store's `partialize`
          never persists it). */}
      <SettingsModal open={settingsOpen} onClose={closeSettings} />

      {/* Issue #320 (task 4) — the ONE expanded call view, at the layout
          root like every other dialog: it reads the engine snapshot itself
          and shows only while the session-only `callOverlayOpen` flag is
          on, so the expanded view survives navigating away from the
          conversation whose strip expanded it. Collapsing (button or Esc)
          never touches the call itself. */}
      <CallOverlay />

      {/* Issue #99 — /clear confirmation (the mute-with-DM ConfirmDialog
          pattern): only an explicit confirm wipes the ACTIVE room's local
          feed; cancel and Esc leave it untouched. */}
      <ConfirmDialog
        open={clearFeedOpen}
        title={t('slash.clearDialogTitle')}
        body={t('slash.clearDialogBody')}
        confirmLabel={t('slash.clearDialogConfirm')}
        onConfirm={() => {
          cancelClearFeed()
          if (activeView?.kind === 'room') useAppStore.getState().clearRoomFeed(activeView.id)
        }}
        onCancel={cancelClearFeed}
      />

      {/* Issue #394 (task 1) — the panic wipe's DOUBLE confirmation, lifted
          verbatim from PrivacyTab (same copy keys, same danger styling, the
          second dialog's confirm still labeled with the wipe action): the
          Settings button and the task-2 hotkey are two doors to this same
          ritual, so the pair renders ONCE at the layout root. The first
          dialog only advances the store stage; the destructive wipe still
          requires BOTH explicit confirms. The final confirm clears the stage
          first — the wipe's reload makes a stale dialog impossible, but the
          synchronous window stays clean — and cancel/Esc/backdrop at either
          stage close the whole chain without touching anything. */}
      <ConfirmDialog
        open={panicStage === 'confirm'}
        title={t('panic.buttonLabel')}
        body={t('panic.dialogBody')}
        confirmLabel={t('common.continue')}
        danger
        onConfirm={advancePanicConfirm}
        onCancel={cancelPanicConfirm}
      />
      <ConfirmDialog
        open={panicStage === 'final'}
        title={t('panic.buttonLabel')}
        body={t('panic.finalDialogBody')}
        confirmLabel={t('panic.buttonLabel')}
        danger
        onConfirm={() => {
          resetPanicConfirm()
          void panicWipe()
        }}
        onCancel={cancelPanicConfirm}
      />

      {/* Issue #279 (task 3) — confirm-to-apply modal for `#setup=` deep links
          on returning visits; Esc, backdrop and Not now dismiss without writing
          settings and proceed to any companion room or lobby auto-join. */}
      <Modal
        open={pendingSetup !== null}
        onClose={dismissSetup}
        label={t('setupQr.disclosureTitle')}
      >
        {pendingSetup !== null && (
          <SetupLinkDisclosure
            payload={pendingSetup}
            onApply={applySetup}
            onDismiss={dismissSetup}
          />
        )}
      </Modal>
    </div>
  )
}
