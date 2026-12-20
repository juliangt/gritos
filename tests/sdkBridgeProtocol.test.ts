import { describe, expect, it } from 'vitest'
import {
  BRIDGE_FRAME_MAX_CHARS,
  BRIDGE_PROTOCOL,
  BRIDGE_TEXT_MAX_CHARS,
  hostLeaveFrame,
  hostSendFrame,
  iframeEventFrame,
  parseHostFrame,
  parseIframeFrame,
} from '../src/sdkBridge/protocol'
import { isOriginAllowed, normalizeBridgeOrigins } from '../src/sdkBridge/origins'

/**
 * Issue #440 — the sandboxed-iframe bridge's schema half. These tests pin
 * the STRICT validation contract both ends run over every inbound frame:
 * the envelope tag and direction, the exact-key shapes, the length caps
 * and the whole-frame size cap. The DOM-side origin rules have their own
 * suite (sdkBridgeSecurity.test.ts); this one is the pure, exhaustive pass.
 */

/** A valid projected message frame (the happy-path fixture). */
function validMessageFrame(
  messageOverrides: Record<string, unknown> = {},
  detailOverrides: Record<string, unknown> = {},
  frameOverrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    gritos: BRIDGE_PROTOCOL,
    dir: 'iframe',
    event: 'message',
    detail: {
      roomId: 'room-1',
      direction: 'incoming',
      message: {
        id: 'env-1',
        roomId: 'room-1',
        authorId: 'peer-1',
        authorNick: 'fox-bold',
        text: 'hello',
        ts: 1_700_000_000_000,
        own: false,
        encrypted: true,
        status: 'sent',
        ...messageOverrides,
      },
      ...detailOverrides,
    },
    ...frameOverrides,
  }
}

describe('origin allow-list (both ends)', () => {
  it('normalizes entries to exact origins and dedupes', () => {
    expect(normalizeBridgeOrigins(['HTTPS://Chat.Example', 'https://chat.example'])).toEqual([
      'https://chat.example',
    ])
    expect(
      normalizeBridgeOrigins(['https://chat.example:8443', 'http://localhost:5173']),
    ).toEqual(['https://chat.example:8443', 'http://localhost:5173'])
  })

  it('throws on the wildcard "*" — the bridge cannot be configured broadcast', () => {
    expect(() => normalizeBridgeOrigins(['*'])).toThrow(/wildcard/)
    expect(() => normalizeBridgeOrigins(['https://chat.example', '*'])).toThrow(/wildcard/)
  })

  it('throws on empty lists, junk, paths, credentials and non-http(s) schemes', () => {
    expect(() => normalizeBridgeOrigins([])).toThrow(/must not be empty/)
    expect(() => normalizeBridgeOrigins(['not an origin'])).toThrow(/invalid origin/)
    expect(() => normalizeBridgeOrigins(['https://chat.example/chat'])).toThrow(/bare origins/)
    expect(() => normalizeBridgeOrigins(['https://user:pw@chat.example'])).toThrow(/bare origins/)
    expect(() => normalizeBridgeOrigins(['ftp://chat.example'])).toThrow(/http\(s\) origins/)
    expect(() => normalizeBridgeOrigins(['wss://chat.example'])).toThrow(/http\(s\) origins/)
    expect(() => normalizeBridgeOrigins([' https://chat.example'])).toThrow(/invalid origin/)
  })

  it('matches inbound origins by exact string equality only', () => {
    const allowed = normalizeBridgeOrigins(['https://chat.example'])
    expect(isOriginAllowed('https://chat.example', allowed)).toBe(true)
    expect(isOriginAllowed('https://evil.example', allowed)).toBe(false)
    expect(isOriginAllowed('https://chat.example.evil.com', allowed)).toBe(false)
    expect(isOriginAllowed('https://chat.example:8443', allowed)).toBe(false)
    expect(isOriginAllowed('http://chat.example', allowed)).toBe(false)
    expect(isOriginAllowed('*', allowed)).toBe(false)
    expect(isOriginAllowed(undefined, allowed)).toBe(false)
    expect(isOriginAllowed(null, allowed)).toBe(false)
    expect(isOriginAllowed(123, allowed)).toBe(false)
  })
})

