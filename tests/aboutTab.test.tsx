// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { SettingsModal } from '../src/components/settings/SettingsModal'
import { ABOUT_CATALOG } from '../src/components/about/aboutCatalog'
import { en } from '../src/i18n/en'
import { setLocale, t, type TranslationKey } from '../src/i18n/index'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore, INITIAL_APP_STATE } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #289, task 3 — the About tab. Pins, against the settings modal that
 * hosts it:
 *
 *  1. the shell: five tabs (issue #342 task 1 added General), About selected
 *     on `initialTab='about'` and labelling the single tabpanel (the audit
 *     A6 pattern, five-tab edition);
 *  2. the library tables: EVERY runtime-scope catalogue entry renders in the
 *     "In the app" table and EVERY build-scope entry in the "Build and
 *     development" one (names, versions, roles — filtered from
 *     ABOUT_CATALOG, never hardcoded);
 *  3. every catalogue `roleKey` resolves through `t` to real copy — a guard
 *     `tsc` cannot provide, because roleKey is a plain string in the
 *     dependency-free catalogue;
 *  4. the license notice: the MIT permission text, the non-MIT library's
 *     own Apache-2.0 block (issue #392: jsqr) and gritos' own line;
 *  5. the stateless honesty: opening the modal and clicking through every
 *     tab writes NOTHING to localStorage (the §8.2 invariant, reasoned like
 *     tests/localStorageInvariant.test.ts);
 *  6. every external anchor carries `rel="noopener noreferrer"` +
 *     `target="_blank"` and the expected URLs (project links + the runtime
 *     repositories) appear as hrefs;
 *  7. the build group is explicitly marked not-shipped;
 *  8. since issue #384, the "This build" section reads the baked
 *     `__GRITOS_BUILD_INFO__` facts (stubbed fixtures here — the real
 *     define value is machine-dependent) with translated labels, omits
 *     null rows individually and the whole section when no facts exist.
 */

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  useUiStore.setState({ sidebarCollapsed: false, settingsOpen: false })
  // The tabs' mounts must never touch a real transport; the fake keeps any
  // accidental join/announce a no-op.
  installFakeTrystero()
})

afterEach(() => {
  cleanup()
  setLocale('en')
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  localStorage.clear()
})

/** Opens the modal straight on the About tab (the deep-link entry the
 * component supports through `initialTab`). */
function renderAbout(): void {
  render(<SettingsModal open onClose={() => {}} initialTab="about" />)
}

function aboutPanel(): HTMLElement {
  return screen.getByRole('tabpanel')
}

describe('About tab shell (issue #289)', () => {
  it('opens selected among the five tabs and labels the tabpanel', () => {
    renderAbout()

    expect(screen.getAllByRole('tab')).toHaveLength(5)
    const about = screen.getByRole('tab', { name: 'About' })
    expect(about).toHaveAttribute('id', 'settings-tab-about')
    expect(about).toHaveAttribute('aria-selected', 'true')
    expect(about).toHaveAttribute('tabindex', '0')

    // The single tabpanel is labelled by the About tab, and the tab's
    // content — the philosophy heading — actually renders.
    expect(aboutPanel()).toHaveAttribute('aria-labelledby', 'settings-tab-about')
    expect(
      within(aboutPanel()).getByRole('heading', { name: en['about.philosophyHeading'] }),
    ).toBeInTheDocument()
  })
})

