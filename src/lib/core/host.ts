/**
 * Issue #431 — the ENGINE-side facade over the binding contract. Every
 * engine module (`src/lib/p2p/*`) reads host state and reports writes
 * through the two objects below instead of importing the host's store
 * singletons:
 *
 * - `appHost` — the app-state half: property reads (rooms, dms, manualDms,
 *   identity, activeView, recentRooms) are LIVE getters (each access asks
 *   the bound adapter for the current snapshot, exactly like the
 *   `useAppStore.getState()` reads they replace) and the methods are the
 *   state writes, forwarded as typed `CoreEvent`s through the sink.
 * - `settingsHost` — the settings half: the live `settings` getter plus
 *   the write commands (mute/unmute with their answers) and the
 *   last-seen-nickname read.
 *
 * Methods that the engine's control flow DEPENDS ON (a return value steers
 * it) are explicit adapter commands (`sweepExpiredMessages`,
 * `muteFingerprint`, `unmuteFingerprint`); everything else is fire-and-
 * forget events. The sink contract is synchronous, so read-after-write
 * sequences keep their exact pre-decoupling semantics.
 *
 * This module is pure: it imports the contract and the domain types only —
 * never the host stores, i18n, React, DOM or components.
 */

import { coreState, emitCoreEvent, type CoreLocalizedText } from './contract'
import type { PeerChannelCompat } from '../p2p/protocol'
import type {
  ActiveView,
  DmChannel,
  Identity,
  Message,
  Peer,
  Room,
  RoomStatus,
  Settings,
} from './types'

/**
 * The app-state facade. Method signatures mirror the store actions the
 * engine calls one-to-one, so a call site only changes the receiver, never
 * its arguments.
 */
