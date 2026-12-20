/**
 * Issue #435 — the shared infrastructure of the optional capability modules
 * (`src/lib/client/modules/{dm,files,board,calls}.ts`): the attachment
 * guardrail, the namespaced sub-emitter and the lifecycle wrapper every
 * `withX(client, opts)` capability builds on.
 *
 * THE ATTACHMENT PATTERN (the issue's "capability/plugin attachment"
 * contract):
 *
 * - `withX(client, opts)` returns the SAME client interface extended with
 *   ONE capability namespace (`client.dm`, `client.files`, `client.board`,
 *   `client.calls`). The base factory (`createGritosClient`, issue #434)
 *   imports NONE of the modules — an embedder that never imports
 *   `withX` never carries its code (intended #437 subpath mapping:
 *   `@gritos/core/dm` → `src/lib/client/modules/dm.ts`, `@gritos/core/files`
 *   → `files.ts`, `@gritos/core/board` → `board.ts`, `@gritos/core/calls`
 *   → `calls.ts`).
 * - A capability attaches ONLY to a live client: attaching after
 *   `destroy()`/`panic()` throws the structured
 *   `CoreError('client_destroyed')`; attaching the same module twice to the
 *   same client throws `CoreError('module_already_attached')` — no silent
 *   stacking of duplicate subscriptions.
 * - A capability DIES with the client: the returned object wraps
 *   `destroy()`/`panic()` so the module's teardown (engine-seam
 *   subscriptions, its own sub-emitter) runs before the underlying client
 *   tears down. The engines additionally clear their own listener
 *   registries on any teardown, so even a host that destroys the
 *   UNWRAPPED client directly leaks nothing (see each module's docblock).
 * - Every capability API call re-probes client liveness and throws the
 *   structured `client_destroyed` after a teardown — the capability is
 *   inert, never a silent no-op (the client's own strict-lifecycle rule).
 *
 * Event-surface decision (documented per module, the issue's "ride
 * `client.on` vocabulary or a namespaced sub-emitter — your call"):
 * `withDirectMessages` rides `client.on` (the engine writes the DM slice
 * through the CoreEvent sink, so the mapping lives on the base stream);
 * `withFileTransfer` / `withBoard` / `withCalls` use the namespaced
 * sub-emitter below, because those engines keep their state in
 * module-held memory maps OUTSIDE the sink by design (§12.4/§12.7/§12.8 —
 * never a store row), so there is no CoreEvent to map. Both surfaces are
 * strictly typed and fire synchronously; a consumer throw is contained
 * (reported, never propagated) exactly like the base client's dispatch.
 *
 * This module imports the client TYPES and the contract only — no engine
 * module, no SPA store, no React, no i18n.
 */

import { CoreError } from '../core/contract'
import type { GritosClient } from './types'

/**
 * Probes that `client` is still alive (its strict-lifecycle rule: every
 * method throws after `destroy()`/`panic()`), translating the raw
 * destroyed-error into the structured `CoreError('client_destroyed')` the
 * capability contract documents. The probe is a cheap state read
 * (`getRooms()`), never a network or storage operation.
 */
export function assertClientLive(client: GritosClient): void {
  try {
    client.getRooms()
  } catch {
    throw new CoreError('client_destroyed')
  }
}

/**
 * The attachment registry: one WeakSet per capability module (module-level
 * state — the client objects are the keys, so entries die with the clients
 * and a fresh client is attachable immediately).
 */
export type AttachmentRegistry = WeakSet<GritosClient>

/**
 * Creates the module's attachment registry (one per capability module).
 */
export function createAttachmentRegistry(): AttachmentRegistry {
  return new WeakSet<GritosClient>()
}

/**
 * Runs the attachment guardrail for ONE module: throws the structured
 * `client_destroyed` when the client is dead and
 * `module_already_attached` (with `module` as the structured param) when
 * this module is already attached to this client; registers the attachment
 * otherwise. Returns the release function the module's teardown calls.
 */
export function beginCapabilityAttach(
  client: GritosClient,
  module: string,
  registry: AttachmentRegistry,
): () => void {
  assertClientLive(client)
  if (registry.has(client)) {
    throw new CoreError('module_already_attached', { module })
  }
  registry.add(client)
  return () => {
    registry.delete(client)
  }
}

/**
 * A strictly typed, namespaced event emitter for ONE capability (the
 * `files.on('offer', …)` shape). Synchronous dispatch; a throwing handler
 * is contained and reported (the base client's dispatch discipline — a
 * consumer bug must never propagate into the engine's call flow);
 * `clear()` detaches everything (the module teardown's last step).
 */
export class CapabilityEvents<Events extends Record<string, unknown>> {
  private readonly handlers = new Map<keyof Events, Set<(payload: unknown) => void>>()

  /** Subscribes one handler; returns the unsubscribe function (idempotent). */
  on<K extends keyof Events & string>(event: K, handler: (payload: Events[K]) => void): () => void {
    let set = this.handlers.get(event)
    if (set === undefined) {
      set = new Set()
      this.handlers.set(event, set)
    }
    set.add(handler as (payload: unknown) => void)
    return () => {
      set.delete(handler as (payload: unknown) => void)
    }
  }

  /** Dispatches one event to its handlers (contained, synchronous). */
  emit<K extends keyof Events & string>(event: K, payload: Events[K]): void {
    const set = this.handlers.get(event)
    if (set === undefined) return
    for (const handler of [...set]) {
      try {
        handler(payload)
      } catch (error: unknown) {
        console.error(`[gritos] capability '${String(event)}' handler failed:`, error)
      }
    }
  }

  /** Detaches every subscription (the module teardown's last step). */
  clear(): void {
    this.handlers.clear()
  }
}

/**
 * The extension shape every `withX` returns: the full `GritosClient`
 * surface with the capability mounted under its namespace key. `destroy()`
 * and `panic()` are overridden to run the module teardown first — the
 * capability dies with the client.
 */
export type CapabilityClient<K extends string, C> = GritosClient & { readonly [P in K]: C }

/**
 * Builds the extended client for ONE attached capability: every base
 * method delegates to the ORIGINAL client object (the factory's closures —
 * no re-binding, no behavior change), the namespace key carries the
 * capability handle, and `destroy()`/`panic()` run `teardown()` before
 * delegating. The teardown runs exactly once (a destroyed client's
 * `destroy()` is idempotent; so is this wrapper's).
 */
export function extendClientWith<K extends string, C>(
  client: GritosClient,
  name: K,
  capability: C,
  teardown: () => void,
): CapabilityClient<K, C> {
  let detached = false
  const detachOnce = (): void => {
    if (detached) return
    detached = true
    teardown()
  }
  const extended: CapabilityClient<K, C> = {
    ...client,
    [name]: capability,
    destroy(): void {
      detachOnce()
      client.destroy()
    },
    panic(options?: { readonly wipeDeadlineMs?: number }): Promise<void> {
      detachOnce()
      return client.panic(options)
    },
  } as CapabilityClient<K, C>
  return extended
}
