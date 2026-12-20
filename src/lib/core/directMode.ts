/**
 * Issue #431 — the direct-mode inversion seam (#291's "one truth" rule,
 * re-homed): the UI toggles direct mode through the app store's
 * `setDirectMode`, which must reach the transport (park/wake the relay
 * pool) WITHOUT the store importing the room manager — that edge is half
 * of the store ↔ engine import cycle this issue removes.
 *
 * This module is the neutral middle: the host bootstrap registers the
 * transport handler (`setDirectMode` from the room manager) at bind time,
 * and the store's action calls `transportSetDirectMode`, which forwards
 * when bound and no-ops when not (an unbound store — pure store tests, a
 * host without the engine — simply mirrors the flag, which is the honest
 * store-only behavior). Like every contract module: no runtime imports, no
 * store or engine imports in either direction.
 */

let handler: ((on: boolean) => void) | null = null

/**
 * Registers the transport half of direct mode (the room manager's
 * `setDirectMode`). `null` unregisters (tests restore the pristine seam).
 */
export function setDirectModeTransportHandler(handlerFn: ((on: boolean) => void) | null): void {
  handler = handlerFn
}

/**
 * The store-side entry: forwards the toggle to the registered transport
 * handler, or silently does nothing while unbound (see the docblock).
 */
export function transportSetDirectMode(on: boolean): void {
  handler?.(on)
}
