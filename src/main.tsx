import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/common/ErrorBoundary.tsx'
import { registerServiceWorker } from './lib/pwa/registerSw.ts'
// Issue #105 (spec §12.5) — the signal-channel manager stays imported for
// its module graph (the engine module the global-DM toggle drives); the
// module-load store wiring it used to perform lives in the bootstrap below.
import './lib/p2p/signalChannel.ts'
// Issue #431 — bind the SPA to the decoupled P2P core BEFORE any render:
// the engine reads host state through the CoreStateAdapter and writes it
// back as typed CoreEvents (the sink over the global stores). The bind is
// the replacement for every module-load seam→store wiring the engine used
// to own (settings subscriptions, net-watch listeners, signal-swarm boot).
import { bindGritosCore } from './bootstrap/bindGritosCore.ts'

bindGritosCore()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

// Offline app shell (issue #104, phase 2): production + secure contexts
// only, failures swallowed — see registerSw.ts. Fire-and-forget after the
// first paint: the app must boot with or without the worker. The update
// toast (phase 4) subscribes separately via onUpdateReady() from the
// mounted App, so this call needs no callback wiring here.
registerServiceWorker()
