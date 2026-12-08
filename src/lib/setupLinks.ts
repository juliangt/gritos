/**
 * Setup & provisioning deep links (issue #279): a compact `#setup=<base64>`
 * hash parameter (standalone or paired with `#room=<name>`) that lets a host
 * onboard peers with custom Nostr relays, ICE/STUN/TURN server URLs, and the
 * `autoJoinLobby` preference via one QR code or URL.
 *
 * Security & validation invariants:
 * - Zero secrets ever travel in a setup link: room passwords / passphrases
 *   have no parameter by construction (RF-05), and TURN `credential` fields
 *   are stripped on BOTH the builder path and the parser path by delegating to
 *   `normalizeIceServers(raw, false)`.
 * - No validator duplication: relays run through `normalizeTrackers` (strict
 *   `wss://`, no fragments/userinfo, legacy WebTorrent tracker eviction,
 *   `relayIdentityKey` dedup, `MAX_RELAYS` cap) and ICE servers run through
 *   `normalizeIceServers(..., false)`. Unknown keys are dropped on both paths.
 * - Hard size cap (`SETUP_PARAM_MAX_CHARS = 512`) is enforced BEFORE any
 *   base64 decode or `JSON.parse` on the parser path, and fails loud with
 *   `SetupPayloadTooLargeError` on the builder path.
 * - `parseSetupHash` mirrors `parseContactHash`: hostile, malformed, unknown-
 *   version, oversize, or empty payloads return `null` silently and never throw.
 * - Standard base64 (`[A-Za-z0-9+/=]`) contains neither `&` nor `#`, so the
 *   builder emits raw base64 to keep QR codes compact while the parser
 *   tolerates both raw and percent-encoded base64 plus whitespace wraps.
 */

import { base64ToBytes, bytesToBase64 } from './crypto/dm'
import { normalizeRoomName } from './p2p/roomManager'
import { ROOM_HASH_PARAM, SEALED_FLAG_PARAM, SEALED_FLAG_VALUE } from './shareLinks'
import { normalizeIceServers, normalizeTrackers } from './validateSettings'
import type { Settings } from '../stores/useAppStore'

/** Hash parameter identifying a setup payload: `#setup=<base64>` or `&setup=<base64>`. */
export const SETUP_HASH_PARAM = 'setup='

/** Wire schema version of the JSON payload encoded inside `setup=`. */
export const SETUP_PAYLOAD_VERSION = 1

/**
 * Hard character cap on the base64 `setup` param string. Checked BEFORE any
 * base64 decode or `JSON.parse` on parse, and enforced loudly on build.
 */
export const SETUP_PARAM_MAX_CHARS = 512

/**
 * Soft total-link character threshold above which the QR generator warns that
 * the resulting code is getting dense and harder to scan on phone cameras.
 */
export const SETUP_LINK_DENSE_WARN_CHARS = 300

/**
 * Pre-percent-decode ceiling so a multi-megabyte bomb cannot spend CPU inside
 * `decodeURIComponent`. Even a max-length 512-char payload with 100% `%XX`
 * escaping (1536 chars) plus 512 chars of clipboard whitespace stays within 4x.
 */
const RAW_SETUP_PARAM_MAX_CHARS = SETUP_PARAM_MAX_CHARS * 4

/** User-supplied setup configuration accepted by the link builder. */
export interface SetupConfig {
  readonly relays?: readonly string[]
  readonly iceServers?: readonly RTCIceServer[]
  readonly autoJoinLobby?: boolean
}

/** Validated, versioned setup payload returned by `parseSetupHash`. */
export interface SetupPayload {
  readonly v: 1
  readonly relays?: readonly string[]
  readonly iceServers?: readonly RTCIceServer[]
  readonly autoJoinLobby?: boolean
}

/**
 * Options for `buildSetupLink`. Carries optional URL-base overrides (so the
 * builder stays directly testable in Node without jsdom) and the non-secret
 * `sealed` room mode marker — never a password or passphrase (RF-05).
 */
export interface SetupLinkOptions {
  /** Base origin override; defaults to `window.location.origin`. */
  readonly origin?: string
  /** Base pathname override; defaults to `window.location.pathname`. */
  readonly pathname?: string
  /** Appends `&s=1` when a room is also present (mode marker, never a secret). */
  readonly sealed?: boolean
}

