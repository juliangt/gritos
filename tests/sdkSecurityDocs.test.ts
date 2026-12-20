import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import sdkSecurity from '../docs/sdk-security.md?raw'
import zeroTrace from '../docs/zero-trace.md?raw'
import { BRIDGE_FRAME_MAX_CHARS, BRIDGE_PROTOCOL } from '../src/sdkBridge/protocol'
import { MAX_PLAINTEXT_LENGTH } from '../src/lib/p2p/protocol'
import { normalizeBridgeOrigins } from '../src/sdkBridge/origins'

/**
 * Drift guard for issue #440 (docs/sdk-security.md, the embedder-facing
 * security guide). The guide's value is PRECISION — CSP directives, SRI
 * provenance, the iframe bridge contract and the honest threat-model
 * disclosures — so this suite pins the written claims from both ends:
 *
 *  1. the claims that mirror RUNTIME constants are asserted against the
 *     actual constants (protocol tag, frame/text caps, the wildcard throw),
 *  2. the claims that cite IMPLEMENTATION facts are asserted against the
 *     cited file's bytes (the Shadow-DOM `<style>` injection behind the
 *     honest `style-src 'unsafe-inline'` requirement),
 *  3. every test file the guide cites as an enforcing test must EXIST on
 *     disk — a renamed suite breaks the guide until the doc is updated,
 *  4. the honest-disclosure sections exist with their named items (WebRTC
 *     IP, Tor caveat, relay metadata, the mode table, COPPA/GDPR framing,
 *     the zero-backend vs zero-knowledge vocabulary),
 *  5. the demo pages carry the same protocol tag as the module (no demo
 *     drift), and the zero-trace note's cross-link to this guide holds.
 */

const REPO_ROOT = new URL('..', import.meta.url).pathname

/** A cited repo path (doc reference → file on disk). */
function repoFile(relative: string): string {
  return readFileSync(REPO_ROOT + relative, 'utf8')
}

describe('sdk-security.md: CSP claims (§3)', () => {
  it('documents the exact minimum directives — connect-src wss, script-src, style-src honesty', () => {
    expect(sdkSecurity).toContain('`connect-src`')
    expect(sdkSecurity).toContain('`wss://relay.example.org`')
    expect(sdkSecurity).toContain('`script-src`')
    expect(sdkSecurity).toContain("style-src` | `'unsafe-inline'`")
    expect(sdkSecurity).toContain('no `unsafe-eval` and no inline script')
    // The style requirement is justified by the code fact it rests on —
    // and that fact is re-verified here against the cited file.
    expect(sdkSecurity).toContain('injects its stylesheet as a `<style>` element inside the Shadow Root')
    expect(repoFile('src/widget/index.ts')).toContain("document.createElement('style')")
    expect(repoFile('src/widget/index.ts')).toContain('style.textContent = WIDGET_CSS')
  })

  it('states that WebRTC is not CSP-governed, and that relays pin connect-src', () => {
    expect(sdkSecurity).toContain('**WebRTC is not governed by CSP.**')
    expect(sdkSecurity).toContain('STUN/TURN')
    expect(sdkSecurity).toContain('pin the relay list AND the CSP together')
    // The widget can never be pointed at non-wss signaling (the gate the
    // doc's CSP advice relies on).
    expect(sdkSecurity).toContain('`validateRelayEntry`')
  })
})

describe('sdk-security.md: SRI claims (§4)', () => {
  it('documents integrity + crossorigin + version pinning, citing the real manifest', () => {
    expect(sdkSecurity).toContain('integrity="sha384-')
    expect(sdkSecurity).toContain('crossorigin="anonymous"')
    expect(sdkSecurity).toContain('`packages/widget/dist/widget.sri`')
    expect(sdkSecurity).toContain('**Pin the version in the URL.**')
    // The manifest's producers are real files.
    expect(existsSync(REPO_ROOT + 'packages/widget/vite.config.ts')).toBe(true)
    expect(repoFile('packages/widget/vite.config.ts')).toContain('gritosSriManifest')
    expect(repoFile('scripts/check-sdk-bundles.mjs')).toContain('sha384-')
  })
})

describe('sdk-security.md: iframe bridge claims (§2) match the module', () => {
  it('carries the actual protocol tag, not a stale copy', () => {
    expect(sdkSecurity).toContain(BRIDGE_PROTOCOL)
    expect(BRIDGE_PROTOCOL).toBe('gritos/iframe-bridge/v1')
  })

  it('documents the wildcard-impossible allow-list — and the code still throws on "*"', () => {
    expect(sdkSecurity).toContain('the wildcard `"*"` and any non-origin junk **throw at construction**')
    expect(() => normalizeBridgeOrigins(['*'])).toThrow(/wildcard/)
  })

  it('documents the exact caps — and the constants still match', () => {
    expect(sdkSecurity).toContain('`MAX_PLAINTEXT_LENGTH` (4000 chars)')
    expect(MAX_PLAINTEXT_LENGTH).toBe(4000)
    expect(sdkSecurity).toContain('16 384 chars')
    expect(BRIDGE_FRAME_MAX_CHARS).toBe(16_384)
    expect(sdkSecurity).toContain('`event.source` IS this iframe\'s `contentWindow`')
    expect(sdkSecurity).toContain('**throw** rather than post to `"*"`')
  })

  it('documents the sandbox tokens and their reasons (no allow-same-origin)', () => {
    expect(sdkSecurity).toContain('sandbox="allow-scripts allow-forms allow-popups"')
    expect(sdkSecurity).toContain('Do **not** grant `allow-same-origin`')
    expect(sdkSecurity).toContain('`allow-forms` (the private/sealed passphrase gate is a `<form>`')
    expect(sdkSecurity).toContain('`frame-ancestors https://your-host.example`')
  })

  it('names the bridge modules and both demo pages, which exist on disk', () => {
    for (const module of ['origins.ts', 'protocol.ts', 'host.ts', 'iframe.ts']) {
      expect(sdkSecurity).toContain(`src/sdkBridge/${module}`)
      expect(existsSync(REPO_ROOT + 'src/sdkBridge/' + module)).toBe(true)
    }
    expect(sdkSecurity).toContain('`examples/iframe-bridge.html`')
    expect(sdkSecurity).toContain('`examples/iframe-chat.html`')
    // The demos speak the same protocol as the module (no demo drift).
    expect(repoFile('examples/iframe-bridge.html')).toContain(BRIDGE_PROTOCOL)
    expect(repoFile('examples/iframe-chat.html')).toContain(BRIDGE_PROTOCOL)
  })
})

