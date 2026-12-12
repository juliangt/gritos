import { create } from 'zustand'
import { persist, type PersistStorage } from 'zustand/middleware'

/**
 * UI state that survives reloads — spec §8.2 key `gritos:ui`
 * (`{sidebarCollapsed: boolean}` §10.1). Kept deliberately separate from
 * the settings store so each `gritos:*` key maps 1:1 to its spec row.
 */

export const UI_STORAGE_KEY = 'gritos:ui'

export interface UiPersisted {
  sidebarCollapsed: boolean
}

export const DEFAULT_UI: UiPersisted = { sidebarCollapsed: false }

/**
 * Issue #99 — session-only UI seams the slash-command executor flips. Never
 * persisted (`partialize` keeps only `sidebarCollapsed`): they describe
 * transient intents (open a popover, show an overlay, confirm a wipe, offer
 * a password form) that must die with the tab.
 */
export interface UiSession {
  /** Room name the sidebar's JoinRoomPopover opens prefilled with; null = closed. */
  joinPopoverName: string | null
  /** The /help overlay. */
  helpOpen: boolean
  /** The /clear confirmation dialog. */
  clearFeedOpen: boolean
  /**
   * Room joined by name whose join may still need its password (the issue
   * #41 recovery pattern, armed by /room): ChatLayout offers the prefilled
   * password form when that room exhausts the not-found heuristic.
   */
  recoveryRoom: string | null
  /**
   * Issue #386 (task 4, GAP B) — the room a NAME-ONLY '#room' deep link
   * joined (no `&s=1` sealed flag): the link never carries the password
   * (RF-05), so the join ran in the public derivation branch even when the
   * sender meant a private room — and a populated public namesake is
   * indistinguishable from it. While this flag names the linked room,
   * ChatLayout discloses the fact (banner) and offers the password form
   * regardless of the room's status. The session-only sibling of
   * `recoveryRoom`: armed by EVERY name-only linked join (ChatLayout's
   * deep-link effect and setup companion, OnboardingScreen's carry-through;
   * a sealed link never arms it), cleared ONLY by the banner's dismiss.
   * Memory-only like every session field (`partialize`), dies with the page.
   */
  linkedPublicJoin: { name: string } | null
  /**
   * Issue #396 (task 2) — the same-name coexistence seam: a KEYED join
   * (password or sealed) resolved while an ACTIVE PUBLIC room of the same
   * name stayed joined — the amplifying path that survives task 1: after
   * onboarding, the default-boot `#lobby` auto-join keeps `autoJoinLobby`
   * on, so a keyed '#lobby' join through the + Join popover leaves TWO
   * same-named rooms whose sidebar rows read identically ('#lobby') while
   * the focused swarm is the keyed one — typing there goes to the keyed
   * swarm, not the public one the boot joined. The field carries the twin's
   * NAME (the banner's {name}) and the PUBLIC twin's RECORD id — the id,
   * not a re-derived roomId, so the banner's [Leave] targets the right
   * record even after navigating around; render-side derivation
   * additionally requires the record to still exist in the app store (a
   * twin left by other means clears the banner naturally, without touching
   * this field). Armed ONLY by the shared `joinRoomFocused` seam in
   * hooks/useRoomManager (onboarding, the JoinRoomPopover, the no-room
   * empty state, the sealed prompt — the deep-link/boot auto-joins dial
   * `joinRoom` directly and never arm it); cleared ONLY by the banner's own
   * actions ([Leave] or the ✕ dismiss — one-shot per overlap; the leave is
   * user-initiated, never automatic) and re-armed by the next keyed join
   * that finds an overlap (a public join of the same name retires a stale
   * seam — the user just deliberately re-affirmed the public room).
   * Memory-only like every session field (`partialize`), dies with the page.
   */
  sameNamePublicTwin: { name: string; publicRoomId: string } | null
  /**
   * Audit E4 — whether THE one settings modal (RF-07) is open. Every entry
   * point (ChatHeader/DmHeader ⚙, the sidebar identity footer's menu) flips
   * this flag and ChatLayout renders the single `<SettingsModal>` instance,
   * so no surface ever double-mounts the dialog.
   */
  settingsOpen: boolean
  /**
   * Issue #320 (task 4) — whether the expanded call view (CallOverlay) is
   * open. Flipped by the call bar's expand button and the overlay's own
   * collapse (button or Esc); ChatLayout renders the single overlay
   * instance at the layout root, so the expanded view survives navigating
   * away from the conversation whose strip button expanded it. The call
   * itself NEVER depends on this flag — collapsing only hides the dialog.
   */
  callOverlayOpen: boolean
  /**
   * Issue #394 (task 1) — the panic wipe's DOUBLE-confirmation stage, lifted
   * out of PrivacyTab's local state: null = closed, 'confirm' = the first
   * dialog, 'final' = the second (destructive) one. Transient intents die
   * with the tab (the `UiSession` discipline — `partialize` never carries
   * it); the destructive wipe itself still requires BOTH explicit
   * confirmations. The Settings button and task 2's keyboard hotkey are two
   * doors to the same ritual: both arms open the first dialog here, and
   * ChatLayout renders THE one dialog pair at the layout root (the audit E4
   * single-instance discipline), so a hotkey fired while the Settings modal
   * is open drives the same chain. The wipe reloads the page, so a stale
   * stage after reload cannot exist — `resetPanicConfirm` keeps the state
   * machine explicit: the final dialog's confirm clears the stage FIRST
   * (for the synchronous window before the async wipe reloads).
   */
  panicStage: 'confirm' | 'final' | null
  /**
   * Issue #388 (task 2) — the message the composer is replying to, armed by
   * MessageItem's Reply affordances (hover-rail button / ⋯ menuitem) and
   * shown by ChatInput's preview chip. Memory-only session field, the
   * `panicStage` discipline verbatim (`partialize` never carries it): a
   * reply intent is a transient state of THIS tab's conversation — a reload
   * starts with a clean composer, and the store envelope must never carry
   * feed content (the excerpt is message text). Cleared by the chip's ✕,
   * the composer's Escape, a conversation switch (ChatInput's
   * conversation-keyed lifecycle effect) and — in task 3 — a successful
   * send. Re-arming replaces the target (one reply at a time).
   */
  replyTarget: ReplyTarget | null
}

