/**
 * Schema validation for the persisted `gritos:settings` payload (issue #29).
 *
 * `settingsStorage.getItem` used to spread the raw parsed JSON over the
 * defaults with zero checks, so a corrupted store (or a future
 * settings-import feature) could push `maxActiveRooms: 1e9`, junk tracker
 * strings or arbitrary `iceServers` objects straight into Trystero's
 * `rtcConfig` → `RTCPeerConnection`. Each field is now checked
 * independently: the valid parts of a record survive and everything else
 * falls back to the documented defaults (spec §8.1). The pass is total and
 * never throws — every `new URL` parse is wrapped in try/catch.
 * Issue #30: when `rememberTurnCredentials` resolves to false, TURN
 * `credential` fields are dropped on load as well — a stale record written
 * before the toggle existed (or by a careless import) must not survive
 * rehydration once remembering is off. Issue #95: the local-moderation mute
 * list rides in the same record (spec §8.2: no sixth `gritos:*` key); its
 * entries must match the canonical fingerprint form and a list over the cap
 * is rejected wholesale instead of silently truncated. Issue #102: the
 * history-gossip consent flag joins the boolean pass — type-checked like
 * `notifications`/`rememberRooms`, defaulting to silence. Issue #105: the
 * global-DM opt-in flag joins the same boolean pass, defaulting to off
 * (joining the signal swarm is a visible privacy decision, spec §12.5).
 * Issue #119: the UI language joins the enum pass like `theme` — only
 * 'en'/'es'/'auto' survive verbatim, anything else falls back to 'auto'
 * (follow the browser). Issue #132: the signaling transport swapped from
 * `@trystero-p2p/torrent` to `@trystero-p2p/nostr`, so "trackers" now means
 * Nostr relay `wss://` URLs. The persisted `Settings` field keeps its
 * historical `trackers` name for storage compatibility — renaming it would
 * orphan the value inside every existing `gritos:` record already on disk
 * and break every store consumer — while the relay rule itself is unchanged.
 * The five WebTorrent default tracker URLs (`LEGACY_WEBTORRENT_TRACKERS`)
 * are evicted from any stored or imported list: they are BitTorrent tracker
 * servers and must never receive Nostr NIP-01 signaling traffic, and an
 * evicted-to-[] list falls back to `@trystero-p2p/nostr`'s
 * `defaultRelayUrls`. `relays` is accepted as an INPUT alias for the same
 * list (`record.trackers` wins when it is an array, `record.relays`
 * otherwise) so exported or hand-written settings that speak the new
 * vocabulary hydrate correctly; the alias feeds the identical
 * validation + eviction pass. Audit C10: the UI text size joins the enum
 * pass like `theme`/`language` — only 's'/'m'/'l' survive verbatim,
 * anything else falls back to 'm' (the default Tailwind scale). Audit D15:
 * the composer's Enter mode joins the same enum pass — only 'send'/'newline'
 * survive verbatim, anything else falls back to 'send' (the untouched
 * Enter-sends behavior). Audit E10: the sidebar's Suggested-section
 * disclosure joins the boolean pass like `notifications`/`rememberRooms` —
 * type-checked, defaulting to expanded (the untouched sidebar). Issue #288:
 * the relay rule is tightened (no fragments, no credentials, non-empty
 * host — see `isValidTrackerUrl`) and the list gains an identity key
 * (`relayIdentityKey`), a single entry gate (`validateRelayEntry`) and a
 * `MAX_RELAYS` cap applied LAST in `normalizeTrackers`, so junk or legacy
 * entries ahead of a real relay cannot consume its slot and empty the
 * list. Issue #400: the preferred capture devices join the pass with their
 * own strict string-or-null rule (`normalizePreferredDeviceId`) — null is a
 * VALUE there (the browser default), a non-empty string survives verbatim,
 * and everything else, the empty string included, falls back so the wire
 * constraints never carry a deviceId that cannot match a device. Issue #405:
 * the DM acceptance policy joins the enum pass like `callQuality` — only
 * 'everyone'/'contacts' survive verbatim, anything else falls back to
 * 'everyone' (the untouched behavior — an unknown value is never promoted
 * to the stricter gate).
 */

import { canonicalFingerprint } from './crypto/dm'
// Issue #431 — the domain types come from the neutral core module (not the
// store, not the i18n runtime) so the settings schema never participates in
// an i18n ↔ store ↔ schema import cycle.
import type { CallQualityPref } from './p2p/call'
import type {
  ComposerEnterChoice,
  DmPolicy,
  LanguageSetting,
  Settings,
  TextSizeChoice,
  ThemeChoice,
} from './core/types'

