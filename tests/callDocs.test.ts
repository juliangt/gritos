import { describe, expect, it } from 'vitest'
import spec from '../docs/spec.md?raw'
import {
  CALL_INVITE_RATE_CAP,
  CALL_Q_RATE_CAP,
  CALL_TIERS,
  DECLINE_COOLDOWN_MS,
  RATE_WINDOW_MS,
  RING_TIMEOUT_MS,
} from '../src/lib/p2p/call'
import { CALL_STATS_INTERVAL_MS } from '../src/lib/p2p/roomManager'
import { es } from '../src/i18n/es'
import { en } from '../src/i18n/en'

/**
 * Release guard for issue #320 (peer voice & video calls) — the docs pin
 * started in task 4 (the §12.8 note is the BINDING CONTRACT the engine
 * tasks followed; task 6's docs sweep will extend this file with the UI
 * and QA rows). Pinned here:
 *
 *  1. the §12.8 design-note heading exists, and the §12.5 parity note ties
 *     the swarm's call rows to it,
 *  2. the six §7.1 `call-*` wire rows, in lockstep with the shipped engine
 *     constants (the caps interpolated from `lib/p2p/call.ts`),
 *  3. the §12.8 caps table rows (the per-action rolling caps + the ring
 *     lifetime + the symmetric cooldown),
 *  4. the §12.8 ladder tier table with its exact capture/sender figures,
 *     interpolated from the engine's `CALL_TIERS` (the "proposed values"
 *     wording keeps the QA tuning door open without a silent drift),
 *  5. the stats-loop cadence (`CALL_STATS_INTERVAL_MS`) and the R6
 *     capability gate ("no addStream before an accept") wording,
 *  6. the §12.8 engine-state honesty (memory-only, "Call ended · duration"
 *     session-only line, the recorded timeout hint the UI renders),
 *  7. and the task-4 UI vocabulary pins: the en/es ended-line and timeout
 *     strings the docs name, frozen verbatim in both dictionaries.
 *
 * The markdown is read through vite's `?raw` transform (no `node:fs` — the
 * project deliberately ships no Node types), so the assertions run against
 * the exact bytes on disk.
 */

describe('call documentation (issue #320, task 4 guard)', () => {
  it('adds the §12.8 design note and its §12.5 parity reference', () => {
    expect(spec).toContain('### 12.8 Design note: peer voice & video calls (issue #320)')
    // The §12.5 parity note ties the swarm's call rows to this design note,
    // and the entry points it names are exactly task 4's surface.
    expect(spec).toContain('**Call parity (issue #320, task 3).**')
    expect(spec).toContain('the UI entry points (12.8, task 4) expose calls from DM contexts')
  })

  it('has all six §7.1 call-* wire rows', () => {
    for (const action of [
      'call-invite',
      'call-accept',
      'call-decline',
      'call-cancel',
      'call-hangup',
      'call-q',
    ]) {
      expect(spec).toContain(`| \`${action}\``)
    }
  })

  it('pins the §7.1 rows and the §12.8 caps table to the engine constants', () => {
    expect(spec).toContain(`CALL_INVITE_RATE_CAP = ${CALL_INVITE_RATE_CAP}`)
    expect(spec).toContain(`CALL_Q_RATE_CAP = ${CALL_Q_RATE_CAP}`)
    expect(spec).toContain('`CALL_INVITE_RATE_CAP`, `RATE_WINDOW_MS` = 60 s')
    expect(spec).toContain(`\`DECLINE_COOLDOWN_MS = ${DECLINE_COOLDOWN_MS / 1000}\``)
    expect(spec).toContain(`\`RING_TIMEOUT_MS\`)`)
    expect(RATE_WINDOW_MS).toBe(60_000)
    expect(RING_TIMEOUT_MS).toBe(30_000)
    expect(DECLINE_COOLDOWN_MS).toBe(60_000)
  })

  it('pins the ladder tier table with the exact capture/sender figures', () => {
    expect(spec).toContain('| `audio-only` | video track disabled (zero bandwidth, no renegotiation) | — |')
    expect(spec).toContain(
      `| \`low\` | ≤ ${CALL_TIERS.low.maxHeight} px @ ${CALL_TIERS.low.maxFps} fps | ${
        CALL_TIERS.low.maxVideoBitrate! / 1000
      } kbps video |`,
    )
    expect(spec).toContain(
      `| \`medium\` | ≤ ${CALL_TIERS.medium.maxHeight} px @ ${CALL_TIERS.medium.maxFps} fps | ${
        CALL_TIERS.medium.maxVideoBitrate! / 1000
      } kbps video |`,
    )
    expect(spec).toContain(
      `| \`high\` | ≤ ${CALL_TIERS.high.maxHeight} px @ ${CALL_TIERS.high.maxFps} fps | ${
        CALL_TIERS.high.maxVideoBitrate! / 1_000_000
      } Mbps video |`,
    )
  })

  it('pins the stats-loop cadence and the R6 capability gate', () => {
    expect(spec).toContain(`\`CALL_STATS_INTERVAL_MS\` = ${CALL_STATS_INTERVAL_MS}`)
    expect(CALL_STATS_INTERVAL_MS).toBe(2_000)
    expect(spec).toContain('no `addStream` ever leaves a build before a `call-accept`')
    expect(spec).toContain('**Audio never drops (R9):**')
  })

  it('pins the engine-state honesty: memory-only rows and the ended line', () => {
    expect(spec).toContain('The engine\'s state is memory-only module state')
    expect(spec).toContain('"Call ended · duration"')
    expect(spec).toContain("the ring-timeout hint (`'timeout'`) is recorded honestly for the caller's UI")
  })

  it('freezes the task-4 UI copy the docs name, verbatim in both dictionaries', () => {
    // The ended line and the timeout hint are the two strings §12.8 names
    // for the UI; both dictionaries carry them (tuteo for es).
    expect(en['call.ended.duration']).toContain('Call ended')
    expect(en['call.reason.timeout']).toBe('Invite timed out — they may be on an older build')
    expect(es['call.ended.duration']).toBe('Llamada terminada · {duration}')
    expect(es['call.reason.timeout']).toBe(
      'La invitación agotó el tiempo — puede que el par use una versión antigua',
    )
    expect(es['call.quality.weakConnection']).toContain('solo audio')
  })
})
