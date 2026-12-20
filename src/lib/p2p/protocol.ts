import { newMessageId } from '../crypto/hashes'
import { NICKNAME_MAX_LENGTH, REMOTE_NICK_INVISIBLE_PATTERN, sanitizeRemoteNick } from '../nickname'

/**
 * Application protocol — spec.md §7.
 *
 * The Envelope (§7.2), the Trystero action payloads (§7.1), the protocol
 * constants and the pure validation/dedup helpers that gate everything the
 * room manager feeds into the store. Payload types are `type` aliases (not
 * interfaces) so they satisfy Trystero's `DataPayload` constraint
 * (JSON-value index signature).
 */

export const PROTOCOL_VERSION = 1

/**
 * Issue #152 (spec §9.2) — envelope version of DMs whose ENTIRE header is
 * authenticated: the sealing binds the envelope header (`v`, `id`, `ts`,
 * `from`, `nick`, `to`, `ttl`) into the AES-GCM additional data
 * (`dmHeaderAad`), so an on-path party cannot alter any header field
 * undetectably — the v3 seal covered only the text. The derivation itself is
 * still v3's identity-bound agreement (info 'gritos/dm/v3'); only the GCM
 * input grew. v1 envelopes cover chat, every control-plane action and the
 * legacy static-identity `dm` (headerless sealing, unchanged); v2
 * (issue #93) and the v3-with-headerless-seal DM formats (issue #138) are no
 * longer sent nor accepted; v4 envelopes only ever carry `kind: 'dm'`.
 * #137 (hybrid PQ) planned to take the next free version: it renumbers to 5
 * when it lands.
 */
export const DM_PROTOCOL_VERSION = 4

/** Max plaintext body length in characters (RF-03). */
export const MAX_PLAINTEXT_LENGTH = 4000
/** Binary payloads above this size are discarded (§7.3). */
export const MAX_PAYLOAD_BYTES = 64 * 1024
/**
 * Issue #21 — cap on the `body` of an encrypted envelope (`enc: true`),
 * enforced in `parseEnvelope` BEFORE any base64 decode or GCM work. Only
 * plaintext bodies used to be capped, so an enc body of transport-maximum
 * size ("ciphertext bomb") paid a full `atob` + AES-GCM tag verification
 * per message that the failing tag then discarded — CPU/memory
 * amplification under a flood. The math for an honest message: a
 * 4000-char plaintext of 1-byte UTF-8 chars seals to 4000 B ciphertext +
 * 16 B GCM tag, plus the 12 B IV → 4028 B → 5372 base64 chars; the cap
 * keeps 16 384 (2^14) chars ≈ 3× that worst case, so it only bites on
 * attacker input. (Degenerate multi-byte plaintexts — 4000 emoji encode to
 * 16 KB and seal to ~21 372 base64 chars — exceed it and are dropped too:
 * a deliberate trade-off, ordinary text never comes near.) At the cap a
 * body still decodes to ≤ 12 KB of ciphertext, bounding each decode+verify
 * to a fraction of the transport maximum.
 */
export const MAX_ENCRYPTED_BODY_CHARS = 16_384
/** Receipts are batched, max 50 ids per action (§7.1). */
export const MAX_RECEIPT_BATCH = 50
/** Issue #98 — reactions are batched like receipts, max 50 ids per action. */
export const MAX_REACT_BATCH = 50

/**
 * Issue #102 — history gossip (§7.1): `hist-req` asks for at most this many
 * recent messages (the same 50-message bound as the sharer's in-memory feed
 * slice) and `sendHistory` shares at most this many input envelopes per
 * call. Anything beyond is truncated/dropped sender-side.
 */
export const MAX_HISTORY_REQUEST = 50

/**
 * Issue #102 — max envelopes per `hist` batch (count bound). The count cap
 * ALONE cannot guarantee the transport fit: 20 envelopes of the honest
 * maximum (a 4000-char plaintext body plus ~250 B of envelope overhead)
 * encode to ~84 KB, over MAX_PAYLOAD_BYTES — and an `enc` body may legally
 * reach MAX_ENCRYPTED_BODY_CHARS (16 384 base64 chars), ~330 KB for 20.
 * Senders therefore also chunk by MEASURED encoded size (chunkHistBatches);
 * this cap bounds per-batch validation work and, with the receive-path
 * rate cap of 6 batches/min/peer (roomManager), total gossip ingestion at
 * 120 messages/min/peer.
 */
export const MAX_HISTORY_BATCH = 20

/**
 * Issue #102 — sender-side encoded-size margin for one `hist` batch: the
 * UTF-8 byte length of JSON.stringify({batch}) must stay at or below this
 * BEFORE the wire. 48 KiB leaves 16 KiB (~25%) of headroom under
 * MAX_PAYLOAD_BYTES (64 KiB) for Trystero's action-wire framing (a 32-byte
 * padded action name plus per-chunk headers on every ~16 KiB chunk) and
 * any serialization drift, so an at-margin batch can never trip the
 * receiver's `isOversized` discard after chunk reassembly.
 */
export const MAX_HISTORY_BATCH_BYTES = 48 * 1024

// ---------------------------------------------------------------------------
// Issue #436 — the ephemeral app-data channel (namespaced custom payloads
// riding the room's WebRTC data channels with zero chat side effects)
// ---------------------------------------------------------------------------

/**
 * Issue #436 — inclusive cap of an app-data `topic`, in characters. A topic
 * is a namespaced identifier (`game.ready`, `cursor`, `poll:1`): bounded and
 * restricted to a safe character set (see APP_DATA_TOPIC_PATTERN) so it can
 * never become a free-form string channel and always reads the same on both
 * ends. The charset is pure ASCII, so the UTF-8 byte length always equals
 * the character length and the frame's binary topic-length field cannot
 * diverge from this cap.
 */
export const APP_DATA_TOPIC_MAX_LENGTH = 64

/**
 * Issue #436 — the ONLY characters an app-data topic may carry: ASCII
 * alphanumerics plus `.` `_` `:` `-` `~`, first character an alphanumeric.
 * No `/` (path-like tricks), no `@` (Trystero's internal-action prefix
 * class), no whitespace or control characters, no non-ASCII — a topic is an
 * identifier, never content. Validated whole: one forbidden character
 * invalidates the topic (there is no sanitized form — a silently rewritten
 * topic would route payloads somewhere the sender did not address).
 */
export const APP_DATA_TOPIC_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:~-]*$/

/**
 * Issue #436 — the frame format version of the `app-data` wire action. The
 * frame is a short binary header followed by the payload bytes (see
 * `buildAppDataFrame`); a receiver drops any frame whose version differs,
 * whole and silently (§7.3), so a future layout change cannot be misparsed.
 */
export const APP_DATA_FRAME_VERSION = 1

/**
 * Issue #436 — the cap on an app-data USER payload (the bytes the sender
 * hands over, before framing and before sealing), in UTF-8 bytes. The
 * headroom discipline of MAX_HISTORY_BATCH_BYTES, applied to the same
 * transport maximum: the wire frame adds at most ~4 B of header + 64 B of
 * topic (≤ 68 B, both protocol-capped) and the room-key seal adds exactly
 * CHUNK_SEAL_OVERHEAD_BYTES (28 B), so an at-cap frame stays ≤ ~48.1 KiB —
 * 25% under MAX_PAYLOAD_BYTES (64 KiB) — and can never trip a receiver's
 * `isOversized` transport discard. Oversized payloads are rejected before
 * any wire work: dropped safely, surfaced as a structured send rejection
 * (never truncated — a silently clipped payload would lie about what
 * peers received).
 */
export const MAX_APP_DATA_PAYLOAD_BYTES = 48 * 1024

