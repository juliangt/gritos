/**
 * Issue #431 — the THIN ADAPTER that binds the Gritos SPA to the decoupled
 * P2P core. The engine (`src/lib/p2p/*`) never imports the app's Zustand
 * singletons, the i18n runtime, React or any component module; it reads
 * host state through the `CoreStateAdapter` and writes it back as typed
 * `CoreEvent`s through the `CoreEventSink`. This module is the SPA side of
 * that contract:
 *
 * - The SINK forwards every structured event onto the global stores
 *   (`useAppStore` / `useSettingsStore`) — one event, one store action,
 *   synchronous, so engine-internal read-after-write sequences keep their
 *   exact semantics. Copy-bearing events (`system:line`,
 *   `localizedText`) resolve their code through the i18n runtime HERE —
 *   the localization the engine used to perform itself.
 * - The ADAPTER exposes the store snapshots the engine reads.
 * - The HOST SUBSCRIPTIONS re-home the settings reactions the engine used
 *   to wire onto the stores at module load (globalDm join/leave, call
 *   quality, preferred capture devices, iceServers reset, identity
 *   nickname re-announce): the host owns its stores, so it owns the
 *   subscriptions that observe them.
 * - The SEAM REGISTRATIONS wire the store's direct-mode toggle to the
 *   engine (breaking the store ↔ engine import cycle) and start the
 *   engine's net-watch lifecycle.
 * - The RUNTIME CONFIG injection (issue #432) reads the build environment
 *   for the Trystero appId and installs it via `configureGritosCore` — the
 *   ONLY build-environment read for engine configuration in the codebase;
 *   the engine consumes the registry (`src/lib/core/config`) instead.
 *
 * `bindGritosCore()` is idempotent and called once from `main.tsx` (and
 * once per test file through `tests/setupCore.ts`). Unbinding exists for
 * tests that exercise the raw unbound engine.
 */

import {
  DEFAULT_SETTINGS,
  getMutedNickname,
  useSettingsStore,
} from '../stores/useSettingsStore'
import { INITIAL_APP_STATE, useAppStore } from '../stores/useAppStore'
import {
  CoreError,
  resetCoreBindingsForTests,
  setCoreEventSink,
  setCoreStateAdapter,
  type CoreEvent,
  type CoreEventSink,
  type CoreLocalizedText,
  type CoreStateAdapter,
} from '../lib/core/contract'
import { configureGritosCore, resetGritosConfig } from '../lib/core/config'
import { setDirectModeTransportHandler } from '../lib/core/directMode'
import {
  destroy,
  noteIceServersChanged,
  resetManagerForTests,
  setDirectMode,
  setPreferredCaptureDevices,
  setQualityPref,
  startNetWatch,
} from '../lib/p2p/roomManager'
import {
  destroySignalChannel,
  initSignalChannelFromSettings,
  noteGlobalDmSettingChanged,
} from '../lib/p2p/signalChannel'
import { abortAllManualDms } from '../lib/p2p/manualDmManager'
import {
  joinSystemLine,
  leaveSystemLine,
  muteSystemLine,
  unmuteSystemLine,
} from '../lib/feed'
import { t } from '../i18n/index'

/** Issue #431 — engine code → the SPA's i18n key, with its params. */
function resolveLocalizedText(line: CoreLocalizedText): string {
  switch (line.code) {
    case 'join':
      return joinSystemLine(line.params?.nickname ?? '')
    case 'leave':
      return leaveSystemLine(line.params?.nickname ?? '')
    case 'mute':
      return muteSystemLine(line.params?.nickname ?? '')
    case 'unmute':
      return unmuteSystemLine(line.params?.nickname ?? '')
    case 'encrypted_placeholder':
      return t('feed.encryptedPlaceholder')
  }
}

/** Applies one `*message_appended`-shaped payload's localized text, if any. */
function localizeMessageText(
  message: { text: string },
  localizedText: CoreLocalizedText | undefined,
): void {
  if (localizedText !== undefined) message.text = resolveLocalizedText(localizedText)
}

/**
 * Issue #431 — formats an engine-thrown error for UI surfacing: structured
 * `CoreError`s resolve through their code onto the same `errors.*` i18n
 * templates the engine used to localize at throw time (the surfaced
 * strings are byte-identical); anything else keeps its own message (the
 * appId configuration error is developer-facing English by design).
 */
