import { ManualPeerEngine, ManualPeerError, type ManualPeerState } from './manualPeer'
import type { Envelope } from './protocol'
import {
  DRAW_REQ_RATE_CAP,
  DRAW_REQ_RATE_WINDOW_MS,
  applyDrawOp,
  emptyBoard,
  parseDrawUndo,
  parseStroke,
  takeLogBatches,
  type BoardChangeListener,
  type BoardState,
  type DrawOp,
} from './board'
import { canonicalFingerprint } from '../crypto/dm'
import {
  ensureSessionIdentity,
  getSessionIdentity,
  onSessionIdentityRegenerated,
  TYPING_TTL_MS,
} from './roomManager'
import { registerEngineAbort } from './engineAbort'
import { ensureEphemeralSession, type EphemeralSession } from '../crypto/sessionEphemeral'
import type { SessionIdentity } from '../crypto/identity'
import { sanitizeRemoteNick } from '../nickname'
// Issue #431 — the engine ↔ host boundary: host state is read through the
// facades (live getters over the bound CoreStateAdapter) and every write is
// a typed CoreEvent through the sink — the store singletons are no longer
// imported here.
import { appHost, settingsHost } from '../core/host'
import { getTofuFingerprint, isTofuVerified, pinMatchesFingerprint, pinTofuFingerprint } from '../tofu'

/**
 * UI-facing manager for trackerless manual DMs — spec.md §12.2, issue #97
 * phase 3. Plays the roomManager role for the manual path (the mirror of the
 * M3 DM wiring): it owns the live ManualPeerEngine instances, feeds their
 * callbacks into the `manualDms` store slice and exposes the wizard/sends
 * surface the UI consumes. Components never touch WebRTC — they only see
 * this module (through useRoomManager) and the store (§12.2 rule).
 *
 * Identity/ephemeral material comes from the SAME seams the room path uses:
 * `ensureSessionIdentity`/`getSessionIdentity` (roomManager) and
 * `ensureEphemeralSession` (sessionEphemeral). Keys are never regenerated
 * here — the blob announces the session's existing identity + ephemeral
 * public keys, so a manual peer verifies exactly the fingerprint shown in
 * rooms (RF-04). When the identity IS regenerated (RF-07), this manager
 * listens on the `onSessionIdentityRegenerated` seam and invalidates every
 * manual flow (spec §12.2) — the room path never imports this module.
 *
 * TOFU (§12.2): manual peers have no Trystero peerId, so the pin rides the
 * SAME flat `gritos:tofu` map under the reserved key
 * `manual:<canonical-fingerprint>` → display fingerprint (first-write-wins,
 * the #23 prefix rule inherited through pinMatchesFingerprint). A later
 * exchange with a DIFFERENT identity under the same key flags the channel
 * `keyChanged` — the exact advisory notice room DMs show — and keeps the
 * pinned fingerprint displayed. Pins are the only persisted trace: channels
 * are session-only (nothing beyond `gritos:tofu`).
 *
 * Lifecycle: at most ONE pending wizard flow at a time (`pendingFlow`), in
 * whatever §12.2 waiting state; cancellation disposes its engine with no
 * store trace (channels are only created on connect). On `connected` the
 * engine graduates into `connectedEngines` keyed by the canonical remote
 * fingerprint and lands the user in the standard DM view; a later exchange
 * with the same identity replaces the (necessarily dead) previous engine and
 * retakes the SAME channel with its history intact (§12.2 reconnection). A
 * post-connect drop surfaces as `available: false` — the room-DM «El par se
 * ha desconectado» state, composer hard-blocked, history in memory.
 */

/** Reserved `gritos:tofu` key prefix for fingerprint-keyed manual pins. */
export const MANUAL_DM_KEY_PREFIX = 'manual:'

/** Store key of a manual channel: `manual:<canonical-fingerprint>`. */
export function manualDmKey(canonical: string): string {
  return `${MANUAL_DM_KEY_PREFIX}${canonical}`
}

