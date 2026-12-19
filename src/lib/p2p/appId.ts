/**
 * Issue #90 — the Trystero appId (§9.4) comes from the build environment
 * instead of a source literal: the appId is the peer-discovery namespace,
 * so each deployment (dev, forks, self-hosts) can isolate its swarm without
 * editing code. Set it in `.env` (see `.env.example`) or in the host's build
 * environment; Vite bakes `import.meta.env.VITE_TRYSTERO_APP_ID` into the
 * bundle at build time, so changing the value requires a rebuild.
 *
 * A missing or blank value is a hard error, never a silent fallback: peers
 * built with different appIds cannot find each other, so a quiet default
 * would fork the swarm with no visible signal. Resolution happens per join
 * (not at module load) so a misconfigured build surfaces the failure through
 * the normal join-error path instead of a blank page.
 */

import { CoreError } from '../core/contract'

/**
 * Issue #431 — the failure carries the STRUCTURED code (`missing_app_id`)
 * on the contract's `CoreError` base; the message stays the plain-English
 * build guidance it always was (a developer-facing configuration error,
 * not UI copy — there is no locale to resolve it into).
 */
export class MissingAppIdError extends CoreError {
  constructor() {
    super('missing_app_id')
    this.name = 'MissingAppIdError'
    this.message =
      'VITE_TRYSTERO_APP_ID is not defined: copy .env.example to .env (or set the variable in the build environment) and rebuild.'
  }
}

/** The subset of `import.meta.env` this module reads (kept narrow for tests). */
type Env = { readonly VITE_TRYSTERO_APP_ID?: string }

/** §9.4 — resolve the configured Trystero appId, failing fast when absent. */
export function resolveTrysteroAppId(env: Env = import.meta.env): string {
  const appId = env.VITE_TRYSTERO_APP_ID
  if (typeof appId !== 'string' || appId.trim() === '') throw new MissingAppIdError()
  return appId.trim()
}
