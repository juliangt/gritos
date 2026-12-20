/**
 * Issue #438 — `<gritos-chat>`, the embeddable Web Component of
 * `@gritos/widget`: a self-contained, React-free chat room backed by the
 * headless core client (`createGritosClient`, issue #434), rendered inside
 * an open Shadow Root (style isolation both ways), themed through semantic
 * CSS custom properties, and usable from a single `<script>` tag — no
 * framework, no build tools.
 *
 * ARCHITECTURE
 *
 * - The element owns EXACTLY ONE client lifecycle: the client is created
 *   on demand (inline mode: on connect; launcher mode: on the first drawer
 *   open — a support-line embed must not touch the network before the
 *   visitor asks for it) and destroyed on `disconnectedCallback`,
 *   `.destroy()` and `.panic()`. The engine's one-live-client-per-page
 *   guardrail applies: a second widget on the same page renders its
 *   structured `already_initialized` error instead of silently sharing a
 *   swarm.
 * - The UI is a plain-DOM template (the `el()` builder — no `innerHTML`
 *   anywhere) over a small view model driven by the client's typed
 *   `on()` events. Messages render through the safe Markdown DOM renderer
 *   (`markdownDom.ts` — the SPA's own parser, http/https links only, raw
 *   HTML impossible by construction).
 * - Persistence defaults to the engine's zero-trace `'none'` mode: a full
 *   mounted lifecycle performs zero `localStorage`/`sessionStorage`/
 *   IndexedDB operations (pinned by tests). `persistence="localStorage"`
 *   opts into the SPA's documented §8.2 behavior.
 * - Everything user-facing is localized through the widget's own string
 *   table (`strings.ts` — NOT the SPA i18n runtime, which pulls the
 *   settings store the widget must never import).
 *
 * THE 5-LINE EMBED (IIFE build, `window.GritosWidget` — the module
 * auto-defines the element when a DOM is present):
 *
 *     <script src="https://cdn.example/gritos-widget.iife.js"
 *             integrity="sha384-…" crossorigin="anonymous"></script>
 *     <gritos-chat app-id="my-site" room="class-101"></gritos-chat>
 *
 * Imperative alternative (same bundle, same realm):
 *
 *     const handle = GritosWidget.mountGritosWidget('#chat', { room: 'class-101' })
 *
 * PUBLIC API NOTE: this entry is the widget package's ONLY type surface —
 * the SDK d.ts pipeline (`scripts/postprocess-dts.mjs`) trims every
 * declaration except this file and asserts the entry d.ts carries NO
 * relative imports. All public types are therefore DEFINED here (never
 * re-exported from sibling modules or `src/lib/**`); internal helpers live
 * in sibling modules and stay off the public signatures.
 */

import { createGritosClient } from '../lib/client/client'
import type { ClientEventMap, ClientEventName, GritosClient } from '../lib/client/types'
import { CoreError } from '../lib/core/contract'
import type { Message } from '../lib/core/types'
import { withFileTransfer } from '../lib/client/modules/files'
import type { FileTransferCapability, IncomingFileOffer } from '../lib/client/modules/files'
import { REACT_EMOJIS } from '../lib/p2p/protocol'
import {
  WIDGET_ATTRIBUTES,
  parseFeatures,
  parseLang,
  parseMode,
  parsePersistence,
  parseRelays,
  parseRoomFrom,
  parseRoomMode,
  parseTheme,
  roomFromUrl,
} from './attributes'
import { fill, widgetStrings } from './strings'
import { WIDGET_CSS } from './styles'
import { el, renderMarkdownBubble } from './markdownDom'

// ---------------------------------------------------------------------------
// Public vocabulary — DEFINED here, never imported (see the module docblock)
// ---------------------------------------------------------------------------

/** The element's layout mode (`mode` attribute): an inline panel or a floating launcher. */
export type GritosChatMode = 'inline' | 'launcher'
/** The room join mode (`room-mode` attribute) — the client's three swarm derivations. */
export type GritosChatRoomMode = 'public' | 'private' | 'sealed'
/** The theme choice (`theme` attribute); `auto` follows `prefers-color-scheme`. */
export type GritosChatTheme = 'light' | 'dark' | 'auto'
/** The UI language (`lang` attribute); `auto` follows the browser (en/es/pt). */
export type GritosChatLang = 'en' | 'es' | 'pt' | 'auto'
/**
 * The engine persistence choice (`persistence` attribute). The DEFAULT for
 * embeds is `'none'` — the zero-trace ephemeral mode (zero browser-storage
 * writes); `'localStorage'` opts into the SPA's documented §8.2 records.
 */
export type GritosChatPersistence = 'none' | 'localStorage'
/** Where the room name comes from when `room` is absent (`room-from` attribute). */
export type GritosChatRoomFrom = 'hash' | 'path'
/** The opt-in feature tokens (`features` attribute, comma-separated). */
export type GritosChatFeature = 'typing' | 'reactions' | 'replies' | 'ttl' | 'files' | 'panic'

/** The CustomEvent names the element dispatches (composed, bubbling). */
export const GRITOS_CHAT_EVENTS = {
  /** The element connected, parsed its attributes and rendered its first frame. */
  ready: 'gritos:ready',
  /** A message landed in the feed — incoming (a peer's) or outgoing (the local echo). */
  message: 'gritos:message',
  /** A peer joined, left or updated presence in the room. */
  peerChange: 'gritos:peer-change',
  /** A structured error (engine code or widget-local code) surfaced. */
  error: 'gritos:error',
  /** The launcher drawer (or the panic quick-exit) closed the visible chat. */
  closed: 'gritos:closed',
} as const

/** The names of `GRITOS_CHAT_EVENTS`. */
export type GritosChatEventName = (typeof GRITOS_CHAT_EVENTS)[keyof typeof GRITOS_CHAT_EVENTS]

/**
 * The widget-owned message view the `gritos:message` event carries. Fields
 * mirror the engine's `Message` record (the same values the client holds),
 * declared locally so the widget's public types stay self-contained.
 */
export interface GritosChatMessage {
  /** The envelope/wire id (the correlation key for reactions and replies). */
  readonly id: string
  /** The room the message belongs to. */
  readonly roomId: string
  /** Author peer id (`'self'` for the local user's own messages). */
  readonly authorId: string
  /** The author's display nickname. */
  readonly authorNick: string
  /** The raw message text (NOT the rendered markdown). */
  readonly text: string
  /** The envelope timestamp (author clock, epoch ms). */
  readonly ts: number
  /** `true` for the local user's own messages. */
  readonly own: boolean
  /** The row traveled encrypted with the room key (private rooms). */
  readonly encrypted: boolean
  /** `true` when the content traveled sealed under the room passphrase. */
  readonly sealed?: boolean
  /** Absolute receiver-clock expiry instant (epoch ms), when the row carries a TTL. */
  readonly expiresAt?: number
  /** Delivery status of own messages (`sent` until a peer receipt flips it). */
  readonly status: 'sent' | 'delivered'
  /** The row was recovered through opt-in history gossip. */
  readonly recovered?: boolean
}

/** Detail of `gritos:ready`. */
export interface GritosChatReadyDetail {
  /** The appId the widget will swarm under. */
  readonly appId: string
  /** The room name resolved for this element ('' when none — see `gritos:error`). */
  readonly room: string
  /** The element's layout mode. */
  readonly mode: GritosChatMode
}

/** Detail of `gritos:message`. */
export interface GritosChatMessageDetail {
  readonly roomId: string
  /** The widget-owned message view (see `GritosChatMessage`). */
  readonly message: GritosChatMessage
  /** `'incoming'` = a peer's message; `'outgoing'` = the local echo. */
  readonly direction: 'incoming' | 'outgoing'
}

/** Detail of `gritos:peer-change`. */
export interface GritosChatPeerChangeDetail {
  readonly roomId: string
  /** Which presence change happened. */
  readonly kind: 'joined' | 'left' | 'updated'
  /** The peer's transport id. */
  readonly peerId: string
  /** The peer's last-seen nickname (`null` when never announced). */
  readonly nickname: string | null
  /** The room's live peer count after the change. */
  readonly peerCount: number
}

/**
 * Detail of `gritos:error`. `code` is a structured, locale-free code: an
 * engine `CoreErrorCode`, or a widget-local one (`widget:no-room`,
 * `widget:passphrase-required`, `widget:join-failed`, `widget:config-error`).
 */
export interface GritosChatErrorDetail {
  readonly code: string
  /** The error's interpolation params, when the engine provided any. */
  readonly params?: Readonly<Record<string, string | number>>
  /** The room the error belongs to, when room-scoped. */
  readonly roomId?: string
  /** The raw error message, when a runtime error surfaced. */
  readonly message?: string
}

/** Detail of `gritos:closed`. */
export interface GritosChatClosedDetail {
  /** `'user'` = the drawer was closed normally; `'panic'` = quick exit. */
  readonly reason: 'user' | 'panic'
}

/**
 * The join secret a host may hand the element PROGRAMMATICALLY (the
 * `secret` property — never an attribute: secrets must not land in the
 * DOM). When present it bypasses the passphrase gate for private/sealed
 * rooms; otherwise the widget shows its gate input.
 */
export interface GritosChatSecret {
  /** The private room's password (when `room-mode="private"`). */
  readonly password?: string
  /** The sealed room's passphrase (when `room-mode="sealed"`). */
  readonly passphrase?: string
}

