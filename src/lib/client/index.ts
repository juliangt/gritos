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