/** Forwarded engine event — the wizard's progress/error source. */
export type ManualDmEventCallback = (state: ManualPeerState, error?: ManualPeerError) => void

interface PendingFlow {
  readonly engine: ManualPeerEngine
  /** The wizard's forwarded event, kept so the RF-07 seam can tell it. */
  readonly onEvent: ManualDmEventCallback
}

/** The wizard's in-progress exchange, if any (pre-connect). */
let pendingFlow: PendingFlow | null = null

/**
 * Creation of the pending flow while still in flight (the identity and
 * ephemeral material resolve over several async turns): paste calls queue
 * on it, because the wizard exposes the paste controls the instant the role
 * screen renders — a fast paste must wait for the engine, never bounce.
 */
let pendingCreation: Promise<ManualPeerEngine> | null = null

/**
 * Monotonic flow token: cancellation bumps it so an engine creation that
 * lands after its own cancel never installs a zombie pending flow.
 */
let flowGeneration = 0

/** Connected (or dropped) engines by store key `manual:<canonical-fp>`. */
const connectedEngines = new Map<string, ManualPeerEngine>()

/** Channel key of every engine that reached `connected` (callback routing). */
const engineKeys = new WeakMap<ManualPeerEngine, string>()

/**
 * Issue #300 (task 3, spec §12.7) — the manual DM boards, keyed by the store
 * key `manual:<canonical-fp>` (the issue's third board key space; the room
 * engine holds `room:<roomId>` and `dm:<peerId>`, the signal swarm
 * `dm:<fp>`). Pure-reducer state (`lib/p2p/board.ts` — the SAME reducer as
 * every transport, no duplicated logic), lazily materialized on the first
 * effective op, memory-only: the boards die in `disposeManualTransports`'
 * pass (the RF-08 panic wipe and the RF-07 regeneration both come through
 * it) and in the test reset. A post-connect LINK DROP keeps the board (the
 * «desconectado» channel keeps its history in memory too); a fresh exchange
 * retaking the channel continues the SAME board, and the peer's strokes
 * catch up through the `draw` frame's `draw-req` ask.
 */
const manualBoards = new Map<string, BoardState | null>()

/** Per-channel manual board-change subscriptions (the engines' listener mold). */
const manualBoardChangeListeners = new Map<string, Set<BoardChangeListener>>()

/** This side's catch-up ask budget, per channel (1/min, the swarm mold). */
const manualBoardAskTimes = new Map<string, number[]>()

/** Typing sweeper of the manual channels (mirror of the room-path timer). */
let typingTimer: ReturnType<typeof setInterval> | null = null

function pruneExpiredManualTyping(now: number): void {
  for (const [key, channel] of Object.entries(appHost.manualDms)) {
    const ts = channel.typing[key]
    if (ts === undefined) continue
    if (now - ts >= TYPING_TTL_MS) appHost.setManualDmTyping(key, null)
  }
}

function ensureManualTypingSweeper(): void {
  if (typingTimer !== null) return
  typingTimer = setInterval(() => {
    pruneExpiredManualTyping(Date.now())
    const typingActive = Object.values(appHost.manualDms).some(
      (channel) => Object.keys(channel.typing).length > 0,
    )
    if (!typingActive && typingTimer !== null) {
      clearInterval(typingTimer)
      typingTimer = null
    }
  }, 1_000)
}

/**
 * Nickname shown for a manual peer: the blob's advisory `nick` (sanitized at
 * the boundary like the room presence path, issue #28) or a fingerprint-
 * derived fallback when nothing legible travels — the identity is the
 * fingerprint, the nick is decoration (§12.2).
 */
function manualPeerNickname(engine: ManualPeerEngine): string {
  const sanitized = sanitizeRemoteNick(engine.remoteNick ?? '')
  if (sanitized !== null) return sanitized
  return `peer ${engine.remoteFingerprint?.slice(0, 4) ?? '????'}`
}