/** RF-02 active-room cap, enforced by the NetworkTab UI (1–6). */
export const MIN_ACTIVE_ROOMS = 1
export const MAX_ACTIVE_ROOMS = 6

/** Issue #95 — mute-list cap: at most 100 muted fingerprints. */
export const MAX_MUTED_FINGERPRINTS = 100

/**
 * Issue #288 — relay-list cap: at most 5 Nostr relays per settings record.
 * Enforced by `normalizeTrackers` (rehydration/import — first MAX_RELAYS
 * survivors win) and `validateRelayEntry` (new entries — the cap refuses,
 * it never evicts an existing relay to make room).
 */
export const MAX_RELAYS = 5

/** §8.1 — the only theme values the app knows (RF-10). */
const THEMES: readonly ThemeChoice[] = ['light', 'dark', 'system']

/**
 * Issue #119 — the only UI-language values the app knows (issue #393 added
 * 'pt'; a persisted value outside this enum falls back to 'auto').
 */
const LANGUAGES: readonly LanguageSetting[] = ['en', 'es', 'pt', 'auto']

/** Audit C10 — the only text-size values the app knows (Small/Medium/Large). */
const TEXT_SIZES: readonly TextSizeChoice[] = ['s', 'm', 'l']

/**
 * Audit D15 — the only composer Enter-mode values the app knows: 'send'
 * (Enter sends, the untouched default) and 'newline' (Enter breaks the
 * line; Ctrl/Cmd+Enter or the Send button send).
 */
const COMPOSER_ENTER_MODES: readonly ComposerEnterChoice[] = ['send', 'newline']

/**
 * Issue #320 — the only call quality-preference values the app knows:
 * 'auto' (follow the engine's adaptive ladder — the documented default)
 * and the four exact ladder tiers, any of which PINS the sending tier
 * (the ladder is suspended). Exported for the NetworkTab picker, which
 * renders one option per entry; the type itself lives in the pure call
 * module (type-only import here — no cycle: call.ts imports nothing from
 * this module).
 */
export const CALL_QUALITY_PREFS: readonly CallQualityPref[] = [
  'auto',
  'audio-only',
  'low',
  'medium',
  'high',
]

/**
 * Issue #405 — the only DM acceptance-policy values the app knows: 'everyone'
 * (the untouched behavior — any peer sharing a room can open a room-backed DM
 * cold) and 'contacts' (the gate: a first room-shared DM from a non-contact
 * peer is dropped silently). Exported for the PrivacyTab control and the test
 * suites; the type itself lives in the settings schema (useAppStore).
 */
export const DM_POLICIES: readonly DmPolicy[] = ['everyone', 'contacts']

/**
 * Issue #400 — the strict string-or-null pass for one preferred media-device
 * id (the `callQuality` enum-pass discipline, adapted to an open value
 * space): null is a VALUE here — the documented "browser default" — and
 * survives verbatim, a non-empty string (an opaque `MediaDeviceInfo.deviceId`
 * the app never inspects) survives verbatim, and everything else falls back
 * to the fallback's value. The empty string is junk, not "default": whatever
 * wrote it carried no device, and normalizing it away guarantees the capture
 * constraints never pin a `deviceId: { exact: '' }` that cannot match any
 * device.
 */
function normalizePreferredDeviceId(raw: unknown, fallback: string | null): string | null {
  return typeof raw === 'string' && raw !== '' ? raw : fallback
}

/**
 * Issue #132 — the five `wss://` defaults baked into the retired
 * `@trystero-p2p/torrent` transport (Trystero 0.25.4's `defaultRelayUrls`).
 * They are BitTorrent tracker servers, not Nostr relays: after the #132
 * transport swap, a stale `gritos:settings` record or an imported settings
 * file still carrying them would aim Nostr NIP-01 signaling traffic at
 * servers that cannot speak it and must never receive it. Every occurrence
 * is therefore evicted during normalization; when the whole list was only
 * legacy trackers the result is `[]`, which is itself the documented default
 * and activates `@trystero-p2p/nostr`'s own `defaultRelayUrls`. The eviction
 * is surgical: any other user-configured `wss://` relay survives untouched.
 */
export const LEGACY_WEBTORRENT_TRACKERS: readonly string[] = [
  'wss://open.ftorrent.com',
  'wss://tracker.webtorrent.dev',
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.btorrent.xyz',
  'wss://tracker.files.fm:7073/announce',
]