describe('iframe → host frames: envelope', () => {
  it('accepts a valid frame and normalizes the envelope', () => {
    const parsed = parseIframeFrame(validMessageFrame())
    expect(parsed.ok).toBe(true)
    if (parsed.ok && parsed.value.event === 'message') {
      expect(parsed.value.detail.message.text).toBe('hello')
    } else {
      expect.unreachable('the message frame must parse')
    }
  })

  it('rejects non-objects, arrays, strings and numbers', () => {
    for (const raw of [null, undefined, 42, 'frame', [], true]) {
      const parsed = parseIframeFrame(raw)
      expect(parsed).toEqual({ ok: false, reason: 'not-an-object' })
    }
  })

  it('rejects a wrong or missing protocol tag (spoofed or stale frames)', () => {
    expect(parseIframeFrame({ ...validMessageFrame(), gritos: 'gritos/iframe-bridge/v2' }).ok).toBe(false)
    expect(parseIframeFrame({ ...validMessageFrame(), gritos: 1 })).toEqual({
      ok: false,
      reason: 'wrong-protocol',
    })
    const { gritos: _tag, ...frame } = validMessageFrame()
    expect(parseIframeFrame(frame)).toEqual({ ok: false, reason: 'wrong-protocol' })
  })

  it('rejects frames without the iframe direction marker', () => {
    expect(parseIframeFrame({ ...validMessageFrame(), dir: 'host' })).toEqual({
      ok: false,
      reason: 'wrong-direction',
    })
  })

  it('rejects unknown envelope keys — attacker fields cannot ride through', () => {
    expect(
      parseIframeFrame({ ...validMessageFrame(), injected: 'https://evil.example' }),
    ).toEqual({ ok: false, reason: 'unknown-key' })
    expect(parseIframeFrame({ ...validMessageFrame(), detail: undefined, extra: 1 })).toEqual({
      ok: false,
      reason: 'unknown-key',
    })
  })

  it('rejects oversized frames before deep inspection', () => {
    const bloated = validMessageFrame({ text: 'a'.repeat(BRIDGE_FRAME_MAX_CHARS + 1) })
    expect(parseIframeFrame(bloated)).toEqual({ ok: false, reason: 'too-large' })
    expect(BRIDGE_FRAME_MAX_CHARS).toBe(16_384)
  })

  it('rejects circular structures (they cannot be trusted to stringify)', () => {
    const circular: Record<string, unknown> = { gritos: BRIDGE_PROTOCOL, dir: 'iframe' }
    circular.self = circular
    expect(parseIframeFrame(circular).ok).toBe(false)
  })
})

