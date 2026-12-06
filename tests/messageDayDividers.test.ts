import { beforeAll, describe, expect, it } from 'vitest'
import { daySeparatorLabel, differsLocalDay, unreadBoundaryIndex } from '../src/lib/feed'
import { setLocale } from '../src/i18n/index'
import type { Message } from '../src/stores/useAppStore'

/**
 * Audit D6 (P2) — the two pure rules behind the feed's hairline separators
 * (lib/feed.ts), unit-tested without DOM next to the D5 grouping rule:
 *
 * 1. `differsLocalDay` + `daySeparatorLabel`: a day separator renders
 *    between rows whose LOCAL calendar days differ, labelled Today /
 *    Yesterday / a short localized date built WITHOUT `Intl` (the i18n
 *    runtime's design constraint — the app targets exactly en/es): local
 *    clock arithmetic plus the localized `feed.month*` dictionary keys.
 * 2. `unreadBoundaryIndex`: the feed's first unread row, derived from the
 *    unread count the store captured when the view was opened (BEFORE the
 *    badge clears — `Room`/`DmChannel` `lastReadCount`).
 */

beforeAll(() => {
  // Pin the labels: this suite asserts the en dictionary verbatim.
  setLocale('en')
})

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

function regularRows(count: number): Message[] {
  return Array.from({ length: count }, (_, index) => row({ ts: 1_760_000_000_000 + index }))
}

describe('differsLocalDay — the day-separator insertion rule', () => {
  it('is true across a local midnight (one minute apart)', () => {
    const beforeMidnight = new Date(2026, 5, 15, 23, 59, 0).getTime()
    const afterMidnight = new Date(2026, 5, 16, 0, 0, 0).getTime()
    expect(afterMidnight - beforeMidnight).toBe(60_000)
    expect(differsLocalDay(beforeMidnight, afterMidnight)).toBe(true)
  })

  it('is true across a month and a year boundary', () => {
    const endOfMonth = new Date(2026, 0, 31, 23, 59, 0).getTime()
    const startOfYear = new Date(2027, 0, 1, 0, 0, 0).getTime()
    expect(differsLocalDay(endOfMonth, startOfYear)).toBe(true)
  })

  it('is false within one local day (including the same instant)', () => {
    const morning = new Date(2026, 5, 15, 8, 0, 0).getTime()
    const night = new Date(2026, 5, 15, 23, 0, 0).getTime()
    expect(differsLocalDay(morning, night)).toBe(false)
    expect(differsLocalDay(morning, morning)).toBe(false)
  })

  it('never fires on a non-finite timestamp (mirrors belongsToGroup, so a separator is always a group start)', () => {
    const good = new Date(2026, 5, 15, 8, 0, 0).getTime()
    expect(differsLocalDay(Number.NaN, good)).toBe(false)
    expect(differsLocalDay(good, Number.NaN)).toBe(false)
    expect(differsLocalDay(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(false)
  })
})

describe('daySeparatorLabel — Today / Yesterday / short date, no Intl', () => {
  // Fixed local `now`: 6 Dec 2026, mid-afternoon — far from any midnight or
  // DST edge, and timezone-independent (local Date constructors throughout).
  const now = new Date(2026, 11, 6, 15, 30, 0).getTime()

  it('labels the same local calendar day as Today', () => {
    expect(daySeparatorLabel(now, now)).toBe('Today')
    expect(daySeparatorLabel(new Date(2026, 11, 6, 0, 5, 0).getTime(), now)).toBe('Today')
  })

  it('labels the previous local calendar day as Yesterday', () => {
    expect(daySeparatorLabel(new Date(2026, 11, 5, 23, 59, 0).getTime(), now)).toBe('Yesterday')
    expect(daySeparatorLabel(new Date(2026, 11, 5, 0, 1, 0).getTime(), now)).toBe('Yesterday')
  })

  it('keeps Yesterday on a 23-hour interval across midnight (the rounding absorb)', () => {
    // now shortly after midnight vs the previous day shortly after midnight:
    // the local-midnight difference is exactly 1 day even where the wall
    // clock span is not 24 h — Math.round absorbs the drift.
    const earlyMorning = new Date(2026, 11, 6, 0, 30, 0).getTime()
    const previousEarlyMorning = new Date(2026, 11, 5, 1, 30, 0).getTime()
    expect(daySeparatorLabel(previousEarlyMorning, earlyMorning)).toBe('Yesterday')
  })

  it('formats an older day of the current year as a day-first short date', () => {
    expect(daySeparatorLabel(new Date(2026, 11, 1, 9, 0, 0).getTime(), now)).toBe('1 Dec')
    expect(daySeparatorLabel(new Date(2026, 0, 5, 9, 0, 0).getTime(), now)).toBe('5 Jan')
  })

  it('appends the year for a day of another year', () => {
    expect(daySeparatorLabel(new Date(2024, 11, 5, 9, 0, 0).getTime(), now)).toBe('5 Dec 2024')
    expect(daySeparatorLabel(new Date(2027, 5, 15, 9, 0, 0).getTime(), now)).toBe('15 Jun 2027')
  })

  it('returns the empty string for a non-finite input (the feed never renders one)', () => {
    expect(daySeparatorLabel(Number.NaN, now)).toBe('')
    expect(daySeparatorLabel(now, Number.POSITIVE_INFINITY)).toBe('')
    expect(daySeparatorLabel(Number.NaN, Number.NaN)).toBe('')
  })
})

describe('unreadBoundaryIndex — the unread-divider position', () => {
  it('returns -1 with no unread count, a non-finite count or an empty feed', () => {
    expect(unreadBoundaryIndex([], 3)).toBe(-1)
    expect(unreadBoundaryIndex(regularRows(3), 0)).toBe(-1)
    expect(unreadBoundaryIndex(regularRows(3), -2)).toBe(-1)
    expect(unreadBoundaryIndex(regularRows(3), Number.NaN)).toBe(-1)
  })

  it('points at the Nth regular message counted from the tail (the divider renders before it)', () => {
    const rows = regularRows(5)
    // 2 unread → the last two rows (indexes 3 and 4) are unread, divider
    // before index 3.
    expect(unreadBoundaryIndex(rows, 2)).toBe(3)
    expect(unreadBoundaryIndex(rows, 1)).toBe(4)
    expect(unreadBoundaryIndex(rows, 5)).toBe(0)
  })

  it('counts only regular messages: system lines never count toward unread', () => {
    const rows = [
      row({ ts: 1_760_000_000_000 }),
      row({ id: 'm2', ts: 1_760_000_000_001 }),
      row({
        id: 'sys',
        kind: 'system',
        authorId: 'system',
        authorNick: '',
        text: '— join —',
        ts: 1_760_000_000_002,
      }),
      row({ id: 'm3', ts: 1_760_000_000_003 }),
      row({ id: 'm4', ts: 1_760_000_000_004 }),
    ]
    // 2 unread from the tail → indexes 3 and 4, divider before 3 (the
    // system line at index 2 is skipped, never consumed).
    expect(unreadBoundaryIndex(rows, 2)).toBe(3)
    // 3 unread consumes m3, then skips the system line, then m2 → divider
    // before index 1.
    expect(unreadBoundaryIndex(rows, 3)).toBe(1)
  })

  it('clamps to the top when the count overshoots the visible history (heavy FIFO trimming)', () => {
    const rows = regularRows(3)
    rows.push(row({ kind: 'system', authorId: 'system', authorNick: '', text: '— join —' }))
    expect(unreadBoundaryIndex(rows, 99)).toBe(0)
  })
})