/**
 * Comparison key for the legacy-tracker blocklist. Hosts are
 * case-insensitive per the URL spec (the parser already lowercases them)
 * and are lowercased again here as belt-and-braces; paths are lowercased
 * too — over-evicting a differently-cased path on a blocklisted BitTorrent
 * host is harmless, while under-evicting would leak signaling traffic. The
 * empty path of a bare-host URL (`wss://open.ftorrent.com`) and its
 * trailing-slash form are the same key.
 */
function legacyTrackerKey(url: URL): string {
  const path = url.pathname === '' ? '/' : url.pathname
  return `${url.host.toLowerCase()}${path.toLowerCase()}`
}

/** The blocklist pre-parsed into comparison keys (all five parse cleanly). */
const LEGACY_TRACKER_KEYS: ReadonlySet<string> = new Set(
  LEGACY_WEBTORRENT_TRACKERS.flatMap((entry) => {
    const url = parseUrl(entry)
    return url === null ? [] : [legacyTrackerKey(url)]
  }),
)

/** `new URL` that yields null instead of throwing (never trust the store). */
function parseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/**
 * Relay rule (issue #132: "trackers" now means Nostr relays; tightened by
 * issue #288): parses as a URL, `wss:` scheme (plain `ws://` stays
 * rejected — relay signaling must be encrypted), non-empty host, and none
 * of the things a relay identity never carries: no fragment (`url.hash`)
 * and no userinfo (`username`/`password`). Uppercase scheme/host spellings
 * pass — the WHATWG parser lowercases both — as do explicit paths, queries
 * and the default `:443` port; surrounding whitespace is trimmed first.
 */
function isValidTrackerUrl(value: string): boolean {
  const url = parseUrl(value.trim())
  return (
    url !== null &&
    url.protocol === 'wss:' &&
    url.host !== '' &&
    url.hash === '' &&
    url.username === '' &&
    url.password === ''
  )
}

/**
 * Exported alias for the relay rule, named for what the list means since
 * issue #132 (Nostr relays) rather than for the persisted `trackers` field
 * name. Both names delegate to the identical rule; nothing else about it
 * changed. See the module docblock for why the field name stays `trackers`.
 * Note the legacy WebTorrent blocklist is a separate eviction pass, not
 * part of this rule — see `validateRelayEntry` for the full decision.
 */
export function isValidRelayUrl(value: string): boolean {
  return isValidTrackerUrl(value)
}

/**
 * Issue #288 — comparison key deciding whether two spellings are the same
 * relay: the WHATWG `href` of the parsed URL. The parser lowercases scheme
 * and host, strips the default `:443` port and serializes an empty path as
 * `/`, so `wss://relay.example`, `wss://relay.example/`,
 * `wss://relay.example:443` and `WSS://RELAY.example` are one relay, while
 * distinct paths and queries stay distinct relays. Callers validate before
 * comparing, so the fallback for unparseable input (the trimmed raw string
 * — which validation would reject anyway) is unreachable in practice; it
 * keeps this function total, like the rest of the module.
 */
export function relayIdentityKey(url: string): string {
  const parsed = parseUrl(url)
  return parsed === null ? url.trim() : parsed.href
}

/**
 * Issue #132 — true when the entry is one of the retired WebTorrent default
 * trackers (see `LEGACY_WEBTORRENT_TRACKERS`). Compared on the parsed
 * host+path key so a trimmed, differently-cased or trailing-slash spelling
 * of the same BitTorrent server is still evicted; see `legacyTrackerKey`.
 */
function isLegacyWebTorrentTracker(value: string): boolean {
  const url = parseUrl(value.trim())
  return url !== null && LEGACY_TRACKER_KEYS.has(legacyTrackerKey(url))
}

/** Why `validateRelayEntry` refused a candidate relay, in check order. */
export type RelayEntryReason = 'malformed' | 'not-allowed' | 'legacy-tracker' | 'duplicate' | 'full'

/** Issue #288 — result of gatekeeping one candidate relay entry. */
export type RelayEntryResult =
  | { ok: true; url: string }
  | { ok: false; reason: RelayEntryReason }

