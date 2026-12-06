// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import indexHtml from '../index.html?raw'

/**
 * Behavioral guard for the audit-J2 boot screen (issue #166): index.html
 * ships static markup inside #root so something is painted before the
 * bundle runs. The removal claim it documents — React 19 clears the whole
 * container (markup, inline <style> and all) in the createRoot().render()
 * initial-mount commit, with no console warning and no removal code in
 * main.tsx — is executed here against the real react-dom, so a future
 * React upgrade that changes container-clearing or starts warning about
 * pre-existing children surfaces in CI instead of in a released flash or
 * a noisy console.
 *
 * The container is seeded with the exact bytes index.html ships (extracted
 * from index.html?raw, the same source tests/buildOutput.test.ts pins),
 * then a trivial tree is mounted the way main.tsx mounts the app.
 */
describe('boot screen removal on mount (audit J2)', () => {
  /** The source markup inside <div id="root">, up to the entry script tag. */
  const bootMarkup = indexHtml.match(/<div id="root">([\s\S]*?)<script type="module"/)?.[1] ?? ''

  let container: HTMLElement

  beforeEach(() => {
    expect(bootMarkup, 'the extraction must have grabbed the real boot markup').toContain(
      'class="gritos-boot"',
    )
    document.body.innerHTML = '<div id="root"></div>'
    container = document.getElementById('root')!
    // jsdom parses <noscript> with scripting enabled, so its content is
    // inert raw text — exactly the served document's pre-bundle state.
    container.innerHTML = bootMarkup
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('createRoot().render() wipes the boot markup and its style block, warning nothing', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // Pre-mount: the boot screen is the container content.
      expect(container.querySelector('.gritos-boot-brand')?.textContent).toBe('gritos')
      expect(container.querySelectorAll('style').length).toBeGreaterThan(0)

      const root = createRoot(container)
      root.render(createElement('div', null, 'app'))
      // Flush the initial mount commit: the scheduler delivers it in a
      // macrotask, so poll until the boot screen is actually gone (the
      // container starts with two element children — the inline <style> and
      // the boot div — so child counts are no signal here).
      for (let i = 0; i < 40 && container.querySelector('.gritos-boot') != null; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }

      // Post-mount: the app is the only content — every boot node, the
      // inline <style> included, is gone from the container.
      expect(container.querySelector('.gritos-boot'), 'the boot screen must be wiped').toBeNull()
      expect(container.textContent).toBe('app')
      expect(container.querySelector('.gritos-boot')).toBeNull()
      expect(container.querySelector('style')).toBeNull()
      expect(container.querySelector('noscript')).toBeNull()
      expect(errorSpy, 'no React warnings about pre-existing children').not.toHaveBeenCalled()
      expect(warnSpy).not.toHaveBeenCalled()
      root.unmount()
    } finally {
      errorSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
