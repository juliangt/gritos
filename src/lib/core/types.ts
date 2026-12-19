/**
 * Issue #431 — the shared domain-model types of the P2P engine, moved out of
 * the SPA's global Zustand stores into this neutral module so the engine
 * (`src/lib/p2p/*`, `src/lib/crypto/*`) can name its own domain without
 * importing the app's state containers, the i18n runtime, React, or any
 * component module. The stores re-export everything from here (a pure
 * type move — the shapes are byte-identical), so every existing consumer
 * keeps importing them from `src/stores/*` unchanged.
 *
 * This module must stay PURE: no runtime imports at all (the imports below
 * are `import type`, fully erased at compile time), no DOM APIs, no React,
 * no Zustand, no i18n. It is the future `@gritos/core`'s public type
 * vocabulary.
 */

import type { CallQualityPref } from '../p2p/call'
import type { PeerChannelCompat, ReactEmoji } from '../p2p/protocol'
import type { LinkPath, LinkSummary } from '../p2p/transportStats'

export type ThemeChoice = 'light' | 'dark' | 'system'

/** Audit C10 — the UI text-size steps: Small / Medium / Large. */
export type TextSizeChoice = 's' | 'm' | 'l'

/**
 * Audit D15 — what the composer's Enter key does. 'send' (the default) is
 * the untouched behavior: Enter sends, Shift+Enter breaks the line.
 * 'newline' flips it for touch keyboards where Shift is unavailable:
 * plain Enter breaks the line and sending happens via Ctrl/Cmd+Enter or
 * the Send button.
 */
export type ComposerEnterChoice = 'send' | 'newline'

/**
 * Issue #405 (task 1) — the DM acceptance policy. 'everyone' (the default)
 * keeps today's behavior: any peer sharing a room can open a room-backed DM
 * cold. 'contacts' gates that one path: a first room-shared DM from a peer
 * who is neither an open channel, a TOFU-verified fingerprint nor a
 * knock-accepted peer of this session is dropped silently (replies in
 * conversations the user opened always flow; the contact set is
 * session-scoped and the signal-swarm knock consent + manual DMs are
 * untouched by the gate).
 */
export type DmPolicy = 'everyone' | 'contacts'

/**
 * Issue #431 — the persisted language choice, structurally identical to the
 * i18n runtime's `LanguageSetting` (`Locale | 'auto'`): the type lives here
 * so the `Settings` record needs no i18n import. Both unions spell the same
 * three locales, so the two types are mutually assignable.
 */
export type LanguageSetting = 'auto' | 'en' | 'es' | 'pt'

