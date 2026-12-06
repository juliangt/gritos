import { abortAllRooms, clearTransportIdentity, resetSessionIdentity } from './p2p/roomManager'
import { abortAllManualDms } from './p2p/manualDmManager'
import { abortSignalChannel } from './p2p/signalChannel'
import { abortAllFileTransfers } from './p2p/fileTransfer'
import { clearDmKeyCache } from './crypto/dm'
import { IDENTITY_STORAGE_KEY } from './crypto/identity'
import { wipeKeyVault } from './crypto/keyVault'
import { ROOMS_STORAGE_KEY } from './recentRooms'
import { TOFU_STORAGE_KEY } from './tofu'
import { INITIAL_APP_STATE, useAppStore } from '../stores/useAppStore'
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  useSettingsStore,
} from '../stores/useSettingsStore'
import { DEFAULT_UI, UI_STORAGE_KEY, useUiStore } from '../stores/useUiStore'

/**
 * Panic button — spec RF-08. One call leaves nothing behind: every WebRTC
 * connection is aborted, the FIVE documented `gritos:*` localStorage keys
 * (spec §8.2) are removed — plus any other `gritos:*` key defensively — the
 * IndexedDB key vault holding the identity-wrapping key is cleared
 * (issue #24), the transport identity Trystero may persist in IndexedDB is
 * cleared too (issue #154), in-memory stores return to their initial state
 * and the app reloads into a clean onboarding.
 *
 * Store resets run BEFORE the storage wipe: the persisted stores rewrite
 * their keys on every state change, so clearing last is what leaves the
 * localStorage genuinely empty.
 */

/**
 * Issue #154 — the hard deadline the two IndexedDB clears (key vault +
 * transport identity) get before the reload fires: completion is guaranteed
 * IN PRACTICE (both clears are single-record IDB transactions that settle in
 * milliseconds) but can never hang the wipe — a wedged IndexedDB still
 * reloads into a session that re-derives or re-creates everything fresh.
 */
const DEFAULT_WIPE_DEADLINE_MS = 1500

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
   * deadline path without waiting for the real budget.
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
  // 1. Abort every WebRTC connection and drop the session identity.
  abortAllRooms()
  // Issue #97 (spec §12.2) — manual engines die in the same stroke: the
  // wizard flow and every live trackerless channel are ephemeral state.
  abortAllManualDms()
  // Issue #105 (spec §12.5) — the signal swarm leaves in the same stroke:
  // presence, knock budgets, pending acks and the swarm's maps are all
  // in-memory state that must not survive the wipe (the settings reset
  // below would also trip the module subscription; this is deterministic).
  abortSignalChannel()
  // Issue #103 (spec §12.4) — every blob URL is revoked and the transfer
  // maps are dropped: nothing about a file survives the wipe.
  abortAllFileTransfers()
  resetSessionIdentity()
  clearDmKeyCache()

  // 2. In-memory stores back to their initial state. The persisted stores
  //    re-write their keys on setState — hence the wipe below comes last.
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS } })
  useUiStore.setState({ sidebarCollapsed: DEFAULT_UI.sidebarCollapsed })

  // 3. localStorage: the documented keys plus any other gritos:* remnant.
  clearGritosStorage()

  // 3b. The IndexedDB wipes (issues #24 and #154): the AES key that wraps
  //     the private identity JWK, plus the transport signing key Trystero
  //     may persist for the appId (earlier builds pinned `identity:
  //     'local'`, which created `trystero_identity_v1`). Awaited — the
  //     reload below must not race the storage clear — under a SHORT HARD
  //     deadline: both clears resolve (never reject) and no-op where
  //     IndexedDB does not exist, but a wedged database must not hang the
  //     page. When the deadline wins, the reload lands in a session that
  //     recreates everything fresh; the stale records are then best-effort
  //     orphans (cleared by the browser's site-data clearing, or by the
  //     Privacy-tab reset control / the next panic).
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      Promise.all([wipeKeyVault(), clearTransportIdentity()]),
      new Promise<void>((resolve) => {
        deadlineTimer = setTimeout(resolve, options.wipeDeadlineMs ?? DEFAULT_WIPE_DEADLINE_MS)
      }),
    ])
  } finally {
    if (deadlineTimer !== null) clearTimeout(deadlineTimer)
  }

  // 4. Reload into the clean first-visit onboarding.
  if (options.reload !== false) {
    window.location.reload()
  }
}
