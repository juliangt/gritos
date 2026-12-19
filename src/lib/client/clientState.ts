/**
 * Issue #434 — the headless client's OWN host state: the container the
 * client's `CoreEventSink` writes into and its `CoreStateAdapter` reads
 * from. The engine is decoupled from its host (issue #431): it reads host
 * state through the adapter and writes typed `CoreEvent`s through a single
 * synchronous sink. The SPA binds its stores (`src/bootstrap`); the SDK
 * client binds THIS container — a plain, framework-free object implementing
 * the SAME guarded-write semantics the SPA's Zustand stores apply, because
 * the engine's read-after-write sequences depend on them (unknown-room
 * no-ops, idempotent latches, the §7.3 arrival-order append, the RF-03
 * 500-row FIFO cap, issue #96 expiry sweeps, issue #95 mute-list rules).
 *
 * The feed rules themselves are shared, not duplicated: they live in
 * `src/lib/core/feed` (the pure module the SPA store also consumes) — this
 * module contributes the guarded slice writes around them.
 *
 * System-line copy (`CoreLocalizedText` codes) resolves to the headless
 * English defaults below: the client is locale-free by contract, and these
 * strings exist only so message text is never left holding a bare code. A
 * consumer that wants its own copy re-renders from the structured fields
 * (`kind: 'system'`, `recovered`, counters) — the codes themselves are the
 * stable API.
 *
 * Purity discipline: no React, no Zustand, no i18n, no DOM, no engine
 * imports (the client wires engine ↔ state in `client.ts`).
 */

import {
  applyReactionsToMessages,
  appendMessageCapped,
  appendRecoveredCapped,
  partitionExpired,
  promoteUnconfirmedReceipts,
} from '../core/feed'
import type {
  CoreEvent,
  CoreLocalizedText,
  CoreStateAdapter,
} from '../core/contract'
import { canonicalFingerprint } from '../crypto/dm'
import { isValidFingerprint, MAX_MUTED_FINGERPRINTS } from '../validateSettings'
import type {
  ActiveView,
  DmChannel,
  Identity,
  Message,
  Room,
  Settings,
} from '../core/types'
import { DEFAULT_SETTINGS } from '../core/settingsDefaults'

// ---------------------------------------------------------------------------
// Headless system-line copy (locale-free defaults — see the module docblock)
// ---------------------------------------------------------------------------

/**
 * Resolves one system-line code into the headless English default text.
 * The strings mirror the SPA's `en` dictionary (`feed.*`) verbatim so a
 * client-driven feed reads like the app's; this is convenience copy, not an
 * i18n runtime.
 */
export function resolveHeadlessSystemLine(line: CoreLocalizedText): string {
  const nickname = line.params?.nickname ?? ''
  switch (line.code) {
    case 'join':
      return `— ${nickname} joined —`
    case 'leave':
      return `— ${nickname} left —`
    case 'mute':
      return `@${nickname} was muted`
    case 'unmute':
      return `@${nickname} is no longer muted`
    case 'encrypted_placeholder':
      return '🔒 encrypted message'
  }
}

/** Applies one copy-bearing payload's localized text, if any (clone, not mutate). */
function withResolvedText(message: Message, localizedText: CoreLocalizedText | undefined): Message {
  if (localizedText === undefined) return message
  return { ...message, text: resolveHeadlessSystemLine(localizedText) }
}

// ---------------------------------------------------------------------------
// The state container
// ---------------------------------------------------------------------------

/**
 * The client's host-state snapshot: the exact slices the engine's
 * `CoreStateAdapter` reads. Everything is memory-only (the client has no
 * persistence of its own — the ENGINE's records route through the
 * configured `persistence`, the client's settings/feeds never leave the
 * heap).
 */
export interface ClientHostState {
  identity: Identity | null
  rooms: Record<string, Room>
  dms: Record<string, DmChannel>
  manualDms: Record<string, DmChannel>
  settings: Settings
  activeView: ActiveView | null
  recentRooms: string[]
}

/** Issue #95 — fingerprint → last-seen nickname, memory only (the SPA's mold). */
export type MutedNicknames = Map<string, string>

/**
 * Creates the pristine state: identity unknown, no rooms/channels, the
 * documented default settings with the client's history-gossip consent
 * applied (the ONLY field the client layers on top of the engine
 * defaults; the default is silence).
 */
