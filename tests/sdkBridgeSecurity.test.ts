// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { createGritosIframeHost, type GritosBridgeEventName, type GritosBridgeViolation } from '../src/sdkBridge/host'
import { connectGritosIframeBridge } from '../src/sdkBridge/iframe'
import { BRIDGE_PROTOCOL, hostSendFrame, parseHostFrame, parseIframeFrame, type BridgeIframeFrame } from '../src/sdkBridge/protocol'

/**
 * Issue #440 — the sandboxed-iframe bridge's DOM halves, attacked the way
 * a hostile page would attack them: spoofed origins, foreign senders,
 * malformed and oversized payloads, wildcard configurations. Every
 * rejection path is asserted at BOTH ends, and the outbound rule (never a
 * `"*"` targetOrigin, never a post before a verified peer origin) is
 * pinned on the wire — the exact arguments `postMessage` received.
 */

const HOST_ORIGIN = 'https://news.example'
const CHAT_ORIGIN = 'https://chat.example'

/** A stand-in for the iframe's `contentWindow` with a recorded postMessage. */
function fakeContentWindow(): { postMessage: Mock } & Window {
  return { postMessage: vi.fn() } as unknown as { postMessage: Mock } & Window
}

/** An iframe element whose contentWindow is the given fake (no async load). */
function fakeIframe(contentWindow: Window): HTMLIFrameElement {
  const iframe = document.createElement('iframe')
  Object.defineProperty(iframe, 'contentWindow', { value: contentWindow })
  return iframe
}

/** Dispatches one `message` event on the test window, the way a sender would. */
function inbound(origin: string, source: unknown, data: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { origin, source: source as MessageEventSource, data }))
}

/** A stub chat element with the bridge's structural surface. */
type StubElement = EventTarget & {
  appId: string
  room: string
  mode: 'inline' | 'launcher'
  send: Mock
  leave: Mock
  emit: (name: string, detail: unknown) => void
}

function stubElement(): StubElement {
  const target = new EventTarget() as unknown as StubElement
  target.appId = 'demo-app'
  target.room = 'lobby'
  target.mode = 'inline'
  target.send = vi.fn()
  target.leave = vi.fn(() => Promise.resolve())
  target.emit = (name, detail) => {
    target.dispatchEvent(new CustomEvent(name, { detail }))
  }
  return target
}

/** Wires one bridge over a stub element and a recorded target window. */
function bridgeHarness(allowedOrigins: readonly string[]) {
  const element = stubElement()
  const target = fakeContentWindow()
  const violations: string[] = []
  const bridge = connectGritosIframeBridge({
    element,
    allowedOrigins,
    targetWindow: target as unknown as Window,
    onViolation: (reason) => violations.push(reason),
  })
  return { element, target, violations, bridge }
}

/** The valid ready frame a widget iframe would publish. */
function readyFrame(): Record<string, unknown> {
  return {
    gritos: BRIDGE_PROTOCOL,
    dir: 'iframe',
    event: 'ready',
    detail: { appId: 'demo-app', room: 'lobby', mode: 'inline' },
  }
}

