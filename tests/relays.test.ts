import { describe, expect, it } from 'vitest'
import { defaultRelayUrls } from '@trystero-p2p/nostr'
import { DEFAULT_RELAY_URLS } from '../src/lib/p2p/roomManager'
import { addRelay, relayMode, removeRelay, splitRelays, toggleRelay } from '../src/lib/relays'
import { MAX_RELAYS, validateRelayEntry } from '../src/lib/validateSettings'

/**
 * Issue #288 — the pure relay-list helpers of `src/lib/relays.ts`: the
 * storage-derived mode (rule R4), identity-keyed add/remove/toggle over the
 * persisted list, and the catalog-vs-custom rendering split (rule R9). The
 * `DEFAULT_RELAY_URLS` re-export seam is pinned here too — lib/relays.ts
 * must read the catalog through lib/p2p/roomManager (plan §3: Trystero is
 * imported only from there), and the array it exposes must be exactly what
 * `@trystero-p2p/nostr` ships, so the pool the picker renders is the pool a
 * default-mode join actually uses.
 */

/** `count` distinct synthetic relays: relayList(2) → ['wss://relay-1.example', …]. */
function relayList(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `wss://relay-${index + 1}.example`)
}

/** Same relay as `url`, respelled: uppercase scheme (the parser lowercases it). */
function respelledScheme(url: string): string {
  return `WSS:${url.slice('wss:'.length)}`
}

describe('relayMode (issue #288, rule R4)', () => {
  it('reads "default" from the empty stored list', () => {
    expect(relayMode([])).toBe('default')
  })

  it('reads "custom" from any non-empty stored list', () => {
    expect(relayMode(['wss://relay.example'])).toBe('custom')
    expect(relayMode(relayList(MAX_RELAYS))).toBe('custom')
  })
})

describe('toggleRelay (issue #288)', () => {
  it('appends a new relay at the end, storing the trimmed user string', () => {
    expect(toggleRelay(['wss://a.example'], '  wss://b.example  ')).toEqual([
      'wss://a.example',
      'wss://b.example',
    ])
  })

  it('is idempotent: toggling an absent relay twice restores the original list', () => {
    const stored = ['wss://a.example', 'wss://b.example']
    expect(toggleRelay(toggleRelay(stored, 'wss://c.example'), 'wss://c.example')).toEqual(stored)
  })

  it('toggling a stored relay off removes it; toggling again re-adds it at the end', () => {
    const stored = ['wss://a.example', 'wss://b.example']
    const off = toggleRelay(stored, 'wss://a.example')
    expect(off).toEqual(['wss://b.example'])
    // Re-adding appends at the end (the documented mutation), so membership
    // — not order — is what toggling twice restores.
    expect(toggleRelay(off, 'wss://a.example')).toEqual(['wss://b.example', 'wss://a.example'])
  })

  it('membership compares by identity key: an uppercase respelling removes the stored entry', () => {
    const stored = ['wss://relay.example', 'wss://other.example']
    expect(toggleRelay(stored, 'WSS://RELAY.example')).toEqual(['wss://other.example'])
  })

  it('membership compares by identity key: a trailing-slash respelling removes the stored entry', () => {
    // The same relay under an equivalent spelling is "present", so the
    // toggle takes the remove path — it can never be refused as a duplicate.
    expect(toggleRelay(['wss://a.example'], 'wss://a.example/')).toEqual([])
  })

  it('refuses a malformed candidate and returns the list unchanged', () => {
    const stored = ['wss://a.example']
    expect(toggleRelay(stored, 'wss://')).toEqual(stored)
    expect(toggleRelay(stored, 'ws://not-encrypted.example')).toEqual(stored)
  })

  it('refuses an entry beyond MAX_RELAYS and returns the list unchanged', () => {
    const full = relayList(MAX_RELAYS)
    expect(full).toHaveLength(MAX_RELAYS)
    expect(toggleRelay(full, 'wss://one-too-many.example')).toEqual(full)
  })
})

