// @vitest-environment jsdom
import './dom-setup'
import { describe, expect, it } from 'vitest'
import readmeRaw from '../README.md?raw'
import featuresRaw from '../docs/features.md?raw'
import limitationsRaw from '../docs/limitations.md?raw'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import securityRaw from '../docs/security.md?raw'
import specRaw from '../docs/spec.md?raw'
import securityMdRaw from '../SECURITY.md?raw'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import {
  PBKDF2_ITERATIONS,
  SEALED_ROOM_ID_PREFIX,
  SEALED_ROOM_SALT_PREFIX,
} from '../src/lib/crypto/hashes'
import roomKeyRaw from '../src/lib/crypto/roomKey.ts?raw'
import hashesRaw from '../src/lib/crypto/hashes.ts?raw'
import { PLACEHOLDER_RATE_CAP, PLACEHOLDER_RATE_WINDOW_MS } from '../src/lib/p2p/roomManager'
import roomManagerRaw from '../src/lib/p2p/roomManager.ts?raw'
import appStoreRaw from '../src/stores/useAppStore.ts?raw'
import shareLinksRaw from '../src/lib/shareLinks.ts?raw'
import { buildRoomLink } from '../src/lib/shareLinks'

/**
 * Release guard for issue #294 (passphrase-sealed rooms) — the docs + QA
 * half of the feature (task 7), plus the drift guards that keep the written
 * claims pinned to the source they describe. Pins:
 *
 *  1. both `gritos/room-seal*` domain prefixes verbatim — the constants AND
 *     the literals in `hashes.ts`, plus the spec's §9.4 branch list and
 *     §9.7 (the 12.1 version-marker discipline is only worth something if
 *     the markers cannot drift silently);
 *  2. the `PBKDF2_ITERATIONS` sharing claim: the sealed key derivation
 *     imports the shared constant from the §9.4 leaf and never duplicates
 *     the numeric literal, and both room modes run through the ONE
 *     `deriveAesGcmKeyFromSalt` tail;
 *  3. the RF-05 statement intact: `buildRoomLink`'s output shape carries
 *     the `s=1` MODE MARKER only — no secret param exists in the options
 *     object or the built link — and the docs sentence stands;
 *  4. the fast-hash discovery rationale, documented in both the source
 *     docblock and spec §9.7 (name guessability = swarm findability, and
 *     that exposure is metadata only);
 *  5. the receive-path claims against source: `PLACEHOLDER_RATE_CAP` = 20
 *     per rolling minute and the keyed-discard guard
 *     (`roomKey !== null` → unsealed chat dropped under §7.3 silence);
 *  6. the SECURITY.md accepted-limitation rewording (offline brute force
 *     scoped to captured ciphertext only) and the honest-metadata fact in
 *     the security reference;
 *  7. the QA-SR-1..8 manual matrix and its facts;
 *  8. en/es parity for the six sealed keys, with spec §10.8 quoting the en
 *     values verbatim (the directModeDocs pattern: re-wording either side
 *     breaks the pair loudly).
 *
 * All markdown and sources are read through vite's `?raw` transform (no
 * `node:fs` — the project deliberately ships no Node types), so the
 * assertions run against the exact bytes on disk (the
 * tests/relayPickerDocs.test.ts recipe).
 */

/** The six sealed-room i18n keys (the list tests/i18nSpanish.test.ts pins). */
const SEALED_KEYS = [
  'sidebar.sealedRoomLabel',
  'sidebar.sealedRoomHint',
  'sidebar.sealedMetadataNote',
  'sidebar.sealedShareCaveat',
  'chat.sealedDeepLinkPrompt',
  'chat.sealedWrongPassphraseHint',
] as const