/**
 * Issue #288 — the single decision for adding one relay to the user's
 * list: `{ ok: true, url }` carries the trimmed user string (never a
 * canonicalized respelling — the stored value stays what the user typed)
 * when the entry is accepted, `{ ok: false, reason }` otherwise. The
 * checks run in a fixed order so a caller can always explain the first
 * problem:
 *
 * 1. `malformed` — unparseable, not `wss:` (plain `ws://` stays rejected)
 *    or an empty host (`wss://`, `wss://relay example`).
 * 2. `not-allowed` — well-formed but carries a fragment or credentials.
 * 3. `legacy-tracker` — one of the retired WebTorrent trackers (see
 *    `LEGACY_WEBTORRENT_TRACKERS`).
 * 4. `duplicate` — `relayIdentityKey` matches an entry of `current`.
 * 5. `full` — `current` already holds MAX_RELAYS entries; the cap refuses
 *    (it never evicts), so adding is the only mutation this gate allows.
 */
export function validateRelayEntry(
  candidate: string,
  current: readonly string[],
): RelayEntryResult {
  const trimmed = candidate.trim()
  const url = parseUrl(trimmed)
  if (url === null || url.protocol !== 'wss:' || url.host === '') {
    return { ok: false, reason: 'malformed' }
  }
  if (url.hash !== '' || url.username !== '' || url.password !== '') {
    return { ok: false, reason: 'not-allowed' }
  }
  if (isLegacyWebTorrentTracker(trimmed)) {
    return { ok: false, reason: 'legacy-tracker' }
  }
  // Defensive: JS callers may pass anything as `current`; treat it as an
  // empty list rather than throwing, like the rest of the module.
  const known = Array.isArray(current) ? current : []
  const identity = url.href
  if (known.some((entry) => relayIdentityKey(entry) === identity)) {
    return { ok: false, reason: 'duplicate' }
  }
  if (known.length >= MAX_RELAYS) {
    return { ok: false, reason: 'full' }
  }
  return { ok: true, url: trimmed }
}

/**
 * Keeps only well-formed `wss://` relay URLs (trimmed, no fragments, no
 * credentials — see `isValidTrackerUrl`), evicts the legacy WebTorrent
 * trackers (issue #132), then dedupes on `relayIdentityKey` (duplicates
 * keep the first spelling the user typed) and caps at MAX_RELAYS — in that
 * fixed order, with the cap LAST so junk, legacy or duplicate entries
 * ahead of a real relay cannot consume its slot and empty the list: a list
 * with survivors is only ever truncated, never emptied by the cap. A list
 * with no valid entry at all still normalizes to `[]` — the documented
 * default that lets `@trystero-p2p/nostr`'s `defaultRelayUrls` take over.
 */
export function normalizeTrackers(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const valid = raw
    .filter((entry): entry is string => typeof entry === 'string' && isValidTrackerUrl(entry))
    .map((entry) => entry.trim())
    .filter((entry) => !isLegacyWebTorrentTracker(entry))
  const unique: string[] = []
  const seen = new Set<string>()
  for (const entry of valid) {
    const identity = relayIdentityKey(entry)
    if (seen.has(identity)) continue
    seen.add(identity)
    unique.push(entry)
  }
  // The cap runs last (see the docblock above).
  return unique.slice(0, MAX_RELAYS)
}

const ICE_PROTOCOLS: readonly string[] = ['stun:', 'turn:', 'turns:']

/** ICE rule: parses as a URL, stun/turn(s) scheme, something after it. */
function isValidIceUrl(value: string): boolean {
  const url = parseUrl(value.trim())
  return url !== null && ICE_PROTOCOLS.includes(url.protocol) && url.href !== url.protocol
}

/**
 * Rebuilds one ICE entry from the only fields gritos understands (§6.3):
 * `urls` as a string or string array of stun:/turn:/turns: URLs, plus
 * optional string `username`/`credential`. Any other key (or shape) is
 * dropped so nothing unvetted reaches `RTCPeerConnection`. Issue #30: the
 * `credential` only survives when the caller keeps credentials.
 */
function normalizeIceServer(raw: unknown, keepCredentials: boolean): RTCIceServer | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const rawUrls: unknown = record.urls
  const candidates: readonly unknown[] = Array.isArray(rawUrls) ? rawUrls : [rawUrls]
  if (candidates.length === 0) return null
  const urls: string[] = []
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !isValidIceUrl(candidate)) return null
    urls.push(candidate.trim())
  }
  const server: RTCIceServer = { urls: urls.length === 1 ? urls[0] : urls }
  if (typeof record.username === 'string') server.username = record.username
  if (keepCredentials && typeof record.credential === 'string') {
    server.credential = record.credential
  }
  return server
}

