import { describe, expect, it } from 'vitest'
import { defaultRelayUrls } from '@trystero-p2p/nostr'
import nostrDistRaw from '../node_modules/@trystero-p2p/nostr/dist/index.mjs?raw'
import relayCoreRaw from '../node_modules/@trystero-p2p/core/dist/relay-manager.mjs?raw'
import readmeRaw from '../README.md?raw'
import featuresRaw from '../docs/features.md?raw'
import limitationsRaw from '../docs/limitations.md?raw'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import runbookRaw from '../docs/runbook-trackers.md?raw'
import securityRaw from '../docs/security.md?raw'
import specRaw from '../docs/spec.md?raw'
import relayPickerRaw from '../src/components/onboarding/RelayPicker.tsx?raw'
import relaysRaw from '../src/lib/relays.ts?raw'
import roomManagerRaw from '../src/lib/p2p/roomManager.ts?raw'
import { DEFAULT_RELAY_URLS } from '../src/lib/p2p/roomManager'
import { MAX_RELAYS } from '../src/lib/validateSettings'

/**
 * Release guard for issue #288 (the home-screen relay picker) — the docs +
 * QA half of the feature, plus the drift guards that keep the bundled relay
 * catalog from ever becoming a second hand-maintained list (plan R3). Pins:
 *
 *  1. `DEFAULT_RELAY_URLS` (the roomManager's catalog seam) is exactly the
 *     pinned library's `defaultRelayUrls` — still 30 relays;
 *  2. no `wss://` URL literal ships in the picker, the pure helpers or the
 *     room manager: all three read the catalog from the library import, so
 *     the list exists in exactly one place per release;
 *  3. the fan-out facts behind the docs: the library still resolves every
 *     join through `getRelays(config, defaultRelayUrls, defaultRedundancy,
 *     true)` with `const defaultRedundancy = 5`, shuffling the pool
 *     deterministically from the app id (`shuffle(defaults,
 *     strToNum(config.appId))`) and letting an explicit user list
 *     short-circuit untouched (`config.relayConfig?.urls ||`) — exactly the
 *     "pool is not the socket list" behavior security.md documents;
 *  4. the docs this issue touched: the spec (RF-01 acceptance, §10.2
 *     layout, RF-07's shared gate/cap rule), the security reference's
 *     pool-vs-sockets nuance with a bullet list matching the installed
 *     catalog count, the feature-reference and README bullets, the
 *     disjoint-relay limitation, the runbook's first-visit pointer and the
 *     QA-RP-1..10 manual matrix.
 *
 * All markdown and sources are read through vite's `?raw` transform (no
 * `node:fs` — the project deliberately ships no Node types), so the
 * assertions run against the exact bytes on disk — including the installed
 * dependency's dist files (the tests/qr.test.ts pattern). That is what makes
 * a Dependabot bump that changes the catalog, the fan-out shape or the
 * redundancy fail loudly with a clear test name instead of drifting the
 * documentation silently.
 */

/**
 * Matches a QUOTED string literal carrying a `wss://` URL — at least one
 * character (a host) between the scheme and the closing quote. A prose
 * mention of the bare scheme (`wss://` with nothing after it, as in the
 * docblocks) is fine; what must never appear is an actual URL literal,
 * because that would be a hand-maintained copy of the library's catalog.
 */
