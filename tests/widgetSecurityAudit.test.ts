// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { isSafeLinkUrl } from '../src/lib/markdown/parse'
import { sanitizeRemoteNick } from '../src/lib/nickname'
import { normalizeRoomName } from '../src/lib/p2p/roomManager'
import { parseRoomFrom, roomFromUrl } from '../src/widget/attributes'
import { renderMarkdownBubble } from '../src/widget/markdownDom'

/**
 * Issue #440 — the STANDING security audit of the shipped embed surface:
 * `src/widget/**` (the `<gritos-chat>` code) and `src/sdkBridge/**` (the
 * iframe bridge). This is the drift guard the acceptance criteria ask for —
 * a regression that reintroduces a sink, a bypassed scheme gate or a
 * hostile room-name path FAILS HERE, in every local `npm test` run, before
 * any reviewer has to re-audit by hand.
 *
 * Two complementary halves:
 *
 * 1. STATIC — every source file of the widget and the bridge, read raw
 *    (`import.meta.glob(..., '?raw')` — new files in those directories are
 *    swept automatically), must contain NO HTML-assignment sinks, no
 *    dynamic code evaluation, no React HTML injection. Comment MENTIONS
 *    (the safety contract docblocks) are fine; only USAGE patterns fail.
 * 2. BEHAVIORAL — the gates themselves, fuzzed with the shapes a hostile
 *    peer or a hostile URL would send: the markdown link scheme filter,
 *    the remote-nickname sanitizer, the `room-from` URL helper and the
 *    engine's room-name gate behind it, and the element's own rendering
 *    of an attacked `room-from="hash"` document URL.
 *
 * The schema/origin halves of the bridge have their own suites
 * (sdkBridgeProtocol.test.ts, sdkBridgeSecurity.test.ts); the widget's
 * full wire→DOM attack suite lives in widgetMarkdownSafety.test.ts.
 */

// -- the shipped source, raw (sweeps every file, present and future) -------
const SOURCES: Record<string, string> = {
  ...import.meta.glob('../src/widget/*', { query: '?raw', import: 'default', eager: true }),
  ...import.meta.glob('../src/sdkBridge/*', { query: '?raw', import: 'default', eager: true }),
}