/**
 * Validates and rebuilds a list of ICE server entries via `normalizeIceServer`.
 * Passing `keepCredentials = false` guarantees TURN `credential` fields never
 * survive (used by settings rehydration when `rememberTurnCredentials` is off
 * and by setup links, which must never carry secrets).
 */
export function normalizeIceServers(raw: unknown, keepCredentials: boolean): RTCIceServer[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((entry) => normalizeIceServer(entry, keepCredentials))
    .filter((server): server is RTCIceServer => server !== null)
}

/**
 * Issue #432 — the strict single-entry ICE validation for the runtime
 * configuration (`GritosConfig.iceServers`): rebuilds one entry through the
 * exact rules settings rehydration applies (`normalizeIceServer` — urls as a
 * string or string array of stun:/turn:/turns: URLs, optional string
 * username/credential, every other key dropped), KEEPING credentials: a
 * runtime config is process memory the host owns, not persisted storage, so
 * the #30 credential-stripping (a storage concern) does not apply here.
 * Returns the rebuilt entry, or null when the entry is junk — the config
 * layer turns null into a structured `invalid_config` error instead of the
 * silent drop rehydration performs.
 */
export function validateIceServerEntry(raw: unknown): RTCIceServer | null {
  return normalizeIceServer(raw, true)
}

function normalizeMaxActiveRooms(raw: unknown, fallback: Settings): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback.maxActiveRooms
  return Math.min(MAX_ACTIVE_ROOMS, Math.max(MIN_ACTIVE_ROOMS, Math.trunc(raw)))
}

/**
 * Issue #95 — canonical fingerprint rule: after `canonicalFingerprint`
 * (whitespace stripped, uppercased — the same normalizer the DM derivation
 * and the TOFU pin comparison run) the value must be exactly 32 hex chars,
 * i.e. the 8×4 display groups concatenated. Both the spaced display form
 * and the compact form are accepted, in either hex case.
 */
export function isValidFingerprint(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9A-F]{32}$/.test(canonicalFingerprint(value))
}

/**
 * Issue #95 — keeps only well-formed entries of the persisted mute list,
 * deduplicated and in canonical form. A list over MAX_MUTED_FINGERPRINTS
 * unique entries cannot be produced by the app (the store helper refuses
 * the 101st), so it is corrupt or hostile: it is rejected wholesale —
 * falling back to [] — rather than silently evicting user mutes.
 */
function normalizeMutedFingerprints(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const muted = raw
    .filter((entry): entry is string => isValidFingerprint(entry))
    .map((entry) => canonicalFingerprint(entry))
  const unique = [...new Set(muted)]
  return unique.length > MAX_MUTED_FINGERPRINTS ? [] : unique
}

/**
 * Issue #30 — shallow-copies each ICE entry without its `credential`
 * (`urls`/`username` and any other field survive). Used on the persist path
 * when `rememberTurnCredentials` is off so the stored `gritos:settings`
 * JSON never carries TURN secrets.
 */
export function stripIceCredentials(servers: readonly RTCIceServer[]): RTCIceServer[] {
  return servers.map((server) => {
    const copy = { ...server }
    delete copy.credential
    return copy
  })
}

/**
 * Validates a parsed `gritos:settings` value against the `Settings` schema.
 * Non-object payloads (corrupt shape, `"[]"`, `42`, `null`, arrays) come
 * back as fresh defaults; objects are validated field by field and unknown
 * keys never survive. `fallback` supplies the documented defaults (spec
 * §8.1) so this module stays a pure helper with no store dependency.
 * Issue #30: `rememberTurnCredentials` is resolved first so the ICE pass
 * can honor it — with the toggle off, rehydrated `credential` fields are
 * dropped (see the module comment above).
 */
