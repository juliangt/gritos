/**
 * Issue #435 — `withFileTransfer(client, opts)`: the OPTIONAL consent-first
 * P2P file-transfer capability of the Gritos SDK (the intended
 * `@gritos/core/files` subpath export — see
 * `src/lib/client/capabilities`). A typed, framework-free surface over the
 * §12.4 engine (`src/lib/p2p/fileTransfer.ts`), which stays the ONLY owner
 * of the transfer state machine, the crypto and the blob URLs:
 *
 * - CONSENT-FIRST (the issue's hard requirement, pinned by tests): a
 *   receiver-side transfer starts as an OFFER record — NO byte flows until
 *   an explicit acceptance grants the first credit window. The `consent`
 *   option wires that acceptance to a callback: every validated inbound
 *   offer invokes it BEFORE any chunk flows; `true` grants the window,
 *   `false` declines (an explicit `file-abort` so the sender sees the
 *   refusal), a THROWN/rejected callback declines (fail closed — a broken
 *   consent path must never turn into auto-download). Without the option,
 *   offers wait for the explicit `accept(key)`/`decline(key)` calls — the
 *   no-auto-download default either way. This is the engine's own §12.4
 *   contract (the first `file-ack {grant: 8}` IS the acceptance); the
 *   capability only never grants it implicitly.
 * - SENDS: `sendRoomFile(roomId, peerId, file)` (sealed in password rooms
 *   with the room key, DTLS-only in public rooms — the engine's honest
 *   mode rule) and `sendDmFile(peerId, file)` (ALWAYS sealed with the
 *   untouched v3 DM key; a null key REFUSES — never a cleartext downgrade,
 *   §12.4 fail closed). SHA-256 content verification is the engine's
 *   receiver-side completion gate (`hashVerified`, `checksum-mismatch`) —
 *   unchanged.
 * - EVENTS: the namespaced sub-emitter `files.on(event, handler)` —
 *   `'offer'`, `'offer-dropped'`, `'progress'` (both directions, per
 *   chunk), `'done'`, `'abort'`, `'failed'`. These do NOT ride
 *   `client.on` because the §12.4 engine keeps its records OUTSIDE the
 *   CoreEvent sink by design (memory-only `fileOffers` map, never a store
 *   row, never a feed line) — there is no engine event to map. Strictly
 *   typed payloads; a consumer throw is contained.
 * - OBJECT URL LIFECYCLE: receiver completions mint a revocable object URL
 *   (only after the announced hash verified, when present); `dismiss(key)`
 *   revokes it and drops the record — and the TEARDOWN wiring is already
 *   the engine's: `client.destroy()` runs the engine destroy (every URL
 *   revoked, every record dropped — `resetFileTransfersForTests` is the
 *   destroy-grade sweep) and `client.panic()` runs `panicGritosCore`
 *   (`abortAllFileTransfers` revokes every URL). The module adds zero
 *   URL-holding state of its own; the wrapper only unsubscribes its seams.
 *
 * LIFECYCLE: attach only to a live client (structured
 * `CoreError('client_destroyed')`; `module_already_attached` on a double
 * attach — no silent stacking). Every capability call re-probes liveness
 * and throws the structured code after a teardown.
 */

import {
  acceptFileTransfer,
  cancelFileTransfer,
  declineFileTransfer,
  getFileTransferRecord,
  getFileTransfers,
  onFileAbort,
  onFileDone,
  onFileFailed,
  onFileOffer,
  onFileOfferDropped,
  onFileProgress,
  revokeTransferUrl,
  sendFileTransfer,
  transferKeyOf,
  type FileFailureReason,
  type FileMeta,
  type FileTransferRecord,
  type SendFileOutcome,
} from '../../p2p/fileTransfer'
import { sendDmFileTransfer } from '../../p2p/roomManager'
import type { GritosClient } from '../types'
import {
  assertClientLive,
  beginCapabilityAttach,
  CapabilityEvents,
  createAttachmentRegistry,
  extendClientWith,
  type CapabilityClient,
} from '../capabilities'

/** The module's attachment registry (one attachment per client). */
const attachedClients = createAttachmentRegistry()

/**
 * One validated inbound offer, as the consent callback receives it: the
 * offer is already §12.4-clean (shape, caps, rate budget, duplicate guard
 * all passed) and recorded — but NO chunk has flowed and none can until
 * the callback answers (or the host accepts explicitly).
 */