export function createClientHostState(shareHistory: boolean): ClientHostState {
  return {
    identity: null,
    rooms: {},
    dms: {},
    manualDms: {},
    settings: { ...DEFAULT_SETTINGS, shareHistory },
    activeView: null,
    recentRooms: [],
  }
}

/**
 * The guarded slice writes: applies one `CoreEvent` to the state with the
 * SPA store's exact semantics (the sink forwards one event, one guarded
 * write; unknown-room/channel no-ops; identical-value idempotence). This is
 * the client-side twin of `spaEventSink` in `src/bootstrap`.
 */
export function applyCoreEventToState(state: ClientHostState, event: CoreEvent): void {
  switch (event.type) {
    // -- identity & app shell ------------------------------------------------
    case 'identity:set':
      state.identity = event.identity
      return
    case 'recent_rooms:set':
      state.recentRooms = [...event.rooms]
      return
    case 'active_view:set':
      applyActiveView(state, event.view)
      return
    // -- rooms -----------------------------------------------------------------
    case 'room:upserted':
      state.rooms = { ...state.rooms, [event.room.id]: event.room }
      return
    case 'room:removed':
      if (!(event.roomId in state.rooms)) return
      {
        const rooms = { ...state.rooms }
        delete rooms[event.roomId]
        state.rooms = rooms
      }
      return
    case 'room:status':
      updateRoom(state, event.roomId, (room) => {
        if (room.status === event.status) return null
        return { status: event.status }
      })
      return
    case 'room:topic':
      updateRoom(state, event.roomId, (room) => {
        if ((room.topic ?? null) === event.topic) return null
        return { topic: event.topic }
      })
      return
    case 'room:typing':
      updateRoom(state, event.roomId, (room) => {
        if (event.at === null && !(event.peerId in room.typing)) return null
        const typing = { ...room.typing }
        if (event.at === null) delete typing[event.peerId]
        else typing[event.peerId] = event.at
        return { typing }
      })
      return
    case 'room:peer_added':
      updateRoom(state, event.roomId, (room) => ({
        peers: [...room.peers.filter((peer) => peer.id !== event.peer.id), event.peer],
      }))
      return
    case 'room:peer_updated':
      updateRoom(state, event.roomId, (room) => {
        let changed = false
        const peers = room.peers.map((peer) => {
          if (peer.id !== event.peerId) return peer
          changed = true
          return { ...peer, ...event.patch }
        })
        return changed ? { peers } : null
      })
      return
    case 'room:peer_removed':
      updateRoom(state, event.roomId, (room) => {
        const peers = room.peers.filter((peer) => peer.id !== event.peerId)
        // Issue #347 (task 2) — the asker leaving retires their pending ask.
        const askIsLeavers =
          room.historyShareAsk !== undefined && room.historyShareAsk.peerId === event.peerId
        if (peers.length === room.peers.length && !askIsLeavers) return null
        return { peers, ...(askIsLeavers ? { historyShareAsk: undefined } : {}) }
      })
      return
    case 'room:peerless_hint':
      updateRoom(state, event.roomId, (room) => {
        // Issue #295 (R3/R4) — mutual exclusion, hint direction.
        if (event.hint && room.iceBlocked === true) {
          return { peerlessHint: true, iceBlocked: false, iceTurnConfigured: false }
        }
        if (room.peerlessHint === event.hint) return null
        return { peerlessHint: event.hint }
      })
      return
    case 'room:direct_peer_lost':
      updateRoom(state, event.roomId, (room) => {
        if (room.directPeerLost === event.lost) return null
        return { directPeerLost: event.lost }
      })
      return
    case 'room:ice_blocked':
      updateRoom(state, event.roomId, (room) => {
        // Issue #295 (R3/R4) + #301 — the latch clears the mutually
        // exclusive peerless hint and recovering latch; the clear direction
        // is guarded against the already-cleared state (undefined counts as
        // cleared, exactly like the store).
        if (event.blocked) {
          if (
            room.iceBlocked === true &&
            room.iceTurnConfigured === (event.turnConfigured ?? false) &&
            room.peerlessHint !== true &&
            room.netRecovering !== true
          ) {
            return null
          }
          return {
            iceBlocked: true,
            iceTurnConfigured: event.turnConfigured ?? false,
            peerlessHint: false,
            netRecovering: false,
          }
        }
        if (room.iceBlocked === false && room.iceTurnConfigured === false) return null
        return { iceBlocked: false, iceTurnConfigured: false }
      })
      return
    case 'room:net_recovering':
      updateRoom(state, event.roomId, (room) => {
        // Issue #301 — latching clears the mutually exclusive peerless hint.
        if (event.recovering) {
          if (room.netRecovering === true && room.peerlessHint !== true) return null
          return { netRecovering: true, peerlessHint: false }
        }
        if (room.netRecovering === false) return null
        return { netRecovering: false }
      })
      return
    case 'room:mode_mismatch':
      updateRoom(state, event.roomId, (room) => {
        if (room.modeMismatch === event.mismatch) return null
        return { modeMismatch: event.mismatch }
      })
      return
    case 'room:handshake_failure':
      updateRoom(state, event.roomId, (room) => ({
        handshakeFailures: (room.handshakeFailures ?? 0) + 1,
      }))
      return
    case 'room:history_share_offer':
      updateRoom(state, event.roomId, (room) => {
        const pending = room.historyShareAsk
        if (pending !== undefined && pending.peerId === event.peerId && pending.n === event.n) {
          return null
        }
        return { historyShareAsk: { peerId: event.peerId, n: event.n } }
      })
      return
    case 'room:history_share_ask_clear':
      updateRoom(state, event.roomId, (room) => {
        if (room.historyShareAsk === undefined) return null
        return { historyShareAsk: undefined }
      })
      return
    // -- room messages & receipts ------------------------------------------------
    case 'message:appended':
      updateRoom(state, event.roomId, (room) =>
        appendRoomMessage(state, room, withResolvedText(event.message, event.localizedText)),
      )
      return
    case 'message:recovered_appended':
      updateRoom(state, event.roomId, (room) => {
        const messages = appendRecoveredCapped(
          room.messages,
          withResolvedText(event.message, event.localizedText),
        )
        return {
          messages,
          fifoTrimmed: room.fifoTrimmed || messages.length < room.messages.length + 1,
          recoveredCount: room.recoveredCount + 1,
          // Issue #347 (task 3) — the recovered delivery resolves the asker's
          // feedback record in the same write.
          historyAskFeedback: undefined,
        }
      })
      return
    case 'message:delivered':
      updateRoom(state, event.roomId, (room) => markSelfMessages(room.messages, event.ids))
      return
    case 'message:queued_sent':
      updateRoom(state, event.roomId, (room) => markQueuedSent(room.messages, event.ids))
      return
    case 'message:reactions_applied':
      updateRoom(state, event.roomId, (room) => {
        const messages = applyReactionsToMessages(
          room.messages,
          event.ids,
          event.emoji,
          event.reactorId,
          event.on,
        )
        return messages === null ? null : { messages }
      })
      return
    // -- system lines ------------------------------------------------------------
    case 'system:line':
      updateRoom(state, event.roomId, (room) =>
        appendRoomMessage(state, room, {
          ...event.message,
          text: resolveHeadlessSystemLine(event.line),
        }),
      )
      return
    // -- DM channels (room-backed + signal-swarm share the `dms` slice) -----------
    case 'dm:channel_ensured':
      if (event.scope === 'global') {
        state.dms = {
          ...state.dms,
          [event.channelKey]: ensureChannel(
            state.dms[event.channelKey],
            event.channelKey,
            event.peerNick,
            event.peerFingerprint,
            { global: true },
          ),
        }
      } else {
        state.dms = {
          ...state.dms,
          [event.channelKey]: ensureChannel(
            state.dms[event.channelKey],
            event.channelKey,
            event.peerNick,
            event.peerFingerprint,
          ),
        }
      }
      return
    case 'dm:message_appended':
      updateDm(state, event.channelKey, (channel) =>
        appendChannelMessage(state, channel, event.channelKey, withResolvedText(
          event.message,
          event.localizedText,
        )),
      )
      return
    case 'dm:messages_delivered':
      updateDm(state, event.channelKey, (channel) =>
        markSelfMessages(channel.messages, event.ids),
      )
      return
    case 'dm:queued_sent':
      updateDm(state, event.channelKey, (channel) => markQueuedSent(channel.messages, event.ids))
      return
    case 'dm:reactions_applied':
      updateDm(state, event.channelKey, (channel) => {
        const messages = applyReactionsToMessages(
          channel.messages,
          event.ids,
          event.emoji,
          event.reactorId,
          event.on,
        )
        return messages === null ? null : { messages }
      })
      return
    case 'dm:typing':
      updateDm(state, event.channelKey, (channel) => {
        if (event.at === null && !(event.channelKey in channel.typing)) return null
        const typing = { ...channel.typing }
        if (event.at === null) delete typing[event.channelKey]
        else typing[event.channelKey] = event.at
        return { typing }
      })
      return
    case 'dm:available':
      updateDm(state, event.channelKey, (channel) => {
        if (channel.available === event.available) return null
        return { available: event.available }
      })
      return
    case 'dm:compat':
      updateDm(state, event.channelKey, (channel) => {
        if (channel.compat === event.compat) return null
        return { compat: event.compat }
      })
      return
    case 'dm:key_changed':
      updateDm(state, event.channelKey, (channel) => {
        if (channel.keyChanged === event.keyChanged) return null
        return { keyChanged: event.keyChanged }
      })
      return
    case 'dm:verified':
      updateDm(state, event.channelKey, (channel) => {
        if (channel.verified === event.verified) return null
        return { verified: event.verified }
      })
      return
    case 'dm:gate':
      updateDm(state, event.channelKey, (channel) => {
        if ((channel.dmGate ?? false) === event.dmGate) return null
        return { dmGate: event.dmGate }
      })
      return
    // -- trackerless manual channels -----------------------------------------------
    case 'manual_dm:channel_ensured':
      state.manualDms = {
        ...state.manualDms,
        [event.channelKey]: ensureChannel(
          state.manualDms[event.channelKey],
          event.channelKey,
          event.peerNick,
          event.peerFingerprint,
          { manual: true },
        ),
      }
      return
    case 'manual_dm:message_appended':
      updateManualDm(state, event.channelKey, (channel) =>
        appendChannelMessage(state, channel, event.channelKey, withResolvedText(
          event.message,
          event.localizedText,
        )),
      )
      return
    case 'manual_dm:messages_delivered':
      updateManualDm(state, event.channelKey, (channel) =>
        markSelfMessages(channel.messages, event.ids),
      )
      return
    case 'manual_dm:available':
      updateManualDm(state, event.channelKey, (channel) => {
        if (channel.available === event.available) return null
        return { available: event.available }
      })
      return
    case 'manual_dm:typing':
      updateManualDm(state, event.channelKey, (channel) => {
        if (event.at === null && !(event.channelKey in channel.typing)) return null
        const typing = { ...channel.typing }
        if (event.at === null) delete typing[event.channelKey]
        else typing[event.channelKey] = event.at
        return { typing }
      })
      return
    case 'manual_dm:key_changed':
      updateManualDm(state, event.channelKey, (channel) => {
        if (channel.keyChanged === event.keyChanged) return null
        return { keyChanged: event.keyChanged }
      })
      return
    case 'manual_dm:verified':
      updateManualDm(state, event.channelKey, (channel) => {
        if (channel.verified === event.verified) return null
        return { verified: event.verified }
      })
      return
    // -- settings commands -----------------------------------------------------------
    case 'settings:global_dm':
      state.settings = { ...state.settings, globalDm: event.on }
      return
    // Issue #435 — the capability modules' feature-settings writes (the
    // engine's own `settings:global_dm` mold): the client's memory-only
    // record stays the one source of truth the engine reads live.
    case 'settings:dm_policy':
      state.settings = { ...state.settings, dmPolicy: event.policy }
      return
    case 'settings:call_quality':
      state.settings = { ...state.settings, callQuality: event.pref }
      return
    case 'settings:preferred_devices':
      state.settings = {
        ...state.settings,
        preferredCameraId: event.cameraId,
        preferredMicId: event.micId,
      }
      return
    // -- errors: state-free diagnostics ------------------------------------------------
    case 'error':
      return
  }
}

