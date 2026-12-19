/**
 * Recent-rooms persistence — spec §8.2 key `gritos:rooms`
 * (`{recent: string[]}`, names only, never content) and RF-02 semantics:
 * most-recent-first, capped, only kept while `rememberRooms` is active.
 *
 * Issue #433 — the record's home is the engine's resolved persistence
 * adapter (`src/lib/core/storage`): the SPA's `'localStorage'` mode keeps
 * the §8.2 behavior byte-identical (including the #31 purge discipline:
 * `removeRecentRoom` never creates the key when absent), and the zero-trace
 * `'none'` mode keeps the list strictly in JS memory — per-session recents
 * that a reload/destroy/panic forgets, with zero browser storage writes.
 * The null-safety the `typeof localStorage === 'undefined'` guards used to
 * provide lives in the adapters now.
 */

import { engineStorage } from './core/storage'

export const ROOMS_STORAGE_KEY = 'gritos:rooms'

/** Ring size for the recent-rooms list (plan M2: "cap ~10"). */
export const RECENT_ROOMS_CAP = 10

/** Pure: moves `name` to the front of the list, deduped, capped. */
export function pushRecentRoom(list: string[], name: string): string[] {
  const next = [name, ...list.filter((entry) => entry !== name)]
  return next.slice(0, RECENT_ROOMS_CAP)
}

/**
 * Pure: removes a name from the list. Issue #31 — the password-room purge
 * path: `removeRecentRoom` drops it from `gritos:rooms` and the manager's
 * `forgetRecentRoom` from the store state. Leaving a room does NOT remove
 * its entry (RF-02 keeps it until the cap evicts).
 */
export function dropRecentRoom(list: string[], name: string): string[] {
  return list.filter((entry) => entry !== name)
}

/**
 * Issue #31 — active purge of a password join: drops `name` from the
 * persisted `gritos:rooms` record (entries recorded earlier as public rooms
 * or by older builds). No-op when nothing is stored yet — the purge never
 * creates the key. Null-safe and corruption-safe like the rest of the API.
 */
export function removeRecentRoom(name: string): void {
  if (engineStorage().getItem(ROOMS_STORAGE_KEY) === null) return
  saveRecentRooms(dropRecentRoom(loadRecentRooms(), name))
}

/** Reads `{recent}` from the resolved persistence adapter; corruption-safe. */
export function loadRecentRooms(): string[] {
  const raw = engineStorage().getItem(ROOMS_STORAGE_KEY)
  if (raw === null) return []
  try {
    const parsed = JSON.parse(raw) as { recent?: unknown } | null
    if (parsed === null || !Array.isArray(parsed.recent)) return []
    return parsed.recent
      .filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
      .slice(0, RECENT_ROOMS_CAP)
  } catch {
    return []
  }
}

/** Writes `{recent}` under the adapter; write failures are non-fatal. */
export function saveRecentRooms(recent: string[]): void {
  try {
    engineStorage().setItem(ROOMS_STORAGE_KEY, JSON.stringify({ recent }))
  } catch {
    // Quota/privacy-mode failures are non-fatal: recents are cosmetic.
  }
}
