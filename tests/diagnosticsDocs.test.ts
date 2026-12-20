import { describe, expect, it } from 'vitest'
import featuresRaw from '../docs/features.md?raw'
import limitationsRaw from '../docs/limitations.md?raw'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import readmeRaw from '../README.md?raw'
import runbookRaw from '../docs/runbook-trackers.md?raw'
import specRaw from '../docs/spec.md?raw'
import iceBlockedBannerRaw from '../src/components/chat/IceBlockedBanner.tsx?raw'
import networkErrorBannerRaw from '../src/components/chat/NetworkErrorBanner.tsx?raw'
import statusDotRaw from '../src/components/common/StatusDot.tsx?raw'
import chatHeaderRaw from '../src/components/chat/ChatHeader.tsx?raw'
import chatLayoutRaw from '../src/components/chat/ChatLayout.tsx?raw'
import networkTabRaw from '../src/components/settings/NetworkTab.tsx?raw'
import roomManagerRaw from '../src/lib/p2p/roomManager.ts?raw'
import signalChannelRaw from '../src/lib/p2p/signalChannel.ts?raw'
import transportStatsRaw from '../src/lib/p2p/transportStats.ts?raw'
import roomsRaw from '../src/lib/rooms.ts?raw'
import appStoreRaw from '../src/stores/useAppStore.ts?raw'
import coreTypesRaw from '../src/lib/core/types.ts?raw'
import bindGritosCoreRaw from '../src/bootstrap/bindGritosCore.ts?raw'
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
 * runbook, QA matrix) lives in this same file's task-6 describe below.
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
    // Issue #431 — the Room type fields moved to the neutral core types
    // module (the store re-exports them).
    expect(coreTypesRaw).toContain('linkSummary?: LinkSummary')
    expect(coreTypesRaw).toContain('linkPaths?: Record<string, LinkPath>')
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

/**
 * Issue #295 (task 6) — the docs half of the feature, in the
 * directModeDocs recipe: the §10.3 contract prose is pinned to the exact
 * behaviors the sources implement (the latch's mutual exclusion both ways,
 * the heuristic's branch ORDER, the parked branch's precedence, the
 * read-only live-status seam), the limitations/runbook claims are pinned to
 * the seams that make them true, and the QA-ND manual matrix is pinned to
 * the facts it exists to prove. Markdown and sources read through vite's
 * `?raw` transform — the assertions run against the exact bytes on disk.
 */
