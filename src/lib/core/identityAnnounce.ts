/**
 * Issue #432 — the nickname re-announce inversion seam. When the session
 * identity's NICKNAME changes, two presence surfaces must re-announce:
 * the room swarms (the room manager's own `broadcastPresence`, fired inside
 * its `setNickname`) and the signal swarm (issue #105's whoami announce,
 * owned by `signalChannel.ts`'s `noteIdentityNicknameChanged`).
 *
 * The layering forbids the room manager from importing the signal channel
 * (signalChannel imports roomManager, never the reverse — plan §3), and
 * before this seam the signal-swarm half ran on a HOST subscription: the
 * SPA bootstrap watched its store's identity.nickname and called the
 * signal channel's seam itself. That works for the SPA, but an SDK host
 * driving the engine directly gets no re-announce — and the engine knows
 * the nickname changed before any host could.
 *
 * This module is the neutral middle (the same shape as `directMode.ts`):
 * the signal channel registers its announcer once at module load, and the
 * room manager's `setNickname` fires `announceIdentityNicknameChange`
 * after its room broadcast. Unbound (a host whose module graph never loads
 * the signal channel) the announce is an honest no-op. Like every contract
 * module: no runtime imports, no store or engine imports in either
 * direction. The registration is wiring, not disposable state — it is
 * never cleared by the test resets, mirroring
 * `onIdentityMaterialRebroadcast`'s subscription discipline.
 */

let announcer: (() => void) | null = null

/**
 * Registers the signal-swarm half of the nickname re-announce (the signal
 * channel's `noteIdentityNicknameChanged`). `null` unregisters (kept for
 * symmetry with the other seams; nothing in production unregisters).
 */
export function setIdentityNicknameAnnouncer(announcerFn: (() => void) | null): void {
  announcer = announcerFn
}

/**
 * The engine-side entry: forwards the nickname change to the registered
 * signal-swarm announcer, or silently does nothing while unbound (a host
 * whose module graph has no signal swarm has no surface to announce to).
 */
export function announceIdentityNicknameChange(): void {
  announcer?.()
}