/**
 * §12.2 — connect-time reconciliation: TOFU pin (first write wins) + channel
 * creation + the same divergence flag room DMs use. `pinned` is displayed
 * once it exists (stale pins win over the live value, issue #22 semantics).
 */
function reconcileManualChannel(engine: ManualPeerEngine): string {
  const remoteFingerprint = engine.remoteFingerprint
  if (remoteFingerprint === null) {
    throw new ManualPeerError('not-connected', 'No validated peer')
  }
  const key = manualDmKey(canonicalFingerprint(remoteFingerprint))
  pinTofuFingerprint(key, remoteFingerprint)
  const pinned = getTofuFingerprint(key)
  const pinStale = pinned !== null && !pinMatchesFingerprint(pinned, remoteFingerprint)
  const state = appHost
  state.ensureManualDmChannel(
    key,
    manualPeerNickname(engine),
    pinStale ? pinned : remoteFingerprint,
  )
  state.setManualDmKeyChanged(key, pinStale)
  // Audit G2 (issue #267) — the verification mark mirrors `gritos:tofu`
  // like the divergence flag above (the warning keeps outranking it).
  state.setManualDmVerified(key, isTofuVerified(key))
  state.setManualDmAvailable(key, true)
  return key
}

/** Expiry on the RECEIVER clock (issue #96 rule shared with the room path). */
function expiresAtFor(ttl: number | undefined, receivedAt: number): number | undefined {
  return ttl === undefined ? undefined : receivedAt + ttl * 1000
}

/**
 * Connect-time graduation: TOFU + channel + focus + registry swap. The
 * pending flow (this engine) stops being cancellable — the channel is now
 * real and lives in `connectedEngines`.
 */
function handleConnected(engine: ManualPeerEngine): void {
  const key = reconcileManualChannel(engine)
  engineKeys.set(engine, key)
  const previous = connectedEngines.get(key)
  if (previous !== undefined && previous !== engine) {
    // A fresh exchange retakes the SAME channel (§12.2): the old engine is
    // terminal (its link died — blobs are single-use), dispose for hygiene.
    engineKeys.delete(previous)
    previous.dispose()
  }
  connectedEngines.set(key, engine)
  if (pendingFlow?.engine === engine) pendingFlow = null
  appHost.setActiveView({ kind: 'dm', peerId: key })
}

function appendReceivedMessage(key: string, envelope: Envelope, text: string): void {
  const expiresAt = expiresAtFor(envelope.ttl, Date.now())
  appHost.appendManualDmMessage(key, {
    id: envelope.id,
    roomId: `dm:${key}`,
    authorId: key,
    authorNick: envelope.nick,
    text,
    ts: envelope.ts,
    encrypted: false,
    status: 'delivered',
    kind: 'user',
    // Issue #405 (task 4) — a manual channel's payloads are sealed under the
    // ephemeral session (§12.2), so the receive mirror stamps the local-only
    // sealed marker like every other DM backing.
    sealed: true,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    // Issue #388 (task 4) — the DM receive mirror, the room path's
    // appendRoomChat spread verbatim (absent → absent).
    ...(envelope.replyTo !== undefined ? { replyTo: envelope.replyTo } : {}),
    ...(envelope.replyExcerpt !== undefined ? { replyExcerpt: envelope.replyExcerpt } : {}),
    ...(envelope.replyAuthor !== undefined ? { replyAuthor: envelope.replyAuthor } : {}),
  })
}

/**
 * Builds the engine with the full callback wiring (store feeding plus the
 * wizard event forward). The self-reference exists because the callbacks
 * belong to the engine being constructed; events only fire after async
 * turns, when the binding is already set.
 */
