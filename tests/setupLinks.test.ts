import { describe, expect, it, vi } from 'vitest'
import { base64ToBytes, bytesToBase64 } from '../src/lib/crypto/dm'
import {
  SETUP_HASH_PARAM,
  SETUP_LINK_DENSE_WARN_CHARS,
  SETUP_PARAM_MAX_CHARS,
  SETUP_PAYLOAD_VERSION,
  SetupPayloadTooLargeError,
  buildSetupLink,
  buildSetupParam,
  parseSetupHash,
  type SetupConfig,
} from '../src/lib/setupLinks'
import { parseRoomHash } from '../src/lib/shareLinks'
import {
  LEGACY_WEBTORRENT_TRACKERS,
  MAX_RELAYS,
  normalizeIceServers,
  normalizeTrackers,
} from '../src/lib/validateSettings'

/**
 * Issue #279 (task 1) — pure setup-link payload grammar and builders/parsers
 * (`src/lib/setupLinks.ts`), tested directly in Node without jsdom.
 *
 * Covers golden round-trips, hostile/malformed/oversize payloads, legacy
 * WebTorrent tracker eviction, relay dedup + MAX_RELAYS cap delegation,
 * unconditional TURN credential stripping on BOTH builder and parser paths,
 * unknown-key stripping, combined `#room=` + `&setup=` links (public and
 * sealed), companion `parseRoomHash` invariance, and RF-05 password exclusion.
 */

const ORIGIN = 'https://gritos.example'
const PATHNAME = '/chat/'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

/** Encodes an arbitrary JSON value as raw base64 (bypasses builder validation). */
function encodeRawJson(value: unknown): string {
  return bytesToBase64(textEncoder.encode(JSON.stringify(value)))
}

/** Decodes a base64 param back to raw UTF-8 JSON text for wire-level assertions. */
function decodeRawParam(param: string): string {
  return textDecoder.decode(base64ToBytes(param))
}

describe('setupLinks constants and exported validators', () => {
  it('pins the wire contract constants', () => {
    expect(SETUP_HASH_PARAM).toBe('setup=')
    expect(SETUP_PAYLOAD_VERSION).toBe(1)
    expect(SETUP_PARAM_MAX_CHARS).toBe(512)
    expect(SETUP_LINK_DENSE_WARN_CHARS).toBe(300)
  })

  it('re-exports normalizeTrackers and normalizeIceServers from validateSettings', () => {
    expect(normalizeTrackers(['  wss://relay.example  ', 'http://bad.example'])).toEqual([
      'wss://relay.example',
    ])
    expect(
      normalizeIceServers(
        [{ urls: 'turn:turn.example:3478', username: 'alice', credential: 'secret' }],
        false,
      ),
    ).toEqual([{ urls: 'turn:turn.example:3478', username: 'alice' }])
  })
})

