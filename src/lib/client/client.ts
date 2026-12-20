/**
 * Issue #434 — `createGritosClient(config)`: the headless core client API,
 * the primary public entry point of the Gritos SDK. This is the SDK's
 * BUILT-IN HOST for the decoupled P2P engine (the same role
 * `src/bootstrap/bindGritosCore` plays for the SPA, minus every
 * app-specific concern): it installs the client's own `CoreEventSink` (the
 * engine's single synchronous write channel — the client OWNS it while
 * alive) and its own `CoreStateAdapter` (the client's plain state
 * container, `clientState.ts`), configures the engine runtime, starts the
 * engine's lifecycle seams (net watcher, signal channel per settings, the
 * TTL expiry tick, the RF-06 latency loops) and re-emits the engine's
 * domain events onto the typed consumer stream (`client.on`).
 *
 * MULTI-INSTANCE DECISION — one live client per page, by guardrail. The
 * engine beneath this facade is module-state-based: the Trystero swarm
 * singletons, the joinRoom factory seam, the net watcher, the signal
 * channel and the binding registry (`setCoreEventSink` /
 * `setCoreStateAdapter`, the #431 contract is one sink per runtime) are
 * process-wide. True multi-instance would be a deep engine rewrite
 * (parameterizing every module singleton) with real protocol implications,
 * and faking it would be dishonest — two "instances" would silently share
 * one swarm namespace and fight over one sink. So `createGritosClient`
 * THROWS the structured `CoreError` `already_initialized` while another
 * client is alive; `destroy()`/`panic()` free the slot immediately. The
 * ownership switch is explicit and reversible: the client captures whatever
 * sink/adapter/configuration stood before it (the SPA's binding, another
 * host's, or nothing) and restores all three verbatim on teardown, so
 * client-driven and SPA-driven lifecycles never fight over the engine.
 *
 * All protocol safety invariants (envelope size caps, clock-skew gates,
 * `BoundedSeenIds` dedup, rate caps, nickname sanitization) live in the
 * engine/protocol layer and are enforced unchanged — this facade adds none
 * and weakens none.
 *
 * Imports: engine modules and pure core modules only — never the SPA's
 * stores, bootstrap, i18n or components.
 */

import { CoreError } from '../core/contract'
import {
  getCoreEventSink,
  getCoreStateAdapter,
  setCoreEventSink,
  setCoreStateAdapter,
  type CoreEvent,
  type CoreEventSink,
} from '../core/contract'
import {
  configureGritosCore,
  restoreGritosConfig,
  runtimeGritosConfig,
  type ResolvedGritosConfig,
} from '../core/config'
import {
  createClientHostState,
  createClientStateAdapter,
  applyCoreEventToState,
  sweepUnconfirmedDmReceiptsInState,
  type ClientHostState,
  type MutedNicknames,
} from './clientState'
import { canonicalFingerprint } from '../crypto/dm'
import {
  MAX_HISTORY_REQUEST,
  MAX_MESSAGE_TTL_S,
  MIN_MESSAGE_TTL_S,
} from '../p2p/protocol'
import {
  answerHistoryRequest as engineAnswerHistoryRequest,
  destroy as engineDestroy,
  installEngineInboundWiring,
  muteFromUi,
  pruneExpiredMessages as enginePruneExpiredMessages,
  regenerateSessionIdentity,
  requestHistory as engineRequestHistory,
  sendChat,
  sendPing,
  sendRoomTopic,
  sendTyping as engineSendTyping,
  setNickname as engineSetNickname,
  startNetWatch as engineStartNetWatch,
  joinRoom as engineJoinRoom,
  leaveRoom as engineLeaveRoom,
  onPong,
  toggleReaction as engineToggleReaction,
  unmuteFromUi,
  type SealedJoinOptions,
} from '../p2p/roomManager'
import { destroySignalChannel, initSignalChannelFromSettings } from '../p2p/signalChannel'
// Issue #437 — the manual-DM engine is lazy (it loads with the signal swarm),
// so its abort hook is called BY NAME through the registry (no static pull).
import { runEngineAbort } from '../p2p/engineAbort'
import { panicGritosCore } from '../p2p/panicCore'
import { appHost } from '../core/host'
import {
  createLatencyEngine,
  PING_INTERVAL_MS,
  type LatencyEngine,
} from '../p2p/latency'
import type {
  ClientConfig,
  ClientEventMap,
  ClientEventName,
  ClientRoomMode,
  GritosClient,
  JoinRoomOptions,
  ShareHistoryConsent,
} from './types'
import type { Room } from '../core/types'

