// @vitest-environment jsdom
import './dom-setup'
import { describe, expect, it } from 'vitest'
import {
  CONTACT_HASH_PARAM,
  ROOM_HASH_PARAM,
  SEALED_FLAG_PARAM,
  SEALED_FLAG_VALUE,
  buildContactLink,
  buildRoomLink,
  clearRoomHash,
  parseContactHash,
  parseRoomHash,
} from '../src/lib/shareLinks'

/**
 * Issue #41 — room deep links: the hash carries only the (RF-02 normalized)
 * room name; anything else (foreign hash, junk, password-ish params) parses
 * to null. The builder composes origin + path + '#room=<encoded>'.
 *
 * Issue #105 (spec §12.5) — contact deep links: the same discipline with
 * `#contact=<fp>`; the value must canonicalize to exactly 32 hex chars
 * (issue #95 rule — spaced display forms accepted) and only the CANONICAL
 * form routes. English hash params per issue #121.
 *
 * Issue #294 (task 5) — the parser splits `&` params and returns
 * `{ name, sealed }`: `s=1` is the sealed-room MODE MARKER (never a
 * secret), unknown keys are ignored (forward-compatible), and the old
 * whole-remainder degradation is preserved — an old build null-parses a
 * flagged link and routes nothing.
 *
 * Issue #294 (task 6) — the builder gains the matching flag
 * (`buildRoomLink(name, { sealed: true })`): public- and password-room
 * output stays byte-identical to day one, a sealed link is exactly the
 * public link plus `&s=1`, and the passphrase has no channel into any
 * built link (RF-05).
 */

describe('parseRoomHash', () => {
  it('parses a valid linked room name (unsealed by default)', () => {
    expect(parseRoomHash('#room=my-room')).toEqual({ name: 'my-room', sealed: false })
    expect(parseRoomHash('#room=lobby')).toEqual({ name: 'lobby', sealed: false })
  })

  it('accepts the raw hash without the leading # (defensive)', () => {
    expect(parseRoomHash('room=dev')).toEqual({ name: 'dev', sealed: false })
  })

  it('applies the join normalization: encoded spaces and casing', () => {
    expect(parseRoomHash('#room=my%20room')).toEqual({ name: 'my-room', sealed: false })
    expect(parseRoomHash('#room=My%20Room')).toEqual({ name: 'my-room', sealed: false })
    expect(parseRoomHash('#room=MY-ROOM')).toEqual({ name: 'my-room', sealed: false })
  })

  it('returns null for an empty or missing hash', () => {
    expect(parseRoomHash('')).toBeNull()
    expect(parseRoomHash(null)).toBeNull()
    expect(parseRoomHash(undefined)).toBeNull()
    expect(parseRoomHash('#')).toBeNull()
  })

  it('returns null for a foreign hash parameter', () => {
    expect(parseRoomHash('#other=value')).toBeNull()
    expect(parseRoomHash('#rooms=x')).toBeNull()
  })

  it('returns null for an empty room value', () => {
    expect(parseRoomHash('#room=')).toBeNull()
  })

  it('returns null for a name that fails the join validation rules', () => {
    expect(parseRoomHash('#room=!!')).toBeNull()
    expect(parseRoomHash('#room=my.room')).toBeNull()
    expect(parseRoomHash(`#room=${'a'.repeat(33)}`)).toBeNull()
  })

  it('never lets extra params leak into the name (issue #294 param split)', () => {
    // The old whole-remainder test, restated for the split parser: junk
    // params after `room=` are IGNORED (strict whitelist, forward-
    // compatible) — they can never reach the name nor be read as a secret.
    // RF-05 holds by construction: the parser has no password concept.
    expect(parseRoomHash('#room=abc&password=x')).toEqual({ name: 'abc', sealed: false })
    // Encoded separators are NOT split: they decode INTO the name, which
    // then fails the join rules — null either way, nothing smuggled.
    expect(parseRoomHash('#room=abc%26password=x')).toBeNull()
    expect(parseRoomHash('#room=abc%23password')).toBeNull()
    // A flag-looking param percent-encoded into the name is junk too.
    expect(parseRoomHash('#room=abc%26s%3D1')).toBeNull()
  })

  it('returns null on malformed percent-encoding instead of throwing', () => {
    expect(parseRoomHash('#room=%E0%A4%A')).toBeNull()
  })
})

