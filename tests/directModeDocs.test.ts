import { describe, expect, it } from 'vitest'
import featuresRaw from '../docs/features.md?raw'
import limitationsRaw from '../docs/limitations.md?raw'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import securityRaw from '../docs/security.md?raw'
import specRaw from '../docs/spec.md?raw'
import directModeBannerRaw from '../src/components/chat/DirectModeBanner.tsx?raw'
import networkErrorBannerRaw from '../src/components/chat/NetworkErrorBanner.tsx?raw'
import chatHeaderRaw from '../src/components/chat/ChatHeader.tsx?raw'
import dmHeaderRaw from '../src/components/dm/DmHeader.tsx?raw'
import networkTabRaw from '../src/components/settings/NetworkTab.tsx?raw'
import roomManagerRaw from '../src/lib/p2p/roomManager.ts?raw'
import appStoreRaw from '../src/stores/useAppStore.ts?raw'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'

/**
 * Release guard for issue #291 (direct mode) — the docs + QA half of the
 * feature, plus the drift guards that keep the written claims, the exact
 * §10.3-style string pins and the R3 memory-only contract from silently
 * regressing. Pins:
 *
 *  1. the docs this issue touched: the spec (RF-02's parked-join refusal,
 *     RF-07's Network-tab switch bullet, §10.1's header chip, §10.3's
 *     exact-text pins), the feature-reference bullet, the limitation item's
 *     deliberate case with the honest ICE caveat, the security reference's
 *     one-line privacy upside (the relay runbook recovery path untouched)
 *     and the QA-DM-1..6 manual matrix;
 *  2. the §10.3-quoted strings are the DICTIONARY values (never duplicated
 *     literals), so re-wording the copy or the wireframe breaks the pair
 *     loudly — the relayPickerDocs/roomPickerDocs recipe;
 *  3. R3's memory-only claim against the store source: `directMode: false`
 *     is session state in the memory-only store — no persist middleware,
 *     no `gritos:*` write path — so a reload and the panic wipe return to
 *     relay mode with no special casing;
 *  4. the limitations/security statements against the single transport
 *     seam: `setRelayConnectivity(on ? 'offline' : 'auto')` in the room
 *     manager (R1 — the one place the library switch is called), with the
 *     R5 suppression (the red banner's selector skips latched rooms) and
 *     the components reading only the store, never the library;
 *  5. every pinned key exists in BOTH dictionaries (§10.10's compile
 *     parity, asserted here too because the docs quote the en values).
 *
 * All markdown and sources are read through vite's `?raw` transform (no
 * `node:fs` — the project deliberately ships no Node types), so the
 * assertions run against the exact bytes on disk (the
 * tests/relayPickerDocs.test.ts pattern).
 */

/** The i18n keys the docs pin, with the surface each quote lives in. */
const DIRECT_MODE_KEYS = [
  'settings.directModeLabel',
  'settings.directModeHint',
  'settings.directModeLockedHint',
  'chat.directChip',
  'chat.directChipAria',
  'chat.directPeerLostBanner',
  'chat.directPeerLostReenable',
  'errors.directModeJoinBlocked',
] as const

