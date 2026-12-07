import { describe, expect, it } from 'vitest'
import specRaw from '../docs/spec.md?raw'
import iceBlockedBannerRaw from '../src/components/chat/IceBlockedBanner.tsx?raw'
import networkErrorBannerRaw from '../src/components/chat/NetworkErrorBanner.tsx?raw'
import statusDotRaw from '../src/components/common/StatusDot.tsx?raw'
import chatHeaderRaw from '../src/components/chat/ChatHeader.tsx?raw'
import chatLayoutRaw from '../src/components/chat/ChatLayout.tsx?raw'
import networkTabRaw from '../src/components/settings/NetworkTab.tsx?raw'
import roomsRaw from '../src/lib/rooms.ts?raw'
import appStoreRaw from '../src/stores/useAppStore.ts?raw'
import liveStatusRaw from '../src/hooks/useLiveNetworkStatus.ts?raw'
import transportSampleRaw from '../src/hooks/useTransportSample.ts?raw'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'

/**
 * Issue #295 (task 4) — the R10 frozen-text pins for the strings THIS task
 * renders, in the established style (the directModeDocs/relayPickerDocs
 * recipe): docs/spec.md §10.3 quotes the en dictionary values verbatim with
 * the key named right after each quote, so rewording either side — copy or
 * doc — breaks the pair loudly; and the sources are pinned to render through
 * the keys (never duplicated literals) while staying inside the seam rules
 * (R1: no banner imports the library; R7: the sampler only touches the
 * roomManager seam). The rest of the diagnostics doc suite (limitations,
 * runbook, QA matrix) lands with task 6 in this same file's scope.
 */

/** The i18n keys this task renders and §10.3 pins. */
const DIAGNOSTICS_KEYS = [
  'chat.linkDirect',
  'chat.linkRelay',
  'chat.linkMixed',
  'chat.statusIceBlocked',
  'chat.iceBlockedTooltip',
  'chat.iceBlockedBannerNoTurn',
  'chat.iceBlockedBannerWithTurn',
  'chat.iceBlockedAddTurn',
  'wizard.bannerShortcut',
] as const

