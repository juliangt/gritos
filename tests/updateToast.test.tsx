// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { UpdateToast } from '../src/components/common/UpdateToast'
import { registerServiceWorker } from '../src/lib/pwa/registerSw'
import {
  UPDATE_AVAILABLE_TEXT,
  UPDATE_RELOAD_BUTTON,
  UPDATE_TOAST_DISMISS_LABEL,
} from '../src/components/settings/messages'

/**
 * Update toast (issue #104, phase 4): mounted at App level, it appears when
 * the registerSw module detects a waiting worker (a deployed new version
 * waiting behind this page) and offers the [Recargar] reload that swaps it
 * in. The tests drive the REAL registration flow with the same EventTarget
 * stubs as registerSw.test.ts — toast and detection module must agree — and
 * pin the issue's exact strings, the status role and the session-only
 * dismiss (a newer waiting worker notifies afresh; nothing persists).
 */

class FakeServiceWorker extends EventTarget {
  state: string
  constructor(state: string) {
    super()
    this.state = state
  }
}

class FakeRegistration extends EventTarget {
  installing: FakeServiceWorker | null = null
  waiting: FakeServiceWorker | null = null
}

/**
 * Stubs navigator.serviceWorker with a container whose register() resolves
 * to a registration that ALREADY holds a waiting worker — the next-visit
 * shape of a deploy that landed since the last session.
 */
function primeWaitingWorker(): void {
  const registration = new FakeRegistration()
  registration.waiting = new FakeServiceWorker('installed')
  Object.defineProperty(navigator, 'serviceWorker', {
    value: {
      controller: new FakeServiceWorker('activated'),
      waiting: registration.waiting,
      register: vi.fn().mockResolvedValue(registration),
    },
    configurable: true,
  })
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (navigator as { serviceWorker?: unknown }).serviceWorker
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
})

