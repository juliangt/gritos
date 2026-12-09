import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { ReactElement, ReactNode } from 'react'

/**
 * Shared anchored-floating-surface machinery (audit G8, extracted from the
 * E8 peer menu; the peer menu left the contract in issue #335 — it became
 * an inline collapsible rendered in flow under its row, with no portal, no
 * fixed anchor and no close-on-scroll — leaving the join popover as the
 * consumer, which keeps the full contract: portal, fixed anchor,
 * Esc/outside/scroll/resize dismissals, focus hands):
 *
 * - The open surface renders through `renderInPortal` into document.body,
 *   floated by a `position: fixed` wrapper anchored to the trigger's
 *   viewport rect (`openAt` — taken when the surface opens). Portaled, it
 *   escapes every `overflow-y-auto` clipping context (the sidebar's list
 *   wrapper) and can never push content down.
 * - While open, dismissal is the E8/A7 contract: Esc closes AND hands the
 *   focus back to the trigger (`returnFocusRef`); a pointer-down beyond the
 *   surface and its `insideRefs` (the trigger) closes without stealing
 *   focus; any scroll (capture phase, so the lists' internal scrollers are
 *   caught too) or viewport resize closes it — the fixed anchor is stale by
 *   then (close-on-scroll chosen over repositioning). Scrolls scoped to the
 *   surface
 *   ITSELF (the join popover's internally scrolling E7 offer list) move no
 *   anchor and are ignored.
 * - A modal dialog riding ON TOP of the open surface (the E7 swap consent
 *   over the join popover) suspends the outside-close: pointer-downs inside
 *   any open modal (its `data-gritos-overlay` backdrop) belong to an
 *   in-progress flow whose own Esc/backdrop contract governs, never to an
 *   outside dismissal.
 * - `focusOnOpen` moves the focus to the surface's first focusable element
 *   with `preventScroll` (audit A7's keyboard entry; a focus-induced page
 *   scroll would otherwise race the close-on-scroll listener in the same
 *   tick the surface opened). The effect keys on the anchor position, so
 *   content re-renders while open (typing, store updates) never steal the
 *   focus back — only an actual open/re-anchor does.
 *
 * jsdom rects are all-zero, which is harmless: the suites assert behavior
 * (portal target, close contracts), not coordinates.
 */

/** First-focusable lookup for `focusOnOpen`, DOM order wins (the join form's
 * name input leads). */
const FIRST_FOCUSABLE_SELECTOR = 'input, select, textarea, button, [href], [tabindex]'

export interface AnchoredPopover {
  /** The floating element itself — the outside-close counts it as inside. */
  popoverRef: RefObject<HTMLDivElement | null>
  /** Viewport position for the fixed wrapper (the anchor's rect at open). */
  pos: { top: number; left: number }
  /** Re-anchor to the given trigger element (call when opening). */
  openAt: (anchor: HTMLElement) => void
}

export function useAnchoredPopover(args: {
  open: boolean
  onClose: () => void
  /** Elements that count as "inside" alongside the popover (the trigger). */
  insideRefs?: ReadonlyArray<RefObject<HTMLElement | null>>
  /** Esc hands the focus back to this element before closing (audit A7). */
  returnFocusRef?: RefObject<HTMLElement | null>
  /** Opening moves the focus to the popover's first focusable element. */
  focusOnOpen?: boolean
}): AnchoredPopover {
  const { open, onClose, insideRefs, returnFocusRef, focusOnOpen } = args
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState({ top: 0, left: 0 })

  // The E8 anchor: the trigger's viewport rect (+2 px gap below, +8 px inset
  // from the left edge — the join popover's own anchor offsets). A bail-out
  // on equal coordinates keeps render-driven re-anchors (the executor-opened
  // popover) from looping.
  const openAt = useCallback((anchor: HTMLElement) => {
    const rect = anchor.getBoundingClientRect()
    const top = rect.bottom + 2
    const left = rect.left + 8
    setPos((previous) => (previous.top === top && previous.left === left ? previous : { top, left }))
  }, [])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
        returnFocusRef?.current?.focus()
      }
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node)) return
      const insidePopover = popoverRef.current?.contains(target) === true
      const insideAnchors =
        insideRefs?.some((ref) => ref.current?.contains(target) === true) === true
      // A modal over the surface (backdrop marker in Modal.tsx) is an
      // in-progress flow — its own contract governs, not the outside-close.
      const insideOverlay =
        target instanceof Element && target.closest('[data-gritos-overlay]') !== null
      if (!insidePopover && !insideAnchors && !insideOverlay) onClose()
    }
    // Once anything scrolls (capture catches every internal scroller) or the
    // viewport resizes, the anchor is stale — close rather than drift. A
    // scroll scoped to the popover itself moves no anchor (the internally
    // scrolling offer list); window-scroll targets are not Nodes, so guard
    // the containment check.
    const closeOnMove = (event: Event) => {
      if (
        event.type === 'scroll' &&
        event.target instanceof Node &&
        popoverRef.current?.contains(event.target)
      ) {
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('scroll', closeOnMove, { capture: true, passive: true })
    window.addEventListener('resize', closeOnMove)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('scroll', closeOnMove, { capture: true })
      window.removeEventListener('resize', closeOnMove)
    }
    // Listener identity churn (inline onClose closures) is benign: the same
    // contract re-arms, no surface state lives in the listeners.
  }, [open, onClose, insideRefs, returnFocusRef])

  // Opening — or re-anchoring to another trigger — lands the focus on the
  // surface's first focusable element. Keyed on the anchor position, NOT on
  // every render (see the module docblock).
  useEffect(() => {
    if (!open || focusOnOpen !== true) return
    popoverRef.current
      ?.querySelector<HTMLElement>(FIRST_FOCUSABLE_SELECTOR)
      ?.focus({ preventScroll: true })
  }, [open, pos, focusOnOpen])

  return { popoverRef, pos, openAt }
}

/**
 * Renders `node` through a portal into document.body — the E8/G8 route out
 * of every clipping context. The client-only app never server-renders, but
 * the guard keeps a render without a portal target (SSR, exotic test
 * harnesses) from crashing: it falls back to the in-place markup.
 */
export function renderInPortal(node: ReactElement): ReactNode {
  const body = typeof document === 'undefined' ? null : document.body
  if (body === null) return node
  return createPortal(node, body)
}