/** The TTL expiry cadence (the SPA's `useExpirySweep` value, 1 s). */
const EXPIRY_SWEEP_INTERVAL_MS = 1_000

// ---------------------------------------------------------------------------
// The typed event emitter
// ---------------------------------------------------------------------------

/** One dispatchable emission: a typed event name with its typed payload. */
type ClientEmission = {
  [K in ClientEventName]: readonly [name: K, payload: ClientEventMap[K]]
}[ClientEventName]

/**
 * Maps one engine `CoreEvent` onto its zero-or-more consumer events (the
 * issue's event names, verbatim). Events with no consumer-facing meaning
 * in this surface (SPA view state, recents, the queued-sent markers) map
 * to nothing. Issue #435 — the DM-slice events map onto the `dm:*`
 * consumer vocabulary (see `ClientEventMap`); this mapping is pure and
 * imports nothing from the capability modules, which stay attach-on-demand
 * (`src/lib/client/modules/*` — never pulled by the base client).
 */
function clientEventsFrom(event: CoreEvent): ClientEmission[] {
  switch (event.type) {
    case 'room:upserted':
      // A NEW room record — the engine only upserts on a fresh join
      // (idempotent re-joins of a live connection emit nothing).
      return [[
        'room:joined',
        { roomId: event.room.id, name: event.room.name, mode: roomModeOf(event.room) },
      ]]
    case 'room:removed':
      return [['room:left', { roomId: event.roomId }]]
    case 'room:status':
      return [['room:status', { roomId: event.roomId, status: event.status }]]
    case 'room:topic':
      return [['topic', { roomId: event.roomId, topic: event.topic }]]
    case 'room:typing':
      return [['typing', { roomId: event.roomId, peerId: event.peerId, at: event.at }]]
    case 'room:peer_added':
      return [['peer:joined', { roomId: event.roomId, peer: event.peer }]]
    case 'room:peer_updated': {
      const emissions: ClientEmission[] = [
        ['peer:updated', { roomId: event.roomId, peerId: event.peerId, patch: event.patch }],
      ]
      if (event.patch.latencyMs !== undefined || event.patch.degraded !== undefined) {
        emissions.push([
          'peer:latency',
          {
            roomId: event.roomId,
            peerId: event.peerId,
            latencyMs: event.patch.latencyMs ?? null,
            degraded: event.patch.degraded ?? false,
          },
        ])
      }
      return emissions
    }
    case 'room:peer_removed':
      return [['peer:left', { roomId: event.roomId, peerId: event.peerId }]]
    case 'room:net_recovering':
      return [['network:state', { roomId: event.roomId, state: event.recovering ? 'recovering' : 'ok' }]]
    case 'room:ice_blocked':
      return [
        ['network:state', { roomId: event.roomId, state: event.blocked ? 'ice_blocked' : 'ok' }],
      ]
    case 'room:direct_peer_lost':
      return [['network:state', { roomId: event.roomId, state: event.lost ? 'peer_lost' : 'ok' }]]
    case 'room:history_share_offer':
      return [['history:request', { roomId: event.roomId, peerId: event.peerId, n: event.n }]]
    case 'message:appended':
      // Own echoes and system lines live in the state only — `message:received`
      // is the PEER-message event (the receipt of the consumer's own messages
      // is `message:receipt`, RF-03).
      if (event.message.authorId === 'self' || event.message.kind === 'system') return []
      return [['message:received', { roomId: event.roomId, message: event.message }]]
    case 'message:recovered_appended':
      return [['history:recovered', { roomId: event.roomId, message: event.message }]]
    case 'message:delivered':
      return [['message:receipt', { roomId: event.roomId, ids: event.ids }]]
    case 'message:reactions_applied':
      return [
        [
          'message:reaction',
          {
            roomId: event.roomId,
            ids: event.ids,
            emoji: event.emoji,
            reactorId: event.reactorId,
            on: event.on,
          },
        ],
      ]
    case 'error':
      return [['error', { code: event.code, roomId: event.roomId, params: event.params }]]
    // -- DM slice (issue #435): the mapping #434 deferred to this issue —
    // see `ClientEventMap`'s `dm:*` docblock for the vocabulary decision.
    case 'dm:channel_ensured':
      return [['dm:channel', { channelKey: event.channelKey, scope: event.scope }]]
    case 'dm:message_appended':
      // Own echoes and system lines live in the state only — `dm:message`
      // is the PEER-message event (the same rule as `message:received`).
      if (event.message.authorId === 'self' || event.message.kind === 'system') return []
      return [['dm:message', { channelKey: event.channelKey, message: event.message }]]
    case 'dm:messages_delivered':
      return [['dm:receipt', { channelKey: event.channelKey, ids: event.ids }]]
    case 'dm:typing':
      return [['dm:typing', { channelKey: event.channelKey, at: event.at }]]
    case 'dm:available':
      return [['dm:availability', { channelKey: event.channelKey, available: event.available }]]
    case 'dm:compat':
      return [['dm:compat', { channelKey: event.channelKey, compat: event.compat }]]
    case 'dm:key_changed':
      return [['dm:key_changed', { channelKey: event.channelKey, keyChanged: event.keyChanged }]]
    case 'dm:verified':
      return [['dm:verified', { channelKey: event.channelKey, verified: event.verified }]]
    case 'dm:gate':
      return [['dm:gate', { channelKey: event.channelKey, dmGate: event.dmGate }]]
    case 'dm:reactions_applied':
      return [
        [
          'dm:reaction',
          {
            channelKey: event.channelKey,
            ids: event.ids,
            emoji: event.emoji,
            reactorId: event.reactorId,
            on: event.on,
          },
        ],
      ]
    default:
      return []
  }
}