/** A valid widget `gritos:message` detail for the projection tests. */
function messageDetail(text = 'hello'): Record<string, unknown> {
  return {
    roomId: 'room-1',
    direction: 'incoming',
    message: {
      id: 'env-1',
      roomId: 'room-1',
      authorId: 'peer-1',
      authorNick: 'fox-bold',
      text,
      ts: 1,
      own: false,
      encrypted: true,
      status: 'sent',
    },
  }
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('host end: origin isolation', () => {
  it('delivers a valid frame from an allowed origin to the typed sink', () => {
    const iframe = fakeIframe(fakeContentWindow() as unknown as Window)
    const events: { name: GritosBridgeEventName; detail: unknown }[] = []
    const host = createGritosIframeHost({ iframe, allowedOrigins: [CHAT_ORIGIN], onEvent: (name, detail) => events.push({ name, detail }) })
    inbound(CHAT_ORIGIN, iframe.contentWindow, readyFrame())
    host.destroy()
    expect(events).toEqual([{ name: 'ready', detail: { appId: 'demo-app', room: 'lobby', mode: 'inline' } }])
  })

  it('rejects a SPOOFED origin (not on the allow-list) before touching the payload', () => {
    const iframe = fakeIframe(fakeContentWindow() as unknown as Window)
    const onEvent = vi.fn()
    const violations: GritosBridgeViolation[] = []
    const host = createGritosIframeHost({
      iframe,
      allowedOrigins: [CHAT_ORIGIN],
      onEvent,
      onViolation: (violation) => violations.push(violation),
    })
    inbound('https://evil.example', iframe.contentWindow, readyFrame())
    inbound(`${CHAT_ORIGIN}:8443`, iframe.contentWindow, readyFrame())
    inbound(`http://${CHAT_ORIGIN.replace('https://', '')}`, iframe.contentWindow, readyFrame())
    host.destroy()
    expect(onEvent).not.toHaveBeenCalled()
    expect(violations).toEqual([
      { kind: 'origin-not-allowed', origin: 'https://evil.example' },
      { kind: 'origin-not-allowed', origin: `${CHAT_ORIGIN}:8443` },
      { kind: 'origin-not-allowed', origin: `http://${CHAT_ORIGIN.replace('https://', '')}` },
    ])
  })

  it('rejects a foreign SOURCE even from an allowed origin (same-origin impostor)', () => {
    const iframe = fakeIframe(fakeContentWindow() as unknown as Window)
    const onEvent = vi.fn()
    const violations: GritosBridgeViolation[] = []
    const host = createGritosIframeHost({
      iframe,
      allowedOrigins: [CHAT_ORIGIN],
      onEvent,
      onViolation: (violation) => violations.push(violation),
    })
    // Right origin, WRONG window: a second window from the same origin.
    inbound(CHAT_ORIGIN, {} as Window, readyFrame())
    // A null source (no verified sender) is equally a mismatch.
    inbound(CHAT_ORIGIN, null, readyFrame())
    host.destroy()
    expect(onEvent).not.toHaveBeenCalled()
    expect(violations).toEqual([
      { kind: 'source-mismatch', origin: CHAT_ORIGIN },
      { kind: 'source-mismatch', origin: CHAT_ORIGIN },
    ])
  })

  it('refuses a wildcard allow-list at construction time', () => {
    const iframe = fakeIframe(fakeContentWindow() as unknown as Window)
    expect(() =>
      createGritosIframeHost({ iframe, allowedOrigins: ['*'], onEvent: vi.fn() }),
    ).toThrow(/wildcard/)
    expect(() =>
      createGritosIframeHost({ iframe, allowedOrigins: [], onEvent: vi.fn() }),
    ).toThrow(/must not be empty/)
  })
})

describe('host end: schema validation', () => {
  it('rejects malformed payloads with the structured reason', () => {
    const iframe = fakeIframe(fakeContentWindow() as unknown as Window)
    const onEvent = vi.fn()
    const violations: GritosBridgeViolation[] = []
    const host = createGritosIframeHost({
      iframe,
      allowedOrigins: [CHAT_ORIGIN],
      onEvent,
      onViolation: (violation) => violations.push(violation),
    })
    inbound(CHAT_ORIGIN, iframe.contentWindow, 'not an object')
    inbound(CHAT_ORIGIN, iframe.contentWindow, { gritos: 'gritos/other/v1', dir: 'iframe', event: 'ready', detail: {} })
    inbound(CHAT_ORIGIN, iframe.contentWindow, null)
    host.destroy()
    expect(onEvent).not.toHaveBeenCalled()
    expect(violations.map((violation) => violation)).toEqual([
      { kind: 'schema', reason: 'not-an-object' },
      { kind: 'schema', reason: 'wrong-protocol' },
      { kind: 'schema', reason: 'not-an-object' },
    ])
  })

  it('rejects oversized payloads (the frame cap fires before deep parsing)', () => {
    const iframe = fakeIframe(fakeContentWindow() as unknown as Window)
    const onEvent = vi.fn()
    const violations: GritosBridgeViolation[] = []
    const host = createGritosIframeHost({
      iframe,
      allowedOrigins: [CHAT_ORIGIN],
      onEvent,
      onViolation: (violation) => violations.push(violation),
    })
    inbound(CHAT_ORIGIN, iframe.contentWindow, {
      gritos: BRIDGE_PROTOCOL,
      dir: 'iframe',
      event: 'ready',
      detail: { appId: 'a'.repeat(20_000), room: '', mode: 'inline' },
    })
    host.destroy()
    expect(onEvent).not.toHaveBeenCalled()
    expect(violations).toEqual([{ kind: 'schema', reason: 'too-large' }])
  })

  it('ignores frames after destroy()', () => {
    const iframe = fakeIframe(fakeContentWindow() as unknown as Window)
    const onEvent = vi.fn()
    const host = createGritosIframeHost({ iframe, allowedOrigins: [CHAT_ORIGIN], onEvent })
    host.destroy()
    inbound(CHAT_ORIGIN, iframe.contentWindow, readyFrame())
    expect(onEvent).not.toHaveBeenCalled()
  })
})

describe('host end: outbound targeting (never "*")', () => {
  it('throws on send/leave before any verified inbound frame fixed the peer origin', () => {
    const iframe = fakeIframe(fakeContentWindow() as unknown as Window)
    const host = createGritosIframeHost({ iframe, allowedOrigins: [CHAT_ORIGIN], onEvent: vi.fn() })
    expect(() => host.send('hi')).toThrow(/never to "\*"/)
    expect(() => host.leave()).toThrow(/never to "\*"/)
    expect((iframe.contentWindow as unknown as { postMessage: Mock }).postMessage).not.toHaveBeenCalled()
    host.destroy()
  })

  it('posts commands to the EXACT verified origin — the wire never carries "*"', () => {
    const content = fakeContentWindow()
    const iframe = fakeIframe(content as unknown as Window)
    const host = createGritosIframeHost({ iframe, allowedOrigins: [CHAT_ORIGIN], onEvent: vi.fn() })
    inbound(CHAT_ORIGIN, content as unknown as Window, readyFrame())
    host.send('hello from the host')
    host.leave()
    host.destroy()
    const calls = content.postMessage.mock.calls as unknown as [unknown, string][]
    expect(calls).toHaveLength(2)
    for (const [frame, targetOrigin] of calls) {
      expect(targetOrigin).toBe(CHAT_ORIGIN)
      expect(targetOrigin).not.toBe('*')
      expect(parseHostFrame(frame).ok).toBe(true)
    }
    expect((calls[0]![0] as { command: string; text: string }).command).toBe('send')
    expect((calls[0]![0] as { text: string }).text).toBe('hello from the host')
    expect((calls[1]![0] as { command: string }).command).toBe('leave')
  })

  it('pins the peer origin to the origin of the verified frame, switching on re-verification', () => {
    const content = fakeContentWindow()
    const iframe = fakeIframe(content as unknown as Window)
    // Two allowed origins (a staging and a production chat host, say).
    const host = createGritosIframeHost({
      iframe,
      allowedOrigins: [CHAT_ORIGIN, 'https://staging.chat.example'],
      onEvent: vi.fn(),
    })
    inbound(CHAT_ORIGIN, content as unknown as Window, readyFrame())
    host.send('first')
    inbound('https://staging.chat.example', content as unknown as Window, readyFrame())
    host.send('second')
    host.destroy()
    const targetOrigins = (content.postMessage.mock.calls as unknown as [unknown, string][]).map(
      ([, targetOrigin]) => targetOrigin,
    )
    expect(targetOrigins).toEqual([CHAT_ORIGIN, 'https://staging.chat.example'])
  })

  it('validates send() arguments before posting', () => {
    const content = fakeContentWindow()
    const iframe = fakeIframe(content as unknown as Window)
    const host = createGritosIframeHost({ iframe, allowedOrigins: [CHAT_ORIGIN], onEvent: vi.fn() })
    inbound(CHAT_ORIGIN, content as unknown as Window, readyFrame())
    expect(() => host.send('   ')).toThrow(/non-empty string/)
    expect(() => host.send('x'.repeat(4001))).toThrow(/cap/)
    expect(content.postMessage).not.toHaveBeenCalled()
    host.destroy()
  })
})

describe('iframe end: command intake', () => {
  it('applies a valid send command to element.send and leave to element.leave', () => {
    const { element, bridge } = bridgeHarness([HOST_ORIGIN])
    inbound(HOST_ORIGIN, window, hostSendFrame('hello from the host'))
    inbound(HOST_ORIGIN, window, { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'leave' })
    bridge.destroy()
    expect(element.send).toHaveBeenCalledWith('hello from the host')
    expect(element.leave).toHaveBeenCalledTimes(1)
  })

  it('ignores commands from a disallowed origin (spoofed host)', () => {
    const { element, violations, bridge } = bridgeHarness([HOST_ORIGIN])
    inbound('https://evil.example', window, hostSendFrame('inject me'))
    bridge.destroy()
    expect(element.send).not.toHaveBeenCalled()
    expect(violations).toEqual(['origin-not-allowed'])
  })

  it('ignores malformed and oversized commands (schema pass)', () => {
    const { element, violations, bridge } = bridgeHarness([HOST_ORIGIN])
    inbound(HOST_ORIGIN, window, 'send: hello')
    inbound(HOST_ORIGIN, window, { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'send', text: 'x'.repeat(20_000) })
    inbound(HOST_ORIGIN, window, { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'purge-history' })
    inbound(HOST_ORIGIN, window, { gritos: BRIDGE_PROTOCOL, dir: 'host', command: 'send', text: 'ok', hijack: true })
    bridge.destroy()
    expect(element.send).not.toHaveBeenCalled()
    expect(violations).toEqual(['not-an-object', 'too-large', 'unknown-command', 'unknown-key'])
  })

  it('stops applying commands after destroy()', () => {
    const { element, bridge } = bridgeHarness([HOST_ORIGIN])
    bridge.destroy()
    inbound(HOST_ORIGIN, window, hostSendFrame('too late'))
    expect(element.send).not.toHaveBeenCalled()
  })
})

describe('iframe end: outbound event projection', () => {
  it('publishes ready on connect to the single configured origin, never "*"', () => {
    const { target, bridge } = bridgeHarness([HOST_ORIGIN])
    bridge.destroy()
    const calls = target.postMessage.mock.calls as unknown as [BridgeIframeFrame, string][]
    expect(calls).toHaveLength(1)
    const [frame, targetOrigin] = calls[0]!
    expect(targetOrigin).toBe(HOST_ORIGIN)
    expect(targetOrigin).not.toBe('*')
    expect(frame).toEqual({
      gritos: BRIDGE_PROTOCOL,
      dir: 'iframe',
      event: 'ready',
      detail: { appId: 'demo-app', room: 'lobby', mode: 'inline' },
    })
  })

  it('withholds outbound frames in multi-origin mode until a verified command fixes the peer', () => {
    const { element, target, bridge } = bridgeHarness([HOST_ORIGIN, 'https://mirror.example'])
    // No post yet: two candidate hosts, none verified. `ready` itself is withheld.
    expect(target.postMessage).not.toHaveBeenCalled()
    element.emit('gritos:message', messageDetail())
    // Pre-verification frames are DROPPED, never broadcast to a guess.
    expect(target.postMessage).not.toHaveBeenCalled()
    // A verified command pins the peer; only THEN do outbound frames flow —
    // and exclusively to the verified origin.
    inbound(HOST_ORIGIN, window, hostSendFrame('ping'))
    element.emit('gritos:message', messageDetail())
    const calls = target.postMessage.mock.calls as unknown as [BridgeIframeFrame, string][]
    expect(calls).toHaveLength(1)
    expect(calls[0]![1]).toBe(HOST_ORIGIN)
    bridge.destroy()
  })

  it('projects a message event field-by-field and validates the frame before posting', () => {
    const { element, target, bridge } = bridgeHarness([HOST_ORIGIN])
    inbound(HOST_ORIGIN, window, hostSendFrame('arm the channel'))
    element.emit('gritos:message', {
      roomId: 'room-1',
      direction: 'incoming',
      message: {
        id: 'env-1',
        roomId: 'room-1',
        authorId: 'peer-1',
        authorNick: 'a-very-long-nickname-that-exceeds-the-cap-and-keeps-going',
        text: 'hello',
        ts: 1,
        own: false,
        encrypted: true,
        sealed: true,
        status: 'delivered',
        recovered: true,
      },
    })
    element.emit('gritos:error', { code: 'room_name_invalid', params: { name: 'bad name' } })
    element.emit('gritos:closed', { reason: 'panic' })
    bridge.destroy()
    const frames = (target.postMessage.mock.calls as unknown as [BridgeIframeFrame, string][])
      .map(([frame]) => frame)
    // Every posted frame passes the same strict parser the host runs.
    for (const frame of frames) expect(parseIframeFrame(frame).ok).toBe(true)
    const message = frames.find((frame) => frame.event === 'message')
    expect(message).toMatchObject({
      event: 'message',
      detail: {
        roomId: 'room-1',
        direction: 'incoming',
        message: {
          id: 'env-1',
          authorNick: 'a-very-long-nickname-tha',
          sealed: true,
          status: 'delivered',
          recovered: true,
        },
      },
    })
    expect(frames.find((frame) => frame.event === 'error')).toMatchObject({
      detail: { code: 'room_name_invalid', params: { name: 'bad name' } },
    })
    expect(frames.find((frame) => frame.event === 'closed')).toEqual({
      gritos: BRIDGE_PROTOCOL,
      dir: 'iframe',
      event: 'closed',
      detail: { reason: 'panic' },
    })
  })

  it('clamps hostile payloads instead of broadcasting: every frame posts to the exact origin', () => {
    // The projection clamps oversized hostile text to the documented cap,
    // so the frame stays VALID — and every posted frame still carries the
    // single configured origin, never "*".
    const element = stubElement()
    const target = fakeContentWindow()
    const bridge = connectGritosIframeBridge({
      element,
      allowedOrigins: [HOST_ORIGIN],
      targetWindow: target as unknown as Window,
    })
    inbound(HOST_ORIGIN, window, hostSendFrame('arm'))
    element.emit('gritos:message', messageDetail('x'.repeat(20_000)))
    bridge.destroy()
    const calls = target.postMessage.mock.calls as unknown as [BridgeIframeFrame, string][]
    expect(calls).toHaveLength(2) // ready + the clamped message
    for (const [frame, targetOrigin] of calls) {
      expect(targetOrigin).toBe(HOST_ORIGIN)
      expect(targetOrigin).not.toBe('*')
      expect(parseIframeFrame(frame).ok).toBe(true)
    }
    const message = calls.find(([frame]) => frame.event === 'message')
    expect((message![0].detail as { message: { text: string } }).message.text).toHaveLength(4000)
  })
})

describe('integration: the real <gritos-chat> element through the bridge', () => {
  it('publishes the launcher widget\'s ready state as a validated frame', async () => {
    // The launcher joins NOTHING until the drawer opens (issue #438), so
    // this integration needs no fake transport.
    const { GritosChatElement } = await import('../src/widget')
    const element = new GritosChatElement()
    element.setAttribute('app-id', 'bridge-demo')
    element.setAttribute('room', 'support-line')
    element.setAttribute('mode', 'launcher')
    document.body.appendChild(element)

    const target = fakeContentWindow()
    const bridge = connectGritosIframeBridge({
      element,
      allowedOrigins: [HOST_ORIGIN],
      targetWindow: target as unknown as Window,
    })
    await vi.waitFor(() => expect(target.postMessage).toHaveBeenCalled())
    bridge.destroy()
    element.destroy()

    const calls = target.postMessage.mock.calls as unknown as [unknown, string][]
    expect(calls).toHaveLength(1)
    const [frame, targetOrigin] = calls[0]!
    expect(targetOrigin).toBe(HOST_ORIGIN)
    const parsed = parseIframeFrame(frame)
    expect(parsed).toEqual({
      ok: true,
      value: {
        gritos: BRIDGE_PROTOCOL,
        dir: 'iframe',
        event: 'ready',
        detail: { appId: 'bridge-demo', room: 'support-line', mode: 'launcher' },
      },
    })
  })
})
