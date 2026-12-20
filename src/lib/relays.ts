/**
 * Pure relay-list helpers over the persisted relay list — the
 * `Settings.trackers` array, whose field name is historical but whose
 * entries are Nostr relay `wss://` URLs since issue #132 (the story of that
 * name lives in validateSettings.ts). Issue #288 adds the relay picker on
 * top of the single-entry gate the settings module already exports: the app
 * ships a CATALOG of default relays — Trystero's `defaultRelayUrls`,
 * exported below as `DEFAULT_RELAY_URLS` (issue #431: defined here, not in
 * the room manager, so relay UI never pulls the engine; the manager
 * re-exports it) — while the user's own choices live in `gritos:settings`.
 *
 * Every function here is pure over that list: no React, no store import,
 * no network, no storage access. The rules they encode (docs/nostr-relay-
 * plan.md, issue #288):
 *
 * - R4 — the mode is derived from storage (`relayMode`): a non-empty stored
 *   list IS the custom mode; there is no UI-only "custom" state that
 *   storage could contradict.
 * - R9 — catalog membership never affects storage (`splitRelays`): a relay
 *   the bundled catalog no longer lists stays in the user's list and
 *   renders as a custom entry.
 * - All membership decisions run on `relayIdentityKey`, so the equivalent
 *   spellings of one relay (scheme/host case, trailing slash, default
 *   `:443` port) behave as one relay everywhere — while the stored strings
 *   keep the user's own spelling.
 *
 * Mutating helpers never touch the input array: they return fresh arrays,
 * so the caller can hand the result straight to the store.
 */

import { defaultRelayUrls } from '@trystero-p2p/nostr'
import { relayIdentityKey, validateRelayEntry, type RelayEntryReason } from './validateSettings'

/**
 * Issue #431 — the bundled relay catalog now lives HERE (the pure relay
 * module) instead of being re-exported through the room manager: the relay
 * picker and the settings UI read this module without pulling the whole
 * P2P engine into their module graph. The room manager re-exports it (one
 * name, same value) for its existing consumers.
 */
export const DEFAULT_RELAY_URLS: readonly string[] = defaultRelayUrls

/**
 * Issue #288, rule R4 — the relay mode derived from the stored list alone:
 * a non-empty `trackers` array means the user picked their own relays
 * ('custom'), the empty array means the catalog default applies ('default'
 * — `DEFAULT_RELAY_URLS` reaches the transport only when the stored list is
 * empty, see `buildSwarmConfig`). No UI-only mode state: the picker derives
 * this from storage on every render, so a record edited underneath the UI
 * (settings import, another tab) can never be contradicted.
 */
export function relayMode(trackers: readonly string[]): 'default' | 'custom' {
  return trackers.length > 0 ? 'custom' : 'default'
}

/**
 * Issue #288 — removes every entry whose `relayIdentityKey` matches `url`
 * and returns the survivors as a fresh array, keeping the user's stored
 * spelling of the rest and their order. An absent relay yields an equal
 * list.
 */
export function removeRelay(trackers: readonly string[], url: string): string[] {
  const identity = relayIdentityKey(url)
  return trackers.filter((entry) => relayIdentityKey(entry) !== identity)
}

/**
 * Issue #288 — the store-facing add: validates one candidate through
 * `validateRelayEntry` (the single entry gate — malformed / not-allowed /
 * legacy-tracker / duplicate / full, in that fixed order) and on success
 * appends the accepted string — the TRIMMED user spelling, never a
 * canonicalized respelling — at the end of a fresh array. On refusal the
 * error arm carries ONLY the reason (`{ error }`, no `ok` flag): the
 * caller renders the refusal message, storage stays untouched. The cap
 * refuses rather than evicts, exactly like the gate it delegates to.
 */
export function addRelay(
  trackers: readonly string[],
  url: string,
): { next: string[] } | { error: RelayEntryReason } {
  const result = validateRelayEntry(url, trackers)
  if (!result.ok) return { error: result.reason }
  return { next: [...trackers, result.url] }
}

/**
 * Issue #288 — the toggle behind the catalog checkbox row. Presence is
 * decided on `relayIdentityKey`, so flipping through any equivalent
 * spelling hits the same stored entry: present → removed (`removeRelay`),
 * absent → validated and appended (`addRelay`). A refused candidate (e.g.
 * a malformed URL or a full list) returns a copy of the input unchanged,
 * so the toggle is IDEMPOTENT: toggling the same relay twice restores the
 * original list, whatever the gate decided in between.
 */
export function toggleRelay(trackers: readonly string[], url: string): string[] {
  const identity = relayIdentityKey(url)
  if (trackers.some((entry) => relayIdentityKey(entry) === identity)) {
    return removeRelay(trackers, url)
  }
  const result = addRelay(trackers, url)
  return 'next' in result ? result.next : [...trackers]
}

/**
 * Issue #288, rule R9 — rendering split of the stored list: entries whose
 * `relayIdentityKey` matches a `DEFAULT_RELAY_URLS` entry go to
 * `fromCatalog` (keeping the user's stored spelling), everything else to
 * `custom`. Both preserve the stored order. Catalog membership is a
 * rendering fact ONLY: a stored relay the bundled catalog no longer ships
 * (say, after a library bump rewrote the default pool) classifies as
 * custom and is still returned — never silently dropped from storage.
 */
export function splitRelays(
  trackers: readonly string[],
): { fromCatalog: string[]; custom: string[] } {
  const catalogKeys = new Set(DEFAULT_RELAY_URLS.map((url) => relayIdentityKey(url)))
  const fromCatalog: string[] = []
  const custom: string[] = []
  for (const entry of trackers) {
    if (catalogKeys.has(relayIdentityKey(entry))) {
      fromCatalog.push(entry)
    } else {
      custom.push(entry)
    }
  }
  return { fromCatalog, custom }
}