export interface IncomingFileOffer {
  /** The transfer key (`${peerId}:${meta.id}`) — pass it to `accept`/`decline`. */
  readonly key: string
  /** The swarm the transfer rides (a DM transfer rides the shared room's). */
  readonly roomId: string
  /** The offering peer (transport id). */
  readonly peerId: string
  /** The validated `file-meta` (name, size, mime, chunk count, enc mode, optional hash). */
  readonly meta: FileMeta
}

/**
 * The consent gate (the issue's "explicit receiver consent callback"):
 * invoked once per inbound offer BEFORE any chunk flows. Return `true` to
 * grant the first credit window (the acceptance), `false` (or a rejected
 * promise, or a throw) to decline with an explicit `file-abort`. May be
 * async — chunks cannot start while the answer is pending, because the
 * window grant IS the acceptance.
 */
export type FileConsentCallback = (offer: IncomingFileOffer) => boolean | Promise<boolean>

/** Options of `withFileTransfer(client, opts)`. */
export interface FileTransferOptions {
  /**
   * The consent gate for inbound offers (see `FileConsentCallback`).
   * OMITTED (the default): offers stay pending until the host calls
   * `accept(key)`/`decline(key)` — there is no auto-download either way.
   */
  readonly consent?: FileConsentCallback
}

/**
 * The capability's typed event map (`files.on(event, handler)`). A `type`
 * alias, not an interface, so it satisfies the emitter's index-signature
 * constraint (the protocol.ts convention).
 */
export type FileTransferEventMap = {
  /** A validated inbound offer is awaiting consent. */
  offer: IncomingFileOffer
  /** An inbound offer was dropped by the §12.4 gates (`metaId: null` = unparseable). */
  'offer-dropped': { readonly roomId: string; readonly peerId: string; readonly metaId: string | null }
  /** Chunks advanced (both directions; `transferred` counts acked/contiguous chunks). */
  progress: {
    readonly key: string
    readonly roomId: string
    readonly peerId: string
    readonly id: string
    readonly transferred: number
    readonly total: number
  }
  /** A transfer reached `done` (receiver: `url` minted; sender: `url: null`). */
  done: {
    readonly key: string
    readonly roomId: string
    readonly peerId: string
    readonly meta: FileMeta
    readonly url: string | null
  }
  /** A transfer was aborted or its offer declined (either party). */
  abort: { readonly key: string; readonly roomId: string; readonly peerId: string; readonly id: string }
  /** A transfer failed (stall, peer drop, size cap, crypto, completeness, checksum mismatch…). */
  failed: {
    readonly key: string
    readonly roomId: string
    readonly peerId: string
    readonly id: string
    readonly reason: FileFailureReason
  }
}

/** Every subscribable file event name. */
export type FileTransferEventName = keyof FileTransferEventMap & string

/**
 * The file-transfer capability handle mounted at `client.files` by
 * `withFileTransfer(client, opts)`.
 */
export interface FileTransferCapability {
  /**
   * Room-mode send (public room → `enc: false`, the DTLS-only honest mode;
   * password room → sealed with the room key). Resolves the engine's typed
   * outcome: `{ok: true, id, key, settled}` — `settled` resolves the
   * terminal state — or `{ok: false, reason}` before anything hit the wire.
   */
  sendRoomFile(roomId: string, peerId: string, file: File): Promise<SendFileOutcome>
  /**
   * DM-mode send: ALWAYS sealed with the untouched v3 DM key, riding the
   * shared room's swarm. A peer without key material refuses
   * (`'dm-key-unavailable'`) — never a cleartext fallback (§12.4).
   */
  sendDmFile(peerId: string, file: File): Promise<SendFileOutcome>
  /** Every live transfer record, terminal ones included (they await dismissal). */
  records(): readonly FileTransferRecord[]
  /** One record by its `${peerId}:${meta.id}` key, when present. */
  record(key: string): FileTransferRecord | undefined
  /**
   * The explicit receiver consent (the no-callback path): grants the first
   * credit window — the first bytes may flow from this call on. `false`
   * for an unknown key, a non-offer record or an outgoing transfer.
   */
  accept(key: string): Promise<boolean>
  /** Declines a pending offer with an explicit `file-abort` (the sender sees the refusal). */
  decline(key: string): boolean
  /** Local cancel, either role, any active state (a `file-abort` reaches the peer). */
  cancel(key: string): boolean
  /**
   * Card dismissal of a terminal record: revokes its object URL and drops
   * the record. `false` for unknown keys.
   */
  dismiss(key: string): boolean
  /**
   * Subscribes one typed capability event (see `FileTransferEventMap`).
   * Returns the unsubscribe function; detached by
   * `destroy()`/`panic()`.
   */
  on<K extends FileTransferEventName>(
    event: K,
    handler: (payload: FileTransferEventMap[K]) => void,
  ): () => void
}

