import { useEffect, memo, useRef, useState } from 'react'
import { MarkdownRenderer } from '../../lib/markdown/render'
import { authorColor } from '../../lib/color'
import { disambiguatedNickname } from '../../lib/nickname'
import { formatFullDateTime, formatTimeHHMM } from '../../lib/feed'
import {
  getRoomSelfPeerId,
  getSelfPeerId,
  muteFromUi,
  toggleReaction,
  unmuteFromUi,
} from '../../lib/p2p/roomManager'
import { REACT_EMOJIS, REPLY_EXCERPT_MAX_LENGTH, type ReactEmoji } from '../../lib/p2p/protocol'
import { useT, type TranslationKey } from '../../i18n/index'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import {
  CheckIcon,
  CopyIcon,
  DoubleCheckIcon,
  EllipsisIcon,
  LockIcon,
  MutedSpeakerIcon,
  ReplyIcon,
  SmileIcon,
  TimerIcon,
} from '../common/icons'
import { muteAuthorAction, reactionChipTooltip, reactQuickPickLabel } from '../settings/messages'
import { showToast, showUndoToast } from '../common/toastStore'
import { useUiStore } from '../../stores/useUiStore'
import { useAppStore } from '../../stores/useAppStore'
import { roomModeBadge } from '../../lib/rooms'
import type { Message, Peer } from '../../stores/useAppStore'

/** One aggregated chip: a whitelisted emoji and the peerIds reacting with it. */
interface ReactionChip {
  emo: ReactEmoji
  peerIds: readonly string[]
}

/**
 * Audit A5 — the inline 🙂/🔇 affordances ride the text author line (a
 * ~16 px tall row), so a real 40×40 box would stretch every message row
 * and shift the baseline. An absolutely-positioned `before` pseudo-element
 * expands the clickable area to ≥40×40 px (the ~16-20 px button + 12 px on
 * every side) with zero layout impact. The expanded box overlaps the
 * non-interactive bubble edges above and below — the same small-overlap
 * override the audit allows for the sidebar leave ✕.
 */
const INLINE_HIT_AREA = 'relative before:absolute before:-inset-3 before:content-[""]'

/**
 * Audit D1 (P1) — the row actions stop being permanent chrome next to the
 * timestamp. Issue #311 — since the bubbles, the buttons float in an
 * absolutely positioned rail beside the bubble's inner edge: out of flow,
 * so a reveal shifts nothing by construction, and rendered transparent
 * until the pointer hovers the row (`group-hover`) or keyboard focus moves
 * into it (`group-focus-within` — tabbing to a transparent button reveals
 * it). The ~150 ms fade rides the C6 reduced-motion guard through the
 * `motion-safe:` variant (Tailwind's default transition duration; under
 * `reduce` the reveal snaps). On coarse pointers hover does not exist, so
 * the whole rail drops out (`pointer-coarse:hidden`, the B7-verified v4
 * media-query variant) and the per-row ⋯ menu trigger takes over (it stays
 * INSIDE the bubble: the author header on others' rows, the D4 meta
 * cluster on own).
 */
const HOVER_REVEAL =
  'pointer-coarse:hidden opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 motion-safe:transition-opacity'

/**
 * Issue #311 — the bubble's corner classes for one row: fully rounded
 * (`rounded-xl`) on group starts and ends, flattening ONLY the corner that
 * faces a continuation inside the same group — the top corner when the
 * previous row continues into this one (`grouped`), the bottom corner when
 * this row continues into the next (`groupedAfter`), on the right for own
 * bubbles and mirrored on the left for others'. Pure, so the grouped
 * rhythm is decidable from the props alone.
 */
function bubbleRadiusClass(own: boolean, grouped: boolean, groupedAfter: boolean): string {
  if (!grouped && !groupedAfter) return 'rounded-xl'
  if (own) {
    if (grouped && groupedAfter) return 'rounded-xl rounded-tr-sm rounded-br-sm'
    return grouped ? 'rounded-xl rounded-tr-sm' : 'rounded-xl rounded-br-sm'
  }
  if (grouped && groupedAfter) return 'rounded-xl rounded-tl-sm rounded-bl-sm'
  return grouped ? 'rounded-xl rounded-tl-sm' : 'rounded-xl rounded-bl-sm'
}

/**
 * Issue #98 — chips ordered by count (descending), ties broken by the fixed
 * whitelist order, so every peer derives the exact same row from the same
 * reactions map.
 */
function aggregateReactions(reactions: NonNullable<Message['reactions']>): ReactionChip[] {
  return (REACT_EMOJIS as readonly ReactEmoji[])
    .map((emo) => ({ emo, peerIds: reactions[emo] ?? [] }))
    .filter((chip) => chip.peerIds.length > 0)
    .sort((a, b) => b.peerIds.length - a.peerIds.length)
}

/**
 * Issue #98 — toggle routing derived from the message's own `roomId`, so the
 * memo contract stays untouched (no new props): room rows broadcast on their
 * swarm; `dm:<peerId>` rows (the identification every DM append stamps) send
 * the directed payload (`to`), mirroring how DM sends work — the manager
 * resolves the first shared room to ride. Trackerless manual channels
 * (`dm:manual:…`, issue #97) have no room swarm to carry the `react` action,
 * so they never offer the affordance at all.
 */
function reactToMessage(roomId: string, messageId: string, emo: string): void {
  if (roomId.startsWith('dm:')) {
    const peerId = roomId.slice('dm:'.length)
    if (peerId.startsWith('manual:')) return
    toggleReaction(roomId, messageId, emo, peerId)
    return
  }
  toggleReaction(roomId, messageId, emo)
}

/**
 * Issue #388 (task 4) — the quoted context line a reply row renders above
 * its body. `original` is MessageFeed's in-window resolution of the row's
 * `replyTo` (undefined when the row quotes nothing or the feed did not
 * resolve — standalone mounts; null when the id is not in the in-memory
 * window). The original is a valid jump target only when it is a REAL user
 * row: system lines and failed-decrypt placeholders are never reply
 * targets (task 2's arming gate mirrored on the render side), so resolving
 * to one keeps the quote non-interactive.
 */
function quoteTargetOf(
  original: Message | null | undefined,
): Message | null {
  if (original === undefined || original === null) return null
  if (original.kind !== 'user' || original.encrypted === true) return null
  return original
}

/**
 * Issue #388 (task 4) — the quote's excerpt, single-line and capped: the
 * payload's `replyExcerpt` (the sender's send-time copy — it survives the
 * original's expiry, the issue's O(1)-rendering decision) with the
 * resolvable original's text as the field-level-dropped fallback, sliced to
 * REPLY_EXCERPT_MAX_LENGTH. `truncatedByCap` flags the cap's own cut (an
 * excerpt AT the cap may have been shortened — the ellipsis below marks it
 * honestly; an exactly-cap-length original is a benign false positive).
 */
function quoteExcerptOf(message: Message, original: Message | null): string | null {
  const raw = message.replyExcerpt ?? (original !== null ? original.text : undefined)
  if (raw === undefined) return null
  const excerpt = raw.slice(0, REPLY_EXCERPT_MAX_LENGTH)
  return excerpt.length >= REPLY_EXCERPT_MAX_LENGTH ? `${excerpt}…` : excerpt
}

