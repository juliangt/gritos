/**
 * Audit G4 (issue #269) — the shared indeterminate spinner, extracted from
 * audit A8's StatusDot `searching` recipe: a hollow ring whose top arc is
 * transparent, spinning under the `motion-safe:` guard (audit A9 — under
 * `prefers-reduced-motion: reduce` it stays a static ring, still readable as
 * "in progress" next to its text). The color stays per call site exactly
 * like the size: the knock flow's waiting line passes `border-warning` to
 * speak the same "waiting" vocabulary as the searching dot (C8: warning is
 * a FILL token, and a ring border is a fill).
 *
 * Purely decorative (`aria-hidden`): the accompanying text — inside the
 * caller's `role="status"` live region — carries the state, so screen
 * readers never announce the spinning itself.
 *
 * StatusDot keeps its own inline ring (its raw source is pinned by
 * tests/motion.test.ts's A9 walk); new spinners compose THIS component.
 */

/** The A8 ring recipe minus the color (call site picks the status token). */
const RING_CLASSES =
  'inline-block rounded-full border-[1.5px] border-t-transparent motion-safe:animate-spin'

export function Spinner({ className }: { className: string }) {
  return <span aria-hidden="true" className={`${RING_CLASSES} ${className}`} />
}