export const appHost = {
  // -- live reads -----------------------------------------------------------
  get rooms(): Record<string, Room> {
    return coreState().getRooms()
  },
  get dms(): Record<string, DmChannel> {
    return coreState().getDms()
  },
  get manualDms(): Record<string, DmChannel> {
    return coreState().getManualDms()
  },
  get identity(): Identity | null {
    return coreState().getIdentity()
  },
  get activeView(): ActiveView | null {
    return coreState().getActiveView()
  },
  get recentRooms(): string[] {
    return coreState().getRecentRooms()
  },
  // -- identity & app shell writes ------------------------------------------
  setIdentity(identity: Identity): void {
    emitCoreEvent({ type: 'identity:set', identity })
  },
  setRecentRooms(rooms: string[]): void {
    emitCoreEvent({ type: 'recent_rooms:set', rooms })
  },
  setActiveView(view: ActiveView | null): void {
    emitCoreEvent({ type: 'active_view:set', view })
  },
  // -- room writes -----------------------------------------------------------
  upsertRoom(room: Room): void {
    emitCoreEvent({ type: 'room:upserted', room })
  },
  removeRoom(roomId: string): void {
    emitCoreEvent({ type: 'room:removed', roomId })
  },
  setRoomStatus(roomId: string, status: RoomStatus): void {
    emitCoreEvent({ type: 'room:status', roomId, status })
  },
  setRoomTopic(roomId: string, topic: string | null): void {
    emitCoreEvent({ type: 'room:topic', roomId, topic })
  },
  setTyping(roomId: string, peerId: string, at: number | null): void {
    emitCoreEvent({ type: 'room:typing', roomId, peerId, at })
  },
  addPeer(roomId: string, peer: Peer): void {
    emitCoreEvent({ type: 'room:peer_added', roomId, peer })
  },
  updatePeer(roomId: string, peerId: string, patch: Partial<Peer>): void {
    emitCoreEvent({ type: 'room:peer_updated', roomId, peerId, patch })
  },
  removePeer(roomId: string, peerId: string): void {
    emitCoreEvent({ type: 'room:peer_removed', roomId, peerId })
  },
  setRoomPeerlessHint(roomId: string, hint: boolean): void {
    emitCoreEvent({ type: 'room:peerless_hint', roomId, hint })
  },
  setRoomDirectPeerLost(roomId: string, lost: boolean): void {
    emitCoreEvent({ type: 'room:direct_peer_lost', roomId, lost })
  },
  setRoomIceBlocked(roomId: string, blocked: boolean, turnConfigured?: boolean): void {
    emitCoreEvent({ type: 'room:ice_blocked', roomId, blocked, turnConfigured })
  },
  setRoomNetRecovering(roomId: string, recovering: boolean): void {
    emitCoreEvent({ type: 'room:net_recovering', roomId, recovering })
  },
  setRoomModeMismatch(roomId: string, mismatch: boolean): void {
    emitCoreEvent({ type: 'room:mode_mismatch', roomId, mismatch })
  },
  bumpRoomHandshakeFailures(roomId: string): void {
    emitCoreEvent({ type: 'room:handshake_failure', roomId })
  },
  offerHistoryShare(roomId: string, peerId: string, n: number): void {
    emitCoreEvent({ type: 'room:history_share_offer', roomId, peerId, n })
  },
  clearHistoryShareAsk(roomId: string): void {
    emitCoreEvent({ type: 'room:history_share_ask_clear', roomId })
  },
  // -- room messages & receipts ----------------------------------------------
  appendMessage(roomId: string, message: Message, localizedText?: CoreLocalizedText): void {
    emitCoreEvent({ type: 'message:appended', roomId, message, localizedText })
  },
  appendRecoveredMessage(
    roomId: string,
    message: Message,
    localizedText?: CoreLocalizedText,
  ): void {
    emitCoreEvent({ type: 'message:recovered_appended', roomId, message, localizedText })
  },
  markMessagesDelivered(roomId: string, ids: string[]): void {
    emitCoreEvent({ type: 'message:delivered', roomId, ids })
  },
  markQueuedSent(roomId: string, ids: string[]): void {
    emitCoreEvent({ type: 'message:queued_sent', roomId, ids })
  },
  applyMessageReactions(
    roomId: string,
    ids: string[],
    emoji: string,
    reactorId: string,
    on: boolean,
  ): void {
    emitCoreEvent({ type: 'message:reactions_applied', roomId, ids, emoji, reactorId, on })
  },
  applyDmMessageReactions(
    channelKey: string,
    ids: string[],
    emoji: string,
    reactorId: string,
    on: boolean,
  ): void {
    emitCoreEvent({ type: 'dm:reactions_applied', channelKey, ids, emoji, reactorId, on })
  },
  // -- DM channels (room-backed + signal-swarm share the `dms` slice) --------
  ensureDmChannel(channelKey: string, peerNick: string, peerFingerprint: string | null): void {
    emitCoreEvent({
      type: 'dm:channel_ensured',
      channelKey,
      peerNick,
      peerFingerprint,
      scope: 'room',
    })
  },
  ensureGlobalDmChannel(channelKey: string, peerNick: string, peerFingerprint: string | null): void {
    emitCoreEvent({
      type: 'dm:channel_ensured',
      channelKey,
      peerNick,
      peerFingerprint,
      scope: 'global',
    })
  },
  appendDmMessage(
    channelKey: string,
    message: Message,
    localizedText?: CoreLocalizedText,
  ): void {
    emitCoreEvent({ type: 'dm:message_appended', channelKey, message, localizedText })
  },
  markDmMessagesDelivered(channelKey: string, ids: string[]): void {
    emitCoreEvent({ type: 'dm:messages_delivered', channelKey, ids })
  },
  markDmQueuedSent(channelKey: string, ids: string[]): void {
    emitCoreEvent({ type: 'dm:queued_sent', channelKey, ids })
  },
  setDmTyping(channelKey: string, at: number | null): void {
    emitCoreEvent({ type: 'dm:typing', channelKey, at })
  },
  setDmAvailable(channelKey: string, available: boolean): void {
    emitCoreEvent({ type: 'dm:available', channelKey, available })
  },
  setDmCompat(channelKey: string, compat: PeerChannelCompat): void {
    emitCoreEvent({ type: 'dm:compat', channelKey, compat })
  },
  setDmKeyChanged(channelKey: string, keyChanged: boolean): void {
    emitCoreEvent({ type: 'dm:key_changed', channelKey, keyChanged })
  },
  setDmVerified(channelKey: string, verified: boolean): void {
    emitCoreEvent({ type: 'dm:verified', channelKey, verified })
  },
  setDmGate(channelKey: string, dmGate: boolean): void {
    emitCoreEvent({ type: 'dm:gate', channelKey, dmGate })
  },
  // -- trackerless manual channels (the `manualDms` slice) -------------------
  ensureManualDmChannel(channelKey: string, peerNick: string, peerFingerprint: string | null): void {
    emitCoreEvent({ type: 'manual_dm:channel_ensured', channelKey, peerNick, peerFingerprint })
  },
  appendManualDmMessage(
    channelKey: string,
    message: Message,
    localizedText?: CoreLocalizedText,
  ): void {
    emitCoreEvent({ type: 'manual_dm:message_appended', channelKey, message, localizedText })
  },
  markManualDmMessagesDelivered(channelKey: string, ids: string[]): void {
    emitCoreEvent({ type: 'manual_dm:messages_delivered', channelKey, ids })
  },
  setManualDmAvailable(channelKey: string, available: boolean): void {
    emitCoreEvent({ type: 'manual_dm:available', channelKey, available })
  },
  setManualDmTyping(channelKey: string, at: number | null): void {
    emitCoreEvent({ type: 'manual_dm:typing', channelKey, at })
  },
  setManualDmKeyChanged(channelKey: string, keyChanged: boolean): void {
    emitCoreEvent({ type: 'manual_dm:key_changed', channelKey, keyChanged })
  },
  setManualDmVerified(channelKey: string, verified: boolean): void {
    emitCoreEvent({ type: 'manual_dm:verified', channelKey, verified })
  },
  // -- commands with a RESULT (the host's answer steers the engine) ----------
  sweepExpiredMessages(now: number): string[] {
    return coreState().sweepExpiredMessages(now)
  },
} as const