/** USAGE regexes — a match means a real sink/eval in shipped source. */
const FORBIDDEN: { pattern: RegExp; label: string }[] = [
  { pattern: /dangerouslySetInnerHTML/, label: 'React dangerouslySetInnerHTML' },
  { pattern: /\.\s*innerHTML\s*\+?=/, label: 'innerHTML assignment' },
  { pattern: /insertAdjacentHTML/, label: 'insertAdjacentHTML' },
  { pattern: /\.\s*outerHTML\s*\+?=/, label: 'outerHTML assignment' },
  { pattern: /document\.write\s*\(/, label: 'document.write' },
  { pattern: /\beval\s*\(/, label: 'eval() call' },
  { pattern: /\bnew\s+Function\s*\(/, label: 'new Function() evaluation' },
]

describe('static audit: the shipped embed source carries no HTML sinks or evaluation', () => {
  it('sweeps the whole widget + bridge source tree (file list sanity)', () => {
    const files = Object.keys(SOURCES)
    expect(files.some((file) => file.endsWith('widget/markdownDom.ts'))).toBe(true)
    expect(files.some((file) => file.endsWith('widget/index.ts'))).toBe(true)
    expect(files.some((file) => file.endsWith('sdkBridge/host.ts'))).toBe(true)
    // New files under src/widget/ or src/sdkBridge/ are swept automatically;
    // this assertion pins that the glob actually returned real content.
    for (const [file, source] of Object.entries(SOURCES)) {
      expect(source.length, `${file} swept empty`).toBeGreaterThan(0)
    }
    expect(files.length).toBeGreaterThanOrEqual(9) // 5 widget + 4 bridge files
  })

  it('contains zero HTML-injection sinks, zero eval, zero dynamic code generation', () => {
    for (const [file, source] of Object.entries(SOURCES)) {
      for (const { pattern, label } of FORBIDDEN) {
        expect(source, `${label} in ${file}`).not.toMatch(pattern)
      }
    }
  })

  it('the markdown DOM renderer structurally keeps the shared http/https gate', () => {
    const renderer = SOURCES['../src/widget/markdownDom.ts'] ?? ''
    // The gate is the SPA's own parser module (one gate, two renderers).
    expect(renderer).toContain("from '../lib/markdown/parse'")
    expect(renderer).toContain('isSafeLinkUrl')
    // The defense-in-depth re-check before every anchor emission.
    expect(renderer).toMatch(/if\s*\(\s*!isSafeLinkUrl\(token\.url\)\s*\)/)
    // Strings become text nodes, never markup.
    expect(renderer).toContain('document.createTextNode')
  })
})

// -- behavioral fuzz of the gates -------------------------------------------

describe('behavioral audit: URL scheme filtering (http/https only)', () => {
  const HOSTILE_SCHEMES = [
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'JavaScript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'java\rscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'DATA:text/html,x',
    'vbscript:msgbox',
    'file:///etc/passwd',
    'blob:https://evil.example/uuid',
    'about:blank',
    'ws://evil.example',
    'wss://evil.example',
    'chrome://settings',
    'javascript&colon;alert(1)',
    'javascript\u0000:alert(1)',
  ]

  it('isSafeLinkUrl rejects every hostile scheme, case game and control-char game', () => {
    for (const url of HOSTILE_SCHEMES) {
      expect(isSafeLinkUrl(url), url).toBe(false)
    }
  })

  it('isSafeLinkUrl rejects relatives, protocol-relative URLs and junk', () => {
    for (const url of ['/etc/passwd', '//evil.example/x', 'room/mate', '', '   ', 'not a url', '1nvalid:']) {
      expect(isSafeLinkUrl(url), url).toBe(false)
    }
  })

  it('isSafeLinkUrl accepts exactly absolute http/https (the owned schemes)', () => {
    expect(isSafeLinkUrl('http://example.com/a')).toBe(true)
    expect(isSafeLinkUrl('https://example.com/a?b=c#d')).toBe(true)
    expect(isSafeLinkUrl('HTTP://EXAMPLE.COM')).toBe(true)
    expect(isSafeLinkUrl('HTTPS://EXAMPLE.COM')).toBe(true)
  })

  it('renderMarkdownBubble turns hostile markdown into inert text — never anchors', () => {
    const attacks = [
      '[free gift](javascript:alert(1))',
      '[d](data:text/html,<script>alert(1)</script>)',
      '[tabbed](java\tscript:alert(1))',
    ]
    for (const attack of attacks) {
      const bubble = renderMarkdownBubble(attack)
      expect(bubble.querySelectorAll('a'), attack).toHaveLength(0)
      expect(bubble.querySelector('script'), attack).toBeNull()
      // The literal text survives (inert, visible, escaped by construction).
      expect(bubble.textContent, attack).toContain('alert(1)')
    }
    for (const attack of ['[v](vbscript:msgbox)', '[s](file:///etc/passwd)']) {
      const bubble = renderMarkdownBubble(attack)
      expect(bubble.querySelectorAll('a'), attack).toHaveLength(0)
      // The construct stays literal text, hostile payload and all.
      expect(bubble.textContent, attack).toBe(attack)
    }
  })

  it('renderMarkdownBubble never emits raw HTML from a peer message', () => {
    const bubble = renderMarkdownBubble(
      '<img src=x onerror=alert(1)><script>alert(2)</script><iframe src="https://evil.example"></iframe>',
    )
    for (const hostile of bubble.querySelectorAll('img, script, iframe, svg, video, audio')) {
      expect(hostile).toBeNull()
    }
    expect(bubble.textContent).toContain('<img src=x onerror=alert(1)>')
  })

  it('rendered links always carry the noopener/noreferrer isolation', () => {
    const bubble = renderMarkdownBubble('read [docs](https://gritos.example/guide) now')
    const link = bubble.querySelector('a')
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(link?.getAttribute('target')).toBe('_blank')
  })
})

describe('behavioral audit: nickname sanitization applies at the boundary', () => {
  it('strips control and invisible characters from remote-supplied nicks', () => {
    expect(sanitizeRemoteNick('fox\u0000bold')).toBe('foxbold')
    expect(sanitizeRemoteNick('\u200bghost\u200fwriter')).toBe('ghostwriter')
    expect(sanitizeRemoteNick('bad\u001fday')).toBe('badday')
    expect(sanitizeRemoteNick('so\u00adft')).toBe('soft')
  })

  it('caps gigantism (24 chars), collapses to null when nothing legible remains', () => {
    expect(sanitizeRemoteNick('x'.repeat(10_000))).toHaveLength(24)
    expect(sanitizeRemoteNick('\u0000\u200b\u00ad')).toBeNull()
    expect(sanitizeRemoteNick('')).toBeNull()
  })
})

describe('behavioral audit: room-from cannot inject unsafe room names', () => {
  it('parseRoomFrom accepts only hash/path — everything else is rejected, not guessed', () => {
    expect(parseRoomFrom('hash')).toEqual({ ok: true, value: 'hash' })
    expect(parseRoomFrom('path')).toEqual({ ok: true, value: 'path' })
    for (const junk of ['PATH', 'Hash', 'query', 'search', 'javascript:alert(1)', 'hash#extra', '*']) {
      expect(parseRoomFrom(junk), junk).toEqual({ ok: false })
    }
  })

  it('roomFromUrl returns the candidate as a PLAIN decoded string (inert data, no markup)', () => {
    expect(roomFromUrl('hash', 'https://site.example/#javascript:alert(1)')).toBe('javascript:alert(1)')
    expect(roomFromUrl('hash', 'https://site.example/#%3Cscript%3Ealert(1)%3C/script%3E')).toBe(
      '<script>alert(1)</script>',
    )
    expect(roomFromUrl('path', 'https://site.example/docs/%3Cscript%3E')).toBe('<script>')
    // Whitespace-only junk resolves to '' (the documented no-room state).
    expect(roomFromUrl('hash', 'https://site.example/#%20%20')).toBe('')
    expect(roomFromUrl('path', 'https://site.example/')).toBe('')
  })

  it('every hostile candidate dies at the engine gate: no swarm, no network, structured error', () => {
    for (const candidate of [
      'javascript:alert(1)',
      '<script>alert(1)</script>',
      'data:text/html,x',
      'x'.repeat(500),
      'semi;colon',
      'dot.dot',
      'slash/slash',
      'unicode-éé',
    ]) {
      expect(normalizeRoomName(candidate), candidate).toBeNull()
    }
    // The honest survivors: exactly the documented RF-02 charset (spaces
    // normalize to hyphens, everything else passes the [a-z0-9_-] gate).
    expect(normalizeRoomName('class-101')).toBe('class-101')
    expect(normalizeRoomName('  My Room  ')).toBe('my-room')
    expect(normalizeRoomName('room with spaces')).toBe('room-with-spaces')
    expect(normalizeRoomName('UPPER-case')).toBe('upper-case')
  })
})

describe('behavioral audit: the element renders an attacked room-from document inertly', () => {
  it('a javascript: hash becomes text in the header and a structured room_name_invalid error — never markup or a join', async () => {
    const { GritosChatElement } = await import('../src/widget')
    history.replaceState(null, '', '/#javascript:alert(1)')
    const element = new GritosChatElement()
    element.setAttribute('app-id', 'audit-app')
    element.setAttribute('room-from', 'hash')
    element.setAttribute('mode', 'launcher') // lazy: nothing joins until the drawer opens
    document.body.appendChild(element)

    // The candidate is DISPLAYED as plain text (textContent), never markup.
    expect(element.shadowRoot!.querySelector('.header-room')?.textContent).toBe('javascript:alert(1)')
    expect(element.shadowRoot!.querySelectorAll('script, iframe, a[href^="javascript:"]')).toHaveLength(0)

    // The join gate: the room-name RF-02 gate rejects the candidate before
    // any network call, surfacing the structured engine code.
    const errors: unknown[] = []
    element.addEventListener('gritos:error', (event) => errors.push((event as CustomEvent).detail))
    await element.join()
    await vi.waitFor(() => expect(errors).toHaveLength(1))
    expect(errors[0]).toMatchObject({ code: 'room_name_invalid' })
    // And the shadow tree is still free of hostile markup after the attempt.
    expect(element.shadowRoot!.querySelectorAll('script, iframe')).toHaveLength(0)
    element.destroy()
    history.replaceState(null, '', '/')
  })

  it('an oversized junk hash renders the no-room/join-failed state without crashing or joining', async () => {
    const { GritosChatElement } = await import('../src/widget')
    history.replaceState(null, '', `/#${'x'.repeat(10_000)}`) // leading '#' stripped by roomFromUrl
    const element = new GritosChatElement()
    element.setAttribute('room-from', 'hash')
    element.setAttribute('mode', 'launcher')
    document.body.appendChild(element)
    expect(element.shadowRoot!.querySelector('.header-room')?.textContent).toBe('x'.repeat(10_000))
    const errors: unknown[] = []
    element.addEventListener('gritos:error', (event) => errors.push((event as CustomEvent).detail))
    await element.join()
    await vi.waitFor(() => expect(errors).toHaveLength(1))
    expect((errors[0] as { code: string }).code).toBe('room_name_invalid')
    element.destroy()
    history.replaceState(null, '', '/')
  })
})
