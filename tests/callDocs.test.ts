import { describe, expect, it } from 'vitest'
import spec from '../docs/spec.md?raw'
import features from '../docs/features.md?raw'
import limitations from '../docs/limitations.md?raw'
import security from '../docs/security.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import readme from '../README.md?raw'
import {
  CALL_ID_MAX_LENGTH,
  CALL_INVITE_RATE_CAP,
  CALL_Q_RATE_CAP,
  CALL_SCREEN_MAX_BITRATE,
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
 * tasks followed) and the task-6 docs sweep extended it following the
 * fileTransferDocs discipline. Pinned here:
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
 *  7. the task-4 UI vocabulary pins: the en/es ended-line and timeout
 *     strings the docs name, frozen verbatim in both dictionaries,
 *  8. and (task 6) the docs sweep: the features.md `## Calls` section with
 *     its guarantees and engine-interpolated figures, limitations item 15,
 *     the security.md media note, the README bullet, the QA-320 matrix
 *     rows, the §12.8 implemented status lead and the corrected §12.7
 *     action-count figure.
 *
 * Issue #395 (screen sharing in 1:1 calls) extends the same pins with its
 * own guard below: the features.md screen-share bullet and the ladder
 * policy's ceiling line, the §12.8 tagged-stream extension (the contract,
 * the fold's validation matrix, the "no new §7.1 action row" statement and
 * `CALL_SCREEN_MAX_BITRATE` interpolated from the engine), the security.md
 * screen-share posture, and the QA-395 matrix rows.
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
    // The ring-timeout line §12.8 names, verbatim (issue #344): the honest
    // no-answer copy replaced the older-build framing.
    expect(spec).toContain('task 4 renders the no-answer line, "No answer — the call was not accepted"')
  })

  it('freezes the task-4 UI copy the docs name, verbatim in both dictionaries', () => {
    // The ended line and the timeout hint are the two strings §12.8 names
    // for the UI; both dictionaries carry them (tuteo for es).
    expect(en['call.ended.duration']).toContain('Call ended')
    expect(en['call.reason.timeout']).toBe('No answer — the call was not accepted')
    expect(es['call.ended.duration']).toBe('Llamada terminada · {duration}')
    expect(es['call.reason.timeout']).toBe('Sin respuesta — la llamada no fue aceptada')
    expect(es['call.quality.weakConnection']).toContain('solo audio')
  })
})