/**
 * Issue #96 — inclusive bounds of the optional per-message `ttl`, in whole
 * seconds. Below 30 s the message would effectively self-destruct on mesh
 * latency alone (peers regularly take seconds to relay); above 1 h it stops
 * being a session-lived chat and starts being storage. The value rides the
 * envelope WITHOUT a version bump: old builds drop the unknown field
 * silently and keep the message for the session (the documented §7.3
 * degradation), so the sender must never assume the peer honors it.
 */
export const MIN_MESSAGE_TTL_S = 30
export const MAX_MESSAGE_TTL_S = 3600

/**
 * Issue #388 — inclusive cap of the optional reply field `replyTo`, in
 * characters. The value is a wire message id: `Envelope.id` is a
 * `crypto.randomUUID()` (36 chars), so 100 is generous — enough headroom
 * for any future id scheme of the same class, tight enough that the field
 * can never become a free 4 KB string channel. Like `ttl`, the reply fields
 * ride the envelope WITHOUT a version bump: old builds drop the unknown
 * fields silently and render the body as a plain message (the documented
 * §7.3 degradation).
 */
export const REPLY_TO_MAX_LENGTH = 100

/**
 * Issue #388 — inclusive cap of the optional reply field `replyExcerpt`,
 * in characters AFTER the trim the chat text itself gets. The excerpt is a
 * one-line quote header, taken from the SENDER's copy at send time and
 * shipped IN the payload so the receiver renders the quote even when the
 * original row is already gone (TTL sweeper or FIFO trim) — the issue's
 * O(1)-rendering design decision, at a bounded ~120 chars per reply.
 */
export const REPLY_EXCERPT_MAX_LENGTH = 120

// `replyAuthor` (issue #388) needs no constant of its own: its cap IS the
// nick-length class, NICKNAME_MAX_LENGTH (24) — the same bound the envelope
// `nick` itself is held to, since the field feeds the quote header's author
// line and must never be able to carry a longer string than a real nick.

/**
 * Issue #19 — maximum age of an incoming envelope relative to the local
 * clock. Dedup state is memory-only and resets on every reload, rejoin or
 * (for DMs) connection churn, so a captured envelope replayed later passes
 * dedup again and resurfaces as a freshly received message — and the UI
 * renders only HH:MM, hiding the age. That lets an attacker re-inject old
 * conversation fragments ("send me X" → "ok, here is the code") to
 * fabricate context: a social-engineering replay. Five minutes bounds any
 * replay to a short live window while tolerating normal mesh latency.
 */
export const MAX_ENVELOPE_AGE_MS = 300_000

/**
 * Issue #19 — how far into the future an envelope's `ts` may sit relative
 * to the local clock before it is discarded. Peer clocks are not
 * synchronized: a small tolerance keeps honest messages from being dropped,
 * while far-future stamps (which would stay "fresh" for hours, defeating
 * the age bound above) are rejected.
 */
export const MAX_CLOCK_SKEW_MS = 90_000

/**
 * Issue #20 — maximum entries of a dedup window (per-connection chat ids and
 * the session-wide DM set). `markSeen`/`shouldProcess` only ever grow their
 * set, and every parseable envelope consumes an id, so an unbounded set lets
 * a malicious peer flood protocol-compliant envelopes with random ids and
 * exhaust the tab's memory over a long-lived session. At the cap the OLDEST
 * entry is evicted (FIFO), so dedup stays effective for any practical
 * duplicate window while memory stays bounded.
 */
export const SEEN_IDS_CAP = 10_000

export type EnvelopeKind = 'chat' | 'dm'

/**
 * Message envelope — spec §7.2. Unknown extra fields must be ignored;
 * only `v` is discriminating (§7.3).
 */
export type Envelope = {
  /**
   * Protocol version: 1 (chat and the control plane) or 4 — the only version
   * a `dm` may carry since issue #152 (spec §9.2; previously 3, issue #138);
   * anything else is silently ignored.
   */
  v: number
  /** crypto.randomUUID() — dedup key (§7.3). */
  id: string
  /** Author's Date.now(). */
  ts: number
  /** Author's Trystero peerId. */
  from: string
  /** Author nickname at send time; inbound ones arrive sanitized (issue #28). */
  nick: string
  kind: EnvelopeKind
  /** Recipient peerId — only when kind is 'dm'. */
  to?: string
  /** true when body carries base64 ciphertext. */
  enc: boolean
  /** base64 of the 12-byte IV when enc. */
  iv: string | null
  /** Plaintext | base64(ciphertext); ≤ 4000 chars in plaintext. */
  body: string
  /**
   * Issue #96 — optional self-destruct timer in whole seconds
   * (MIN_MESSAGE_TTL_S..MAX_MESSAGE_TTL_S). Absent ⇒ session-lived (the
   * FIFO cap remains the only eviction). Ships at the current per-kind
   * version — no `v` bump; unknown to old builds, which ignore it.
   */
  ttl?: number
  /**
   * Issue #388 — optional reply correlation, present only on a reply: the
   * wire id (the envelope `id`) of the message being answered. Same
   * additive contract as `ttl` — no `v` bump, old builds ignore the field —
   * but with FIELD-LEVEL tolerance on receive (see parseEnvelope): a
   * malformed value drops the FIELD, never the message, which proceeds as
   * a plain chat.
   */
  replyTo?: string
  /**
   * Issue #388 — plain-text excerpt of the original text, taken from the
   * SENDER's copy at send time and shipped IN the payload: the receiver
   * renders the quote header even when the original row is gone (TTL
   * sweeper, FIFO trim, or the sender never held it) — the issue's
   * O(1)-rendering design decision. Trimmed like chat text and capped at
   * REPLY_EXCERPT_MAX_LENGTH; rendered verbatim, never re-parsed as
   * markdown.
   */
  replyExcerpt?: string
  /**
   * Issue #388 — the original author's nickname, the quote header's author
   * line when the original row is gone. Sanitized with the remote-nick
   * steps (control/invisible characters stripped, trimmed) and capped at
   * NICKNAME_MAX_LENGTH — it can never carry a longer string than a real
   * nick.
   */
  replyAuthor?: string
}

/**
 * Issue #298 (spec §7.1/§12.1) — the coarse capability announcement carried
 * in the optional `presence` field `caps`: this protocol's generation and
 * the DM envelope version this build sends, straight from the two constants
 * above. Coarse by contract (§12.1): exactly these two integers — never the
 * app semver, a build hash or any platform/UA string.
 *
 * Issue #405 (task 3) — the additive, tri-state `dmGate` bit: `true` only
 * while the sender's contacts-only DM acceptance gate (the task-2 receiver
 * gate) is ARMED (`dmPolicy === 'contacts'`), announcing "my cold room DMs
 * are dropped unless you are my contact". Tri-state by contract: ABSENT (the
 * key never rides the JSON) is the no-gate statement — both a pre-#405 build
 * (no gate feature) and a gate-less 'everyone' build, whose announce stays
 * byte-identical to #298's (the wire-cheapest honest form: this build never
 * SENDS `dmGate: false`, it just omits the key; an explicit `false` is
 * nonetheless VALID on receive — an honest future sender may state it).
 * Strictly ADDITIVE both directions of the mixed-build matrix: old builds
 * ignore the unknown key exactly like every other additive field (§7.3), and
 * new builds read absence as no gate (never a guess). The bit is a UX-hint
 * ONLY — like the whole announce (§12.1) it never gates an envelope: the
 * receiver-side gate enforces itself, and the composer's cold-target block
 * (task 3) is honesty, not enforcement.
 */
export type PeerCaps = { pv: number; dmPv: number; dmGate?: boolean }

