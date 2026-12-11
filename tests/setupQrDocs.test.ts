import { describe, expect, it } from 'vitest'
import readme from '../README.md?raw'
import features from '../docs/features.md?raw'
import spec from '../docs/spec.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import {
  SETUP_HASH_PARAM,
  SETUP_LINK_DENSE_WARN_CHARS,
  SETUP_PARAM_MAX_CHARS,
  SETUP_PAYLOAD_VERSION,
} from '../src/lib/setupLinks'
import { en } from '../src/i18n/en'

/**
 * Release guard for issue #279 (Setup QR) — the docs phase (task 4),
 * following the qrDocs/boardDocs pattern: the §10.8 subsection is the
 * BINDING CONTRACT for the shipped generator and consumer paths, so the
 * documentation is pinned to the shipped constants and UI strings. Pins:
 *
 *  1. the §10.8 subsection heading and the link grammar — `#room=` and
 *     `setup=` independent, the config-only / room-only / combined / sealed
 *     variants all routing,
 *  2. the `v: 1` payload schema and the size discipline, in lockstep with the
 *     shipped constants (the 512-char hard cap enforced BEFORE decode, the
 *     300-char dense warning, the `QrCapacityError` backstop),
 *  3. validation delegation (settings validators re-used, never re-invented;
 *     a hostile `setup` degrades to a plain room link, never a broken join),
 *  4. the two load-bearing disciplines — RF-05 (no passwords, no TURN
 *     credentials, stripped on BOTH paths) and confirm-to-apply (no silent
 *     writes, wholesale replacement disclosed upfront, `clearRoomHash()`, no
 *     sixth `gritos:*` key), and
 *  5. the generator UI (fixed scan surface, char/version counter, PNG
 *     filename, share fallback, the same-deployment disclosure).
 *
 * Since issue #341 the generator mounts from the room QR dialog's
 * "Configure QR" step (no longer Settings → Network); the docs' entry-point
 * wording is pinned verbatim and the stale home phrase pinned absent.
 *
 * The features reference, the README and the manual QA matrix (QA-279-1..8)
 * are pinned alongside, with the load-bearing strings quoted verbatim from
 * `en.ts` so a copy change is a visible test change. All four markdown files
 * are read through vite's `?raw` transform (no `node:fs` — the project
 * deliberately ships no Node types), so the assertions run against the exact
 * bytes on disk.
 */

/** The wire schema example quoted in spec §10.8, built from the shipped constant. */
const WIRE_SCHEMA = `{ "v": ${SETUP_PAYLOAD_VERSION}, "relays": ["wss://…"], "iceServers": [{ "urls": "stun:…" }], "autoJoinLobby": true }`