describe('direct mode documentation and drift guards (issue #291)', () => {
  it('adds the feature to the spec: the RF-02 refusal, the RF-07 switch bullet and the §10.1 chip', () => {
    // RF-02 — a parked join fails fast with the typed refusal; reconnectAll
    // refuses up front and leaves no room behind (R4).
    expect(specRaw).toContain('While direct mode parks the relays (issue #291, RF-07)')
    expect(specRaw).toContain('a typed `DirectModeError` refusal (§10.3 pins its exact text)')
    expect(specRaw).toContain('`reconnectAll` refuses the same way up front')
    // RF-07 — the switch under the relay list, the locked controls (R7) and
    // the session-only flag.
    expect(specRaw).toContain('Direct mode (P2P only) (issue #291)')
    expect(specRaw).toContain('an on/off switch rendered under the relay list')
    expect(specRaw).toContain('the relay-list editor and the "Reconnect all" control render disabled')
    expect(specRaw).toContain('session-only, held in the memory-only app store')
    expect(specRaw).toContain('never persisted under `gritos:settings`')
    // §10.1 — the chip rides the header status group of every chat surface,
    // and the two banners stay mutually exclusive per room (R5).
    expect(specRaw).toContain('a calm "Direct" chip rides the header\'s status group')
    expect(specRaw).toContain('never both for the same room')
  })

  it('quotes only verbatim en dictionary strings in the §10.3 pins', () => {
    // The needles are the DICTIONARY values wrapped in the doc's double
    // quotes: rewording either side — copy or doc — breaks the pair loudly.
    expect(specRaw).toContain(`"${en['chat.directChip']}"`)
    expect(specRaw).toContain(`"${en['chat.directChipAria']}"`)
    expect(specRaw).toContain(`"${en['chat.directPeerLostBanner']}"`)
    expect(specRaw).toContain(`"${en['chat.directPeerLostReenable']}"`)
    expect(specRaw).toContain(`"${en['errors.directModeJoinBlocked']}"`)
    expect(specRaw).toContain(`"${en['settings.directModeLockedHint']}"`)
    // Each quote names its key right after it (the §10.3 pin style).
    expect(specRaw).toContain('"Direct" (`chat.directChip`)')
    expect(specRaw).toContain('(`chat.directPeerLostBanner`)')
    expect(specRaw).toContain('(`chat.directPeerLostReenable`)')
    expect(specRaw).toContain('(`errors.directModeJoinBlocked`)')
  })

  it('states the R5 suppression rule in §10.3: a chosen disconnection is never the red banner', () => {
    expect(specRaw).toContain('the banner slot renders the neutral peer-lost banner, never the `error` row above')
    expect(specRaw).toContain('latches the room\'s `directPeerLost` flag instead of writing `error`')
    expect(specRaw).toContain('the red banner\'s selector skips latched rooms')
  })

  it('describes direct mode in the feature reference', () => {
    expect(featuresRaw).toContain('**Direct mode (issue #291)**')
    expect(featuresRaw).toContain('with a one-tap "Re-enable relays" action')
    expect(featuresRaw).toContain('cannot be revived while parked — an ICE restart needs signaling')
    expect(featuresRaw).toContain('never touches `gritos:settings`')
  })

  it('records the deliberate case and the honest ICE caveat in the limitations', () => {
    expect(limitationsRaw).toContain('2. **Public relays:**')
    expect(limitationsRaw).toContain('Since issue #291 the same condition is also deliberate')
    expect(limitationsRaw).toContain('established conversations keep flowing peer-to-peer (relays are signaling only)')
    expect(limitationsRaw).toContain('cannot be revived while parked, because an ICE restart needs signaling')
    expect(limitationsRaw).toContain('a join attempted while parked fails fast with a typed refusal')
    expect(limitationsRaw).toContain('rejoining finds nobody until the relays are re-enabled')
  })

  it('adds the privacy upside to the security reference without disturbing the runbook recovery path', () => {
    expect(securityRaw).toContain('Direct mode (issue #291, Settings → Network)')
    expect(securityRaw).toContain('stop leaking to the public relays')
    // The runbook recovery path stays exactly where it was: the notice
    // still ends with the runbook pointer, and the new line hands back to
    // the same runbook on re-enable.
    expect(securityRaw).toContain('see the [relay runbook](runbook-trackers.md)')
    expect(securityRaw).toContain('the [relay runbook](runbook-trackers.md) recovery path is unchanged')
  })

  it('ships the manual QA matrix (QA-DM-1..6) in docs/qa-checklist.md', () => {
    expect(qaChecklistRaw).toContain('## Direct mode (issue #291)')
    expect(qaChecklistRaw.match(/QA-DM-\d+/g) ?? []).toHaveLength(6)
    for (let n = 1; n <= 6; n += 1) {
      expect(qaChecklistRaw).toContain(`QA-DM-${n}`)
    }
    // The facts the matrix exists to prove, in words.
    expect(qaChecklistRaw).toContain('the conversation survives untouched')
    expect(qaChecklistRaw).toContain('the red network-error banner never renders for it')
    expect(qaChecklistRaw).toContain('without any manual rejoin')
    expect(qaChecklistRaw).toContain('typed refusal appears')
    expect(qaChecklistRaw).toContain('The app is back in relay mode')
    expect(qaChecklistRaw).toContain('no special casing needed')
  })

  it('the R3 memory-only claim holds against the store source (no persistence)', () => {
    // The flag is session state in the memory-only store...
    expect(appStoreRaw).toContain('directMode: false')
    expect(appStoreRaw).toContain('setTransportDirectMode(on)')
    expect(appStoreRaw).toContain('set({ directMode: on })')
    // ...and the store has no persistence machinery at all: no persist
    // middleware import, no partialize — a reload and the panic wipe
    // return to relay mode without a special case (R3/R9).
    expect(appStoreRaw).not.toMatch(/zustand\/middleware/)
    expect(appStoreRaw).not.toContain('partialize')
  })

  it('every parked-state claim rides the one transport seam (setRelayConnectivity)', () => {
    // R1 — the room manager is the single Trystero surface: one call site
    // wraps the library switch ('offline' parks, 'auto' hands back).
    expect(roomManagerRaw).toContain("setRelayConnectivity(on ? 'offline' : 'auto')")
    expect(roomManagerRaw).toContain('export function isDirectMode()')
    // The re-enable hygiene the docs promise: latches clear and every live
    // searching room re-arms within one window of the wake.
    expect(roomManagerRaw).toContain('setRoomDirectPeerLost(roomId, false)')
    expect(roomManagerRaw).toContain('armErrorHeuristic(connection)')
    // The join guard (R4): the typed refusal precedes any state change,
    // and reconnectAll checks once up front.
    expect(roomManagerRaw).toContain('if (isDirectMode()) {')
    expect(roomManagerRaw).toMatch(/export class DirectModeError/)
  })

  it('the components render the pinned keys and never import the library', () => {
    // The banner is the only renderer of the chat.* pins; the dismissal
    // follows the sibling banner's pattern.
    expect(directModeBannerRaw).toContain("t('chat.directChip')")
    expect(directModeBannerRaw).toContain("t('chat.directChipAria')")
    expect(directModeBannerRaw).toContain("t('chat.directPeerLostBanner')")
    expect(directModeBannerRaw).toContain("t('chat.directPeerLostReenable')")
    // The chip mounts in BOTH chat surfaces (R6 — every room and DM header).
    expect(chatHeaderRaw).toContain('DirectModeChip')
    expect(dmHeaderRaw).toContain('DirectModeChip')
    // The red banner's fine selector skips latched rooms (R5).
    expect(networkErrorBannerRaw).toContain('directPeerLost !== true')
    // R1: the view layer toggles through the store action, never the
    // library or the roomManager seam directly.
    expect(directModeBannerRaw).not.toMatch(/from '[^']*(lib\/p2p|@trystero)/)
  })

  it('the Network tab renders the switch with the locked-hint contract (R7)', () => {
    expect(networkTabRaw).toContain("t('settings.directModeLabel')")
    expect(networkTabRaw).toContain("t('settings.directModeHint')")
    expect(networkTabRaw).toContain("t('settings.directModeLockedHint')")
  })

  it('every pinned key exists in BOTH dictionaries (§10.10 parity)', () => {
    for (const key of DIRECT_MODE_KEYS) {
      expect(en[key as keyof typeof en]).toBeTruthy()
      expect(es[key as keyof typeof es]).toBeTruthy()
    }
  })
})