// ---------------------------------------------------------------------------
// Guarded slice helpers (the store's action bodies, in plain-object form)
// ---------------------------------------------------------------------------

/** Runs one guarded room patch: an unknown room or a `null` patch is a no-op. */
function updateRoom(
  state: ClientHostState,
  roomId: string,
  patcher: (room: Room) => Partial<Room> | null,
): void {
  const room = state.rooms[roomId]
  if (room === undefined) return
  const patch = patcher(room)
  if (patch === null) return
  state.rooms = { ...state.rooms, [roomId]: { ...room, ...patch } }
}

/** Runs one guarded DM patch over the `dms` slice. */
function updateDm(
  state: ClientHostState,
  channelKey: string,
  patcher: (channel: DmChannel) => Partial<DmChannel> | null,
): void {
  const channel = state.dms[channelKey]
  if (channel === undefined) return
  const patch = patcher(channel)
  if (patch === null) return
  state.dms = { ...state.dms, [channelKey]: { ...channel, ...patch } }
}

/** Runs one guarded manual-channel patch over the `manualDms` slice. */
function updateManualDm(
  state: ClientHostState,
  channelKey: string,
  patcher: (channel: DmChannel) => Partial<DmChannel> | null,
): void {
  const channel = state.manualDms[channelKey]
  if (channel === undefined) return
  const patch = patcher(channel)
  if (patch === null) return
  state.manualDms = { ...state.manualDms, [channelKey]: { ...channel, ...patch } }
}