describe('Setup QR documentation (issue #279)', () => {
  it('documents the preloaded-entry-links subsection inside spec §10.8 with the link grammar', () => {
    // The invite-QR section heading above stays untouched (pinned by qrDocs).
    expect(spec).toContain('### 10.8 Room sharing and QR invite code (issues #41 and #100)')
    expect(spec).toContain('#### Setup QR: preloaded entry links (issue #279)')
    // The grammar: `#room=` and `setup=` fully independent, every variant routing.
    expect(spec).toContain('https://<origin><path>#room=<name>&setup=<base64-json>')
    expect(spec).toContain('fully independent of each other')
    expect(spec).toContain('config-only (`#setup=<base64-json>`)')
    expect(spec).toContain('room-only (`#room=<name>`')
    expect(spec).toContain('sealed (`#room=<name>&s=1&setup=<base64-json>`)')
    // Lockstep with the shipped hash parameter name.
    expect(SETUP_HASH_PARAM).toBe('setup=')
    expect(spec).toContain(`\`${SETUP_HASH_PARAM.replace('=', '')}\``)
    // Issue #341 — the generator's home is the invite popover's in-dialog
    // "Configure QR" step, never Settings → Network (stale phrase pinned
    // absent).
    expect(spec).toContain('opens as an in-dialog step of that popover itself')
    expect(spec).toContain('a secondary "Configure QR" button next to "Download PNG"')
    expect(spec).not.toContain('generator in Settings → Network')
  })

  it('pins the v:1 payload schema and the size caps in lockstep with the shipped constants', () => {
    expect(spec).toContain('**Payload schema (`v: 1`).**')
    expect(spec).toContain(WIRE_SCHEMA)
    expect(spec).toContain('Every field except `v` is optional')
    // UTF-8 JSON → standard base64 through the shared crypto helpers.
    expect(spec).toContain('`bytesToBase64`')
    expect(spec).toContain('`base64ToBytes`')
    // Hard cap enforced BEFORE decode, loud on build.
    expect(spec).toContain(`SETUP_PARAM_MAX_CHARS = ${SETUP_PARAM_MAX_CHARS}`)
    expect(spec).toContain('enforced BEFORE any decode or `JSON.parse`')
    expect(spec).toContain('SetupPayloadTooLargeError')
    // Dense warning past the soft threshold; the encoder backstop behind it.
    expect(spec).toContain(`SETUP_LINK_DENSE_WARN_CHARS = ${SETUP_LINK_DENSE_WARN_CHARS}`)
    expect(spec).toContain('keep printed codes lean')
    expect(spec).toContain('QrCapacityError')
  })

  it('pins validation delegation: the settings validators are re-used, never re-invented', () => {
    expect(spec).toContain('**Validation delegation (no duplicated rules).**')
    expect(spec).toContain('`v !== 1`')
    expect(spec).toContain('silently returns `null`')
    expect(spec).toContain('never affects the `#room=` routing')
    expect(spec).toContain('`parseSetupHash`')
    expect(spec).toContain('`normalizeTrackers`')
    expect(spec).toContain('`MAX_RELAYS = 5`')
    expect(spec).toContain('`normalizeIceServers(raw, false)`')
    expect(spec).toContain('unknown keys never survive')
    expect(spec).toContain('`setupPayloadToSettingsPatch`')
  })

  it('pins the two load-bearing disciplines: RF-05 no-secrets and confirm-to-apply', () => {
    // RF-05: no passwords, no TURN credentials — stripped on BOTH paths.
    expect(spec).toContain('**Never secrets in links (RF-05).**')
    expect(spec).toContain('`stripIceCredentials`')
    expect(spec).toContain('`keepCredentials = false`')
    expect(spec).toContain(en['setupQr.credentialsExcludedNote'])
    expect(spec).toContain(en['setupQr.noPasswordNote'])
    // Confirm-to-apply: no silent writes, wholesale replacement, hash cleared.
    expect(spec).toContain('**Confirm-to-apply (no silent writes).**')
    expect(spec).toContain('`SetupLinkDisclosure`')
    expect(spec).toContain('wholesale replacement upfront')
    expect(spec).toContain('(replaces your current list)')
    expect(spec).toContain('`OnboardingScreen`')
    expect(spec).toContain('`ChatLayout`')
    expect(spec).toContain('`clearRoomHash()`')
    expect(spec).toContain('no sixth `gritos:*` storage key')
    expect(spec).toContain('panic wipe (RF-08)')
    expect(spec).toContain('`gritos:settings`')
  })

  it('pins the generator UI: fixed scan surface, counter, PNG filename, share, scope note', () => {
    expect(spec).toContain('**Generator UI.**')
    expect(spec).toContain('`SetupQrSection`')
    // Issue #341 — the generator mounts from the QR dialog's "Configure QR"
    // step (pinned verbatim); the stale Settings → Network section phrasing
    // is pinned absent.
    expect(spec).toContain('**Generator UI.** The QR dialog\'s "Configure QR" step (`SetupQrSection`)')
    expect(spec).not.toContain('Settings → Network section (`SetupQrSection`)')
    expect(spec).toContain('near-black-on-white')
    expect(spec).toContain('integer, DPR-aware scaling')
    expect(spec).toContain('audit G5')
    expect(spec).toContain(en['setupQr.sizeInfo'])
    expect(spec).toContain('`gritos-setup-<room>.png`')
    expect(spec).toContain('`gritos-setup.png`')
    expect(spec).toContain('`navigator.share`')
    expect(spec).toContain(en['setupQr.sameInstallNote'])
    expect(spec).toContain('printed codes stop working when the deployment moves origin')
  })

  it('documents the feature under the Platform & privacy section of the feature reference', () => {
    expect(features).toContain('**Setup QR (issue #279)**')
    expect(features).toContain('`#setup=<base64-json>`')
    expect(features).toContain('`&s=1`')
    expect(features).toContain('room passwords have no parameter by construction (RF-05)')
    expect(features).toContain('TURN credentials are stripped on both the build and parse paths')
    expect(features).toContain('NEVER changes settings silently')
    expect(features).toContain('wholesale replacement upfront')
    expect(features).toContain('"Not now" leaves every setting untouched')
    expect(features).toContain('five `gritos:*` keys')
    expect(features).toContain(`warns past ${SETUP_LINK_DENSE_WARN_CHARS} characters`)
    expect(features).toContain('keep printed codes lean')
    expect(features).toContain('`gritos-setup-<room>.png`')
    expect(features).toContain('origin-locked')
    expect(features).toContain('stops working if the domain moves')
    // Issue #341 — the generator left Settings: the entry point is the room
    // QR dialog's "Configure QR" step (pinned verbatim on the bullet), and
    // the stale home phrase is pinned ABSENT from that bullet.
    const setupQrBullet = features
      .split('\n')
      .find((line) => line.startsWith('- **Setup QR (issue #279)**'))
    expect(setupQrBullet).toBeDefined()
    expect(setupQrBullet).toContain('launches from the room QR dialog\'s "Configure QR" step')
    expect(setupQrBullet).toContain('titled "Setup QR"')
    expect(setupQrBullet).toContain('"Back to QR"')
    expect(setupQrBullet).not.toContain('Settings → Network generator')
  })

  it('carries the concise feature bullet in the README with the origin-locked caveat', () => {
    expect(readme).toContain('**Setup QR**')
    expect(readme).toContain('`#setup=`')
    expect(readme).toContain('credential-free ICE servers')
    expect(readme).toContain('writes nothing until confirmed')
    expect(readme).toContain('room passwords and TURN credentials never enter a link')
    expect(readme).toContain('PNG download + native share')
    expect(readme).toContain('origin-locked to the deployment')
    expect(readme).toContain('a printed code stops working if the domain moves')
    // Issue #341 — the QR dialog's "Configure QR" button is the entry point
    // (the stale Settings → Network generator phrasing is pinned absent).
    expect(readme).toContain('"Configure QR" button switches the same dialog to a generator')
    expect(readme).not.toContain('Settings → Network generator')
  })

  it('ships the manual Setup QR matrix in docs/qa-checklist.md', () => {
    expect(qaChecklist).toContain('## Setup QR (issue #279)')
    expect(qaChecklist.match(/QA-279-\d+/g) ?? []).toHaveLength(8)
    for (let n = 1; n <= 8; n += 1) {
      expect(qaChecklist).toContain(`QA-279-${n}`)
    }
    // The physical-camera/theme/print row, verbatim platforms and distances.
    for (const needle of [
      'iOS Camera',
      'Android Camera/Google Lens',
      'BOTH light and dark themes',
      '~5 cm',
      '~2 m',
      // Fresh / existing / dismiss / RF-05 / foreign-deployment checks.
      en['setupQr.sameInstallNote'],
      en['setupQr.sizeInfo'],
      '(replaces your current list)',
      'Not now',
      'setup=GARBAGE',
      '&s=1',
      'ZERO `credential` fields',
      '`gritos:settings`',
      'five `gritos:*` keys',
      '"Link copied"',
      // Issue #341 — the matrix reaches the generator through the room QR
      // dialog's "Configure QR" button instead of Settings → Network.
      '"Configure QR"',
    ]) {
      expect(qaChecklist).toContain(needle)
    }
  })
})
