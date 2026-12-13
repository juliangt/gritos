import {
  MAX_PLAINTEXT_LENGTH,
  MAX_RECEIPT_BATCH,
  BoundedSeenIds,
  parseEnvelope,
  shouldProcess,
  validateReceipt,
  type Envelope,
} from './protocol'
import {
  DRAW_CLEAR_RATE_CAP,
  DRAW_CLEAR_RATE_WINDOW_MS,
  DRAW_LOG_RATE_CAP,
  DRAW_LOG_RATE_WINDOW_MS,
  DRAW_RATE_CAP,
  DRAW_RATE_WINDOW_MS,
  DRAW_REQ_RATE_CAP,
  DRAW_REQ_RATE_WINDOW_MS,
  DRAW_UNDO_RATE_CAP,
  DRAW_UNDO_RATE_WINDOW_MS,
  parseDrawOp,
  parseDrawUndo,
  parseStroke,
  type DrawOp,
  type Stroke,
} from './board'
import {
  base64ToBytes,
  bytesToBase64,
  canonicalFingerprint,
  decryptDm,
  dmHeaderAad,
  getCachedDmKeyV3,
  sealDmEnvelope,
} from '../crypto/dm'
import {
  computeFingerprint,
  identitySigningKey,
  importEcdsaPublicKey,
  type SessionIdentity,
} from '../crypto/identity'
import type { EphemeralSession } from '../crypto/sessionEphemeral'

/**
 * Trackerless 1:1 DM engine — spec.md §12.2 (issue #97): a direct WebRTC
 * DataChannel established by manually exchanging two self-contained invite
 * blobs (copy/paste; no trackers, no signaling server, no relay). Everything
 * above the transport is reused intact from the room path: DM envelopes
 * `v: DM_PROTOCOL_VERSION` sealed with the §9.2 v3 derivation (the
 * identity-bound key agreement of issue #138, dual salt over BOTH
 * fingerprint pairs), ✓/✓✓ receipts, typing flags and the
 * freshness window + dedup of §7.3. The manual peers share no swarm, so the
 * blob exchange plays Trystero's signaling role and this module plays the
 * roomManager role.
 *
 * Blob format (§12.2): `{v, role: 'invite'|'answer', nick?, fp, idKey,
 * ephKey, sdp:{type, sdp}, sig}` JSON → standard base64 (decoding tolerates
 * the whitespace a clipboard adds). Both public keys of the author travel
 * INSIDE the blob — the protocol is closed in two pastes, with no clear-text
 * phase over the data channel. Since issue #152 the blob is also SIGNED:
 * `sig` is the author's identity key signing (ECDSA P-256 over SHA-256, the
 * #93/§12.1 "signing" alternative) the canonical serialization
 * `'gritos/manual-blob-sig/v2' ‖ v ‖ role ‖ idKey ‖ ephKey ‖ sdp` — an
 * on-path tamperer can no longer substitute ONLY the SDP while keeping the
 * real keys and fingerprint (the exact MITM that passed the out-of-band
 * fingerprint check before). The receiver validates BEFORE touching the
 * network: known `v`, role coherent with the SDP type (`invite`⇔offer,
 * `answer`⇔answer), 65-byte keys, the fingerprint RECOMPUTED from the raw
 * identity key, the SDP shape, and the signature verified against the
 * blob's OWN `idKey` imported as an ECDSA public key. Oversized pastes are
 * rejected before any decoding (`MAX_MANUAL_BLOB_CHARS`). There is no
 * legacy-peer degradation (§12.1): the v2 capability is announced by the
 * blob itself.
 *
 * Non-trickle ICE (§12.2): the blob is produced only when candidate
 * gathering completes, guarded by a 5 s timer that emits the current
 * `localDescription` as-is — mDNS host candidates usually resolve fast, and
 * a stale srflx candidate is better than never emitting; there is no
 * signaling channel to receive late candidates through.
 *
 * Architecture rule (§12.2, mirror of the roomManager rule): components
 * never touch WebRTC — `RTCPeerConnection` may only appear in this file.
 * Testability mirrors roomManager too: the constructor sits behind the
 * injectable `setPeerConnectionFactory` seam, so tests drive the engine
 * with a fake peer pair and no real WebRTC. Headless by design: no React,
 * no store — the engine reports through callbacks and exposes the remote
 * fingerprint; the DmChannel wiring is a later phase of the issue.
 */

/**
 * Blob format version (§12.2) — independent of the envelope's `v` (§7.2).
 * v2 (issue #152) adds the `sig` field binding the SDP to the identity key;
 * v1 blobs (unsigned) are rejected by the version gate.
 */
export const MANUAL_BLOB_VERSION = 2

/**
 * Issue #152 — cap on the WHITESPACE-STRIPPED length of a pasted blob,
 * enforced in `parseManualBlob` BEFORE any base64 decode or JSON.parse.
 * Only an attacker benefits from giant pastes: an honest blob is an SDP of
 * 2–4 KB plus the keys/fingerprint/signature packaged JSON→base64, which
 * §12.2 measures at ≈3–6 KB; the cap sits at 2^14 chars — the same "≈3×
 * the honest worst case" convention as the envelope ciphertext cap
 * (MAX_ENCRYPTED_BODY_CHARS) — so a pasted bomb never pays the decode.
 * (It also documents the ceiling for any future QR delivery: it is far
 * above a single QR code, so QR sharing would need chunking — a later
 * decision.)
 */
export const MAX_MANUAL_BLOB_CHARS = 16_384

/** Domain separator hashed under the blob signature (issue #152, §12.2). */
const BLOB_SIGNATURE_DOMAIN = 'gritos/manual-blob-sig/v2'

/** §12.2 — ICE gathering guard: emits the partial SDP when it fires. */
export const ICE_GATHER_GUARD_MS = 5_000

/**
 * §12.2 — establishment guard, the 15 s heuristic of §10.3 (same value as
 * roomManager's ERROR_HEURISTIC_MS; deliberately NOT imported: importing
 * roomManager would drag Trystero and the stores into this module's graph).
 * Armed at the earliest moment establishment can actually progress on each
 * side — role A when the answer is applied, role B when the data channel is
 * announced — so the waits owned by the humans (handing the blob over)
 * carry no clock timeout, only cancellation (§12.2).
 */
export const CONNECT_GUARD_MS = 15_000

/**
 * §7.1 — receiver receipts are batched with this debounce before sending.
 * Same value as roomManager's RECEIPT_DEBOUNCE_MS (not imported, see the
 * CONNECT_GUARD_MS note).
 */
export const RECEIPT_DEBOUNCE_MS = 300

