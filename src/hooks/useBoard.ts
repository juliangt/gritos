import { useEffect, useState } from 'react'
import {
  getBoardSnapshot,
  getSelfPeerId,
  onBoardChange,
  requestBoardSync,
  sendDrawClear,
  sendDrawOp,
  sendDrawUndo,
} from '../lib/p2p/roomManager'
import {
  getDmBoardSnapshot,
  onDmBoardChange,
  requestDmBoardSync,
  sendDmDrawClear,
  sendDmDrawOp,
  sendDmDrawUndo,
} from '../lib/p2p/roomManager'
import {
  getSignalDmBoardSnapshot,
  getSignalSelfPeerId,
  onSignalDmBoardChange,
  requestSignalDmBoardSync,
  sendSignalDmDrawClear,
  sendSignalDmDrawOp,
  sendSignalDmDrawUndo,
} from '../lib/p2p/signalChannel'
import {
  getManualDmBoardSnapshot,
  getManualSelfAuthorId,
  onManualDmBoardChange,
  requestManualDmBoardSync,
  sendManualDmDrawClear,
  sendManualDmDrawOp,
  sendManualDmDrawUndo,
} from '../lib/p2p/manualDmManager'
import type { BoardState, BoardChangeListener, DrawOp } from '../lib/p2p/board'

/**
 * Issue #300 (task 4) — the React bridge to the board engines' §12.7 state,
 * the `useFileTransfers` mold: the engines stay the ONLY owner of every
 * board (memory-only engine state, never the store — R1/R2); this hook is a
 * memory-only view over the seam that matches the ACTIVE conversation.
 *
 * The conversation is a small descriptor because the board key space spans
 * four engines (spec §12.7): `room:<roomId>` (the room swarm's broadcast
 * board), `dm:<peerId>` (the room-swarm DM board — the same module), the
 * signal swarm's `dm:<fp>` board and the manual manager's
 * `manual:<canonical-fp>` board. Each engine exposes the same six-seam
 * shape (snapshot / subscribe / op / undo / clear / sync), so the hook is a
 * thin table over them — no component ever touches a transport seam
 * directly (R1).
 *
 * The catch-up ask rides the FIRST open per conversation per session: a
 * module-level key set (memory-only, dies with the tab — the same honesty
 * as the boards themselves) makes the once-per-session rule real across
 * view switches, and the engine's own 1/min budget stays the flood guard.
 */
export interface BoardConversation {
  kind: 'room' | 'dm' | 'global' | 'manual'
  /** roomId (room) / peerId (dm) / canonical fp (global) / store key (manual). */
  readonly id: string
}

/** Conversations whose board already asked for catch-up this session. */
const syncedBoards = new Set<string>()

interface BoardSeams {
  getSnapshot: (id: string) => BoardState | null
  subscribe: (id: string, listener: BoardChangeListener) => () => void
  sendOp: (id: string, op: DrawOp) => boolean
  sendUndo: (id: string, ids: string[]) => boolean
  sendClear: (id: string) => boolean
  requestSync: (id: string) => boolean
  /** The author id this engine stamps the LOCAL user's ops under (R4). */
  getSelfAuthor: () => string
}

const ROOM_SEAMS: BoardSeams = {
  getSnapshot: getBoardSnapshot,
  subscribe: onBoardChange,
  sendOp: sendDrawOp,
  sendUndo: sendDrawUndo,
  sendClear: sendDrawClear,
  requestSync: requestBoardSync,
  // The room and the room-swarm DM boards share the room transport id.
  getSelfAuthor: () => getSelfPeerId(),
}

const DM_SEAMS: BoardSeams = {
  getSnapshot: getDmBoardSnapshot,
  subscribe: onDmBoardChange,
  sendOp: sendDmDrawOp,
  sendUndo: sendDmDrawUndo,
  sendClear: sendDmDrawClear,
  requestSync: requestDmBoardSync,
  getSelfAuthor: () => getSelfPeerId(),
}

const GLOBAL_SEAMS: BoardSeams = {
  getSnapshot: getSignalDmBoardSnapshot,
  subscribe: onSignalDmBoardChange,
  sendOp: sendSignalDmDrawOp,
  sendUndo: sendSignalDmDrawUndo,
  sendClear: sendSignalDmDrawClear,
  requestSync: requestSignalDmBoardSync,
  getSelfAuthor: getSignalSelfPeerId,
}

const MANUAL_SEAMS: BoardSeams = {
  getSnapshot: getManualDmBoardSnapshot,
  subscribe: onManualDmBoardChange,
  sendOp: sendManualDmDrawOp,
  sendUndo: sendManualDmDrawUndo,
  sendClear: sendManualDmDrawClear,
  requestSync: requestManualDmBoardSync,
  getSelfAuthor: getManualSelfAuthorId,
}

export function useBoard(
  conversation: BoardConversation,
  enabled = true,
): {
  snapshot: BoardState | null
  /** The local user's author id on this board (the undo/clear key). */
  selfAuthorId: string
  sendOp: (op: DrawOp) => boolean
  undoStrokes: (ids: string[]) => boolean
  clearOwn: () => boolean
} {
  const seams =
    conversation.kind === 'room'
      ? ROOM_SEAMS
      : conversation.kind === 'dm'
        ? DM_SEAMS
        : conversation.kind === 'global'
          ? GLOBAL_SEAMS
          : MANUAL_SEAMS
  const id = conversation.id

  const [snapshot, setSnapshot] = useState<BoardState | null>(() =>
    enabled ? seams.getSnapshot(id) : null,
  )

  useEffect(() => {
    if (!enabled) return
    // The engines notify on effective ops only; the listener re-reads the
    // seam so every open hook instance renders the honest state at once.
    // The INITIAL snapshot comes from the lazy useState initializer — a
    // conversation change within one mounted instance is not supported:
    // ChatLayout keys the panel per conversation (the feed's key discipline),
    // so a switch remounts and the initializer re-runs.
    const unsubscribe = seams.subscribe(id, (state) => {
      setSnapshot(state)
    })
    // The first open of this conversation this session asks for catch-up
    // (spec §12.7: a peer who never opens the board never requests).
    const syncKey = `${conversation.kind}:${id}`
    if (!syncedBoards.has(syncKey)) {
      syncedBoards.add(syncKey)
      seams.requestSync(id)
    }
    return unsubscribe
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the descriptor's fields are stable per mount (keyed by conversation)
  }, [conversation.kind, id, enabled])

  return {
    snapshot,
    selfAuthorId: seams.getSelfAuthor(),
    sendOp: (op) => seams.sendOp(id, op),
    undoStrokes: (ids) => seams.sendUndo(id, ids),
    clearOwn: () => seams.sendClear(id),
  }
}