describe('parseRoomHash — the sealed flag (issue #294)', () => {
  it('parses a flagged link to the same normalized name with sealed true', () => {
    expect(parseRoomHash('#room=x&s=1')).toEqual({ name: 'x', sealed: true })
    expect(parseRoomHash('#room=my%20room&s=1')).toEqual({ name: 'my-room', sealed: true })
    expect(parseRoomHash('room=dev&s=1')).toEqual({ name: 'dev', sealed: true })
  })

  it('means sealed ONLY for the exact value s=1', () => {
    for (const junk of ['s=0', 's=true', 's=2', 's=', 's=01', 'S=1', 'sealed=1']) {
      expect(parseRoomHash(`#room=x&${junk}`)).toEqual({ name: 'x', sealed: false })
    }
    // A bare `s` without '=' carries no value: not sealed.
    expect(parseRoomHash('#room=x&s')).toEqual({ name: 'x', sealed: false })
  })

  it('ignores unknown params (forward-compatible whitelist)', () => {
    expect(parseRoomHash('#room=x&future=y')).toEqual({ name: 'x', sealed: false })
    expect(parseRoomHash('#room=x&s=1&future=y')).toEqual({ name: 'x', sealed: true })
    // The flag repeats: still sealed (last-or-first wins makes no
    // difference for a boolean marker).
    expect(parseRoomHash('#room=x&s=1&s=0')).toEqual({ name: 'x', sealed: true })
    expect(parseRoomHash('#room=x&s=0&s=1')).toEqual({ name: 'x', sealed: true })
    // Trailing empty params (a dangling '&') change nothing.
    expect(parseRoomHash('#room=x&')).toEqual({ name: 'x', sealed: false })
    expect(parseRoomHash('#room=x&s=1&')).toEqual({ name: 'x', sealed: true })
  })

  it('keeps the old-build degradation: the flag never alters a valid name', () => {
    // The mixed-build rule (issue #294): an OLD build treats the whole
    // remainder `x&s=1` as the encoded name, which fails the RF-02 rules —
    // it routes nothing, never the wrong swarm. The new parser's only
    // behavioral delta is the intended flag split: the flagged link yields
    // the exact same normalized name as the bare link, plus the marker.
    expect(parseRoomHash('#room=x&s=1')).toEqual({ name: 'x', sealed: true })
    expect(parseRoomHash('#room=x')).toEqual({ name: 'x', sealed: false })
  })

  it('pins the flag param contract for the drift guard', () => {
    expect(SEALED_FLAG_PARAM).toBe('s')
    expect(SEALED_FLAG_VALUE).toBe('1')
  })
})

