/**
 * Issue #439 — `useGritosData(roomId, topic)`: the react companion hook
 * over the OPTIONAL app-data capability (`withData`, issue #436 — the
 * `@gritos/core/data` subpath). Games / collaborative cursor sync: a
 * namespaced, best-effort, ephemeral custom data channel per room+topic.
 *
 * THE ATTACHMENT IS SHARED: `withData` allows ONE attach per live client
 * (`module_already_attached` otherwise), so the hook keeps a per-client
 * singleton in module state and every mounted consumer shares the same
 * capability handle (the hook hands the handle back as `data` — the
 * escape hatch for topics/rooms this hook instance is not subscribed to;
 * calling `withData` by hand alongside the hook would throw). The
 * attachment cannot be detached without destroying the client (the
 * #435/#436 contract), so releasing the hook only drops the reference
 * count — the module-state entry dies with its client (a WeakMap key).
 *
 * STATE DISCIPLINE (the core hooks' rules): the capability handle rides
 * `useSyncExternalStore` (attach happens in an effect, then the notifier
 * wakes the store; SSR's server snapshot is null); `lastEvent`/`error`
 * are keyed useState written ONLY from subscription callbacks — a
 * roomId/topic change invalidates the stale entry without a synchronous
 * reset. A high-frequency producer (cursor streams) that must not
 * re-render per frame subscribes through `data.onData(...)` directly with
 * its own throttling and ignores `lastEvent`.
 *
 * This module is the `@gritos/react/data` subpath (see
 * `packages/react/package.json`'s exports map) — it is deliberately NOT
 * re-exported from the package entry, so an embedder that never imports
 * the companion never carries the capability's code.
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { withData } from '@gritos/core/data'
import type { ClientAppDataError, ClientAppDataEvent, ClientAppDataPayload, DataCapability } from '@gritos/core/data'
import type { GritosClient } from '@gritos/core'
import { createStoreNotifier, useClientOrNull } from './hooks'

/** The per-client shared attachment (one `withData` per live client). */
interface DataAttachment {
  readonly capability: DataCapability
  refs: number
}

const attachments = new WeakMap<GritosClient, DataAttachment>()

/** Wakes the capability store after an attach (or a failed one). */
const DATA_NOTIFIER = createStoreNotifier()

/**
 * Attaches (or reuses) the shared capability for one client. Returns the
 * handle, or `null` when the attach failed (`client_destroyed` — the host
 * destroyed its own client — or `module_already_attached` — the host
 * attached `withData` by hand): the failure is reported on the console,
 * the hook degrades to a null capability and never takes the tree down
 * from inside an effect.
 */
function acquireDataCapability(client: GritosClient): DataCapability | null {
  const existing = attachments.get(client)
  if (existing !== undefined) return existing.capability
  try {
    const extended = withData(client)
    const entry: DataAttachment = { capability: extended.data, refs: 0 }
    attachments.set(client, entry)
    return entry.capability
  } catch (error: unknown) {
    console.error('[gritos] useGritosData could not attach the data capability:', error)
    return null
  }
}

/** The return shape of `useGritosData` (see the hook's JSDoc). */
export interface UseGritosDataResult {
  /**
   * Sends one ephemeral frame on this room under this topic (the
   * capability's `sendData` passthrough): `true` accepted, `false`
   * dropped safely (the structured reason lands in `error`). Throws when
   * the provider has no client yet.
   */
  send(
    payload: ClientAppDataPayload | Uint8Array,
    options?: { readonly to?: string },
  ): boolean
  /** The most recent received frame for THIS room+topic, or `null`. */
  readonly lastEvent: ClientAppDataEvent | null
  /** The most recent send rejection for THIS room, or `null`. */
  readonly error: ClientAppDataError | null
  /**
   * The SHARED attached capability (null while the provider has no client
   * or the attach failed): the escape hatch for other topics/rooms and for
   * high-frequency `onData` subscriptions that bypass `lastEvent`.
   */
  readonly data: DataCapability | null
}

/**
 * The app-data companion hook (see the module docblock). `topic` is
 * validated at subscribe time by the capability — a malformed topic is a
 * programming error: the hook reports it on the console and degrades to an
 * inert subscription rather than crashing the tree from inside an effect.
 */
export function useGritosData(roomId: string, topic: string): UseGritosDataResult {
  const client = useClientOrNull()

  // The shared capability as a store snapshot (the attach effect below is
  // the writer; the notifier is the change signal).
  const subscribe = useCallback((onChange: () => void) => {
    if (client === null) return () => {}
    return DATA_NOTIFIER.subscribe(client, onChange)
  }, [client])
  const getSnapshot = useCallback((): DataCapability | null => {
    if (client === null) return null
    return attachments.get(client)?.capability ?? null
  }, [client])
  const data = useSyncExternalStore(subscribe, getSnapshot, (): DataCapability | null => null)

  useEffect(() => {
    if (client === null) return
    acquireDataCapability(client)
    // Wake the store whatever the outcome: the snapshot (handle or null)
    // is authoritative.
    DATA_NOTIFIER.notify(client)
  }, [client])

  // The transient frame, keyed by room+topic (a scope change invalidates
  // the stale entry without a synchronous reset).
  const scopeKey = `${roomId}|${topic}`
  const [lastEntry, setLastEntry] = useState<{ key: string; event: ClientAppDataEvent } | null>(null)
  const lastEvent = lastEntry !== null && lastEntry.key === scopeKey ? lastEntry.event : null
  const [errorEntry, setErrorEntry] = useState<{ key: string; error: ClientAppDataError } | null>(null)
  const error = errorEntry !== null && errorEntry.key === scopeKey ? errorEntry.error : null

  useEffect(() => {
    if (data === null) return
    let live = true
    let offData: (() => void) | null = null
    try {
      offData = data.onData(roomId, topic, (event) => {
        if (live) setLastEntry({ key: scopeKey, event })
      })
    } catch (cause: unknown) {
      // The capability's subscribe-time validation (invalid topic): a
      // programming error reported loudly, never a crashed tree.
      console.error(`[gritos] useGritosData('${roomId}', '${topic}') subscription refused:`, cause)
      return
    }
    const offError = data.on('error', (payload) => {
      if (!live) return
      if (payload.roomId !== undefined && payload.roomId !== roomId) return
      if (payload.topic !== undefined && payload.topic !== topic) return
      setErrorEntry({ key: scopeKey, error: payload })
    })
    return () => {
      live = false
      offData?.()
      offError()
    }
  }, [data, roomId, topic, scopeKey])

  const send = useCallback(
    (payload: ClientAppDataPayload | Uint8Array, options?: { readonly to?: string }): boolean => {
      if (data === null) {
        throw new Error('useGritosData().send() ran before the provider had a client')
      }
      return data.sendData(roomId, topic, payload, options)
    },
    [data, roomId, topic],
  )

  return { send, lastEvent, error, data }
}
