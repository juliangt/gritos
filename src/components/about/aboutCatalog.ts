/**
 * Library catalogue (issue #289, task 1): one entry per library gritos is
 * built on — the single source of truth behind the About page's libraries
 * section (task 3) and the standalone third-party notice file (task 2). The
 * list doubles as the app's third-party notice: MIT's "the above copyright
 * notice and this permission notice shall be included in all copies or
 * substantial portions of the Software" clause is only satisfied because
 * these literals exist, since the minifier strips the license headers from
 * the sources and a production bundle would otherwise ship zero copyright
 * lines. One shipped library is NOT MIT (issue #392): the jsqr QR scanner
 * is Apache-2.0-licensed — the notice renders its own license section with
 * the appendix notice that license requires, and the drift guards pin the
 * split, so a relicensed dependency fails the suite instead of riding a
 * grant it does not carry.
 *
 * Pure static data — no imports, no DOM, no React. It must never derive its
 * fields from `package.json` or `package-lock.json`: the UI would bundle
 * the whole manifests, and a catalogue that computes its data could never
 * disagree with what was verified. Instead every version, license and
 * copyright line is pinned to the installed release, and
 * `tests/aboutCatalog.test.ts` re-compares the pinned values against both
 * manifests (read through vite's `?raw` transform there) on every run, so
 * a bump, an added package or a relicensed dependency fails the suite
 * instead of silently staling the notice.
 *
 * Two scopes keep build tooling from being read as something that runs in
 * the visitor's browser:
 *
 *  - `runtime`: shipped in the bundle — the six direct dependencies that
 *    reach it plus three transitive ones (`scheduler` via react-dom;
 *    `@trystero-p2p/core` and `@noble/secp256k1` via the Trystero nostr
 *    package). `tailwindcss` and `@tailwindcss/vite` are declared in
 *    `dependencies` but are build-time only — they stay `build`.
 *  - `build`: the direct build and development packages. Not shipped.
 *
 * All versions, licenses and copyright lines were extracted from the
 * installed packages and `package-lock.json` v3 (which records an
 * installed `version` and `license` for every entry).
 */

/** Where a library ends up: in the shipped bundle or only in the toolchain. */
export type CatalogScope = 'runtime' | 'build'

/** One catalogued library, pinned to the installed release. */
export interface LibraryEntry {
  /** npm package name, exactly as `package-lock.json` records it. */
  name: string
  /** Exact installed version (lock file `packages["node_modules/<name>"].version`). */
  version: string
  /** `runtime` entries ship in the bundle; `build` entries do not. */
  scope: CatalogScope
  /** SPDX license identifier of the installed release (lock file `license`). */
  license: string
  /**
   * Copyright line rendered above the permission text, taken from the
   * package's LICENSE — or from its source headers when it ships none
   * (qrcode-generator). Plain text only: eslint's line embeds
   * `<www.openjsf.org>`, which must never be interpreted as markup.
   */
  copyright: string
  /** Canonical repository URL the About page links. */
  repository: string
  /**
   * i18n key of the one-line role ("what it does here"). Plain `string`
   * for now: the `about.*` keys themselves land with the About tab
   * (issue #289, task 3), which resolves them through `t`.
   */
  roleKey: string
  /**
   * True when the package reaches the bundle as a dependency of another
   * dependency instead of being declared in `package.json`. The three
   * transitive runtime packages are pinned by name in the drift guard,
   * since the declared-dependency sweep cannot see them.
   */
  transitive: boolean
}

/**
 * The catalogue: runtime entries first, build entries after. Order is the
 * presentation order for the About page and the notice file; a new library
 * joins its scope group.
 */