/** The store's `setActiveView` semantics: opening a view clears its unread. */
function applyActiveView(state: ClientHostState, view: ActiveView | null): void {
  if (view === null) {
    state.activeView = null
    return
  }
  if (view.kind === 'room') {
    const room = state.rooms[view.id]
    if (room !== undefined && (room.unread > 0 || (room.lastReadCount ?? 0) !== 0)) {
      state.rooms = {
        ...state.rooms,
        [view.id]: { ...room, unread: 0, lastReadCount: room.unread },
      }
    }
  }
  if (view.kind === 'dm') {
    const channel = state.dms[view.peerId]
    if (channel !== undefined && (channel.unread > 0 || (channel.lastReadCount ?? 0) !== 0)) {
      state.dms = {
        ...state.dms,
        [view.peerId]: { ...channel, unread: 0, lastReadCount: channel.unread },
      }
      state.activeView = view
      return
    }
    // Issue #97 — a manual channel clears its badge the same way.
    const manual = state.manualDms[view.peerId]
    if (manual !== undefined && (manual.unread > 0 || (manual.lastReadCount ?? 0) !== 0)) {
      state.manualDms = {
        ...state.manualDms,
        [view.peerId]: { ...manual, unread: 0, lastReadCount: manual.unread },
      }
    }
  }
  state.activeView = view
}

