import { describe, expect, it } from 'vitest'
import {
  parseFeatures,
  parseLang,
  parseMode,
  parsePersistence,
  parseRelays,
  parseRoomFrom,
  parseRoomMode,
  parseTheme,
  roomFromUrl,
} from '../src/widget/attributes'
import { fill, resolveWidgetLocale, widgetStrings } from '../src/widget/strings'

/**
 * Issue #438 — the widget's pure attribute-parsing layer: every attribute
 * arrives as a string, and these tests pin the decode rules (defaults for
 * unset attributes, structured REJECTION — never a silent guess — for
 * recognized-but-invalid values) plus the self-contained string table.
 */

describe('enum attributes', () => {
  it('mode: blank/absent defaults to inline; the two values pass; junk is rejected', () => {
    expect(parseMode(null)).toEqual({ ok: true, value: 'inline' })
    expect(parseMode('')).toEqual({ ok: true, value: 'inline' })
    expect(parseMode('launcher')).toEqual({ ok: true, value: 'launcher' })
    expect(parseMode('modal')).toEqual({ ok: false })
  })

  it('room-mode: public default; private/sealed pass; junk rejected', () => {
    expect(parseRoomMode(null)).toEqual({ ok: true, value: 'public' })
    expect(parseRoomMode('sealed')).toEqual({ ok: true, value: 'sealed' })
    expect(parseRoomMode('hidden')).toEqual({ ok: false })
  })

  it('theme: auto default; light/dark pass; junk rejected', () => {
    expect(parseTheme(null)).toEqual({ ok: true, value: 'auto' })
    expect(parseTheme('dark')).toEqual({ ok: true, value: 'dark' })
    expect(parseTheme('midnight')).toEqual({ ok: false })
  })

  it('lang: auto default; en/es/pt pass; junk rejected', () => {
    expect(parseLang(null)).toEqual({ ok: true, value: 'auto' })
    expect(parseLang('pt')).toEqual({ ok: true, value: 'pt' })
    expect(parseLang('fr')).toEqual({ ok: false })
  })

  it('persistence: none default (the zero-trace embed default); localStorage passes', () => {
    expect(parsePersistence(null)).toEqual({ ok: true, value: 'none' })
    expect(parsePersistence('localStorage')).toEqual({ ok: true, value: 'localStorage' })
    expect(parsePersistence('indexeddb')).toEqual({ ok: false })
  })

  it('room-from: unset default; hash/path pass; junk rejected', () => {
    expect(parseRoomFrom(null)).toEqual({ ok: true, value: '' })
    expect(parseRoomFrom('hash')).toEqual({ ok: true, value: 'hash' })
    expect(parseRoomFrom('query')).toEqual({ ok: false })
  })
})

describe('features attribute', () => {
  it('blank/absent enables nothing (the plain-chat default)', () => {
    expect(parseFeatures(null).enabled.size).toBe(0)
    expect(parseFeatures('').enabled.size).toBe(0)
    expect(parseFeatures(' , ').enabled.size).toBe(0)
  })

  it('parses a comma list tolerating spaces and case', () => {
    const parsed = parseFeatures(' typing, Reactions ,TTL , panic ')
    expect([...parsed.enabled].sort()).toEqual(['panic', 'reactions', 'ttl', 'typing'])
    expect(parsed.unknown).toEqual([])
  })

  it('reports unknown tokens instead of crashing', () => {
    const parsed = parseFeatures('panic,board,files')
    expect([...parsed.enabled]).toEqual(['panic', 'files'])
    expect(parsed.unknown).toEqual(['board'])
  })
})

describe('relays attribute', () => {
  it('blank/absent means no relays configured (engine defaults apply)', () => {
    expect(parseRelays(null)).toEqual({ ok: true, value: null })
    expect(parseRelays('   ')).toEqual({ ok: true, value: null })
  })

  it('parses a comma-separated list, trimming entries', () => {
    expect(parseRelays('wss://a.example, wss://b.example ,')).toEqual({
      ok: true,
      value: ['wss://a.example', 'wss://b.example'],
    })
  })

  it('parses a JSON array of URLs (the issue\u2019s second spelling)', () => {
    expect(parseRelays('["wss://a.example","wss://b.example"]')).toEqual({
      ok: true,
      value: ['wss://a.example', 'wss://b.example'],
    })
  })

  it('rejects malformed JSON, non-arrays and non-string entries', () => {
    expect(parseRelays('[not json')).toEqual({ ok: false })
    expect(parseRelays('{"a":1}')).toEqual({ ok: false })
    expect(parseRelays('[1,2]')).toEqual({ ok: false })
  })
})

describe('room-from URL helper', () => {
  it('hash: reads the decoded fragment', () => {
    expect(roomFromUrl('hash', 'https://site.example/docs/#class-101')).toBe('class-101')
    expect(roomFromUrl('hash', 'https://site.example/#Mi%20Sala')).toBe('Mi Sala')
    expect(roomFromUrl('hash', 'https://site.example/path')).toBe('')
  })

  it('path: reads the last non-empty path segment', () => {
    expect(roomFromUrl('path', 'https://site.example/docs/lesson-2/')).toBe('lesson-2')
    expect(roomFromUrl('path', 'https://site.example/')).toBe('')
  })

  it('trims whitespace around the resolved candidate', () => {
    expect(roomFromUrl('hash', 'https://site.example/#%20room%20')).toBe('room')
  })
})

describe('locale resolution + string table', () => {
  it('pins explicit locales; auto follows the browser prefix; unknown falls back to en', () => {
    expect(resolveWidgetLocale('es', 'en-US')).toBe('es')
    expect(resolveWidgetLocale('auto', 'pt-BR')).toBe('pt')
    expect(resolveWidgetLocale('auto', 'es')).toBe('es')
    expect(resolveWidgetLocale('auto', 'en-US')).toBe('en')
    expect(resolveWidgetLocale('auto', 'fr-FR')).toBe('en')
    expect(resolveWidgetLocale('auto', undefined)).toBe('en')
    expect(resolveWidgetLocale('auto', '')).toBe('en')
  })

  it('ships complete tables for all three locales (same key set)', () => {
    const en = widgetStrings('en', undefined)
    const es = widgetStrings('es', undefined)
    const pt = widgetStrings('pt', undefined)
    expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort())
    expect(Object.keys(pt).sort()).toEqual(Object.keys(en).sort())
    for (const [key, value] of Object.entries(en)) {
      expect((es as unknown as Record<string, string>)[key], `es.${key}`).not.toBe('')
      expect((pt as unknown as Record<string, string>)[key], `pt.${key}`).not.toBe('')
      expect(value).not.toBe('')
    }
  })

  it('fill() substitutes {placeholders} and keeps unknown ones', () => {
    expect(fill('{count} in the room', { count: 3 })).toBe('3 in the room')
    expect(fill('no {missing} slot', {})).toBe('no {missing} slot')
  })
})
