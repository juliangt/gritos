import type { ReactElement } from 'react'
import { readBuildInfo, type BuildInfo } from '../../lib/buildInfo'

/**
 * The build stamp (issue #384): the deployed version + commit as one tiny
 * muted mono line, mounted beneath the sidebar identity footer's nickname
 * row — the bottom-left corner of the desktop shell, inherited by the
 * mobile drawer (the sidebar renders there too). Since issue #414 it also
 * mounts on the onboarding screen's bottom-left corner, so a pre-identity
 * user (first visit, post-wipe) can name their version in a bug report.
 *
 * Deliberately NON-interactive: no link (no hit-area obligations, no
 * focus slot in the shell's keyboard order) — the `title` tooltip carries
 * the full sha for the curious, and the About tab repeats the facts for
 * phones whose drawer stays closed. The facts are baked at build time
 * (the `__GRITOS_BUILD_INFO__` define, src/lib/buildInfo.ts) — never
 * fetched. Fact strings stay raw (no `t()`), the aboutCatalog dependency
 * tables' exact precedent: "v1.1.6 · fa7a197" is locale-neutral, and the
 * ' · ' separator is the StatsHud chip's own vocabulary.
 *
 * Honesty rule (StatsHud R3): an undeterminable fact renders NOTHING —
 * both fields null unmounts the stamp entirely; a null version still
 * shows the commit, never an "unknown" placeholder. Props override the
 * baked facts so tests pin exact renderings without stubbing globals.
 */
export function BuildStamp(props: {
  /** Overrides the baked version (tests). */
  version?: string | null
  /** Overrides the baked commit — expected FULL; the stamp shows 7 chars. */
  commit?: string | null
  /** Extra classes appended to the stamp's own. */
  className?: string
}): ReactElement | null {
  const info: BuildInfo =
    props.version !== undefined || props.commit !== undefined
      ? { version: props.version ?? null, commit: props.commit ?? null }
      : readBuildInfo()
  if (info.version === null && info.commit === null) return null
  const shortCommit = info.commit === null ? null : info.commit.slice(0, 7)
  // The tooltip only ever ADDS information: the full sha behind the short
  // form. With no sha (or a ≤7-char one) the visible text is already the
  // whole fact — no redundant tooltip.
  const title =
    info.commit !== null && info.commit.length > 7
      ? [info.version, info.commit].filter((part) => part !== null).join(' · ')
      : undefined
  return (
    <p className={'font-mono text-xs leading-tight text-muted' + (props.className ? ` ${props.className}` : '')} title={title}>
      {info.version}
      {info.version !== null && shortCommit !== null && (
        <span aria-hidden="true" className="text-muted">
          {' · '}
        </span>
      )}
      {shortCommit}
    </p>
  )
}