/**
 * Issue #386 (task 3, GAP A) — the room-derivation branches a `presence` `rm`
 * marker may state: the three swarm-address derivations of §9.3/§9.4 (public
 * hash, password-keyed hash, sealed fast hash). The tuple is the single
 * validation source — `parsePresenceMode` accepts exactly these strings and
 * nothing else — so a lying or buggy peer cannot turn the marker into a free
 * string channel (the MIN/MAX_CAP_VALUE discipline of `caps`, applied to an
 * enum).
 */
export const ROOM_MODE_MARKERS = ['public', 'password', 'sealed'] as const

/** Issue #386 — one room-derivation branch, a value of ROOM_MODE_MARKERS. */
export type RoomModeMarker = (typeof ROOM_MODE_MARKERS)[number]

/**
 * Issue #298 (spec §7.3) — inclusive bounds of every `PeerCaps` integer on
 * the wire. 1..99: two digits leave room for many protocol generations
 * while the hard range keeps a lying or buggy peer from turning the
 * announcement into an unbounded integer channel.
 */
export const MIN_CAP_VALUE = 1
export const MAX_CAP_VALUE = 99

/**
 * Issue #298 (spec §7.1/§12.1) — the sender side of the capability
 * announcement: the exact PROTOCOL_VERSION/DM_PROTOCOL_VERSION pair this
 * build runs, for the `presence` payload's optional `caps` field. A fresh
 * object per call, so no shared reference can be mutated through it.
 * Announce, don't negotiate (§12.1): the pair is a UX hint ONLY, never a
 * crypto input — receivers keep gating every envelope by its own `v`
 * (§7.3).
 *
 * Issue #405 (task 3) — `dmGate` arms the additive bit: ONLY the callers
 * announcing on a swarm where the contacts-only gate actually bites (the
 * room swarms — the task-2 receive gate is room-backed by construction) pass
 * the live `dmPolicy === 'contacts'` verdict. The default (and the
 * signal-swarm whoami, whose DMs the gate never touches) omits the key
 * entirely — the wire-cheapest honest form: absence IS the no-gate
 * statement, so a gate-less announce stays byte-identical to #298's.
 */
export function buildPresenceCaps(dmGate = false): PeerCaps {
  return dmGate
    ? { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION, dmGate: true }
    : { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION }
}

/**
 * §7.1 — announce nickname + fingerprint. Issue #298 — the optional
 * capability announcement `caps` (PeerCaps) rides along. Strictly ADDITIVE
 * in both directions: an older build neither sends nor reads the field (its
 * announces stay byte-identical; the unknown field is ignored on receive),
 * and on receive it is a UX hint ONLY — validated strictly by
 * parsePresenceCaps with the drop-whole discipline (§7.3).
 *
 * Issue #386 (task 3, GAP A) — the optional room-mode marker `rm`
 * (RoomModeMarker) rides along too. Strictly ADDITIVE in the same sense: a
 * pre-marker build never sends it (its announces stay byte-identical) and
 * its absence on receive keeps today's behavior verbatim (the mixed-build
 * rule). The marker states the derivation BRANCH the sender used for THIS
 * swarm's id (§9.3/§9.4): the `presence` action is per-room-swarm, so the
 * marker is inherently per-swarm — the global signal swarm's `whoami` stays
 * untouched (no room context there).
 */
export type PresencePayload = {
  nick: string
  fp: string
  caps?: PeerCaps
  /** Issue #386 — the sender's derivation branch for THIS swarm (§9.3/§9.4). */
  rm?: RoomModeMarker
}

/**
 * §7.1 — typing indicator. M3 additive optional field `dm` (§7.3: unknown
 * fields are ignored): when true the signal refers to the direct-message
 * channel with the receiving peer and is sent directed; absent/false keeps
 * the room-wide meaning.
 */
export type TypingPayload = { on: boolean; dm?: boolean }

/** §7.1 — batched read receipts, max MAX_RECEIPT_BATCH ids. */
export type ReceiptPayload = { ids: string[] }

/**
 * Issue #389 — max length of a `topic` payload string AFTER sanitization
 * (trim), in characters. A topic is one header line; truncating on receive
 * would show the peers a different topic than the author set, so an
 * oversized value invalidates the WHOLE payload (the drop-whole discipline,
 * §7.3) instead of clipping — the same reason parseEnvelope rejects, never
 * slices, an over-cap chat body.
 */
export const TOPIC_MAX_LENGTH = 200

/**
 * Issue #389 — the session-only room topic (§7.1): a string SETS the topic,
 * `null` CLEARS it. Last write wins: there is no global ordering and no
 * topic authority — any peer's validated update overwrites the standing
 * one. Memory-only by contract: never persisted, never in history gossip
 * (the gossip path replays chat envelopes only), and it dies with the room
 * record on leave/rejoin — late joiners do NOT receive a standing topic
 * (presence-riding sync is out of scope for the issue; documented).
 *
 * Mixed-build safety WITHOUT a version bump: `topic` is a NEW NAMED action
 * in createConnection, and actions route by name (the spike comment at the
 * registration site, roomManager) — a pre-#389 build never registers the
 * name, so it parks the reassembled payload without firing a handler
 * (silent §12.1 degradation), and its own traffic keeps routing untouched.
 * Unknown extra fields must be ignored; only the action name and the
 * payload shape are discriminating (the Envelope additive contract).
 */
export type TopicPayload = { topic: string | null }

/** §7.1 — latency probes; RTT = now − t on pong. */
export type PingPayload = { t: number }
export type PongPayload = { t: number }

/**
 * Issue #98 — the reaction whitelist: the canonical, single source both the
 * UI quick-reaction bar and the wire validator must use. Anything outside it
 * is dropped whole (§7.3 silence) — a fixed set bounds the flood surface and
 * keeps reactions renderable everywhere (spec §9.5 cosmetic class, like
 * receipts and typing: no notifications, no unread, no persistence).
 */
export const REACT_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🎉', '👎'] as const

/** Issue #98 — one whitelisted reaction emoji (a key of Message.reactions). */
export type ReactEmoji = (typeof REACT_EMOJIS)[number]

/**
 * Issue #98 — an emoji reaction batch (§7.1): `ids` are the message ids the
 * reaction applies to (1..MAX_REACT_BATCH, dedup'd by `parseReact`), `emo`
 * is one of REACT_EMOJIS and `on` toggles (true = react, false = unreact).
 *
 * The optional `to` makes the payload DIRECTED (issue #98 decision): DM
 * reactions reuse this action on the room swarm, but a broadcast would leak
 * DM reaction metadata to the whole room — so the sender targets the peer
 * (like `dm`/`receipt`) and carries `to`; receivers drop foreign-directed
 * payloads, never relaying them (§7.3). Absent `to` = room-wide broadcast
 * (every peer maintains counts). Mixed builds: old peers ignore the whole
 * action (see the spike note at the `react` registration in roomManager).
 */
export type ReactPayload = {
  ids: string[]
  emo: string
  on: boolean
  /** Recipient peerId — only for directed (DM) reactions; absent = broadcast. */
  to?: string
}

/**
 * Issue #436 — the reserved action-name list the app-data channel pins its
 * topics against: every wire action this build registers in
 * `createConnection` (chat, DMs, presence/keys, typing, topic, receipts,
 * reactions, history gossip, file transfer, board, calls, latency probes)
 * plus the app-data channel's OWN wire action (`app-data`), so a topic can
 * never name the channel that carries it. The list exists so a topic can
 * never be mistaken for a protocol action name: the app-data envelope rides
 * ONE fixed action and topics live INSIDE its frame, so a transport-level
 * collision is impossible by construction — this guard is the second,
 * name-level lock (an integrator keying local handlers by topic can never
 * shadow a protocol verb, and a future refactor that ever keyed anything by
 * `topic === action` cannot be fooled). Tests pin this list against the
 * action registry the fake Trystero room actually records, so the list
 * cannot drift from `createConnection`.
 *
 * Trystero's own internal actions are `@`-prefixed (room.mjs) — outside the
 * app-data topic charset by construction, never listed here.
 */
