// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import { AppearanceTab } from '../src/components/settings/AppearanceTab'
import {
  promptInstall,
  resetInstallPromptForTests,
  useInstallPrompt,
} from '../src/hooks/useInstallPrompt'
import { setLocale } from '../src/i18n/index'
import { en } from '../src/i18n/en'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Audit J3 (P3) — the in-app install affordance (umbrella #166): the
 * `beforeinstallprompt` capture (preventDefault + stash), the appearance of
 * the Settings → Appearance «Install app» entry ONLY while the offer is
 * live, and the two ways the offer dies for the session — the prompt's
 * resolution (accepted or dismissed, `promptInstall`) and the
 * `appinstalled` event. The hook module attaches its window listeners at
 * import (so a real page never misses the early event); the per-file module
 * isolation gives this suite a fresh store, and
 * `resetInstallPromptForTests` clears the stash between tests.
 */

type InstallOutcome = 'accepted' | 'dismissed'

/** A dispatchable stand-in for the BeforeInstallPromptEvent (the structural
 * type of hooks/useInstallPrompt, the registerSw test-stub pattern). */
class FakeInstallEvent extends Event {
  readonly outcome: InstallOutcome
  readonly rejects: boolean
  readonly promptFn = vi.fn(async () => {})

  constructor(outcome: InstallOutcome = 'accepted', options: { rejects?: boolean } = {}) {
    super('beforeinstallprompt', { cancelable: true })
    this.outcome = outcome
    this.rejects = options.rejects ?? false
  }

  prompt(): Promise<void> {
    if (this.rejects) return Promise.reject(new Error('no gesture'))
    return this.promptFn()
  }

  get userChoice(): Promise<{ outcome: InstallOutcome }> {
    return Promise.resolve({ outcome: this.outcome })
  }
}

function dispatchInstallPrompt(
  outcome?: InstallOutcome,
  options?: { rejects?: boolean },
): FakeInstallEvent {
  const event = new FakeInstallEvent(outcome, options)
  act(() => {
    window.dispatchEvent(event)
  })
  return event
}

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  resetInstallPromptForTests()
})

afterEach(() => {
  cleanup()
  resetInstallPromptForTests()
  vi.restoreAllMocks()
  setLocale('en')
  useSettingsStore.getState().resetSettings()
  localStorage.clear()
})

describe('useInstallPrompt hook (audit J3)', () => {
  it('starts with nothing installable and promptInstall is a safe no-op', async () => {
    const { result } = renderHook(() => useInstallPrompt())
    expect(result.current.canInstall).toBe(false)

    await expect(promptInstall()).resolves.toBeUndefined()
    expect(result.current.canInstall).toBe(false)
  })

  it('captures beforeinstallprompt: prevents the browser banner and exposes canInstall', () => {
    const { result } = renderHook(() => useInstallPrompt())
    const preventDefault = vi.spyOn(Event.prototype, 'preventDefault')

    const event = dispatchInstallPrompt()

    // The browser's own mini-infobar stays suppressed — preventDefault ran
    // (jsdom mirrors it in defaultPrevented) exactly once, for this event...
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
    // ...and the in-app offer turns on.
    expect(result.current.canInstall).toBe(true)
  })

  it('appinstalled clears the captured offer (the app is installed — offer moot)', () => {
    const { result } = renderHook(() => useInstallPrompt())
    dispatchInstallPrompt()
    expect(result.current.canInstall).toBe(true)

    act(() => {
      window.dispatchEvent(new Event('appinstalled'))
    })
    expect(result.current.canInstall).toBe(false)
  })

  it('promptInstall triggers the native prompt and clears the offer on acceptance', async () => {
    const { result } = renderHook(() => useInstallPrompt())
    const event = dispatchInstallPrompt('accepted')

    await act(async () => {
      await promptInstall()
    })

    expect(event.promptFn).toHaveBeenCalledTimes(1)
    expect(result.current.canInstall).toBe(false)
    // The late appinstalled of a real acceptance is a harmless no-op.
    act(() => {
      window.dispatchEvent(new Event('appinstalled'))
    })
    expect(result.current.canInstall).toBe(false)
  })

  it('a dismissed choice hides the offer just the same — no re-prompt nagging', async () => {
    const { result } = renderHook(() => useInstallPrompt())
    const event = dispatchInstallPrompt('dismissed')

    await act(async () => {
      await promptInstall()
    })

    expect(event.promptFn).toHaveBeenCalledTimes(1)
    expect(result.current.canInstall).toBe(false)
  })

  it('a rejected prompt() also clears the offer (the stashed event is spent)', async () => {
    const { result } = renderHook(() => useInstallPrompt())
    dispatchInstallPrompt('accepted', { rejects: true })
    expect(result.current.canInstall).toBe(true)

    await act(async () => {
      await promptInstall()
    })
    expect(result.current.canInstall).toBe(false)
  })
})

describe('Appearance tab — Install app entry (audit J3)', () => {
  const ACTION = en['settings.installApp']
  const HINT = en['settings.installAppHint']

  it('renders nothing without the browser offer (the default in every other suite)', () => {
    render(<AppearanceTab />)
    expect(screen.queryByRole('button', { name: ACTION })).not.toBeInTheDocument()
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
  })

  it('appears only while the offer is live: hint above a ghost action', () => {
    render(<AppearanceTab />)
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()

    dispatchInstallPrompt()
    expect(screen.getByText(HINT)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: ACTION })).toBeInTheDocument()
    // The C4 ghost variant: transparent, no accent fill.
    expect(screen.getByRole('button', { name: ACTION })).not.toHaveClass('bg-accent')

    // The offer dying hides the whole section again (appinstalled here).
    act(() => {
      window.dispatchEvent(new Event('appinstalled'))
    })
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: ACTION })).not.toBeInTheDocument()
  })

  it('the entry sits last in the tab, after the sidebar toggle section', () => {
    render(<AppearanceTab />)
    dispatchInstallPrompt()

    // The tab root's last block is the install section; the collapse toggle
    // (the previous last block) precedes it.
    const tabRoot = screen.getByText(HINT).parentElement
    expect(tabRoot?.nextElementSibling).toBeNull()
    expect(tabRoot?.previousElementSibling?.textContent).toContain(
      en['settings.collapseSidebarLabel'],
    )
  })

  it('clicking Install app triggers the native prompt and then hides the entry', async () => {
    render(<AppearanceTab />)
    const event = dispatchInstallPrompt()
    const button = screen.getByRole('button', { name: ACTION })

    fireEvent.click(button)
    // prompt() fired synchronously with the click (the user gesture)...
    expect(event.promptFn).toHaveBeenCalledTimes(1)
    // ...and the entry disappears once the choice resolves.
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: ACTION })).not.toBeInTheDocument(),
    )
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
  })

  it('resolves through `t`: the Spanish tab shows the tuteo wording in place', () => {
    setLocale('es')
    render(<AppearanceTab />)
    dispatchInstallPrompt()

    expect(screen.getByRole('button', { name: 'Instalar la app' })).toBeInTheDocument()
    expect(
      screen.getByText('Se abre en su propia ventana y con su propio icono, como una app nativa.'),
    ).toBeInTheDocument()
  })
})