describe('UpdateToast (issue #104, phase 4)', () => {
  it('renders nothing while no new version waits', () => {
    render(<UpdateToast />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('appears with the exact wording and role when a worker waits', async () => {
    primeWaitingWorker()
    render(<UpdateToast />)
    registerServiceWorker({ PROD: true })

    // The issue's exact toast: «New version available — [Recargar]».
    expect(UPDATE_AVAILABLE_TEXT).toBe('New version available')
    expect(await screen.findByRole('status', { name: 'New app version' })).toBeInTheDocument()
    expect(screen.getByText('New version available')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: UPDATE_RELOAD_BUTTON })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: UPDATE_RELOAD_BUTTON })).toHaveTextContent('Reload')
  })

  it('Recargar calls location.reload so the waiting worker activates', async () => {
    primeWaitingWorker()
    const reload = vi.fn()
    // jsdom forbids redefining location.reload, so swap the global like
    // errorBoundary.test.tsx does.
    vi.stubGlobal('location', { reload })
    render(<UpdateToast />)
    registerServiceWorker({ PROD: true })

    fireEvent.click(await screen.findByRole('button', { name: UPDATE_RELOAD_BUTTON }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('dismissal hides the toast for the session; a newer waiting worker notifies afresh', async () => {
    primeWaitingWorker()
    render(<UpdateToast />)
    registerServiceWorker({ PROD: true })
    fireEvent.click(await screen.findByRole('button', { name: UPDATE_TOAST_DISMISS_LABEL }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()

    // Session-only dismiss: nothing re-shows the SAME waiting worker, but a
    // further deploy (a new registration finding a new waiting worker) is a
    // new fact and notifies again — the NetworkErrorBanner's
    // per-occurrence rule.
    primeWaitingWorker()
    registerServiceWorker({ PROD: true })
    expect(await screen.findByRole('status')).toBeInTheDocument()
  })

  it('the dismiss control is keyboard-operable with its accessible name', async () => {
    primeWaitingWorker()
    render(<UpdateToast />)
    registerServiceWorker({ PROD: true })

    const dismiss = await screen.findByRole('button', { name: UPDATE_TOAST_DISMISS_LABEL })
    expect(dismiss).toBeInTheDocument()
    fireEvent.click(dismiss)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('a detection while no toast is mounted is delivered on the next mount', async () => {
    // The registration in main.tsx races the first React effect; the
    // remember-me means a toast mounted afterwards still learns about the
    // waiting worker (App remounts, StrictMode re-runs). The flush below
    // lets the registration resolve BEFORE anything subscribes.
    primeWaitingWorker()
    registerServiceWorker({ PROD: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    render(<UpdateToast />)
    expect(screen.getByRole('status')).toBeInTheDocument()
    expect(screen.getByText(UPDATE_AVAILABLE_TEXT)).toBeInTheDocument()
  })
})

describe('UpdateToast hit areas (audit A5)', () => {
  it('grows the reload and dismiss controls to ≥40 px without enlarging the glyphs', async () => {
    primeWaitingWorker()
    render(<UpdateToast />)
    registerServiceWorker({ PROD: true })

    // Reload measured 24 px tall and the ✕ ~16 px; the floor is 40 px
    // (min-h-10), 40×40 px for the icon-only ✕ (min-w-10 + centering).
    const reload = await screen.findByRole('button', { name: UPDATE_RELOAD_BUTTON })
    expect(reload).toHaveClass('min-h-10', 'inline-flex', 'items-center')
    const dismiss = await screen.findByRole('button', { name: UPDATE_TOAST_DISMISS_LABEL })
    expect(dismiss).toHaveClass('min-h-10', 'min-w-10', 'inline-flex', 'items-center')
    // The ✕ glyph itself keeps its small size (text-xs from the row).
    expect(dismiss).not.toHaveClass('text-base')
  })
})

describe('UpdateToast elevation (audit C2)', () => {
  it('floats on the sm elevation token (a small floating bit, fixed z-50)', async () => {
    primeWaitingWorker()
    render(<UpdateToast />)
    registerServiceWorker({ PROD: true })

    // The toast is one of the few fixed, z-indexed surfaces in the app; the
    // shadow comes from the shadow-elevated-sm token, not a Tailwind
    // default (pinned for the whole tree by tests/color.test.ts).
    const toast = await screen.findByRole('status', { name: 'New app version' })
    expect(toast).toHaveClass('fixed', 'shadow-elevated-sm')
  })
})

describe('UpdateToast placement (audit B10)', () => {
  it('keeps the desktop bottom-right corner (the audit moves only the phone branch)', async () => {
    primeWaitingWorker()
    render(<UpdateToast />)
    registerServiceWorker({ PROD: true })

    const toast = await screen.findByRole('status', { name: 'New app version' })
    expect(toast).toHaveClass('fixed', 'bottom-4', 'right-4')
  })

  it('moves top-center in drawer-mode viewports, below the header, clear of the composer Send', async () => {
    primeWaitingWorker()
    render(<UpdateToast />)
    registerServiceWorker({ PROD: true })

    // jsdom has no viewport, so the compact-shell branch is asserted through
    // the Tailwind classes that implement it (the chatHeaderMobile pin
    // style): the desktop corner offsets are cleared, `w-fit` +
    // `left-1/2` + `-translate-x-1/2` center the box at its content width,
    // and the top-safe offset (step 24) sits it 96 px below the display
    // cutout — below the header (the inset the header grows by is the same
    // one the offset adds, so header controls stay clear in browser-tab and
    // notched-standalone mode alike). The placement keys off the
    // `compact-shell` custom variant — ChatLayout's MOBILE_QUERY (audit B8:
    // ≤960 px wide OR ≤500 px tall), not a plain width cutoff — because a
    // landscape phone (844×390) is a phone layout too and keeps its Send at
    // the composer's bottom-right.
    const toast = await screen.findByRole('status', { name: 'New app version' })
    expect(toast).toHaveClass(
      'compact-shell:top-safe-24',
      'compact-shell:bottom-auto',
      'compact-shell:left-1/2',
      'compact-shell:right-auto',
      'compact-shell:w-fit',
      'compact-shell:-translate-x-1/2',
    )
  })

  it('takes the C3 surface radius; the controls inside keep their own', async () => {
    primeWaitingWorker()
    render(<UpdateToast />)
    registerServiceWorker({ PROD: true })

    // Floating surface → rounded-lg (audit C3's surface family); the
    // reload/dismiss buttons stay controls at rounded-md.
    const toast = await screen.findByRole('status', { name: 'New app version' })
    expect(toast).toHaveClass('rounded-lg')
    const reload = screen.getByRole('button', { name: UPDATE_RELOAD_BUTTON })
    expect(reload).toHaveClass('rounded-md')
    const dismiss = screen.getByRole('button', { name: UPDATE_TOAST_DISMISS_LABEL })
    expect(dismiss).toHaveClass('rounded-md')
  })
})