/** Uncompressed ECDH P-256 public key: 0x04 ‖ X ‖ Y = 65 bytes (§9.1). */
export const RAW_PUBLIC_KEY_LENGTH = 65

/** Data channel label; carries JSON text frames only (§12.2). */
const DATA_CHANNEL_LABEL = 'gritos-dm'

/**
 * Issue #300 (task 3) — the fixed budget key of the draw frames' rolling
 * caps: the channel is 1:1 (one peer per engine), so one key is the whole
 * key space; the map shape keeps roomManager's `consumeRollingBudget`
 * rolling semantics without importing it (the CONNECT_GUARD_MS
 * deliberately-not-imported reasoning).
 */
const MANUAL_DRAW_BUDGET_KEY = 'remote-peer'

/**
 * The rolling-budget discipline of every receive-path cap (the roomManager
 * `consumeRollingBudget` mold, deliberately local — importing roomManager
 * would drag Trystero and the stores into this module's graph): `cap`
 * timestamps per key inside the rolling `windowMs`, sliding; true when a
 * slot was consumed.
 */
function consumeRollingBudgetLocal(
  times: Map<string, number[]>,
  key: string,
  cap: number,
  windowMs: number,
): boolean {
  const now = Date.now()
  const windowStart = now - windowMs
  const recent = (times.get(key) ?? []).filter((ts) => ts > windowStart)
  if (recent.length >= cap) {
    times.set(key, recent)
    return false
  }
  recent.push(now)
  times.set(key, recent)
  return true
}

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

/** Why `parseManualBlob` rejected a blob (§12.2 validation order). */
export type ManualBlobErrorReason =
  | 'encoding' // not base64 / not JSON / not an object, or over the paste cap
  | 'version' // unknown `v`
  | 'role' // unknown role, or incoherent with the SDP type
  | 'keys' // idKey/ephKey missing, malformed or not exactly 65 bytes
  | 'fingerprint' // `fp` does not match SHA-256(idKey) — corrupt or tampered
  | 'sdp' // missing/malformed SDP shape
  | 'signature' // `sig` missing/invalid or failing verification (issue #152)

export class ManualBlobError extends Error {
  readonly reason: ManualBlobErrorReason

  constructor(reason: ManualBlobErrorReason, message: string) {
    super(message)
    this.name = 'ManualBlobError'
    this.reason = reason
  }
}

/** Why the engine refused an operation (state machine + guards + sends). */
export type ManualPeerErrorCode =
  | 'illegal-transition' // the pasted blob or action does not fit the state
  | 'bad-blob' // a blob was pasted into the wrong role slot
  | 'fingerprint-mismatch' // §12.2: explicit reject, never a silent channel
  | 'connect-timeout' // the 15 s establishment guard fired
  | 'not-connected' // nothing is ever sent before `connected` (DTLS + E2EE)
  | 'too-long' // above the 4000-char protocol limit (§7.3)

export class ManualPeerError extends Error {
  readonly code: ManualPeerErrorCode

  constructor(code: ManualPeerErrorCode, message: string) {
    super(message)
    this.name = 'ManualPeerError'
    this.code = code
  }
}

// ---------------------------------------------------------------------------
// Blob encode / decode (pure, §12.2)
// ---------------------------------------------------------------------------

export type ManualBlobRole = 'invite' | 'answer'

/**
 * The decoded, fully validated blob. `fingerprint` and `ephFingerprint` are
 * RECOMPUTED from the raw keys — never read from the wire (the blob carries
 * no ephemeral fingerprint at all).
 */
export interface ParsedManualBlob {
  role: ManualBlobRole
  /** Display nickname from the blob; advisory, never verified (§12.2). */
  nick: string
  /** Identity fingerprint, display form, recomputed from `idKey`. */
  fingerprint: string
  /** Raw 65-byte identity public key (§9.1). */
  idKey: Uint8Array
  /** Raw 65-byte session-ephemeral public key (§9.2). */
  ephKey: Uint8Array
  /** Fingerprint recomputed from `ephKey` — feeds the v3 derivation only. */
  ephFingerprint: string
  sdp: { type: 'offer' | 'answer'; sdp: string }
}

interface RawManualBlob {
  v?: unknown
  role?: unknown
  nick?: unknown
  fp?: unknown
  idKey?: unknown
  ephKey?: unknown
  sdp?: unknown
  sig?: unknown
}

/** Everything a blob carries besides its role. */
export interface ManualBlobFields {
  nick?: string
  fingerprint: string
  idKey: Uint8Array
  ephKey: Uint8Array
  sdp: { type: 'offer' | 'answer'; sdp: string }
  /** Issue #152 — ECDSA signature over the canonical blob payload. */
  signature: Uint8Array
}

/**
 * The exact byte sequence a blob's `sig` covers (issue #152): the domain
 * separator, then `v ‖ role ‖ idKey ‖ ephKey ‖ sdp` — the identity key
 * binds the SDP to itself. Unambiguous without length prefixes: the keys
 * are fixed 65-byte values, `role`/`v` are a fixed vocabulary and small
 * integers, and the verifier feeds the SDP EXACTLY as the blob carries it
 * (the canonical form of an SDP is its own byte text — any whitespace
 * normalization would change the description a peer applies).
 */
function manualBlobSignedPayload(fields: {
  role: ManualBlobRole
  idKey: Uint8Array
  ephKey: Uint8Array
  sdp: string
}): Uint8Array {
  const encoder = new TextEncoder()
  return new Uint8Array([
    ...encoder.encode(BLOB_SIGNATURE_DOMAIN),
    ...encoder.encode(String(MANUAL_BLOB_VERSION)),
    ...encoder.encode(fields.role),
    ...fields.idKey,
    ...fields.ephKey,
    ...encoder.encode(fields.sdp),
  ])
}

/**
 * Signs a blob's canonical payload with `signingKey` — the author's IDENTITY
 * key imported for ECDSA (`identitySigningKey`, issue #152). Returns the raw
 * 64-byte IEEE P1363 signature (r ‖ s). Exported because the engine is not
 * the only honest writer: tests (and any future offline tooling) craft
 * blobs through the same signing path, never by hand.
 */
export async function signManualBlob(
  signingKey: CryptoKey,
  fields: Parameters<typeof manualBlobSignedPayload>[0],
): Promise<Uint8Array> {
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    manualBlobSignedPayload(fields) as BufferSource,
  )
  return new Uint8Array(signature)
}

/**
 * Shared wire encoding (§12.2): the fields JSON-serialized (UTF-8 safe —
 * the nickname may be non-ASCII) and standard-base64'd. `createInviteBlob`
 * and `createAnswerBlob` are the only writers.
 */
