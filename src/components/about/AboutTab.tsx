import type { ReactNode } from 'react'
import { useT, type TranslationKey } from '../../i18n/index'
import { readBuildInfo } from '../../lib/buildInfo'
import { ABOUT_CATALOG, APACHE_NOTICE_TEXT, MIT_PERMISSION_TEXT } from './aboutCatalog'

/**
 * About tab (issue #289, task 3): the fourth settings tab — a static, honest
 * front door. Philosophy first (six claims, never stronger than the README),
 * then the honest limits each with its own document, the library catalogue
 * rendered from `aboutCatalog.ts` in two clearly separated groups (shipped
 * vs build tooling), the license notice (the MIT copyright lines + the shared
 * MIT permission text, then each non-MIT library's own license block — since
 * issue #392 jsqr ships Apache-2.0 and must never sit under the MIT grant —
 * then gritos' own notice) and the project links.
 *
 * The tab is a STATELESS render: no state, no persistence, no network — the
 * only inputs are the catalogue constants, the baked build facts (issue
 * #384, read at render time so tests can stub the global) and the
 * dictionary. Every external
 * anchor carries the markdown renderer's house convention
 * (`target="_blank"` + `rel="noopener noreferrer"`) with a translated
 * discernible name, and every cell wraps freely: the layout targets the
 * 448px modal (and a 375px phone) — the library tables use fixed layout
 * with pinned column proportions so cells shrink and wrap instead of
 * forcing their min-content width (which overflowed the panel at 375px).
 */

/** The three base URLs of the project (issue #289), linked from the links
 * section — and, for the documents, from the honest limits. */
const REPOSITORY_URL = 'https://github.com/juliangt/gritos'
const SECURITY_POLICY_URL = 'https://github.com/juliangt/gritos/blob/main/SECURITY.md'
const LICENSE_URL = 'https://github.com/juliangt/gritos/blob/main/LICENSE'
const SECURITY_DOC_URL = 'https://github.com/juliangt/gritos/blob/main/docs/security.md'
const LIMITATIONS_DOC_URL = 'https://github.com/juliangt/gritos/blob/main/docs/limitations.md'

/** The catalogue split once at module scope: a pure filter over the constant
 * array (never hardcoded names), so the component itself stays a plain
 * render with nothing to recompute. The license notice needs the split one
 * level finer (issue #392): only MIT entries' copyright lines sit above the
 * MIT permission text, and every non-MIT entry gets its own license block
 * with the appendix notice its license requires. */
const RUNTIME_LIBRARIES = ABOUT_CATALOG.filter((entry) => entry.scope === 'runtime')
const BUILD_LIBRARIES = ABOUT_CATALOG.filter((entry) => entry.scope === 'build')
const MIT_RUNTIME_LIBRARIES = RUNTIME_LIBRARIES.filter((entry) => entry.license === 'MIT')
const NON_MIT_RUNTIME_LIBRARIES = RUNTIME_LIBRARIES.filter((entry) => entry.license !== 'MIT')

/** Philosophy — each principle renders one definition row: the bold lead
 * (dt) over its one-line claim (dd). */
const PRINCIPLES: { titleKey: TranslationKey; bodyKey: TranslationKey }[] = [
  { titleKey: 'about.principleNoServerTitle', bodyKey: 'about.principleNoServer' },
  { titleKey: 'about.principleNoAccountsTitle', bodyKey: 'about.principleNoAccounts' },
  { titleKey: 'about.principleEphemeralTitle', bodyKey: 'about.principleEphemeral' },
  { titleKey: 'about.principleEncryptedTitle', bodyKey: 'about.principleEncrypted' },
  { titleKey: 'about.principleOpenWebTitle', bodyKey: 'about.principleOpenWeb' },
  { titleKey: 'about.principleOpenSourceTitle', bodyKey: 'about.principleOpenSource' },
]

/** Honest limits — each prose note carries its own document link; the four
 * limits point at exactly the two docs the issue names (security model,
 * limitations). */
const LIMITS: { noteKey: TranslationKey; linkKey: TranslationKey; href: string }[] = [
  { noteKey: 'about.limitRelays', linkKey: 'about.limitLinkSecurity', href: SECURITY_DOC_URL },
  { noteKey: 'about.limitMeshSize', linkKey: 'about.limitLinkLimits', href: LIMITATIONS_DOC_URL },
  { noteKey: 'about.limitNoOffline', linkKey: 'about.limitLinkLimits', href: LIMITATIONS_DOC_URL },
  {
    noteKey: 'about.limitNotPostQuantum',
    linkKey: 'about.limitLinkSecurity',
    href: SECURITY_DOC_URL,
  },
]