export function normalizeSettings(raw: unknown, fallback: Settings): Settings {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ...fallback }
  const record = raw as Record<string, unknown>
  const rememberTurnCredentials =
    typeof record.rememberTurnCredentials === 'boolean'
      ? record.rememberTurnCredentials
      : fallback.rememberTurnCredentials
  // Issue #132 — `relays` input alias: the persisted field name stays
  // `trackers` for storage compatibility (a rename would orphan the value in
  // every existing `gritos:settings` record and break every store consumer),
  // but exported/hand-written settings may already speak the new relay
  // vocabulary. Precedence: `record.trackers` wins when it is an array,
  // `record.relays` is used when the trackers field is not an array, and
  // anything else falls back to `normalizeTrackers`' [] default. Both inputs
  // run through the identical validation + legacy-eviction pass.
  const rawRelayList: unknown = Array.isArray(record.trackers)
    ? record.trackers
    : Array.isArray(record.relays)
      ? record.relays
      : undefined
  return {
    autoJoinLobby:
      typeof record.autoJoinLobby === 'boolean' ? record.autoJoinLobby : fallback.autoJoinLobby,
    trackers: normalizeTrackers(rawRelayList),
    iceServers: normalizeIceServers(record.iceServers, rememberTurnCredentials),
    maxActiveRooms: normalizeMaxActiveRooms(record.maxActiveRooms, fallback),
    theme: THEMES.includes(record.theme as ThemeChoice)
      ? (record.theme as ThemeChoice)
      : fallback.theme,
    notifications:
      typeof record.notifications === 'boolean' ? record.notifications : fallback.notifications,
    rememberRooms:
      typeof record.rememberRooms === 'boolean' ? record.rememberRooms : fallback.rememberRooms,
    rememberTurnCredentials,
    mutedFingerprints: normalizeMutedFingerprints(record.mutedFingerprints),
    shareHistory:
      typeof record.shareHistory === 'boolean' ? record.shareHistory : fallback.shareHistory,
    globalDm: typeof record.globalDm === 'boolean' ? record.globalDm : fallback.globalDm,
    language: LANGUAGES.includes(record.language as LanguageSetting)
      ? (record.language as LanguageSetting)
      : fallback.language,
    // Audit C10 — same enum pass as `theme`/`language`: only 's'/'m'/'l'
    // survive verbatim, anything else falls back to 'm' (the untouched
    // Tailwind scale).
    textSize: TEXT_SIZES.includes(record.textSize as TextSizeChoice)
      ? (record.textSize as TextSizeChoice)
      : fallback.textSize,
    // Audit D15 — same enum pass: only 'send'/'newline' survive verbatim,
    // anything else falls back to 'send' (the untouched Enter-sends
    // behavior — an upgrade never silently rewrites the composer).
    composerEnter: COMPOSER_ENTER_MODES.includes(record.composerEnter as ComposerEnterChoice)
      ? (record.composerEnter as ComposerEnterChoice)
      : fallback.composerEnter,
    // Audit E10 — same boolean pass as `notifications`/`rememberRooms`:
    // type-checked, defaulting to true (the Suggested section starts
    // expanded — the untouched sidebar).
    showSuggestedRooms:
      typeof record.showSuggestedRooms === 'boolean'
        ? record.showSuggestedRooms
        : fallback.showSuggestedRooms,
    // Issue #321 — same boolean pass as `shareHistory`/`globalDm`:
    // type-checked, defaulting to false (the stats HUD is a pure local
    // diagnostic that never runs silently — off means zero
    // timers/sampling, R4).
    statsHud: typeof record.statsHud === 'boolean' ? record.statsHud : fallback.statsHud,
    // Issue #320 — same enum pass as `theme`/`language`/`textSize`/
    // `composerEnter`: only the five CALL_QUALITY_PREFS literals survive
    // verbatim, anything else (garbage, a guessed neighbor, a number) falls
    // back to 'auto' (the ladder-following default — an unknown value is
    // never promoted to a tier).
    callQuality: CALL_QUALITY_PREFS.includes(record.callQuality as CallQualityPref)
      ? (record.callQuality as CallQualityPref)
      : fallback.callQuality,
    // Issue #400 — strict string-or-null (see `normalizePreferredDeviceId`):
    // null is the browser default and survives; junk of any shape, the empty
    // string included, falls back to null so the capture constraints never
    // carry an unmatchable deviceId.
    preferredCameraId: normalizePreferredDeviceId(
      record.preferredCameraId,
      fallback.preferredCameraId,
    ),
    preferredMicId: normalizePreferredDeviceId(record.preferredMicId, fallback.preferredMicId),
    // Issue #405 — same enum pass as `theme`/`language`/`textSize`/
    // `composerEnter`/`callQuality`: only the two DM_POLICIES literals
    // survive verbatim, anything else (garbage, a guessed neighbor, a
    // number) falls back to 'everyone' — the untouched behavior. An unknown
    // value is never promoted to the stricter gate: the default must stay
    // open, the restriction is always the user's explicit choice.
    dmPolicy: DM_POLICIES.includes(record.dmPolicy as DmPolicy)
      ? (record.dmPolicy as DmPolicy)
      : fallback.dmPolicy,
  }
}