export interface Settings {
  /** Join #lobby automatically on start. Default: true */
  autoJoinLobby: boolean
  /** Empty list = Trystero defaults; a non-empty list replaces them (RF-07). */
  trackers: string[]
  /** Empty list = Trystero defaults; supports stun: and turn: with credentials. */
  iceServers: RTCIceServer[]
  /** Simultaneous active rooms, 1..6. Default: 4 (RF-02). */
  maxActiveRooms: number
  /** Default: 'system', synced live with prefers-color-scheme (RF-10). */
  theme: ThemeChoice
  /** Desktop notifications; additionally requires browser permission. Default: false. */
  notifications: boolean
  /** Remember recent room names (names only, never content). Default: true. */
  rememberRooms: boolean
  /**
   * Keep TURN credentials in this browser's storage (issue #30). When false
   * they stay in memory for the session only: the persisted `gritos:settings`
   * JSON drops them, so a reload requires re-entering them. Default: true.
   */
  rememberTurnCredentials: boolean
  /**
   * Issue #95 — fingerprints of muted peers, each in the canonical form
   * (`canonicalFingerprint`: whitespace-free uppercase, the 8×4 display
   * groups concatenated to 32 hex chars). Rides inside `gritos:settings`
   * (spec §8.2: no sixth localStorage key), capped at MAX_MUTED_FINGERPRINTS
   * entries; the cap refuses, it never evicts. Default: [].
   */
  mutedFingerprints: string[]
  /**
   * Issue #102 — opt-in history gossip: when true, an explicit peer
   * `hist-req` may be answered with at most the last 50 chat messages of
   * that room's in-memory feed (never DMs, never system lines). Gossip
   * itself is memory-only — it can only share what a live tab holds — but
   * the consent flag rides inside `gritos:settings` (spec §8.2: no sixth
   * localStorage key) and is wiped by the panic button like everything else.
   * Default: false — the default is silence.
   */
  shareHistory: boolean
  /**
   * Issue #105 (spec §12.5) — opt-in global DM signaling channel: when true
   * the app joins the well-known signal swarm (presence = nick + fingerprint
   * only) and can be knocked BY FINGERPRINT; an accepted knock opens an E2EE
   * DM backed by that swarm. Joining is a visible privacy decision (it
   * exposes IP, fingerprint and nickname to every opt-in peer), so the
   * default is OFF — join/leave rides this flag and leaving tears down every
   * piece of signal-swarm state. Rides inside `gritos:settings` (spec §8.2:
   * no sixth localStorage key) and is wiped by the panic button like the
   * rest of the record.
   */
  globalDm: boolean
  /**
   * Issue #119 — UI language. 'auto' follows the browser: Spanish when
   * `navigator.language` starts with "es", English for everything else
   * (including undefined/empty); 'en'/'es' pin the locale outright. The
   * raw choice persists here while the RESOLVED locale lives in the i18n
   * runtime (src/i18n/index, which re-derives it on boot and on change).
   * Rides inside `gritos:settings` (spec §8.2) and is wiped by the panic
   * button like the rest of the record. Default: 'auto'.
   */
  language: LanguageSetting
  /**
   * Audit C10 (P3, umbrella #166) — UI text size. 'm' (the default) leaves
   * the Tailwind text scale untouched; 's'/'l' re-scale the `--text-*` theme
   * variables through the `data-textsize` attribute on <html>
   * (styles/index.css), so every `text-*` utility grows or shrinks while
   * the rem-based spacing utilities — the ≥40 px hit-area floors (audit A5)
   * and the 12 px `text-xs` floor kept at 's' — stay exact. Applied live by
   * useTextSize (src/hooks/useTextSize.ts). Rides inside `gritos:settings`
   * (spec §8.2: no sixth `gritos:*` key), so the panic button wipes it with
   * the rest of the record. Default: 'm'.
   */
  textSize: TextSizeChoice
  /**
   * Audit D15 (P3, umbrella #166) — composer Enter-key behavior. 'send'
   * (the default) is the untouched RF-03 path: Enter sends and
   * Shift+Enter inserts the line break; 'newline' serves the touch
   * keyboards where Shift is hard to reach: plain Enter inserts the line
   * break with sending via Ctrl/Cmd+Enter or the Send button; the
   * slash/mention popups keep picking on Enter in both modes (the A12/D13
   * gating wins). Applied live by ChatInput's keydown (no reload), and in
   * 'newline' mode the composer's helper line names the send path. Rides
   * inside `gritos:settings` (spec §8.2: no sixth `gritos:*` key), so the
   * panic button wipes it with the rest of the record. Default: 'send'.
   */
  composerEnter: ComposerEnterChoice
  /**
   * Audit E10 (P3, umbrella #166) — whether the sidebar's *Suggested* rooms
   * section is expanded. The section heading is a disclosure (the G7 pill's
   * rotating-chevron idiom): collapsing it hides the fixed `#lobby`-family
   * rows for users whose own rooms outgrew the suggestions, and the choice
   * persists across reloads instead of being a session-only whim. The
   * section itself only renders while at least one suggestion is not an
   * active room (pre-existing rule), so the disclosure appears only when
   * there is something to collapse. Rides inside `gritos:settings` (spec
   * §8.2: no sixth `gritos:*` key), so the panic button wipes it with the
   * rest of the record. Default: true — the untouched sidebar.
   */
  showSuggestedRooms: boolean
  /**
   * Issue #321 — the floating stats HUD: an opt-in, collapsible on-screen
   * widget that reads the session's live statistics in one place (relay
   * connections, peers, per-peer link path and latency, message/file
   * counters, wire bytes). It is a pure local read-out of data the engines
   * already hold — zero network effect (it sends nothing, R5), zero
   * chat-pipeline effects, and it reports counts and sizes only, never
   * message or file content. Off means off (R4): with the flag false the
   * HUD mounts nothing — no timers, no byte sampling, no counters. Rides
   * inside `gritos:settings` (spec §8.2: no sixth `gritos:*` key), so the
   * panic button wipes it with the rest of the record. Default:
   * false — a diagnostic never runs silently.
   */
  statsHud: boolean
  /**
   * Issue #320 — the peer-call quality preference: `'auto'` follows the
   * engine's adaptive ladder (the default — the ladder starts at `medium`
   * and steps on measured evidence); a named tier (`'audio-only' | 'low' |
   * 'medium' | 'high'`) PINS the sending tier exactly, suspending the
   * ladder (honest fixed quality). Applied live by the call engine's
   * settings subscription — a mid-call change re-applies immediately, no
   * reload. Rides inside this same record (spec §8.2: no sixth
   * `gritos:*` key), so the panic button wipes it with the rest.
   * Default: 'auto'.
   */
  callQuality: CallQualityPref
  /**
   * Issue #400 — the preferred camera for peer calls: the `deviceId` of a
   * `navigator.mediaDevices.enumerateDevices()` entry, or null for the
   * browser default (null is a value here, not junk). At capture time the
   * call engine pins it as `deviceId: { exact: id }` on the video kind only;
   * if the device has vanished the capture falls back to the default device
   * and the PREFERENCE IS KEPT (the device may come back). Rides inside
   * `gritos:settings` (spec §8.2: no sixth `gritos:*` key), so the panic
   * button wipes it with the rest of the record. Default: null.
   */
  preferredCameraId: string | null
  /**
   * Issue #400 — the preferred microphone for peer calls: the twin of
   * `preferredCameraId`, pinned as `deviceId: { exact: id }` on the audio
   * kind at capture time with the same stale-device fallback. Rides inside
   * `gritos:settings` (spec §8.2: no sixth `gritos:*` key), so the panic
   * button wipes it with the rest of the record. Default: null.
   */
  preferredMicId: string | null
  /**
   * Issue #405 (task 1) — the DM acceptance gate (see `DmPolicy` above for
   * the semantics; enforcement lands in task 2 at the DM receive seam).
   * 'everyone' is the untouched behavior and the documented default; the
   * stricter 'contacts' is an explicit, persisted privacy decision. Rides
   * inside `gritos:settings` (spec §8.2: no sixth `gritos:*` key), so the
   * panic button wipes it with the rest of the record.
   */
  dmPolicy: DmPolicy
}

