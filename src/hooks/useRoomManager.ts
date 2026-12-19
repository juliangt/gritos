import { useCallback, useEffect } from 'react'
import {
  adoptSessionIdentity,
  clearTransportIdentity,
  ensureSessionIdentity,
  leaveRoom,
  muteFromUi,
  openDmChannel,
  reconnectAll,
  regenerateSessionIdentity,
  sendChat,
  sendDm,
  sendDmTyping,
  sendTyping,
  setNickname,
  joinRoom,
  toggleReaction,
  unmuteFromUi,
  type SealedJoinOptions,
} from '../lib/p2p/roomManager'
import {
  cancelManualDm,
  pasteManualAnswer,
  pasteManualInvite,
  sendManualDm,
  sendManualDmTyping,
  startManualDmAnswer,
  startManualDmInvite,
} from '../lib/p2p/manualDmManager'
// Issue #105 (spec §12.5) — the signal-backed channel seams: the module's
// boot wiring is already installed by main.tsx; these are plain functions.
import { sendSignalDm, sendSignalDmTyping } from '../lib/p2p/signalChannel'
import { createSessionIdentity, exportIdentityJwks, persistIdentity } from '../lib/crypto/identity'
import { roomModeBadge } from '../lib/rooms'
import { coreErrorMessage } from '../bootstrap/bindGritosCore'
import { useAppStore } from '../stores/useAppStore'
import { useUiStore } from '../stores/useUiStore'

/**
 * UI-facing bridge to the RoomManager (plan §3: components never touch
 * WebSockets or Web Crypto directly — only stores and hooks).
 *
 * joinRoom resolves to null on success or to a human-readable error message
 * (e.g. the RF-02 cap rejection) so callers can show it inline.
 */
export interface RoomManagerApi {
  /**
   * Joins a room, resolving to null on success or to a human-readable error
   * message. The second argument is the legacy positional password
   * (public/password joins, unchanged callers) or the issue #294 sealed
   * options object (`{ mode: 'sealed', passphrase }`) — the manager
   * discriminates the mode (a public and a sealed join of the same name are
   * different joins into different swarms).
   */
  joinRoom: (name: string, password?: string | SealedJoinOptions) => Promise<string | null>
  /**
   * Joins AND focuses the room (setActiveView clears its unread). Same
   * second-argument union as `joinRoom`.
   */
  joinRoomFocused: (
    name: string,
    password?: string | SealedJoinOptions,
  ) => Promise<{ roomId: string | null; error: string | null }>
  /**
   * RF-02 — closes the room's mesh, frees timers and drops its state.
   * Audit E7 — resolves when the leave is done, so the join popover's
   * 'Leave & join' swap can run leave → join sequentially (the same
   * discipline reconnectAll uses). Fire-and-forget callers are unaffected.
   */
  leaveRoom: (roomId: string) => Promise<void>
  /**
   * Issue #96 — the optional `ttl` (seconds) threads through to the
   * envelope. Issue #99 — `opts.isAction` marks a /me's LOCAL italic echo.
   * Issue #388 (task 3) — `opts.replyTo`/`opts.replyExcerpt`/`opts.replyAuthor`
   * carry the composer's armed reply target (the ui-store session field) to
   * the manager's seam, which stamps the outgoing envelope and mirrors the
   * local echo. Pure pass-through, byte-identical wire when absent.
   */
  sendChat: (
    roomId: string,
    text: string,
    ttl?: number,
    opts?: { isAction?: boolean; replyTo?: string; replyExcerpt?: string; replyAuthor?: string },
  ) => void
  sendTyping: (roomId: string, on: boolean) => void
  /**
   * Issue #98 — optimistic local reaction toggle; also sends the `react`
   * payload (broadcast, or directed at `to` for DMs). False when the emoji
   * is not whitelisted or the message id is unknown.
   */
  toggleReaction: (roomId: string, messageId: string, emo: string, to?: string) => boolean
  /**
   * M3 (RF-04) — encrypts and broadcasts a DM; false when it cannot send.
   * Issue #388 (task 4) — the optional `ttl` (seconds) and the reply opts
   * `{ replyTo, replyExcerpt, replyAuthor }` thread through to the manager's
   * sendDm, which stamps the v4 envelope header and mirrors both echo rows.
   * Pure pass-through, byte-identical wire when absent.
   */
  sendDm: (
    peerId: string,
    text: string,
    ttl?: number,
    opts?: { replyTo?: string; replyExcerpt?: string; replyAuthor?: string },
  ) => Promise<boolean>
  /** M3 — directed DM typing signal. */
  sendDmTyping: (peerId: string, on: boolean) => void
  /** M3 — opens the DM channel with a peer and focuses it. */
  openDm: (peerId: string) => boolean
  /**
   * Issue #95 — mutes a fingerprint from the UI (mute list + local
   * system line on the active room); false on a malformed fingerprint
   * or a full list.
   */
  muteFromUi: (fingerprint: string, nickname: string) => boolean
  /** Issue #95 — lifts a mute from the UI; false when it was not muted. */
  unmuteFromUi: (fingerprint: string) => boolean
  changeNickname: (nickname: string) => void
  /**
   * Audit H5 — resolves when the leave→rejoin sweep finished, so the
   * Network tab can hold its Reconnect-all button in the shared busy state
   * for the whole (multi-room, PBKDF2-rederiving) sequence. Fire-and-forget
   * callers are unaffected.
   */
  reconnectAll: () => Promise<void>
  /**
   * M5 (RF-07) — regenerates the cryptographic identity (new fingerprint),
   * persists it and re-announces presence + keys. No-op without a session.
   */
  regenerateIdentity: () => Promise<void>
  /**
   * Issue #154 — deletes the transport identity the P2P library may persist
   * in IndexedDB (`trystero_identity_v1`, keyed by the appId). The caller
   * reloads the page afterwards so the strategy module re-derives everything
   * from scratch. Never rejects.
   */
  resetTransportIdentity: () => Promise<void>
  /**
   * RF-01 entry point: creates the session identity for `nickname`,
   * persists it — profile plus the §8.2 JWK pair since M3 — under
   * `gritos:identity` and installs it in the manager/store.
   */
  enterWithNickname: (nickname: string) => Promise<void>
  /**
   * Issue #97 (spec §12.2) — the manual-DM surface, one thin wrapper per
   * manager function: the wizard drives the flow (start per role, paste,
   * cancel) and the composer sends over a connected manual channel. Errors
   * propagate as rejections so the wizard can show the exact inline message.
   */
  startManualDmInvite: typeof startManualDmInvite
  startManualDmAnswer: typeof startManualDmAnswer
  pasteManualInvite: typeof pasteManualInvite
  pasteManualAnswer: typeof pasteManualAnswer
  cancelManualDm: typeof cancelManualDm
  sendManualDm: typeof sendManualDm
  sendManualDmTyping: typeof sendManualDmTyping
  /**
   * Issue #105 (spec §12.5) — the signal-channel surface, one thin wrapper
   * per manager function like the manual-DM surface above: the composer
   * sends and signals typing over a global-swarm channel keyed by the peer's
   * canonical fingerprint. Errors never throw (the manager's own contract).
   */
  sendGlobalDm: typeof sendSignalDm
  sendGlobalDmTyping: typeof sendSignalDmTyping
}