// ---------------------------------------------------------------------------
// Internal vocabulary
// ---------------------------------------------------------------------------

/**
 * The default Trystero namespace of a widget embed. Deliberately DIFFERENT
 * from the SPA's env-baked appId: an embed must never silently swarm with
 * the gritos app itself (the #90 fork rule — different appIds can never
 * discover each other). Set `app-id` to isolate YOUR swarm.
 */
export const DEFAULT_WIDGET_APP_ID = 'gritos-widget'

/** The TTL picker's choices (whole seconds; 0 = session-lived, the default). */
const TTL_CHOICES: readonly number[] = [0, 30, 60, 300, 600, 1800, 3600]

/** Formats a TTL choice for the picker label (numeric units, not copy). */
function ttlLabel(seconds: number): string {
  if (seconds === 0) return '0'
  if (seconds % 3600 === 0) return `${seconds / 3600}h`
  if (seconds % 60 === 0) return `${seconds / 60}m`
  return `${seconds}s`
}

/**
 * Guards the class's HTMLElement base for NON-DOM evaluation (the SDK
 * resolution check imports this module under Node, where `HTMLElement` is
 * undefined — the stub base keeps the class definition evaluating; the
 * element is only ever REGISTERED inside a real browser realm, where the
 * base is the genuine `HTMLElement`).
 */