describe('network diagnostics docs and drift guards (issue #295, task 6)', () => {
  it('§10.3 pins the live-status section through verbatim en dictionary strings', () => {
    // Task 5 rendered these strings; task 6 owes their §10.3 pins (the
    // task-5 suite deferred them here). Each quote names its key.
    expect(specRaw).toContain(`"Live status" (\`settings.liveStatusTitle\`)`)
    expect(specRaw).toContain(`"${en['settings.liveStatusTitle']}"`)
    expect(specRaw).toContain(`"${en['settings.relayRowOpen']}" (\`settings.relayRowOpen\`)`)
    expect(specRaw).toContain(`"${en['settings.relayRowClosed']}" (\`settings.relayRowClosed\`)`)
    expect(specRaw).toContain(
      `"${en['settings.handshakeFailuresCountOne']}" / "${en['settings.handshakeFailuresCountOther']}" (\`settings.handshakeFailuresCount\`)`,
    )
  })

  it('§10.3 states the latch-vs-status contract and the mutual-exclusion rule', () => {
    // R3 — 'error' keeps meaning "relays unreachable"; blocked is its mirror
    // image; the expiry re-arms instead of writing 'error' over the latch.
    expect(specRaw).toContain('`error` keeps meaning "relays unreachable"')
    expect(specRaw).toContain('relay sockets healthy while joins keep failing')
    expect(specRaw).toContain('re-arms its window instead of writing `error`')
    // Mutual exclusion is store-enforced BOTH ways; the parked branch of
    // #291 coexists without competing (its expiry runs first and its
    // precondition — unreachable relays — excludes the blocked branch).
    expect(specRaw).toContain('store-enforced in BOTH directions')
    expect(specRaw).toContain('latching the verdict clears the hint, latching the hint clears the verdict')
    expect(specRaw).toContain('runs first and latches `directPeerLost`')
    expect(specRaw).toContain('error > iceBlocked > the parked peer-lost banner')
    // The clear triggers and R9's next-attempt re-judgment.
    expect(specRaw).toContain('The latch clears on a peer join')
    expect(specRaw).toContain('through "Reconnect all" (a leave + rejoin)')
    expect(specRaw).toContain('the moment `settings.iceServers` changes')
    expect(specRaw).toContain("R9's next-attempt re-judgment")
    // R11 — the issue diagnoses; nothing retries on its own.
    expect(specRaw).toContain('No auto-retry exists anywhere in the feature (R11)')
    expect(specRaw).toContain('it never builds a watchdog')
  })

  it('§10.3 states the live-status section contract: read-only, parked = offline', () => {
    expect(specRaw).toContain('display-only and read-only (R7)')
    expect(specRaw).toContain('it opens NO socket and probes nothing')
    expect(specRaw).toContain('a parked (#291), connecting or closed socket renders "offline"')
    expect(specRaw).toContain('the parked pool needs no special casing')
    // R6's honesty rule reaches the live-status room rows too, and the
    // handshake tally is diagnostics, not alarm; the poll is not a watchdog.
    expect(specRaw).toContain('rendering NOTHING when undeterminable')
    expect(specRaw).toContain('rendered above zero only: diagnostics, not alarm')
    expect(specRaw).toContain('never a watchdog (R11)')
  })

  it('the limitations item is backed by the classifier source (taxonomy honesty)', () => {
    // The diagnosed-and-actionable claim, in the doc.
    expect(limitationsRaw).toContain('diagnosed and actionable instead of a silent spin')
    expect(limitationsRaw).toContain('the status dot reads "connection attempts failing"')
    expect(limitationsRaw).toContain('verify its URLs and credentials instead')
    expect(limitationsRaw).toContain('the two are mutually exclusive')
    expect(limitationsRaw).toContain('so an added TURN re-judges on the next attempt')
    expect(limitationsRaw).toContain('Nothing retries automatically')
    // Fact 5's taxonomy note: 'relay' can only come from the user's own
    // TURN server — pinned against the classifier's relay rule (a relay
    // candidate on the selected pair, never inferred from configuration).
    expect(limitationsRaw).toContain('a "via TURN" indicator can only ever reflect')
    expect(transportStatsRaw).toContain(
      "`'relay'` iff the local OR the remote candidate of the selected pair is",
    )
    expect(transportStatsRaw).toContain(`isRelayPair(pair) ? 'relay' : 'direct'`)
    expect(transportStatsRaw).toContain(
      `pair.local.candidateType === 'relay' || pair.remote.candidateType === 'relay'`,
    )
    // The render-nothing honesty: 'unknown' is a real member, never guessed.
    expect(limitationsRaw).toContain('renders nothing rather than guessing')
    expect(transportStatsRaw).toContain(`'unknown' is a real member: diagnostics omit rather than guess`)
    // And the selection rule the honesty rests on: the selected pair, the
    // unique measured fallback, mDNS hosts staying direct.
    expect(transportStatsRaw).toContain('Prefer the pair with `selected === true`')
    expect(transportStatsRaw).toContain("UNIQUE pair with `state === 'succeeded'` AND a")
    expect(transportStatsRaw).toContain("are ordinary host candidates and stay 'direct'")
  })

  it('the runbook branches match the heuristic source, in the same order', () => {
    // The four branches, in the runbook's operator voice.
    expect(runbookRaw).toContain('## The 15 s expiry, branch by branch (issues #125, #291, #295)')
    expect(runbookRaw).toContain('**Direct mode holds and the relays are parked (issue #291):**')
    expect(runbookRaw).toContain("**Sockets healthy, but peers' connections keep failing (issue #295):**")
    expect(runbookRaw).toContain('`error` keeps meaning "relays unreachable"')
    expect(runbookRaw).toContain('a room is never diagnosed as both blocked and empty')
    expect(runbookRaw).toContain('genuinely dead relay pool')
    expect(runbookRaw).toContain('it clears when a peer actually joins')
    expect(runbookRaw).toContain('Nothing retries on its own')
    // The Live-status pointer keeps the read-only promise.
    expect(runbookRaw).toContain('opens and probes no socket of its own')
    // The SOURCE branch order the runbook documents: parked (direct mode +
    // unreachable) first; then the reachable branch, where failure evidence
    // (the latch) wins over the peerless hint and neither writes 'error';
    // the error write exists only as the reachable branch's fall-through.
    const parkedAt = roomManagerRaw.indexOf('if (isDirectMode() && !trackersReachable()) {')
    const reachableAt = roomManagerRaw.indexOf('if (trackersReachable()) {')
    const blockedAt = roomManagerRaw.indexOf('if (room?.iceBlocked === true) {')
    const hintAt = roomManagerRaw.indexOf('setRoomPeerlessHint(connection.roomId, true)')
    const errorAt = roomManagerRaw.indexOf("setConnectionStatus(connection, 'error')")
    expect(parkedAt).toBeGreaterThan(-1)
    expect(reachableAt).toBeGreaterThan(parkedAt)
    expect(blockedAt).toBeGreaterThan(reachableAt)
    expect(hintAt).toBeGreaterThan(blockedAt)
    expect(errorAt).toBeGreaterThan(hintAt)
  })

  it('the latch claims hold against the store and the parked seam', () => {
    // Mutual exclusion, both directions, in the store's guarded writes.
    expect(appStoreRaw).toContain('peerlessHint: true, iceBlocked: false, iceTurnConfigured: false')
    expect(appStoreRaw).toContain(`iceBlocked: true,\n              iceTurnConfigured: turnConfigured,\n              peerlessHint: false,`)
    // The handshake tally counts and never latches (task 5's muted count).
    expect(appStoreRaw).toContain('the handshake-failure tally: counts, never latches')
    expect(appStoreRaw).toContain('bumpRoomHandshakeFailures')
    // The parked seam stays the one transport switch (R1, #291), and the
    // iceServers subscriber is the invalidation the docs promise — since
    // issue #431 that subscriber lives in the SPA bootstrap (the host owns
    // its stores' subscriptions), not in the engine module.
    expect(roomManagerRaw).toContain(`setRelayConnectivity(on ? 'offline' : 'auto')`)
    expect(bindGritosCoreRaw).toContain(
      'if (state.settings.iceServers !== prev.settings.iceServers) noteIceServersChanged()',
    )
    // Peer join disproves the latch; reconnectAll leaves + rejoins (so the
    // record — latch included — dies and re-judges fresh).
    expect(roomManagerRaw).toContain('setRoomIceBlocked(connection.roomId, false)')
    expect(roomManagerRaw).toContain('await leaveRoom(roomId)')
  })

  it('the read-only live-status claim holds against the plain-data seam (R7)', () => {
    expect(roomManagerRaw).toContain(
      'export function getRelaySocketStates(): Record<string, RelaySocketState>',
    )
    // The shape is exactly url → { open }, derived from readyState; the
    // parked pool reports open: false like any non-OPEN socket.
    expect(roomManagerRaw).toContain('states[url] = { open: socket.readyState === 1 }')
    expect(roomManagerRaw).toContain('A parked (direct mode), connecting or closed socket reports')
    expect(roomManagerRaw).toContain('"offline" is the honest rendering of every non-OPEN')
    // No socket construction anywhere in the manager: diagnostics read the
    // pool the library already holds.
    expect(roomManagerRaw).not.toContain('new WebSocket')
  })

  it('ships the manual QA matrix (QA-ND-1..11) in docs/qa-checklist.md', () => {
    expect(qaChecklistRaw).toContain('## Network diagnostics (issue #295)')
    expect(qaChecklistRaw.match(/QA-ND-\d+/g) ?? []).toHaveLength(11)
    for (let n = 1; n <= 11; n += 1) {
      expect(qaChecklistRaw).toContain(`QA-ND-${n}`)
    }
    // The facts the matrix exists to prove, in words.
    expect(qaChecklistRaw).toContain('must never open or probe a socket of their own')
    expect(qaChecklistRaw).toContain('suffix renders NOTHING')
    expect(qaChecklistRaw).toContain('the spinner SHAPE kept')
    expect(qaChecklistRaw).toContain('mutually exclusive per room')
    expect(qaChecklistRaw).toContain('Adding a TURN server usually fixes it.')
    expect(qaChecklistRaw).toContain("check the TURN server's URLs and credentials in Settings → Network")
    expect(qaChecklistRaw).toContain('the latch clears — a join succeeds')
    expect(qaChecklistRaw).toContain('within one 5 s poll')
    expect(qaChecklistRaw).toContain('opens ZERO new WS connections')
    expect(qaChecklistRaw).toContain('No horizontal overflow')
    expect(qaChecklistRaw).toContain('`motion-safe:` guard')
    expect(qaChecklistRaw).toContain('"P2P directo"')
  })

  it('every #295 key exists in BOTH dictionaries (§10.10 parity)', () => {
    // Tasks 4+5's rendered keys together — the docs quote the en values, so
    // a key drifting on either side breaks this loudly.
    const ALL_295_KEYS = [
      'chat.linkDirect',
      'chat.linkRelay',
      'chat.linkMixed',
      'chat.statusIceBlocked',
      'chat.iceBlockedTooltip',
      'chat.iceBlockedBannerNoTurn',
      'chat.iceBlockedBannerWithTurn',
      'chat.iceBlockedAddTurn',
      'wizard.bannerShortcut',
      'settings.liveStatusTitle',
      'settings.relayRowOpen',
      'settings.relayRowClosed',
      'settings.handshakeFailuresCountOne',
      'settings.handshakeFailuresCountOther',
    ] as const
    for (const key of ALL_295_KEYS) {
      expect(en[key as keyof typeof en]).toBeTruthy()
      expect(es[key as keyof typeof es]).toBeTruthy()
    }
  })
})

