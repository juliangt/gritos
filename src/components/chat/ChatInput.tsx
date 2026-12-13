import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect,
  type FormEvent,
} from 'react'
import { CHAR_COUNTER_FROM, TYPING_IDLE_STOP_MS, TYPING_SIGNAL_THROTTLE_MS } from '../../lib/feed'
import {
  MAX_MESSAGE_TTL_S,
  MAX_PLAINTEXT_LENGTH,
  MIN_MESSAGE_TTL_S,
  type PeerChannelCompat,
} from '../../lib/p2p/protocol'
import {
  startVoiceRecording,
  voiceNoteFilename,
  voiceRecordingSupport,
  type VoiceRecordingClip,
  type VoiceRecordingController,
} from '../../lib/voiceRecorder'
import { t, useT, type TranslationKey } from '../../i18n/index'
import type { Room } from '../../stores/useAppStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useUiStore } from '../../stores/useUiStore'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useFileTransfers } from '../../hooks/useFileTransfers'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { StyledSelect } from '../common/StyledSelect'
import { FileSendDialog } from './FileSendDialog'
import {
  CloseIcon,
  MarkdownIcon,
  MicIcon,
  PaperclipIcon,
  PencilIcon,
  ReplyIcon,
  TimerIcon,
} from '../common/icons'
import {
  SLASH_COMMANDS,
  parseSlashCommand,
  type SlashCommand,
  type SlashCommandDef,
} from '../../lib/slashCommands'
import {
  createSlashExecutorContext,
  executeSlashCommand,
  slashErrorLine,
} from '../../lib/slashExecutor'

/** Visible textarea height: about 6 text lines (RF-03). */
const MAX_TEXTAREA_HEIGHT_PX = 144

/** Tighter mobile/short-viewport cap (~3–4 lines at 16 px) so feed and Send stay visible above the virtual keyboard. */
const COMPACT_TEXTAREA_HEIGHT_PX = 96

/** JS twin of Tailwind's `compact-shell` variant (src/styles/index.css) and ChatLayout's MOBILE_QUERY. */
const COMPACT_TEXTAREA_QUERY = '(max-width: 960px), (max-height: 500px)'

/**
 * Issue #96 — per-message expiry choices (seconds). The edges track the
 * protocol bounds; the middle choice is the only free one. Labels are NOT
 * stored here: they resolve through `t` at render time (issue #119 — a
 * module-level label would freeze the boot locale).
 */
const TTL_CHOICES = [MIN_MESSAGE_TTL_S, 300, MAX_MESSAGE_TTL_S] as const

/**
 * The localized label of one TTL choice — the select's option copy. Audit
 * D7: the armed-expiry chip renders the SAME function, so the chip and the
 * option for the picked value can never disagree. Locale-live: resolves
 * through `t` on every call.
 */
function ttlChoiceLabel(seconds: number): string {
  if (seconds === MIN_MESSAGE_TTL_S) return t('common.ttl30Seconds')
  if (seconds === MAX_MESSAGE_TTL_S) return t('common.ttl1Hour')
  return t('common.ttl5Minutes')
}

/** DOM id of the slash-candidate listbox (the textarea's aria-controls target). */
const SLASH_LISTBOX_ID = 'slash-command-listbox'

/** DOM id prefix of one slash-candidate option (the aria-activedescendant target). */
const SLASH_OPTION_ID_PREFIX = 'slash-command-option'

/**
 * Audit D13 — DOM id of the mention-candidate listbox and id prefix of one
 * mention option. Same ARIA plumbing as the slash popup (a textarea-driven
 * combobox), separate ids so `aria-controls`/`aria-activedescendant` always
 * name the popup that is actually open.
 */
const MENTION_LISTBOX_ID = 'mention-listbox'
const MENTION_OPTION_ID_PREFIX = 'mention-option'

/**
 * Issue #346 (task 2) — DOM id of the floating Markdown help panel (the
 * toggle's aria-controls target, wired only while the panel is open).
 */
const MARKDOWN_HELP_PANEL_ID = 'markdown-help-panel'

/**
 * Issue #346 (task 2) — the cheat-sheet rows: EXACTLY the parser's subset
 * (src/lib/markdown/parse.ts), each as one `syntax → effect` pair. The
 * syntax column stays literal markdown text (it is the thing being taught,
 * never translated); the effect resolves through `t` at render time so a
 * locale switch relabels the open panel too (issue #119). Truthfulness
 * notes from parse.ts: explicit links accept http/https only
 * (isSafeLinkUrl — anything else renders as literal text), bare http(s)
 * URLs are autolinked through the same gate, @mentions highlight only when
 * they match someone in the conversation roster, a fenced ``` block keeps
 * every line verbatim (no inline markup inside), and paragraph '\n's render
 * as line breaks (Shift+Enter, or plain Enter in the 'newline' mode).
 */
const MARKDOWN_HELP_ROWS: ReadonlyArray<{ syntax: string; effectKey: TranslationKey }> = [
  { syntax: '**text**', effectKey: 'chat.markdownHelpBold' },
  { syntax: '*text*', effectKey: 'chat.markdownHelpItalic' },
  { syntax: '`text`', effectKey: 'chat.markdownHelpCode' },
  { syntax: '```', effectKey: 'chat.markdownHelpFence' },
  { syntax: '[text](https://…)', effectKey: 'chat.markdownHelpLink' },
  { syntax: 'https://…', effectKey: 'chat.markdownHelpAutolink' },
  { syntax: '@nickname', effectKey: 'chat.markdownHelpMention' },
  { syntax: '⏎', effectKey: 'chat.markdownHelpBreak' },
]

/**
 * Issue #391 (task 2) — the recording bar's announce cadence: the sr-only
 * polite live region repeats the running duration every 15 s (never per
 * 1 s tick — a per-tick region would announce spam). It rides the SAME
 * 1 s interval as the visible timer (the bar's only cadence, dying with
 * the bar), so no second timer exists.
 */
const VOICE_ANNOUNCE_EVERY_S = 15

/**
 * Issue #391 (task 2) — mm:ss for the recording timer and the preview's
 * duration figure. Numeric formatting, not prose (the feed's HH:MM
 * precedent) — locale-invariant, no i18n key.
 */
function formatVoiceDuration(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  return `${minutes}:${String(totalSeconds % 60).padStart(2, '0')}`
}

/**
 * Shape of a value while the verb token is being typed: a leading '/' and
 * no whitespace yet. This is what makes the popup a verb picker: it opens
 * on '/' (and '/n', '/h'…), stays open while the verb completes and closes
 * as soon as arguments begin ('/nick l…'). The escape hatch '\/…' never
 * matches — the value starts with the backslash, not the slash.
 */
const SLASH_TOKEN_PATTERN = /^\/\S*$/

/**
 * Audit D13 — shape of the text before the caret while an @-token is being
 * typed: an '@' at a TOKEN START (the value's beginning or right after
 * whitespace — never mid-word, so `mail@host` stays plain text) followed by
 * a partial nick with no whitespace yet, anchored at the caret. Tested
 * against `value.slice(0, caret)`: the token is whatever is being typed,
 * not a value the caret has already left.
 */
const MENTION_TOKEN_PATTERN = /(^|\s)@(\S*)$/

/**
 * M3 — composer context for a DM view (RF-04).
 */
export interface DmComposerContext {
  peerId: string
  /** False once the peer shares no active room: sending is blocked. */
  available: boolean
  /**
   * Issue #93 (spec §12.1), generalized by issue #298 (spec §12.1): the
   * connected peer's channel compatibility state — `legacy` for a build with
   * no capability signal at all (no session-ephemeral `ephkeys` announce), or
   * `formatIncompatible` for one whose announced DM format version differs
   * from ours. Either state blocks sending (it could never open our dms) and
   * renders its own hint line (issue #298 task 4): `dm.legacyPeer` for the
   * legacy build, `dm.incompatiblePeer` (outdated app — reload or update)
   * for the format mismatch; `compatible` renders neither.
   */
  compat?: PeerChannelCompat
  /**
   * Issue #97 (spec §12.2): true for trackerless manual channels (key
   * `manual:<fp>`) — sends route through the manualDmManager instead of the
   * room paths.
   */
  manual?: boolean
  /**
   * Issue #405 (task 3) — the PRECOMPUTED cold-target verdict from
   * ChatLayout (the store subscriptions live there): true when the target
   * peer's latest room presence announce carried the contacts-only `dmGate`
   * caps bit AND this session shows no evidence of a contact channel with
   * them (`isDmGateSessionContact` — the sender-side read of the task-2
   * gate's contact facts). Such a send would be dropped whole and silently
   * by their gate, so the composer blocks it with the honest
   * `dm.gatedPeer` notice, sparing both sides — the exact disabled/notice
   * mold of the compat block. An open contact channel (or a peer announcing
   * no bit) leaves it false/absent and the send flows. Global and manual
   * backings never reach it: their receive paths never enter the gate.
   */
  dmGateBlocked?: boolean
  /**
   * Issue #105 (spec §12.5): true for signal-swarm channels (`global: true`,
   * keyed by the canonical fingerprint) — sends and typing route through the
   * signal channel manager instead of the room paths.
   */
  global?: boolean
  /**
   * Issue #103 phase 4 — the peer's display nickname for the pre-send file
   * dialog's fixed recipient line (absent → the raw peerId shows).
   */
  peerNick?: string
}