const HTMLElementBase: typeof HTMLElement =
  (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement ??
  (class {} as unknown as typeof HTMLElement)

/** View of one inbound file transfer rendered as a feed card. */
interface FileCardState {
  readonly key: string
  readonly name: string
  readonly element: HTMLElement
  status: 'offer' | 'ready' | 'failed'
}

/** One pending reply's composer context. */
interface ReplyContext {
  readonly id: string
  readonly author: string
  readonly excerpt: string
}

// ---------------------------------------------------------------------------
// The element
// ---------------------------------------------------------------------------

/**
 * `<gritos-chat>` — the embeddable Gritos chat room.
 *
 * Attributes (all optional; see the module docblock for the embed snippet):
 * - `app-id` — the Trystero swarm namespace; DEFAULT `'gritos-widget'`
 *   (isolated from the SPA's own swarm by design). Change: rebuilds the
 *   client (reconnect).
 * - `room` — the room name to join. Absent + `room-from` → resolved from
 *   the URL. Change: leaves the current room and joins the new one.
 * - `mode` — `inline` (default) | `launcher`.
 * - `room-mode` — `public` (default) | `private` | `sealed`; private/sealed
 *   render the passphrase gate (unless `secret` was set programmatically).
 * - `relays` — comma-separated `wss://` URLs or a JSON array (max 5, the
 *   engine's cap). Change: rebuilds the client (reconnect).
 * - `theme` — `light` | `dark` | `auto` (default). Pure CSS — live.
 * - `lang` — `en` | `es` | `pt` | `auto` (default). Live re-label.
 * - `persistence` — `none` (DEFAULT) | `localStorage`. Change: rebuilds
 *   the client (reconnect).
 * - `nickname` — preset nickname; otherwise the engine generates an
 *   ephemeral one. Live via `client.setNickname` when joined.
 * - `launcher-label` — the launcher button text (default: localized
 *   "Chat with us"). Live.
 * - `features` — comma-separated opt-ins: `typing,reactions,replies,ttl,
 *   files,panic`. Unknown tokens warn once. Live re-render.
 * - `room-from` — `hash` | `path`: resolve the room from the URL (the
 *   `hash` flavor re-resolves on `hashchange`). Live rejoin.
 *
 * Imperative API: `.join()`, `.leave()`, `.send()` (the programmatic send
 * path, issue #440), `.panic()`, `.destroy()`; the `secret` property for
 * programmatic private/sealed joins. Events: see `GRITOS_CHAT_EVENTS`.
 */
export class GritosChatElement extends HTMLElementBase {
  /** The attributes the element observes. */
  static get observedAttributes(): readonly string[] {
    return [...WIDGET_ATTRIBUTES]
  }

  // -- config cache (parsed attributes; underscore names keep the public
  //    accessors below free of field/accessor collisions) -------------------
  private _appId: string | null = null
  private _roomName = ''
  private _mode: GritosChatMode = 'inline'
  private _roomMode: GritosChatRoomMode = 'public'
  private _relays: string[] | null = null
  private _lang: GritosChatLang = 'auto'
  private _persistence: GritosChatPersistence = 'none'
  private _nickname: string | null = null
  private _launcherLabel: string | null = null
  private _features: ReadonlySet<GritosChatFeature> = new Set()
  private _roomFrom: GritosChatRoomFrom | '' = ''

  // -- runtime state ---------------------------------------------------------
  private _strings = widgetStrings('auto', navigatorLanguageOf())
  private client: GritosClient | null = null
  private files: FileTransferCapability | null = null
  private clientUnsubs: (() => void)[] = []
  private roomHandleRoomId: string | null = null
  private connectedOnce = false
  private destroyed = false
  private open = false
  private unread = 0
  private epoch = 0
  private secretValue: GritosChatSecret | null = null
  private gateSecret = ''
  private pendingReply: ReplyContext | null = null
  private ttlChoice = 0
  private readonly feedRows = new Map<string, HTMLElement>()
  private readonly rowExpiry = new Map<string, number>()
  private readonly rowAuthors = new Map<string, string>()
  private readonly seenPeerNicks = new Map<string, string>()
  private readonly typingHideTimers = new Map<string, number>()
  private readonly fileCards = new Map<string, FileCardState>()
  private typingIdleTimer: number | null = null
  private typingSentActive = false
  private ttlTicker: number | null = null
  private unknownFeaturesWarned = false

  // -- DOM handles -----------------------------------------------------------
  private root: ShadowRoot | null = null
  private panel: HTMLElement | null = null
  private closeButton: HTMLButtonElement | null = null
  private headerRoom: HTMLElement | null = null
  private statusDot: HTMLElement | null = null
  private statusText: HTMLElement | null = null
  private feed: HTMLElement | null = null
  private gate: HTMLElement | null = null
  private composer: HTMLElement | null = null
  private composerInput: HTMLInputElement | null = null
  private replyContext: HTMLElement | null = null
  private ttlSelect: HTMLSelectElement | null = null
  private typingLine: HTMLElement | null = null
  private fab: HTMLButtonElement | null = null
  private fabBadge: HTMLElement | null = null
  private drawer: HTMLElement | null = null
  private focusBeforeOpen: Element | null = null

  // =========================================================================
  // Public attribute/property surface
  // =========================================================================

  /** The layout mode (`mode` attribute — the CSS `:host([mode=…])` source). */
  get mode(): GritosChatMode {
    return this._mode
  }

  set mode(value: GritosChatMode) {
    this.setAttribute('mode', value)
  }

  /** The swarm namespace (`app-id` attribute; the documented default when unset). */
  get appId(): string {
    return this._appId ?? DEFAULT_WIDGET_APP_ID
  }

  set appId(value: string) {
    this.setAttribute('app-id', value)
  }

  /** The room name this element resolves to (attribute, else `room-from`). */
  get room(): string {
    return this.resolveRoomName()
  }

  set room(value: string) {
    this.setAttribute('room', value)
  }

  /** The room join mode (`room-mode` attribute). */
  get roomMode(): GritosChatRoomMode {
    return this._roomMode
  }

  set roomMode(value: GritosChatRoomMode) {
    this.setAttribute('room-mode', value)
  }

  /** The relay list (`relays` attribute; `[]` = the engine's defaults). */
  get relays(): string[] {
    return this._relays ?? []
  }

  set relays(value: string | readonly string[]) {
    this.setAttribute(
      'relays',
      typeof value === 'string' ? value : JSON.stringify([...value]),
    )
  }

  /** The UI language choice (`lang` attribute). */
  get lang(): GritosChatLang {
    return this._lang
  }

  set lang(value: GritosChatLang) {
    this.setAttribute('lang', value)
  }

  /** The theme choice (`theme` attribute). */
  get theme(): GritosChatTheme {
    const parsed = parseTheme(this.getAttribute('theme'))
    return parsed.ok ? parsed.value : 'auto'
  }

  set theme(value: GritosChatTheme) {
    this.setAttribute('theme', value)
  }

  /** The persistence choice (`persistence` attribute). */
  get persistence(): GritosChatPersistence {
    return this._persistence
  }

  set persistence(value: GritosChatPersistence) {
    this.setAttribute('persistence', value)
  }

  /** The preset nickname (`nickname` attribute; `''` = unset). */
  get nickname(): string {
    return this.getAttribute('nickname') ?? ''
  }

  set nickname(value: string) {
    this.setAttribute('nickname', value)
  }

  /** The launcher button label (`launcher-label` attribute; `''` = localized default). */
  get launcherLabel(): string {
    return this.getAttribute('launcher-label') ?? ''
  }

  set launcherLabel(value: string) {
    this.setAttribute('launcher-label', value)
  }

  /** The enabled feature set (parsed from the `features` attribute). */
  get features(): ReadonlySet<GritosChatFeature> {
    return this._features
  }

  set features(value: string | readonly string[]) {
    this.setAttribute('features', typeof value === 'string' ? value : [...value].join(','))
  }

  /** The URL helper choice (`room-from` attribute; `''` = unset). */
  get roomFrom(): GritosChatRoomFrom | '' {
    return this._roomFrom
  }

  set roomFrom(value: GritosChatRoomFrom | '') {
    if (value === '') this.removeAttribute('room-from')
    else this.setAttribute('room-from', value)
  }

  /** The programmatic join secret (see `GritosChatSecret`). Not an attribute. */
  get secret(): GritosChatSecret | null {
    return this.secretValue
  }

  set secret(value: GritosChatSecret | null) {
    this.secretValue = value
  }

  /** Whether a room is currently joined. */
  get joined(): boolean {
    return this.roomHandleRoomId !== null
  }

  /** The joined room's derived id, or `null`. */
  get roomId(): string | null {
    return this.roomHandleRoomId
  }

  // =========================================================================
  // Attribute plumbing
  // =========================================================================

  /** @internal Part of the custom-element contract. */
  attributeChangedCallback(name: string, _oldValue: string | null, newValue: string | null): void {
    if (this.destroyed) return
    this.applyAttribute(name, newValue)
    // Side effects only once the element is live; pre-connect attribute
    // writes (createElement → setAttribute before append) are pure parses.
    if (this.connectedOnce) this.applyAttributeSideEffects(name)
  }

  /** Parses one attribute into the config cache (pure). */
  private applyAttribute(name: string, value: string | null): void {
    switch (name) {
      case 'app-id':
        this._appId = value === null || value.trim() === '' ? null : value.trim()
        break
      case 'room':
        this._roomName = value === null ? '' : value.trim()
        break
      case 'mode': {
        const parsed = parseMode(value)
        if (parsed.ok) this._mode = parsed.value
        else this.reportBadAttribute('mode', value)
        break
      }
      case 'room-mode': {
        const parsed = parseRoomMode(value)
        if (parsed.ok) this._roomMode = parsed.value
        else this.reportBadAttribute('room-mode', value)
        break
      }
      case 'relays': {
        const parsed = parseRelays(value)
        if (parsed.ok) this._relays = parsed.value
        else {
          this._relays = null
          this.reportBadAttribute('relays', value)
        }
        break
      }
      case 'theme':
        // Pure CSS: :host([theme=…]) selectors read the attribute directly.
        if (!parseTheme(value).ok) this.reportBadAttribute('theme', value)
        break
      case 'lang': {
        const parsed = parseLang(value)
        if (parsed.ok) {
          this._lang = parsed.value
          this._strings = widgetStrings(parsed.value, navigatorLanguageOf())
        } else this.reportBadAttribute('lang', value)
        break
      }
      case 'persistence': {
        const parsed = parsePersistence(value)
        if (parsed.ok) this._persistence = parsed.value
        else this.reportBadAttribute('persistence', value)
        break
      }
      case 'nickname':
        this._nickname = value === null || value.trim() === '' ? null : value.trim()
        break
      case 'launcher-label':
        this._launcherLabel = value === null || value.trim() === '' ? null : value
        break
      case 'features': {
        const parsed = parseFeatures(value)
        this._features = parsed.enabled
        if (parsed.unknown.length > 0 && !this.unknownFeaturesWarned) {
          this.unknownFeaturesWarned = true
          console.warn(
            `[gritos-chat] unknown feature token(s) ignored: ${parsed.unknown.join(', ')}`,
          )
        }
        break
      }
      case 'room-from': {
        const parsed = parseRoomFrom(value)
        if (parsed.ok) this._roomFrom = parsed.value
        else this.reportBadAttribute('room-from', value)
        break
      }
    }
  }

  /** Applies the live side effects of one attribute change (post-connect). */
  private applyAttributeSideEffects(name: string): void {
    switch (name) {
      case 'lang':
      case 'launcher-label':
      case 'features':
      case 'mode':
        this.renderAll()
        break
      case 'nickname':
        this.applyNickname()
        break
      case 'room':
      case 'room-mode':
        void this.restartJoin()
        break
      case 'room-from':
        this.syncHashListener()
        void this.restartJoin()
        break
      case 'app-id':
      case 'relays':
      case 'persistence':
        // Create-time engine configuration: rebuild the whole client.
        void this.restartSession()
        break
      default:
        break // theme needs no DOM work (the CSS reads the attribute)
    }
  }

  /** Reports an unrecognized attribute value to the embedder (warn). */
  private reportBadAttribute(name: string, value: string | null): void {
    console.warn(`[gritos-chat] ignoring invalid ${name} attribute value: ${JSON.stringify(value)}`)
  }

  // =========================================================================
  // Lifecycle
  // =========================================================================

  /** @internal Part of the custom-element contract. */
  connectedCallback(): void {
    if (this.destroyed) return
    if (this.root === null) {
      this.root = this.attachShadow({ mode: 'open' })
      const style = document.createElement('style')
      style.textContent = WIDGET_CSS
      this.root.append(style)
    }
    // Parse every attribute (parser-created elements fire no
    // attributeChangedCallback for their initial attributes).
    for (const name of WIDGET_ATTRIBUTES) this.applyAttribute(name, this.getAttribute(name))
    this.renderAll()
    this.connectedOnce = true
    this.syncHashListener()
    this.emit(GRITOS_CHAT_EVENTS.ready, {
      appId: this._appId ?? DEFAULT_WIDGET_APP_ID,
      room: this.resolveRoomName(),
      mode: this._mode,
    })
    if (this._mode === 'inline') void this.ensureJoined()
  }

  /** @internal Part of the custom-element contract. */
  disconnectedCallback(): void {
    this.ownerDocument?.defaultView?.removeEventListener('hashchange', this.onHashChange)
    this.teardownSession()
    this.connectedOnce = false
    this.open = false
  }

  /**
   * Keeps the hashchange listener in step with `room-from="hash"`. The
   * event is dispatched AT the Window (spec §7.5 — never at the document),
   * so the listener rides `defaultView`.
   */
  private syncHashListener(): void {
    const win = this.ownerDocument?.defaultView
    if (win === null || win === undefined) return
    if (this._roomFrom === 'hash') win.addEventListener('hashchange', this.onHashChange)
    else win.removeEventListener('hashchange', this.onHashChange)
  }

  /**
   * Destroys the widget: tears the client down (in-memory state included —
   * the engine's zero-trace default keeps nothing anywhere), clears every
   * timer and removes the element from the document. Idempotent.
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.teardownSession()
    this.remove()
  }

  /**
   * Joins the room (public immediately; private/sealed through the stored
   * `secret`, else the gate is shown and the promise REJECTS with the
   * widget-local error — `code: 'widget:passphrase-required'`). Resolves
   * when the swarm join settled; engine join failures surface through
   * `gritos:error` and the rendered error line, and reject with the same
   * structured `code`.
   */
  async join(): Promise<void> {
    const room = this.resolveRoomName()
    if (room === '') {
      this.rejectWidget('widget:no-room', this._strings.noRoom)
    }
    if (this._roomMode !== 'public' && this.resolveSecret() === null) {
      this.renderGate()
      this.rejectWidget('widget:passphrase-required', this._strings.passphraseLabel)
    }
    await this.joinFlow()
  }

  /**
   * Leaves the joined room: closes the mesh, clears the feed and returns
   * the widget to its join state. Resolves when the leave settled.
   */
  async leave(): Promise<void> {
    const roomId = this.roomHandleRoomId
    this.gateSecret = ''
    this.epoch += 1
    if (roomId !== null && this.client !== null) {
      try {
        await this.client.leaveRoom(roomId)
      } catch {
        // Already gone (a destroy race) — the UI reset below is the goal.
      }
    }
    this.resetRoomView()
    this.renderAll()
  }

  /**
   * The panic quick-exit (RF-08): tears every connection down, wipes ALL
   * in-memory state (client + widget view), closes the visible chat and
   * dispatches `gritos:closed` with reason `'panic'`. Never rejects.
   * The inline widget renders its ended state; the launcher returns to its
   * button. The NEXT join starts a pristine session.
   */
  async panic(): Promise<void> {
    this.epoch += 1
    const client = this.client
    this.clearTimers()
    for (const unsub of this.clientUnsubs) unsub()
    this.clientUnsubs = []
    this.client = null
    this.files = null
    this.gateSecret = ''
    this.resetRoomView()
    if (client !== null) {
      try {
        await client.panic()
      } catch {
        // `panic()` never rejects by contract; the guard is belt-and-braces.
      }
    }
    if (this._mode === 'launcher') this.closeDrawer(true)
    else this.renderEnded()
    this.emit(GRITOS_CHAT_EVENTS.closed, { reason: 'panic' })
  }

  // =========================================================================
  // Join flow
  // =========================================================================

  /** Resolves the effective room name (attribute wins over `room-from`). */
  private resolveRoomName(): string {
    if (this._roomName !== '') return this._roomName
    if (this._roomFrom === '') return ''
    return roomFromUrl(this._roomFrom, this.ownerDocument?.URL ?? 'http://localhost/')
  }

  /** The join secret in effect: the programmatic one wins over the gate. */
  private resolveSecret(): GritosChatSecret | null {
    if (this.secretValue !== null) return this.secretValue
    if (this.gateSecret === '') return null
    return this._roomMode === 'private'
      ? { password: this.gateSecret }
      : { passphrase: this.gateSecret }
  }

  /** Ensures a client exists (creating it when needed) and runs the join flow. */
  private async ensureJoined(): Promise<void> {
    if (this.destroyed) return
    if (this.client !== null) {
      await this.joinFlow()
      return
    }
    if (!this.createClient()) return
    await this.joinFlow()
  }

  /**
   * The restart used by join-relevant attribute changes: same engine
   * configuration, new join (leave + fresh join flow).
   */
  private async restartJoin(): Promise<void> {
    if (!this.connectedOnce || this.destroyed) return
    this.epoch += 1
    const epoch = this.epoch
    await this.leaveCurrentRoom()
    this.resetRoomView()
    this.gateSecret = ''
    if (this._mode === 'launcher' && !this.open) {
      this.renderAll()
      return // lazy: the next drawer open will join
    }
    if (this.client === null && !this.createClient()) return
    await this.joinFlowGuarded(epoch)
  }

  /** The restart used by create-time config changes (app-id/relays/persistence). */
  private async restartSession(): Promise<void> {
    if (!this.connectedOnce || this.destroyed) return
    this.epoch += 1
    const epoch = this.epoch
    this.teardownSession()
    this.resetRoomView()
    if (this._mode === 'launcher' && !this.open) {
      this.renderAll()
      return
    }
    if (!this.createClient()) return
    await this.joinFlowGuarded(epoch)
  }

  /** Leaves the current room when one is joined (idempotent). */
  private async leaveCurrentRoom(): Promise<void> {
    const roomId = this.roomHandleRoomId
    if (roomId === null || this.client === null) return
    this.roomHandleRoomId = null
    try {
      await this.client.leaveRoom(roomId)
    } catch {
      // The client may be mid-teardown; the reset below is the goal.
    }
  }

  /**
   * The single join path: resolves room + secret, joins, and renders the
   * result. Guarded by the epoch so a stale async join (an attribute race)
   * cannot render into a newer session.
   */
  private async joinFlow(): Promise<void> {
    this.epoch += 1
    await this.joinFlowGuarded(this.epoch)
  }

  private async joinFlowGuarded(epoch: number): Promise<void> {
    const room = this.resolveRoomName()
    if (room === '') {
      this.renderNoRoom()
      this.emitError('widget:no-room')
      return
    }
    const secret = this.resolveSecret()
    if (this._roomMode !== 'public' && secret === null) {
      this.renderGate()
      return
    }
    if (this.client === null && !this.createClient()) return
    this.renderConnecting()
    try {
      const options =
        secret === null
          ? { mode: 'public' as const }
          : this._roomMode === 'private'
            ? { mode: 'private' as const, password: secret.password ?? '' }
            : { mode: 'sealed' as const, passphrase: secret.passphrase ?? '' }
      const handle = await this.client!.joinRoom(room, options)
      if (epoch !== this.epoch || this.destroyed) return
      this.roomHandleRoomId = handle.roomId
      this.gateSecret = ''
      this.renderJoined()
      this.backfillFeed()
      this.syncTtlTicker()
    } catch (error) {
      if (epoch !== this.epoch || this.destroyed) return
      const code = error instanceof CoreError ? error.code : 'widget:join-failed'
      this.renderJoinFailed(code)
      this.emitError(code, undefined, undefined, error)
    }
  }

  /** Creates the client (and the files capability when opted in). */
  private createClient(): boolean {
    try {
      this.client = createGritosClient({
        appId: this._appId ?? DEFAULT_WIDGET_APP_ID,
        relays: this._relays ?? undefined,
        persistence: this._persistence,
        nickname: this._nickname ?? undefined,
      })
    } catch (error) {
      const code = error instanceof CoreError ? error.code : 'widget:config-error'
      this.renderConfigError(code)
      this.emitError(code, undefined, undefined, error)
      return false
    }
    this.subscribeClient()
    if (this._features.has('files') && this.client !== null) {
      this.files = withFileTransfer(this.client).files
      this.subscribeFiles()
    }
    return true
  }

  /** Wires the client's typed events into the widget view + DOM events. */
  private subscribeClient(): void {
    const client = this.client
    if (client === null) return
    const on = <K extends ClientEventName>(
      event: K,
      handler: (payload: ClientEventMap[K]) => void,
    ): void => {
      this.clientUnsubs.push(client.on(event, handler))
    }

    on('room:status', (event) => {
      if (event.roomId !== this.roomHandleRoomId) return
      this.renderStatus(event.status)
      if (event.status === 'connected') this.renderPeerCount()
    })

    on('message:received', (event) => {
      if (event.roomId !== this.roomHandleRoomId) return
      this.addRow(event.message, 'incoming')
      this.emit(GRITOS_CHAT_EVENTS.message, {
        roomId: event.roomId,
        message: toWidgetMessage(event.message),
        direction: 'incoming',
      } satisfies GritosChatMessageDetail)
      if (this._mode === 'launcher' && !this.open) {
        this.unread += 1
        this.renderUnread()
      }
    })

    on('message:receipt', (event) => {
      if (event.roomId !== this.roomHandleRoomId) return
      for (const id of event.ids) this.markDelivered(id)
    })

    on('message:reaction', (event) => {
      if (event.roomId !== this.roomHandleRoomId) return
      this.refreshReactions(event.ids)
    })

    on('message:expired', (event) => {
      for (const id of event.ids) this.removeRow(id)
    })

    on('typing', (event) => {
      if (event.roomId !== this.roomHandleRoomId) return
      if (event.at === null) this.clearTyping(event.peerId)
      else this.showTyping(event.peerId)
    })

    on('peer:joined', (event) => {
      if (event.roomId !== this.roomHandleRoomId) return
      this.seenPeerNicks.set(event.peer.id, event.peer.nickname)
      this.emitPeerChange(event.roomId, 'joined', event.peer.id, event.peer.nickname)
      this.renderPeerCount()
    })

    on('peer:left', (event) => {
      if (event.roomId !== this.roomHandleRoomId) return
      const nick = this.seenPeerNicks.get(event.peerId) ?? null
      this.seenPeerNicks.delete(event.peerId)
      this.clearTyping(event.peerId)
      this.emitPeerChange(event.roomId, 'left', event.peerId, nick)
      this.renderPeerCount()
    })

    on('peer:updated', (event) => {
      if (event.roomId !== this.roomHandleRoomId) return
      if (event.patch.nickname !== undefined) {
        this.seenPeerNicks.set(event.peerId, event.patch.nickname)
        this.refreshAuthorTitles(event.peerId, event.patch.nickname, event.patch.fingerprint ?? undefined)
      } else if (event.patch.fingerprint !== undefined) {
        this.refreshAuthorTitles(event.peerId, undefined, event.patch.fingerprint ?? undefined)
      }
      this.emitPeerChange(event.roomId, 'updated', event.peerId, event.patch.nickname ?? null)
    })

    on('error', (event) => {
      this.emitError(event.code, event.roomId, event.params)
      if (event.roomId === this.roomHandleRoomId) this.addLine(this._strings.statusError, 'error')
    })
  }

  /** Wires the files capability (receive path) into file cards. */
  private subscribeFiles(): void {
    const files = this.files
    if (files === null) return
    this.clientUnsubs.push(
      files.on('offer', (offer) => {
        if (offer.roomId !== this.roomHandleRoomId) return
        this.addFileCard(offer)
      }),
      files.on('done', (event) => {
        const card = this.fileCards.get(event.key)
        if (card === undefined || event.url === null) return
        card.status = 'ready'
        this.renderFileCard(card, event.url)
      }),
      files.on('abort', (event) => {
        this.setFileCardFailed(event.key)
      }),
      files.on('failed', (event) => {
        this.setFileCardFailed(event.key)
      }),
    )
  }

  // =========================================================================
  // Teardown
  // =========================================================================

  /** Stops the timers and detaches the client (in-memory state included). */
  private teardownSession(): void {
    this.epoch += 1
    this.clearTimers()
    for (const unsub of this.clientUnsubs) unsub()
    this.clientUnsubs = []
    this.files = null
    if (this.client !== null) {
      try {
        this.client.destroy()
      } catch {
        // Already destroyed — idempotent teardown.
      }
      this.client = null
    }
    this.resetRoomView()
    this.gateSecret = ''
    this.pendingReply = null
    this.unread = 0
  }

  /** Clears the widget's interval/timeout handles (not the client's). */
  private clearTimers(): void {
    if (this.typingIdleTimer !== null) {
      clearTimeout(this.typingIdleTimer)
      this.typingIdleTimer = null
    }
    if (this.ttlTicker !== null) {
      clearInterval(this.ttlTicker)
      this.ttlTicker = null
    }
    for (const timer of this.typingHideTimers.values()) clearTimeout(timer)
    this.typingHideTimers.clear()
    this.typingSentActive = false
  }

  /** Resets the per-room view state (feed rows, replies, typing). */
  private resetRoomView(): void {
    this.roomHandleRoomId = null
    for (const row of this.feedRows.values()) row.remove()
    this.feedRows.clear()
    this.rowExpiry.clear()
    this.rowAuthors.clear()
    this.fileCards.clear()
    this.pendingReply = null
    this.unread = 0
    if (this.typingLine !== null) {
      this.typingLine.hidden = true
      this.typingLine.textContent = ''
    }
    this.syncTtlTicker()
  }

  // =========================================================================
  // Rendering
  // =========================================================================

  /** (Re)builds the whole shadow template for the current mode/state. */
  private renderAll(): void {
    if (this.root === null || this.destroyed) return
    for (const child of [...this.root.childNodes]) {
      if (child.nodeName === 'STYLE') continue
      child.remove()
    }
    // Live feed rows survive the rebuild (mode/feature flips keep the feed).
    const keptRows = [...this.feedRows.values()]
    this.feedRows.clear()
    this.rowExpiry.clear()
    this.panel = null
    this.feed = null
    this.gate = null
    this.composer = null
    this.closeButton = null
    this.fab = null
    this.fabBadge = null
    this.drawer = null

    if (this._mode === 'launcher') {
      this.renderLauncherSkeleton(keptRows)
    } else {
      this.panel = this.buildPanel(keptRows, false)
      this.root.append(this.panel)
    }
    this.renderState()
  }

  /** Builds the launcher: FAB (badge + label) + drawer dialog. */
  private renderLauncherSkeleton(keptRows: readonly HTMLElement[]): void {
    const root = this.root!
    const strings = this._strings
    const fab = el('button', {
      class: 'fab',
      'aria-haspopup': 'dialog',
      'aria-expanded': this.open ? 'true' : 'false',
      'aria-controls': 'gritos-drawer',
      'aria-label': this.fabLabelText(),
    })
    this.fabBadge = el('span', { class: 'badge', 'aria-hidden': 'true', hidden: true }, ['0'])
    fab.append(
      el('span', { class: 'fab-icon', 'aria-hidden': 'true' }, ['💬']),
      el('span', { class: 'fab-label' }, [this.fabLabelText()]),
      this.fabBadge,
    )
    fab.addEventListener('click', () => this.openDrawer())
    this.fab = fab

    const drawer = el('div', {
      id: 'gritos-drawer',
      class: 'drawer',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': strings.chatRegion,
      hidden: !this.open,
    })
    const panel = this.buildPanel(keptRows, true)
    drawer.append(panel)
    drawer.addEventListener('keydown', this.onDrawerKeydown)
    this.drawer = drawer
    root.append(fab, drawer)
  }

  /**
   * Builds the chat panel (header + feed + composer + gate host) shared by
   * inline mode and the launcher drawer. `withClose` adds the drawer's
   * close button.
   */
  private buildPanel(keptRows: readonly HTMLElement[], withClose: boolean): HTMLElement {
    const strings = this._strings
    const panel = el('section', {
      class: 'panel',
      role: 'region',
      'aria-label': strings.chatRegion,
    })

    // -- header
    const header = el('div', { class: 'header' })
    this.statusDot = el('span', { class: 'status-dot', 'aria-hidden': 'true' })
    this.headerRoom = el('span', { class: 'header-room' }, [this.resolveRoomName() || '…'])
    this.statusText = el('span', { class: 'header-status-text' })
    const headerStatus = el('span', { class: 'header-status' }, [this.statusDot, this.statusText])
    header.append(el('span', { class: 'header-title' }, [this.headerRoom, headerStatus]))
    if (this._features.has('panic')) {
      const panic = el('button', { class: 'header-button panic', title: strings.panic }, [
        strings.panic,
      ])
      panic.setAttribute('aria-label', strings.panic)
      panic.addEventListener('click', () => void this.panic())
      header.append(panic)
    }
    if (withClose) {
      const close = el('button', { class: 'header-button', 'aria-label': strings.closeChat }, ['✕'])
      close.addEventListener('click', () => this.closeDrawer(false))
      this.closeButton = close
      header.append(close)
    }
    panel.append(header)

    // -- feed
    const feed = el('div', {
      class: 'feed',
      role: 'log',
      'aria-live': 'polite',
      'aria-label': strings.messageFeed,
    })
    for (const row of keptRows) feed.append(row)
    this.typingLine = el('span', { class: 'line', hidden: true })
    feed.append(this.typingLine)
    this.feed = feed
    panel.append(feed)

    // -- composer
    const composer = el('div', { class: 'composer' })
    const main = el('div', { class: 'composer-main' })
    this.replyContext = el('span', { class: 'reply-context', hidden: true })
    main.append(this.replyContext)
    this.ttlSelect = null
    if (this._features.has('ttl')) {
      const select = el('select', { 'aria-label': strings.ttlLabel })
      for (const seconds of TTL_CHOICES) {
        select.append(el('option', { value: String(seconds) }, [
          seconds === 0 ? strings.ttlOff : ttlLabel(seconds),
        ]))
      }
      select.value = '0'
      select.addEventListener('change', () => {
        this.ttlChoice = Number(select.value)
      })
      this.ttlSelect = select
    }
    const tools = el('div', { class: 'composer-tools' })
    if (this.ttlSelect !== null) tools.append(this.ttlSelect)
    const input = el('input', {
      type: 'text',
      autocomplete: 'off',
      placeholder: strings.messagePlaceholder,
      'aria-label': strings.messagePlaceholder,
    })
    input.addEventListener('input', () => this.onComposerInput())
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        this.sendComposer()
      }
    })
    this.composerInput = input
    main.append(el('div', {}, [input]), tools)
    const send = el('button', { class: 'primary-button send-button', 'aria-label': strings.sendLabel }, [
      strings.send,
    ])
    send.addEventListener('click', () => this.sendComposer())
    composer.append(main, send)
    this.composer = composer
    panel.append(composer)

    this.gate = null
    return panel
  }

  /** Applies the current join state to the panel's visible parts. */
  private renderState(): void {
    const joined = this.roomHandleRoomId !== null
    if (this.feed !== null) this.feed.hidden = this.gate !== null
    if (this.composer !== null) this.composer.hidden = !joined
    if (this.drawer !== null) this.drawer.hidden = !this.open
    this.renderUnread()
  }

  /** Fills the header for the current room + connection state. */
  private renderHeader(status: 'searching' | 'connected' | 'error' | null): void {
    if (this.headerRoom !== null) {
      const room = this.resolveRoomName()
      this.headerRoom.textContent = room === '' ? '…' : room
    }
    if (this.statusDot === null || this.statusText === null) return
    this.statusDot.className = `status-dot${status === null ? '' : ` ${status}`}`
    const strings = this._strings
    if (status === 'error') this.statusText.textContent = strings.statusError
    else if (status === 'connected') {
      this.statusText.textContent = fill(strings.statusConnected, { count: this.peerCount() })
    } else this.statusText.textContent = strings.statusSearching
  }

  /** Renders the connection-status line (the `room:status` handler). */
  private renderStatus(status: 'searching' | 'connected' | 'error'): void {
    this.renderHeader(status)
  }

  /** Renders the no-room configuration state. */
  private renderNoRoom(): void {
    this.renderHeader(null)
    this.clearGate()
    if (this.feed !== null) this.feed.hidden = false
    if (this.composer !== null) this.composer.hidden = true
    this.addLine(this._strings.noRoom, 'error')
  }

  /** Renders the configuration-error state (bad relays/appId/client limit). */
  private renderConfigError(code: string): void {
    this.renderHeader('error')
    this.clearGate()
    if (this.feed !== null) this.feed.hidden = false
    if (this.composer !== null) this.composer.hidden = true
    this.addLine(fill(this._strings.configError, { code }), 'error')
  }

  /** Renders the connecting state (join in flight). */
  private renderConnecting(): void {
    this.renderHeader('searching')
    this.clearGate()
    this.clearFeedLines()
    if (this.feed !== null) this.feed.hidden = false
    if (this.composer !== null) this.composer.hidden = true
  }

  /** Renders the joined state. */
  private renderJoined(): void {
    this.renderHeader('searching')
    this.clearGate()
    this.clearFeedLines()
    if (this.feed !== null) this.feed.hidden = false
    if (this.composer !== null) this.composer.hidden = false
    this.renderReplyContext()
  }

  /** Renders the passphrase gate (private/sealed without a secret). */
  private renderGate(): void {
    if (this.panel === null || this.feed === null || this.composer === null) return
    const strings = this._strings
    const isPrivate = this._roomMode === 'private'
    this.clearGate()
    const input = el('input', {
      type: 'password',
      autocomplete: 'off',
      'aria-label': isPrivate ? strings.passwordLabel : strings.passphraseLabel,
    })
    const submit = el('button', { class: 'primary-button', type: 'submit' }, [strings.join])
    const gate = el('form', { class: 'gate' })
    gate.append(
      el('span', { class: 'gate-label' }, [
        isPrivate ? strings.passwordLabel : strings.passphraseLabel,
      ]),
      input,
      el('span', { class: 'gate-hint' }, [
        isPrivate ? strings.passwordHint : strings.passphraseHint,
      ]),
      submit,
    )
    gate.addEventListener('submit', (event) => {
      event.preventDefault()
      this.gateSecret = input.value
      this.clearGate()
      void this.joinFlow()
    })
    this.gate = gate
    this.feed.hidden = true
    this.composer.hidden = true
    this.panel.insertBefore(gate, this.feed)
    input.focus()
  }

  /** Removes the gate from the panel (the captured secret stays). */
  private clearGate(): void {
    if (this.gate !== null) {
      this.gate.remove()
      this.gate = null
    }
  }

  /** Renders a rejected join (engine-structured code). */
  private renderJoinFailed(code: string): void {
    this.renderHeader('error')
    this.clearGate()
    if (this.feed !== null) this.feed.hidden = false
    if (this.composer !== null) this.composer.hidden = true
    this.addLine(fill(this._strings.joinFailed, { code }), 'error')
  }

  /** Renders the post-panic ended state (inline mode). */
  private renderEnded(): void {
    if (this.feed === null || this.composer === null) return
    for (const row of this.feedRows.values()) row.remove()
    this.feedRows.clear()
    this.clearGate()
    this.feed.hidden = false
    this.composer.hidden = true
    this.addLine(this._strings.panicDone)
  }

  /** Opens the launcher drawer (lazy-joins on the first open). */
  private openDrawer(): void {
    if (this.drawer === null || this.destroyed) return
    this.open = true
    this.drawer.hidden = false
    this.focusBeforeOpen = this.ownerDocument.activeElement
    if (this.fab !== null) this.fab.setAttribute('aria-expanded', 'true')
    this.unread = 0
    this.renderUnread()
    ;(this.closeButton ?? this.composerInput)?.focus()
    void this.ensureJoined()
  }

  /** Closes the launcher drawer; `panic` closes without focus restoration. */
  private closeDrawer(reasonPanic: boolean): void {
    if (this.drawer === null || !this.open) return
    this.open = false
    this.drawer.hidden = true
    if (this.fab !== null) this.fab.setAttribute('aria-expanded', 'false')
    if (!reasonPanic) {
      if (this.focusBeforeOpen instanceof HTMLElement) this.focusBeforeOpen.focus()
      this.focusBeforeOpen = null
      this.emit(GRITOS_CHAT_EVENTS.closed, { reason: 'user' })
    }
  }

  /** Drawer key handling: Esc closes; Tab cycles inside the dialog. */
  private readonly onDrawerKeydown = (event: Event): void => {
    const keyboard = event as KeyboardEvent
    if (keyboard.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      this.closeDrawer(false)
      return
    }
    if (keyboard.key !== 'Tab' || this.drawer === null) return
    const focusables = [
      ...this.drawer.querySelectorAll<HTMLElement>(
        'button, input, select, a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((node) => !node.closest('[hidden]') && (node as HTMLButtonElement).disabled !== true)
    if (focusables.length === 0) return
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    // The wrap anchor: the focused element when it is inside the drawer
    // (real browsers), else the keydown's dispatch target — a faithful
    // stand-in for the keyboard origin (a shadow-DOM focus shim for
    // environments whose activeElement cannot see shadow descendants).
    const active = this.activeInDrawer() ?? this.keydownTargetInDrawer(keyboard)
    if (keyboard.shiftKey && (active === first || active === this.drawer)) {
      event.preventDefault()
      last.focus()
    } else if (!keyboard.shiftKey && (active === last || active === this.drawer)) {
      event.preventDefault()
      first.focus()
    }
  }

  /** The document's active element, when it lives inside the drawer. */
  private activeInDrawer(): Element | null {
    const active = this.ownerDocument.activeElement
    if (active !== null && this.drawer !== null && this.drawer.contains(active)) return active
    return null
  }

  /** The keydown's target, when it lives inside the drawer. */
  private keydownTargetInDrawer(keyboard: Event): Element | null {
    const target = keyboard.target
    if (target instanceof Element && this.drawer !== null && this.drawer.contains(target)) {
      return target
    }
    return null
  }

  /** Re-resolves the room from the URL on hashchange (room-from="hash"). */
  private readonly onHashChange = (): void => {
    if (this._roomFrom !== 'hash' || this.destroyed) return
    void this.restartJoin()
  }

  // =========================================================================
  // Composer + send path
  // =========================================================================

  /** Composer input handler: typing signals (opt-in) with a 3 s idle reset. */
  private onComposerInput(): void {
    if (
      !this._features.has('typing') ||
      this.client === null ||
      this.roomHandleRoomId === null
    ) {
      return
    }
    if (!this.typingSentActive) {
      this.typingSentActive = true
      try {
        this.client.sendTyping(this.roomHandleRoomId, true)
      } catch {
        // Not joined yet — nothing to signal.
      }
    }
    if (this.typingIdleTimer !== null) clearTimeout(this.typingIdleTimer)
    this.typingIdleTimer = window.setTimeout(() => {
      this.typingIdleTimer = null
      if (this.typingSentActive && this.client !== null && this.roomHandleRoomId !== null) {
        this.typingSentActive = false
        try {
          this.client.sendTyping(this.roomHandleRoomId, false)
        } catch {
          // Room gone — nothing to clear.
        }
      }
    }, 3000)
  }

  /** Sends the composer's text (with reply + TTL options when set). */
  private sendComposer(): void {
    if (this.client === null || this.roomHandleRoomId === null || this.composerInput === null) return
    const text = this.composerInput.value.trim()
    if (text === '') return
    const roomId = this.roomHandleRoomId
    const reply = this.pendingReply
    const sent = this.client.sendMessage(roomId, text, {
      ...(this.ttlChoice > 0 ? { ttl: this.ttlChoice } : {}),
      ...(reply !== null
        ? { replyTo: reply.id, replyExcerpt: reply.excerpt, replyAuthor: reply.author }
        : {}),
    })
    if (this.typingSentActive) {
      this.typingSentActive = false
      if (this.typingIdleTimer !== null) {
        clearTimeout(this.typingIdleTimer)
        this.typingIdleTimer = null
      }
      try {
        this.client.sendTyping(roomId, false)
      } catch {
        // Not joined.
      }
    }
    this.composerInput.value = ''
    this.setReply(null)
    this.renderOwnEcho(sent, text, roomId)
  }

  /**
   * Sends `text` to the joined room programmatically — the sanctioned
   * programmatic path (issue #440) behind the sandboxed-iframe bridge:
   * identical validation and rendering to the composer's send, without
   * composer-UI side effects (the pending reply context is NOT attached —
   * replies stay a composer affordance; the TTL picker's current choice
   * still applies, exactly as the composer would send it). A blank text or
   * an unjoined element is a silent no-op (the composer's own contract);
   * engine rejections surface through `gritos:error`.
   */
  send(text: string): void {
    if (this.client === null || this.roomHandleRoomId === null) return
    const trimmed = text.trim()
    if (trimmed === '') return
    const sent = this.client.sendMessage(this.roomHandleRoomId, trimmed, {
      ...(this.ttlChoice > 0 ? { ttl: this.ttlChoice } : {}),
    })
    this.renderOwnEcho(sent, trimmed, this.roomHandleRoomId)
  }

  /** Renders the outgoing echo row + event for a send that returned a receipt. */
  private renderOwnEcho(
    sent: { readonly id: string; readonly roomId: string; readonly ts: number } | null,
    text: string,
    roomId: string,
  ): void {
    if (sent === null || this.client === null) return
    const echo = this.client.getRoom(roomId)?.messages.find((message) => message.id === sent.id)
    const message: Message = echo ?? {
      id: sent.id,
      roomId: sent.roomId,
      authorId: 'self',
      authorNick: this.client.getIdentity()?.nickname ?? '',
      text,
      ts: sent.ts,
      encrypted: this._roomMode !== 'public',
      status: 'sent',
      ...(this.ttlChoice > 0 ? { expiresAt: sent.ts + this.ttlChoice * 1000 } : {}),
    }
    this.addRow(message, 'outgoing')
    this.emit(GRITOS_CHAT_EVENTS.message, {
      roomId: message.roomId,
      message: toWidgetMessage(message),
      direction: 'outgoing',
    } satisfies GritosChatMessageDetail)
  }

  /** Live nickname updates (`nickname` attribute while joined). */
  private applyNickname(): void {
    if (this.client === null || this._nickname === null) return
    try {
      this.client.setNickname(this._nickname)
    } catch (error) {
      const code = error instanceof CoreError ? error.code : 'widget:config-error'
      this.emitError(code, undefined, undefined, error)
    }
  }

  // =========================================================================
  // Feed rows
  // =========================================================================

  /** Appends one message row (incoming or own echo). */
  private addRow(message: Message, direction: 'incoming' | 'outgoing'): void {
    if (this.feed === null) return
    if (this.feedRows.has(message.id)) return // dedup (backfill vs live race)
    const strings = this._strings
    const own = message.authorId === 'self'

    const meta = el('span', { class: 'row-meta' })
    const author = el('span', { class: 'row-author' }, [message.authorNick])
    meta.append(author)
    this.rowAuthors.set(message.id, message.authorId)

    const actions = el('span', { class: 'row-actions' })
    if (this._features.has('replies') && !own) {
      const reply = el('button', { class: 'action-button', 'aria-label': strings.reply, title: strings.reply }, ['↩'])
      reply.addEventListener('click', () =>
        this.setReply({ id: message.id, author: message.authorNick, excerpt: excerptOf(message.text) }),
      )
      actions.append(reply)
    }
    if (this._features.has('reactions')) {
      for (const emoji of REACT_EMOJIS) {
        const chip = el('button', {
          class: 'reaction-chip',
          'aria-pressed': 'false',
          'aria-label': fill(strings.react, { emoji }),
          'data-emoji': emoji,
        }, [emoji])
        chip.addEventListener('click', () => {
          if (this.client !== null && this.roomHandleRoomId !== null) {
            try {
              this.client.toggleReaction(this.roomHandleRoomId, message.id, emoji)
            } catch {
              // Left/destroyed mid-click — nothing to toggle.
            }
          }
        })
        actions.append(chip)
      }
    }

    const footer = el('span', { class: 'row-footer' })
    if (own) {
      const receipt = el('span', { class: 'receipt', title: strings.sentTitle }, ['✓'])
      receipt.dataset.receipt = message.status
      footer.append(receipt)
    }
    if (this._features.has('ttl') && message.expiresAt !== undefined) {
      footer.append(el('span', { class: 'expiry' }))
      this.rowExpiry.set(message.id, message.expiresAt)
    }

    const row = el('div', { class: `row${own ? ' own' : ''}`, 'data-message-id': message.id })
    if (message.recovered === true) row.dataset.recovered = ''
    row.append(meta, renderMarkdownBubble(message.text), actions, footer)
    this.applyAuthorTitle(row, message.authorId, message.authorNick)
    this.feedRows.set(message.id, row)
    this.typingLine?.before(row)
    if (direction === 'incoming') this.feed.scrollTop = this.feed.scrollHeight
    this.syncTtlTicker()
  }

  /** Marks an own row delivered (✓ → ✓✓ + title). */
  private markDelivered(id: string): void {
    const row = this.feedRows.get(id)
    if (row === undefined) return
    const receipt = row.querySelector<HTMLElement>('.receipt')
    if (receipt === null) return
    receipt.dataset.receipt = 'delivered'
    receipt.title = this._strings.deliveredTitle
    receipt.textContent = '✓✓'
  }

  /** Removes a row (TTL sweep). */
  private removeRow(id: string): void {
    const row = this.feedRows.get(id)
    if (row !== undefined) {
      row.remove()
      this.feedRows.delete(id)
    }
    this.rowExpiry.delete(id)
    this.rowAuthors.delete(id)
    this.syncTtlTicker()
  }

  /** Re-renders the reaction chips of the given rows from the live record. */
  private refreshReactions(ids: readonly string[]): void {
    if (this.client === null || this.roomHandleRoomId === null) return
    const room = this.client.getRoom(this.roomHandleRoomId)
    if (room === null) return
    for (const id of ids) {
      const row = this.feedRows.get(id)
      const message = room.messages.find((entry) => entry.id === id)
      if (row === undefined || message === undefined) continue
      for (const chip of row.querySelectorAll<HTMLButtonElement>('.reaction-chip')) {
        const emoji = chip.dataset.emoji
        if (emoji === undefined) continue
        const reactors = message.reactions?.[emoji as keyof typeof message.reactions] ?? []
        const count = reactors.length
        chip.setAttribute('aria-pressed', count > 0 ? 'true' : 'false')
        chip.textContent = count > 0 ? `${emoji} ${count}` : emoji
      }
    }
  }

  /** Applies/refreshes the author tooltip (nickname + fingerprint hint). */
  private applyAuthorTitle(row: HTMLElement, authorId: string, fallbackNick: string): void {
    const author = row.querySelector<HTMLElement>('.row-author')
    if (author === null) return
    author.textContent = fallbackNick
    const fingerprint = this.peerFingerprintOf(authorId)
    author.title =
      fingerprint !== null
        ? fill(this._strings.fingerprintTitle, { fp: fingerprint })
        : fallbackNick
  }

  /** Live presence refinement: update the rows authored by a peer. */
  private refreshAuthorTitles(
    peerId: string,
    nickname: string | undefined,
    fingerprint: string | undefined,
  ): void {
    for (const [id, row] of this.feedRows) {
      if (this.rowAuthors.get(id) !== peerId) continue
      const author = row.querySelector<HTMLElement>('.row-author')
      if (author === null) continue
      if (nickname !== undefined) author.textContent = nickname
      const fp = fingerprint ?? this.peerFingerprintOf(peerId)
      if (fp !== null) author.title = fill(this._strings.fingerprintTitle, { fp })
    }
  }

  /** The crypto-trusted fingerprint of a peer, when announced. */
  private peerFingerprintOf(peerId: string): string | null {
    if (this.client === null || this.roomHandleRoomId === null) return null
    const peer = this.client
      .getRoom(this.roomHandleRoomId)
      ?.peers.find((entry) => entry.id === peerId)
    return peer?.fingerprint ?? null
  }

  /** Backfills the feed from the live room record (fresh joins start empty). */
  private backfillFeed(): void {
    if (this.client === null || this.roomHandleRoomId === null) return
    const room = this.client.getRoom(this.roomHandleRoomId)
    if (room === null) return
    for (const message of room.messages) {
      if (message.kind === 'system') continue
      this.addRow(message, message.authorId === 'self' ? 'outgoing' : 'incoming')
    }
  }

  /** Adds a plain feed line (status/error copy). */
  private addLine(text: string, kind = ''): void {
    if (this.feed === null) return
    const line = el('span', { class: `line${kind === '' ? '' : ` ${kind}`}` }, [text])
    this.typingLine?.before(line)
    this.feed.scrollTop = this.feed.scrollHeight
  }

  /** Removes the transient feed lines (fresh state render). */
  private clearFeedLines(): void {
    if (this.feed === null) return
    for (const line of [...this.feed.querySelectorAll('.line')]) {
      if (line === this.typingLine) continue
      line.remove()
    }
  }

  // =========================================================================
  // Typing indicator (incoming)
  // =========================================================================

  /** Shows a peer's typing line with a 4 s self-clear. */
  private showTyping(peerId: string): void {
    if (this.typingLine === null) return
    const existing = this.typingHideTimers.get(peerId)
    if (existing !== undefined) clearTimeout(existing)
    const nick = this.seenPeerNicks.get(peerId) ?? peerId.slice(0, 8)
    this.typingLine.hidden = false
    this.typingLine.textContent = fill(this._strings.typing, { name: nick })
    const timer = window.setTimeout(() => this.clearTyping(peerId), 4000)
    this.typingHideTimers.set(peerId, timer)
  }

  /** Clears one peer's typing line. */
  private clearTyping(peerId: string): void {
    const timer = this.typingHideTimers.get(peerId)
    if (timer !== undefined) {
      clearTimeout(timer)
      this.typingHideTimers.delete(peerId)
    }
    if (this.typingHideTimers.size === 0 && this.typingLine !== null) {
      this.typingLine.hidden = true
      this.typingLine.textContent = ''
    }
  }

  // =========================================================================
  // File cards (opt-in `files`, receive path)
  // =========================================================================

  /** Renders an inbound offer as a consent card. */
  private addFileCard(offer: IncomingFileOffer): void {
    if (this.feed === null) return
    const strings = this._strings
    const card = el('span', { class: 'line file' })
    card.append(
      el('span', {}, [fill(strings.fileOffer, { name: offer.meta.name, size: offer.meta.size })]),
    )
    const buttons = el('span', { class: 'file-buttons' })
    const accept = el('button', { class: 'primary-button' }, [strings.fileAccept])
    const decline = el('button', { class: 'secondary-button' }, [strings.fileDecline])
    accept.addEventListener('click', () => {
      if (this.files === null) return
      void this.files.accept(offer.key)
      accept.disabled = true
      decline.disabled = true
    })
    decline.addEventListener('click', () => {
      if (this.files === null) return
      this.files.decline(offer.key)
      card.remove()
      this.fileCards.delete(offer.key)
    })
    buttons.append(accept, decline)
    card.append(buttons)
    this.typingLine?.before(card)
    this.fileCards.set(offer.key, {
      key: offer.key,
      name: offer.meta.name,
      element: card,
      status: 'offer',
    })
    this.feed.scrollTop = this.feed.scrollHeight
  }

  /** Swaps a finished transfer's card for its download link. */
  private renderFileCard(card: FileCardState, url: string): void {
    const link = el('a', { href: url, download: card.name }, [
      fill(this._strings.fileDownload, { name: card.name }),
    ])
    card.element.textContent = ''
    card.element.append(link)
  }

  /** Marks a transfer card failed (silently drops unknown keys). */
  private setFileCardFailed(key: string): void {
    const card = this.fileCards.get(key)
    if (card === undefined || card.status !== 'offer') return
    card.status = 'failed'
    card.element.textContent = this._strings.fileFailed
    card.element.classList.add('error')
  }

  // =========================================================================
  // Small render helpers
  // =========================================================================

  /** The launcher button's label (attribute override or localized default). */
  private fabLabelText(): string {
    return this._launcherLabel ?? this._strings.launcherLabel
  }

  /** The live peer count of the joined room (0 when not joined). */
  private peerCount(): number {
    if (this.client === null || this.roomHandleRoomId === null) return 0
    return this.client.getRoom(this.roomHandleRoomId)?.peers.length ?? 0
  }

  /** Syncs the header's peer-count text (no status flip). */
  private renderPeerCount(): void {
    if (this.statusText === null) return
    if (this.statusDot?.classList.contains('connected') === true) {
      this.statusText.textContent = fill(this._strings.statusConnected, { count: this.peerCount() })
    }
  }

  /** Renders the unread badge on the launcher FAB. */
  private renderUnread(): void {
    if (this.fabBadge === null) return
    if (this.unread <= 0) {
      this.fabBadge.hidden = true
      this.fabBadge.textContent = ''
      if (this.fab !== null) this.fab.setAttribute('aria-label', this.fabLabelText())
      return
    }
    this.fabBadge.hidden = false
    this.fabBadge.textContent = String(this.unread)
    if (this.fab !== null) {
      this.fab.setAttribute(
        'aria-label',
        `${this.fabLabelText()} — ${fill(this._strings.unreadAria, { count: this.unread })}`,
      )
    }
  }

  /** Updates the reply-context line above the composer. */
  private setReply(reply: ReplyContext | null): void {
    this.pendingReply = reply
    this.renderReplyContext()
  }

  /** Renders the reply context (cancel affordance included). */
  private renderReplyContext(): void {
    if (this.replyContext === null) return
    const reply = this.pendingReply
    if (reply === null) {
      this.replyContext.hidden = true
      this.replyContext.textContent = ''
      return
    }
    const cancel = el('button', { class: 'cancel', 'aria-label': this._strings.cancelReply }, ['✕'])
    cancel.addEventListener('click', () => this.setReply(null))
    this.replyContext.textContent = fill(this._strings.replyTo, { name: reply.author })
    this.replyContext.hidden = false
    this.replyContext.append(cancel)
  }

  /** Runs the 1 s TTL countdown tick only while expiring rows are visible. */
  private syncTtlTicker(): void {
    const needed =
      this._features.has('ttl') && this.rowExpiry.size > 0 && this.roomHandleRoomId !== null
    if (needed && this.ttlTicker === null) {
      this.ttlTicker = window.setInterval(() => this.tickExpiry(), 1000)
    } else if (!needed && this.ttlTicker !== null) {
      clearInterval(this.ttlTicker)
      this.ttlTicker = null
    }
  }

  /** One countdown tick: refresh every expiring row's badge. */
  private tickExpiry(): void {
    const now = Date.now()
    for (const [id, expiresAt] of this.rowExpiry) {
      const row = this.feedRows.get(id)
      if (row === undefined) continue
      const badge = row.querySelector<HTMLElement>('.expiry')
      if (badge === null) continue
      const seconds = Math.max(0, Math.round((expiresAt - now) / 1000))
      badge.textContent = fill(this._strings.expiresSoon, { seconds })
    }
  }

  // =========================================================================
  // Event emission
  // =========================================================================

  /** Dispatches one composed, bubbling CustomEvent to the host page. */
  private emit(name: GritosChatEventName, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }))
  }

  /** Emits `gritos:peer-change` with the room's live peer count. */
  private emitPeerChange(
    roomId: string,
    kind: 'joined' | 'left' | 'updated',
    peerId: string,
    nickname: string | null,
  ): void {
    this.emit(GRITOS_CHAT_EVENTS.peerChange, {
      roomId,
      kind,
      peerId,
      nickname,
      peerCount: this.peerCount(),
    } satisfies GritosChatPeerChangeDetail)
  }

  /** Emits `gritos:error` (engine code or widget-local code). */
  private emitError(
    code: string,
    roomId?: string,
    params?: Readonly<Record<string, string | number>>,
    error?: unknown,
  ): void {
    const message = error instanceof Error ? error.message : undefined
    this.emit(GRITOS_CHAT_EVENTS.error, {
      code,
      ...(roomId !== undefined ? { roomId } : {}),
      ...(params !== undefined ? { params } : {}),
      ...(message !== undefined ? { message } : {}),
    } satisfies GritosChatErrorDetail)
  }

  /**
   * The `.join()` rejection path for widget-local conditions: renders the
   * line, emits `gritos:error` and throws the structured error (a plain
   * Error carrying the widget-local `code` — not a `CoreError`, whose code
   * vocabulary is the engine's).
   */
  private rejectWidget(code: string, renderLine: string): never {
    this.emitError(code)
    this.addLine(renderLine, 'error')
    const failure = new Error(renderLine) as Error & { code: string }
    failure.code = code
    throw failure
  }
}

