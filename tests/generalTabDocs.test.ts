import { describe, expect, it } from 'vitest'
import spec from '../docs/spec.md?raw'
import features from '../docs/features.md?raw'
import limitations from '../docs/limitations.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'

/**
 * Release guard for issue #342 (task 5 — the docs/QA sweep), following the
 * callDocs/fileTransferDocs discipline: the markdown is read through vite's
 * `?raw` transform (no `node:fs`), so the assertions run against the exact
 * bytes on disk. Pinned here:
 *
 *  1. the five-tab settings inventory (task 1): features.md's About bullet
 *     and spec §10.1's Settings-modal bullet + the RF-07 requirements block
 *     (General first, the auto-join + Statistics toggles' new home, Network
 *     purely network, the banner deep link intact) — with the stale
 *     three/four-tab phrasings pinned ABSENT,
 *  2. the renamed toggle label (task 2) where the docs quote it verbatim
 *     ("Statistics"/«Estadísticas» — the dictionaries hold the only other
 *     copies; `settings.tabGeneral` pinned in BOTH locales, since the docs
 *     name the tab),
 *  3. the call-stats extension (tasks 3–4): the features.md stats-HUD
 *     section's call counters + live-call rows, spec §10.3's rendered-rows
 *     paragraph (quoting the `stats.call*` strings, composed from the en
 *     dictionary so a copy drift breaks the pin) and the §12.9 design-note
 *     paragraph (engine folds + honesty rules),
 *  4. the limitations wire-bytes honesty note (the call rides the same ICE
 *     pair; no per-media split in v1),
 *  5. and the QA-342 manual matrix rows.
 */

describe('general tab documentation (issue #342, task 5 guard)', () => {
  it('updates the features.md settings inventory to five tabs, General first', () => {
    expect(features).toContain('The fifth settings tab')
    expect(features).toContain(
      'Settings carries five tabs, General / Network / Privacy / Appearance / About',
    )
    expect(features).toContain('with **General first**')
    expect(features).toContain(
      'the auto-join `#lobby` switch (RF-02) and the "Statistics" HUD toggle',
    )
    expect(features).toContain('both moved out of Network, which stays purely network')
    expect(features).toContain(
      "the network-error banner's shortcut still deep-links straight to Network",
    )
    expect(features).toContain(
      'the tab strip scrolls horizontally (`overflow-x-auto`, non-shrinking tabs)',
    )
    // The stale inventory phrasings stay gone.
    expect(features).not.toContain('The fourth settings tab')
    expect(features).not.toContain('Settings carries four tabs')
  })

  it('updates the spec §10.1 Settings-modal bullet and the RF-07 requirements block', () => {
    expect(spec).toContain(
      '- **Settings modal** with the General / Network / Privacy / Appearance / About tabs (RF-07',
    )
    expect(spec).toContain('A modal with five tabs since issue #342')
    // The General requirements block precedes Network and holds BOTH toggles.
    expect(spec).toContain(
      '**General** (issue #342 — the first tab; it hosts the two session-wide toggles that are not network configuration',
    )
    expect(spec.indexOf('**General** (issue #342')).toBeLessThan(
      spec.indexOf('**Network**\n\n- Custom relays'),
    )
    expect(spec).toContain('- Auto-join `#lobby` on start (on/off, default on).')
    expect(spec).toContain(
      "- Statistics (on/off, default off): the floating stats HUD's opt-in toggle (12.9)",
    )
    // The stale inventory phrasings stay gone.
    expect(spec).not.toContain('A modal with three tabs')
    expect(spec).not.toContain('with the Network / Privacy / Appearance tabs')
  })

  it('freezes the renamed label and the General tab label, verbatim in both dictionaries', () => {
    // Task 2 renamed the toggle; RF-07 quotes both locales' labels verbatim.
    expect(spec).toContain('labeled "Statistics"/«Estadísticas» since issue #342 task 2')
    expect(en['settings.statsHudLabel']).toBe('Statistics')
    expect(es['settings.statsHudLabel']).toBe('Estadísticas')
    // The tab's own label (task 1) is 'General' in both locales.
    expect(en['settings.tabGeneral']).toBe('General')
    expect(es['settings.tabGeneral']).toBe('General')
  })
})

