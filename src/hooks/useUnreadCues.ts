import { useEffect, useRef, useState } from 'react'
import type { AppState } from '../stores/useAppStore'
import { useAppStore } from '../stores/useAppStore'
import { setFaviconBadge } from '../lib/faviconBadge'

/**
 * Attention cues for a visible-but-unfocused window (audit H3). Desktop
 * notifications only fire while the tab is HIDDEN (RF-09), so a visible
 * window that lost focus (another window on top, a minimized window) gets
 * no cue at all. This hook, mounted once at App level, closes that gap
 * with two passive cues driven by the same state — the total unread count
 * across rooms and DM channels AND whether the window currently holds
 * focus:
 *
 *  1. Document title: "(N) <base title>" while the window is unfocused and
 *     unread is pending; the base title (captured from the DOM at mount,
 *     index.html's exact string) is restored on the window `focus` event or
 *     when unread drains. Opening a conversation clears its unread
 *     (setActiveView, RF-02/RF-04), so any surviving unread is by
 *     construction outside the view the user is looking at — no per-view
 *     arithmetic is needed.
 *  2. Favicon badge: a filled accent dot over the page icon (see
 *     lib/faviconBadge) shown and restored with the same rule.
 *
 * Both cues are cosmetic and fully guarded; a cue must never crash the app.
 * A notification SOUND is deliberately not part of this: it is an extra
 * surface that needs its own opt-in design (a settings toggle, per-OS
 * behavior) — the OS already plays its own alert for notifications.
 */

/** Pure: the total unread count across rooms, DMs and manual DM channels. */
export function totalUnread(state: Pick<AppState, 'rooms' | 'dms' | 'manualDms'>): number {
  let total = 0
  for (const room of Object.values(state.rooms)) total += room.unread
  for (const channel of Object.values(state.dms)) total += channel.unread
  for (const channel of Object.values(state.manualDms)) total += channel.unread
  return total
}

/** Pure: the badged title format — the count prefix on the base title. */
export function unreadTitle(count: number, base: string): string {
  return `(${count}) ${base}`
}

/**
 * index.html's title, used when the hook mounts into a document without a
 * title (bare test documents) so the restore value is still meaningful.
 */
const BASE_TITLE_FALLBACK = 'gritos — serverless p2p chat'

/**
 * Whether the window currently holds focus, kept live through the window
 * `focus`/`blur` events (the audit H3 case: a visible window that lost
 * focus — document.hidden alone cannot see it). Seeded from
 * document.hasFocus so a remount into an already-blurred window is correct.
 */
function useWindowFocused(): boolean {
  const [focused, setFocused] = useState(() =>
    typeof document.hasFocus === 'function' ? document.hasFocus() : true,
  )
  useEffect(() => {
    const markFocused = (): void => setFocused(true)
    const markBlurred = (): void => setFocused(false)
    window.addEventListener('focus', markFocused)
    window.addEventListener('blur', markBlurred)
    return () => {
      window.removeEventListener('focus', markFocused)
      window.removeEventListener('blur', markBlurred)
    }
  }, [])
  return focused
}

/**
 * Audit H3 — the unread title cue and the favicon badge, mounted once at
 * App level (see the module doc above). The base title is captured from
 * the DOM at mount and never hardcoded, so the restore always puts back
 * exactly what index.html shipped.
 */
export function useUnreadCues(): void {
  const unread = useAppStore((state) => totalUnread(state))
  const focused = useWindowFocused()
  const baseTitleRef = useRef<string | null>(null)
  const badged = unread > 0 && !focused

  useEffect(() => {
    if (baseTitleRef.current === null) {
      baseTitleRef.current = document.title !== '' ? document.title : BASE_TITLE_FALLBACK
    }
    const base = baseTitleRef.current
    const desired = badged ? unreadTitle(unread, base) : base
    if (document.title !== desired) document.title = desired
    return () => {
      // Runs on every re-run too (harmless: the body re-applies the badge
      // right after) and, crucially, on unmount with a live badge.
      if (document.title !== base) document.title = base
    }
  }, [unread, badged])

  useEffect(() => {
    setFaviconBadge(badged)
    return () => {
      if (badged) setFaviconBadge(false)
    }
  }, [badged])
}