/** The room mode of a live room record (the join-mode markers on `Room`). */
function roomModeOf(room: Room): ClientRoomMode {
  if (room.sealed === true) return 'sealed'
  if (room.hasPassword) return 'private'
  return 'public'
}

// ---------------------------------------------------------------------------
// The factory
// ---------------------------------------------------------------------------

/** The one live client, or null (the guardrail's module state). */
let liveClient: GritosClient | null = null

/** Test-support: forgets the guard without a teardown (the raw-engine suites). */
export function resetClientGuardForTests(): void {
  liveClient = null
}

/**
 * Creates the headless Gritos client (see the module docblock for the
 * architecture and `GritosClient` for the full API contract). Validates and
 * installs the configuration FIRST (a bad config throws the structured
 * `CoreError` and binds nothing), then takes ownership of the engine's
 * binding contract until `destroy()`/`panic()`.
 *
 * Throws `CoreError('already_initialized')` while another client is alive —
 * call `destroy()` on it first (one live client per page; see the module
 * docblock for why this is a guardrail and not a limitation we faked).
 */
export function createGritosClient(config: ClientConfig = {}): GritosClient {
  if (liveClient !== null) {
    throw new CoreError('already_initialized')
  }

  // Capture what stood before us (another host's binding or nothing) — the
  // teardown hands all three back verbatim.
  const previousSink = getCoreEventSink()
  const previousAdapter = getCoreStateAdapter()
  const previousConfig: ResolvedGritosConfig = runtimeGritosConfig()

  // Validate + install the runtime configuration. Throws the structured
  // code for the FIRST invalid field and installs nothing in that case.
  configureGritosCore(config)

  // The history-gossip consent: the boolean form rides the client's
  // memory-only settings (the engine's consent layer reads it live); the
  // callback form keeps the standing consent OFF and decides per request.
  const consent: ShareHistoryConsent = config.shareHistory ?? false
  const shareHistoryFlag = typeof consent === 'function' ? false : consent

  const state: ClientHostState = createClientHostState(shareHistoryFlag)
  const mutedNicknames: MutedNicknames = new Map()
  const adapter = createClientStateAdapter(state, mutedNicknames)

  const handlers = new Map<ClientEventName, Set<(payload: never) => void>>()
  const latencyEngines = new Map<string, LatencyEngine>()

  let alive = true

  const assertAlive = (): void => {
    if (!alive) {
      throw new Error(
        'GritosClient was destroyed (destroy/panic); create a new client with createGritosClient()',
      )
    }
  }

  // The latency loop's sink writes through the engine facade: the patch
  // flows back through THIS client's sink (state write + peer:updated +
  // peer:latency events) — one write path, no private state shortcut.
  const startLatencyEngine = (roomId: string): void => {
    if (latencyEngines.has(roomId)) return
    const engine = createLatencyEngine(
      {
        getPeerIds: () => (state.rooms[roomId]?.peers ?? []).map((peer) => peer.id),
        sendPing: (peerId, t) => {
          sendPing(roomId, peerId, t)
        },
      },
      {
        recordRtt: (peerId, rttMs) => {
          appHost.updatePeer(roomId, peerId, { latencyMs: rttMs, degraded: false })
        },
        markDegraded: (peerId) => {
          appHost.updatePeer(roomId, peerId, { latencyMs: null, degraded: true })
        },
      },
    )
    latencyEngines.set(roomId, engine)
  }

  const sink: CoreEventSink = {
    emit(event: CoreEvent): void {
      // 1. Apply the write synchronously (the engine's read-after-write
      //    contract — the state is consistent before any consumer runs).
      applyCoreEventToState(state, event)
      // 2. Map onto the consumer stream and dispatch.
      for (const [name, payload] of clientEventsFrom(event)) {
        dispatch(name, payload)
      }
      // 3. The consent-callback form of history gossip: a surfaced request
      //    (standing consent OFF) may be answered per request.
      if (event.type === 'room:history_share_offer' && typeof consent === 'function') {
        if (consent({ roomId: event.roomId, peerId: event.peerId, n: event.n }) === true) {
          engineAnswerHistoryRequest(event.roomId, event.n)
        }
      }
      // 4. The RF-06 latency loop follows the room lifecycle.
      if (event.type === 'room:upserted') startLatencyEngine(event.room.id)
      if (event.type === 'room:removed') {
        latencyEngines.get(event.roomId)?.stop()
        latencyEngines.delete(event.roomId)
      }
    },
  }

  /** Dispatches one event to its handlers; a consumer throw is contained. */
  function dispatch<K extends ClientEventName>(name: K, payload: ClientEventMap[K]): void {
    const set = handlers.get(name)
    if (set === undefined) return
    for (const handler of [...set]) {
      try {
        ;(handler as (payload: ClientEventMap[K]) => void)(payload)
      } catch (error: unknown) {
        // Containment: a consumer bug must never propagate into the
        // engine's call flow (the sink contract is synchronous). Reported,
        // never swallowed silently.
        console.error(`[gritos] client '${name}' handler failed:`, error)
      }
    }
  }

  setCoreEventSink(sink)
  setCoreStateAdapter(adapter)

  // The engine's inbound module-load wiring (reactions, history consent,
  // recovered appends, stats folds) is cleared by every engine destroy —
  // a RE-BINDABLE host re-installs it at every creation, so a second
  // client inherits exactly what a first page load had.
  installEngineInboundWiring()

  // The engine's lifecycle seams (the client is the host): net watcher,
  // signal channel per the settings record (default OFF — no swarm join),
  // the expiry tick, the latency cadence and the pong router.
  engineStartNetWatch()
  initSignalChannelFromSettings()
  const unsubPong = onPong((roomId, peerId, t) => {
    latencyEngines.get(roomId)?.notePong(peerId, t)
  })
  const expiryTimer = setInterval(() => {
    const now = Date.now()
    const removed = enginePruneExpiredMessages(now)
    sweepUnconfirmedDmReceiptsInState(state, now)
    if (removed.length > 0) dispatch('message:expired', { ids: removed })
  }, EXPIRY_SWEEP_INTERVAL_MS)
  const latencyTimer = setInterval(() => {
    for (const engine of latencyEngines.values()) engine.tick()
  }, PING_INTERVAL_MS)

  /** The shared teardown: client-owned timers, subscriptions, state, binding. */
  function teardownRestores(): void {
    clearInterval(expiryTimer)
    clearInterval(latencyTimer)
    unsubPong()
    for (const engine of latencyEngines.values()) engine.stop()
    latencyEngines.clear()
    handlers.clear()
    Object.assign(state, createClientHostState(false))
    mutedNicknames.clear()
    // Hand the engine back to whatever host stood before (idempotent: only
    // restores when the registry still holds OUR bindings — a later binder
    // owns the engine now).
    if (getCoreEventSink() === sink) setCoreEventSink(previousSink)
    if (getCoreStateAdapter() === adapter) setCoreStateAdapter(previousAdapter)
    restoreGritosConfig(previousConfig)
    if (liveClient === client) liveClient = null
  }

  const client: GritosClient = {
    async joinRoom(name, options) {
      assertAlive()
      const secret = joinSecretOf(options)
      const connection = await engineJoinRoom(name, secret)
      // The room record landed through the sink during the join; a re-join
      // of a live connection reuses its record.
      const room = state.rooms[connection.roomId]
      return {
        roomId: connection.roomId,
        name: connection.name,
        mode: room !== undefined ? roomModeOf(room) : connection.hasPassword ? 'private' : 'public',
        hasPassword: connection.hasPassword,
        selfPeerId: connection.selfPeerId,
        status: connection.status,
      }
    },

    async leaveRoom(roomId) {
      assertAlive()
      await engineLeaveRoom(roomId)
    },

    getRooms() {
      assertAlive()
      return Object.values(state.rooms)
    },

    getRoom(roomId) {
      assertAlive()
      return state.rooms[roomId] ?? null
    },

    getDms() {
      assertAlive()
      return Object.values(state.dms)
    },

    sendMessage(roomId, text, options = {}) {
      assertAlive()
      if (options.ttl !== undefined) {
        const { ttl } = options
        if (
          typeof ttl !== 'number' ||
          !Number.isInteger(ttl) ||
          ttl < MIN_MESSAGE_TTL_S ||
          ttl > MAX_MESSAGE_TTL_S
        ) {
          throw new CoreError('invalid_config', { field: 'ttl' })
        }
      }
      const envelope = sendChat(roomId, text, options.ttl, {
        ...(options.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
        ...(options.replyExcerpt !== undefined ? { replyExcerpt: options.replyExcerpt } : {}),
        ...(options.replyAuthor !== undefined ? { replyAuthor: options.replyAuthor } : {}),
      })
      if (envelope === null) return null
      return { id: envelope.id, roomId, ts: envelope.ts }
    },

    sendTyping(roomId, active) {
      assertAlive()
      engineSendTyping(roomId, active)
    },

    toggleReaction(roomId, messageId, emoji) {
      assertAlive()
      return engineToggleReaction(roomId, messageId, emoji)
    },

    setTopic(roomId, topic) {
      assertAlive()
      sendRoomTopic(roomId, topic)
    },

    requestHistory(roomId, n) {
      assertAlive()
      return engineRequestHistory(roomId, n ?? MAX_HISTORY_REQUEST)
    },

    answerHistoryRequest(roomId, n) {
      assertAlive()
      engineAnswerHistoryRequest(roomId, n ?? MAX_HISTORY_REQUEST)
    },

    setShareHistory(on) {
      assertAlive()
      state.settings = { ...state.settings, shareHistory: on }
    },

    getIdentity() {
      assertAlive()
      return state.identity
    },

    setNickname(name) {
      assertAlive()
      engineSetNickname(name)
    },

    async regenerateIdentity() {
      assertAlive()
      const session = await regenerateSessionIdentity()
      return session === null ? null : session.identity
    },

    mute(fingerprint, nickname) {
      assertAlive()
      const label = nickname !== undefined && nickname !== '' ? nickname : peerNicknameFor(fingerprint)
      return muteFromUi(fingerprint, label)
    },

    unmute(fingerprint) {
      assertAlive()
      return unmuteFromUi(fingerprint)
    },

    on(event, handler) {
      assertAlive()
      let set = handlers.get(event)
      if (set === undefined) {
        set = new Set()
        handlers.set(event, set)
      }
      set.add(handler)
      return () => {
        set.delete(handler)
      }
    },

    destroy() {
      if (!alive) return
      alive = false
      engineDestroy()
      destroySignalChannel()
      runEngineAbort('manualDms')
      teardownRestores()
    },

    async panic(options = {}) {
      assertAlive()
      alive = false
      // The engine-level wipe first (aborts every swarm, revokes object
      // URLs, runs the destroy-grade sweep, wipes the engine-owned
      // persistence records; persisted modes clear the IndexedDB halves
      // under the deadline, ephemeral mode does zero IndexedDB work).
      await panicGritosCore(options)
      teardownRestores()
    },
  }

  /** The last-seen nickname of a fingerprint across the joined rooms. */
  function peerNicknameFor(fingerprint: string): string {
    let canonical: string
    try {
      canonical = canonicalFingerprint(fingerprint)
    } catch {
      return ''
    }
    for (const room of Object.values(state.rooms)) {
      for (const peer of room.peers) {
        if (peer.fingerprint !== null && canonicalFingerprint(peer.fingerprint) === canonical) {
          return peer.nickname
        }
      }
    }
    return ''
  }

  liveClient = client
  return client
}

/**
 * Maps the typed join options onto the engine's join secret union (the
 * legacy positional password vs the #294 sealed options object).
 */
function joinSecretOf(options: JoinRoomOptions | undefined): string | SealedJoinOptions | undefined {
  if (options === undefined) return undefined
  switch (options.mode) {
    case 'private':
      return options.password
    case 'sealed':
      return { mode: 'sealed', passphrase: options.passphrase } satisfies SealedJoinOptions
    default:
      return undefined
  }
}