describe('addRelay (issue #288)', () => {
  it('appends the accepted string — the trimmed user spelling — on success', () => {
    expect(addRelay(['wss://a.example'], '  wss://b.example  ')).toEqual({
      next: ['wss://a.example', 'wss://b.example'],
    })
  })

  it.each([
    // [candidate, the first blocking reason in the gate's fixed check order]
    ['wss://', 'malformed'], // empty host
    ['http://relay.example', 'malformed'], // wrong scheme
    ['wss://user:pass@relay.example', 'not-allowed'], // credentials
    ['wss://relay.example/#frag', 'not-allowed'], // fragment
    ['wss://tracker.btorrent.xyz', 'legacy-tracker'], // retired BitTorrent default
  ])('refuses %j with reason %j, returned untouched', (candidate, reason) => {
    expect(addRelay([], candidate)).toEqual({ error: reason })
  })

  it('refuses a duplicate spelled differently', () => {
    expect(addRelay(['wss://a.example'], 'WSS://A.example:443')).toEqual({ error: 'duplicate' })
  })

  it('refuses the MAX_RELAYS+1th entry instead of evicting one', () => {
    const full = relayList(MAX_RELAYS)
    expect(addRelay(full, 'wss://one-too-many.example')).toEqual({ error: 'full' })
  })

  it('never mutates the input array, accepted or refused', () => {
    const stored = ['wss://a.example', 'wss://b.example']
    const before = [...stored]
    addRelay(stored, '  wss://c.example  ') // accepted
    addRelay(stored, 'wss://') // refused: malformed
    addRelay(stored, 'WSS://A.example') // refused: duplicate
    expect(stored).toEqual(before)
  })
})

describe('removeRelay (issue #288)', () => {
  it('removes by a differently-spelled identity and keeps the stored spelling of the rest', () => {
    const stored = ['wss://A.example/', 'wss://b.example', 'WSS://c.example']
    expect(removeRelay(stored, 'wss://a.example')).toEqual(['wss://b.example', 'WSS://c.example'])
  })

  it('keeps an absent relay as-is (an equal list comes back)', () => {
    const stored = ['wss://a.example', 'wss://b.example']
    expect(removeRelay(stored, 'wss://missing.example')).toEqual(stored)
  })
})

describe('splitRelays (issue #288, rule R9)', () => {
  it('classifies catalog entries as fromCatalog, keeping the stored spelling and order', () => {
    const catalogA = DEFAULT_RELAY_URLS[0]
    const catalogB = DEFAULT_RELAY_URLS[1]
    // Stored spellings differ from the catalog's (uppercase scheme) but the
    // identity key is the same relay.
    const stored = [respelledScheme(catalogB), 'wss://mine.example', catalogA]
    expect(splitRelays(stored)).toEqual({
      fromCatalog: [respelledScheme(catalogB), catalogA],
      custom: ['wss://mine.example'],
    })
  })

  it('classifies a relay that is no longer in the catalog as custom and still returns it', () => {
    // Rule R9: catalog membership is a rendering fact only — a relay the
    // bundled catalog dropped stays in the user's list, rendered as custom.
    expect(splitRelays(['wss://gone.example', 'wss://also-gone.example'])).toEqual({
      fromCatalog: [],
      custom: ['wss://gone.example', 'wss://also-gone.example'],
    })
  })

  it('splits an empty stored list into two empty buckets', () => {
    expect(splitRelays([])).toEqual({ fromCatalog: [], custom: [] })
  })
})

describe('DEFAULT_RELAY_URLS re-export seam (issue #288, plan §3)', () => {
  it('re-exports the very array @trystero-p2p/nostr ships', () => {
    expect(DEFAULT_RELAY_URLS).toBe(defaultRelayUrls)
  })

  it('holds a non-empty catalog of relays the single-entry gate accepts', () => {
    expect(DEFAULT_RELAY_URLS.length).toBeGreaterThan(0)
    for (const url of DEFAULT_RELAY_URLS) {
      expect(validateRelayEntry(url, [])).toEqual({ ok: true, url })
    }
  })

  it('feeds the helpers: a catalog relay toggles in and splits as fromCatalog', () => {
    const catalogUrl = DEFAULT_RELAY_URLS[0]
    expect(toggleRelay([], catalogUrl)).toEqual([catalogUrl])
    expect(splitRelays([respelledScheme(catalogUrl)])).toEqual({
      fromCatalog: [respelledScheme(catalogUrl)],
      custom: [],
    })
  })
})
