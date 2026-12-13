/**
 * Room helpers shared by the sidebar/header (RF-02/RF-05). Kept out of
 * component files so they stay unit-testable and eslint react-refresh-clean.
 *
 * Issue #119 phase 2 — i18n: the user-facing strings live in
 * `src/i18n/en.ts` (`settings.*`, `feed.*`, `chat.*`, `errors.*`). The plain
 * constants are LEGACY SHIMS for the test suites that import them (resolved
 * ONCE at module load — NOT locale-live); component consumers must use
 * `t('key')` instead. `roomStatusText` is a builder: locale-live on every
 * call.
 */

import { t } from '../i18n/index'
import type { LinkPath } from './p2p/transportStats'
import {
  connectionStatusText,
  type AppState,
  type DmChannel,
  type Room,
} from '../stores/useAppStore'

/** Spec RF-02 / §10.1 — suggested rooms offered in the sidebar. */
export const SUGGESTED_ROOMS: readonly string[] = ['lobby', 'general', 'dev', 'random']

/**
 * Audit E10 (P3, umbrella #166) — the sidebar's room-filter input renders
 * only when the user's OWN room rows (active + recent, the lists that grow
 * with use) exceed this count. 8 = the default full sidebar (4 suggestions
 * + the + Join entry) plus a handful of real rooms: below it a plain scan
 * beats typing; at 9+ rows the filter earns its row. Presentation-only —
 * it gates no data, so it is deliberately NOT persisted (unlike the E10
 * Suggested disclosure, which is a preference).
 */
export const ROOM_SEARCH_THRESHOLD = 8

/** RF-02 — inline validation message for a non-normalizable room name.
 * Legacy shim (module-load resolution; see the module docblock). */
export const INVALID_ROOM_NAME_TEXT = t('settings.invalidRoomName')

/**
 * RF-05 — placeholder stored/rendered when a room chat arrives encrypted
 * and cannot be opened (theoretical no-key/derivation-collision case): the
 * raw ciphertext must NEVER reach the feed as text.
 * Legacy shim (module-load resolution; see the module docblock).
 */
export const ENCRYPTED_MESSAGE_PLACEHOLDER = t('feed.encryptedPlaceholder')

/**
 * RF-05 — one-line explanation shown under the encrypted-room password field.
 * Issue #31 — the second sentence makes the recents behavior explicit: the
 * name of a password room is never saved in this browser (session-only).
 * Legacy shim (module-load resolution; see the module docblock).
 */
export const ENCRYPTED_ROOM_HINT = t('settings.encryptedRoomHint')

/** RF-05 — inline error when the encrypted-room toggle is on but the field is empty.
 * Legacy shim (module-load resolution; see the module docblock). */
export const EMPTY_ROOM_PASSWORD_TEXT = t('settings.emptyRoomPassword')

/**
 * RNF-07 — text of the non-blocking banner shown at the top of the chat
 * area while any active room sits in the `error` state (§10.3 wording).
 * Legacy shim (module-load resolution; see the module docblock).
 */
export const NETWORK_ERROR_BANNER_TEXT = t('chat.networkErrorBanner')

/**
 * Issue #125 — subtle line under the header status while a room latched the
 * peerless hint: the §10.3 heuristic expired over REACHABLE trackers with
 * zero peers, so the room stays `searching` (an empty room is not a broken
 * network) and this says so without the error banner's wording.
 * Legacy shim (module-load resolution; see the module docblock).
 */
export const PEERLESS_ROOM_HINT_TEXT = t('chat.peerlessHint')

/**
 * Issue #43 — text of the non-blocking banner shown at the top of the chat
 * area when the page runs outside a secure context (plain HTTP on a LAN IP):
 * Web Crypto and WebRTC are unavailable, so the #lobby auto-join is skipped
 * up front instead of rejecting silently. The '(insecure context)' phrasing
 * matches the onboarding error.
 * Legacy shim (module-load resolution; see the module docblock).
 */
export const INSECURE_CONTEXT_BANNER_TEXT = t('chat.insecureContextBanner')

/**
 * §10.3/RF-05 — the visible header status line. A password room that
 * exhausted the error heuristic without finding any peer shows the single
 * not-found message (wrong password and nonexistent room are
 * indistinguishable by design, so one wording covers both —
 * `errors.roomNotFound`). Every other state keeps the exact §10.3 templates
 * (see connectionStatusText) — EXCEPT the tracker error of a public room
 * (audit E1): the §10.3 sentence there is the NetworkErrorBanner's own
 * wording, so the header renders the short `chat.statusErrorShort` label
 * instead and the banner keeps owning the detail (the header dot's
 * tooltip/accessible name carries the full sentence — see ChatHeader).
 * Issue #295 (R6) — a connected room whose sampled transport is determinable
 * gains the transport suffix through `connectionStatusText` (the room's
 * `linkSummary`). Locale-live: resolves on every call.
 */