export interface Identity {
  nickname: string
  /** SHA-256 of the raw public key → hex, 4 groups of 4 (spec §9.1). */
  fingerprint: string
  createdAt: number
}

export interface Peer {
  /** Trystero peerId (stable per session). */
  id: string
  nickname: string
  /**
   * Set once their `keys` action has been received — and NEVER from the
   * spoofable self-declared `presence` fp (issue #149): every value here is
   * crypto-trusted (keys-derived, or the TOFU pin of issue #22 when the
   * peer's live key diverges from the pinned first-seen fingerprint under
   * `gritos:tofu` — that pin stays the authoritative displayed identity).
   * The UI's mute/copy affordances read this field, so a peer that
   * withholds `keys` shows no fingerprint and offers nothing to key the
   * mute list on.
   */
  fingerprint: string | null
  /** Last known RTT in ms. */
  latencyMs: number | null
  /** 3 consecutive pings without response (RF-06). */
  degraded: boolean
}

export type MessageStatus = 'sent' | 'delivered'

/**
 * M2 additive extension (spec §8.1 field names preserved): 'system' marks
 * the discrete join/leave and FIFO-cap separator lines (RF-03/RF-06).
 * Absent kind is treated as 'user'.
 */
export type MessageKind = 'user' | 'system'

export interface Message {
  id: string
  /** Room id, or `dm:<peerId>` for direct messages. */
  roomId: string
  /** Author peerId, 'self' for our own messages, 'system' for feed lines. */
  authorId: string
  authorNick: string
  text: string
  ts: number
  /** Received encrypted with the room password (RF-05). */
  encrypted: boolean
  /** Only meaningful for our own messages (RF-03 receipts). */
  status: MessageStatus
  kind?: MessageKind
  /**
   * Issue #96 — absolute receiver-clock expiry instant (append-time
   * Date.now() + ttl*1000); undefined = session-lived (only the FIFO cap
   * evicts it). Never derived from the author `ts`: that is only
   * skew-tolerated ±90 s and must not be trusted for expiry.
   */
  expiresAt?: number
  /**
   * Issue #98 — aggregated emoji reactions, peerIds per whitelisted emoji.
   * Cosmetic class (spec §9.5): memory-only, never persisted, never
   * notified — the map dies with its message row (FIFO cap or TTL sweep).
   * Capped by `applyReactionsToMessages`: at most REACT_EMOJIS.length keys
   * (the whole whitelist — the wire cannot produce more, the cap only
   * fences non-whitelisted seeds) and at most MAX_REACTIONS_PER_EMOJI
   * peerIds per emoji (refused, never evicted). Applies to room and DM
   * messages alike.
   */
  reactions?: Partial<Record<ReactEmoji, string[]>>
  /**
   * Issue #99 — local rendering convention for a message sent through /me:
   * MessageItem renders the row as the italic "*nick action*" line. LOCAL
   * ONLY by design (no protocol change): the wire envelope carries no marker
   * and parseEnvelope rebuilds received messages without it, so a peer's
   * copy of the same message renders as plain text. Set exclusively by
   * sendChat's local echo when the composer forwards a /me directive.
   */
  isAction?: boolean
  /**
   * Issue #102 — provenance marker: the row was recovered through opt-in
   * history gossip, not received live. Rendered slightly dimmed under the
   * "messages recovered from peers" separator (MessageItem/MessageFeed), and
   * since issue #153 with a visible per-row recovered badge: the sharing peer
   * declares every replayed row's `from`/`nick`, so the badge keeps a forged
   * attribution from passing as an ordinary row. Purely
   * presentational: recovered rows never mark unread, never notify and never
   * receipt (the recovered append path guarantees it), and the marker is
   * memory-only like every feed field.
   */
  recovered?: boolean
  /**
   * Audit D9 — the room send path parked this envelope in the manager's
   * pendingChats queue: the room had no DataChannel when the local echo was
   * appended (§10.3), so no peer holds it yet and the row must not render
   * the ✓ receipt as if it had been sent. The manager flips it false when
   * the first peer join flushes the queue (the marker then renders as the
   * ordinary pending ✓). Issue #301 (task 3, decision (a)) — DM rows carry
   * it too: a directed DM to an unavailable peer appends its echo NOW with
   * the marker (parity with rooms' parked chats) and the manager clears it
   * (markDmQueuedSent) when the peer's availability flip finally sends the
   * parked envelope. Memory-only presentation flag like every feed field; a
   * delivered receipt always wins over a stale flag (a peer can only
   * receipt a message it actually received).
   */
  queued?: boolean
  /**
   * Issue #298 (spec RF-04) — sender-side honesty for DMs stuck at `sent`:
   * true once the receipt window (`DM_RECEIPT_WINDOW_MS` since the row's own
   * `ts`) elapsed without any peer receipt, set by the store's
   * `sweepUnconfirmedDmReceipts` pass (joined to the session's single expiry
   * tick — no per-message timers). The row then renders the muted "not
   * confirmed" marker in the receipt slot instead of the bare in-flight ✓:
   * the message WAS sent, it just never got confirmed — never an error,
   * never a loss claim. DM-ONLY by construction (the sweep walks the `dms`
   * and `manualDms` slices; rooms are structurally out of reach, and the
   * renderer additionally requires a `dm:` roomId). NON-LATCHING by
   * construction: the flag is never consulted once `status` is 'delivered'
   * (the exact "delivered always wins over a stale flag" reading of
   * `queued`), so a late receipt still flips the row to ✓✓ through the
   * ordinary mark*Delivered writes — nothing is cleared, nothing blocks.
   * Memory-only presentation state like every feed field: it lives and dies
   * with its row — the panic wipe (RF-08) resets the whole store in one pass
   * and identity regeneration (RF-07) keeps history in memory by design
   * (the RF-04 disconnected state), so no extra clearing pass exists or is
   * needed.
   */
  receiptUnconfirmed?: boolean
  /**
   * Issue #388 — reply correlation, mirrored from the envelope's optional
   * fields: `replyTo` is the referenced message's wire id (the envelope
   * id, the same namespace reactions correlate by), resolvable only within
   * this conversation's in-memory feed window; `replyExcerpt` is the
   * sender-side plain-text excerpt that lets the quote header render even
   * when the original row is gone (TTL sweeper or FIFO trim); and
   * `replyAuthor` is the original author's nick for the quote header's
   * author line. Present only on a reply. Optional so Message literals
   * written before the fields existed stay valid; memory-only like every
   * feed field — they live and die with their row.
   */
  replyTo?: string
  replyExcerpt?: string
  replyAuthor?: string
  /**
   * Issue #405 (task 4) — local rendering convention for a row whose content
   * traveled sealed: the small lock badge in MessageItem's metadata row.
   * LOCAL ONLY by design (the `isAction` docblock mold above): no protocol
   * change — the wire envelope carries no marker and parseEnvelope rebuilds
   * received messages without it — and the flag is set exclusively by the
   * append paths, honestly per context: ALL DM appends (the room-backed
   * `decryptDmEnvelope` receive path, the signal-swarm path, manual channels)
   * and room-chat appends in keyed rooms (password + sealed, the join-time
   * mode deciding at append time) carry `sealed: true`, as do our own echoes
   * in those same contexts (sendChat's room echo, the DM send echoes). It is
   * deliberately ADDITIVE display state: `encrypted` keeps its exact
   * failed-decrypt-placeholder semantics (RF-05) and is untouched — a
   * placeholder row never carries `sealed`. Public-room rows carry no flag:
   * absence IS the honest "not end-to-end encrypted" signal (the room headers
   * already badge password/sealed rooms). Memory-only like every feed field —
   * it lives and dies with its row.
   */
  sealed?: boolean
}