const RELAY_URL_LITERAL = /(['"`])wss:\/\/[^'"`]+\1/

/** The bundled catalog's size, pinned for the docs' "these 30" claims. */
const BUNDLED_CATALOG_COUNT = 30

describe('relay picker documentation and drift guards (issue #288)', () => {
  it('re-exports the library pool unchanged as the catalog seam (DEFAULT_RELAY_URLS)', () => {
    expect(DEFAULT_RELAY_URLS).toEqual(defaultRelayUrls)
  })

  it('the bundled catalog still holds 30 relays', () => {
    expect(defaultRelayUrls).toHaveLength(BUNDLED_CATALOG_COUNT)
  })

  it('ships no relay URL literal in the picker, the relay helpers or the room manager', () => {
    // The catalog is imported (`DEFAULT_RELAY_URLS`), never re-listed: a
    // `wss://…` literal in any of these files would be a hand-maintained
    // copy that a library bump silently strands (plan R3).
    for (const source of [relayPickerRaw, relaysRaw, roomManagerRaw]) {
      expect(source).not.toMatch(RELAY_URL_LITERAL)
    }
  })

  it('the library still fans every join out over the pool: redundancy 5, chosen by the app id', () => {
    // The exact call shape of the installed nostr strategy: the relay list
    // comes from the pool, sliced to the default redundancy…
    expect(nostrDistRaw).toContain('const defaultRedundancy = 5')
    expect(nostrDistRaw).toContain('getRelays(config, defaultRelayUrls, defaultRedundancy, true)')
    // …and the core selector behind security.md's claims: the default
    // settings pick a deterministic subset (seeded by the app id), while an
    // explicit user list short-circuits the pool and is used verbatim.
    expect(relayCoreRaw).toContain('shuffle(defaults, strToNum(config.appId))')
    expect(relayCoreRaw).toContain('config.relayConfig?.urls ||')
    expect(relayCoreRaw).toContain('.slice(0, config.relayConfig?.redundancy ?? defaultN)')
  })

  it('the security reference documents exactly the installed catalog under "Public relay notice"', () => {
    expect(securityRaw).toContain('## Public relay notice')
    const documented = [...securityRaw.matchAll(/^- `(wss:\/\/[^`]+)`$/gm)].map(
      (match) => match[1],
    )
    expect(documented).toHaveLength(BUNDLED_CATALOG_COUNT)
    expect(documented).toHaveLength(defaultRelayUrls.length)
    for (const url of documented) {
      expect(defaultRelayUrls).toContain(url)
    }
  })

  it('states the pool-vs-socket nuance in the security reference', () => {
    expect(securityRaw).toContain('**The pool is not the socket list** (issue #288)')
    expect(securityRaw).toContain('chosen deterministically from the app id')
    expect(securityRaw).toContain('**replaces the pool entirely**')
    expect(securityRaw).toContain("every relay on the user's list gets a socket")
    expect(securityRaw).toContain('a first visit can pick relays')
  })

  it('adds the picker to the spec: RF-01 acceptance, the §10.2 layout and the RF-07 shared rule', () => {
    // RF-01 — choosing relays is an onboarding acceptance criterion, stacked
    // directly under "Room configuration" and above the bottom "Enter →" row
    // (issue #313, task 13).
    expect(specRaw).toContain('a collapsed relay-picker disclosure below the enter form')
    expect(specRaw).toContain('stacked directly under "Room configuration" and above the bottom "Enter →" action row')
    // §10.2 — the layout listing names the collapsed/expanded contract and
    // keeps "Relay configuration" between "Room configuration" and "Enter →".
    expect(specRaw).toContain('a collapsed "Relay configuration" disclosure')
    const onboardingSection = specRaw.slice(
      specRaw.indexOf('### 10.2 Onboarding'),
      specRaw.indexOf('### 10.3 Connection states'),
    )
    const relayIdx = onboardingSection.indexOf('a collapsed "Relay configuration" disclosure')
    const enterIdx = onboardingSection.indexOf('primary "Enter →" button')
    expect(relayIdx).toBeGreaterThan(-1)
    expect(enterIdx).toBeGreaterThan(relayIdx)
    // RF-07 — one gate, one cap, instant saves, a visible fallback.
    expect(specRaw).toContain('BOTH entry surfaces and the stored-list normalizer')
    expect(specRaw).toContain('`MAX_RELAYS` = 5')
    expect(MAX_RELAYS).toBe(5)
  })

  it('describes the picker in the feature reference and the README', () => {
    expect(featuresRaw).toContain('**Home-screen relay picker (issue #288)**')
    expect(readmeRaw).toContain('**Relay picker at first run**')
  })

  it('records the shared-relay discovery limitation', () => {
    expect(limitationsRaw).toContain('11. **Discovery needs a shared relay:**')
    expect(limitationsRaw).toContain('each side stays on "Looking for people…"')
  })

  it('points first-visit users at the home-screen picker from the relay runbook', () => {
    expect(runbookRaw).toContain('carries a collapsed "Relay configuration" disclosure')
  })

  it('ships the manual QA matrix (QA-RP-1..10) in docs/qa-checklist.md', () => {
    expect(qaChecklistRaw).toContain('## Relay picker (issue #288)')
    expect(qaChecklistRaw).toContain('DevTools → Network → WS filter')
    expect(qaChecklistRaw.match(/QA-RP-\d+/g) ?? []).toHaveLength(10)
    for (let n = 1; n <= 10; n += 1) {
      expect(qaChecklistRaw).toContain(`QA-RP-${n}`)
    }
    // The two facts the matrix exists to prove, in words.
    expect(qaChecklistRaw).toContain('Zero `wss://` connections.')
    expect(qaChecklistRaw).toContain('Five WS connections, all to hosts of the bundled list.')
  })
})