/** One external anchor in the house markdown-renderer convention
 * (lib/markdown/render.tsx): `target="_blank"` + `rel="noopener noreferrer"`,
 * the accent underline, and a discernible translated name — never a bare
 * URL. The label is passed already resolved through `t` by the caller. */
function ExternalLink(props: { href: string; label: string }) {
  return (
    <a
      href={props.href}
      target="_blank"
      rel="noopener noreferrer"
      className="break-words text-accent underline underline-offset-2"
    >
      {props.label}
    </a>
  )
}

/** One titled section in the F1/E5 heading vocabulary (PrivacyTab's
 * section pattern): an `h3 text-sm font-semibold` over the content. */
function AboutSection(props: { headingKey: TranslationKey; children: ReactNode }) {
  const t = useT()
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-border bg-bg/50 p-3.5">
      <h3 className="text-sm font-semibold">{t(props.headingKey)}</h3>
      {props.children}
    </section>
  )
}

export function AboutTab() {
  const t = useT()
  // Issue #384 — the baked build facts, read at render time (not module
  // load) so tests pin sections with `vi.stubGlobal` fixtures.
  const buildInfo = readBuildInfo()
  return (
    <div className="flex flex-col gap-3">
      {/* 1. Philosophy: six modest claims as a definition list (lead + line). */}
      <AboutSection headingKey="about.philosophyHeading">
        <dl className="flex flex-col gap-2">
          {PRINCIPLES.map((principle) => (
            <div key={principle.titleKey} className="flex flex-col gap-0.5">
              <dt className="text-sm font-medium">{t(principle.titleKey)}</dt>
              <dd className="text-xs break-words text-muted">{t(principle.bodyKey)}</dd>
            </div>
          ))}
        </dl>
      </AboutSection>

      {/* 2. Honest limits: each trade-off stated plainly, with its own link
          to the document that carries the full reasoning. */}
      <AboutSection headingKey="about.limitsHeading">
        <ul className="flex flex-col gap-2">
          {LIMITS.map((limit) => (
            <li key={limit.noteKey} className="text-xs break-words text-muted">
              {t(limit.noteKey)} <ExternalLink href={limit.href} label={t(limit.linkKey)} />
            </li>
          ))}
        </ul>
      </AboutSection>

      {/* 3. Libraries: two real tables over the catalogue scopes. The group
          headings are h4 under the section's h3; the names come from
          ABOUT_CATALOG filtered by scope, never hardcoded. Both tables are
          table-fixed with pinned column proportions: an auto-layout table
          keeps its min-content width and overflowed the 309px panel at a
          375px viewport (smoke, issue #289) — fixed layout lets every cell
          wrap instead. */}
      <AboutSection headingKey="about.librariesHeading">
        <h4 className="text-sm font-medium">{t('about.librariesRuntimeHeading')}</h4>
        <table className="w-full table-fixed text-xs">
          <colgroup>
            <col className="w-[27%]" />
            <col className="w-[16%]" />
            <col className="w-[27%]" />
            <col className="w-[30%]" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="py-1 pr-2 break-words text-left font-medium">
                {t('about.libColumnLibrary')}
              </th>
              <th scope="col" className="py-1 pr-2 break-words text-left font-medium">
                {t('about.libColumnVersion')}
              </th>
              <th scope="col" className="py-1 pr-2 break-words text-left font-medium">
                {t('about.libColumnRole')}
              </th>
              <th scope="col" className="py-1 break-words text-left font-medium">
                {t('about.libColumnCopyright')}
              </th>
            </tr>
          </thead>
          <tbody>
            {RUNTIME_LIBRARIES.map((entry) => (
              <tr key={entry.name} className="border-t border-border align-top">
                <td className="py-1.5 pr-2 break-words">
                  <ExternalLink href={entry.repository} label={entry.name} />
                </td>
                <td className="py-1.5 pr-2 font-mono">{entry.version}</td>
                {/* The catalogue keeps `roleKey` a plain string so
                    aboutCatalog.ts stays dependency-free (no i18n import);
                    the cast is pinned by the drift guard
                    (tests/aboutCatalog.test.ts pins every key to the
                    about.* namespace) and by tests/aboutTab.test.tsx,
                    which asserts every key resolves to real copy. */}
                <td className="py-1.5 pr-2 break-words text-muted">
                  {t(entry.roleKey as TranslationKey)}
                </td>
                {/* License + copyright merged into one cell at the modal's
                    448px budget: the license as the small muted prefix, the
                    catalogue's verbatim copyright line after it. */}
                <td className="py-1.5 break-words">
                  <span className="text-muted">{entry.license}</span> {entry.copyright}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="mt-2 flex flex-col gap-1 border-t border-border pt-3">
          <h4 className="text-sm font-medium">{t('about.librariesBuildHeading')}</h4>
          {/* The honesty line: this tooling never runs in the visitor's
              browser — the group must never read as something shipped. */}
          <p className="text-xs break-words text-muted">{t('about.librariesBuildIntro')}</p>
          <table className="w-full table-fixed text-xs">
            <colgroup>
              <col className="w-[50%]" />
              <col className="w-[22%]" />
              <col className="w-[28%]" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="py-1 pr-2 break-words text-left font-medium">
                  {t('about.libColumnLibrary')}
                </th>
                <th scope="col" className="py-1 pr-2 break-words text-left font-medium">
                  {t('about.libColumnVersion')}
                </th>
                <th scope="col" className="py-1 break-words text-left font-medium">
                  {t('about.libColumnLicense')}
                </th>
              </tr>
            </thead>
            <tbody>
              {BUILD_LIBRARIES.map((entry) => (
                <tr key={entry.name} className="border-t border-border align-top">
                  <td className="py-1.5 pr-2 break-words">
                    <ExternalLink href={entry.repository} label={entry.name} />
                  </td>
                  <td className="py-1.5 pr-2 font-mono">{entry.version}</td>
                  <td className="py-1.5 break-words text-muted">{entry.license}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </AboutSection>

      {/* 4. This build (issue #384): the version + commit baked from git at
          build time (`__GRITOS_BUILD_INFO__`, src/lib/buildInfo.ts) — the
          same facts the sidebar's BuildStamp shows in the shell's
          bottom-left corner, here with labels and the FULL sha (the stamp
          shortens it; this is the surface where the exact build can be
          read out for a bug report). The measured-honesty rule renders the
          whole section away when the build environment had no git facts —
          never a placeholder row. */}
      {buildInfo.version !== null || buildInfo.commit !== null ? (
        <AboutSection headingKey="about.buildHeading">
          <div className="flex flex-col gap-1 text-xs">
            {buildInfo.version !== null && (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-muted">{t('about.buildVersionLabel')}</span>
                <span className="font-mono break-all text-right">{buildInfo.version}</span>
              </div>
            )}
            {buildInfo.commit !== null && (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-muted">{t('about.buildCommitLabel')}</span>
                <span className="font-mono break-all text-right">{buildInfo.commit}</span>
              </div>
            )}
          </div>
        </AboutSection>
      ) : null}

      {/* 5. License notice: the intro, the MIT-shipped copyright lines, the
          MIT permission text ONCE (a plain quiet paragraph — never a <pre>:
          the authored line breaks stay via whitespace-pre-line while long
          lines wrap at 375px), then each non-MIT library's own license block
          (issue #392: jsqr ships Apache-2.0 — its copyright line must never
          sit under the MIT grant, so it carries the appendix notice its
          license requires instead), then gritos' own notice. */}
      <AboutSection headingKey="about.licenseHeading">
        <p className="text-xs break-words text-muted">{t('about.licenseIntro')}</p>
        <div className="flex flex-col gap-0.5">
          {MIT_RUNTIME_LIBRARIES.map((entry) => (
            <p key={entry.name} className="text-xs break-words text-muted">
              {entry.copyright}
            </p>
          ))}
        </div>
        <p className="whitespace-pre-line text-xs leading-relaxed break-words text-muted">
          {MIT_PERMISSION_TEXT}
        </p>
        {NON_MIT_RUNTIME_LIBRARIES.map((entry) => (
          <div key={entry.name} className="mt-2 flex flex-col gap-0.5">
            <p className="text-xs break-words text-muted">
              <span className="font-medium">{entry.license}</span> — {entry.name}
            </p>
            <p className="text-xs break-words text-muted">{entry.copyright}</p>
            <p className="whitespace-pre-line text-xs leading-relaxed break-words text-muted">
              {APACHE_NOTICE_TEXT}
            </p>
          </div>
        ))}
        <p className="text-xs break-words text-muted">
          {t('about.licenseOwnLine')}{' '}
          <ExternalLink href={LICENSE_URL} label={t('about.linksLicense')} />
        </p>
      </AboutSection>

      {/* 6. Project links: three discernible names over the base URLs. */}
      <AboutSection headingKey="about.linksHeading">
        <ul className="flex flex-col gap-1 text-sm">
          <li>
            <ExternalLink href={REPOSITORY_URL} label={t('about.linksRepository')} />
          </li>
          <li>
            <ExternalLink href={SECURITY_POLICY_URL} label={t('about.linksSecurity')} />
          </li>
          <li>
            <ExternalLink href={LICENSE_URL} label={t('about.linksLicense')} />
          </li>
        </ul>
      </AboutSection>
    </div>
  )
}
