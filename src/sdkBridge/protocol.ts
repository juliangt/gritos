/**
 * Issue #440 — the schema half of the sandboxed-iframe bridge: the pure,
 * DOM-free, dependency-free contract spoken between a host page and the
 * sandboxed `<gritos-chat>` iframe (see `host.ts` and `iframe.ts` for the
 * two ends, and `docs/sdk-security.md` for the embedder guide).
 *
 * WHY THIS EXISTS: the default widget embed rides in the host page's own
 * realm — same origin, same CSP, same JS context. Integrators who need
 * strict origin isolation (a news site embedding a chat served from a
 * different origin) serve the widget inside a sandboxed iframe and talk to
 * it exclusively through `postMessage`. `postMessage` hands every message
 * to whichever handler listens, so BOTH ends must treat every inbound
 * frame as hostile: exact-origin allow-lists (enforced at the DOM layer)
 * PLUS this module's strict schema validation (a frame with the right
 * origin and a hostile payload must still be rejected, before any of its
 * data reaches the application).
 *
 * DESIGN RULES (all pinned by tests/sdkBridgeProtocol.test.ts):
 * - Every frame carries the protocol tag `gritos/iframe-bridge/v1` and a
 *   direction marker; a version bump mints a new tag string (fail-closed:
 *   old and new peers drop each other's frames loudly instead of guessing).
 * - ENVELOPES have an EXACT shape: unknown keys are rejected, never
 *   ignored — an attacker-controlled field must not ride through because
 *   "the fields we needed looked fine".
 * - Every string field is length-capped; the whole serialized frame is
 *   capped too (`BRIDGE_FRAME_MAX_CHARS`), so an oversized frame is
 *   rejected before deep inspection (DoS posture).
 * - The chat-text cap is the ENGINE's own `MAX_PLAINTEXT_LENGTH` — the
 *   bridge never accepts more than the room protocol would carry anyway.
 * - The iframe side projects each widget event into a whitelisted shape
 *   field-by-field (`iframe.ts`); the host side re-validates that shape
 *   here. Nothing is forwarded verbatim from a message event to the host.
 */

import { MAX_PLAINTEXT_LENGTH } from '../lib/p2p/protocol'

/** The protocol tag every frame must carry (bump the string to break compat). */
export const BRIDGE_PROTOCOL = 'gritos/iframe-bridge/v1'

/**
 * The serialized-frame cap, in UTF-16 code units of `JSON.stringify`
 * output. Scale note: the engine's encrypted bodies already top out at
 * `MAX_ENCRYPTED_BODY_CHARS` (16 384 chars, protocol.ts), so this cap
 * accepts every honest frame (a 4 000-char chat text plus the bridge's
 * envelope is ~4.5 KB) while rejecting anything weaponized.
 */
export const BRIDGE_FRAME_MAX_CHARS = 16_384

/** The bridge's chat-text cap: exactly the engine's plaintext cap. */
export const BRIDGE_TEXT_MAX_CHARS = MAX_PLAINTEXT_LENGTH

/** Per-field string caps for the metadata the bridge forwards. */
export const BRIDGE_ID_MAX_CHARS = 128
export const BRIDGE_NICK_MAX_CHARS = 24 // = NICKNAME_MAX_LENGTH (remote-nick cap)
export const BRIDGE_CODE_MAX_CHARS = 64
export const BRIDGE_MESSAGE_MAX_CHARS = 200 // the `gritos:error` raw message line

/** The widget events the bridge forwards (mirrors `GRITOS_CHAT_EVENTS`). */
export const BRIDGE_EVENTS = ['ready', 'message', 'peer-change', 'error', 'closed'] as const
export type BridgeEventName = (typeof BRIDGE_EVENTS)[number]

/** The host commands the bridge accepts (the minimal viable surface). */
export const BRIDGE_COMMANDS = ['send', 'leave'] as const
export type BridgeCommandName = (typeof BRIDGE_COMMANDS)[number]