export function roomStatusText(
  room: Pick<Room, 'hasPassword' | 'status' | 'name' | 'peers' | 'linkSummary'>,
): string {
  if (room.hasPassword && room.status === 'error') {
    return t('errors.roomNotFound', { name: room.name })
  }
  if (room.status === 'error') {
    return t('chat.statusErrorShort')
  }
  return connectionStatusText(room.status, room.peers.length, room.linkSummary)
}

/**
 * Issue #295 (R6) — the per-peer transport detail for the status dot's
 * tooltip/accessible name: counts the determinable paths of the room's last
 * sample and composes them from the EXISTING `chat.linkDirect`/`chat.linkRelay`
 * keys and the numbers — no new i18n key ('2 direct P2P · 1 via TURN').
 * Null when nothing is determinable (no sample, every path 'unknown', or an
 * empty room): the dot keeps its plain label — honesty over completeness.
 * Locale-live: resolves on every call.
 */
export function roomLinkDetail(room: Pick<Room, 'linkPaths'>): string | null {
  const paths: Record<string, LinkPath> = room.linkPaths ?? {}
  let direct = 0
  let relay = 0
  for (const path of Object.values(paths)) {
    if (path === 'direct') direct += 1
    else if (path === 'relay') relay += 1
  }
  if (direct === 0 && relay === 0) return null
  const parts: string[] = []
  if (direct > 0) parts.push(`${direct} ${t('chat.linkDirect')}`)
  if (relay > 0) parts.push(`${relay} ${t('chat.linkRelay')}`)
  return parts.join(' · ')
}

/**
 * Issue #386 (task 6) — the active room's mode, as the chat-header badge
 * states it (the badge rides the title row so a silent public-branch
 * downgrade — a `#room=` link — or any same-name mode confusion is visible
 * at a glance, in every session). Precedence is a defensive invariant: the
 * sealed marker WINS even if `hasPassword` were somehow true — sealed rooms
 * have NO password (issue #294: the passphrase never travels), so a record
 * carrying both markers is malformed and must still read as its real mode,
 * never leak a 'private' claim. The three same-name rooms (`#lobby`
 * public/private/sealed) are DIFFERENT store records (different derived
 * roomIds), each carrying its own memory-only mode markers — the badge
 * follows the room record and flips on leave→rejoin in another mode.
 * Deliberately i18n-free (like the roomStatusText siblings): locale-live
 * callers render the word through the `chat.modeBadge*` keys.
 */
export function roomModeBadge(
  room: Pick<Room, 'hasPassword' | 'sealed'>,
): 'public' | 'private' | 'sealed' {
  if (room.sealed === true) return 'sealed'
  if (room.hasPassword === true) return 'private'
  return 'public'
}

/**
 * Audit E2 — the room/DM listing seam of the header room switcher: every
 * active room plus every open DM channel (room-backed first, manual after —
 * the exact order the Sidebar/DmList pair renders). Pure, so the switcher's
 * menu stays a thin view over the same store slices the sidebar reads, and
 * audit E3's quick switcher can reuse the same listing without re-deriving
 * it (kept out of the component file per the module docblock above).
 */
export function switcherEntries(state: Pick<AppState, 'rooms' | 'dms' | 'manualDms'>): {
  rooms: Room[]
  dms: DmChannel[]
} {
  return {
    rooms: Object.values(state.rooms),
    dms: [...Object.values(state.dms), ...Object.values(state.manualDms)],
  }
}

/**
 * Issue #294 — the wrong-passphrase predicate for the sealed-room hint:
 * true when a SEALED room's feed is placeholder-DOMINATED while peers are
 * present — the join succeeded (the swarm is public by design), peers are
 * visibly talking, but their sealed rows keep failing to open, which is
 * what a wrong passphrase looks like in this mode. Derived entirely from
 * store state the UI already subscribes to (no counter, no manager seam):
 * placeholder rows are the `encrypted: true` chat rows, readable rows are
 * the rest (own echoes included). The "clears itself" rules fall out of the
 * derivation: a row successfully decrypting grows the readable count past
 * the placeholders (one-off seal failure inside an honest room never
 * dominates), and peers dropping to zero returns false. System lines
 * (join/leave, FIFO separators) never count on either side. Locale-live
 * callers render `chat.sealedWrongPassphraseHint` when this is true — a
 * calm dismissible hint, never an error state.
 */
export function sealedWrongPassphraseHintVisible(
  room: Pick<Room, 'sealed' | 'peers' | 'messages'>,
): boolean {
  if (room.sealed !== true) return false
  if (room.peers.length === 0) return false
  let placeholders = 0
  let readable = 0
  for (const message of room.messages) {
    if (message.kind === 'system') continue
    if (message.encrypted) placeholders += 1
    else readable += 1
  }
  return placeholders > 0 && placeholders > readable
}
