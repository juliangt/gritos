/**
 * Issue #103 phase 4 — human-readable file sizes for the pre-send dialog
 * and the transfer cards. Display-only: the engine's byte counts stay the
 * source of truth everywhere else. Issue #119: the decimal separator
 * follows the app locale ('16,0 KB' under es).
 *
 * Issue #437 — the locale read is INVERTED: this module no longer imports
 * the i18n runtime, because the stats engine (`statsHud.ts`, part of the
 * base SDK graph) reads through here and that static edge dragged the
 * whole i18n/store graph onto the base `@gritos/core` bundle. The i18n
 * runtime registers its live resolver at ITS module load
 * (`setFileSizeLocaleReader`, wired from `src/i18n/index.ts`), so the SPA
 * behaves byte-identically (the runtime is always loaded before any
 * render, and every read stays locale-live). A host without the i18n
 * runtime — an SDK embed, a bare test — falls back to the browser
 * language with the same prefix rule the i18n resolver's own `'auto'`
 * branch applies (`'es*'` → `,` separator), so a bare engine formats
 * honestly too.
 */

/** The live locale resolver, installed by the i18n runtime (null before). */
let readLocale: (() => string) | null = null

/**
 * Registers the i18n runtime's locale resolver. Every later
 * `formatFileSize` call reads through it (locale-live: a runtime locale
 * switch applies to the next call, exactly as before).
 */
export function setFileSizeLocaleReader(read: () => string): void {
  readLocale = read
}

/** The effective locale: the registered resolver, else the browser default. */
function currentLocale(): string {
  if (readLocale !== null) return readLocale()
  const language =
    typeof navigator !== 'undefined' && typeof navigator.language === 'string'
      ? navigator.language.toLowerCase()
      : ''
  return language.startsWith('pt') ? 'pt' : language.startsWith('es') ? 'es' : 'en'
}

/** 700 → '700 B'; 16 356 → '16.0 KB'; 5 MB → '5.0 MB' (one decimal). */
export function formatFileSize(bytes: number): string {
  const decimalSeparator = currentLocale() === 'es' ? ',' : '.'
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1).replace('.', decimalSeparator)} KB`
  return `${(kb / 1024).toFixed(1).replace('.', decimalSeparator)} MB`
}