describe('call documentation (issue #320, task 6 docs sweep)', () => {
  it('adds the features.md Calls section with the consent-first premise and the surface', () => {
    expect(features).toContain('## Calls (issue #320)')
    expect(features).toContain('**Consent-first 1:1 calls over the connections chat already holds**')
    expect(features).toContain('no new server, no new dependency')
    expect(features).toContain('manual-invite DMs (issue #97) have no call surface at all')
    expect(features).toContain('Exactly one live call locally across BOTH swarms')
    expect(features).toContain('**The call surface**')
    expect(features).toContain('"Call ended · duration"')
    expect(features).toContain('"No answer — the call was not accepted"')
    expect(features).toContain('**Measured honesty**')
    expect(features).toContain('shape + text, never color alone')
  })

  it('pins the features.md ladder figures to the engine constants', () => {
    expect(features).toContain('**The adaptive quality ladder — fluency over fidelity**')
    expect(features).toContain(
      `\`low\` (≤ ${CALL_TIERS.low.maxHeight} px @ ${CALL_TIERS.low.maxFps} fps, ≤ ${
        CALL_TIERS.low.maxVideoBitrate! / 1000
      } kbps video)`,
    )
    expect(features).toContain(
      `\`medium\` (≤ ${CALL_TIERS.medium.maxHeight} px @ ${CALL_TIERS.medium.maxFps} fps, ≤ ${
        CALL_TIERS.medium.maxVideoBitrate! / 1000
      } kbps video)`,
    )
    expect(features).toContain(
      `\`high\` (≤ ${CALL_TIERS.high.maxHeight} px @ ${CALL_TIERS.high.maxFps} fps, ≤ ${
        CALL_TIERS.high.maxVideoBitrate! / 1_000_000
      } Mbps video)`,
    )
    // The shipped start tier: medium for an 'av' grant, audio-only for audio.
    expect(features).toContain('A video call opens at `medium`')
    expect(features).toContain(`\`CALL_STATS_INTERVAL_MS\` = ${CALL_STATS_INTERVAL_MS}`)
    expect(features).toContain('**Audio never drops mid-call**')
    expect(features).toContain("`degradationPreference: 'maintain-framerate'`")
    expect(features).toContain('Settings → Network: Auto / Audio-only / Low / Medium / High')
  })

  it('pins the caps, gates and memory-only premise in features.md to the engine constants', () => {
    expect(features).toContain(`the callId is 1..${CALL_ID_MAX_LENGTH} raw characters`)
    expect(features).toContain(`${CALL_INVITE_RATE_CAP} \`call-invite\` per peer per rolling minute`)
    expect(features).toContain(`${CALL_Q_RATE_CAP} \`call-q\` per peer per minute`)
    expect(features).toContain(`A ring lives ${RING_TIMEOUT_MS / 1000} s (\`RING_TIMEOUT_MS\`)`)
    expect(
      features,
    ).toContain(`a ${DECLINE_COOLDOWN_MS / 1000} s re-invite cooldown (\`DECLINE_COOLDOWN_MS\`)`)
    expect(features).toContain('no recording, no persistence, no new storage key')
    expect(features).toContain('the quality preference lives INSIDE `gritos:settings`')
    expect(features).toContain('no media negotiation starts before a `call-accept`')
  })

  it('adds limitations item 15 with the headline call trade-offs', () => {
    expect(limitations).toContain('15. **Call trade-offs (issue #320):**')
    expect(limitations).toContain('no TURN is provided (BYO ICE as everywhere')
    expect(limitations).toContain('being in a call is NOT hidden')
    expect(limitations).toContain('Media confidentiality is DTLS-SRTP browser-to-browser')
    expect(limitations).toContain('does NOT wrap media')
    expect(limitations).toContain('The tab must stay open')
    expect(limitations).toContain('Manual-invite DMs and group calls are deliberate non-goals')
    expect(limitations).toContain('recording is incompatible with the ephemeral premise')
  })

  it('states the media confidentiality class in security.md, never implied', () => {
    expect(security).toContain('Peer voice & video calls (issue #320) state their own class')
    expect(security).toContain('flows DTLS-SRTP browser-to-browser between the two call peers')
    expect(security).toContain('does **not** wrap media')
    expect(security).toContain('stated here rather than implied')
    expect(security).toContain('no post-quantum media claim beyond the accepted §9.6-class posture')
    expect(security).toContain('Recording is incompatible with the ephemeral premise')
  })

  it('adds the README features bullet', () => {
    expect(readme).toContain('**Voice & video calls**')
    expect(readme).toContain('consent-first 1:1 calls over the existing peer connections')
    expect(readme).toContain('adaptive quality ladder')
  })

  it('adds the calls QA matrix with all sixteen rows, honesty rows verbatim', () => {
    expect(qaChecklist).toContain('## Calls (issue #320)')
    for (let i = 1; i <= 16; i++) {
      expect(qaChecklist).toContain(`| QA-320-${i} |`)
    }
    // The honesty-critical rows the task names, verbatim: ICE-blocked,
    // old-build, panic wipe — plus the ladder walk and the cap row.
    expect(qaChecklist).toContain(
      'The call fails explicitly ("Call failed") naming the honest cause — no TURN is configured',
    )
    expect(qaChecklist).toContain('the caller\'s ring times out at 30 s with the no-answer hint')
    expect(qaChecklist).toContain('the honest hint "No answer — the call was not accepted"')
    expect(qaChecklist).toContain('Every track stops immediately (camera indicator off)')
    expect(qaChecklist).toContain('medium → low → audio-only')
    expect(qaChecklist).toContain(
      `the 5th invite within the minute is dropped by the ${CALL_INVITE_RATE_CAP}/min/peer cap`,
    )
  })

  it('marks §12.8 implemented and fixes the stale §12.7 action-count figure', () => {
    expect(spec).toContain('**Status: implemented (issue #320, tasks 1-5).**')
    expect(spec).toContain('the registration list is pinned by `tests/roomManager.test.ts` (28 actions)')
    expect(spec).not.toContain('(22 actions)')
    // The shipped start tier replaced the pre-implementation guess.
    expect(spec).toContain("The ladder opens at the granted media's tier (`medium` for `'av'`")
  })
})

describe('call documentation (issue #333, task 2 guard)', () => {
  it('documents BOTH expand paths in features.md: the auto-expand and the visible control', () => {
    // The call-surface bullet names the issue-#333 behaviors: a granted-video
    // call expands itself when media goes live (once per call, collapse
    // respected) and the bar's expand control is a visible labeled button.
    expect(features).toContain('expands on its own the moment the media goes live')
    expect(features).toContain('exactly once per call — a mid-call collapse stays respected')
    expect(features).toContain('visible labeled button reading "Show video"')
    expect(features).toContain('("Expand call" on audio-only and not-yet-granted rows)')
    // The quoted label is frozen in BOTH dictionaries (the docs name it).
    expect(en['call.expandVideo']).toBe('Show video')
    expect(es['call.expandVideo']).toBe('Ver video')
  })
})