/**
 * Issue #388 (task 2) — the reply target the composer's preview chip shows.
 * `id` is the referenced row's message id (what task 3 stamps into the
 * outgoing `replyTo`); `authorNick`/`excerpt` are display data captured at
 * arm time (the excerpt already truncated locally to the wire's
 * `REPLY_EXCERPT_MAX_LENGTH` — task 3 can pass the stored excerpt straight
 * through the send seam's cap).
 */
export interface ReplyTarget {
  id: string
  authorNick: string
  excerpt: string
}

export interface UiStore extends UiPersisted, UiSession {
  setSidebarCollapsed: (collapsed: boolean) => void
  toggleSidebar: () => void
  /** /room on a room that may need a password: opens the popover prefilled. */
  openJoinPopover: (name: string) => void
  closeJoinPopover: () => void
  openHelp: () => void
  closeHelp: () => void
  /** /clear: opens the confirmation; the dialog owns the actual wipe. */
  requestClearFeed: () => void
  cancelClearFeed: () => void
  /** /room joined a room by name: arm its password-recovery offer. */
  armPasswordRecovery: (name: string) => void
  clearPasswordRecovery: () => void
  /**
   * Issue #386 (task 4) — a name-only linked join landed in the public
   * branch: arm that room's disclosure banner (and its form offer).
   */
  armLinkedPublicJoin: (name: string) => void
  /** The banner's dismiss: retires the disclosure and the form offer. */
  clearLinkedPublicJoin: () => void
  /**
   * Issue #396 (task 2) — a keyed join overlapped an active public room of
   * the same name: arm the coexistence banner naming that public twin
   * (record id included, so [Leave] can target it).
   */
  armSameNamePublicTwin: (name: string, publicRoomId: string) => void
  /** The banner's [Leave]/✕: retires the coexistence hint (one-shot). */
  clearSameNamePublicTwin: () => void
  /** Audit E4 — opens the shared settings modal (any entry point). */
  openSettings: () => void
  closeSettings: () => void
  /** Issue #320 (task 4) — the expanded call view (the CallOverlay). */
  openCallOverlay: () => void
  closeCallOverlay: () => void
  /**
   * Issue #394 (task 1) — the panic ritual's first door (Settings button,
   * task 2's hotkey): opens the first confirmation. A no-op while the chain
   * is already open, so repeated triggers (button + hotkey) never restart
   * or rewind an in-flight confirmation.
   */
  openPanicConfirm: () => void
  /** The first dialog's Continue: advance to the second (destructive) one. */
  advancePanicConfirm: () => void
  /** Cancel/Esc/backdrop at EITHER stage: the whole chain closes, nothing wiped. */
  cancelPanicConfirm: () => void
  /**
   * Issue #394 (task 1) — the explicit post-wipe clear: the final confirm
   * resets the stage before calling `panicWipe`, so no dialog lingers in the
   * synchronous window before the wipe's reload (and the state machine stays
   * total: every path out of 'final' is an explicit action).
   */
  resetPanicConfirm: () => void
  /**
   * Issue #388 (task 2) — the Reply action's write: arms (or replaces) the
   * composer's reply target.
   */
  armReply: (target: ReplyTarget) => void
  /** The chip's ✕ / the composer's Escape / a conversation switch: cancel. */
  clearReply: () => void
}

