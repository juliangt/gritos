/**
 * Issue #437 — the public entry point of `@gritos/core`: the headless P2P
 * client factory (issue #434) plus its typed event/config vocabulary. This
 * file is the PACKAGE's main entry — the build maps it to the package root
 * (`import { createGritosClient } from '@gritos/core'`); the optional
 * capability modules ride the subpath exports (`@gritos/core/dm`,
 * `./files`, `./board`, `./calls`, `./data`) and are NOT re-exported here,
 * so an embedder that never imports them never carries their code (the
 * tree-shaking boundary pinned by tests/clientModuleBoundaries.test.ts).
 *
 * `resetClientGuardForTests` is exported for embedder test suites that
 * drive several client lifecycles in one process (the one-client-per-page
 * guardrail is module state); production code never calls it.
 *
 * `CoreError` is the structured error every client method throws
 * (`invalid_config`, `already_initialized`, `client_destroyed`,
 * `module_already_attached`, ...): consumers catch it and branch on `code`.
 */

export { createGritosClient, resetClientGuardForTests } from './client'

export type {
  ClientConfig,
  ClientDmChannelEvent,
  ClientDmCompat,
  ClientDmGate,
  ClientDmKeyChanged,
  ClientDmMessage,
  ClientDmAvailability,
  ClientDmReaction,
  ClientDmReceipt,
  ClientDmTyping,
  ClientDmVerified,
  ClientError,
  ClientEventMap,
  ClientEventName,
  ClientHistoryRecovered,
  ClientHistoryRequest,
  ClientIdentity,
  ClientMessageExpired,
  ClientMessageReaction,
  ClientMessageReceived,
  ClientMessageReceipt,
  ClientNetworkState,
  ClientNetworkStateKind,
  ClientPeerJoined,
  ClientPeerLatency,
  ClientPeerLeft,
  ClientPeerUpdated,
  ClientRoomHandle,
  ClientRoomJoined,
  ClientRoomLeft,
  ClientRoomMode,
  ClientRoomStatus,
  ClientSentMessage,
  ClientTopic,
  ClientTyping,
  GritosClient,
  JoinRoomOptions,
  SendMessageOptions,
  ShareHistoryConsent,
} from './types'

export { CoreError, type CoreErrorCode } from '../core/contract'

// The engine's neutral domain vocabulary (issue #439 — additive TYPE-only
// re-exports, zero runtime cost): the client's event payloads and state
// reads reuse these shapes (`Room`, `Message`, `Peer`, `Identity`,
// `DmChannel`, `RoomStatus` — see `src/lib/client/types.ts`'s docblock),
// and an embedder cannot NAME a payload type without them. The react
// adapter (`src/react/*`) re-exports the same vocabulary through
// `@gritos/react` so its hook signatures stay declarable from the package
// specifier alone.
export type {
  DmChannel,
  DmPolicy,
  Identity,
  Message,
  MessageKind,
  MessageStatus,
  Peer,
  Room,
  RoomStatus,
} from '../core/types'
// `ReactEmoji` (the reaction whitelist) lives beside the protocol's
// reaction machinery — `core/types` imports it without re-exporting.
export type { ReactEmoji } from '../p2p/protocol'
