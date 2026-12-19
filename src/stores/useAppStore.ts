import { create } from 'zustand'
import { t, tPlural, type TranslationKey } from '../i18n/index'
import { REACT_EMOJIS, type PeerChannelCompat, type ReactEmoji } from '../lib/p2p/protocol'
// Issue #295 — the transport taxonomy types and the pure room-level
// aggregation. Strictly pure and RTC-free (no Trystero surface, R1 intact):
// the store only summarizes plain data sampled elsewhere (the
// useTransportSample hook, through the roomManager seam).
import { summarizeLink, type LinkPath, type LinkSummary } from '../lib/p2p/transportStats'
// Issue #431 — the domain-model types moved to the neutral core module
// (src/lib/core/types) so the P2P engine can name its own domain without
// importing this store; this module re-exports them unchanged for every
// existing consumer. The store's direct-mode action reaches the transport
// through the neutral inversion seam (src/lib/core/directMode), so the
// store ↔ roomManager import cycle is gone.
import { transportSetDirectMode } from '../lib/core/directMode'
import type {
  ActiveView,
  DmChannel,
  Identity,
  Message,
  Peer,
  Room,
  RoomStatus,
} from '../lib/core/types'

export type {
  ActiveView,
  ComposerEnterChoice,
  DmChannel,
  DmPolicy,
  Identity,
  LanguageSetting,
  Message,
  MessageKind,
  MessageStatus,
  Peer,
  Room,
  RoomStatus,
  Settings,
  ThemeChoice,
  TextSizeChoice,
} from '../lib/core/types'

/**
 * Base state types — spec.md §8.1.
 *
 * Everything here lives in memory only. The sole persistence surface of v1
 * is the `gritos:*` keys in `localStorage` (spec §8.2); messages, presence,
 * typing and passwords are never persisted. M1 adds the actions that the
 * RoomManager (lib/p2p) uses to wire P2P events into this state.
 *
 * Issue #431 — the domain types themselves now live in src/lib/core/types
 * (re-exported below): the engine reads host state through the
 * `CoreStateAdapter` and writes it back as typed `CoreEvent`s (the sink in
 * src/bootstrap), never through this module's singletons.
 */

export interface AppState {
  identity: Identity | null
  /** Key: Room.id. */
  rooms: Record<string, Room>
  activeView: ActiveView | null
  /** Key: peerId. */
  dms: Record<string, DmChannel>
  /**
   * Issue #97 (spec §12.2) — trackerless manual DM channels, keyed
   * `manual:<canonical-fingerprint>` (the fingerprint-keyed TOFU convention;
   * manual peers have no Trystero peerId). Same DmChannel shape as `dms`, so
   * MessageFeed/DmHeader/ChatInput work unchanged. Session-only like every
   * channel here: nothing is persisted beyond the `gritos:tofu` pins.
   */
  manualDms: Record<string, DmChannel>
  /** Room names only, never content. */
  recentRooms: string[]
  /**
   * Issue #291 (R3) — session-only direct mode, the UI-facing truth that the
   * transport is parked (`roomManager.setDirectMode` → the library's
   * `setRelayConnectivity('offline')`). This store is memory-only by design
   * and the flag must stay that way: persisting it would silently fork the
   * swarm on the next reload (spec §8.2 — no `gritos:*` write), so a reload
   * always returns to relay mode (R9: the panic wipe needs no special case).
   * The `setDirectMode` action below is the single entry the UI calls; it
   * delegates to the roomManager seam first so there is one truth.
   */
  directMode: boolean
}

export const INITIAL_APP_STATE: AppState = {
  identity: null,
  rooms: {},
  activeView: null,
  dms: {},
  manualDms: {},
  recentRooms: [],
  directMode: false,
}

/** RF-03 — memory cap: at most the last 500 messages per room. */
export const MESSAGE_CAP = 500

/**
 * spec §7.3 — order: messages are shown in arrival order, but inside a 2 s
 * window they are ordered by `ts`. A received message only walks back over
 * recent USER messages; own echoes and local system lines stay at the tail
 * (the user typed them there) and act as barriers.
 */
export const ARRIVAL_ORDER_WINDOW_MS = 2_000

/**
 * Issue #298 (spec RF-04) — how long an own DM waits for the peer's receipt
 * before the row stops looking in-flight: past this window the store's
 * `sweepUnconfirmedDmReceipts` pass marks it `receiptUnconfirmed` and the
 * receipt slot renders the muted "not confirmed" marker instead of the bare
 * ✓. DM receipt granularity is the peer's live connection (one recipient,
 * RF-03's any-one-peer aggregation does not apply), so 20 s — the same
 * scale as the manager's error heuristic (15 s) and the file-transfer stall
 * timeout (30 s) — is patient with slow relays yet honest about a DM that
 * will never be receipted (a version-gated drop never produces one). Room
 * chat never uses it: receipt aggregation there would make the cue lie in
 * both directions, so rooms are out of scope by design.
 */
export const DM_RECEIPT_WINDOW_MS = 20_000

/**
 * Pure FIFO-cap append used by the store action (testable in isolation).
 * Implements the §7.3 order rule: plain append for own/system messages,
 * ts-ordered insertion inside ARRIVAL_ORDER_WINDOW_MS for received ones.
 */
export function appendMessageCapped(
  messages: Message[],
  message: Message,
  cap: number = MESSAGE_CAP,
): Message[] {
  let index = messages.length
  if (message.authorId !== 'self' && message.kind !== 'system') {
    while (index > 0) {
      const previous = messages[index - 1] as Message
      if (
        previous.kind !== 'user' ||
        previous.authorId === 'self' ||
        !(message.ts < previous.ts && previous.ts - message.ts <= ARRIVAL_ORDER_WINDOW_MS)
      ) {
        break
      }
      index -= 1
    }
  }
  const next = [...messages.slice(0, index), message, ...messages.slice(index)]
  return next.length > cap ? next.slice(next.length - cap) : next
}

/**
 * Issue #102 — pure recovered-history append (testable in isolation, like
 * `appendMessageCapped`): strict batch-order TAIL append under the FIFO cap.
 * The §7.3 arrival-order rule (the 2 s ts-window walk-back) deliberately
 * does NOT apply to replayed messages — a gossip batch replays feed history
 * whose author timestamps are long past any arrival window, so reordering
 * by ts would shuffle the block; arrival (batch) order is kept instead.
 */
export function appendRecoveredCapped(
  messages: Message[],
  message: Message,
  cap: number = MESSAGE_CAP,
): Message[] {
  const next = [...messages, message]
  return next.length > cap ? next.slice(next.length - cap) : next
}

/**
 * Issue #96 — pure expiry partition of one feed (testable in isolation,
 * like `appendMessageCapped`): messages whose `expiresAt` is due at `now`
 * (inclusive) are expired; session-lived ones (no `expiresAt`) are never
 * swept. Order of the kept prefix is preserved.
 */
export function partitionExpired(
  messages: readonly Message[],
  now: number,
): { kept: Message[]; expired: Message[] } {
  const kept: Message[] = []
  const expired: Message[] = []
  for (const message of messages) {
    if (message.expiresAt !== undefined && message.expiresAt <= now) expired.push(message)
    else kept.push(message)
  }
  return { kept, expired }
}

/**
 * Issue #298 — pure receipt-window promotion of one DM feed (testable in
 * isolation, like `partitionExpired`): own messages still `'sent'` whose
 * `DM_RECEIPT_WINDOW_MS` elapsed since their `ts` gain the memory-only
 * `receiptUnconfirmed` flag. Everything else — peers' rows, delivered rows,
 * already-surfaced rows — passes through untouched, and the SAME array
 * reference returns when nothing became eligible (the guarded store write
 * needs that to stay a no-op). Issue #301 — a `queued` row is never
 * promoted: it has NOT been sent yet (the parked echo of decision (a)),
 * so "sent but unconfirmed" would be a false claim about it; the queued
 * marker owns the receipt slot until the engine dispatches the message.
 */