/**
 * The store's `appendMessage` semantics: the §7.3 capped append, the FIFO
 * trim latch and the unread rule (own echoes and system lines never count;
 * the focused room never counts).
 */
function appendRoomMessage(
  state: ClientHostState,
  room: Room,
  message: Message,
): Partial<Room> | null {
  const messages = appendMessageCapped(room.messages, message)
  return {
    messages,
    fifoTrimmed: room.fifoTrimmed || messages.length < room.messages.length + 1,
    unread:
      message.authorId !== 'self' && message.kind !== 'system' && !isFocusedRoom(state, room.id)
        ? room.unread + 1
        : room.unread,
  }
}

/** Whether `roomId` is the currently focused room view (the unread gate). */
function isFocusedRoom(state: ClientHostState, roomId: string): boolean {
  return state.activeView?.kind === 'room' && state.activeView.id === roomId
}

/** Whether `channelKey` is the currently focused DM view (the unread gate). */
function isFocusedDm(state: ClientHostState, channelKey: string): boolean {
  return state.activeView?.kind === 'dm' && state.activeView.peerId === channelKey
}

/** The store's `appendDmMessage` semantics, shared by both channel slices. */
function appendChannelMessage(
  state: ClientHostState,
  channel: DmChannel,
  channelKey: string,
  message: Message,
): Partial<DmChannel> | null {
  const messages = appendMessageCapped(channel.messages, message)
  return {
    messages,
    unread:
      message.authorId !== 'self' && message.kind !== 'system' && !isFocusedDm(state, channelKey)
        ? channel.unread + 1
        : channel.unread,
  }
}

