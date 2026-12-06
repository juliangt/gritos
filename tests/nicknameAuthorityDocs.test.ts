import { describe, expect, it } from 'vitest'
import features from '../docs/features.md?raw'
import security from '../docs/security.md?raw'
import spec from '../docs/spec.md?raw'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'

/**
 * Release guard for issue #153 (nickname display authority): the docs must
 * state WHICH name the UI shows and WHY. Pins, against the exact bytes on
 * disk (vite's `?raw` transform — no `node:fs`, the project ships no Node
 * types):
 *
 *  1. spec §9.5 records the display boundary: rows and DM labels render the
 *     ANNOUNCED nickname (bound to the DTLS-authenticated transport
 *     identity); the per-envelope `nick` is display-only (departed authors,
 *     recovered rows, first-seen channel seeding) and never names a channel;
 *  2. spec §7.2/§8.1/§10.4 and RF-06 say the same at their surfaces (the
 *     envelope nick comment, the stored `authorNick` field, the feed bullets
 *     and the duplicate-suffix rule computed on the announced source);
 *  3. spec §7.3 keeps the recovered-provenance honesty and adds the visible
 *     per-row badge (a forged attribution cannot pass as an ordinary row);
 *  4. docs/security.md carries the dedicated display-names section (which
 *     name shows where, why announced beats envelope, the recovered badge,
 *     and the residual announced-name trade-off);
 *  5. the features reference mentions the badge and the announced-name
 *     authority in the presence/history bullets;
 *  6. the bilingual copy of the badge ships in both dictionaries.
 */

describe('nickname display authority documentation (issue #153)', () => {
  it('spec §9.5 states which name is shown and why (announced = transport-bound, envelope = display-only)', () => {
    expect(spec).toContain('Since issue #153 the DISPLAY layer')
    expect(spec).toContain('bound to its DTLS-authenticated transport identity')
    expect(spec).toContain('is display-only: it labels rows solely for authors that have already left')
    expect(spec).toContain('never names a DM channel')
    expect(spec).toContain('created and refreshed from the announced')
    expect(spec).toContain('every row it sends while present renders its single announced name')
  })

  it('spec §7.2, §8.1, §10.4 and RF-06 repeat the boundary at their own surfaces', () => {
    // The envelope field comment (§7.2).
    expect(spec).toContain('"nick": "fox-bold", // the author\'s nickname at send time — DISPLAY-ONLY since issue #153')
    // The stored row field (§8.1).
    expect(spec).toContain('authorNick: string // issue #153 — the per-envelope `nick` (7.2), kept DISPLAY-ONLY')
    // The feed bullets (§10.4).
    expect(spec).toContain('Author names show the nickname the peer ANNOUNCES in `presence` (issue #153)')
    expect(spec).toContain('carry a visible `recovered` badge next to the time')
    // RF-06: the duplicate suffix is computed on the announced source.
    expect(spec).toContain('the disambiguation operates on the ANNOUNCED nicknames')
  })

  it('spec §7.3 adds the visible recovered badge to the provenance-and-trust passage', () => {
    // The pinned #102 wording stays; the badge extends it.
    expect(spec).toContain('labels the provenance honestly')
    expect(spec).toContain('every recovered row ALSO carries a visible `recovered` badge (10.4)')
    expect(spec).toContain('keeps a forged attribution from passing as an ordinary row')
    expect(spec).toContain('never silently re-attributed to the sharer')
  })

  it('docs/security.md carries the dedicated display-names section', () => {
    expect(security).toContain('## Display names and attribution (issue #153)')
    expect(security).toContain('announces in presence')
    expect(security).toContain('bound to the peer\'s transport identity')
    expect(security).toContain('created **and refreshed** from the announced nickname')
    expect(security).toContain('visible `recovered` badge')
    // The residual trade-off stays documented.
    expect(security).toContain('the announced nickname itself remains spoofable')
    expect(security).toContain('names are display furniture, never trust anchors')
  })

  it('the features reference mentions the badge and the announced-name authority', () => {
    expect(features).toContain('with a visible `recovered` badge on each row (issue #153')
    expect(features).toContain(
      'every feed row, DM channel label and DM/mention notification shows the nickname the peer announced in presence',
    )
  })

  it('the bilingual recovered-row badge copy ships in both dictionaries', () => {
    expect(en['feed.recoveredRowBadge']).toBe('recovered')
    expect(en['feed.recoveredRowNote']).toContain('unverified')
    expect(es['feed.recoveredRowBadge']).toBe('recuperado')
    expect(es['feed.recoveredRowNote']).toContain('no está verificada')
    // The #102 separator stays intact in both locales.
    expect(en['feed.recoveredSeparator']).toBe('— messages recovered from peers —')
    expect(es['feed.recoveredSeparator']).toBe('— mensajes recuperados de los pares —')
  })
})