async function createWiredEngine(
  role: 'invite' | 'answer',
  onEvent: ManualDmEventCallback,
): Promise<ManualPeerEngine> {
  const session: SessionIdentity = await ensureSessionIdentity()
  const ephemeral: EphemeralSession = await ensureEphemeralSession()
  const ref: { current: ManualPeerEngine | null } = { current: null }
  const engine = new ManualPeerEngine({
    role,
    session,
    ephemeral,
    callbacks: {
      onStateChange: (state, error) => {
        const self = ref.current
        if (self === null) return
        if (state === 'connected') handleConnected(self)
        else if (state === 'disconnected') {
          const key = engineKeys.get(self)
          if (key !== undefined) appHost.setManualDmAvailable(key, false)
        }
        onEvent(state, error)
      },
      onDmMessage: (envelope, text) => {
        const key = ref.current === null ? undefined : engineKeys.get(ref.current)
        if (key !== undefined) appendReceivedMessage(key, envelope, text)
      },
      onTyping: (on) => {
        const key = ref.current === null ? undefined : engineKeys.get(ref.current)
        if (key === undefined) return
        appHost.setManualDmTyping(key, on ? Date.now() : null)
        if (on) ensureManualTypingSweeper()
      },
      onReceipt: (ids) => {
        const key = ref.current === null ? undefined : engineKeys.get(ref.current)
        if (key === undefined) return
        appHost.markManualDmMessagesDelivered(key, ids)
      },
      // Issue #300 (task 3) — one validated board op from the peer's `draw`
      // frame (the engine applied the parser gate and the per-action cap).
      // The fold keys on the REMOTE's canonical fp (the channel's own key
      // — the only possible sender on a 1:1 authenticated channel, so R4's
      // author-scoping is structural here), and a `draw-req` is answered
      // from this side's board through the engine's ≤ 6-frame reply.
      onDrawOp: (op) => {
        const engine = ref.current
        const key = engine === null ? undefined : engineKeys.get(engine)
        if (engine === null || engine === undefined || key === undefined) return
        if (op.kind === 'draw-req') {
          const board = manualBoards.get(key)
          if (board === null || board === undefined || board.strokes.length === 0) return
          engine.sendDrawLogBatches(takeLogBatches(board))
          return
        }
        applyManualBoardOp(key, op, manualChannelPeerId(key))
      },
    },
    iceServers: settingsHost.settings.iceServers,
  })
  ref.current = engine
  return engine
}

// ---------------------------------------------------------------------------
// Wizard flow (one at a time)
// ---------------------------------------------------------------------------

/**
 * Role A — creates the invite engine and resolves with the invite blob once
 * candidate gathering completes (§12.2 non-trickle). Throws on engine
 * errors; a previous pending flow is disposed first (one wizard at a time).
 */
export async function startManualDmInvite(onEvent: ManualDmEventCallback): Promise<string> {
  cancelManualDm()
  const generation = ++flowGeneration
  const creating = createWiredEngine('invite', onEvent)
  pendingCreation = creating
  const engine = await creating
  if (generation !== flowGeneration) {
    // Cancelled (or superseded) while the engine was being created: dispose
    // and bail — a cancelled flow must never come back to life (§12.2).
    engine.dispose()
    throw new ManualPeerError('illegal-transition', 'The manual connection was cancelled')
  }
  pendingCreation = null
  pendingFlow = { engine, onEvent }
  return engine.createInvite()
}

/**
 * Role B — creates the answer engine (idle). The invite is pasted through
 * `pasteManualInvite`, which resolves with the answer blob.
 */
export async function startManualDmAnswer(onEvent: ManualDmEventCallback): Promise<void> {
  cancelManualDm()
  const generation = ++flowGeneration
  const creating = createWiredEngine('answer', onEvent)
  pendingCreation = creating
  const engine = await creating
  if (generation !== flowGeneration) {
    engine.dispose()
    throw new ManualPeerError('illegal-transition', 'The manual connection was cancelled')
  }
  pendingCreation = null
  pendingFlow = { engine, onEvent }
}