export function promoteUnconfirmedReceipts(
  messages: readonly Message[],
  now: number,
): Message[] {
  let changed = false
  const next = messages.map((message) => {
    if (
      message.authorId === 'self' &&
      message.status === 'sent' &&
      message.queued !== true &&
      message.receiptUnconfirmed !== true &&
      now - message.ts >= DM_RECEIPT_WINDOW_MS
    ) {
      changed = true
      return { ...message, receiptUnconfirmed: true }
    }
    return message
  })
  return changed ? next : (messages as Message[])
}

/**
 * Issue #98 — state cap on one emoji's reactor list: the 51st peerId is
 * refused (never evicted), the same refuse-not-evict discipline as the mute
 * list and the receipt batch cap. Aggregation stays honest: every peer
 * derives counts from the same payloads, so a cap overflow degrades to a
 * missing reaction, never a wrong count.
 */
export const MAX_REACTIONS_PER_EMOJI = 50

/**
 * Issue #98 — one reaction toggle over one message (pure, testable like
 * `appendMessageCapped`): `on: true` appends `reactorId` to `reactions[emoji]`
 * (idempotent), `on: false` removes it (absent = no-op) and drops the key
 * when its list empties (an empty map normalizes back to undefined, so no
 * ghost state survives an unreact). Caps refuse without touching state:
 * a NEW emoji key beyond REACT_EMOJIS.length (the whole whitelist — honest
 * wire traffic can never reach this, the cap only fences hand-made or
 * legacy seeds) and a 51st peerId on one list. Returns the SAME message
 * object when nothing changed, so callers can keep their guarded write.
 */
export function toggleMessageReaction(
  message: Message,
  emo: string,
  reactorId: string,
  on: boolean,
): Message {
  // The whitelist is the single emoji gate (phase-1 parseReact upstream for
  // wire traffic; the UI picker for local toggles): anything else is a no-op.
  if (!(REACT_EMOJIS as readonly string[]).includes(emo)) return message
  const emoji = emo as ReactEmoji
  const current = message.reactions?.[emoji] ?? []
  const has = current.includes(reactorId)
  if (on === has) return message
  if (on) {
    if (current.length >= MAX_REACTIONS_PER_EMOJI) return message
    const existing = message.reactions
    const isNewKey = existing === undefined || !(emoji in existing)
    if (
      isNewKey &&
      (existing === undefined
        ? 0
        : Object.values(existing).filter((list) => list.length > 0).length) >= REACT_EMOJIS.length
    ) {
      return message
    }
    return { ...message, reactions: { ...existing, [emoji]: [...current, reactorId] } }
  }
  const remaining = current.filter((id) => id !== reactorId)
  const next: Partial<Record<ReactEmoji, string[]>> = { ...message.reactions, [emoji]: remaining }
  if (remaining.length === 0) delete next[emoji]
  return { ...message, reactions: Object.keys(next).length === 0 ? undefined : next }
}

/**
 * Issue #98 — reaction batch over one feed (pure, testable like
 * `partitionExpired`): applies the toggle to every message of `ids`, dropping
 * unknown ids silently — a reaction to an unknown or FIFO/TTL-evicted message
 * is cosmetic-class noise with no state to attach to. Returns null when NO
 * message changed (all ids unknown, toggles idempotent or cap-refused), so
 * callers keep their guarded write and the store reference stays untouched.
 * Deliberately NO unread, receipt or notification side effects: reactions
 * are cosmetic (spec §9.5).
 */
export function applyReactionsToMessages(
  messages: Message[],
  ids: readonly string[],
  emo: string,
  reactorId: string,
  on: boolean,
): Message[] | null {
  const idSet = new Set(ids)
  if (idSet.size === 0) return null
  let changed = false
  const next = messages.map((message) => {
    if (!idSet.has(message.id)) return message
    const toggled = toggleMessageReaction(message, emo, reactorId, on)
    if (toggled === message) return message
    changed = true
    return toggled
  })
  return changed ? next : null
}

/**
 * Issue #295 — deep-equality over one transport sample (peerId → LinkPath),
 * the guarded-write check of `setRoomLinkSample`: the light cadence re-polls
 * the same truth every 10 s, and an unchanged sample must not churn the
 * store (and through it, every subscribed component). Key order is not an
 * identity signal (the sampler rebuilds the object each poll), so the
 * comparison is per-key.
 */
function sameLinkPaths(
  a: Record<string, LinkPath> | undefined,
  b: Record<string, LinkPath>,
): boolean {
  if (a === undefined) return false
  const aKeys = Object.keys(a)
  if (aKeys.length !== Object.keys(b).length) return false
  return aKeys.every((key) => a[key] === b[key])
}

/**
 * spec §10.3 — exact connection status header texts (audit H4: human-first
 * wording), including the best-effort transition state (searching with
 * peers already discovered but no DataChannel yet): "Encontradas N personas
 * — conectando…".
 *
 * Issue #119 phase 2 — i18n: the three templates live in `chat.*`; the two
 * count-based ones are `…One`/`…Other` pairs selected by `tPlural` (English
 * singular grammar at count 1 — '1 person with you'/'1 person' — matching
 * the seeded `common.peerCount` convention). Locale-live: resolves on every
 * call, so non-React callers (roomStatusText, the debug panel) see the
 * current locale.
 *
 * Issue #295 (R6) — `linkSummary` appends ONE additional §10.3 fact to the
 * `connected` line: the room's sampled transport ("Connected · 3 people
 * with you · direct P2P"). It never duplicates the peer count or any other
 * row's fact (audit E1) — the transport is a new dimension — and renders
 * only when determinable: 'unknown' or an omitted argument render the base
 * line unchanged (honesty over completeness). It is ignored outside
 * `connected` (never while searching/error), and stays locale-live.
 */
export function connectionStatusText(
  status: RoomStatus,
  peerCount: number,
  linkSummary?: LinkSummary,
): string {
  switch (status) {
    case 'searching':
      return peerCount > 0
        ? tPlural('chat.connectingStatus', peerCount)
        : t('chat.searchingStatus')
    case 'connected': {
      const base = tPlural('chat.connectedStatus', peerCount)
      const linkKey: TranslationKey | null =
        linkSummary === 'direct'
          ? 'chat.linkDirect'
          : linkSummary === 'relay'
            ? 'chat.linkRelay'
            : linkSummary === 'mixed'
              ? 'chat.linkMixed'
              : null
      return linkKey === null ? base : `${base} · ${t(linkKey)}`
    }
    case 'error':
      return t('chat.networkErrorBanner')
  }
}

/**
 * Audit A8 — the per-peer latency bands (RF-06), as a shape/color KIND
 * instead of an emoji glyph. The old 🟢🟡🔴⚪ scale was four identical
 * circles differing only by color (WCAG 1.4.1); `LatencyMark` renders each
 * kind as a shape-coded mark and pairs it with the textual state in its
 * accessible name. Deterministic mapping, same thresholds as the emoji.
 */
export type LatencyMarkKind = 'good' | 'mid' | 'poor' | 'none'

/** RF-06 — latency bands: good <150 ms, mid 150–400 ms, poor >400 ms, none = no data/degraded. */
export function latencyMarkKind(latencyMs: number | null, degraded: boolean): LatencyMarkKind {
  if (degraded || latencyMs === null) return 'none'
  if (latencyMs < 150) return 'good'
  if (latencyMs <= 400) return 'mid'
  return 'poor'
}

/**
 * Actions used by the RoomManager to feed P2P events into the state.
 * All updates are immutable; actions targeting an unknown room no-op so
 * a leave/join race can never corrupt the state.
 */