export function coreErrorMessage(error: unknown): string {
  if (error instanceof CoreError) {
    switch (error.code) {
      case 'room_limit_reached':
        return t('errors.roomLimitReached', { count: Number(error.params.count) })
      case 'direct_mode_join_blocked':
        return t('errors.directModeJoinBlocked')
      case 'room_name_invalid':
        return t('errors.roomNameInvalid', { name: String(error.params.name ?? '') })
      case 'invalid_nickname':
        return t('errors.invalidNickname', { nickname: String(error.params.nickname ?? '') })
      case 'missing_app_id':
      case 'relay_unreachable':
        return error.message
    }
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * The SPA's event sink: every structured engine event lands on the global
 * stores exactly where the engine's direct store writes used to land.
 * Synchronous by contract (see src/lib/core/contract).
 */
const spaEventSink: CoreEventSink = {
  emit(event: CoreEvent): void {
    const app = useAppStore.getState()
    const settings = useSettingsStore.getState()
    switch (event.type) {
      // -- identity & app shell
      case 'identity:set':
        app.setIdentity(event.identity)
        return
      case 'recent_rooms:set':
        app.setRecentRooms([...event.rooms])
        return
      case 'active_view:set':
        app.setActiveView(event.view)
        return
      // -- rooms
      case 'room:upserted':
        app.upsertRoom(event.room)
        return
      case 'room:removed':
        app.removeRoom(event.roomId)
        return
      case 'room:status':
        app.setRoomStatus(event.roomId, event.status)
        return
      case 'room:topic':
        app.setRoomTopic(event.roomId, event.topic)
        return
      case 'room:typing':
        app.setTyping(event.roomId, event.peerId, event.at)
        return
      case 'room:peer_added':
        app.addPeer(event.roomId, event.peer)
        return
      case 'room:peer_updated':
        app.updatePeer(event.roomId, event.peerId, event.patch)
        return
      case 'room:peer_removed':
        app.removePeer(event.roomId, event.peerId)
        return
      case 'room:peerless_hint':
        app.setRoomPeerlessHint(event.roomId, event.hint)
        return
      case 'room:direct_peer_lost':
        app.setRoomDirectPeerLost(event.roomId, event.lost)
        return
      case 'room:ice_blocked':
        app.setRoomIceBlocked(event.roomId, event.blocked, event.turnConfigured)
        return
      case 'room:net_recovering':
        app.setRoomNetRecovering(event.roomId, event.recovering)
        return
      case 'room:mode_mismatch':
        app.setRoomModeMismatch(event.roomId, event.mismatch)
        return
      case 'room:handshake_failure':
        app.bumpRoomHandshakeFailures(event.roomId)
        return
      case 'room:history_share_offer':
        app.offerHistoryShare(event.roomId, event.peerId, event.n)
        return
      case 'room:history_share_ask_clear':
        app.clearHistoryShareAsk(event.roomId)
        return
      // -- room messages & receipts
      case 'message:appended':
        localizeMessageText(event.message, event.localizedText)
        app.appendMessage(event.roomId, event.message)
        return
      case 'message:recovered_appended':
        localizeMessageText(event.message, event.localizedText)
        app.appendRecoveredMessage(event.roomId, event.message)
        return
      case 'message:delivered':
        app.markMessagesDelivered(event.roomId, [...event.ids])
        return
      case 'message:queued_sent':
        app.markQueuedSent(event.roomId, [...event.ids])
        return
      case 'message:reactions_applied':
        app.applyMessageReactions(
          event.roomId,
          [...event.ids],
          event.emoji,
          event.reactorId,
          event.on,
        )
        return
      // -- system lines (copy resolved here, in the SPA)
      case 'system:line':
        event.message.text = resolveLocalizedText(event.line)
        app.appendMessage(event.roomId, event.message)
        return
      // -- DM channels (room-backed + signal-swarm share the `dms` slice)
      case 'dm:channel_ensured':
        if (event.scope === 'global') {
          app.ensureGlobalDmChannel(event.channelKey, event.peerNick, event.peerFingerprint)
        } else {
          app.ensureDmChannel(event.channelKey, event.peerNick, event.peerFingerprint)
        }
        return
      case 'dm:message_appended':
        localizeMessageText(event.message, event.localizedText)
        app.appendDmMessage(event.channelKey, event.message)
        return
      case 'dm:messages_delivered':
        app.markDmMessagesDelivered(event.channelKey, [...event.ids])
        return
      case 'dm:queued_sent':
        app.markDmQueuedSent(event.channelKey, [...event.ids])
        return
      case 'dm:typing':
        app.setDmTyping(event.channelKey, event.at)
        return
      case 'dm:available':
        app.setDmAvailable(event.channelKey, event.available)
        return
      case 'dm:reactions_applied':
        app.applyDmMessageReactions(
          event.channelKey,
          [...event.ids],
          event.emoji,
          event.reactorId,
          event.on,
        )
        return
      case 'dm:compat':
        app.setDmCompat(event.channelKey, event.compat)
        return
      case 'dm:key_changed':
        app.setDmKeyChanged(event.channelKey, event.keyChanged)
        return
      case 'dm:verified':
        app.setDmVerified(event.channelKey, event.verified)
        return
      case 'dm:gate':
        app.setDmGate(event.channelKey, event.dmGate)
        return
      // -- trackerless manual channels
      case 'manual_dm:channel_ensured':
        app.ensureManualDmChannel(event.channelKey, event.peerNick, event.peerFingerprint)
        return
      case 'manual_dm:message_appended':
        localizeMessageText(event.message, event.localizedText)
        app.appendManualDmMessage(event.channelKey, event.message)
        return
      case 'manual_dm:messages_delivered':
        app.markManualDmMessagesDelivered(event.channelKey, [...event.ids])
        return
      case 'manual_dm:available':
        app.setManualDmAvailable(event.channelKey, event.available)
        return
      case 'manual_dm:typing':
        app.setManualDmTyping(event.channelKey, event.at)
        return
      case 'manual_dm:key_changed':
        app.setManualDmKeyChanged(event.channelKey, event.keyChanged)
        return
      case 'manual_dm:verified':
        app.setManualDmVerified(event.channelKey, event.verified)
        return
      // -- settings commands
      case 'settings:global_dm':
        settings.setSettings({ globalDm: event.on })
        return
      // Issue #435 — the SDK capability modules' feature-settings writes.
      // The SPA's own engine never emits these (the SPA writes its settings
      // store directly and drives the engine seams through the host
      // subscriptions above), so these cases are the consistency mirror:
      // if a capability ever runs against THIS binding, the decision lands
      // in the same store the settings UI owns.
      case 'settings:dm_policy':
        settings.setSettings({ dmPolicy: event.policy })
        return
      case 'settings:call_quality':
        settings.setSettings({ callQuality: event.pref })
        return
      case 'settings:preferred_devices':
        settings.setSettings({
          preferredCameraId: event.cameraId,
          preferredMicId: event.micId,
        })
        return
      // -- errors: diagnostic-only in the SPA (user-facing errors surface
      // through the engine's thrown CoreError classes, which the hooks
      // format via their codes); the sink acknowledgement is the no-op.
      case 'error':
        return
    }
  },
}

/** The SPA's state adapter: the engine's reads over the global stores. */
const spaStateAdapter: CoreStateAdapter = {
  getRooms: () => useAppStore.getState().rooms,
  getDms: () => useAppStore.getState().dms,
  getManualDms: () => useAppStore.getState().manualDms,
  getSettings: () => useSettingsStore.getState().settings,
  getActiveView: () => useAppStore.getState().activeView,
  getIdentity: () => useAppStore.getState().identity,
  getRecentRooms: () => useAppStore.getState().recentRooms,
  getMutedNickname: (fingerprint) => getMutedNickname(fingerprint),
  muteFingerprint: (fingerprint, nickname) =>
    useSettingsStore.getState().muteFingerprint(fingerprint, nickname),
  unmuteFingerprint: (fingerprint) => useSettingsStore.getState().unmuteFingerprint(fingerprint),
  sweepExpiredMessages: (now) => useAppStore.getState().sweepExpiredMessages(now),
  resetStoresForTests: () => {
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS } })
    useAppStore.setState({ ...INITIAL_APP_STATE })
  },
}