/**
 * Thrown by `buildSetupParam` (and propagated by `buildSetupLink`) when the
 * base64-encoded setup payload exceeds `SETUP_PARAM_MAX_CHARS`.
 */
export class SetupPayloadTooLargeError extends Error {
  readonly actualLength: number
  readonly maxLength: number

  constructor(actualLength: number, maxLength: number = SETUP_PARAM_MAX_CHARS) {
    super(`Setup payload exceeds maximum length (${actualLength} > ${maxLength} chars)`)
    this.name = 'SetupPayloadTooLargeError'
    this.actualLength = actualLength
    this.maxLength = maxLength
  }
}

const textEncoder = new TextEncoder()
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

/**
 * Normalizes `config` through the settings validators and encodes the
 * surviving fields as standard base64 UTF-8 JSON `{ v: 1, ... }`.
 *
 * - Relays run through `normalizeTrackers`; omitted if none survive.
 * - ICE servers run through `normalizeIceServers(..., false)` so TURN
 *   `credential` fields are stripped BEFORE serialization; omitted if none
 *   survive.
 * - `autoJoinLobby` is included only when it is a boolean.
 * - Unknown keys never enter the wire object.
 * - Returns `null` when zero valid fields survive (nothing to encode).
 * - Throws `SetupPayloadTooLargeError` if the encoded param exceeds
 *   `SETUP_PARAM_MAX_CHARS`.
 */
export function buildSetupParam(config: SetupConfig): string | null {
  if (!config || typeof config !== 'object') return null

  const relays = config.relays !== undefined ? normalizeTrackers(config.relays) : []
  const iceServers =
    config.iceServers !== undefined ? normalizeIceServers(config.iceServers, false) : []
  const autoJoinLobby = typeof config.autoJoinLobby === 'boolean' ? config.autoJoinLobby : undefined

  if (relays.length === 0 && iceServers.length === 0 && autoJoinLobby === undefined) {
    return null
  }

  const wirePayload: {
    v: typeof SETUP_PAYLOAD_VERSION
    relays?: string[]
    iceServers?: RTCIceServer[]
    autoJoinLobby?: boolean
  } = { v: SETUP_PAYLOAD_VERSION }

  if (relays.length > 0) wirePayload.relays = relays
  if (iceServers.length > 0) wirePayload.iceServers = iceServers
  if (autoJoinLobby !== undefined) wirePayload.autoJoinLobby = autoJoinLobby

  const encoded = bytesToBase64(textEncoder.encode(JSON.stringify(wirePayload)))
  if (encoded.length > SETUP_PARAM_MAX_CHARS) {
    throw new SetupPayloadTooLargeError(encoded.length, SETUP_PARAM_MAX_CHARS)
  }
  return encoded
}

/**
 * Extracts and validates the `setup=` parameter from a raw URL hash
 * (`window.location.hash`, leading `#` optional), whether standalone
 * (`#setup=<b64>`) or combined with room params (`#room=<name>&setup=<b64>` or
 * `#room=<name>&s=1&setup=<b64>`).
 *
 * Mirrors `parseContactHash` semantics: returns `null` silently (never throws)
 * on missing/foreign hash, malformed percent-encoding, oversize param (checked
 * BEFORE base64 decode or `JSON.parse`), invalid base64/UTF-8/JSON, non-object
 * payload, wrong version (`v !== 1`), or when zero valid fields survive
 * validation. Smuggled TURN `credential` fields and unknown keys are always
 * stripped.
 */