/**
 * Message composer (RF-03 / §10.4, reused by rooms and DMs per RF-04):
 * auto-growing textarea capped at 6 visible lines, Enter sends /
 * Shift+Enter breaks the line, 4000-character limit with a counter visible
 * from 3800 (sending blocked above the limit). Typing signals are
 * throttled to 1/s while composing and stop on send, blur or 2 s of idle.
 * Audit D15 — the persisted `composerEnter` preference (Settings →
 * Appearance) can swap the plain Enter: in 'newline' mode Enter breaks the
 * line and sending happens via Ctrl/Cmd+Enter or the Send button (the
 * helper line names them; Shift+Enter keeps breaking the line in both
 * modes and the slash/mention popups keep picking on Enter in both).
 * Rooms queue locally while `searching`/`error` — audit D12 dropped the
 * composer's queue note (the state already lives in the header status line
 * and in the per-row queued markers); a disconnected DM is hard-blocked
 * with the actionable disconnected guidance (audit G2: both paths out — a
 * shared room again or a manual DM — plus the wired contact-flow opener;
 * manual channels keep the bare RF-04 text) and a compat-blocked peer with
 * the state's own hint (issue #93/#298): `dm.legacyPeer` for a `legacy`
 * (pre-#93 v1-build) peer, `dm.incompatiblePeer` — the outdated-app,
 * reload-or-update guidance — for a `formatIncompatible` one. Issue #405
 * (task 3) — a cold gate-announcing DM target (`dmGateBlocked`, the
 * ChatLayout-precomputed verdict that the peer announced the contacts-only
 * `dmGate` caps bit and no contact channel exists yet) is blocked the same
 * way with `dm.gatedPeer`: the send would be dropped whole and silently by
 * their gate, so the honest notice names the real ways in (their knock
 * consent, a verification, a room conversation they reply in) and the
 * composer spares both sides.
 * A memory-only TTL picker (issue
 * #96) rides every send in both modes: it defaults to 'No expiry' and stays
 * on the picked value across consecutive sends until changed — never
 * persisted, so a reload resets it. Issue #349 (task 2) — the picker
 * collapses behind a timer icon button in the helper bar: activating it
 * reveals the SAME native select (the native select element and its #96
 * keyboard model are kept, not reimplemented) with the focus moved into it,
 * picking a value collapses back to the icon, Esc returns the focus to the
 * trigger and a pointer-down outside closes it. Audit D7 (P1) — while an
 * expiry is armed a visible accent chip rides beside the icon (the picked
 * option's localized label + an ✕ that resets the pick to 'No expiry'),
 * staying on the composer bar's single row. Presentation only — TTL
 * semantics, the sweep hook and the select's options are untouched.
 *
 * Issue #99 (Phase 3) — slash commands: while the value is a lone '/token'
 * an inline candidate popup (ARIA combobox pattern) lists the verbs from
 * SLASH_COMMANDS filtered by the typed prefix; ↑ ↓ move, Enter/Tab pick,
 * Esc closes (a second Esc clears the inline hint), a mouse click picks
 * too — the options are never focusable, so focus stays on the textarea
 * throughout (mousedown's default focus shift is prevented). Picking a
 * zero-arg command runs it at once and clears the input; picking an
 * argument command fills '/verb ' with the caret at the end. On submit the
 * input goes through parseSlashCommand: non-slash text sends as always,
 * unknown verbs and rejected arguments show a transient inline hint
 * (role="status" region next to the controls, cleared on edit — the
 * static-region choice keeps the hint readable while the text to fix stays
 * in the input) and send nothing, and real commands run through the
 * executor whose send-chat directives (/me, the '\/' escape hatch) come
 * back through the SAME mode-aware send path as a normal message, so the
 * cap, the typing signals and the TTL pick still apply. In a DM view that
 * path is sendDm/sendManualDm: /me sends a DM there, while room-scoped
 * commands (/leave, /clear) naturally answer with the executor's
 * NO_ACTIVE_ROOM_TEXT line in the focused feed.
 *
 * Audit D13 — `@` mention autocomplete: while an @-token is being typed
 * (an '@' at a token start — value beginning or after whitespace, never
 * mid-word — followed by a partial nick, anchored at the caret) a second
 * inline popup lists the conversation roster's nicknames (the room's peers,
 * deduplicated, or the DM peer's nick; never the user's own — the /dm
 * precedent) filtered by case-insensitive prefix. Rendering, positioning,
 * the ARIA combobox plumbing and the keyboard model are the slash popup's
 * exact contract: ↑ ↓ cycle with wraparound, Enter/Tab insert the completed
 * `@nick ` (one trailing space; PLAIN composer text — the mention chips
 * render per the existing markdown highlighting and the wire format is
 * untouched), Esc dismisses (typing re-opens), a token with no matches
 * opens nothing. The combobox role rides the same A12 gating as the slash
 * popup: only an actually-open popup (either one) turns the textarea into
 * a combobox naming its listbox.
 *
 * Issue #346 (task 2) — the helper bar's leading ghost toggle ('Markdown
 * help') opens a floating NON-MODAL cheat sheet above the bar listing
 * exactly the parser's markdown subset (MARKDOWN_HELP_ROWS — the always-on
 * hint this replaced was dropped in task 1). The panel rides the
 * slash/mention popups' spot and elevation, never covers the textarea and
 * never exceeds the bar's width (the #335 phone lesson); it closes on the
 * toggle click, Esc (focus returns to the toggle) or a pointer-down
 * outside it and the toggle, and typing underneath keeps working while it
 * is open.
 *
 * Issue #391 (task 2) — voice notes: when the mime probe reports a
 * recordable voice mime (memoized once per mount — the probe is static per
 * browser session) and the conversation can send files at all (the attach
 * gate; manual DM channels cannot), a mic button rides beside the attach
 * entry and its click starts `startVoiceRecording()` (the click IS the
 * gesture). While a take is live the recording bar REPLACES the composer
 * content (the WhatsApp-style swap — documented at the render site): a
 * live mm:ss timer from one 1 s interval, the 5-minute cap note, Cancel
 * (discard) and Stop (finalize), and an sr-only polite region announcing
 * the running duration every ~15 s. The cap auto-stop transitions to the
 * preview bar with the honest marker. The preview plays the clip through
 * an `<audio controls>` fed by a temporary object URL (never persisted —
 * revoked the moment the preview closes on every exit) and offers Send
 * (the File lands in the `pendingVoiceFile` state — task 3's dialog seam),
 * Re-record and Discard (both discard-to-rest). The recorder belongs to
 * one conversation: a switch or an unmount cancels it, revokes any URL
 * and clears the hand-off state (the conversation-keyed lifecycle effect).
 *
 * Issue #388 (task 2) — the reply preview chip: when a reply target is
 * armed (MessageItem's Reply affordances write the memory-only
 * `useUiStore` session field — this composer and the feed are siblings
 * with no prop chain), a note rides ABOVE the composer input showing the
 * target's nick and a single-line plain-text excerpt (never markdown) with
 * a ✕ cancel; its aria-label carries the FULL «Replying to <nick>:
 * <excerpt>» context. Escape in the composer cancels the armed reply
 * BEFORE the stale-hint clear (the slash/mention popup layers own Escape
 * first while open), and the same conversation-keyed lifecycle discipline
 * as the voice notes clears the target on a conversation switch/unmount.
 * Task 3 wires the send-clear and the outgoing reply fields.
 */