/**
 * One feed row (spec §10.4). Issue #311 — every user message renders inside
 * a soft, theme-aware bubble: the row's first element carries `data-bubble`
 * and the `--gritos-bubble-*` surface + border pair (`bg-bubble-other` /
 * `bg-bubble-own` plus their border utilities, wired by the Task 1 tokens),
 * `px-3 py-2` padding and `rounded-xl` ends — author in a stable
 * hash-indexed color (audit A1: a fixed AA-checked palette entry as a CSS
 * token reference — the own nickname in the accent token), HH:MM from the
 * author's ts, Markdown-subset body with mention highlighting. Own messages
 * align right and carry the dimmed ✓/✓✓ receipt marker. System lines
 * ('— nick joined —', FIFO separator) render centered and muted, unboxed.
 *
 * Issue #95 — another peer's message row carries a discreet inline mute
 * affordance (accessible name 'Mute @nick') whenever the author is a
 * peer with a known fingerprint: it keys the local mute list on the
 * identity fingerprint, never the spoofable nickname. It imports the
 * manager helper directly (the same seam ChatLayout uses for joinRoom) so
 * no callback prop destabilizes the memo contract below.
 *
 * Issue #98 — every user row also carries the reaction affordances:
 * - A small opener button (accessible name 'Reaccionar') that opens the
 *   7-whitelist quick-pick bar on click AND on focus, so touch and keyboard
 *   users reach it without hover. Audit D1 — on fine pointers the row
 *   actions (opener + mute) are revealed by row hover OR keyboard
 *   focus-within; on coarse pointers the inline buttons drop out and the
 *   per-row ⋯ menu carries the same actions (menu → bar → pick replaces
 *   the old tap → bar → pick, with identical handlers and labels).
 * - The bar itself shows while the pointer hovers the row (desktop) or the
 *   opener/menu entry was activated (pinned); Escape, an outside blur or a
 *   pick dismiss it. Visibility is React state, not CSS classes, so closed
 *   buttons leave the accessibility tree entirely (no hidden tab stops).
 *   Audit D3 (P1) — it renders OUT of flow (absolute below the row), so
 *   opening it overlays the feed instead of pushing later rows down; see
 *   the comment at its render site for the full rationale.
 * - The aggregated chips row under the bubble: one toggle button per emoji
 *   ('👍 3', aria-pressed = own reaction), tooltip listing the reactor
 *   nicknames. Reactor peerIds resolve through the peers prop the row
 *   already receives (DM feeds pass the one-entry peer list) and the own
 *   peerId comes from the manager's `getSelfPeerId` seam; both clicks route
 *   through the manager's `toggleReaction` imported directly — again no
 *   callback props.
 *
 * Audit D1 (P1) — the 🙂/🔇 affordances sat permanently next to the
 * timestamp (measured evidence: permanent visual noise on a minimalist
 * feed). They are now revealed by row hover OR keyboard focus-within on
 * fine pointers (opacity only — the space stays reserved, no feed shift),
 * while coarse pointers get a small, muted, always-visible ⋯ trigger next
 * to the timestamp opening a per-row menu with the SAME actions, i18n
 * labels and store calls (the PeerList menu pattern: role=menu/menuitem,
 * Esc / outside-pointer-down / focus-leave dismissal, closes after an
 * action). The reaction bar's open/close behavior is unchanged (audit D3
 * moved it out of flow — it now overlays the feed with zero shift).
 *
 * Audit D4 (P1) — an own message used to take three visual lines (measured
 * ≈55 px vs ≈39 px for others' one-line rows: nickname + HH:MM, body, then
 * the receipt marker on its own line). Own rows now skip the author line
 * entirely — the nickname is always you — and the HH:MM + ✓/✓✓ receipt
 * render as ONE atomic meta cluster INLINE at the trailing edge of the
 * body: a short own message is a single visual line, and a wrapped body
 * flows the cluster naturally after the last word (`inline-flex` keeps it
 * in the text flow; it only ever wraps AS A WHOLE — never splitting the
 * time from the receipt — thanks to `whitespace-nowrap`). The D1 row
 * actions (⋯ trigger + 🙂 opener) and the recovered badge ride the same
 * cluster on own rows with their exact classes and labels, and the
 * reaction bar keeps its row-root `top-full right-0` anchor.
 *
 * Audit D5 (P2) — consecutive rows of the same author group: MessageFeed
 * computes the pure rule (`lib/feed.ts` `belongsToGroup`: same authorId
 * within five minutes, same local day, no system line in between) and this
 * row receives it as the `grouped` prop. A continuation row of ANOTHER
 * author drops the repeated nickname but KEEPS the visible HH:MM (the
 * simpler reading of the audit's "author shown once, time on hover"
 * proposal — always-visible times stay scannable and need no hover or
 * `title` fallback to remain accessible); the D1 actions, the badge and
 * the bar all keep their spots on the now shorter author line. Grouped OWN
 * rows render EXACTLY the D4 shape (body + trailing meta — there was never
 * a nick to drop), so `grouped` only tightens their spacing. First-of-group
 * rows are untouched, and spacing tightens subtly: a continuation row pulls
 * itself up 2 px against the feed's uniform 6 px gap (issue #311's
 * `gap-1.5`, `-mt-0.5`) — a tighter group rhythm, no cramming. Reactions,
 * mute, TTL, receipts stay per-message and are untouched by grouping.
 *
 * Issue #311 — bubble geometry and the hover rail. The bubble is the row's
 * FIRST element (`data-bubble`, `max-w-[85%]` with `min-w-0` — a wide code
 * block scrolls horizontally inside instead of stretching the row; issue
 * #312 tightens the cap to `sm:max-w-[75%]` from the 640 px edge, so
 * desktop bubbles read comfortably inside the centered reading column) and
 * deliberately ships NO `overflow-hidden`, so the ⋯ menu dropdown and the
 * A5 `before:-inset-3` hit areas never clip against the rounded corners.
 * Corner rhythm: the feed also derives `groupedAfter` (this row continues
 * into its successor under the same belongsToGroup rule, never across the
 * unread divider) and `bubbleRadiusClass` flattens only the corner facing a
 * continuation — `rounded-tr-sm`/`rounded-br-sm` on own bubbles, mirrored
 * left on others' — so a burst reads as one soft column with crisp outer
 * corners and every group break (author change, 5-minute gap, system line,
 * day break, unread divider) resets the shape. The fine-pointer row actions
 * (🙂 / copy / 🔇) leave the text lines entirely: they float in an
 * absolutely positioned rail beside the bubble's inner edge (`right-full`
 * on own rows, `left-full` on others', vertically centered, out of flow —
 * the D1 reveal shifts nothing). On coarse pointers the rail hides and the
 * ⋯ trigger keeps its spot inside the bubble (author header on others'
 * rows, the D4 meta cluster on own). The reaction bar stays anchored to the
 * row root and the chips row stays directly beneath the bubble — both out
 * of the bubble's box, so neither can jitter it.
 *
 * Audit D7 (P1) — a self-destructing message (one carrying `expiresAt`) was
 * invisible as such: nothing rendered the TTL, so recipients could not tell
 * a row will vanish. Such rows now render a small timer badge right after
 * the HH:MM — on own rows inside the D4 trailing meta cluster, on others'
 * rows on the author line — with the localized hint and the expiry's
 * absolute local time (aria-label + title; the icon is the aria-hidden
 * TimerIcon). Presentation only: TTL semantics, the sweep and the composer
 * control are untouched.
 *
 * Audit D9 (P2) — a queued own message looked exactly like a delivered one:
 * in a searching room the row showed the same ✓ receipt although the
 * envelope was still parked in the manager's pendingChats queue (§10.3) and
 * no peer held it. Own rows whose `queued` flag is set now render a distinct
 * pending marker in the receipt slot — the hollow clock (the shared
 * TimerIcon, D7's glyph) plus a muted "Queued" label, with a
 * "Queued — not sent yet" aria-label instead of the receipt's — until the
 * first peer join flushes the queue (the manager clears the flag) and the
 * ordinary ✓/✓✓ receipt takes over. A delivered status always wins over a
 * stale flag. Room-only by construction: DM echoes append only after a
 * successful directed send, so DM rows never carry the flag.
 *
 * Issue #298 (spec RF-04) — an own DM whose receipt window
 * (`DM_RECEIPT_WINDOW_MS` since its `ts`) elapsed without any receipt used
 * to sit as an in-flight-looking ✓ forever (F3): a version-gated drop never
 * produces a receipt, and nothing distinguished it from "still traveling".
 * Own `dm:` rows whose `receiptUnconfirmed` flag the store's sweep set now
 * render a third receipt-slot state: the ✓ glyph STAYS (the message was
 * genuinely handed to the transport) plus a muted "not confirmed" fragment,
 * and the span speaks "Sent — not confirmed yet" instead of the receipt
 * labels — honest, subtle (no error chrome), and deliberately NOT a loss
 * claim. Non-latching like `queued`: the cue renders only while the status
 * is still 'sent', so a late receipt flips the row to ✓✓ and the cue is
 * gone. Rooms never surface it — the renderer requires the `dm:` roomId on
 * top of the flag, and the sweep only walks the DM slices (room-chat
 * receipt aggregation would make the cue lie in both directions).
 *
 * Audit A11 (P3) — the bare HH:MM timestamp is ambiguous across days: the
 * `<time>` element now carries a `title` with the full local date-time
 * (`lib/feed.ts` `formatFullDateTime`, deterministic digit arithmetic —
 * deliberately no `Intl`, the i18n runtime's no-locale-format rule stands),
 * so hovering the timestamp disambiguates the day. One shared element serves
 * both row shapes; the visible HH:MM itself is untouched.
 *
 * Audit D13 (P2) — copy-message: every user row gains a copy affordance on
 * BOTH per-row surfaces — a hover/focus-within-revealed inline button (the
 * shared CopyIcon, D1's reveal vocabulary; on own rows it rides the D4
 * trailing meta cluster) and, on coarse pointers, a «Copy message» entry in
 * the ⋯ menu (which therefore now renders on every user row: copying needs
 * neither a swarm nor a fingerprint, so a manual-channel row without
 * reactions/mute still gets its menu). The clipboard receives the body's
 * RAW markdown source (`message.text`, what the wire carried), never the
 * rendered HTML, and the shared H2 toast confirms («Copied») or honestly
 * reports a denied clipboard (`common.copyFailed`) — the Sidebar/DmHeader
 * pattern. System lines keep no affordances.
 *
 * Issue #388 (task 2) — every replyable user row (a chat/dm row with an id;
 * NOT the system lines, which early-return before any affordance, and NOT
 * the failed-decrypt `encrypted: true` placeholders, which have no real
 * text to quote) gains a Reply affordance on BOTH per-row surfaces — a ↩
 * hover-rail button (leading the rail) and a «Reply» entry in the ⋯ menu.
 * Activating either arms the composer's reply target: a memory-only
 * UI-store session field (`useUiStore.armReply` — the composer is this
 * row's sibling with no prop chain, the same seam discipline as the
 * reaction/mute/copy imports) that ChatInput's preview chip reads; task 3
 * consumes it at send time.
 *
 * Issue #388 (task 4) — the quoted context line: a row carrying reply
 * fields (`replyTo`/`replyExcerpt`/`replyAuthor`, the mirrored envelope
 * fields) renders a calm, muted header line ABOVE its body, INSIDE the
 * bubble — ↩ glyph (the shared ReplyIcon), the quoted author's nick
 * (payload `replyAuthor` first — it survives the original's expiry — with
 * the resolvable original's `authorNick` as the field-level-dropped
 * fallback) and a single-line plain-text excerpt capped at
 * REPLY_EXCERPT_MAX_LENGTH with an ellipsis when the cap did the cutting.
 * The excerpt is NEVER markdown: plain text nodes only. When the original
 * is still in the feed's in-memory window (MessageFeed resolves `replyTo`
 * and passes the row down), the quote is a real button (accessible name
 * «Go to the replied message») whose click scrolls the original row into
 * view (the row root carries `data-message-id`, the scroll is a plain
 * `scrollIntoView` over the feed's scroller semantics); when it is not,
 * the quote is a non-interactive line — the excerpt IS the content. Only a
 * reply that lost BOTH the original AND its excerpt (a field-level-dropped
 * payload) renders the honest fallback line «original message no longer
 * available». Own rows render the quote identically; system lines
 * early-return before any of it, and `encrypted` placeholders are excluded
 * from the resolvable-target set (never reply targets, task 2).
 *
 * Issue #102 — a recovered row (opt-in history gossip, `recovered: true`)
 * keeps the full bubble vocabulary — author, HH:MM, Markdown body — but is
 * rendered slightly dimmed (an opacity step, the system lines' muted
 * spirit while staying bubble-styled), honestly labeling provenance under
 * the feed's recovered separator.
 *
 * Issue #153 — nickname display authority: the author line renders the
 * author's ANNOUNCED nickname (`peers[authorId].nickname`, the presence
 * entry bound to its DTLS-authenticated transport identity) while the author
 * is present; the per-envelope `nick` is display-only and renders ONLY for
 * authors that already left (their announced entry is gone). The RF-06
 * duplicate suffix runs on the announced source, so a peer announcing
 * `mallory` cannot post a row that renders as a bare `alice`. Recovered rows
 * (whose `from`/`nick` the sharer declares) additionally carry a visible
 * recovered badge: a replayed row can never pass as an ordinary row of the
 * peer it names.
 *
 * Issue #405 (task 4) — the per-row sealed badge: a row carrying the
 * local-only `Message.sealed` flag (stamped by the append paths on every row
 * whose content traveled sealed — ALL DMs and password/sealed-room rows,
 * own echoes included; public-room rows stay unmarked, absence IS the honest
 * "not end-to-end encrypted" signal) renders a small aria-hidden lock glyph
 * in the metadata row (right after the TTL badge, before the recovered
 * badge, on BOTH row shapes) with a context-distinct tooltip/accessible
 * name: DM rows speak the E2EE fact (`feed.sealedRowDm`), room rows reuse
 * the room-header mode badge tooltips verbatim (`chat.modeBadgePrivateTitle`
 * / `chat.modeBadgeSealedTitle`, picked by the room record's join-time
 * markers through the shared `roomModeBadge` pure — no wording fork).
 * Failed-decrypt placeholders (`encrypted: true`) never carry the flag and
 * render exactly as before; the flag is display state only — receipts,
 * reactions and every other row behavior are untouched.
 *
 * Wrapped in React.memo (M6, RNF-03): every prop is stable while the
 * message is unchanged — `message` is immutable, `peers`/`mentionCandidates`
 * keep their identity across message appends and `ownNickname` rarely
 * changes — so appending to the feed re-renders only the new row, not the
 * whole history. The own-nickname slice is subscribed ONCE in MessageFeed
 * and passed down (no per-row store subscriptions in list rows).
 */