/**
 * The pending engine for a paste call, waiting out an in-flight creation
 * (the wizard's paste controls render before the engine exists — see
 * `pendingCreation`). Throws when no flow is pending or the flow belongs to
 * the other role.
 */
async function requirePendingEngine(role: 'invite' | 'answer'): Promise<ManualPeerEngine> {
  const creating = pendingCreation
  if (creating !== null) {
    await creating.catch(() => {
      throw new ManualPeerError('illegal-transition', 'No pending manual connection')
    })
  }
  const engine = pendingFlow?.engine
  if (engine === undefined || engine.role !== role) {
    throw new ManualPeerError('illegal-transition', 'No pending invitation')
  }
  return engine
}

/**
 * Role A pastes B's answer; rejections leave `invite-ready` (retryable).
 * `expectedPeerFingerprint` (optional, issue #152) is the out-of-band
 * comparison anchor typed into the wizard: on mismatch the engine refuses
 * BEFORE any transport touch — a mismatching answer never opens a channel.
 */
export async function pasteManualAnswer(
  text: string,
  options?: { expectedPeerFingerprint?: string },
): Promise<void> {
  const engine = await requirePendingEngine('invite')
  await engine.acceptAnswer(text, options)
}

/**
 * Role B pastes A's invite; resolves with the answer blob (retryable).
 * `expectedPeerFingerprint` (optional, issue #152) mirrors the answer side.
 */
export async function pasteManualInvite(
  text: string,
  options?: { expectedPeerFingerprint?: string },
): Promise<string> {
  const engine = await requirePendingEngine('answer')
  return engine.acceptInvite(text, options)
}

/**
 * §12.2 cancellation: disposes the pending engine and drops the flow. A
 * no-op once connected (the channel is real; closing the wizard then must
 * NOT kill it) and always idempotent — cancel leaves no store trace because
 * channels are only created on connect. Safe to call while an engine is
 * still being created: the finished engine is disposed on arrival.
 */
export function cancelManualDm(): void {
  flowGeneration += 1
  const flow = pendingFlow
  const creating = pendingCreation
  pendingFlow = null
  pendingCreation = null
  if (flow !== null) {
    flow.engine.dispose()
  } else if (creating !== null) {
    void creating
      .then((engine) => {
        engine.dispose()
      })
      .catch(() => {
        // Creation already failed on its own — nothing left to dispose.
      })
  }
}

// ---------------------------------------------------------------------------
// Connected-channel surface (composer path, mirror of the room DM bridge)
// ---------------------------------------------------------------------------

/**
 * Sends a dm over the manual channel and echoes it into the store (room-DM
 * parity): false when there is no live channel, and when the single-use
 * engine refuses (§12.2 has no §10.3 queue to hide behind).
 *
 * Issue #388 (task 4) — the separate manual seam takes the SAME three-field
 * reply opts as the room sendDm (extended identically, per the task): the
 * engine stamps the v4 header and the echo row mirrors the fields.
 */
export async function sendManualDm(
  key: string,
  text: string,
  ttl?: number,
  opts?: { replyTo?: string; replyExcerpt?: string; replyAuthor?: string },
): Promise<boolean> {
  const engine = connectedEngines.get(key)
  const identity = getSessionIdentity()
  const channel = appHost.manualDms[key]
  if (engine === undefined || identity === null || channel === undefined) return false
  let envelope: Envelope
  try {
    envelope = await engine.sendDm(text, ttl, opts)
  } catch {
    return false
  }
  const expiresAt = expiresAtFor(ttl, Date.now())
  appHost.appendManualDmMessage(key, {
    id: envelope.id,
    roomId: `dm:${key}`,
    authorId: 'self',
    authorNick: identity.identity.nickname,
    text,
    ts: envelope.ts,
    encrypted: false,
    status: 'sent',
    kind: 'user',
    // Issue #405 (task 4) — the sent echo stamps the sealed marker like the
    // receive mirror (the same all-DMs rule).
    sealed: true,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    // Issue #388 (task 4) — the sent echo mirrors the reply fields (the
    // room sendDm sent-echo mold).
    ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
    ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
    ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
  })
  return true
}

