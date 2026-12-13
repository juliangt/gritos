// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from '../src/App'
import { resetManagerForTests } from '../src/lib/p2p/roomManager'
import { useAppStore, type Identity } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { installFakeTrystero } from './fakeTrystero'
import faviconSvg from '../public/favicon.svg?raw'

/**
 * Responsive check for the drawer layout (M6, RNF-05/plan §4; audit B8):
 * jsdom has no viewport, so the drawer branch is exercised by forcing the
 * media query to match (≤960 px wide OR ≤500 px tall) — the sidebar must
 * work as an overlay drawer with backdrop, the composer must stay usable
 * and the compact header controls present.
 */

beforeEach(() => {
  localStorage.clear()
  window.history.pushState({}, '', '/')
  useSettingsStore.getState().resetSettings()
  installFakeTrystero()
  const realMatchMedia = window.matchMedia.bind(window)
  vi.stubGlobal('matchMedia', (query: string) => ({
    ...realMatchMedia(query),
    matches: query === '(max-width: 960px), (max-height: 500px)',
  }))
})

afterEach(() => {
  cleanup()
  resetManagerForTests()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const IDENTITY: Identity = {
  nickname: 'zorro-bravo',
  fingerprint: 'A31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

function renderMobileApp() {
  useAppStore.getState().setIdentity(IDENTITY)
  const view = render(<App />)
  return waitFor(() => {
    expect(useAppStore.getState().activeView).not.toBeNull()
  }).then(() => view)
}

function openDrawer() {
  fireEvent.click(screen.getAllByRole('button', { name: 'Show or hide the sidebar' })[0])
  return screen.getByRole('dialog', { name: 'Sidebar' })
}

describe('Responsive drawer layout (≤960 px wide or ≤500 px tall)', () => {
  it('renders no persistent sidebar and opens it as a drawer with backdrop', async () => {
    await renderMobileApp()

    // Drawer closed: no overlay dialog and no sidebar content.
    expect(screen.queryByRole('dialog', { name: 'Sidebar' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Active rooms' })).not.toBeInTheDocument()

    const drawer = openDrawer()
    // The backdrop sits inside the overlay and is hidden from AT.
    const backdrop = drawer.firstElementChild as HTMLElement
    expect(backdrop).toHaveAttribute('aria-hidden', 'true')
    // Sidebar content is reachable inside the drawer.
    expect(within(drawer).getByRole('region', { name: 'Active rooms' })).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: '+ Join' })).toBeInTheDocument()
  })

  it('uses the drawer when only the height clause matches (audit B8)', async () => {
    // Audit B8 — landscape phones (e.g. 844×390) must not get the desktop
    // layout: the drawer query is "narrow OR short", so a wide-but-short
    // viewport (>960 px wide, ≤500 px tall — landscape phone, half-screened
    // desktop window) has to qualify through the height clause alone.
    // Simulated by matching that clause in isolation; a width-only
    // regression of MOBILE_QUERY fails here.
    const realMatchMedia = window.matchMedia.bind(window)
    vi.stubGlobal('matchMedia', (query: string) => ({
      ...realMatchMedia(query),
      matches: query.includes('(max-height: 500px)'),
    }))

    await renderMobileApp()

    expect(screen.queryByRole('region', { name: 'Active rooms' })).not.toBeInTheDocument()
    const drawer = openDrawer()
    expect(within(drawer).getByRole('region', { name: 'Active rooms' })).toBeInTheDocument()
  })

  it('opening a room from the drawer closes it', async () => {
    await renderMobileApp()

    const drawer = openDrawer()
    // #general is suggested (only #lobby is active).
    fireEvent.click(within(drawer).getByRole('button', { name: '#general' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Sidebar' })).not.toBeInTheDocument()
    })
  })

  it('keeps the composer usable: enabled textarea, send button and compact header', async () => {
    await renderMobileApp()

    const textarea = screen.getByLabelText('Write a message')
    expect(textarea).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
    // Compact header: room name plus the settings entry stay available.
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument()
    // Audit B1 — the room header on a phone: the status group owns a
    // full-width row under the title row. Audit E1 — there is no separate
    // peer-count element in any viewport anymore (the §10.3 status text
    // carries the count when connected; a searching room states none).
    const statusGroup = screen.getByText('Looking for people…').closest('div')
    expect(statusGroup).toHaveClass('order-last', 'basis-full')
    expect(screen.queryByText('0 peers')).not.toBeInTheDocument()
  })

  it('sizes the app root and the chat shell to the dynamic viewport (audit B4)', async () => {
    const view = await renderMobileApp()
    // dvh, not a fixed 100vh height: under mobile browser chrome the
    // shell must track the VISIBLE viewport, or the composer sits under
    // the toolbar/keyboard. (Class names kept out of this comment: the
    // buildOutput suite pins the old utilities' absence from the CSS, and
    // Tailwind's candidate scanner reads comments too.)
    expect(view.container.firstElementChild).toHaveClass('min-h-dvh')
    const shell = view.container.querySelector('.h-dvh')
    expect(shell, 'the ChatLayout root keeps the h-dvh shell sizing').toBeInTheDocument()
    expect(shell).toHaveClass('overflow-hidden')
  })

  it('the drawer header row anchors the brand mark beside the ✕ (audit C9)', async () => {
    await renderMobileApp()
    const drawer = openDrawer()
    // The only 32×32 artwork inside the drawer is the BrandMark (the icon
    // set is monochrome 20×20 glyphs); it anchors the B6 header row's left
    // edge, decorative, while the ✕ keeps the right one.
    const mark = drawer.querySelector('svg[viewBox="0 0 32 32"]')
    expect(mark, 'the drawer header row carries the BrandMark').not.toBeNull()
    expect(mark).toHaveAttribute('width', '20')
    expect(mark).toHaveAttribute('height', '20')
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    const row = (mark as Element).parentElement as HTMLElement
    expect(within(row).getByRole('button', { name: 'Close sidebar' })).toBeInTheDocument()
    // Byte-faithful to the shipped favicon (the G1 onboarding pin's rule):
    // the bubble path — the first `d` attribute in the source file —
    // matches it exactly (the raw import reads the file verbatim).
    const faviconBubble = /d="([^"]+)"/.exec(faviconSvg)?.[1] ?? ''
    expect(faviconBubble).not.toBe('')
    expect(mark?.querySelector('path')?.getAttribute('d')).toBe(faviconBubble)
  })

  it('keeps the header, composer and drawer clear of display cutouts (audit B5)', async () => {
    await renderMobileApp()

    // env(safe-area-inset-*) stays 0 in a normal browser tab and on
    // desktop, so these classes are no-ops there; in standalone mode
    // (viewport-fit=cover, index.html) the max() floor of each safe-area
    // utility (index.css) grows to the notch / home-indicator inset.
    // Pinned as classes — jsdom cannot resolve env(). (Class names kept
    // out of this comment: see the B4 note above.)
    expect(screen.getByRole('banner'), 'room header clears the notch').toHaveClass('pt-safe-2')
    expect(
      screen.getByRole('form', { name: 'Message' }),
      'composer clears the home indicator',
    ).toHaveClass('pb-safe-2')

    const drawer = openDrawer()
    expect(drawer, 'the drawer overlay pads for a landscape notch').toHaveClass(
      'pl-safe',
      'pr-safe',
    )
  })

  it('keeps the mobile composer Send anchored at bottom-right and caps textarea growth at 96px (issue #310 / #425)', async () => {
    await renderMobileApp()

    // Issue #312 — the #310 grid placement resolves against the centered
    // reading-column wrapper inside the full-bleed composer strip.
    expect(screen.getByLabelText('Write a message').parentElement).toHaveClass(
      'grid',
      'grid-cols-[minmax(0,1fr)_auto]',
    )
    const form = screen.getByRole('form', { name: 'Message' })
    expect(form).toHaveClass('pb-safe-2')

    const textarea = screen.getByLabelText('Write a message') as HTMLTextAreaElement
    const sendButton = screen.getByRole('button', { name: 'Send' })

    expect(textarea).toHaveClass('row-start-1', 'col-start-1', 'compact-shell:max-h-24')
    expect(sendButton).toHaveClass('row-start-2', 'col-start-2', 'self-end', 'min-h-10', 'inline-flex', 'items-center')

    Object.defineProperty(textarea, 'scrollHeight', { value: 220, configurable: true })
    fireEvent.change(textarea, { target: { value: 'one\ntwo\nthree\nfour\nfive' } })
    expect(textarea.style.height).toBe('96px')
  })

  it('opens the drawing board as a full-viewport compact-shell overlay over the feed and closes on Escape (issue #318)', async () => {
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    try {
      await renderMobileApp()

      const feed = screen.getByRole('log')
      expect(feed).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: 'Open the shared drawing board' }))

      const board = screen.getByRole('region', { name: /Drawing board/ })
      expect(board.tagName).toBe('SECTION')
      expect(board).toHaveClass(
        'compact-shell:fixed',
        'compact-shell:inset-0',
        'compact-shell:z-30',
        'compact-shell:h-dvh',
        'compact-shell:overscroll-none',
        'compact-shell:pt-safe-2',
        'compact-shell:pb-safe-2',
        'compact-shell:pl-safe',
        'compact-shell:pr-safe',
      )
      // MessageFeed stays mounted underneath so chat scroll position survives closing.
      expect(feed).toBeInTheDocument()

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.queryByRole('region', { name: /Drawing board/ })).not.toBeInTheDocument()
      expect(feed).toBeInTheDocument()
    } finally {
      getContextSpy.mockRestore()
    }
  })

  it('opens the markdown help panel upward, bounded to the composer bar, and keeps typing (issue #346)', async () => {
    await renderMobileApp()

    fireEvent.click(screen.getByRole('button', { name: 'Markdown help' }))

    const panel = screen.getByRole('group', { name: 'Markdown formatting' })
    // The #335 lesson pinned on the compact shell: the cheat sheet anchors
    // above the bar and never exceeds its width, so a ~375 px phone keeps it
    // inside the viewport and off the textarea.
    expect(panel).toHaveClass('absolute', 'bottom-full', 'left-0', 'w-full', 'max-w-md')

    // Non-modal: the composer stays typable with the panel open.
    const composer = screen.getByLabelText('Write a message') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: '**hola**' } })
    expect(composer.value).toBe('**hola**')
    expect(screen.getByRole('group', { name: 'Markdown formatting' })).toBeInTheDocument()
  })

  it('opens the contextual Participants panel as a desktop aside when not in compact-shell mode (issue #425, task 5)', async () => {
    const realMatchMedia = window.matchMedia.bind(window)
    vi.stubGlobal('matchMedia', (query: string) => ({
      ...realMatchMedia(query),
      matches: false,
    }))

    await renderMobileApp()
    expect(screen.queryByRole('complementary', { name: 'Participants' })).not.toBeInTheDocument()

    const toggle = screen.getByRole('button', { name: 'Participants (0)' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const panel = screen.getByRole('complementary', { name: 'Participants' })
    expect(panel.tagName).toBe('ASIDE')
    expect(within(panel).getByRole('region', { name: 'Peers' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Participants' })).not.toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('button', { name: 'Close participants' }))
    expect(screen.queryByRole('complementary', { name: 'Participants' })).not.toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })
})
