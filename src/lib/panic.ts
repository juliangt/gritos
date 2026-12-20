import { INITIAL_APP_STATE, useAppStore } from '../stores/useAppStore'
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  useSettingsStore,
} from '../stores/useSettingsStore'
import { DEFAULT_UI, UI_STORAGE_KEY, useUiStore } from '../stores/useUiStore'
import { IDENTITY_STORAGE_KEY } from './crypto/identity'
import { ROOMS_STORAGE_KEY } from './recentRooms'
import { TOFU_STORAGE_KEY } from './tofu'
import { abortGritosCoreEngine, panicGritosCore } from './p2p/panicCore'

/**
 * Panic button — spec RF-08. One call leaves nothing behind: every WebRTC
 * connection is aborted, the FIVE documented `gritos:*` localStorage keys
 * (spec §8.2) are removed — plus any other `gritos:*` key defensively — the
 * IndexedDB key vault holding the identity-wrapping key is cleared
 * (issue #24), the transport identity Trystero may persist in IndexedDB is
 * cleared too (issue #154), in-memory stores return to their initial state
 * and the app reloads into a clean onboarding.
 *
 * Issue #433 — the engine half of the wipe (every swarm aborted, every
 * object URL revoked, every engine-held key/cache/registry destroyed, the
 * engine-owned persistence records wiped through the resolved persistence
 * adapter, the IndexedDB halves cleared under the hard deadline) is the
 * engine-level `panicGritosCore` (src/lib/p2p/panicCore.ts); this module
 * keeps only the SPA's own halves: the store resets, the `gritos:*`
 * namespace sweep and the reload.
 *
 * Store resets run AFTER the engine wipe and BEFORE the localStorage sweep:
 * the persisted stores rewrite their keys on every state change, so
 * clearing last is what leaves the localStorage genuinely empty.
 */

/** The five documented persistent keys of v1 (spec §8.2, incl. issue #22). */
export const PANIC_STORAGE_KEYS: readonly string[] = [
  SETTINGS_STORAGE_KEY,
  IDENTITY_STORAGE_KEY,
  ROOMS_STORAGE_KEY,
  UI_STORAGE_KEY,
  TOFU_STORAGE_KEY,
]

/**
 * Removes the five documented keys and, defensively, every other
 * `gritos:*` key. Never touches keys outside the `gritos:` namespace.
 * Returns the removed key names.
 */
export function clearGritosStorage(): string[] {
  if (typeof localStorage === 'undefined') return []
  const removed: string[] = []
  for (const key of PANIC_STORAGE_KEYS) {
    if (localStorage.getItem(key) !== null) {
      localStorage.removeItem(key)
      removed.push(key)
    }
  }
  // Defensive sweep: anything else under the app namespace (present or
  // future) must not survive the panic.
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index)
    if (key !== null && key.startsWith('gritos:')) {
      localStorage.removeItem(key)
      if (!removed.includes(key)) removed.push(key)
    }
  }
  return removed
}

export interface PanicWipeOptions {
  /** Defaults to true; tests pass false and assert the reload themselves. */
  reload?: boolean
  /**
   * Issue #154 — hard deadline (ms) for the two IndexedDB clears before the
   * reload fires. Defaults to 1500; tests pass a small value to exercise the
   * deadline path without waiting for the real budget. Forwarded to the
   * engine-level `panicGritosCore` (issue #433).
   */
  wipeDeadlineMs?: number
}

/**
 * Executes the RF-08 wipe. Asynchronous (issue #154): the two IndexedDB
 * clears are AWAITED — under a hard deadline — before the reload, so the
 * storage wipe is guaranteed to have completed while the document still
 * exists. Everything before the deadline race stays synchronous.
 */
export async function panicWipe(options: PanicWipeOptions = {}): Promise<void> {
  // 1. The ENGINE half, SYNCHRONOUS phase (issue #433): every swarm aborted
  //    (rooms, signal, manual DMs), every object URL revoked, the
  //    destroy-grade sweep of every engine-held key/cache/registry (identity
  //    + ephemeral keys, DM key caches, stats, boards, calls, the net-watch
  //    listeners) and the engine-owned persistence records wiped through the
  //    resolved adapter. The old inline sequence's discipline stands:
  //    everything before the deadline race stays synchronous.
  abortGritosCoreEngine()

  // 2. In-memory stores back to their initial state (the host's half of the
  //    wipe — message feeds, DM channels, the session profile). The
  //    persisted stores re-write their keys on setState — hence the
  //    localStorage sweep below comes last.
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS } })
  useUiStore.setState({ sidebarCollapsed: DEFAULT_UI.sidebarCollapsed })

  // 3. localStorage: the documented keys plus any other gritos:* remnant.
  clearGritosStorage()

  // 4. The awaited tail (issue #433 seam): the sync phase re-runs
  //    idempotently, then — persisted modes only — the two IndexedDB clears
  //    under the hard deadline: the reload below must not race the storage
  //    clear, but a wedged database must not hang the page. When the
  //    deadline wins, the reload lands in a session that recreates
  //    everything fresh; the stale records are then best-effort orphans
  //    (cleared by the browser's site-data clearing, or by the Privacy-tab
  //    reset control / the next panic). Ephemeral mode skips IndexedDB
  //    entirely.
  await panicGritosCore({ wipeDeadlineMs: options.wipeDeadlineMs })

  // 5. Reload into the clean first-visit onboarding.
  if (options.reload !== false) {
    window.location.reload()
  }
}