export type RoomStatus = 'searching' | 'connected' | 'error'

export interface Room {
  /** Derived hash — spec §9.4. */
  id: string
  /** Normalized name, without '#'. */
  name: string
  hasPassword: boolean
  /**
   * Issue #294 — the sealed-room mode marker: true ONLY on rooms joined in
   * sealed mode (share link finds the swarm, content sealed client-side
   * under a PBKDF2-derived passphrase key). Memory-only, like every Room
   * field: never persisted, never notified; set at join time, absent for
   * public/password rooms, and it dies with the room record (a leave/rejoin
   * starts a fresh room). Never carries the passphrase itself — that lives
   * in the manager's session memory only. Optional so Room literals written
   * before the flag existed stay valid.
   */
  sealed?: boolean
  status: RoomStatus
  /** Peers of THIS room only. */
  peers: Peer[]
  /** Hard cap of 500 messages, FIFO discard (RF-03). */
  messages: Message[]
  /** peerId → timestamp of the last typing signal (expires after 4 s). */
  typing: Record<string, number>
  unread: number
  /** True once the FIFO cap has trimmed this room's history (RF-03). */
  fifoTrimmed: boolean
  /**
   * Issue #96 — how many TTL messages the expiry sweep has removed from this
   * feed (drives the local "N expired messages" separator). Same
   * semantics as `fifoTrimmed`: per-feed, latched for the feed's lifetime
   * (a leave/rejoin starts a fresh room at 0), memory-only.
   */
  expiredCount: number
  /**
   * Issue #102 — how many chat rows this feed accepted through the opt-in
   * history-gossip recovery path (drives the local
   * "— messages recovered from peers —" separator). Same latched semantics
   * as `expiredCount`: per-feed, never decrements (FIFO or TTL may later
   * remove rows — the separator records what already happened), and a
   * leave/rejoin starts a fresh room at 0.
   */
  recoveredCount: number
  /**
   * Issue #102 — per-join dismissal of the inline history-request card
   * (memory-only, like every Room field): set by either card button. The
   * row is recreated on every join, so the offer naturally returns on the
   * next join of the same room — the per-room ask budget in the manager
   * rate-limits the actual sends.
   */
  historyAskDismissed: boolean
  /**
   * Issue #347 (task 3) — the ASKER's transient feedback record for the last
   * accepted history ask, rendered as a system-styled line in the dismissed
   * card's slot (purely local presentation — no protocol change, the 1/min
   * ask budget untouched). `phase: 'asking'` is the in-flight line; the UI
   * effect swaps it to the honest `'nobodyShared'` outcome after its local
   * 10 s window passes with no delivery, and that outcome clears itself
   * after a toast-length linger. RESOLUTION without a timer: a recovered
   * delivery drops the record in the SAME store write that bumps
   * `recoveredCount` (`appendRecoveredMessage`), so the line collapses into
   * the normal recovered-separator flow with no residue. Memory-only (never
   * persisted, never notified), one record per room (a newer ask overwrites
   * — the ask budget bounds the churn), and it dies with the room record on
   * leave/teardown like every Room field, so a re-join starts clean.
   */
  historyAskFeedback?: { phase: 'asking' | 'nobodyShared' }
  /**
   * Issue #347 (task 2) — the RECEIVER-side pending consent ask: a validated
   * `hist-req` that arrived while `shareHistory` was off (default), surfaced
   * as the in-feed consent card. The roomManager's consent wiring writes it
   * (`offerHistoryShare`), the card's three buttons clear it
   * (`clearHistoryShareAsk`); `removePeer` clears it when the ASKER leaves
   * (their request dies with them) and it dies with the room record on
   * leave/teardown like every Room field. REPLACE-IN-PLACE by contract: one
   * scalar per room, so a new ask overwrites the standing one — prompts never
   * stack (the transport's 1/min `hist-req` budget bounds the churn).
   * Memory-only (never persisted, never notified). With the standing consent
   * ON there is never a record: the consent layer answers silently and clears
   * any stale one, so the field can only exist while the setting is off.
   * `n` is the requester's own bound (1..50, parseHistReq-validated): the
   * [Share once] / [Always share] buttons answer EXACTLY this request
   * (`answerHistoryRequest` replays at most that slice). `peerId` keys the
   * asker's nickname resolution from this room's peer list at render time
   * (the entry starts as the truncated peerId and refreshes with the
   * announced nickname, so a late `presence` announce shows up live).
   */
  historyShareAsk?: { peerId: string; n: number }
  /**
   * Issue #125 — latched hint that the §10.3 error heuristic expired while
   * the trackers were REACHABLE and the room had no peers (a genuinely empty
   * room stays `searching` instead of erroring): ChatHeader shows the
   * "may be empty" line and ChatLayout offers the prefilled password join.
   * Same semantics family as `fifoTrimmed`/`expiredCount`: per-feed, latched
   * for the feed's lifetime, memory-only (never persisted, never notified).
   * Cleared when peers arrive, when the heuristic fires the real error or
   * when the last peer leaves (it may re-latch at the next peerless expiry);
   * a leave/rejoin starts a fresh room without it. Optional so Room literals
   * written before the hint existed stay valid.
   */
  peerlessHint?: boolean
  /**
   * Issue #291 (R5) — latched fact that this room has no peers while direct
   * mode holds the relays parked (the last peer left while parked, the §10.3
   * heuristic expired parked-and-unreachable, or the mode was switched on
   * over an already peerless-`searching` room). The banner layer (task 4)
   * renders the calm "peer lost" indicator from this flag and must suppress
   * the red network-error banner while it is set: `error` keeps meaning
   * network trouble, and a parked pool is a state the user chose. Same
   * semantics family as `peerlessHint`: per-feed, latched, memory-only
   * (never persisted, never notified). Cleared when a peer joins, when
   * direct mode is re-enabled and on leave (the room record itself dies with
   * the connection). Optional so Room literals written before the flag
   * existed stay valid.
   */
  directPeerLost?: boolean
  /**
   * Issue #295 (R3/R4) — latched verdict that this room's WebRTC connections
   * keep failing while peers ARE being found: a library `peer-connect-failed`
   * error arrived for this room (SDP was exchanged but the connection never
   * reached `connected` — the CGNAT/firewall case). A latch, NOT a
   * `RoomStatus`: `error` keeps meaning "relays unreachable", and a blocked
   * room over healthy relays stays `searching`. Mutually exclusive with
   * `peerlessHint` (their causes differ: a blocked room is not an empty one)
   * — latching this clears the hint and the hint latching clears this.
   * Memory-only, like every Room field (never persisted, never notified).
   * Cleared when a peer joins, on leave (the record itself dies with the
   * connection), when `settings.iceServers` changes and by reconnectAll's
   * leave→rejoin (R9: the next attempt re-judges). Optional so Room literals
   * written before the flag existed stay valid.
   */
  iceBlocked?: boolean
  /**
   * Issue #301 — latched fact that this room is riding out a local network
   * outage (the browser fired `offline` while the session was live): the
   * watcher engine latches it per active room, the room's §10.3 heuristic is
   * DISARMED while it stands ("relays unreachable" is the wrong diagnosis
   * when this device's own network is down), and the status dot renders the
   * recovering fragment (spinner kept — it IS still trying). A latch, NOT a
   * `RoomStatus`: `error` keeps meaning "relays unreachable", and the
   * recovering room keeps its honest §10.3 status. Mutually exclusive with
   * `peerlessHint` (a recovering room is not an empty one) and with the
   * `iceBlocked` verdict (blocked needs healthy relays, recovering means they
   * were down) — the store refuses the pairs in both directions, mirroring
   * the #295 discipline. Memory-only, like every Room field (never
   * persisted, never notified). Cleared when the browser fires `online` (the
   * engine then re-judges once), when a peer joins, when direct mode is on
   * (the parked refusal latches nothing), on leave (the record dies with the
   * connection) and by the panic (RF-08) and identity-regeneration (RF-07)
   * sweeps. Optional so Room literals written before the flag existed stay
   * valid.
   */
  netRecovering?: boolean
  /**
   * Issue #295 (R8) — the `turnConfigured` flag the LIBRARY computed on the
   * `peer-connect-failed` error that latched `iceBlocked` (true iff any
   * turn:/turns: URL sits among the room's turnConfig/rtcConfig.iceServers).
   * Plumbed, not inferred; meaningful only while `iceBlocked` stands (the
   * blocked branch reads it to discriminate the guidance). Memory-only, and
   * reset with the latch it belongs to.
   */
  iceTurnConfigured?: boolean
  /**
   * Issue #295 — how many `handshake-failed` errors this room received,
   * WITHOUT latching anything (an identity-handshake failure is a different
   * cause from ICE blocking): the Network tab (task 5) surfaces it as a
   * muted, diagnostics-only count. Like every Room counter it is
   * memory-only, never decrements, and a leave/rejoin starts a fresh room
   * at 0.
   */
  handshakeFailures?: number
  /**
   * Issue #386 (task 3, GAP A) — latched fact that a peer of a DIFFERENT
   * room mode announced itself into this swarm (a valid `presence` `rm`
   * marker that disagrees with this connection's derivation branch — a
   * derivation regression or stale mixed-build shell): the manager ignored
   * the peer at the app layer and this flag drives the one-shot local
   * security banner. Same semantics family as `iceBlocked`/`peerlessHint`:
   * per-feed, latched (the manager latch is one-way — only a fresh join
   * recreates the record without it), memory-only (never persisted, never
   * notified). Optional so Room literals written before the flag existed
   * stay valid.
   */
  modeMismatch?: boolean
  /**
   * Issue #295 (R6/R9) — the room's sampled transport fact, the aggregate
   * over the per-peer link paths (`linkPaths`): all determinable peers
   * direct → 'direct', all relay → 'relay', a mix → 'mixed'; 'unknown' never
   * lands here (the sampler only writes determinable-or-empty samples and
   * the status line renders NOTHING for 'unknown'/absent — honesty over
   * completeness). Fed by the useTransportSample hook's read-only polling
   * (on peer join/leave and a light 10 s cadence while `connected`; the
   * hook calls the roomManager seam, R1). Memory-only, like every Room
   * field (never persisted, never notified); a leave/rejoin starts a fresh
   * room without it. Optional so Room literals written before it existed
   * stay valid.
   */
  linkSummary?: LinkSummary
  /**
   * Issue #295 (R6/R9) — the last read-only transport sample, per Trystero
   * peer id: peerId → 'direct' | 'relay' | 'unknown'. The raw data behind
   * `linkSummary`, kept so the status dot's tooltip can compose the
   * per-peer detail ('2 direct P2P · 1 via TURN', lib/rooms
   * `roomLinkDetail`). Same memory-only per-room semantics as
   * `linkSummary`; refreshed on the same join/leave + cadence triggers.
   * Optional so Room literals written before it existed stay valid.
   */
  linkPaths?: Record<string, LinkPath>
  /**
   * Issue #389 (task 1) — the session-only room topic, folded by the
   * `topic` wire action (`setRoomTopic`): one scalar per room, LAST WRITE
   * WINS — there is no global ordering and no topic authority, any peer's
   * validated update overwrites the standing one. `null` is the explicit
   * CLEARED state; `undefined` means "never set this session" (the header
   * renders both as no topic). Memory-only like every Room field: never
   * persisted (the app store keeps no rooms in localStorage — spec §8.2's
   * sole persistence surface is the `gritos:*` settings/identity keys),
   * never in history gossip (the gossip path replays chat envelopes only),
   * never notified; it dies with the room record on leave/rejoin, so a
   * fresh join starts without a topic — late joiners do NOT receive a
   * standing one (presence-riding sync is out of scope for #389,
   * documented). Optional so Room literals written before the field
   * existed stay valid.
   */
  topic?: string | null
  /**
   * Audit D6 (P2) — how many of this feed's trailing rows were unread the
   * last time this view was OPENED: captured in `setActiveView` the moment
   * BEFORE the badge itself clears (the clearing semantics are untouched —
   * same branch, same write), so the MessageFeed can place the "New
   * messages" divider at the right row while `unread` is already 0.
   * Reopening a fully-read view latches it back to 0 — that is what retires
   * the divider after the user has seen the messages (switch away and back).
   * 0/undefined = nothing was unread at the last open (no divider).
   * Memory-only, like every Room field.
   */
  lastReadCount?: number
}