/**
 * The host subscriptions, in their dependency order. The unsubscribe
 * handles are kept so a RE-bind (HMR, a second setup call) never stacks
 * duplicate subscribers — the newest registration replaces the old one.
 */
let unsubscribeHostSubscriptions: (() => void) | null = null

function subscribeHostStores(): void {
  unsubscribeHostSubscriptions?.()
  const unsubs: (() => void)[] = []

  // settings.globalDm — join/leave the signal swarm (issue #105).
  unsubs.push(
    useSettingsStore.subscribe((state, prev) => {
      if (state.settings.globalDm !== prev.settings.globalDm) noteGlobalDmSettingChanged()
    }),
  )

  // settings.callQuality — the call engine re-applies its effective tier
  // (issue #320); the boot read runs right after this registration.
  unsubs.push(
    useSettingsStore.subscribe((state, prev) => {
      if (state.settings.callQuality !== prev.settings.callQuality) {
        setQualityPref(state.settings.callQuality)
      }
    }),
  )

  // settings.preferredCameraId / preferredMicId — the capture pair is read
  // together in ONE subscriber so it can never be half-updated (issue #400).
  unsubs.push(
    useSettingsStore.subscribe((state, prev) => {
      if (
        state.settings.preferredCameraId !== prev.settings.preferredCameraId ||
        state.settings.preferredMicId !== prev.settings.preferredMicId
      ) {
        setPreferredCaptureDevices(state.settings.preferredCameraId, state.settings.preferredMicId)
      }
    }),
  )

  // settings.iceServers — a change invalidates every iceBlocked verdict the
  // old servers produced (issue #295 R9); reference comparison keeps
  // unrelated settings writes from triggering it.
  unsubs.push(
    useSettingsStore.subscribe((state, prev) => {
      if (state.settings.iceServers !== prev.settings.iceServers) noteIceServersChanged()
    }),
  )

  // identity.nickname — the signal-swarm presence re-announce on nickname
  // change (spec §12.5) moved INTO the engine for issue #432: the room
  // manager's setNickname now fires the neutral
  // `announceIdentityNicknameChange` seam directly, so no host subscription
  // is needed here (and the announce stays single — an SDK host driving the
  // engine without this SPA gets the same re-announce).

  unsubscribeHostSubscriptions = () => {
    for (const unsub of unsubs) unsub()
  }
}