/**
 * Issue #301 (task 2) — the silent-recovery amendment's pins, in the
 * established recipe: docs/spec.md §10.3 gains the recovering fragment (the
 * #295 latch pattern's extension) and the banner-slot ordering sentence,
 * quoting the en dictionary values verbatim with the key named right after
 * each quote; the sources are pinned to render through the keys and to keep
 * the slot's priority order. R2: the latch never joins the RoomStatus union,
 * so the frozen-text pins of the table itself (tests/chatState.test.ts's
 * `connection status texts (spec §10.3 exact)` describe) are untouched and
 * still hold.
 */
describe('net-recovery §10.3 pins and drift guards (issue #301, task 2)', () => {
  const RECOVERY_KEYS = ['chat.statusNetRecovering', 'chat.netRecoveringTooltip'] as const

  it('quotes only verbatim en dictionary strings in the §10.3 pins', () => {
    expect(specRaw).toContain(`"${en['chat.statusNetRecovering']}"`)
    expect(specRaw).toContain(`"${en['chat.netRecoveringTooltip']}"`)
    expect(specRaw).toContain('"Reconnecting…" (`chat.statusNetRecovering`)')
    expect(specRaw).toContain('(`chat.netRecoveringTooltip`)')
  })

  it('pins the latch-vs-status contract and the heuristic interplay (R2/R3)', () => {
    expect(specRaw).toContain('a latch, NEVER a new row of this table')
    expect(specRaw).toContain("the union stays `'searching' | 'connected' | 'error'`")
    expect(specRaw).toContain('DISARMS the 15 s heuristic')
    expect(specRaw).toContain('no expiry may write `error` while the latch stands')
    expect(specRaw).toContain('the latch clears, the heuristic re-arms FRESH')
    expect(specRaw).toContain('the ONLY status write the recovery makes')
    expect(specRaw).toContain('No retry loop is added anywhere: one decision per transition, no new timers (R3)')
  })

  it('pins the banner-slot ordering and the peerless suppression', () => {
    expect(specRaw).toContain('the slot\'s priority reads `error` > iceBlocked > netRecovering > peerless')
    expect(specRaw).toContain('renders nothing NEW in the banner slot')
    expect(specRaw).toContain('a recovering room suppresses the peerless hint')
    expect(specRaw).toContain('the red banner keeps meaning "relays unreachable"')
  })

  it('pins the exclusions and the sweep passes (R6/R7/R9)', () => {
    expect(specRaw).toContain('while the relays are parked every transition refuses')
    expect(specRaw).toContain('manual DMs are untouched')
    expect(specRaw).toContain('the panic wipe (RF-08) and in the identity-regeneration sweep (RF-07)')
    expect(specRaw).toContain('a backgrounded recovery lands on focus')
  })

  it('the dot renders the recovering fragments through the keys, spinner kept, priority extended', () => {
    expect(statusDotRaw).toContain("t('chat.statusNetRecovering')")
    expect(statusDotRaw).toContain("t('chat.netRecoveringTooltip')")
    // The slot priority IN SOURCE: error(detail) > blocked > recovering >
    // peerless — the composition order is load-bearing.
    expect(statusDotRaw).toMatch(/blockedSearching[\s\S]*recoveringSearching[\s\S]*peerlessSearching/)
    // The spinner shape is the pre-#295 one (no new dot shape).
    expect(statusDotRaw).toContain('motion-safe:animate-spin')
    // The header plumbs the latch through the store record.
    expect(chatHeaderRaw).toContain('netRecovering={props.room.netRecovering === true}')
  })

  it('the engine keeps the seams injectable and the latch sweeps in the passes', () => {
    // R1 — the one navigator seam and the swarm surface registration.
    expect(roomManagerRaw).toContain('export function setNetWatchNavigator')
    expect(roomManagerRaw).toContain('export function registerSwarmNetWatchSurface')
    // The in-heuristic guard: a window armed mid-outage expires silently.
    expect(roomManagerRaw).toContain('?.netRecovering === true) return')
    // R7 — the RF-07 sweep clears the latch and re-arms.
    expect(roomManagerRaw).toContain('setRoomNetRecovering(roomId, false)')
    // The swarm side is the signal channel's own state, registered at load.
    expect(signalChannelRaw).toContain('registerSwarmNetWatchSurface({')
    expect(signalChannelRaw).toContain('export function isSignalSwarmNetRecovering')
  })

  it('every pinned key exists in BOTH dictionaries (§10.10 parity)', () => {
    for (const key of RECOVERY_KEYS) {
      expect(en[key as keyof typeof en]).toBeTruthy()
      expect(es[key as keyof typeof es]).toBeTruthy()
    }
    // The es fragment is the tuteo imperative-progress copy with the `…`.
    expect(es['chat.statusNetRecovering']).toBe('Reconectando…')
  })
})