describe('buildSetupParam + parseSetupHash golden round-trips', () => {
  it('round-trips a full payload (relays + iceServers + autoJoinLobby)', () => {
    const config: SetupConfig = {
      relays: ['wss://relay.example', 'wss://backup.example:8443/nostr'],
      iceServers: [
        { urls: 'stun:stun.example:3478' },
        {
          urls: ['turn:turn.example:3478', 'turns:turn.example:5349'],
          username: 'guest',
        },
      ],
      autoJoinLobby: false,
    }

    const param = buildSetupParam(config)
    expect(param).not.toBeNull()
    expect(parseSetupHash(`#setup=${param}`)).toEqual({
      v: 1,
      relays: ['wss://relay.example', 'wss://backup.example:8443/nostr'],
      iceServers: [
        { urls: 'stun:stun.example:3478' },
        {
          urls: ['turn:turn.example:3478', 'turns:turn.example:5349'],
          username: 'guest',
        },
      ],
      autoJoinLobby: false,
    })
  })

  it('round-trips individual field subsets without emitting empty sibling keys', () => {
    const relaysOnly = buildSetupParam({ relays: ['wss://relay.example'] })
    expect(relaysOnly).not.toBeNull()
    const parsedRelays = parseSetupHash(`#setup=${relaysOnly}`)
    expect(parsedRelays).toEqual({ v: 1, relays: ['wss://relay.example'] })
    expect('iceServers' in parsedRelays!).toBe(false)
    expect('autoJoinLobby' in parsedRelays!).toBe(false)

    const iceOnly = buildSetupParam({ iceServers: [{ urls: ['stun:stun.example:3478'] }] })
    expect(iceOnly).not.toBeNull()
    const parsedIce = parseSetupHash(`#setup=${iceOnly}`)
    expect(parsedIce).toEqual({ v: 1, iceServers: [{ urls: 'stun:stun.example:3478' }] })
    expect('relays' in parsedIce!).toBe(false)
    expect('autoJoinLobby' in parsedIce!).toBe(false)

    for (const autoJoinLobby of [true, false]) {
      const flagOnly = buildSetupParam({ autoJoinLobby })
      expect(flagOnly).not.toBeNull()
      const parsedFlag = parseSetupHash(`#setup=${flagOnly}`)
      expect(parsedFlag).toEqual({ v: 1, autoJoinLobby })
      expect('relays' in parsedFlag!).toBe(false)
      expect('iceServers' in parsedFlag!).toBe(false)
    }
  })

  it('round-trips non-ASCII UTF-8 strings cleanly', () => {
    const param = buildSetupParam({
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'café-ñoño' }],
    })
    expect(param).not.toBeNull()
    expect(parseSetupHash(`#setup=${param}`)).toEqual({
      v: 1,
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'café-ñoño' }],
    })
  })

  it('returns null from buildSetupParam when no valid fields survive', () => {
    expect(buildSetupParam({})).toBeNull()
    expect(buildSetupParam({ relays: [], iceServers: [] })).toBeNull()
    expect(buildSetupParam({ relays: ['http://bad.example', 'ws://plain.example'] })).toBeNull()
    expect(buildSetupParam({ iceServers: [{ urls: 'https://not-ice.example' }] })).toBeNull()
  })
})

describe('TURN credentials and unknown keys never survive', () => {
  it('strips TURN credentials in buildSetupParam BEFORE encoding to wire JSON', () => {
    const param = buildSetupParam({
      iceServers: [
        {
          urls: 'turn:turn.example:3478',
          username: 'alice',
          credential: 'top-secret-turn-password',
        },
      ],
    })
    expect(param).not.toBeNull()

    const wireText = decodeRawParam(param!)
    expect(wireText).not.toContain('credential')
    expect(wireText).not.toContain('top-secret-turn-password')

    const parsed = parseSetupHash(`#setup=${param}`)
    expect(parsed).toEqual({
      v: 1,
      iceServers: [{ urls: 'turn:turn.example:3478', username: 'alice' }],
    })
    expect('credential' in parsed!.iceServers![0]).toBe(false)
  })

  it('drops smuggled TURN credentials in parseSetupHash even on hand-crafted wire payloads', () => {
    const smuggled = encodeRawJson({
      v: 1,
      iceServers: [
        {
          urls: 'turns:turn.example:5349',
          username: 'bob',
          credential: 'smuggled-secret',
          extraIceKey: 'nope',
        },
      ],
    })
    const parsed = parseSetupHash(`#setup=${smuggled}`)
    expect(parsed).toEqual({
      v: 1,
      iceServers: [{ urls: 'turns:turn.example:5349', username: 'bob' }],
    })
    expect('credential' in parsed!.iceServers![0]).toBe(false)
    expect('extraIceKey' in parsed!.iceServers![0]).toBe(false)
  })

  it('drops unknown keys on both builder and parser paths and never pollutes Object.prototype', () => {
    const hostileInput = {
      relays: ['wss://relay.example'],
      password: 'room-password',
      maxActiveRooms: 999,
      foo: 'bar',
    } as unknown as SetupConfig

    const param = buildSetupParam(hostileInput)
    expect(param).not.toBeNull()
    const wireText = decodeRawParam(param!)
    expect(wireText).not.toContain('password')
    expect(wireText).not.toContain('maxActiveRooms')
    expect(wireText).not.toContain('foo')

    // Raw JSON string with an explicit "__proto__" key (not JS literal syntax).
    const rawWithProto = bytesToBase64(
      textEncoder.encode(
        '{"v":1,"__proto__":{"polluted":true},"password":"secret","maxActiveRooms":1000,"foo":"bar","autoJoinLobby":false}',
      ),
    )
    const parsed = parseSetupHash(`#setup=${rawWithProto}`)
    expect(parsed).toEqual({ v: 1, autoJoinLobby: false })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect('password' in parsed!).toBe(false)
    expect('maxActiveRooms' in parsed!).toBe(false)
    expect('foo' in parsed!).toBe(false)

    // Payload with ONLY unknown keys yields null.
    const onlyUnknown = encodeRawJson({ v: 1, password: 'secret', maxActiveRooms: 6, foo: 1 })
    expect(parseSetupHash(`#setup=${onlyUnknown}`)).toBeNull()
  })
})