/** The store's `markMessagesDelivered`/`markDmMessagesDelivered` body. */
function markSelfMessages(
  messages: Message[],
  ids: readonly string[],
): { messages: Message[] } | null {
  const idSet = new Set(ids)
  let changed = false
  const next = messages.map((message) => {
    if (message.authorId !== 'self' || !idSet.has(message.id)) return message
    if (message.status === 'delivered') return message
    changed = true
    return { ...message, status: 'delivered' as const }
  })
  return changed ? { messages: next } : null
}

/** The store's `markQueuedSent`/`markDmQueuedSent` body (Audit D9). */
function markQueuedSent(messages: Message[], ids: readonly string[]): { messages: Message[] } | null {
  const idSet = new Set(ids)
  let changed = false
  const next = messages.map((message) => {
    if (message.authorId !== 'self' || !idSet.has(message.id)) return message
    if (message.queued !== true) return message
    changed = true
    return { ...message, queued: false }
  })
  return changed ? { messages: next } : null
}

/**
 * The store's `ensureDmChannel`/`ensureGlobalDmChannel`/`ensureManualDmChannel`
 * body: create-or-guarded-refresh, the TOFU discipline (a flagged channel
 * keeps its pinned fingerprint), the combined nickname/fingerprint refresh.
 */
function ensureChannel(
  existing: DmChannel | undefined,
  key: string,
  peerNick: string,
  peerFingerprint: string | null,
  marker?: { manual?: true; global?: true },
): DmChannel {
  if (existing === undefined) {
    return {
      peerId: key,
      peerNick,
      peerFingerprint,
      messages: [],
      unread: 0,
      expiredCount: 0,
      available: false,
      typing: {},
      keyChanged: false,
      verified: false,
      compat: 'compatible',
      ...(marker?.manual === true ? { manual: true as const } : {}),
      ...(marker?.global === true ? { global: true as const } : {}),
    }
  }
  if (existing.keyChanged) return existing
  const nickChanged = peerNick !== '' && existing.peerNick !== peerNick
  const fingerprintChanged = peerFingerprint !== null && existing.peerFingerprint !== peerFingerprint
  if (!nickChanged && !fingerprintChanged) return existing
  return {
    ...existing,
    ...(nickChanged ? { peerNick } : {}),
    ...(fingerprintChanged ? { peerFingerprint } : {}),
  }
}

// ---------------------------------------------------------------------------
// The adapter commands (with results)
// ---------------------------------------------------------------------------

/**
 * Issue #96 — the expiry sweep over every room and DM feed (the adapter
 * command the engine's `pruneExpiredMessages` calls through the contract).
 * Returns the removed ids; receipts are deliberately untouched.
 */
export function sweepExpiredMessagesInState(state: ClientHostState, now: number): string[] {
  const removed: string[] = []
  let rooms: Record<string, Room> | null = null
  for (const [roomId, room] of Object.entries(state.rooms)) {
    const { kept, expired } = partitionExpired(room.messages, now)
    if (expired.length === 0) continue
    for (const message of expired) removed.push(message.id)
    rooms = {
      ...(rooms ?? state.rooms),
      [roomId]: { ...room, messages: kept, expiredCount: room.expiredCount + expired.length },
    }
  }
  let dms: Record<string, DmChannel> | null = null
  for (const [key, channel] of Object.entries(state.dms)) {
    const { kept, expired } = partitionExpired(channel.messages, now)
    if (expired.length === 0) continue
    for (const message of expired) removed.push(message.id)
    dms = {
      ...(dms ?? state.dms),
      [key]: { ...channel, messages: kept, expiredCount: channel.expiredCount + expired.length },
    }
  }
  let manualDms: Record<string, DmChannel> | null = null
  for (const [key, channel] of Object.entries(state.manualDms)) {
    const { kept, expired } = partitionExpired(channel.messages, now)
    if (expired.length === 0) continue
    for (const message of expired) removed.push(message.id)
    manualDms = {
      ...(manualDms ?? state.manualDms),
      [key]: { ...channel, messages: kept, expiredCount: channel.expiredCount + expired.length },
    }
  }
  if (rooms !== null) state.rooms = rooms
  if (dms !== null) state.dms = dms
  if (manualDms !== null) state.manualDms = manualDms
  return removed
}

