import { describe, expect, it } from 'vitest'
import features from '../docs/features.md?raw'
import limitations from '../docs/limitations.md?raw'
import security from '../docs/security.md?raw'
import spec from '../docs/spec.md?raw'
import runbook from '../docs/runbook-trackers.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'

/**
 * Release guard for issue #97 (trackerless DMs: manual peer connection via
 * copy/paste signaling) — the design note and its phase-4 documentation.
 * Pins spec §12.2 to the decisions the later phases (engine, UI,
 * integration) implemented without re-deciding, plus the shipped status and
 * the cross-references:
 *
 *  1. the §12.2 subsection heading exists and the §12 roadmap references it
 *     (now marked implemented),
 *  2. the architecture rule: `RTCPeerConnection` may only appear in
 *     `lib/p2p/manualPeer.ts` (mirror of the roomManager/Trystero rule),
 *  3. the no-relay non-goal: manual peers never relay into room meshes,
 *  4. the fingerprint-keyed TOFU decision: pins ride the same flat
 *     `gritos:tofu` map under the reserved `manual:` prefix (five-key
 *     invariant of §8.2 intact, same panic wipe),
 *  5. the exact SDP privacy warning the UI reuses verbatim,
 *  6. the phase-4 status flip: §12.2 leads with the implemented state and
 *     names the shipped surfaces (engine, manager, RF-07 seam),
 *  7. the §9.2 / §8.2 one-line cross-references (ephemeral keys ride the
 *     invite blob; `manual:` pins share the same key and wipe),
 *  8. the features-reference bullet + softened limitations item 7 + security reference
 *     clause, and the runbook's zero-infrastructure pointer,
 *  9. the manual QA-97 matrix in `docs/qa-checklist.md`.
 *
 * All files are read through vite's `?raw` transform (no `node:fs` — the
 * project deliberately ships no Node types), so the assertions run against
 * the exact bytes on disk.
 */

describe('manual DM design note documentation (issue #97)', () => {
  it('adds the §12.2 design note and its §12 roadmap entry', () => {
    expect(spec).toContain(
      '### 12.2 Design note: trackerless DMs — manual peer connection (issue #97)',
    )
    expect(spec).toContain('design note in 12.2')
  })

  it('pins the RTCPeerConnection architecture rule (mirror of the roomManager rule)', () => {
    expect(spec).toContain('`RTCPeerConnection` may only appear in `lib/p2p/manualPeer.ts`')
  })

  it('pins the no-relay non-goal for manual peers', () => {
    expect(spec).toContain('No manual peer acts as a relay')
  })

  it('pins the fingerprint-keyed TOFU decision under the same gritos:tofu key', () => {
    expect(spec).toContain('reserved `manual:` prefix')
  })

  it('pins the exact SDP privacy warning for the future UI', () => {
    expect(spec).toContain('The invitation may contain information about your network')
  })
})