let bound = false

/**
 * Binds the SPA to the P2P core: installs the sink and the adapter over the
 * global stores, registers the direct-mode transport handler, starts the
 * net-watch lifecycle and replays the persisted settings into the engine
 * (call quality, capture devices) plus the signal-swarm boot read. Safe to
 * call repeatedly — every step is idempotent.
 *
 * Issue #432 — this is ALSO the layer that reads the build environment for
 * engine configuration: the Trystero appId is injected into the runtime
 * config registry here (`VITE_TRYSTERO_APP_ID`, see `.env.example`), and
 * ONLY here — the engine (`src/lib/core`, `src/lib/p2p`) consumes the
 * registry and never touches the build environment. Every other
 * `GritosConfig` field stays unset: relays, ICE servers and the room cap
 * keep flowing from the persisted settings store through the state
 * adapter, and the nickname from the session identity — the SPA's
 * settings-driven behavior is byte-identical.
 */
export function bindGritosCore(): void {
  // Issue #433 — the SPA pins ITS persistence mode explicitly: the engine's
  // default is now the zero-trace `'none'` (the SDK embed default), and the
  // installed app must keep its documented §8.2 `gritos:*` + IndexedDB
  // keyVault behavior byte-identical — hence `'localStorage'` here, the
  // only persistence change to the SPA's configuration statement.
  configureGritosCore({
    appId: import.meta.env.VITE_TRYSTERO_APP_ID,
    persistence: 'localStorage',
  })
  setCoreEventSink(spaEventSink)
  setCoreStateAdapter(spaStateAdapter)
  setDirectModeTransportHandler(setDirectMode)
  subscribeHostStores()
  // The engine's net-watch listeners: explicit lifecycle, started by the
  // host (issue #431), with `destroy`/`stopNetWatch` as the cleanup path.
  startNetWatch()
  // Boot reads: the persisted settings apply to the engine at bind time
  // (the module-load reads the engine used to perform itself).
  const settings = useSettingsStore.getState().settings
  setQualityPref(settings.callQuality)
  setPreferredCaptureDevices(settings.preferredCameraId, settings.preferredMicId)
  initSignalChannelFromSettings()
  bound = true
}

/** Whether `bindGritosCore` has run in this runtime (test/read helper). */
export function isGritosCoreBound(): boolean {
  return bound
}

/**
 * Test-support: restores the PRISTINE pre-bind state — host subscriptions
 * detached, direct-mode seam unregistered, net-watch listeners removed and
 * the engine reset (the test reset the 68 suites call, now host-owned).
 * Binding again afterwards is a full fresh bind.
 */
export function unbindGritosCoreForTests(): void {
  unsubscribeHostSubscriptions?.()
  unsubscribeHostSubscriptions = null
  setDirectModeTransportHandler(null)
  resetManagerForTests()
  resetGritosConfig()
  bound = false
}

/**
 * Issue #431 — the host-facing full shutdown: tears down every engine
 * (rooms, signal swarm, manual DMs) — every event listener, timer and
 * transport the core attached is removed with no leaks — then detaches the
 * host subscriptions, unregisters the direct-mode seam and unbinds the
 * sink/adapter. A `bindGritosCore()` afterwards is a fresh start.
 */
export function destroyGritosCore(): void {
  destroy()
  destroySignalChannel()
  abortAllManualDms()
  unsubscribeHostSubscriptions?.()
  unsubscribeHostSubscriptions = null
  setDirectModeTransportHandler(null)
  resetCoreBindingsForTests()
  resetGritosConfig()
  bound = false
}
