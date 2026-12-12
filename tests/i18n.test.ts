// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import readme from '../README.md?raw'
import copyStyle from '../docs/copy-style.md?raw'
import features from '../docs/features.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import spec from '../docs/spec.md?raw'
import { en, type TranslationKey } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { pt } from '../src/i18n/pt'
import { getLocale, resolveLocale, setLocale, t, tPlural, useT } from '../src/i18n/index'

/**
 * Issue #119 — the i18n core: pure locale resolution, the module-level
 * locale store (`<html lang>` side effect included), the `t` translator
 * (live snapshot reads, en fallback, dev warn + key echo, `{name}`
 * interpolation), the `…One`/`…Other` plural helper and the `useT` React
 * binding (re-render on switch, no remount). The es/pt key parity sides
 * are compile-enforced by `Translations` (verified by `tsc -b`, not here).
 *
 * The final describe carries the DOCS PINS for the i18n surfaces (issue
 * #393 task 3): no dedicated `*Docs` suite existed for the i18n markdown,
 * so this file — the owner of the resolver and the registry the docs
 * describe — pins the README Language section, the features.md i18n
 * bullet, spec §10.10, the copy-style pt rule and the QA-119-4 row with
 * stable phrases. The markdown is read through vite's `?raw` transform
 * (no `node:fs` — the project deliberately ships no Node types), so the
 * assertions run against the exact bytes on disk; a docs edit that breaks
 * a promise here fails the suite, like every other `*Docs` pin.
 */

/**
 * Shadows jsdom's `Navigator.prototype.language` getter with an own
 * instance property (the shareButton/share stubbing pattern); afterEach
 * deletes it so the jsdom default ('en-US') shines through again.
 */
function stubNavigatorLanguage(value: string): void {
  Object.defineProperty(window.navigator, 'language', { value, configurable: true })
}

afterEach(() => {
  Reflect.deleteProperty(window.navigator, 'language')
  // jsdom's default navigator.language ('en-US') resolves back to 'en',
  // leaving every suite independent of the previous one's locale.
  setLocale('auto')
  cleanup()
})

describe('resolveLocale (pure)', () => {
  it("resolves 'auto' by the pt*/es* prefixes of the browser language, else en", () => {
    const matrix: readonly (readonly [string | undefined, 'en' | 'es' | 'pt'])[] = [
      ['es-ES', 'es'],
      ['es', 'es'],
      ['pt-BR', 'pt'],
      ['pt-PT', 'pt'],
      ['pt', 'pt'],
      ['en-US', 'en'],
      ['en', 'en'],
      ['fr-FR', 'en'],
      ['', 'en'],
      [undefined, 'en'],
    ]
    for (const [navigatorLanguage, expected] of matrix) {
      expect(resolveLocale('auto', navigatorLanguage)).toBe(expected)
    }
  })

  it('passes a pinned en/es/pt through regardless of the browser language', () => {
    expect(resolveLocale('en', 'es-ES')).toBe('en')
    expect(resolveLocale('en', undefined)).toBe('en')
    expect(resolveLocale('es', 'en-US')).toBe('es')
    expect(resolveLocale('es', undefined)).toBe('es')
    expect(resolveLocale('pt', 'es-ES')).toBe('pt')
    expect(resolveLocale('pt', undefined)).toBe('pt')
  })
})

describe('setLocale / getLocale', () => {
  it("applies an explicit 'es' to the store and to <html lang>", () => {
    setLocale('es')
    expect(getLocale()).toBe('es')
    expect(document.documentElement.lang).toBe('es')
  })

  it("applies an explicit 'en' to the store and to <html lang>", () => {
    setLocale('es')
    setLocale('en')
    expect(getLocale()).toBe('en')
    expect(document.documentElement.lang).toBe('en')
  })

  it("resolves 'auto' against the live navigator.language (es-ES → es, pt-BR → pt)", () => {
    stubNavigatorLanguage('es-ES')
    setLocale('auto')
    expect(getLocale()).toBe('es')
    expect(document.documentElement.lang).toBe('es')
    stubNavigatorLanguage('pt-BR')
    setLocale('auto')
    expect(getLocale()).toBe('pt')
    expect(document.documentElement.lang).toBe('pt')
  })

  it("applies an explicit 'pt' to the store and to <html lang>", () => {
    setLocale('pt')
    expect(getLocale()).toBe('pt')
    expect(document.documentElement.lang).toBe('pt')
  })
})