export interface AppActions {
  setIdentity: (identity: Identity) => void
  /**
   * Issue #291 (R3) — turns direct mode on/off. The single entry the UI
   * calls: it drives the roomManager transport seam FIRST (park/wake the
   * relay pool, run the toggle-on snapshot / re-enable passes there — one
   * truth, one place) and only then mirrors the choice into the session-only
   * `directMode` flag. Never persisted (see AppState.directMode).
   */
  setDirectMode: (on: boolean) => void
  upsertRoom: (room: Room) => void
  removeRoom: (roomId: string) => void
  setRoomStatus: (roomId: string, status: RoomStatus) => void
  /**
   * Issue #125 — flips the room's latched `peerlessHint` (true: the §10.3
   * heuristic expired over reachable trackers with zero peers; false: peers
   * arrived, the heuristic fired the real error or the last peer left).
   * Memory-only Room state like the field itself. Unknown roomId no-ops.
   */
  setRoomPeerlessHint: (roomId: string, hint: boolean) => void
  /**
   * Issue #291 (R5) — flips the room's latched `directPeerLost` (true: the
   * room lost peer contact while direct mode keeps the relays parked; false:
   * a peer joined, the mode was re-enabled, or the room was left). Fed by
   * the manager's parked heuristic branch, the parked last-peer leave and
   * the toggle-on snapshot. Memory-only Room state like the field itself.
   * Unknown roomId no-ops.
   */
  setRoomDirectPeerLost: (roomId: string, lost: boolean) => void
  /**
   * Issue #295 (R3/R8) — latches/clears the room's `iceBlocked` verdict,
   * recording the library-reported `turnConfigured` flag alongside. Latching
   * (true) also clears the room's `peerlessHint`: the blocked verdict and the
   * empty-room hint are mutually exclusive per room (a blocked room is not an
   * empty one). Clearing resets `iceTurnConfigured` with the latch it
   * belongs to. Memory-only Room state like the fields themselves. Unknown
   * roomId no-ops.
   */
  setRoomIceBlocked: (roomId: string, blocked: boolean, turnConfigured?: boolean) => void
  /**
   * Issue #301 — flips the room's latched `netRecovering` flag (true: the
   * browser fired `offline` over the live session and the room rides out the
   * outage with its heuristic disarmed; false: `online` fired, a peer joined,
   * or a sweep cleared it). Latching (true) also clears the room's
   * `peerlessHint`: the recovering latch and the empty-room hint are mutually
   * exclusive per room (a recovering room is not an empty one — the watcher
   * policy holds the same exclusion in every decision it emits). Memory-only
   * Room state like the field itself. Unknown roomId no-ops.
   */
  setRoomNetRecovering: (roomId: string, recovering: boolean) => void
  /**
   * Issue #295 — records one `handshake-failed` occurrence for the room
   * (increments the memory-only `handshakeFailures` counter; deliberately
   * does NOT latch the blocked verdict — an identity-handshake failure is a
   * different cause). Unknown roomId no-ops.
   */
  bumpRoomHandshakeFailures: (roomId: string) => void
  /**
   * Issue #386 (task 3) — latches/clears the room's `modeMismatch` convergence
   * flag (true: a peer announced a DIFFERENT room-mode derivation branch into
   * this swarm and was ignored at the app layer; the manager latch is
   * one-way per room record — clearing happens only through the fresh record
   * a leave/rejoin creates). Guarded write: unknown roomId no-ops, an
   * identical re-latch leaves the state untouched (idempotent). Memory-only
   * Room state like the field itself.
   */
  setRoomModeMismatch: (roomId: string, mismatch: boolean) => void
  /**
   * Issue #295 (R6/R7) — stores one read-only transport sample for the room:
   * `paths` is the per-peer map the useTransportSample hook reads through the
   * roomManager seam (`getRoomTransport`), summarized into `linkSummary` with
   * the pure `summarizeLink`. Guarded write: unknown roomId no-ops, and an
   * identical re-sample (the light cadence re-polls the same truth) leaves
   * the state reference untouched, so the 10 s poll causes no render churn.
   * Memory-only Room state like the fields themselves.
   */
  setRoomLinkSample: (roomId: string, paths: Record<string, LinkPath>) => void
  /**
   * Issue #389 (task 1) — sets/clears the room's session-only topic (the
   * `topic` wire action's fold; the /topic command and the header render
   * build on top in tasks 2/3). A string sets, `null` clears. Guarded
   * write: unknown roomId no-ops, and an identical value leaves the state
   * reference untouched — `undefined` and `null` are the same "no topic",
   * so replayed or repeated identical broadcasts cause no render churn
   * (last-write-wins stays honest: a DIFFERENT value always overwrites).
   * Memory-only Room state like the field itself.
   */
  setRoomTopic: (roomId: string, topic: string | null) => void
  addPeer: (roomId: string, peer: Peer) => void
  updatePeer: (roomId: string, peerId: string, patch: Partial<Peer>) => void
  removePeer: (roomId: string, peerId: string) => void
  appendMessage: (roomId: string, message: Message) => void
  /**
   * Issue #102 — appends one RECOVERED chat row (opt-in history gossip) to
   * the room feed: strict batch-order tail append (`appendRecoveredCapped`,
   * the §7.3 2 s window does not apply to replayed messages), latches
   * `fifoTrimmed` like any cap-trimming append and bumps the latched
   * `recoveredCount` separator counter. Deliberately ZERO arrival side
   * effects — no unread badge (recovery is not an arrival: the rows are at
   * most the room's recent past), no receipts (✓✓ means LIVE delivery), no
   * mention emission (gating lives in the manager's wiring). Unknown roomId
   * no-ops.
   */
  appendRecoveredMessage: (roomId: string, message: Message) => void
  /**
   * Issue #102 — per-join dismissal of the inline history-request card
   * (either card button). Memory-only Room state: the flag dies with the
   * feed on leave, so a fresh join may offer the ask again. Unknown roomId
   * no-ops.
   */
  dismissHistoryAsk: (roomId: string) => void
  /**
   * Issue #347 (task 3) — arms the room's asker-feedback record (`phase:
   * 'asking'`) after the card's action got the manager's ACCEPTED verdict
   * for its history ask (the boolean contract; a blocked ask never calls
   * this). REPLACE-IN-PLACE: a newer ask overwrites the standing record.
   * Unknown roomId no-ops.
   */
  armHistoryAskFeedback: (roomId: string) => void
  /**
   * Issue #347 (task 3) — swaps the armed `asking` phase to the honest
   * `nobodyShared` outcome (the UI's local 10 s window fired with no
   * recovered delivery). Guarded: unknown roomId, no record or a record
   * already in the outcome phase no-ops state-untouched, so a timer firing
   * after a resolution (the recovered append clears the record) or after a
   * re-ask is a no-op.
   */
  showHistoryAskOutcome: (roomId: string) => void
  /**
   * Issue #347 (task 3) — drops the room's asker-feedback record (the
   * outcome line's linger expiry; the recovered append path resolves the
   * asking record by clearing it in the same write that bumps
   * `recoveredCount`). Unknown roomId or no record no-ops.
   */
  clearHistoryAskFeedback: (roomId: string) => void
  /**
   * Issue #347 (task 2) — records (replacing any standing one) the room's
   * pending inbound history-share ask: the consent card in that room's feed
   * subscribes to this field. Fed by the roomManager's consent wiring for a
   * VALIDATED `hist-req` that arrived while `shareHistory` was off; unknown
   * roomId no-ops.
   */
  offerHistoryShare: (roomId: string, peerId: string, n: number) => void
  /**
   * Issue #347 (task 2) — clears the room's pending history-share ask (the
   * three card buttons all end here; `removePeer` and the room teardown
   * cover the peer-leave and leave paths). Unknown roomId or no pending ask
   * no-ops state-untouched.
   */
  clearHistoryShareAsk: (roomId: string) => void
  /**
   * Issue #99 — wipes one room's local feed (the /clear command, behind
   * its confirmation): messages: [] and unread: 0, while the room keeps its
   * CONNECTION and its identity in the store — this is a view clear, never a
   * leave. The latched separator facts (`fifoTrimmed`, `expiredCount`) stay
   * as-is: they record what ALREADY happened to the session's history, so
   * the "earlier messages discarded" / expired separators keep
   * rendering above the emptied feed. Unknown roomId no-ops.
   */
  clearRoomFeed: (roomId: string) => void
  markMessagesDelivered: (roomId: string, ids: string[]) => void
  /**
   * Audit D9 — clears the `queued` marker of the given own room messages:
   * the manager's pendingChats flush dispatched them to a peer (§10.3), so
   * the rows render the ordinary pending ✓ again. Only own messages whose
   * flag is still set flip; unknown ids, other authors' rows and already
   * cleared flags no-op (state-untouched when nothing changed). Issue #301:
   * DM feeds carry the flag too now (decision (a)) — their mirror-image
   * action is markDmQueuedSent below.
   */
  markQueuedSent: (roomId: string, ids: string[]) => void
  /**
   * Issue #301 (task 3, decision (a)) — the DM slice of the markQueuedSent
   * discipline: the resend engine just dispatched a DM that had been parked
   * on an unavailable peer (its queued echo row), so the row stops
   * rendering the queued marker and the ordinary pending ✓ takes over
   * until the receipt lands. Guarded like every action: unknown channels
   * and non-queued rows pass through untouched (state-untouched when
   * nothing changed).
   */
  markDmQueuedSent: (peerId: string, ids: string[]) => void
  /**
   * Issue #96 — removes every message whose `expiresAt` is due at `now` from
   * ALL room and DM feeds in one pass, accumulating each feed's
   * `expiredCount` (the local separator). Delivered receipts are never
   * revoked: removal is a feed-state change only. Returns the removed
   * message ids (the caller records them so a replayed envelope cannot
   * resurrect an expired message) — empty and state-untouched when nothing
   * expired.
   */
  sweepExpiredMessages: (now: number) => string[]
  /**
   * Issue #298 (spec RF-04) — one guarded pass over EVERY DM channel
   * (`dms` and `manualDms`; rooms are structurally out of reach — receipt
   * aggregation there would make the cue lie) marking each own message
   * still `'sent'` whose `DM_RECEIPT_WINDOW_MS` has elapsed since its `ts`
   * as `receiptUnconfirmed` (the renderer's cue for "sent, never
   * confirmed"). Deliberately NOT a status: the 'sent'→'delivered' machine
   * stays two-state and the receipt writes are untouched — a receipt
   * arriving after surfacing still flips the row to 'delivered' (the cue
   * renders only while the status is 'sent', so it can never latch).
   * Returns void and leaves the state identity untouched when nothing
   * became eligible. Driven by the session's single expiry tick (the
   * useExpirySweep interval) — no per-message timers.
   */
  sweepUnconfirmedDmReceipts: (now: number) => void
  /** ts = null clears the peer's typing entry. */
  setTyping: (roomId: string, peerId: string, ts: number | null) => void
  /**
   * M2 — switches the focused view without touching any room connection
   * (RF-02); opening a room or a DM clears its unread badge (RF-04). Audit
   * D6 — the same write captures the pre-clear unread count into the
   * target's `lastReadCount` (the "New messages" divider position); when
   * the badge is already 0 it latches the capture back to 0, which retires
   * the divider on the next open.
   */
  setActiveView: (view: ActiveView | null) => void
  /** M2 — recent room names, most-recent-first (RF-02, §8.2). */
  setRecentRooms: (recent: string[]) => void
  /**
   * M3 — creates the DM channel for `peerId` when missing (RF-04); an
   * existing channel gets its fingerprint refreshed when a non-null one is
   * provided and its nickname refreshed when a non-empty one is provided
   * (issue #153: callers pass the ANNOUNCED nickname — the display authority —
   * and the `''` convention keeps the stored label; a `keyChanged` channel
   * keeps both display values frozen under the TOFU discipline).
   */
  ensureDmChannel: (peerId: string, peerNick: string, peerFingerprint: string | null) => void
  /** M3 — appends to `dms[peerId]` with the 500-message cap (RF-04). */
  appendDmMessage: (peerId: string, message: Message) => void
  /**
   * Audit G6 (issue #271) — raises the unread badge of the conversation an
   * incoming file-transfer offer belongs to, WHEN that conversation is not
   * the active view (the offer's card is the in-view notice: where the
   * cards strip would render it, no badge fires). The target conversation
   * follows the directed-1:1 shape of a transfer (§12.4): the sender's DM
   * channel when one exists, the swarm room otherwise (manual channels host
   * no file actions — no host there — so `manualDms` is out of scope). One
   * badge per offer; cleared on open by the ordinary setActiveView
   * semantics. Unknown room/channel ids no-op.
   */
  incrementFileOfferUnread: (roomId: string, peerId: string) => void
  /** M3 — flips own DM messages to 'delivered' on the peer's receipt. */
  markDmMessagesDelivered: (peerId: string, ids: string[]) => void
  /**
   * Issue #98 — applies an inbound reaction batch to `rooms[roomId]`'s
   * messages (unknown ids dropped silently, caps enforced by
   * `applyReactionsToMessages`). Cosmetic class: never touches unread,
   * receipts or notifications.
   */
  applyMessageReactions: (
    roomId: string,
    ids: string[],
    emo: string,
    reactorId: string,
    on: boolean,
  ) => void
  /** Issue #98 — the DM-channel mirror over `dms[peerId]`. */
  applyDmMessageReactions: (
    peerId: string,
    ids: string[],
    emo: string,
    reactorId: string,
    on: boolean,
  ) => void
  /** M3 — recomputes `available` after peer/room changes (RF-04). */
  setDmAvailable: (peerId: string, available: boolean) => void
  /** M3 — DM typing signal (ts = null clears); expires after 4 s. */
  setDmTyping: (peerId: string, ts: number | null) => void
  /**
   * Issue #22 — flips the channel's TOFU divergence flag. While true, the
   * pinned fingerprint is authoritative for display: `ensureDmChannel`
   * never overwrites it with the live one.
   */
  setDmKeyChanged: (peerId: string, keyChanged: boolean) => void
  /**
   * Audit G2 (issue #267) — mirrors the peer's TOFU verification mark into
   * the channel (room- and global-backed alike): the reconciliation keeps
   * it in sync with `gritos:tofu` and the DM header renders from this flag.
   */
  setDmVerified: (peerId: string, verified: boolean) => void
  /**
   * Issue #93 (spec §12.1), generalized by issue #298 (spec §12.1) — writes
   * the channel's peer compatibility state (`compatible`/`legacy`/
   * `formatIncompatible`, the `derivePeerCompat` verdict). Recomputed by the
   * backing swarm's manager on every presence/`ephkeys`/peer change.
   */
  setDmCompat: (peerId: string, compat: PeerChannelCompat) => void
  /**
   * Issue #405 (task 3) — writes the channel's `dmGate` announce mirror
   * (the peer's latest room presence announce carried the contacts-only
   * caps bit). Same guarded-write discipline and recompute seam as
   * `setDmCompat`; room-backed channels only.
   */
  setDmGate: (peerId: string, dmGate: boolean) => void
  /**
   * Issue #97 (spec §12.2) — the manual-channel mirrors of the `dms` slice
   * above, over `manualDms` (key `manual:<canonical-fingerprint>`). Same
   * guarded-write discipline; fed by the manualPeer engine callbacks.
   */
  ensureManualDmChannel: (key: string, peerNick: string, peerFingerprint: string | null) => void
  appendManualDmMessage: (key: string, message: Message) => void
  markManualDmMessagesDelivered: (key: string, ids: string[]) => void
  setManualDmAvailable: (key: string, available: boolean) => void
  /** ts = null clears the peer's typing entry. */
  setManualDmTyping: (key: string, ts: number | null) => void
  setManualDmKeyChanged: (key: string, keyChanged: boolean) => void
  /** Audit G2 — the manual-channel mirror of `setDmVerified`. */
  setManualDmVerified: (key: string, verified: boolean) => void
  /**
   * Issue #105 (spec §12.5) — creates the signal-backed DM channel for
   * `key` (the canonical identity fingerprint) when missing, marked
   * `global: true`; an existing channel gets its fingerprint and nickname
   * refreshed under the same TOFU discipline as `ensureDmChannel` (issue
   * #153: the announced whoami nickname is the display authority). The other
   * channel mutations reuse the `dms` actions above: the store stays unaware
   * of the backing swarm.
   */
  ensureGlobalDmChannel: (key: string, peerNick: string, peerFingerprint: string | null) => void
}

