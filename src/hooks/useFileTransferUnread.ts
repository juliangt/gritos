import { useEffect } from 'react'
import { onFileOffer } from '../lib/p2p/fileTransfer'
import { useAppStore } from '../stores/useAppStore'

/**
 * Audit G6 (issue #271) — incoming-offer awareness. The §12.4 cards render
 * ONLY in the active view's strip, so an offer landing in a background room
 * or DM was invisible: no badge, no cue of any kind. This hook mounts the
 * ONE engine-seam subscription that closes that gap: every validated
 * incoming offer increments the unread badge of the conversation it belongs
 * to when that conversation is not on screen (`incrementFileOfferUnread` —
 * the sender's DM channel when one exists, the swarm room otherwise;
 * cleared on open by the ordinary setActiveView semantics).
 *
 * Mounted ONCE at the ChatLayout level (beside useNotifications), NOT per
 * hook instance: `useFileTransfers` has several live instances and a badge
 * must increment once per offer. Deliberately minimal per the issue: the
 * badge is the requirement — no OS notification, no sound and no mention
 * path fire for a transfer offer (H3's notification options stay their own
 * task), and the engine itself remains arrival-silent (the store action is
 * a UI-layer concern driven by the `onFileOffer` seam).
 */
export function useFileTransferUnread(): void {
  useEffect(() => {
    return onFileOffer((roomId, peerId) => {
      useAppStore.getState().incrementFileOfferUnread(roomId, peerId)
    })
  }, [])
}