/** §7.1 DM typing over the manual channel (best-effort, like the engine). */
export function sendManualDmTyping(key: string, on: boolean): void {
  connectedEngines.get(key)?.sendTyping(on)
}

// ---------------------------------------------------------------------------
// Shared drawing board (issue #300, task 3, spec §12.7) — the manual path
// ---------------------------------------------------------------------------

/**
 * Issue #300 (task 3) — the manual DM board engine. The board state lives
 * HERE (module-side, keyed by the `manual:<canonical-fp>` store key — the
 * engine stays transport-only: validate, cap, frame); the fold is the SAME
 * pure reducer as every other transport. The remote's strokes author under
 * the channel's own canonical fp (the `manual:` prefix stripped — a 1:1
 * authenticated channel has exactly one possible sender, so R4's
 * author-scoping is structural: its undo can only ever drop its own
 * strokes); the local user's stroke author under their own canonical fp.
 *
 * Reception policy: NO mute gate exists on this path — manual peers are
 * explicit blob accepts and no mute list covers them (the documented
 * deviation); the engine's per-action rolling caps (the same figures as the
 * swarms) plus the drop-whole parser are the whole policy. Zero chat
 * effects (R5): no feed row, no receipt, no unread — a draw frame never
 * touches the message pipeline.
 */

/** The canonical peer fp a manual channel key carries (the R4 author key). */
function manualChannelPeerId(key: string): string {
  return key.startsWith(MANUAL_DM_KEY_PREFIX) ? key.slice(MANUAL_DM_KEY_PREFIX.length) : key
}

/** The local author id (the own canonical fp), or null without an identity. */
function ownManualAuthorId(): string | null {
  const identity = getSessionIdentity()
  if (identity === null) return null
  return canonicalFingerprint(identity.identity.fingerprint)
}

/** Folds one validated op into the channel's board under `authorPeerId`. */
function applyManualBoardOp(key: string, op: DrawOp, authorPeerId: string): void {
  const before = manualBoards.get(key) ?? emptyBoard()
  const next = applyDrawOp(before, op, authorPeerId)
  if (next === before) return
  manualBoards.set(key, next)
  notifyManualBoardChange(key, next)
}

function notifyManualBoardChange(key: string, state: BoardState): void {
  const listeners = manualBoardChangeListeners.get(key)
  if (listeners === undefined) return
  for (const listener of listeners) {
    listener(state)
  }
}

/**
 * Issue #300 (task 3) — subscribes to one manual channel's board changes;
 * returns the unsubscribe function (the engines' shared seam contract:
 * effective ops only, reference-comparable state).
 */
export function onManualDmBoardChange(key: string, listener: BoardChangeListener): () => void {
  let listeners = manualBoardChangeListeners.get(key)
  if (listeners === undefined) {
    listeners = new Set<BoardChangeListener>()
    manualBoardChangeListeners.set(key, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) manualBoardChangeListeners.delete(key)
  }
}

/**
 * Issue #300 (task 3) — the manual channel's board as plain state for the
 * UI: null before the first effective op (or for a key that never drew);
 * otherwise the current `BoardState`. Read-only by convention.
 */
export function getManualDmBoardSnapshot(key: string): BoardState | null {
  return manualBoards.get(key) ?? null
}