// ---------------------------------------------------------------------------
// Module helpers
// ---------------------------------------------------------------------------

/** The browser language (guarded — Node evaluation has no navigator). */
function navigatorLanguageOf(): string | undefined {
  return typeof navigator === 'undefined' ? undefined : navigator.language
}

/** Maps an engine `Message` onto the widget's self-contained view type. */
function toWidgetMessage(message: Message): GritosChatMessage {
  return {
    id: message.id,
    roomId: message.roomId,
    authorId: message.authorId,
    authorNick: message.authorNick,
    text: message.text,
    ts: message.ts,
    own: message.authorId === 'self',
    encrypted: message.encrypted,
    ...(message.sealed === true ? { sealed: true } : {}),
    ...(message.expiresAt !== undefined ? { expiresAt: message.expiresAt } : {}),
    status: message.status,
    ...(message.recovered === true ? { recovered: true } : {}),
  }
}

/** One-line plain-text excerpt of a message (the reply context). */
function excerptOf(text: string): string {
  const firstLine = text.split('\n', 1)[0] ?? ''
  return firstLine.length > 80 ? `${firstLine.slice(0, 77)}…` : firstLine
}

// ---------------------------------------------------------------------------
// Registration + the mount helper
// ---------------------------------------------------------------------------

/**
 * Registers `<gritos-chat>` in the current realm (idempotent — the guard
 * makes the double-`<script>`-tag embed and HMR safe). Returns the
 * registered constructor. In a Node realm (no `customElements`) this is a
 * no-op that still returns the class, so the SDK resolution check can import
 * the module without a DOM.
 */