describe('About tab content (issue #289)', () => {
  it('renders both library groups straight from the catalogue scopes', () => {
    const runtime = ABOUT_CATALOG.filter((entry) => entry.scope === 'runtime')
    const build = ABOUT_CATALOG.filter((entry) => entry.scope === 'build')
    expect(runtime).toHaveLength(9)
    expect(build).toHaveLength(18)

    renderAbout()
    expect(
      screen.getByRole('heading', { name: en['about.librariesRuntimeHeading'] }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: en['about.librariesBuildHeading'] }),
    ).toBeInTheDocument()

    // Every runtime entry: its row carries the linked name, the pinned
    // version and the resolved role line (rows addressed through the
    // link's name, which is unique across the two tables).
    for (const entry of runtime) {
      const row = screen.getByRole('link', { name: entry.name }).closest('tr') as HTMLElement
      expect(within(row).getByText(entry.version)).toBeInTheDocument()
      expect(within(row).getByText(en[entry.roleKey as TranslationKey])).toBeInTheDocument()
    }

    // Every build-scope entry too (name, version, license — no roles here).
    for (const entry of build) {
      const row = screen.getByRole('link', { name: entry.name }).closest('tr') as HTMLElement
      expect(within(row).getByText(entry.version)).toBeInTheDocument()
      expect(within(row).getByText(entry.license)).toBeInTheDocument()
    }
  })

  it('resolves every catalogue roleKey to real copy (not the key itself)', () => {
    // The catalogue keeps roleKey a plain string, so `tsc` cannot see a
    // stale key; this is the drift catch tsc can't make. Runs under the
    // resolved locale ('en', pinned by dom-setup).
    for (const entry of ABOUT_CATALOG) {
      const role = t(entry.roleKey as TranslationKey)
      expect(role.length, `${entry.roleKey} resolved to empty copy`).toBeGreaterThan(0)
      expect(role, `${entry.roleKey} rendered as its own key`).not.toBe(entry.roleKey)
    }
  })

  it('renders the license notice: permission text, copyright lines, own line', () => {
    renderAbout()
    const panel = aboutPanel()

    // The MIT grant opens the shared permission text (rendered once).
    expect(
      within(panel).getByText(/Permission is hereby granted, free of charge/),
    ).toBeInTheDocument()
    // Every runtime copyright line (the catalogue's verbatim copy) renders
    // — the MIT ones above the MIT text, the Apache-2.0 one (jsqr, issue
    // #392) in its own license block below it — several libraries share a
    // line, so at-least-one.
    for (const entry of ABOUT_CATALOG.filter((e) => e.scope === 'runtime')) {
      expect(within(panel).getAllByText(entry.copyright).length).toBeGreaterThan(0)
    }
    // gritos' own notice closes the section.
    expect(
      within(panel).getByText(/gritos itself is licensed under the MIT License/),
    ).toBeInTheDocument()
  })

  it('marks the build group as not shipped through its intro line', () => {
    renderAbout()
    expect(within(aboutPanel()).getByText(en['about.librariesBuildIntro'])).toBeInTheDocument()
  })

  it('gives every external anchor the house rel/target and renders the expected URLs', () => {
    renderAbout()

    const anchors = within(aboutPanel()).getAllByRole('link')
    expect(anchors.length).toBeGreaterThan(0)
    for (const anchor of anchors) {
      expect(anchor).toHaveAttribute('rel', 'noopener noreferrer')
      expect(anchor).toHaveAttribute('target', '_blank')
    }

    const hrefs = anchors.map((anchor) => anchor.getAttribute('href'))
    const expectedUrls = [
      'https://github.com/juliangt/gritos',
      'https://github.com/juliangt/gritos/blob/main/SECURITY.md',
      'https://github.com/juliangt/gritos/blob/main/LICENSE',
      'https://github.com/juliangt/gritos/blob/main/docs/security.md',
      'https://github.com/juliangt/gritos/blob/main/docs/limitations.md',
      ...ABOUT_CATALOG.filter((entry) => entry.scope === 'runtime').map(
        (entry) => entry.repository,
      ),
    ]
    for (const url of expectedUrls) {
      expect(hrefs, `${url} must appear as a link target`).toContain(url)
    }
  })
})

describe('About tab persistence (issue #289)', () => {
  it('writes NOTHING to localStorage while browsing to and from About', () => {
    renderAbout()
    // Snapshot AFTER the hygiene (the store resets above legitimately write
    // their default records), BEFORE any interaction — then click through
    // every tab, landing on About, and require the key set byte-identical.
    const keysBefore = Object.keys(localStorage).sort()

    fireEvent.click(screen.getByRole('tab', { name: 'Network' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Privacy' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Appearance' }))
    fireEvent.click(screen.getByRole('tab', { name: 'About' }))
    expect(
      within(aboutPanel()).getByRole('heading', { name: en['about.philosophyHeading'] }),
    ).toBeInTheDocument()

    expect(Object.keys(localStorage).sort()).toEqual(keysBefore)
  })
})

/**
 * Issue #384 — the "This build" section. The baked define value is
 * machine-dependent, so every test here stubs `__GRITOS_BUILD_INFO__`
 * (readBuildInfo reads at render time, so a stub before `renderAbout` is
 * the whole lever); the unstub in afterEach keeps the block from leaking.
 */
describe('About tab build section (issue #384)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders the baked version and the full commit with translated labels', () => {
    vi.stubGlobal('__GRITOS_BUILD_INFO__', {
      version: 'v1.1.6',
      commit: 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7',
    })
    renderAbout()
    const panel = aboutPanel()

    expect(
      within(panel).getByRole('heading', { name: en['about.buildHeading'] }),
    ).toBeInTheDocument()
    expect(within(panel).getByText(en['about.buildVersionLabel'])).toBeInTheDocument()
    // The version value is a raw fact (no v-prefixed library version can
    // collide with it — the tables pin unprefixed semvers).
    expect(within(panel).getByText('v1.1.6')).toBeInTheDocument()
    expect(within(panel).getByText(en['about.buildCommitLabel'])).toBeInTheDocument()
    // The About surface shows the FULL sha (the sidebar stamp shortens it).
    expect(
      within(panel).getByText('fa7a197a0fd62362a3a5195f19f601c30d60c8f7'),
    ).toBeInTheDocument()
  })

  it('omits null rows individually — a missing version keeps the commit row', () => {
    vi.stubGlobal('__GRITOS_BUILD_INFO__', {
      version: null,
      commit: 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7',
    })
    renderAbout()
    const panel = aboutPanel()

    expect(
      within(panel).getByRole('heading', { name: en['about.buildHeading'] }),
    ).toBeInTheDocument()
    expect(within(panel).queryByText(en['about.buildVersionLabel'])).not.toBeInTheDocument()
    expect(within(panel).getByText(en['about.buildCommitLabel'])).toBeInTheDocument()
  })

  it('renders no build section when the build had no git facts', () => {
    vi.stubGlobal('__GRITOS_BUILD_INFO__', { version: null, commit: null })
    renderAbout()

    expect(
      within(aboutPanel()).queryByRole('heading', { name: en['about.buildHeading'] }),
    ).not.toBeInTheDocument()
  })
})