export function ChatInput(props: {
  room?: Room
  dm?: DmComposerContext
  /**
   * Audit G2 (issue #267) — DM mode only: opens the shared contact flow
   * (ChatLayout's one instance) as the actionable way out of a disconnected
   * peer. Absent → the guidance stays text-only.
   */
  onOpenContact?: () => void
  /**
   * Issue #300 (§12.7) — the drawing board toggle (ChatLayout owns the open
   * state and mounts the strip panel; the composer row only hosts the
   * button, the attachment-button recipe). Present whenever the active
   * conversation has a board (every kind); drawing solo is legitimate even
   * while the composer is blocked, so the button ignores `blocked`.
   */
  board?: { open: boolean; onToggle: () => void }
  /**
   * Issue #391 (task 2) — observer for the hand-off: fires with the EXACT
   * File stored in the `pendingVoiceFile` state the moment the preview's
   * Send runs (the state write and this call are one atomic step in the
   * same handler). Task 3 wired the consumer (FileSendDialog preloaded via
   * `presetFile`); the observer stays as a parallel pin — production
   * mounts never pass it (ChatLayout wires none), so it serves observers
   * and the suite's hand-off assertions.
   */
  onPendingVoiceFile?: (file: File) => void
}) {
  // Issue #119 — locale subscription: rendered strings (TTL labels, the
  // slash popup chrome, hints) resolve through `t` (live snapshot).
  const t = useT()
  // Audit D15 — the persisted Enter-mode pick (Settings → Appearance):
  // 'send' keeps the untouched Enter-sends behavior; 'newline' turns a
  // plain Enter into the line break, leaving Ctrl/Cmd+Enter and the Send
  // button as the send paths. Read live: flipping the preference applies
  // to the very next keystroke, no reload.
  const composerEnter = useSettingsStore((state) => state.settings.composerEnter)
  // Issue #388 (task 2) — the armed reply target and its cancel action,
  // from the memory-only UI-store session slice MessageItem's Reply
  // affordances write (this composer and the feed rows are SIBLINGS under
  // ChatLayout with no prop chain, so the store seam is the transport).
  const replyTarget = useUiStore((state) => state.replyTarget)
  const clearReply = useUiStore((state) => state.clearReply)
  const compactTextarea = useMediaQuery(COMPACT_TEXTAREA_QUERY)
  const maxTextareaHeightPx = compactTextarea ? COMPACT_TEXTAREA_HEIGHT_PX : MAX_TEXTAREA_HEIGHT_PX
  const [value, setValue] = useState('')
  // Issue #96 — the TTL pick is component state on purpose: it persists
  // across consecutive sends (one decision covers a burst of expiring
  // messages) and dies with the tab; it never reaches the settings store.
  const [ttlDraft, setTtlDraft] = useState('')
  // Issue #99 — caret to place after the next commit (the '/verb ' fill of
  // a popup pick): applied in a layout effect once the DOM holds the value.
  // A ref on purpose — no re-render is needed just to remember the caret.
  const pendingCaretRef = useRef<number | null>(null)
  // Issue #99 — Esc closes the popup; typing re-opens it. Separated from
  // the value-shape so closing is explicit user intent, not a side effect.
  const [slashDismissed, setSlashDismissed] = useState(false)
  // Audit D13 — the mention popup's twin dismissal flag (same contract as
  // slashDismissed: Esc closes, typing re-opens).
  const [mentionDismissed, setMentionDismissed] = useState(false)
  // Audit D13 — the caret position at the last change event. The @-token is
  // anchored at the caret (the slash token can only sit at position 0, so
  // it needs no caret tracking). Component STATE on purpose — the react-
  // hooks rules forbid reading a ref during render, and the token (and the
  // popup derived from it) is a render-level fact. It never causes an extra
  // render: every caret write rides a value write (the same onChange
  // commit), so React batches them into one pass.
  const [caret, setCaret] = useState(0)
  // Issue #99 — transient inline hint for a rejected submit (unknown verb,
  // parse-level error). Static role="status" region: appears on submit,
  // cleared on the next edit, a successful send or an Esc with the popup
  // already closed.
  const [hint, setHint] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  // Issue #103 phase 4 — the pre-send file dialog behind the attachment
  // button (room and DM modes; manual DM channels never offer it: the file
  // engine rides Trystero rooms only). Memory-only component state, like
  // every other composer affordance.
  const [fileDialogOpen, setFileDialogOpen] = useState(false)
  // Issue #346 (task 2) — the floating Markdown help panel behind the
  // helper bar's toggle. Memory-only component state, like every other
  // composer affordance; never auto-closes on typing (the panel is
  // non-modal — the composer stays usable with it open).
  const [markdownHelpOpen, setMarkdownHelpOpen] = useState(false)
  const markdownHelpToggleRef = useRef<HTMLButtonElement>(null)
  const markdownHelpPanelRef = useRef<HTMLDivElement>(null)
  // Issue #349 (task 2) — the collapsible TTL picker behind the timer icon.
  // Memory-only component state, like every other composer affordance: the
  // open flag dies with the tab while the armed pick (ttlDraft) survives
  // the collapse and the sends.
  const [ttlPickerOpen, setTtlPickerOpen] = useState(false)
  const ttlToggleRef = useRef<HTMLButtonElement>(null)
  const ttlSelectRef = useRef<HTMLSelectElement>(null)
  // Issue #391 (task 2) — voice notes: the composer's three voice phases
  // (rest → recording → preview) as ONE memory-only state machine, like
  // every other composer affordance. The clip is an in-memory blob that
  // never touches storage; the recording bar replaces the composer while
  // `recording`, the preview bar while `preview`.
  const [voiceState, setVoiceState] = useState<'idle' | 'recording' | 'preview'>('idle')
  // Issue #391 (task 3) — the finalized voice clip as a File, stored by the
  // preview's Send and consumed by the dialog wiring below: the pre-send
  // dialog opens preloaded with it (`presetFile` — the picker hidden,
  // everything else the standard consent flow). Cancel discards it (the
  // composer owns the clip blob; the preview URL already died with the
  // preview bar), a successful send closes the dialog through the same
  // `onClose` seam, and a conversation switch clears it in the lifecycle
  // cleanup above. Memory-only, like every composer affordance.
  const [pendingVoiceFile, setPendingVoiceFile] = useState<File | null>(null)
  // The preview payload: the resolved clip plus its temporary object URL
  // (playback only — NEVER persisted; revoked the moment the preview bar
  // closes, on every exit path, including a conversation switch/unmount).
  const [voicePreview, setVoicePreview] = useState<{
    url: string
    clip: VoiceRecordingClip
    autoStopped: boolean
  } | null>(null)
  // The sr-only polite announce's current text (refreshed every 15 s while
  // recording — see VOICE_ANNOUNCE_EVERY_S).
  const [voiceAnnounce, setVoiceAnnounce] = useState<string | null>(null)
  // The recording timer's displayed elapsed (the 1 s interval writes it).
  const [voiceElapsedMs, setVoiceElapsedMs] = useState(0)
  // Honest failure line for a rejected mic start (denied/absent mic — the
  // raw getUserMedia rejection is never shown) or a mid-take recorder
  // error; renders in the helper bar's status slot and clears on the next
  // start or conversation change.
  const [voiceError, setVoiceError] = useState<string | null>(null)
  // The live recorder session: a ref on purpose — it never renders; the
  // lifecycle cleanup and the settle guards read it. The running timer's
  // wall-clock origin rides its own ref (the module exposes no live
  // duration getter — task 2's UI owns the timer from its own clock).
  const voiceControllerRef = useRef<VoiceRecordingController | null>(null)
  const voiceStartRef = useRef(0)
  // The preview's live object URL, mirrored for the lifecycle cleanup (an
  // effect cleanup would otherwise read a stale closure).
  const voicePreviewUrlRef = useRef<string | null>(null)
  // Generation guard: the lifecycle cleanup bumps it, so an in-flight
  // startVoiceRecording() promise that resolves AFTER a conversation
  // switch/unmount cannot attach a freshly captured mic to the wrong
  // conversation — it cancels the controller instead.
  const voiceGenerationRef = useRef(0)
  // Double-click guard across the async getUserMedia gap: two clicks must
  // never open two capture sessions.
  const voiceStartingRef = useRef(false)
  const fileTransfers = useFileTransfers()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const typingActiveRef = useRef(false)
  const lastTypingSentAtRef = useRef(0)
  const idleTimerRef = useRef<number | null>(null)
  const {
    sendChat,
    sendTyping,
    sendDm,
    sendDmTyping,
    sendManualDm,
    sendManualDmTyping,
    sendGlobalDm,
    sendGlobalDmTyping,
  } = useRoomManager()

  const room = props.room
  const dm = props.dm
  const onOpenContact = props.onOpenContact
  // Issue #391 (task 2) — the conversation identity for the voice lifecycle
  // effect: id-level, not object-level (the Room object's identity changes
  // on every store write while the conversation does not, and the effect
  // must re-run on a SWITCH, not on a re-render).
  const conversationKey =
    room !== undefined ? `room:${room.id}` : dm !== undefined ? `dm:${dm.peerId}` : 'none'
  // Issue #391 (task 2) — the mime probe, memoized ONCE per mount ([] deps):
  // the module-surface probe is static per browser session
  // (MediaRecorder.isTypeSupported never flips for a fixed mime table
  // mid-session), so re-probing per render buys nothing. The single result
  // feeds both the mic button's gate and the preview File's extension.
  const voiceSupport = useMemo(() => voiceRecordingSupport(), [])
  // Room: not ready → the manager queues the send locally (§10.3). Audit
  // D12 — no composer note for it: the state lives in the header status line
  // and in the per-row queued markers. DM: not available, an
  // incompatible peer (issue #93/#298 — `legacy` or `formatIncompatible`,
  // blocked the same at this stage) or a cold gate-announcing target
  // (issue #405 task 3 — `dmGateBlocked`, the precomputed verdict: their
  // contacts-only gate would silently drop this send) → blocked.
  const disconnected = dm !== undefined && !dm.available
  const compat = dm?.compat ?? 'compatible'
  const gateBlocked = dm?.dmGateBlocked === true
  const blocked = disconnected || compat !== 'compatible' || gateBlocked
  // Issue #103 phase 4 — the file-send gate, now shared by the attach entry
  // and the voice-note mic (issue #391: a voice note IS a file send end to
  // end): rooms and engine-backed DMs have a file host; trackerless manual
  // channels never do.
  const fileSendsAllowed = room !== undefined || dm?.manual !== true
  // Issue #298 task 4 (spec §12.1) — each blocked compat state renders its
  // OWN honest hint in the one status slot below: `dm.legacyPeer` for a
  // `legacy` peer (pre-#93 build, issue #93's frozen wording), and for a
  // `formatIncompatible` peer the new actionable copy (`dm.incompatiblePeer`)
  // — their app is outdated, reload or update is the way out — never a
  // crypto error. Issue #405 (task 3) — the cold gate-announcing target
  // lands `dm.gatedPeer`, the open-a-channel-first copy matching the actual
  // contact paths (their knock consent, a verification, a room conversation
  // they reply in). The single key guarantees exactly one line, never both
  // (a gate announce implies caps, so a formatIncompatible peer — whose fix
  // is the precondition anyway — keeps precedence over the gate line);
  // `compatible` without a gate claim renders none. Manual channels carry
  // no compat state (their manager never recomputes it), so they always land
  // on 'compatible' here.
  const blockedHintKey: 'dm.legacyPeer' | 'dm.incompatiblePeer' | 'dm.gatedPeer' | null =
    compat === 'legacy'
      ? 'dm.legacyPeer'
      : compat === 'formatIncompatible'
        ? 'dm.incompatiblePeer'
        : gateBlocked
          ? 'dm.gatedPeer'
          : null
  const overLimit = value.length > MAX_PLAINTEXT_LENGTH
  const canSend = !blocked && value.trim() !== '' && !overLimit
  const showCounter = value.length >= CHAR_COUNTER_FROM

  // Issue #99 — slash-candidate list: the typed verb prefix filters the
  // command table (fuzzy-prefix match: '/n' → /nick, '/h' → /help, a
  // bare '/' offers everything). No candidates (e.g. '/x') → no popup.
  const slashCandidates = SLASH_TOKEN_PATTERN.test(value)
    ? SLASH_COMMANDS.filter((def) => def.verb.startsWith(value.slice(1)))
    : []
  const slashOpen = !slashDismissed && slashCandidates.length > 0
  const activeCandidate = slashOpen ? slashCandidates[activeIndex] : undefined

  // Audit D13 — the mention roster: the nicknames of the CURRENT
  // conversation — the room's peers (deduplicated: two peers announcing the
  // same nick share one completion; empty nicknames are dropped) or the DM
  // peer's nick. The own nickname is never a candidate (the /dm precedent,
  // spec §10.7: the user themselves is never a candidate). Memoized so a
  // re-render without a roster change does not rebuild the Set.
  const mentionRoster = useMemo(() => {
    if (room !== undefined) {
      const nicks = new Set<string>()
      for (const peer of room.peers) if (peer.nickname !== '') nicks.add(peer.nickname)
      return [...nicks]
    }
    const peerNick = dm?.peerNick
    return peerNick !== undefined && peerNick !== '' ? [peerNick] : []
  }, [room, dm])

  // Audit D13 — the @-mention popup: while an @-token is being typed (see
  // MENTION_TOKEN_PATTERN) the roster filters by case-insensitive prefix —
  // a bare '@' offers everyone, '@lu' narrows to luna-cauta, and a token
  // with no matches (or no popup-worthy token at all) closes the popup.
  // The mention and slash popups are mutually exclusive by construction
  // (a '/'-token value never matches the @-token shape), but every shared
  // consumer below keys on the slash popup first, defensively.
  const mentionToken = MENTION_TOKEN_PATTERN.exec(value.slice(0, caret))
  const mentionMatches =
    mentionToken === null
      ? []
      : mentionRoster.filter((nick) => nick.toLowerCase().startsWith(mentionToken[2].toLowerCase()))
  const mentionOpen = !mentionDismissed && mentionToken !== null && mentionMatches.length > 0
  const activeMentionIndex =
    mentionOpen && mentionMatches.length > 0 ? Math.min(activeIndex, mentionMatches.length - 1) : 0
  const activeMention = mentionOpen ? mentionMatches[activeMentionIndex] : undefined

  const resizeTextarea = useCallback(() => {
    const element = textareaRef.current
    if (element === null) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, maxTextareaHeightPx)}px`
  }, [maxTextareaHeightPx])

  // Issue #310 — re-clamp an active multi-line draft immediately when the
  // viewport crosses the compact-shell boundary (e.g. device rotation),
  // without writing an inline height on an empty mount.
  useEffect(() => {
    if (textareaRef.current !== null && textareaRef.current.value !== '') {
      resizeTextarea()
    }
  }, [resizeTextarea])

  // Issue #99 — apply the caret promised by a popup pick ('/nick ' → end)
  // right after React commits the new value; then clear the promise. The
  // effect rides the value commits (the only ones that can follow a fill).
  useLayoutEffect(() => {
    const caret = pendingCaretRef.current
    if (caret === null) return
    const element = textareaRef.current
    if (element !== null) element.setSelectionRange(caret, caret)
    pendingCaretRef.current = null
  }, [value])

  const stopTypingSignal = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current)
      idleTimerRef.current = null
    }
    if (typingActiveRef.current) {
      typingActiveRef.current = false
      if (room !== undefined) sendTyping(room.id, false)
      else if (dm !== undefined && dm.manual === true) sendManualDmTyping(dm.peerId, false)
      else if (dm !== undefined && dm.global === true) sendGlobalDmTyping(dm.peerId, false)
      else if (dm !== undefined) sendDmTyping(dm.peerId, false)
    }
  }, [dm, room, sendDmTyping, sendGlobalDmTyping, sendManualDmTyping, sendTyping])

  const signalTyping = useCallback(() => {
    const now = Date.now()
    const signal = (on: boolean) => {
      if (room !== undefined) sendTyping(room.id, on)
      else if (dm !== undefined && dm.manual === true) sendManualDmTyping(dm.peerId, on)
      else if (dm !== undefined && dm.global === true) sendGlobalDmTyping(dm.peerId, on)
      else if (dm !== undefined) sendDmTyping(dm.peerId, on)
    }
    if (!typingActiveRef.current) {
      typingActiveRef.current = true
      lastTypingSentAtRef.current = now
      signal(true)
    } else if (now - lastTypingSentAtRef.current >= TYPING_SIGNAL_THROTTLE_MS) {
      lastTypingSentAtRef.current = now
      signal(true)
    }
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current)
    idleTimerRef.current = window.setTimeout(stopTypingSignal, TYPING_IDLE_STOP_MS)
  }, [dm, room, sendDmTyping, sendGlobalDmTyping, sendManualDmTyping, sendTyping, stopTypingSignal])

  // Clean up any pending idle timer when leaving the room/unmounting.
  useEffect(() => stopTypingSignal, [stopTypingSignal])

  /**
   * Issue #346 (task 2) — the help panel's dismissal contract, following the
   * shared anchored-popover patterns (hooks/useAnchoredPopover) minus the
   * parts that do not fit an in-composer surface: the panel anchors IN FLOW
   * (absolute, bottom-full, inside the composer wrapper — the slash/mention
   * popup spot), so it can never go stale or clip and there is no
   * close-on-scroll/resize, and it is read-only (no focusables), so focus
   * never moves into it. Esc closes AND hands the focus back to the toggle
   * (audit A7); a pointer-down beyond the panel and its toggle closes
   * without stealing focus; the toggle counts as inside, so its own click
   * toggles rather than outside-closes. A modal riding on top (its
   * `data-gritos-overlay` backdrop) is an in-progress flow whose own Esc /
   * backdrop contract governs, never an outside dismissal — the same guard
   * the shared hook keeps.
   */
  useEffect(() => {
    if (!markdownHelpOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMarkdownHelpOpen(false)
        markdownHelpToggleRef.current?.focus()
      }
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      const insidePanel = markdownHelpPanelRef.current?.contains(target) === true
      const insideToggle = markdownHelpToggleRef.current?.contains(target) === true
      const insideOverlay =
        target instanceof Element && target.closest('[data-gritos-overlay]') !== null
      if (!insidePanel && !insideToggle && !insideOverlay) setMarkdownHelpOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [markdownHelpOpen])

  // Issue #349 (task 2) — opening the picker MOVES the focus into the
  // revealed select: the native combobox takes over with the current value
  // highlighted, so arrows/Enter pick natively (#96's keyboard model) and a
  // re-open while armed lands on the armed value.
  useEffect(() => {
    if (ttlPickerOpen) ttlSelectRef.current?.focus()
  }, [ttlPickerOpen])

  /**
   * Issue #349 (task 2) — the picker's dismissal contract, the #346
   * markdown-help effect pattern (window Esc + document pointer-down)
   * scoped to an INLINE reveal that stays in the bar's flow, not a floating
   * panel: Esc closes AND returns the focus to the trigger; a pointer-down
   * beyond the select and its trigger closes without stealing focus; the
   * trigger counts as inside, so its own press toggles rather than
   * outside-closes; and a modal riding on top (its `data-gritos-overlay`
   * backdrop) is an in-progress flow whose own Esc / backdrop contract
   * governs, never an outside dismissal.
   */
  useEffect(() => {
    if (!ttlPickerOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTtlPickerOpen(false)
        ttlToggleRef.current?.focus()
      }
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      const insideSelect = ttlSelectRef.current?.contains(target) === true
      const insideToggle = ttlToggleRef.current?.contains(target) === true
      const insideOverlay =
        target instanceof Element && target.closest('[data-gritos-overlay]') !== null
      if (!insideSelect && !insideToggle && !insideOverlay) setTtlPickerOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [ttlPickerOpen])

  // Issue #391 (task 2) — the recording bar's ONE cadence: a single 1 s
  // interval while recording drives both the visible mm:ss timer and the
  // ~15 s polite-announce refresh (see VOICE_ANNOUNCE_EVERY_S); its
  // cleanup dies with the bar. The elapsed is measured from the UI's own
  // wall-clock start (the module exposes no live duration getter).
  useEffect(() => {
    if (voiceState !== 'recording') return
    const interval = window.setInterval(() => {
      const elapsed = Math.max(0, Date.now() - voiceStartRef.current)
      setVoiceElapsedMs(elapsed)
      const seconds = Math.floor(elapsed / 1000)
      if (seconds > 0 && seconds % VOICE_ANNOUNCE_EVERY_S === 0) {
        setVoiceAnnounce(t('voice.recordingAnnounce', { duration: formatVoiceDuration(elapsed) }))
      }
    }, 1000)
    return () => window.clearInterval(interval)
  }, [voiceState, t])

  // Issue #391 (task 2) — voice lifecycle: the recording belongs to ONE
  // conversation. This cleanup runs on unmount AND on a conversation
  // switch (the key below changes) — the same discipline as the
  // typing-signal cleanup above: the live recorder is cancelled (the
  // module's teardown releases every captured track), a pending
  // startVoiceRecording() is poisoned via the generation bump (its
  // controller is cancelled the moment it resolves), any preview object
  // URL is revoked and the task-3 hand-off state is cleared — whatever
  // conversation renders next starts at rest.
  useEffect(() => {
    return () => {
      voiceGenerationRef.current += 1
      voiceControllerRef.current?.cancel()
      voiceControllerRef.current = null
      if (voicePreviewUrlRef.current !== null) {
        URL.revokeObjectURL(voicePreviewUrlRef.current)
        voicePreviewUrlRef.current = null
      }
      setVoiceState('idle')
      setVoicePreview(null)
      setVoiceAnnounce(null)
      setVoiceError(null)
      setPendingVoiceFile(null)
    }
  }, [conversationKey])

  // Issue #388 (task 2) — the armed reply belongs to ONE conversation: the
  // same conversation-keyed lifecycle discipline as the voice cleanup
  // above (id-level key, cleanup on a switch AND on unmount). A reply
  // armed in #lobby must never surface over the next conversation's
  // composer — the target's excerpt names a row the new view may not even
  // have. The ✕/Escape cancels and task 3's send-clear are the other
  // paths out; `clearReply` is a stable store action, so only a real
  // switch runs this. The guard keeps a disarmed unmount WRITE-FREE: a
  // no-op `clearReply()` still fires the persist middleware's setItem and
  // would re-create a `gritos:ui` envelope the panic wipe (issue #394)
  // just deleted — the wipe's clean-slate assertion depends on nothing
  // touching the ui store after it. (With a target armed, the re-created
  // envelope still carries `sidebarCollapsed` only — the session field
  // never persists — and the wipe reloads the page anyway.)
  useEffect(() => {
    return () => {
      if (useUiStore.getState().replyTarget !== null) clearReply()
    }
  }, [conversationKey, clearReply])

  /** Issue #391 (task 2) — the preview bar's entry: the clip's temporary
   * object URL is created here (playback only) and the composer swaps to
   * the preview state. The controller's session is over either way — its
   * ref clears so a later lifecycle cleanup cannot cancel a finished
   * session into a fresh rejection. */
  const enterVoicePreview = (clip: VoiceRecordingClip, autoStopped: boolean) => {
    const url = URL.createObjectURL(clip.blob)
    voicePreviewUrlRef.current = url
    voiceControllerRef.current = null
    setVoiceAnnounce(null)
    setVoicePreview({ url, clip, autoStopped })
    setVoiceState('preview')
  }

  /**
   * Issue #391 (task 2) — the ONE clip-finalization path, shared by the
   * explicit Stop and the cap's onAutoStop (the module delivers the blob
   * on the single stop() channel only): the resolved clip enters the
   * preview — flagged `autoStopped` so the bar renders the honest cap
   * marker — and a failed halt (a recorder error mid-take) phrases
   * honestly and discards. The generation check makes a promise resolving
   * after a conversation switch/unmount a no-op.
   */
  const settleVoiceClip = (
    controller: VoiceRecordingController,
    generation: number,
    autoStopped: boolean,
  ) => {
    void controller
      .stop()
      .then((clip) => {
        if (voiceGenerationRef.current !== generation) return
        enterVoicePreview(clip, autoStopped)
      })
      .catch(() => {
        if (voiceGenerationRef.current !== generation) return
        setVoiceError(t('voice.recordFailed'))
        setVoiceState('idle')
      })
  }

  /** Issue #391 (task 2) — the mic click IS the gesture startVoiceRecording()
   * needs: while getUserMedia is pending nothing has been captured yet (the
   * composer stays as-is — an honest gap), the controller attaches on
   * resolve and the bar opens with the timer from that moment. A rejection
   * (denied/absent mic) phrases honestly and returns to rest. Stale-open
   * floating chrome (help panel, TTL picker) closes with the mode swap. */
  const startVoiceNote = () => {
    if (voiceState !== 'idle' || voiceStartingRef.current) return
    voiceStartingRef.current = true
    setVoiceError(null)
    setMarkdownHelpOpen(false)
    setTtlPickerOpen(false)
    const generation = voiceGenerationRef.current
    void startVoiceRecording()
      .then((controller) => {
        if (voiceGenerationRef.current !== generation) {
          // The conversation switched (or the composer unmounted) while
          // capture was pending: release the freshly captured mic, touch
          // no state — the new conversation's composer never sees this.
          controller.cancel()
          return
        }
        voiceControllerRef.current = controller
        voiceStartRef.current = Date.now()
        setVoiceElapsedMs(0)
        setVoiceAnnounce(null)
        controller.onAutoStop = () => {
          if (voiceGenerationRef.current !== generation) return
          // The cap halted the recorder: the clip still completes through
          // the SAME stop() path (the module's single delivery channel),
          // and the bar transitions to the preview with the cap marker.
          settleVoiceClip(controller, generation, true)
        }
        setVoiceState('recording')
      })
      .catch(() => {
        if (voiceGenerationRef.current !== generation) return
        setVoiceError(t('voice.startFailed'))
      })
      .finally(() => {
        voiceStartingRef.current = false
      })
  }

  /** Issue #391 (task 2) — the recording bar's Stop: finalize the take. */
  const stopVoiceNote = () => {
    const controller = voiceControllerRef.current
    if (controller === null) return
    settleVoiceClip(controller, voiceGenerationRef.current, false)
  }

  /** Issue #391 (task 2) — the recording bar's Cancel: discard the take and
   * close the bar (the module's cancel is void, idempotent and releases
   * every track). */
  const cancelVoiceNote = () => {
    voiceControllerRef.current?.cancel()
    voiceControllerRef.current = null
    setVoiceState('idle')
  }

  /**
   * Issue #391 (task 2) — closes the preview bar on EVERY exit: the
   * temporary object URL is revoked at the moment the bar closes (the File
   * wraps the blob itself, so the URL was preview-playback only) and the
   * composer returns to rest with the draft text intact.
   */
  const closeVoicePreview = () => {
    if (voicePreviewUrlRef.current !== null) {
      URL.revokeObjectURL(voicePreviewUrlRef.current)
      voicePreviewUrlRef.current = null
    }
    setVoicePreview(null)
    setVoiceState('idle')
  }

  /**
   * Issue #391 (task 2, the task-3 seam) — the preview's Send: builds the
   * File from the clip (named by the issue's `gritos-voice-…` scheme with
   * the probe's extension — mime and extension travel together from the
   * probe, so the name always matches the recorded mime), stores it in
   * `pendingVoiceFile` and returns the composer to rest. The dialog wiring
   * renders FileSendDialog preloaded from that state; nothing else happens
   * here (the observer, when wired, mirrors the same atomic write).
   */
  const sendVoiceNote = () => {
    if (voicePreview === null) return
    const file = new File(
      [voicePreview.clip.blob],
      voiceNoteFilename(new Date(), voiceSupport.extension),
      { type: voicePreview.clip.mime },
    )
    setPendingVoiceFile(file)
    props.onPendingVoiceFile?.(file)
    closeVoicePreview()
  }

  /**
   * Issue #99 — the ONE send path of the composer, used by the plain-text
   * submit and by the executor's send-chat directives alike (/me and the
   * '\/' escape hatch): the 4000-cap is enforced by the caller (submit's
   * canSend gate — a directive's text is never longer than the typed
   * value), the TTL pick rides along, and the mode decides the manager
   * seam. Room sends forward `isAction` so a /me echoes italic locally
   * (Message.isAction, wire-clean); the DM seams take no isAction, so a
   * DM-mode /me sends the action prose as a normal (plain) DM.
   *
   * Issue #388 (task 3) — the armed reply rides the ROOM send: the target's
   * three fields stamp into sendChat's opts (`id` → replyTo, the arm-time
   * excerpt → replyExcerpt, the arm-time nick → replyAuthor; the manager
   * seam stamps the envelope and mirrors the echo — Task 1). Because this
   * function is ALSO the executor's send path, a /me (or the '\/' escape
   * hatch) sent while a reply is armed carries the fields for free — the
   * directive resolves to the same sendText call, so no SlashExecutorContext
   * member is needed (the #389 sendRoomTopic required-seam mold stays
   * unused here; the executor stays reply-blind). The disarm rides the send
   * attempt itself, the same point where the draft clears (the plain
   * submit's clearComposer runs right after this call; a directive's draft
   * cleared first in submit — this call is the moment its content actually
   * leaves). sendChat's local echo is the synchronous "success" even in the
   * queued case (the manager parks the ALREADY-STAMPED envelope in
   * pendingChats and the queued row keeps its reply fields for task 4's
   * quote), so the disarm happens on the room send attempt unconditionally.
   *
   * Issue #388 (task 4) — the DM branches stamp and disarm with the SAME
   * timing: every DM transport's seam (the room-backed sendDm, the manual
   * sendManualDm, the signal sendGlobalDm) now takes the three-field opts
   * — the manager stamps the v4 header and mirrors the echo row, and a
   * queued DM echoes now carrying the fields while the flip-time flush
   * stamps the eventual envelope — so the chip closes on the send attempt
   * in every conversation kind (the draft-clear parity: the async seal/send
   * tail never leaves the chip hanging). The no-reply calls keep the exact
   * two/three-argument byte-identical forms; a reply rides as the fourth
   * argument (an absent ttl keeps its positional slot).
   */
  const sendText = (text: string, isAction?: true) => {
    const ttl = ttlDraft === '' ? undefined : Number(ttlDraft)
    // The render-scope subscription read at the send attempt: the plain
    // send stamps the target as-is, and a directive send — runSlash
    // resolving after the draft cleared — stamps the SAME submit-time
    // target (this closure captured it; nothing can re-arm inside the
    // executor's microtask gap). Shared by every mode branch: the armed
    // target is conversation-kind-agnostic (the chip already is).
    const reply = replyTarget
    const replyOpts =
      reply !== null
        ? {
            replyTo: reply.id,
            replyExcerpt: reply.excerpt,
            replyAuthor: reply.authorNick,
          }
        : undefined
    if (room !== undefined) {
      const opts =
        isAction === true || replyOpts !== undefined
          ? {
              ...(isAction === true ? { isAction: true } : {}),
              ...(replyOpts !== undefined ? replyOpts : {}),
            }
          : undefined
      // The no-ttl/no-opts call keeps the two-argument byte-identical form
      // (the #96 pin): opts stays undefined unless something rides it.
      if (ttl === undefined && opts === undefined) sendChat(room.id, text)
      else if (opts === undefined) sendChat(room.id, text, ttl)
      else sendChat(room.id, text, ttl, opts)
      // Draft-clear == reply-clear: the chip closes on the send attempt.
      if (reply !== null) clearReply()
    } else if (dm !== undefined && dm.manual === true) {
      // Issue #97 — manual channels route through the manual manager.
      if (replyOpts === undefined) {
        if (ttl === undefined) void sendManualDm(dm.peerId, text)
        else void sendManualDm(dm.peerId, text, ttl)
      } else {
        void sendManualDm(dm.peerId, text, ttl, replyOpts)
      }
      // Draft-clear == reply-clear, the room branch's timing.
      if (reply !== null) clearReply()
    } else if (dm !== undefined && dm.global === true) {
      // Issue #105 — signal-backed channels route through the signal
      // manager; the reply rides exactly like the manual branch above.
      if (replyOpts === undefined) {
        if (ttl === undefined) void sendGlobalDm(dm.peerId, text)
        else void sendGlobalDm(dm.peerId, text, ttl)
      } else {
        void sendGlobalDm(dm.peerId, text, ttl, replyOpts)
      }
      if (reply !== null) clearReply()
    } else if (dm !== undefined) {
      // The room-backed DM seam (M3); the reply rides exactly like the
      // manual branch above.
      if (replyOpts === undefined) {
        if (ttl === undefined) void sendDm(dm.peerId, text)
        else void sendDm(dm.peerId, text, ttl)
      } else {
        void sendDm(dm.peerId, text, ttl, replyOpts)
      }
      if (reply !== null) clearReply()
    }
  }

  /** Empties the composer after its content left (sent or executed). */
  const clearComposer = () => {
    setValue('')
    setHint(null)
    stopTypingSignal()
    requestAnimationFrame(resizeTextarea)
  }

  /** Runs the executor with the real seams; sends what comes back. */
  const runSlash = async (parsed: SlashCommand) => {
    const directive = await executeSlashCommand(parsed, createSlashExecutorContext())
    if (directive.type === 'send-chat') sendText(directive.text, directive.isAction)
  }

  const submit = () => {
    if (!canSend) return
    const parsed = parseSlashCommand(value)
    if (parsed === null) {
      // Plain chat: the pre-#99 path, byte-identical sends.
      sendText(value)
      clearComposer()
      return
    }
    if (parsed.kind === 'unknown') {
      // NEVER sent; the hint sits next to the input, the text stays for
      // fixing (the executor's own unknown branch is the headless path).
      setHint(t('slash.unknownCommand'))
      return
    }
    if (parsed.kind === 'error') {
      // Known verb, rejected arguments: the executor's wording, inline.
      setHint(slashErrorLine(parsed))
      return
    }
    // A real command or the escape hatch: the content leaves the composer
    // either way, so clear first (a second Enter cannot double-run an
    // async command) and execute through the executor's seams.
    clearComposer()
    void runSlash(parsed)
  }

  /**
   * Issue #99 — a popup pick. Zero-arg commands execute immediately (the
   * input clears); argument commands fill '/verb ' with the caret at the
   * end and let the user type the argument (the space closes the popup).
   */
  const selectCandidate = (def: SlashCommandDef) => {
    if (def.arity === 'none') {
      clearComposer()
      // The parser turns the bare verb into the canonical zero-arg command
      // (it cannot fail for a table row with no argument to reject).
      const parsed = parseSlashCommand(`/${def.verb}`)
      if (parsed?.kind === 'command') void runSlash(parsed)
      return
    }
    const filled = `/${def.verb} `
    setValue(filled)
    setHint(null)
    pendingCaretRef.current = filled.length
    requestAnimationFrame(resizeTextarea)
  }

  /**
   * Audit D13 — a mention pick: the @-token under the caret ('@' + the
   * partial nick) is replaced with the completed `@nick ` — one trailing
   * space closes the token and dismisses the popup. PLAIN composer text:
   * the mention chips render through the existing markdown highlighting and
   * the wire format is untouched (nothing but the composer's value
   * changes). Text after the caret survives (the token is replaced, not the
   * rest of the line), and the caret lands after the inserted space via the
   * pendingCaretRef promise (the same mechanism as a slash pick).
   */
  const insertMention = (nick: string) => {
    const caretNow = Math.min(caret, value.length)
    const before = value.slice(0, caretNow)
    const match = MENTION_TOKEN_PATTERN.exec(before)
    if (match === null) return
    const tokenStart = before.length - match[2].length - 1 // the '@'
    const caretAfter = tokenStart + 1 + nick.length + 1
    const filled = `${value.slice(0, tokenStart)}@${nick} ${value.slice(caretNow)}`
    setValue(filled)
    // The state caret follows the promise the pendingCaretRef effect
    // applies to the DOM: without it the (stale) pre-insert caret would
    // keep matching the old token prefix and the popup would stay open.
    setCaret(caretAfter)
    setHint(null)
    pendingCaretRef.current = caretAfter
    requestAnimationFrame(resizeTextarea)
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submit()
  }

  if (room === undefined && dm === undefined) return null

  // Issue #103 phase 4 — the file dialog mounts for the active mode: room
  // mode offers the connected-peer selector and the room/public encryption
  // notice, DM mode fixes the recipient and always announces the DM key.
  // Issue #391 (task 3) — the SAME two mode instances host the voice-note
  // hand-off: while `pendingVoiceFile` holds a clip, the dialog is open
  // preloaded with it (`presetFile`; the attach flow keeps it undefined and
  // keeps its picker). Cancel and send-refusal close it and clear the
  // hand-off state — the preset is discarded by its OWNER here (the clip
  // blob dies with the state; the preview URL was already revoked when the
  // preview bar closed, so the dialog does no URL work) — and a send flows
  // through the SAME `onSend` seam, so the receiver's consent experience is
  // byte-for-byte the standard flow. The manual-DM impossibility, asserted:
  // the mic is gated by `fileSendsAllowed` (task 2 — a manual channel has
  // no file host), so `pendingVoiceFile` can never be SET there; the
  // `voicePreset` guard re-checks it at the render level, so even state set
  // out of band renders no preset dialog on a manual channel (and the
  // attach path cannot open one there either — its button is hidden).
  const voicePreset = fileSendsAllowed ? pendingVoiceFile : null
  const voiceDialogOpen = voicePreset !== null
  const fileDialog =
    room !== undefined ? (
      <FileSendDialog
        open={fileDialogOpen || voiceDialogOpen}
        presetFile={voicePreset ?? undefined}
        onClose={() => {
          setFileDialogOpen(false)
          setPendingVoiceFile(null)
        }}
        roomId={room.id}
        peers={room.peers}
        encryptedRoom={room.hasPassword}
        onSend={(peerId, file) => fileTransfers.sendRoomFile(room.id, peerId, file)}
      />
    ) : dm !== undefined ? (
      <FileSendDialog
        open={fileDialogOpen || voiceDialogOpen}
        presetFile={voicePreset ?? undefined}
        onClose={() => {
          setFileDialogOpen(false)
          setPendingVoiceFile(null)
        }}
        dmPeer={{ peerId: dm.peerId, nickname: dm.peerNick ?? dm.peerId }}
        onSend={(peerId, file) => fileTransfers.sendDmFile(peerId, file)}
      />
    ) : null

  return (
    <>
      {/* Audit B5 — the composer is the bottom-most surface, where the home
          indicator floats over content in standalone mode (viewport-
          fit=cover, index.html): the old `py-2` splits so the bottom keeps
          its 0.5rem floor but grows to the inset (`pb-safe-*`, index.css; 0
          elsewhere, so browser/desktop layouts are unchanged).
          Issue #310 — 2-column CSS Grid keeps the single Send button anchored
          beside the textarea on row 1 on narrow phones (`max-sm`) while
          secondary tools wrap independently on row 2, and restores Send to
          the right end of row 2 on `sm:` without changing DOM / Tab order.
          Issue #312 — that grid moves onto an inner wrapper capped to
          `max-w-3xl` and centered (`mx-auto`), aligning the composer's
          content with the feed's centered reading column; the border/
          surface/padding chrome stays full-bleed on the form strip, and
          `relative` moves to the wrapper so both popups (`absolute
          bottom-full left-0`) still anchor above the textarea's left edge. */}
      <form
        aria-label={t('chat.composerLabel')}
        onSubmit={handleSubmit}
        className="border-t border-border bg-surface-glass px-3 pt-2 pb-safe-2"
      >
        {/* Issue #388 (task 2) — the reply preview chip: the composer's
            armed reply, rendered ABOVE the input as its own row inside the
            centered composer column (the same `max-w-3xl mx-auto` cap, so
            chip and composer align). Deliberately NOT gated on `voiceState`
            — it is state disclosure, not floating anchored chrome: while a
            voice take is live the target is still armed, and hiding the
            chip would pretend otherwise (the recording bar replaces only
            the composer CONTENT below). The chip NEVER renders markdown:
            the excerpt is plain text nodes on one CSS-truncated line (the
            stored excerpt was already hard-capped to the wire's
            REPLY_EXCERPT_MAX_LENGTH at arm time — MessageItem). The FULL
            context rides the `role="note"` container's aria-label («Replying
            to <nick>: <excerpt>») — the calm house treatment: no live
            region (the arming feedback is the activating Reply button's own
            business; a persistent annotation is a note, not an
            announcement), and the ✕ carries its own accessible name and the
            TTL chip's ghost + HIT_AREA recipe. Cancelling stays available
            while the composer is `blocked` (a disconnected DM) — cancelling
            is not sending. */}
        {replyTarget !== null && (
          <div
            role="note"
            aria-label={t('common.replyChipLabel', {
              nick: replyTarget.authorNick,
              excerpt: replyTarget.excerpt,
            })}
            className="mx-auto mb-1.5 flex w-full max-w-3xl items-center gap-1.5 rounded-lg border border-border-strong bg-bg px-2.5 py-1 text-xs"
          >
            {/* Audit C1 — the ↩ glyph is the shared ReplyIcon (aria-hidden);
                the container's aria-label carries the state. */}
            <ReplyIcon size={12} className="shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate text-muted">
              <span className="font-medium text-text">{replyTarget.authorNick}</span>{' '}
              {replyTarget.excerpt}
            </span>
            <button
              type="button"
              aria-label={t('common.replyChipDismiss')}
              title={t('common.replyChipDismiss')}
              onClick={clearReply}
              className={
                buttonStyle('ghost', 'shrink-0 rounded-full px-1 text-muted hover:text-text') +
                ` ${HIT_AREA}`
              }
            >
              <CloseIcon size={12} />
            </button>
          </div>
        )}
        <div
          className={
            voiceState === 'idle'
              ? 'relative mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1.5 rounded-xl border border-border-strong bg-bg px-2.5 pt-2 pb-1.5 shadow-elevated-sm focus-within:border-accent'
              : 'relative mx-auto w-full max-w-3xl'
          }
        >
          {/* Issue #391 (task 2) — all floating composer chrome and the
              composer content itself render only at rest: the recording and
              preview bars REPLACE the composer while a voice note is in
              flight, and a value stale-parsed as a '/'-token must not float
              its popup above the recording bar. */}
          {voiceState === 'idle' && slashOpen && (
            <ul
              id={SLASH_LISTBOX_ID}
              role="listbox"
              aria-label={t('slash.popupLabel')}
              className="gritos-popover-in absolute bottom-full left-0 z-20 mb-1.5 max-h-64 w-full max-w-md overflow-y-auto rounded-xl border border-border-strong bg-surface py-1 shadow-elevated-md"
            >
              {slashCandidates.map((def, index) => (
                <li
                  key={def.verb}
                  id={`${SLASH_OPTION_ID_PREFIX}-${def.verb}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  // Hover only syncs the highlight; picking happens on click.
                  onMouseEnter={() => setActiveIndex(index)}
                  // The popup must never steal the focus from the textarea.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectCandidate(def)}
                  className={`flex cursor-pointer flex-col gap-0.5 px-3 py-1.5 ${
                    index === activeIndex ? 'bg-bg' : ''
                  }`}
                >
                  <code className="font-mono text-sm text-text">{def.usage}</code>
                  <span className="text-xs text-muted">{def.help}</span>
                </li>
              ))}
            </ul>
          )}
          {voiceState === 'idle' && mentionOpen && (
            /* Audit D13 — the @-mention popup: the slash popup's rendering
               pattern verbatim (floating above the composer, C2 elevation,
               options never focusable so the textarea keeps the focus), fed
               by the conversation roster. Mutually exclusive with the slash
               popup by construction. */
            <ul
              id={MENTION_LISTBOX_ID}
              role="listbox"
              aria-label={t('chat.mentionPopupLabel')}
              className="gritos-popover-in absolute bottom-full left-0 z-20 mb-1.5 max-h-64 w-full max-w-md overflow-y-auto rounded-xl border border-border-strong bg-surface py-1 shadow-elevated-md"
            >
              {mentionMatches.map((nick, index) => (
                <li
                  key={nick}
                  id={`${MENTION_OPTION_ID_PREFIX}-${index}`}
                  role="option"
                  aria-selected={index === activeMentionIndex}
                  onMouseEnter={() => setActiveIndex(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => insertMention(nick)}
                  className={`flex cursor-pointer items-center gap-0.5 px-3 py-1.5 text-sm ${
                    index === activeMentionIndex ? 'bg-bg' : ''
                  }`}
                >
                  {/* The '@' echo is chrome (muted); the nick itself is the
                      completion's data. Plain composer text goes out — the
                      chip styling happens at render, per the highlighting. */}
                  <span className="text-muted">@</span>
                  <span className="font-medium text-text">{nick}</span>
                </li>
              ))}
            </ul>
          )}
          {voiceState === 'idle' && markdownHelpOpen && (
            /* Issue #346 (task 2) — the floating Markdown cheat sheet: the
               slash/mention popups' rendering spot and C2 elevation, opened
               UPWARD (bottom-full) above the whole wrapper so it never
               covers the textarea while open. Bounded to the bar (`w-full
               max-w-md`, the popup recipe) it stays inside a ~375 px phone
               viewport — the #335 lesson: never wider than the anchored
               shell — and `max-h-64 overflow-y-auto` bounds it on short
               screens like the popups. Non-modal by contract: no focus
               trap, no focusable content (focus stays wherever it was —
               usually the composer), typing continues underneath, and only
               the toggle click, Esc or a pointer-down outside close it. */
            <div
              ref={markdownHelpPanelRef}
              id={MARKDOWN_HELP_PANEL_ID}
              role="group"
              aria-label={t('chat.markdownHelpPanelLabel')}
              className="gritos-popover-in absolute bottom-full left-0 z-20 mb-1.5 max-h-64 w-full max-w-md overflow-y-auto rounded-xl border border-border-strong bg-surface p-2 shadow-elevated-md"
            >
              <ul className="flex flex-col gap-0.5 py-1">
                {MARKDOWN_HELP_ROWS.map((row) => (
                  <li
                    key={row.syntax}
                    className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-2 py-1 text-xs"
                  >
                    <code className="font-mono text-text">{row.syntax}</code>
                    <span aria-hidden="true" className="text-muted">
                      →
                    </span>
                    <span className="min-w-0 flex-1 text-muted">{t(row.effectKey)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {/* Issue #391 (task 2) — the composer content (textarea, helper bar
              and Send) renders only at rest: while a voice note is being
              recorded the recording bar replaces the whole grid content, and
              while a clip is in preview the preview bar does. The layout
              decision, documented: REPLACE, not overlay — recording is a
              short, two-exit mode (Cancel/Stop) where a live composer
              underneath would only invite typing into a take that a
              conversation switch would discard anyway, an overlay above the
              feed would cover content, and the full swap keeps every hit
              floor trivially (the bar is its own row with the shared button
              recipe). The form strip's chrome (border/surface/padding) is
              untouched, so the shift is one row height, and the draft text
              survives: the value state persists, so returning to rest
              restores the textarea with it. */}
          {voiceState === 'idle' && (
            <textarea
              ref={textareaRef}
              rows={1}
              aria-label={t('chat.messageAria')}
              // Issue #346 — the plain copy everywhere: the composer no longer
              // advertises Markdown in the placeholder (the always-on hint
              // span this advertising used to match is gone).
              placeholder={t('chat.messagePlaceholder')}
              value={value}
              disabled={blocked}
              // Issue #99 — ARIA combobox pattern for the slash popup: the
              // textarea keeps the focus and announces the active candidate
              // through aria-activedescendant (the options are never focusable).
              // Audit A12 — the pattern is honest only while a popup is
              // actually open (the code's own gating: a `/`-token value with
              // candidates and no Esc dismissal). Audit D13 — the mention
              // popup rides the SAME gating: either open popup turns the
              // textarea into a combobox naming ITS listbox, and at rest —
              // plain text, an empty composer, a dismissed token or a
              // candidate-less token — the textarea announces as a plain
              // textarea, never as a phantom collapsed combobox; the popup keys
              // are gated on the same open conditions, so the keyboard contract
              // is unchanged.
              role={slashOpen || mentionOpen ? 'combobox' : undefined}
              aria-expanded={slashOpen || mentionOpen || undefined}
              aria-controls={
                slashOpen ? SLASH_LISTBOX_ID : mentionOpen ? MENTION_LISTBOX_ID : undefined
              }
              aria-activedescendant={
                activeCandidate !== undefined
                  ? `${SLASH_OPTION_ID_PREFIX}-${activeCandidate.verb}`
                  : mentionOpen
                    ? `${MENTION_OPTION_ID_PREFIX}-${activeMentionIndex}`
                    : undefined
              }
              aria-autocomplete={slashOpen || mentionOpen ? 'list' : undefined}
              onChange={(event) => {
                setValue(event.target.value)
                // Audit D13 — the caret rides every edit (the @-token is
                // anchored at it); jsdom-independent: real browsers report the
                // fresh caret here too.
                setCaret(event.target.selectionStart)
                setSlashDismissed(false)
                setMentionDismissed(false)
                setActiveIndex(0)
                setHint(null)
                resizeTextarea()
                if (event.target.value !== '') signalTyping()
              }}
              onBlur={stopTypingSignal}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  // Audit D15 — the composerEnter preference gates the plain
                  // Enter. In 'newline' mode a bare Enter (no Ctrl/Cmd, no
                  // Shift, no open popup) falls through to the textarea's
                  // native line break: sending waits for Ctrl/Cmd+Enter, the
                  // Send button or a popup pick. Everything else keeps the
                  // exact pre-D15 bindings: the default 'send' mode sends,
                  // Shift+Enter breaks the line in BOTH modes (it never enters
                  // this branch), Ctrl/Cmd+Enter sends in both modes, and an
                  // open slash/mention popup keeps picking on Enter in both
                  // modes (the D13/A12 popup precedence wins over the mode).
                  const newlineThrough =
                    composerEnter === 'newline' &&
                    !event.ctrlKey &&
                    !event.metaKey &&
                    activeCandidate === undefined &&
                    activeMention === undefined
                  if (newlineThrough) return
                  event.preventDefault()
                  // Popup open: Enter picks the active candidate, never sends
                  // (the slash popup wins if both states were somehow live —
                  // they are mutually exclusive by construction).
                  if (activeCandidate !== undefined) selectCandidate(activeCandidate)
                  else if (activeMention !== undefined) insertMention(activeMention)
                  else submit()
                  return
                }
                if (activeCandidate !== undefined) {
                  switch (event.key) {
                    case 'ArrowDown':
                      event.preventDefault()
                      setActiveIndex((index) => (index + 1) % slashCandidates.length)
                      return
                    case 'ArrowUp':
                      event.preventDefault()
                      setActiveIndex(
                        (index) => (index - 1 + slashCandidates.length) % slashCandidates.length,
                      )
                      return
                    case 'Tab':
                      // Shift+Tab keeps its normal focus-move meaning.
                      if (!event.shiftKey) {
                        event.preventDefault()
                        selectCandidate(activeCandidate)
                      }
                      return
                    case 'Escape':
                      event.preventDefault()
                      setSlashDismissed(true)
                      return
                  }
                } else if (activeMention !== undefined) {
                  // Audit D13 — the mention popup's keyboard model, the slash
                  // popup's exact contract: ↑ ↓ cycle with wraparound, Enter
                  // and Tab insert (Shift+Tab keeps its focus-move meaning),
                  // Esc dismisses (typing re-opens).
                  switch (event.key) {
                    case 'ArrowDown':
                      event.preventDefault()
                      setActiveIndex((index) => (index + 1) % mentionMatches.length)
                      return
                    case 'ArrowUp':
                      event.preventDefault()
                      setActiveIndex(
                        (index) => (index - 1 + mentionMatches.length) % mentionMatches.length,
                      )
                      return
                    case 'Tab':
                      if (!event.shiftKey) {
                        event.preventDefault()
                        insertMention(activeMention)
                      }
                      return
                    case 'Escape':
                      event.preventDefault()
                      setMentionDismissed(true)
                      return
                  }
                } else if (event.key === 'Escape') {
                  // Issue #388 (task 2) — the armed reply chip cancels FIRST
                  // (the composer's Escape layering: the slash/mention popups
                  // are inner layers whose branches already handled and
                  // returned above; any OUTER layer — the quick switcher, a
                  // modal — owns window-level Escape before the focused
                  // composer ever sees the key). A second Esc (chip now
                  // disarmed) clears a stale hint.
                  if (replyTarget !== null) {
                    event.preventDefault()
                    clearReply()
                    return
                  }
                  setHint(null)
                }
              }}
              className="col-start-1 col-end-3 row-start-1 min-h-10 max-h-36 compact-shell:max-h-24 w-full min-w-0 resize-none border-0 bg-transparent px-1 py-1 text-sm outline-none disabled:opacity-50"
            />
          )}
          {/* Audit A5 — every control in this bar carries a ≥40 px hit area
              (`min-h-10` / ACTION_AREA, hitArea.ts): the audit measured the
              Send button at 28 px and the TTL select / Attach at 26 px. The
              fonts stay as they are — only the clickable box grows, and the
              bar keeps its single row (items-center). */}
          {/* Audit I5 — on phones the bar may wrap: the DM status spans below
              take their own full-width last row (`max-sm:order-last
              max-sm:basis-full`, the B1/B2 idiom) because their Spanish copy
              (the ~150-char disconnected hint, the compat-blocked notices —
              #93's 62-char legacy line and #298's ~100-char outdated-app one)
              squeezed into a ~140 px column between Attach and Send, clipping
              the TTL select down to its bare chevron (the select now mounts
              only while the TTL picker is open — issue #349, task 2 — and
              the wrap classes stay). At ≥640 px the bar is the untouched
              single row. */}
          {voiceState === 'idle' && (
            <div className="col-start-1 col-end-2 row-start-2 flex min-w-0 items-center gap-1 text-xs text-muted max-sm:flex-wrap sm:gap-1.5">
              {/* Issue #346 (task 2) — the Markdown help toggle, leading the
                helper row in the slot the always-on hint span vacated: help
                is now opt-in, one quiet ghost control. Visible in BOTH
                Enter modes and on phones (no `hidden sm:inline` scoping —
                help is most needed there), and enabled while the composer
                is blocked (reading help is passive, the board-toggle
                precedent). aria-expanded + aria-controls name the open
                panel; the accessible name and tooltip are the same
                localized phrase.
                A5 — the ACTION_AREA box keeps the ≥40 px floor; C4 — the
                ghost variant, like the chip ✕. */}
              <button
                ref={markdownHelpToggleRef}
                type="button"
                aria-label={t('chat.markdownHelpToggle')}
                title={t('chat.markdownHelpToggle')}
                aria-expanded={markdownHelpOpen}
                aria-controls={markdownHelpOpen ? MARKDOWN_HELP_PANEL_ID : undefined}
                onClick={() => setMarkdownHelpOpen((open) => !open)}
                className={
                  buttonStyle('ghost', 'rounded-lg px-2 py-1.5 text-muted hover:text-text') +
                  ` ${ACTION_AREA}`
                }
              >
                <MarkdownIcon />
              </button>
              {/* Audit D15 — the newline-mode helper line: names the send paths
                (Ctrl/Cmd+Enter, and the always-visible Send button) that
                replace plain Enter — without it a newline-mode composer would
                give no visible clue of how to send. Issue #346 — 'send' mode
                renders nothing here (the always-on Markdown tips are gone).
                The span keeps its `hidden sm:inline` scoping: phones keep the
                Send button as the always visible affordance. */}
              {composerEnter === 'newline' && (
                <span className="hidden sm:inline">{t('chat.enterNewlineHint')}</span>
              )}
              {/* Issue #349 (task 2) — the TTL picker collapsed behind a timer
                icon (the task-1 button recipe): the always-mounted ghost
                trigger reveals the SAME native select on demand — the
                native select element is kept, not reimplemented, so #96's
                keyboard model survives — and the focus moves into it on
                open (the effect above). aria-expanded carries the picker
                state and the accessible name/tooltip reuse the select's own
                localized vocabulary (chat.ttlToggle). Picking a value
                collapses back to the icon with the focus riding along;
                Esc and an outside pointer-down close through the dismissal
                effect. Hard-blocked together with the composer on a
                disconnected or compat-blocked DM peer, still usable while a
                room is queueing. */}
              <button
                ref={ttlToggleRef}
                type="button"
                aria-label={t('chat.ttlToggle')}
                title={t('chat.ttlToggle')}
                aria-expanded={ttlPickerOpen}
                disabled={blocked}
                onClick={() => setTtlPickerOpen((open) => !open)}
                className={
                  buttonStyle('ghost', 'rounded-lg px-2 py-1.5 text-muted hover:text-text') +
                  ` ${ACTION_AREA}`
                }
              >
                <TimerIcon />
              </button>
              {ttlPickerOpen && (
                /* Issue #96 — the native select itself (keyboard-operable by
                 construction), revealed only while the picker is open: the
                 exact pre-#349 element. Audit D16 — the themed StyledSelect
                 chrome (native semantics kept, OS artwork stripped); the
                 text size stays this bar's `text-xs`. */
                <StyledSelect
                  ref={ttlSelectRef}
                  aria-label={t('common.ttlSelectLabel')}
                  value={ttlDraft}
                  disabled={blocked}
                  onChange={(event) => {
                    setTtlDraft(event.target.value)
                    // Any selection change collapses back to the icon; the
                    // focus rides to the trigger so the keyboard round trip
                    // continues from there.
                    setTtlPickerOpen(false)
                    ttlToggleRef.current?.focus()
                  }}
                  className="max-w-full text-xs"
                >
                  <option value="">{t('common.noExpiryLabel')}</option>
                  {TTL_CHOICES.map((seconds) => (
                    <option key={seconds} value={seconds}>
                      {ttlChoiceLabel(seconds)}
                    </option>
                  ))}
                </StyledSelect>
              )}
              {ttlDraft !== '' && (
                /* Audit D7 (P1) — the expiry pick silently persisted across
                 sends, indicated only by the small native select's changed
                 option. While an expiry is armed (non-default), a visible
                 accent chip (the C8 accent border/text vocabulary) rides
                 beside the timer icon as the bar's visible armed state (and
                 beside the revealed select while the picker is open): the
                 localized label reuses the picked option's exact copy, and
                 the ✕ (C4 ghost + A5 hit area) resets the pick to the
                 default. Layout stays on the bar's single row: the chip is
                 `min-h-10` — the same floor the select already sets — and
                 flex keeps everything on one line (items-center). */
                <span className="inline-flex min-h-10 max-w-full items-center gap-0.5 rounded-full border border-accent py-0.5 pl-2.5 pr-1 text-xs text-accent">
                  <span>
                    {t('common.ttlChipLabel', { choice: ttlChoiceLabel(Number(ttlDraft)) })}
                  </span>
                  <button
                    type="button"
                    aria-label={t('common.ttlChipDismiss')}
                    title={t('common.ttlChipDismiss')}
                    onClick={() => setTtlDraft('')}
                    className={
                      buttonStyle('ghost', 'rounded-full px-1 text-accent hover:text-text') +
                      ` ${HIT_AREA}`
                    }
                  >
                    <CloseIcon size={12} />
                  </button>
                </span>
              )}
              {/* Issue #103 phase 4 — the attachment entry: opens the pre-send
              dialog with the file picker, the encryption notice and the
              recipient scope. Blocked with the composer on a disconnected or
              compat-blocked DM peer (a refused transfer teaches nothing new)
              and hidden on manual channels, whose engine has no file host.
              Issue #349 (task 1) — icon-only: the paperclip carries the
              affordance, the localized copy survives as tooltip
              (files.attachButton) and accessible name (files.attachLabel),
              and the compact icon padding keeps ACTION_AREA's ≥40 px floor. */}
              {fileSendsAllowed && (
                <button
                  type="button"
                  aria-label={t('files.attachLabel')}
                  title={t('files.attachButton')}
                  disabled={blocked}
                  onClick={() => setFileDialogOpen(true)}
                  className={
                    buttonStyle('ghost', 'rounded-lg px-2 py-1.5 text-muted hover:text-text') +
                    ` ${ACTION_AREA}`
                  }
                >
                  <PaperclipIcon />
                </button>
              )}
              {/* Issue #391 (task 2) — the voice-note mic, the attach entry's
                recipe verbatim: icon-only (MicIcon), the secondary variant,
                ACTION_AREA's ≥40 px floor, hard-blocked with the composer on
                a disconnected or compat-blocked DM peer (recording into a
                guaranteed refusal teaches nothing new — the attach
                rationale) and gated by the same file-send rule (a voice
                note IS a file send end to end, so manual channels — whose
                engine has no file host — never see it). The click IS the
                user gesture startVoiceRecording() needs; the visibility
                probe is memoized once per mount (static per browser
                session). */}
              {voiceSupport.supported && fileSendsAllowed && (
                <button
                  type="button"
                  aria-label={t('voice.micAria')}
                  title={t('voice.micAria')}
                  disabled={blocked}
                  onClick={startVoiceNote}
                  className={
                    buttonStyle('ghost', 'rounded-lg px-2 py-1.5 text-muted hover:text-text') +
                    ` ${ACTION_AREA}`
                  }
                >
                  <MicIcon />
                </button>
              )}
              {/* Issue #300 (§12.7) — the drawing board toggle (the attachment
                recipe). Issue #349 (task 1) — icon-only: the pencil glyph with
                board.open as its tooltip (the key also names ChatLayout's
                floating board panel). aria-pressed still carries the open
                state — the non-color signal — and the button still turns
                primary while the board is open; drawing solo is legitimate,
                so the button ignores the composer's blocked state. */}
              {props.board !== undefined && (
                <button
                  type="button"
                  aria-label={t('board.openAria')}
                  title={t('board.open')}
                  aria-pressed={props.board.open}
                  onClick={props.board.onToggle}
                  className={
                    buttonStyle(
                      props.board.open ? 'primary' : 'ghost',
                      props.board.open
                        ? 'rounded-lg px-2 py-1.5'
                        : 'rounded-lg px-2 py-1.5 text-muted hover:text-text',
                    ) + ` ${ACTION_AREA}`
                  }
                >
                  <PencilIcon />
                </button>
              )}
              {/* Audit G2 (issue #267) — the disconnected state is no longer a
                dead end: the status spells out BOTH paths out of it (a shared
                room again, or a manual DM) and wires the one natural action —
                the shared contact flow opener, which is exactly the "start a
                manual DM with their fingerprint" path (the fingerprint itself
                stays copyable in the DM header above). Manual channels keep
                the bare RF-04 wording: their disconnect is the WebRTC link
                dying, not a shared-room loss, so the room guidance would lie
                and their reconnect path is the blob wizard, not this seam. */}
              {disconnected &&
                (dm?.manual === true ? (
                  <span className="text-accent max-sm:order-last max-sm:basis-full" role="status">
                    {t('dm.peerDisconnected')}
                  </span>
                ) : (
                  <span
                    className="flex flex-wrap items-center gap-x-2 gap-y-1 text-accent max-sm:order-last max-sm:basis-full"
                    role="status"
                  >
                    {t('dm.disconnectedHint')}
                    {onOpenContact !== undefined && (
                      <button
                        type="button"
                        onClick={onOpenContact}
                        className={buttonStyle('secondary', 'px-2 text-xs') + ` ${ACTION_AREA}`}
                      >
                        {t('dm.manualDmAction')}
                      </button>
                    )}
                  </span>
                ))}
              {/* Issue #93/#298 task 4 — the compat-blocked peer's hint: the
                state-appropriate line (legacy build vs outdated app), exactly
                one, same slot and role="status" rendering as the disconnected
                states above. Issue #405 (task 3) — the cold gate-announcing
                target rides the same slot with `dm.gatedPeer`. */}
              {blockedHintKey !== null && (
                <span className="text-accent max-sm:order-last max-sm:basis-full" role="status">
                  {t(blockedHintKey)}
                </span>
              )}
              {/* Audit D12 (P2) — the room queue note ('Queued until connected…')
                is REMOVED, not reworded: it rendered for every not-yet-connected
                room, and one static line cannot be accurate across the three
                states that land here — a healthy empty room (the default
                first-run state; the feed's D11 narrative owns it), the
                transient 'Found N people — connecting…' handshake (the peer is
                NOT alone, so an 'you're alone' reword would lie) and a real
                network `error` (the E1 header label + NetworkErrorBanner own
                it). Each state already has its owner, and once a message
                actually queues the D9 per-row 'Queued — not sent yet' marker
                says so at the point of relevance. Sends still queue locally —
                only the note is gone. The DM states above keep the accent: a
                disconnected or compat-blocked peer IS a problem. */}
              {/* Issue #99 — the rejected-submit hint (unknown verb, parse-level
              error): same static role="status" region pattern as the DM
              states above; transient by content, cleared on edit/send/Esc.
              Audit C8 — an error hint speaks in text-danger, while the DM
              statuses above stay on the accent and the room queue note (H1)
              on the muted neutral. */}
              {hint !== null && (
                <span className="text-danger max-sm:order-last max-sm:basis-full" role="status">
                  {hint}
                </span>
              )}
              {/* Issue #391 (task 2) — the voice-flow's honest failure line (a
                rejected mic start or a mid-take recorder error): the same
                status-slot pattern as the hint above, cleared on the next
                start attempt or conversation change. */}
              {voiceError !== null && (
                <span className="text-danger max-sm:order-last max-sm:basis-full" role="status">
                  {voiceError}
                </span>
              )}
              {showCounter && (
                <span
                  className={`ml-auto tabular-nums ${overLimit ? 'font-semibold text-accent' : ''}`}
                  aria-live="polite"
                >
                  {value.length}/{MAX_PLAINTEXT_LENGTH}
                </span>
              )}
            </div>
          )}
          {/* Audit C4 — the Send primary from the shared variant: gains the
              press (`active:opacity-80`) state, and the disabled step joins
              the single 50 % opacity the rest of the app uses.
              Issue #310 — direct grid child of the centered column wrapper
              (DOM order stays textarea → toolbar → Send for desktop Tab
              flow) with explicit `text-xs` so desktop typography stays
              byte-identical. */}
          {voiceState === 'idle' && (
            <button
              type="submit"
              disabled={!canSend}
              className={
                buttonStyle(
                  'primary',
                  'col-start-2 col-end-3 row-start-2 shrink-0 self-end rounded-lg px-3.5 py-1.5 text-xs',
                ) + ` ${ACTION_AREA}`
              }
            >
              {t('common.send')}
            </button>
          )}
          {voiceState === 'recording' && (
            /* Issue #391 (task 2) — the recording bar: the live timer (the
               single 1 s cadence), the honest cap note and the two exits.
               Cancel discards (the controller's cancel releases every
               track); Stop finalizes into the preview. The sr-only polite
               live region repeats the running duration every ~15 s (the
               VOICE_ANNOUNCE_EVERY_S cadence — never per tick), rendering
               empty between announcements so nothing is re-announced. The
               red dot is decoration (the title carries the state). */
            <div
              role="group"
              aria-label={t('voice.recordingTitle')}
              className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-border-strong bg-bg px-3 py-2 shadow-elevated-sm"
            >
              <span aria-live="polite" className="sr-only">
                {voiceAnnounce}
              </span>
              <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full bg-danger" />
              <span className="font-medium text-text">{t('voice.recordingTitle')}</span>
              <span className="tabular-nums text-text">{formatVoiceDuration(voiceElapsedMs)}</span>
              <span className="text-muted">{t('voice.capNote')}</span>
              <span className="ml-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={cancelVoiceNote}
                  className={buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
                >
                  {t('voice.cancel')}
                </button>
                <button
                  type="button"
                  onClick={stopVoiceNote}
                  className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
                >
                  {t('voice.stop')}
                </button>
              </span>
            </div>
          )}
          {voiceState === 'preview' && voicePreview !== null && (
            /* Issue #391 (task 2) — the preview bar: the clip plays through
               an <audio controls> whose src is the temporary object URL
               (created at preview entry, revoked the moment this bar closes
               on every exit — the File wraps the blob itself, the URL was
               never persisted anywhere). The duration renders as visible
               text and as the audio's accessible name; the honest cap
               marker replaces the plain heading when the 5-minute limit
               auto-stopped the take. Send hands the File to the task-3
               seam; Re-record and Discard both discard-to-rest (the calmer
               default — the mic never re-opens without a fresh, explicit
               gesture). */
            <div
              role="group"
              aria-label={
                voicePreview.autoStopped ? t('voice.autoStopped') : t('voice.previewTitle')
              }
              className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-border-strong bg-bg px-3 py-2 shadow-elevated-sm"
            >
              <span className="font-medium text-text">
                {voicePreview.autoStopped ? t('voice.autoStopped') : t('voice.previewTitle')}
              </span>
              <span className="tabular-nums text-muted">
                {formatVoiceDuration(voicePreview.clip.durationMs)}
              </span>
              <audio
                controls
                src={voicePreview.url}
                aria-label={t('voice.durationAria', {
                  duration: formatVoiceDuration(voicePreview.clip.durationMs),
                })}
                className="max-w-full"
              />
              <span className="ml-auto flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={sendVoiceNote}
                  className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
                >
                  {t('voice.send')}
                </button>
                <button
                  type="button"
                  onClick={closeVoicePreview}
                  className={buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
                >
                  {t('voice.rerecord')}
                </button>
                <button
                  type="button"
                  onClick={closeVoicePreview}
                  className={
                    buttonStyle('ghost', 'px-2 py-1.5 text-xs text-muted hover:text-text') +
                    ` ${ACTION_AREA}`
                  }
                >
                  {t('voice.discard')}
                </button>
              </span>
            </div>
          )}
        </div>
      </form>
      {fileDialog}
    </>
  )
}
