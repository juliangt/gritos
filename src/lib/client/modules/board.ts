/**
 * Issue #435 — `withBoard(client)`: the OPTIONAL shared drawing board
 * capability of the Gritos SDK (the intended `@gritos/core/board` subpath
 * export — see `src/lib/client/capabilities`). A typed, framework-free
 * handle over the §12.7 board engines (the pure reducer
 * `src/lib/p2p/board.ts` plus the four transport wirings the SPA's
 * `useBoard` table drives — room swarm, room-swarm DM, signal-swarm DM,
 * trackerless manual):
 *
 * - `board.room(roomId)` / `board.dm(peerId)` / `board.global(fp)` /
 *   `board.manual(key)` resolve a conversation to a `BoardHandle` (null
 *   shape-safe accessor per engine — the handles are cheap facades; keep
 *   ONE per conversation per session so `createStroke`'s per-author seq
 *   bookkeeping stays monotonic).
 * - The handle exposes the six-seam shape every engine already shares:
 *   `snapshot()` (the immutable `BoardState`, or null before the first
 *   effective op), `createStroke()` (the stroke builder: fills the id and
 *   the per-author `seq` high-water, validates through the wire's own
 *   `parseStroke` gate), `draw()` / `undo(ids)` / `clearOwn()` (the
 *   author-scoped ops — R4: undo/clear touch ONLY the local user's own
 *   strokes, never other people's work, on every peer), `requestSync()`
 *   (the catch-up ask — call it on board OPEN, the engine's 1/min budget
 *   bounds it) and `onChange()` (typed per-conversation subscription,
 *   firing on every effective op with the NEW state object — a no-op never
 *   notifies; the board's typed event surface is this per-handle
 *   subscription, mirroring the engines' per-conversation listener maps
 *   rather than a module-wide emitter).
 * - `exportPng()` — the optional PNG export helper (issue #300's export
 *   path, `src/lib/boardExport.ts`): paints the snapshot's strokes into
 *   the 2000×1400 export canvas and hands the PNG to the browser's
 *   download flow. The 10000×7000 logical space and its fixed-point codec
 *   stay the engine's (`BOARD_WIDTH`/`BOARD_HEIGHT`/`encodeBoardPoint`).
 *
 * Everything transport-sensitive (rate caps, drop-whole validation, dedup,
 * FIFO eviction, authorship stamping) is the engines', unchanged. The
 * module adds no state of its own beyond the handles' seq counters; its
 * only teardown duty is the `destroy()`/`panic()` wrapper (engine listener
 * maps clear themselves on any teardown).
 *
 * LIFECYCLE: attach only to a live client (structured
 * `CoreError('client_destroyed')`; `module_already_attached` on a double
 * attach). Every capability/handle call re-probes liveness and throws the
 * structured code after a teardown — an ended conversation's handle is
 * inert, never a silent no-op.
 */

import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  parseStroke,
  type BoardChangeListener,
  type BoardSize,
  type BoardState,
  type DrawOp,
  type Stroke,
  type Tool,
} from '../../p2p/board'
import {
  getBoardSnapshot,
  getSelfPeerId,
  onBoardChange,
  requestBoardSync,
  sendDrawClear,
  sendDrawOp,
  sendDrawUndo,
} from '../../p2p/roomManager'
import {
  getDmBoardSnapshot,
  onDmBoardChange,
  requestDmBoardSync,
  sendDmDrawClear,
  sendDmDrawOp,
  sendDmDrawUndo,
} from '../../p2p/roomManager'
import {
  getSignalDmBoardSnapshot,
  getSignalSelfPeerId,
  onSignalDmBoardChange,
  requestSignalDmBoardSync,
  sendSignalDmDrawClear,
  sendSignalDmDrawOp,
  sendSignalDmDrawUndo,
} from '../../p2p/signalChannel'
import {
  getManualDmBoardSnapshot,
  getManualSelfAuthorId,
  onManualDmBoardChange,
  requestManualDmBoardSync,
  sendManualDmDrawClear,
  sendManualDmDrawOp,
  sendManualDmDrawUndo,
} from '../../p2p/manualDmManager'
import { downloadBoardPng, type BoardPngKind } from '../../boardExport'
import type { GritosClient } from '../types'
import {
  assertClientLive,
  beginCapabilityAttach,
  createAttachmentRegistry,
  extendClientWith,
  type CapabilityClient,
} from '../capabilities'