describe('sdk-security.md: honest disclosures (§5–§10)', () => {
  it('pins the safe-rendering audit rows (§5)', () => {
    expect(sdkSecurity).toContain('impossible by construction')
    expect(sdkSecurity).toContain('absolute `http:`/`https:` only')
    expect(sdkSecurity).toContain('`sanitizeRemoteNick`')
    expect(sdkSecurity).toContain('`room_name_invalid`')
  })

  it('discloses the WebRTC IP exposure without softening it (§6)', () => {
    expect(sdkSecurity).toContain('**your IP address is visible to every peer in the room**')
    expect(sdkSecurity).toContain('CSP cannot help here')
  })

  it('carries the Tor Browser caveat honestly (§6)', () => {
    expect(sdkSecurity).toContain('**Tor Browser caveat, stated honestly.**')
    expect(sdkSecurity).toContain('test YOUR exact target configuration')
    expect(sdkSecurity).toContain('attributed to the exit node\'s IP')
    // The superseded overclaim must not come back.
    expect(sdkSecurity).not.toContain('fully anonymous over Tor')
    expect(sdkSecurity).not.toContain('no IP exposure')
  })

  it('lists the relay-observed metadata and the never-plaintext fact (§7)', () => {
    expect(sdkSecurity).toContain('**SDP signaling:**')
    expect(sdkSecurity).toContain('**Never message content.**')
    expect(sdkSecurity).toContain('Messages ride the WebRTC data channels, not the relay')
    expect(sdkSecurity).toContain('cannot test password guesses against the topic')
  })

  it('ships the public/private/sealed comparison table (§8) with enforcing tests', () => {
    expect(sdkSecurity).toContain('| `public` |')
    expect(sdkSecurity).toContain('| `private` (password) |')
    expect(sdkSecurity).toContain('| `sealed` (passphrase) |')
    expect(sdkSecurity).toContain('AES-256-GCM under the PBKDF2-derived room key')
    expect(sdkSecurity).toContain('Plain SHA-256 of the name')
    expect(sdkSecurity).toContain('public-by-link')
    expect(sdkSecurity).toContain('`tests/roomManagerModeIsolation.test.ts`')
  })

  it('states the zero-trace guarantees and links the boundary note (§9)', () => {
    expect(sdkSecurity).toContain('performs **zero** `localStorage`, `sessionStorage` or IndexedDB writes')
    expect(sdkSecurity).toContain('`tests/widgetPersistence.test.ts`')
    expect(sdkSecurity).toContain('[zero-trace.md](zero-trace.md)')
    expect(sdkSecurity).toContain('**RAM is not a wipe surface.**')
    expect(sdkSecurity).toContain('**The host\'s own state is the host\'s.**')
    // And the cross-link back from the zero-trace note holds.
    expect(zeroTrace).toContain('[sdk-security.md](sdk-security.md)')
  })

  it('keeps the honest vocabulary (§9) and the COPPA/GDPR posture (§10)', () => {
    expect(sdkSecurity).toContain('"Zero-backend" is the true claim')
    expect(sdkSecurity).toContain('"Zero-knowledge", in the cryptographic sense, is NOT a blanket claim')
    expect(sdkSecurity).toContain('Nothing here is legal advice')
    expect(sdkSecurity).toContain('**IP addresses are personal data**')
    expect(sdkSecurity).toContain('no age gate, no parental-consent flow')
  })
})

describe('sdk-security.md: the audit checklist (§11) cites real tests', () => {
  const CITED_TESTS = [
    'tests/widgetSecurityAudit.test.ts',
    'tests/widgetMarkdownSafety.test.ts',
    'tests/widgetAttributes.test.ts',
    'tests/sdkBridgeProtocol.test.ts',
    'tests/sdkBridgeSecurity.test.ts',
    'tests/widgetPersistence.test.ts',
    'tests/ephemeralPersistence.test.ts',
    'tests/roomManagerPassword.test.ts',
    'tests/roomManagerSealed.test.ts',
    'tests/roomManagerModeIsolation.test.ts',
    'tests/roomManager.test.ts',
  ]

  it('every cited enforcing test exists on disk', () => {
    // First: the checklist table itself cites the sweep + bridge suites.
    for (const cited of CITED_TESTS) {
      expect(sdkSecurity).toContain(`\`${cited}\``)
    }
    // Then: they must exist — a renamed suite breaks the guide visibly.
    for (const cited of CITED_TESTS) {
      expect(existsSync(REPO_ROOT + cited), cited).toBe(true)
    }
  })

  it('links the reporting channel and the app-level docs', () => {
    expect(sdkSecurity).toContain('[SECURITY.md](../SECURITY.md)')
    expect(sdkSecurity).toContain('[security.md](security.md)')
    expect(existsSync(REPO_ROOT + 'SECURITY.md')).toBe(true)
  })
})
