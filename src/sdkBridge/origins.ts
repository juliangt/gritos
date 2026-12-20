/**
 * Issue #440 — the origin allow-list shared by both ends of the sandboxed
 * iframe bridge (`host.ts` and `iframe.ts`).
 *
 * THE RULE the whole bridge stands on: an inbound frame is accepted only
 * when `event.origin` EXACTLY equals one of the configured origins, and an
 * outbound frame is posted ONLY to an allow-listed origin as the
 * `targetOrigin` — the wildcard `"*"` is structurally impossible:
 *
 * - a `"*"` (or blank/path-bearing junk) entry makes the CONSTRUCTOR throw
 *   — a misconfigured bridge fails loudly at setup instead of silently
 *   widening itself at runtime;
 * - normalization pins each entry to origin shape (`scheme://host[:port]`,
 *   lowercased host, no path/search/hash/credentials), so the exact-match
 *   comparison against `event.origin` cannot be fooled by spelling games.
 *
 * `event.origin` is set by the browser and is not spoofable across
 * origins; the allow-list turns "which origins may talk to me" into a
 * pure configuration decision the embedder owns. The origins should be
 * exact (scheme AND port included): `https://chat.example` and
 * `https://chat.example:8443` are different origins.
 */

/** One validated allow-list entry: an exact `scheme://host[:port]` origin string. */
export type BridgeOrigin = string

/**
 * Normalizes and validates an origin allow-list. Throws (a programmer
 * error, not a runtime condition) when the list is empty, contains the
 * wildcard `"*"`, or contains anything that is not an exact origin URL —
 * no scheme, a path/search/hash, credentials, or whitespace.
 *
 * Entries are returned lowercased-hygienic (scheme + host lowercased, the
 * way `event.origin` is spelled by browsers) and in configuration order.
 */
export function normalizeBridgeOrigins(raw: readonly string[]): BridgeOrigin[] {
  if (raw.length === 0) {
    throw new Error('[gritos-bridge] the origin allow-list must not be empty')
  }
  const normalized: BridgeOrigin[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry.trim() !== entry || entry === '') {
      throw new Error(`[gritos-bridge] invalid origin allow-list entry: ${JSON.stringify(entry)}`)
    }
    if (entry === '*') {
      throw new Error(
        '[gritos-bridge] the wildcard origin "*" is forbidden: configure the exact origins',
      )
    }
    let parsed: URL
    try {
      parsed = new URL(entry)
    } catch {
      throw new Error(`[gritos-bridge] invalid origin allow-list entry: ${JSON.stringify(entry)}`)
    }
    if (
      parsed.username !== '' ||
      parsed.password !== '' ||
      (parsed.pathname !== '/' && parsed.pathname !== '') ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      throw new Error(
        `[gritos-bridge] allow-list entries must be bare origins (scheme://host[:port]), got: ${JSON.stringify(entry)}`,
      )
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(
        `[gritos-bridge] allow-list entries must be http(s) origins, got: ${JSON.stringify(entry)}`,
      )
    }
    const origin = parsed.origin
    if (!normalized.includes(origin)) normalized.push(origin)
  }
  return normalized
}

/** Exact-match check: is `origin` one of the allowed origins? */
export function isOriginAllowed(origin: unknown, allowed: readonly BridgeOrigin[]): boolean {
  return typeof origin === 'string' && allowed.includes(origin)
}
