/**
 * Issue #440 — the HOST end of the sandboxed-iframe bridge: attach this to
 * an `<iframe>` whose document serves `<gritos-chat>` from a DIFFERENT
 * origin (the strict origin-isolation embedding mode; the default same-realm
 * embed and its trade-offs are `docs/sdk-security.md`'s subject).
 *
 * SECURITY CONTRACT (each rule pinned by tests/sdkBridgeSecurity.test.ts):
 *
 * 1. ORIGIN — an inbound frame is processed only when `event.origin`
 *    exactly matches one of the configured origins
 *    (`normalizeBridgeOrigins` throws on `"*"` and on non-origin entries:
 *    the wildcard is structurally impossible, not merely discouraged).
 * 2. SOURCE — the frame's `event.source` must be THIS iframe's current
 *    `contentWindow`: origin identifies the sender's origin, not the
 *    sender — without the source check, a second window from the SAME
 *    allowed origin (or a same-origin attacker page after a navigation)
 *    could impersonate the chat.
 * 3. SCHEMA — the payload then goes through `parseIframeFrame` (strict
 *    exact-key shape, length caps, frame-size cap); violations are REPORTED
 *    through `onViolation` and dropped. Inbound data never reaches the
 *    host application unvalidated.
 * 4. TARGET ORIGIN — outbound frames are posted with the single verified
 *    origin as `targetOrigin`, NEVER `"*"`. Before any verified inbound
 *    frame there is no known peer, so `send()`/`leave()` throw — the host
 *    cannot be tricked into addressing the void with a wildcard.
 *
 * The bridge is deliberately dependency-free and unopinionated about the
 * host framework: three functions in, three functions out.
 */

import { isOriginAllowed, normalizeBridgeOrigins, type BridgeOrigin } from './origins'
import {
  BRIDGE_TEXT_MAX_CHARS,
  hostLeaveFrame,
  hostSendFrame,
  parseIframeFrame,
  type BridgeDetailOf,
  type BridgeEventName,
} from './protocol'

/** The validated widget-event projections the host receives. */
export interface GritosBridgeEventMap {
  ready: BridgeDetailOf<'ready'>
  message: BridgeDetailOf<'message'>
  'peer-change': BridgeDetailOf<'peer-change'>
  error: BridgeDetailOf<'error'>
  closed: BridgeDetailOf<'closed'>
}

export type GritosBridgeEventName = BridgeEventName

/** Why an inbound frame was dropped (surfaced through `onViolation`). */
export type GritosBridgeViolation =
  | { kind: 'origin-not-allowed'; origin: string }
  | { kind: 'source-mismatch'; origin: string }
  | { kind: 'schema'; reason: string }

export interface GritosIframeHostOptions {
  /** The iframe whose document runs the chat widget (cross-origin). */
  readonly iframe: HTMLIFrameElement
  /**
   * The EXACT origins the iframe document may talk from (e.g.
   * `['https://chat.example']`). A `"*"` entry throws: configure real
   * origins.
   */
  readonly allowedOrigins: readonly string[]
  /** The typed event sink (every detail already schema-validated). */
  readonly onEvent: <E extends GritosBridgeEventName>(
    event: E,
    detail: GritosBridgeEventMap[E],
  ) => void
  /** The audit sink for every dropped frame (origin/source/schema). */
  readonly onViolation?: (violation: GritosBridgeViolation, event: MessageEvent) => void
}

/** The handle `createGritosIframeHost` returns. */
export interface GritosIframeHostHandle {
  /**
   * Sends one chat text to the widget (the `send` command). Throws when no
   * verified inbound frame has fixed the peer origin yet, and when the text
   * is blank/oversized (`BRIDGE_TEXT_MAX_CHARS` — the engine's own cap).
   */
  send(text: string): void
  /** Tells the widget to leave its room (the `leave` command). Same rules as `send`. */
  leave(): void
  /** Detaches the message listener (idempotent). The iframe element is untouched. */
  destroy(): void
}

/** Creates the host-side bridge for one sandboxed chat iframe. */
export function createGritosIframeHost(options: GritosIframeHostOptions): GritosIframeHostHandle {
  const allowed: BridgeOrigin[] = normalizeBridgeOrigins(options.allowedOrigins)
  let peerOrigin: BridgeOrigin | null = null

  const onMessage = (event: MessageEvent): void => {
    // 1. Origin: exact allow-list match, enforced before ANY payload touch.
    if (!isOriginAllowed(event.origin, allowed)) {
      options.onViolation?.({ kind: 'origin-not-allowed', origin: String(event.origin) }, event)
      return
    }
    // 2. Source: the frame must be THIS iframe's window, not merely some
    //    window from an allowed origin (a null/foreign source is a mismatch).
    if (event.source !== options.iframe.contentWindow) {
      options.onViolation?.({ kind: 'source-mismatch', origin: event.origin }, event)
      return
    }
    // 3. Schema: strict validation, structured rejection reason.
    const parsed = parseIframeFrame(event.data)
    if (!parsed.ok) {
      options.onViolation?.({ kind: 'schema', reason: parsed.reason }, event)
      return
    }
    // 4. A verified frame fixes the peer origin for outbound targeting.
    peerOrigin = event.origin
    const frame = parsed.value
    switch (frame.event) {
      case 'ready':
        options.onEvent('ready', frame.detail)
        break
      case 'message':
        options.onEvent('message', frame.detail)
        break
      case 'peer-change':
        options.onEvent('peer-change', frame.detail)
        break
      case 'error':
        options.onEvent('error', frame.detail)
        break
      case 'closed':
        options.onEvent('closed', frame.detail)
        break
    }
  }

  window.addEventListener('message', onMessage)

  const post = (frame: unknown): void => {
    if (peerOrigin === null) {
      throw new Error(
        '[gritos-bridge] no verified iframe frame yet: the bridge posts only to a verified origin, never to "*"',
      )
    }
    options.iframe.contentWindow?.postMessage(frame, peerOrigin)
  }

  return {
    send(text: string): void {
      if (typeof text !== 'string' || text.trim() === '') {
        throw new Error('[gritos-bridge] send() requires a non-empty string')
      }
      if (text.length > BRIDGE_TEXT_MAX_CHARS) {
        throw new Error(`[gritos-bridge] send() text exceeds the ${BRIDGE_TEXT_MAX_CHARS}-char cap`)
      }
      post(hostSendFrame(text))
    },
    leave(): void {
      post(hostLeaveFrame())
    },
    destroy(): void {
      window.removeEventListener('message', onMessage)
    },
  }
}
