// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { BuildStamp } from '../src/components/common/BuildStamp'
import { Sidebar } from '../src/components/sidebar/Sidebar'
import type { BuildInfo } from '../src/lib/buildInfo'
import { setLocale } from '../src/i18n/index'
import { resetManagerForTests, setJoinRoomFactory } from '../src/lib/p2p/roomManager'
import { useAppStore, INITIAL_APP_STATE } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #384 — the build stamp. Pins the component's render contract
 * against stubbed `__GRITOS_BUILD_INFO__` fixtures (the baked define makes
 * the real value machine-dependent, so every test here stubs the global —
 * readBuildInfo reads at render time, which is exactly why):
 *
 *  1. the tagged shape renders `version · sha7` with the FULL sha only in
 *     the title tooltip (never visible text);
 *  2. a null version still shows the commit (never an "unknown" row);
 *  3. both null renders NOTHING — the measured-honesty rule;
 *  4. a short-or-absent commit adds no redundant tooltip;
 *  5. explicit props override the baked facts (how other suites pin
 *     renderings without globals);
 *  6. the sidebar identity footer renders the stamp beneath the nickname
 *     row (the shell's bottom-left corner), and still renders when the
 *     stamp unmounts.
 */

const SHA = 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7'
const TAGGED: BuildInfo = { version: 'v1.1.6', commit: SHA }

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  useUiStore.setState({ sidebarCollapsed: false, settingsOpen: false })
  installFakeTrystero()
})

afterEach(() => {
  cleanup()
  setLocale('en')
  resetManagerForTests()
  setJoinRoomFactory(null)
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('BuildStamp (issue #384)', () => {
  it('renders the version and the 7-char commit, full sha only in the tooltip', () => {
    vi.stubGlobal('__GRITOS_BUILD_INFO__', TAGGED)
    const { container } = render(<BuildStamp />)

    const stamp = container.firstElementChild as HTMLElement
    expect(stamp.tagName).toBe('P')
    expect(stamp).toHaveTextContent('v1.1.6')
    expect(stamp).toHaveTextContent('fa7a197')
    // The full sha never renders as visible text — the tooltip carries it.
    expect(stamp).not.toHaveTextContent(SHA)
    expect(stamp).toHaveAttribute('title', `v1.1.6 · ${SHA}`)
  })

  it('renders the commit alone when no version exists — never an unknown row', () => {
    vi.stubGlobal('__GRITOS_BUILD_INFO__', { version: null, commit: SHA } satisfies BuildInfo)
    render(<BuildStamp />)

    expect(screen.getByText('fa7a197')).toBeInTheDocument()
    expect(screen.queryByText(/v1\.1\.6/)).not.toBeInTheDocument()
  })

  it('renders nothing when the build had no git facts', () => {
    vi.stubGlobal('__GRITOS_BUILD_INFO__', { version: null, commit: null } satisfies BuildInfo)
    const { container } = render(<BuildStamp />)

    expect(container).toBeEmptyDOMElement()
  })

  it('adds no redundant tooltip when the commit is short or absent', () => {
    vi.stubGlobal(
      '__GRITOS_BUILD_INFO__',
      { version: 'v1.1.6', commit: '91e09ad' } satisfies BuildInfo,
    )
    const { container, rerender } = render(<BuildStamp />)
    expect(container.firstElementChild).not.toHaveAttribute('title')

    vi.stubGlobal('__GRITOS_BUILD_INFO__', { version: 'v1.1.6', commit: null } satisfies BuildInfo)
    rerender(<BuildStamp />)
    expect(container.firstElementChild).not.toHaveAttribute('title')
    expect(container.firstElementChild).toHaveTextContent('v1.1.6')
  })

  it('lets explicit props override the baked facts', () => {
    render(<BuildStamp version="v9.9.9-rc" commit="abc1234def" />)

    // The stamp's parts are bare text nodes (version · short-commit), so
    // the element is addressed through its unique tooltip title.
    const stamp = screen.getByTitle('v9.9.9-rc · abc1234def')
    expect(stamp).toHaveTextContent('v9.9.9-rc')
    expect(stamp).toHaveTextContent('abc1234')
    expect(stamp).not.toHaveTextContent('abc1234def')
  })
})

describe('BuildStamp in the sidebar footer (issue #384)', () => {
  const OWN_FP = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'

  function seedIdentity(): void {
    useAppStore.getState().setIdentity({
      nickname: 'zorro-bravo',
      fingerprint: OWN_FP,
      createdAt: 1_700_000_000_000,
    })
  }

  it('renders the stamp beneath the nickname row as plain text', () => {
    seedIdentity()
    vi.stubGlobal('__GRITOS_BUILD_INFO__', TAGGED)
    render(<Sidebar />)

    expect(screen.getByText('zorro-bravo')).toBeInTheDocument()
    // The stamp's parts are bare text nodes, so the element is addressed
    // through its unique tooltip title.
    const stamp = screen.getByTitle(`v1.1.6 · ${SHA}`)
    expect(stamp).toHaveTextContent('v1.1.6')
    expect(stamp).toHaveTextContent('fa7a197')
    // Plain text: no button/link semantics in the footer's second row.
    expect(stamp.closest('button')).toBeNull()
    expect(stamp.closest('a')).toBeNull()
  })

  it('keeps the footer intact when the stamp unmounts', () => {
    seedIdentity()
    vi.stubGlobal('__GRITOS_BUILD_INFO__', { version: null, commit: null } satisfies BuildInfo)
    render(<Sidebar />)

    expect(screen.getByText('zorro-bravo')).toBeInTheDocument()
    expect(screen.queryByText('v1.1.6')).not.toBeInTheDocument()
  })
})