/**
 * Issue #300 (task 3) — the manual board's send seam for a LOCAL op (R1):
 * the validated op folds into the channel's board under the local canonical
 * fp and goes out as the additive `draw` frame through the live engine.
 * The local fold applies even while the link is down (draw alone locally —
 * the strokes reach the peer at its next catch-up ask); the wire send is
 * only possible through a connected engine (a single-use manual channel has
 * no queue). `draw-req`/`draw-log` are protocol-internal and refuse. False
 * without an identity or for an invalid op. Never throws.
 */
export function sendManualDmDrawOp(key: string, op: DrawOp): boolean {
  const author = ownManualAuthorId()
  if (author === null) return false
  switch (op.kind) {
    case 'draw': {
      const stroke = parseStroke(op.stroke)
      if (stroke === null) return false
      applyManualBoardOp(key, { kind: 'draw', stroke }, author)
      connectedEngines.get(key)?.sendDrawOp({ kind: 'draw', stroke })
      return true
    }
    case 'draw-undo':
      return sendManualDmDrawUndo(key, op.ids)
    case 'draw-clear':
      return sendManualDmDrawClear(key)
    case 'draw-req':
    case 'draw-log':
      return false
  }
}

/**
 * Issue #300 (task 3) — the manual board's undo seam (R1/R4): drops the
 * LOCAL user's own strokes from the channel's board and sends `draw-undo`
 * through the live engine (the peer drops only strokes authored by this
 * side's canonical fp).
 */
export function sendManualDmDrawUndo(key: string, ids: string[]): boolean {
  const author = ownManualAuthorId()
  if (author === null) return false
  const validated = parseDrawUndo({ ids })
  if (validated === null) return false
  applyManualBoardOp(key, { kind: 'draw-undo', ids: validated }, author)
  connectedEngines.get(key)?.sendDrawOp({ kind: 'draw-undo', ids: validated })
  return true
}

/**
 * Issue #300 (task 3) — the manual board's clear seam (R1/R4): wipes the
 * LOCAL user's own strokes from the channel's board and sends `draw-clear`
 * through the live engine — author-scoped everywhere.
 */
export function sendManualDmDrawClear(key: string): boolean {
  const author = ownManualAuthorId()
  if (author === null) return false
  applyManualBoardOp(key, { kind: 'draw-clear' }, author)
  connectedEngines.get(key)?.sendDrawOp({ kind: 'draw-clear' })
  return true
}

/**
 * Issue #300 (task 3) — the manual board's catch-up ask (the swarms'
 * `requestBoardSync` mold): one `draw` frame `{kind: 'draw-req'}` through
 * the live engine; the peer answers from its board with ≤ 6 `draw-log`
 * frames (≤ 24 strokes ≤ 48 KiB each — a batch IS a frame here, single
 * DataChannel messages). The same politeness budget (one ask per channel
 * per rolling minute, the DRAW_REQ_RATE_CAP figure both sides agree on),
 * consumed when the ask is ACCEPTED; refused without consuming while no
 * live engine exists (a disconnected manual channel has no transport to
 * carry the ask). Returns whether the ask was accepted. Never throws.
 */
export function requestManualDmBoardSync(key: string): boolean {
  const engine = connectedEngines.get(key)
  if (engine === undefined) return false
  if (
    !applyManualAskBudget(key)
  ) {
    return false
  }
  return engine.sendDrawRequest()
}

/** The ask-side rolling budget (the consumeRollingBudget mold, local). */
function applyManualAskBudget(key: string): boolean {
  const now = Date.now()
  const windowStart = now - DRAW_REQ_RATE_WINDOW_MS
  const recent = (manualBoardAskTimes.get(key) ?? []).filter((ts) => ts > windowStart)
  if (recent.length >= DRAW_REQ_RATE_CAP) {
    manualBoardAskTimes.set(key, recent)
    return false
  }
  recent.push(now)
  manualBoardAskTimes.set(key, recent)
  return true
}

