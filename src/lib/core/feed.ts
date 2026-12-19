/**
 * Issue #434 — the pure chat-feed state rules of the engine's domain model,
 * moved out of the SPA's `useAppStore` so BOTH hosts of the P2P core share
 * one implementation: the SPA store (which re-exports everything unchanged)
 * and the SDK headless client (`src/lib/client`, whose own state container
 * applies the same `CoreEvent` stream with byte-identical semantics).
 *
 * This is a PURE code move — the shapes, caps and formulas are the store's
 * documented ones (RF-03 FIFO cap, spec §7.3 arrival order, issue #96
 * receiver-clock expiry, issue #298 receipt window, issue #98 reaction
 * caps), testable in isolation exactly as before (the store's own tests
 * keep importing the names through the re-export). The module keeps the
 * core's purity discipline: no runtime imports beyond the protocol module's
 * emoji whitelist, no DOM, no React, no Zustand, no i18n.
 */

import { REACT_EMOJIS, type ReactEmoji } from '../p2p/protocol'
import type { Message } from './types'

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
 * before the row stops looking in-flight: past this window the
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
 * Pure FIFO-cap append used by the store action and the SDK client's state
 * (testable in isolation). Implements the §7.3 order rule: plain append for
 * own/system messages, ts-ordered insertion inside ARRIVAL_ORDER_WINDOW_MS
 * for received ones.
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
 * reference returns when nothing became eligible (the guarded write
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
 * callers keep their guarded write and the state reference stays untouched.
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