/** The projection of the widget's `gritos:message` detail the bridge carries. */
export interface BridgeMessageDetail {
  readonly roomId: string
  readonly direction: 'incoming' | 'outgoing'
  readonly message: {
    readonly id: string
    readonly roomId: string
    readonly authorId: string
    readonly authorNick: string
    readonly text: string
    readonly ts: number
    readonly own: boolean
    readonly encrypted: boolean
    readonly sealed?: boolean
    readonly expiresAt?: number
    readonly status: 'sent' | 'delivered'
    readonly recovered?: boolean
  }
}

/** The projection of `gritos:ready`. */
export interface BridgeReadyDetail {
  readonly appId: string
  readonly room: string
  readonly mode: 'inline' | 'launcher'
}

/** The projection of `gritos:peer-change`. */
export interface BridgePeerChangeDetail {
  readonly roomId: string
  readonly kind: 'joined' | 'left' | 'updated'
  readonly peerId: string
  readonly nickname: string | null
  readonly peerCount: number
}

/** The projection of `gritos:error`. */
export interface BridgeErrorDetail {
  readonly code: string
  readonly roomId?: string
  readonly message?: string
  readonly params?: Readonly<Record<string, string | number>>
}

/** The projection of `gritos:closed`. */
export interface BridgeClosedDetail {
  readonly reason: 'user' | 'panic'
}

/** A validated iframe → host frame (a widget event projection). */
export type BridgeIframeFrame =
  | { gritos: typeof BRIDGE_PROTOCOL; dir: 'iframe'; event: 'ready'; detail: BridgeReadyDetail }
  | { gritos: typeof BRIDGE_PROTOCOL; dir: 'iframe'; event: 'message'; detail: BridgeMessageDetail }
  | {
      gritos: typeof BRIDGE_PROTOCOL
      dir: 'iframe'
      event: 'peer-change'
      detail: BridgePeerChangeDetail
    }
  | { gritos: typeof BRIDGE_PROTOCOL; dir: 'iframe'; event: 'error'; detail: BridgeErrorDetail }
  | { gritos: typeof BRIDGE_PROTOCOL; dir: 'iframe'; event: 'closed'; detail: BridgeClosedDetail }

/** A validated host → iframe frame (a command). */
export type BridgeHostFrame =
  | { gritos: typeof BRIDGE_PROTOCOL; dir: 'host'; command: 'send'; text: string }
  | { gritos: typeof BRIDGE_PROTOCOL; dir: 'host'; command: 'leave' }

/** Why a frame was rejected — reported through the ends' violation hooks. */
export type BridgeRejectReason =
  | 'not-an-object'
  | 'not-a-string'
  | 'too-large'
  | 'wrong-protocol'
  | 'wrong-direction'
  | 'unknown-command'
  | 'unknown-event'
  | 'unknown-key'
  | 'missing-text'
  | 'text-not-string'
  | 'text-too-long'
  | 'bad-detail'

/** The one parse result shape every validator returns. */
export type BridgeParse<T> = { ok: true; value: T } | { ok: false; reason: BridgeRejectReason }

// ---------------------------------------------------------------------------
// Primitive validators
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A string within `max` code units, with no lone-surrogate tail. */
function isBoundedString(value: unknown, max: number): value is string {
  if (typeof value !== 'string' || value.length > max) return false
  const tail = value.charCodeAt(value.length - 1)
  return tail < 0xd800 || tail > 0xdbff
}

/** Rejects a parsed candidate whose serialized form exceeds the frame cap. */
function oversizeJson(value: unknown, maxChars: number): boolean {
  try {
    return JSON.stringify(value).length > maxChars
  } catch {
    return true // circular structures stringify-throw — reject outright
  }
}

/** Validates an exact-key object: every listed key present, nothing extra. */
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) return false
  }
  return true
}

// ---------------------------------------------------------------------------
// Envelope pre-parse (shared by both directions)
// ---------------------------------------------------------------------------

interface Envelope {
  gritos: unknown
  dir: unknown
  rest: Record<string, unknown>
}

/**
 * The shared envelope pass: plain object, right size, right protocol tag,
 * right direction, and no keys beyond the envelope's own vocabulary. The
 * per-direction validators finish the frame from `rest`.
 */