export function defineGritosElement(tag = 'gritos-chat'): typeof GritosChatElement {
  const registry = (globalThis as { customElements?: CustomElementRegistry }).customElements
  if (registry !== undefined && registry.get(tag) === undefined) {
    registry.define(tag, GritosChatElement)
  }
  return GritosChatElement
}

/** The mount options of `mountGritosWidget` (the attribute surface, plus the
 * programmatic `password`/`passphrase` secrets). */
export interface GritosWidgetOptions {
  /** The room to join; absent → the element resolves it (or renders its no-room state). */
  readonly room?: string
  /** The swarm namespace; default `'gritos-widget'`. */
  readonly appId?: string
  /** Relay `wss://` URLs (array or the attribute's comma-separated spelling). */
  readonly relays?: readonly string[] | string
  /** `'inline'` (default) or `'launcher'`. */
  readonly mode?: GritosChatMode
  /** `'public'` (default) | `'private'` | `'sealed'`. */
  readonly roomMode?: GritosChatRoomMode
  /** Private room's password — joins WITHOUT showing the gate. */
  readonly password?: string
  /** Sealed room's passphrase — joins WITHOUT showing the gate. */
  readonly passphrase?: string
  /** Preset nickname (default: the engine's ephemeral generator). */
  readonly nickname?: string
  /** `'light' | 'dark' | 'auto'` (default `auto`). */
  readonly theme?: GritosChatTheme
  /** `'en' | 'es' | 'pt' | 'auto'` (default `auto`). */
  readonly lang?: GritosChatLang
  /** `'none'` (the zero-trace default) | `'localStorage'`. */
  readonly persistence?: GritosChatPersistence
  /** Comma-separated feature opt-ins (see `GritosChatFeature`). */
  readonly features?: string
  /** Launcher button text (default: localized). */
  readonly launcherLabel?: string
  /** Resolve the room from the URL (`'hash'` | `'path'`). */
  readonly roomFrom?: GritosChatRoomFrom
}

