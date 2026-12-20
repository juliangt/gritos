/**
 * Issue #431 — the suite-wide core binding. The decoupled P2P engine reads
 * host state through the `CoreStateAdapter` and writes it back as typed
 * `CoreEvent`s; in production `main.tsx` installs the SPA adapter
 * (`bindGritosCore`) before the first render. The vitest suite replaces the
 * app boot, so every test file binds the same adapter here before its
 * imports run — the stores behave byte-identically to the pre-decoupling
 * wiring, and the store reset `resetManagerForTests` performs goes through
 * the adapter's `resetStoresForTests`.
 */
import { bindGritosCore } from '../src/bootstrap/bindGritosCore'

bindGritosCore()
