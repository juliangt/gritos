import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { MessageItem } from './MessageItem'
import { NewMessagesButton } from './NewMessagesButton'
import {
  belongsToGroup,
  daySeparatorLabel,
  differsLocalDay,
  expiredSeparatorText,
  shouldAutoScroll,
  unreadBoundaryIndex,
} from '../../lib/feed'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { useT } from '../../i18n/index'
import type { Message, Peer } from '../../stores/useAppStore'
import { useAppStore } from '../../stores/useAppStore'
import { useMentionCandidates } from '../../hooks/useMentionCandidates'

/**
 * Message feed (RF-03 / §10.4, reused by rooms and DMs per RF-04): flat
 * bubbles with smart scrolling — auto-scroll only while the user is ≤150 px
 * from the bottom; otherwise a floating 'N new messages' button
 * accumulates arrivals and jumps to the bottom on click. The FIFO separator
 * renders once the 500-message cap has trimmed the history, the TTL
 * separator once the expiry sweep has removed messages (issue #96) and the
 * recovered separator once opt-in history gossip has appended rows (issue
 * #102). An empty feed shows a discrete invitation (M6 empty states; audit
 * D11 upgrades the room variant to a centered block with a discovery
 * sentence and Share link / Show QR CTAs on the header's `useRoomShare`
 * seam) and —
 * rooms only, via the optional `historyAsk` prop — the one-tap card that
 * offers to ask the room for its recent messages (issue #102 phase 3:
 * nothing automatic, dismissed by either button). Issue #347 (task 3) —
 * the asker's side gains the `historyAskFeedback` line: the transient
 * in-flight line that replaces the dismissed card after an accepted ask,
 * resolved by the caller into the recovered-separator flow or swapped for
 * the honest timeout outcome. `role="log"` + the
 * polite live region announce arrivals to assistive tech without stealing
 * focus (RNF-05).
 *
 * Audit D5 (P2) — the feed also computes, once per render, whether each row
 * CONTINUES the previous row's group (same author within five minutes, same
 * local day, no system line in between — the pure rule lives in
 * `lib/feed.ts`'s `belongsToGroup`). A continuation row passes `grouped` to
 * its MessageItem, which drops the repeated nickname and tightens the
 * spacing; the first row of every group renders exactly as before. Issue
 * #311 — it also computes the mirror direction (`groupedAfter`: this row
 * continues into its successor, never across the unread divider) so the
 * message bubbles soften the corners shared inside one author's burst.
 *
 * Audit D6 (P2) — the feed inserts two kinds of hairline separators between
 * rows: a DAY separator (centered, muted) between rows whose local calendar
 * days differ ("Today" / "Yesterday" / a short localized date — lib/feed's
 * `differsLocalDay`/`daySeparatorLabel`, driven by D5's day-key rule), and
 * the UNREAD divider (accent hairline, "New messages") before the first
 * unread row. The unread position is derived ONCE per mount from
 * `unreadAtOpen` — the unread count the store captured in `setActiveView`
 * the moment BEFORE it cleared the badge (`lastReadCount`), so the divider
 * renders while `unread` is already 0; ChatLayout remounts this feed per
 * room/DM switch (the `key`s), and a reopen with everything read mounts
 * with 0 — the divider never reappears after the user has seen the rows.
 * Both separators carry `role="separator"` with an accessible label, and a
 * row landing right after either renders as a GROUP START (the D5 nick
 * rule), so the visual break never hides the author.
 *
 * Issue #312 — the scroller itself stays full-width; everything it renders
 * rides inside a centered `max-w-3xl` reading column, so wide panes keep a
 * comfortable line length.
 */
