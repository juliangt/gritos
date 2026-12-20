/**
 * Issue #438 — attribute parsing for `<gritos-chat>`: every attribute of
 * the element arrives as a string, so this module owns the one pure,
 * unit-testable pass from raw attribute text to the widget's typed config.
 *
 * Parsing follows the engine's configuration philosophy (#432): an INVALID
 * value is never silently swapped for a default where the embedder's intent
 * is ambiguous — enum attributes fall back to their documented default only
 * for UNSET/blank attributes; a recognized-but-unknown enum value or a bad
 * relay entry surfaces as a structured error the element renders and
 * reports through `gritos:error`.
 */

import type { WidgetLangChoice } from './strings'

/** The element's layout mode (the `mode` attribute). */
export type WidgetMode = 'inline' | 'launcher'
/** The room join mode (the `room-mode` attribute). */
export type WidgetRoomMode = 'public' | 'private' | 'sealed'
/** The theme choice (the `theme` attribute). */
export type WidgetTheme = 'light' | 'dark' | 'auto'
/** The engine persistence choice the widget accepts (the `persistence` attribute). */
export type WidgetPersistence = 'none' | 'localStorage'
/** Where the room name comes from when `room` is absent (the `room-from` attribute). */
export type WidgetRoomFrom = 'hash' | 'path'

/** The feature tokens the widget implements (the `features` attribute). */
export type WidgetFeature =
  | 'typing'
  | 'reactions'
  | 'replies'
  | 'ttl'
  | 'files'
  | 'panic'

/** Every feature token the parser recognizes — the implemented set. */
export const WIDGET_FEATURES: readonly WidgetFeature[] = [
  'typing',
  'reactions',
  'replies',
  'ttl',
  'files',
  'panic',
]

/** The documented attribute names of `<gritos-chat>` (observedAttributes). */
export const WIDGET_ATTRIBUTES = [
  'app-id',
  'room',
  'mode',
  'room-mode',
  'relays',
  'theme',
  'lang',
  'persistence',
  'nickname',
  'launcher-label',
  'features',
  'room-from',
] as const

export type WidgetAttributeName = (typeof WIDGET_ATTRIBUTES)[number]

/**
 * One parsed enum result: `ok` carries the accepted value; a recognized
 * attribute with an unknown value is `{ ok: false }` (the element reports
 * it), while an ABSENT/blank attribute is `{ ok: true, value: default }`.
 */
export type EnumParse<T extends string> = { ok: true; value: T } | { ok: false }

/** Parses `mode` (default `inline`). */
export function parseMode(raw: string | null): EnumParse<WidgetMode> {
  return parseEnum(raw, ['inline', 'launcher'], 'inline')
}

/** Parses `room-mode` (default `public`). */
export function parseRoomMode(raw: string | null): EnumParse<WidgetRoomMode> {
  return parseEnum(raw, ['public', 'private', 'sealed'], 'public')
}

/** Parses `theme` (default `auto`). */
export function parseTheme(raw: string | null): EnumParse<WidgetTheme> {
  return parseEnum(raw, ['light', 'dark', 'auto'], 'auto')
}

/** Parses `lang` (default `auto` — follows the browser). */
export function parseLang(raw: string | null): EnumParse<WidgetLangChoice> {
  return parseEnum(raw, ['en', 'es', 'pt', 'auto'], 'auto')
}

/** Parses `persistence` (default `none` — the zero-trace embed default). */
export function parsePersistence(raw: string | null): EnumParse<WidgetPersistence> {
  return parseEnum(raw, ['none', 'localStorage'], 'none')
}

/** Parses `room-from` (default unset — the `room` attribute wins). */
export function parseRoomFrom(raw: string | null): EnumParse<WidgetRoomFrom | ''> {
  return parseEnum(raw, ['hash', 'path', ''], '')
}

/** Shared enum pass: blank/null → the default; unknown → rejected. */
function parseEnum<T extends string>(
  raw: string | null,
  allowed: readonly T[],
  fallback: T,
): EnumParse<T> {
  if (raw === null || raw.trim() === '') return { ok: true, value: fallback }
  const value = raw.trim()
  return allowed.includes(value as T) ? { ok: true, value: value as T } : { ok: false }
}

export interface ParsedFeatures {
  /** The accepted feature set. */
  readonly enabled: ReadonlySet<WidgetFeature>
  /** Tokens that were not part of the widget's vocabulary (reported once). */
  readonly unknown: readonly string[]
}

/**
 * Parses the `features` attribute: a comma-separated token list (spaces
 * tolerated, case-insensitive). Unknown tokens are REPORTED (the element
 * warns once and carries on — a typo must be visible to the embedder, a
 * crash must not happen). Blank/absent → nothing enabled: the plain chat
 * default.
 */
export function parseFeatures(raw: string | null): ParsedFeatures {
  const enabled = new Set<WidgetFeature>()
  const unknown: string[] = []
  if (raw === null) return { enabled, unknown }
  for (const token of raw.split(',')) {
    const feature = token.trim().toLowerCase()
    if (feature === '') continue
    if ((WIDGET_FEATURES as readonly string[]).includes(feature)) {
      enabled.add(feature as WidgetFeature)
    } else {
      unknown.push(feature)
    }
  }
  return { enabled, unknown }
}

/**
 * Parses the `relays` attribute: a comma-separated list of `wss://` URLs,
 * or a JSON array of the same (the issue allows both spellings). Blank or
 * absent → `null` (no relays configured — the engine falls back to its
 * documented defaults). Malformed JSON or a non-array/non-string payload →
 * a rejected parse (`{ ok: false }`), never a guess. The ENTRIES themselves
 * are validated by the engine's relay gate (`validateRelayEntry`) at client
 * creation — this parser only decodes the shape.
 */
export function parseRelays(raw: string | null): { ok: true; value: string[] | null } | { ok: false } {
  if (raw === null || raw.trim() === '') return { ok: true, value: null }
  const text = raw.trim()
  if (text.startsWith('[') || text.startsWith('{')) {
    // A bracketed value is INTENDED as JSON — a malformed payload is a
    // rejected parse, never a comma-split of brace soup.
    try {
      const parsed: unknown = JSON.parse(text)
      if (!Array.isArray(parsed)) return { ok: false }
      if (!parsed.every((entry) => typeof entry === 'string')) return { ok: false }
      return { ok: true, value: (parsed as string[]).map((entry) => entry.trim()).filter((entry) => entry !== '') }
    } catch {
      return { ok: false }
    }
  }
  return { ok: true, value: text.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '') }
}

/**
 * The auto-room helper (`room-from="hash" | "path"`): resolves the room
 * name from the document URL. `hash` reads the URL fragment (decoded,
 * `#`-stripped); `path` reads the last non-empty path segment (decoded).
 * Returns `''` when nothing usable is present — the element then renders
 * its documented no-room state. The RESULT still passes through the
 * engine's room-name gate at join time (a junk fragment surfaces as the
 * structured `room_name_invalid` error, never a silent fallback).
 */
export function roomFromUrl(kind: WidgetRoomFrom, url: string): string {
  let candidate = ''
  try {
    const parsed = new URL(url, 'http://widget.local')
    if (kind === 'hash') {
      candidate = decodeURIComponent(parsed.hash.replace(/^#/, ''))
    } else {
      const segments = parsed.pathname.split('/').filter((segment) => segment !== '')
      candidate = segments.length > 0 ? decodeURIComponent(segments[segments.length - 1]) : ''
    }
  } catch {
    return ''
  }
  return candidate.trim()
}