describe('buildRoomLink', () => {
  it('composes origin + pathname + #room=<name>', () => {
    expect(buildRoomLink('my-room')).toBe(
      `${window.location.origin}${window.location.pathname}#room=my-room`,
    )
  })

  it('encodes the name (the hash is always a valid single parameter)', () => {
    expect(buildRoomLink('my room')).toContain('#room=my%20room')
    expect(buildRoomLink('dev')).toContain('#room=dev')
  })

  it('round-trips through the parser', () => {
    for (const name of ['lobby', 'my-room', 'dev', 'random_1']) {
      const link = buildRoomLink(name)
      expect(link.startsWith(window.location.origin)).toBe(true)
      expect(parseRoomHash(new URL(link).hash)).toEqual({ name, sealed: false })
    }
  })

  it('never includes the password in the signature', () => {
    expect(ROOM_HASH_PARAM).toBe('room=')
    expect(buildRoomLink('secret')).not.toContain('password')
  })

  it('stays unflagged by default — public- and password-room output is byte-identical to day one (issue #294)', () => {
    // Every no-flag spelling (the pre-#294 signature and its explicit
    // opt-outs) yields the SAME string: the sealed flag is strictly opt-in.
    for (const name of ['cualquiera', 'my-room', 'a_b-c']) {
      const dayOne = `${window.location.origin}${window.location.pathname}#room=${name}`
      expect(buildRoomLink(name)).toBe(dayOne)
      expect(buildRoomLink(name, {})).toBe(dayOne)
      expect(buildRoomLink(name, { sealed: false })).toBe(dayOne)
      expect(buildRoomLink(name, { sealed: undefined })).toBe(dayOne)
      expect(buildRoomLink(name)).not.toContain('&s=1')
      expect(buildRoomLink(name)).not.toContain('s=1')
    }
  })
})

describe('buildRoomLink — the sealed flag (issue #294 task 6)', () => {
  it('appends exactly `&s=1` for a sealed room', () => {
    expect(buildRoomLink('my-room', { sealed: true })).toBe(
      `${window.location.origin}${window.location.pathname}#room=my-room&s=1`,
    )
    expect(buildRoomLink('lobby', { sealed: true })).toContain('#room=lobby&s=1')
  })

  it('keeps the flag out of the encoded name: the sealed link is the public link plus the fixed suffix', () => {
    // The suffix-only delta is the byte-identity guarantee in the other
    // direction: whatever the name encodes to, the sealed build reuses it
    // untouched and appends nothing but the flag.
    for (const name of ['lobby', 'my-room', 'my room', 'My Room', 'a_b-c', 'x'.repeat(32)]) {
      expect(buildRoomLink(name, { sealed: true })).toBe(`${buildRoomLink(name)}&s=1`)
    }
  })

  it('round-trips a sealed link through parseRoomHash for encoding-heavy names', () => {
    // [raw input, the normalized name it must parse back as] — the encoding
    // percent-heavy cases ('my%20room' in the link) included.
    const cases: Array<[string, string]> = [
      ['lobby', 'lobby'],
      ['my-room', 'my-room'],
      ['random_1', 'random_1'],
      ['my room', 'my-room'],
      ['My Room', 'my-room'],
      ['MY-ROOM', 'my-room'],
      ['a_b-c', 'a_b-c'],
      ['x'.repeat(32), 'x'.repeat(32)],
    ]
    for (const [name, expected] of cases) {
      const link = buildRoomLink(name, { sealed: true })
      expect(parseRoomHash(new URL(link).hash)).toEqual({ name: expected, sealed: true })
    }
    // The exact encoded shape for a space-bearing name: one `%20` token,
    // flag after it, nothing else.
    expect(new URL(buildRoomLink('my room', { sealed: true })).hash).toBe('#room=my%20room&s=1')
  })

  it('gives the passphrase no channel whatsoever (RF-05)', () => {
    // The options object carries a boolean MODE — there is no secret field
    // to fill by construction. The runtime guarantee: the sealed link is
    // byte-for-byte the public link plus `&s=1`, so even a passphrase EQUAL
    // to the room name appears exactly where the public link already spells
    // it (the name slot) and never anywhere else.
    for (const name of ['lobby', 'secreta', 'x'.repeat(32)]) {
      const publicLink = buildRoomLink(name)
      const sealedLink = buildRoomLink(name, { sealed: true })
      expect(sealedLink).toBe(`${publicLink}&s=1`)
      expect(sealedLink.split(name).length - 1).toBe(publicLink.split(name).length - 1)
    }
    // And a passphrase dressed as link syntax (`x&s=1`) can only travel as
    // a name — where it is percent-encoded into one inert token that parses
    // to null, never into a second parameter.
    const dressed = buildRoomLink('secreta&s=1')
    expect(dressed).toContain('#room=secreta%26s%3D1')
    expect(parseRoomHash(new URL(dressed).hash)).toBeNull()
    // The build contract stays the strict pair the parser reads back.
    expect(SEALED_FLAG_PARAM).toBe('s')
    expect(SEALED_FLAG_VALUE).toBe('1')
  })
})

