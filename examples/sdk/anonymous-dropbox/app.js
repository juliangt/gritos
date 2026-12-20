// Recipe 3 — host-side listener for the drop channel (issue #441).
//
// The embed itself needs NO JavaScript (the element renders its own
// passphrase gate and panic button). This small module shows the two host
// hooks an embedder typically adds: logging widget-local errors, and a
// last-resort vanish (destroy the element) once the visitor used the panic
// quick-exit, so the ended chat does not stay on screen.
//
// The element is fetched typed through JSDoc; this module is compile-checked
// against the built @gritos/widget declarations by tests/sdkConsumerTypes.test.ts.

/**
 * @param {import('@gritos/widget').GritosChatElement | null} element
 */
function watchDropWidget(element) {
  if (element === null) return

  // Structured, locale-free codes (engine or widget-local):
  // widget:no-room | widget:passphrase-required | widget:join-failed |
  // widget:config-error | room_name_invalid | relay_unreachable | ...
  element.addEventListener('gritos:error', (event) => {
    const detail = /** @type {CustomEvent<import('@gritos/widget').GritosChatErrorDetail>} */ (
      event
    ).detail
    console.warn('[drop-channel] widget error:', detail.code, detail.params ?? {})
  })

  // The panic quick-exit: the widget already tore everything down and
  // wiped its state. reason 'panic' → remove the element from the page
  // entirely (close-to-vanish); reason 'user' → the drawer was closed
  // normally and the launcher stays available.
  element.addEventListener('gritos:closed', (event) => {
    const detail = /** @type {CustomEvent<import('@gritos/widget').GritosChatClosedDetail>} */ (
      event
    ).detail
    if (detail.reason === 'panic') element.destroy()
  })
}

watchDropWidget(
  /** @type {import('@gritos/widget').GritosChatElement | null} */ (
    document.querySelector('gritos-chat')
  ),
)