export const ABOUT_CATALOG: LibraryEntry[] = [
  // React and its DOM renderer point at the repository React's own package
  // metadata records (github.com/react/react) — the same convention the
  // issue prescribes for Trystero.
  {
    name: 'react',
    version: '19.3.1',
    scope: 'runtime',
    license: 'MIT',
    copyright: 'Copyright (c) Meta Platforms, Inc. and affiliates.',
    repository: 'https://github.com/react/react',
    roleKey: 'about.libReactRole',
    transitive: false,
  },
  {
    name: 'react-dom',
    version: '19.3.1',
    scope: 'runtime',
    license: 'MIT',
    copyright: 'Copyright (c) Meta Platforms, Inc. and affiliates.',
    repository: 'https://github.com/react/react',
    roleKey: 'about.libReactDomRole',
    transitive: false,
  },
  // Transitive: react-dom's cooperative scheduler, shipped with it.
  {
    name: 'scheduler',
    version: '0.28.0',
    scope: 'runtime',
    license: 'MIT',
    copyright: 'Copyright (c) Meta Platforms, Inc. and affiliates.',
    repository: 'https://github.com/react/react',
    roleKey: 'about.libSchedulerRole',
    transitive: true,
  },
  {
    name: 'zustand',
    version: '5.1.0',
    scope: 'runtime',
    license: 'MIT',
    copyright: 'Copyright (c) 2019 Paul Henschel',
    repository: 'https://github.com/pmndrs/zustand',
    roleKey: 'about.libZustandRole',
    transitive: false,
  },
  {
    name: '@trystero-p2p/nostr',
    version: '0.27.0',
    scope: 'runtime',
    license: 'MIT',
    copyright: 'Copyright (c) 2021 Dan Motzenbecker',
    repository: 'https://github.com/dmotz/trystero',
    roleKey: 'about.libTrysteroRole',
    transitive: false,
  },
  // Transitive: the transport library's core, shipped through it.
  {
    name: '@trystero-p2p/core',
    version: '0.27.0',
    scope: 'runtime',
    license: 'MIT',
    copyright: 'Copyright (c) 2021 Dan Motzenbecker',
    repository: 'https://github.com/dmotz/trystero',
    roleKey: 'about.libTrysteroCoreRole',
    transitive: true,
  },
  // Transitive: the Trystero core's signature dependency (Schnorr
  // signatures for Nostr events).
  {
    name: '@noble/secp256k1',
    version: '3.2.0',
    scope: 'runtime',
    license: 'MIT',
    copyright: 'Copyright (c) 2019 Paul Miller (https://paulmillr.com)',
    repository: 'https://github.com/paulmillr/noble-secp256k1',
    roleKey: 'about.libNobleSecp256k1Role',
    transitive: true,
  },
  // qrcode-generator ships no LICENSE file; its copyright line comes from
  // the headers of its source files.
  {
    name: 'qrcode-generator',
    version: '2.0.4',
    scope: 'runtime',
    license: 'MIT',
    copyright: 'Copyright (c) Kazuhiko Arase',
    repository: 'https://github.com/kazuhikoarase/qrcode-generator',
    roleKey: 'about.libQrcodeGeneratorRole',
    transitive: false,
  },
  // The one non-MIT runtime entry (issue #392, task 1): the QR scanner for
  // fingerprint verification loads lazily through a dynamic import and is
  // Apache-2.0-licensed — the shipped LICENSE is the UNFILLED Apache
  // template ("Copyright {yyyy} {name of copyright owner}"), so the
  // copyright line comes from the package's own contributor metadata (no
  // year is claimed anywhere upstream to copy). The notice renders it in
  // its own Apache-2.0 section; the drift guards pin the license split.
  {
    name: 'jsqr',
    version: '1.4.0',
    scope: 'runtime',
    license: 'Apache-2.0',
    copyright: 'Copyright (c) Cosmo Wolfe and the jsQR contributors',
    repository: 'https://github.com/cozmo/jsQR',
    roleKey: 'about.libJsqrRole',
    transitive: false,
  },
  {
    name: 'vite',
    version: '8.4.1',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) 2019-present, VoidZero Inc. and Vite contributors',
    repository: 'https://github.com/vitejs/vite',
    roleKey: 'about.libViteRole',
    transitive: false,
  },
  {
    name: '@vitejs/plugin-react',
    version: '6.3.1',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) 2019-present, Yuxi (Evan) You and Vite contributors',
    repository: 'https://github.com/vitejs/vite-plugin-react',
    roleKey: 'about.libVitePluginReactRole',
    transitive: false,
  },
  {
    name: 'typescript',
    version: '6.0.3',
    scope: 'build',
    license: 'Apache-2.0',
    copyright: 'Copyright (c) Microsoft Corporation.',
    repository: 'https://github.com/microsoft/TypeScript',
    roleKey: 'about.libTypescriptRole',
    transitive: false,
  },
  // Declared in `dependencies` (not devDependencies) although it is
  // build-time only — the exception the drift guard pins explicitly.
  // Moving these two to devDependencies is the separate housekeeping PR
  // the issue leaves out of scope.
  {
    name: 'tailwindcss',
    version: '4.3.5',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) Tailwind Labs, Inc.',
    repository: 'https://github.com/tailwindlabs/tailwindcss',
    roleKey: 'about.libTailwindcssRole',
    transitive: false,
  },
  {
    name: '@tailwindcss/vite',
    version: '4.3.5',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) Tailwind Labs, Inc.',
    repository: 'https://github.com/tailwindlabs/tailwindcss',
    roleKey: 'about.libTailwindcssViteRole',
    transitive: false,
  },
  {
    name: 'esbuild',
    version: '0.28.2',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) 2020 Evan Wallace',
    repository: 'https://github.com/evanw/esbuild',
    roleKey: 'about.libEsbuildRole',
    transitive: false,
  },
  {
    name: 'vitest',
    version: '5.1.2',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) 2021-Present VoidZero Inc. and Vitest contributors',
    repository: 'https://github.com/vitest-dev/vitest',
    roleKey: 'about.libVitestRole',
    transitive: false,
  },
  {
    name: '@testing-library/react',
    version: '16.3.3',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) 2017-Present Kent C. Dodds',
    repository: 'https://github.com/testing-library/react-testing-library',
    roleKey: 'about.libTestingLibraryReactRole',
    transitive: false,
  },
  {
    name: '@testing-library/jest-dom',
    version: '8.0.0',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) 2017 Kent C. Dodds',
    repository: 'https://github.com/testing-library/jest-dom',
    roleKey: 'about.libTestingLibraryJestDomRole',
    transitive: false,
  },
  {
    name: 'jsdom',
    version: '31.0.1',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) 2010 Elijah Insua',
    repository: 'https://github.com/jsdom/jsdom',
    roleKey: 'about.libJsdomRole',
    transitive: false,
  },
  {
    name: 'eslint',
    version: '10.16.0',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright OpenJS Foundation and other contributors, <www.openjsf.org>',
    repository: 'https://github.com/eslint/eslint',
    roleKey: 'about.libEslintRole',
    transitive: false,
  },
  {
    name: 'typescript-eslint',
    version: '8.74.0',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) 2019 typescript-eslint and other contributors',
    repository: 'https://github.com/typescript-eslint/typescript-eslint',
    roleKey: 'about.libTypescriptEslintRole',
    transitive: false,
  },
  {
    name: 'eslint-plugin-react-hooks',
    version: '7.1.1',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) Meta Platforms, Inc. and affiliates.',
    repository: 'https://github.com/facebook/react',
    roleKey: 'about.libEslintPluginReactHooksRole',
    transitive: false,
  },
  {
    name: 'eslint-plugin-react-refresh',
    version: '0.5.8',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) Arnaud Barré (https://github.com/ArnaudBarre)',
    repository: 'https://github.com/ArnaudBarre/eslint-plugin-react-refresh',
    roleKey: 'about.libEslintPluginReactRefreshRole',
    transitive: false,
  },
  {
    name: 'globals',
    version: '17.15.0',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) Sindre Sorhus <sindresorhus@gmail.com> (https://sindresorhus.com)',
    repository: 'https://github.com/sindresorhus/globals',
    roleKey: 'about.libGlobalsRole',
    transitive: false,
  },
  {
    name: 'prettier',
    version: '3.10.2',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright © James Long and contributors',
    repository: 'https://github.com/prettier/prettier',
    roleKey: 'about.libPrettierRole',
    transitive: false,
  },
  {
    name: '@types/react',
    version: '19.3.3',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) Microsoft Corporation.',
    repository: 'https://github.com/DefinitelyTyped/DefinitelyTyped',
    roleKey: 'about.libTypesReactRole',
    transitive: false,
  },
  {
    name: '@types/react-dom',
    version: '19.3.0',
    scope: 'build',
    license: 'MIT',
    copyright: 'Copyright (c) Microsoft Corporation.',
    repository: 'https://github.com/DefinitelyTyped/DefinitelyTyped',
    roleKey: 'about.libTypesReactDomRole',
    transitive: false,
  },
]

