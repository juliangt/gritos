import { describe, expect, it } from 'vitest'
import features from '../docs/features.md?raw'

/**
 * Release guard for issue #343 (task 2 — the docs sweep), following the
 * callDocs/generalTabDocs discipline: the markdown is read through vite's
 * `?raw` transform (no `node:fs`), so the assertions run against the exact
 * bytes on disk. Pinned here:
 *
 *  1. the features.md "Presence & latency" bullet's peer-panel sentence
 *     (issue #335) — the first doc pin for the peer-list paragraph, so the
 *     action list and the in-flow-in-the-drawer placement stay documented,
 *  2. the drawer-close extension (issue #343, task 1 shipped the behavior;
 *     this task documents it): the view-opening peer-menu entries (Direct
 *     message, Voice/Video call once the invite is actually placed — a
 *     refusal keeps the drawer open with its warning toast) collapse the
 *     compact-shell drawer through the same seam the room and DM rows fire,
 *     and the non-navigating entries (Copy fingerprint, Mute/Unmute) keep
 *     it open. The behavior itself is pinned by the sidebar/drawerFocusTrap
 *     suites — this guard pins the WORDING.
 */

describe('peer list documentation (issue #343 / #425, task 5 guard)', () => {
  it('pins the Participants panel/drawer placement and inline peer-panel sentence', () => {
    expect(features).toContain(
      'The peer list lives in a contextual Participants panel/drawer toggled from the room header',
    )
    expect(features).toContain(
      'Since issue #335 pressing a peer row expands an inline actions panel directly beneath the row — Direct message, Voice call, Video call, Copy fingerprint, and Mute/Unmute',
    )
    expect(features).toContain('being in flow it stays visible inside the Participants panel/drawer')
  })

  it('pins the view-opening close sentences: view-opening entries close the Participants panel/drawer', () => {
    expect(features).toContain(
      'the entries that leave the room view close the Participants panel/drawer',
    )
    // The call entries fire on SUCCESS only; a refusal keeps the user here.
    expect(features).toContain(
      'Direct message, and Voice call/Video call once the invite is actually placed',
    )
    expect(features).toContain('a refusal keeps the panel/drawer open with its warning toast')
    expect(features).toContain('fire the `onViewOpened` seam')
    // The point of closing: the call's behavior is visible immediately.
    expect(features).toContain(
      'so the opened DM view or the call strip is visible the moment the action lands',
    )
  })

  it('pins the keep-open clause: the non-navigating entries never close the panel/drawer', () => {
    expect(features).toContain(
      'the non-navigating entries (Copy fingerprint, Mute/Unmute) keep it open',
    )
  })
})