/** Same defensive raw-JSON storage as the settings store (§8.2). */
const uiStorage: PersistStorage<UiPersisted> = {
  getItem: (name) => {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(name)
    if (raw === null) return null
    try {
      const parsed = JSON.parse(raw) as Partial<UiPersisted>
      return { state: { ...DEFAULT_UI, ...parsed } }
    } catch {
      return null
    }
  },
  setItem: (name, value) => {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(name, JSON.stringify(value.state))
  },
  removeItem: (name) => {
    if (typeof localStorage === 'undefined') return
    localStorage.removeItem(name)
  },
}

export const useUiStore = create<UiStore>()(
  persist(
    (set) => ({
      sidebarCollapsed: DEFAULT_UI.sidebarCollapsed,
      joinPopoverName: null,
      helpOpen: false,
      clearFeedOpen: false,
      recoveryRoom: null,
      linkedPublicJoin: null,
      sameNamePublicTwin: null,
      settingsOpen: false,
      callOverlayOpen: false,
      panicStage: null,
      replyTarget: null,
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      openJoinPopover: (joinPopoverName) => set({ joinPopoverName }),
      closeJoinPopover: () => set({ joinPopoverName: null }),
      openHelp: () => set({ helpOpen: true }),
      closeHelp: () => set({ helpOpen: false }),
      requestClearFeed: () => set({ clearFeedOpen: true }),
      cancelClearFeed: () => set({ clearFeedOpen: false }),
      armPasswordRecovery: (recoveryRoom) => set({ recoveryRoom }),
      clearPasswordRecovery: () => set({ recoveryRoom: null }),
      armLinkedPublicJoin: (name) => set({ linkedPublicJoin: { name } }),
      clearLinkedPublicJoin: () => set({ linkedPublicJoin: null }),
      armSameNamePublicTwin: (name, publicRoomId) =>
        set({ sameNamePublicTwin: { name, publicRoomId } }),
      clearSameNamePublicTwin: () => set({ sameNamePublicTwin: null }),
      openSettings: () => set({ settingsOpen: true }),
      closeSettings: () => set({ settingsOpen: false }),
      openCallOverlay: () => set({ callOverlayOpen: true }),
      closeCallOverlay: () => set({ callOverlayOpen: false }),
      // Already open ('confirm' or 'final'): a no-op — repeated triggers
      // never restart or rewind the confirmation.
      openPanicConfirm: () =>
        set((state) => (state.panicStage === null ? { panicStage: 'confirm' } : state)),
      advancePanicConfirm: () => set({ panicStage: 'final' }),
      cancelPanicConfirm: () => set({ panicStage: null }),
      resetPanicConfirm: () => set({ panicStage: null }),
      armReply: (replyTarget) => set({ replyTarget }),
      clearReply: () => set({ replyTarget: null }),
    }),
    {
      name: UI_STORAGE_KEY,
      storage: uiStorage,
      partialize: (state) => ({ sidebarCollapsed: state.sidebarCollapsed }),
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as Partial<UiPersisted>),
      }),
    },
  ),
)