describe('manual DM phase-4 documentation (issue #97)', () => {
  it('flips the §12.2 status to implemented and names the shipped surfaces', () => {
    expect(spec).toContain('**Status: implemented (issue #97).**')
    expect(spec).not.toContain('pending implementation (issue #97)')
    expect(spec).toContain('`lib/p2p/manualDmManager.ts`')
    expect(spec).toContain('`onSessionIdentityRegenerated`')
    expect(spec).toContain('`abortAllManualDms`')
  })

  it('marks the §12 roadmap entry implemented (mirroring the #93 entry)', () => {
    expect(spec).toContain(
      '8. DMs with no shared room via manual peer connection (issue #97; design note in 12.2): **implemented**',
    )
  })

  it('cross-references the manual path from §9.2 (the ephemeral rides the blob)', () => {
    expect(spec).toContain('have no `ephkeys` announce')
    // Issue #138: the blob carries BOTH keys of each end (the identity raw
    // key feeds the v3 derivation's identity×ephemeral terms too).
    expect(spec).toContain('both keys of each end travel inside the invite blob')
  })

  it('cross-references the reserved manual: keys from §8.2 (same key, same wipe)', () => {
    expect(spec).toContain(
      'share `gritos:tofu` under the reserved `manual:<canonical-fingerprint>` prefix',
    )
  })

  it('features reference: bullet for the trackerless manual DM', () => {
    expect(features).toContain('**Trackerless DMs via manual invite (issue #97)**')
    expect(features).toContain('zero infrastructure')
    expect(features).toContain('TOFU fingerprint comparison surfaced before the first message')
  })

  it('limitations reference: item 7 softened with the manual-path caveat', () => {
    expect(limitations).toContain('7. **DMs usually need a shared room:**')
    expect(limitations).toContain(
      'the manual invite wizard (issue #97) is the deliberate zero-infrastructure exception',
    )
  })

  it('security reference: clause on the blobs and their manual: pins', () => {
    expect(security).toContain('never message data')
    expect(security).toContain('reserved `manual:` keys')
  })

  it('runbook: the zero-infrastructure path when trackers are unreachable', () => {
    expect(runbook).toContain('## The zero-infrastructure path: DM via manual invite')
    expect(runbook).toContain('or connect without trackers')
    expect(runbook).toContain('(spec §12.2)')
  })

  it('ships the manual QA-97 matrix in docs/qa-checklist.md', () => {
    expect(qaChecklist).toContain('## Issue #97 — trackerless manual DMs')
    for (let n = 1; n <= 7; n += 1) {
      expect(qaChecklist).toContain(`QA-97-${n}`)
    }
  })
})

/**
 * Issue #152 release guard — the blob's SDP→identity binding, the paste
 * cap, the wizard's optional expected-fingerprint field and the v4
 * authenticated dm envelope header, as documented in spec §12.2, §9.2 and
 * the security model.
 */
describe('manual DM blob signature and header authentication (issue #152)', () => {
  it('documents the signed blob format (v2 with the sig field)', () => {
    expect(spec).toContain('"v": 2, // the blob format')
    expect(spec).toContain('"sig": "<base64>"')
    expect(spec).toContain('ECDSA P-256 over SHA-256')
    expect(spec).toContain("'gritos/manual-blob-sig/v2' ‖ v ‖ role ‖ idKey ‖ ephKey ‖ sdp")
    expect(spec).toContain("even though the real peer's keys and fingerprint are intact")
  })

  it('pins the paste cap and its placement before any decoding', () => {
    expect(spec).toContain('MAX_MANUAL_BLOB_CHARS')
    expect(spec).toContain('16 384 stripped characters')
    expect(spec).toContain('never pays the `atob`/`JSON.parse`')
    expect(security).toContain('16 384 stripped characters')
  })

  it('states what the fingerprint comparison does and does not guarantee', () => {
    // The signed blob changed the anchor's meaning: internal consistency is
    // the signature's, identity attribution stays the comparison's, and a
    // wholly replaced blob remains the comparison's failure mode.
    expect(security).toContain('guaranteed by the blob itself')
    expect(security).toContain('INTERNALLY consistent')
    expect(security).toContain('replacing the WHOLE blob')
    expect(security).toContain('expected fingerprint')
    expect(spec).toContain('expected fingerprint')
    // The residual whole-message drop risk is documented on both docs.
    expect(security).toContain('Selective dropping of whole messages remains possible')
    expect(spec).toContain('selective dropping of WHOLE messages')
  })

  it('pins the authenticated dm envelope header (v4) adopted by every DM path', () => {
    expect(spec).toContain('`dm` requires `v: 4`')
    expect(spec).toContain('dmHeaderAad')
    expect(spec).toContain('renumbers to `v: 5`')
    expect(security).toContain('`v: 4` DM envelopes')
  })

  it('features reference: the signature and the optional expected fingerprint', () => {
    expect(features).toContain("bound together by the author's signature")
    expect(features).toContain('expected fingerprint')
  })
})