describe('clearRoomHash', () => {
  it('removes the hash while keeping path and search (?debug survives)', () => {
    window.history.pushState({}, '', '/?debug')
    window.history.pushState({}, '', '/?debug#room=my-room')

    clearRoomHash()

    expect(window.location.hash).toBe('')
    expect(window.location.search).toBe('?debug')

    window.history.pushState({}, '', '/')
  })

  it('is a no-op without a hash', () => {
    window.history.pushState({}, '', '/')
    clearRoomHash()
    expect(window.location.hash).toBe('')
  })
})

// ---------------------------------------------------------------------------
// Issue #105 phase 3 — `#contact=<fp>`
// ---------------------------------------------------------------------------

const DISPLAY_FP = 'A31F 09BC 77D2 4E5A 0F1E 2D3C 4B5A 6978'
const CANONICAL_FP = 'A31F09BC77D24E5A0F1E2D3C4B5A6978'

describe('parseContactHash (issue #105, spec §12.5)', () => {
  it('parses a canonical fingerprint, canonicalizing display forms', () => {
    expect(parseContactHash(`#contact=${CANONICAL_FP}`)).toBe(CANONICAL_FP)
    expect(parseContactHash(`#contact=${encodeURIComponent(DISPLAY_FP)}`)).toBe(CANONICAL_FP)
    // Lowercase hex and raw (unencoded) spaces are tolerated too.
    expect(parseContactHash('#contact=a31f09bc77d24e5a0f1e2d3c4b5a6978')).toBe(CANONICAL_FP)
    expect(parseContactHash(`contact=${DISPLAY_FP}`)).toBe(CANONICAL_FP)
  })

  it('returns null for an empty or missing hash', () => {
    expect(parseContactHash('')).toBeNull()
    expect(parseContactHash(null)).toBeNull()
    expect(parseContactHash(undefined)).toBeNull()
    expect(parseContactHash('#contact=')).toBeNull()
  })

  it('returns null for a foreign hash parameter', () => {
    expect(parseContactHash('#room=lobby')).toBeNull()
    expect(parseContactHash('#contacts=abc')).toBeNull()
  })

  it('returns null for a value that does not canonicalize to 32 hex', () => {
    expect(parseContactHash('#contact=nope')).toBeNull()
    expect(parseContactHash('#contact=A31F09BC77D24E5A')).toBeNull() // 16 hex
    expect(parseContactHash('#contact=zz1F09BC77D24E5A0F1E2D3C4B5A6978')).toBeNull()
    expect(parseContactHash(`#contact=${'A'.repeat(33)}`)).toBeNull()
  })

  it('returns null on malformed percent-encoding instead of throwing', () => {
    expect(parseContactHash('#contact=%E0%A4%A')).toBeNull()
  })
})

describe('buildContactLink (issue #105, spec §12.5)', () => {
  it('composes origin + pathname + #contact=<canonical fp>', () => {
    expect(buildContactLink(DISPLAY_FP)).toBe(
      `${window.location.origin}${window.location.pathname}#contact=${CANONICAL_FP}`,
    )
  })

  it('round-trips through the parser and never leaks the spaced form', () => {
    const link = buildContactLink(DISPLAY_FP)
    expect(link).not.toContain(' ')
    expect(parseContactHash(new URL(link).hash)).toBe(CANONICAL_FP)
    expect(CONTACT_HASH_PARAM).toBe('contact=')
  })
})