function encodeManualBlob(role: ManualBlobRole, fields: ManualBlobFields): string {
  const wire: Record<string, unknown> = {
    v: MANUAL_BLOB_VERSION,
    role,
    fp: fields.fingerprint,
    idKey: bytesToBase64(fields.idKey),
    ephKey: bytesToBase64(fields.ephKey),
    sdp: { type: fields.sdp.type, sdp: fields.sdp.sdp },
    // Issue #152 — the signature rides inside the blob, computed over the
    // canonical payload of these exact fields.
    sig: bytesToBase64(fields.signature),
  }
  if (fields.nick !== undefined) wire.nick = fields.nick
  return bytesToBase64(new TextEncoder().encode(JSON.stringify(wire)))
}

/** Role A's blob: a signed offer plus both public keys (§12.2). Pure. */
export function createInviteBlob(fields: ManualBlobFields): string {
  return encodeManualBlob('invite', fields)
}

/** Role B's blob: a signed answer plus both public keys (§12.2). Pure. */
export function createAnswerBlob(fields: ManualBlobFields): string {
  return encodeManualBlob('answer', fields)
}

function decodeRawKey(value: unknown, field: string): Uint8Array {
  if (typeof value !== 'string' || value === '') {
    throw new ManualBlobError('keys', `Missing or malformed key: ${field}`)
  }
  let bytes: Uint8Array
  try {
    bytes = base64ToBytes(value)
  } catch {
    throw new ManualBlobError('keys', `Key with invalid base64: ${field}`)
  }
  if (bytes.length !== RAW_PUBLIC_KEY_LENGTH) {
    throw new ManualBlobError('keys', `Key with the wrong length: ${field}`)
  }
  return bytes
}

/**
 * Full validation of a pasted blob, BEFORE any network touch (§12.2): the
 * order below is the spec's — paste cap, encoding, version, role coherence,
 * keys, fingerprint recomputation, SDP shape, signature (issue #152).
 * Rejects with `ManualBlobError`. Async because the fingerprint check is a
 * SHA-256 and the signature an ECDSA verification, both over Web Crypto.
 */
export async function parseManualBlob(text: string): Promise<ParsedManualBlob> {
  // Issue #152 — the paste cap fires BEFORE any decode work: a bomb never
  // pays the atob/JSON.parse. Whitespace is stripped first (the clipboard
  // tolerance below) so the honest measure is the wire length.
  const compact = text.replace(/\s+/g, '')
  if (compact.length > MAX_MANUAL_BLOB_CHARS) {
    throw new ManualBlobError(
      'encoding',
      `The paste exceeds the limit of ${MAX_MANUAL_BLOB_CHARS} characters`,
    )
  }

  let raw: RawManualBlob
  try {
    // Clipboard whitespace and line wraps are tolerated (§12.2).
    const json = new TextDecoder().decode(base64ToBytes(compact))
    const parsed: unknown = JSON.parse(json)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new ManualBlobError('encoding', 'The blob is not a JSON object')
    }
    raw = parsed as RawManualBlob
  } catch (error) {
    if (error instanceof ManualBlobError) throw error
    throw new ManualBlobError('encoding', 'The blob is not valid base64/JSON')
  }

  if (raw.v !== MANUAL_BLOB_VERSION) {
    throw new ManualBlobError('version', `Unknown blob version: ${String(raw.v)}`)
  }
  if (raw.role !== 'invite' && raw.role !== 'answer') {
    throw new ManualBlobError('role', `Unknown blob role: ${String(raw.role)}`)
  }
  const role: ManualBlobRole = raw.role

  const idKey = decodeRawKey(raw.idKey, 'idKey')
  const ephKey = decodeRawKey(raw.ephKey, 'ephKey')

  // §12.2 — the anchor check: the claimed fingerprint must match the one
  // recomputed from the raw identity key, compared in canonical form so the
  // display spacing/case of the paste is irrelevant. The recomputed display
  // value is what the engine exposes downstream.
  const recomputed = await computeFingerprint(idKey)
  if (
    typeof raw.fp !== 'string' ||
    canonicalFingerprint(raw.fp) !== canonicalFingerprint(recomputed)
  ) {
    throw new ManualBlobError('fingerprint', 'The fingerprint does not match the identity key')
  }

  // Role ⇔ SDP type coherence (§12.2: invite⇔offer, answer⇔answer).
  const sdp = raw.sdp as Partial<{ type: unknown; sdp: unknown }> | null | undefined
  const expectedType = role === 'invite' ? 'offer' : 'answer'
  if (
    typeof sdp !== 'object' ||
    sdp === null ||
    sdp.type !== expectedType ||
    typeof sdp.sdp !== 'string' ||
    sdp.sdp === ''
  ) {
    throw new ManualBlobError('role', `The SDP is not coherent with the role ${role}`)
  }
  const description = sdp.sdp

  // Issue #152 — the SDP→identity binding: the blob's `sig` must verify
  // (ECDSA P-256/SHA-256) against ITS OWN `idKey` imported as an ECDSA
  // public key, over the canonical payload of these exact fields. A
  // substituted SDP, key, role or version breaks the signature — the
  // fingerprint check alone passed such blobs before this. A missing,
  // malformed or failing signature rejects the whole blob.
  const verifyKey = await importEcdsaPublicKey(idKey)
  let signature: Uint8Array
  try {
    if (typeof raw.sig !== 'string' || raw.sig === '') {
      throw new Error('missing')
    }
    signature = base64ToBytes(raw.sig)
  } catch {
    throw new ManualBlobError('signature', 'The blob is missing a valid signature')
  }
  let verified = false
  try {
    verified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      signature as BufferSource,
      manualBlobSignedPayload({ role, idKey, ephKey, sdp: description }) as BufferSource,
    )
  } catch {
    verified = false
  }
  if (!verified) {
    throw new ManualBlobError(
      'signature',
      'The blob signature does not match its keys and connection data',
    )
  }

  const ephFingerprint = await computeFingerprint(ephKey)
  return {
    role,
    nick: typeof raw.nick === 'string' ? raw.nick : '',
    fingerprint: recomputed,
    idKey,
    ephKey,
    ephFingerprint,
    sdp: { type: expectedType, sdp: description },
  }
}

// ---------------------------------------------------------------------------
// Connection factory seam (mirror of setJoinRoomFactory)
// ---------------------------------------------------------------------------

/**
 * Factory signature: receives the RTCConfiguration the engine resolved from
 * its `iceServers` option (undefined = browser defaults, mirroring the room
 * path where an empty user list never replaces Trystero's defaults).
 */
export type PeerConnectionFactory = (config: RTCConfiguration | undefined) => RTCPeerConnection