describe('call-stats documentation (issue #342, tasks 3–4 guard)', () => {
  it('extends the features.md stats-HUD section with the call counters and the live-call rows', () => {
    expect(features).toContain(
      'the call counters (issue #342) "Calls placed"/"Calls answered"/"Calls declined"/"Calls missed"/"Calls failed"',
    )
    expect(features).toContain(
      'five counters rendered at zero too, because a session that placed no calls measured zero',
    )
    expect(features).toContain(
      'with "Total talk time", the engine\'s measured sum over ACTIVE calls',
    )
    expect(features).toContain(
      'the live-call section "Live call", rendered only while a call is live',
    )
    expect(features).toContain('Direction ("Outgoing"/"Incoming")')
    expect(features).toContain(
      'the media actually GRANTED at accept, reusing the call bar\'s "Voice call"/"Video call" labels verbatim',
    )
    expect(features).toContain("never the invite's ask")
    expect(features).toContain("counted from the engine's `activeAt`")
    expect(features).toContain(
      'an unknown verdict renders the tier alone and fabricates no verdict line',
    )
    // The counting-discipline bullet carries the call honesty rules.
    expect(features).toContain(
      "The call counters (issue #342) fold the call engine's existing transitions",
    )
    expect(features).toContain(
      "the talk-time row is the engine's measured active-call sum — never a wall-clock estimate",
    )
    // Memory-only, dying with the session.
    expect(features).toContain(
      'the issue-#342 call counters and talk time among them, dying with the session they measured',
    )
  })

  it("adds the call rows to spec §10.3's rendered-rows paragraph, quoting the i18n strings", () => {
    // The counter row: the five en labels slash-joined, then the keys —
    // composed from the dictionary so a copy drift breaks the pin.
    expect(spec).toContain(
      `"${en['stats.callPlacedLabel']}"/"${en['stats.callAnsweredLabel']}"/"${en['stats.callDeclinedLabel']}"/"${en['stats.callMissedLabel']}"/"${en['stats.callFailedLabel']}" ` +
        '(`stats.callPlacedLabel`/`stats.callAnsweredLabel`/`stats.callDeclinedLabel`/`stats.callMissedLabel`/`stats.callFailedLabel`)',
    )
    expect(spec).toContain(
      `"${en['stats.callTalkLabel']}" (\`stats.callTalkLabel\`, the engine's measured sum over ACTIVE calls in the uptime's literal \`d/h/m/s\` format)`,
    )
    expect(spec).toContain('issue #342 renders these five counters at zero TOO')
    expect(spec).toContain(
      `the live-call section "${en['stats.callLiveHeading']}" (\`stats.callLiveHeading\`)`,
    )
    expect(spec).toContain(
      `Direction ("${en['stats.callDirectionLabel']}" — \`stats.callDirectionLabel\` — with "${en['stats.callDirectionOut']}"/"${en['stats.callDirectionIn']}" (\`stats.callDirectionOut\`/\`stats.callDirectionIn\`))`,
    )
    expect(spec).toContain(`Media (\`stats.callMediaLabel\`) from the GRANTED media alone`)
    expect(spec).toContain(
      "the running Duration (`stats.callDurationLabel`) counted from the engine's `activeAt` at the bridge's read instant",
    )
    expect(spec).toContain(
      "Quality (`stats.callQualityLabel`) rendering the APPLIED tier's CallBar label alone (`call.quality.*` reused verbatim — an 'unknown' verdict fabricates no verdict line)",
    )
  })

  it('adds the §12.9 design-note paragraph: engine folds, honesty rules, one seam', () => {
    expect(spec).toContain(
      '**Issue #342 folds the call engine into the same read-out (tasks 3–4; the §12.8 engine, one seam).**',
    )
    expect(spec).toContain(
      '`call-placed`, `call-answered`, `call-declined`, `call-missed`, `call-failed` and `call-ended {talkMs}`',
    )
    expect(spec).toContain(
      "emitted at the call engine's EXISTING transitions (no second fold site)",
    )
    expect(spec).toContain(
      "`callsTalkMs` accumulates the engine's measured active-call time in the SAME unit as `uptimeMs`",
    )
    expect(spec).toContain('no wire addition, no probe, no storage key')
    expect(spec).toContain('the HUD-off gate stays untouched (R4: zero counters when off)')
    expect(spec).toContain(
      'The rows read `getCallSnapshot`/`onCallChange` — the §12.8 plain-data seam, no media surface',
    )
    expect(spec).toContain(
      'the SAME `useStatsHud` bridge and its ≤ 1 Hz throttle (R6, no second cadence)',
    )
  })

  it('adds the limitations wire-bytes honesty note: one ICE pair, no per-media split in v1', () => {
    expect(limitations).toContain(
      'the panel\'s "Bytes out"/"Bytes in" rows include the call\'s own media bytes (issue #342)',
    )
    expect(limitations).toContain('the call rides the SAME ICE candidate pair as the chat traffic')
    expect(limitations).toContain('there is no per-media split in v1')
    expect(limitations).toContain('not a byte split')
  })

  it('adds the QA-342 manual matrix with all six rows and the honesty needles verbatim', () => {
    expect(qaChecklist).toContain('## Settings General tab and call stats (issue #342)')
    for (let i = 1; i <= 6; i++) {
      expect(qaChecklist).toContain(`| QA-342-${i} |`)
    }
    expect(qaChecklist).toContain(
      "The banner's shortcut still opens Network directly, never General.",
    )
    expect(qaChecklist).toContain('the strip scrolls horizontally (`overflow-x-auto`)')
    expect(qaChecklist).toContain(
      'never the old "Floating stats HUD"/«Panel flotante de estadísticas»',
    )
    expect(qaChecklist).toContain(
      'every counter renders its zero before its first event — zeros are facts.',
    )
    expect(qaChecklist).toContain("never the invite's ask on an audio-granted video invite")
    expect(qaChecklist).toContain(
      'session memory only, nothing persisted (still exactly the five `gritos:*` keys)',
    )
  })
})