export const RESERVED_PROTOCOL_ACTIONS = [
  'presence',
  'keys',
  'ephkeys',
  'chat',
  'dm',
  'typing',
  'topic',
  'receipt',
  'react',
  'hist-req',
  'hist',
  'file-meta',
  'file-chunk',
  'file-ack',
  'file-end',
  'file-abort',
  'draw',
  'draw-req',
  'draw-log',
  'draw-undo',
  'draw-clear',
  'call-invite',
  'call-accept',
  'call-decline',
  'call-cancel',
  'call-hangup',
  'call-q',
  'ping',
  'pong',
  'app-data',
] as const

/**
 * Issue #436 — true when `topic` names a reserved protocol action (or the
 * app-data wire action itself): such a topic is rejected at BOTH the send
 * boundary and the receive parser, whole and silently (§7.3).
 */
export function isReservedAppDataTopic(topic: string): boolean {
  return (RESERVED_PROTOCOL_ACTIONS as readonly string[]).includes(topic)
}

/**
 * Issue #102 — a history-gossip request (§7.1): the asking peer wants the
 * last `n` chat messages of the room, `n` bounded by parseHistReq to
 * 1..MAX_HISTORY_REQUEST.
 */
export type HistReqPayload = { n: number }

/**
 * Issue #102 — one batch of replayed chat envelopes (§7.1). Senders chunk
 * with chunkHistBatches so the payload never approaches MAX_PAYLOAD_BYTES;
 * receivers validate the whole batch with parseHistBatch. Room scope only:
 * DMs are never gossiped.
 */
export type HistPayload = { batch: Envelope[] }

