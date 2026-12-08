// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { AppearanceTab } from '../src/components/settings/AppearanceTab'
import {
  applyTextSize,
  TEXT_SIZE_ATTRIBUTE,
  useTextSize,
} from '../src/hooks/useTextSize'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Audit C10 (P3, umbrella #166) — the Settings → Appearance text-size
 * preference (S/M/L). Pins the three faces of the feature:
 *
 * 1. the write path — the tab's radio group persists the TextSizeChoice
 *    through the settings store (the theme pattern: the tab writes the
 *    store only) into `gritos:settings`;
 * 2. the apply path — `useTextSize` mirrors the choice onto the
 *    `data-textsize` attribute of <html> (removed on 'm', so a Medium
 *    user's DOM stays exactly the pre-C10 default) and follows live
 *    changes without a reload;
 * 3. the pure helper — `applyTextSize` is DOM-guarded and idempotent.
 *
 * The CSS half (the `--text-*` variable overrides under the attribute) is
 * build output, pinned by tests/buildOutput.test.ts's generated-CSS pin.
 */

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  document.documentElement.removeAttribute(TEXT_SIZE_ATTRIBUTE)
})

afterEach(() => {
  cleanup()
  useSettingsStore.getState().resetSettings()
  localStorage.clear()
  document.documentElement.removeAttribute(TEXT_SIZE_ATTRIBUTE)
})

describe('useTextSize — the apply path (audit C10)', () => {
  it("leaves <html> attribute-free on the default 'm'", () => {
    renderHook(() => useTextSize())
    expect(document.documentElement.hasAttribute(TEXT_SIZE_ATTRIBUTE)).toBe(false)
  })

  it("applies 'l' and 's' as data-textsize and drops the attribute back on 'm'", () => {
    const { rerender } = renderHook(() => useTextSize())

    act(() => useSettingsStore.getState().setSettings({ textSize: 'l' }))
    rerender()
    expect(document.documentElement.getAttribute(TEXT_SIZE_ATTRIBUTE)).toBe('l')

    act(() => useSettingsStore.getState().setSettings({ textSize: 's' }))
    rerender()
    expect(document.documentElement.getAttribute(TEXT_SIZE_ATTRIBUTE)).toBe('s')

    // Back to the default: the attribute is REMOVED, not set to 'm' —
    // Medium is the untouched Tailwind scale.
    act(() => useSettingsStore.getState().setSettings({ textSize: 'm' }))
    rerender()
    expect(document.documentElement.hasAttribute(TEXT_SIZE_ATTRIBUTE)).toBe(false)
  })

  it('applyTextSize is DOM-guarded and idempotent', () => {
    applyTextSize('s')
    applyTextSize('s')
    expect(document.documentElement.getAttribute(TEXT_SIZE_ATTRIBUTE)).toBe('s')
    applyTextSize('m')
    expect(document.documentElement.hasAttribute(TEXT_SIZE_ATTRIBUTE)).toBe(false)
  })
})

describe('text-size picker (Settings → Appearance, audit C10)', () => {
  it('renders the Small/Medium/Large segmented group with Medium selected by default', () => {
    render(<AppearanceTab />)

    const radios = screen.getByRole('radio', { name: 'Small' })
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Large' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeChecked()
    expect(radios).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Large' })).not.toBeChecked()
  })

  it('selecting Large persists the choice and re-selects the radio without a reload', () => {
    render(<AppearanceTab />)

    fireEvent.click(screen.getByRole('radio', { name: 'Large' }))

    // The tab writes the settings store (the theme write path).
    expect(useSettingsStore.getState().settings.textSize).toBe('l')
    // …which lands in the persisted record like every other field.
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { textSize: string })
        .textSize,
    ).toBe('l')
    expect(screen.getByRole('radio', { name: 'Large' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Medium' })).not.toBeChecked()
  })

  it('the persisted choice rides gritos:settings — no sixth localStorage key', () => {
    useSettingsStore.getState().setSettings({ textSize: 's' })
    render(<AppearanceTab />)

    expect(screen.getByRole('radio', { name: 'Small' })).toBeChecked()
    const keys = Object.keys(localStorage)
    expect(keys).toContain(SETTINGS_STORAGE_KEY)
    expect(keys.filter((key) => key.startsWith('gritos:'))).toHaveLength(1)
  })
})

describe('touch editable-control floor vs text-size scale (issue #310)', () => {
  it('pairs Small sub-16px tokens with an unlayered coarse-pointer 16px floor while letting Large scale above 16px', async () => {
    // In jsdom tests `import.meta.url` is an http://localhost URL rather than
    // a file:// URL, so read the stylesheet via its repo-root relative path.
    const stylesCss = await readFile('src/styles/index.css', 'utf8')
    const commentFree = stylesCss.replace(/\/\*[\s\S]*?\*\//g, '')

    // Small lowers --text-sm (13px) and --text-base (14px) below 16px;
    // Large raises --text-base to 1.125rem (18px), above the 16px floor.
    const smallBlock = commentFree.match(/html\[data-textsize='s'\]\s*\{([^}]*)\}/)?.[1]
    const largeBlock = commentFree.match(/html\[data-textsize='l'\]\s*\{([^}]*)\}/)?.[1]
    expect(smallBlock, "html[data-textsize='s'] overrides must exist").toBeDefined()
    expect(largeBlock, "html[data-textsize='l'] overrides must exist").toBeDefined()
    expect(smallBlock).toMatch(/--text-sm:\s*0\.8125rem\s*;/)
    expect(smallBlock).toMatch(/--text-base:\s*0\.875rem\s*;/)
    expect(largeBlock).toMatch(/--text-base:\s*1\.125rem\s*;/)

    // Unlayered `@media (pointer: coarse)` beats `@layer utilities` (.text-xs,
    // .text-sm, .text-base) and `html[data-textsize='s']` so focused editable
    // controls stay >= 16px on touch devices, while `.text-base` /
    // `.text-base > select` keep scaling to 18px under `html[data-textsize='l']`.
    const coarseMatch = commentFree.match(/@media\s*\(\s*pointer\s*:\s*coarse\s*\)\s*\{/)
    expect(coarseMatch, '@media (pointer: coarse) floor block must exist').not.toBeNull()
    const coarseIndex = coarseMatch!.index ?? -1
    let depthBefore = 0
    for (let i = 0; i < coarseIndex; i += 1) {
      if (commentFree[i] === '{') depthBefore += 1
      else if (commentFree[i] === '}') depthBefore -= 1
    }
    expect(
      depthBefore,
      '@media (pointer: coarse) must be unlayered so it overrides layered text-* utilities and Small tokens',
    ).toBe(0)

    const openBrace = coarseIndex + coarseMatch![0].length - 1
    let depth = 0
    let closeBrace = -1
    for (let i = openBrace; i < commentFree.length; i += 1) {
      if (commentFree[i] === '{') depth += 1
      else if (commentFree[i] === '}') {
        depth -= 1
        if (depth === 0) {
          closeBrace = i
          break
        }
      }
    }
    expect(closeBrace).toBeGreaterThan(openBrace)
    const coarseBody = commentFree.slice(openBrace + 1, closeBrace)

    expect(coarseBody).toMatch(/font-size:\s*max\(\s*1rem\s*,\s*16px\s*\)\s*;/)
    expect(coarseBody).toMatch(
      /\.text-base\s*>\s*select\s*\{\s*font-size:\s*max\(\s*1rem\s*,\s*16px\s*,\s*var\(--text-base\)\s*\)\s*;/,
    )
  })
})