describe('hostile, malformed, and wrong-version payloads', () => {
  it('returns null for missing, empty, or foreign hashes', () => {
    expect(parseSetupHash(null)).toBeNull()
    expect(parseSetupHash(undefined)).toBeNull()
    expect(parseSetupHash('')).toBeNull()
    expect(parseSetupHash('#')).toBeNull()
    expect(parseSetupHash('#room=lobby')).toBeNull()
    expect(parseSetupHash('#setup=')).toBeNull()
    expect(parseSetupHash('#setup=   ')).toBeNull()
    expect(parseSetupHash('#setup=%20%0A')).toBeNull()
    expect(parseSetupHash('#setups=eyJ2IjoxLCJhdXRvSm9pbkxvYmJ5IjpmYWxzZX0=')).toBeNull()
    expect(parseSetupHash('#other=value')).toBeNull()
  })

  it('rejects wrong or missing schema versions', () => {
    for (const payload of [
      { v: 2, autoJoinLobby: false },
      { v: 0, autoJoinLobby: false },
      { v: '1', autoJoinLobby: false },
      { v: null, autoJoinLobby: false },
      { autoJoinLobby: false },
    ]) {
      expect(parseSetupHash(`#setup=${encodeRawJson(payload)}`)).toBeNull()
    }
  })

  it('rejects non-object JSON top-level values', () => {
    for (const payload of [[], [1, 2], 'str', 42, null, true, false]) {
      expect(parseSetupHash(`#setup=${encodeRawJson(payload)}`)).toBeNull()
    }
  })

  it('returns null when v === 1 has zero surviving valid fields', () => {
    expect(parseSetupHash(`#setup=${encodeRawJson({ v: 1 })}`)).toBeNull()
    expect(
      parseSetupHash(`#setup=${encodeRawJson({ v: 1, relays: [], iceServers: [] })}`),
    ).toBeNull()
    expect(parseSetupHash(`#setup=${encodeRawJson({ v: 1, autoJoinLobby: 'false' })}`)).toBeNull()
    expect(parseSetupHash(`#setup=${encodeRawJson({ v: 1, autoJoinLobby: 1 })}`)).toBeNull()
  })

  it('strips invalid relay URLs (http, ws, fragments, userinfo, empty host)', () => {
    const badRelays = [
      'http://relay.example',
      'https://relay.example',
      'ws://relay.example',
      'wss://relay.example#frag',
      'wss://user:pass@relay.example',
      'wss://user@relay.example',
      'wss://',
      'not-a-url',
      123,
    ]
    // All invalid → null
    expect(parseSetupHash(`#setup=${encodeRawJson({ v: 1, relays: badRelays })}`)).toBeNull()

    // Mixed with one valid relay → only the valid relay survives
    const mixed = encodeRawJson({
      v: 1,
      relays: [...badRelays, '  wss://good.example  '],
    })
    expect(parseSetupHash(`#setup=${mixed}`)).toEqual({
      v: 1,
      relays: ['wss://good.example'],
    })
  })

  it('strips invalid ICE server entries and non-array list values', () => {
    const badIce = [
      { urls: 'http://not-ice.example' },
      { urls: '' },
      { urls: [] },
      { urls: ['stun:good.example:3478', 'http://bad.example'] },
      null,
      'stun:not-an-object.example',
    ]
    expect(parseSetupHash(`#setup=${encodeRawJson({ v: 1, iceServers: badIce })}`)).toBeNull()

    // Mixed invalid + valid ICE server entries: valid survives
    const mixed = encodeRawJson({
      v: 1,
      iceServers: [...badIce, { urls: '  stun:good.example:3478  ', credential: 'nope' }],
    })
    expect(parseSetupHash(`#setup=${mixed}`)).toEqual({
      v: 1,
      iceServers: [{ urls: 'stun:good.example:3478' }],
    })

    // Non-array relays / iceServers are ignored while valid sibling fields survive
    const wrongShapes = encodeRawJson({
      v: 1,
      relays: 'wss://not-an-array.example',
      iceServers: { urls: 'stun:not-an-array.example' },
      autoJoinLobby: true,
    })
    expect(parseSetupHash(`#setup=${wrongShapes}`)).toEqual({
      v: 1,
      autoJoinLobby: true,
    })
  })

  it('returns null silently on junk base64, invalid UTF-8, truncated JSON, and bad percent-encoding', () => {
    // Junk / invalid base64
    expect(parseSetupHash('#setup=!!!not-base64!!!')).toBeNull()
    expect(parseSetupHash('#setup=abcde')).toBeNull()
    // Malformed percent-encoding
    expect(parseSetupHash('#setup=%E0%A4%A')).toBeNull()
    expect(parseSetupHash('#setup=%ZZ')).toBeNull()
    // Valid base64 of invalid UTF-8 bytes
    const invalidUtf8 = bytesToBase64(new Uint8Array([0xff, 0xfe, 0xfd]))
    expect(parseSetupHash(`#setup=${invalidUtf8}`)).toBeNull()
    // Truncated JSON
    const truncated = bytesToBase64(textEncoder.encode('{"v":1,"relays":["wss://a.ex'))
    expect(parseSetupHash(`#setup=${truncated}`)).toBeNull()

    // Decoder state stays healthy after an invalid UTF-8 rejection
    const valid = buildSetupParam({ autoJoinLobby: false })!
    expect(parseSetupHash(`#setup=${valid}`)).toEqual({ v: 1, autoJoinLobby: false })
  })
})

