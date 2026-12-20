// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

/**
 * Issue #438 — the plain-HTML acceptance proof over the BUILT artifact:
 * the actual `packages/widget/dist/widget.iife.js` executes the way a
 * `<script>` tag evaluates it (in the page realm) and its public global
 * mounts `<gritos-chat>` with zero configuration and zero build tools.
 *
 * This lives in its OWN FILE on purpose: vitest isolates each file's jsdom
 * realm (its custom-elements registry included), and a realm must hold
 * exactly ONE copy of the element class — a page that loads the IIFE
 * `<script>` gets exactly this situation, while the source-level suites
 * (widgetElement.test.ts) exercise the source copy of the same class.
 *
 * Launcher mode only: the drawer is never opened, so the bundle creates no
 * client and touches no network — the fake transport seam of this file is
 * NOT wired into the bundle's own module copies (by design: the bundle is
 * self-contained).
 */

/** The public surface of the evaluated bundle global, as the tests use it. */
type WidgetElement = HTMLElement & { shadowRoot: ShadowRoot | null; joined: boolean }
interface GritosWidgetGlobal {
  mountGritosWidget(host: HTMLElement, options: Record<string, string>): {
    element: WidgetElement
    destroy(): void
  }
  GritosChatElement: CustomElementConstructor
  GRITOS_CHAT_EVENTS: Record<string, string>
  DEFAULT_WIDGET_APP_ID: string
}

const IIFE_PATH = 'packages/widget/dist/widget.iife.js'
const iifeAvailable = existsSync(IIFE_PATH)

afterEach(() => {
  document.body.innerHTML = ''
})

describe.runIf(iifeAvailable)('the built IIFE bundle (the <script>-tag consumer path)', () => {
  // The read and the evaluation live in beforeAll, NOT at describe level.
  // Vitest executes the describe callback at COLLECTION time even when
  // runIf(false) marks the suite skipped, so a collection-time
  // `readFileSync` fails the whole FILE with ENOENT on a fresh checkout
  // with no packages/*/dist — exactly what the manual CI dispatch hit
  // (the sibling suites sdkConsumerTypes/sdkPackageResolution read inside
  // their runIf'd tests for this reason). Hooks only run when the suite
  // actually runs, which is the skip contract of docs/sdk.md §8.
  let bundle: GritosWidgetGlobal
  beforeAll(() => {
    const code = readFileSync(IIFE_PATH, 'utf8')
    // Evaluating the bundle exactly as a script tag would (the page realm);
    // the trailing return hands the bundle's global out of the Function scope.
    bundle = new Function(`${code}\n;return GritosWidget;`)() as GritosWidgetGlobal
  })

  it('auto-registers <gritos-chat> and exports the embed API', () => {
    expect(typeof bundle.mountGritosWidget).toBe('function')
    expect(typeof bundle.GritosChatElement).toBe('function')
    expect(customElements.get('gritos-chat')).toBe(bundle.GritosChatElement)
    expect(bundle.GRITOS_CHAT_EVENTS.ready).toBe('gritos:ready')
    expect(bundle.GRITOS_CHAT_EVENTS.message).toBe('gritos:message')
    expect(bundle.GRITOS_CHAT_EVENTS.peerChange).toBe('gritos:peer-change')
    expect(bundle.GRITOS_CHAT_EVENTS.error).toBe('gritos:error')
    expect(bundle.GRITOS_CHAT_EVENTS.closed).toBe('gritos:closed')
    expect(bundle.DEFAULT_WIDGET_APP_ID).toBe('gritos-widget')
  })

  it('mounts a launcher widget and destroys it (no client, no network)', () => {
    const handle = bundle.mountGritosWidget(document.body, {
      room: 'iife-demo',
      mode: 'launcher',
      launcherLabel: 'Talk to someone now',
    })
    const element = handle.element
    expect(element.localName).toBe('gritos-chat')
    expect(element.shadowRoot).not.toBeNull()
    const fab = element.shadowRoot!.querySelector('.fab')
    expect(fab?.textContent).toContain('Talk to someone now')
    expect(fab?.getAttribute('aria-haspopup')).toBe('dialog')
    expect(element.shadowRoot!.querySelector('[role="dialog"]')).not.toBeNull()
    // The lazy contract: no drawer open, no client — the element joins nothing.
    expect(element.joined).toBe(false)
    handle.destroy()
    expect(element.isConnected).toBe(false)
  })

  it('upgrades a bare <gritos-chat> tag placed in static HTML', () => {
    const ready = new Promise<CustomEvent>((resolve) => {
      document.body.addEventListener('gritos:ready', (event) => {
        resolve(event as CustomEvent)
      }, { once: true })
    })
    document.body.innerHTML =
      '<gritos-chat room="class-101" mode="launcher" app-id="plain-html-app"></gritos-chat>'
    const element = document.querySelector('gritos-chat') as HTMLElement & { shadowRoot: ShadowRoot }
    expect(element.shadowRoot).not.toBeNull()
    expect(element.shadowRoot.querySelector('.fab')).not.toBeNull()
    return ready.then((event) => {
      expect(event.detail).toEqual({ appId: 'plain-html-app', room: 'class-101', mode: 'launcher' })
    })
  })
})
