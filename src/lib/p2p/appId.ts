/**
 * Issue #90 — the Trystero appId (§9.4) is the peer-discovery namespace:
 * peers built/configured with different appIds connect to their relays
 * normally and then never see each other, so the value must be explicit.
 * Since issue #432 the value is a RUNTIME configuration input: the SPA
 * bootstrap passes the build-environment variable
 * (`VITE_TRYSTERO_APP_ID`) explicitly when it configures the engine
 * (src/bootstrap — the only layer that reads the build environment), while
 * SDK consumers pass `config.appId` in their runtime `GritosConfig`. The
 * engine (this module's caller, the room manager) resolves the value from
 * the runtime config registry per join — never from the build environment.
 *
 * A missing or blank value is a hard error, never a silent fallback: peers
 * configured with different appIds cannot find each other, so a quiet
 * default would fork the swarm with no visible signal. Resolution happens
 * per join (not at configuration time) so a host that configures no appId
 * surfaces the failure through the normal join-error path instead of at
 * bind.
 */

import { CoreError } from '../core/contract'

/**
 * Issue #431 — the failure carries the STRUCTURED code (`missing_app_id`)
 * on the contract's `CoreError` base; the message stays the plain-English
 * configuration guidance (a developer-facing configuration error, not UI
 * copy — there is no locale to resolve it into).
 */
export class MissingAppIdError extends CoreError {
  constructor() {
    super('missing_app_id')
    this.name = 'MissingAppIdError'
    this.message =
      'No Trystero appId configured: set VITE_TRYSTERO_APP_ID in .env (SPA builds — see .env.example) or pass appId in the runtime GritosConfig (SDK hosts).'
  }
}

/** §9.4 — resolve the configured Trystero appId, failing fast when absent. */
export function resolveTrysteroAppId(appId?: string | null): string {
  if (typeof appId !== 'string' || appId.trim() === '') throw new MissingAppIdError()
  return appId.trim()
}