/** The handle `mountGritosWidget` returns. */
export interface GritosWidgetHandle {
  /** The mounted element (its imperative API rides the same surface). */
  readonly element: GritosChatElement
  /** Leaves the room, destroys the client and removes the element (idempotent). */
  destroy(): void
}

/**
 * Mounts a `<gritos-chat>` element into `target` (a CSS selector or an
 * element) — the imperative twin of the HTML embed. Throws when the target
 * matches nothing or an explicitly PASSED `room` option is blank (an
 * embedder bug, never a silent no-op); omitting `room` is legal (the
 * element resolves `room-from` or renders its no-room state).
 */
export function mountGritosWidget(
  target: string | HTMLElement,
  options: GritosWidgetOptions = {},
): GritosWidgetHandle {
  const host = resolveTarget(target)
  if (options.room !== undefined && options.room.trim() === '') {
    throw new Error('[gritos-widget] options.room, when provided, must not be blank')
  }
  const ctor = defineGritosElement()
  const element = new (ctor as new () => GritosChatElement)()
  if (options.appId !== undefined) element.appId = options.appId
  if (options.relays !== undefined) element.relays = options.relays
  if (options.mode !== undefined) element.mode = options.mode
  if (options.roomMode !== undefined) element.roomMode = options.roomMode
  if (options.nickname !== undefined) element.nickname = options.nickname
  if (options.theme !== undefined) element.theme = options.theme
  if (options.lang !== undefined) element.lang = options.lang
  if (options.persistence !== undefined) element.persistence = options.persistence
  if (options.features !== undefined) element.features = options.features
  if (options.launcherLabel !== undefined) element.launcherLabel = options.launcherLabel
  if (options.roomFrom !== undefined) element.roomFrom = options.roomFrom
  if (options.room !== undefined) element.room = options.room
  if (options.password !== undefined) element.secret = { password: options.password }
  else if (options.passphrase !== undefined) element.secret = { passphrase: options.passphrase }
  host.appendChild(element)
  return {
    element,
    destroy(): void {
      element.destroy()
    },
  }
}

/** Resolves the mount target (selector or element); throws when absent. */
function resolveTarget(target: string | HTMLElement): HTMLElement {
  if (typeof target !== 'string') return target
  const found = document.querySelector<HTMLElement>(target)
  if (found === null) throw new Error(`[gritos-widget] no element matches '${target}'`)
  return found
}

// Auto-registration for the `<script>` embed: a plain HTML page drops the
// tag on the page and never touches the JS API. Guarded for Node (the SDK
// resolution check imports this module without a DOM).
if (typeof customElements !== 'undefined') {
  defineGritosElement()
}
