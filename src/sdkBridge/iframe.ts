/**
 * Issue #440 — the IFRAME end of the sandboxed-iframe bridge: connect it
 * inside the sandboxed document that hosts `<gritos-chat>`, and it talks
 * to the parent page exclusively through validated `postMessage` frames.
 *
 * SECURITY CONTRACT (each rule pinned by tests/sdkBridgeSecurity.test.ts):
 *
 * 1. ORIGIN — an inbound command is applied only when `event.origin`
 *    exactly matches one of the configured host origins; the constructor
 *    throws on `"*"`/junk (see `origins.ts`).
 * 2. SCHEMA — every command goes through `parseHostFrame` (exact keys,
 *    tagged protocol, capped text); violations are reported and dropped.
 * 3. TARGET ORIGIN — every outbound frame is posted to an allow-listed
 *    origin as `targetOrigin`, NEVER `"*"`: with a single configured host
 *    origin that origin is used from the first frame (`ready` included);
 *    with several, outbound frames are WITHHELD (dropped, never broadcast)
 *    until the first VERIFIED inbound command fixes which host we are
 *    talking to. Nothing is ever sent broadcast.
 * 4. PROJECTION — widget events are copied FIELD BY FIELD into the
 *    whitelisted shapes of `protocol.ts` (capped strings, typed booleans)
 *    before serialization; the raw detail objects never ride the wire, and
 *    each built frame is re-validated through `parseIframeFrame` before it
 *    is handed to `postMessage` (a bad projection cannot leave the iframe).
 *
 * The element surface the bridge needs is STRUCTURAL
 * (`GritosIframeBridgeElement`) — the real `<gritos-chat>` satisfies it;
 * tests stub it. The bridge owns NO widget lifecycle: mount the element
 * yourself (or declaratively in the markup), connect the bridge, destroy
 * the bridge handle on teardown.
 */

import type { GritosChatEventName, GritosChatMessageDetail } from '../widget/index'
import { isOriginAllowed, normalizeBridgeOrigins, type BridgeOrigin } from './origins'
import {
  BRIDGE_CODE_MAX_CHARS,
  BRIDGE_ID_MAX_CHARS,
  BRIDGE_MESSAGE_MAX_CHARS,
  BRIDGE_NICK_MAX_CHARS,
  BRIDGE_TEXT_MAX_CHARS,
  iframeEventFrame,
  parseHostFrame,
  parseIframeFrame,
  type BridgeErrorDetail,
  type BridgeHostFrame,
} from './protocol'

/**
 * The structural slice of `<gritos-chat>` the bridge consumes (events +
 * the config getters + the imperative `send`/`leave`); satisfied by the
 * real element and stub-able in tests.
 */
export interface GritosIframeBridgeElement extends EventTarget {
  readonly appId: string
  readonly room: string
  readonly mode: 'inline' | 'launcher'
  send(text: string): void
  leave(): Promise<void>
}

export interface GritosIframeBridgeOptions {
  /** The chat element living in this sandboxed document. */
  readonly element: GritosIframeBridgeElement
  /**
   * The EXACT origins the parent page may command from. With one origin it
   * is also the outbound `targetOrigin` from frame one; with several,
   * outbound frames wait for the first verified command.
   */
  readonly allowedOrigins: readonly string[]
  /** The window to post to (default: this document's `window.parent`). */
  readonly targetWindow?: Window
  /** The audit sink for dropped frames (origin or schema violations). */
  readonly onViolation?: (reason: string, event: MessageEvent) => void
}

/** The handle `connectGritosIframeBridge` returns. */
export interface GritosIframeBridgeHandle {
  /** Detaches the listeners and the widget-event subscriptions (idempotent). */
  destroy(): void
}

// -- field-by-field projections (contract rule 4) ---------------------------

function projectMessageDetail(detail: GritosChatMessageDetail) {
  const message = detail.message
  const clipped = (value: string, max: number): string => value.slice(0, max)
  return {
    roomId: clipped(detail.roomId, BRIDGE_ID_MAX_CHARS),
    direction: detail.direction,
    message: {
      id: clipped(message.id, BRIDGE_ID_MAX_CHARS),
      roomId: clipped(message.roomId, BRIDGE_ID_MAX_CHARS),
      authorId: clipped(message.authorId, BRIDGE_ID_MAX_CHARS),
      authorNick: clipped(message.authorNick, BRIDGE_NICK_MAX_CHARS),
      text: clipped(message.text, BRIDGE_TEXT_MAX_CHARS),
      ts: Number.isFinite(message.ts) ? message.ts : 0,
      own: message.own === true,
      encrypted: message.encrypted === true,
      ...(message.sealed === true ? { sealed: true } : {}),
      ...(message.expiresAt !== undefined && Number.isFinite(message.expiresAt)
        ? { expiresAt: message.expiresAt }
        : {}),
      status: message.status === 'delivered' ? ('delivered' as const) : ('sent' as const),
      ...(message.recovered === true ? { recovered: true } : {}),
    },
  }
}

