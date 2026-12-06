/**
 * The app mark (audit G1, shared since audit C9): the favicon artwork
 * (public/favicon.svg) inlined byte-for-byte so a BrandMark costs no extra
 * request and resolves under any deploy subpath (the build's `./` base).
 * It is deliberately NOT a member of the shared icon set (icons.tsx house
 * rules: monochrome 20×20 stroke glyphs) — this is brand artwork with its
 * own fixed palette and its own 32×32 grid. public/favicon.svg stays the
 * source of truth; keep the two in sync.
 *
 * Placements (audit C9): the onboarding screen above the wordmark (G1's
 * original spot, 48 px), the no-active-room empty state above the hint
 * (40 px) and the mobile drawer's header row beside the ✕ (20 px). The
 * boot screen (index.html) inlines the same artwork before React mounts.
 * Always decorative (`aria-hidden`, `focusable="false"`): the wordmark and
 * the surrounding copy already name the app, so screen readers never meet
 * a redundant "logo" stop.
 */
export function BrandMark(props: { size?: number; className?: string }) {
  const size = props.size ?? 48
  const className = props.className === undefined ? 'shrink-0' : `shrink-0 ${props.className}`
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" focusable="false" className={className}>
      <rect width="32" height="32" rx="7" fill="#1c1917" />
      <path
        d="M8 7h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8.6l-4.7 4.3A1 1 0 0 1 9 24.6V21H8a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z"
        fill="#fafaf9"
      />
      <path
        d="M16 9.6c.9 0 1.63.77 1.53 1.68l-.5 4.35a1.04 1.04 0 0 1-2.06 0l-.5-4.35c-.1-.91.63-1.68 1.53-1.68Z"
        fill="#1c1917"
      />
      <circle cx="16" cy="17.9" r="1.35" fill="#1c1917" />
    </svg>
  )
}