export function MessageFeed(props: {
  messages: readonly Message[]
  peers: readonly Peer[]
  fifoTrimmed: boolean
  /** TTL messages removed by the expiry sweep (issue #96); 0 hides the line. */
  expiredCount: number
  /** Chat rows accepted through history gossip (issue #102); 0 hides the line. */
  recoveredCount: number
  ariaLabel: string
  /**
   * Audit D6 — how many of the feed's trailing rows were unread when this
   * view was opened (the store's `lastReadCount`, captured before the badge
   * cleared); 0/undefined renders no unread divider. Frozen at mount: live
   * arrivals while the user reads never drag the divider down.
   */
  unreadAtOpen?: number
  /** Shown when the feed has no messages (M6 empty state). */
  emptyStateText?: string
  /**
   * Audit D11 — the room empty state's two calls to action («Share link»,
   * «Show QR»), wired to the same `useRoomShare` seam the header buttons
   * drive. Defined → the single-line empty state upgrades to the centered
   * block (narrative line + discovery sentence + CTAs); undefined (DM
   * feeds, MessageFeed-only renders) keeps the exact M6 line.
   */
  emptyActions?: { onShare: () => void; onShowQr: () => void }
  /**
   * Issue #102 phase 3 — when defined, the inline history-request card
   * renders (rooms only; DM feeds never pass it). Visibility itself is the
   * caller's policy (empty feed + not yet dismissed this join); both
   * buttons hand the decision back and the caller dismisses the card.
   */
  historyAsk?: { onAsk: () => void; onDismiss: () => void }
  /**
   * Issue #347 (task 2) — when defined, the receiver-side consent card
   * renders in the same slot and geometry as the request card above (rooms
   * only; DM feeds never pass it). Visibility is the caller's policy (the
   * active room's pending `historyShareAsk` record); `nickname` arrives
   * resolved (peer-list nickname, truncated peerId fallback) and the three
   * buttons hand the decision back — [Share once] / [Always share] answer
   * through the caller, [Ignore] only clears. The card itself never
   * answers.
   */
  historyShareAsk?: {
    nickname: string
    onShareOnce: () => void
    onAlwaysShare: () => void
    onIgnore: () => void
  }
  /**
   * Issue #347 (task 3) — when defined, the asker's transient feedback line
   * renders in the request card's slot (rooms only; DM feeds never pass it):
   * `phase: 'asking'` is the in-flight line an accepted [Ask] announces, and
   * `'nobodyShared'` is the honest outcome after no recovered row landed
   * within the caller's local window. Whichever phase, this component only
   * presents the line — the resolution (recovered rows collapsing it into
   * the normal separator flow), the swap and the auto-clear timers are all
   * the caller's policy.
   */
  historyAskFeedback?: { phase: 'asking' | 'nobodyShared' }
}) {
  const t = useT()
  const scrollRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const previousTailRef = useRef<{ length: number; firstId: string | null; lastId: string | null }>(
    {
      length: props.messages.length,
      firstId: props.messages[0]?.id ?? null,
      lastId: props.messages[props.messages.length - 1]?.id ?? null,
    },
  )
  const [newCount, setNewCount] = useState(0)
  // Audit D6 — the unread-divider position, derived ONCE per mount (lazy
  // initializer) from the store's captured unread-at-open count: ChatLayout
  // remounts this feed per room/DM switch (the `key`s), so a mount IS a
  // view switch. Freezing the index keeps live arrivals (which ride in
  // while the user reads, unread staying 0) from dragging the divider
  // down, and a later reopen with everything read mounts with 0 → -1 → no
  // divider.
  const [unreadBoundary] = useState(() =>
    unreadBoundaryIndex(props.messages, props.unreadAtOpen ?? 0),
  )
  // Audit D6 — the "now" the day labels are seen from, captured once per
  // mount (the react-hooks purity rule forbids Date.now() mid-render). The
  // mount is a room/DM switch (ChatLayout keys this feed), so the labels
  // always reflect a fresh open; a feed left open across midnight keeps its
  // labels until the next remount — the day-BREAK insertion itself never
  // goes stale (differsLocalDay compares row days only).
  const [dayLabelNow] = useState(() => Date.now())
  // Fine slice selectors (M6, RNF-03): the own-nickname subscription lives
  // here — once per feed, never per message row.
  const ownNickname = useAppStore((state) => state.identity?.nickname ?? '')
  const mentionCandidates = useMentionCandidates(props.peers)
  // Issue #388 (task 4) — the id → row index of the in-memory window, for
  // the quoted context line's resolution (see the MessageItem prop below).
  // Rebuilt per render like the grouping; the 500-row cap bounds the cost.
  const quotedById = new Map(props.messages.map((message) => [message.id, message] as const))

  const scrollToBottom = useCallback(() => {
    const element = scrollRef.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [])

  // Each message batch: auto-scroll when engaged, otherwise count up. Past
  // the 500-message FIFO cap the length no longer grows (one in, one out),
  // so arrivals are also detected through the first/last id changing.
  useEffect(() => {
    const length = props.messages.length
    const firstId = props.messages[0]?.id ?? null
    const lastId = props.messages[length - 1]?.id ?? null
    const previous = previousTailRef.current
    previousTailRef.current = { length, firstId, lastId }

    let arrivals: number
    if (length === previous.length) {
      if (firstId === previous.firstId && lastId === previous.lastId) return
      arrivals = 1
    } else {
      arrivals = length - previous.length
      if (arrivals <= 0) return
    }
    if (atBottomRef.current) {
      scrollToBottom()
    } else {
      setNewCount((count) => count + arrivals)
    }
  }, [props.messages, scrollToBottom])

  const handleScroll = useCallback(() => {
    const element = scrollRef.current
    if (element === null) return
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight
    const atBottom = shouldAutoScroll(distance)
    atBottomRef.current = atBottom
    if (atBottom) setNewCount(0)
  }, [])

  const jumpToBottom = useCallback(() => {
    atBottomRef.current = true
    setNewCount(0)
    scrollToBottom()
  }, [scrollToBottom])

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-label={props.ariaLabel}
        className="h-full w-full overflow-x-hidden overflow-y-auto"
      >
        {/* Issue #312 — the centered reading column: every child of the feed
            rides inside one `max-w-3xl` column while the scroller above
            stays full-width. `gap-1.5` keeps issue #311's `-mt-0.5` group
            pull anchored to the same 6 px reference, and the column carries
            NO overflow classes so the ⋯ dropdown and the beside-bubble
            rails never clip. */}
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-4 py-3">
          {props.fifoTrimmed && (
            <p className="my-1 text-center text-xs text-muted">{t('feed.fifoSeparator')}</p>
          )}
          {props.expiredCount > 0 && (
            <p className="my-1 text-center text-xs text-muted">
              {expiredSeparatorText(props.expiredCount)}
            </p>
          )}
          {props.recoveredCount > 0 && (
            <p className="my-1 text-center text-xs text-muted">{t('feed.recoveredSeparator')}</p>
          )}
          {props.messages.length === 0 && props.emptyStateText !== undefined ? (
            props.emptyActions === undefined ? (
              <p role="status" className="my-8 text-center text-sm text-muted">
                {props.emptyStateText}
              </p>
            ) : (
              // Audit D11 — the room's upgraded empty state: a small centered
              // block (no card chrome — the feed stays minimalist) with H1's
              // calm narrative line, ONE factual sentence on how discovery
              // works (serverless: the link IS the room) and the two CTAs,
              // riding the header's share/QR seam. It vanishes on the first
              // message like the old line did, and coexists with the D10
              // history card (rendered right below — the card only offers
              // when a peer can answer; the CTAs never conflict with it).
              // Plain content: role="status" keeps the polite announcement
              // the old line had, nothing else.
              <div
                role="status"
                className="mx-auto my-8 flex w-full max-w-md flex-col items-center gap-3 rounded-2xl border border-border bg-surface/60 px-6 py-8 text-center"
              >
                <p className="max-w-sm text-sm font-medium text-text">{props.emptyStateText}</p>
                <p className="max-w-sm text-xs leading-relaxed text-muted">
                  {t('feed.emptyRoomDiscovery')}
                </p>
                {/* Audit A5 — both CTAs grow the ≥40 px hit area; audit C4 —
                    both from the shared secondary variant. */}
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={props.emptyActions.onShare}
                    className={
                      buttonStyle('secondary', 'rounded-full px-3.5 py-1.5 text-xs') +
                      ` ${ACTION_AREA}`
                    }
                  >
                    {t('feed.emptyRoomShareCta')}
                  </button>
                  <button
                    type="button"
                    onClick={props.emptyActions.onShowQr}
                    className={
                      buttonStyle('secondary', 'rounded-full px-3.5 py-1.5 text-xs') +
                      ` ${ACTION_AREA}`
                    }
                  >
                    {t('feed.emptyRoomQrCta')}
                  </button>
                </div>
              </div>
            )
          ) : null}
          {/* Issue #347 (task 3) — the asker's transient feedback line, the
              request card's slot (the caller only passes it after an
              accepted [Ask], which dismisses the card): the same muted
              centered presentation as the feed's separator lines, with
              role="status" so the phase change announces politely without
              stealing focus (the empty-state line's contract). The asking
              phase collapses into the recovered-separator flow when rows
              land; the honest phase reports the silence and lets the
              caller's timer clear it. */}
          {props.historyAskFeedback !== undefined && (
            <p role="status" className="my-1 text-center text-xs text-muted">
              {props.historyAskFeedback.phase === 'asking'
                ? t('settings.historyAskAsking')
                : t('settings.historyAskNobodyShared')}
            </p>
          )}
          {props.historyAsk !== undefined && (
            <section
              aria-label={t('settings.historyAskLabel')}
              className="mx-auto my-2 w-full max-w-sm rounded-lg border border-border bg-surface px-3 py-2 text-center"
            >
              <p className="text-sm">{t('settings.historyAskText')}</p>
              <div className="mt-2 flex justify-center gap-2">
                {/* Audit A5 — both consent buttons carry a ≥40 px hit area.
                    Audit C4 — both from the shared variants. */}
                <button
                  type="button"
                  onClick={props.historyAsk.onAsk}
                  className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
                >
                  {t('settings.historyAskConfirm')}
                </button>
                <button
                  type="button"
                  onClick={props.historyAsk.onDismiss}
                  className={buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
                >
                  {t('settings.historyAskDismiss')}
                </button>
              </div>
            </section>
          )}
          {/* Issue #347 (task 2) — the receiver-side consent card, the request
              card's exact slot and geometry (rooms only; the caller only
              passes it for the active room's pending ask): «nick asks for the
              recent messages», with the calm three-way answer. Share once
              answers exactly this request; Always share adopts the standing
              Privacy consent and answers; Ignore answers nothing. Nothing
              here fires without a tap — the card never pre-answers. */}
          {props.historyShareAsk !== undefined && (
            <section
              aria-label={t('settings.historyShareAskLabel')}
              className="mx-auto my-2 w-full max-w-sm rounded-lg border border-border bg-surface px-3 py-2 text-center"
            >
              <p className="text-sm">
                {t('settings.historyShareAskText', { nickname: props.historyShareAsk.nickname })}
              </p>
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                {/* Audit A5 — every consent button carries a ≥40 px hit
                    area. Audit C4 — all from the shared variants; `flex-wrap`
                    keeps the third button honest on narrow panes. */}
                <button
                  type="button"
                  onClick={props.historyShareAsk.onShareOnce}
                  className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
                >
                  {t('settings.historyShareAskOnce')}
                </button>
                <button
                  type="button"
                  onClick={props.historyShareAsk.onAlwaysShare}
                  className={buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
                >
                  {t('settings.historyShareAskAlways')}
                </button>
                <button
                  type="button"
                  onClick={props.historyShareAsk.onIgnore}
                  className={buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
                >
                  {t('settings.historyShareAskIgnore')}
                </button>
              </div>
            </section>
          )}
          {/* Audit D5 — grouping is a pure function of the rendered order:
              a row is `grouped` iff it directly follows a row it belongs to
              (lib/feed's belongsToGroup). Rebuilt from scratch on every
              render, so FIFO trims and ordered insertions keep it honest.
              Audit D6 — a day separator renders before a row whose local
              calendar day differs from the previous row's (lib/feed's
              differsLocalDay, the D5 day-key rule; the day break already
              breaks groups), and the accent unread divider renders before
              the first unread row (the mount-frozen boundary). A row right
              after the unread divider is forced to a GROUP START — the
              divider can land between same-day rows of one author, and the
              nick must show across a visual break. */}
          {props.messages.map((message, index) => {
            const previous = index > 0 ? props.messages[index - 1] : undefined
            const next = index + 1 < props.messages.length ? props.messages[index + 1] : undefined
            const dayLabel =
              previous !== undefined && differsLocalDay(previous.ts, message.ts)
                ? daySeparatorLabel(message.ts, dayLabelNow)
                : null
            const isUnreadBoundary = index === unreadBoundary
            // Issue #311 — the mirror of `grouped`: whether this row CONTINUES
            // into its successor under the same pure rule, so MessageItem can
            // soften the bubble's trailing corner. `!nextIsUnreadBoundary`
            // keeps a bubble right before the unread divider from flattening
            // its bottom inner corner against the visual break.
            const nextIsUnreadBoundary = index + 1 === unreadBoundary
            const groupedAfter =
              next !== undefined && !nextIsUnreadBoundary && belongsToGroup(message, next)
            return (
              <Fragment key={message.id}>
                {dayLabel !== null && (
                  <div role="separator" aria-label={dayLabel} className="my-3 flex items-center gap-3">
                    <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
                    <span className="rounded-full border border-border/70 bg-surface/70 px-2.5 py-0.5 text-xs text-muted">
                      {dayLabel}
                    </span>
                    <span aria-hidden="true" className="h-px flex-1 bg-border/70" />
                  </div>
                )}
                {isUnreadBoundary && (
                  <div
                    role="separator"
                    aria-label={t('feed.unreadDivider')}
                    className="gritos-fade-in my-3 flex items-center gap-3"
                  >
                    <span aria-hidden="true" className="h-px flex-1 bg-accent/50" />
                    <span className="rounded-full border border-accent/30 bg-accent/10 px-2.5 py-0.5 text-xs font-medium text-accent">
                      {t('feed.unreadDivider')}
                    </span>
                    <span aria-hidden="true" className="h-px flex-1 bg-accent/50" />
                  </div>
                )}
                <MessageItem
                  message={message}
                  grouped={
                    previous !== undefined && !isUnreadBoundary && belongsToGroup(previous, message)
                  }
                  groupedAfter={groupedAfter}
                  peers={props.peers}
                  mentionCandidates={mentionCandidates}
                  ownNickname={ownNickname}
                  /* Issue #388 (task 4) — the quoted context line's
                     resolution: this feed's in-memory window decides whether
                     a reply row's `replyTo` names a row that is still here.
                     Rows without `replyTo` get `undefined` (the prop stays
                     absent — the memo contract is untouched for them); a
                     reply row gets the resolved row or `null`, so its quote
                     upgrades to the jump button exactly when the target
                     arrives and back when the window trims it away. */
                  quotedOriginal={
                    message.replyTo !== undefined
                      ? (quotedById.get(message.replyTo) ?? null)
                      : undefined
                  }
                />
              </Fragment>
            )
          })}
        </div>
      </div>
      {newCount > 0 && <NewMessagesButton count={newCount} onClick={jumpToBottom} />}
    </div>
  )
}