/**
 * Tears down every manual transport: pending flow first (cancelManualDm),
 * then every connected engine. `markDisconnected` flips the surviving store
 * channels to the RF-04 disconnected state — the regeneration path keeps
 * the dead channels listed (history in memory); the panic path relies on
 * the caller's store reset instead. Issue #300 (task 3, R2) — the boards
 * die in the same pass (memory-only: the RF-08 panic wipe and the RF-07
 * regeneration both come through here; a link drop does NOT — the
 * «desconectado» channel keeps its board in memory like its history).
 */
function disposeManualTransports(markDisconnected: boolean): void {
  cancelManualDm()
  for (const [key, engine] of [...connectedEngines]) {
    engineKeys.delete(engine)
    engine.dispose()
    connectedEngines.delete(key)
    if (markDisconnected) appHost.setManualDmAvailable(key, false)
  }
  manualBoards.clear()
  for (const listeners of manualBoardChangeListeners.values()) {
    for (const listener of [...listeners]) listener(null)
  }
  manualBoardChangeListeners.clear()
  manualBoardAskTimes.clear()
  if (typingTimer !== null) {
    clearInterval(typingTimer)
    typingTimer = null
  }
}

/**
 * RF-08 support — synchronously disposes every manual engine (pending flow
 * and connected channels): the panic path must leave no live manual
 * transport behind. Pins under `gritos:tofu` are wiped by the panic storage
 * sweep; identity regeneration keeps them by design (spec §12.2).
 */
export function abortAllManualDms(): void {
  disposeManualTransports(false)
  const view = appHost.activeView
  if (view?.kind === 'dm' && view.peerId.startsWith(MANUAL_DM_KEY_PREFIX)) {
    appHost.setActiveView(null)
  }
}

/**
 * RF-07 seam (spec §12.2) — identity regeneration invalidates every manual
 * flow: pending invites/answers are cancelled (all of it ephemeral state,
 * nothing persisted to clean) and every live channel dies with its keys —
 * the engines announce the OLD identity/ephemeral material — landing in the
 * RF-04 disconnected state («El par se ha desconectado», composer blocked,
 * history in memory), the room-DM regeneration semantics. The `manual:` pin
 * of the previous identity is kept (public value, same policy as rooms).
 * Subscribed to `onSessionIdentityRegenerated` at module load below; an
 * open wizard is told through its forwarded event so it shows the failure
 * screen instead of waiting on a dead engine.
 */
export function invalidateManualDmsOnIdentityRegeneration(): void {
  const flow = pendingFlow
  disposeManualTransports(true)
  // After dispose (whose `closed` event the wizard ignores), so the failed
  // screen is the state the wizard is left in.
  flow?.onEvent(
    'failed',
    new ManualPeerError(
      'illegal-transition',
      'The identity changed: the manual connection was cancelled',
    ),
  )
}

// The seam, installed once at module load (module-lifetime on purpose: the
// room path's resetManagerForTests clears its PER-MOUNT listeners, but this
// subscription is the manual manager's own wiring — resetManualDmForTests
// drops the state, never the seam).
onSessionIdentityRegenerated(invalidateManualDmsOnIdentityRegeneration)

// Issue #437 — the abort hook the base client's teardown and the panic wipe
// call by name (see ./engineAbort): the manual-DM engine is lazy since the
// packaging flip, so the teardowns can no longer import it statically. When
// this module never loaded, the hook is absent and the teardown call is a
// no-op — no manual DM could have existed without the module.
registerEngineAbort('manualDms', abortAllManualDms)

/** Test-only reset: drops every manual engine and typing timer. */
export function resetManualDmForTests(): void {
  abortAllManualDms()
}

/**
 * Issue #300 (task 4) — this side's manual board author id: the OWN
 * canonical fingerprint (the same key `applyManualBoardOp` stamps the local
 * user's ops under — the R4 undo/clear key for the tools' "own strokes"
 * reading). Empty string without an identity (a wiped store).
 */
export function getManualSelfAuthorId(): string {
  return ownManualAuthorId() ?? ''
}