describe('t', () => {
  it('returns the exact English string under en (components and tests share the keys)', () => {
    setLocale('en')
    expect(t('common.cancel')).toBe(en['common.cancel'])
    expect(t('common.cancel')).toBe('Cancel')
    expect(t('errors.unknown')).toBe('Unknown error')
  })

  it('returns the Spanish string after a locale switch — plain call, no remount', () => {
    setLocale('es')
    expect(t('common.cancel')).toBe(es['common.cancel'])
    expect(t('common.cancel')).toBe('Cancelar')
  })

  it('returns the Portuguese string from the registry under pt (issue #393)', () => {
    setLocale('pt')
    expect(t('common.cancel')).toBe(pt['common.cancel'])
    expect(t('common.cancel')).toBe('Cancelar')
    expect(t('common.settings')).toBe('Configurações')
    expect(t('chat.searchingStatus')).toBe('Procurando pessoas…')
  })

  it('interpolates {name} placeholders from params', () => {
    setLocale('en')
    expect(t('common.copiedWith', { what: 'the room link' })).toBe('Copied the room link')
    setLocale('es')
    expect(t('common.copiedWith', { what: 'el enlace de la sala' })).toBe(
      'Copiado el enlace de la sala',
    )
  })

  it('leaves placeholders with no matching param as-is', () => {
    setLocale('en')
    expect(t('common.copiedWith', { unrelated: 'x' })).toBe('Copied {what}')
    expect(t('common.copiedWith')).toBe('Copied {what}')
  })

  it('echoes an unknown key and warns once per key in dev', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const bogus = 'test.bogusNeverSeeded' as TranslationKey
      expect(t(bogus)).toBe('test.bogusNeverSeeded')
      // A second miss on the same key stays silent (once per key).
      expect(t(bogus)).toBe('test.bogusNeverSeeded')
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('test.bogusNeverSeeded'))
    } finally {
      warn.mockRestore()
    }
  })

  it('falls back to English when the active es dictionary lacks the key', () => {
    setLocale('es')
    // Simulate a hostile/es-drifted dictionary: drop the key at runtime and
    // restore it — types forbid this, the runtime net must still hold.
    const seeded = es['common.cancel']
    delete (es as Record<string, string>)['common.cancel']
    try {
      expect(t('common.cancel')).toBe('Cancel')
    } finally {
      es['common.cancel'] = seeded
    }
  })
})

describe('tPlural', () => {
  it('picks …One for count 1 and …Other otherwise, injecting count', () => {
    setLocale('en')
    expect(tPlural('common.peerCount', 1)).toBe('1 peer')
    expect(tPlural('common.peerCount', 0)).toBe('0 peers')
    expect(tPlural('common.peerCount', 2)).toBe('2 peers')
    // The real count wins over a caller-supplied {count} param.
    expect(tPlural('common.peerCount', 2, { count: 999 })).toBe('2 peers')
  })

  it('resolves the plural pair in the active locale', () => {
    setLocale('es')
    expect(tPlural('common.peerCount', 1)).toBe('1 par')
    expect(tPlural('common.peerCount', 3)).toBe('3 pares')
    setLocale('pt')
    expect(tPlural('common.peerCount', 1)).toBe('1 par')
    expect(tPlural('common.peerCount', 3)).toBe('3 pares')
  })
})

describe('useT', () => {
  it('re-renders on a locale switch without remounting', () => {
    let renders = 0
    function TProbe(): ReactNode {
      renders += 1
      const translate = useT()
      return createElement('p', { 'data-testid': 'probe' }, translate('common.cancel'))
    }

    setLocale('en')
    render(createElement(TProbe))
    expect(screen.getByTestId('probe')).toHaveTextContent('Cancel')
    const rendersAfterMount = renders

    act(() => {
      setLocale('es')
    })
    expect(screen.getByTestId('probe')).toHaveTextContent('Cancelar')
    expect(renders).toBeGreaterThan(rendersAfterMount)
  })
})