/** The module's attachment registry (one attachment per client). */
const attachedClients = createAttachmentRegistry()

/** Options of `withBoard(client, opts)` — none today; the placeholder
 * keeps every `withX` signature uniform for embedders. */
export type BoardOptions = Record<string, never>

/** Which backing swarm a board handle rides (the engines' four wirings). */
export type BoardHandleKind = 'room' | 'dm' | 'global' | 'manual'

/** Parameters of `BoardHandle.createStroke` (the builder fills id/seq). */
export interface CreateStrokeParams {
  /** `'pen'` or `'eraser'` (the eraser is an ordinary order-sensitive stroke). */
  readonly tool: Tool
  /** Author-palette index 0..11 (`BOARD_COLORS`; render through `boardColorToken`). */
  readonly color: number
  /** One of BOARD_SIZES (2|4|8|16), logical px in the fixed space. */
  readonly size: BoardSize
  /** Flat int pairs [x0, y0, …] in the FIXED 10000×7000 space (`encodeBoardPoint` maps a rendered canvas onto it). */
  readonly pts: number[]
  /** `false` while drawing (progressive upserts), `true` on pointer-up. */
  readonly done: boolean
  /** Omit: a fresh UUID (the dedup/undo key). Pass only to upsert an existing stroke. */
  readonly id?: string
  /** Omit: the handle's per-author high-water + 1. Pass only to replay a known seq. */
  readonly seq?: number
}

/**
 * One conversation's board facade (the `useBoard` seam table, without
 * React): six seams over ONE backing engine, all strictly typed.
 */
export interface BoardHandle {
  /** Which backing swarm this handle rides. */
  readonly kind: BoardHandleKind
  /** The conversation id: roomId (room) / peerId (dm) / canonical fp (global) / store key (manual). */
  readonly id: string
  /** The board's current state, or `null` before the first effective op. Read-only by convention. */
  snapshot(): BoardState | null
  /** The author id this engine stamps the LOCAL user's ops under (the undo/clear key). */
  selfAuthorId(): string
  /**
   * Builds a wire-valid stroke (see `CreateStrokeParams`): fills the id
   * (UUID) and the per-author seq high-water when omitted, then runs the
   * wire's own `parseStroke` gate — `null` for an invalid shape (bad
   * palette index, float/out-of-range points, oversize payload). Does NOT
   * send; pass the result to `draw()`.
   */
  createStroke(params: CreateStrokeParams): Stroke | null
  /**
   * Applies a `draw` op locally (the local fold is the render source) and
   * broadcasts the stroke to the conversation's peers. `false` for an
   * invalid stroke or an unavailable conversation (unknown room / no
   * backing for the channel).
   */
  draw(stroke: Stroke): boolean
  /**
   * Author-scoped undo: removes the LOCAL user's own strokes by id (forged
   * or foreign ids are no-ops everywhere — R4) and broadcasts the op.
   */
  undo(ids: string[]): boolean
  /**
   * Author-scoped clear: removes ALL the local user's own strokes from
   * this board (other members' work untouched, on every peer) and
   * broadcasts the op.
   */
  clearOwn(): boolean
  /**
   * The catch-up ask — call it when the board OPENS (the `hist-req` mold):
   * every peer holding strokes answers with `draw-log` batches so a late
   * opener converges. The engine's politeness budget (1 ask per
   * conversation per rolling minute) bounds repeats; `false` when the ask
   * was refused (unknown conversation or exhausted budget).
   */
  requestSync(): boolean
  /**
   * Subscribes board changes for THIS conversation (the board's typed
   * event surface): fires on every effective op — remote or local, the
   * local sends fold through the same reducer — with the NEW immutable
   * `BoardState`; never on a no-op. Returns the unsubscribe function.
   */
  onChange(listener: BoardChangeListener): () => void
  /**
   * The optional PNG export helper: paints the CURRENT snapshot's strokes
   * into the 2000×1400 export canvas (the fixed-space geometry decoded
   * onto it) and hands the PNG to the browser's download flow under a
   * `gritos-board-<kind>-<id>.png` name. A no-op when the board is empty.
   */
  exportPng(): void
}