/**
 * Issue #298 — the DM receipt-window pass (the client tick's second half in
 * the SPA; a client-state method because it is a host pass, not an engine
 * command). Additive-only: nothing is ever cleared here.
 */
export function sweepUnconfirmedDmReceiptsInState(state: ClientHostState, now: number): void {
  let dms: Record<string, DmChannel> | null = null
  for (const [key, channel] of Object.entries(state.dms)) {
    const messages = promoteUnconfirmedReceipts(channel.messages, now)
    if (messages === channel.messages) continue
    dms = { ...(dms ?? state.dms), [key]: { ...channel, messages } }
  }
  let manualDms: Record<string, DmChannel> | null = null
  for (const [key, channel] of Object.entries(state.manualDms)) {
    const messages = promoteUnconfirmedReceipts(channel.messages, now)
    if (messages === channel.messages) continue
    manualDms = { ...(manualDms ?? state.manualDms), [key]: { ...channel, messages } }
  }
  if (dms !== null) state.dms = dms
  if (manualDms !== null) state.manualDms = manualDms
}

/**
 * Issue #95 — the mute command (the store's semantics verbatim): refuses a
 * malformed fingerprint or a full list (the cap refuses, never evicts);
 * idempotent re-mutes refresh the last-seen nickname.
 */
export function muteFingerprintInState(
  state: ClientHostState,
  mutedNicknames: MutedNicknames,
  fingerprint: string,
  nickname: string,
): boolean {
  if (!isValidFingerprint(fingerprint)) return false
  const canonical = canonicalFingerprint(fingerprint)
  const muted = state.settings.mutedFingerprints
  if (!muted.includes(canonical)) {
    if (muted.length >= MAX_MUTED_FINGERPRINTS) return false
    state.settings = {
      ...state.settings,
      mutedFingerprints: [...state.settings.mutedFingerprints, canonical],
    }
  }
  if (nickname !== '') mutedNicknames.set(canonical, nickname)
  return true
}

/** Issue #95 — the unmute command: true only when something was removed. */
export function unmuteFingerprintInState(
  state: ClientHostState,
  mutedNicknames: MutedNicknames,
  fingerprint: string,
): boolean {
  if (!isValidFingerprint(fingerprint)) return false
  const canonical = canonicalFingerprint(fingerprint)
  if (!state.settings.mutedFingerprints.includes(canonical)) return false
  state.settings = {
    ...state.settings,
    mutedFingerprints: state.settings.mutedFingerprints.filter((fp) => fp !== canonical),
  }
  mutedNicknames.delete(canonical)
  return true
}

// ---------------------------------------------------------------------------
// The CoreStateAdapter
// ---------------------------------------------------------------------------

/**
 * Builds the client's `CoreStateAdapter` over one state container: the read
 * side the engine consumes (live reads, no caching — every access asks the
 * container), the commands with a result, and the test-support reset. The
 * adapter holds NO logic of its own beyond the slice helpers above.
 */
export function createClientStateAdapter(
  state: ClientHostState,
  mutedNicknames: MutedNicknames,
): CoreStateAdapter {
  return {
    getRooms: () => state.rooms,
    getDms: () => state.dms,
    getManualDms: () => state.manualDms,
    getSettings: () => state.settings,
    getActiveView: () => state.activeView,
    getIdentity: () => state.identity,
    getRecentRooms: () => state.recentRooms,
    getMutedNickname: (fingerprint) =>
      mutedNicknames.get(canonicalFingerprint(fingerprint)) ?? null,
    muteFingerprint: (fingerprint, nickname) =>
      muteFingerprintInState(state, mutedNicknames, fingerprint, nickname),
    unmuteFingerprint: (fingerprint) =>
      unmuteFingerprintInState(state, mutedNicknames, fingerprint),
    sweepExpiredMessages: (now) => sweepExpiredMessagesInState(state, now),
    resetStoresForTests: () => {
      const shareHistory = state.settings.shareHistory
      Object.assign(state, createClientHostState(shareHistory))
      mutedNicknames.clear()
    },
  }
}