describe('i18n documentation pins (issues #119/#393 — the markdown surfaces)', () => {
  it('the README Language section states the three languages, the prefix rule and the picker options', () => {
    expect(readme).toContain(
      'Gritos speaks English, Spanish and Portuguese (issues #119 and #393).',
    )
    // The auto-detect prefix rule, worded exactly as resolveLocale behaves.
    expect(readme).toContain(
      'starting with `es` gets Spanish, one starting with `pt` gets Portuguese, anything else English',
    )
    // Both picker surfaces offer Auto + the three endonyms.
    expect(readme).toContain(
      '`Settings → Appearance → Language` or the corner picker on the onboarding screen (both offer Auto, English, Español and Português)',
    )
    expect(readme).toContain(
      'every visible string, aria-label and `<html lang>` updates without a reload',
    )
    expect(readme).toContain('desktop notifications follow the locale at fire time')
    expect(readme).toContain('Protocol grammar stays English in all three locales')
  })

  it('the features.md i18n bullet extends the contract to Portuguese', () => {
    expect(features).toContain(
      'The UI language is **English, Spanish or Portuguese** (issues #119 and #393, spec §10.10)',
    )
    expect(features).toContain(
      '`auto` follows the browser (`es*` → Spanish, `pt*` → Portuguese, anything else → English)',
    )
    expect(features).toContain(
      'Settings → Appearance or the onboarding corner picker, both offering Auto + the three',
    )
    expect(features).toContain(
      'Key parity across the three dictionaries (`en.ts` / `es.ts` / `pt.ts`) is compile-enforced (`tsc -b`)',
    )
    expect(features).toContain(
      'pinned verbatim by `tests/i18nPortuguese.test.ts` following the Spanish precedent',
    )
    expect(features).toContain('The slash verbs stay English in all three locales')
  })

  it('spec §10.10 documents the Locale union, the registry and the resolution prefix table', () => {
    expect(spec).toContain('### 10.10 Internationalization (issue #119)')
    expect(spec).toContain('**Status: implemented (issue #119; Portuguese added by issue #393).**')
    expect(spec).toContain('The UI ships in English, Spanish and Portuguese.')
    expect(spec).toContain(
      '`en.ts` is the source of truth, `es.ts` the Spanish mirror, `pt.ts` the Portuguese one',
    )
    expect(spec).toContain(
      "registered in one `DICTIONARIES` map indexed by the resolved `Locale` (`'en' | 'es' | 'pt'`)",
    )
    // The resolution prefix table: es-prefix → es, pt-prefix → pt, else en.
    expect(spec).toContain(
      '`es*` → Spanish, `pt*` → Portuguese (`pt-BR`, `pt-PT`, `pt`…), anything else → English',
    )
    expect(spec).toContain('plain prefix logic in the pure `resolveLocale`, no `Intl` guessing')
  })

  it('spec §10.10 keeps the three-layer parity discipline (compile keys, token sweep, per-locale verbatim pins)', () => {
    expect(spec).toContain(
      'every mirror dictionary (`es.ts`, `pt.ts`) is typed `Record<TranslationKey, string>` against the `en` key union',
    )
    expect(spec).toContain('the three dictionaries cannot drift')
    expect(spec).toContain(
      'the dictionary-wide `{placeholder}` token sweep over EVERY shipped locale',
    )
    expect(spec).toContain(
      'the per-locale verbatim pins of the load-bearing copy (`tests/i18nSpanish.test.ts` for es, `tests/i18nPortuguese.test.ts` for pt',
    )
    expect(spec).toContain(
      '**Plurals**: English, Spanish and Portuguese only distinguish the CLDR `one`/`other` forms',
    )
    expect(spec).toContain('**The Portuguese copy follows the same discipline (issue #393)**')
  })

  it('copy-style.md enumerates pt.ts and names its header glossary as the pt voice reference', () => {
    expect(copyStyle).toContain('`src/i18n/en.ts` / `src/i18n/es.ts` / `src/i18n/pt.ts`')
    expect(copyStyle).toContain('9. **Register (pt).**')
    expect(copyStyle).toContain('você everywhere — no tu, no vós')
    expect(copyStyle).toContain('lives in the header comment of\n   `src/i18n/pt.ts`')
    expect(copyStyle).toContain('`tsc -b` enforces en↔es↔pt key')
  })

  it('the QA matrix carries the Portuguese locale-switch row (QA-119-4)', () => {
    expect(qaChecklist).toContain('## Issue #119 — i18n (English/Spanish/Portuguese locale)')
    expect(qaChecklist).toContain('| QA-119-4 |')
    expect(qaChecklist).toContain('one with Portuguese (e.g. `pt-BR`)')
    expect(qaChecklist).toContain('The picker offers Auto, English, Español and Português')
    expect(qaChecklist).toContain('<html lang="pt">')
    expect(qaChecklist).toContain(
      'the slash verbs and their `{usage}` grammar (`/nick <name>`) stay literal English in pt',
    )
    expect(qaChecklist).toContain('the `fr-FR` browser still resolves English out of the box')
  })
})