describe('iframe → host frames: event + detail projections', () => {
  it('rejects unknown event names', () => {
    expect(parseIframeFrame({ ...validMessageFrame(), event: 'history' })).toEqual({
      ok: false,
      reason: 'unknown-event',
    })
    expect(parseIframeFrame({ ...validMessageFrame(), event: 7 })).toEqual({
      ok: false,
      reason: 'unknown-event',
    })
  })

  it('ready: accepts the projection, rejects unknown keys and bad modes', () => {
    const ready = {
      gritos: BRIDGE_PROTOCOL,
      dir: 'iframe',
      event: 'ready',
      detail: { appId: 'my-app', room: 'lobby', mode: 'inline' },
    }
    expect(parseIframeFrame(ready).ok).toBe(true)
    expect(parseIframeFrame({ ...ready, detail: { ...ready.detail, surprise: 1 } })).toEqual({
      ok: false,
      reason: 'unknown-key',
    })
    expect(
      parseIframeFrame({ ...ready, detail: { ...ready.detail, mode: 'modal' } }),
    ).toEqual({ ok: false, reason: 'bad-detail' })
    expect(parseIframeFrame({ ...ready, detail: { ...ready.detail, room: 42 } })).toEqual({
      ok: false,
      reason: 'bad-detail',
    })
  })

  it('message: rejects unknown detail keys and hostile field types', () => {
    expect(
      parseIframeFrame(validMessageFrame({}, { onmouseover: 'alert(1)' })),
    ).toEqual({ ok: false, reason: 'unknown-key' })
    expect(
      parseIframeFrame(validMessageFrame({ ts: Number.NaN })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
    expect(
      parseIframeFrame(validMessageFrame({ status: 'read' })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
    expect(
      parseIframeFrame(validMessageFrame({ own: 'yes' })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
    expect(
      parseIframeFrame(validMessageFrame({ sealed: 'true' })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
    expect(
      parseIframeFrame(validMessageFrame({}, { message: 'i am a string' })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
  })

  it('message: caps every string field at the documented limits', () => {
    expect(
      parseIframeFrame(validMessageFrame({ text: 'x'.repeat(BRIDGE_TEXT_MAX_CHARS) })).ok,
    ).toBe(true)
    expect(
      parseIframeFrame(validMessageFrame({ text: 'x'.repeat(BRIDGE_TEXT_MAX_CHARS + 1) })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
    expect(parseIframeFrame(validMessageFrame({ authorNick: 'x'.repeat(25) }))).toEqual({
      ok: false,
      reason: 'bad-detail',
    })
    expect(parseIframeFrame(validMessageFrame({ authorNick: 'x'.repeat(24) })).ok).toBe(true)
    expect(parseIframeFrame(validMessageFrame({ id: 'x'.repeat(129) }))).toEqual({
      ok: false,
      reason: 'bad-detail',
    })
  })

  it('peer-change: validates kinds, null-vs-string nickname and the peer count', () => {
    const frame = (detail: Record<string, unknown>) => ({
      gritos: BRIDGE_PROTOCOL,
      dir: 'iframe',
      event: 'peer-change',
      detail,
    })
    expect(
      parseIframeFrame(
        frame({ roomId: 'r', kind: 'joined', peerId: 'p1', nickname: 'fox-bold', peerCount: 2 }),
      ).ok,
    ).toBe(true)
    expect(
      parseIframeFrame(frame({ roomId: 'r', kind: 'joined', peerId: 'p1', nickname: null, peerCount: 0 })),
    ).toEqual({
      ok: true,
      value: {
        gritos: BRIDGE_PROTOCOL,
        dir: 'iframe',
        event: 'peer-change',
        detail: { roomId: 'r', kind: 'joined', peerId: 'p1', nickname: null, peerCount: 0 },
      },
    })
    expect(
      parseIframeFrame(frame({ roomId: 'r', kind: 'barged-in', peerId: 'p1', nickname: null, peerCount: 1 })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
    expect(
      parseIframeFrame(frame({ roomId: 'r', kind: 'joined', peerId: 'p1', nickname: 5, peerCount: 1 })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
    expect(
      parseIframeFrame(frame({ roomId: 'r', kind: 'joined', peerId: 'p1', nickname: null, peerCount: -1 })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
    expect(
      parseIframeFrame(frame({ roomId: 'r', kind: 'joined', peerId: 'p1', nickname: null, peerCount: 1.5 })),
    ).toEqual({ ok: false, reason: 'bad-detail' })
  })

  it('error: validates code/roomId/message caps and a bounded params record', () => {
    const frame = (detail: Record<string, unknown>) => ({
      gritos: BRIDGE_PROTOCOL,
      dir: 'iframe',
      event: 'error',
      detail,
    })
    expect(
      parseIframeFrame(frame({ code: 'room_name_invalid', roomId: 'r', params: { name: 'bad name' } })),
    ).toEqual({
      ok: true,
      value: {
        gritos: BRIDGE_PROTOCOL,
        dir: 'iframe',
        event: 'error',
        detail: { code: 'room_name_invalid', roomId: 'r', params: { name: 'bad name' } },
      },
    })
    expect(parseIframeFrame(frame({ code: 'x'.repeat(65) }))).toEqual({ ok: false, reason: 'bad-detail' })
    expect(parseIframeFrame(frame({ code: 'ok', params: 'not an object' }))).toEqual({
      ok: false,
      reason: 'bad-detail',
    })
    expect(parseIframeFrame(frame({ code: 'ok', params: { deep: { nested: true } } }))).toEqual({
      ok: false,
      reason: 'bad-detail',
    })
    expect(parseIframeFrame(frame({ code: 'ok', roomId: 9 }))).toEqual({
      ok: false,
      reason: 'bad-detail',
    })
  })

  it('closed: only the two documented reasons', () => {
    const frame = (reason: unknown) => ({
      gritos: BRIDGE_PROTOCOL,
      dir: 'iframe',
      event: 'closed',
      detail: { reason },
    })
    expect(parseIframeFrame(frame('panic')).ok).toBe(true)
    expect(parseIframeFrame(frame('user')).ok).toBe(true)
    expect(parseIframeFrame(frame('because-i-said-so'))).toEqual({ ok: false, reason: 'bad-detail' })
  })
})

describe('host → iframe frames (commands)', () => {
  it('accepts send and leave', () => {
    expect(parseHostFrame(hostSendFrame('hello there'))).toEqual({
      ok: true,
      value: { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'send', text: 'hello there' },
    })
    expect(parseHostFrame(hostLeaveFrame())).toEqual({
      ok: true,
      value: { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'leave' },
    })
  })

  it('rejects unknown commands, missing/wrong text, oversized text and junk shapes', () => {
    expect(
      parseHostFrame({ gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'reload', text: 'x' }),
    ).toEqual({ ok: false, reason: 'unknown-command' })
    expect(
      parseHostFrame({ gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'send' }),
    ).toEqual({ ok: false, reason: 'missing-text' })
    expect(
      parseHostFrame({ gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'send', text: 42 }),
    ).toEqual({ ok: false, reason: 'text-not-string' })
    expect(
      parseHostFrame({
        gritos: BRIDGE_PROTOCOL,
        dir: 'host',
        command: 'send',
        text: 'x'.repeat(BRIDGE_TEXT_MAX_CHARS + 1),
      }),
    ).toEqual({ ok: false, reason: 'text-too-long' })
    expect(parseHostFrame({ gritos: BRIDGE_PROTOCOL, dir: 'iframe', command: 'send', text: 'x' })).toEqual({
      ok: false,
      reason: 'wrong-direction',
    })
    expect(parseHostFrame('send now')).toEqual({ ok: false, reason: 'not-an-object' })
    expect(
      parseHostFrame({ gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'leave', sneaky: true }),
    ).toEqual({ ok: false, reason: 'unknown-key' })
    expect(
      parseHostFrame({ gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'send', text: 'x', sneak: 1 }),
    ).toEqual({ ok: false, reason: 'unknown-key' })
  })

  it('accepts text exactly at the engine cap and rejects one char more', () => {
    const atCap = 'a'.repeat(BRIDGE_TEXT_MAX_CHARS)
    expect(parseHostFrame(hostSendFrame(atCap)).ok).toBe(true)
    expect(BRIDGE_TEXT_MAX_CHARS).toBe(4000)
  })
})

describe('frame builder helpers', () => {
  it('iframeEventFrame stamps the envelope and the builders round-trip through the parsers', () => {
    const frame = iframeEventFrame('ready', { appId: 'a', room: 'r', mode: 'launcher' })
    expect(parseIframeFrame(frame)).toEqual({
      ok: true,
      value: {
        gritos: BRIDGE_PROTOCOL,
        dir: 'iframe',
        event: 'ready',
        detail: { appId: 'a', room: 'r', mode: 'launcher' },
      },
    })
    // Every documented event name builds a frame its parser accepts.
    for (const event of ['ready', 'message', 'peer-change', 'error', 'closed'] as const) {
      expect(parseIframeFrame(iframeEventFrame(event, minimalDetailFor(event) as never)).ok).toBe(true)
    }
  })
})

/** The smallest honest detail per event (used for the builder round-trip). */
function minimalDetailFor(event: 'ready' | 'message' | 'peer-change' | 'error' | 'closed'): unknown {
  switch (event) {
    case 'ready':
      return { appId: 'a', room: 'r', mode: 'inline' }
    case 'message':
      return {
        roomId: 'r',
        direction: 'incoming',
        message: {
          id: 'i',
          roomId: 'r',
          authorId: 'p',
          authorNick: 'n',
          text: 't',
          ts: 1,
          own: false,
          encrypted: false,
          status: 'sent',
        },
      }
    case 'peer-change':
      return { roomId: 'r', kind: 'joined', peerId: 'p', nickname: null, peerCount: 1 }
    case 'error':
      return { code: 'widget:no-room' }
    case 'closed':
      return { reason: 'user' }
  }
}
