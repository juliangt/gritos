import { describe, expect, it } from 'vitest'
import { generateNickname, NICKNAME_ADJECTIVES, NICKNAME_NOUNS } from '../src/lib/nickname'
import { normalizeRoomName, ROOM_NAME_PATTERN } from '../src/lib/p2p/roomManager'
import {
  DEFAULT_ROOM_NAME,
  generateRoomName,
  isDefaultRoomDraft,
} from '../src/lib/roomNames'

/**
 * Issue #292 — the room generator re-uses the nickname wordlists verbatim
 * (decision 2: one curated source) into a FOUR-word draw
 * ('noun-adjective-noun-adjective', the 2026-12-07 review shape). The RF-02
 * room rules (normalizeRoomName / ROOM_NAME_PATTERN, defined in
 * lib/p2p/roomManager.ts) are asserted HERE because the pure generator
 * module itself must not import roomManager (that would drag trystero +
 * i18n into it).
 */

/** Generated shape: two lowercase noun-adjective pairs, three hyphens. */
const GENERATED_PATTERN = /^[a-z]+-[a-z]+-[a-z]+-[a-z]+$/

describe('generateRoomName (issue #292: home-room picker)', () => {
  it('produces valid four-word room names', () => {
    for (let i = 0; i < 200; i += 1) {
      const name = generateRoomName()
      expect(typeof name).toBe('string')
      expect(name).not.toBe('')
      expect(name).toMatch(GENERATED_PATTERN)
      // Exactly two noun-adjective pairs: the segments alternate kinds.
      const segments = name.split('-')
      expect(segments).toHaveLength(4)
      expect(NICKNAME_NOUNS).toContain(segments[0])
      expect(NICKNAME_ADJECTIVES).toContain(segments[1])
      expect(NICKNAME_NOUNS).toContain(segments[2])
      expect(NICKNAME_ADJECTIVES).toContain(segments[3])
    }
  })

  it('every draw passes the RF-02 room-name rules', () => {
    for (let i = 0; i < 200; i += 1) {
      const name = generateRoomName()
      expect(name).toMatch(ROOM_NAME_PATTERN)
      // Explicit 32-char cap (ROOM_NAME_PATTERN already enforces it).
      expect(name.length).toBeGreaterThanOrEqual(1)
      expect(name.length).toBeLessThanOrEqual(32)
      // Already normalized: trim → lowercase → whitespace→'-' is the
      // identity on the draw, so normalizeRoomName returns it unchanged.
      expect(normalizeRoomName(name)).toBe(name)
    }
  })

  it('never repeats the immediately previous draw', () => {
    let previous = generateRoomName()
    for (let i = 0; i < 300; i += 1) {
      const next = generateRoomName()
      expect(next).not.toBe(previous)
      previous = next
    }
  })

  it('is independent of the nickname generator state', () => {
    // Interleave both generators: each must keep avoiding only its OWN
    // previous draw (roomNames holds separate module-level state from
    // nickname's `lastGenerated`), with no errors and no repeats.
    let previousRoom = generateRoomName()
    let previousNick = generateNickname()
    for (let i = 0; i < 300; i += 1) {
      const nextRoom = generateRoomName()
      expect(nextRoom).not.toBe(previousRoom)
      const nextNick = generateNickname()
      expect(nextNick).not.toBe(previousNick)
      previousRoom = nextRoom
      previousNick = nextNick
    }
  })

  it('draws stay RF-02-compliant across interleaved nickname calls', () => {
    // The sharper half of independence: a nickname drawn between two
    // room draws must not disturb the room generator's own guarantees.
    for (let i = 0; i < 100; i += 1) {
      const roomA = generateRoomName()
      const nick = generateNickname()
      const roomB = generateRoomName()
      expect(roomB).not.toBe(roomA)
      expect(normalizeRoomName(roomB)).toBe(roomB)
      // Cosmetic: the two wordlists are shared, so a nickname and a room
      // name may legitimately collide in form — nothing to assert there.
      expect(typeof nick).toBe('string')
    }
  })
})

describe('roomNames wordlists (issue #292: modulo-indexing safety)', () => {
  it('re-uses the non-empty curated nickname lists', () => {
    // The empty-draw-list degenerate case is unreachable by construction:
    // `% list.length` stays safe because both lists are non-empty.
    expect(NICKNAME_NOUNS.length).toBeGreaterThan(0)
    expect(NICKNAME_ADJECTIVES.length).toBeGreaterThan(0)
    // Every index the modulo can produce maps to a defined string.
    for (const word of [...NICKNAME_NOUNS, ...NICKNAME_ADJECTIVES]) {
      expect(word).toBeDefined()
      expect(word).not.toBe('')
      expect(word).toMatch(/^[a-z]+$/)
    }
  })

  it('four-word combinations can exceed the cap, so the retry carries the compliance', () => {
    // The two-word draw fit the 32-char cap by construction; four words do
    // NOT (the longest pair of nouns + adjectives blows past it), which is
    // exactly why generateRoomName's retry loop redraws over-length
    // candidates. Pin both halves of that fact deterministically.
    const longestNouns = [...NICKNAME_NOUNS].sort((a, b) => b.length - a.length)
    const longestAdjectives = [...NICKNAME_ADJECTIVES].sort((a, b) => b.length - a.length)
    const worst = `${longestNouns[0]}-${longestAdjectives[0]}-${longestNouns[1]}-${longestAdjectives[1]}`
    expect(worst.length).toBeGreaterThan(32)
    // …and every REAL draw (500 rounds — the retry discipline in action)
    // stays inside the RF-02 rules.
    for (let i = 0; i < 500; i += 1) {
      const name = generateRoomName()
      expect(name).toMatch(ROOM_NAME_PATTERN)
      expect(name.length).toBeLessThanOrEqual(32)
      expect(normalizeRoomName(name)).toBe(name)
    }
  })
})

describe('the lobby default draft (issue #292 review)', () => {
  it('pins the default name and the untouched-draft predicate', () => {
    // The field arrives written with the shared default room itself: the
    // visible starting state IS today's destination, so Enter on the
    // untouched default must never become a decision-1b "choice".
    expect(DEFAULT_ROOM_NAME).toBe('lobby')
    // A drawn name can never BE the default (four segments vs one), so a
    // die press is always a real choice.
    for (let i = 0; i < 50; i += 1) {
      expect(generateRoomName()).not.toBe(DEFAULT_ROOM_NAME)
    }
  })

  it('isDefaultRoomDraft accepts the untouched states and refuses real choices', () => {
    // Untouched: the literal default (any case/whitespace — the same
    // trimming the RF-02 normalization applies) or an emptied field.
    expect(isDefaultRoomDraft('lobby')).toBe(true)
    expect(isDefaultRoomDraft('  LOBBY  ')).toBe(true)
    expect(isDefaultRoomDraft('')).toBe(true)
    expect(isDefaultRoomDraft('   ')).toBe(true)
    // A real choice: any drawn or typed room name.
    expect(isDefaultRoomDraft('midnight-owl')).toBe(false)
    expect(isDefaultRoomDraft('fog-still-fox-bold')).toBe(false)
    expect(isDefaultRoomDraft('no!!!')).toBe(false)
    // 'lobby'-prefixed names are NOT the default — only the literal name.
    expect(isDefaultRoomDraft('lobby2')).toBe(false)
    expect(isDefaultRoomDraft('my-lobby')).toBe(false)
  })
})
