import { describe, expect, it } from 'vitest'
import { GROUP_WINDOW_MS, belongsToGroup } from '../src/lib/feed'
import type { Message } from '../src/stores/useAppStore'

/**
 * Audit D5 (P2) — the pure grouping rule behind the feed's consecutive-
 * message grouping (lib/feed.ts `belongsToGroup`): a message continues the
 * previous message's group iff both are regular (non-system) rows of the
 * same author, sitting within five minutes of each other on the same local
 * calendar day. Day boundaries break groups even inside the window — the
 * seam audit D6 (day separators) builds on.
 */

let sequence = 0

function row(overrides: Partial<Message> = {}): Message {
  sequence += 1
  return {
    id: `m${sequence}`,
    roomId: 'room-1',
    authorId: 'peer-1',
    authorNick: 'luna-cauta',
    text: 'hola',
    ts: 1_760_000_000_000,
    encrypted: false,
    status: 'delivered',
    kind: 'user',
    ...overrides,
  }
}

describe('belongsToGroup — the audit D5 grouping rule', () => {
  it('uses a five-minute window', () => {
    expect(GROUP_WINDOW_MS).toBe(5 * 60 * 1000)
  })

  it('groups the same author within the window', () => {
    const prev = row({ ts: 1_760_000_000_000 })
    const curr = row({ ts: 1_760_000_000_000 + 60_000 })
    expect(belongsToGroup(prev, curr)).toBe(true)
  })

  it('groups right at the five-minute boundary (delta ≤ window)', () => {
    const prev = row({ ts: 1_760_000_000_000 })
    const curr = row({ ts: 1_760_000_000_000 + GROUP_WINDOW_MS })
    expect(belongsToGroup(prev, curr)).toBe(true)
  })

  it('breaks on a six-minute gap', () => {
    const prev = row({ ts: 1_760_000_000_000 })
    const curr = row({ ts: 1_760_000_000_000 + 6 * 60 * 1000 })
    expect(belongsToGroup(prev, curr)).toBe(false)
  })

  it('breaks one millisecond past the window', () => {
    const prev = row({ ts: 1_760_000_000_000 })
    const curr = row({ ts: 1_760_000_000_000 + GROUP_WINDOW_MS + 1 })
    expect(belongsToGroup(prev, curr)).toBe(false)
  })

  it('breaks on a different authorId even with the same nickname (the spoof case)', () => {
    // The Message shape carries no fingerprint: the group key is authorId —
    // the transport peer identity. Two peers announcing the same nick have
    // different transport identities (hence different fingerprints), so a
    // spoofed nick can never merge into the imitated author's group.
    const prev = row({ authorId: 'peer-alice-1a2b', authorNick: 'alice' })
    const curr = row({ authorId: 'peer-mallory-9c8d', authorNick: 'alice' })
    expect(belongsToGroup(prev, curr)).toBe(false)
  })

  it('keeps one author grouped across an envelope-nickname change', () => {
    const prev = row({ authorNick: 'luna-cauta' })
    const curr = row({ authorNick: 'luna-nueva', ts: 1_760_000_000_000 + 30_000 })
    expect(belongsToGroup(prev, curr)).toBe(true)
  })

  it('breaks on a local-day change even within the window (the D6 hook)', () => {
    const beforeMidnight = new Date(2026, 5, 15, 23, 59, 0).getTime()
    const afterMidnight = new Date(2026, 5, 16, 0, 0, 0).getTime()
    expect(afterMidnight - beforeMidnight).toBe(60_000) // one minute apart
    expect(belongsToGroup(row({ ts: beforeMidnight }), row({ ts: afterMidnight }))).toBe(false)
  })

  it('keeps grouping on the same local day inside the window (control)', () => {
    const earlier = new Date(2026, 5, 15, 12, 0, 0).getTime()
    const later = new Date(2026, 5, 15, 12, 1, 0).getTime()
    expect(belongsToGroup(row({ ts: earlier }), row({ ts: later }))).toBe(true)
  })

  it('breaks when the previous row is a system line', () => {
    const prev = row({ kind: 'system', authorId: 'system', authorNick: '', text: '— join —' })
    const curr = row({ ts: 1_760_000_000_000 + 1_000 })
    expect(belongsToGroup(prev, curr)).toBe(false)
  })

  it('breaks when the current row is a system line', () => {
    const prev = row({ ts: 1_760_000_000_000 })
    const curr = row({ kind: 'system', authorId: 'system', authorNick: '', text: '— join —' })
    expect(belongsToGroup(prev, curr)).toBe(false)
  })

  it('treats a missing kind as a regular message (the store convention)', () => {
    const prev = row({ kind: undefined })
    const curr = row({ kind: undefined, ts: 1_760_000_000_000 + 1_000 })
    expect(belongsToGroup(prev, curr)).toBe(true)
  })

  it('never groups a missing/unknown (non-finite) timestamp on either side', () => {
    const good = row({ ts: 1_760_000_000_000 })
    expect(belongsToGroup(row({ ts: Number.NaN }), good)).toBe(false)
    expect(belongsToGroup(good, row({ ts: Number.NaN }))).toBe(false)
    expect(belongsToGroup(row({ ts: Number.POSITIVE_INFINITY }), good)).toBe(false)
    expect(belongsToGroup(good, row({ ts: Number.POSITIVE_INFINITY }))).toBe(false)
    expect(belongsToGroup(row({ ts: Number.NaN }), row({ ts: Number.NaN }))).toBe(false)
  })

  it('tolerates a small receiver-clock skew inside the window', () => {
    // Arrival order is ts-repaired only within ±2 s and author clocks are
    // skew-tolerated ±90 s: a slightly inverted pair of the same author is
    // still "within five minutes".
    const prev = row({ ts: 1_760_000_000_000 + 10_000 })
    const curr = row({ ts: 1_760_000_000_000 })
    expect(belongsToGroup(prev, curr)).toBe(true)
  })
})
