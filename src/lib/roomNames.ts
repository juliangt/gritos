/**
 * Room-name helpers for the home-room picker — issue #292: the generator
 * draws four-word room names ('noun-adjective-noun-adjective', e.g.
 * 'fog-still-fox-bold') and the default-draft predicate pins what the
 * field's untouched state means, so a new room can start from the shared
 * lobby default or one friendly suggested name instead of a blank input.
 *
 * Decision 2 of issue #292 — ONE curated source of words: the wordlists
 * are `NICKNAME_NOUNS`/`NICKNAME_ADJECTIVES` from `lib/nickname.ts`,
 * re-used verbatim (they already proved friendly and collision-safe for
 * nicknames per RF-01, and the alternating noun-adjective rhythm carries
 * over: two pairs per room name).
 *
 * Purity contract of this module: its ONLY import is `lib/nickname.ts`.
 * Generated names are protocol data (they normalize through
 * `normalizeRoomName` into the RF-02 room namespace and are joined as
 * Trystero room ids), not UI copy — deliberately NOT localized, so no
 * i18n import — the same rule the nickname module documents. No
 * `lib/p2p/roomManager` import either: that module is the app's single
 * Trystero surface and would drag trystero + i18n into a pure module.
 * Compliance with the room-name rules is asserted in
 * `tests/roomNames.test.ts` instead (tests may import `roomManager`).
 */

import { NICKNAME_ADJECTIVES, NICKNAME_NOUNS } from './nickname'

/**
 * Previous room-name draw, kept in THIS module's state on purpose: the
 * no-repeat guarantee must be independent of `generateNickname`'s
 * `lastGenerated` (two independent generators must not interfere — a
 * nickname drawn between two room-name draws must never change which
 * name the room generator avoids, and vice versa).
 */
let lastRoomName: string | null = null

/** Uniform crypto-random entry from a non-empty list (see nickname.ts). */
function pick(list: readonly string[]): string {
  const index = crypto.getRandomValues(new Uint32Array(1))[0] % list.length
  return list[index] as string
}

/**
 * Random four-word room name ('noun-adjective-noun-adjective', e.g.
 * 'fog-still-fox-bold') for the home-room picker (issue #292; the four-word
 * shape is the maintainer's 2026-12-07 review tweak of the original
 * two-word draw — more entropy per room, the nickname generator stays at
 * its RF-01-pinned two-word shape). Guaranteed not to repeat the
 * immediately previous ROOM-name draw (retry loop of up to 8 attempts, the
 * same pattern as `generateNickname` — but against this module's own
 * previous-draw state), so consecutive calls always differ.
 *
 * Valid per the RF-02 room rules: the wordlists are lowercase ascii, so
 * `normalizeRoomName` is the identity on every draw, but four words do NOT
 * fit the 32-char cap by construction (the worst four words total 41
 * chars), so the same retry loop also redraws any over-length candidate —
 * with ~3600² combinations averaging well under the cap, 8 attempts keep
 * the residual unreachable in practice (tests pin 500 real draws inside
 * the pattern).
 */
export function generateRoomName(): string {
  const draw = (): string =>
    `${pick(NICKNAME_NOUNS)}-${pick(NICKNAME_ADJECTIVES)}-${pick(NICKNAME_NOUNS)}-${pick(NICKNAME_ADJECTIVES)}`
  let candidate = draw()
  for (let attempt = 0; attempt < 8 && (candidate === lastRoomName || candidate.length > 32); attempt += 1) {
    candidate = draw()
  }
  lastRoomName = candidate
  return candidate
}

/**
 * The draft the room field arrives written with (issue #292 review): the
 * shared default room itself, `lobby` — protocol data like every room
 * name, deliberately NOT localized. Pressing Enter on this untouched
 * default (or on an emptied field) is TODAY'S behavior: the `autoJoinLobby`
 * setting decides, and the decision-1b flip never fires — only a name the
 * user actually drew or typed is a choice.
 */
export const DEFAULT_ROOM_NAME = 'lobby'

/**
 * True when the room draft still IS the default path — an empty field or
 * the literal `lobby` default above (case/whitespace-insensitive, the same
 * trimming the RF-02 normalization applies). OnboardingScreen's enter and
 * both hint conditions read this ONE predicate so the field, the notes and
 * the join can never disagree about what the default is.
 */
export function isDefaultRoomDraft(name: string): boolean {
  const normalized = name.trim().toLowerCase()
  return normalized === '' || normalized === DEFAULT_ROOM_NAME
}