// ---------------------------------------------------------------------------
// Validation / dedup helpers (§7.3)
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Minimal dedup-set surface shared by a plain `Set<string>` and the bounded
 * `BoundedSeenIds` (issue #20) — everything `markSeen`/`shouldProcess` need.
 */
export type SeenIdSet = {
  has(id: string): boolean
  add(id: string): unknown
}

/**
 * Issue #20 — a dedup set that never grows beyond `cap` entries. Backed by a
 * `Map` used as an ordered set (insertion order tracked); adding past the cap
 * evicts the OLDEST entry (FIFO), so a flood of unique ids only shrinks the
 * dedup window instead of exhausting memory. Accepted semantics: an evicted
 * id re-seen later is treated as unseen again (a replayed copy may surface
 * once more) — the freshness window (issue #19) still bounds any such
 * resurfacing to a 5-minute replay.
 */
export class BoundedSeenIds {
  private readonly entries = new Map<string, true>()
  readonly cap: number

  constructor(cap: number = SEEN_IDS_CAP) {
    this.cap = cap
  }

  has(id: string): boolean {
    return this.entries.has(id)
  }

  /** Records `id`; true only when it had not been seen before. */
  add(id: string): boolean {
    if (this.entries.has(id)) return false
    this.entries.set(id, true)
    while (this.entries.size > this.cap) {
      const oldest = this.entries.keys().next()
      if (oldest.done === true) break
      this.entries.delete(oldest.value)
    }
    return true
  }

  get size(): number {
    return this.entries.size
  }

  clear(): void {
    this.entries.clear()
  }
}

/**
 * Structural validation of an incoming envelope (§7.2 + §7.3): protocol
 * version, required fields, shape and size limits. Returns a normalized
 * copy containing only the known fields; null when the payload must be
 * silently discarded.
 *
 * Rules: `v` ∈ {1, 4} (anything else is silently discarded) with a
 * per-action gate — `kind: 'chat'` requires v1 (control-plane actions are
 * Envelope-less payloads, so chat is the only broadcast kind), while
 * `kind: 'dm'` requires v4 = DM_PROTOCOL_VERSION (issue #152, spec §9.2).
 * The superseded DM formats die at this gate: a v1 dm (pre-#93) has no
 * honest sender anymore, a v2 dm (issue #93, superseded by #138) and a
 * v3 dm (issue #138, superseded by #152's authenticated header) seal under
 * formats this build cannot open — each is dropped exactly like any other
 * version mismatch. This is the accepted mixed-version degradation of
 * §12.1, in both directions: our v4 dms are silently dropped by older peers
 * (old builds), and we silently drop their v1/v2/v3 dms — no key migration
 * exists (DM keys are session memory), so mixed builds simply cannot open
 * each other's DMs until the builds converge.
 *
 * Further rules: `id`, `from`, `nick`, `body` are non-empty
 * strings; `ts` a finite number; `kind` ∈ {chat, dm};
 * `to` required (non-empty) iff kind is 'dm'; `enc` defaults to false, and
 * the body is capped before any decode work: plaintext bodies at
 * MAX_PLAINTEXT_LENGTH (4000 chars), base64 ciphertext bodies at
 * MAX_ENCRYPTED_BODY_CHARS (issue #21). Issue #28 — `nick` never lands raw:
 * it passes through `sanitizeRemoteNick` (control/invisible characters
 * stripped, trimmed, capped at NICKNAME_MAX_LENGTH); when nothing legible
 * remains the envelope keeps the '' convention and the UI falls back to the
 * peerId-prefix display. Issue #96 — `ttl` is optional and additive (no `v`
 * bump): absent keeps the session-lived semantics; a present value must be
 * an integer within [MIN_MESSAGE_TTL_S, MAX_MESSAGE_TTL_S] seconds — any
 * other value (0, negative, out of range, non-integer, non-number)
 * invalidates the WHOLE envelope, like every other field violation.
 * Issue #388 — the reply fields (`replyTo`/`replyExcerpt`/`replyAuthor`)
 * are the one FIELD-LEVEL exception: validated only when present, a
 * malformed or oversized value drops the FIELD alone and the message
 * proceeds as a plain chat — a reply's text is the content, the quote
 * header is decoration (see the validation block below for the caps and
 * the per-field treatment).
 */
export function parseEnvelope(raw: unknown): Envelope | null {
  if (!isPlainObject(raw)) return null
  const version = raw.v
  if (version !== PROTOCOL_VERSION && version !== DM_PROTOCOL_VERSION) return null
  if (typeof raw.id !== 'string' || raw.id.length === 0) return null
  if (typeof raw.ts !== 'number' || !Number.isFinite(raw.ts)) return null
  if (typeof raw.from !== 'string' || raw.from.length === 0) return null
  if (typeof raw.nick !== 'string') return null
  // Issue #28 — the remote nick is sanitized at the boundary; an empty
  // result keeps the existing '' display-fallback convention.
  const nick = sanitizeRemoteNick(raw.nick)
  if (raw.kind !== 'chat' && raw.kind !== 'dm') return null

  const kind: EnvelopeKind = raw.kind
  // Per-action version gate: v4 is dm-only, and `dm` is v4-only (issue
  // #152, spec §9.2) — a v1/v2/v3 dm comes from an old build whose sealing
  // this build cannot open (each superseded format sealed differently),
  // so it is dropped silently (§7.3), the mirror image of old peers
  // dropping our v4 dms.
  if (kind === 'chat' && version !== PROTOCOL_VERSION) return null
  if (kind === 'dm' && version !== DM_PROTOCOL_VERSION) return null
  const isDm = kind === 'dm'
  let to: string | undefined
  if (isDm) {
    if (typeof raw.to !== 'string' || raw.to.length === 0) return null
    to = raw.to
  }

  const enc = raw.enc ?? false
  if (typeof enc !== 'boolean') return null
  const iv = raw.iv ?? null
  if (iv !== null && typeof iv !== 'string') return null
  if (typeof raw.body !== 'string') return null
  if (enc) {
    // Issue #21 — ciphertext bombs die here, before any atob/GCM work.
    if (raw.body.length > MAX_ENCRYPTED_BODY_CHARS) return null
  } else if (raw.body.length > MAX_PLAINTEXT_LENGTH) {
    return null
  }

  // Issue #96 — the per-message TTL: absent stays absent (session-lived);
  // present, it must be an integer inside the inclusive bounds — anything
  // else drops the WHOLE envelope (§7.3), never just the field, so a
  // half-valid message cannot degrade silently into a different lifetime
  // than the author asked for.
  let ttl: number | undefined
  if (raw.ttl !== undefined) {
    if (
      typeof raw.ttl !== 'number' ||
      !Number.isInteger(raw.ttl) ||
      raw.ttl < MIN_MESSAGE_TTL_S ||
      raw.ttl > MAX_MESSAGE_TTL_S
    ) {
      return null
    }
    ttl = raw.ttl
  }

  // Issue #388 — the reply fields: FIELD-LEVEL tolerance, a deliberate
  // divergence from ttl above. There, a bad value invalidates the WHOLE
  // envelope because the value changes the message's meaning (its
  // lifetime); here the message's content is `body` — the reply is the
  // text, the quote header is decoration the receiver renders without when
  // absent. So a malformed replyTo/replyExcerpt/replyAuthor drops the
  // FIELD alone and the message proceeds as a plain chat, exactly like an
  // unknown extra field (§7.3) — an oversized excerpt must never reject a
  // valid chat. Values are dropped, never sliced: a silently truncated
  // replyTo would dangle (no live message carries the shortened id) and a
  // truncated excerpt would show peers a different quote than the author
  // sent — dropping falls back to the no-quote rendering instead of a
  // wrong one. Each field is validated only when PRESENT; absent stays
  // absent (the normalized copy never grows the key, the additive
  // mixed-build rule: old-shape parses stay byte-identical).
  let replyTo: string | undefined
  if (raw.replyTo !== undefined) {
    if (
      typeof raw.replyTo === 'string' &&
      raw.replyTo.length > 0 &&
      raw.replyTo.length <= REPLY_TO_MAX_LENGTH
    ) {
      replyTo = raw.replyTo
    }
  }
  let replyExcerpt: string | undefined
  if (raw.replyExcerpt !== undefined) {
    if (typeof raw.replyExcerpt === 'string') {
      // The chat-text treatment: trim, then the length cap. Control/
      // invisible characters are NOT stripped, exactly like chat text and
      // the topic field — message bodies are never rewritten on receive.
      const excerpt = raw.replyExcerpt.trim()
      if (excerpt !== '' && excerpt.length <= REPLY_EXCERPT_MAX_LENGTH) {
        replyExcerpt = excerpt
      }
    }
  }
  let replyAuthor: string | undefined
  if (raw.replyAuthor !== undefined) {
    if (typeof raw.replyAuthor === 'string') {
      // The remote-nick treatment (issue #28): strip control/invisible
      // characters, trim — then the nick-length cap. Unlike
      // sanitizeRemoteNick (which caps oversized input, the right behavior
      // for the message's own `nick`), an oversized replyAuthor drops the
      // field: truncation would silently misattribute the quote.
      const author = raw.replyAuthor.replace(REMOTE_NICK_INVISIBLE_PATTERN, '').trim()
      if (author !== '' && author.length <= NICKNAME_MAX_LENGTH) {
        replyAuthor = author
      }
    }
  }

  const envelope: Envelope = {
    // The normalized envelope carries the ACTUAL accepted version (1 or 4),
    // not a hardcoded 1: the DM receive path keys off it (v4 ⇒ the
    // identity-bound derivation with the authenticated header, issues
    // #138/#152, spec §9.2).
    v: version,
    id: raw.id,
    ts: raw.ts,
    from: raw.from,
    nick: nick ?? '',
    kind,
    enc,
    iv,
    body: raw.body,
  }
  if (isDm) envelope.to = to
  if (ttl !== undefined) envelope.ttl = ttl
  if (replyTo !== undefined) envelope.replyTo = replyTo
  if (replyExcerpt !== undefined) envelope.replyExcerpt = replyExcerpt
  if (replyAuthor !== undefined) envelope.replyAuthor = replyAuthor
  return envelope
}

/**
 * Builds a valid outgoing envelope with fresh id/timestamp (§7.2). The
 * version defaults to PROTOCOL_VERSION; DM senders pass
 * DM_PROTOCOL_VERSION (issue #138, spec §9.2 — identity-bound E2EE).
 * Issue #96 — senders may attach `ttl` (seconds); when absent the
 * field is left off the envelope entirely (the session-lived wire form is
 * byte-identical to pre-TTL builds). Issue #388 — senders may attach the
 * reply fields (`replyTo`/`replyExcerpt`/`replyAuthor`); the same
 * leave-off-unless-asked rule keeps the no-reply wire form byte-identical
 * to pre-reply builds. Deliberately NO kind-vs-version, ttl-vs-bounds or
 * reply-vs-cap validation here — the parser is the single gate (§7.3); a
 * mis-versioned envelope (or an out-of-bounds ttl, or a malformed reply
 * field) would simply be ignored — the ttl case dropped whole, the reply
 * fields dropped individually — by every receiving peer.
 */
export function createEnvelope(
  fields: Pick<Envelope, 'from' | 'nick' | 'kind' | 'body'> &
    Partial<Pick<Envelope, 'to' | 'enc' | 'iv' | 'v' | 'ttl' | 'replyTo' | 'replyExcerpt' | 'replyAuthor'>>,
): Envelope {
  return {
    v: fields.v ?? PROTOCOL_VERSION,
    id: newMessageId(),
    ts: Date.now(),
    from: fields.from,
    nick: fields.nick,
    kind: fields.kind,
    enc: fields.enc ?? false,
    iv: fields.iv ?? null,
    body: fields.body,
    ...(fields.to !== undefined ? { to: fields.to } : {}),
    ...(fields.ttl !== undefined ? { ttl: fields.ttl } : {}),
    ...(fields.replyTo !== undefined ? { replyTo: fields.replyTo } : {}),
    ...(fields.replyExcerpt !== undefined ? { replyExcerpt: fields.replyExcerpt } : {}),
    ...(fields.replyAuthor !== undefined ? { replyAuthor: fields.replyAuthor } : {}),
  }
}

/**
 * Records `id` and returns true when it had not been seen before.
 * Per-room dedup window (spec §7.3) — full-mesh delivery duplicates.
 * Issue #20: the window may be a plain Set or a bounded BoundedSeenIds;
 * both grow only here, and the bounded one evicts its oldest entry at cap.
 */
export function markSeen(seenIds: SeenIdSet, id: string): boolean {
  if (seenIds.has(id)) return false
  seenIds.add(id)
  return true
}

/**
 * Issue #19 — true when `ts` falls inside the acceptable window around
 * `now`: no older than MAX_ENVELOPE_AGE_MS and no further than
 * MAX_CLOCK_SKEW_MS in the future. Enforced by `shouldProcess` in both
 * receive paths (chat and DM), before any dedup or store effect.
 */
export function isWithinFreshnessWindow(ts: number, now: number = Date.now()): boolean {
  const delta = now - ts
  return delta <= MAX_ENVELOPE_AGE_MS && delta >= -MAX_CLOCK_SKEW_MS
}

/**
 * Issue #102 — the ONE freshness bound the history-replay path keeps: `ts`
 * may sit at most MAX_CLOCK_SKEW_MS in the future relative to the local
 * clock. The age bound (MAX_ENVELOPE_AGE_MS) is deliberately absent —
 * recovered messages are older than five minutes by definition, and
 * bypassing that window is the whole point of gossip — but a far-future
 * stamp must still die here, or it would stay "fresh" (and sortable at the
 * top of the recovered block) for hours.
 */
export function isWithinFutureSkew(ts: number, now: number = Date.now()): boolean {
  return now - ts >= -MAX_CLOCK_SKEW_MS
}

/**
 * Validation first (freshness, issue #19 — `parseEnvelope` did the
 * structural part), then dedup: true only for first-seen, in-window
 * envelopes. Freshness runs BEFORE `markSeen` so a stale or future-dated
 * envelope has zero side effects: no feed message, no receipt, and it does
 * not even consume its id in the dedup set.
 */
export function shouldProcess(envelope: Envelope, seenIds: SeenIdSet): boolean {
  if (!isWithinFreshnessWindow(envelope.ts)) return false
  return markSeen(seenIds, envelope.id)
}

/** True when a payload of `sizeBytes` must be discarded (§7.3: > 64 KB). */
export function isOversized(sizeBytes: number): boolean {
  return sizeBytes > MAX_PAYLOAD_BYTES
}

/**
 * True when a `dm` envelope is addressed to us; foreign `to` values are
 * discarded, never relayed (§7.3 — no relay in v1). Since issue #18 sends
 * are already directed at the recipient, this filter is defense in depth:
 * peers running older builds may still broadcast their DM envelopes.
 */
export function filterDmForSelf(envelope: Envelope, selfId: string): Envelope | null {
  return envelope.to === selfId ? envelope : null
}

/**
 * Receipt validation (§7.1): an `ids` array of 1..MAX_RECEIPT_BATCH
 * non-empty strings. Anything else is discarded.
 */
export function validateReceipt(payload: unknown): payload is ReceiptPayload {
  if (!isPlainObject(payload)) return false
  const ids = payload.ids
  if (!Array.isArray(ids)) return false
  if (ids.length === 0 || ids.length > MAX_RECEIPT_BATCH) return false
  return ids.every((id) => typeof id === 'string' && id.length > 0)
}

/**
 * Issue #98 — react payload validation (§7.1): `emo` must be on the
 * REACT_EMOJIS whitelist, `on` is required boolean, `to` (when present) a
 * non-empty string and `ids` an array of 1..MAX_REACT_BATCH non-empty
 * strings. Any violation drops the WHOLE payload silently (cosmetic class:
 * no system lines, no feedback — §7.3), never just the offending field, so
 * a half-valid batch cannot apply a fraction of what the sender claimed.
 *
 * Like `parseEnvelope` this returns a normalized copy: the ids are dedup'd
 * (first occurrence kept), so a duplicated id inside one batch can neither
 * double-count nor double-toggle on the receiving side. The raw array is
 * capped BEFORE dedup (> MAX_REACT_BATCH entries → null), mirroring the
 * receipt discipline: honest senders never pad, so only attacker input
 * loses ids to the cap.
 */
export function parseReact(raw: unknown): ReactPayload | null {
  if (!isPlainObject(raw)) return null
  if (typeof raw.emo !== 'string' || !(REACT_EMOJIS as readonly string[]).includes(raw.emo)) {
    return null
  }
  if (typeof raw.on !== 'boolean') return null
  if (raw.to !== undefined && (typeof raw.to !== 'string' || raw.to.length === 0)) return null
  const ids = raw.ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_REACT_BATCH) return null
  if (!ids.every((id) => typeof id === 'string' && id.length > 0)) return null
  const payload: ReactPayload = { ids: [...new Set(ids)], emo: raw.emo, on: raw.on }
  if (raw.to !== undefined) payload.to = raw.to
  return payload
}