function projectErrorDetail(code: string, roomId: string | undefined, message: string | undefined, params: Readonly<Record<string, string | number>> | undefined): BridgeErrorDetail {
  const projected: Record<string, string | number> = {}
  if (params !== undefined) {
    for (const [key, value] of Object.entries(params)) {
      const bounded =
        typeof value === 'number' && Number.isFinite(value)
          ? value
          : String(value).slice(0, BRIDGE_MESSAGE_MAX_CHARS)
      projected[key.slice(0, BRIDGE_CODE_MAX_CHARS)] = bounded
    }
  }
  return {
    code: code.slice(0, BRIDGE_CODE_MAX_CHARS),
    ...(roomId !== undefined ? { roomId: roomId.slice(0, BRIDGE_ID_MAX_CHARS) } : {}),
    ...(message !== undefined ? { message: message.slice(0, BRIDGE_MESSAGE_MAX_CHARS) } : {}),
    ...(params !== undefined ? { params: projected } : {}),
  }
}

/** Creates the iframe-side bridge for one chat element. */
export function connectGritosIframeBridge(
  options: GritosIframeBridgeOptions,
): GritosIframeBridgeHandle {
  const allowed: BridgeOrigin[] = normalizeBridgeOrigins(options.allowedOrigins)
  const target = options.targetWindow ?? window.parent
  let peerOrigin: BridgeOrigin | null = allowed.length === 1 ? allowed[0]! : null
  let destroyed = false

  /** Posts one frame to the verified peer origin (never `*`, per rule 3). */
  const post = (frame: unknown): void => {
    if (peerOrigin === null) return // multi-origin mode: withheld until verified — never broadcast
    const parsed = parseIframeFrame(frame)
    if (!parsed.ok) return // a bad projection must not leave the iframe
    target.postMessage(frame, peerOrigin)
  }

  // -- inbound: validated host commands ------------------------------------
  const onMessage = (event: MessageEvent): void => {
    if (destroyed) return
    if (!isOriginAllowed(event.origin, allowed)) {
      options.onViolation?.('origin-not-allowed', event)
      return
    }
    const parsed = parseHostFrame(event.data)
    if (!parsed.ok) {
      options.onViolation?.(parsed.reason, event)
      return
    }
    // A verified command fixes the peer origin (multi-origin mode included).
    peerOrigin = event.origin
    const frame: BridgeHostFrame = parsed.value
    if (frame.command === 'send') options.element.send(frame.text)
    else void options.element.leave()
  }

  window.addEventListener('message', onMessage)

  // -- outbound: projected widget events -----------------------------------
  const subscriptions: { name: GritosChatEventName; handler: (event: Event) => void }[] = []
  const on = (name: GritosChatEventName, handler: (event: Event) => void): void => {
    options.element.addEventListener(name, handler)
    subscriptions.push({ name, handler })
  }

  const emitReady = (): void => {
    post(
      iframeEventFrame('ready', {
        appId: options.element.appId,
        room: options.element.room,
        mode: options.element.mode,
      }),
    )
  }

  on('gritos:message', (event) => {
    const detail = (event as CustomEvent<GritosChatMessageDetail>).detail
    post(iframeEventFrame('message', projectMessageDetail(detail)))
  })
  on('gritos:peer-change', (event) => {
    const detail = (event as CustomEvent<{
      roomId: string
      kind: 'joined' | 'left' | 'updated'
      peerId: string
      nickname: string | null
      peerCount: number
    }>).detail
    post(
      iframeEventFrame('peer-change', {
        roomId: detail.roomId.slice(0, BRIDGE_ID_MAX_CHARS),
        kind: detail.kind,
        peerId: detail.peerId.slice(0, BRIDGE_ID_MAX_CHARS),
        nickname: detail.nickname === null ? null : detail.nickname.slice(0, BRIDGE_NICK_MAX_CHARS),
        peerCount: Number.isInteger(detail.peerCount) && detail.peerCount >= 0 ? detail.peerCount : 0,
      }),
    )
  })
  on('gritos:error', (event) => {
    const detail = (event as CustomEvent<{ code: string; roomId?: string; message?: string; params?: Record<string, string | number> }>).detail
    post(
      iframeEventFrame('error', projectErrorDetail(detail.code, detail.roomId, detail.message, detail.params)),
    )
  })
  on('gritos:closed', (event) => {
    const reason = (event as CustomEvent<{ reason: 'user' | 'panic' }>).detail.reason
    post(iframeEventFrame('closed', { reason: reason === 'panic' ? 'panic' : 'user' }))
  })

  emitReady()

  return {
    destroy(): void {
      destroyed = true
      window.removeEventListener('message', onMessage)
      for (const { name, handler } of subscriptions) {
        options.element.removeEventListener(name, handler)
      }
      subscriptions.length = 0
    },
  }
}