function preparse(raw: unknown, dir: 'host' | 'iframe', eventKey: 'command' | 'event'): BridgeParse<Envelope> {
  if (!isPlainObject(raw)) return { ok: false, reason: 'not-an-object' }
  if (typeof raw.gritos !== 'string' || raw.gritos !== BRIDGE_PROTOCOL) {
    return { ok: false, reason: 'wrong-protocol' }
  }
  if (raw.dir !== dir) return { ok: false, reason: 'wrong-direction' }
  const allowed = ['gritos', 'dir', eventKey, ...(dir === 'host' ? ['text'] : ['detail'])]
  if (!exactKeys(raw, allowed)) return { ok: false, reason: 'unknown-key' }
  if (oversizeJson(raw, BRIDGE_FRAME_MAX_CHARS)) return { ok: false, reason: 'too-large' }
  return { ok: true, value: { gritos: raw.gritos, dir: raw.dir, rest: raw } }
}

// ---------------------------------------------------------------------------
// Detail projections (iframe → host)
// ---------------------------------------------------------------------------

function parseReadyDetail(raw: unknown): BridgeParse<BridgeReadyDetail> {
  if (!isPlainObject(raw)) return { ok: false, reason: 'bad-detail' }
  if (!exactKeys(raw, ['appId', 'room', 'mode'])) return { ok: false, reason: 'unknown-key' }
  if (!isBoundedString(raw.appId, BRIDGE_ID_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
  if (!isBoundedString(raw.room, 128)) return { ok: false, reason: 'bad-detail' }
  if (raw.mode !== 'inline' && raw.mode !== 'launcher') return { ok: false, reason: 'bad-detail' }
  return {
    ok: true,
    value: { appId: raw.appId, room: raw.room, mode: raw.mode },
  }
}

function parseMessageDetail(raw: unknown): BridgeParse<BridgeMessageDetail> {
  if (!isPlainObject(raw)) return { ok: false, reason: 'bad-detail' }
  if (!exactKeys(raw, ['roomId', 'direction', 'message'])) return { ok: false, reason: 'unknown-key' }
  if (!isBoundedString(raw.roomId, BRIDGE_ID_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
  if (raw.direction !== 'incoming' && raw.direction !== 'outgoing') {
    return { ok: false, reason: 'bad-detail' }
  }
  const message = raw.message
  if (!isPlainObject(message)) return { ok: false, reason: 'bad-detail' }
  const messageKeys = [
    'id',
    'roomId',
    'authorId',
    'authorNick',
    'text',
    'ts',
    'own',
    'encrypted',
    'sealed',
    'expiresAt',
    'status',
    'recovered',
  ]
  if (!exactKeys(message, messageKeys)) return { ok: false, reason: 'unknown-key' }
  if (!isBoundedString(message.id, BRIDGE_ID_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
  if (!isBoundedString(message.roomId, BRIDGE_ID_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
  if (!isBoundedString(message.authorId, BRIDGE_ID_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
  if (!isBoundedString(message.authorNick, BRIDGE_NICK_MAX_CHARS)) {
    return { ok: false, reason: 'bad-detail' }
  }
  if (!isBoundedString(message.text, BRIDGE_TEXT_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
  if (typeof message.ts !== 'number' || !Number.isFinite(message.ts)) {
    return { ok: false, reason: 'bad-detail' }
  }
  if (typeof message.own !== 'boolean' || typeof message.encrypted !== 'boolean') {
    return { ok: false, reason: 'bad-detail' }
  }
  if (message.status !== 'sent' && message.status !== 'delivered') {
    return { ok: false, reason: 'bad-detail' }
  }
  // Optional fields: absent, or correctly typed and capped.
  if (message.sealed !== undefined && typeof message.sealed !== 'boolean') {
    return { ok: false, reason: 'bad-detail' }
  }
  if (message.recovered !== undefined && typeof message.recovered !== 'boolean') {
    return { ok: false, reason: 'bad-detail' }
  }
  if (
    message.expiresAt !== undefined &&
    (typeof message.expiresAt !== 'number' || !Number.isFinite(message.expiresAt))
  ) {
    return { ok: false, reason: 'bad-detail' }
  }
  return {
    ok: true,
    value: {
      roomId: raw.roomId,
      direction: raw.direction,
      message: {
        id: message.id,
        roomId: message.roomId,
        authorId: message.authorId,
        authorNick: message.authorNick,
        text: message.text,
        ts: message.ts,
        own: message.own,
        encrypted: message.encrypted,
        ...(message.sealed === true ? { sealed: true } : {}),
        ...(message.expiresAt !== undefined ? { expiresAt: message.expiresAt } : {}),
        status: message.status,
        ...(message.recovered === true ? { recovered: true } : {}),
      },
    },
  }
}

function parsePeerChangeDetail(raw: unknown): BridgeParse<BridgePeerChangeDetail> {
  if (!isPlainObject(raw)) return { ok: false, reason: 'bad-detail' }
  if (!exactKeys(raw, ['roomId', 'kind', 'peerId', 'nickname', 'peerCount'])) {
    return { ok: false, reason: 'unknown-key' }
  }
  if (!isBoundedString(raw.roomId, BRIDGE_ID_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
  if (raw.kind !== 'joined' && raw.kind !== 'left' && raw.kind !== 'updated') {
    return { ok: false, reason: 'bad-detail' }
  }
  if (!isBoundedString(raw.peerId, BRIDGE_ID_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
  if (
    raw.nickname !== null &&
    !isBoundedString(raw.nickname, BRIDGE_NICK_MAX_CHARS)
  ) {
    return { ok: false, reason: 'bad-detail' }
  }
  if (typeof raw.peerCount !== 'number' || !Number.isInteger(raw.peerCount) || raw.peerCount < 0) {
    return { ok: false, reason: 'bad-detail' }
  }
  return {
    ok: true,
    value: {
      roomId: raw.roomId,
      kind: raw.kind,
      peerId: raw.peerId,
      nickname: raw.nickname as string | null,
      peerCount: raw.peerCount,
    },
  }
}

function parseErrorDetail(raw: unknown): BridgeParse<BridgeErrorDetail> {
  if (!isPlainObject(raw)) return { ok: false, reason: 'bad-detail' }
  if (!exactKeys(raw, ['code', 'roomId', 'message', 'params'])) {
    return { ok: false, reason: 'unknown-key' }
  }
  if (!isBoundedString(raw.code, BRIDGE_CODE_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
  // roomId and message are optional; present-or-absent, never junk.
  if (raw.roomId !== undefined && !isBoundedString(raw.roomId, BRIDGE_ID_MAX_CHARS)) {
    return { ok: false, reason: 'bad-detail' }
  }
  if (raw.message !== undefined && !isBoundedString(raw.message, BRIDGE_MESSAGE_MAX_CHARS)) {
    return { ok: false, reason: 'bad-detail' }
  }
  let params: Record<string, string | number> | undefined
  if (raw.params !== undefined) {
    if (!isPlainObject(raw.params)) return { ok: false, reason: 'bad-detail' }
    params = {}
    for (const [key, value] of Object.entries(raw.params)) {
      if (!isBoundedString(key, BRIDGE_CODE_MAX_CHARS)) return { ok: false, reason: 'bad-detail' }
      const bounded =
        typeof value === 'number' && Number.isFinite(value)
          ? value
          : typeof value === 'string' && isBoundedString(value, BRIDGE_MESSAGE_MAX_CHARS)
            ? value
            : null
      if (bounded === null) return { ok: false, reason: 'bad-detail' }
      params[key] = bounded
    }
  }
  return {
    ok: true,
    value: {
      code: raw.code,
      ...(raw.roomId !== undefined ? { roomId: raw.roomId as string } : {}),
      ...(raw.message !== undefined ? { message: raw.message as string } : {}),
      ...(params !== undefined ? { params } : {}),
    },
  }
}

function parseClosedDetail(raw: unknown): BridgeParse<BridgeClosedDetail> {
  if (!isPlainObject(raw)) return { ok: false, reason: 'bad-detail' }
  if (!exactKeys(raw, ['reason'])) return { ok: false, reason: 'unknown-key' }
  if (raw.reason !== 'user' && raw.reason !== 'panic') return { ok: false, reason: 'bad-detail' }
  return { ok: true, value: { reason: raw.reason } }
}

const DETAIL_PARSERS: Record<
  BridgeEventName,
  (raw: unknown) => BridgeParse<
    BridgeReadyDetail | BridgeMessageDetail | BridgePeerChangeDetail | BridgeErrorDetail | BridgeClosedDetail
  >
> = {
  ready: parseReadyDetail,
  message: parseMessageDetail,
  'peer-change': parsePeerChangeDetail,
  error: parseErrorDetail,
  closed: parseClosedDetail,
}

/**
 * Validates one iframe → host frame (the host side's inbound pass, and the
 * iframe side's self-check on what it is about to publish). Runs the
 * envelope pass first (tag, direction, exact keys, size), then the event's
 * detail projection.
 */
export function parseIframeFrame(raw: unknown): BridgeParse<BridgeIframeFrame> {
  const envelope = preparse(raw, 'iframe', 'event')
  if (!envelope.ok) return envelope
  const { rest } = envelope.value
  const eventName = rest.event
  if (typeof eventName !== 'string' || !(BRIDGE_EVENTS as readonly string[]).includes(eventName)) {
    return { ok: false, reason: 'unknown-event' }
  }
  const parsed = DETAIL_PARSERS[eventName as BridgeEventName](rest.detail)
  if (!parsed.ok) return parsed
  return {
    ok: true,
    value: {
      gritos: BRIDGE_PROTOCOL,
      dir: 'iframe',
      event: eventName as BridgeEventName,
      detail: parsed.value,
    } as BridgeIframeFrame,
  }
}

/**
 * Validates one host → iframe frame (the iframe side's inbound pass). The
 * command vocabulary is `send` (capped text) and `leave`; anything else is
 * rejected with a structured reason.
 */
export function parseHostFrame(raw: unknown): BridgeParse<BridgeHostFrame> {
  const envelope = preparse(raw, 'host', 'command')
  if (!envelope.ok) return envelope
  const { rest } = envelope.value
  const command = rest.command
  if (typeof command !== 'string' || !(BRIDGE_COMMANDS as readonly string[]).includes(command)) {
    return { ok: false, reason: 'unknown-command' }
  }
  if (command === 'leave') {
    return { ok: true, value: { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'leave' } }
  }
  if (!('text' in rest)) return { ok: false, reason: 'missing-text' }
  if (typeof rest.text !== 'string') return { ok: false, reason: 'text-not-string' }
  if (rest.text.length > BRIDGE_TEXT_MAX_CHARS) return { ok: false, reason: 'text-too-long' }
  return { ok: true, value: { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'send', text: rest.text } }
}

/** Builds the host → iframe frame for a `send` command (the host side's out key). */
export function hostSendFrame(text: string): BridgeHostFrame {
  return { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'send', text }
}

/** Builds the host → iframe `leave` frame. */
export function hostLeaveFrame(): BridgeHostFrame {
  return { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'leave' }
}

/** The validated detail projection a given event name carries. */
export type BridgeDetailOf<E extends BridgeEventName> = BridgeIframeFrame extends infer Frame
  ? Frame extends { event: E; detail: infer Detail }
    ? Detail
    : never
  : never

/**
 * Builds the iframe → host frame for one widget event from an ALREADY
 * PROJECTED detail (`iframe.ts` projects each widget event into the
 * whitelisted shapes above; this helper only stamps the envelope — the
 * sender runs its own frame back through `parseIframeFrame` before
 * posting, so an invalid projection can never leave the iframe).
 */
export function iframeEventFrame<E extends BridgeEventName>(
  event: E,
  detail: BridgeDetailOf<E>,
): BridgeIframeFrame {
  return { gritos: BRIDGE_PROTOCOL, dir: 'iframe', event, detail } as BridgeIframeFrame
}
