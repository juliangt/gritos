/**
 * Favicon attention cue (audit H3): overlays a filled dot on the page icon
 * while unread messages are pending in an unfocused window, swapping the
 * favicon's href for a canvas-drawn data URL; the original href is restored
 * when the cue clears (unread drained, window focused, unmount).
 *
 * Best-effort and fully guarded by design — the cue is cosmetic and must
 * never crash or visibly break the page:
 *
 *  - The base icon reference is read from the DOM (the first
 *    `<link rel="icon">`), never hardcoded, so relative subpath deployments
 *    (issue #40) and future icon changes keep working. Only that first link
 *    is badged — the one modern browsers actually render; the PNG fallback
 *    link stays untouched.
 *  - The draw source is that same icon, so an SVG favicon (ours is
 *    viewBox-only, without intrinsic width/height) can fail to rasterize or
 *    taint the canvas in some browsers. Every failure mode — the image never
 *    loading, `getContext('2d')` returning null (no canvas: jsdom, exotic
 *    browsers), `drawImage` throwing, `toDataURL` throwing SecurityError on
 *    a tainted canvas — is swallowed and the plain favicon simply stays.
 *    The href is only swapped AFTER a successful draw, so there is never a
 *    broken icon: silent skip, never a regression.
 *  - The swap itself is CSP-safe: index.html already allows `img-src data:`.
 *  - An in-flight draw is discarded if the cue clears while the image is
 *    still loading (epoch guard), so a stale draw can never re-badge a
 *    restored favicon.
 */

/** Badge canvas size — draws at 2x the usual 32px for crispness. */
const CANVAS_SIZE = 64
/** Bottom-right filled dot geometry, on the 64px canvas. */
const DOT_CENTER = 46
const DOT_RADIUS = 13
/** Light-theme accent token (--gritos-accent), used when CSS vars cannot be read. */
const FALLBACK_DOT_COLOR = '#c2410c'

/** The captured base icon href, remembered the first time a badge is drawn. */
let originalHref: string | null = null
/** Bumped on restore so a pending async draw can never re-badge afterwards. */
let drawEpoch = 0

/** Test seam: clears the captured base href so suites start from scratch. */
export function resetFaviconBadgeForTests(): void {
  originalHref = null
  drawEpoch += 1
}

function currentIconLink(): HTMLLinkElement | null {
  return document.querySelector<HTMLLinkElement>('link[rel="icon"]')
}

/** The accent dot color, resolved from the live theme token when readable. */
function badgeDotColor(): string {
  try {
    const token = getComputedStyle(document.documentElement)
      .getPropertyValue('--gritos-accent')
      .trim()
    return token !== '' ? token : FALLBACK_DOT_COLOR
  } catch {
    return FALLBACK_DOT_COLOR
  }
}

/** Restores the captured base href and cancels any in-flight draw. */
function restore(link: HTMLLinkElement): void {
  drawEpoch += 1
  if (originalHref !== null && link.getAttribute('href') !== originalHref) {
    link.setAttribute('href', originalHref)
  }
}

/**
 * Draws the icon + accent dot onto a canvas and swaps the link href to the
 * data URL. Every failure path is a silent skip: the href is only written
 * after the whole draw succeeded.
 */
function draw(link: HTMLLinkElement): void {
  const source = originalHref
  if (source === null) return
  const canvas = document.createElement('canvas')
  canvas.width = CANVAS_SIZE
  canvas.height = CANVAS_SIZE
  const context = canvas.getContext('2d')
  // No canvas implementation (jsdom, stripped-down browsers): skip silently.
  if (context === null) return
  const epoch = drawEpoch
  const image = new Image()
  image.onload = () => {
    try {
      // The cue cleared (or re-drew) while the image was loading: drop it.
      if (epoch !== drawEpoch) return
      context.drawImage(image, 0, 0, CANVAS_SIZE, CANVAS_SIZE)
      context.beginPath()
      context.arc(DOT_CENTER, DOT_CENTER, DOT_RADIUS, 0, 2 * Math.PI)
      context.fillStyle = badgeDotColor()
      context.fill()
      // Throws SecurityError on a tainted canvas (the SVG-quirk case):
      // caught below, the original href is still in place so nothing breaks.
      link.setAttribute('href', canvas.toDataURL('image/png'))
    } catch {
      // Rasterize/draw failure: skip silently, keep the plain favicon.
    }
  }
  image.onerror = () => {
    // The icon never loaded: skip silently, the href is untouched.
  }
  image.src = source
}

/**
 * Shows (`active: true`) or clears (`active: false`) the favicon badge.
 * Idempotent: badging twice re-uses the captured base href; clearing
 * without a badge is a no-op.
 */
export function setFaviconBadge(active: boolean): void {
  try {
    const link = currentIconLink()
    if (link === null) return // no icon link (tests, exotic pages): no-op
    if (!active) {
      restore(link)
      return
    }
    const href = link.getAttribute('href')
    // No usable base icon in the DOM, or already badged: nothing to do.
    if (href === null || href.startsWith('data:')) return
    if (originalHref === null) originalHref = href
    draw(link)
  } catch {
    // The cue is cosmetic: never let it crash the app.
  }
}
