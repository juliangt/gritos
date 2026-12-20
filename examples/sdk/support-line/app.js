// Recipe 4 — support-line host wiring (issue #441).
//
// The launcher widget already provides: the lazy join (no network until the
// first drawer open), the unread badge, Esc-to-close, and the panic
// quick-exit (tears down connections, wipes state, emits gritos:closed with
// reason 'panic'). This module adds the two host-side behaviors a support
// line usually wants:
//
// 1. QUICK-EXIT VANISH: when the visitor uses the panic quick-exit, remove
//    the element from the page entirely — a support-line visitor who just
//    wiped their session should not be left looking at the chat frame.
// 2. CLOSED-DRAWER CUE: emit a console-side hook (and keep the button
//    labeled) when the drawer closed normally, so the host can log the
//    interaction WITHOUT storing anything about the conversation itself.
//
// The element is typed through JSDoc; this module is compile-checked against
// the built @gritos/widget declarations by tests/sdkConsumerTypes.test.ts.

/**
 * @param {import('@gritos/widget').GritosChatElement | null} element
 */
function wireSupportLine(element) {
  if (element === null) return

  element.addEventListener('gritos:closed', (event) => {
    const detail = /** @type {CustomEvent<import('@gritos/widget').GritosChatClosedDetail>} */ (
      event
    ).detail
    if (detail.reason === 'panic') {
      // The widget has already: closed every swarm, wiped ALL in-memory
      // state (client + widget view), cleared timers and dispatched this
      // event. Nothing was persisted in the first place (persistence
      // default 'none'), so destroy() here only removes the frame.
      element.destroy()
      return
    }
    // reason 'user': the drawer closed normally. The launcher keeps the
    // session (the room stays joined) so a returning visitor continues
    // where they left off — for a strict close-to-vanish policy instead,
    // call element.leave() here (closes the mesh, clears the feed).
    console.info('[support-line] drawer closed; session retained in memory only')
  })

  element.addEventListener('gritos:error', (event) => {
    const detail = /** @type {CustomEvent<import('@gritos/widget').GritosChatErrorDetail>} */ (
      event
    ).detail
    // Structured, locale-free codes only — render your own copy.
    console.warn('[support-line] widget error:', detail.code)
  })
}

wireSupportLine(
  /** @type {import('@gritos/widget').GritosChatElement | null} */ (
    document.querySelector('gritos-chat')
  ),
)