/** The settings facade: the live record, the mute commands, the nick map. */
export const settingsHost = {
  get settings(): Settings {
    return coreState().getSettings()
  },
  setSettings(partial: Partial<Settings>): void {
    // Issue #431 — the only settings write the ENGINE performs is the
    // signal-swarm opt-in toggle (`setGlobalDmEnabled`); it travels as an
    // event like every other write, and the host persists it wherever its
    // settings live. Issue #435 — the capability modules (host-side code)
    // ride the same event path for the three feature settings the engine
    // consumes (`dmPolicy` live; `callQuality` + the capture pair through
    // their engine seams): one write shape, one apply path per host.
    if (Object.keys(partial).length === 1 && partial.globalDm !== undefined) {
      emitCoreEvent({ type: 'settings:global_dm', on: partial.globalDm })
      return
    }
    if (Object.keys(partial).length === 1 && partial.dmPolicy !== undefined) {
      emitCoreEvent({ type: 'settings:dm_policy', policy: partial.dmPolicy })
      return
    }
    if (Object.keys(partial).length === 1 && partial.callQuality !== undefined) {
      emitCoreEvent({ type: 'settings:call_quality', pref: partial.callQuality })
      return
    }
    if (
      Object.keys(partial).length === 2 &&
      partial.preferredCameraId !== undefined &&
      partial.preferredMicId !== undefined
    ) {
      emitCoreEvent({
        type: 'settings:preferred_devices',
        cameraId: partial.preferredCameraId,
        micId: partial.preferredMicId,
      })
      return
    }
    throw new Error(
      'settingsHost.setSettings supports only { globalDm }, { dmPolicy }, { callQuality } or { preferredCameraId, preferredMicId }',
    )
  },
  muteFingerprint(fingerprint: string, nickname: string): boolean {
    return coreState().muteFingerprint(fingerprint, nickname)
  },
  unmuteFingerprint(fingerprint: string): boolean {
    return coreState().unmuteFingerprint(fingerprint)
  },
  getMutedNickname(fingerprint: string): string | null {
    return coreState().getMutedNickname(fingerprint)
  },
} as const
