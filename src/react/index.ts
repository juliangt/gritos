/**
 * Issue #439 — the public entry point of `@gritos/react`: the provider,
 * the four core hooks + the context accessor, the prototype chat
 * component, and the client vocabulary re-exported for convenience (an
 * embedder can type its state against `@gritos/core` alone, or take
 * everything from here).
 *
 * The OPTIONAL companion hooks are deliberately NOT re-exported here:
 * `useGritosData` and `useGritosDm` ride the package's subpath exports
 * (`@gritos/react/data` and `@gritos/react/dm`) so an embedder that never
 * imports them never carries the capability modules' code — the same
 * tree-shaking boundary `@gritos/core` draws between its entry and
 * `@gritos/core/{dm,files,board,calls,data}`.
 *
 * Build contract (issue #437, kept): `react`/`react-dom` are peer
 * dependencies and stay EXTERNAL (the bundle imports them, never inlines
 * them), and `@gritos/core` is the declared runtime dependency — one
 * client instance per page, the engine's guardrail. The declaration entry
 * re-exports its siblings' types (`./hooks`, `./chat`) — the trim in
 * scripts/postprocess-dts.mjs allows react-internal relative specifiers
 * and trims only the dead mirrored tree.
 */

export { GritosProvider } from './context'
export type { GritosProviderProps } from './context'

export {
  useGritosClient,
  useGritosRoom,
  useGritosMessages,
  useGritosPresence,
  useGritosIdentity,
} from './hooks'
export type {
  GritosRoomStatus,
  UseGritosRoomResult,
  UseGritosMessagesResult,
  UseGritosPresenceResult,
  UseGritosIdentityResult,
} from './hooks'

export { GritosChat } from './chat'
export type { GritosChatProps } from './chat'

// The client vocabulary (issue #434), re-exported so a react embedder can
// name every hook payload from this package alone. Type-only — zero
// runtime cost, the tree-shaking boundary stays intact.
export type {
  ClientConfig,
  ClientError,
  ClientEventMap,
  ClientEventName,
  ClientIdentity,
  ClientRoomHandle,
  ClientRoomMode,
  ClientSentMessage,
  GritosClient,
  JoinRoomOptions,
  SendMessageOptions,
  ShareHistoryConsent,
  // The engine's neutral domain vocabulary (the payloads reuse it).
  DmChannel,
  DmPolicy,
  Identity,
  Message,
  MessageKind,
  MessageStatus,
  Peer,
  ReactEmoji,
  Room,
  RoomStatus,
} from '@gritos/core'