describe('sealed rooms documentation and drift guards (issue #294, task 7)', () => {
  it('pins both sealed domain prefixes verbatim in the source and the spec', () => {
    // The constants themselves…
    expect(SEALED_ROOM_ID_PREFIX).toBe('gritos/room-seal/v1/')
    expect(SEALED_ROOM_SALT_PREFIX).toBe('gritos/room-seal-key/v1/')
    // …and the literals in the leaf module (a renamed constant that kept a
    // stale value would pass the first assertion alone).
    expect(hashesRaw).toContain(`export const SEALED_ROOM_ID_PREFIX = '${SEALED_ROOM_ID_PREFIX}'`)
    expect(hashesRaw).toContain(
      `export const SEALED_ROOM_SALT_PREFIX = '${SEALED_ROOM_SALT_PREFIX}'`,
    )
    // The spec names both markers: the §9.4 branch list and §9.7's derivations.
    expect((specRaw.match(/gritos\/room-seal\/v1\//g) ?? []).length).toBeGreaterThanOrEqual(2)
    expect(specRaw).toContain('gritos/room-seal-key/v1/')
    expect(specRaw).toContain('### 9.7 Sealed rooms (issue #294)')
  })

  it('the sealed key derivation imports the shared PBKDF2_ITERATIONS (no duplicated literal)', () => {
    // The shared work factor lives once, in the §9.4 leaf…
    expect(PBKDF2_ITERATIONS).toBe(600_000)
    expect((hashesRaw.match(/export const PBKDF2_ITERATIONS = 600_000/g) ?? [])).toHaveLength(1)
    // …and the sealed derivation imports it — it never re-states the number
    // in a derive config (the only `iterations:` assignment in roomKey.ts is
    // the shared constant).
    expect(roomKeyRaw).toContain(
      "import { PBKDF2_ITERATIONS, SEALED_ROOM_SALT_PREFIX } from './hashes'",
    )
    expect((roomKeyRaw.match(/iterations: PBKDF2_ITERATIONS/g) ?? [])).toHaveLength(1)
    expect(roomKeyRaw).not.toMatch(/iterations:\s*600/)
    // Both room modes run through the ONE shared tail, so the recipes cannot
    // drift apart: the definition plus the password and sealed call sites.
    expect((roomKeyRaw.match(/deriveAesGcmKeyFromSalt\(/g) ?? [])).toHaveLength(3)
    // And the salt domain separation is real: the sealed salt reads its own
    // prefix (never the password room's constant — a bare reference would
    // read `ROOM_SALT_PREFIX` without the SEALED_ lead) and never the
    // password salt literal.
    const sealedSaltBlock =
      roomKeyRaw.match(/export async function deriveSealedRoomSalt\([\s\S]*?\n\}/)?.[0] ?? ''
    expect(sealedSaltBlock).toContain('SEALED_ROOM_SALT_PREFIX + roomName')
    expect(sealedSaltBlock).not.toMatch(/(?<!SEALED_)ROOM_SALT_PREFIX/)
    expect(sealedSaltBlock).not.toContain('gritos/room-salt/v1/')
  })

  it('RF-05 stays intact: the built link carries the mode marker only, never a secret', () => {
    // The functional shape: the sealed flag appends exactly `&s=1`; a plain
    // room's link stays byte-identical to before (no marker).
    expect(buildRoomLink('qa-room')).toMatch(/#room=qa-room$/)
    expect(buildRoomLink('qa-room')).not.toContain('&s=')
    expect(buildRoomLink('qa-room', { sealed: true })).toMatch(/#room=qa-room&s=1$/)
    // The hash has exactly two params and the second is the flag: nothing
    // else — least of all a secret — rides along.
    const hash = buildRoomLink('qa-room', { sealed: true }).split('#room=')[1]
    const params = hash.split('&')
    expect(params).toHaveLength(2)
    expect(params[1]).toBe('s=1')
    // The options object has no secret field by construction.
    const optionsBlock =
      shareLinksRaw.match(/export interface RoomLinkOptions \{[\s\S]*?\n\}/)?.[0] ?? ''
    expect(optionsBlock).toContain('sealed?: boolean')
    expect(optionsBlock).not.toMatch(/password|passphrase|secret/i)
    // And the RF-05 sentence stands in the builder's contract and in §10.8.
    expect(shareLinksRaw).toContain('RF-05 stands verbatim')
    expect(specRaw).toContain('The link carries **only the name, never the password** (RF-05)')
    expect(specRaw).toContain('RF-05 stands verbatim')
    expect(specRaw).toContain('the passphrase never appears in any built link')
  })

  it('documents the fast-hash discovery rationale in the source docblock and spec §9.7', () => {
    expect(hashesRaw).toContain('A fast hash ON PURPOSE')
    expect(hashesRaw).toContain('name guessability = swarm findability')
    expect(specRaw).toContain('name guessability = swarm findability')
    expect(specRaw).toContain('discovery holds no secret — the share link must find the swarm for anyone who has it')
    // The honest boundary the copy repeats: metadata only, never content.
    expect(specRaw).toContain('that exposure is METADATA ONLY')
    // Cross-mode separation stays stated: same pair, different swarm and key.
    expect(specRaw).toContain('never yields the same key')
  })

  it('the receive-path claims hold against the room manager source', () => {
    // The placeholder budget: 20 per peer per rolling minute.
    expect(PLACEHOLDER_RATE_CAP).toBe(20)
    expect(PLACEHOLDER_RATE_WINDOW_MS).toBe(60_000)
    expect(roomManagerRaw).toContain('export const PLACEHOLDER_RATE_CAP = 20')
    expect(roomManagerRaw).toContain('export const PLACEHOLDER_RATE_WINDOW_MS = 60_000')
    // The keyed-discard guard: a keyed room drops unsealed chat under §7.3
    // silence (the seal must bind in an open swarm).
    expect(roomManagerRaw).toContain(
      'if (connection.roomKey !== null) return // keyed room: unsealed chat violates the seal (§7.3)',
    )
    // The spec's §7.3 rule states both facts, receipts included.
    expect(specRaw).toContain('Keyed rooms only accept sealed chat')
    expect(specRaw).toContain('`PLACEHOLDER_RATE_CAP` = 20')
    expect(specRaw).toContain('the receipt still answers the transport')
  })

  it('the SECURITY.md limitation is scoped to captured ciphertext, and the metadata fact is honest', () => {
    // The accepted-limitation line gains the sealed-room scoping…
    expect(securityMdRaw).toContain('Sealed rooms (issue #294) scope this limitation to CONTENT only')
    expect(securityMdRaw).toContain('so discovery has no work factor in this mode')
    expect(securityMdRaw).toContain('only from captured ciphertext')
    // …and the security reference carries the honest-metadata fact in the
    // same style as its other plain statements.
    expect(securityRaw).toContain('swarm membership is public-by-link')
    expect(securityRaw).toContain('the discovery layer has no work factor in this mode, by design')
    expect(securityRaw).toContain('sealed-room ids (issue #294) are plain SHA-256 too, deliberately')
  })

  it('ships the manual QA matrix (QA-SR-1..8) in docs/qa-checklist.md', () => {
    expect(qaChecklistRaw).toContain('## Sealed rooms (issue #294)')
    expect(qaChecklistRaw.match(/QA-SR-\d+/g) ?? []).toHaveLength(8)
    for (let n = 1; n <= 8; n += 1) {
      expect(qaChecklistRaw).toContain(`QA-SR-${n}`)
    }
    // The facts the matrix exists to prove, in words.
    expect(qaChecklistRaw).toContain('renders BEFORE any connection')
    expect(qaChecklistRaw).toContain('ZERO readable rows anywhere')
    expect(qaChecklistRaw).toContain('never the sealed one')
    expect(qaChecklistRaw).toContain('at most 20 placeholder rows per peer per rolling minute')
    expect(qaChecklistRaw).toContain('ends in `&s=1`')
    expect(qaChecklistRaw).toContain('the issue-#31 purge')
  })

  it('en/es parity holds for the six sealed keys, and §10.8 quotes the en values verbatim', () => {
    for (const key of SEALED_KEYS) {
      // §10.10's compile parity, asserted here too because the docs quote
      // the en values; es must exist AND be a real translation, not the en
      // string copied over.
      expect(en[key], `missing en key ${key}`).toBeTruthy()
      expect(es[key], `missing es key ${key}`).toBeTruthy()
      expect(es[key], `es copies en verbatim on ${key}`).not.toBe(en[key])
      // The §10.8 pin names the key right after the quote (the §10.3 style).
      expect(specRaw).toContain(`(\`${key}\`)`)
      // …and the quote itself is the dictionary value.
      expect(specRaw).toContain(`"${en[key]}"`)
    }
  })

  it('describes the mode consistently in features, limitations and the README', () => {
    expect(featuresRaw).toContain('**Sealed rooms (issue #294)**')
    expect(featuresRaw).toContain('sealed ≠ hidden')
    expect(featuresRaw).toContain('the passphrase lives in session memory only')
    expect(limitationsRaw).toContain('12. **Sealed rooms are sealed, not hidden (issue #294):**')
    expect(limitationsRaw).toContain('from captured ciphertext at the full PBKDF2 cost')
    expect(limitationsRaw).toContain('static per (name, passphrase), nothing ratchets')
    expect(readmeRaw).toContain('**Sealed rooms**')
    // The store flag the docs' §8.1 interface documents.
    expect(appStoreRaw).toContain('sealed?: boolean')
  })

  it('records the mixed-build degradation and the Argon2 rejection', () => {
    // The old-build rule: a flagged link routes nothing — never the wrong
    // swarm — and the bare name lands in the empty public branch.
    expect(specRaw).toContain('never "silently joins the wrong swarm"')
    expect(specRaw).toContain('lands in the EMPTY public-branch swarm')
    // The KDF decision is recorded as a decision.
    expect(specRaw).toContain('Argon2id is rejected for now')
    expect(specRaw).toContain('against RNF-02')
  })
})