/**
 * Attaches the consent-first file-transfer capability to a live client
 * (see the module docblock for the full contract). Returns the client
 * extended with the `files` namespace.
 *
 * Intended subpath mapping (#437): `@gritos/core/files` → this module.
 */
export function withFileTransfer(
  client: GritosClient,
  options: FileTransferOptions = {},
): CapabilityClient<'files', FileTransferCapability> {
  const releaseAttach = beginCapabilityAttach(client, 'files', attachedClients)

  const events = new CapabilityEvents<FileTransferEventMap>()
  const engineUnsubscribers: (() => void)[] = []

  // The consent gate: EVERY validated inbound offer passes through here
  // before any chunk can flow. The engine's §12.4 receiver contract does
  // the enforcement mechanically (the first `file-ack` with a credit
  // window IS the acceptance — chunks are discarded before it), so the
  // callback only decides whether that ack is ever sent; a throw/rejection
  // declines (fail closed). Without the option nothing automatic runs.
  engineUnsubscribers.push(
    onFileOffer((roomId, peerId, meta) => {
      const offer: IncomingFileOffer = {
        key: transferKeyOf(peerId, meta.id),
        roomId,
        peerId,
        meta,
      }
      events.emit('offer', offer)
      if (options.consent === undefined) return
      try {
        void Promise.resolve(options.consent(offer)).then(
          (granted) => {
            if (granted === true) void acceptFileTransfer(offer.key)
            else declineFileTransfer(offer.key)
          },
          () => {
            // A rejected consent answer is a refusal — never a grant.
            declineFileTransfer(offer.key)
          },
        )
      } catch {
        // A throwing (non-async) callback declines too.
        declineFileTransfer(offer.key)
      }
    }),
  )
  engineUnsubscribers.push(
    onFileOfferDropped((roomId, peerId, metaId) => {
      events.emit('offer-dropped', { roomId, peerId, metaId })
    }),
  )
  engineUnsubscribers.push(
    onFileProgress((roomId, peerId, id, transferred, total) => {
      events.emit('progress', {
        key: transferKeyOf(peerId, id),
        roomId,
        peerId,
        id,
        transferred,
        total,
      })
    }),
  )
  engineUnsubscribers.push(
    onFileDone((roomId, peerId, meta, url) => {
      events.emit('done', { key: transferKeyOf(peerId, meta.id), roomId, peerId, meta, url })
    }),
  )
  engineUnsubscribers.push(
    onFileAbort((roomId, peerId, id) => {
      events.emit('abort', { key: transferKeyOf(peerId, id), roomId, peerId, id })
    }),
  )
  engineUnsubscribers.push(
    onFileFailed((roomId, peerId, id, reason) => {
      events.emit('failed', { key: transferKeyOf(peerId, id), roomId, peerId, id, reason })
    }),
  )

  const capability: FileTransferCapability = {
    async sendRoomFile(roomId: string, peerId: string, file: File): Promise<SendFileOutcome> {
      assertClientLive(client)
      return sendFileTransfer(roomId, peerId, file, 'room')
    },

    async sendDmFile(peerId: string, file: File): Promise<SendFileOutcome> {
      assertClientLive(client)
      return sendDmFileTransfer(peerId, file)
    },

    records: () => Object.values(getFileTransfers()),

    record: (key: string) => getFileTransferRecord(key),

    async accept(key: string): Promise<boolean> {
      assertClientLive(client)
      return acceptFileTransfer(key)
    },

    decline(key: string): boolean {
      assertClientLive(client)
      return declineFileTransfer(key)
    },

    cancel(key: string): boolean {
      assertClientLive(client)
      return cancelFileTransfer(key)
    },

    dismiss(key: string): boolean {
      assertClientLive(client)
      return revokeTransferUrl(key)
    },

    on<K extends FileTransferEventName>(
      event: K,
      handler: (payload: FileTransferEventMap[K]) => void,
    ): () => void {
      assertClientLive(client)
      return events.on(event, handler)
    },
  }

  return extendClientWith(client, 'files', capability, () => {
    for (const unsub of engineUnsubscribers.splice(0)) unsub()
    events.clear()
    releaseAttach()
  })
}