describe('network diagnostics §10.3 pins and drift guards (issue #295, task 4)', () => {
  it('quotes only verbatim en dictionary strings in the §10.3 pins', () => {
    // The needles are the DICTIONARY values wrapped in the doc's double
    // quotes; each quote names its key right after it (the §10.3 pin style).
    expect(specRaw).toContain(`"${en['chat.linkDirect']}"`)
    expect(specRaw).toContain(`"${en['chat.linkRelay']}"`)
    expect(specRaw).toContain(`"${en['chat.linkMixed']}"`)
    expect(specRaw).toContain(`"${en['chat.statusIceBlocked']}"`)
    expect(specRaw).toContain(`"${en['chat.iceBlockedTooltip']}"`)
    expect(specRaw).toContain(`"${en['chat.iceBlockedBannerNoTurn']}"`)
    expect(specRaw).toContain(`"${en['chat.iceBlockedBannerWithTurn']}"`)
    expect(specRaw).toContain(`"${en['chat.iceBlockedAddTurn']}"`)
    expect(specRaw).toContain('"direct P2P" (`chat.linkDirect`)')
    expect(specRaw).toContain('"via TURN" (`chat.linkRelay`)')
    expect(specRaw).toContain('"direct + TURN" (`chat.linkMixed`)')
    expect(specRaw).toContain('"connection attempts failing" (`chat.statusIceBlocked`)')
    expect(specRaw).toContain('(`chat.iceBlockedTooltip`)')
    expect(specRaw).toContain('(`chat.iceBlockedBannerNoTurn`)')
    expect(specRaw).toContain('(`chat.iceBlockedBannerWithTurn`)')
    expect(specRaw).toContain('"Add a TURN server" (`chat.iceBlockedAddTurn`)')
    expect(specRaw).toContain('the shared `wizard.bannerShortcut` key')
  })

  it('pins the transport-suffix composition rule in §10.3', () => {
    // One additional fact, never a duplicate (audit E1); connected-only;
    // determinable-only; honesty over completeness.
    expect(specRaw).toContain('states HOW it reaches its peers as ONE additional fact')
    expect(specRaw).toContain('never duplicates the peer count or any other fact')
    expect(specRaw).toContain('The suffix renders only while the room stays `connected`')
    expect(specRaw).toContain('nothing determinable renders NOTHING')
    // The dot's per-peer detail, composed from the same keys and numbers.
    expect(specRaw).toContain('composed from the same keys and the counts')
    expect(specRaw).toContain('"Connected · 3 people with you · direct P2P"')
  })

  it('pins the blocked-dot contract: fragments, spinner kept, peerless suppressed', () => {
    expect(specRaw).toContain('the dot KEEPS its spinner shape')
    expect(specRaw).toContain('the peerless hint above is suppressed for that room')
    expect(specRaw).toContain('mutually exclusive latches: a blocked room is not an empty one')
    // The #125 latch's exact pattern: name states the state, tooltip the
    // full sentence.
    expect(specRaw).toContain("the #125 latch's pattern")
  })

  it('pins the banner slot priority and the calm vocabulary', () => {
    expect(specRaw).toContain('The banner slot\'s priority is `error` > iceBlocked > peerless')
    expect(specRaw).toContain('the blocked room renders the calm diagnostic instead')
    expect(specRaw).toContain('never the red one')
    // R8 — plumbed, not inferred.
    expect(specRaw).toContain('(`chat.iceBlockedBannerNoTurn`) when the library\'s `turnConfigured` flag is false')
    expect(specRaw).toContain('when true (plumbed, not inferred)')
    // R5 — the two paths forward and the dismissal semantics.
    expect(specRaw).toContain('opening Settings → Network')
    expect(specRaw).toContain('a dismiss control that expires when the room\'s latch clears')
    // R7 — the sampling is read-only over owned connections.
    expect(specRaw).toContain('the underlying sampling is read-only')
    expect(specRaw).toContain('no probe connections, R7')
  })

  it('the dot renders the blocked fragments through the keys, spinner untouched', () => {
    expect(statusDotRaw).toContain("t('chat.statusIceBlocked')")
    expect(statusDotRaw).toContain("t('chat.iceBlockedTooltip')")
    // Blocked outranks peerless (the store latches them apart; defensive).
    expect(statusDotRaw).toMatch(/blockedSearching[\s\S]*peerlessSearching/)
    // Open question 2 — no new dot shape: the ring/dot/icon classes are the
    // pre-#295 ones.
    expect(statusDotRaw).toContain('motion-safe:animate-spin')
  })

  it('the header composes the fact from the store sample, once (audit E1)', () => {
    // The suffix flows through the room record's linkSummary…
    expect(roomsRaw).toContain('connectionStatusText(room.status, room.peers.length, room.linkSummary)')
    // …and the dot detail is composed from the link keys and the numbers.
    expect(roomsRaw).toContain("t('chat.linkDirect')")
    expect(roomsRaw).toContain("t('chat.linkRelay')")
    expect(chatHeaderRaw).toContain('iceBlocked={props.room.iceBlocked === true}')
    expect(chatHeaderRaw).toContain('linkDetail={roomLinkDetail(props.room) ?? undefined}')
  })

  it('the banner renders through the keys and never touches the library', () => {
    expect(iceBlockedBannerRaw).toContain("t('chat.iceBlockedBannerNoTurn')")
    expect(iceBlockedBannerRaw).toContain("t('chat.iceBlockedBannerWithTurn')")
    expect(iceBlockedBannerRaw).toContain("t('chat.iceBlockedAddTurn')")
    expect(iceBlockedBannerRaw).toContain("t('wizard.bannerShortcut')")
    // R8 — the variant reads the store flag the latch carries.
    expect(iceBlockedBannerRaw).toContain('iceTurnConfigured')
    // R1 — the view layer reads only the store; no Trystero, no roomManager.
    expect(iceBlockedBannerRaw).not.toMatch(/from '[^']*(lib\/p2p|@trystero)/)
    // The manual shortcut is the red banner's own action handler seam.
    expect(networkErrorBannerRaw).toContain('onOpenManualDm')
    expect(iceBlockedBannerRaw).toContain('onOpenManualDm')
  })

  it('the slot order is the R3 priority: error > iceBlocked > peerless/direct', () => {
    const errorAt = chatLayoutRaw.indexOf('<NetworkErrorBanner')
    const iceAt = chatLayoutRaw.indexOf('<IceBlockedBanner')
    const directAt = chatLayoutRaw.indexOf('<DirectModeBanner')
    expect(errorAt).toBeGreaterThan(-1)
    expect(iceAt).toBeGreaterThan(errorAt)
    expect(directAt).toBeGreaterThan(iceAt)
    // The per-room sampler rides the same per-room mount pattern as the
    // latency loop (read-only, every active room).
    expect(chatLayoutRaw).toContain('<RoomTransportSample')
  })

  it('the sampler touches the roomManager seam only (R1/R7)', () => {
    expect(transportSampleRaw).toContain('getRoomTransport(roomId)')
    expect(transportSampleRaw).toContain('setRoomLinkSample(roomId, paths)')
    // No library import and no RTC global in code (the R7 getStats() read
    // happens inside the seam, not here).
    expect(transportSampleRaw).not.toMatch(/from '@trystero/)
    expect(transportSampleRaw).not.toMatch(/RTCPeerConnection|new WebSocket/)
    // The store action summarizes with the pure aggregator and stays
    // guarded (identical re-sample → no write).
    expect(appStoreRaw).toContain('summarizeLink(Object.values(paths))')
    expect(appStoreRaw).toContain('sameLinkPaths(room.linkPaths, paths)')
    expect(appStoreRaw).toContain("linkSummary?: LinkSummary")
    expect(appStoreRaw).toContain('linkPaths?: Record<string, LinkPath>')
  })

  it('every pinned key exists in BOTH dictionaries (§10.10 parity)', () => {
    for (const key of DIAGNOSTICS_KEYS) {
      expect(en[key as keyof typeof en]).toBeTruthy()
      expect(es[key as keyof typeof es]).toBeTruthy()
    }
  })
})