export interface UseRoomManagerOptions {
  /**
   * Bootstraps an ephemeral session identity on mount. The onboarding
   * screen opts OUT: its identity (nickname + fresh keypair) is created on
   * 'Enter' and must not be replaced by an anonymous ephemeral one.
   */
  ensureIdentity?: boolean
}

export function useRoomManager(options: UseRoomManagerOptions = {}): RoomManagerApi {
  const { ensureIdentity = true } = options
  // Bootstrap the ephemeral session identity once (idempotent in the manager).
  useEffect(() => {
    if (!ensureIdentity) return
    void ensureSessionIdentity().catch(() => {
      // No Web Crypto (non-secure context): the panel shows no identity and
      // joins are rejected by the manager until one exists.
    })
  }, [ensureIdentity])

  const join = useCallback(async (name: string, password?: string | SealedJoinOptions) => {
    try {
      await joinRoom(name, password)
      return null
    } catch (error) {
      // Issue #431 — engine errors carry structured codes; the SPA adapter
      // resolves them onto the i18n templates (byte-identical copy).
      return coreErrorMessage(error)
    }
  }, [])

  const joinFocused = useCallback(
    async (name: string, password?: string | SealedJoinOptions) => {
      try {
        const connection = await joinRoom(name, password)
        // Issue #396 (task 2) — the same-name coexistence arming, on the one
        // seam every user-initiated join flows through (onboarding, the
        // JoinRoomPopover, the no-room empty state, the sealed prompt). A
        // KEYED join (positional password — the empty string included, it
        // derives through the password branch — or the sealed options
        // object; `parseJoinSecret`'s discrimination mirrored) may have
        // landed alongside an ACTIVE PUBLIC room of the same name (the
        // default-boot #lobby auto-join being the canonical twin): if the
        // store holds such a twin — keyless by `roomModeBadge`, excluded by
        // id since the just-joined room is keyed by construction — arm the
        // banner seam with that record's id. The leave stays user-initiated:
        // this only names the twin, it never leaves anything. A public join
        // arms nothing; it retires a stale same-name seam instead (the user
        // just deliberately re-affirmed the public room, so the old overlap
        // warning is moot), and a keyed join of a name whose public twin is
        // gone cleans up its stale seam the same way. The getState() form
        // keeps the callback deps empty (the actions are stable).
        const keyed =
          typeof password === 'string' ||
          (typeof password === 'object' && password !== null && password.mode === 'sealed')
        const ui = useUiStore.getState()
        if (keyed) {
          const twin = Object.values(useAppStore.getState().rooms).find(
            (room) =>
              room.id !== connection.roomId &&
              room.name === connection.name &&
              roomModeBadge(room) === 'public',
          )
          if (twin !== undefined) ui.armSameNamePublicTwin(connection.name, twin.id)
          else if (ui.sameNamePublicTwin?.name === connection.name) ui.clearSameNamePublicTwin()
        } else if (ui.sameNamePublicTwin?.name === connection.name) {
          ui.clearSameNamePublicTwin()
        }
        useAppStore.getState().setActiveView({ kind: 'room', id: connection.roomId })
        return { roomId: connection.roomId, error: null }
      } catch (error) {
        return {
          roomId: null,
          // Issue #431 — structured engine error codes → localized copy.
          error: coreErrorMessage(error),
        }
      }
    },
    [],
  )

  // Audit E7 — the promise is returned (not swallowed), so callers that
  // need the leave finished before the next step can await it.
  const leave = useCallback((roomId: string) => leaveRoom(roomId), [])

  // Issue #96 — the optional ttl (seconds) threads through to the envelope;
  // Phase 3 wires the composer selector to it. Issue #99 — the /me options
  // (local isAction echo marker) ride along; the envelope stays untouched.
  // Issue #388 (task 3) — the reply fields pass through verbatim (the
  // manager's own docblock owns the stamping/echo contract).
  const chat = useCallback(
    (
      roomId: string,
      text: string,
      ttl?: number,
      opts?: { isAction?: boolean; replyTo?: string; replyExcerpt?: string; replyAuthor?: string },
    ) => {
      sendChat(roomId, text, ttl, opts)
    },
    [],
  )

  const typing = useCallback((roomId: string, on: boolean) => {
    sendTyping(roomId, on)
  }, [])

  // Issue #98 — the manager applies the optimistic toggle and sends.
  const react = useCallback((roomId: string, messageId: string, emo: string, to?: string) => {
    return toggleReaction(roomId, messageId, emo, to)
  }, [])

  // Issue #96/#388 (task 4) — the ttl pick and the reply opts pass through
  // verbatim (the manager's own docblock owns the stamping/echo contract;
  // the boolean is the sent-or-not surface the composer needs).
  const dm = useCallback(
    (
      peerId: string,
      text: string,
      ttl?: number,
      opts?: { replyTo?: string; replyExcerpt?: string; replyAuthor?: string },
    ) => sendDm(peerId, text, ttl, opts).then((envelope) => envelope !== null),
    [],
  )

  const dmTyping = useCallback((peerId: string, on: boolean) => {
    sendDmTyping(peerId, on)
  }, [])

  const openDm = useCallback((peerId: string) => openDmChannel(peerId), [])

  const changeNickname = useCallback((nickname: string) => {
    setNickname(nickname)
  }, [])

  // Audit H5 — the promise is returned (not swallowed), so callers that
  // need the whole sweep finished before restoring their UI can await it.
  const reconnect = useCallback(() => reconnectAll(), [])

  const regenerate = useCallback(async () => {
    await regenerateSessionIdentity()
  }, [])

  // Issue #154 — the module function is stable; returned as-is (memo-friendly).
  const resetTransport = useCallback(async () => {
    await clearTransportIdentity()
  }, [])

  const enterWithNickname = useCallback(async (nickname: string) => {
    const session = await createSessionIdentity(nickname)
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    // Awaited on purpose (issue #24: the write wraps the private key): once
    // the identity shows up in the store, `gritos:identity` is already on
    // disk for the next reload.
    await persistIdentity({
      nickname,
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })
    adoptSessionIdentity(session)
  }, [])

  return {
    joinRoom: join,
    joinRoomFocused: joinFocused,
    leaveRoom: leave,
    sendChat: chat,
    sendTyping: typing,
    toggleReaction: react,
    sendDm: dm,
    sendDmTyping: dmTyping,
    openDm,
    // Module functions with stable identities: returned as-is (memo-friendly).
    muteFromUi,
    unmuteFromUi,
    changeNickname: changeNickname,
    reconnectAll: reconnect,
    regenerateIdentity: regenerate,
    resetTransportIdentity: resetTransport,
    enterWithNickname,
    // Issue #97 — same stability rule for the manual-DM surface.
    startManualDmInvite,
    startManualDmAnswer,
    pasteManualInvite,
    pasteManualAnswer,
    cancelManualDm,
    sendManualDm,
    sendManualDmTyping,
    // Issue #105 — same stability rule for the signal-channel surface.
    sendGlobalDm: sendSignalDm,
    sendGlobalDmTyping: sendSignalDmTyping,
  }
}