/**
 * The board capability handle mounted at `client.board` by
 * `withBoard(client)`.
 */
export interface BoardCapability {
  /** The room swarm's broadcast board, or `null` while that room id is not joined. */
  room(roomId: string): BoardHandle | null
  /** A room-backed DM conversation's board (keyed by the transport peerId). */
  dm(peerId: string): BoardHandle | null
  /** A signal-swarm DM conversation's board (keyed by the canonical fingerprint). */
  global(fp: string): BoardHandle | null
  /** A trackerless manual conversation's board (keyed `manual:<canonical-fp>`). */
  manual(key: string): BoardHandle | null
}

/** One engine's seam table (the `useBoard` mold, framework-free). */
interface BoardSeams {
  getSnapshot: (id: string) => BoardState | null
  subscribe: (id: string, listener: BoardChangeListener) => () => void
  sendOp: (id: string, op: Extract<DrawOp, { kind: 'draw' }>) => boolean
  sendUndo: (id: string, ids: string[]) => boolean
  sendClear: (id: string) => boolean
  requestSync: (id: string) => boolean
  getSelfAuthor: () => string
}

const ROOM_SEAMS: BoardSeams = {
  getSnapshot: getBoardSnapshot,
  subscribe: onBoardChange,
  sendOp: (id, op) => sendDrawOp(id, op),
  sendUndo: sendDrawUndo,
  sendClear: sendDrawClear,
  requestSync: requestBoardSync,
  // The room and the room-swarm DM boards share the page transport id.
  getSelfAuthor: () => getSelfPeerId(),
}

const DM_SEAMS: BoardSeams = {
  getSnapshot: getDmBoardSnapshot,
  subscribe: onDmBoardChange,
  sendOp: (id, op) => sendDmDrawOp(id, op),
  sendUndo: sendDmDrawUndo,
  sendClear: sendDmDrawClear,
  requestSync: requestDmBoardSync,
  getSelfAuthor: () => getSelfPeerId(),
}

const GLOBAL_SEAMS: BoardSeams = {
  getSnapshot: getSignalDmBoardSnapshot,
  subscribe: onSignalDmBoardChange,
  sendOp: (id, op) => sendSignalDmDrawOp(id, op),
  sendUndo: sendSignalDmDrawUndo,
  sendClear: sendSignalDmDrawClear,
  requestSync: requestSignalDmBoardSync,
  getSelfAuthor: getSignalSelfPeerId,
}

const MANUAL_SEAMS: BoardSeams = {
  getSnapshot: getManualDmBoardSnapshot,
  subscribe: onManualDmBoardChange,
  sendOp: (id, op) => sendManualDmDrawOp(id, op),
  sendUndo: sendManualDmDrawUndo,
  sendClear: sendManualDmDrawClear,
  requestSync: requestManualDmBoardSync,
  getSelfAuthor: getManualSelfAuthorId,
}

const PNG_KINDS: Record<BoardHandleKind, BoardPngKind> = {
  room: 'room',
  dm: 'dm',
  global: 'global',
  manual: 'manual',
}

/**
 * Builds one conversation's handle over a seam table (all liveness probes
 * ride the attached client — the handles are inert with it).
 */
