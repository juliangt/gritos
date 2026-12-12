import { describe, expect, it } from 'vitest'
import licenseText from '../LICENSE?raw'
import packageJsonRaw from '../package.json?raw'
import packageLockRaw from '../package-lock.json?raw'
import { ABOUT_CATALOG, MIT_PERMISSION_TEXT } from '../src/components/about/aboutCatalog'

/**
 * Drift guard for the library catalogue (issue #289, task 1). The About page
 * and the third-party notice render a hand-pinned copy of the dependency
 * data; a bump, an added package or a relicense would otherwise silently
 * ship a stale notice — exactly the gap the issue reports, since the
 * production bundle contains zero license or copyright occurrences (the
 * minifier strips them). These assertions fail whenever the catalogue and
 * the manifests disagree:
 *
 *  1. every package declared in `package.json` (`dependencies` ∪
 *     `devDependencies`) has a catalogue entry, and every catalogue entry is
 *     still declared — or is one of the three transitive runtime packages
 *     pinned by name;
 *  2. every catalogue version is the INSTALLED one, so a bump without a
 *     catalogue edit fails;
 *  3. the three transitive runtime packages are catalogued (they appear in
 *     no manifest field, so check 1 cannot see them);
 *  4. every catalogue license matches the installed package's `license`
 *     field.
 *
 * Plus the invariants the notice is built on: the `runtime` scope equals the
 * shipped bundle exactly (so a build tool can never be announced as running
 * in the browser, and the two build-time `dependencies` — Tailwind — stay
 * out of it), every runtime entry carries one of the licenses the notice
 * renders (MIT for all but jsqr — Apache-2.0 — since issue #392), the
 * catalogue covers exactly 27 entries (9 runtime + 18 build) so a deletion
 * fails loudly, and `MIT_PERMISSION_TEXT` is the repo-root LICENSE's
 * permission block verbatim (gritos' own notice line, groundwork for
 * task 2).
 *
 * Both manifests are read through vite's `?raw` transform (no `node:fs` —
 * the project deliberately ships no Node types), so the assertions run
 * against the exact bytes on disk.
 */