/**
 * Issue #98 — dedup key for a react payload, fed through the receiving
 * connection's BoundedSeenIds (markSeen) so a replayed payload is dropped
 * before it can re-apply a toggle. The key is the payload CONTENT, not a
 * per-message id: an identical replay collapses onto one key, while the
 * inverse toggle (on:false after on:true, same ids/emo) keys differently
 * and still processes — content-keying is what keeps toggles working under
 * dedup. The `react:` prefix keeps these keys out of the envelope-id
 * namespace sharing the same bounded set (envelope ids are UUIDs).
 */
export function reactSeenKey(payload: ReactPayload): string {
  return `react:${JSON.stringify([payload.to ?? null, payload.on, payload.emo, payload.ids])}`
}

/**
 * Issue #102 — `hist-req` validation (§7.1): `n` must be an integer within
 * [1, MAX_HISTORY_REQUEST]. Any other shape or value — 0, over-cap,
 * fractional, non-number, missing — drops the payload silently (§7.3),
 * like receipts and reactions: no feedback line, no state change.
 */
export function parseHistReq(raw: unknown): HistReqPayload | null {
  if (!isPlainObject(raw)) return null
  const n = raw.n
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_HISTORY_REQUEST) {
    return null
  }
  return { n }
}

/**
 * Issue #102 — `hist` batch validation (§7.1): `batch` is an array of
 * 1..MAX_HISTORY_BATCH envelopes, each of which must pass the FULL
 * parseEnvelope shape validation — version gates, field shapes, body caps,
 * the works — AND be `kind: 'chat'` (DMs are never gossiped). Honest
 * senders never emit anything else (sendHistory sanitizes before the
 * wire), so any violation is attacker input and drops the WHOLE batch: the
 * react/receipt drop-whole discipline, so a half-valid batch cannot
 * deliver a fraction of what the sender claimed. Envelopes come back
 * parseEnvelope-normalized (unknown fields gone, nick sanitized, only
 * known fields kept). The freshness AGE window is deliberately NOT checked
 * here — replayed history is older than MAX_ENVELOPE_AGE_MS by definition;
 * the replay path (roomManager) keeps only the ±90 s future-skew bound,
 * per envelope, via isWithinFutureSkew.
 */
export function parseHistBatch(raw: unknown): Envelope[] | null {
  if (!isPlainObject(raw)) return null
  const batch = raw.batch
  if (!Array.isArray(batch) || batch.length === 0 || batch.length > MAX_HISTORY_BATCH) {
    return null
  }
  const envelopes: Envelope[] = []
  for (const item of batch) {
    const envelope = parseEnvelope(item)
    if (envelope === null || envelope.kind !== 'chat') return null
    envelopes.push(envelope)
  }
  return envelopes
}

/**
 * Issue #389 — `topic` payload validation (§7.1): the drop-whole mold of
 * parseReact/parseHistReq. The payload must be a plain object whose `topic`
 * property is either `null` (the explicit CLEAR) or a string; anything else
 * — a missing property, a number, a boolean, an array — invalidates the
 * WHOLE payload, silently (cosmetic class: no system lines, §7.3).
 *
 * The string is sanitized with the chat-text path's exact steps — TRIM,
 * then the length cap. That path has no extractable single function to
 * reuse (`parseChatText` does not exist): its steps live split across the
 * boundary — the composer trims before send (ChatInput's canSend gate) and
 * caps at sendChat/parseEnvelope (`body` ≤ MAX_PLAINTEXT_LENGTH) — so this
 * validator MIRRORS those steps for the topic field and states the two
 * honest deltas: (1) the cap (TOPIC_MAX_LENGTH, after trim) REJECTS
 * instead of slicing — a truncated topic would show peers a different
 * topic than the author set; (2) a string that trims to empty is invalid —
 * an honest sender never broadcasts an empty topic (the composer refuses
 * to send empty chat text), because clearing is expressed as `topic: null`.
 * Control/invisible characters are NOT stripped, exactly like chat text:
 * the chat receive path never rewrites message bodies, and the topic is
 * rendered through React text nodes like every feed row.
 *
 * Returns a normalized copy carrying only `topic` — unknown extra fields
 * are ignored (the additive Envelope contract) — or null to drop whole.
 */