function buildHandle(
  client: GritosClient,
  kind: BoardHandleKind,
  id: string,
  seams: BoardSeams,
): BoardHandle {
  // Per-author seq bookkeeping for createStroke (the SPA canvas keeps the
  // same high-water; the snapshot's mark seeds it so a catch-up that
  // landed foreign higher seqs cannot make the next stroke collide).
  let seqCounter = 0
  const drawType = 'draw' as const
  return {
    kind,
    id,
    snapshot() {
      assertClientLive(client)
      return seams.getSnapshot(id)
    },
    selfAuthorId() {
      assertClientLive(client)
      return seams.getSelfAuthor()
    },
    createStroke(params: CreateStrokeParams): Stroke | null {
      assertClientLive(client)
      const author = seams.getSelfAuthor()
      const snapshot = seams.getSnapshot(id)
      seqCounter = Math.max(seqCounter, snapshot?.seqByAuthor[author] ?? 0)
      seqCounter += 1
      const candidate: Stroke = {
        id: params.id ?? crypto.randomUUID(),
        seq: params.seq ?? seqCounter,
        tool: params.tool,
        color: params.color,
        size: params.size,
        pts: [...params.pts],
        done: params.done,
      }
      // The wire's own validation gate — the same shape family a peer will
      // re-validate on arrival; an invalid stroke never leaves this module.
      return parseStroke(candidate)
    },
    draw(stroke: Stroke): boolean {
      assertClientLive(client)
      return seams.sendOp(id, { kind: drawType, stroke })
    },
    undo(ids: string[]): boolean {
      assertClientLive(client)
      return seams.sendUndo(id, ids)
    },
    clearOwn(): boolean {
      assertClientLive(client)
      return seams.sendClear(id)
    },
    requestSync(): boolean {
      assertClientLive(client)
      return seams.requestSync(id)
    },
    onChange(listener: BoardChangeListener): () => void {
      assertClientLive(client)
      return seams.subscribe(id, listener)
    },
    exportPng(): void {
      assertClientLive(client)
      const snapshot = seams.getSnapshot(id)
      if (snapshot === null || snapshot.strokes.length === 0) return
      downloadBoardPng(snapshot.strokes, PNG_KINDS[kind], id)
    },
  }
}

/**
 * Attaches the shared-board capability to a live client (see the module
 * docblock for the full contract). Returns the client extended with the
 * `board` namespace.
 *
 * Intended subpath mapping (#437): `@gritos/core/board` → this module.
 */
export function withBoard(client: GritosClient, _options: BoardOptions = {}): CapabilityClient<'board', BoardCapability> {
  const releaseAttach = beginCapabilityAttach(client, 'board', attachedClients)

  const capability: BoardCapability = {
    room(roomId: string): BoardHandle | null {
      assertClientLive(client)
      return client.getRoom(roomId) === null ? null : buildHandle(client, 'room', roomId, ROOM_SEAMS)
    },
    dm(peerId: string): BoardHandle | null {
      assertClientLive(client)
      const channel = client.getDms().find((entry) => entry.peerId === peerId)
      if (channel === undefined || channel.global === true) return null
      return buildHandle(client, 'dm', peerId, DM_SEAMS)
    },
    global(fp: string): BoardHandle | null {
      assertClientLive(client)
      const channel = client.getDms().find((entry) => entry.peerId === fp)
      if (channel === undefined || channel.global !== true) return null
      return buildHandle(client, 'global', fp, GLOBAL_SEAMS)
    },
    manual(key: string): BoardHandle | null {
      assertClientLive(client)
      // The manual engine keys its boards by the `manual:<fp>` store key;
      // the trackerless conversations live outside the client's `dms`
      // slice (#435 scope), so the handle resolves by key shape only.
      if (!key.startsWith('manual:')) return null
      return buildHandle(client, 'manual', key, MANUAL_SEAMS)
    },
  }

  return extendClientWith(client, 'board', capability, releaseAttach)
}

/** The fixed logical space's dimensions, re-exported for embedders' renderers. */
export { BOARD_WIDTH, BOARD_HEIGHT }