export const useAppStore = create<AppState & AppActions>()((set) => ({
  ...INITIAL_APP_STATE,

  setIdentity: (identity) => set({ identity }),

  // Issue #291 — one truth: the transport seam runs first (parking the
  // relays, snapshotting already-peerless rooms on enable, clearing latches
  // and re-arming heuristics on disable), then the session-only flag
  // mirrors the choice for the UI. Never persisted (R3). Issue #431 — the
  // transport half arrives through the neutral directMode seam: the store
  // no longer imports the room manager (the cycle is broken); the host
  // bootstrap registers the handler at bind time.
  setDirectMode: (on) => {
    transportSetDirectMode(on)
    set({ directMode: on })
  },

  upsertRoom: (room) => set((state) => ({ rooms: { ...state.rooms, [room.id]: room } })),

  removeRoom: (roomId) =>
    set((state) => {
      if (!(roomId in state.rooms)) return state
      const rooms = { ...state.rooms }
      delete rooms[roomId]
      return { rooms }
    }),

  setRoomStatus: (roomId, status) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room || room.status === status) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, status } },
      }
    }),

  setRoomPeerlessHint: (roomId, hint) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      if (hint && room.iceBlocked === true) {
        // Issue #295 (R3/R4) — mutual exclusion, hint direction: a room
        // latching the empty-room hint cannot keep the blocked verdict (the
        // causes differ — an empty room is not a blocked one — and only one
        // diagnosis may stand at a time).
        return {
          rooms: {
            ...state.rooms,
            [roomId]: { ...room, peerlessHint: true, iceBlocked: false, iceTurnConfigured: false },
          },
        }
      }
      if (room.peerlessHint === hint) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, peerlessHint: hint } },
      }
    }),

  // Issue #291 (R5) — same guarded-write discipline as the hint above.
  setRoomDirectPeerLost: (roomId, lost) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room || room.directPeerLost === lost) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, directPeerLost: lost } },
      }
    }),

  // Issue #295 (R3/R4) — same guarded-write discipline; latching the blocked
  // verdict carries the library's turnConfigured flag (R8) and clears the
  // mutually exclusive peerless hint. Issue #301 — it clears the recovering
  // latch too: the verdict and the recovering latch never coexist (blocked
  // needs healthy relays; recovering means they were down).
  setRoomIceBlocked: (roomId, blocked, turnConfigured = false) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      if (blocked) {
        if (
          room.iceBlocked === true &&
          room.iceTurnConfigured === turnConfigured &&
          room.peerlessHint !== true &&
          room.netRecovering !== true
        ) {
          return state
        }
        return {
          rooms: {
            ...state.rooms,
            [roomId]: {
              ...room,
              iceBlocked: true,
              iceTurnConfigured: turnConfigured,
              peerlessHint: false,
              netRecovering: false,
            },
          },
        }
      }
      if (room.iceBlocked === false && room.iceTurnConfigured === false) return state
      return {
        rooms: {
          ...state.rooms,
          [roomId]: { ...room, iceBlocked: false, iceTurnConfigured: false },
        },
      }
    }),

  // Issue #301 — same guarded-write discipline as the latches above;
  // latching the recovering flag clears the mutually exclusive peerless
  // hint (a recovering room is not an empty one).
  setRoomNetRecovering: (roomId, recovering) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      if (recovering) {
        if (room.netRecovering === true && room.peerlessHint !== true) return state
        return {
          rooms: {
            ...state.rooms,
            [roomId]: { ...room, netRecovering: true, peerlessHint: false },
          },
        }
      }
      if (room.netRecovering === false) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, netRecovering: false } },
      }
    }),

  // Issue #295 — the handshake-failure tally: counts, never latches.
  bumpRoomHandshakeFailures: (roomId) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      return {
        rooms: {
          ...state.rooms,
          [roomId]: { ...room, handshakeFailures: (room.handshakeFailures ?? 0) + 1 },
        },
      }
    }),

  // Issue #386 (task 3) — the convergence latch, same guarded-write
  // discipline as the sibling latches above: unknown roomId no-ops, an
  // identical value leaves the state reference untouched (idempotent).
  setRoomModeMismatch: (roomId, mismatch) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room || room.modeMismatch === mismatch) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, modeMismatch: mismatch } },
      }
    }),

  // Issue #295 (R6) — the transport sample: summarize with the pure
  // aggregator, then write guarded (see the interface docblock). 'unknown'
  // summaries ARE stored (an all-unknown sample is the honest "nothing
  // determinable yet" fact the status line then renders as nothing).
  setRoomLinkSample: (roomId, paths) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      const summary = summarizeLink(Object.values(paths))
      if (room.linkSummary === summary && sameLinkPaths(room.linkPaths, paths)) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, linkSummary: summary, linkPaths: paths } },
      }
    }),

  // Issue #389 (task 1) — the topic fold, the same guarded-write discipline
  // as the sibling setters above: unknown roomId no-ops, an identical value
  // leaves the state reference untouched (`undefined` and `null` both mean
  // "no topic", so a replay or a repeated identical broadcast is inert while
  // a DIFFERENT value always overwrites — last write wins).
  setRoomTopic: (roomId, topic) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room || (room.topic ?? null) === topic) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, topic } },
      }
    }),

  addPeer: (roomId, peer) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      const peers = [...room.peers.filter((p) => p.id !== peer.id), peer]
      return { rooms: { ...state.rooms, [roomId]: { ...room, peers } } }
    }),

  updatePeer: (roomId, peerId, patch) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      let changed = false
      const peers = room.peers.map((peer) => {
        if (peer.id !== peerId) return peer
        changed = true
        return { ...peer, ...patch }
      })
      return changed ? { rooms: { ...state.rooms, [roomId]: { ...room, peers } } } : state
    }),

  removePeer: (roomId, peerId) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      const peers = room.peers.filter((peer) => peer.id !== peerId)
      // Issue #347 (task 2) — the asker leaving retires their pending share
      // ask: the card names THEM (their nickname), and answering a departed
      // peer's request shares history with a swarm that no longer holds the
      // asker. One combined write keeps the feed consistent.
      const askIsLeavers =
        room.historyShareAsk !== undefined && room.historyShareAsk.peerId === peerId
      if (peers.length === room.peers.length && !askIsLeavers) return state
      return {
        rooms: {
          ...state.rooms,
          [roomId]: {
            ...room,
            peers,
            ...(askIsLeavers ? { historyShareAsk: undefined } : {}),
          },
        },
      }
    }),

  appendMessage: (roomId, message) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      const messages = appendMessageCapped(room.messages, message)
      const fifoTrimmed = room.fifoTrimmed || messages.length < room.messages.length + 1
      // RF-02 — messages arriving in non-focused rooms increment the unread
      // badge; own messages and system lines never do.
      const isActiveView = state.activeView?.kind === 'room' && state.activeView.id === roomId
      const countsAsUnread =
        message.authorId !== 'self' && message.kind !== 'system' && !isActiveView
      return {
        rooms: {
          ...state.rooms,
          [roomId]: {
            ...room,
            messages,
            fifoTrimmed,
            unread: countsAsUnread ? room.unread + 1 : room.unread,
          },
        },
      }
    }),

  markMessagesDelivered: (roomId, ids) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      const idSet = new Set(ids)
      let changed = false
      const messages = room.messages.map((message) => {
        if (message.authorId !== 'self' || !idSet.has(message.id)) return message
        if (message.status === 'delivered') return message
        changed = true
        return { ...message, status: 'delivered' as const }
      })
      return changed ? { rooms: { ...state.rooms, [roomId]: { ...room, messages } } } : state
    }),

  // Audit D9 — the pendingChats flush dispatches the queued envelopes; the
  // rows stop rendering the queued marker (the ordinary pending ✓ returns).
  markQueuedSent: (roomId, ids) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      const idSet = new Set(ids)
      let changed = false
      const messages = room.messages.map((message) => {
        if (message.authorId !== 'self' || !idSet.has(message.id)) return message
        if (message.queued !== true) return message
        changed = true
        return { ...message, queued: false }
      })
      return changed ? { rooms: { ...state.rooms, [roomId]: { ...room, messages } } } : state
    }),
  // path, but arrival-silent (no unread) and latching the recovered
  // separator counter instead. `fifoTrimmed` latches when the append had to
  // trim (same formula as appendMessage). Issue #347 (task 3) — the same
  // write RESOLVES the asker's transient feedback record (if armed): the
  // recovered rows land and the "Asking the room…" line collapses into the
  // normal recovered-separator flow with no residue; the UI's pending phase
  // timer tears itself down against this changed record.
  appendRecoveredMessage: (roomId, message) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      const messages = appendRecoveredCapped(room.messages, message)
      const fifoTrimmed = room.fifoTrimmed || messages.length < room.messages.length + 1
      return {
        rooms: {
          ...state.rooms,
          [roomId]: {
            ...room,
            messages,
            fifoTrimmed,
            recoveredCount: room.recoveredCount + 1,
            historyAskFeedback: undefined,
          },
        },
      }
    }),

  dismissHistoryAsk: (roomId) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room || room.historyAskDismissed) return state
      return { rooms: { ...state.rooms, [roomId]: { ...room, historyAskDismissed: true } } }
    }),

  // Issue #347 (task 3) — the asker's transient feedback record, armed by
  // the card's action only for an ACCEPTED ask. Replace-in-place like the
  // pending consent ask above: one line per room, a newer ask overwrites
  // (the 1/min ask budget bounds how often that can churn). Guarded against
  // identical rewrites so a repeat arm of the same asking phase does not
  // churn subscriptions.
  armHistoryAskFeedback: (roomId) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      const current = room.historyAskFeedback
      if (current !== undefined && current.phase === 'asking') return state
      return {
        rooms: {
          ...state.rooms,
          [roomId]: { ...room, historyAskFeedback: { phase: 'asking' as const } },
        },
      }
    }),

  // Issue #347 (task 3) — the honesty swap: the UI's local 10 s window
  // elapsed with no recovered delivery, so the asking line becomes the
  // honest outcome. Guarded so a timer firing after a resolution (the
  // recovered append already cleared the record) or after a re-arm is a
  // state-untouched no-op.
  showHistoryAskOutcome: (roomId) =>
    set((state) => {
      const room = state.rooms[roomId]
      const feedback = room?.historyAskFeedback
      if (room === undefined || feedback === undefined || feedback.phase !== 'asking') {
        return state
      }
      return {
        rooms: {
          ...state.rooms,
          [roomId]: { ...room, historyAskFeedback: { phase: 'nobodyShared' as const } },
        },
      }
    }),

  // Issue #347 (task 3) — drops the record: the outcome line's linger
  // expiry, and the resolution path for a recovered delivery (written
  // inline by appendRecoveredMessage in the same update as the recovered
  // rows and the separator counter).
  clearHistoryAskFeedback: (roomId) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room || room.historyAskFeedback === undefined) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, historyAskFeedback: undefined } },
      }
    }),

  // Issue #347 (task 2) — the receiver-side consent ask, replace-in-place:
  // one scalar per room, so a newer validated ask simply overwrites the
  // standing record (prompts never stack; the transport's per-peer 1/min
  // hist-req budget bounds how often this can churn). Guarded against
  // identical rewrites so a repeat ask for the same peer/slice does not
  // churn subscriptions.
  offerHistoryShare: (roomId, peerId, n) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      const pending = room.historyShareAsk
      if (pending !== undefined && pending.peerId === peerId && pending.n === n) return state
      return { rooms: { ...state.rooms, [roomId]: { ...room, historyShareAsk: { peerId, n } } } }
    }),

  clearHistoryShareAsk: (roomId) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room || room.historyShareAsk === undefined) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, historyShareAsk: undefined } },
      }
    }),

  clearRoomFeed: (roomId) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (room === undefined) return state
      if (room.messages.length === 0 && room.unread === 0) return state
      // Audit D6 — the feed is emptied, so the captured divider position
      // (if any) resets with it.
      return {
        rooms: {
          ...state.rooms,
          [roomId]: { ...room, messages: [], unread: 0, lastReadCount: 0 },
        },
      }
    }),

  // Issue #96 — one guarded pass over every room and DM feed per tick. The
  // removed ids ride back to the caller (the room manager's no-resurrection
  // guard); receipts are deliberately untouched (✓✓ stays).
  sweepExpiredMessages: (now) => {
    const removed: string[] = []
    set((state) => {
      let rooms: Record<string, Room> | null = null
      for (const [roomId, room] of Object.entries(state.rooms)) {
        const { kept, expired } = partitionExpired(room.messages, now)
        if (expired.length === 0) continue
        for (const message of expired) removed.push(message.id)
        rooms = {
          ...(rooms ?? state.rooms),
          [roomId]: { ...room, messages: kept, expiredCount: room.expiredCount + expired.length },
        }
      }
      let dms: Record<string, DmChannel> | null = null
      for (const [peerId, channel] of Object.entries(state.dms)) {
        const { kept, expired } = partitionExpired(channel.messages, now)
        if (expired.length === 0) continue
        for (const message of expired) removed.push(message.id)
        dms = {
          ...(dms ?? state.dms),
          [peerId]: {
            ...channel,
            messages: kept,
            expiredCount: channel.expiredCount + expired.length,
          },
        }
      }
      // Issue #97 — the manual channels ride the same sweep: their ttl
      // messages expire on the receiver clock exactly like room DMs.
      let manualDms: Record<string, DmChannel> | null = null
      for (const [key, channel] of Object.entries(state.manualDms)) {
        const { kept, expired } = partitionExpired(channel.messages, now)
        if (expired.length === 0) continue
        for (const message of expired) removed.push(message.id)
        manualDms = {
          ...(manualDms ?? state.manualDms),
          [key]: {
            ...channel,
            messages: kept,
            expiredCount: channel.expiredCount + expired.length,
          },
        }
      }
      if (rooms === null && dms === null && manualDms === null) return state
      const patch: Partial<AppState> = {}
      if (rooms !== null) patch.rooms = rooms
      if (dms !== null) patch.dms = dms
      if (manualDms !== null) patch.manualDms = manualDms
      return patch
    })
    return removed
  },

  // Issue #298 — the receipt-window pass rides the session's single expiry
  // tick (useExpirySweep): one guarded sweep over the two DM slices — the
  // `rooms` slice is deliberately never read. Surfacing is additive only
  // (the receiptUnconfirmed flag); nothing is ever cleared here: a receipt
  // arriving later flips the status through the ordinary mark*Delivered
  // writes and the cue hides itself (delivered wins over the flag), so the
  // surfacing can never latch the row away from ✓✓.
  sweepUnconfirmedDmReceipts: (now) =>
    set((state) => {
      let dms: Record<string, DmChannel> | null = null
      for (const [peerId, channel] of Object.entries(state.dms)) {
        const messages = promoteUnconfirmedReceipts(channel.messages, now)
        if (messages === channel.messages) continue
        dms = { ...(dms ?? state.dms), [peerId]: { ...channel, messages } }
      }
      let manualDms: Record<string, DmChannel> | null = null
      for (const [key, channel] of Object.entries(state.manualDms)) {
        const messages = promoteUnconfirmedReceipts(channel.messages, now)
        if (messages === channel.messages) continue
        manualDms = { ...(manualDms ?? state.manualDms), [key]: { ...channel, messages } }
      }
      if (dms === null && manualDms === null) return state
      const patch: Partial<AppState> = {}
      if (dms !== null) patch.dms = dms
      if (manualDms !== null) patch.manualDms = manualDms
      return patch
    }),

  setTyping: (roomId, peerId, ts) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (!room) return state
      if (ts === null && !(peerId in room.typing)) return state
      const typing = { ...room.typing }
      if (ts === null) delete typing[peerId]
      else typing[peerId] = ts
      return { rooms: { ...state.rooms, [roomId]: { ...room, typing } } }
    }),

  setActiveView: (view) =>
    set((state) => {
      if (view === null) return { activeView: null }
      // Opening a room clears its unread badge (RF-02); opening a DM does
      // the same for its channel (RF-04). Audit D6 — in the SAME write (so
      // the clearing semantics are untouched) the pre-clear unread count is
      // captured into `lastReadCount`: it is the "New messages" divider
      // position the feed reads later, when `unread` is already 0. A view
      // opened with everything read latches `lastReadCount` back to 0 —
      // that retire is what keeps the divider from ever reappearing after
      // the user has seen the messages (guarded, so an already-clean room
      // still takes the cheap `{ activeView }` path below).
      if (view.kind === 'room') {
        const room = state.rooms[view.id]
        if (room !== undefined && (room.unread > 0 || (room.lastReadCount ?? 0) !== 0)) {
          return {
            activeView: view,
            rooms: {
              ...state.rooms,
              [view.id]: { ...room, unread: 0, lastReadCount: room.unread },
            },
          }
        }
      }
      if (view.kind === 'dm') {
        const channel = state.dms[view.peerId]
        if (channel !== undefined && (channel.unread > 0 || (channel.lastReadCount ?? 0) !== 0)) {
          return {
            activeView: view,
            dms: {
              ...state.dms,
              [view.peerId]: { ...channel, unread: 0, lastReadCount: channel.unread },
            },
          }
        }
        // Issue #97 — a manual channel clears its badge the same way (the
        // key namespaces keep `dms` and `manualDms` disjoint).
        const manual = state.manualDms[view.peerId]
        if (manual !== undefined && (manual.unread > 0 || (manual.lastReadCount ?? 0) !== 0)) {
          return {
            activeView: view,
            manualDms: {
              ...state.manualDms,
              [view.peerId]: { ...manual, unread: 0, lastReadCount: manual.unread },
            },
          }
        }
      }
      return { activeView: view }
    }),

  setRecentRooms: (recent) => set({ recentRooms: recent }),

  ensureDmChannel: (peerId, peerNick, peerFingerprint) =>
    set((state) => {
      const existing = state.dms[peerId]
      if (existing === undefined) {
        return {
          dms: {
            ...state.dms,
            [peerId]: {
              peerId,
              peerNick,
              peerFingerprint,
              messages: [],
              unread: 0,
              expiredCount: 0,
              available: false,
              typing: {},
              keyChanged: false,
              verified: false,
              compat: 'compatible',
            },
          },
        }
      }
      // Issue #22 (TOFU): a flagged channel keeps its pinned fingerprint —
      // a rotated live value never silently overwrites the verified one.
      if (existing.keyChanged) return state
      // Issue #153 — a non-empty nickname refreshes the label in the SAME
      // guarded write as the fingerprint refresh (callers pass the announced
      // nickname; '' keeps the stored one). One combined write: a call that
      // carries both a new nick and a new fingerprint must land both.
      const nickChanged = peerNick !== '' && existing.peerNick !== peerNick
      const fingerprintChanged =
        peerFingerprint !== null && existing.peerFingerprint !== peerFingerprint
      if (!nickChanged && !fingerprintChanged) return state
      return {
        dms: {
          ...state.dms,
          [peerId]: {
            ...existing,
            ...(nickChanged ? { peerNick } : {}),
            ...(fingerprintChanged ? { peerFingerprint } : {}),
          },
        },
      }
    }),

  appendDmMessage: (peerId, message) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined) return state
      const messages = appendMessageCapped(channel.messages, message)
      // RF-04 — peer messages in non-focused DMs increment the unread badge;
      // own messages never do.
      const isActiveView = state.activeView?.kind === 'dm' && state.activeView.peerId === peerId
      const countsAsUnread =
        message.authorId !== 'self' && message.kind !== 'system' && !isActiveView
      return {
        dms: {
          ...state.dms,
          [peerId]: {
            ...channel,
            messages,
            unread: countsAsUnread ? channel.unread + 1 : channel.unread,
          },
        },
      }
    }),

  // Audit G6 (issue #271) — one badge per incoming offer whose conversation
  // is not on screen. Visibility mirrors the cards hook's scoping: a record
  // renders in the swarm room's view (`visibleInRoom`) or the sender's DM
  // view (`visibleWithPeer`), so an ACTIVE view of either sees the card and
  // the offer needs no badge (the card IS the notice, §12.4). Otherwise the
  // badge follows the transfer's directed-1:1 shape: the sender's DM channel
  // when one exists (opening it shows the card), the swarm room otherwise.
  // Manual channels host no file actions (no file host there), so manualDms
  // is out of scope. Cleared on open by setActiveView like any unread.
  incrementFileOfferUnread: (roomId, peerId) =>
    set((state) => {
      const view = state.activeView
      if (view?.kind === 'room' && view.id === roomId) return state
      if (view?.kind === 'dm' && view.peerId === peerId) return state
      const channel = state.dms[peerId]
      if (channel !== undefined) {
        return {
          dms: { ...state.dms, [peerId]: { ...channel, unread: channel.unread + 1 } },
        }
      }
      const room = state.rooms[roomId]
      if (room === undefined) return state
      return {
        rooms: { ...state.rooms, [roomId]: { ...room, unread: room.unread + 1 } },
      }
    }),

  markDmMessagesDelivered: (peerId, ids) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined) return state
      const idSet = new Set(ids)
      let changed = false
      const messages = channel.messages.map((message) => {
        if (message.authorId !== 'self' || !idSet.has(message.id)) return message
        if (message.status === 'delivered') return message
        changed = true
        return { ...message, status: 'delivered' as const }
      })
      return changed ? { dms: { ...state.dms, [peerId]: { ...channel, messages } } } : state
    }),

  // Issue #301 (task 3, decision (a)) — the DM mirror of markQueuedSent:
  // the resend engine dispatched the parked DM on the peer's availability
  // flip; the row stops rendering the queued marker (the ordinary pending ✓
  // returns until the receipt lands).
  markDmQueuedSent: (peerId, ids) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined) return state
      const idSet = new Set(ids)
      let changed = false
      const messages = channel.messages.map((message) => {
        if (message.authorId !== 'self' || !idSet.has(message.id)) return message
        if (message.queued !== true) return message
        changed = true
        return { ...message, queued: false }
      })
      return changed ? { dms: { ...state.dms, [peerId]: { ...channel, messages } } } : state
    }),

  // Issue #98 — guarded reaction writes over the room and DM slices: the
  // caps/toggle/unknown-id policy lives in the pure helper, the actions only
  // pick the slice. No unread change (cosmetic class, spec §9.5).
  applyMessageReactions: (roomId, ids, emo, reactorId, on) =>
    set((state) => {
      const room = state.rooms[roomId]
      if (room === undefined) return state
      const messages = applyReactionsToMessages(room.messages, ids, emo, reactorId, on)
      return messages === null
        ? state
        : { rooms: { ...state.rooms, [roomId]: { ...room, messages } } }
    }),

  applyDmMessageReactions: (peerId, ids, emo, reactorId, on) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined) return state
      const messages = applyReactionsToMessages(channel.messages, ids, emo, reactorId, on)
      return messages === null
        ? state
        : { dms: { ...state.dms, [peerId]: { ...channel, messages } } }
    }),

  setDmAvailable: (peerId, available) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined || channel.available === available) return state
      // true→false keeps the history in memory (RF-04) — only the flag flips.
      return { dms: { ...state.dms, [peerId]: { ...channel, available } } }
    }),

  setDmTyping: (peerId, ts) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined) return state
      if (ts === null && !(peerId in channel.typing)) return state
      const typing = { ...channel.typing }
      if (ts === null) delete typing[peerId]
      else typing[peerId] = ts
      return { dms: { ...state.dms, [peerId]: { ...channel, typing } } }
    }),

  setDmKeyChanged: (peerId, keyChanged) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined || channel.keyChanged === keyChanged) return state
      return { dms: { ...state.dms, [peerId]: { ...channel, keyChanged } } }
    }),

  // Audit G2 (issue #267) — same guarded-write discipline as the flag above:
  // the header renders the verification mark from this mirror, the
  // persistent authority stays the `gritos:tofu` record.
  setDmVerified: (peerId, verified) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined || channel.verified === verified) return state
      return { dms: { ...state.dms, [peerId]: { ...channel, verified } } }
    }),

  // Issue #93 (spec §12.1), generalized by issue #298 — same guarded write
  // discipline as `setDmAvailable`: the store is only touched when the value
  // changes.
  setDmCompat: (peerId, compat) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined || channel.compat === compat) return state
      return { dms: { ...state.dms, [peerId]: { ...channel, compat } } }
    }),

  // Issue #405 (task 3) — the dmGate announce mirror, the same guarded write:
  // the stored boolean always states the LATEST announce (false = the latest
  // announce carried no bit or the peer disconnected), never a stale claim.
  setDmGate: (peerId, dmGate) =>
    set((state) => {
      const channel = state.dms[peerId]
      if (channel === undefined || (channel.dmGate ?? false) === dmGate) return state
      return { dms: { ...state.dms, [peerId]: { ...channel, dmGate } } }
    }),

  // ---------------------------------------------------------------------------
  // Issue #97 (spec §12.2) — manual channel slice: line-for-line mirrors of
  // the `dms` actions above over `manualDms`, plus the `manual: true` marker.
  // ---------------------------------------------------------------------------

  ensureManualDmChannel: (key, peerNick, peerFingerprint) =>
    set((state) => {
      const existing = state.manualDms[key]
      if (existing === undefined) {
        return {
          manualDms: {
            ...state.manualDms,
            [key]: {
              peerId: key,
              peerNick,
              peerFingerprint,
              messages: [],
              unread: 0,
              expiredCount: 0,
              available: false,
              typing: {},
              keyChanged: false,
              verified: false,
              compat: 'compatible',
              manual: true,
            },
          },
        }
      }
      // Same TOFU discipline as `ensureDmChannel`: a flagged channel keeps
      // its pinned fingerprint — a rotated live value never overwrites it.
      // Issue #153 — same combined nickname/fingerprint guarded refresh.
      if (existing.keyChanged) return state
      const nickChanged = peerNick !== '' && existing.peerNick !== peerNick
      const fingerprintChanged =
        peerFingerprint !== null && existing.peerFingerprint !== peerFingerprint
      if (!nickChanged && !fingerprintChanged) return state
      return {
        manualDms: {
          ...state.manualDms,
          [key]: {
            ...existing,
            ...(nickChanged ? { peerNick } : {}),
            ...(fingerprintChanged ? { peerFingerprint } : {}),
          },
        },
      }
    }),

  appendManualDmMessage: (key, message) =>
    set((state) => {
      const channel = state.manualDms[key]
      if (channel === undefined) return state
      const messages = appendMessageCapped(channel.messages, message)
      const isActiveView = state.activeView?.kind === 'dm' && state.activeView.peerId === key
      const countsAsUnread =
        message.authorId !== 'self' && message.kind !== 'system' && !isActiveView
      return {
        manualDms: {
          ...state.manualDms,
          [key]: {
            ...channel,
            messages,
            unread: countsAsUnread ? channel.unread + 1 : channel.unread,
          },
        },
      }
    }),

  markManualDmMessagesDelivered: (key, ids) =>
    set((state) => {
      const channel = state.manualDms[key]
      if (channel === undefined) return state
      const idSet = new Set(ids)
      let changed = false
      const messages = channel.messages.map((message) => {
        if (message.authorId !== 'self' || !idSet.has(message.id)) return message
        if (message.status === 'delivered') return message
        changed = true
        return { ...message, status: 'delivered' as const }
      })
      return changed
        ? { manualDms: { ...state.manualDms, [key]: { ...channel, messages } } }
        : state
    }),

  setManualDmAvailable: (key, available) =>
    set((state) => {
      const channel = state.manualDms[key]
      if (channel === undefined || channel.available === available) return state
      // true→false keeps the history in memory (RF-04 analog) — flag only.
      return { manualDms: { ...state.manualDms, [key]: { ...channel, available } } }
    }),

  setManualDmTyping: (key, ts) =>
    set((state) => {
      const channel = state.manualDms[key]
      if (channel === undefined) return state
      if (ts === null && !(key in channel.typing)) return state
      const typing = { ...channel.typing }
      if (ts === null) delete typing[key]
      else typing[key] = ts
      return { manualDms: { ...state.manualDms, [key]: { ...channel, typing } } }
    }),

  setManualDmKeyChanged: (key, keyChanged) =>
    set((state) => {
      const channel = state.manualDms[key]
      if (channel === undefined || channel.keyChanged === keyChanged) return state
      return { manualDms: { ...state.manualDms, [key]: { ...channel, keyChanged } } }
    }),

  // Audit G2 — manual mirror of `setDmVerified` (same guarded write).
  setManualDmVerified: (key, verified) =>
    set((state) => {
      const channel = state.manualDms[key]
      if (channel === undefined || channel.verified === verified) return state
      return { manualDms: { ...state.manualDms, [key]: { ...channel, verified } } }
    }),

  // ---------------------------------------------------------------------------
  // Issue #105 (spec §12.5) — signal-backed channels live in the SAME `dms`
  // slice as room DMs (keyed by the canonical identity fingerprint, a
  // namespace disjoint from Trystero peerIds); only the CREATOR differs: it
  // stamps the additive `global: true` marker, the marker-icon sibling of
  // the manual one (§10.10). Every other mutation rides the `dms` actions.
  // ---------------------------------------------------------------------------

  ensureGlobalDmChannel: (key, peerNick, peerFingerprint) =>
    set((state) => {
      const existing = state.dms[key]
      if (existing === undefined) {
        return {
          dms: {
            ...state.dms,
            [key]: {
              peerId: key,
              peerNick,
              peerFingerprint,
              messages: [],
              unread: 0,
              expiredCount: 0,
              available: false,
              typing: {},
              keyChanged: false,
              verified: false,
              compat: 'compatible',
              global: true,
            },
          },
        }
      }
      // Same TOFU discipline as `ensureDmChannel`: a flagged channel keeps
      // its pinned fingerprint — a rotated live value never overwrites it.
      // Issue #153 — same combined nickname/fingerprint guarded refresh.
      if (existing.keyChanged) return state
      const nickChanged = peerNick !== '' && existing.peerNick !== peerNick
      const fingerprintChanged =
        peerFingerprint !== null && existing.peerFingerprint !== peerFingerprint
      if (!nickChanged && !fingerprintChanged) return state
      return {
        dms: {
          ...state.dms,
          [key]: {
            ...existing,
            ...(nickChanged ? { peerNick } : {}),
            ...(fingerprintChanged ? { peerFingerprint } : {}),
          },
        },
      }
    }),
}))