/**
 * Issue #295 (task 5) — the Settings → Network live-status section's drift
 * guards. The section reuses existing frozen strings (the `chat.link*`
 * keys, `settings.emptyTrackersHint`, task 3's row vocabulary), so no new
 * §10.3 doc pin is owed here (task 6 owns the doc suite); what this task
 * genuinely renders NEW is the handshake-failure count — its verbatim
 * en/es pins travel in the i18nSpanish suite's #295 describe — and these
 * source-side guards keep the rendering honest: through the keys, never
 * duplicated literals; through the plain-data roomManager seam (R1),
 * read-only, never opening or probing a socket (R7), and never
 * re-sampling what task 4's sampler already owns.
 */
describe('network diagnostics live-status source pins (issue #295, task 5)', () => {
  const TASK5_KEYS = [
    'settings.liveStatusTitle',
    'settings.relayRowOpen',
    'settings.relayRowClosed',
    'settings.handshakeFailuresCountOne',
    'settings.handshakeFailuresCountOther',
  ] as const

  it('the section renders through the keys, reusing the existing vocabulary', () => {
    expect(networkTabRaw).toContain("t('settings.liveStatusTitle')")
    expect(networkTabRaw).toContain("t('settings.relayRowOpen')")
    expect(networkTabRaw).toContain("t('settings.relayRowClosed')")
    expect(networkTabRaw).toContain("tPlural('settings.handshakeFailuresCount'")
    expect(networkTabRaw).toContain("t('settings.emptyTrackersHint')")
    // The room rows reuse the header's link keys (task 3's vocabulary) —
    // the mapping, never duplicated copy.
    expect(networkTabRaw).toContain("'chat.linkDirect'")
    expect(networkTabRaw).toContain("'chat.linkRelay'")
    expect(networkTabRaw).toContain("'chat.linkMixed'")
    for (const key of TASK5_KEYS) {
      expect(en[key as keyof typeof en]).toBeTruthy()
      expect(es[key as keyof typeof es]).toBeTruthy()
    }
  })

  it('the hook reads the plain-data seam only (R1/R7) and never re-samples', () => {
    expect(liveStatusRaw).toContain('getRelaySocketStates')
    // No library import, no RTC/WebSocket global, no probe (R1/R7).
    expect(liveStatusRaw).not.toMatch(/from '@trystero/)
    expect(liveStatusRaw).not.toMatch(/new WebSocket|RTCPeerConnection/)
    // Task 4's sampler owns getRoomTransport — the live-status hook must
    // not fork a second sampling path (one sampler per concern). The
    // guard matches CALLS, not docblock mentions of the rule itself.
    expect(liveStatusRaw).not.toMatch(/getRoomTransport\s*\(/)
  })
})
