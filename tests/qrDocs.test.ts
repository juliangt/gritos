import { describe, expect, it } from 'vitest'
import features from '../docs/features.md?raw'
import security from '../docs/security.md?raw'
import spec from '../docs/spec.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import packageJsonRaw from '../package.json?raw'
import {
  QR_BUTTON_LABEL,
  QR_DOWNLOAD_BUTTON,
  QR_SCAN_NOTE,
} from '../src/components/settings/messages'

/**
 * Release guard for issue #100 (QR invite codes) — the docs phase of the
 * issue. Pins the documentation to the shipped behavior:
 *
 *  1. the features reference bullet documents the QR under the share story:
 *     scan-to-join, the same password-free deep link the share button copies,
 *     the PNG download and the same-deployment caveat,
 *  2. the security reference's supply-chain paragraph names the new dependency with its
 *     exact installed pin (`qrcode-generator@<pin>`, MIT, zero transitive
 *     deps) — a Dependabot bump fails here until the docs follow,
 *  3. spec §10.8 documents the share affordance and the QR popover next to
 *     it: same link, never the password (RF-05), the fixed black-on-white
 *     scan surface, the PNG export and the same-install disclosure, and
 *  4. the manual QA matrix ships in `docs/qa-checklist.md` (QA-100-1..7).
 *
 * The docs are also kept in lockstep with the shipped UI strings: the spec
 * quotes the exact popover wording from `settings/messages.ts` (the single
 * source the component and the tests render from). All three files are read
 * through vite's `?raw` transform (no `node:fs` — the project deliberately
 * ships no Node types), so the assertions run against the exact bytes on
 * disk.
 */

describe('QR invite codes documentation (issue #100)', () => {
  it('documents the QR under a features-reference bullet with the scan-to-join story', () => {
    expect(features).toContain('**QR invite codes (issue #100)**')
    expect(features).toContain('stock camera')
    // Same link as the share button — and therefore never the password.
    expect(features).toContain('exactly the link the share button copies')
    expect(features).toContain('never the password')
    expect(features).toContain('still prompts for it (RF-05)')
  })

  it('documents the PNG download and the same-deployment caveat in the features bullet', () => {
    expect(features).toContain(QR_DOWNLOAD_BUTTON)
    expect(features).toContain('fixed near-black-on-white')
    expect(features).toContain('same deployment')
    expect(features).toContain('`VITE_TRYSTERO_APP_ID`')
    // Audit G5 — the docs quote the plain scan note the room popover now
    // renders (the contact QR keeps the original `qr.sameInstallNote`).
    expect(features).toContain(`"${QR_SCAN_NOTE}"`)
    expect(features).toContain('Scan to join #<room>')
    expect(features).toContain('integer, DPR-aware scaling')
  })

  it('documents the "Configure QR" in-dialog step in the features bullet (issue #341)', () => {
    // The dialog's action row: a secondary button next to the PNG download
    // that switches the SAME dialog to the setup-link generator as a step.
    expect(features).toContain('secondary "Configure QR" button next to "Download PNG"')
    expect(features).toContain('switches the same dialog to the setup-link generator as an in-dialog step')
    expect(features).toContain('titled "Setup QR"')
    expect(features).toContain('"Back to QR"')
  })

  it('names the new dependency with its exact installed pin in the supply-chain paragraph', () => {
    const packageJson = JSON.parse(packageJsonRaw) as {
      dependencies?: Record<string, string>
    }
    const pin = packageJson.dependencies?.['qrcode-generator']
    expect(pin).toMatch(/^\d+\.\d+\.\d+$/)
    // Lockstep with the qr.test.ts supply-chain guard: bumping the pin
    // without re-reading the docs fails here.
    expect(security).toContain(`qrcode-generator@${pin}`)
    expect(security).toContain('MIT')
    expect(security).toContain('zero transitive dependencies')
  })

  it('documents the share flow and the QR affordance in spec §10.8', () => {
    expect(spec).toContain('### 10.8 Room sharing and QR invite code (issues #41 and #100)')
    // The QR encodes exactly the share link, never anything else.
    expect(spec).toContain('exactly that same link')
    expect(spec).toContain('only the name, never the password')
    expect(spec).toContain('(RF-05)')
  })

  it('documents the QR dialog as the Setup QR entry point in spec §10.8 (issue #341)', () => {
    // The generator opens as an in-dialog step of the invite popover itself,
    // reached through the action row's secondary "Configure QR" button.
    expect(spec).toContain('opens as an in-dialog step of that popover itself')
    expect(spec).toContain('a secondary "Configure QR" button next to "Download PNG"')
    expect(spec).toContain('"Back to QR"')
  })

  it('pins the fixed scan surface, the PNG export and the plain scan note in the spec', () => {
    expect(spec).toContain('near-black modules on white')
    expect(spec).toContain('scannability trumps the theme')
    expect(spec).toContain(`"${QR_DOWNLOAD_BUTTON}"`)
    expect(spec).toContain('gritos-room-<name>.png')
    // Audit G5 — the spec quotes the plain scan note and pins the title /
    // close / integer DPR-aware sizing decisions.
    expect(spec).toContain(`"${QR_SCAN_NOTE}"`)
    expect(spec).toContain('Scan to join #<room>')
    expect(spec).toContain('integer, DPR-aware scaling')
    expect(spec).toContain('`VITE_TRYSTERO_APP_ID`')
  })

  it('keeps the spec §10.1 header inventory pointing at the new section', () => {
    expect(spec).toContain('share and QR invite (section 10.8)')
  })

  it('ships the manual QR matrix in docs/qa-checklist.md', () => {
    expect(qaChecklist).toContain('## Issue #100 — QR invite codes')
    expect(qaChecklist.match(/QA-100-\d+/g) ?? []).toHaveLength(7)
    for (let n = 1; n <= 7; n += 1) {
      expect(qaChecklist).toContain(`QA-100-${n}`)
    }
  })

  it('covers the matrix behaviors the issue pins: cameras, password rooms, PNG, themes, subpath', () => {
    for (const needle of [
      'iOS Camera',
      'Android Camera/Google Lens',
      'no password anywhere in the QR',
      '"Download PNG"',
      'BOTH themes',
      '32 chars of [a-z0-9_-]',
      'subpath',
      QR_BUTTON_LABEL,
    ]) {
      expect(qaChecklist).toContain(needle)
    }
  })
})