/**
 * Issue #301 (task 4) — the docs + QA half of the bounded-recovery feature,
 * in the same recipe: the wording THIS task writes is pinned verbatim (any
 * drift breaks loudly), and the #295 R11 sentences this issue deliberately
 * scopes are pinned WITH their new scoping attached — the old unscoped
 * absoluteness ("nothing retries, anywhere, ever") stays dead in every file
 * it used to live in: spec §10.3, limitations items 2/3/7, runbook lines
 * 29/61, the feature reference, the QA matrix and the README clause.
 */
describe('net-resilience docs pins and drift guards (issue #301, task 4)', () => {
  it('§7.3 states the bounded-resend rules with the exact constants and triggers', () => {
    expect(specRaw).toContain('**Bounded resend of unacknowledged messages (issue #301)**')
    expect(specRaw).toContain('memory-only `unacked` map')
    expect(specRaw).toContain('the ACK is §9.5\'s `receipt` (R5: no new wire action')
    // The three triggers, named; never a timer.
    expect(specRaw).toContain('never a timer loop — the survivors re-broadcast VERBATIM')
    expect(specRaw).toContain('(a) a peer join in that room')
    expect(specRaw).toContain('(b) the §10.3 `netRecovering` latch clearing on `online`')
    expect(specRaw).toContain("(c) for DMs, the addressed peer's availability flipping true")
    // The bounds, with the constants verbatim.
    expect(specRaw).toContain('`MAX_RESEND_ATTEMPTS` = 3 wire sends per message')
    expect(specRaw).toContain('`RESEND_FRESHNESS_MARGIN_MS`')
    expect(specRaw).toContain('`MAX_RESEND_BURST` = 20 envelopes per trigger')
    // The DM queued echo (the resolved decision (a)) and the honest wait.
    expect(specRaw).toContain('the existing muted "Queued" marker')
    expect(specRaw).toContain('sealed over the echo\'s pre-generated id')
    expect(specRaw).toContain('leaves the row honestly queued — never silently sent')
    // What never resends.
    expect(specRaw).toContain('What NEVER resends')
    expect(specRaw).toContain('manual messages never queue, never retry')
    // The swarm parity.
    expect(specRaw).toContain('run the same engine, bounds and queued marker')
  })

  it('the §10.3 R11 sentence is scoped, not contradicted, by the bounded reality', () => {
    expect(specRaw).toContain(
      "No auto-retry exists anywhere in the feature (R11) — the scoping is #295's own, deliberately amended by issue #301",
    )
    expect(specRaw).toContain('it never builds a watchdog (no timer loops anywhere')
    expect(specRaw).toContain('the blocked verdict specifically never retries into the wall')
    expect(specRaw).toContain('while a locally dropped or switched network re-judges through the latch below')
  })

  it('limitations items 2, 3 and 7 carry the bounded-recovery reality', () => {
    expect(limitationsRaw).toContain('Since issue #301 the outage itself is no longer a silent wait outside of direct mode')
    expect(limitationsRaw).toContain('re-judges every room once')
    expect(limitationsRaw).toContain('Recovery rides transitions, never timer loops')
    expect(limitationsRaw).toContain('while parked, every transition still refuses')
    // Item 3: the #295 sentence stays, now scoped.
    expect(limitationsRaw).toContain('Nothing retries automatically in that diagnosis — the sentence is #295\'s R11, scoped to it')
    expect(limitationsRaw).toContain('a blocked verdict never retries into the wall')
    // Item 7: the queued DM and the manual terminality.
    expect(limitationsRaw).toContain('parks under the muted "Queued" marker')
    expect(limitationsRaw).toContain('still demands a fresh human blob exchange')
    expect(limitationsRaw).toContain('never queue and never retry')
  })

  it('the runbook names the automatic re-judgment and keeps Reconnect all manual', () => {
    expect(runbookRaw).toContain('Nothing retries on its own in that diagnosis — the sentence is #295\'s R11, scoped to it')
    expect(runbookRaw).toContain('a genuinely dropped or switched network — does re-judge by itself, bounded')
    expect(runbookRaw).toContain('one re-judgment per transition, never a timer loop')
    expect(runbookRaw).toContain('a relay-list edit is a settings change')
    expect(runbookRaw).toContain('stays the manual deep recovery')
    // The pre-#301 gap phrasing stays dead.
    expect(runbookRaw).not.toContain('network changes are not applied until the active rooms reconnect')
  })

  it('the feature reference carries the micro-outage resilience section', () => {
    expect(featuresRaw).toContain('## Micro-outage resilience (issue #301)')
    expect(featuresRaw).toContain('**Silent reconnect on network switches**')
    expect(featuresRaw).toContain('**Bounded resend of unconfirmed messages**')
    expect(featuresRaw).toContain('**DMs queue while the peer is away**')
    expect(featuresRaw).toContain('**The exclusions stay deliberate**')
    expect(featuresRaw).toContain('"Reconnecting…"')
    expect(featuresRaw).toContain('at most 3 wire attempts')
    expect(featuresRaw).toContain('a duplicate row impossible')
  })

  it('ships the manual QA matrix (QA-NR-1..7) in docs/qa-checklist.md', () => {
    expect(qaChecklistRaw).toContain('## Network resilience (issue #301)')
    expect(qaChecklistRaw.match(/QA-NR-\d+/g) ?? []).toHaveLength(7)
    for (let n = 1; n <= 7; n += 1) {
      expect(qaChecklistRaw).toContain(`QA-NR-${n}`)
    }
    // The facts the matrix exists to prove, in words.
    expect(qaChecklistRaw).toContain('never flips to the red `error` mid-outage')
    expect(qaChecklistRaw).toContain('"Reconnecting…"')
    expect(qaChecklistRaw).toContain('exactly one copy')
    expect(qaChecklistRaw).toContain('the muted "Queued" marker')
    expect(qaChecklistRaw).toContain('fresh copy/paste blob exchange')
    expect(qaChecklistRaw).toContain('never queue')
  })

  it('the README names the resilience clause', () => {
    expect(readmeRaw).toContain('**Micro-outage resilience**')
    expect(readmeRaw).toContain('recovers silently ("Reconnecting…", no modal)')
  })
})