export interface DmChannel {
  peerId: string
  peerNick: string
  /**
   * M3 additive field (spec §8.1 field names preserved): fingerprint derived
   * from the peer's `keys` action — the crypto-trusted value shown in the
   * DM header for TOFU verification.
   */
  peerFingerprint: string | null
  /** Hard cap of 500 messages, FIFO discard (RF-04). */
  messages: Message[]
  unread: number
  /**
   * Issue #96 — TTL messages removed from this channel by the expiry sweep;
   * feeds the DM separator like the room's `expiredCount` (RF-03 analog).
   */
  expiredCount: number
  /** false once no active room is shared with the peer anymore. */
  available: boolean
  /**
   * M3 additive field: peerId → timestamp of the last DM typing signal
   * (RF-04: DMs inherit typing); expires after 4 s like room typing.
   */
  typing: Record<string, number>
  /**
   * Issue #22 (TOFU): true while the peer's live fingerprint differs from
   * the pinned first-seen one (`gritos:tofu`). Advisory only — messages
   * keep flowing; the header warns and `peerFingerprint` stays pinned.
   */
  keyChanged: boolean
  /**
   * Audit G2 (issue #267) — the peer's pinned fingerprint carries the
   * user's out-of-band verified mark (`gritos:tofu`, same record). Mirrors
   * `isTofuVerified(peerId)` so the header renders from store state; the
   * `keyChanged` warning always outranks it.
   */
  verified: boolean
  /**
   * Issue #93 (spec §12.1), generalized by issue #298 (spec §12.1) — the
   * peer's channel compatibility state, recomputed by the backing swarm's
   * manager on every presence/`ephkeys`/join/leave change: `compatible` while
   * DMs can flow, `legacy` for a connected peer with no capability signal at
   * all (a pre-#93 build that can neither open our dms nor send one), and
   * `formatIncompatible` for a peer whose announced DM format version differs
   * from ours (every DM would die at the §7.3 `v` gate). The composer blocks
   * on the latter two with an explicit hint instead of letting messages
   * vanish silently.
   */
  compat: PeerChannelCompat
  /**
   * Issue #97 (spec §12.2) — additive marker, true ONLY on trackerless
   * manual channels (keyed `manual:<fingerprint>` in `manualDms`): DmList
   * shows the manual marker icon for them (audit I3, §10.10 — formerly the
   * frozen "(no room)" literal). Room-backed channels never set it; the
   * room-DM shapes and behavior are untouched.
   */
  manual?: boolean
  /**
   * Issue #105 (spec §12.5) — additive marker, true ONLY on signal-swarm
   * channels (keyed by the canonical identity fingerprint in `dms`): DmList
   * shows the global marker icon for them (audit I3, §10.10 — formerly the
   * frozen «(global)» literal), the sibling of the manual marker.
   * Room-backed channels never set it (their keys are Trystero peerIds, a
   * disjoint namespace from 32-hex fingerprints).
   */
  global?: boolean
  /**
   * Audit D6 (P2) — the DmChannel twin of `Room.lastReadCount`: how many of
   * this channel's trailing rows were unread the last time the view was
   * OPENED, captured in `setActiveView` BEFORE the badge clears so the feed
   * can place the "New messages" divider (unread-clearing semantics
   * untouched). Reopening a fully-read view latches it back to 0, retiring
   * the divider. 0/undefined = nothing unread at the last open. Memory-only.
   */
  lastReadCount?: number
  /**
   * Issue #405 (task 3) — true only while the peer's LATEST room presence
   * announce carried the contacts-only `dmGate` caps bit (`PeerCaps.dmGate`,
   * the announce-side mirror of the task-2 receiver gate): the composer's
   * cold-target block reads this flag. Mirror of the announce, not a
   * preference: recomputed by the room manager next to `compat`
   * (refreshDmAvailability) — a announce that stops carrying the bit or a
   * peer disconnect clears it to false. Room-backed channels only: the
   * signal-swarm recompute never touches it (its whoami announce carries no
   * bit — the gate never applies there) and manual channels never get it.
   */
  dmGate?: boolean
}

export type ActiveView = { kind: 'room'; id: string } | { kind: 'dm'; peerId: string }