function defaultPeerConnectionFactory(config: RTCConfiguration | undefined): RTCPeerConnection {
  return new RTCPeerConnection(config)
}

let peerConnectionImpl: PeerConnectionFactory = defaultPeerConnectionFactory

/**
 * Dependency-injection seam: replaces the RTCPeerConnection constructor so
 * tests (and only tests) drive the engine with a fake peer pair. null
 * restores the real implementation.
 */
export function setPeerConnectionFactory(factory: PeerConnectionFactory | null): void {
  peerConnectionImpl = factory ?? defaultPeerConnectionFactory
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/**
 * States exactly as §12.2 — role A (invite): `idle → invite-ready →
 * answer-pasted → connected`; role B (answer): `idle → invite-pasted →
 * answer-ready → connected`. Terminal states: `failed` (a machine guard
 * fired), `disconnected` (the link dropped after connecting — the «El par
 * se ha desconectado» state; history is the store's concern), `closed`
 * (`cancel()`/`dispose()`). Blobs are single-use and reconnection always
 * needs a fresh blob exchange, so every terminal state means: new engine
 * instance for a new exchange.
 */
export type ManualPeerState =
  | 'idle'
  | 'invite-ready'
  | 'answer-pasted'
  | 'invite-pasted'
  | 'answer-ready'
  | 'connected'
  | 'failed'
  | 'disconnected'
  | 'closed'

/** Callbacks the engine reports through; the store/UI wiring is phase 3. */
export interface ManualPeerCallbacks {
  /** Every state transition; `error` carries the guard failure detail. */
  onStateChange?: (state: ManualPeerState, error?: ManualPeerError) => void
  /** A DM opened and decrypted: the wire envelope plus its plaintext. */
  onDmMessage?: (envelope: Envelope, text: string) => void
  /** The peer's typing flag (same semantics as room DM typing, §7.1). */
  onTyping?: (on: boolean) => void
  /** The peer's ✓✓ receipt batch (§7.1 validated `ids`). */
  onReceipt?: (ids: string[]) => void
  /**
   * Issue #300 (task 3) — one validated board op from the peer's `draw`
   * frame (post-parser, post-cap; the manager folds it into the keyed
   * board). Includes `draw-req` — the manager answers it from its board
   * through `sendDrawLogBatches`.
   */
  onDrawOp?: (op: DrawOp) => void
}

export interface ManualPeerEngineOptions {
  role: ManualBlobRole
  /** §9.1 identity: the TOFU anchor — announces `idKey`/`fp` in the blob. */
  session: SessionIdentity
  /** §9.2 session-ephemeral pair — announces `ephKey`, holds the ECDH key. */
  ephemeral: EphemeralSession
  callbacks?: ManualPeerCallbacks
  /**
   * User-configured ICE servers (settings); empty/undefined keeps the
   * browser defaults. The caller passes them — the engine never reads the
   * settings store (headless, no store imports).
   */
  iceServers?: RTCIceServer[]
  /** Guard overrides — tests only; defaults are the exported constants. */
  iceGatherGuardMs?: number
  connectGuardMs?: number
}

/**
 * One manual DM exchange. Owns exactly one RTCPeerConnection and one data
 * channel; speaks the §12.2 wire framing — JSON text frames, one message
 * per frame: `{"action": "dm"|"typing"|"receipt"|"draw", "payload": …}`.
 * Issue #300 (task 3, spec §12.7) adds the ONE additive `'draw'` frame: its
 * payload is the board module's `DrawOp` union itself (the `kind`
 * discriminant rides the payload — the substitute for the Trystero action
 * names the swarms use), validated by `parseDrawOp` — the SAME pure parsers
 * as every other transport, drop-whole on any violation, never disturbing
 * the `dm`/`typing`/`receipt` routing around it. There is no mute gate on
 * this path (documented limitation: manual peers are explicit blob
 * accepts — no mute list exists for them), so the rolling receive caps and
 * the 1:1 authenticated channel are the whole reception policy.
 *
 * Addressing without a Trystero peerId: envelope `from`/`to` carry the
 * canonical identity fingerprints (the channel is keyed by fingerprint per
 * §12.2), so the receive path filters foreign `to` values exactly like the
 * room path's `filterDmForSelf`.
 */
export class ManualPeerEngine {
  readonly role: ManualBlobRole
  private readonly session: SessionIdentity
  private readonly ephemeral: EphemeralSession
  private readonly callbacks: ManualPeerCallbacks
  private readonly iceServers: RTCIceServer[]
  private readonly iceGatherGuardMs: number
  private readonly connectGuardMs: number

  private state: ManualPeerState = 'idle'
  private pc: RTCPeerConnection | null = null
  private channel: RTCDataChannel | null = null
  private remote: ParsedManualBlob | null = null
  private keyPromise: Promise<CryptoKey> | null = null
  /** §7.3 dedup window of the manual path — same cap as the room routes. */
  private readonly seenIds = new BoundedSeenIds()
  /**
   * Issue #300 (task 3) — the draw frames' rolling receive budgets (one per
   * action, the SAME figures as the room/signal engines; the channel is 1:1
   * so one peer is the whole key space — the map-plus-constant-key shape
   * keeps the roomManager discipline's exact rolling semantics without
   * importing it, the CONNECT_GUARD_MS not-imported reasoning).
   */
  private readonly drawTimes = new Map<string, number[]>()
  private readonly drawReqTimes = new Map<string, number[]>()
  private readonly drawLogTimes = new Map<string, number[]>()
  private readonly drawUndoTimes = new Map<string, number[]>()
  private readonly drawClearTimes = new Map<string, number[]>()
  private pendingReceipts: string[] = []
  private receiptTimer: ReturnType<typeof setTimeout> | null = null
  private gatherTimer: ReturnType<typeof setTimeout> | null = null
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  /** Rejector of an in-flight `waitForLocalDescription` — cancel()/dispose(). */
  private gatherAbort: ((error: ManualPeerError) => void) | null = null

  constructor(options: ManualPeerEngineOptions) {
    this.role = options.role
    this.session = options.session
    this.ephemeral = options.ephemeral
    this.callbacks = options.callbacks ?? {}
    this.iceServers = options.iceServers ?? []
    this.iceGatherGuardMs = options.iceGatherGuardMs ?? ICE_GATHER_GUARD_MS
    this.connectGuardMs = options.connectGuardMs ?? CONNECT_GUARD_MS
  }

  /** Current state of the §12.2 machine. */
  get currentState(): ManualPeerState {
    return this.state
  }

  /**
   * The peer's identity fingerprint (display form, recomputed from its raw
   * key), or null before a peer blob has been validated. This is what the
   * UI phase displays and what TOFU pins under `manual:` (§12.2) — the
   * ephemeral fingerprint is never displayed (§12.1).
   */
  get remoteFingerprint(): string | null {
    return this.remote?.fingerprint ?? null
  }

  /** Advisory nickname from the peer's blob; never verified (§12.2). */
  get remoteNick(): string | null {
    return this.remote?.nick ?? null
  }

  // -- Role A (invite): idle → invite-ready ---------------------------------

  /**
   * Creates the offer and produces the invite blob (§12.2). Resolves with
   * the base64 blob only after candidate gathering completes (or the 5 s
   * guard emits the partial SDP). Illegal from any state but `idle`; the
   * PC/channel of a previous exchange never survive a terminal state (new
   * engine required), so `idle` here means a pristine one.
   */
  async createInvite(): Promise<string> {
    if (this.role !== 'invite') {
      throw new ManualPeerError('illegal-transition', 'Only the "invite" role creates invitations')
    }
    this.assertState('idle')
    const pc = this.createPeerConnection()
    this.attachChannel(pc.createDataChannel(DATA_CHANNEL_LABEL))
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    const description = await this.waitForLocalDescription(pc)
    this.assertNotTerminal()
    // Issue #152 — the identity key signs the blob (SDP bound to the keys).
    const signingKey = await identitySigningKey(this.session.keypair.privateKey)
    const blob = createInviteBlob({
      nick: this.session.identity.nickname,
      fingerprint: this.session.identity.fingerprint,
      idKey: this.session.rawPublicKey,
      ephKey: this.ephemeral.rawPublicKey,
      sdp: { type: description.type as 'offer', sdp: description.sdp },
      signature: await signManualBlob(signingKey, {
        role: 'invite',
        idKey: this.session.rawPublicKey,
        ephKey: this.ephemeral.rawPublicKey,
        sdp: description.sdp,
      }),
    })
    this.enter('invite-ready')
    return blob
  }

  /**
   * Validates and applies B's answer: `invite-ready → answer-pasted`.
   * Rejections (bad blob, foreign answer, fingerprint mismatch) throw and
   * LEAVE the state at `invite-ready` with the PC untouched — the paste can
   * be corrected and retried; the machine only moves to `failed` on its own
   * guard timeouts. `expectedPeerFingerprint` (optional) is the out-of-band
   * comparison anchor: a mismatching answer is rejected with an explicit
   * error and never opens a channel (§12.2).
   */
  async acceptAnswer(text: string, options?: { expectedPeerFingerprint?: string }): Promise<void> {
    if (this.role !== 'invite') {
      throw new ManualPeerError('illegal-transition', 'Only the "invite" role accepts answers')
    }
    this.assertState('invite-ready')
    const parsed = await this.parsePeerBlob(text, 'answer')
    if (
      options?.expectedPeerFingerprint !== undefined &&
      canonicalFingerprint(options.expectedPeerFingerprint) !==
        canonicalFingerprint(parsed.fingerprint)
    ) {
      throw new ManualPeerError(
        'fingerprint-mismatch',
        'The answer’s fingerprint does not match the expected one',
      )
    }
    this.remote = parsed
    const pc = this.requirePeerConnection()
    await pc.setRemoteDescription({ type: parsed.sdp.type, sdp: parsed.sdp.sdp })
    this.assertNotTerminal()
    this.deriveSharedKey(parsed)
    this.enter('answer-pasted')
    this.armConnectGuard()
  }

  // -- Role B (answer): idle → invite-pasted → answer-ready -----------------

  /**
   * Validates A's invite, applies it and produces the answer blob:
   * `idle → invite-pasted → answer-ready`. Resolves with the base64 blob
   * after gathering completes (same 5 s guard). Rejections leave the state
   * at `idle` with no PC created — the paste can be corrected and retried.
   * `expectedPeerFingerprint` (optional, issue #152) mirrors acceptAnswer's
   * out-of-band comparison anchor: a mismatching invite is rejected with an
   * explicit error BEFORE any PC is created (§12.2).
   */
  async acceptInvite(
    text: string,
    options?: { expectedPeerFingerprint?: string },
  ): Promise<string> {
    if (this.role !== 'answer') {
      throw new ManualPeerError('illegal-transition', 'Only the "answer" role accepts invitations')
    }
    this.assertState('idle')
    const parsed = await this.parsePeerBlob(text, 'invite')
    if (
      options?.expectedPeerFingerprint !== undefined &&
      canonicalFingerprint(options.expectedPeerFingerprint) !==
        canonicalFingerprint(parsed.fingerprint)
    ) {
      throw new ManualPeerError(
        'fingerprint-mismatch',
        'The invite’s fingerprint does not match the expected one',
      )
    }
    this.remote = parsed
    const pc = this.createPeerConnection()
    await pc.setRemoteDescription({ type: parsed.sdp.type, sdp: parsed.sdp.sdp })
    this.assertNotTerminal()
    this.deriveSharedKey(parsed)
    this.enter('invite-pasted')
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    const description = await this.waitForLocalDescription(pc)
    this.assertNotTerminal()
    // Issue #152 — the identity key signs the blob (SDP bound to the keys).
    const signingKey = await identitySigningKey(this.session.keypair.privateKey)
    const blob = createAnswerBlob({
      nick: this.session.identity.nickname,
      fingerprint: this.session.identity.fingerprint,
      idKey: this.session.rawPublicKey,
      ephKey: this.ephemeral.rawPublicKey,
      sdp: { type: description.type as 'answer', sdp: description.sdp },
      signature: await signManualBlob(signingKey, {
        role: 'answer',
        idKey: this.session.rawPublicKey,
        ephKey: this.ephemeral.rawPublicKey,
        sdp: description.sdp,
      }),
    })
    this.enter('answer-ready')
    return blob
  }

  // -- Connected-channel surface ---------------------------------------------

  /**
   * Seals `text` with the v3 key (same derivation as the room path, cached
   * in the shared session cache) into a v4 envelope whose ENTIRE header is
   * authenticated (`sealDmEnvelope`, issue #152 — an on-path party cannot
   * alter `id`/`ts`/`ttl`/`to`/`nick` undetectably) and sends the `dm`
   * frame. THROWS before `connected` or above the 4000-char limit — a
   * single-use manual channel has no §10.3 queue to hide behind (deliberate
   * deviation from rooms). Returns the wire envelope so the caller can echo
   * it as its own message.
   *
   * Issue #388 (task 4) — the optional `reply` fields stamp the v4 header
   * through sealDmEnvelope's field pass-through (the ttl mold; the AAD
   * deliberately excludes the quote decoration, see DmSealFields).
   */
  async sendDm(
    text: string,
    ttl?: number,
    reply?: { replyTo?: string; replyExcerpt?: string; replyAuthor?: string },
  ): Promise<Envelope> {
    this.assertConnected()
    if (text.length > MAX_PLAINTEXT_LENGTH) {
      throw new ManualPeerError(
        'too-long',
        `The message exceeds the limit of ${MAX_PLAINTEXT_LENGTH} characters`,
      )
    }
    const key = await this.requireKey()
    const envelope = await sealDmEnvelope(
      key,
      {
        from: this.selfId(),
        nick: this.session.identity.nickname,
        to: this.remoteId(),
        ...(ttl !== undefined ? { ttl } : {}),
        ...(reply?.replyTo !== undefined ? { replyTo: reply.replyTo } : {}),
        ...(reply?.replyExcerpt !== undefined ? { replyExcerpt: reply.replyExcerpt } : {}),
        ...(reply?.replyAuthor !== undefined ? { replyAuthor: reply.replyAuthor } : {}),
      },
      text,
    )
    this.sendFrame('dm', envelope)
    return envelope
  }

  /**
   * §7.1 DM typing (every typing on this channel is a DM typing). Best
   * effort: silently ignored while not connected, never queued.
   */
  sendTyping(on: boolean): void {
    if (this.state !== 'connected') return
    this.sendFrame('typing', { on, dm: true })
  }

  // -- Board surface (issue #300, task 3, spec §12.7) ------------------------

  /**
   * Sends one LOCAL board op as the additive `draw` frame (payload = the
   * `DrawOp` union with its `kind` discriminant). The stroke/ids pass the
   * SAME pure parsers as the receive path (one validation gate both
   * directions — an invalid op is refused, false); `draw-req`/`draw-log`
   * are protocol-internal and refuse (the catch-up has its own methods).
   * False before `connected` — a single-use manual channel has no §10.3
   * queue to hide behind (the sendDm deviation, applied verbatim). The
   * caller folds the op into its own board state; the engine is
   * transport-only (stateless board).
   */
  sendDrawOp(op: DrawOp): boolean {
    switch (op.kind) {
      case 'draw': {
        const stroke = parseStroke(op.stroke)
        if (stroke === null) return false
        return this.sendDrawFrame({ kind: 'draw', stroke })
      }
      case 'draw-undo': {
        const ids = parseDrawUndo({ ids: op.ids })
        if (ids === null) return false
        return this.sendDrawFrame({ kind: 'draw-undo', ids })
      }
      case 'draw-clear':
        return this.sendDrawFrame({ kind: 'draw-clear' })
      case 'draw-req':
      case 'draw-log':
        return false
    }
  }

  /**
   * Sends the catch-up ask `{kind: 'draw-req'}` (the board-open ask; the
   * RECEIVE side is capped at DRAW_REQ_RATE_CAP/min, so honest callers
   * pace their asks by the same figure). False before `connected`.
   */
  sendDrawRequest(): boolean {
    return this.sendDrawFrame({ kind: 'draw-req' })
  }

  /**
   * Sends pre-cut `draw-log` batches (the caller packs them with
   * `takeLogBatches` — ≤ 24 strokes and ≤ 48 KiB measured each, ≤ 6 per
   * answer), one `draw` frame per batch: single DataChannel messages, so a
   * batch IS a frame and the answer is ≤ 6 frames. Returns how many frames
   * went out (0 before `connected`).
   */
  sendDrawLogBatches(batches: readonly Stroke[][]): number {
    let sent = 0
    for (const batch of batches) {
      if (this.sendDrawFrame({ kind: 'draw-log', batch })) sent += 1
    }
    return sent
  }

  /** One `draw` frame dispatch; false before `connected` or on a dead channel. */
  private sendDrawFrame(payload: DrawOp): boolean {
    if (this.state !== 'connected') return false
    const channel = this.channel
    if (channel === null || channel.readyState !== 'open') return false
    try {
      channel.send(JSON.stringify({ action: 'draw', payload }))
      return true
    } catch {
      // Channel closed mid-flight (peer dropped): best-effort send policy.
      return false
    }
  }

  /**
   * Receive path of the `draw` frame (issue #300): the per-action rolling
   * cap first (the flood cannot even pay the parse), then `parseDrawOp`
   * (the SAME pure parsers, drop-whole — an invalid frame is silently
   * discarded and the `dm`/`typing`/`receipt` routing around it is
   * untouched), then the validated op reaches the manager through
   * `onDrawOp`. No mute gate exists on this path (documented: manual peers
   * are explicit accepts — the caps and the 1:1 authenticated channel are
   * the whole policy).
   */
  private handleDrawFrame(payload: unknown): void {
    const kind = (payload as { kind?: unknown } | null)?.kind
    const budget =
      kind === 'draw-req'
        ? { map: this.drawReqTimes, cap: DRAW_REQ_RATE_CAP, windowMs: DRAW_REQ_RATE_WINDOW_MS }
        : kind === 'draw-log'
          ? { map: this.drawLogTimes, cap: DRAW_LOG_RATE_CAP, windowMs: DRAW_LOG_RATE_WINDOW_MS }
          : kind === 'draw-undo'
            ? { map: this.drawUndoTimes, cap: DRAW_UNDO_RATE_CAP, windowMs: DRAW_UNDO_RATE_WINDOW_MS }
            : kind === 'draw-clear'
              ? { map: this.drawClearTimes, cap: DRAW_CLEAR_RATE_CAP, windowMs: DRAW_CLEAR_RATE_WINDOW_MS }
              : { map: this.drawTimes, cap: DRAW_RATE_CAP, windowMs: DRAW_RATE_WINDOW_MS }
    if (!consumeRollingBudgetLocal(budget.map, MANUAL_DRAW_BUDGET_KEY, budget.cap, budget.windowMs)) {
      return
    }
    const op = parseDrawOp(payload)
    if (op === null) return
    this.callbacks.onDrawOp?.(op)
  }

  // -- Teardown ---------------------------------------------------------------

  /**
   * Cancels from any waiting state (§12.2): closes the PC and channel,
   * frees every timer and lands on the terminal `closed`. Idempotent.
   */
  cancel(): void {
    this.teardown('closed')
  }

  /**
   * Full teardown — same mechanics as `cancel()` (they are the same
   * terminal path; the UI phase may call this on unmount or on identity
   * regeneration, RF-07). Idempotent.
   */
  dispose(): void {
    this.teardown('closed')
  }

  // -- Internals ---------------------------------------------------------------

  private selfId(): string {
    return canonicalFingerprint(this.session.identity.fingerprint)
  }

  private remoteId(): string {
    const remote = this.remote
    if (remote === null) throw new ManualPeerError('not-connected', 'No validated peer')
    return canonicalFingerprint(remote.fingerprint)
  }

  private assertState(expected: ManualPeerState): void {
    if (this.state !== expected) {
      throw new ManualPeerError(
        'illegal-transition',
        `Expected state "${expected}", got "${this.state}"`,
      )
    }
  }

  /**
   * Post-await guard for the handshake methods: cancel()/dispose() may run
   * while an await is in flight, and the continuation must never clobber a
   * terminal state (a cancelled session stays cancelled).
   */
  private assertNotTerminal(): void {
    if (this.state === 'failed' || this.state === 'disconnected' || this.state === 'closed') {
      throw new ManualPeerError(
        'illegal-transition',
        `The session already ended in "${this.state}"`,
      )
    }
  }

  private assertConnected(): void {
    if (this.state !== 'connected' || this.channel?.readyState !== 'open') {
      throw new ManualPeerError('not-connected', 'The manual channel is not connected')
    }
  }

  private enter(state: ManualPeerState, error?: ManualPeerError): void {
    this.state = state
    this.callbacks.onStateChange?.(state, error)
  }

  private createPeerConnection(): RTCPeerConnection {
    // Non-empty user list replaces the browser defaults (room-path rule,
    // RF-07); copies keep the caller's array untouched.
    const config =
      this.iceServers.length > 0
        ? { iceServers: this.iceServers.map((s) => ({ ...s })) }
        : undefined
    const pc = peerConnectionImpl(config)
    pc.oniceconnectionstatechange = () => this.handleIceStateChange(pc)
    pc.onconnectionstatechange = () => this.handleConnectionStateChange(pc)
    if (this.role === 'answer') {
      pc.ondatachannel = (event) => this.attachChannel(event.channel)
    }
    this.pc = pc
    return pc
  }

  private requirePeerConnection(): RTCPeerConnection {
    const pc = this.pc
    if (pc === null) throw new ManualPeerError('illegal-transition', 'No active connection')
    return pc
  }

  private attachChannel(channel: RTCDataChannel): void {
    this.channel = channel
    channel.onopen = () => this.handleChannelOpen()
    channel.onclose = () => this.handleChannelClosed()
    channel.onmessage = (event) => this.handleFrame(event.data)
  }

  /**
   * Non-trickle ICE (§12.2): resolves with the final `localDescription`
   * once gathering completes, or with the partial one when the 5 s guard
   * fires (documented above — mDNS candidates usually resolve fast, and an
   * incomplete srflx set beats never emitting a blob).
   */
  private waitForLocalDescription(pc: RTCPeerConnection): Promise<RTCSessionDescription> {
    if (pc.iceGatheringState === 'complete') return Promise.resolve(pc.localDescription!)
    return new Promise((resolve, reject) => {
      const finish = (description: RTCSessionDescription): void => {
        if (this.gatherTimer !== null) {
          clearTimeout(this.gatherTimer)
          this.gatherTimer = null
        }
        pc.onicegatheringstatechange = null
        this.gatherAbort = null
        resolve(description)
      }
      this.gatherAbort = reject
      this.gatherTimer = setTimeout(() => {
        this.gatherTimer = null
        finish(pc.localDescription!)
      }, this.iceGatherGuardMs)
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') finish(pc.localDescription!)
      }
    })
  }

  /**
   * The 15 s establishment guard (§12.2, §10.3 heuristic). Armed at the
   * earliest moment establishment can progress: A applies the answer, B
   * receives the data channel announce. The human waits (handing the blob
   * over) never arm it — they have cancellation only.
   */
  private armConnectGuard(): void {
    if (this.connectTimer !== null) return
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null
      if (
        this.state === 'answer-pasted' ||
        this.state === 'invite-pasted' ||
        this.state === 'answer-ready'
      ) {
        this.teardown(
          'failed',
          new ManualPeerError('connect-timeout', 'The connection was not established in time'),
        )
      }
    }, this.connectGuardMs)
  }

  private disarmConnectGuard(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
  }

  private handleChannelOpen(): void {
    this.disarmConnectGuard()
    if (
      this.state === 'answer-pasted' ||
      this.state === 'invite-pasted' ||
      this.state === 'answer-ready'
    ) {
      this.enter('connected')
    }
  }

  /** §12.2 — a drop after connecting lands on «The peer has disconnected». */
  private handleChannelClosed(): void {
    if (this.state === 'connected') {
      this.teardown('disconnected')
    }
  }

  private handleIceStateChange(pc: RTCPeerConnection): void {
    if (
      this.state === 'connected' &&
      (pc.iceConnectionState === 'failed' ||
        pc.iceConnectionState === 'disconnected' ||
        pc.iceConnectionState === 'closed')
    ) {
      this.teardown('disconnected')
    } else if (
      this.role === 'answer' &&
      (this.state === 'invite-pasted' || this.state === 'answer-ready') &&
      pc.iceConnectionState !== 'new'
    ) {
      // B's establishment started (A's candidates are flowing): the machine
      // wait begins, so the 15 s guard arms here — never during the human
      // wait for A to paste the answer.
      this.armConnectGuard()
    }
  }

  private handleConnectionStateChange(pc: RTCPeerConnection): void {
    if (
      this.state === 'connected' &&
      (pc.connectionState === 'failed' || pc.connectionState === 'closed')
    ) {
      this.teardown('disconnected')
    }
  }

  /**
   * Derives and caches the shared key the moment both blobs are known —
   * the SAME §9.2 v3 derivation as the room path, through the SAME session
   * cache (`getCachedDmKeyV3`, issue #138): ECDH over the ephemeral pairs
   * PLUS the two identity×ephemeral terms (this session's identity private
   * key over the remote's announced ephemeral key, and vice versa), dual
   * salt over all four canonical fingerprints. Deriving requires this
   * side's identity private key, so a blob carrying a copied identity
   * public key next to a substituted ephemeral one derives nothing — the
   * impersonation closure of issue #138 — while the ephemeral-ephemeral
   * term keeps the forward secrecy (the identity fingerprint stays the
   * TOFU anchor and the display).
   */
  private deriveSharedKey(remote: ParsedManualBlob): void {
    if (this.keyPromise !== null) return
    this.keyPromise = getCachedDmKeyV3(
      this.session.keypair.privateKey,
      this.ephemeral.keypair.privateKey,
      remote.idKey,
      remote.ephKey,
      this.session.identity.fingerprint,
      remote.fingerprint,
      this.ephemeral.fingerprint,
      remote.ephFingerprint,
    )
    this.keyPromise.catch(() => {
      // Derivation cannot honestly fail with validated 65-byte keys; keep
      // the rejection from surfacing as unhandled before a send/receive.
    })
  }

  private async requireKey(): Promise<CryptoKey> {
    const key = this.keyPromise
    if (key === null) throw new ManualPeerError('not-connected', 'The shared key is not derived')
    return key
  }

  private sendFrame(action: 'dm' | 'typing' | 'receipt' | 'draw', payload: unknown): void {
    const channel = this.channel
    if (channel === null || channel.readyState !== 'open') return
    try {
      channel.send(JSON.stringify({ action, payload }))
    } catch {
      // Channel closed mid-flight (peer dropped): best-effort send policy.
    }
  }

  /** One JSON text frame per message (§12.2 framing); junk frames die here. */
  private handleFrame(data: unknown): void {
    if (typeof data !== 'string' || this.state !== 'connected') return
    let frame: { action?: unknown; payload?: unknown }
    try {
      const parsed: unknown = JSON.parse(data)
      if (typeof parsed !== 'object' || parsed === null) return
      frame = parsed as { action?: unknown; payload?: unknown }
    } catch {
      return
    }
    if (frame.action === 'dm') this.handleDmFrame(frame.payload)
    else if (frame.action === 'typing') this.handleTypingFrame(frame.payload)
    else if (frame.action === 'receipt') this.handleReceiptFrame(frame.payload)
    // Issue #300 (task 3) — the ONE additive board frame, validated by the
    // SAME pure parsers (parseDrawOp), drop-whole; an invalid draw frame
    // never disturbs the dm/typing/receipt routing around it.
    else if (frame.action === 'draw') this.handleDrawFrame(frame.payload)
  }

  /** Room-path parity: parse → self filter → freshness+dedup → decrypt. */
  private handleDmFrame(payload: unknown): void {
    const envelope = parseEnvelope(payload)
    // The parser only lets v3 dms through (§12.1): the manual path has no
    // legacy degradation at all — the blob announced the dm capability.
    if (envelope === null || envelope.kind !== 'dm') return
    if (envelope.to !== this.selfId()) return
    // Issue #19 freshness window (MAX_ENVELOPE_AGE_MS, reused through
    // `shouldProcess`) BEFORE dedup: a stale replay has zero side effects.
    if (!shouldProcess(envelope, this.seenIds)) return
    if (!envelope.enc || envelope.iv === null) return

    void this.decryptAndSurface(envelope)
  }

  private async decryptAndSurface(envelope: Envelope): Promise<void> {
    try {
      const key = await this.requireKey()
      // Issue #152 — the header is authenticated: the additional data is
      // recomputed from the RECEIVED envelope, so a wire edit to any
      // authenticated field (id/ts/from/nick/to/ttl/v) fails the GCM tag
      // exactly like a wrong key — silent discard below.
      const text = await decryptDm(
        key,
        { iv: envelope.iv ?? '', payload: envelope.body },
        dmHeaderAad(envelope),
      )
      // Same §21 discipline as the room path: the send-side cap only binds
      // honest clients; over-limit plaintexts die with zero side effects.
      if (text.length > MAX_PLAINTEXT_LENGTH) return
      this.callbacks.onDmMessage?.(envelope, text)
      // ✓✓ — the debounced receipt answers the transport, not readability.
      this.queueReceipt(envelope.id)
    } catch {
      // Wrong key, tampered tag or malformed payload (§7.3): silent discard.
    }
  }

  private handleTypingFrame(payload: unknown): void {
    if (
      typeof payload !== 'object' ||
      payload === null ||
      typeof (payload as { on?: unknown }).on !== 'boolean'
    ) {
      return
    }
    this.callbacks.onTyping?.((payload as { on: boolean }).on)
  }

  private handleReceiptFrame(payload: unknown): void {
    if (!validateReceipt(payload)) return
    this.callbacks.onReceipt?.([...payload.ids])
  }

  /** §7.1 — receipt ids are debounced (RECEIPT_DEBOUNCE_MS) and flushed in
   * batches of at most MAX_RECEIPT_BATCH, exactly like the room routes. */
  private queueReceipt(id: string): void {
    this.pendingReceipts.push(id)
    if (this.receiptTimer === null) {
      this.receiptTimer = setTimeout(() => {
        this.receiptTimer = null
        this.flushReceipts()
      }, RECEIPT_DEBOUNCE_MS)
    }
  }

  private flushReceipts(): void {
    const ids = this.pendingReceipts
    this.pendingReceipts = []
    while (ids.length > 0) {
      this.sendFrame('receipt', { ids: ids.splice(0, MAX_RECEIPT_BATCH) })
    }
  }

  /**
   * Single teardown path for cancel/dispose/guard-failure/drop: transport
   * closed, handlers detached (the fake PCs in tests assert on this), every
   * timer freed, terminal state entered. The derived key and the remote
   * identity stay readable on `remoteFingerprint` — the «desconectado»
   * display and the TOFU pin belong to later phases, keyed by fingerprint.
   */
  private teardown(state: 'failed' | 'disconnected' | 'closed', error?: ManualPeerError): void {
    this.disarmConnectGuard()
    if (this.gatherTimer !== null) {
      clearTimeout(this.gatherTimer)
      this.gatherTimer = null
    }
    // A handshake await parked in the gather wait must not hang forever.
    const abort = this.gatherAbort
    this.gatherAbort = null
    abort?.(new ManualPeerError('illegal-transition', 'La espera de recogida ICE fue cancelada'))
    if (this.receiptTimer !== null) {
      clearTimeout(this.receiptTimer)
      this.receiptTimer = null
    }
    this.pendingReceipts = []
    const channel = this.channel
    this.channel = null
    if (channel !== null) {
      channel.onopen = null
      channel.onclose = null
      channel.onmessage = null
      try {
        channel.close()
      } catch {
        // Fakes may not implement close; the detachment above is the point.
      }
    }
    const pc = this.pc
    this.pc = null
    if (pc !== null) {
      pc.oniceconnectionstatechange = null
      pc.onconnectionstatechange = null
      pc.ondatachannel = null
      try {
        pc.close()
      } catch {
        // Same policy as the channel above.
      }
    }
    this.enter(state, error)
  }

  private parsePeerBlob(text: string, expected: ManualBlobRole): Promise<ParsedManualBlob> {
    return parseManualBlob(text).then((parsed) => {
      if (parsed.role !== expected) {
        throw new ManualPeerError('bad-blob', `Expected a "${expected}" blob, not "${parsed.role}"`)
      }
      return parsed
    })
  }
}