export function parseSetupHash(hash: string | null | undefined): SetupPayload | null {
  if (hash === null || hash === undefined) return null
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (raw === '') return null

  const segment = raw.split('&').find((part) => part.startsWith(SETUP_HASH_PARAM))
  if (segment === undefined) return null

  const rawParam = segment.slice(SETUP_HASH_PARAM.length)
  if (rawParam === '' || rawParam.length > RAW_SETUP_PARAM_MAX_CHARS) return null

  let decoded: string
  try {
    decoded = decodeURIComponent(rawParam)
  } catch {
    return null
  }

  const compact = decoded.replace(/\s+/g, '')
  if (compact === '' || compact.length > SETUP_PARAM_MAX_CHARS) return null

  let parsed: unknown
  try {
    const bytes = base64ToBytes(compact)
    const json = utf8Decoder.decode(bytes)
    parsed = JSON.parse(json)
  } catch {
    return null
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  const record = parsed as Record<string, unknown>
  if (record.v !== SETUP_PAYLOAD_VERSION) {
    return null
  }

  const relays = record.relays !== undefined ? normalizeTrackers(record.relays) : []
  const iceServers =
    record.iceServers !== undefined ? normalizeIceServers(record.iceServers, false) : []
  const autoJoinLobby = typeof record.autoJoinLobby === 'boolean' ? record.autoJoinLobby : undefined

  if (relays.length === 0 && iceServers.length === 0 && autoJoinLobby === undefined) {
    return null
  }

  return {
    v: SETUP_PAYLOAD_VERSION,
    ...(relays.length > 0 ? { relays } : {}),
    ...(iceServers.length > 0 ? { iceServers } : {}),
    ...(autoJoinLobby !== undefined ? { autoJoinLobby } : {}),
  }
}

/**
 * Builds a shareable deep link combining an optional room (`#room=<name>`,
 * plus `&s=1` when `options.sealed` is true) with an optional setup payload
 * (`setup=<base64>`):
 *
 * - Room + setup: `<origin><pathname>#room=<encoded>&setup=<param>`
 * - Sealed room + setup: `<origin><pathname>#room=<encoded>&s=1&setup=<param>`
 * - Config-only (`room === null`): `<origin><pathname>#setup=<param>`
 * - Room-only (no surviving setup fields): `<origin><pathname>#room=<encoded>`
 * - Neither room nor setup fields: `null`
 *
 * When `room` is non-null, it is validated via `normalizeRoomName`; an invalid
 * room name returns `null` rather than being silently dropped. Propagates
 * `SetupPayloadTooLargeError` if the encoded setup param exceeds
 * `SETUP_PARAM_MAX_CHARS`.
 */
export function buildSetupLink(
  room: string | null,
  config: SetupConfig,
  options?: SetupLinkOptions,
): string | null {
  let normalizedRoom: string | null = null
  if (room !== null) {
    normalizedRoom = normalizeRoomName(room)
    if (normalizedRoom === null) return null
  }

  const param = buildSetupParam(config)
  if (normalizedRoom === null && param === null) return null

  const origin = options?.origin ?? (typeof window !== 'undefined' ? window.location.origin : '')
  const pathname =
    options?.pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '')

  const parts: string[] = []
  if (normalizedRoom !== null) {
    parts.push(`${ROOM_HASH_PARAM}${encodeURIComponent(normalizedRoom)}`)
    if (options?.sealed === true) {
      parts.push(`${SEALED_FLAG_PARAM}=${SEALED_FLAG_VALUE}`)
    }
  }
  if (param !== null) {
    parts.push(`${SETUP_HASH_PARAM}${param}`)
  }

  return `${origin}${pathname}#${parts.join('&')}`
}

/**
 * Converts a validated `SetupPayload` into the `Partial<Settings>` patch to
 * pass to `useSettingsStore.getState().setSettings(...)`.
 *
 * - Each included field performs a WHOLESALE replacement of that setting
 *   (`relays` → `trackers`, `iceServers` → `iceServers`, `autoJoinLobby` →
 *   `autoJoinLobby`); omitted fields are absent from the patch so existing
 *   preferences (including `rememberTurnCredentials` and every unrelated
 *   setting) stay untouched.
 * - Belt-and-braces: `relays` and `iceServers` re-pass `normalizeTrackers` and
 *   `normalizeIceServers(..., false)` so TURN `credential` fields can never
 *   survive even for a hand-constructed payload, and returned arrays/objects
 *   are fresh copies.
 * - Pure helper: NEVER writes to the store on its own. Callers must only apply
 *   the returned patch inside an explicit user confirmation handler.
 */
export function setupPayloadToSettingsPatch(payload: SetupPayload): Partial<Settings> {
  const patch: Partial<Settings> = {}
  if (payload.relays !== undefined) {
    patch.trackers = normalizeTrackers(payload.relays)
  }
  if (payload.iceServers !== undefined) {
    patch.iceServers = normalizeIceServers(payload.iceServers, false)
  }
  if (payload.autoJoinLobby !== undefined) {
    patch.autoJoinLobby = payload.autoJoinLobby
  }
  return patch
}