export function parseTopic(raw: unknown): TopicPayload | null {
  if (!isPlainObject(raw)) return null
  const value = raw.topic
  if (value === null) return { topic: null }
  if (typeof value !== 'string') return null
  const topic = value.trim()
  if (topic === '' || topic.length > TOPIC_MAX_LENGTH) return null
  return { topic }
}

/**
 * Issue #298 (spec §7.1/§7.3) — strict validation of the OPTIONAL `caps`
 * field of a received `presence` payload. Takes the WHOLE raw payload (the
 * same loose shape the receive handler already guards `nick`/`fp` against)
 * and decides the `caps` field alone — the nick/fp checks stay at the
 * handler, so this plugs into it as one extra gate.
 *
 * Tri-state return, extending the file's drop-whole convention (§7.3):
 * - `undefined` — `caps` ABSENT: a pre-#298 (legacy) sender; valid, the
 *   payload proceeds exactly as before (the additive case of §12.1's
 *   mixed-build matrix).
 * - `null` — `caps` PRESENT but invalid in any way (not a plain object,
 *   not exactly the known keys `pv`/`dmPv` plus the optional `dmGate`, a
 *   non-integer, NaN, or outside 1..99): the WHOLE presence payload is
 *   invalid and must be silently discarded — a capability announcement is
 *   never partially honored.
 * - a normalized `PeerCaps` — present and valid.
 *
 * Issue #405 (task 3) — the additive `dmGate` bit joins the key contract:
 * the valid shapes are exactly `{pv, dmPv}` (a pre-#405 announce, the bit
 * absent) and exactly `{pv, dmPv, dmGate}` with a boolean. Anything else is
 * still drop-whole — a fourth (unknown, future) key, or a missing pair
 * member, voids the announcement whole, exactly as before. The bit itself
 * gets FIELD-LEVEL tolerance, unlike the pair: a present-but-non-boolean
 * `dmGate` (a string, a number, null — junk from a lying or buggy peer)
 * reads as ABSENT, the value never honored, the announce still valid. That
 * asymmetry is deliberate: the bit can only ever ADD a restriction
 * downstream (the composer's cold-target block, task 3), the receiver-side
 * gate (task 2) does not depend on it, and absence is the documented no-gate
 * reading — so junk degrades to "no gate claim", which invents nothing and
 * guesses nothing. (JSON cannot produce an `undefined`-valued key, but the
 * same tolerance covers the in-memory shape.) A normalized pair is returned
 * WITHOUT the bit in that case — the normalized form states only what is
 * honored.
 *
 * UX hint only (§12.1): the verdict never gates an envelope — every message
 * keeps being judged by its own `v` through parseEnvelope.
 */
export function parsePresenceCaps(raw: unknown): PeerCaps | null | undefined {
  if (!isPlainObject(raw)) return undefined
  const caps = raw.caps
  if (caps === undefined) return undefined
  if (!isPlainObject(caps)) return null
  // The key-set contract: exactly the pair `pv`/`dmPv`, or the pair plus the
  // optional `dmGate` bit — anything else (a missing member, an unknown
  // fourth key) voids the whole announcement. `in` matches a key holding
  // undefined — JSON cannot produce that shape, but the value checks below
  // still judge it.
  const keyCount = Object.keys(caps).length
  const pairPresent = 'pv' in caps && 'dmPv' in caps
  const knownShape =
    (keyCount === 2 && pairPresent) ||
    (keyCount === 3 && pairPresent && 'dmGate' in caps)
  if (!knownShape) return null
  const isCapInt = (value: unknown): value is number =>
    typeof value === 'number' &&
    Number.isInteger(value) && // NaN and ±Infinity are not integers
    value >= MIN_CAP_VALUE &&
    value <= MAX_CAP_VALUE
  if (!isCapInt(caps.pv) || !isCapInt(caps.dmPv)) return null
  // Field-level tolerance for the additive bit (see above): boolean →
  // carried as stated (`true` armed, `false` an explicit no-gate claim);
  // anything else → absent, normalized OUT of the return, never a guess.
  const dmGateBit: boolean | undefined =
    'dmGate' in caps && typeof caps.dmGate === 'boolean' ? caps.dmGate : undefined
  return dmGateBit === undefined
    ? { pv: caps.pv, dmPv: caps.dmPv }
    : { pv: caps.pv, dmPv: caps.dmPv, dmGate: dmGateBit }
}

/**
 * Issue #386 (task 3, GAP A) — strict validation of the OPTIONAL `rm`
 * room-mode marker of a received `presence` payload, mirroring
 * parsePresenceCaps' contract EXACTLY (same loose whole-payload input, same
 * tri-state return, same drop-whole discipline — §7.3, exactly like a bad
 * `caps`):
 * - `undefined` — `rm` ABSENT: a pre-#386 (legacy) sender; valid, the
 *   payload proceeds exactly as before (the additive case of §12.1's
 *   mixed-build matrix — the receiver keeps today's behavior verbatim).
 * - `null` — `rm` PRESENT but invalid in any way (not a string, or a string
 *   outside ROOM_MODE_MARKERS): the WHOLE presence payload is invalid and
 *   must be silently discarded — a protocol violation, never partially
 *   honored, and NEVER read as a mode signal.
 * - a `RoomModeMarker` — present and valid: the receiver compares it against
 *   its OWN derivation branch for the swarm (roomManager) and treats a
 *   mismatch as the convergence signal GAP A exists to catch.
 */
export function parsePresenceMode(raw: unknown): RoomModeMarker | null | undefined {
  if (!isPlainObject(raw)) return undefined
  const rm = raw.rm
  if (rm === undefined) return undefined
  if (typeof rm !== 'string' || !(ROOM_MODE_MARKERS as readonly string[]).includes(rm)) {
    return null
  }
  return rm as RoomModeMarker
}

/**
 * Issue #298 (spec §12.1) — the three per-peer, per-channel compatibility
 * states a DM channel's counterpart resolves to, generalizing the binary
 * `legacyPeer` flag of issue #93:
 * - `compatible` — DMs can flow: either a `caps` announce whose `dmPv` matches
 *   ours, or (a pre-#298 build, announce absent) a peer that announced
 *   `ephkeys`, whose DM format version is unknown but which every build since
 *   #93 could open — today's behavior preserved verbatim.
 * - `legacy` — no announce at all AND no `ephkeys`: a pre-#93 build that can
 *   neither open our DMs nor send one (the issue #93 state, unchanged).
 * - `formatIncompatible` — an announce whose `dmPv` differs from ours: the
 *   peer's app is outdated (or ahead); every DM would die at the §7.3 `v`
 *   gate in both directions. `pv` mismatches NEVER reach this state — the
 *   protocol generation is informational, per-envelope `v` stays the only
 *   format truth.
 */
export type PeerChannelCompat = 'compatible' | 'legacy' | 'formatIncompatible'

/**
 * Issue #298 (spec §12.1) — the ONE pure derivation behind both DM paths
 * (room swarm and signal swarm): folds a peer's announced capabilities (the
 * `parsePresenceCaps` verdict) and the reactive `ephkeys` signal into its
 * channel state. An announce PRESENT and valid decides alone — `dmPv` vs
 * `ownDmPv`; the announce is the newer, more specific signal and a peer that
 * announces can be judged by what it states. Absent (or null — a dropped
 * announce leaves no state; folded into absent defensively) falls back to the
 * reactive signal: `ephkeys` present means a post-#93 build whose DM format
 * version predates the announce field — compatible, exactly the pre-#298
 * reading of that peer; nothing known at all means pre-#93 — legacy.
 *
 * Issue #405 (task 3) — the additive `dmGate` bit NEVER moves this verdict:
 * the fold reads `dmPv` alone (compat is about DM FORMAT, the bit is about
 * the sender's acceptance POLICY), so a gate holder's announce lands
 * `compatible`/`formatIncompatible` exactly as the same announce without the
 * bit would — pinned non-interaction in tests/protocol.test.ts.
 */
