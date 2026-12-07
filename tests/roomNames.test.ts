import { describe, expect, it } from 'vitest'
import { generateNickname, NICKNAME_ADJECTIVES, NICKNAME_NOUNS } from '../src/lib/nickname'
import { normalizeRoomName, ROOM_NAME_PATTERN } from '../src/lib/p2p/roomManager'
import { generateRoomName } from '../src/lib/roomNames'

/**
 * Issue #292 — the room generator re-uses the nickname wordlists verbatim
 * (decision 2: one curated source), so every draw must be a lowercase
 * noun-adjective pair. The RF-02 room rules (normalizeRoomName /
 * ROOM_NAME_PATTERN, defined in lib/p2p/roomManager.ts) are asserted HERE
 * because the pure generator module itself must not import roomManager
 * (that would drag trystero + i18n into it).
 */

/** Generated shape: lowercase noun-adjective, ascii charset, one hyphen. */
const GENERATED_PATTERN = /^[a-z]+-[a-z]+$/

describe('generateRoomName (issue #292: home-room picker)', () => {
  it('produces valid noun-adjective room names', () => {
    for (let i = 0; i < 200; i += 1) {
      const name = generateRoomName()
      expect(typeof name).toBe('string')
      expect(name).not.toBe('')
      expect(name).toMatch(GENERATED_PATTERN)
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

  it('every noun-adjective combination passes the RF-02 rules', () => {
    // Full compliance proof by construction: normalizeRoomName is the
    // identity on all ~60×60 combinations, none exceeds the 32-char cap.
    let longest = ''
    for (const noun of NICKNAME_NOUNS) {
      for (const adjective of NICKNAME_ADJECTIVES) {
        const combination = `${noun}-${adjective}`
        expect(combination).toMatch(ROOM_NAME_PATTERN)
        expect(normalizeRoomName(combination)).toBe(combination)
        if (combination.length > longest.length) longest = combination
      }
    }
    expect(longest.length).toBeLessThanOrEqual(32)
  })
})