export const MessageItem = memo(function MessageItem(props: {
  message: Message
  /** Audit D5 — true when this row continues the previous row's group. */
  grouped: boolean
  /**
   * Issue #311 — true when this row continues into the NEXT row's group
   * (the mirror of `grouped`); flattens the bubble's trailing corner.
   * Optional on purpose: omitted renders as false, so direct MessageItem
   * mounts (e.g. the /me rendering tests) keep the fully rounded bubble.
   */
  groupedAfter?: boolean
  peers: readonly Peer[]
  mentionCandidates: readonly string[]
  ownNickname: string
  /**
   * Issue #388 (task 4) — MessageFeed's resolution of this row's `replyTo`
   * against the in-memory window: the original row, `null` when the id is
   * absent, and `undefined` when there is nothing to resolve (no `replyTo`,
   * or a standalone mount without the feed). A primitive-presence prop on
   * purpose: rows without `replyTo` always get `undefined`, so the memo
   * contract stays untouched for them, and a resolution flip re-renders
   * exactly the quote rows whose affordance changes.
   */
  quotedOriginal?: Message | null
}) {
  // Issue #98 — bar visibility lives in two orthogonal flags: `hovered`
  // follows the pointer, `pinned` is the click/focus-open state. Hooks run
  // before the system-line early return (they are unconditional per row;
  // a row's kind never changes for its key).
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  // Issue #119 — locale subscription (hooks stay before the system-line
  // early return): a language switch re-renders every mounted row.
  const t = useT()
  // Audit D1 — the touch menu (the ⋯ trigger): open/closed per row. Same
  // hook discipline as the flags above: a row's kind never changes for its
  // key, so the hooks are unconditional.
  const [menuOpen, setMenuOpen] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  // Issue #388 (task 2) — the Reply action's store seam, subscribed as the
  // action only (a stable reference, so the row never re-renders from it).
  // The composer is this row's SIBLING under ChatLayout (no prop chain —
  // the same reason the reactions/mute/copy paths import their seams
  // directly instead of taking callbacks, keeping the memo contract
  // untouched), so the armed reply target travels through the memory-only
  // UI-store session field (`replyTarget`) that ChatInput's preview chip
  // reads.
  const armReply = useUiStore((state) => state.armReply)
  // Issue #405 (task 4) — the room row's badge variant source: the room
  // record's join-time mode markers, resolved through the SAME pure
  // `roomModeBadge` the header badge uses (sealed beats password beats
  // public). A PRIMITIVE selector on purpose (the ownNickname discipline:
  // the value is join-time-fixed, so rows re-render only if a record's
  // markers ever flipped — they cannot mid-session): the selector runs per
  // store write but its boolean output keeps every unrelated append a no-op
  // for this row. DM rows never read rooms (their roomId is `dm:*`); a
  // standalone mount without a room record degrades to the password-room
  // variant — the honest default for a keyed row of unknown mode.
  const roomMode = useAppStore((state) => {
    const room = state.rooms[props.message.roomId]
    return room === undefined ? ('private' as const) : roomModeBadge(room)
  })

  // Audit D1 — PeerList menu dismissal: Escape closes it wherever focus
  // sits (window level) and a pointer-down outside the row closes it.
  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    const onPointerDown = (event: MouseEvent) => {
      if (rowRef.current !== null && !rowRef.current.contains(event.target as Node)) {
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

  if (props.message.kind === 'system') {
    return <p className="my-1 text-center text-xs text-muted">{props.message.text}</p>
  }

  const own = props.message.authorId === 'self'
  // Issue #153 — display authority: the author's ANNOUNCED nickname (the
  // presence entry bound to its DTLS-authenticated transport identity) is
  // what renders while the author is present; the per-envelope `nick` —
  // picked by the sender per message and bound to nothing — is display-only
  // and surfaces ONLY for authors that already left (their announced entry
  // is gone). RF-06 disambiguation runs on the SAME announced list, so a
  // spoofed envelope nick can never render as a bare other-peer name: while
  // the author is present its row shows the announced name (suffixed when
  // duplicated), never the envelope's claimed one.
  const authorPeer = props.peers.find((peer) => peer.id === props.message.authorId)
  const displayName = own
    ? props.ownNickname
    : disambiguatedNickname(
        authorPeer?.nickname ?? props.message.authorNick,
        props.message.authorId,
        props.peers as Peer[],
      )
  // Issue #95 — the author affordance needs the author's entry (its live
  // fingerprint): unknown or fingerprint-less authors offer nothing to key
  // the mute on, so no affordance renders. Issue #153 — the accessible name
  // carries the DISPLAYED nickname (the same source as the row above).
  const authorFingerprint = own ? null : (authorPeer?.fingerprint ?? null)
  // Audit D2 — the mute is no longer silent: when it lands, the undo toast
  // (App-mounted, shared with the PeerList paths) confirms «Muted @nick»
  // and its Undo button calls the exact inverse — unmute by the same
  // fingerprint. A failed mute (malformed fingerprint, full list) stays
  // honest: no toast for a mute that did not happen. Both triggers of this
  // closure (the hover-revealed inline button and the D1 touch-menu entry)
  // get the toast through this one seam.
  const muteAuthor =
    authorFingerprint === null
      ? null
      : () => {
          if (!muteFromUi(authorFingerprint, displayName)) return
          showUndoToast({
            message: t('common.mutedToast', { nickname: displayName }),
            onUndo: () => {
              unmuteFromUi(authorFingerprint)
            },
          })
        }

  // Issue #98 — reaction affordances. Manual channels (no room swarm) get
  // none: `reactToMessage` would silently drop the toggle.
  const reactionsOffered = !props.message.roomId.startsWith('dm:manual:')
  const chips =
    reactionsOffered && props.message.reactions !== undefined
      ? aggregateReactions(props.message.reactions)
      : []
  // Issue #142 — the local reaction peerId: the one of the room the message
  // belongs to (issue #154 correction: every swarm shares ONE peerId per
  // page load, so this equals the swarm-seam value whenever the room has
  // resolved it); DM rows (`dm:` roomIds) fall back to the active-view seam
  // of `getSelfPeerId`.
  const selfId = getRoomSelfPeerId(props.message.roomId) || getSelfPeerId()
  // Reactor peerIds → nicknames for the chip tooltip: the peers list the row
  // already receives (one entry on DM feeds), falling back to the raw peerId
  // for unknown peers; the own peerId resolves to the own nickname.
  const reactorNicknames = (peerIds: readonly string[]): string[] =>
    peerIds.map(
      (id) =>
        props.peers.find((peer) => peer.id === id)?.nickname ??
        (id === selfId ? props.ownNickname : id),
    )
  const react = (emo: string) => {
    if (reactionsOffered) reactToMessage(props.message.roomId, props.message.id, emo)
    setPinned(false) // a pick dismisses the bar
  }
  const barVisible = reactionsOffered && (hovered || pinned)

  // Audit D13 (P2) — copy-message: the clipboard receives the body's RAW
  // markdown source (`message.text` — the same string the wire carried),
  // never the rendered HTML. Feedback rides the shared H2 toast: success
  // «Copied», honest warning on a denied clipboard — the exact
  // Sidebar/DmHeader/PeerList pattern. Available on EVERY user row (own and
  // others', any channel kind): copying needs no swarm and no fingerprint.
  const copyMessage = () => {
    void navigator.clipboard
      ?.writeText(props.message.text)
      .then(() => {
        showToast({ kind: 'success', message: t('common.copied') })
      })
      .catch(() => {
        showToast({ kind: 'warning', message: t('common.copyFailed') })
      })
  }

  // Issue #388 (task 2) — the Reply affordance: every user row past the
  // system-line early return carries an id (the Message contract), so the
  // only honest gate left is the failed-decrypt placeholder — an
  // `encrypted: true` row renders the RF-05 🔒 line instead of the real
  // text, so there is nothing to quote and no author worth naming: no
  // Reply there. Unlike the reaction gate (which needs a room swarm and
  // drops manual channels), arming a reply is a purely LOCAL store write —
  // no wire call happens until task 3's send wiring — so every chat/dm row
  // qualifies, manual channels included.
  const replyOffered = props.message.encrypted !== true
  // The target the composer's chip shows: the row's displayed name (the
  // issue #153 announced-nickname authority, resolved at arm time) and the
  // body's raw text truncated to the wire's excerpt cap — the chip then
  // renders the stored excerpt verbatim and task 3 can pass it straight
  // through the send seam's `replyExcerpt` (already within REPLY_EXCERPT_MAX_LENGTH).
  const replyToMessage = () => {
    armReply({
      id: props.message.id,
      authorNick: displayName,
      excerpt: props.message.text.slice(0, REPLY_EXCERPT_MAX_LENGTH),
    })
  }

  // Issue #388 (task 4) — the quoted context line (the derivation the
  // helpers above keep pure). The quote renders on any user row carrying
  // reply fields; the resolvable original upgrades it to a jump button.
  const quotedOriginal = quoteTargetOf(props.quotedOriginal)
  const quoteNick =
    props.message.replyAuthor ?? (quotedOriginal !== null ? quotedOriginal.authorNick : undefined)
  const quoteExcerpt = quoteExcerptOf(props.message, quotedOriginal)
  // The same honest gate as the Reply affordance above: a failed-decrypt
  // placeholder never renders a quote (the 🔒 row has no quoted context to
  // show), and system lines never reach this code (the early return).
  const quoteOffered =
    props.message.encrypted !== true &&
    (props.message.replyTo !== undefined || props.message.replyExcerpt !== undefined)
  // The jump: scroll the ORIGINAL row into view. The row root carries
  // `data-message-id` (the only DOM anchor the feed rows expose), so the
  // feed's scroller semantics decide the rest — a plain scrollIntoView.
  const goToQuotedOriginal = () => {
    if (props.message.replyTo === undefined) return
    document
      .querySelector(`[data-message-id="${CSS.escape(props.message.replyTo)}"]`)
      ?.scrollIntoView({ block: 'center' })
  }
  const quoteLine =
    quoteOffered &&
    (quoteExcerpt !== null ? (
      quotedOriginal !== null ? (
        /* Resolvable original: a real button — the a11y name is the
           action («Go to the replied message»), the visible content is
           the quote itself. Calm and muted, inside the bubble's top; the
           single-line excerpt truncates via CSS too (a narrow bubble). */
        <button
          type="button"
          aria-label={t('chat.quoteGoTo')}
          title={t('chat.quoteGoTo')}
          onClick={goToQuotedOriginal}
          className="mb-1 flex w-full min-w-0 items-center gap-1 border-l-2 border-border pl-2 text-left text-xs text-muted hover:text-text"
        >
          <ReplyIcon size={12} className="shrink-0" />
          {quoteNick !== undefined && (
            <span className="shrink-0 font-medium">{quoteNick}</span>
          )}
          <span className="min-w-0 flex-1 truncate">{quoteExcerpt}</span>
        </button>
      ) : (
        /* Unresolvable original WITH an excerpt: the excerpt IS the
           content — the same line, non-interactive. */
        <span className="mb-1 flex w-full min-w-0 items-center gap-1 border-l-2 border-border pl-2 text-xs text-muted">
          <ReplyIcon size={12} className="shrink-0" />
          {quoteNick !== undefined && (
            <span className="shrink-0 font-medium">{quoteNick}</span>
          )}
          <span className="min-w-0 flex-1 truncate">{quoteExcerpt}</span>
        </span>
      )
    ) : (
      /* No excerpt AND unresolvable (a field-level-dropped reply): the
         honest fallback line, non-interactive like its sibling above. */
      <span className="mb-1 flex w-full min-w-0 items-center gap-1 border-l-2 border-border pl-2 text-xs text-muted">
        <ReplyIcon size={12} className="shrink-0" />
        {t('chat.quoteUnavailable')}
      </span>
    ))

  // Audit D4 — the row chrome that BOTH row shapes render, extracted once:
  // other-author rows keep every piece on the author line, own rows carry
  // the same elements on the body's trailing meta cluster — identical JSX,
  // accessible labels and classes, so D1's hover reveal, the touch menu and
  // the provenance badge behave exactly the same on either shape. (Each row
  // renders them in exactly one branch; they are plain elements, so the
  // memo contract is untouched.)
  const timeEl = (
    // Audit A11 (P3) — the visible HH:MM is ambiguous across days; the
    // native tooltip carries the full local date-time (deterministic, no
    // Intl — the locale-neutral format rule stands). The same element rides
    // both row shapes (author line / D4 meta cluster), so one title covers
    // every message timestamp.
    <time
      dateTime={new Date(props.message.ts).toISOString()}
      title={formatFullDateTime(props.message.ts)}
      className="text-muted"
    >
      {formatTimeHHMM(props.message.ts)}
    </time>
  )
  const recoveredBadge =
    props.message.recovered === true ? (
      // Issue #153 — visible provenance marker: a recovered row's author
      // attribution (`from`/`nick`) is whatever the sharing peer declared,
      // so the row must never pass as an ordinary row of the peer it names.
      // The badge rides the separator's provenance labeling.
      <span
        className={`shrink-0 rounded-full border px-1 text-xs text-muted ${
          // Issue #311 — the badge border harmonizes with the bubble it
          // rides: the own-bubble border token on own rows, the generic
          // hairline on others'.
          own ? 'border-bubble-own-border' : 'border-border'
        }`}
        title={t('feed.recoveredRowNote')}
      >
        {t('feed.recoveredRowBadge')}
      </span>
    ) : null
  // Audit D7 (P1) — self-destructing messages were invisible as such: a row
  // carrying `expiresAt` now renders a small timer badge so recipients can
  // tell the message will vanish. Same pattern as the own-row receipt span
  // (aria-hidden icon; the span's aria-label/title speak) with the
  // localized hint and the expiry's absolute local HH:MM — the same clock
  // render as the row time; the audit's countdown stays optional and is not
  // built here. The badge is information, not an action: it stays visible
  // (no hover reveal) and rides the row's meta line right after the HH:MM
  // on BOTH shapes — the D4 trailing cluster on own rows, the author line
  // on others'.
  const ttlHint =
    props.message.expiresAt !== undefined
      ? t('feed.ttlRowHint', { time: formatTimeHHMM(props.message.expiresAt) })
      : null
  const ttlBadge =
    ttlHint !== null && (
      <span className="text-xs text-muted" aria-label={ttlHint} title={ttlHint}>
        {/* Audit C1 — the timer glyph is the shared TimerIcon (aria-hidden);
            the span's aria-label/title keep speaking the hint. */}
        <TimerIcon size={12} />
      </span>
    )
  // Issue #405 (task 4) — the per-row sealed badge: a small lock glyph for
  // every row whose content traveled sealed (`Message.sealed`, set honestly
  // by the append paths — local-only, never on the wire). The tooltip is
  // DISTINCT per context, reusing the established vocabulary so no wording
  // forks:
  // - DM rows speak the E2EE fact (`feed.sealedRowDm` — "End-to-end
  //   encrypted"; the only new key: no feed/dm key carried that line, and
  //   `files.encStateSealed` is the file-notice family's own scoped copy).
  // - Room rows reuse the room-header mode badge tooltips VERBATIM
  //   (`chat.modeBadgePrivateTitle` / `chat.modeBadgeSealedTitle` — the
  //   room-key contract the header already words for password/sealed rooms),
  //   picked by the roomMode selector above (sealed beats password).
  // Public-room rows never carry the flag, so they render nothing here —
  // absence IS the honest "not end-to-end encrypted" signal (AC4), and a
  // stray flag on a public record's row would be a lie worth suppressing.
  // A11y is the ttlBadge mold exactly: decorative aria-hidden glyph, the
  // wrapper span's aria-label + title keep speaking the context copy.
  const sealedTooltipKey: TranslationKey | null =
    props.message.sealed !== true
      ? null
      : props.message.roomId.startsWith('dm:')
        ? 'feed.sealedRowDm'
        : roomMode === 'sealed'
          ? 'chat.modeBadgeSealedTitle'
          : roomMode === 'private'
            ? 'chat.modeBadgePrivateTitle'
            : null
  const sealedBadge =
    sealedTooltipKey !== null && (
      <span
        className="text-xs text-muted"
        aria-label={t(sealedTooltipKey)}
        title={t(sealedTooltipKey)}
      >
        <LockIcon size={12} />
      </span>
    )
  // Audit D9 (P2) — a queued own message (appended while the room was still
  // searching; Message.queued) must not pass for a delivered one: it renders
  // a distinct pending marker in the receipt slot — the aria-hidden hollow
  // TimerIcon plus the muted "Queued" text — with its own aria-label, until
  // the manager flushes the parked envelope (markQueuedSent clears the flag)
  // and the ordinary ✓/✓✓ receipt returns. A delivered status always wins
  // over a stale flag: a peer can only receipt a message it received.
  const queuedReceipt = props.message.queued === true && props.message.status !== 'delivered'
  // Issue #298 (F3) — the receipt-window cue of an own DM: same
  // "delivered always wins over a stale flag" reading as `queued` above
  // (a late receipt must still flip the row to ✓✓), plus the `dm:` roomId
  // requirement that keeps room rows out even if a flag ever leaked onto
  // one (the sweep structurally never sets it there).
  const unconfirmedReceipt =
    props.message.receiptUnconfirmed === true &&
    props.message.status !== 'delivered' &&
    props.message.roomId.startsWith('dm:')
  const touchTrigger = (
    /* Audit D1 — the coarse-pointer path: a small muted ⋯ trigger next
        to the timestamp (subtle but discoverable), shown ONLY on coarse
        pointers — where the hover reveal above cannot exist — and
        opening a per-row menu with the SAME actions, labels and store
        calls as the inline buttons (PeerList menu pattern: Esc and
        outside-pointer-down dismissal via the row effect, closes after
        an action). The wrapper span hides with the trigger on fine
        pointers, so no stray flex gap remains on desktop rows. Anchor
        mirrors the row alignment: own rows grow the menu leftward.
        Audit D13 — the trigger now renders on EVERY user row: the copy
        action is unconditional (no swarm, no fingerprint needed), so the
        menu always carries at least that entry. */
    <span className="relative hidden pointer-coarse:inline-flex">
      <button
        type="button"
        aria-label={t('common.messageActions')}
        title={t('common.messageActions')}
        aria-expanded={menuOpen}
        onClick={() => setMenuOpen((open) => !open)}
        className={
          buttonStyle(
            'ghost',
            'hidden px-0.5 text-muted hover:text-text pointer-coarse:inline-flex',
          ) + ` ${INLINE_HIT_AREA}`
        }
      >
        {/* Audit C1 — the ⋯ glyph is the shared EllipsisIcon. */}
        <EllipsisIcon size={14} />
      </button>
      {menuOpen && (
        <div
          role="menu"
          aria-label={t('common.messageActions')}
          className={`gritos-popover-in absolute top-full z-10 mt-1 flex flex-col rounded-xl border border-border-strong bg-surface p-1 text-xs shadow-elevated-md ${
            own ? 'right-0' : 'left-0'
          }`}
        >
          {/* Issue #388 (task 2) — the Reply entry leads the menu (the
              conversation's primary action), mirrored on the hover rail
              below; only rows with a gate pass render it, exactly like the
              reaction entry above. */}
          {replyOffered && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                replyToMessage()
              }}
              className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
            >
              {t('common.replyAction')}
            </button>
          )}
          {reactionsOffered && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                // The SAME bar the opener pins (click → bar → pick
                // becomes menu → bar → pick, one code path).
                setPinned(true)
              }}
              className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
            >
              {t('common.reactionAdd')}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false)
              copyMessage()
            }}
            className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
          >
            {t('common.copyMessage')}
          </button>
          {muteAuthor !== null && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false)
                muteAuthor()
              }}
              className={`rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA}`}
            >
              {muteAuthorAction(displayName)}
            </button>
          )}
        </div>
      )}
    </span>
  )
  // Issue #388 (task 2) — the fine-pointer Reply affordance: the hover/
  // focus-within reveal, ghost styling and inline hit area of the 🙂/copy/
  // 🔇 rail buttons, leading the rail (the touch menu mirrors the same
  // order). The ⋯ menu above exposes the same action on coarse pointers.
  const replyButton = replyOffered && (
    <button
      type="button"
      aria-label={t('common.replyAction')}
      title={t('common.replyAction')}
      onClick={replyToMessage}
      className={
        buttonStyle('ghost', 'rounded-full p-1 text-muted hover:text-text') +
        ` ${INLINE_HIT_AREA} ${HOVER_REVEAL}`
      }
    >
      {/* Audit C1 — the ↩ glyph is the shared ReplyIcon (aria-hidden); the
          button's aria-label/title keep speaking the action. */}
      <ReplyIcon size={14} />
    </button>
  )
  const reactionOpener =
    reactionsOffered && (
      <button
        type="button"
        aria-label={t('common.reactionAdd')}
        title={t('common.reactionAdd')}
        // Click AND focus both open (never toggle: focus fires before
        // click on mouse activation, so a toggle would close instantly).
        onClick={() => setPinned(true)}
        onFocus={() => setPinned(true)}
        // Audit C4 — ghost (transparent; the feed sits on bg-bg, so the
        // variant's hover fill is a no-op here and the hover:text-text
        // cue stays the visible feedback), with A5's inline hit area.
        // Audit D1 — hover/focus-within reveal (HOVER_REVEAL), dropped
        // on coarse pointers in favor of the ⋯ menu above.
        className={
          buttonStyle('ghost', 'rounded-full p-1 text-muted hover:text-text') +
          ` ${INLINE_HIT_AREA} ${HOVER_REVEAL}`
        }
      >
        {/* Audit C1 — the opener glyph becomes the SmileIcon; the emojis
            INSIDE the bar/chips are reaction values (content) and stay. */}
        <SmileIcon size={14} />
      </button>
    )
  const muteButton =
    muteAuthor !== null && (
      <button
        type="button"
        aria-label={muteAuthorAction(displayName)}
        title={muteAuthorAction(displayName)}
        onClick={muteAuthor}
        className={
          buttonStyle('ghost', 'rounded-full p-1 text-muted hover:text-text') +
          ` ${INLINE_HIT_AREA} ${HOVER_REVEAL}`
        }
      >
        <MutedSpeakerIcon size={14} />
      </button>
    )
  // Audit D13 (P2) — the fine-pointer copy affordance: the same hover/
  // focus-within reveal, ghost styling and inline hit area as the 🙂/🔇
  // row buttons, offered on every user row (own rows carry it in the D4
  // trailing meta cluster). The touch menu above exposes the same action
  // on coarse pointers.
  const copyButton = (
    <button
      type="button"
      aria-label={t('common.copyMessage')}
      title={t('common.copyMessage')}
      onClick={copyMessage}
      className={
        buttonStyle('ghost', 'rounded-full p-1 text-muted hover:text-text') +
        ` ${INLINE_HIT_AREA} ${HOVER_REVEAL}`
      }
    >
      <CopyIcon size={14} />
    </button>
  )
  // Issue #311 — the body every bubble renders: the /me convention (issue
  // #99) skips the Markdown pass; everything else goes through the shared
  // renderer. Extracted so both row shapes reference one element.
  const bodyContent =
    props.message.isAction === true ? (
      // Issue #99 — /me rendering convention: the italic "*nick action*"
      // line, no Markdown parsing (a literal '*' inside the action prose
      // must not flip emphasis). LOCAL ONLY: the wire envelope carries no
      // marker (parseEnvelope drops unknown fields), so a peer's copy of
      // the same message renders as a plain row — the documented
      // asymmetry of the no-protocol-change convention.
      <em>{`*${displayName} ${props.message.text}*`}</em>
    ) : (
      <MarkdownRenderer text={props.message.text} mentions={props.mentionCandidates} />
    )
  // Issue #311 — this bubble's corner classes from the grouped rhythm (the
  // pure helper above); primitive inputs only, so the memo contract stays
  // untouched.
  const bubbleRadius = bubbleRadiusClass(own, props.grouped, props.groupedAfter ?? false)

  return (
    <div
      ref={rowRef}
      // Issue #388 (task 4) — the quote button's scroll target anchor: the
      // row's only DOM address, resolved by the original's message id (a
      // UUID — unique across conversations, so the document-level query
      // cannot cross feeds). System lines carry no anchor: they are never
      // reply targets, and a rogue `replyTo` naming one simply no-ops.
      data-message-id={props.message.id}
      className={`group relative flex flex-col ${own ? 'items-end' : 'items-start pl-9'}${
        props.message.recovered === true ? ' opacity-70' : ''
      }${props.grouped ? ' -mt-0.5' : ''}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (pinned || menuOpen)) {
          event.stopPropagation()
          setPinned(false)
          setMenuOpen(false)
        }
      }}
      onBlur={(event) => {
        // Focus-open states stay while the focus moves INSIDE the row
        // (opener → bar buttons, trigger → menu items); leaving the row
        // dismisses them.
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setPinned(false)
          setMenuOpen(false)
        }
      }}
    >
      {/* Issue #311 — the row's ONE bubble container: the author header
          (others' rows), the body and the trailing meta cluster (own rows)
          all live inside it, and the bubble is the row's first element.
          Deliberately NO `overflow-hidden` — the ⋯ menu dropdown and the A5
          hit areas must never clip against the rounded corners — and
          `min-w-0` lets a wide code block scroll horizontally instead of
          stretching the bubble past its 85 % cap. The surface/border pair
          rides the theme-aware bubble tokens (issue #311 Task 1) and the
          corners follow the grouped rhythm (bubbleRadiusClass). */}
      <div
        data-bubble={own ? 'own' : 'other'}
        className={`relative max-w-[85%] sm:max-w-[75%] min-w-0 break-words border px-3 py-2 text-sm leading-relaxed ${
          own
            ? 'border-bubble-own-border bg-bubble-own'
            : 'border-bubble-other-border bg-bubble-other'
        } ${bubbleRadius}`}
      >
        {/* Audit D4 — the author header renders ONLY on other-author rows,
            now INSIDE the bubble: an own row is always you, so its nickname
            slot is not rendered at all (an emptied flex line would still
            take vertical space). Audit A1 — every other author wears a
            fixed AA-checked palette entry (a CSS var() reference; the
            theme flips the token underneath). Audit D5 — a
            group-continuation row drops the repeated nickname (flex `gap`
            applies only between existing children, so the line collapses
            to a clean leading HH:MM) but keeps the visible time, the badge
            and the ⋯ trigger in place; the first row of a group renders
            the nick exactly as before. The D1 🙂/copy/🔇 buttons no longer
            ride this line — issue #311 moved them to the rail floating
            beside the bubble (rendered after the meta cluster below). */}
        {!own && (
          <div className="mb-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
            {!props.grouped && (
              <span
                className="font-semibold"
                style={{ color: authorColor(props.message.authorId) }}
              >
                {displayName}
              </span>
            )}
            {timeEl}
            {ttlBadge}
            {sealedBadge}
            {recoveredBadge}
            {touchTrigger}
          </div>
        )}
        {/* Issue #388 (task 4) — the quoted context line rides INSIDE the
            bubble's top, above the body, on BOTH row shapes (own rows
            render it identically — the issue's contract). It never renders
            on system lines (the early return above) or placeholders. */}
        {quoteLine}
        {bodyContent}
        {own && (
          /* Audit D4 — the own row's trailing meta: HH:MM + the ✓/✓✓
             receipt (plus the ⋯ trigger, the D7 TTL badge and the
             provenance badge; issue #311 moved the 🙂/copy buttons to the
             beside-bubble rail) as ONE atomic cluster riding the body's
             inline flow. A short own
             message renders body text → time → receipt on a single visual
             line; a wrapped body flows the cluster naturally after the
             last word — `inline-flex` keeps it a single inline-level box
             that only ever wraps AS A WHOLE (never splitting the time from
             the receipt; `whitespace-nowrap` keeps it non-wrapping
             internally), and `items-baseline` keeps the muted text-xs
             glyphs on the body text's baseline. */
          <span className="ml-2 inline-flex items-baseline gap-1 whitespace-nowrap text-xs text-muted">
            {timeEl}
            {ttlBadge}
            {sealedBadge}
            {queuedReceipt ? (
              /* Audit D9 — the queued pending marker rides the exact receipt
                  slot of the D4 cluster: the hollow clock glyph (the shared
                  TimerIcon, aria-hidden) plus the muted "Queued" label; the
                  span's aria-label speaks the queued state, distinct from the
                  delivered/pending receipt labels. */
              <span
                className="text-xs text-muted"
                aria-label={t('feed.queuedAria')}
                title={t('feed.queuedAria')}
              >
                <TimerIcon size={12} />
                {t('feed.queuedLabel')}
              </span>
            ) : unconfirmedReceipt ? (
              /* Issue #298 (F3) — the receipt-window cue rides the exact
                  receipt slot of the D4 cluster: the ✓ glyph STAYS (the
                  message was sent — the honest claim is about the missing
                  confirmation, never about a failed send) next to the muted
                  "not confirmed" fragment; the span's aria-label speaks the
                  sent-but-unconfirmed state, distinct from both receipt
                  labels. Subtle by design (muted text, no error chrome) and
                  non-latching: delivered flips it away. */
              <span
                className="text-xs text-muted"
                aria-label={t('chat.receiptUnconfirmedAria')}
                title={t('chat.receiptUnconfirmedAria')}
              >
                <CheckIcon size={12} />
                {t('chat.receiptUnconfirmed')}
              </span>
            ) : (
              <span
                className="text-xs text-muted"
                aria-label={
                  props.message.status === 'delivered'
                    ? t('chat.receiptDelivered')
                    : t('chat.receiptPending')
                }
              >
                {/* Audit C1 — the ✓/✓✓ receipt glyphs are Check/DoubleCheck
                    icons (aria-hidden); the span's aria-label keeps speaking
                    the state. */}
                {props.message.status === 'delivered' ? (
                  <DoubleCheckIcon size={12} />
                ) : (
                  <CheckIcon size={12} />
                )}
              </span>
            )}
            {recoveredBadge}
            {touchTrigger}
          </span>
        )}
        {/* Issue #311 — the fine-pointer action rail: the ↩/🙂/copy/🔇
            buttons float OUTSIDE the bubble's inner edge (own rows grow
            leftward, others' rightward), vertically centered and OUT of
            flow, so the D1 hover/focus reveal shifts nothing. Coarse
            pointers hide the rail entirely — the ⋯ triggers above carry the
            same actions inside the bubble. Each button keeps its D1 reveal
            classes and A5 hit area; the row root stays the `.group` hover
            scope. Issue #388 (task 2) — the Reply button leads the rail. */}
        <span
          className={`${HOVER_REVEAL} absolute top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-full border border-border bg-surface/95 px-1 py-0.5 shadow-elevated-sm backdrop-blur-sm ${
            own ? 'right-full mr-1.5' : 'left-full ml-1.5'
          }`}
        >
          {replyButton}
          {reactionOpener}
          {copyButton}
          {muteButton}
        </span>
      </div>
      {barVisible && (
        /* Audit D3 (P1) — the bar used to render in flow under the bubble:
         * opening it on hover pushed every later message down 24 px and the
         * feed jittered while the pointer moved. It now hangs OUT of flow:
         * the row root is the `relative` positioning context and this bar is
         * `absolute` at `top-full` (below the row's chips and its trailing
         * meta), so
         * opening and closing it cannot change any row's height — it simply
         * overlays the rows underneath (z-10 paints it above its static
         * siblings). It anchors to the action side, mirroring the row
         * alignment exactly like D1's ⋯ menu (`own` grows leftward), instead
         * of spanning the full row width. Since it now covers content it
         * gets the C2 floating-panel treatment (surface bg, border,
         * shadow-elevated-md — same vocabulary as the ⋯ menu) plus the
         * C6-guarded fade (the plain class resolves to nothing under
         * prefers-reduced-motion: reduce).
         *
         * Edge behavior, kept deliberately simple: MessageFeed's scroller is
         * `overflow-y-auto`, so for rows near the viewport bottom the bar
         * extends the scroll extent instead of being clipped — the feed
         * scrolls to reveal it in full and nothing reflows. No per-row
         * collision detection. Pointer hygiene needs no extra work: the bar
         * is a DOM child of the row, so hovering it keeps the row's
         * hover/pinned state (no flicker) and it covers everything it
         * overlays (its buttons already carry A5's 40×40 hit areas).
         */
        <div
          role="group"
          aria-label={t('common.reactionBar')}
          className={`gritos-popover-in absolute top-full z-10 mt-1 flex gap-0.5 rounded-xl border border-border-strong bg-surface p-1 shadow-elevated-md ${
            own ? 'right-0' : 'left-0'
          }`}
        >
          {(REACT_EMOJIS as readonly ReactEmoji[]).map((emo) => (
            <button
              key={emo}
              type="button"
              aria-label={reactQuickPickLabel(emo)}
              title={reactQuickPickLabel(emo)}
              onClick={() => react(emo)}
              // Audit C4 — the quick-pick buttons were already the secondary
              // recipe by hand; the variant composes with A5's HIT_AREA.
              className={buttonStyle('secondary', 'text-sm') + ` ${HIT_AREA}`}
            >
              {emo}
            </button>
          ))}
        </div>
      )}
      {chips.length > 0 && (
        /* Issue #311 — the chips row stays OUTSIDE the bubble, directly
           beneath it (a sibling of the row's bubble element), so reactions
           never change the bubble's own geometry. */
        <div
          role="group"
          aria-label={t('common.reactionsRow')}
          className="mt-1 flex flex-wrap gap-1"
        >
          {chips.map(({ emo, peerIds }) => {
            const mine = peerIds.includes(selfId)
            return (
              <button
                key={emo}
                type="button"
                aria-pressed={mine}
                title={reactionChipTooltip(reactorNicknames(peerIds))}
                onClick={() => react(emo)}
                // Audit A5 — chips were ~18 px tall; `min-h-10` makes the
                // persistent pill a 40 px tap target without enlarging the
                // emoji/count text.
                className={`inline-flex min-h-10 items-center rounded-full border px-2 text-xs ${
                  mine
                    ? 'border-accent bg-surface text-text'
                    : 'border-border-strong text-muted hover:text-text'
                }`}
              >
                {emo} {peerIds.length}
              </button>
            )
          })}
        </div>
      )}
      {!own && !props.grouped && (
        /* Issue #425 (task 6) — compact circular monogram on incoming group-start
           rows, positioned in the row's pl-9 gutter so grouped rows align neatly
           and the bubble stays the row's firstElementChild. */
        <span
          aria-hidden="true"
          style={{ color: authorColor(props.message.authorId) }}
          className="absolute left-0 top-0 flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-full border border-border bg-surface text-xs font-semibold uppercase"
        >
          {Array.from(displayName.trim())[0] ?? '?'}
        </span>
      )}
    </div>
  )
})