export function derivePeerCompat(
  announced: PeerCaps | null | undefined,
  hasEphkeys: boolean,
  ownDmPv: number,
): PeerChannelCompat {
  if (announced != null) {
    return announced.dmPv === ownDmPv ? 'compatible' : 'formatIncompatible'
  }
  return hasEphkeys ? 'compatible' : 'legacy'
}

/**
 * Issue #102 — sender-side chunking for `hist`: packs chat envelopes (in
 * input order) into batches of at most MAX_HISTORY_BATCH envelopes whose
 * JSON-encoded `{batch}` payload measures at most MAX_HISTORY_BATCH_BYTES
 * UTF-8 bytes. The count cap alone cannot guarantee the MAX_PAYLOAD_BYTES
 * fit (see the constant), so the size is MEASURED per candidate batch.
 * An envelope whose own encoding already exceeds the margin can never ship
 * and is dropped — unreachable for parseEnvelope-valid input (bodies are
 * capped at 4000 plaintext / 16 384 enc chars, well under the margin);
 * kept as defense against future cap drift. Pure: no validation here —
 * callers pass parseEnvelope-clean chat envelopes (sendHistory). Note that
 * callers must chunk the WIRE forms (post-sealing in password rooms):
 * sealing grows a body by ~34%, so pre-seal sizes would under-measure.
 */
export function chunkHistBatches(envelopes: Envelope[]): Envelope[][] {
  const encoder = new TextEncoder()
  const encodedBytes = (batch: Envelope[]): number =>
    encoder.encode(JSON.stringify({ batch } satisfies HistPayload)).byteLength
  const batches: Envelope[][] = []
  let current: Envelope[] = []
  for (const envelope of envelopes) {
    if (
      current.length > 0 &&
      (current.length >= MAX_HISTORY_BATCH ||
        encodedBytes([...current, envelope]) > MAX_HISTORY_BATCH_BYTES)
    ) {
      batches.push(current)
      current = []
    }
    if (encodedBytes([envelope]) <= MAX_HISTORY_BATCH_BYTES) {
      current.push(envelope)
    }
  }
  if (current.length > 0) batches.push(current)
  return batches
}

// ---------------------------------------------------------------------------
// Issue #436 — the app-data channel's pure half: topic validation and the
// binary frame codec. No DOM, no React, no store imports — the engine and
// the client capability both build on these, and neither may drift.
// ---------------------------------------------------------------------------

/** The decoded payload of an app-data frame: raw bytes, or the parsed JSON value. */
export type AppDataPayload = Uint8Array | string | number | boolean | null | AppDataPayload[] | { [key: string]: AppDataPayload }

/**
 * Issue #436 — validates one app-data topic (§7.3 gate): a string within
 * APP_DATA_TOPIC_MAX_LENGTH that matches APP_DATA_TOPIC_PATTERN exactly (a
 * namespaced ASCII identifier — NO trimming: a topic is an identifier, and
 * a silently rewritten one would route payloads somewhere the sender did
 * not address) and does not collide with a reserved protocol action name
 * (`isReservedAppDataTopic`). Returns the topic verbatim, or null when any
 * check fails — the WHOLE message is then dropped, never repaired.
 */
export function validateAppDataTopic(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  if (raw.length === 0 || raw.length > APP_DATA_TOPIC_MAX_LENGTH) return null
  if (!APP_DATA_TOPIC_PATTERN.test(raw)) return null
  if (isReservedAppDataTopic(raw)) return null
  return raw
}

/**
 * Issue #436 — builds the binary frame of one `app-data` message. Layout
 * (all offsets fixed, big-endian):
 *
 * ```text
 * byte 0      frame version (APP_DATA_FRAME_VERSION)
 * byte 1      flags — bit 0: payload kind (0 = JSON, 1 = binary)
 * bytes 2–3   topic byte length, uint16 BE
 * bytes 4..L  topic UTF-8 bytes (ASCII by the charset, so L == chars)
 * bytes L..   payload — UTF-8 JSON text (kind 0) or raw bytes (kind 1)
 * ```
 *
 * `payload` may be a `Uint8Array` (binary kind, copied verbatim) or any
 * JSON-encodable value (JSON kind, stringified). Returns null — nothing to
 * send — when the topic fails `validateAppDataTopic`, the payload cannot be
 * encoded (a non-JSON-encodable value such as a function, or a sparse
 * non-serializable object), or the payload exceeds
 * MAX_APP_DATA_PAYLOAD_BYTES (dropped whole, never truncated). Pure: no
 * crypto, no transport — the engine seals the returned bytes when the room
 * is keyed.
 */
export function buildAppDataFrame(topic: unknown, payload: unknown): Uint8Array | null {
  const validTopic = validateAppDataTopic(topic)
  if (validTopic === null) return null
  const encoder = new TextEncoder()
  const topicBytes = encoder.encode(validTopic)
  const isBinary = payload instanceof Uint8Array
  let payloadBytes: Uint8Array
  let flags: number
  if (isBinary) {
    payloadBytes = payload
    flags = 1
  } else {
    // JSON kind: the value must stringify to a defined result — a function,
    // a symbol or an `undefined` returns `undefined` and is rejected (an
    // honest caller never sends one, so the drop is the §7.3 silence).
    let json: string
    try {
      const encoded = JSON.stringify(payload)
      if (encoded === undefined) return null
      json = encoded
    } catch {
      return null
    }
    payloadBytes = encoder.encode(json)
    flags = 0
  }
  if (payloadBytes.byteLength > MAX_APP_DATA_PAYLOAD_BYTES) return null
  const frame = new Uint8Array(4 + topicBytes.byteLength + payloadBytes.byteLength)
  frame[0] = APP_DATA_FRAME_VERSION
  frame[1] = flags
  frame[2] = (topicBytes.byteLength >> 8) & 0xff
  frame[3] = topicBytes.byteLength & 0xff
  frame.set(topicBytes, 4)
  frame.set(payloadBytes, 4 + topicBytes.byteLength)
  return frame
}

/**
 * Issue #436 — parses one received `app-data` frame (the exact inverse of
 * `buildAppDataFrame`). Returns `{ topic, payload }` — the validated topic
 * and the decoded payload (a `Uint8Array` for the binary kind, the parsed
 * JSON value for the JSON kind) — or null when ANYTHING fails: a non-binary
 * input, a foreign frame version, a truncated header, a topic length that
 * overruns the frame, a topic that fails `validateAppDataTopic` (charset,
 * length, reserved collision), a payload kind byte outside {0, 1}, or
 * unparseable JSON. Null means drop whole, silently (§7.3) — a frame is
 * never partially honored.
 */
export function parseAppDataFrame(bytes: unknown): { topic: string; payload: AppDataPayload } | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 4) return null
  if (bytes[0] !== APP_DATA_FRAME_VERSION) return null
  const flags = bytes[1]
  if (flags !== 0 && flags !== 1) return null
  const topicLength = (bytes[2] << 8) | bytes[3]
  if (topicLength === 0 || 4 + topicLength > bytes.byteLength) return null
  const topicBytes = bytes.slice(4, 4 + topicLength)
  const decoder = new TextDecoder()
  const topic = decoder.decode(topicBytes)
  if (validateAppDataTopic(topic) !== topic) return null
  const payloadBytes = bytes.slice(4 + topicLength)
  if (flags === 1) return { topic, payload: payloadBytes }
  try {
    return { topic, payload: JSON.parse(decoder.decode(payloadBytes)) as AppDataPayload }
  } catch {
    return null
  }
}