const packageJson = JSON.parse(packageJsonRaw) as {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/** Every package the manifests declare, keyed by name. */
const DECLARED: Record<string, string> = {
  ...packageJson.dependencies,
  ...packageJson.devDependencies,
}

const packageLock = JSON.parse(packageLockRaw) as {
  lockfileVersion?: number
  packages?: Record<string, { version?: string; license?: string }>
}

/**
 * The lock file's record of one installed package (`packages[
 * "node_modules/<name>"]`, the hoisted top-level install the bundle
 * imports). Fails loudly when the package is not installed or when the v3
 * fields this guard relies on are absent, instead of comparing `undefined`
 * against a pinned value.
 */
function installed(name: string): { version: string; license: string } {
  const entry = packageLock.packages?.[`node_modules/${name}`]
  expect(
    entry,
    `package-lock.json records no "node_modules/${name}" — the catalogue lists a package that is not installed`,
  ).toBeDefined()
  expect(entry!.version, `"node_modules/${name}" has no recorded version`).toBeDefined()
  expect(entry!.license, `"node_modules/${name}" has no recorded license`).toBeDefined()
  return { version: entry!.version!, license: entry!.license! }
}

/**
 * The three packages that reach the bundle as dependencies of a dependency
 * — `scheduler` via react-dom, `@trystero-p2p/core` via the nostr package
 * and `@noble/secp256k1` via the core. They appear in no `package.json`
 * field, so the declared-vs-catalogued sweep cannot see them; this list
 * pins them by name.
 */
const TRANSITIVE_RUNTIME = ['scheduler', '@trystero-p2p/core', '@noble/secp256k1']

/**
 * The only two packages declared in `dependencies` that do not ship: they
 * are build-time tools. The exception is pinned so the sweep keeps
 * accepting them while the runtime-scope check keeps them out of the
 * shipped group. If the housekeeping PR the issue leaves out of scope
 * moves them to `devDependencies`, this list — not the catalogue — is what
 * changes.
 */
const BUILD_TIME_IN_DEPENDENCIES = ['tailwindcss', '@tailwindcss/vite']

/**
 * The shipped bundle, derived: every declared `dependencies` package minus
 * the build-time exception, plus the pinned transitive runtime packages.
 * The catalogue's `runtime` scope must equal this set exactly.
 */
const SHIPPED_RUNTIME = new Set([
  ...Object.keys(packageJson.dependencies ?? {}).filter(
    (name) => !BUILD_TIME_IN_DEPENDENCIES.includes(name),
  ),
  ...TRANSITIVE_RUNTIME,
])

const byName = new Map(ABOUT_CATALOG.map((entry) => [entry.name, entry]))

describe('catalogue ⇄ package.json (issue #289, task 1)', () => {
  it('has one entry per package name', () => {
    // A duplicate name would render one library twice (and its notice line
    // twice); the drift checks below assume uniqueness.
    expect(ABOUT_CATALOG.length, 'duplicate package names in the catalogue').toBe(
      new Set(ABOUT_CATALOG.map((entry) => entry.name)).size,
    )
  })

  it('covers every declared dependency', () => {
    // A dependency added to package.json must join the catalogue with its
    // installed version, license and copyright line before anything ships
    // a notice that omits it.
    for (const name of Object.keys(DECLARED)) {
      expect(
        byName.has(name),
        `"${name}" is declared in package.json but missing from the catalogue — ` +
          'add it with its installed version, license and copyright line',
      ).toBe(true)
    }
  })

  it('lists no package that is no longer declared or pinned transitive', () => {
    // The reverse drift: a catalogue entry whose declaration disappeared is
    // a stale notice row. Transitive runtime packages are the only
    // exemption, and they are pinned explicitly in TRANSITIVE_RUNTIME.
    for (const entry of ABOUT_CATALOG) {
      expect(
        entry.name in DECLARED || TRANSITIVE_RUNTIME.includes(entry.name),
        `"${entry.name}" is catalogued but no longer declared in package.json — ` +
          'drop the entry or pin it as a transitive runtime package',
      ).toBe(true)
    }
  })

  it('keeps the build-time exception pinned to `dependencies`', () => {
    // BUILD_TIME_IN_DEPENDENCIES only makes sense while Tailwind sits in
    // `dependencies`; if the housekeeping PR moves it, this forces the
    // exception (and its comment) to be revisited instead of rotting.
    for (const name of BUILD_TIME_IN_DEPENDENCIES) {
      expect(
        packageJson.dependencies?.[name],
        `"${name}" left \`dependencies\` — update BUILD_TIME_IN_DEPENDENCIES in this test ` +
          '(the move is tracked as a separate housekeeping PR)',
      ).toBeDefined()
    }
  })

  it('matches the runtime scope to the shipped bundle exactly', () => {
    // The About page presents the runtime group as "in the app": a build
    // tool that leaked into this scope would be announced as running in the
    // visitor's browser, and a shipped package missing from it would ship
    // without its notice. Both directions are asserted, so the scope cannot
    // drift either way — the build-scope Tailwind entries (declared in
    // `dependencies`, see BUILD_TIME_IN_DEPENDENCIES) stay out of the
    // runtime group by construction.
    const runtimeCatalogue = new Set(
      ABOUT_CATALOG.filter((entry) => entry.scope === 'runtime').map((entry) => entry.name),
    )
    for (const name of SHIPPED_RUNTIME) {
      expect(
        runtimeCatalogue.has(name),
        `"${name}" ships in the bundle but is not runtime-scope in the catalogue`,
      ).toBe(true)
    }
    for (const name of runtimeCatalogue) {
      expect(
        SHIPPED_RUNTIME.has(name),
        `"${name}" is runtime-scope in the catalogue but is not shipped`,
      ).toBe(true)
    }
  })
})

describe('catalogue ⇄ installed packages (issue #289, task 1)', () => {
  it('reads a v3 lock file', () => {
    // The version and license checks below rely on package-lock v3
    // recording both fields for every entry. A different lock format must
    // fail closed here rather than compare `undefined` against the
    // catalogue.
    expect(packageLock.lockfileVersion).toBe(3)
  })

  it('records the installed version of every entry', () => {
    // The notice advertises versions the bundle actually contains: a bump
    // that lands without a catalogue edit (a Dependabot PR, for one) fails
    // here against package-lock's installed version.
    for (const entry of ABOUT_CATALOG) {
      const { version } = installed(entry.name)
      expect(
        version,
        `${entry.name}: catalogue pins ${entry.version}, package-lock installs ${version}`,
      ).toBe(entry.version)
    }
  })

  it('records the license the installed package ships', () => {
    // The notice renders the catalogue's SPDX identifier, so a relicensed
    // or re-packaged dependency must fail here rather than ship a wrong
    // license claim.
    for (const entry of ABOUT_CATALOG) {
      const { license } = installed(entry.name)
      expect(
        license,
        `${entry.name}: catalogue claims ${entry.license}, package-lock records ${license}`,
      ).toBe(entry.license)
    }
  })

  it('lists the three transitive runtime packages', () => {
    // scheduler (react-dom's), @trystero-p2p/core (the nostr package's) and
    // @noble/secp256k1 (the core's) appear in no package.json field, so the
    // declared-dependency sweep cannot see them; the shipped notice covers
    // them, so their presence is pinned by name. Their version and license
    // drift is covered by the installed checks above — a lock file without
    // them fails `installed()`.
    for (const name of TRANSITIVE_RUNTIME) {
      const entry = byName.get(name)
      expect(
        entry,
        `${name} is missing from the catalogue — it ships as a transitive dependency`,
      ).toBeDefined()
      expect(entry!.scope, `${name} must be catalogued as runtime scope`).toBe('runtime')
      expect(entry!.transitive, `${name} must be marked transitive`).toBe(true)
    }
  })
})

describe('catalogue invariants (issue #289, task 1)', () => {
  it('covers exactly 27 entries — 9 runtime and 18 build', () => {
    // The totals are the issue's verified facts (eight packages shipped
    // then; jsqr, the QR scanner of issue #392, grew the runtime group to
    // nine), and eighteen direct packages build and verify the bundle. A
    // deleted entry fails here (and in the sweep above) instead of
    // silently shrinking the notice; a genuinely new package grows the
    // counts.
    expect(ABOUT_CATALOG.length).toBe(27)
    expect(ABOUT_CATALOG.filter((entry) => entry.scope === 'runtime').length).toBe(9)
    expect(ABOUT_CATALOG.filter((entry) => entry.scope === 'build').length).toBe(18)
  })

  it('keeps every runtime-scope entry to the licenses the notice renders', () => {
    // The shipped notice renders MIT's grant text and (since issue #392)
    // per-entry sections for the non-MIT license; a runtime dependency
    // outside those two licenses must trip this guard before the page
    // makes a claim the rendered grants do not cover. jsqr is the ONE
    // deliberate Apache-2.0 entry (its section carries the appendix notice
    // that license requires); TypeScript, the other Apache-2.0 package, is
    // build scope and never ships.
    const NON_MIT_RUNTIME: Record<string, string> = { jsqr: 'Apache-2.0' }
    for (const entry of ABOUT_CATALOG.filter((candidate) => candidate.scope === 'runtime')) {
      if (entry.name in NON_MIT_RUNTIME) {
        expect(entry.license, `${entry.name}: the pinned non-MIT license drifted`).toBe(
          NON_MIT_RUNTIME[entry.name],
        )
      } else {
        expect(entry.license, `${entry.name}: unexpected license — the notice must cover it`).toBe(
          'MIT',
        )
      }
    }
  })

  it('gives every entry its own about.* role key', () => {
    // The role lines resolve through i18n in the About tab (task 3): a
    // duplicated key would render one library's role for another, and a key
    // outside the about.* namespace would break the contract the catalogue
    // documents.
    const keys = ABOUT_CATALOG.map((entry) => entry.roleKey)
    expect(new Set(keys).size, 'duplicate role keys in the catalogue').toBe(keys.length)
    for (const key of keys) {
      expect(key.startsWith('about.'), `"${key}" must live under the about.* i18n namespace`).toBe(
        true,
      )
    }
  })
})

describe("gritos' own notice (issue #289, task 2 groundwork)", () => {
  it('reproduces the permission block of the repo-root LICENSE verbatim', () => {
    // MIT_PERMISSION_TEXT is the LICENSE's grant text minus the copyright
    // line, byte for byte (line breaks included): the notice renders the
    // catalogue's copyright lines followed by this text, so the constant
    // and the LICENSE file it mirrors can never diverge. tests/license.
    // test.ts guards the LICENSE itself — this pins the constant to it.
    expect(licenseText).toContain(MIT_PERMISSION_TEXT)
    expect(MIT_PERMISSION_TEXT).toContain('Permission is hereby granted, free of charge')
    expect(MIT_PERMISSION_TEXT).toContain(
      'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.',
    )
    // "WITHOUT the copyright line": the constant stays the permission block
    // only — the notice supplies the copyright lines separately.
    expect(MIT_PERMISSION_TEXT).not.toContain('Copyright (c)')
  })

  it('states the copyright holder gritos licenses under', () => {
    // Overlaps tests/license.test.ts deliberately: task 2 builds the
    // notice's own MIT line from this exact string, so it is pinned here
    // too.
    expect(licenseText).toContain('Copyright (c) 2026 Julián Garcia Tuñón')
  })
})