/**
 * The MIT grant text WITHOUT the copyright line: the permission block of
 * the repo-root LICENSE, verbatim — line breaks included, so the drift
 * guard's `LICENSE.includes(...)` comparison is byte-exact. The About page
 * and the notice file render the catalogue's copyright lines once, followed
 * by this text; gritos' own MIT notice links the LICENSE.
 */
export const MIT_PERMISSION_TEXT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`

/**
 * The Apache-2.0 notice boilerplate (issue #392, task 1): the appendix
 * notice that license requires for redistributed copies, stated for the
 * one non-MIT runtime library (jsqr). Same discipline as
 * `MIT_PERMISSION_TEXT` — a hardcoded verbatim legal fact, never derived —
 * and like it, English-only legal text that no locale translates.
 */
export const APACHE_NOTICE_TEXT =
  'Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0.'

/**
 * The single renderer behind `public/third-party-notices.txt` (issue #289,
 * task 2): the standalone notice document served next to the app, so a
 * hosted dist/ carries the third-party licenses outside the UI. One source,
 * two outputs — the file is generated from this function's return value and
 * must never be hand-edited away from it: `tests/thirdPartyNotices.test.ts`
 * pins the file to these exact bytes (byte equality, trailing newline
 * included), so a catalogue edit regenerates the notice instead of
 * silencing the guard.
 *
 * Pure string building over the catalogue's runtime entries and the two
 * license constants — no new imports, no DOM, no React, no Node APIs — so
 * the About tab (task 3) can reuse the same facts unchanged. The section
 * headings are plain-text furniture of the notice document only; they are
 * NOT the i18n UI strings the About page renders.
 *
 * Since issue #392 the notice is honest about licenses: every runtime
 * entry states its own copyright line and repository, the MIT grant section
 * prints ONLY the MIT entries' copyright lines above the MIT permission
 * text, and each non-MIT entry gets its own license section carrying the
 * appendix notice that license requires — no entry rides a grant it does
 * not carry.
 */
export function renderThirdPartyNotices(): string {
  // The shipped scope only: the notice announces what runs in the
  // visitor's browser, never the toolchain (tests/thirdPartyNotices.test.ts
  // asserts no build-scope name appears in the output).
  const runtime = ABOUT_CATALOG.filter((entry) => entry.scope === 'runtime')
  const mitRuntime = runtime.filter((entry) => entry.license === 'MIT')
  const nonMitRuntime = runtime.filter((entry) => entry.license !== 'MIT')
  // One block per library, each ending in a newline and joined with a
  // newline: exactly one blank line between entries, and the last block
  // still owns the blank line that precedes the next section.
  const libraryBlocks = runtime
    .map(
      (entry) =>
        `${entry.name} ${entry.version}\nCopyright line: ${entry.copyright}\nRepository: ${entry.repository}\n`,
    )
    .join('\n')
  // One self-contained license section per non-MIT library: its copyright
  // line above the appendix notice that license requires. Today exactly
  // one entry lands here (jsqr, Apache-2.0); the shape stays per-entry so
  // a second license is a data change, not a template rewrite.
  const nonMitBlocks = nonMitRuntime
    .map(
      (entry) =>
        `${entry.license} — ${entry.name}\n----------------------\n\n${entry.copyright}\n${APACHE_NOTICE_TEXT}\n`,
    )
    .join('\n')
  return `gritos — third-party software notices
=====================================

This file lists the open-source libraries the gritos application ships in its browser bundle. Every entry states the library's copyright line together with the exact version and repository that shipped. Nearly all of them are MIT-licensed; the one exception (the jsqr QR scanner, Apache-2.0) gets its own license section below, so no library rides a grant it does not carry. gritos itself is licensed under the MIT License too — its own notice closes this file.

Libraries in the app
--------------------

${libraryBlocks}
The MIT license
---------------

${mitRuntime.map((entry) => entry.copyright).join('\n')}

${MIT_PERMISSION_TEXT}

${nonMitBlocks}
gritos' own license
-------------------

gritos is licensed under the MIT License — Copyright (c) 2026 Julián Garcia Tuñón.
The permission text above covers gritos as well. The full license file lives in the
repository: https://github.com/juliangt/gritos/blob/main/LICENSE
`
}