describe('size caps (SETUP_PARAM_MAX_CHARS = 512)', () => {
  it('enforces SETUP_PARAM_MAX_CHARS BEFORE any base64 decode or JSON.parse in parseSetupHash', () => {
    const atobSpy = vi.spyOn(globalThis, 'atob')
    const jsonParseSpy = vi.spyOn(JSON, 'parse')
    try {
      const justOver = 'A'.repeat(SETUP_PARAM_MAX_CHARS + 1)
      expect(parseSetupHash(`#setup=${justOver}`)).toBeNull()
      expect(atobSpy).not.toHaveBeenCalled()
      expect(jsonParseSpy).not.toHaveBeenCalled()

      // Huge multi-kilobyte bomb also short-circuits before decode
      const bomb = 'A'.repeat(20_000)
      expect(parseSetupHash(`#setup=${bomb}`)).toBeNull()
      expect(atobSpy).not.toHaveBeenCalled()
      expect(jsonParseSpy).not.toHaveBeenCalled()
    } finally {
      atobSpy.mockRestore()
      jsonParseSpy.mockRestore()
    }
  })

  it('accepts a valid payload at exact SETUP_PARAM_MAX_CHARS and rejects one byte longer', () => {
    // Base64 of 384 UTF-8 bytes is exactly 512 chars (384 / 3 * 4 = 512).
    const prefix = '{"v":1,"relays":["wss://r.example/'
    const suffix = '"]}'
    const exactPathLen = 384 - prefix.length - suffix.length
    const exactUrl = `wss://r.example/${'a'.repeat(exactPathLen)}`

    const exactParam = buildSetupParam({ relays: [exactUrl] })
    expect(exactParam).not.toBeNull()
    expect(exactParam!.length).toBe(SETUP_PARAM_MAX_CHARS)
    expect(parseSetupHash(`#setup=${exactParam}`)).toEqual({
      v: 1,
      relays: [exactUrl],
    })

    // Adding 1 char to the relay URL pushes UTF-8 bytes to 385 → base64 length 516 (> 512).
    const oneTooLongUrl = `wss://r.example/${'a'.repeat(exactPathLen + 1)}`
    expect(() => buildSetupParam({ relays: [oneTooLongUrl] })).toThrow(SetupPayloadTooLargeError)

    const rawTooLong = encodeRawJson({ v: 1, relays: [oneTooLongUrl] })
    expect(rawTooLong.length).toBeGreaterThan(SETUP_PARAM_MAX_CHARS)
    expect(parseSetupHash(`#setup=${rawTooLong}`)).toBeNull()
  })

  it('throws SetupPayloadTooLargeError with metadata from buildSetupParam and buildSetupLink', () => {
    const hugeRelays = [
      `wss://${'a'.repeat(120)}.example`,
      `wss://${'b'.repeat(120)}.example`,
      `wss://${'c'.repeat(120)}.example`,
      `wss://${'d'.repeat(120)}.example`,
    ]

    let caught: unknown = null
    try {
      buildSetupParam({ relays: hugeRelays })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(SetupPayloadTooLargeError)
    expect(caught).toBeInstanceOf(Error)
    const typed = caught as SetupPayloadTooLargeError
    expect(typed.name).toBe('SetupPayloadTooLargeError')
    expect(typed.maxLength).toBe(SETUP_PARAM_MAX_CHARS)
    expect(typed.actualLength).toBeGreaterThan(SETUP_PARAM_MAX_CHARS)

    expect(() =>
      buildSetupLink('lobby', { relays: hugeRelays }, { origin: ORIGIN, pathname: PATHNAME }),
    ).toThrow(SetupPayloadTooLargeError)
  })
})

describe('legacy WebTorrent tracker eviction and relay cap delegation', () => {
  it('evicts legacy WebTorrent trackers while preserving real relays on both paths', () => {
    const relays = [
      'wss://open.ftorrent.com',
      'wss://relay.example',
      'WSS://TRACKER.WEBTORRENT.DEV/',
    ]

    const built = buildSetupParam({ relays })
    expect(built).not.toBeNull()
    expect(decodeRawParam(built!)).not.toContain('ftorrent')
    expect(decodeRawParam(built!)).not.toContain('webtorrent')
    expect(parseSetupHash(`#setup=${built}`)).toEqual({
      v: 1,
      relays: ['wss://relay.example'],
    })

    const handCrafted = encodeRawJson({ v: 1, relays })
    expect(parseSetupHash(`#setup=${handCrafted}`)).toEqual({
      v: 1,
      relays: ['wss://relay.example'],
    })
  })

  it('yields null when a payload carries only legacy WebTorrent trackers', () => {
    expect(buildSetupParam({ relays: LEGACY_WEBTORRENT_TRACKERS })).toBeNull()
    const raw = encodeRawJson({ v: 1, relays: LEGACY_WEBTORRENT_TRACKERS })
    expect(parseSetupHash(`#setup=${raw}`)).toBeNull()
  })

  it('deduplicates equivalent relay spellings and enforces MAX_RELAYS = 5 via normalizeTrackers', () => {
    const manyRelays = [
      'http://junk.example',
      'wss://open.ftorrent.com',
      'wss://r1.ex',
      'wss://r1.ex/',
      'WSS://R1.EX:443',
      'wss://r2.ex',
      'wss://r3.ex',
      'wss://r4.ex',
      'wss://r5.ex',
      'wss://r6.ex',
      'wss://r7.ex',
    ]
    const expected = ['wss://r1.ex', 'wss://r2.ex', 'wss://r3.ex', 'wss://r4.ex', 'wss://r5.ex']
    expect(expected).toHaveLength(MAX_RELAYS)

    const built = buildSetupParam({ relays: manyRelays })
    expect(built).not.toBeNull()
    expect(parseSetupHash(`#setup=${built}`)).toEqual({ v: 1, relays: expected })

    const raw = encodeRawJson({ v: 1, relays: manyRelays })
    expect(raw.length).toBeLessThanOrEqual(SETUP_PARAM_MAX_CHARS)
    expect(parseSetupHash(`#setup=${raw}`)).toEqual({ v: 1, relays: expected })
  })
})

describe('buildSetupLink combinations and companion parseRoomHash invariance', () => {
  it('builds a room-only link when config has no surviving fields', () => {
    expect(buildSetupLink('lobby', {}, { origin: ORIGIN, pathname: PATHNAME })).toBe(
      `${ORIGIN}${PATHNAME}#room=lobby`,
    )
    expect(
      buildSetupLink(
        'My Room',
        { relays: ['http://bad.example'] },
        { origin: ORIGIN, pathname: PATHNAME },
      ),
    ).toBe(`${ORIGIN}${PATHNAME}#room=my-room`)
  })

  it('builds a setup-only link when room is null (and ignores sealed without a room)', () => {
    const link = buildSetupLink(
      null,
      { relays: ['wss://relay.example'], autoJoinLobby: false },
      { origin: ORIGIN, pathname: PATHNAME, sealed: true },
    )
    expect(link).not.toBeNull()
    const parsedUrl = new URL(link!)
    expect(parsedUrl.origin).toBe(ORIGIN)
    expect(parsedUrl.pathname).toBe(PATHNAME)
    expect(parsedUrl.hash.startsWith('#setup=')).toBe(true)
    expect(parsedUrl.hash).not.toContain('s=1')
    expect(parseRoomHash(parsedUrl.hash)).toBeNull()
    expect(parseSetupHash(parsedUrl.hash)).toEqual({
      v: 1,
      relays: ['wss://relay.example'],
      autoJoinLobby: false,
    })
  })

  it('builds a combined room + setup link and preserves companion parseRoomHash', () => {
    const link = buildSetupLink(
      'My Room',
      { relays: ['wss://relay.example'], iceServers: [{ urls: 'stun:stun.example:3478' }] },
      { origin: ORIGIN, pathname: PATHNAME },
    )
    expect(link).not.toBeNull()
    const hash = new URL(link!).hash
    expect(hash).toMatch(/^#room=my-room&setup=/)

    expect(parseRoomHash(hash)).toEqual({ name: 'my-room', sealed: false })
    expect(parseSetupHash(hash)).toEqual({
      v: 1,
      relays: ['wss://relay.example'],
      iceServers: [{ urls: 'stun:stun.example:3478' }],
    })
  })

  it('builds a sealed room + setup link (#room=my-room&s=1&setup=…)', () => {
    const link = buildSetupLink(
      'my-room',
      { autoJoinLobby: false },
      { origin: ORIGIN, pathname: PATHNAME, sealed: true },
    )
    expect(link).not.toBeNull()
    const hash = new URL(link!).hash
    expect(hash).toMatch(/^#room=my-room&s=1&setup=/)

    expect(parseRoomHash(hash)).toEqual({ name: 'my-room', sealed: true })
    expect(parseSetupHash(hash)).toEqual({ v: 1, autoJoinLobby: false })
  })

  it('returns null when neither room nor setup fields are present', () => {
    expect(buildSetupLink(null, {}, { origin: ORIGIN, pathname: PATHNAME })).toBeNull()
    expect(
      buildSetupLink(
        null,
        { relays: ['http://bad.example'] },
        { origin: ORIGIN, pathname: PATHNAME },
      ),
    ).toBeNull()
  })

  it('returns null when an explicitly requested room name is invalid', () => {
    for (const badRoom of ['', '   ', '!!', 'my.room', 'a'.repeat(33)]) {
      expect(
        buildSetupLink(
          badRoom,
          { relays: ['wss://relay.example'] },
          { origin: ORIGIN, pathname: PATHNAME },
        ),
      ).toBeNull()
    }
  })

  it('keeps parseRoomHash completely unaffected by valid or invalid &setup= segments', () => {
    const validParam = buildSetupParam({ relays: ['wss://relay.example'] })!
    expect(parseRoomHash(`#room=dev&setup=${validParam}`)).toEqual({ name: 'dev', sealed: false })
    expect(parseRoomHash(`#room=dev&s=1&setup=${validParam}`)).toEqual({
      name: 'dev',
      sealed: true,
    })
    // Invalid / corrupt / oversize setup param never breaks room parsing
    expect(parseRoomHash('#room=dev&setup=!!!junk!!!')).toEqual({ name: 'dev', sealed: false })
    expect(parseRoomHash(`#room=dev&s=1&setup=${'A'.repeat(600)}`)).toEqual({
      name: 'dev',
      sealed: true,
    })
    expect(parseSetupHash('#room=dev&setup=!!!junk!!!')).toBeNull()
  })

  it('falls back to window.location origin and pathname when options omit them', () => {
    vi.stubGlobal('window', {
      location: { origin: 'https://app.gritos.example', pathname: '/sub/' },
    })
    try {
      const link = buildSetupLink('lobby', { autoJoinLobby: false })
      expect(link).not.toBeNull()
      expect(link!.startsWith('https://app.gritos.example/sub/#room=lobby&setup=')).toBe(true)
      expect(parseSetupHash(new URL(link!).hash)).toEqual({ v: 1, autoJoinLobby: false })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('never accepts or encodes a room password or passphrase (RF-05)', () => {
    const smuggledConfig = {
      relays: ['wss://relay.example'],
      password: 'do-not-leak-password',
      passphrase: 'do-not-leak-passphrase',
    } as unknown as SetupConfig
    const smuggledOptions = {
      origin: ORIGIN,
      pathname: PATHNAME,
      sealed: true,
      password: 'do-not-leak-option-password',
      passphrase: 'do-not-leak-option-passphrase',
    } as unknown as Parameters<typeof buildSetupLink>[2]

    const link = buildSetupLink('secret-room', smuggledConfig, smuggledOptions)
    expect(link).not.toBeNull()
    expect(link).not.toContain('password')
    expect(link).not.toContain('passphrase')
    expect(link).not.toContain('do-not-leak')

    const hash = new URL(link!).hash
    const param = hash.split('&').find((part) => part.startsWith(SETUP_HASH_PARAM))!
    const wire = decodeRawParam(param.slice(SETUP_HASH_PARAM.length))
    expect(wire).not.toContain('password')
    expect(wire).not.toContain('passphrase')
    expect(wire).not.toContain('do-not-leak')
  })
})

describe('whitespace-tolerant, percent-encoded, and multi-param parsing', () => {
  it('tolerates missing leading #, whitespace wraps, percent-encoding, and arbitrary param order', () => {
    // Pick a payload whose standard base64 contains ALL three special base64
    // characters ('+', '/', and trailing '=') so every special character is
    // exercised through both raw URLs and encodeURIComponent.
    const config: SetupConfig = {
      relays: ['wss://relay.example/?a=1&b=2'],
      iceServers: [{ urls: 'turn:t.example:3478', username: 'a??a?>b??b?>c??c?>' }],
      autoJoinLobby: false,
    }
    const param = buildSetupParam(config)!
    expect(param).toContain('+')
    expect(param).toContain('/')
    expect(param).toContain('=')

    // Leading '#' omitted
    expect(parseSetupHash(`setup=${param}`)).toEqual({
      v: 1,
      ...config,
    })

    // Whitespace wraps (spaces, tabs, CRLF)
    const wrapped = `${param.slice(0, 12)} \n\t ${param.slice(12, 24)}\r\n${param.slice(24)} `
    expect(parseSetupHash(`#setup=${wrapped}`)).toEqual({
      v: 1,
      ...config,
    })

    // Percent-encoded base64 (+ -> %2B, / -> %2F, = -> %3D) plus encoded whitespace
    const percentEncoded = `${encodeURIComponent(param.slice(0, 16))}%20%0A${encodeURIComponent(param.slice(16))}`
    expect(parseSetupHash(`#setup=${percentEncoded}`)).toEqual({
      v: 1,
      ...config,
    })

    // Arbitrary param positions in hash
    expect(parseSetupHash(`#setup=${param}&room=lobby`)).toEqual({ v: 1, ...config })
    expect(parseSetupHash(`#other=1&setup=${param}&more=2`)).toEqual({ v: 1, ...config })

    // Round-trip through WHATWG URL parser preserves raw +, /, = in hash
    const link = buildSetupLink('lobby', config, { origin: ORIGIN, pathname: PATHNAME })!
    expect(parseSetupHash(new URL(link).hash)).toEqual({ v: 1, ...config })
    expect(parseRoomHash(new URL(link).hash)).toEqual({ name: 'lobby', sealed: false })
  })
})
