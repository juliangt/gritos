import { memo, useState } from 'react'
import { MarkdownRenderer } from '../../lib/markdown/render'
import { authorColor, selfColor } from '../../lib/color'
import { disambiguatedNickname } from '../../lib/nickname'
import { formatTimeHHMM } from '../../lib/feed'
import {
  getRoomSelfPeerId,
  getSelfPeerId,
  muteFromUi,
  toggleReaction,
} from '../../lib/p2p/roomManager'
import { REACT_EMOJIS, type ReactEmoji } from '../../lib/p2p/protocol'
import { useT } from '../../i18n/index'
import { HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import {
  CheckIcon,
  DoubleCheckIcon,
  MutedSpeakerIcon,
  SmileIcon,
} from '../common/icons'
import { muteAuthorAction, reactionChipTooltip, reactQuickPickLabel } from '../settings/messages'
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
 * One flat feed bubble (spec §10.4): no per-message boxes; author in a
 * stable hash-indexed color (audit A1: a fixed AA-checked palette entry as
 * a CSS token reference — the own nickname in the accent token), HH:MM from
 * the author's ts, Markdown-subset body with mention highlighting. Own
 * messages align right and carry the dimmed ✓/✓✓ receipt marker. System
 * lines ('— nick joined —', FIFO separator) render centered and muted.
 *
 * Issue #95 — another peer's message row carries a discreet inline mute
 * affordance (accessible name 'Mute @nick') whenever the author is a
 * peer with a known fingerprint: it keys the local mute list on the
 * identity fingerprint, never the spoofable nickname. It imports the
 * manager helper directly (the same seam ChatLayout uses for joinRoom) so
 * no callback prop destabilizes the memo contract below.
 *
 * Issue #98 — every user row also carries the reaction affordances:
 * - A small always-visible opener button (accessible name 'Reaccionar')
 *   that opens the 7-whitelist quick-pick bar on click AND on focus, so
 *   touch and keyboard users reach it without hover. Mobile affordance:
 *   pointer hover does not exist on touch screens and long-press is not
 *   implementable in a testable way here — the tap-first opener IS the
 *   touch path (tap → bar → pick), exactly like the desktop click.
 * - The bar itself shows while the pointer hovers the row (desktop) or the
 *   opener was activated (pinned); Escape, an outside blur or a pick
 *   dismiss it. Visibility is React state, not CSS classes, so closed
 *   buttons leave the accessibility tree entirely (no hidden tab stops).
 * - The aggregated chips row under the bubble: one toggle button per emoji
 *   ('👍 3', aria-pressed = own reaction), tooltip listing the reactor
 *   nicknames. Reactor peerIds resolve through the peers prop the row
 *   already receives (DM feeds pass the one-entry peer list) and the own
 *   peerId comes from the manager's `getSelfPeerId` seam; both clicks route
 *   through the manager's `toggleReaction` imported directly — again no
 *   callback props.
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
 * Wrapped in React.memo (M6, RNF-03): every prop is stable while the
 * message is unchanged — `message` is immutable, `peers`/`mentionCandidates`
 * keep their identity across message appends and `ownNickname` rarely
 * changes — so appending to the feed re-renders only the new row, not the
 * whole history. The own-nickname slice is subscribed ONCE in MessageFeed
 * and passed down (no per-row store subscriptions in list rows).
 */
export const MessageItem = memo(function MessageItem(props: {
  message: Message
  peers: readonly Peer[]
  mentionCandidates: readonly string[]
  ownNickname: string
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
  const muteAuthor =
    authorFingerprint === null ? null : () => muteFromUi(authorFingerprint, displayName)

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
  const dismissPinned = () => setPinned(false)

  return (
    <div
      className={`group flex flex-col ${own ? 'items-end' : 'items-start'}${
        props.message.recovered === true ? ' opacity-70' : ''
      }`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && pinned) {
          event.stopPropagation()
          dismissPinned()
        }
      }}
      onBlur={(event) => {
        // Focus-open stays open while the focus moves INSIDE the row
        // (opener → bar buttons); leaving the row dismisses it.
        if (pinned && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
          dismissPinned()
        }
      }}
    >
      <div className="flex items-baseline gap-2 text-xs">
        <span
          className="font-semibold"
          // Audit A1 — the own nickname wears the accent token (selfColor),
          // every other author a fixed AA-checked palette entry (both are
          // CSS var() references; the theme flips the token underneath).
          style={{ color: own ? selfColor() : authorColor(props.message.authorId) }}
        >
          {displayName}
        </span>
        <time dateTime={new Date(props.message.ts).toISOString()} className="text-muted">
          {formatTimeHHMM(props.message.ts)}
        </time>
        {props.message.recovered === true && (
          // Issue #153 — visible provenance marker: a recovered row's author
          // attribution (`from`/`nick`) is whatever the sharing peer declared,
          // so the row must never pass as an ordinary row of the peer it
          // names. The badge rides the separator's provenance labeling.
          <span
            className="shrink-0 rounded-full border border-border px-1 text-xs text-muted"
            title={t('feed.recoveredRowNote')}
          >
            {t('feed.recoveredRowBadge')}
          </span>
        )}
        {reactionsOffered && (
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
            className={buttonStyle('ghost', 'px-0.5 text-muted hover:text-text') + ` ${INLINE_HIT_AREA}`}
          >
            {/* Audit C1 — the opener glyph becomes the SmileIcon; the emojis
                INSIDE the bar/chips are reaction values (content) and stay. */}
            <SmileIcon size={14} />
          </button>
        )}
        {muteAuthor !== null && (
          <button
            type="button"
            aria-label={muteAuthorAction(displayName)}
            title={muteAuthorAction(displayName)}
            onClick={muteAuthor}
            className={buttonStyle('ghost', 'px-0.5 text-muted hover:text-text') + ` ${INLINE_HIT_AREA}`}
          >
            <MutedSpeakerIcon size={14} />
          </button>
        )}
      </div>
      <div className="max-w-[85%] break-words text-sm leading-relaxed">
        {props.message.isAction === true ? (
          // Issue #99 — /me rendering convention: the italic "*nick action*"
          // line, no Markdown parsing (a literal '*' inside the action prose
          // must not flip emphasis). LOCAL ONLY: the wire envelope carries no
          // marker (parseEnvelope drops unknown fields), so a peer's copy of
          // the same message renders as a plain row — the documented
          // asymmetry of the no-protocol-change convention.
          <em>{`*${displayName} ${props.message.text}*`}</em>
        ) : (
          <MarkdownRenderer text={props.message.text} mentions={props.mentionCandidates} />
        )}
      </div>
      {barVisible && (
        <div role="group" aria-label={t('common.reactionBar')} className="mt-0.5 flex gap-0.5">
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
        <div
          role="group"
          aria-label={t('common.reactionsRow')}
          className="mt-0.5 flex flex-wrap gap-1"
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
      {own && (
        <span
          className="text-xs text-muted"
          aria-label={
            props.message.status === 'delivered'
              ? t('chat.receiptDelivered')
              : t('chat.receiptPending')
          }
        >
          {/* Audit C1 — the ✓/✓✓ receipt glyphs become Check/DoubleCheck icons
              (aria-hidden); the span's aria-label keeps speaking the state. */}
          {props.message.status === 'delivered' ? (
            <DoubleCheckIcon size={12} />
          ) : (
            <CheckIcon size={12} />
          )}
        </span>
      )}
    </div>
  )
})