describe('call documentation (issue #395, task 5 docs guard)', () => {
  it('documents the screen share in features.md: control, chooser and the second tagged stream', () => {
    expect(features).toContain("**Screen sharing — the call's second stream (issue #395)**")
    expect(features).toContain('"Share screen" control joins the call controls on BOTH surfaces')
    expect(features).toContain("the browser's own source chooser runs at it")
    expect(features).toContain("`{ callId, kind: 'screen' }` metadata on the existing stream channel")
    expect(features).toContain('no new wire action, no protocol-version change')
    expect(features).toContain('a stream tagged without a `kind` keeps the legacy camera path byte-for-byte')
    expect(features).toContain('One share per call per side')
    expect(features).toContain('Both peers can share independently')
    // The honest live copy, quoted in the docs (and frozen in both
    // dictionaries below — the task-4 mold).
    expect(features).toContain('You are sharing your screen — visible live to your peer; nothing is recorded.')
    expect(features).toContain(`the app's Stop control or the browser's own "Stop sharing"`)
    expect(features).toContain('every call teardown ends it too')
    expect(features).toContain('the control resolves false and returns to rest')
    expect(en['call.screenShare.live']).toBe(
      'You are sharing your screen — visible live to your peer; nothing is recorded.',
    )
    expect(es['call.screenShare.live']).toBe(
      'Estás compartiendo tu pantalla — tu par la ve en vivo; no se graba nada.',
    )
    expect(en['call.screenShare.start']).toBe('Share screen')
    expect(es['call.screenShare.start']).toBe('Compartir pantalla')
    expect(en['call.screenShare.stop']).toBe('Stop sharing')
    expect(es['call.screenShare.stop']).toBe('Dejar de compartir')
    expect(en['call.screenShare.peerLive']).toBe('{nick} is sharing their screen')
  })

  it('extends the features.md ladder bullet with the ceiling policy, interpolated from the engine', () => {
    expect(features).toContain(`\`CALL_SCREEN_MAX_BITRATE\` = ${CALL_SCREEN_MAX_BITRATE / 1_000_000} Mbps`)
    expect(CALL_SCREEN_MAX_BITRATE).toBe(1_500_000)
    expect(features).toContain("applied ONCE at the share's attach and never re-touched")
    expect(features).toContain("the camera stays the ladder's first drop")
    expect(features).toContain('it never blanks the thing being looked at')
  })

  it('adds the §12.8 screen-share extension: the tagged-stream contract and the fold matrix', () => {
    expect(spec).toContain('**The screen share (issue #395).**')
    expect(spec).toContain("`{ callId, kind: 'screen' }`")
    expect(spec).toContain('NO new §7.1 action row')
    expect(spec).toContain('no new action name and no protocol-version change')
    expect(spec).toContain('every pre-#395 build\'s camera leg — keeps the legacy path byte-for-byte')
    expect(spec).toContain('ONE share per call per side')
    expect(spec).toContain('a stream whose callId matches no live session is ignored, never rendered')
    expect(spec).toContain('accepted in BOTH media phases')
    expect(spec).toContain('NEVER during the ringing phases')
    expect(spec).toContain('a screen stream alone never flips the phase')
    expect(spec).toContain('any OTHER kind is ignored silently')
    expect(spec).toContain('the post-await race')
    expect(spec).toContain("the captured track's `ended` event folds into the same stop")
    expect(spec).toContain('zero live tracks left, the remote screen ref included')
  })

  it('pins the §12.8 screen ceiling to the engine constant, interpolated like CALL_TIERS', () => {
    expect(spec).toContain(`\`CALL_SCREEN_MAX_BITRATE\` = ${CALL_SCREEN_MAX_BITRATE} bps`)
    expect(spec).toContain('applied ONCE at the attach (right after it succeeds) and never re-touched')
    expect(spec).toContain('deliberately outside `CALL_TIERS`')
    expect(spec).toContain("The camera stays the ladder's first drop")
  })

  it('extends the security.md media note with the screen-share posture', () => {
    expect(security).toContain('Screen sharing (issue #395) stays inside the same class')
    expect(security).toContain('LOCAL display capture handed to the SAME peer connection')
    expect(security).toContain("the screen content's confidentiality class is exactly the call's")
    expect(security).toContain('encrypted browser-to-browser on the wire, never persisted, never recorded')
    expect(security).toContain(`a share starts ONLY from the sharer's explicit "Share screen" control`)
    expect(security).toContain('nothing about a share — its existence, its content, its timing — is stored anywhere')
  })

  it('adds the screen-share QA matrix with all eight rows', () => {
    expect(qaChecklist).toContain('## Screen sharing (issue #395)')
    for (let i = 1; i <= 8; i++) {
      expect(qaChecklist).toContain(`| QA-395-${i} |`)
    }
    // The honesty-critical rows the task names, verbatim fragments.
    expect(qaChecklist).toContain("The browser's source chooser opens AT the tap")
    expect(qaChecklist).toContain('Both origins converge on the same stop')
    expect(qaChecklist).toContain('zero live tracks left')
    expect(qaChecklist).toContain('the ladder never blanks the share')
    expect(qaChecklist).toContain('Still exactly the five `gritos:*` keys')
  })
})
